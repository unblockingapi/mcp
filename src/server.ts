/**
 * The MCP server itself: instructions, tools and their rendering, independent
 * of the transport. `createServer` binds one UnblockingAPI client (one API key)
 * to a fresh McpServer; the stdio entry (index.ts) makes one for the process,
 * the hosted entry (http.ts) one per request with the caller's key.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  BILLING_URL,
  UnblockingApiClient,
  UnblockingApiError,
  type ApiResult,
  type UnblockParams,
  type VerificationVendor,
} from "./client.js";
import { PAGE_CACHE_TTL_MS, PageCache, shapeBody, type BodyFormat } from "./page.js";
import { GUIDE_TOPICS, readGuide, type GuideTopic } from "./guides.js";
import { appUrl, saveKey, startDeviceGrant, waitForApproval, type DeviceGrant } from "./device.js";
import { registerDataApiTools, toolName, type Guard } from "./data-apis.js";
import type { DataApiEntry } from "./client.js";

export const VERSION = "0.13.0";

/** Default cap on the body returned to the model, after Markdown conversion or `select`. */
const DEFAULT_MAX_CHARS = 80_000;
/** Claude.ai and Desktop take about 150,000 characters per tool result; leave room for the metadata and notes. */
const MAX_MAX_CHARS = 140_000;

/** How long a fetched page is reused for free, in the words the model reads. */
const PAGE_CACHE_TTL_MINUTES = Math.round(PAGE_CACHE_TTL_MS / 60_000);

/** What a successful fetch costs (the API's contract; failures are free). */
const COST_TEXT =
  "Credits per successful fetch, charged by what actually ran: 1 when no browser was needed (non-rendered), 25 when a browser ran (rendered); " +
  "Every request includes stealth and premium proxies, and location never changes the price. Failures are free. " +
  "render: true and any wait or scroll option always use a browser; render: false never does. Each result's credits_used says what it cost.";

const INSTRUCTIONS = `UnblockingAPI gives you a real browser and rotating residential proxies for reading the web.
unblock_fetch is useful for pages a plain HTTP fetch can't read: pages that need JavaScript, refuse automated requests, or show different content by country.

Reading a page:
- Leave render unset: the API fetches plainly first and switches to a real browser when the page is blocked, a challenge wall or an empty JavaScript shell (learned per site). render_reason says which. Set render: false only to cap the cost: a page that needs a browser then fails (free) or comes back without its JavaScript content.
- The body comes back as Markdown by default, cut to the page's main content (main_content: false for the whole page). Ask for format "html" when you need markup or attributes (links, data-* values, custom elements); add select (a CSS selector) to keep only the part you need, such as the items of a list. Re-reading the same fetch with another select or format reuses the page already fetched: no new request, no credit.
- Data from a page (search results, listings, prices): fetch it and read the fields yourself. Markdown is enough for most pages; for a long list, use format "html" with select on the repeating item.

When the content you need is missing, change the fetch, not just the reading of it:
- a list or feed that continues below the fold or loads more as you scroll: scroll_steps (2-5);
- content filled in after load or behind a spinner: wait_for with a CSS selector of that content (wait_state "nonempty" for text that streams in, "hidden" to wait for a spinner to go);
- a page that shows a consent wall or one of several layouts: wait_rules;
- localised or geo-blocked content: location (2-letter country);
- a page that needs time before it is complete: wait_min_ms.
The response's readiness block and notes say what happened and what to try. Each fetch with new options is a new request.

Building an app or script that fetches pages with UnblockingAPI (a rank tracker, a listings aggregator, a price monitor, …): call get_build_guide first. It explains the REST API, keeping the key server-side, extracting data from pages and complete recipes, so the app calls the API directly with plain HTTP.

${COST_TEXT} Re-reading the exact same fetch (another select or format) within ${PAGE_CACHE_TTL_MINUTES} minutes is free; pass fresh: true to fetch again. max_age accepts the API's cached copy (up to 300 s) and a hit costs 1 credit.

Fetches need an active monthly plan (${BILLING_URL}). HTTP 402 means the account has no active plan or is out of credits for this billing month (only a 402 that says "still provisioning" is temporary: retry in a few seconds); HTTP 429 means the plan's concurrent requests (or its browser capacity) are in use: wait for a fetch to finish, then retry.`;

