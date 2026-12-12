/**
 * Shaping a fetched page for a model, inside the MCP server: the API returns
 * whole HTML pages (often 0.5–2 MB once a feed has rendered), which would
 * blow any context window and get cut at max_chars long before the content
 * the agent wanted. Two levers, both applied here rather than in the API so
 * they cost no extra request:
 *
 *   - format: Markdown (the default, written by ./markdown.ts) keeps
 *     headings, links, lists and text and drops markup: a 1.16 MB reddit
 *     listing becomes ~50 KB. A whole page is cut to its main content first
 *     (mainContentHtml).
 *   - select: a CSS selector keeps only the matching elements (e.g. the
 *     posts of a feed, the rows of a table), as HTML or Markdown.
 *
 * And a short-lived copy of each fetched page (PageCache) so an agent can
 * re-slice the same page — another selector, the other format — without
 * fetching (and paying for) it again.
 */
import { createHash } from "node:crypto";
import { parseHTML } from "linkedom";
import type { ApiResult } from "./client.js";
import { baseUrlOf, DROP, htmlToMarkdown } from "./markdown.js";

export type BodyFormat = "markdown" | "html";

export function toMarkdown(html: string, baseUrl?: string): string {
  return htmlToMarkdown(html, baseUrl);
}

/*
 * The page's main content, without its furniture: menus, header, footer,
 * sidebars, dialogs, share / newsletter / ad boxes, in-house cookie bars.
 * A port of the API's own pass (unblockingapi-core
 * app/services/crawlers/main_content.rb, format=markdown's default since
 * 2026-12-12): change both together, and the tests in test/page.test.ts
 * mirror core's main_content_test.rb.
 *
 * Done here rather than by asking the API for format=markdown, because the
 * tool keeps the fetched HTML so another select or format is a free re-read.
 * It never does worse than the whole page: when the cut keeps under a
 * quarter of the text, the whole page is converted.
 */
const CHROME = [
  "nav", "header", "footer", "aside", "dialog", "form[role=search]",
  "[role=navigation]", "[role=banner]", "[role=contentinfo]", "[role=complementary]",
  "[role=dialog]", "[role=alertdialog]", "[aria-modal=true]",
].join(",");
const OWN_WHEN_INSIDE = new Set(["HEADER", "FOOTER", "ASIDE"]);
const CONTENT = "main, [role=main], article";
const FURNITURE_WORDS = new Set([
  "cookie", "cookies", "consent", "gdpr", "cmp", "newsletter", "subscribe", "subscription", "popup", "modal",
  "overlay", "share", "sharing", "social", "breadcrumb", "breadcrumbs", "advert", "advertisement", "ad", "ads",
  "adslot", "promo", "sidebar", "related", "skiplink", "skip", "editsection",
]);
const MAX_FURNITURE_SHARE = 0.4;
const COOKIE_TEXT = /cookie|consent|gdpr|kakor|samtycke/i;
const COOKIE_BUTTON = new RegExp(
  [
    "accept", "agree", "allow", "reject", "decline", "refuse", "got\\sit", "\\bok\\b", "settings", "preferences", "manage",
    "godkänn", "acceptera", "neka", "tillåt", "akzeptieren", "zustimmen", "ablehnen", "accepter", "refuser", "aceptar",
    "rechazar", "accetta", "rifiuta", "aanvaard", "accepteer", "weiger",
  ].join("|"),
  "i",
);
const COOKIE_MAX_TEXT = 1500;
const COOKIE_BLOCKS = "div, section, aside, form, dialog, footer, p";
// A real button, or a link that goes nowhere (a recipe's paragraph about
// cookies links to real pages; a banner's "Accept" link is `#`).
const BUTTONS = "button, input[type=button], input[type=submit], [role=button], a[href^='#'], a[href^='javascript'], a:not([href])";
const BUTTON_MAX_TEXT = 40;
/** A list of at least this many links, each with its hreflang, is a language switcher. */
const LANGUAGE_LINKS = 3;
const MIN_SHARE = 0.25;
const MIN_CHARS = 200;

const textLength = (el: Element): number => (el.textContent ?? "").replace(/\s+/g, " ").trim().length;

