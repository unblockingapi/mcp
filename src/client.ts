/**
 * Thin client for the UnblockingAPI public HTTP API (https://api.unblockingapi.com).
 *
 * Endpoints used by the MCP server:
 *   - POST /unblock          → fetch a URL (plain HTTP or browser-rendered)
 *   - GET /me                → the account behind the key (free): plan, credits,
 *                              whether it is subscribed
 *
 * Auth is an API key sent as `X-Api-Key`. The API is synchronous: a plain fetch
 * gives up after 30s, a rendered fetch after 140s, so the client's default
 * timeout sits above the render ceiling to let the API's own 504 body through.
 * With render unset the API may do both — a plain fetch that is blocked is
 * rendered instead — so the worst case is the two back to back.
 */

const DEFAULT_BASE_URL = "https://api.unblockingapi.com";
// RenderCrawler::REQUEST_TIMEOUT is 140s server-side; a plain fetch is 30s, and
// an automatic request can run one and then the other.
const DEFAULT_TIMEOUT_MS = 180_000;

/**
 * Stdio / npx entrypoint: the key is UNBLOCKINGAPI_KEY in the process env.
 * The Claude Code directory plugin does not use this path (hosted OAuth via
 * plugins/claude/.mcp.json), so there is no plugin-configure branch here.
 */
export function missingKeyMessage(_env: NodeJS.ProcessEnv = process.env): string {
  return (
    "No UnblockingAPI key is configured. Call the sign_in tool: it gives the person a link and a code, and they " +
    "sign in or create an account (fetches need a monthly plan: https://app.unblockingapi.com/billing). Or run " +
    "`npx @unblockingapi/mcp login` in a terminal, or set UNBLOCKINGAPI_KEY in the server's environment."
  );
}

export class UnblockingApiError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly body?: unknown,
  ) {
    super(message);
    this.name = "UnblockingApiError";
  }
}

export interface ClientOptions {
  apiKey: string;
  baseUrl?: string;
  timeoutMs?: number;
}

export interface WaitRule {
  /** CSS selector probed for visibility. */
  if: string;
  /** Replacement wait_for when the guard is visible. Empty = capture as-is. */
  then?: string;
}

/** Caller-facing parameters of GET|POST /unblock. */
export interface UnblockParams {
  url: string;
  render?: boolean;
  location?: string;
  wait_for?: string;
  settle_ms?: number;
  wait_rules?: WaitRule[];
  detect_ms?: number;
  wait_state?: "visible" | "nonempty" | "hidden" | "stable";
  scroll_steps?: number;
  wait_min_ms?: number;
  max_age?: number;
}

export interface Readiness {
  status: "satisfied" | "timeout" | "unavailable";
  reason?: string;
  waited_ms?: number;
  scroll_steps?: number;
  /** A visible verification on the page and its outcome (see VerificationVendor). */
  verification?: { vendor: VerificationVendor; status: "solved" | "interactive" | "pending"; waited_ms?: number } | null;
}

/**
 * What browserpool reports in readiness.verification.vendor: the widget
 * vendors, plus `cloudflare` for its interstitial ("Just a moment") and
 * `google` for its /sorry/ page.
 */
export type VerificationVendor = "turnstile" | "cloudflare" | "recaptcha" | "hcaptcha" | "datadome" | "perimeterx" | "google";

/** Body of every /unblock response that carries a result — 200, 404, 500, 503, 504. */
export interface ApiResult {
  job_id: string;
  url: string;
  status: "succeeded" | "failed";
  http_response_code: number | null;
  response_time_ms: number | null;
  render: boolean;
  /** Why that mode: plain | fallback:<why> | site:<why> | wait | requested. */
  render_reason?: string;
  location: string | null;
  /** What `response` is. MCP asks for HTML and shapes it itself (page.ts); markdown only if a caller of this client asks the API for it. */
  response_format: "html" | "markdown" | "json";
  /** A requested browser wait reached its limit; the HTML may still be useful. */
  wait_timed_out?: boolean;
  /** Browser wait outcome, when the worker reports one. */
  readiness?: Readiness;
  /** Served from the opt-in max_age cache. */
  cached?: boolean;
  /** Credits this request cost (0 on failure); from the JSON field or the X-Credits-Used header. */
  credits_used?: number | null;
  error?: string;
  response?: string | unknown;
}

