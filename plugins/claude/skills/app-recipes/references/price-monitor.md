# Recipe: price monitor

Watch product pages and alert when a price changes or drops below a target.

## Data model

- `products`: url, name, target_price (optional), currency, location (country
  the price should be seen from), check_interval.
- `price_checks`: product_id, checked_at, price, in_stock, raw (what was parsed).

## Fetching

1. Fetch the product page and parse the price in code. Prefer structured hooks
   in the HTML: scripts (JSON-LD included) are stripped from responses, but
   `itemprop="price"` / `data-price` attributes and meta tags
   (`product:price:amount`) usually survive; fall back to the price element's text.
   Find the selector on one real response per shop and store it with the shop.
2. Set `location` so prices, currency and stock are the ones your users see.
3. Product pages often fill prices in with JavaScript; leave `render` unset (the
   API renders when needed) and add `wait_for: "<price selector>"` with
   `wait_state: "nonempty"` only if the first fetches miss it: a wait always uses
   a browser, so every check then costs 25 credits.

## Checking and alerting

- A scheduled job (hourly or daily per product), worker pool of 3-5, retries
  for 429/503/504.
- Compare with the previous check; on a change, store it and notify (email,
  Slack webhook, push). On a drop below `target_price`, send the alert once
  until it rises again.
- Treat a parse failure as "unknown", not as a price of 0, and surface it in the UI.

## UI

Product list with current price, change, last checked and a mini chart; a
product detail with the price history; add products by pasting a URL.

## Cost

Per product per check: 1 credit when the shop answers without a browser (many
smaller shops), 25 when it needs one (bot checks, prices filled in by JavaScript;
common on big shops). 50 products x 2 checks a day x 30 days = 3,000 checks a
month, 60 per product:

| Shops | Credits a month |
| --- | --- |
| All non-rendered | 3,000 x 1 = 3,000 |
| 40 products non-rendered, 10 rendered | 2,400 x 1 + 600 x 25 = 17,400 |
| All rendered | 3,000 x 25 = 75,000 |

All three fit Hobby (82,500); the last leaves little to spare. Leave `render` unset and read
`credits_used` on a first run to price it, then pick the plan from that. Check
shops that need a browser less often to save credits. Use `render: false` only to cap the cost,
on shops whose price is in the page without JavaScript.