/** The content itself, or a wrapper around it: never removed. */
function containsContent(el: Element): boolean {
  return ["HTML", "BODY", "MAIN", "ARTICLE"].includes(el.tagName) || el.getAttribute("role") === "main" || el.querySelector(CONTENT) !== null;
}

function isCookieButton(el: Element): boolean {
  const label = `${el.textContent ?? ""} ${el.getAttribute("value") ?? ""}`.trim();
  return label.length <= BUTTON_MAX_TEXT && COOKIE_BUTTON.test(label);
}

/** Found from the button up: the outermost small block around it that talks about cookies. */
function removeCookieBars(body: Element): void {
  if (!COOKIE_TEXT.test(body.textContent ?? "")) return;
  const bars = new Set<Element>();
  for (const button of body.querySelectorAll(BUTTONS)) {
    if (!isCookieButton(button)) continue;
    let bar: Element | undefined;
    for (let node = button.parentElement; node && node !== body; node = node.parentElement) {
      if (containsContent(node) || textLength(node) > COOKIE_MAX_TEXT) break;
      if (node.matches(COOKIE_BLOCKS) && COOKIE_TEXT.test(node.textContent ?? "")) bar = node;
    }
    if (bar) bars.add(bar);
  }
  for (const bar of bars) bar.remove();
}

