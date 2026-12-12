import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createServer } from "../src/server.js";
import { UnblockingApiClient, type DataApiEntry } from "../src/client.js";
import { DataApiCatalog, syncDataApiTools, toolName } from "../src/data-apis.js";

const SEARCH: DataApiEntry = {
  slug: "google-search",
  title: "Google Search",
  description: "Google web results for a query.",
  credits: 15,
  params: [
    { name: "q", type: "string", required: true, description: "What to search for.", max_length: 2048 },
    { name: "country", type: "string", default: "us", description: "Two-letter country code." },
    { name: "page", type: "integer", default: 1, min: 1, max: 10, description: "Result page." },
  ],
};
const NEWS: DataApiEntry = { ...SEARCH, slug: "google-news", title: "Google News", params: [SEARCH.params[0]] };

/** Runs `fn` with globalThis.fetch answering with `answer`; records the requests. */
async function withFetch<T>(answer: (url: string, init?: RequestInit) => Response, fn: (calls: { url: string; init?: RequestInit }[]) => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  const calls: { url: string; init?: RequestInit }[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return answer(String(input), init);
  }) as typeof fetch;
  try {
    return await fn(calls);
  } finally {
    globalThis.fetch = original;
  }
}

async function connect(apis: DataApiEntry[], apiKey = "k-data") {
  const server = createServer(new UnblockingApiClient({ apiKey, baseUrl: "https://api.test" }), { dataApis: apis });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return { server, client };
}

const me = () => new Response(JSON.stringify({ subscribed: true }), { status: 200 });

test("each live data API is its own tool, with the API's parameters", async () => {
  const { client } = await connect([SEARCH, NEWS]);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ["get_build_guide", "google_news", "google_search", "unblock_fetch"]);
  const search = tools.find((t) => t.name === "google_search")!;
  assert.deepEqual(search.inputSchema.required, ["q"]);
  assert.deepEqual(Object.keys(search.inputSchema.properties ?? {}), ["q", "country", "page"]);
  const page = (search.inputSchema.properties as Record<string, { type: string; minimum: number; maximum: number; description: string }>).page;
  assert.equal(page.type, "integer");
  assert.equal(page.maximum, 10);
  assert.match(page.description, /Default: 1/);
  assert.match(search.description ?? "", /15 credits per successful call; failed calls and calls without results are free/);
  assert.match(client.getInstructions() ?? "", /google_search \(Google Search, 15 credits\)/);
  await client.close();
});

test("without live APIs there are no data tools and the instructions do not mention them", async () => {
  const { client } = await connect([]);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ["get_build_guide", "unblock_fetch"]);
  assert.doesNotMatch(client.getInstructions() ?? "", /Data tools/);
  await client.close();
});

test("a call posts the parameters with the caller's key and returns the JSON and its credits", async () => {
  const { client } = await connect([SEARCH]);
  await withFetch(
    (url) =>
      url.endsWith("/me")
        ? me()
        : new Response(JSON.stringify({ job_id: "j1", api: "google-search", status: "succeeded", credits_used: 15, response_time_ms: 812, response: { organic: [{ position: 1, title: "Espresso", url: "https://e.test/" }] } }), { status: 200 }),
    async (calls) => {
      const res = (await client.callTool({ name: "google_search", arguments: { q: "espresso machine", page: 2 } })) as { isError?: boolean; content: { text: string }[] };
      assert.ok(!res.isError, res.content[0].text);
      assert.match(res.content[0].text, /^Google Search: succeeded · credits_used: 15 · 812 ms/);
      assert.match(res.content[0].text, /"title": "Espresso"/);
      const call = calls.find((c) => c.url === "https://api.test/apis/google-search")!;
      assert.equal(call.init?.method, "POST");
      assert.equal((call.init?.headers as Record<string, string>)["X-Api-Key"], "k-data");
      assert.deepEqual(JSON.parse(String(call.init?.body)), { q: "espresso machine", page: 2 });
    },
  );
  await client.close();
});

