import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer, NO_PLAN_NOTICE, PlanCheck, VERSION } from "../src/server.js";
import { UnblockingApiClient, UnblockingApiError, type ApiResult, type MeInfo, type UnblockParams } from "../src/client.js";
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
    "wait_state", "scroll_steps", "wait_min_ms", "max_age", "format", "select", "fresh", "max_chars"]) {
    assert.ok(p in (fetchTool.inputSchema.properties ?? {}), `unblock_fetch.${p}`);
  }
  assert.ok(!("template" in (fetchTool.inputSchema.properties ?? {})), "unblock_fetch.template is gone");
  assert.ok(!("parse" in (fetchTool.inputSchema.properties ?? {})), "unblock_fetch.parse is not offered");
  // Nothing the model reads mentions templates, parse, parsers or structured JSON from us.
  assert.doesNotMatch(JSON.stringify(tools) + (client.getInstructions() ?? ""), /find_templates|templates?\b|\bparse\b|\bparsers?\b|structured|adds 5|plus 5/i);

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
  // Every other file that carries the version.
  const json = async (path: string) => JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"));
  const lock = await json("../package-lock.json");
  assert.equal(lock.version, VERSION, "package-lock.json");
  assert.equal(lock.packages[""].version, VERSION, "package-lock.json packages[\"\"]");
  assert.equal((await json("../.cursor-plugin/marketplace.json")).metadata.version, VERSION, ".cursor-plugin/marketplace.json");
  assert.equal((await json("../plugins/cursor/.cursor-plugin/plugin.json")).version, VERSION, "plugins/cursor plugin.json");
  const changelog = await readFile(new URL("../CHANGELOG.md", import.meta.url), "utf8");
  assert.match(changelog.match(/^## .*$/m)?.[0] ?? "", new RegExp(`^## ${VERSION.replaceAll(".", "\\.")} `), "the newest CHANGELOG section is this version, dated");
  assert.equal(serverJson.name, pkg.mcpName);

  // Tools removed in 0.4.0, and templates (gone in 0.10.0), must not come back in any published text.
  // (google_search came back in 0.13.0 as a data tool; the listings describe the data tools in general terms.)
  const published = JSON.stringify([pkg.description, pkg.keywords, serverJson.description, plugin.description, plugin.keywords, market.plugins[0].description]);
  assert.doesNotMatch(published, /list_templates|idealista_property|ahrefs_website_authority|serp|template/i);
  // The listings say the server has data tools, and the MCP Registry caps its description at 100 characters.
  for (const text of [pkg.description, serverJson.description, plugin.description, market.plugins[0].description]) assert.match(text, /search, news.*JSON/);
  assert.ok(serverJson.description.length <= 100, `server.json description is ${serverJson.description.length} characters`);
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
  assert.match(instructions, /max_age .* a hit costs 1 credit/);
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
    api.me = async () => ({ subscribed: true });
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

// --- what reaches the API, and what comes back ------------------------------------

function result(extra: Partial<ApiResult> = {}): ApiResult {
  return {
    job_id: "j", url: "https://example.com/", status: "succeeded", http_response_code: 200, response_time_ms: 1,
    render: false, location: null, response_format: "html", response: "<h1>Hello</h1><p>page</p>", ...extra,
  };
}

/** A server whose API answers `answer`; records what reached the API, and the JSON body the client sent. */
async function withApi(answer: (p: UnblockParams) => ApiResult, me: () => Promise<MeInfo> = async () => ({ subscribed: true })) {
  const api = new UnblockingApiClient({ apiKey: `k-${Math.random()}` });
  const calls: UnblockParams[] = [];
  let meCalls = 0;
  api.unblock = async (p) => {
    calls.push(p);
    return answer(p);
  };
  api.me = () => {
    meCalls++;
    return me();
  };
  const server = createServer(api);
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (args: Record<string, unknown>) => {
    const res = await client.callTool({ name: "unblock_fetch", arguments: args });
    return { isError: res.isError, text: (res.content as { text: string }[]).map((c) => c.text).join("\n") };
  };
  return { calls, call, meCalls: () => meCalls, close: () => client.close() };
}

test("only fetch options reach the request body: no parse, no reading options", async () => {
  const original = globalThis.fetch;
  let sent: Record<string, unknown> | undefined;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).endsWith("/me")) return new Response(JSON.stringify({ subscribed: true }), { status: 200 });
    sent = JSON.parse(String(init?.body));
    return new Response(JSON.stringify(result()), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  try {
    const server = createServer(new UnblockingApiClient({ apiKey: "k-body" }));
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    // A client that still sends parse (an older prompt) has it dropped, not forwarded.
    await client.callTool({ name: "unblock_fetch", arguments: { url: "https://example.com/body", parse: true, location: "us", format: "html", select: "h1" } });
    await client.close();
    assert.deepEqual(sent, { url: "https://example.com/body", location: "us" });
  } finally {
    globalThis.fetch = original;
  }
});

test("a URL that answers JSON is returned whole, and select does not apply", async () => {
  const api = await withApi(() => result({ response_format: "json", response: { results: [{ position: 1, title: "A" }] } }));
  const { isError, text } = await api.call({ url: "https://api.example.com/items", select: "h1" });
  await api.close();
  assert.ok(!isError);
  assert.match(text, /"response_format": "json"/);
  assert.match(text, /"position": 1/);
  assert.match(text, /This URL answered with JSON, not a page/);
  assert.doesNotMatch(text, /Nothing on the page matches/);
});

test("a Markdown response from the API is passed through, not converted again", async () => {
  const api = await withApi(() => result({ response_format: "markdown", response: "# Title\n\n**bold** <not a tag>" }));
  const { isError, text } = await api.call({ url: "https://example.com/md", select: "h1" });
  await api.close();
  assert.ok(!isError);
  assert.match(text, /"response_format": "markdown"/);
  assert.match(text, /\*\*bold\*\* <not a tag>/);
  assert.doesNotMatch(text, /"select"/);
});

test("parse fields in an API response are tolerated and not shown", async () => {
  const api = await withApi(() => ({ ...result(), parse: "unavailable", parse_error: true, api_name: "shop" }) as ApiResult);
  const { isError, text } = await api.call({ url: "https://example.com/u" });
  await api.close();
  assert.ok(!isError);
  assert.match(text, /# Hello/);
  assert.doesNotMatch(text, /parse|parser|api_name/i);
});

test("a re-read with other reading options reuses the fetch; other fetch options do not", async () => {
  const api = await withApi(() => result());
  await api.call({ url: "https://example.com/k" });
  const again = await api.call({ url: "https://example.com/k", format: "html", max_chars: 2000 });
  assert.equal(api.calls.length, 1, "format and max_chars only change the reading");
  assert.match(again.text, /"reused_fetch": true/);

  await api.call({ url: "https://example.com/k", location: "de" });
  assert.equal(api.calls.length, 2, "another location is another fetch");
  await api.close();
});

test("the page cache key ignores argument order", () => {
  assert.equal(PageCache.key("k", { url: "u", location: "us", render: true }), PageCache.key("k", { render: true, location: "us", url: "u" }));
  assert.notEqual(PageCache.key("k", { url: "u", location: "us" }), PageCache.key("k", { url: "u" }));
});

// --- credits_used and the subscribe notice ------------------------------------

/** Runs `fn` with globalThis.fetch answering every request with `answer`. */
async function withFetch<T>(answer: (url: string, init?: RequestInit) => Response, fn: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => answer(String(input), init)) as typeof fetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
}

test("credits_used comes from the JSON field, else the X-Credits-Used header", async () => {
  const api = new UnblockingApiClient({ apiKey: "k-credits" });
  const fromJson = await withFetch(
    () => new Response(JSON.stringify(result({ credits_used: 30 })), { status: 200, headers: { "X-Credits-Used": "9" } }),
    () => api.unblock({ url: "https://example.com/" }),
  );
  assert.equal(fromJson.credits_used, 30);
  const fromHeader = await withFetch(
    () => new Response(JSON.stringify(result()), { status: 200, headers: { "X-Credits-Used": "25" } }),
    () => api.unblock({ url: "https://example.com/" }),
  );
  assert.equal(fromHeader.credits_used, 25);
  const neither = await withFetch(() => new Response(JSON.stringify(result()), { status: 200 }), () => api.unblock({ url: "https://example.com/" }));
  assert.equal(neither.credits_used, null);
});

test("credits_used is in the tool output, and 0 on a free re-read", async () => {
  const api = await withApi(() => result({ credits_used: 25 }));
  const first = await api.call({ url: "https://example.com/c" });
  assert.match(first.text, /"credits_used": 25/);
  const again = await api.call({ url: "https://example.com/c", format: "html" });
  assert.match(again.text, /"reused_fetch": true/);
  assert.match(again.text, /"credits_used": 0/);
  await api.close();
});

test("402 and 429 show the API's own text", async () => {
  const api = new UnblockingApiClient({ apiKey: "k-402" });
  const refusal = (status: number, error?: string) =>
    withFetch(
      (url) => (url.endsWith("/me") ? new Response(JSON.stringify({ subscribed: false }), { status: 200 }) : new Response(JSON.stringify(error ? { error } : {}), { status })),
      () => api.unblock({ url: "https://example.com/" }).then(() => assert.fail("expected a refusal"), (e: UnblockingApiError) => e),
    );
  const outOf = "Out of credits for this billing month. Upgrade or renew early at https://app.unblockingapi.com/billing";
  assert.equal((await refusal(402, outOf)).message, `${outOf} (HTTP 402).`);
  // No text from the API: /me says there is no plan.
  assert.equal(
    (await refusal(402)).message,
    "Your UnblockingAPI account has no active plan. Subscribe at https://app.unblockingapi.com/billing (HTTP 402).",
  );
  // A 429 without a text still says what it is, once.
  assert.equal(
    (await refusal(429)).message,
    "Too many concurrent requests for your plan. Upgrade at https://app.unblockingapi.com/billing (HTTP 429). Wait for an in-flight request to finish, then retry.",
  );
  const provisioning = "Credits are still provisioning. Retry in a few seconds.";
  assert.equal((await refusal(402, provisioning)).message, `${provisioning} (HTTP 402).`);
  const plain = "Too many concurrent requests (your plan allows 25 in flight). Upgrade at https://app.unblockingapi.com/billing";
  assert.match((await refusal(429, plain)).message, /allows 25 in flight\)\. Upgrade at .* \(HTTP 429\)\. Wait for an in-flight request/);
});