/** A BEM modifier (`grid--sidebar`) only says how a block looks, so it is not read. */
function furnitureNamed(el: Element): boolean {
  const tokens = `${el.getAttribute("id") ?? ""} ${el.getAttribute("class") ?? ""}`.split(/\s+/).map((t) => t.replace(/--.*/, ""));
  return tokens
    .join(" ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .some((w) => FURNITURE_WORDS.has(w));
}

/** A language switcher (Wikipedia's "22 languages") goes with the label and button around it. */
function removeLanguageLists(body: Element): void {
  for (const list of body.querySelectorAll("ul, ol")) {
    if (!body.contains(list) || containsContent(list)) continue;
    const links = [...list.querySelectorAll("a[href]")];
    if (links.length < LANGUAGE_LINKS) continue;
    if (links.filter((a) => a.hasAttribute("hreflang") || a.hasAttribute("lang")).length < links.length * 0.8) continue;
    const limit = textLength(list) + 100;
    let node: Element = list;
    for (let p = node.parentElement; p && !containsContent(p) && !p.querySelector("h1, h2, h3, h4, h5, h6") && textLength(p) <= limit; p = p.parentElement) {
      node = p;
    }
    node.remove();
  }
}

function contentRoot(body: Element): Element {
  const mains = [...body.querySelectorAll("main, [role=main]")].filter((m) => !m.parentElement?.closest("main, [role=main]"));
  if (mains.length === 1) return mains[0];
  const articles = [...body.querySelectorAll("article")].filter((a) => !a.parentElement?.closest("article"));
  if (articles.length === 1 && textLength(articles[0]) >= textLength(body) * 0.5) return articles[0];
  return body;
}

/** The HTML of the page's content, or of the whole body when it could not be told apart. */
export function mainContentHtml(html: string): string {
  const { document } = parseHTML(html.includes("<html") ? html : `<!DOCTYPE html><html><body>${html}</body></html>`);
  // Not document.body: linkedom answers an empty element there when the page
  // has a tag before <head> (theverge.com opens with a <meta>).
  const body = (document.querySelector("body") ?? document.documentElement) as Element | null;
  if (!body) return html;

  // What has no readable text goes first (core's Markdown::DROP), or a
  // page's scripts would count as its text.
  for (const el of document.querySelectorAll(DROP)) el.remove();
  removeCookieBars(body);
  const whole = body.innerHTML;
  const wholeChars = textLength(body);

  for (const el of body.querySelectorAll(CHROME)) {
    if (!body.contains(el) || containsContent(el)) continue;
    if (OWN_WHEN_INSIDE.has(el.tagName) && el.parentElement?.closest(CONTENT)) continue;
    el.remove();
  }
  const limit = wholeChars * MAX_FURNITURE_SHARE;
  for (const el of body.querySelectorAll("[id], [class]")) {
    if (!body.contains(el) || !furnitureNamed(el) || containsContent(el) || textLength(el) > limit) continue;
    el.remove();
  }
  removeLanguageLists(body);

  const root = contentRoot(body);
  const chars = textLength(root);
  if ((chars < MIN_CHARS && wholeChars > chars) || chars < wholeChars * MIN_SHARE) return whole;
  return root === body ? body.innerHTML : root.outerHTML;
}

export interface Selection {
  /** How many elements matched. */
  matched: number;
  body: string;
}

/**
 * The elements matching `selector`, as HTML (outerHTML, attributes and all —
 * custom elements often keep their data there) or Markdown, separated by a
 * rule. Throws on an invalid selector.
 */
export function selectFrom(html: string, selector: string, format: BodyFormat, url?: string): Selection {
  const { document } = parseHTML(html);
  const elements = [...document.querySelectorAll(selector)] as Element[];
  const base = baseUrlOf(html, url);
  const parts = elements.map((el) => (format === "html" ? el.outerHTML : toMarkdown(el.outerHTML, base)));
  return { matched: elements.length, body: parts.join(format === "html" ? "\n\n" : "\n\n---\n\n") };
}

/** The body the model sees for a non-JSON result, before truncation. */
export function shapeBody(
  html: string,
  format: BodyFormat,
  select?: string,
  mainContent = true,
  url?: string,
): { body: string; matched?: number; selectError?: string } {
  if (select) {
    try {
      const { matched, body } = selectFrom(html, select, format, url);
      return { body, matched };
    } catch (err) {
      return { body: format === "html" ? html : wholeMarkdown(html, mainContent, url), selectError: (err as Error).message };
    }
  }
  return { body: format === "html" ? html : wholeMarkdown(html, mainContent, url) };
}

/** A whole page as Markdown: its main content unless the caller asked for all of it. Links absolute against `url`. */
function wholeMarkdown(html: string, mainContent: boolean, url?: string): string {
  return toMarkdown(mainContent ? mainContentHtml(html) : html, baseUrlOf(html, url));
}

/**
 * The last pages fetched, kept for PAGE_CACHE_TTL_MS so refining one (another
 * `select`, the other `format`) reuses it instead of spending credits.
 * Keyed by the caller's key and the fetch parameters, so callers never see
 * each other's pages and a different fetch (another wait, more scrolling)
 * always goes to the API. Bounded by total size; oldest out first.
 */
/** How long a fetched page is kept for free re-reading. */
export const PAGE_CACHE_TTL_MS = 10 * 60_000;

export class PageCache {
  private entries = new Map<string, { at: number; result: ApiResult; size: number }>();
  private bytes = 0;

  constructor(
    private readonly ttlMs = PAGE_CACHE_TTL_MS,
    private readonly maxBytes = 64 * 1024 * 1024,
  ) {}

  /**
   * Everything that changes what the API returns is in `fetchParams`, and
   * nothing that only changes the
   * reading of it (format, select, max_chars). Top-level keys are sorted so the
   * order a client sent them in does not matter.
   */
  static key(apiKey: string, fetchParams: object): string {
    const sorted = Object.fromEntries(Object.entries(fetchParams).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    return createHash("sha256").update(apiKey).update("\0").update(JSON.stringify(sorted)).digest("hex");
  }

  get(key: string, now = Date.now()): { result: ApiResult; ageMs: number } | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (now - entry.at > this.ttlMs) {
      this.delete(key);
      return undefined;
    }
    return { result: entry.result, ageMs: now - entry.at };
  }

  set(key: string, result: ApiResult, now = Date.now()): void {
    const size = typeof result.response === "string" ? result.response.length : JSON.stringify(result.response ?? null).length;
    if (size > this.maxBytes / 4) return;
    this.delete(key);
    this.entries.set(key, { at: now, result, size });
    this.bytes += size;
    for (const [oldest] of this.entries) {
      if (this.bytes <= this.maxBytes) break;
      this.delete(oldest);
    }
  }

  private delete(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.bytes -= entry.size;
    this.entries.delete(key);
  }
}
