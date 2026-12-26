import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { MarkupStore } from "../../src/backend/blog/markup-store";
import { parse } from "../../src/domain/blog/blog-markup";
import { publicationPage } from "../../src/domain/blog/blog-page";
import { documentBlogStyles, embeddedStyles, layoutPath } from "../../src/backend/blog/blog-page-styles";

const source = `---
markup: 1
title: "산책 <기록>"
media: ./media/
---

<Bundle id="B1" name="편집용 이름">
<Title>옛 제목</Title>
<Photo file="walk.gif" alt="길"/>

¶ P1
첫 줄
</Bundle>
`;

test("the editor frame and the published page share one page", async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "blog-page-")));
  try {
    const canon = path.join(root, "article.markup.md"), layout = layoutPath(canon);
    await mkdir(path.dirname(layout));
    await writeFile(canon, source);
    await writeFile(path.join(root, "body.woff2"), "font");
    await writeFile(layout, "<style>@font-face{font-family:a;src:url(../body.woff2)}@font-face{font-family:b;src:url(../gone.woff2)}.post-title h1{color:red}</style><main><article></article></main>");
    const doc = parse(source), styles = await embeddedStyles(canon, doc.metadata);
    assert.match(styles, /url\(data:font\/woff2;base64,Zm9udA==\)/);
    assert.doesNotMatch(styles, /gone\.woff2/);
    const page = publicationPage(doc, styles);
    assert.deepEqual(page.photos, ["walk.gif"]);
    assert.match(page.html, /<header class="post-title"><h1>산책 &lt;기록&gt;<\/h1><\/header>/);
    assert.doesNotMatch(page.html, /옛 제목|편집용 이름|walk\.gif/);
    const frame = await new MarkupStore({ format: "markup", canon, layout, media: path.join(root, "media") } as ConstructorParameters<typeof MarkupStore>[0]).frame();
    assert.match(frame, /<header class="post-title"><h1 contenteditable/);
    const beforeEditingCss = (html: string) => html.slice(html.indexOf("<style>"), html.indexOf("header{margin-bottom:20px}"));
    const withoutFontAddresses = (css: string) => css.replace(/url\([^)]*\)/g, "url()");
    const shell = (html: string) => withoutFontAddresses(beforeEditingCss(html));
    assert.ok(shell(page.html).length > 100);
    assert.equal(shell(frame), shell(page.html));
    assert.equal(await documentBlogStyles(canon, source), styles);
    assert.equal(await documentBlogStyles(canon, "# 메모"), undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
