import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { markupFixture } from "../fixtures/markup-editor";
import {
  applyRemoteEdit,
  outlineOf,
  trimStyleEdges,
  type RemoteEdit,
} from "../../src/backend/blog/remote-edit";
import { parse } from "../../src/domain/blog/blog-markup";
import { fingerprint, paragraphNodes } from "../../src/backend/blog/blog-markup-source";
import { readInline } from "../../src/domain/blog/canonical-blog";

type Config = Awaited<ReturnType<typeof markupFixture>>;
const ID = "11111111-1111-4111-8111-111111111111";

async function withCanon(run: (config: Config) => Promise<void>) {
  const root = await mkdtemp(path.join(os.tmpdir(), "blog-remote-edit-"));
  try {
    await run(await markupFixture(root));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
const read = (config: Config) => readFile(config.canon, "utf8");
const paragraphs = async (config: Config) => paragraphNodes(parse(await read(config)));
const lines = async (config: Config) =>
  (await paragraphs(config)).map((p) => [p.id, p.lines.join("\n")]);
const edit = (paragraphId: string, before: string, text: string): RemoteEdit => ({
  id: ID,
  paragraphId,
  baseRevision: "0".repeat(64),
  before,
  text,
  origin: "mobile",
});
const styledTexts = (p: { lines: string[]; marks: { line: number; start: number; end: number }[] }) =>
  p.marks.map((m) => p.lines[m.line].slice(m.start, m.end));

test("new text keeps the emphasis of the words that stay", () =>
  withCanon(async (config) => {
    const result = await applyRemoteEdit(config, edit("P1", "First line", "First sentence"));
    assert.deepEqual(result, { status: "applied", resultRevision: fingerprint(await read(config)) });
    const [p1, p2] = await paragraphs(config);
    assert.deepEqual(p1.lines, ["First sentence"]);
    assert.deepEqual(styledTexts(p1), ["First"]);
    assert.equal(p1.marks[0].role, "main");
    assert.deepEqual(p2.lines, ["Second line"]);
  }));

test("a paragraph that changed or is gone is left alone", () =>
  withCanon(async (config) => {
    const before = await read(config);
    assert.deepEqual(await applyRemoteEdit(config, edit("P1", "First line ", "Mine")), {
      status: "conflict",
      errorCode: "PARAGRAPH_CHANGED",
    });
    assert.deepEqual(await applyRemoteEdit(config, edit("P9", "First line", "Mine")), {
      status: "conflict",
      errorCode: "PARAGRAPH_MISSING",
    });
    assert.deepEqual(await applyRemoteEdit(config, edit("P1", "First line", " \n ")), {
      status: "rejected",
      errorCode: "TEXT_INVALID",
    });
    assert.equal(await read(config), before);
  }));

test("a blank line adds a paragraph once, even when the same proposal is retried", () =>
  withCanon(async (config) => {
    const add = edit("P1", "First line", "First line\n\nAdded paragraph");
    assert.equal((await applyRemoteEdit(config, add)).status, "applied");
    const expected = [["P1", "First line"], ["P3", "Added paragraph"], ["P2", "Second line"]];
    assert.deepEqual(await lines(config), expected);
    const [[, firstParagraphAfterEdit]] = await lines(config);
    assert.equal(firstParagraphAfterEdit, add.before);
    const saved = await read(config);
    assert.deepEqual(await applyRemoteEdit(config, add), {
      status: "applied",
      resultRevision: fingerprint(saved),
    });
    assert.equal(await read(config), saved);
  }));

test("another paragraph changed first and the edit still lands", () =>
  withCanon(async (config) => {
    await writeFile(config.canon, (await read(config)).replace("Second line", "Outside"));
    const result = await applyRemoteEdit(config, edit("P1", "First line", "First changed"));
    assert.equal(result.status, "applied");
    assert.deepEqual(await lines(config), [["P1", "First changed"], ["P2", "Outside"]]);
  }));

test("reserved characters are stored full-width and a retry does not write again", () =>
  withCanon(async (config) => {
    const typed = edit("P2", "Second line", "a < b ** c == d");
    assert.equal((await applyRemoteEdit(config, typed)).status, "applied");
    assert.equal((await paragraphs(config))[1].lines[0], "a ＜ b ＊＊ c ＝＝ d");
    const saved = await read(config);
    const dir = path.join(path.dirname(config.canon), ".history", "article.md");
    const history = (await readdir(dir)).sort();
    assert.deepEqual(await applyRemoteEdit(config, typed), {
      status: "applied",
      resultRevision: fingerprint(saved),
    });
    assert.equal(await read(config), saved);
    assert.deepEqual((await readdir(dir)).sort(), history);
  }));

test("inserted words never take the emphasis of letters or spaces they share", () =>
  withCanon(async (config) => {
    await writeFile(
      config.canon,
      (await read(config))
        .replace("⟦First⟧¹ line", "The ⟦best noodle⟧¹ here, really")
        .replace("Second line", "국물이 ⟦정말 진한⟧¹ 라멘\n  ¹ 적갈 up19 · main"),
    );
    const cases: Array<[string, string, string, string[]]> = [
      ["P1", "The best noodle here, really", "Then the bigger best noodle here, but really", ["best noodle"]],
      ["P2", "국물이 정말 진한 라멘", "이 집은 국물이, 정말 진한 라멘 정말", ["정말 진한"]],
    ];
    for (const [id, before, text, styled] of cases) {
      assert.equal((await applyRemoteEdit(config, edit(id, before, text))).status, "applied");
      const p = (await paragraphs(config)).find((n) => n.id === id)!;
      assert.equal(p.lines.join("\n"), text);
      assert.deepEqual(styledTexts(p), styled);
    }
    const current = "이 집은 국물이, 정말 진한 라멘 정말";
    const withWordInsideEmphasis = current.replace("정말 진한", "정말 아주 진한");
    const emphasisSplitWithoutEdgeSpaces = ["정말", "진한"];
    await applyRemoteEdit(config, edit("P2", current, withWordInsideEmphasis));
    assert.deepEqual(styledTexts((await paragraphs(config))[1]), emphasisSplitWithoutEdgeSpaces);
  }));

test("an emoji swapped inside an emphasized phrase is not cut in half", () =>
  withCanon(async (config) => {
    const leadingSurrogate = (emoji: string) => emoji.charCodeAt(0);
    assert.equal(leadingSurrogate("😀"), leadingSurrogate("😃"));
    await writeFile(config.canon, (await read(config)).replace("⟦First⟧¹", "⟦맛집😀⟧¹"));
    const swap = edit("P1", "맛집😀 line", "맛집😃 line");
    const result = await applyRemoteEdit(config, swap);
    assert.deepEqual(result, { status: "applied", resultRevision: fingerprint(await read(config)) });
    const [p1] = await paragraphs(config);
    assert.deepEqual(p1.lines, ["맛집😃 line"]);
    assert.deepEqual(styledTexts(p1), ["맛집"]);
    assert.deepEqual(await applyRemoteEdit(config, swap), result);
  }));

test("trimStyleEdges drops stray styles, keeps the text and untouched runs", () => {
  const styled = (source: string) =>
    readInline(source).filter((r) => Object.keys(r.style).length).map((r) => r.text);
  assert.deepEqual(styled(trimStyleEdges("**ab** c **de**", "**abde** c")), []);
  assert.deepEqual(styled(trimStyleEdges("x **a, b** y", "x**,** a** **b")), []);
  assert.equal(trimStyleEdges("**a b**", "z** a **z"), "z **a** z");
  const paddedHighlight = "== a ==";
  assert.equal(trimStyleEdges(`${paddedHighlight} b`, `${paddedHighlight} c`), `${paddedHighlight} c`);
});

test("the history says which proposal wrote the change", () =>
  withCanon(async (config) => {
    await applyRemoteEdit(config, { ...edit("P2", "Second line", "From chat"), origin: "chat" });
    const dir = path.join(
      path.dirname(config.canon), ".history", "article.md", "content-evals", "transactions",
    );
    const origins = await Promise.all(
      (await readdir(dir)).map(
        async (name) => JSON.parse(await readFile(path.join(dir, name), "utf8")).context?.origin,
      ),
    );
    assert.deepEqual(origins, ["chat:" + ID]);
  }));

test("the outline carries the exact text and locks what only the Mac can edit", () =>
  withCanon(async (config) => {
    const text = (await read(config)).replace(
      "\n</Bundle>",
      "\n\n¶ P3\n" + "가".repeat(1201) + "\n\n¶ P4\nliteral ** stars\n\n¶ P5\nTwo \nlines\n\n¶ P6\n</Bundle>",
    );
    const outline = outlineOf(text);
    assert.equal(outline.revision, fingerprint(text));
    assert.equal(outline.title, "Example article");
    assert.deepEqual(outline.paragraphs.slice(0, 2), [
      { id: "P1", bundle: "First", text: "First line" },
      { id: "P2", bundle: "First", text: "Second line" },
    ]);
    assert.deepEqual(
      outline.paragraphs.filter((p) => p.locked).map((p) => p.id),
      ["P3", "P4", "P6"],
    );
    assert.equal(outline.paragraphs.find((p) => p.id === "P5")!.text, "Two \nlines");
  }));
