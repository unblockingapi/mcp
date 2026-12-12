#!/usr/bin/env node
/**
 * UnblockingAPI MCP server, stdio entry.
 *
 * Exposes UnblockingAPI's web-unblocking capabilities as MCP tools so AI agents
 * can fetch bot-protected / JS-heavy pages. The hosted variant at mcp.unblockingapi.com is
 * http.ts; both serve the tools in server.ts.
 *
 * Transport: stdio. Config via environment:
 *   UNBLOCKINGAPI_KEY        (optional)  your API key; without it, the key saved by
 *                                        `sign_in` / `login` (src/device.ts) is used,
 *                                        and without that the `sign_in` tool is offered
 *   UNBLOCKINGAPI_BASE_URL   (optional)  override base URL (default https://api.unblockingapi.com)
 *   UNBLOCKINGAPI_TIMEOUT_MS (optional)  request timeout in ms (default 180000)
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { UnblockingApiClient, missingKeyMessage } from "./client.js";
import { VERSION, createServer, dataApiGuard } from "./server.js";
import { DataApiCatalog, syncDataApiTools } from "./data-apis.js";
import type { RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import { login } from "./login.js";
import { readSavedKey } from "./device.js";

export { VERSION, createServer, looksLikeItNeedsJs } from "./server.js";

/**
 * Stdio clients (npx, Cursor, Docker, …) pass the key as UNBLOCKINGAPI_KEY.
 * The Claude Code directory plugin does not use this entrypoint: it connects
 * to the hosted server over OAuth via plugins/claude/.mcp.json.
 * A value that still looks like an unexpanded `${…}` placeholder counts as unset.
 */
function resolveApiKey(): string {
  const value = process.env.UNBLOCKINGAPI_KEY?.trim() ?? "";
  if (value && !value.startsWith("${")) return value;
  return readSavedKey();
}

const apiKey = resolveApiKey();
const baseUrl = process.env.UNBLOCKINGAPI_BASE_URL || undefined;
const timeoutMs = process.env.UNBLOCKINGAPI_TIMEOUT_MS
  ? Number(process.env.UNBLOCKINGAPI_TIMEOUT_MS)
  : undefined;

// No key at all: offer the device-code sign-in as a tool.
const client = new UnblockingApiClient({ apiKey, baseUrl, timeoutMs });
export const server = createServer(client, apiKey ? {} : { signIn: {} });

/**
 * One tool per live data API (src/data-apis.ts). Listed before the server
 * connects, then kept in line with the live list: an API set live or disabled
 * appears or goes within the catalog's TTL, and the client is told the tool
 * list changed.
 */
const dataApiCatalog = new DataApiCatalog(() => new UnblockingApiClient({ apiKey: "", baseUrl }).listApis());
const dataApiTools = new Map<string, RegisteredTool>();
const dataApiVersions = new Map<string, string>();
async function refreshDataApis(): Promise<void> {
  syncDataApiTools(server, client, await dataApiCatalog.get(), dataApiTools, dataApiVersions, dataApiGuard(client));
}

async function main() {
  // `npx @unblockingapi/mcp login`: the same sign-in, for a terminal.
  if (process.argv[2] === "login") {
    process.exit(await login());
  }
  if (!apiKey) {
    // Surface a clear message on stderr; the server still starts so the host can
    // show the tool list, but every fetch will fail fast with a clear error.
    process.stderr.write(`[unblockingapi-mcp] WARNING: ${missingKeyMessage()}\n`);
  }
  await refreshDataApis();
  setInterval(() => void refreshDataApis(), 5 * 60_000).unref();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write(`[unblockingapi-mcp] v${VERSION} started (stdio)\n`);
}

main().catch((err) => {
  process.stderr.write(`[unblockingapi-mcp] fatal: ${(err as Error).message}\n`);
  process.exit(1);
});
