#!/usr/bin/env node
/**
 * UnblockingAPI MCP server, hosted entry (https://mcp.unblockingapi.com/mcp).
 *
 * Streamable HTTP, stateless: every POST builds a fresh McpServer bound to the
 * caller's own API key, so nothing is shared between requests and any replica
 * can answer any request (no sessions, no sticky routing). Replies stream as
 * SSE: the headers go out at once and the SDK writes a keepalive comment every
 * 15s, which keeps a 2-minute render alive through Cloudflare (100s to first
 * byte) and Traefik.
 *
 * Two ways in, both ending in the caller's own API key, which is forwarded to
 * api.unblockingapi.com unchanged (credits, plans and concurrency stay the
 * API's business) and never logged:
 *   - a key header: `Authorization: Bearer <64-hex key>` or `X-Api-Key: <key>`;
 *   - OAuth: any other bearer is an access token from app.unblockingapi.com,
 *     which oauth.ts trades for the key. Clients that send nothing get a 401
 *     pointing at /.well-known/oauth-protected-resource and sign in from there
 *     (Claude.ai and Claude Desktop connectors work this way).
 *
 * Config via environment:
 *   PORT                     (optional)  listen port (default 8080)
 *   UNBLOCKINGAPI_BASE_URL   (optional)  API base URL (default https://api.unblockingapi.com)
 *   UNBLOCKINGAPI_TIMEOUT_MS (optional)  per-request API timeout in ms (default 180000)
 *   SHUTDOWN_GRACE_MS        (optional)  how long SIGTERM waits for in-flight calls (default 185000)
 *   PUBLIC_URL               (optional)  this server's public origin (default https://mcp.unblockingapi.com)
 *   AUTH_ISSUER              (optional)  the OAuth authorization server (default https://app.unblockingapi.com)
 *   RAILS_WEB_URL            (optional)  Rails as reached from here, for token lookups (default AUTH_ISSUER)
 *   MCP_INTERNAL_TOKEN       (optional)  `bin/rails mcp:internal_token`; unset = OAuth off, any bearer is a key
 */
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { UnblockingApiClient } from "./client.js";
import { lookupToken, looksLikeApiKey, type OAuthConfig } from "./oauth.js";
import { VERSION, createServer } from "./server.js";
import { DataApiCatalog } from "./data-apis.js";

const port = Number(process.env.PORT || 8080);
const baseUrl = process.env.UNBLOCKINGAPI_BASE_URL || undefined;
const timeoutMs = process.env.UNBLOCKINGAPI_TIMEOUT_MS ? Number(process.env.UNBLOCKINGAPI_TIMEOUT_MS) : undefined;
// Above the client's 180s worst case, so a deploy never cuts a render short.
const shutdownGraceMs = Number(process.env.SHUTDOWN_GRACE_MS || 185_000);

/** A JSON-RPC request body is a few KB; anything near this is not a client. */
const MAX_BODY_BYTES = 1_000_000;

const DOCS_URL = "https://github.com/unblockingapi/mcp#hosted-server";

const publicUrl = (process.env.PUBLIC_URL || "https://mcp.unblockingapi.com").replace(/\/+$/, "");
const authIssuer = (process.env.AUTH_ISSUER || "https://app.unblockingapi.com").replace(/\/+$/, "");
const oauth: OAuthConfig | null = process.env.MCP_INTERNAL_TOKEN
  ? { railsUrl: process.env.RAILS_WEB_URL || authIssuer, internalToken: process.env.MCP_INTERNAL_TOKEN }
  : null;

const RESOURCE_METADATA_URL = `${publicUrl}/.well-known/oauth-protected-resource`;
const SCOPE = "mcp";

/** RFC 9728 protected-resource metadata: where MCP clients learn to sign in. */
function resourceMetadata() {
  return {
    resource: `${publicUrl}/mcp`,
    authorization_servers: [authIssuer],
    scopes_supported: [SCOPE],
    bearer_methods_supported: ["header"],
    resource_name: "UnblockingAPI",
    resource_documentation: DOCS_URL,
  };
}

