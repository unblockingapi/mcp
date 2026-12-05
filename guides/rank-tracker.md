# Recipe: Google rank tracker

Track where domains rank on Google for a list of keywords, per country, over time.

## Data model

- `projects`: name, domain(s) to track (e.g. `example.com`), country (`us`), language (`en`).
- `keywords`: project_id, keyword.
- `rankings`: keyword_id, checked_at, position (null if not in the results),
  url (the ranking page), title, plus the top results as JSON for context.

## Fetching

One request per keyword per country per check. The response is Google's results
page as HTML; your code reads the organic results from it:

```js
import { parseHTML } from "linkedom";   // or cheerio

const q = new URLSearchParams({ q: keyword, hl: language, gl: country });
const page = await unblock(`https://www.google.com/search?${q}`, {
  location: country,          // search from that country
}, apiKey);
const results = parseGoogleHtml(page.response);   // [{ position, title, url }]
const hit = results.find((r) => { const h = hostOf(r.url); return h === domain || h.endsWith("." + domain); });  // exact host or a real subdomain, never notexample.com
await saveRanking({ keywordId, position: hit?.position ?? null, url: hit?.url, title: hit?.title, top: results.slice(0, 10) });

function hostOf(url) { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } }

// Each organic result is an <a> holding an <h3> title.
function parseGoogleHtml(html) {
  const { document } = parseHTML(html);
  const seen = new Set();
  return [...document.querySelectorAll("a:has(h3)")]
    .map((a) => ({ title: a.querySelector("h3").textContent.trim(), url: a.getAttribute("href") }))
    .filter((r) => r.url?.startsWith("http") && !seen.has(r.url) && seen.add(r.url))
    .map((r, i) => ({ position: i + 1, ...r }));
}
```

- Check the selector against one real response before relying on it.
- `location` and `gl` should match: results differ by country.
- Google returns about 10 organic results per page; for deeper tracking fetch
  page 2 with `start=10`. Not found = "not in the top N" (store null).
- Log how many results each check found. If it suddenly drops to zero for every
  keyword, Google changed its markup and the selector needs a look: keep the
  last good rankings rather than storing "not found".

## Scheduling

- Run checks in a scheduled background job (daily is typical), not in a web
  request: a rendered fetch can take tens of seconds.
- Use a worker pool of 3-5 concurrent requests and retry 429/503/504 with
  backoff; a 500 for one keyword is free, so retry it next run.
- Store every check; draw position over time per keyword, and the movement
  since the last check (up/down/new/lost).

## Cost

One request per keyword per country per check. Google usually needs a browser, so
plan for 25 credits a check. For 100 keywords in 1 country:

| Schedule | Checks a month | Credits a month | Plan |
| --- | --- | --- | --- |
| Weekly | 100 x 52 / 12 = ~430 | ~430 x 25 = ~10,800 | Hobby (82,500) |
| Daily | 100 x 30 = 3,000 | 3,000 x 25 = 75,000 | Hobby (82,500), with little to spare; Starter (275,000) for a second country or more keywords |

Leave `render` unset: a check Google answers without a browser costs 1, and
`render: false` would make most checks fail. Read `credits_used` to see what each
check cost.

## UI

Projects list; per project a table of keywords with current position, change
since last check and a sparkline; a keyword detail view with the history chart
and the top 10 from the latest check; a form to add keywords in bulk.