type ToolResult = { isError?: boolean; content: { type: "text"; text: string }[] };

interface RenderOptions {
  maxChars?: number;
  format?: BodyFormat;
  select?: string;
  /** Markdown of a whole page: its main content only (default) or all of it. */
  mainContent?: boolean;
  /** Served from the server's copy of an earlier fetch, this many ms old. */
  reusedAgeMs?: number;
  /** The caller already asked for a wait or scroll. */
  tunedWait?: boolean;
}

/** Render an ApiResult into MCP tool output, marking failures with isError. */
/** What a person calls each verification vendor (browserpool's progress.VENDOR_NAMES), as "a/an …" or "…'s …". */
const VERIFICATION_NAMES: Record<VerificationVendor, string> = {
  turnstile: "a Cloudflare Turnstile check",
  cloudflare: "Cloudflare's browser check",
  recaptcha: "a reCAPTCHA check",
  hcaptcha: "an hCaptcha check",
  datadome: "a DataDome check",
  perimeterx: "a PerimeterX check",
  google: "Google's bot check",
};

/** Unknown vendors (a newer browserpool) still get a sentence. */
function verificationName(vendor: string): string {
  return VERIFICATION_NAMES[vendor as VerificationVendor] ?? "a bot check";
}

function toToolResult(result: ApiResult, opts: RenderOptions = {}): ToolResult {
  const failed = result.status === "failed";
  const maxChars = opts.maxChars ?? DEFAULT_MAX_CHARS;
  const format = opts.format ?? "markdown";
  const html = result.response_format === "html" && typeof result.response === "string" ? result.response : "";

  let body: string;
  let matched: number | undefined;
  let selectError: string | undefined;
  if (result.response_format === "json") {
    body = JSON.stringify(result.response ?? null, null, 2);
  } else if (result.response_format === "markdown") {
    // Never asked for here (the tool fetches HTML so select and the free
    // re-read keep working), but passed through as it is if it arrives.
    body = typeof result.response === "string" ? result.response : "";
  } else {
    ({ body, matched, selectError } = shapeBody(html, format, opts.select, opts.mainContent ?? true, result.url));
  }

  const totalChars = body.length;
  const truncated = totalChars > maxChars;
  if (truncated) body = body.slice(0, maxChars);

  const meta = {
    job_id: result.job_id,
    url: result.url,
    status: result.status,
    http_response_code: result.http_response_code,
    response_time_ms: result.response_time_ms,
    location: result.location,
    render: result.render,
    ...(result.render_reason ? { render_reason: result.render_reason } : {}),
    response_format: result.response_format === "html" ? format : result.response_format,
    ...(opts.select && result.response_format === "html" ? { select: opts.select, matched: matched ?? 0 } : {}),
    ...(result.wait_timed_out ? { wait_timed_out: true } : {}),
    ...(result.readiness ? { readiness: result.readiness } : {}),
    ...(result.cached ? { cached: true } : {}),
    // A re-read of the page cache sent no request, so it cost nothing.
    ...(opts.reusedAgeMs !== undefined
      ? { credits_used: 0 }
      : typeof result.credits_used === "number"
        ? { credits_used: result.credits_used }
        : {}),
    ...(opts.reusedAgeMs !== undefined ? { reused_fetch: true, reused_age_s: Math.round(opts.reusedAgeMs / 1000) } : {}),
    ...(truncated ? { truncated: true, total_chars: totalChars, returned_chars: maxChars } : {}),
    ...(result.error ? { error: result.error } : {}),
  };

  const notes: string[] = [];
  if (opts.reusedAgeMs !== undefined) {
    notes.push(
      `Re-read from the copy of this exact fetch made ${Math.round(opts.reusedAgeMs / 1000)}s ago: no new request and no credit spent. Pass fresh: true to fetch again.`,
    );
  }
  const verification = result.readiness?.verification;
  if (verification?.status === "interactive") {
    notes.push(`The page shows ${verificationName(verification.vendor)} that needs a human; waiting longer will not help.`);
  }
  if (result.wait_timed_out) {
    notes.push(
      "The requested wait reached its limit (a wait_for selector is waited for at most 20 seconds); the page was captured as it was and may be incomplete. " +
        "If it was a wait_for selector, check it against this page with format \"html\" before retrying - a selector that is not on the page will time out again.",
    );
  }
  if (opts.select && result.response_format === "json") {
    notes.push("This URL answered with JSON, not a page; select and format do not apply, and the whole JSON is returned.");
  }
  if (selectError) {
    notes.push(`select is not a valid CSS selector (${selectError}); the whole page is returned instead.`);
  } else if (opts.select && matched === 0 && result.response_format !== "json") {
    notes.push(
      `Nothing on the page matches select "${opts.select}". Look at the page with format "html" (and no select) to find the right selector; ` +
        "that re-reads this fetch for free. If the content is not in the page at all, it may need scroll_steps or wait_for.",
    );
  }
  if (truncated) {
    notes.push(
      `Body cut to ${maxChars} of ${totalChars} characters. To get the part you need, re-read with select (a CSS selector for it` +
        (format === "html" ? ', or format "markdown" for a smaller page' : "") +
        ") - that reuses this fetch, no credit - or pass a larger max_chars.",
    );
  }
  // The API renders an empty shell itself unless the caller said render=false,
  // so this only ever fires when the model forced a plain fetch.
  if (!failed && !result.render && result.response_format === "html" && looksLikeItNeedsJs(html)) {
    notes.push(
      "This page looks like it needs JavaScript (little visible text, or a 'JavaScript required' notice). " +
        "Call unblock_fetch again without render=false (or with render=true) to get the rendered DOM; a browser fetch costs 25 credits.",
    );
  }
  // A rendered page is captured without scrolling unless asked, so feeds and
  // lazy lists come back with their first screen only, and nothing in the page
  // says so. Say it on every untuned render: one line, and it is the cue an
  // agent otherwise never gets (reddit: 3 posts unscrolled, 27 with 4 steps).
  if (!failed && result.render && result.response_format !== "json" && !opts.tunedWait) {
    const unsettled = result.readiness && result.readiness.status !== "satisfied";
    notes.push(
      "Captured without scrolling. If this is a feed or list that continues, or content you expected is missing, fetch again with " +
        'scroll_steps (e.g. 3-5) to load more, or wait_for "<css selector of the content>" (wait_state "nonempty") for content that appears late' +
        (unsettled ? " - the page had not settled when it was captured" : "") +
        ". That is a new fetch with a browser: 25 credits if it succeeds.",
    );
  }

  const text = failed
    ? `Request failed: ${result.error ?? "unknown error"}\n\n${JSON.stringify(meta, null, 2)}`
    : [JSON.stringify(meta, null, 2), ...notes, "---", body].join("\n\n");

  return { isError: failed, content: [{ type: "text", text }] };
}

