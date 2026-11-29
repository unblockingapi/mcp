# Recipe: listings aggregator

One page that lists properties (or jobs, cars, products) from several sites,
normalised into one schema, with filters and links back to the source.

## 1. Pick the sources and how to read each

For each source site, fetch one real search-results page with `parse: true`:

1. `response_format: "json"`: UnblockingAPI keeps a parser for that site, and
   `response` holds the listings as fields. Note the shape and map it.
2. `parse: "unavailable"`: no parser covers it (yet). Parse the listing cards
   from the HTML in code (cheerio or linkedom, BeautifulSoup or selectolax),
   selecting the repeated card element.

Store per source whether it uses `parse: true`, and branch on
`response_format` rather than assuming it. For a JSON source, handle
`parse_error: true` (the site changed its markup) by keeping the last good data
for that run, or with an HTML parser as a fallback. Coverage grows, so re-check
the HTML-only sources with `parse: true` now and then.

Use the source's search/listing pages (with filters in the URL), not one request
per property: a results page yields 20-50 listings per credit. Fetch detail pages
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

Write one small mapper per source from its JSON (or your HTML parser's output) to `Listing`; parse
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

One credit per results page per refresh. 5 sources x 3 search pages x 4 runs a
day = ~1,800 credits/month.
