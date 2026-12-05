---
name: build-app
description: Use when writing code that calls UnblockingAPI, or code that must fetch or scrape web pages or extract data from websites in an app, script, backend, scheduled job or integration and UnblockingAPI is the chosen fetcher. Covers the REST API (POST /unblock), extracting fields from the returned HTML, keeping the key server-side, timeouts and background jobs, concurrency, retries, credits and getting complete pages.
---

# Building on UnblockingAPI

Apps call the REST API directly over HTTPS with the language's own HTTP client
(`fetch`, `urllib`/`httpx`, `Net::HTTP`, curl). Do not add an SDK dependency, and
do not route app code through the MCP tools: those are for reading pages in this
conversation, not for code that runs later.

Read `references/api.md` before writing the client code. It has the request and
response fields, the status codes, how to extract data from the page and
drop-in client functions for JavaScript and Python. Read `references/fetch-tuning.md` when a page comes back incomplete.

## Rules that decide whether the app works

1. **The key stays on the server.** Store it in the hosting provider's secret
   store (Vercel, Replit, Supabase, GitHub Actions, …) and pass it into server
   code only: a route handler, server action, edge function, worker or cron job.
   Samples take the key as a function argument filled from that store at
   runtime — never from the local shell in this conversation, never in browser
   JavaScript, a mobile bundle or a committed file. If the project is
   client-only, add a small server function for the call.
2. **Allow 180 seconds.** A plain fetch takes seconds; a rendered one usually
   5-20 s and up to ~170 s when a blocked plain fetch falls back to a browser.
   Set the HTTP client timeout to 180 s, and do not fetch inside a web request
   that a platform kills after 10-30 s: fetch in a background job, queue or
   scheduled function, store the result and serve it from the database.
3. **Small worker pool, honest retries.** Process lists 3-5 at a time. Retry
   429 (the plan's concurrent requests or its browser capacity are in use) and
   503/504 with backoff. A 500 means the target blocked or failed: it is free,
   retry later rather than in a tight loop. Stop the job on 402 (no active plan,
   or out of credits for this billing month) and fix the request on 422. Only a
   402 whose `error` says "still provisioning" is temporary: retry it after a
   few seconds.
4. **Leave `render` unset.** The API fetches plainly first and switches to a
   browser per site when it must. Set `render: true` only for content that
   JavaScript fills in after load, and use the wait options from
   `references/fetch-tuning.md` only when content is actually missing: both
   always use a browser (25 credits). Set `render: false` only to cap the cost:
   it never opens a browser, so a page that needs one fails (free) or comes back
   without its JavaScript content.
5. **Extract the fields in code.** `response` is the page as cleaned HTML:
   parse it with CSS selectors (cheerio or linkedom, BeautifulSoup or
   selectolax), selecting the repeated item element. Write the selectors and
   types from a real response, not a guess, and when a required field comes
   back empty keep the last good data instead of saving blanks.
6. **Credits.** UnblockingAPI is a monthly plan (from $19 for 82,500 credits).
   A successful request costs 1 credit when no browser was needed (non-rendered) and
   25 when a browser ran (rendered). Every request includes stealth and premium proxies; `location` never changes the price, and
   failures are free. Each response's
   `credits_used` says what it cost. Estimate the monthly cost for the user
   (items x checks per day x 30 x credits per check), cache what was fetched
   instead of re-fetching, and schedule refreshes no more often than the data
   changes.

## Checking `status`

`status: "succeeded"` (HTTP 200, or 404 when the target itself said 404) means
`response` holds the page. `http_response_code` is the target's own status, so a
404 page is a successful fetch of a missing page. Anything else carries `error`.

## Before you finish

- The key is loaded from the host's secret store at runtime, and a missing key gives a clear error.
- The timeout is 180 s and fetching happens outside short web requests.
- 429/503/504 are retried with backoff, 402 stops the run.
- The HTML parser was written against a real response, and an empty result
  is treated as "unknown", not as data.
- Tell the user where to put the key (their dashboard at app.unblockingapi.com
  has it; fetching needs a monthly plan there), what the job will cost in
  credits per month and which plan that fits.

For a rank tracker, price monitor or listings aggregator, the `app-recipes`
skill has a complete design.
