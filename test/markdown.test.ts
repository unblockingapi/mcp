// Mirrors unblockingapi-core test/services/crawlers/markdown_writer_test.rb:
// the same pages, the same Markdown, so the MCP server and format=markdown agree.
import assert from "node:assert/strict";
import { test } from "node:test";
import { shapeBody } from "../src/page.js";

const md = (body: string, url?: string) => shapeBody(`<html><body>${body}</body></html>`, "markdown", undefined, false, url).body;

test("a link around a card puts the link on the card's heading", () => {
  const out = md(`<a href="/news/1"><img src="/a.jpg" alt=""><span>2 min</span><h3>Big news</h3><p>The teaser</p></a>`);
  assert.equal(out, "2 min\n\n### [Big news](/news/1)\n\nThe teaser");
});

test("a list of cards is not a Markdown list", () => {
  const out = md(`<ul><li><h2>One</h2><p>first</p></li><li><h2>Two</h2><p>second</p></li></ul>`);
  assert.equal(out, "## One\n\nfirst\n\n## Two\n\nsecond");
});

test("lists, nested and numbered", () => {
  const out = md(`<ul><li>a<ul><li>a1</li></ul></li><li>b</li></ul><ol start="3"><li>c</li><li>d</li></ol>`);
  assert.equal(out, "- a\n  - a1\n- b\n\n3. c\n4. d");
});

test("a table with header cells is a table; a layout table is one line per row", () => {
  const data = md("<table><tr><th>Plan</th><th>Price</th></tr><tr><td>Hobby</td><td colspan=2>$19</td></tr></table>");
  assert.equal(data, "| Plan | Price |  |\n| --- | --- | --- |\n| Hobby | $19 |  |");

  const layout = md(`<table><tr><td>1.</td><td><a href="https://e.com/s">Show HN: a thing</a> (e.com)</td></tr>
    <tr><td></td><td>287 points · 92 comments</td></tr></table>`);
  assert.equal(layout, "1. [Show HN: a thing](https://e.com/s) (e.com)\n\n287 points · 92 comments");
});

test("links to the same page keep their text, anchors disappear", () => {
  const out = md(`<h2>Intro<a href="#intro">¶</a></h2><p>See <a href="#x">below</a> or <a href="javascript:void(0)">here</a>.</p>`);
  assert.equal(out, "## Intro\n\nSee below or here.");
});

test("images: alt text kept, decoration and copies of the text dropped", () => {
  const out = md(`<p><img src="/chart.png" alt="Sales by month"> <img src="/x.gif"> <img src="data:image/gif;base64,R0" alt="pixel"></p>
    <div><img src="/t.jpg" alt="The title"><a href="/t">The title</a></div>
    <p><a href="/home"><img src="/logo.png" alt="Home"></a></p>`);
  assert.equal(out, "![Sales by month](/chart.png)\n\n[The title](/t)\n\n[Home](/home)");
});

test("relative links and images become absolute against the page", () => {
  const out = md(`<p><a href="/a b">A</a> <img src="i.png" alt="I"></p>`, "https://e.com/dir/page");
  assert.equal(out, "[A](https://e.com/a%20b) ![I](https://e.com/dir/i.png)");
});

test("a <base href> wins over the page address", () => {
  const html = `<html><head><base href="https://cdn.e.com/x/"></head><body><p><a href="y">Y</a></p></body></html>`;
  assert.equal(shapeBody(html, "markdown", undefined, false, "https://e.com/").body, "[Y](https://cdn.e.com/x/y)");
});

test("whitespace, entities and glued labels", () => {
  const out = md("<p>1&nbsp;000&nbsp;kr\n   for   <b> two </b></p><p><span>Live</span><span>See the studio</span> <span>$</span><span>19</span></p>");
  assert.equal(out, "1 000 kr for **two**\n\nLive See the studio $19");
});

test("code, quotes and rules", () => {
  const out = md(`<pre class="language-ruby"><code>puts 1
puts 2</code></pre><blockquote><p>said</p><p>twice</p></blockquote><hr><p>Use <code>gem install</code></p>`);
  assert.equal(out, "```ruby\nputs 1\nputs 2\n```\n\n> said\n>\n> twice\n\n---\n\nUse `gem install`");
});

test("form controls are dropped, a line that would read as structure is escaped", () => {
  const out = md("<div><button>Accept</button><select><option>SE</option></select><p>1. not a list</p><p># not a heading</p></div>");
  assert.equal(out, "\\1. not a list\n\n\\# not a heading");
});

test("a block repeated right after itself is written once", () => {
  assert.equal(md("<div><p>Tested by</p><p>Tested by</p></div>"), "Tested by");
});

test("line breaks stay line breaks", () => {
  assert.equal(md("<p>Street 1<br>Stockholm</p>"), "Street 1\nStockholm");
});
