# UnblockingAPI for Cursor

Fetch public web pages that block simple requests, and get clean Markdown
or HTML back.

This plugin adds UnblockingAPI's hosted MCP server to Cursor, plus an optional
rule that tells the agent when to use it. You need an UnblockingAPI account:
sign up at <https://unblockingapi.com> and pick a monthly plan (from $19 for 82,500 credits).

## What you get

| Tool | What it does | Cost |
| --- | --- | --- |
| `unblock_fetch` | Fetch a URL and get Markdown (default) or HTML (`format: "html"`), optionally narrowed with a CSS `select`. | Per successful fetch: 1 credit when no browser was needed (non-rendered), 25 when a browser ran (rendered); failures are free |
| `google_search`, `google_news`, `google_images`, `google_videos`, `google_maps`, `google_places` | One data tool per live data API: a few parameters in, the results as clean JSON. New APIs appear as they go live. | the API's fixed price per successful call (15 credits; Maps 45); failed and empty calls are free |
| `get_build_guide` | Guides for building apps on the UnblockingAPI REST API. | free |

All tools are read-only.

The rule `rules/unblockingapi.mdc` is not always applied: the agent picks it up
when it needs a page its own web tool can't read.

## Setup

### Hosted server (this plugin)

The plugin connects to `https://mcp.unblockingapi.com/mcp` (Streamable HTTP).
After installing it, open *Cursor Settings → MCP*, click **Login** next to
`unblockingapi`, sign in on the UnblockingAPI page that opens and click
*Allow*. Cursor never sees your API key, and you can disconnect it any time
under *Settings → Connected apps* at app.unblockingapi.com.

### With an API key instead of signing in

Add the server to `~/.cursor/mcp.json` yourself and send your key as a header:

```json
{
  "mcpServers": {
    "unblockingapi": {
      "url": "https://mcp.unblockingapi.com/mcp",
      "headers": { "Authorization": "Bearer your_api_key_here" }
    }
  }
}
```

### Local server (manual option)

The same server runs locally over stdio with `npx` (Node.js 18+):

```json
{
  "mcpServers": {
    "unblockingapi": {
      "command": "npx",
      "args": ["-y", "@unblockingapi/mcp"],
      "env": { "UNBLOCKINGAPI_KEY": "your_api_key_here" }
    }
  }
}
```

## Try it

> Use unblockingapi to list the top Google results for "wikipedia".

The agent should call `unblock_fetch` on the Google search URL and list the
results it read from the page.

## Links

- Docs: <https://unblockingapi.com/tools/cursor>
- Privacy: <https://unblockingapi.com/privacy>
- Support: <hello@unblockingapi.com>
- Source: <https://github.com/unblockingapi/mcp>
