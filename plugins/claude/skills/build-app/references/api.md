# Building on UnblockingAPI: the REST API

UnblockingAPI fetches any public web page through rotating residential proxies,
switching to a real browser when the site needs one, and returns structured
JSON for sites it keeps a parser for (`parse: true`). Apps call it over plain HTTPS with the language's own HTTP
client (`fetch` in JavaScript/TypeScript, `urllib`/`httpx` in Python, …). No SDK
is needed.

## The request

`POST https://api.unblockingapi.com/unblock` with a JSON body (or `GET` with the
same names as query parameters).

| Header | Value |
| --- | --- |
| `X-Api-Key` | the account's API key (or `Authorization: Bearer <key>`) |
| `Content-Type` | `application/json` |

| Body field | What it does |
| --- | --- |
| `url` (required) | The page. http(s), not a media/binary file. |
| `parse` | `true`: return structured JSON when UnblockingAPI keeps a parser for the URL's site, the page otherwise. See "Structured data" below. |
| `location` | 2-letter country to fetch from (`us`, `gb`, `de`, `se`, `es`, …). |
| `render` | Omit it: the API fetches plainly first and uses a browser when the page is blocked or empty (learned per site). `true` always renders, `false` never. |
| `wait_for`, `wait_state`, `settle_ms`, `scroll_steps` (0-10), `wait_min_ms`, `wait_rules`, `detect_ms` | Browser waits, for pages that load content late. See the `fetch-tuning` guide. Any of these implies a render. |
| `max_age` | Accept a cached copy of the same request up to N seconds old (0-300). |

```js
// Server-side only: the key must never reach a browser.
// Put the account key in your host's secret store and pass it here at runtime.
export async function unblock(url, options = {}, apiKey) {
  const res = await fetch("https://api.unblockingapi.com/unblock", {
    method: "POST",
    headers: { "X-Api-Key": apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({ url, ...options }),
    signal: AbortSignal.timeout(180_000),
  });
  const body = await res.json();
  if (body.status === "succeeded") return body;           // 200, or 404 from the target
  if (body.status === "failed") throw new Error(`${res.status}: ${body.error}`); // 500/503/504: the fetch failed
  throw new Error(`${res.status}: ${body.error}`);         // 401/402/422/429: the request was refused
}
```

```python
import json, urllib.request

def unblock(url, api_key, **options):
    # Pass api_key from your host's secret store at runtime. Do not hard-code it.
    req = urllib.request.Request(
        "https://api.unblockingapi.com/unblock",
        data=json.dumps({"url": url, **options}).encode(),
        headers={"X-Api-Key": api_key, "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=180) as res:   # raises HTTPError on 4xx/5xx; its body is JSON too
        return json.load(res)
```

## The response

```json
{
  "job_id": "…",
  "url": "https://…",
  "status": "succeeded",
  "http_response_code": 200,
  "render": true,
  "render_reason": "fallback:blocked",
  "location": "us",
  "response_format": "html",
  "response": "<html>…</html>",
  "readiness": { "status": "satisfied", "waited_ms": 1200, "scroll_steps": 0 }
}
```

- `response` is cleaned HTML (scripts, styles, SVGs and cookie banners stripped)
  when `response_format` is `"html"`, and the parsed object when it is `"json"`
  (`parse: true` on a site with a parser; see below).
- `http_response_code` is the target's own status. A target 404 is a success.

## Status codes

| HTTP | Meaning | What to do |
| --- | --- | --- |
| 200 / 404 | Fetched (`status: "succeeded"`). | Use `response`. |
| 401 | Missing or wrong key. | Check the secret. |
| 402 | Out of credits. | Top up at unblockingapi.com/billing; stop the job. |
| 422 | Invalid parameters (`error` says which). | Fix the request. |
| 429 | Too many requests in flight for this key (25 per account). | Limit parallelism; retry after one finishes. |
| 500 | The target blocked or failed (`http_response_code` has its status). | Retry later, maybe with `location`. Free. |
| 503 | Temporarily no capacity. | Retry after a few seconds. |
| 504 | Timed out. | Retry; lower waits. |

Failures cost nothing; every success costs 1 credit (cache hits too).