test("an account without a plan is told so on the first tool call only", async () => {
  const api = await withApi(() => result(), async () => ({ subscribed: false, plan: null, credits: 0 }));
  const first = await api.call({ url: "https://example.com/n1" });
  assert.ok(first.text.startsWith(NO_PLAN_NOTICE), first.text);
  const second = await api.call({ url: "https://example.com/n2" });
  assert.ok(!second.text.includes(NO_PLAN_NOTICE));
  assert.equal(api.meCalls(), 1, "/me is asked once per key");
  await api.close();
});

test("an account without a plan that still has credits gets no notice", async () => {
  const api = await withApi(() => result(), async () => ({ subscribed: false, plan: null, credits: 480 }));
  const out = await api.call({ url: "https://example.com/n3" });
  assert.ok(!out.text.includes(NO_PLAN_NOTICE), out.text);
  await api.close();
});

test("a subscribed account gets no notice, and a failing /me never fails the call", async () => {
  const ok = await withApi(() => result(), async () => ({ subscribed: true, plan: "hobby" }));
  assert.ok(!(await ok.call({ url: "https://example.com/s" })).text.includes(NO_PLAN_NOTICE));
  await ok.close();

  const broken = await withApi(() => result(), async () => {
    throw new UnblockingApiError("GET /me failed (HTTP 500).", 500);
  });
  const res = await broken.call({ url: "https://example.com/b" });
  assert.ok(!res.isError);
  assert.ok(!res.text.includes(NO_PLAN_NOTICE));
  await broken.call({ url: "https://example.com/b2" });
  assert.equal(broken.meCalls(), 2, "a failed /me is asked again on the next call");
  await broken.close();
});

