// Mirrors unblockingapi-core test/services/crawlers/main_content_test.rb: the
// same pages, the same verdicts, so the MCP server and format=markdown agree.
import assert from "node:assert/strict";
import { test } from "node:test";
import { shapeBody } from "../src/page.js";

const md = (html: string, mainContent = true) => shapeBody(html, "markdown", undefined, mainContent).body;
const prose = (word: string, n = 12) =>
  Array.from({ length: n }, (_, i) => `${word} sentence ${i} with some words in it.`).join(" ");

test("an article keeps its text and loses the site's menus, header, footer and sidebar", () => {
  const out = md(`<html><body>
    <header class="site-header"><a href="/">Logo</a><nav><a href="/news">News</a><a href="/sport">Sport</a></nav></header>
    <div class="layout">
      <article>
        <header><h1>The headline</h1><p class="byline">By A. Writer</p></header>
        <p>${prose("Story")}</p>
        <aside class="callout">A callout inside the story.</aside>
      </article>
      <aside class="sidebar"><h3>Most read</h3><a href="/x">Other story</a></aside>
    </div>
    <div class="share-bar"><a href="https://x.com/share">Share on X</a></div>
    <div class="newsletter-signup"><p>Get our newsletter</p><button>Subscribe</button></div>
    <footer><p>© Site AB. All rights reserved.</p></footer>
    </body></html>`);

  assert.match(out, /# The headline/);
  assert.match(out, /By A\. Writer/);
  assert.match(out, /Story sentence 11/);
  assert.match(out, /A callout inside the story\./);
  for (const gone of ["Logo", "Sport", "Most read", "Share on X", "newsletter", "All rights reserved"]) {
    assert.ok(!out.includes(gone), gone);
  }
});

test("a single <main> is the content", () => {
  const out = md(`<body><div class="top">Top bar text</div>
    <main><h1>Docs page</h1><p>${prose("Docs")}</p></main>
    <div class="bottom">Bottom links</div></body>`);

  assert.ok(out.startsWith("# Docs page"), out);
  assert.ok(!out.includes("Top bar text"));
  assert.ok(!out.includes("Bottom links"));
});

test("an in-house cookie bar goes, even outside any vendor's markup", () => {
  const out = md(`<body>
    <div class="x9f"><p>Vi använder kakor för att förbättra din upplevelse.</p>
      <button>Acceptera alla</button><button>Neka</button></div>
    <div><h1>Produkt</h1><p>${prose("Product")}</p></div></body>`);

  assert.ok(!out.includes("kakor"));
  assert.ok(!out.includes("Acceptera"));
  assert.match(out, /Product sentence 11/);
});

test("a paragraph about baking cookies with real links stays", () => {
  const out = md(`<body><main><h1>Recipe</h1>
    <p>These cookies are easy. See <a href="/recipes/settings">oven settings</a> first.</p>
    <p>${prose("Bake")}</p></main></body>`);

  assert.match(out, /These cookies are easy\./);
});

test("a listing without main or article keeps every item", () => {
  const items = Array.from({ length: 20 }, (_, i) => `<li class='product'><a href='/p/${i + 1}'>Product ${i + 1}</a> <span class='price'>${i + 1}9 kr</span></li>`).join("");
  const out = md(`<body><nav><a href="/">Home</a><a href="/cat">Category</a></nav>
    <div class="grid"><h1>Shoes</h1><ul>${items}</ul></div><footer>Footer text</footer></body>`);

  for (let i = 1; i <= 20; i++) assert.match(out, new RegExp(`Product ${i}\\b`));
  assert.ok(!out.includes("Footer text"));
  assert.ok(!out.includes("Category"));
});

test("a layout wrapper with a furniture-like class is not removed", () => {
  const out = md(`<body><div class="page has-sidebar"><div class="content"><h1>Title</h1><p>${prose("Body")}</p></div>
    <div class="sidebar">Side links</div></div></body>`);

  assert.match(out, /Body sentence 11/);
  assert.ok(!out.includes("Side links"));
});

test("a BEM modifier does not make a block furniture", () => {
  const cards = Array.from({ length: 6 }, (_, i) => `<div class='price-grid price-grid--sidebar'><p>Plan ${i + 1}: ${i + 1}0 € per month for ${prose("Plan", 2)}</p></div>`).join("");
  const out = md(`<body><main><h1>Pricing</h1>${cards}</main></body>`);

  for (let i = 1; i <= 6; i++) assert.match(out, new RegExp(`Plan ${i}:`));
});

test("when the cut leaves almost nothing, the whole page comes back", () => {
  const out = md(`<body><aside><h2>Everything is in an aside</h2><p>${prose("Aside")}</p></aside><main><p>tiny</p></main></body>`);

  assert.match(out, /Aside sentence 11/);
  assert.match(out, /tiny/);
});

test("main_content false converts the whole page; select is never cut", () => {
  const html = `<body><nav><a href='/'>Home</a></nav><main><h1>T</h1><p>${prose("Main")}</p></main><footer>Foot</footer></body>`;

  const whole = md(html, false);
  assert.match(whole, /\[Home\]\(\/\)/);
  assert.match(whole, /Foot/);

  const content = md(html);
  assert.ok(!content.includes("[Home](/)"));
  assert.ok(!content.includes("Foot"));

  assert.equal(shapeBody(html, "markdown", "footer").body, "Foot");
});

test("a language switcher goes with its label, the title next to it stays", () => {
  const out = md(`<body><main>
    <div class="title-row"><h1>Web scraping</h1>
      <div class="langs"><span>3 languages</span><ul>
        <li><a href="https://de.e.org/x" hreflang="de" lang="de">Deutsch</a></li>
        <li><a href="https://fr.e.org/x" hreflang="fr" lang="fr">Français</a></li>
        <li><a href="https://sv.e.org/x" hreflang="sv" lang="sv">Svenska</a></li>
      </ul><a href="/edit">Edit links</a></div>
    </div>
    <p>${prose("Main")}</p>
    </main></body>`);
  assert.match(out, /# Web scraping/);
  assert.match(out, /Main sentence 11/);
  for (const gone of ["Deutsch", "3 languages", "Edit links"]) assert.ok(!out.includes(gone), gone);
});
