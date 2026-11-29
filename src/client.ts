/**
 * Thin client for the UnblockingAPI public HTTP API (https://api.unblockingapi.com).
 *
 * Endpoints used by the MCP server:
 *   - POST /unblock          → fetch a URL (plain HTTP or browser-rendered), optionally
 *                              returned as structured JSON (`parse: true`) when
 *                              UnblockingAPI keeps a parser for the site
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
    "sign in or create an account (500 free credits once they confirm their email). Or run " +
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
  /** Structured JSON when UnblockingAPI keeps a parser for the URL's site; never changes the fetch or its cost. */
  parse?: boolean;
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
  response_format: "html" | "json";
  /** A requested browser wait reached its limit; the HTML may still be useful. */
  wait_timed_out?: boolean;
  /** Browser wait outcome, when the worker reports one. */
  readiness?: Readiness;
  /** The parser that answered, with parse=true. */
  api_name?: string;
  /** Which version of that parser answered. */
  template_version?: number;
  /** A parser covers the site but failed on this page; `response` is the page. */
  parse_error?: boolean;
  /** parse=true, and no parser covers this URL: `response` is the page as usual. */
  parse?: "unavailable";
  /** Served from the opt-in max_age cache. */
  cached?: boolean;
  error?: string;
  response?: string | unknown;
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
    if (!isResult) {
      const msg = (json as { error?: string })?.error;
      switch (res.status) {
        case 401:
          throw new UnblockingApiError("Invalid or missing API key (HTTP 401).", 401, json);
        case 402:
          throw new UnblockingApiError(
            `${msg ?? "Out of credits"} (HTTP 402). Top up at https://unblockingapi.com/billing`,
            402,
            json,
          );
        case 422:
          throw new UnblockingApiError(`${msg ?? "Invalid parameters"} (HTTP 422).`, 422, json);
        case 429:
          throw new UnblockingApiError(
            `${msg ?? "Too many requests in flight for this API key"} (HTTP 429). Wait for an in-flight request to finish, then retry.`,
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

    // 200 / 404 successes, plus 500 / 503 / 504 which carry a failed result body.
    return json as ApiResult;
  }

  private async fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        throw new UnblockingApiError(
          `Request timed out after ${this.timeoutMs}ms. A plain fetch that falls back to a browser can take up to ~170s — raise UNBLOCKINGAPI_TIMEOUT_MS or lower settle_ms.`,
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