/**
 * Heuristic for a plain fetch that came back as an empty shell: almost no text
 * outside markup, or an explicit "enable JavaScript" notice. Advisory only —
 * the model decides whether to pay for a render.
 */
export function looksLikeItNeedsJs(html: string): boolean {
  if (!html) return false;
  if (/enable javascript|javascript is (required|disabled)|requires javascript|<noscript>[^<]{0,200}(javascript|browser)/i.test(html)) {
    return true;
  }
  const text = html
    .replace(/<head[\s\S]*?<\/head>/i, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&[a-z#0-9]+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text.length < 400 && html.length > 2_000;
}

/** Wrap a tool handler so client/network errors become clean MCP error results. */
async function safe(fn: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await fn();
  } catch (err) {
    const message =
      err instanceof UnblockingApiError
        ? err.message
        : `Unexpected error: ${(err as Error).message}`;
    return { isError: true, content: [{ type: "text", text: message }] };
  }
}

// --- Subscribe notice ---------------------------------------------------------
/** How long one key's /me answer stands before it is asked again (the hosted server has no sessions, so this is the "session"). */
const PLAN_CHECK_TTL_MS = 60 * 60_000;
/** /me runs beside the tool call; this caps how long the call may wait for it afterwards. */
const PLAN_CHECK_WAIT_MS = 3_000;

export const NO_PLAN_NOTICE = `UnblockingAPI: this account has no active plan, so fetches will fail. Subscribe at ${BILLING_URL}`;

/**
 * On the first tool call per API key (per PLAN_CHECK_TTL_MS), GET /me (free) and,
 * when the account has no plan and no credits left, prepend NO_PLAN_NOTICE to the result.
 * Never blocks or fails the call: a /me that errors or is slow just adds nothing
 * (and is asked again on the next call).
 */
export class PlanCheck {
  private readonly checked = new Map<string, number>();

  constructor(private readonly ttlMs = PLAN_CHECK_TTL_MS) {}

  /** Starts the check for this client's key, or returns null when it was done recently (or there is no key). */
  start(client: UnblockingApiClient): Promise<string | null> | null {
    const key = client.apiKey;
    if (!key) return null;
    const now = Date.now();
    const until = this.checked.get(key);
    if (until !== undefined && until > now) return null;
    if (this.checked.size > 10_000) {
      for (const [k, t] of this.checked) if (t <= now) this.checked.delete(k);
    }
    this.checked.set(key, now + this.ttlMs);
    return client.me(PLAN_CHECK_WAIT_MS).then(
      // No plan but credits from before plans: the API still answers, so no notice.
      (me) => (me.subscribed === false && !((me.credits ?? 0) > 0) ? NO_PLAN_NOTICE : null),
      () => {
        this.checked.delete(key);
        return null;
      },
    );
  }

  async wrap(client: UnblockingApiClient, fn: () => Promise<ToolResult>): Promise<ToolResult> {
    const check = this.start(client);
    const result = await fn();
    if (!check) return result;
    let timer: NodeJS.Timeout | undefined;
    const notice = await Promise.race([check, new Promise<null>((done) => (timer = setTimeout(() => done(null), PLAN_CHECK_WAIT_MS)))]);
    clearTimeout(timer);
    // A refusal that already says it (the API's own 402 text) is not told twice.
    // Only errors count: a guide that documents the 402 text is not a refusal.
    if (!notice || (result.isError && result.content.some((c) => /no active plan/i.test(c.text)))) return result;
    return { ...result, content: [{ type: "text", text: notice }, ...result.content] };
  }
}

/** Shared by every server instance in the process; keyed by API key. */
const planCheck = new PlanCheck();

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };

/** Shared by every server instance in the process; partitioned by API key. */
const pageCache = new PageCache();

// --- Shared parameter schemas -----------------------------------------------
const locationSchema = z
  .string()
  .regex(/^[a-zA-Z]{2}$/, "2-letter ISO country code")
  .optional()
  .describe("2-letter country code to proxy through (e.g. 'us', 'gb', 'de'). Most countries are supported; an unsupported one is refused with the list.");

const maxAgeSchema = z
  .number()
  .int()
  .min(0)
  .max(300)
  .optional()
  .describe(
    "Accept a cached copy of the same request up to this many seconds old (0–300). Cache hits " +
      "return in milliseconds and cost 1 credit. Default 0 = always fetch fresh.",
  );

const maxCharsSchema = z
  .number()
  .int()
  .min(1_000)
  .max(MAX_MAX_CHARS)
  .optional()
  .describe(
    `Cap on returned body characters (default ${DEFAULT_MAX_CHARS}, max ${MAX_MAX_CHARS}). Longer bodies are cut with a note; ` +
      "select narrows a page to the part you need instead.",
  );

const waitRuleSchema = z.object({
  if: z.string().describe("CSS selector to probe for visibility."),
  then: z
    .string()
    .optional()
    .describe("Replacement wait_for when the guard is visible: a mode or a CSS selector. Empty = capture as-is."),
});

