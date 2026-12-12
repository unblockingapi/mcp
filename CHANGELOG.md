# Changelog

## 0.13.1 — 2026-12-12

### Changed

- The npm, MCP Registry and plugin descriptions, the README and the Cursor
  plugin's README say the server also returns search, news, image, video, maps
  and places data as clean JSON, through the data tools added in 0.13.0.
  Nothing in the server changed.

## 0.13.0 — 2026-12-12

### Added

- One tool per live data API: `google_search`, `google_news`, `google_images`,
  `google_videos`, `google_maps` and `google_places`, each with the API's own
  parameters, answering clean JSON at the API's fixed price (failed and empty
  calls are free). The list comes from the API's keyless `GET /apis`, cached
  for 5 minutes, so an API an admin sets live appears without a release; the
  stdio server adds and removes tools as the list changes. The instructions
  name them and prefer them to fetching the same results as a page.
- The build guide documents the data APIs, and the rank tracker recipe uses
  the Google Search API (15 credits a check, free when empty).

### Changed

- Markdown is written by our own converter (`src/markdown.ts`, a port of the
  API's `Crawlers::MarkdownWriter`) instead of turndown, which is gone. It
  reads the page the way a person does: a link around a card goes on the
  card's heading (`### [Title](url)`), a list of cards is not an indented
  Markdown list, a table is a Markdown table only when it has header cells
  (a layout table is one line per row), same-page anchors (`¶`, `#…`,
  `javascript:`) keep only their text, images without alt text, `data:`
  images, pictures repeating their caption and form controls are dropped,
  `&nbsp;` is a space, and links are absolute against the page's address.
- Language switchers (a list of `hreflang` links, Wikipedia's "22 languages")
  and Wikipedia's `[edit]` links are left out of the main content.

## 0.12.0 — 2026-12-12

### Changed

- Markdown of a whole page (`format: "markdown"` without `select`, the
  default) is cut to the page's main content: menus, header, footer, sidebars,
  dialogs, share/newsletter/ad boxes and in-house cookie banners are dropped.
  When the cut would keep under a quarter of the page's text, the whole page
  is converted. The same pass as the API's `format=markdown` (since
  2026-12-12), run on the fetched HTML so another `select` or `format` stays a
  free re-read.
- The guides document `format=markdown` as the page's main content and the
  API's `main_content=false`.
- `format=markdown` responses from the API pass through unchanged.

### Added

- `main_content` on `unblock_fetch`: `false` converts the whole page.

## 0.11.0 — 2026-12-04

UnblockingAPI moved from credit packs to monthly USD plans (from $19), with no
free credits.

### Changed

- The instructions, the `unblock_fetch` description, the guides and the plugin
  skills state the new costs per successful request: 1 credit when no browser
  was needed (non-rendered), 25 when a browser ran (rendered). Every request includes stealth and premium proxies, `location` never changes the
  price, failures are free and a `max_age` hit costs 1.
- `render: false` is described as what it now is in the API: it never opens a
  browser, so it caps the cost. A page that needs one fails (free) or comes back
  without its JavaScript content.
- HTTP 402 shows the API's own text (no active plan, or out of credits for this
  billing month), with a fallback that tells the two apart through `GET /me`;
  HTTP 429 shows the plan-concurrency or browser-capacity text.
- Every mention of "500 free credits" is gone.

### Removed

- The `parse` argument of `unblock_fetch`, and every mention of it in the
  instructions, guides and skills. A fetch returns the page (Markdown, or HTML
  with `format: "html"` and `select`), and the agent or the app reads the fields
  from it. The recipes (rank tracker, listings aggregator, price monitor) now
  extract their data with CSS selectors in code, and their credit estimates
  show the arithmetic.

### Added

- `credits_used` in the result metadata (the JSON field, else the
  `X-Credits-Used` header; 0 on a free re-read of the page cache).
- On the first tool call per API key (re-checked hourly), `GET /me` runs beside
  the call; when the account has no active plan the result starts with a notice
  saying so. A failing or slow `/me` never delays or fails the call.