/** A server over the real client, with globalThis.fetch answered by `answer`. */
async function withServerOverFetch<T>(key: string, answer: (url: string) => Response, fn: (client: Client) => Promise<T>): Promise<T> {
  return withFetch(answer, async () => {
    const server = createServer(new UnblockingApiClient({ apiKey: key }));
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    try {
      return await fn(client);
    } finally {
      await client.close();
    }
  });
}

const textOf = (res: unknown) => ((res as { content: { text: string }[] }).content).map((c) => c.text).join("\n");

test("a browser-capacity 429 is a failed result body, and its text reaches the tool output", async () => {
  // What the API sends: a result (it has `status`), not a bare {error}.
  const busy = "Browser capacity for your plan is busy. Retry shortly, or upgrade at https://app.unblockingapi.com/billing";
  const body = result({ status: "failed", http_response_code: 429, render: true, error: busy, response: undefined, credits_used: 0 });
  const answer = (url: string) =>
    url.endsWith("/me")
      ? new Response(JSON.stringify({ subscribed: true }), { status: 200 })
      : new Response(JSON.stringify(body), { status: 429, headers: { "X-Credits-Used": "0" } });

  const direct = await withFetch(answer, () => new UnblockingApiClient({ apiKey: "k-busy" }).unblock({ url: "https://example.com/" }));
  assert.equal(direct.status, "failed");
  assert.equal(direct.error, busy);
  assert.equal(direct.credits_used, 0);

  await withServerOverFetch("k-busy-tool", answer, async (client) => {
    const res = await client.callTool({ name: "unblock_fetch", arguments: { url: "https://example.com/busy", render: true } });
    assert.equal(res.isError, true);
    const text = textOf(res);
    assert.ok(text.startsWith(`Request failed: ${busy}`), text);
    assert.match(text, /"http_response_code": 429/);
    assert.match(text, /"credits_used": 0/);
  });
});

