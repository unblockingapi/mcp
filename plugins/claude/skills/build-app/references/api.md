# Building on UnblockingAPI: the REST API

UnblockingAPI fetches any public web page through rotating residential proxies,
switching to a real browser when the site needs one, and returns the page as
cleaned HTML. Your app extracts the fields it needs from that HTML. Apps call it
over plain HTTPS with the language's own HTTP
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
| `location` | 2-letter country to fetch from (`us`, `gb`, `de`, `se`, `es`, …). |
| `render` | Omit it: the API fetches plainly first and uses a browser when the page is blocked or empty (learned per site). `true` always uses a browser. `false` never does: use it only to cap the cost. |
| `wait_for`, `wait_state`, `settle_ms`, `scroll_steps` (0-10), `wait_min_ms`, `wait_rules`, `detect_ms` | Browser waits, for pages that load content late. See the `fetch-tuning` guide. Any of these uses a browser (25 credits). |
| `max_age` | Accept a cached copy of the same request up to N seconds old (0-300). |
| `format` | What `response` holds: `html` (default; `raw` is the same), `markdown` (the page's main content as Markdown, without its menus, header, footer, sidebars and cookie banners; `main_content=false` for the whole page; same price; good for an LLM or a search index) or `json` (structured data where UnblockingAPI has a template for the page, +5 credits; otherwise the HTML with `"format_unavailable": "json"`, no surcharge). Extract fields from HTML in code: Markdown drops the attributes and markup selectors need. |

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
  "readiness": { "status": "satisfied", "waited_ms": 1200, "scroll_steps": 0 },
  "credits_used": 25
}
```

- `response` is cleaned HTML (scripts, styles, SVGs and cookie banners stripped)
  when `response_format` is `"html"`, Markdown text when it is `"markdown"`
  (`format=markdown`), and JSON when it is `"json"`: a template's data
  (`format=json`), or the URL's own answer when it is JSON (an API endpoint).
- `format_unavailable: "json"` means `format=json` found no template for the
  page: `response` is the HTML instead.
- `http_response_code` is the target's own status. A target 404 is a success.
- `credits_used` is what the request cost (0 on a failure); the same number is
  in the `X-Credits-Used` header.

## Status codes

| HTTP | Meaning | What to do |
| --- | --- | --- |
| 200 / 404 | Fetched (`status: "succeeded"`). | Use `response`. |
| 401 | Missing or wrong key. | Check the secret. |
| 402 | No active plan, or out of credits for this billing month (`error` says which). | Stop the job. Subscribe, upgrade or renew early at app.unblockingapi.com/billing. Only a 402 whose `error` says the account or its credits are "still provisioning" is temporary: retry it after a few seconds. |
| 422 | Invalid parameters (`error` says which). | Fix the request. |
| 429 | Your plan's concurrent requests are all in flight, or its browser capacity is busy. | Limit parallelism; retry with backoff after one finishes. |
| 500 | The target blocked or failed (`http_response_code` has its status). | Retry later, maybe with `location`. Free. |
| 503 | Temporarily no capacity. | Retry after a few seconds. |
| 504 | Timed out. | Retry; lower waits. |

## Credits

UnblockingAPI is a monthly plan (from $19 for 82,500 credits; plans at
app.unblockingapi.com/billing). Credits last one billing month. Each successful
request (200 or a target 404) costs, by what actually ran:

| | Credits |
| --- | --- |
| Non-rendered: no browser was needed | 1 |
| Rendered: a browser ran (the page is built by JavaScript or sits behind bot detection) | 25 |

- Every request includes stealth and premium proxies; the country (`location`) never changes the price.
- A `max_age` cache hit costs 1. `format=markdown` costs what the page costs;
  `format=json` adds 5 when it returns a template's data.
- Failures (500/503/504, and every refused request) cost nothing.
- Leave `render` unset: the API opens a browser only when the page needs one.
  Read `credits_used` on a few results to price a job before scaling it.
- `render: true` and any wait or scroll option always use a browser: 25.
- `render: false` never opens a browser, so it caps the cost. A page that needs
  one then fails (free) or comes back as served, without its JavaScript content
  (1 credit).

| Plan | Price a month | Credits | Non-rendered requests | or rendered requests | Concurrent requests |
| --- | --- | --- | --- | --- | --- |
| Hobby | $19 | 82,500 | 82,500 | 3,300 | 25 |
| Starter | $49 | 275,000 | 275,000 | 11,000 | 50 |
| Pro | $99 | 1,100,000 | 1,100,000 | 44,000 | 100 |

`GET https://api.unblockingapi.com/pricing.json` (no key) has the current plans.

