# UnblockingAPI for Claude Code

Read web pages that need JavaScript or refuse simple requests, and get clean
Markdown or HTML back. The plugin connects Claude Code to the
hosted UnblockingAPI server at `https://mcp.unblockingapi.com/mcp` and signs in
with your UnblockingAPI account, so there is no API key to copy.

## Install

```
/plugin marketplace add unblockingapi/mcp
/plugin install unblockingapi@unblockingapi-plugins
```

Then run `/mcp`, pick **unblockingapi** and choose **Authenticate**. A browser
opens on app.unblockingapi.com: sign in (or create an account) and approve. Or run `/unblockingapi:setup` and Claude walks you through it.

## What you get

- **Tools:** `unblock_fetch` (read a page; the API picks a plain fetch or a real
  browser per site) and
  `get_build_guide` (guides for building apps on the API). Both are read-only.
- **Skills:** `unblock` for reading pages, and `build-app` and `app-recipes`
  for writing code on the REST API (a rank tracker, price monitor or listings
  aggregator, for example).
- **Command:** `/unblockingapi:setup` checks sign-in, the connection and your
  credits.

A successful fetch costs 1 credit when no browser was needed (non-rendered) and 25 when
a browser ran (rendered). Every request includes stealth and premium proxies; `location` never changes the price, and failures are free.
Fetching needs a monthly plan (from $19 for 82,500 credits): <https://app.unblockingapi.com/billing>.

## Links

- Setup guide and troubleshooting: <https://github.com/unblockingapi/mcp/blob/main/docs/claude-setup.md>
- Support: <https://unblockingapi.com/contact>
- Privacy policy: <https://unblockingapi.com/privacy>
- Terms: <https://unblockingapi.com/terms>
