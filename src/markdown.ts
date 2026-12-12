/**
 * HTML to Markdown, written for reading rather than for round-tripping.
 * A port of the API's own writer (unblockingapi-core
 * app/services/crawlers/markdown_writer.rb, format=markdown since
 * 2026-12-12): change both together; test/markdown.test.ts mirrors core's
 * markdown_writer_test.rb.
 *
 * A page is made of cards, grids and layout tables, not of documents, so the
 * converter decides what each element means instead of translating tags:
 *
 *   - a link wrapped around a whole card (image, heading, teaser) becomes
 *     the card's blocks with the link on its heading: `### [Title](url)`;
 *   - a list used as a grid of cards (its items hold headings) is not a
 *     Markdown list: its items become plain blocks, not indented code;
 *   - a table is a GFM table only when it has header cells and flat cells;
 *     a layout table (Hacker News) becomes one line per row;
 *   - links to the same page (`#…`, heading anchors, `javascript:`) keep
 *     their text only, images without alt text and data: images are
 *     dropped, form controls are dropped;
 *   - `&nbsp;` is a space, whitespace is collapsed, a repeated block (a
 *     responsive copy of the same text) is written once.
 */
import { parseHTML } from "linkedom";

const BLOCK = new Set(
  (
    "address article aside blockquote center details dialog dd div dl dt fieldset figcaption figure footer form " +
    "h1 h2 h3 h4 h5 h6 header hgroup hr li main menu nav ol p pre section summary table tbody td tfoot th thead tr ul"
  ).split(" "),
);
const HEADINGS = "h1, h2, h3, h4, h5, h6";
const SKIP = new Set("button select input textarea option datalist video audio map area progress meter".split(" "));
/** Elements with no readable text, removed before converting (core's Markdown::DROP). */
export const DROP = "head, script, style, noscript, iframe, template, svg, canvas, link, meta, object, embed";
/** A link label that only marks an anchor. */
const ANCHOR_LABEL = /^[¶#§]?$|^🔗$/u;
/** A list item with more blocks than this is a card, not a bullet. */
const CARD_BLOCKS = 3;
const BR = "\u0001";
// Two elements side by side that read as two words glued together get a
// space: a word or sentence end followed by a capital or a link. `$` + `19`
// stays a price.
const GLUED_END = /[\p{Ll}.!?:)\]]$/u;
const GLUED_START = /^[\p{Lu}[!]/u;

interface Ctx {
  heading?: boolean;
  inLink?: boolean;
}

// Whitespace, with the invisible spacers pages use (zero-width space, BOM): core's SPACE.
const SPACE = /[\s\u200B\uFEFF]+/gu;
const collapse = (text: string): string => text.replace(SPACE, " ").trim();
const oneLine = (text: string): string => collapse(text.split(BR).join(" "));
const escapeStart = (line: string): string => line.replace(/^(#{1,6} |[-+*] |\d+[.)] |>)/, "\\$1");
const leading = (s: string): string => /^[\s\u200B\uFEFF]*/u.exec(s)![0];
const trailing = (s: string): string => /[\s\u200B\uFEFF]*$/u.exec(s)![0];

/** The <base href> of a page, made absolute against its address. */
export function baseUrlOf(html: string, url?: string): string | undefined {
  const base = /<base\b[^>]*\bhref\s*=\s*["']([^"']+)["']/i.exec(html)?.[1];
  if (!base) return url;
  try {
    return url ? new URL(base, url).toString() : base;
  } catch {
    return url;
  }
}

/** An HTML page or fragment as Markdown; links made absolute against `baseUrl`. */
export function htmlToMarkdown(html: string, baseUrl?: string): string {
  const { document } = parseHTML(html.includes("<html") ? html : `<!DOCTYPE html><html><body>${html}</body></html>`);
  for (const el of document.querySelectorAll(DROP)) el.remove();
  const root = (document.querySelector("body") ?? document.documentElement) as Element | null;
  if (!root) return "";
  return new Writer(root, baseUrl).toString().replace(/[ \t]+$/gm, "").trim();
}

class Writer {
  private withBlocks = new Set<Element>();
  private lastAlt: string | undefined;

  constructor(
    private readonly root: Element,
    private readonly base?: string,
  ) {
    for (const el of root.querySelectorAll([...BLOCK].join(","))) {
      for (let a = el.parentElement; a && !this.withBlocks.has(a); a = a.parentElement) this.withBlocks.add(a);
    }
  }

  toString(): string {
    const out: string[] = [];
    for (const b of this.blocks(this.root, {})) if (b !== out[out.length - 1]) out.push(b);
    return out.join("\n\n");
  }

  private isBlock(el: Element): boolean {
    return BLOCK.has(el.localName) || this.withBlocks.has(el);
  }

  /** The blocks of a container: runs of inline content become paragraphs. */
  private blocks(node: Element, ctx: Ctx): string[] {
    const out: string[] = [];
    let buffer = "";
    const flush = () => {
      const para = paragraph(buffer);
      if (para) out.push(para);
      buffer = "";
    };
    for (const child of node.childNodes) {
      if (child.nodeType === 3) buffer += child.textContent ?? "";
      else if (child.nodeType !== 1) continue;
      else {
        const el = child as Element;
        if (SKIP.has(el.localName)) continue;
        if (el.localName === "br") buffer += BR;
        else if (!this.isBlock(el)) buffer = this.append(buffer, this.inline(el, ctx), el);
        else {
          flush();
          out.push(...this.block(el, ctx));
        }
      }
    }
    flush();
    return out;
  }

  private block(el: Element, ctx: Ctx): string[] {
    switch (el.localName) {
      case "h1": case "h2": case "h3": case "h4": case "h5": case "h6": {
        const text = oneLine(this.inlineChildren(el, { ...ctx, heading: true }));
        return text ? [`${"#".repeat(Number(el.localName[1]))} ${text}`] : [];
      }
      case "ul": case "ol": case "menu": return this.list(el, ctx);
      case "table": return this.table(el, ctx);
      case "pre": return [codeBlock(el)];
      case "blockquote": {
        const inner = this.blocks(el, ctx).join("\n\n");
        return inner ? [inner.split("\n").map((l) => (l ? `> ${l}` : ">")).join("\n")] : [];
      }
      case "hr": return ["---"];
      case "a": return this.linkedBlocks(el, ctx);
      case "dt": return this.blocks(el, ctx).map((b) => emphasize(b, "**"));
      default: return this.blocks(el, ctx);
    }
  }

  /** A list of cards (items with headings, or many blocks) is a layout grid. */
  private list(el: Element, ctx: Ctx): string[] {
    const items: Array<[Element, string[]]> = [];
    for (const li of el.children) {
      if (SKIP.has(li.localName)) continue;
      const b = li.localName === "li" || this.isBlock(li) ? this.blocks(li, ctx) : [paragraph(this.inline(li, ctx))].filter(Boolean);
      if (b.length) items.push([li, b]);
    }
    if (items.some(([li, b]) => b.length > CARD_BLOCKS || li.querySelector(HEADINGS))) return items.flatMap(([, b]) => b);

    const start = el.localName === "ol" ? parseInt(el.getAttribute("start") ?? "1", 10) || 1 : undefined;
    const lines = items.map(([, b], i) => {
      const marker = start !== undefined ? `${start + i}. ` : "- ";
      return marker + b.join("\n").replace(/\n/g, `\n${" ".repeat(marker.length)}`);
    });
    return lines.length ? [lines.join("\n")] : [];
  }

  private table(el: Element, ctx: Ctx): string[] {
    const rows = [...el.querySelectorAll("tr")].filter((tr) => tr.closest("table") === el);
    const data = el.querySelector("th") && !el.querySelector("table") && !el.querySelector(`${HEADINGS}, ul, ol, pre, blockquote`);
    if (data) return this.dataTable(rows, ctx);

    return rows
      .flatMap((tr) => {
        const cells = cellsOf(tr).map((c) => this.blocks(c, ctx)).filter((c) => c.length);
        return cells.every((c) => c.length === 1 && !c[0].includes("\n")) ? [cells.flat().join(" ")] : cells.flat();
      })
      .filter(Boolean);
  }

  private dataTable(rows: Element[], ctx: Ctx): string[] {
    const grid = rows
      .map((tr) =>
        cellsOf(tr).flatMap((cell) => {
          const text = this.blocks(cell, ctx).join(" ").replace(/\n/g, " ").replace(/\|/g, "\\|");
          const span = Math.max(parseInt(cell.getAttribute("colspan") ?? "1", 10) || 1, 1);
          return [text, ...Array<string>(span - 1).fill("")];
        }),
      )
      .filter((r) => r.some(Boolean));
    if (!grid.length) return [];
    const width = Math.max(...grid.map((r) => r.length));
    const line = (r: string[]) => `| ${[...r, ...Array<string>(width - r.length).fill("")].join(" | ")} |`;
    return [[line(grid[0]), line(Array<string>(width).fill("---")), ...grid.slice(1).map(line)].join("\n")];
  }

  /** A link around a card: the card's blocks, the link on its heading (or its first line). */
  private linkedBlocks(el: Element, ctx: Ctx): string[] {
    const out = this.blocks(el, { ...ctx, inLink: true });
    const href = this.linkHref(el);
    if (!href) return out;
    let i = out.findIndex((b) => b.startsWith("#"));
    if (i < 0) i = out.findIndex((b) => !b.includes("\n") && !/^(- |\d+\. |> |\|)/.test(b));
    if (i < 0) return out;
    out[i] = out[i].replace(/^(#+ )?([\s\S]*)$/, (_, hashes: string | undefined, text: string) => `${hashes ?? ""}[${text}](${href})`);
    return out;
  }

  private inline(el: Element, ctx: Ctx): string {
    switch (el.localName) {
      case "strong": case "b": return ctx.heading ? this.inlineChildren(el, ctx) : emphasize(this.inlineChildren(el, ctx), "**");
      case "em": case "i": return emphasize(this.inlineChildren(el, ctx), "_");
      case "code": case "kbd": case "samp": return codeSpan(el.textContent ?? "");
      case "a": return this.link(el, ctx);
      case "img": return this.image(el, ctx);
      case "br": return BR;
      default: return SKIP.has(el.localName) ? "" : this.inlineChildren(el, ctx);
    }
  }

  private inlineChildren(el: Element, ctx: Ctx): string {
    let out = "";
    for (const c of el.childNodes) {
      if (c.nodeType === 3) out += c.textContent ?? "";
      else if (c.nodeType === 1) {
        const child = c as Element;
        if (this.isBlock(child)) out += ` ${this.blocks(child, ctx).join(" ")} `;
        else out = this.append(out, this.inline(child, ctx), child);
      }
    }
    return out;
  }

  private append(out: string, piece: string, node: Element): string {
    const glued = node.previousSibling?.nodeType === 1 && GLUED_END.test(out) && GLUED_START.test(piece);
    return out + (glued ? " " : "") + piece;
  }

  private link(el: Element, ctx: Ctx): string {
    const label = this.inlineChildren(el, { ...ctx, inLink: true });
    const text = oneLine(label);
    if (ANCHOR_LABEL.test(text)) return "";
    const href = ctx.inLink ? undefined : this.linkHref(el);
    return href ? `${leading(label)}[${text}](${href})${trailing(label)}` : label;
  }

  /** Images in a link are its label: their alt text. Elsewhere an image with alt text is kept. */
  private image(el: Element, ctx: Ctx): string {
    const alt = oneLine(el.getAttribute("alt") ?? "");
    if (!alt) return "";
    if (ctx.inLink) return alt;
    if (alt === this.lastAlt || captioned(el, alt)) return "";
    this.lastAlt = alt;
    const src = [el.getAttribute("src"), el.getAttribute("data-src"), el.getAttribute("data-lazy-src")].find(
      (s) => s && s.trim() && !s.startsWith("data:"),
    );
    return src ? `![${alt.replace(/[[\]]/g, "")}](${this.absolute(src)})` : "";
  }

  /** Where a link goes, or undefined when it goes nowhere off this page. */
  private linkHref(el: Element): string | undefined {
    const href = (el.getAttribute("href") ?? "").trim();
    if (!href || href.startsWith("#") || /^javascript:/i.test(href)) return undefined;
    return this.absolute(href);
  }

  private absolute(url: string): string {
    if (!this.base || /^[a-z][a-z0-9+.-]*:/i.test(url)) return url;
    try {
      return new URL(url.replace(/ /g, "%20"), this.base).toString();
    } catch {
      return url;
    }
  }
}

function cellsOf(tr: Element): Element[] {
  return [...tr.children].filter((c) => c.localName === "td" || c.localName === "th");
}

/** A card's picture whose alt text is the card's title (or a text near it) says nothing new. */
function captioned(img: Element, alt: string): boolean {
  let a = img.parentElement;
  for (let i = 0; a && i < 4; i++, a = a.parentElement) if (collapse(a.textContent ?? "").includes(alt)) return true;
  return false;
}

function codeBlock(el: Element): string {
  const text = (el.textContent ?? "").replace(/^\n/, "").trimEnd();
  const classes = `${el.getAttribute("class") ?? ""} ${el.querySelector("code")?.getAttribute("class") ?? ""}`;
  const lang = /(?:language|lang)-([\w+#-]+)/.exec(classes)?.[1] ?? "";
  const fence = text.includes("```") ? "~~~" : "```";
  return `${fence}${lang}\n${text}\n${fence}`;
}

function emphasize(text: string, mark: string): string {
  const stripped = text.slice(leading(text).length, text.length - trailing(text).length);
  if (!stripped || (stripped.startsWith(mark) && stripped.endsWith(mark))) return text;
  return `${leading(text)}${mark}${stripped}${mark}${trailing(text)}`;
}

function codeSpan(text: string): string {
  const t = collapse(text);
  if (!t) return "";
  const tick = t.includes("`") ? "``" : "`";
  return `${tick}${t}${tick}`;
}

/** Inline content as a paragraph: whitespace collapsed, <br> a line break, structure escaped. */
function paragraph(text: string): string {
  return text
    .split(BR)
    .map(collapse)
    .filter(Boolean)
    .map(escapeStart)
    .join("\n");
}
