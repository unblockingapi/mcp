# Recipe: Google rank tracker

Track where domains rank on Google for a list of keywords, per country, over time.

## Data model

- `projects`: name, domain(s) to track (e.g. `example.com`), country (`us`), language (`en`).
- `keywords`: project_id, keyword.
- `rankings`: keyword_id, checked_at, position (null if not in the results),
  url (the ranking page), title, plus the top results as JSON for context.

## Fetching

One request per keyword per country per check, with `parse: true` so Google
results come back as JSON when UnblockingAPI's Google parser covers the page,
and your own HTML parsing when it does not (`parse: "unavailable"`) or fails
(`parse_error: true`):

```js
const q = new URLSearchParams({ q: keyword, hl: language, gl: country });
const page = await unblock(`https://www.google.com/search?${q}`, {
  parse: true,
  location: country,          // search from that country
}, apiKey);
const results = page.response_format === "json" && Array.isArray(page.response?.results)
  ? page.response.results     // [{ position, title, url, … }]
  : parseGoogleHtml(page.response);  // parse unavailable or parse_error: the page itself
const hit = results.find((r) => { const h = hostOf(r.url); return h === domain || h.endsWith("." + domain); });  // exact host or a real subdomain, never notexample.com
await saveRanking({ keywordId, position: hit?.position ?? null, url: hit?.url, title: hit?.title, top: results.slice(0, 10) });

function hostOf(url) { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } }

// The fallback: each organic result is an <a> holding an <h3> title.
function parseGoogleHtml(html) {
  const { document } = parseHTML(html);   // linkedom (or cheerio)
  const seen = new Set();
  return [...document.querySelectorAll("a:has(h3)")]
    .map((a) => ({ title: a.querySelector("h3").textContent.trim(), url: a.getAttribute("href") }))
    .filter((r) => r.url?.startsWith("http") && !seen.has(r.url) && seen.add(r.url))
    .map((r, i) => ({ position: i + 1, ...r }));
}
```

- Check the JSON shape with one real fetch before writing types, and keep the
  HTML fallback: a parse result and your own parser should give the same
  `{ position, title, url }` rows.
- `location` and `gl` should match: results differ by country.
- Google returns about 10 organic results per page; for deeper tracking fetch
  page 2 with `start=10`. Not found = "not in the top N" (store null).
- Log how often the fallback runs; if it suddenly always runs, Google changed
  its markup and the HTML parser may need a look too.

## Scheduling

- Run checks in a scheduled background job (daily is typical), not in a web
  request: a rendered fetch can take tens of seconds.
- Use a worker pool of 3-5 concurrent requests and retry 429/503/504 with
  backoff; a 500 for one keyword is free, so retry it next run.
- Store every check; draw position over time per keyword, and the movement
  since the last check (up/down/new/lost).

## Cost

1 credit per keyword per country per check. 100 keywords x 1 country x daily
= ~3,000 credits/month.

## UI

Projects list; per project a table of keywords with current position, change
since last check and a sparkline; a keyword detail view with the history chart
and the top 10 from the latest check; a form to add keywords in bulk.
