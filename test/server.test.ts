import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer, VERSION } from "../src/server.js";
import { UnblockingApiClient, type ApiResult, type UnblockParams } from "../src/client.js";
import { GUIDE_TOPICS } from "../src/guides.js";
import { PageCache } from "../src/page.js";

test("registers exactly unblock_fetch and get_build_guide (find_templates is gone)", async () => {
  const server = createServer(new UnblockingApiClient({ apiKey: "" }));
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);

  assert.equal(client.getServerVersion()?.version, VERSION);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ["get_build_guide", "unblock_fetch"]);

  const fetchTool = tools.find((t) => t.name === "unblock_fetch")!;
  assert.deepEqual(fetchTool.inputSchema.required, ["url"]);
  for (const p of ["url", "render", "location", "wait_for", "settle_ms", "wait_rules", "detect_ms",
    "wait_state", "scroll_steps", "wait_min_ms", "max_age", "parse", "format", "select", "fresh", "max_chars"]) {
    assert.ok(p in (fetchTool.inputSchema.properties ?? {}), `unblock_fetch.${p}`);
  }
  assert.ok(!("template" in (fetchTool.inputSchema.properties ?? {})), "unblock_fetch.template is gone");
  assert.equal((fetchTool.inputSchema.properties!.parse as { type?: string }).type, "boolean");
  assert.doesNotMatch(JSON.stringify(tools) + (client.getInstructions() ?? ""), /find_templates|templates?\b/i);

  const guide = tools.find((t) => t.name === "get_build_guide")!;
  assert.deepEqual(guide.inputSchema.required, ["topic"]);

  // The guides are read from guides/ next to the code: every topic must exist.
  const { GUIDE_TOPICS } = await import("../src/guides.js");
  for (const { topic } of GUIDE_TOPICS) {
    const res = await client.callTool({ name: "get_build_guide", arguments: { topic } });
    assert.ok(!res.isError, `guide ${topic}`);
  }

  await client.close();
});

test("server metadata stays in sync", async () => {
  const { readFile } = await import("node:fs/promises");
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const serverJson = JSON.parse(await readFile(new URL("../server.json", import.meta.url), "utf8"));
  const plugin = JSON.parse(await readFile(new URL("../plugins/claude/.claude-plugin/plugin.json", import.meta.url), "utf8"));
  const market = JSON.parse(await readFile(new URL("../.claude-plugin/marketplace.json", import.meta.url), "utf8"));

  assert.equal(pkg.version, VERSION);
  assert.equal(serverJson.version, VERSION);
  assert.equal(serverJson.packages[0].version, VERSION);
  assert.equal(plugin.version, VERSION);
  assert.equal(market.plugins[0].version, VERSION);
  assert.equal(serverJson.name, pkg.mcpName);

  // Tools removed in 0.4.0, and templates (gone in 0.10.0), must not come back in any published text.
  const published = JSON.stringify([pkg.description, pkg.keywords, serverJson.description, plugin.description, plugin.keywords, market.plugins[0].description]);
  assert.doesNotMatch(published, /google_search|google-search|list_templates|idealista_property|ahrefs_website_authority|serp|template/i);
});

test("the free re-read window is stated from the page cache's TTL, and max_age is not sold as free", async () => {
  const { PAGE_CACHE_TTL_MS } = await import("../src/page.js");
  const minutes = `${PAGE_CACHE_TTL_MS / 60_000} minutes`;
  const server = createServer(new UnblockingApiClient({ apiKey: "" }));
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const instructions = client.getInstructions() ?? "";
  assert.ok(instructions.includes(`within ${minutes} is free`), instructions);
  assert.match(instructions, /max_age .* still costs 1 credit/);
  const { tools } = await client.listTools();
  const fresh = tools.find((t) => t.name === "unblock_fetch")!.inputSchema.properties!.fresh as { description: string };
  assert.ok(fresh.description.includes(`last ${minutes}`), fresh.description);
  await client.close();
});

test("plugin skills bundle the current build guides", async () => {
  const { readFile } = await import("node:fs/promises");
  const bundled: Record<string, string[]> = {
    "build-app": ["api", "fetch-tuning"],
    "app-recipes": ["rank-tracker", "price-monitor", "listings-aggregator"],
  };
  const covered = Object.values(bundled).flat().sort();
  assert.deepEqual(covered, GUIDE_TOPICS.map((g) => g.topic).sort(), "every guide belongs to one skill");
  for (const [skill, topics] of Object.entries(bundled)) {
    for (const topic of topics) {
      const guide = await readFile(new URL(`../guides/${topic}.md`, import.meta.url), "utf8");
      const copy = await readFile(new URL(`../plugins/claude/skills/${skill}/references/${topic}.md`, import.meta.url), "utf8");
      assert.equal(copy, guide, `plugins/claude/skills/${skill}/references/${topic}.md is stale: copy guides/${topic}.md over it`);
    }
  }
});