## 0.10.0 — 2026-11-29

Templates are no longer a customer-facing product: there is no public template
library or editor any more. Structured data now comes from `parse: true`.

### Removed

- The `find_templates` tool and `unblock_fetch`'s `template` argument, with the
  client code for `GET /templates.json` and the template URL matcher
  (`templateMatchesUrl` is no longer exported).
- The `templates` build guide and the Claude plugin's `templates` skill.

### Added

- `unblock_fetch` takes `parse: true`. UnblockingAPI keeps parsers for popular
  sites (search engines, marketplaces, …) and coverage grows: when one covers
  the URL the result is JSON (`api_name` names the parser); when none does, the
  page comes back as usual and the metadata says `parse: "unavailable"`, with a
  note; when the parser fails, `parse_error: true` and the page. `parse` never
  changes how the page is fetched or what it costs. It is part of the free
  re-read key, so a re-read with another `select` or `format` reuses the same
  answer, and `parse: false` shares the copy of a fetch without it.

### Changed

- The `api` guide (and the plugin's bundled copy) documents structured data
  with `parse: true`; the rank-tracker, price-monitor and listings-aggregator
  recipes ask for `parse: true` and fall back to parsing the HTML when parse is
  unavailable or fails. Server instructions, tool descriptions, the Claude and
  Cursor plugins, the READMEs, setup docs and registry metadata no longer
  mention templates.
- The free re-read key no longer depends on the order a client sent the
  arguments in.

### Compatibility

- Older installs keep working: the API still accepts `template` from callers
  that send it.

## 0.9.1 — 2026-11-14

### Fixed

- Claude plugin directory findings reported on 0.9.0 (unchanged since 0.8.4):
  - `plugin.json`: dropped "no key to copy" from the description, inlined the
    hosted MCP server (`https://mcp.unblockingapi.com/mcp`, HTTP, no headers
    or env) so the manifest no longer only points at `.mcp.json`, and set
    `privacyPolicyUrl` to `https://unblockingapi.com/privacy`. The plugin
    stays OAuth-only; no `userConfig` credential was added.
  - Listings-aggregator guide: reworded the job line that said `` `location`
    set`` , which was the only plausible wording match for the
    file-registry-redirect warning. The file does not write package-manager
    config.

## 0.9.0 — 2026-11-13

### Added

- **Sign in without a key (stdio).** Started without `UNBLOCKINGAPI_KEY`, the
  server offers a `sign_in` tool: it returns a link and a short code, the person
  signs in or creates an account on app.unblockingapi.com and approves, and the
  next `sign_in` call finishes. The key goes into the server and
  `~/.config/unblockingapi/credentials` (mode 600), never into the chat; later
  starts read it from there. `npx @unblockingapi/mcp login` does the same in a
  terminal. Uses the new device-code endpoints on app.unblockingapi.com.
- `guides/api.md` documents that device sign-in over plain HTTP, for agents and
  scripts that need a key.

### Changed

- New accounts now get their 500 free credits once they confirm their email;
  the messages and docs say so.

## 0.8.4 — 2026-11-05

### Fixed

- Claude plugin directory still held 0.8.3 for "Uses a credential from the user's
  machine". Investigation: `git diff e9c7705 973be89` (last Scan-passed 0.8.1 →
  first held 0.8.2) added **no** credential/env content — only verification-vendor
  naming and the version bump — so the hold likely comes from a stricter rescan of
  material that already existed in passed 0.8.1 (build-app samples) or from
  Claude-facing docs outside the plugin folder. This release:
  - Scrubs `UNBLOCKINGAPI_KEY` / env-read samples out of `plugins/claude` and
    `guides/api.md`; samples take the key as a function argument filled from the
    host secret store.
  - Drops legacy `CLAUDE_PLUGIN_OPTION_*` key resolution from `src/index.ts` (the
    Claude plugin is OAuth-only via hosted MCP; stdio still uses `UNBLOCKINGAPI_KEY`).
  - Points Claude Code / Claude Desktop setup at hosted OAuth; key-in-env examples
    stay in the README for non-Claude MCP clients only.
  - Fallback: 0.8.1 at `e9c7705` still shows Scan passed and can be published from
    the directory Versions tab if a new commit stays held.


