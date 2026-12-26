// Compares the desktop editor frame with the page the mobile site shows, element by element.
// node --import tsx scripts/mobile-briefing/check-blog-parity.ts <article.markup.md>...
// The editor adds bundle labels between paragraphs, so vertical position is compared inside each
// element (height) and not across the page.
import { strict as assert } from "node:assert";
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { chromium, type Page } from "@playwright/test";
import { MarkupStore } from "../../src/backend/blog/markup-store";
import { parse } from "../../src/domain/blog/blog-markup";
import { publicationPage } from "../../src/domain/blog/blog-page";
import { embeddedStyles, layoutPath } from "../../src/backend/blog/blog-page-styles";

const shot = (page: Page) =>
  page.evaluate(async () => {
    // Editing controls become the text they edit, as when the frame is captured for review.
    for (const field of document.querySelectorAll<HTMLInputElement>(".ce-tags,.ce-heading")) field.replaceWith(field.value);
    document.querySelectorAll(".ce-video").forEach((e) => e.remove());
    await document.fonts.ready;
    return [...document.querySelectorAll("h1,article p,article h2,article span,article img,article figure,article video,article section:not(.editor-bundle),article aside,article blockquote")].map((e) => {
      const r = e.getBoundingClientRect(), s = getComputedStyle(e);
      const media = ["IMG", "VIDEO"].includes(e.tagName) || !!e.querySelector("img,video");
      return [e.tagName, e.className, media ? "" : e.textContent, r.x, r.width, media ? 0 : r.height, s.fontFamily, s.fontSize, s.fontWeight, s.color, s.backgroundColor, s.textAlign, s.lineHeight, s.marginTop, s.marginBottom].join("|");
    });
  });

const browser = await chromium.launch({ headless: true });
let failed = 0;
try {
  await Promise.all(
    [0, 1, 2, 3].map(async (lane) => {
      const page = await browser.newPage();
      for (const [index, file] of process.argv.slice(2).entries()) {
        if (index % 4 !== lane) continue;
        const canon = await realpath(file);
        const doc = parse(await readFile(canon, "utf8"));
        const styles = await embeddedStyles(canon, doc.metadata);
        const store = new MarkupStore({
          format: "markup", canon, layout: layoutPath(canon),
          media: path.resolve(path.dirname(canon), String(doc.metadata?.media ?? "")),
        } as ConstructorParameters<typeof MarkupStore>[0]);
        const fonts = [...styles.matchAll(/@font-face\s*\{[^}]*\}/g)].map((m) => m[0]).join("");
        // The frame asks its server for fonts; give it the same embedded files.
        const editor = (await store.frame()).replace(/@font-face\s*\{[^}]*\}/g, "").replace(/<script.*?<\/script>/, "").replace("<style>", () => "<style>" + fonts);
        const site = "<!doctype html><html lang=ko><body>" + publicationPage(doc, styles).html;
        for (const width of [390, 1280]) {
          await page.setViewportSize({ width, height: 840 });
          const seen: string[][] = [];
          for (const html of [editor, site]) {
            await page.setContent(html, { waitUntil: "domcontentloaded" });
            seen.push(await shot(page));
          }
          const at = seen[0].findIndex((v, i) => v !== seen[1][i]);
          const same = at < 0 && seen[0].length === seen[1].length;
          if (!same) {
            failed++;
            console.log("DIFF", path.basename(path.dirname(canon)), width, "\n  app ", seen[0][at], "\n  site", seen[1][at]);
          } else console.log("same", path.basename(path.dirname(canon)), width, seen[0].length);
        }
      }
    }),
  );
} finally {
  await browser.close();
}
assert.equal(failed, 0, `${failed} pages differ`);