## Timeouts and concurrency

- A plain fetch takes seconds. A rendered one usually 5-20 s, worst case about
  140 s, and a plain fetch that falls back to a browser up to ~170 s. Set your
  HTTP timeout to 180 s, and don't call the API inside a request handler that a
  platform kills after 10-30 s: run it in a background job, queue or cron, and
  store the results.
- Every account can have 25 requests in flight (more on request). Process
  lists with a small worker pool (3-5) and retry 429 and 503 with backoff.

## Getting a key for an agent (device sign-in)

An agent or script with no key can get one with a single approval from a
person, the way a TV or a CLI signs in (RFC 8628 in shape). The result is the
person's API key, used as `X-Api-Key` like any other.

1. `POST https://app.unblockingapi.com/device/code` with JSON
   `{"client_name": "what the person will see"}`. The answer has `device_code`
   (keep it secret), `user_code` (like `BCDF-GHJK`), `verification_uri_complete`,
   `expires_in` (600) and `interval` (5).
2. Show the person the link and the code. They open it, sign in or create an
   account (new accounts get 500 free credits once they confirm their email),
   check the code matches and approve.
3. Every `interval` seconds, `POST https://app.unblockingapi.com/device/token`
   with `{"device_code": "..."}`. Until they approve the answer is HTTP 400 with
   `error`: `authorization_pending` (keep polling), `slow_down` (wait 5 s more),
   `access_denied` (they declined) or `expired_token` (start again). After the
   approval it is HTTP 200 with `{"api_key": "..."}`, exactly once.

Store the key like any other secret (see below). The person can replace it at
any time in Settings, which stops the old one at once. The stdio MCP server
does all of this for you: its `sign_in` tool, or `npx @unblockingapi/mcp login`
in a terminal.

## Keeping the key server-side

The API key is a secret on the user's deployed app. Store it in the hosting
provider's secret store and pass it into the server function at runtime (the
`apiKey` / `api_key` argument in the samples above). Do not read it from the
local shell, and do not put it in client-side JavaScript, a mobile app bundle
or a public repo.

- **Lovable**: a Supabase Edge Function, with the key in Supabase secrets.
- **Replit**: Replit Secrets, called from the backend.
- **Bolt / Next.js / Vercel**: a route handler or server action, key in the
  platform's deployment secrets.
- **Cron / workers**: Supabase scheduled functions, Vercel Cron, Replit Scheduled
  Deployments, GitHub Actions, or a plain cron job.

## Structured data (`parse: true`)

UnblockingAPI keeps parsers for popular sites (search engines, marketplaces, …)
and coverage grows. Add `parse: true` to a request and you get JSON whenever one
covers the URL; there is nothing to look up or name first. It never changes how
the page is fetched or what it costs (1 credit per success, failures free), and
the mode stays automatic. Three outcomes, all `status: "succeeded"`:

| The response has | Meaning | What to do |
| --- | --- | --- |
| `response_format: "json"` | A parser covered the page. `response` is the object; `api_name` names the parser and `template_version` its version. | Use the fields. |
| `"parse": "unavailable"` | No parser covers this URL (yet). `response` is the page as usual. | Parse the HTML yourself. |
| `parse_error: true` | The parser failed on this page (the site changed its markup). `response` is the page. | Parse the HTML yourself, or keep the last good data and retry later. |

```js
const page = await unblock(url, { parse: true }, apiKey);
if (page.response_format === "json") {
  save(page.response);               // the parsed object
} else {
  save(parseHtml(page.response));    // parse unavailable or parse_error: your own parser
}
```

Write your types from a real response (fetch one URL with `parse: true` and
look at it) rather than a guess, and keep an HTML fallback for every source:
a site can change its markup at any time. For your own parser,
use cheerio or linkedom in JavaScript, BeautifulSoup or selectolax in Python,
selecting the repeated item element. Never write a page into a JSON column.

## Be a good citizen

Fetch public pages, respect the sites' terms, cache what you fetched (`max_age`,
or your own database) instead of re-fetching, and schedule refreshes no more
often than the data changes. Use within UnblockingAPI's Acceptable Use Policy.
