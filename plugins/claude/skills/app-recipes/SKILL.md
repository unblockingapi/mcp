---
name: app-recipes
description: Use when building a rank tracker (Google positions for keywords and domains), a price monitor (product prices and alerts) or a listings aggregator (properties, jobs, cars or products from several sites in one place) on UnblockingAPI, or a similar app that fetches web pages on a schedule and stores what changed.
---

# App recipes on UnblockingAPI

Complete designs for the apps people most often build on UnblockingAPI: data
model, fetching code, scheduling, cost and UI. Read the one that fits before
planning, and adapt it to the user's stack:

| The user wants | Read |
| --- | --- |
| Google positions for keywords and domains over time | `references/rank-tracker.md` |
| Product prices watched, with alerts on changes or a target price | `references/price-monitor.md` |
| Listings from several sites, normalised into one searchable page | `references/listings-aggregator.md` |

For something close but different (a news monitor, a job board, a stock
checker), take the nearest recipe: they share the same shape.

## The shape every recipe shares

1. **Sources first.** Fetch one real URL from each site, look at the HTML and
   write a small parser per site in code (CSS selectors on the repeated item).
   When a site suddenly yields nothing, keep the last good data and flag it.
2. **Store every check.** One table for what is watched, one for each check
   with a timestamp, so the app can show history and change.
3. **Fetch on a schedule, in the background.** A scheduled job with a worker
   pool of 3-5, a 180 s timeout and backoff on 429/503/504, never inside a web
   request. The `build-app` skill has the rules.
4. **Tell the user the cost.** Per successful fetch: 1 credit when no browser was needed (non-rendered),
   25 when a browser ran (rendered) (Google, most big marketplaces and portals).
   Fetch one page per site with `render` unset
   and read `credits_used` to see which it is. Items x checks per day x 30 x that = credits per month; the
   recipe's Cost section has an example. Suggest the slowest schedule that
   still serves them, and the plan that covers it.

Start with a working fetch of one real URL from each source before building
the rest. In this conversation, `unblock_fetch` with `format: "html"` (and a
`select` to try a selector) shows the markup the app will receive.