## Data APIs: search, news, maps as JSON

Besides `/unblock`, the API has data APIs: a few parameters in, clean JSON out,
at a fixed price per call. Google Search, News, Images, Videos, Maps and Places
are the first. Use one when it covers the data you need: there is no page to
read and nothing to keep in step with a site's markup.

`GET https://api.unblockingapi.com/apis` (no key) lists the live ones, each with
its `params` (name, type, required, default, min/max, description), its
`output_schema`, its `credits` per call and its `endpoint`. Call one with the
same key as `/unblock`:

```js
const res = await fetch("https://api.unblockingapi.com/apis/google-search", {
  method: "POST",
  headers: { "X-Api-Key": process.env.UNBLOCKINGAPI_KEY, "Content-Type": "application/json" },
  body: JSON.stringify({ q: "espresso machine", country: "us", page: 1 }),
});
const { status, credits_used, response, error } = await res.json();
// response.organic: [{ position, title, url, snippet, date, sitelinks }, …]
```

- `status` is `succeeded` or `failed`; `credits_used` is the API's price on
  success and 0 otherwise. A call that finds nothing fails with a 404 and is
  free, so try other parameters.
- A bad parameter is a 422 with `error` saying which. An API that is not live
  answers 404 `{"error": "No such API"}`.
- 401, 402 and 429 mean what they mean for `/unblock`, and the credits come
  from the same monthly balance.

## Timeouts and concurrency

- A plain fetch takes seconds. A rendered one usually 5-20 s, worst case about
  140 s, and a plain fetch that falls back to a browser up to ~170 s. Set your
  HTTP timeout to 180 s, and don't call the API inside a request handler that a
  platform kills after 10-30 s: run it in a background job, queue or cron, and
  store the results.
- How many requests can be in flight depends on the plan (25 on Hobby, more on
  larger plans; `GET https://api.unblockingapi.com/me` with the key is free and
  returns `plan`, `subscribed`, `credits` and `concurrent_requests`). Browser-rendered
  requests run at about a tenth of that, depending on capacity. Process lists
  with a small worker pool (3-5) and retry 429 and 503 with backoff.

## Getting a key for an agent (device sign-in)

An agent or script with no key can get one with a single approval from a
person, the way a TV or a CLI signs in (RFC 8628 in shape). The result is the
person's API key, used as `X-Api-Key` like any other.

1. `POST https://app.unblockingapi.com/device/code` with JSON
   `{"client_name": "what the person will see"}`. The answer has `device_code`
   (keep it secret), `user_code` (like `BCDF-GHJK`), `verification_uri_complete`,
   `expires_in` (600) and `interval` (5).
2. Show the person the link and the code. They open it, sign in or create an
   account, check the code matches and approve. (Fetching needs a monthly plan:
   app.unblockingapi.com/billing.)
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

## Extracting data from the page

The API returns the page; your code picks out the fields. Use an HTML parser
with CSS selectors (cheerio or linkedom in JavaScript, BeautifulSoup or
selectolax in Python): select the repeated item element, then read each field
inside it.

```js
import * as cheerio from "cheerio";

const page = await unblock(url, {}, apiKey);
const $ = cheerio.load(page.response);
const items = $(".product-card").map((_, el) => ({
  title: $(el).find("h2").text().trim(),
  price: $(el).find("[data-price]").attr("data-price"),
  url: new URL($(el).find("a").attr("href"), page.url).href,
})).get();
```

- Find the selectors on a real response, not a guess: fetch one URL, look at
  the HTML and write the selectors and your types from it. Scripts and styles
  are stripped, so read data from the markup, not from embedded script JSON.
- Prefer stable hooks: `data-*` attributes, `itemprop`, ids and link patterns
  outlast generated class names.
- A site can change its markup at any time. When a required field comes back
  empty, keep the last good data, log it and retry later instead of saving blanks.
- Store the fields, not the page: never write a whole page into a JSON column.

## Be a good citizen

Fetch public pages, respect the sites' terms, cache what you fetched (`max_age`,
or your own database) instead of re-fetching, and schedule refreshes no more
often than the data changes. Use within UnblockingAPI's Acceptable Use Policy.