/** The 401 challenge (RFC 6750 + MCP authorization): points the client at the metadata. */
function challenge(error?: "invalid_token"): Record<string, string> {
  const parts = [`resource_metadata="${RESOURCE_METADATA_URL}"`, `scope="${SCOPE}"`];
  if (error) parts.unshift(`error="${error}"`);
  return { "WWW-Authenticate": `Bearer ${parts.join(", ")}` };
}

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, GET, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, X-Api-Key, Content-Type, Accept, Mcp-Protocol-Version, Mcp-Session-Id, Last-Event-ID",
  "Access-Control-Expose-Headers": "Mcp-Session-Id, WWW-Authenticate",
  "Access-Control-Max-Age": "86400",
};

type Caller =
  | { kind: "key"; apiKey: string }
  | { kind: "anonymous" }
  | { kind: "invalid_token" }
  | { kind: "unavailable"; detail: string };

/** Who is calling: a key header, an OAuth token (resolved to its key), or nobody. */
async function resolveCaller(req: IncomingMessage): Promise<Caller> {
  const header = req.headers["x-api-key"];
  const keyHeader = (Array.isArray(header) ? header[0] : header)?.trim();
  if (keyHeader) return { kind: "key", apiKey: keyHeader };

  const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? "")?.[1]?.trim();
  if (!bearer) return { kind: "anonymous" };
  if (looksLikeApiKey(bearer) || !oauth) return { kind: "key", apiKey: bearer };

  const found = await lookupToken(bearer, oauth);
  if (found.status === "ok") return { kind: "key", apiKey: found.apiKey };
  if (found.status === "invalid") return { kind: "invalid_token" };
  return { kind: "unavailable", detail: found.detail };
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": typeof body === "string" ? "text/plain; charset=utf-8" : "application/json",
    ...CORS_HEADERS,
    ...headers,
  });
  res.end(text);
}

