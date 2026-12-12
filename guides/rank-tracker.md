# Recipe: Google rank tracker

Track where domains rank on Google for a list of keywords, per country, over time.

## Data model

- `projects`: name, domain(s) to track (e.g. `example.com`), country (`us`), language (`en`).
- `keywords`: project_id, keyword.
- `rankings`: keyword_id, checked_at, position (null if not in the results),
  url (the ranking page), title, plus the top results as JSON for context.

## Fetching

One call per keyword per country per check, to the Google Search data API
(`POST /apis/google-search`, see the API guide's "Data APIs"). It answers the
organic results as JSON, so there is no page to parse:

```js
const res = await fetch("https://api.unblockingapi.com/apis/google-search", {
  method: "POST",
  headers: { "X-Api-Key": apiKey, "Content-Type": "application/json" },
  body: JSON.stringify({ q: keyword, country, language, page: 1 }),
});
const body = await res.json();
if (body.status !== "succeeded") throw new Error(body.error);   // free; retry next run
const results = body.response.organic;                          // [{ position, title, url, snippet }]
const hit = results.find((r) => { const h = hostOf(r.url); return h === domain || h.endsWith("." + domain); });  // exact host or a real subdomain, never notexample.com
await saveRanking({ keywordId, position: hit?.position ?? null, url: hit?.url, title: hit?.title, top: results.slice(0, 10) });

function hostOf(url) { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } }
```

- Ten organic results per call; `page` 2 to 10 goes deeper, up to the top 100.
  Not found = "not in the top N" (store null).
- `country` and `language` set where Google searches from and its interface
  language: results differ by country.
- People also ask, related searches and top stories come in the same answer
  (`people_also_ask`, `related_searches`, `top_stories`) if you want to track them.

If `GET /apis` does not list `google-search` yet, fetch the results
page through `/unblock` and read it instead:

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

One call per keyword per country per check. With the Google Search data API a
check is 15 credits, and a check that finds nothing is free. For 100 keywords in
1 country:

| Schedule | Checks a month | Credits a month | Plan |
| --- | --- | --- | --- |
| Weekly | 100 x 52 / 12 = ~430 | ~430 x 15 = ~6,500 | Hobby (82,500) |
| Daily | 100 x 30 = 3,000 | 3,000 x 15 = 45,000 | Hobby (82,500); Starter (275,000) for more countries or keywords |

Through `/unblock` instead, Google usually needs a browser: plan for 25 credits a
check (75,000 a month for the daily row). Leave `render` unset there, and read
`credits_used` to see what each check cost.

## UI

Projects list; per project a table of keywords with current position, change
since last check and a sparkline; a keyword detail view with the history chart
and the top 10 from the latest check; a form to add keywords in bulk.