export interface SignInOptions {
  /** How the approval page names this agent (its own claim; shown as such). */
  clientName?: string;
  /** app.unblockingapi.com unless overridden (UNBLOCKINGAPI_APP_URL). */
  appUrl?: string;
  /** How long one sign_in call waits for the approval before returning. */
  waitMs?: number;
  /** Persist the key; returns where it went. Defaults to the config-dir file. */
  saveKey?: (apiKey: string) => Promise<string>;
}

export interface ServerOptions {
  /**
   * Registers the `sign_in` tool (device-code sign-in). Stdio only: the hosted
   * server is bound to one caller's key per request and signs in over OAuth.
   */
  signIn?: SignInOptions;
  /** The live data APIs (GET /apis): one tool each, beside unblock_fetch. */
  dataApis?: DataApiEntry[];
}

/** The instructions, with a paragraph on the data API tools when there are any. */
export function instructionsFor(apis: DataApiEntry[] = []): string {
  if (!apis.length) return INSTRUCTIONS;
  const names = apis.map((a) => `${toolName(a.slug)} (${a.title}, ${a.credits} credits)`).join(", ");
  return (
    `${INSTRUCTIONS}\n\nData tools: ${names}. Each takes a few parameters and answers clean JSON at a fixed price per call; ` +
    "failed calls and calls without results are free. When one covers what you need, use it instead of fetching the same results " +
    "as a web page with unblock_fetch: no page to read, no browser to wait for."
  );
}

/** The data API tools' error handling: the same subscribe notice and error text as unblock_fetch. */
export function dataApiGuard(client: UnblockingApiClient): Guard {
  return (fn) => planCheck.wrap(client, () => safe(fn));
}

