#!/usr/bin/env node
// Drives the built server over stdio with the MCP client. Runs without an API
// key (tool listing, schemas, guides, clean error paths); with
// UNBLOCKINGAPI_KEY set it also performs live fetches that cost credits.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const key = process.env.UNBLOCKINGAPI_KEY ?? "";
let failures = 0;
const check = (label, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
};

async function connect(env) {
  const client = new Client({ name: "smoke", version: "0.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    env: { ...process.env, ...env },
    stderr: "pipe",
  });
  await client.connect(transport);
  return client;
}

// A render can take ~170s; the SDK's default 60s request timeout would cut it.
const LIVE = { timeout: 200_000 };

const text = (r) => r.content?.map((c) => c.text ?? "").join("\n") ?? "";

// --- 1. No key: server starts, tools listed, fetch fails cleanly -------------
// An empty config dir, so a key saved by `login` on this machine is not used.
const noSavedKey = { XDG_CONFIG_HOME: mkdtempSync(join(tmpdir(), "uba-smoke-")) };
{
  const c = await connect({ UNBLOCKINGAPI_KEY: "", ...noSavedKey });
  const instructions = c.getInstructions();
  check("server instructions present", !!instructions && instructions.includes("render_reason") && instructions.includes("25 when a browser ran") && !/\bparse\b|find_templates/.test(instructions));
  const { tools } = await c.listTools();
  const names = tools.map((t) => t.name).sort();
  // Data tools (google_search, …) come from the API's live list (GET /apis), so
  // they vary: the fixed tools must be there, and every other one a data tool.
  const fixed = names.filter((n) => !/^google_[a-z_]+$/.test(n));
  check("tools (sign_in offered without a key)", JSON.stringify(fixed) === JSON.stringify(["get_build_guide", "sign_in", "unblock_fetch"]), names.join(","));
  const dataTools = names.filter((n) => !fixed.includes(n));
  const search = tools.find((t) => t.name === "google_search");
  check(
    "data tools from the live list (google_search takes q)",
    dataTools.length === 0 || (search && search.inputSchema.required?.includes("q") && /credits per successful call/.test(search.description)),
    dataTools.join(",") || "none live",
  );
  check("find_templates is gone", !names.includes("find_templates"));
  const fetchTool = tools.find((t) => t.name === "unblock_fetch");
  const props = Object.keys(fetchTool.inputSchema.properties).sort();
  check(
    "unblock_fetch params",
    ["detect_ms", "location", "max_age", "max_chars", "render", "settle_ms", "url", "wait_for", "wait_rules"].every((p) => props.includes(p)),
    props.join(","),
  );
  check("no parse or template param", !props.includes("parse") && !props.includes("template"));
  check("no legacy params", !props.some((p) => ["wait", "block_assets", "remove_scripts"].includes(p)));
  check("annotations read-only", fetchTool.annotations?.readOnlyHint === true);

  const r = await c.callTool({ name: "unblock_fetch", arguments: { url: "https://example.com" } });
  check(
    "no key → isError pointing at sign_in and UNBLOCKINGAPI_KEY",
    r.isError === true && text(r).includes("sign_in") && text(r).includes("UNBLOCKINGAPI_KEY"),
    text(r).slice(0, 90),
  );
  await c.close();
}

// --- 1b. Schema / guides (same process, still no key) ------------------------
{
  const c = await connect({ UNBLOCKINGAPI_KEY: "", ...noSavedKey });
  const bad = await c.callTool({ name: "unblock_fetch", arguments: { url: "not a url" } });
  check("invalid url rejected by schema", bad.isError === true, text(bad).slice(0, 80));

  const g = await c.callTool({ name: "get_build_guide", arguments: { topic: "rank-tracker" } });
  check("get_build_guide returns a recipe", !g.isError && text(g).includes("## Fetching") && text(g).includes("Other guides"), text(g).split("\n")[0]);
  const ga = await c.callTool({ name: "get_build_guide", arguments: { topic: "api" } });
  check("get_build_guide api covers the REST call", !ga.isError && text(ga).includes("api.unblockingapi.com/unblock") && text(ga).includes("X-Api-Key"));
  check("get_build_guide api covers extracting data, without parse", text(ga).includes("## Extracting data from the page") && !/parse: true|parse_error/.test(text(ga)));
  check("no templates guide", !text(ga).includes("- templates:"));
  const gt = await c.callTool({ name: "get_build_guide", arguments: { topic: "templates" } });
  check("templates topic refused", gt.isError === true, text(gt).slice(0, 80));
  await c.close();
}

// --- 2. Bad key: 401 surfaced ------------------------------------------------
{
  const c = await connect({ UNBLOCKINGAPI_KEY: "sk_invalid_smoke_key" });
  const r = await c.callTool({ name: "unblock_fetch", arguments: { url: "https://example.com" } });
  check("bad key → 401 message", r.isError === true && text(r).includes("401"), text(r).slice(0, 80));
  await c.close();
}

// --- 3. Live (only with a real key) -----------------------------------------
if (key) {
  const c = await connect({ UNBLOCKINGAPI_KEY: key });
  // max_age must be sent on the priming request too: only opted-in traffic populates the cache.
  const r1 = await c.callTool({ name: "unblock_fetch", arguments: { url: "https://example.com", max_age: 120 } }, undefined, LIVE);
  const m1 = text(r1);
  check("live plain fetch succeeded", !r1.isError && m1.includes('"status": "succeeded"'), m1.slice(0, 120).replace(/\n/g, " "));
  check("live plain fetch has HTML body", m1.includes("<title>Example Domain</title>"));
  check("live fetch says why it chose its mode", m1.includes('"render_reason"'));

  const r2 = await c.callTool({ name: "unblock_fetch", arguments: { url: "https://example.com", max_age: 120 } }, undefined, LIVE);
  check("live max_age cache hit", !r2.isError && text(r2).includes('"cached": true'), text(r2).slice(0, 120).replace(/\n/g, " "));

  const r3 = await c.callTool({ name: "unblock_fetch", arguments: { url: "https://example.com", render: true, wait_for: "h1", wait_state: "nonempty", settle_ms: 3000 } }, undefined, LIVE);
  check("live render with wait_for + wait_state", !r3.isError && text(r3).includes('"render": true') && text(r3).includes('"readiness"'), text(r3).slice(0, 120).replace(/\n/g, " "));

  // A re-read with select narrows the page already fetched: no new request, no credit.
  const r4 = await c.callTool({ name: "unblock_fetch", arguments: { url: "https://example.com", format: "html", select: "h1" } }, undefined, LIVE);
  check("live re-read with select is free", !r4.isError && text(r4).includes('"reused_fetch": true') && text(r4).includes('"credits_used": 0'), text(r4).slice(0, 160).replace(/\n/g, " "));
  await c.close();
} else {
  console.log("SKIP  live fetches (set UNBLOCKINGAPI_KEY to run them; they cost credits)");
}

console.log(failures ? `\n${failures} failure(s)` : "\nall good");
process.exit(failures ? 1 : 0);