test("an interactive verification is named by its vendor", async () => {
  const notesFor = async (vendor: string) => {
    const api = new UnblockingApiClient({ apiKey: "k" });
    api.unblock = async () =>
      ({
        job_id: "j", url: "https://example.com/", status: "succeeded", http_response_code: 200, response_time_ms: 1,
        render: true, location: null, response_format: "html", response: "<p>hi</p>",
        readiness: { status: "satisfied", verification: { vendor, status: "interactive" } },
      }) as unknown as Awaited<ReturnType<UnblockingApiClient["unblock"]>>;
    const server = createServer(api);
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const res = await client.callTool({ name: "unblock_fetch", arguments: { url: `https://example.com/${vendor}` } });
    await client.close();
    return (res.content as { text: string }[]).map((c) => c.text).join("\n");
  };
  assert.match(await notesFor("datadome"), /shows a DataDome check that needs a human/);
  assert.match(await notesFor("google"), /shows Google's bot check that needs a human/);
  assert.doesNotMatch(await notesFor("recaptcha"), /Turnstile/);
  assert.match(await notesFor("somethingnew"), /shows a bot check that needs a human/);
});

// --- parse ------------------------------------------------------------------

function result(extra: Partial<ApiResult> = {}): ApiResult {
  return {
    job_id: "j", url: "https://example.com/", status: "succeeded", http_response_code: 200, response_time_ms: 1,
    render: false, location: null, response_format: "html", response: "<h1>Hello</h1><p>page</p>", ...extra,
  };
}

/** A server whose API answers `answer`; records what reached the API, and the JSON body the client sent. */
async function withApi(answer: (p: UnblockParams) => ApiResult) {
  const api = new UnblockingApiClient({ apiKey: `k-${Math.random()}` });
  const calls: UnblockParams[] = [];
  api.unblock = async (p) => {
    calls.push(p);
    return answer(p);
  };
  const server = createServer(api);
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (args: Record<string, unknown>) => {
    const res = await client.callTool({ name: "unblock_fetch", arguments: args });
    return { isError: res.isError, text: (res.content as { text: string }[]).map((c) => c.text).join("\n") };
  };
  return { calls, call, close: () => client.close() };
}

test("parse reaches the request body", async () => {
  const original = globalThis.fetch;
  let sent: Record<string, unknown> | undefined;
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    sent = JSON.parse(String(init?.body));
    return new Response(JSON.stringify(result()), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  try {
    const server = createServer(new UnblockingApiClient({ apiKey: "k-body" }));
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    await client.callTool({ name: "unblock_fetch", arguments: { url: "https://example.com/body", parse: true, format: "html" } });
    await client.close();
    assert.deepEqual(sent, { url: "https://example.com/body", parse: true });
  } finally {
    globalThis.fetch = original;
  }
});

test("a parse result is returned as JSON with the parser named", async () => {
  const api = await withApi(() =>
    result({ response_format: "json", response: { results: [{ position: 1, title: "A" }] }, api_name: "google-search", template_version: 4 }),
  );
  const { isError, text } = await api.call({ url: "https://www.google.com/search?q=a", parse: true, select: "h1" });
  await api.close();
  assert.ok(!isError);
  assert.match(text, /"response_format": "json"/);
  assert.match(text, /"api_name": "google-search"/);
  assert.match(text, /"position": 1/);
  assert.match(text, /select and format apply to pages, not to structured JSON/);
  assert.doesNotMatch(text, /Nothing on the page matches/);
});

test("parse unavailable: a short note, and the page as usual", async () => {
  const api = await withApi(() => result({ parse: "unavailable" }));
  const { isError, text } = await api.call({ url: "https://example.com/u", parse: true });
  await api.close();
  assert.ok(!isError);
  assert.match(text, /"parse": "unavailable"/);
  assert.match(text, /No parser covers this site yet/);
  assert.match(text, /# Hello/);
});

test("parse_error: a note, and the page instead", async () => {
  const api = await withApi(() => result({ parse_error: true, api_name: "shop" }));
  const { text } = await api.call({ url: "https://example.com/e", parse: true });
  await api.close();
  assert.match(text, /"parse_error": true/);
  assert.match(text, /parser failed on this page/);
  assert.match(text, /# Hello/);
  assert.doesNotMatch(text, /No parser covers/);
});

test("parse is part of the free re-read key; parse: false is the same fetch as no parse", async () => {
  const api = await withApi((p) => (p.parse ? result({ response_format: "json", response: { ok: 1 } }) : result()));
  await api.call({ url: "https://example.com/k" });
  await api.call({ url: "https://example.com/k", parse: false, format: "html" });
  assert.equal(api.calls.length, 1, "parse: false reuses the plain fetch");
  assert.ok(!("parse" in api.calls[0]));

  const parsed = await api.call({ url: "https://example.com/k", parse: true });
  assert.equal(api.calls.length, 2, "parse: true is a different answer, so a new request");
  assert.equal(api.calls[1].parse, true);
  assert.match(parsed.text, /"response_format": "json"/);

  const again = await api.call({ url: "https://example.com/k", parse: true, max_chars: 2000 });
  assert.equal(api.calls.length, 2);
  assert.match(again.text, /"reused_fetch": true/);
  await api.close();
});

test("the page cache key ignores argument order", () => {
  assert.equal(PageCache.key("k", { url: "u", parse: true, render: true }), PageCache.key("k", { render: true, parse: true, url: "u" }));
  assert.notEqual(PageCache.key("k", { url: "u", parse: true }), PageCache.key("k", { url: "u" }));
});