/** GET /me: the account behind the key. Fields an older API does not send are undefined. */
export interface MeInfo {
  email?: string | null;
  plan?: string | null;
  plan_name?: string | null;
  /** false = no active plan: /unblock is refused with 402 once `credits` is used up. */
  subscribed?: boolean;
  credits?: number | null;
  renews_at?: string | null;
  concurrent_requests?: number | null;
}

/** One parameter of a data API, as GET /apis lists it (core's StructuredApis::Params). */
export interface DataApiParam {
  name: string;
  type: "string" | "integer" | "boolean";
  required?: boolean;
  default?: string | number | boolean;
  description?: string;
  enum?: (string | number)[];
  min?: number;
  max?: number;
  max_length?: number;
  /** A Ruby regexp source; the API checks it, clients need not. */
  pattern?: string;
}

/** A live data API, as GET /apis lists it. */
export interface DataApiEntry {
  slug: string;
  title: string;
  description: string;
  credits: number;
  params: DataApiParam[];
  output_schema?: unknown;
  endpoint?: string;
}

/** The answer of POST /apis/<slug>. */
export interface DataApiResult {
  job_id?: string;
  api: string;
  status: "succeeded" | "failed";
  credits_used: number;
  response_time_ms?: number;
  response?: unknown;
  error?: string;
}

export const BILLING_URL = "https://app.unblockingapi.com/billing";
export const NO_PLAN_MESSAGE = `Your UnblockingAPI account has no active plan. Subscribe at ${BILLING_URL}`;
export const OUT_OF_CREDITS_MESSAGE = `Out of credits for this billing month. Upgrade or renew early at ${BILLING_URL}`;
const CONCURRENCY_MESSAGE = `Too many concurrent requests for your plan. Upgrade at ${BILLING_URL}`;

/** `credits_used` from the body, else the X-Credits-Used header; null when neither says. */
export function creditsUsed(json: unknown, headers: Headers): number | null {
  const field = (json as { credits_used?: unknown } | null)?.credits_used;
  if (typeof field === "number" && Number.isFinite(field)) return field;
  const header = headers.get("x-credits-used");
  if (header !== null && /^\s*\d+\s*$/.test(header)) return Number(header);
  return null;
}

export class UnblockingApiClient {
  /** Also the page cache's partition: callers never share cached pages. */
  /** Set later by the stdio `sign_in` tool when the server started without a key. */
  apiKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(opts: ClientOptions) {
    this.apiKey = opts.apiKey;
    this.baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  /** POST /unblock with a JSON body; undefined/null/empty values are dropped. */
  async unblock(params: UnblockParams): Promise<ApiResult> {
    if (!this.apiKey) {
      throw new UnblockingApiError(missingKeyMessage(), 401);
    }

    const body: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined || value === null || value === "") continue;
      body[key] = value;
    }

    const res = await this.fetchWithTimeout(`${this.baseUrl}/unblock`, {
      method: "POST",
      headers: {
        "X-Api-Key": this.apiKey,
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": "unblockingapi-mcp",
      },
      body: JSON.stringify(body),
    });

    const json = await this.parseJson(res);
    const isResult = typeof json === "object" && json !== null && "status" in json;

    // Bodies without a `status` are plain `{error}` envelopes from auth, credit,
    // validation or concurrency gates — never a crawl result.
    if (!isResult) await this.throwForEnvelope(res, json);

