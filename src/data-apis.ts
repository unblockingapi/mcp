/**
 * The data APIs as MCP tools: one tool per live API (google_search,
 * google_news, …), built from GET /apis on the API host, so an API an admin
 * sets live shows up without a release and a disabled one goes away.
 *
 * Each tool takes the API's own parameters, calls POST /apis/<slug> with the
 * caller's key and returns the JSON the API answers, at the API's fixed price
 * (failed and empty calls are free). The hosted server builds its tools per
 * request from a list cached here for a few minutes; the stdio server builds
 * them once and refreshes them (syncDataApiTools).
 */
import type { McpServer, RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z, type ZodTypeAny } from "zod";
import { UnblockingApiError, type DataApiEntry, type DataApiParam, type UnblockingApiClient } from "./client.js";

/** How long the list of live APIs is reused before GET /apis is asked again. */
export const CATALOG_TTL_MS = 5 * 60_000;
/** After a failed GET /apis, ask again this soon rather than after the full TTL. */
const RETRY_MS = 30_000;
/** The tool result's cap, like unblock_fetch's ceiling (Claude takes about 150,000 characters). */
const MAX_RESULT_CHARS = 140_000;
/** Names the fixed tools have: a data API never takes one. */
const RESERVED = new Set(["unblock_fetch", "get_build_guide", "sign_in"]);

type ToolResult = { isError?: boolean; content: { type: "text"; text: string }[] };

/** google-search → google_search: MCP tool names are snake_case here, like unblock_fetch. */
export function toolName(slug: string): string {
  return slug.replace(/-/g, "_");
}

/** One parameter as a zod schema, with what the model needs to fill it in. */
export function paramSchema(p: DataApiParam): ZodTypeAny {
  let schema: ZodTypeAny;
  if (p.enum?.length) {
    const values = p.enum.map(String);
    schema = p.type === "integer" ? z.number().int().refine((v) => values.includes(String(v)), `one of ${values.join(", ")}`) : z.enum(values as [string, ...string[]]);
  } else if (p.type === "integer") {
    let n = z.number().int();
    if (p.min !== undefined) n = n.min(p.min);
    if (p.max !== undefined) n = n.max(p.max);
    schema = n;
  } else if (p.type === "boolean") {
    schema = z.boolean();
  } else {
    let s = z.string();
    if (p.max_length) s = s.max(p.max_length);
    schema = p.required ? s.min(1) : s;
  }
  const notes = [p.description, p.default !== undefined ? `Default: ${p.default}.` : ""].filter(Boolean).join(" ");
  if (!p.required) schema = schema.optional();
  return notes ? schema.describe(notes) : schema;
}

export function inputShape(api: DataApiEntry): Record<string, ZodTypeAny> {
  return Object.fromEntries(api.params.map((p) => [p.name, paramSchema(p)]));
}

export function toolDescription(api: DataApiEntry): string {
  return (
    `${api.title} as clean JSON: ${api.description} ` +
    `${api.credits} credits per successful call; failed calls and calls without results are free. ` +
    "Prefer this to fetching the same results as a web page with unblock_fetch: it is cleaner and needs no reading of the page."
  );
}

/** The API's answer for the model: a status line, then the JSON. */
export function renderResult(api: DataApiEntry, result: Awaited<ReturnType<UnblockingApiClient["callApi"]>>): ToolResult {
  if (result.status !== "succeeded") {
    return {
      isError: true,
      content: [{ type: "text", text: `${api.title} failed: ${result.error ?? "no answer"}. Not charged (credits_used: 0).` }],
    };
  }
  const head = `${api.title}: succeeded · credits_used: ${result.credits_used}` + (result.response_time_ms ? ` · ${result.response_time_ms} ms` : "");
  let json = JSON.stringify(result.response ?? null, null, 2);
  if (json.length > MAX_RESULT_CHARS) {
    json = `${json.slice(0, MAX_RESULT_CHARS)}\n… cut at ${MAX_RESULT_CHARS} of ${json.length} characters`;
  }
  return { content: [{ type: "text", text: `${head}\n\n${json}` }] };
}

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true };

