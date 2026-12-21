import { build } from "esbuild";
import { webkit } from "@playwright/test";
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const sample = `---
markup: 1
title: "테스트"
---
<Bundle id="B01" name="시작">
<Photo file="food.jpg" alt="음식"/>

¶ P1
첫째 줄
둘째 줄 🍚

<Sticker id="S01" preset="yum"/>
</Bundle>`;
const run = spawnSync(
  process.execPath,
  ["artifacts/blog-preview.cjs", "tests/fixtures/blog-preview.html"],
  { input: sample, encoding: "utf8" },
);
assert.equal(run.status, 0, run.stderr);
const { html, photos } = JSON.parse(run.stdout);
assert.deepEqual(photos, ["food.jpg"]);
assert.match(html, /첫째 줄<br>둘째 줄 🍚/);
assert.match(html, /data-sticker-id="S01"/);
assert.doesNotMatch(html, /stale|<script|food.jpg/);
const bundle = await build({
  stdin: {
    contents: `import {createRoot} from 'react-dom/client';
 import {BlogBody} from './packages/briefing/BlogBody';
 const root=createRoot(document.querySelector('article'));
 window.show=blocks=>root.render(<BlogBody blocks={blocks}/>);`,
    resolveDir: process.cwd(),
    loader: "tsx",
  },
  bundle: true,
  write: false,
  outdir: "artifacts",
  jsx: "automatic",
});
const browser = await webkit.launch({ headless: true });
try {
  const page = await browser.newPage();
  await page.setContent(
    '<main class="blog-library blog-publication"><article></article></main>',
  );
  await page.addStyleTag({
    content:
      "body{margin:0}" +
      readFileSync("apps/mobile-briefing/app/blog/reader.css", "utf8"),
  });
  for (const file of bundle.outputFiles) {
    if (file.path.endsWith(".js"))
      await page.addScriptTag({ content: file.text });
    else await page.addStyleTag({ content: file.text });
  }
  await page.evaluate(() => window.show([{ kind: "emoji", value: "😋" }]));
  await page.locator(".blog-emoji").waitFor();
  const photo = await page.evaluate(() =>
    document.createElement("canvas").toDataURL("image/jpeg"),
  );
  const blocks = process.argv[2]
    ? JSON.parse(readFileSync(resolve(process.argv[2]), "utf8")).blocks
    : [
        { kind: "publication", value: html },
        { kind: "photo", value: photo },
      ];
  await page.evaluate((b) => window.show(b), blocks);
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 840 });
    const frame = page.frameLocator("iframe");
    await frame.locator(".blog-sticker-slot").first().waitFor();
    await frame.locator("body").evaluate(async (body) => {
      await Promise.all(
        [...body.querySelectorAll("img")].map((i) => i.decode()),
      );
      await body.ownerDocument.fonts.ready;
    });
    await page.waitForFunction(() => {
      const f = document.querySelector("iframe");
      return (
        f.clientHeight ===
        Math.ceil(f.contentDocument.body.getBoundingClientRect().height)
      );
    });
    assert.equal(await frame.locator("img").count(), blocks.length - 1);
    assert.equal(
      await frame.locator("html").evaluate((e) => e.scrollWidth),
      width,
    );
    if (process.argv[3]) {
      const ref = await browser.newPage({ viewport: { width, height: 840 } });
      await ref.goto(pathToFileURL(process.argv[3]).href);
      const metrics = async (body) => {
        await body.ownerDocument.fonts.ready;
        return [
          ...body.querySelectorAll(
            "h1,article p,article img,.blog-sticker-slot",
          ),
        ].map((el) => {
          const r = el.getBoundingClientRect();
          return [r.x, r.y, r.width, r.height];
        });
      };
      const a = await ref.locator("body").evaluate(metrics),
        b = await frame.locator("body").evaluate(metrics);
      assert.equal(a.length, b.length);
      const delta = Math.max(
        ...a.flat().map((v, i) => Math.abs(v - b.flat()[i])),
      );
      console.log(a.length, "elements, max delta", delta);
      assert.equal(delta, 0);
      await ref.close();
    }
    console.log(
      width,
      await frame
        .locator("article")
        .evaluate((e) => [
          e.clientHeight,
          getComputedStyle(e).fontFamily,
          getComputedStyle(e).fontSize,
        ]),
    );
  }
} finally {
  await browser.close();
}