function rpcError(res: ServerResponse, status: number, code: number, message: string, headers: Record<string, string> = {}) {
  send(res, status, { jsonrpc: "2.0", error: { code, message }, id: null }, headers);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new RangeError("body too large");
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/** Whether any message in the request (a single one or a batch) calls a tool. */
export function callsATool(body: unknown): boolean {
  const messages = Array.isArray(body) ? body : [body];
  return messages.some((m) => (m as { method?: string })?.method === "tools/call");
}

/** What the request asked for, for the access log: `tools/call:unblock_fetch`, `initialize`, … */
function describe(body: unknown): string {
  const messages = Array.isArray(body) ? body : [body];
  return messages
    .map((m) => {
      const msg = m as { method?: string; params?: { name?: string } };
      if (!msg?.method) return "response";
      return msg.method === "tools/call" && msg.params?.name ? `tools/call:${msg.params.name}` : msg.method;
    })
    .join(",");
}

/** The live data APIs (keyless GET /apis), shared by every request. */
const dataApiCatalog = new DataApiCatalog(() => new UnblockingApiClient({ apiKey: "", baseUrl }).listApis());

async function handleMcp(req: IncomingMessage, res: ServerResponse): Promise<string> {
  if (req.method !== "POST") {
    // Stateless: no standalone SSE stream to GET and no session to DELETE.
    rpcError(res, 405, -32000, "Method not allowed: this server is stateless, POST JSON-RPC to /mcp.", { Allow: "POST, OPTIONS" });
    return "-";
  }

  let body: unknown;
  try {
    body = await readJson(req);
  } catch (err) {
    if (err instanceof RangeError) rpcError(res, 413, -32600, "Request body too large.");
    else rpcError(res, 400, -32700, "Parse error: the body must be JSON-RPC.");
    return "-";
  }

  // Discovery is open: initialize, ping, notifications and the list methods
  // answer without credentials, so directories and scanners that probe with a
  // keyless tools/list can list the server (issue #2). Calling a tool is what
  // needs an account; without one it gets the 401 whose WWW-Authenticate
  // starts MCP sign-in, which spec-following clients handle on any request.
  const needsAccount = callsATool(body);
  const caller = await resolveCaller(req);
  if (caller.kind === "invalid_token") {
    rpcError(res, 401, -32001, "The access token is invalid, expired or revoked. Sign in again.", challenge("invalid_token"));
    return "-";
  }
  if (needsAccount && caller.kind === "anonymous") {
    rpcError(
      res,
      401,
      -32001,
      `Sign in required: connect with OAuth, or send "Authorization: Bearer <your UnblockingAPI key>". Fetches need a monthly plan: https://app.unblockingapi.com/billing — setup: ${DOCS_URL}`,
      challenge(),
    );
    return "-";
  }
  if (needsAccount && caller.kind === "unavailable") {
    process.stderr.write(`[unblockingapi-mcp] token lookup failed: ${caller.detail}\n`);
    rpcError(res, 503, -32000, "Sign-in is temporarily unavailable. Retry in a few seconds, or use an API key header.", { "Retry-After": "5" });
    return "-";
  }
  const apiKey = caller.kind === "key" ? caller.apiKey : "";

  // One tool per live data API; the list is the same for every caller and cached.
  const dataApis = await dataApiCatalog.get();
  const server = createServer(new UnblockingApiClient({ apiKey, baseUrl, timeoutMs }), { dataApis });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on("close", () => {
    void transport.close();
    void server.close();
  });
  for (const [name, value] of Object.entries(CORS_HEADERS)) res.setHeader(name, value);
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
  return describe(body);
}

async function route(req: IncomingMessage, res: ServerResponse) {
  const started = Date.now();
  const path = new URL(req.url ?? "/", "http://localhost").pathname;
  let what = "-";

  res.on("finish", () => {
    if (path === "/healthz") return;
    process.stdout.write(`${req.method} ${path} ${what} ${res.statusCode} ${Date.now() - started}ms\n`);
  });

  try {
    if (req.method === "OPTIONS") {
      res.writeHead(204, CORS_HEADERS);
      res.end();
    } else if (path === "/.well-known/oauth-protected-resource" || path === "/.well-known/oauth-protected-resource/mcp") {
      send(res, 200, resourceMetadata(), { "Cache-Control": "public, max-age=3600" });
    } else if (path === "/healthz") {
      send(res, shuttingDown ? 503 : 200, shuttingDown ? "shutting down" : "ok");
    } else if (path === "/mcp" || path === "/mcp/") {
      what = await handleMcp(req, res);
    } else if (path === "/" && req.method === "GET") {
      send(
        res,
        200,
        `UnblockingAPI MCP server v${VERSION}\n\n` +
          `Endpoint: ${publicUrl}/mcp (Streamable HTTP)\n` +
          `Auth:     OAuth (sign in from your MCP client), or Authorization: Bearer <your UnblockingAPI key>\n` +
          `Setup:    ${DOCS_URL}\n`,
      );
    } else {
      send(res, 404, "Not found. The MCP endpoint is /mcp.");
    }
  } catch (err) {
    process.stderr.write(`[unblockingapi-mcp] ${req.method} ${path} failed: ${(err as Error).stack ?? err}\n`);
    if (!res.headersSent) rpcError(res, 500, -32603, "Internal server error.");
    else res.end();
  }
}

let shuttingDown = false;

const httpServer = createHttpServer((req, res) => void route(req, res));
// Longer than Traefik's 90s idle timeout towards backends: if Node closed an
// idle keep-alive connection first, Traefik could reuse it mid-close and 502.
httpServer.keepAliveTimeout = 95_000;
httpServer.headersTimeout = 96_000;
// The response is a stream that may legitimately run for minutes.
httpServer.requestTimeout = 0;

httpServer.listen(port, () => {
  process.stdout.write(
    `[unblockingapi-mcp] v${VERSION} listening on :${port} (streamable http, oauth ${oauth ? `via ${authIssuer}` : "off"})\n`,
  );
});

process.on("SIGTERM", () => {
  // Fail readiness, stop accepting, let in-flight tool calls finish.
  shuttingDown = true;
  httpServer.close(() => process.exit(0));
  httpServer.closeIdleConnections();
  setTimeout(() => process.exit(0), shutdownGraceMs).unref();
});
