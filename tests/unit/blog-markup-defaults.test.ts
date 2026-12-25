import assert from "node:assert/strict";
import { test } from "node:test";
import { BODY_PX, SE_FONT_STEPS, SIZE_ROLES } from "../../src/domain/blog/blog-markup";

// 2026-12-16 사용자: 블로그 기본 크기를 +2px(SmartEditor에 없는 크기는 바로 위 단계)로 일관되게 올린다.
test("default sizes are body 19, up 24, strong-up 28, title 34, down and aside 15", () => {
  assert.equal(BODY_PX, 19);
  assert.deepEqual(
    Object.fromEntries(Object.entries(SIZE_ROLES).map(([k, v]) => [k, v.px])),
    { up: 24, "strong-up": 28, title: 34, down: 15, aside: 15 },
  );
  for (const v of [BODY_PX, ...Object.values(SIZE_ROLES).map((r) => r.px)]) assert.ok((SE_FONT_STEPS as readonly number[]).includes(v), `${v} is a SmartEditor step`);
});