    // 200 / 404 successes, plus 500 / 503 / 504 which carry a failed result body.
    return { ...(json as ApiResult), credits_used: creditsUsed(json, res.headers) };
  }

  /** Throws the error a body without `status` stands for (auth, credits, validation, concurrency). */
  private async throwForEnvelope(res: Response, json: unknown): Promise<never> {
    const msg = (json as { error?: string })?.error;
    switch (res.status) {
      case 401:
        throw new UnblockingApiError("Invalid or missing API key (HTTP 401).", 401, json);
      case 402:
        // The API's text says which refusal it is (no plan / out of credits);
        // without one, /me tells them apart.
        throw new UnblockingApiError(`${msg ?? (await this.paymentFallback())} (HTTP 402).`, 402, json);
      case 422:
        throw new UnblockingApiError(`${msg ?? "Invalid parameters"} (HTTP 422).`, 422, json);
      case 429:
        throw new UnblockingApiError(
          `${msg ?? CONCURRENCY_MESSAGE} (HTTP 429).` +
            (/retry/i.test(msg ?? "") ? "" : " Wait for an in-flight request to finish, then retry."),
          429,
          json,
        );
      case 503:
        throw new UnblockingApiError(
          `${msg ?? "Service temporarily unavailable"} (HTTP 503). Retry in a few seconds.`,
          503,
          json,
        );
      default:
        throw new UnblockingApiError(
          `${msg ?? "Unexpected response"} (HTTP ${res.status}).`,
          res.status,
          json,
        );
    }
  }

  /**
   * GET or POST /apis/<slug>: one data API call. Parameters as JSON; the answer
   * is the API's envelope (job_id, api, status, credits_used, response or error).
   */
  async callApi(slug: string, params: Record<string, unknown>): Promise<DataApiResult> {
    if (!this.apiKey) throw new UnblockingApiError(missingKeyMessage(), 401);
    const body: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined || value === null || value === "") continue;
      body[key] = value;
    }
    const res = await this.fetchWithTimeout(`${this.baseUrl}/apis/${encodeURIComponent(slug)}`, {
      method: "POST",
      headers: { "X-Api-Key": this.apiKey, "Content-Type": "application/json", Accept: "application/json", "User-Agent": "unblockingapi-mcp" },
      body: JSON.stringify(body),
    });
    const json = await this.parseJson(res);
    if (res.status === 404 && !(typeof json === "object" && json !== null && "status" in json)) {
      throw new UnblockingApiError(`The ${slug} API is not available right now (HTTP 404). Try again later.`, 404, json);
    }
    if (!(typeof json === "object" && json !== null && "status" in json)) await this.throwForEnvelope(res, json);
    return { ...(json as DataApiResult), credits_used: creditsUsed(json, res.headers) ?? 0 };
  }

  /** GET /apis (keyless, free): the live data APIs and their parameters. */
  async listApis(timeoutMs = 10_000): Promise<DataApiEntry[]> {
    const res = await this.fetchWithTimeout(
      `${this.baseUrl}/apis`,
      { method: "GET", headers: { Accept: "application/json", "User-Agent": "unblockingapi-mcp" } },
      timeoutMs,
    );
    const json = (await this.parseJson(res)) as { apis?: unknown };
    if (!res.ok || !Array.isArray(json?.apis)) throw new UnblockingApiError(`GET /apis failed (HTTP ${res.status}).`, res.status, json);
    return json.apis as DataApiEntry[];
  }

  /** GET /me (free). Throws on any failure; callers that only want a hint catch it. */
  async me(timeoutMs = this.timeoutMs): Promise<MeInfo> {
    if (!this.apiKey) throw new UnblockingApiError(missingKeyMessage(), 401);
    const res = await this.fetchWithTimeout(
      `${this.baseUrl}/me`,
      { method: "GET", headers: { "X-Api-Key": this.apiKey, Accept: "application/json", "User-Agent": "unblockingapi-mcp" } },
      timeoutMs,
    );
    const json = await this.parseJson(res);
    if (!res.ok || typeof json !== "object" || json === null) {
      throw new UnblockingApiError(`GET /me failed (HTTP ${res.status}).`, res.status, json);
    }
    return json as MeInfo;
  }

  private async paymentFallback(): Promise<string> {
    try {
      if ((await this.me(5_000)).subscribed === false) return NO_PLAN_MESSAGE;
    } catch {
      // fall through
    }
    return OUT_OF_CREDITS_MESSAGE;
  }

  private async fetchWithTimeout(url: string, init: RequestInit, timeoutMs = this.timeoutMs): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        throw new UnblockingApiError(
          `Request timed out after ${timeoutMs}ms. A plain fetch that falls back to a browser can take up to ~170s — raise UNBLOCKINGAPI_TIMEOUT_MS or lower settle_ms.`,
        );
      }
      throw new UnblockingApiError(`Network error calling UnblockingAPI: ${(err as Error).message}`);
    } finally {
      clearTimeout(timer);
    }
  }

  private async parseJson(res: Response): Promise<unknown> {
    const text = await res.text();
    try {
      return text ? JSON.parse(text) : {};
    } catch {
      throw new UnblockingApiError(
        `UnblockingAPI returned a non-JSON response (HTTP ${res.status}).`,
        res.status,
        text.slice(0, 500),
      );
    }
  }
}