export function createServer(client: UnblockingApiClient, options: ServerOptions = {}): McpServer {
  const server = new McpServer({ name: "unblockingapi", title: "UnblockingAPI", version: VERSION }, { instructions: instructionsFor(options.dataApis) });

  if (options.signIn) registerSignIn(server, client, options.signIn);
  if (options.dataApis?.length) registerDataApiTools(server, client, options.dataApis, dataApiGuard(client));

  // --- Tool: unblock_fetch -----------------------------------------------------
  server.registerTool(
    "unblock_fetch",
    {
      title: "Fetch a URL through UnblockingAPI",
      description:
        "Fetch a web page through UnblockingAPI's rotating residential proxies and a real browser. " +
        "Useful for pages a plain HTTP fetch can't read: pages that need JavaScript, refuse automated " +
        "requests, or show different content by country. " +
        "Returns the page as Markdown (or cleaned HTML with format: 'html'); select narrows it to the part you need. " +
        "If content is missing, fetch again with scroll_steps or wait_for. Picks the " +
        "mode itself by default: a plain HTTP fetch first, and a real browser when the site blocks it " +
        "or needs JavaScript. " +
        COST_TEXT,
      inputSchema: {
        url: z.string().url().describe("The HTTP/HTTPS URL to fetch. Media and binary files are rejected."),
        render: z
          .boolean()
          .optional()
          .describe(
            "Omit to let the API decide (plain fetch first, a browser when blocked or when the page is " +
              "an empty JavaScript shell; learned per site). true always renders with a real browser " +
              "(slower, up to ~2 min worst case; 25 credits). false never opens a browser: use it only to cap the cost, " +
              "since a page that needs one then fails (free) or comes back without its JavaScript content. " +
              "Any wait or scroll option needs a browser.",
          ),
        location: locationSchema,
        wait_for: z
          .string()
          .max(500)
          .optional()
          .describe(
            "Implies a browser. When to capture: 'stable' (default — once the DOM stops changing), " +
              "'domcontentloaded' (immediately), 'networkidle', or any CSS selector (wait until it is " +
              "visible, then settle). Prefer a selector or 'stable' on pages that never go quiet.",
          ),
        settle_ms: z
          .number()
          .int()
          .min(0)
          .max(25_000)
          .optional()
          .describe(
            "Implies a browser. Ceiling (not a delay) on the settle wait, default 5000. Capture happens as " +
              "soon as the DOM has been quiet for 500ms. Use wait_min_ms for a minimum delay; lower this to cap the worst case.",
          ),
        wait_rules: z
          .array(waitRuleSchema)
          .max(10)
          .optional()
          .describe(
            "Implies a browser. Conditional waits for pages with several possible layouts (consent gate, " +
              "interstitial, A/B variant). Each 'if' selector is probed in order for detect_ms; the first " +
              "visible one wins and its 'then' replaces wait_for. Example: [{if: '#consent', then: '#results'}].",
          ),
        detect_ms: z
          .number()
          .int()
          .min(0)
          .max(25_000)
          .optional()
          .describe("Implies a browser. How long to probe wait_rules guards before falling back to wait_for. Default 800."),
        wait_state: z
          .enum(["visible", "nonempty", "hidden", "stable"])
          .optional()
          .describe(
            "Condition for a CSS selector in wait_for (requires one): 'visible' (default), 'nonempty' " +
              "(visible text, ignoring loading placeholders), 'hidden' (all matches hidden or gone — e.g. a " +
              "spinner), 'stable' (text and match count unchanged for 750ms).",
          ),
        scroll_steps: z
          .number()
          .int()
          .min(0)
          .max(10)
          .optional()
          .describe(
            "Implies a browser. Scroll down this many times before the readiness check, to trigger " +
              "lazy-loaded sections. Bounded discovery, not a way to collect an infinite list.",
          ),
        wait_min_ms: z
          .number()
          .int()
          .min(0)
          .max(10_000)
          .optional()
          .describe(
            "Implies a browser. Minimum delay after navigation before scrolling or checking readiness, " +
              "for content that is absent from the first capture.",
          ),
        max_age: maxAgeSchema,
        format: z
          .enum(["markdown", "html"])
          .optional()
          .describe(
            'How the page comes back. "markdown" (default): text, headings, links and ' +
              'lists, a fraction of the size. "html": the cleaned markup, for attributes, custom elements and choosing a select.',
          ),
        main_content: z
          .boolean()
          .optional()
          .describe(
            "Markdown without select: true (default) keeps the page's main content and drops its menus, header, footer, " +
              "sidebars and cookie banners; false converts the whole page. A free re-read like format and select.",
          ),
        select: z
          .string()
          .max(500)
          .optional()
          .describe(
            "CSS selector: return only the matching elements (e.g. 'article', 'table tr', 'shreddit-post'), in the chosen " +
              "format. Re-reading a fetch with another select or format reuses the page already fetched - no credit.",
          ),
        fresh: z
          .boolean()
          .optional()
          .describe(
            `Fetch again even if this exact fetch was made in the last ${PAGE_CACHE_TTL_MINUTES} minutes (by default that copy is reused for free).`,
          ),
        max_chars: maxCharsSchema,
      },
      annotations: readOnly,
    },
    async ({ max_chars, format, select, main_content, fresh, ...params }) =>
      planCheck.wrap(client, () => safe(async () => {
        const fetchParams = params as UnblockParams;
        const key = PageCache.key(client.apiKey, fetchParams);
        const tunedWait = Boolean(
          fetchParams.wait_for || fetchParams.scroll_steps || fetchParams.wait_min_ms || fetchParams.wait_rules?.length,
        );
        const reused = fresh ? undefined : pageCache.get(key);
        if (reused) {
          return toToolResult(reused.result, { maxChars: max_chars, format, select, mainContent: main_content, tunedWait, reusedAgeMs: reused.ageMs });
        }
        const result = await client.unblock(fetchParams);
        if (result.status === "succeeded" && client.apiKey) pageCache.set(key, result);
        return toToolResult(result, { maxChars: max_chars, format, select, mainContent: main_content, tunedWait });
      })),
  );

  // --- Tool: get_build_guide ---------------------------------------------------
  server.registerTool(
    "get_build_guide",
    {
      title: "How to build an app on UnblockingAPI",
      description:
        "Read this before writing code that uses UnblockingAPI - an app, script, scheduled job or backend that fetches " +
        "web pages (a rank tracker, a listings aggregator, a price monitor, …). Returns the REST API reference for " +
        "calling it with plain HTTP (no SDK), how to keep the key server-side on platforms like Lovable, Replit and " +
        "Next.js, how to extract data from the pages, and complete recipes. Free. Start with topic 'api', then the recipe that fits.",
      inputSchema: {
        topic: z
          .enum(GUIDE_TOPICS.map((g) => g.topic) as [GuideTopic, ...GuideTopic[]])
          .describe(GUIDE_TOPICS.map((g) => `'${g.topic}': ${g.summary}`).join(" ")),
      },
      annotations: { ...readOnly, openWorldHint: false },
    },
    async ({ topic }) =>
      planCheck.wrap(client, () => safe(async () => ({ content: [{ type: "text", text: await readGuide(topic) }] }))),
  );

  return server;
}