/** Wraps a call so an API error becomes a tool error the model can read. */
export type Guard = (fn: () => Promise<ToolResult>) => Promise<ToolResult>;

function defaultGuard(fn: () => Promise<ToolResult>): Promise<ToolResult> {
  return fn().catch((err) => ({
    isError: true,
    content: [{ type: "text" as const, text: err instanceof UnblockingApiError ? err.message : `Unexpected error: ${(err as Error).message}` }],
  }));
}

export function registerDataApiTool(server: McpServer, client: UnblockingApiClient, api: DataApiEntry, guard: Guard = defaultGuard): RegisteredTool | null {
  const name = toolName(api.slug);
  if (RESERVED.has(name) || !/^[a-z][a-z0-9_]{0,63}$/.test(name)) return null;
  return server.registerTool(
    name,
    { title: api.title, description: toolDescription(api), inputSchema: inputShape(api), annotations: { ...readOnly, title: api.title } },
    async (args: Record<string, unknown>) => guard(async () => renderResult(api, await client.callApi(api.slug, args))),
  );
}

/** Registers a tool per API; tools already there (by slug) are left alone. */
export function registerDataApiTools(
  server: McpServer,
  client: UnblockingApiClient,
  apis: DataApiEntry[],
  guard?: Guard,
  registered: Map<string, RegisteredTool> = new Map(),
): Map<string, RegisteredTool> {
  for (const api of apis) {
    if (registered.has(api.slug)) continue;
    const tool = registerDataApiTool(server, client, api, guard);
    if (tool) registered.set(api.slug, tool);
  }
  return registered;
}

/**
 * Brings a long-lived server's data API tools in line with the live list:
 * new APIs are added, ones no longer live are removed (the SDK tells the
 * client the tool list changed). A changed API is replaced.
 */
export function syncDataApiTools(
  server: McpServer,
  client: UnblockingApiClient,
  apis: DataApiEntry[],
  registered: Map<string, RegisteredTool>,
  known: Map<string, string>,
  guard?: Guard,
): void {
  const wanted = new Map(apis.map((a) => [a.slug, a]));
  for (const [slug, tool] of registered) {
    const api = wanted.get(slug);
    if (!api || known.get(slug) !== JSON.stringify(api)) {
      tool.remove();
      registered.delete(slug);
      known.delete(slug);
    }
  }
  for (const api of apis) {
    if (registered.has(api.slug)) continue;
    const tool = registerDataApiTool(server, client, api, guard);
    if (tool) {
      registered.set(api.slug, tool);
      known.set(api.slug, JSON.stringify(api));
    }
  }
}

/**
 * The live APIs, shared by every request in the process (the list is the
 * same for everyone). A failed refresh keeps the last list, so an API blip
 * never takes the tools away; with no list yet it answers none.
 */
export class DataApiCatalog {
  private apis: DataApiEntry[] = [];
  private fetchedAt = Number.NEGATIVE_INFINITY;
  private pending: Promise<DataApiEntry[]> | null = null;

  constructor(
    private readonly list: () => Promise<DataApiEntry[]>,
    private readonly ttlMs = CATALOG_TTL_MS,
    private readonly now: () => number = Date.now,
  ) {}

  async get(): Promise<DataApiEntry[]> {
    if (this.now() - this.fetchedAt < this.ttlMs) return this.apis;
    this.pending ??= this.list()
      .then((apis) => {
        this.apis = apis.filter((a) => a && typeof a.slug === "string" && Array.isArray(a.params));
        this.fetchedAt = this.now();
        return this.apis;
      })
      .catch((err) => {
        process.stderr.write(`[unblockingapi-mcp] data API list unavailable: ${(err as Error).message}\n`);
        this.fetchedAt = this.now() - this.ttlMs + RETRY_MS;
        return this.apis;
      })
      .finally(() => {
        this.pending = null;
      });
    return this.pending;
  }
}