## 0.8.3 — 2026-11-05

### Fixed

- Claude Code plugin directory policy hold: the `build-app` skill and the bundled
  API guide no longer show `process.env.UNBLOCKINGAPI_KEY` / `os.environ[...]`
  samples that Anthropic's directory treats as reading a credential from the
  user's machine. Samples use a `<YOUR_UNBLOCKINGAPI_KEY>` placeholder and tell
  the user to set the secret on their deployed app / hosting provider. The
  Claude plugin stays OAuth-only via the hosted MCP server (no `userConfig`, no
  env fallback). Stdio/npx `@unblockingapi/mcp` and Cursor API-key auth are
  unchanged. Package and Claude/Cursor plugin versions are 0.8.3.


## 0.8.2 — 2026-10-22

### Fixed

- `unblock_fetch` names the verification that needs a human (#15). The note said "Cloudflare Turnstile checkbox" for every interactive verification; it now names the vendor browserpool reports (Turnstile, Cloudflare's browser check, reCAPTCHA, hCaptcha, DataDome, PerimeterX or Google's bot check), and `readiness.verification.vendor` is typed with all seven.
- The `wait_timed_out` note says a `wait_for` selector is waited for at most 20 seconds, and to check the selector against the page with `format: "html"` before retrying.
- The server reports the display title `UnblockingAPI` in `serverInfo.title`, so clients that show it no longer list the connector as lowercase `unblockingapi`. The `name` stays `unblockingapi`.
- `find_templates` searches the whole catalogue (#11). It passes `url`, `search` (as `q`) and `category` to `GET /templates.json`, which matches every published template before cutting a page, so a less-used template for a URL is no longer lost past the 200 most-used. Results report how many match and take a new `page` argument when more match than fit. Against an API without server-side search (no `total` in its answer) it filters the most-used 200 itself, as before, and says when that list may be incomplete.
- Server instructions and `fresh` state the free re-read window as 10 minutes, taken from the page cache's TTL, and say that `max_age` still costs a credit and misses that free reuse (#12).
- `get_build_guide` rank-tracker recipe: a result counts as ours only on the exact host or a real subdomain, not on look-alikes such as `notexample.com` (#10).

### Changed

- Docs: three tools (`get_build_guide` included), plainer wording for what `unblock_fetch` does, and the Claude Code MCP-only setup leads with the hosted server (#13).
- Claude Code plugin moves to `plugins/claude/` and uses the hosted server (`https://mcp.unblockingapi.com/mcp`) instead of `npx`: users sign in with their account from `/mcp` (OAuth), there is no `api_key` setting, and it works wherever Claude runs remote servers, not only where Node.js does. `.claude-plugin/marketplace.json` stays at the repo root and points at the new folder, so `unblockingapi@unblockingapi-plugins` installs as before. With the plugin out of the package root, the plugin directory validator no longer scans the npm package's source, `package.json` and lockfile as plugin code. The WebFetch hook is removed (it only acted on a configured key, and the plugin no longer has one), the skill no longer says WebFetch is denied, and `/unblockingapi:setup` walks through signing in.

### Added

- Claude Code plugin skills for building on UnblockingAPI: `build-app` (the REST API from app code: key server-side, 180 s timeouts in background jobs, worker pool and retries, credits), `templates` (find a template for a URL, its output shape, pinned versions, `parse_error`, building one in the editor) and `app-recipes` (rank tracker, price monitor, listings aggregator). Each bundles the matching `guides/` files as references, and a test fails when a copy drifts from `guides/`.
- Claude Code plugin icon: `plugins/claude/.claude-plugin/icon.png` (512×512).
- Cursor plugin for the Cursor Marketplace: `.cursor-plugin/marketplace.json` at the repo root and the plugin in `plugins/cursor/` (manifest, `mcp.json` with the hosted server, an agent-decides rule, logo and README). It sits in its own folder so Cursor does not pick up the Claude Code hook, skill and command at the repo root.

## 0.8.1 — 2026-10-20

### Fixed

- `npx -y @unblockingapi/mcp` works again (#7). Since 0.6.0 the package had two bins and neither was named after the package, so npx could not tell which to run and every install guide, the Claude Code plugin and the directory listings failed with "could not determine executable to run". The package now also has a `mcp` bin. CI packs the package and starts it with `npx -y` to keep it that way.

### Changed

- Hosted server: discovery needs no credentials (#2). `initialize`, `ping`, notifications and `tools/list` answer without a key or token, so directories and scanners can list the server; calling a tool still needs an account and gets the 401 whose `WWW-Authenticate` starts MCP sign-in. An invalid token is still refused on any request.
- Neutral tool wording for connector directories (#8): `unblock_fetch` and the server instructions describe when the tool is useful instead of telling the model to prefer it over other tools, without "gets past bot detection" phrasing; `find_templates` no longer ends results with a link to the editor.
- `max_chars` defaults to 80,000 and is capped at 140,000, inside Claude's per-result limit (#8). `select` narrows a page instead.

### Added

- `Dockerfile.stdio`: the local (stdio) server as an image, for container catalogs such as the Docker MCP Catalog (#3). Its `tools/list` works without a key.

## 0.8.0 — 2026-10-20

### Added

- `unblock_fetch` returns **Markdown** by default (`format: "markdown" | "html"`): a 1.16 MB reddit listing becomes ~50 KB, so whole pages fit instead of being cut at `max_chars`.
- `select`: a CSS selector that keeps only the matching elements (the posts of a feed, the rows of a table), as Markdown or HTML.
- Re-reading the same fetch within 10 minutes (another `select` or `format`) reuses the page already fetched: no request, no credit. `fresh: true` fetches again.
- Notes that tell the agent how to fix an incomplete page: every rendered page fetched without scrolling says that feeds load more with `scroll_steps`, a `select` that matches nothing or a cut body says what to do next.
- `get_build_guide`: guides for building apps on the REST API with plain HTTP — the API, getting complete pages, templates, and recipes for a rank tracker, a listings aggregator and a price monitor. Shipped as Markdown in `guides/`.
- `find_templates` includes each template's JSON output shape when it returns three or fewer.

## 0.7.0 — 2026-10-20

### Added

- Sign-in with OAuth on the hosted server, for clients that cannot send a key header (Claude.ai and Claude Desktop custom connectors among them). A request without credentials gets a 401 pointing at `/.well-known/oauth-protected-resource`; app.unblockingapi.com is the authorization server, with dynamic client registration and PKCE. A bearer that is not a 64-hex API key is taken as an access token and traded for its user's key with Rails (`src/oauth.ts`, cached for a minute). Configured by `MCP_INTERNAL_TOKEN`, `RAILS_WEB_URL`, `AUTH_ISSUER` and `PUBLIC_URL`; without `MCP_INTERNAL_TOKEN` it is off.

### Changed

- `server.json`: the hosted server's `Authorization` header is optional now.
- `unblock_fetch`'s description now opens by telling the model to use it instead of any built-in web fetch or browsing tool.
- Docs lead with the hosted server: the Claude guide adds the Claude.ai / Claude Desktop connector, the Cursor guide a one-click hosted install that signs in with OAuth. `package.json` and the plugin drop the `serp` / `google-search` keywords left from the retired search tools.

### Fixed

- `find_templates` matched template URL patterns with its own simplified rules, which understood `**` only at the end of a path: a pattern with `*` in it, such as `idealista.com /*/**` or `eniro.se /*/f%C3%B6retag`, never matched any URL. It now follows the same grammar as the editor and the template library (Rails' `Templates::Matcher`): `*` is one segment, `**` the rest, `*` inside a segment any run of characters, and hosts match exactly unless the pattern says `*.` or `.*`.

## 0.6.0 — 2026-10-19

### Added

- Hosted server at `https://mcp.unblockingapi.com/mcp` (Streamable HTTP, stateless): send your key as `Authorization: Bearer <key>` or `X-Api-Key`. Runs `dist/http.js` (also the `unblockingapi-mcp-http` bin), built from the new `Dockerfile` and deployed by CI. `server.json` lists it under `remotes`.
- `npm run smoke:http`, the smoke test over HTTP.

### Changed

- The tools moved to `src/server.ts` behind `createServer(client)`, shared by the stdio and HTTP entries. No change to the tools themselves.

## 0.5.1 — 2026-10-19

### Added

- `mcpName` (`io.github.unblockingapi/mcp`) in `package.json` and a `server.json`, so the next npm release can be listed in the official MCP Registry. `server.json` follows the 2025-12-11 schema; its `version` fields move with `package.json` at release.
- `glama.json`, so the `unblockingapi` org can claim the Glama listing.

## 0.5.0 — 2026-09-29

Caught up with the API.

### Changed

- **`render` is automatic.** Left unset, the API fetches plainly first and renders in a real browser when the plain fetch is blocked, a challenge wall or an empty JavaScript shell, learning per site. The tool descriptions, server instructions and skill now say so instead of "render by default" / "plain first, retry with render=true". The "looks like it needs JavaScript" hint only appears after an explicit `render: false`.
- Default timeout raised to 180 s: an automatic request can run a 30 s plain fetch and then a 140 s render.

### Added

- `unblock_fetch` accepts `wait_state`, `scroll_steps` and `wait_min_ms`, and template references pinned to a version (`handle/name@3`).
- Output metadata carries `render_reason`, `readiness`, `wait_timed_out` and `template_version`, with a note when a Turnstile checkbox needs a human click or a wait timed out.

## 0.4.2 — 2026-09-10

### Fixed

- The "no key" error gave plugin users the wrong instruction — "set UNBLOCKINGAPI_KEY in the server's environment" rather than the `/plugin configure` command that actually applies. Plugin context was detected from `CLAUDE_PLUGIN_ROOT`, which `.mcp.json` expands but which is **not** exported into the server process, so the check silently failed for exactly the people who needed the right advice. The plugin's `.mcp.json` now sets its own `UNBLOCKINGAPI_PLUGIN` marker. Found by running the real plugin end to end; every isolated test had passed because the test set the variable itself.
- That message now also tells the user to reconnect the server from `/mcp` afterwards, since the key is read once at server start.

## 0.4.1 — 2026-09-09

Onboarding. Everything here landed after 0.4.0 was published to npm.

### Added

- **`/unblockingapi:setup`** — a guided setup command. It checks what is actually wrong (server not connected, no key stored, key invalid, out of credits) by calling the free template lookup and then a fetch, gives the user the one step that applies, and confirms it worked. It also warns that the key is read at server start, so a key saved mid-session needs a reconnect from `/mcp`.
- The "no key" error now says what to do *where you are*: inside the plugin it names `/plugin configure unblockingapi@unblockingapi-plugins`; elsewhere it points at `UNBLOCKINGAPI_KEY`. Installing a plugin never prompts for config, so this message is often the only thing standing between a keyless install and a stuck user.

### Changed

- The bundled skill is now **`unblock`** (was `web-fetching`), so it reads `unblockingapi:unblock`.
- README and the Claude guide lead with the three-line UI install and mark the configure step as mandatory, with the caveat that `--config` only applies on a *fresh* install and is silently ignored when the plugin is already installed.

### Known issues

- The keyless `/demo` endpoint returns 502 for every valid URL in production (an invalid URL still returns its normal 422, so the route itself is alive). Until that is fixed, the plugin cannot offer a no-key trial mode.

## 0.4.0 — 2026-09-09

Templates are the product surface; no site gets special treatment.

### Breaking

- **`google_search` removed.** A bespoke tool for one site does not scale to a catalogue meant to hold every site, and it pinned a template slug that went obsolete. Google is now reached the same way as everything else: build the URL, call `find_templates` with it, pass any match to `unblock_fetch`. The `UNBLOCKINGAPI_GOOGLE_TEMPLATE` environment variable is gone.
- **`list_templates` is now `find_templates`**, and takes a `url` — "is there a template for the page I am about to fetch?" is the question that actually comes up. Keyword (`search`), `category` and `limit` are still there; output is capped at 25 by default and reports how many matched out of the whole catalogue, so a large catalogue does not flood the context.

### Fixed

- The plugin passed only `${user_config.api_key}` to the server, so a plugin installed without `--config api_key=…` started with no key and every fetch failed. It now also accepts an exported `UNBLOCKINGAPI_KEY`.
- The `WebFetch` hook named a tool that does not exist (`mcp__plugin_unblockingapi_unblockingapi__unblock_fetch`); the real name is `mcp__unblockingapi__unblock_fetch`.
- `docs/claude.md` was renamed to `docs/claude-setup.md`: on a case-insensitive filesystem it collided with `CLAUDE.md` and was loaded as agent instructions.

## 0.3.0 — 2026-09-09

Rewritten against the current `/unblock` API.

### Breaking

- **`google_search` no longer calls `/api/google-search`** (the endpoint was removed and the old tool 404'd). It now builds the Google URL and calls `/unblock` with the published `kjellberg/google-search` template; the JSON shape is `{ query, results[{position,title,description,url}], related_searches[] }`. New `language` (`hl=`) parameter; `uule` was dropped.
- **`idealista_property` removed** — that template no longer exists. Use `list_templates` to discover what is published, then `unblock_fetch` with `template=`.
- **`unblock_fetch` parameters follow the new wait model**: `wait` → `wait_for` (`stable` | `domcontentloaded` | `networkidle` | CSS selector) plus `settle_ms`, `wait_rules` and `detect_ms`. `block_assets`, `remove_scripts`, `remove_stylesheets` and `remove_svgs` are gone: the API always blocks presentational assets on renders and always strips those tags.
- Default request timeout raised from 70 s to **150 s** (rendered fetches can run up to 140 s server-side).

### Added

- A free, keyless template-discovery tool.
- `template` and `max_age` (0–300 s response cache) parameters on `unblock_fetch`, and `max_chars` to cap how much body is returned to the model.
- Server instructions and a "this page looks like it needs JavaScript" hint on thin plain fetches, so agents start with `render=false` and escalate only when needed.
- Clear errors for every API gate: 401 (key), 402 (credits), 404 (unknown template), 422 (parameters), 429 (concurrency), 503 (warming up). `parse_error` and `cached` are surfaced in the result metadata.
- **Claude Code plugin** (`.claude-plugin/`): `claude plugin marketplace add unblockingapi/mcp` then `claude plugin install unblockingapi@unblockingapi-plugins`. Bundles a skill that makes Claude use `unblock_fetch` instead of the built-in fetch, and a hook that redirects `WebFetch` calls to it.
- `npm run smoke`: drives the built server over stdio (tool list, keyless catalogue, error paths; live fetches when `UNBLOCKINGAPI_KEY` is set).
- Setup guides: [docs/claude-setup.md](docs/claude-setup.md) and [docs/cursor-setup.md](docs/cursor-setup.md).

### Changed

- Tools are registered with `registerTool` and read-only annotations; MCP SDK `^1.30`, zod `^3.25`.
- Requests go out as `POST /unblock` with a JSON body (so `wait_rules` is a real array).

## 0.2.0

- `idealista_property` tool, new `block_assets` default, 70 s timeout.

## 0.1.0

- Initial release: `unblock_fetch`, `google_search`, `ahrefs_website_authority`.
