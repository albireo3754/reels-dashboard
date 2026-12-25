import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { frameScript } from "../../src/frontend/blog-frame/frame-script";
import { DEFAULT_PALETTE, EMPHASIS_COMBO, parse } from "../../src/domain/blog/blog-markup";
import { renderHtml } from "../../src/domain/blog/blog-markup-render";
import { paragraphNodes } from "../../src/backend/blog/blog-markup-source";
import { MarkupStore } from "../../src/backend/blog/markup-store";
import { markupFixture } from "../fixtures/markup-editor";

test("selection toolbar exposes green and preserves selection on mouse down", () => {
  const buttons: { textContent: string; listeners: Record<string, (event?: unknown) => void> }[] = [];
  const commands: [string, string][] = [];
  // Execute the actual toolbar construction without starting the rest of the frame.
  const start = frameScript.indexOf("function quickButton(");
  const end = frameScript.indexOf("function attachToChat(");
  assert.ok(start >= 0 && end > start);
  runInNewContext(frameScript.slice(start, end), {
    document: {
      documentElement: { dataset: { markup: "true" } },
      createElement: () => ({
        textContent: "", listeners: {} as Record<string, unknown>,
        addEventListener(name: string, action: unknown) { this.listeners[name] = action; },
      }),
    },
    quick: { append: (button: typeof buttons[number]) => buttons.push(button) },
    formatRange: (command: string, value: string) => commands.push([command, value]),
  });
  const green = buttons.find(b => b.textContent === "초록색");
  assert.ok(green);
  let prevented = false;
  green.listeners.mousedown({ preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  green.listeners.click();
  assert.deepEqual(commands.pop(), ["foreColor", DEFAULT_PALETTE.find(p => p.name === "초록")!.hex]);
  buttons.find(b => b.textContent === "적갈색")!.listeners.click();
  buttons.find(b => b.textContent === "노랑 형광펜")!.listeners.click();
  assert.deepEqual(commands, [["foreColor", "#a64132"], ["hiliteColor", "#fff8b2"]]);
  buttons.find(b => b.textContent === "연두 형광펜")!.listeners.click();
  assert.deepEqual(commands.pop(), ["hiliteColor", "#e3fdc8"]);
  buttons.find(b => b.textContent === "하늘 형광펜")!.listeners.click();
  assert.deepEqual(commands.pop(), ["hiliteColor", "#bdfbfa"]);
  buttons.find(b => b.textContent === EMPHASIS_COMBO.label)!.listeners.click();
  assert.equal(commands.pop()![0], "combo");
});

test("green selection saves as the named markup token and renders after reopening", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "blog-quick-green-"));
  try {
    const config = await markupFixture(root);
    const store = new MarkupStore(config), before = await store.load();
    const saved = await store.save({ revision: before.revision, edits: [{
      id: "P2", source: 'Second <span style="color:rgb(84,184,0);font-weight:700;background-color:#fff8b2">line</span>',
    }] });
    assert.deepEqual(saved.skipped, []);
    const source = await readFile(config.canon, "utf8");
    assert.match(source, /초록/);
    const doc = parse(source), paragraphs = paragraphNodes(doc);
    const p2 = paragraphs.find(p => p.id === "P2")!;
    assert.deepEqual(p2.lines, ["Second line"]);
    assert.deepEqual(p2.marks[0].style, { color: "#54b800", background: "#fff8b2", weight: 700 });
    assert.equal(p2.marks[0].start, 7);
    assert.equal(p2.marks[0].end, 11);
    assert.match(renderHtml(doc), /color: #54b800/);
    const reopened = await new MarkupStore(config).load();
    assert.match(reopened.paragraphs.find(p => p.id === "P2")!.source, /#54b800/);
    assert.equal(reopened.paragraphs.find(p => p.id === "P1")!.source, before.paragraphs.find(p => p.id === "P1")!.source);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
