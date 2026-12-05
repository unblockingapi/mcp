# Recipe: listings aggregator

One page that lists properties (or jobs, cars, products) from several sites,
normalised into one schema, with filters and links back to the source.

## 1. Pick the sources and how to read each

For each source site, fetch one real search-results page and look at the HTML.
Find the element that repeats once per listing (the card) and the fields inside
it, then write a small parser for that source in code (cheerio or linkedom,
BeautifulSoup or selectolax): select the cards, read each field.

Prefer stable hooks (`data-*` attributes, `itemprop`, ids, link patterns) over
generated class names. Scripts are stripped from responses, so read from the
markup, not from embedded script JSON. A site can change its markup at any
time: when a source suddenly yields no cards, keep the last good data for that
run and flag the source.

Use the source's search/listing pages (with filters in the URL), not one request
per property: a results page yields 20-50 listings per request. Fetch detail pages
only for listings you show in full.

## 2. Normalise

```ts
type Listing = {
  source: string;          // "idealista"
  sourceId: string;        // the site's id or the URL
  url: string;             // link back to the original
  title: string;
  price: number | null;    // parsed number
  currency: string;        // "EUR"
  location: string;
  bedrooms: number | null;
  areaM2: number | null;
  image: string | null;
  fetchedAt: string;
};
```

Write one small mapper per source from your HTML parser's output to `Listing`; parse
prices and sizes defensively (strip currency symbols, thousands separators).

## 3. Refresh

- A scheduled job per source (every few hours is plenty for real estate), using
  the source country's two-letter code as the API `location`.
- Upsert by `(source, sourceId)`; keep `firstSeenAt` and `lastSeenAt`, and hide
  listings not seen in the last few runs.
- Deduplicate across sources by a normalised key (address + price + size) when
  agencies list the same property.
- Store images as URLs pointing to the source (or cache them yourself if the
  terms allow); always link back to the original listing.

## 4. The page

Filters (price range, area, bedrooms, source), sorting (newest, price), cards
with image, price, key facts and the source's name, and a detail view linking
out. Serve from your database, never by fetching live on page load.

## Cost

Per results page per refresh: 1 credit when the source answers without a browser
(many smaller sites), 25 when it needs one (most big portals). 5 sources x 3
search pages x 4 runs a day x 30 days = 1,800 requests a month, 360 per source:

| Sources | Credits a month |
| --- | --- |
| All non-rendered | 1,800 x 1 = 1,800 |
| 2 non-rendered, 3 rendered | 720 x 1 + 1,080 x 25 = 27,720 |
| All rendered | 1,800 x 25 = 45,000 |

All three fit Hobby (82,500). Leave `render` unset and read
`credits_used` on a first run to price it. Refresh sources that need a browser less often to save
credits. Use `render: false` only to cap the cost, on sources that list
everything without JavaScript.
