# @unblockingapi/mcp

Official [Model Context Protocol](https://modelcontextprotocol.io) server and
Claude Code plugin for [UnblockingAPI](https://unblockingapi.com). Gives AI
apps (Claude, Cursor, VS Code, Lovable, Replit, …) a real browser behind
rotating residential proxies: fetch bot-protected and JavaScript-heavy pages,
and get structured JSON for popular sites UnblockingAPI keeps a parser for.

**Hosted at `https://mcp.unblockingapi.com/mcp`** — add it as a connector and
sign in, no install. Or run it locally with `npx -y @unblockingapi/mcp`.

## Tools

| Tool | What it does | Cost |
| --- | --- | --- |
| `unblock_fetch` | Fetch public web pages that block simple requests, and get clean Markdown or HTML back. Picks plain HTTP or a real browser per site by itself; pass `parse: true` to get structured JSON for popular sites. Optionally narrowed with a CSS `select`. | 1 credit per success; re-reading the same fetch is free |
| `get_build_guide` | Guides for building apps on the REST API with plain HTTP: API reference, structured data with `parse`, getting complete pages, and recipes (rank tracker, listings aggregator, price monitor). | free |

Failed requests are free. The server's instructions, tool descriptions and the
notes in each response steer the agent: let the API choose plain fetch or
browser, ask for `parse: true` when it wants data from a known site, scroll or
wait when content is missing, and read the build guide before writing code that
calls the API.

### Structured data

UnblockingAPI keeps parsers for popular sites (search engines, marketplaces, …)
and coverage grows. Pass `parse: true` and the result is JSON whenever one covers
the URL; there is nothing to look up first.

```
unblock_fetch(url: "https://www.google.com/search?q=…", parse: true) → JSON results
unblock_fetch(url: "https://some-small-shop.example/", parse: true)  → the page, with parse: "unavailable"
```

When no parser covers the URL, the page comes back as usual with
`parse: "unavailable"` in the metadata; when a parser fails because the site
changed, the page comes back with `parse_error: true` rather than an error.
`parse` never changes how the page is fetched or what it costs.

### API endpoints behind the tools

| Tool | Calls | Key |
| --- | --- | --- |
| `unblock_fetch` | `POST https://api.unblockingapi.com/unblock` (JSON body; `parse: true` asks for structured data) | `X-Api-Key` |
| `get_build_guide` | nothing: the guides ship in the package (`guides/`) | none |

### Removed tools

Older versions, and listings copied from them, mention tools that no longer
exist. Installs of those versions keep working.

| Old tool | Removed in | Use instead |
| --- | --- | --- |
| `find_templates` (and `unblock_fetch`'s `template` argument) | 0.10.0 | `unblock_fetch(url, parse: true)` |
| `google_search` | 0.4.0 | `unblock_fetch(url: "https://www.google.com/search?q=…", parse: true)` |
| `list_templates` | 0.4.0 | `unblock_fetch(url, parse: true)` |
| `idealista_property` | 0.3.0 | `unblock_fetch(url, parse: true)` |
| `ahrefs_website_authority` | before 0.2.0 (never on npm) | `unblock_fetch(url)` |

## Setup

You need an UnblockingAPI account — sign up at <https://unblockingapi.com> (500
free credits once you confirm your email, no card). Then pick one:

1. **[Hosted server](#hosted-server)** — paste one URL into your app and sign in.
   Nothing to install, no key to copy. Recommended for most apps.
2. **[Claude Code plugin](#claude-code-plugin)** — the hosted server plus a skill
   and a setup command, signed in with your account.
3. **[Run it locally](#run-it-locally)** — the same server over stdio with `npx`,
   for those who prefer to run it themselves.

### Hosted server

```
https://mcp.unblockingapi.com/mcp
```

Streamable HTTP. Apps that support MCP sign-in (OAuth) only need the URL: they
open an UnblockingAPI page where you sign in and click *Allow*. The app never
sees your key, and you can disconnect it any time under *Settings → Connected
apps* at app.unblockingapi.com. Apps without sign-in send your key as
`Authorization: Bearer <key>` (or `X-Api-Key: <key>`).

| App | How | Guide |
| --- | --- | --- |
| Claude.ai, Claude Desktop | *Customize → Connectors → + Add → Add custom connector*, paste the URL, *Connect* | [unblockingapi.com/tools/claude](https://unblockingapi.com/tools/claude) |
| Cursor | One-click link, or `"url"` in `~/.cursor/mcp.json`, then *Login* under Settings → MCP | [docs/cursor-setup.md](docs/cursor-setup.md) · [site](https://unblockingapi.com/tools/cursor) |
| VS Code (Copilot) | `code --add-mcp '{"name":"unblockingapi","type":"http","url":"https://mcp.unblockingapi.com/mcp"}'`, sign in on first use | [site](https://unblockingapi.com/tools/vscode) |
| Windsurf | `"serverUrl"` in the MCP config (Cascade → MCPs → Open MCP config file) | [site](https://unblockingapi.com/tools/windsurf) |
| Lovable | *Connectors → + → MCP server*, OAuth | [site](https://unblockingapi.com/tools/lovable) |
| Replit | *Integrations → MCP Servers → + Add MCP server*, *Test & save* | [site](https://unblockingapi.com/tools/replit) |
| Bolt | *Connectors → Manage connectors → Custom MCP server*, transport HTTP, MCP OAuth | [site](https://unblockingapi.com/tools/bolt) |
| Zed | `"url"` (+ `"headers"`) under `context_servers` | [site](https://unblockingapi.com/tools/zed) |
| Cline | Remote Servers tab, `"type": "streamableHttp"` + key header | [site](https://unblockingapi.com/tools/cline) |
| Gemini CLI / Antigravity | `gemini mcp add --transport http …` / `"serverUrl"` + key header | [site](https://unblockingapi.com/tools/gemini-cli) |
| Claude API | `mcp_servers` entry, your key as `authorization_token` | [site](https://unblockingapi.com/tools/claude-api) |
| n8n | MCP Client Tool, HTTP Streamable, Bearer Auth | [site](https://unblockingapi.com/tools/n8n) |

With a key instead of signing in:

```bash
# Claude Code
claude mcp add --transport http unblockingapi https://mcp.unblockingapi.com/mcp \
  --header "Authorization: Bearer your_api_key_here"
```

```json
{
  "mcpServers": {
    "unblockingapi": {
      "url": "https://mcp.unblockingapi.com/mcp",
      "headers": { "Authorization": "Bearer your_api_key_here" }
    }
  }
}
```

(Some apps name the URL key `serverUrl` or `httpUrl`; VS Code uses `servers`
with `"type": "http"`.) Agent frameworks: see
[Vercel AI SDK and LangChain](https://unblockingapi.com/guides/connect-ai-agent-frameworks-to-the-web).

### Claude Code plugin

The plugin connects Claude Code to the hosted server, signed in with your
account, and adds skills for reading pages and building on the API. In Claude Code:

```
/plugin marketplace add unblockingapi/mcp
/plugin install unblockingapi@unblockingapi-plugins
```

Then run `/mcp`, pick **unblockingapi** and choose **Authenticate** to sign in.
New to this? Run `/unblockingapi:setup` and Claude walks you through it, then
checks that it works. Full walkthrough: [docs/claude-setup.md](docs/claude-setup.md).

### Run it locally (non-Claude MCP clients)

The same server over stdio for Cursor, VS Code, Claude Desktop's local config,
and other MCP hosts. Needs Node.js 18+ and your key in `UNBLOCKINGAPI_KEY`.
Claude Code should use the [plugin](#claude-code-plugin) (hosted OAuth) instead
of this env-var path.

No key yet? Leave `UNBLOCKINGAPI_KEY` out. The server then offers a `sign_in`
tool: the agent gives you a link and a code, you sign in or create an account
and approve, and the key is saved to `~/.config/unblockingapi/credentials` for
next time (it never passes through the chat). Or run
`npx @unblockingapi/mcp login` in a terminal first.

```bash
# VS Code
code --add-mcp '{"name":"unblockingapi","command":"npx","args":["-y","@unblockingapi/mcp"],"env":{"UNBLOCKINGAPI_KEY":"your_api_key_here"}}'
```

Cursor (`~/.cursor/mcp.json`), Claude Desktop (`claude_desktop_config.json`;
restart after editing) and most other apps take this block:

```json
{
  "mcpServers": {
    "unblockingapi": {
      "command": "npx",
      "args": ["-y", "@unblockingapi/mcp"],
      "env": { "UNBLOCKINGAPI_KEY": "your_api_key_here" }
    }
  }
}
```

Agentic clients that edit their own config will also set it up if you ask:
"Install the `@unblockingapi/mcp` MCP server. My API key is `sk_xxx`. It runs over
stdio via `npx -y @unblockingapi/mcp` and needs the env var `UNBLOCKINGAPI_KEY`."

### Environment variables (local server)

| Var | Required | Default | Purpose |
| --- | --- | --- | --- |
| `UNBLOCKINGAPI_KEY` | no | — | Your API key. Optional for stdio: without it, use the `sign_in` tool or `npx @unblockingapi/mcp login`. |
| `UNBLOCKINGAPI_BASE_URL` | no | `https://api.unblockingapi.com` | Override the API base URL. |
| `UNBLOCKINGAPI_TIMEOUT_MS` | no | `180000` | Per-request timeout. A plain fetch that falls back to a browser can take ~170 s. |

## Usage

Once connected, ask your agent things like:

- *"Read https://example.com/pricing and summarise the plans."*
  → `unblock_fetch(url)` — the API renders it in a browser if the site needs one
- *"Get the Google results for 'wikipedia' as JSON."*
  → `unblock_fetch(url: "https://www.google.com/search?q=wikipedia", parse: true)`
- *"Pull this listing as structured data."* → `unblock_fetch(url, parse: true)`

### `unblock_fetch` parameters

| Param | Type | Notes |
| --- | --- | --- |
| `url` | string, required | http(s) only; media/binary files are rejected. |
| `render` | boolean | Omit to let the API decide (plain first, browser when blocked or a JS shell; learned per site). `true` always renders, `false` never. |
| `location` | string | 2-letter country code for the proxy (`us`, `gb`, `de`, …). An unsupported one is refused with the list. |
| `wait_for` | string | Implies a browser. `stable` (default), `domcontentloaded`, `networkidle`, or a CSS selector to wait for. |
| `wait_state` | enum | With a selector `wait_for`: `visible` (default), `nonempty`, `hidden`, `stable`. |
| `scroll_steps` | 0–10 | Implies a browser. Scroll this many times before the readiness check (lazy content). |
| `wait_min_ms` | 0–10000 | Implies a browser. Minimum delay after navigation. |
| `settle_ms` | 0–25000 | Implies a browser. Ceiling on the settle wait (default 5000) — capture happens as soon as the DOM is quiet for 500 ms. |
| `wait_rules` | array | Implies a browser. `[{if: "#consent", then: "#results"}]` — first visible `if` wins and its `then` replaces `wait_for`. |
| `detect_ms` | 0–25000 | Implies a browser. How long to probe `wait_rules` (default 800). |
| `max_age` | 0–300 | Accept a cached copy this many seconds old. Hits return in ms and carry `cached: true`. |
| `parse` | boolean | Structured JSON when UnblockingAPI keeps a parser for the site; otherwise the page as usual with `parse: "unavailable"`. Never changes the fetch or its cost. |
| `format` | `markdown` \| `html` | How the page comes back (default `markdown`: a fraction of the size). A parse result is always JSON. |
| `select` | string | CSS selector: return only the matching elements, in `format`. |
| `fresh` | boolean | Fetch again even if this exact fetch was made in the last 10 minutes. By default that copy is reused — so re-reading it with another `select` or `format` costs nothing. |
| `max_chars` | integer | Cap on returned body (default 80000, max 140000), after `format`/`select`. Longer bodies are cut with a note. |

Responses start with a JSON metadata block (`job_id`, `status`, `http_response_code`,
`response_time_ms`, `render`, `render_reason`, `readiness`, `location`, `cached`, `api_name`, `parse`, `parse_error`, `truncated`, …),
then notes on what to try next (scroll for more, a narrower `select`, …), then `---`
and the Markdown, HTML or JSON body. API errors (bad key, out of credits,
invalid params, concurrency limit) come back as clear tool errors.

Full API reference: <https://unblockingapi.com/docs>.

## Development

```bash
npm install
npm run dev        # tsx watch
npm run typecheck  # tsc --noEmit
npm run build      # compile to dist/
npm run smoke      # drive the built server over stdio (add UNBLOCKINGAPI_KEY for live fetches)
npm run smoke:http # the same over HTTP against dist/http.js (or MCP_URL=https://mcp.unblockingapi.com/mcp)
npm run start:http # the hosted server on :8080 (PORT)
```

Repository layout: `src/` (`server.ts` tools, `index.ts` stdio entry,
`http.ts` hosted entry, `client.ts` API client), `Dockerfile` (the hosted
image, deployed to mcp.unblockingapi.com by `.github/workflows/deploy.yml`), `.claude-plugin/` (Claude Code
marketplace manifest), `plugins/claude/` (the Claude Code plugin: hosted server,
skill, setup command), `.cursor-plugin/` and `plugins/cursor/` (the Cursor
plugin), `docs/` (setup guides).

## License

MIT

[![@unblockingapi/mcp MCP server – quality and maintenance score on Glama](https://glama.ai/mcp/servers/unblockingapi/mcp/badges/card.svg)](https://glama.ai/mcp/servers/unblockingapi/mcp)

[![@unblockingapi/mcp MCP server – quality and maintenance score on Glama](https://glama.ai/mcp/servers/unblockingapi/mcp/badges/score.svg)](https://glama.ai/mcp/servers/unblockingapi/mcp)
