import { test } from "node:test";
import assert from "node:assert/strict";
import { lineEndFragments, rows, type LaidOutChar } from "../../src/domain/blog/blog-line-ends";

const CHAR_WIDTH = 16;
const CHAR_HEIGHT = 20;
const ROW_HEIGHT = 24;
const layout = (text: string, perRow: number): LaidOutChar[] =>
  [...text].map((ch, i) => {
    const row = Math.floor(i / perRow),
      col = i % perRow;
    return { ch, top: row * ROW_HEIGHT, bottom: row * ROW_HEIGHT + CHAR_HEIGHT, left: col * CHAR_WIDTH };
  });

test("rows split where a character moves down or back to the left", () => {
  assert.deepEqual(rows(layout("가나다라마바", 4)), ["가나다라", "마바"]);
  assert.deepEqual(rows(layout("가나다", 4)), ["가나다"]);
});

test("only a last row of one or two visible characters is reported", () => {
  const charsPerRow = 10;
  const line = (text: string, n: number) => ({ bundle: "b1", paragraph: 1, line: n, chars: layout(text, charsPerRow) });
  const longLastRow = line("국물이 아주 진하고 좋았어요.", 1);
  const threeCharLastRow = line("국물이 진하고 맛있었다.", 2);
  const twoCharLastRow = line("국물이 진하고 맛있다.", 3);
  const singleRow = line("짧은 줄이에요.", 4);
  const spaceAndOneCharLastRow = line("국물이 진하고 좋다 요", 5);
  const found = lineEndFragments([longLastRow, threeCharLastRow, twoCharLastRow, singleRow, spaceAndOneCharLastRow], 360);
  assert.deepEqual(
    found.map((f) => [f.line, f.tail]),
    [
      [3, "다."],
      [5, "요"],
    ],
  );
  assert.equal(found[0].width, 360);
  assert.equal(found[0].text, "국물이 진하고 맛있다.");
  const maxTailChars = 3;
  assert.equal(lineEndFragments([line("국물이 진하고 맛있었다.", 1)], 390, maxTailChars).length, 1);
});