test("a failed or empty call is an error the model reads, marked free", async () => {
  const { client } = await connect([SEARCH]);
  await withFetch(
    (url) =>
      url.endsWith("/me")
        ? me()
        : new Response(JSON.stringify({ api: "google-search", status: "failed", credits_used: 0, error: "No results for these parameters. Empty answers are free; try other parameters." }), { status: 404 }),
    async () => {
      const res = (await client.callTool({ name: "google_search", arguments: { q: "zzzz" } })) as { isError?: boolean; content: { text: string }[] };
      assert.equal(res.isError, true);
      assert.match(res.content[0].text, /No results for these parameters.*Not charged \(credits_used: 0\)/);
    },
  );
  await client.close();
});

test("a bad parameter's 422 and an API that went away come back as plain errors", async () => {
  const { client } = await connect([SEARCH]);
  await withFetch(
    (url) => (url.endsWith("/me") ? me() : new Response(JSON.stringify({ error: "country must be two letters" }), { status: 422 })),
    async () => {
      const res = (await client.callTool({ name: "google_search", arguments: { q: "x", country: "usa" } })) as { isError?: boolean; content: { text: string }[] };
      assert.equal(res.isError, true);
      assert.match(res.content[0].text, /country must be two letters \(HTTP 422\)/);
    },
  );
  await withFetch(
    (url) => (url.endsWith("/me") ? me() : new Response(JSON.stringify({ error: "No such API" }), { status: 404 })),
    async () => {
      const res = (await client.callTool({ name: "google_search", arguments: { q: "x" } })) as { isError?: boolean; content: { text: string }[] };
      assert.equal(res.isError, true);
      assert.match(res.content[0].text, /not available right now/);
    },
  );
  await client.close();
});

test("the model's arguments are checked against the API's limits before any call", async () => {
  const { client } = await connect([SEARCH]);
  await withFetch(
    () => me(),
    async (calls) => {
      const res = (await client.callTool({ name: "google_search", arguments: { q: "x", page: 11 } })) as { isError?: boolean };
      assert.equal(res.isError, true);
      assert.equal(calls.filter((c) => c.url.includes("/apis/")).length, 0);
    },
  );
  await client.close();
});

test("the catalog is fetched keyless, reused for its TTL, and kept when a refresh fails", async () => {
  let now = 0;
  let fail = false;
  let fetches = 0;
  const catalog = new DataApiCatalog(async () => {
    fetches++;
    if (fail) throw new Error("down");
    return [SEARCH];
  }, 1000, () => now);
  assert.deepEqual((await catalog.get()).map((a) => a.slug), ["google-search"]);
  now = 500;
  await catalog.get();
  assert.equal(fetches, 1);
  now = 1500;
  fail = true;
  assert.deepEqual((await catalog.get()).map((a) => a.slug), ["google-search"]);
  assert.equal(fetches, 2);

  await withFetch(
    () => new Response(JSON.stringify({ apis: [SEARCH] }), { status: 200 }),
    async (calls) => {
      const apis = await new UnblockingApiClient({ apiKey: "", baseUrl: "https://api.test" }).listApis();
      assert.equal(apis[0].slug, "google-search");
      assert.equal(calls[0].url, "https://api.test/apis");
      assert.equal((calls[0].init?.headers as Record<string, string>)["X-Api-Key"], undefined);
    },
  );
});

test("a long-lived server adds APIs that go live and removes ones that stop", async () => {
  const api = new UnblockingApiClient({ apiKey: "k", baseUrl: "https://api.test" });
  const server = createServer(api);
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const tools = new Map<string, RegisteredTool>();
  const versions = new Map<string, string>();
  const names = async () => (await client.listTools()).tools.map((t) => t.name).filter((n) => n.startsWith("google")).sort();

  syncDataApiTools(server, api, [SEARCH], tools, versions);
  assert.deepEqual(await names(), ["google_search"]);
  syncDataApiTools(server, api, [SEARCH, NEWS], tools, versions);
  assert.deepEqual(await names(), ["google_news", "google_search"]);
  syncDataApiTools(server, api, [NEWS], tools, versions);
  assert.deepEqual(await names(), ["google_news"]);
  await client.close();
});

test("tool names: slug in snake_case; a slug that would take a fixed tool's name is skipped", async () => {
  assert.equal(toolName("google-places"), "google_places");
  const { client } = await connect([{ ...SEARCH, slug: "unblock-fetch" }]);
  const { tools } = await client.listTools();
  assert.equal(tools.filter((t) => t.name === "unblock_fetch").length, 1);
  await client.close();
});