/**
 * `sign_in`: a stdio server started without a key gets one with one approval
 * from a person (src/device.ts). The first call starts the sign-in and waits a
 * little; the model passes the link and code on, and calls again to keep
 * waiting. The key goes into the client and the config file, never into the
 * result.
 */
function registerSignIn(server: McpServer, client: UnblockingApiClient, opts: SignInOptions): void {
  const base = opts.appUrl ?? appUrl();
  const waitMs = opts.waitMs ?? 40_000;
  const persist = opts.saveKey ?? ((key: string) => saveKey(key));
  let pending: (DeviceGrant & { expiresAt: number }) | null = null;

  const text = (t: string, isError = false): ToolResult => ({ ...(isError ? { isError: true } : {}), content: [{ type: "text", text: t }] });
  const ask = (g: DeviceGrant) =>
    `Ask the person to open ${g.verification_uri_complete} and approve the code ${g.user_code} ` +
    `(they can sign in or create an account there; fetches need a monthly plan, ${BILLING_URL}). ` +
    `Then call sign_in again to finish. The code expires in ${Math.max(1, Math.round((pending!.expiresAt - Date.now()) / 60_000))} min.`;

  server.registerTool(
    "sign_in",
    {
      title: "Sign in to UnblockingAPI",
      description:
        "Connect this server to an UnblockingAPI account when no API key is configured (fetches fail with " +
        "'No UnblockingAPI key is configured'). Returns a link and a short code for the person to approve in their " +
        "browser, where they can also create an account; call it again to finish once they have. No key is shown to you.",
      inputSchema: {},
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async () =>
      safe(async () => {
        if (client.apiKey) return text("Already signed in: fetches use the configured UnblockingAPI key.");

        if (!pending || pending.expiresAt <= Date.now()) {
          const grant = await startDeviceGrant(opts.clientName ?? "UnblockingAPI MCP server", base);
          pending = { ...grant, expiresAt: Date.now() + grant.expires_in * 1000 };
          return text(ask(pending));
        }

        const result = await waitForApproval(pending, { budgetMs: waitMs, base });
        switch (result.status) {
          case "approved": {
            client.apiKey = result.apiKey;
            pending = null;
            let where: string;
            try {
              where = `The key is saved in ${await persist(result.apiKey)} for next time.`;
            } catch (err) {
              where = `The key could not be saved (${(err as Error).message}); sign in again after a restart.`;
            }
            return text(`Signed in. unblock_fetch works now. ${where}`);
          }
          case "pending":
            return text(`Still waiting for the approval. ${ask(pending)}`);
          case "access_denied":
            pending = null;
            return text("The person declined. Nothing was connected; call sign_in to start again if they want to.", true);
          default:
            pending = null;
            return text("The code expired before it was approved. Call sign_in to get a new one.", true);
        }
      }),
  );
}