test("the instructions and the tool description state the real costs", async () => {
  const server = createServer(new UnblockingApiClient({ apiKey: "" }));
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const { tools } = await client.listTools();
  const description = tools.find((t) => t.name === "unblock_fetch")!.description ?? "";
  for (const text of [client.getInstructions() ?? "", description]) {
    assert.match(text, /1 when no browser was needed \(non-rendered\), 25 when a browser ran \(rendered\)/);
    assert.doesNotMatch(text, /adds 5|plus 5|\bparse\b/i);
    assert.match(text, /Failures are free/);
    assert.doesNotMatch(text, /costs 1 credit per successful fetch|every successful fetch costs 1 credit|standard page|premium domain/i);
  }
  assert.match(client.getInstructions() ?? "", /HTTP 402 .*no active plan.*HTTP 429/s);
  await client.close();
});

test("the scroll note on a rendered page says what following it costs", async () => {
  const api = await withApi(() => result({ render: true, credits_used: 25 }));
  const { text } = await api.call({ url: "https://example.com/feed" });
  assert.match(text, /Captured without scrolling\..*25 credits/s);
  await api.close();
});

test("a 402 for no plan carries the API's text once, without the notice on top", async () => {
  const refusal = "No active plan. Subscribe at https://app.unblockingapi.com/billing";
  const api = await withApi(
    () => {
      throw new UnblockingApiError(`${refusal} (HTTP 402).`, 402);
    },
    async () => ({ subscribed: false, plan: null, credits: 0 }),
  );
  const res = await api.call({ url: "https://example.com/np" });
  assert.equal(res.isError, true);
  assert.equal(res.text, `${refusal} (HTTP 402).`);
  await api.close();
});

test("get_build_guide carries the notice too", async () => {
  await withServerOverFetch(
    "k-guide",
    (url) => (url.endsWith("/me") ? new Response(JSON.stringify({ subscribed: false }), { status: 200 }) : new Response("{}", { status: 500 })),
    async (client) => {
      const text = textOf(await client.callTool({ name: "get_build_guide", arguments: { topic: "api" } }));
      assert.ok(text.startsWith(NO_PLAN_NOTICE), text.slice(0, 200));
    },
  );
});

test("the plan is asked again once the check has aged out", async () => {
  const api = new UnblockingApiClient({ apiKey: "k-ttl" });
  let asked = 0;
  api.me = async () => {
    asked++;
    return { subscribed: false };
  };
  const ok = async () => ({ content: [{ type: "text" as const, text: "page" }] });
  const check = new PlanCheck(20);
  assert.equal((await check.wrap(api, ok)).content[0].text, NO_PLAN_NOTICE);
  assert.equal((await check.wrap(api, ok)).content[0].text, "page", "inside the window: no second notice");
  await new Promise((done) => setTimeout(done, 40));
  assert.equal((await check.wrap(api, ok)).content[0].text, NO_PLAN_NOTICE, "after the window: asked and told again");
  assert.equal(asked, 2);
});
