import { test } from "node:test";
import assert from "node:assert/strict";
import {
  namesSgrMouse,
  sgrWheelReports,
  wheelSteps,
} from "../../src/frontend/features/dev-workspace/model/wheel";
import {
  clampPanelHeight,
  PANEL_MIN_HEIGHT,
  PANEL_TOP_RESERVE,
} from "../../src/frontend/features/dev-workspace/model/panel-height";

const PIXEL = 0;
const LINE = 1;
const PAGE = 2;

test("trackpad pixels become one report per cell height, carrying the remainder", () => {
  let partial = 0;
  let total = 0;
  const cellHeight = 16;
  const halfCell = cellHeight / 2;
  for (let i = 0; i < 20; i++) {
    const result = wheelSteps({ deltaY: -halfCell, deltaMode: PIXEL }, cellHeight, 30, partial);
    partial = result.partial;
    total += result.steps;
  }
  assert.equal(total, -10);
});

test("a change of direction drops the carried remainder", () => {
  const up = wheelSteps({ deltaY: -12, deltaMode: PIXEL }, 16, 30, 0);
  assert.equal(up.steps, 0);
  const down = wheelSteps({ deltaY: 16, deltaMode: PIXEL }, 16, 30, up.partial);
  assert.deepEqual(down, { steps: 1, partial: 0 });
});

test("line and page wheels, and one screenful at most per event", () => {
  assert.equal(wheelSteps({ deltaY: 3, deltaMode: LINE }, 16, 30, 0).steps, 3);
  assert.equal(wheelSteps({ deltaY: -1, deltaMode: PAGE }, 16, 24, 0).steps, -24);
  assert.equal(wheelSteps({ deltaY: 100_000, deltaMode: PIXEL }, 16, 24, 0).steps, 24);
  assert.deepEqual(wheelSteps({ deltaY: 0, deltaMode: PIXEL }, 16, 24, 0.5), {
    steps: 0,
    partial: 0.5,
  });
  assert.equal(wheelSteps({ deltaY: 10, deltaMode: PIXEL }, 0, 24, 0).steps, 0);
});

test("SGR wheel reports: 64 up, 65 down, one per step", () => {
  assert.equal(sgrWheelReports(-2, 5, 7), "\x1b[<64;5;7M\x1b[<64;5;7M");
  assert.equal(sgrWheelReports(1, 1, 1), "\x1b[<65;1;1M");
  assert.equal(sgrWheelReports(0, 1, 1), "");
});

test("DECSET parameter lists naming 1006", () => {
  assert.equal(namesSgrMouse([1000, 1006]), true);
  assert.equal(namesSgrMouse([[1006]]), true);
  assert.equal(namesSgrMouse([1000, 1002]), false);
});

test("panel height stays between the minimum and the room below the top bar", () => {
  assert.equal(clampPanelHeight(50, 900), PANEL_MIN_HEIGHT);
  assert.equal(clampPanelHeight(5000, 900), 900 - PANEL_TOP_RESERVE);
  assert.equal(clampPanelHeight(420.4, 900), 420);
  const windowShorterThanMinimum = 200;
  assert.equal(clampPanelHeight(300, windowShorterThanMinimum), PANEL_MIN_HEIGHT);
});
