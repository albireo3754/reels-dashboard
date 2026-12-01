import { test, expect, type Page } from "@playwright/test";
import { useSharedApp } from "./helpers";

const output = (page: Page, id: string) =>
  page.evaluate(
    async (id) => (await window.reels!.workbench!.snapshot(id)).output,
    id,
  );
const write = (page: Page, id: string, text: string) =>
  page.evaluate(
    async ({ id, text }) => window.reels!.workbench!.write(id, text),
    { id, text },
  );
const panelHeight = (page: Page) =>
  page
    .getByRole("region", { name: "터미널", exact: true })
    .evaluate((element) => Math.round(element.getBoundingClientRect().height));

async function openShell(page: Page) {
  await page.getByRole("button", { name: "터미널", exact: true }).click();
  await page
    .getByTestId("dev-empty")
    .getByRole("button", { name: "터미널 열기", exact: true })
    .click();
  await expect(page.getByRole("tab")).toHaveCount(1);
  const [session] = (
    await page.evaluate(() => window.reels!.workbench!.state())
  ).sessions;
  await expect
    .poll(async () => {
      await write(page, session!.id, " echo ready-$((40+2))\r");
      return output(page, session!.id);
    })
    .toContain("ready-42");
  return session!.id;
}

test.describe("terminal panel size and wheel", () => {
  const shared = useSharedApp({ REELS_DEV_MODE: "1" });

  test("the top edge drags the panel height, which the shell sees and the app remembers", async () => {
    const { page } = shared;
    const id = await openShell(page);
    const before = await panelHeight(page);
    const handle = page.getByTestId("dev-resizer");
    const grip = (await handle.boundingBox())!;
    await page.mouse.move(grip.x + 200, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(grip.x + 200, grip.y - 150, { steps: 6 });
    await page.mouse.up();
    await expect.poll(() => panelHeight(page)).toBeGreaterThan(before + 120);
    const dragged = await panelHeight(page);
    // The shell gets the new row count (fit → resize → PTY).
    await write(page, id, " echo rows=$(stty size | cut -d' ' -f1)=\r");
    const rowsAfter = async () =>
      Number([...(await output(page, id)).matchAll(/rows=(\d+)=/g)].at(-1)?.[1] ?? 0);
    await expect.poll(rowsAfter).toBeGreaterThan(20);

    // Never taller than the window minus the top bar.
    await page.mouse.move(grip.x + 200, grip.y - 150);
    await page.mouse.down();
    await page.mouse.move(grip.x + 200, 0, { steps: 4 });
    await page.mouse.up();
    const viewport = await page.evaluate(() => innerHeight);
    expect(await panelHeight(page)).toBeLessThanOrEqual(viewport - 96);

    // Keyboard: the handle is a focusable separator.
    await handle.focus();
    const tall = await panelHeight(page);
    await page.keyboard.press("ArrowDown");
    await expect.poll(() => panelHeight(page)).toBe(tall - 24);

    await page.reload();
    await page.getByRole("button", { name: "터미널", exact: true }).click();
    await expect(page.getByTestId("dev-resizer")).toBeVisible();
    expect(await panelHeight(page)).toBe(tall - 24);
    expect(dragged).toBeGreaterThan(before);

    await page.getByTestId("dev-resizer").dblclick();
    await expect.poll(() => panelHeight(page)).toBe(before);
  });

  test("a trackpad swipe reaches a mouse-tracking program about once per row", async () => {
    const { page } = shared;
    const id = await openShell(page);
    // A stand-in for herdr / Claude Code: asks for SGR mouse reports and echoes what it reads.
    await write(
      page,
      id,
      " stty -icanon -echo; printf 'wheel-probe\\033[?1000h\\033[?1006h\\n'; cat -v\r",
    );
    await expect.poll(() => output(page, id)).toContain("wheel-probe");
    const terminal = (await page
      .locator('.dev-tabpanel:not([hidden]) .xterm-screen')
      .boundingBox())!;
    const rows = await page
      .locator(".dev-tabpanel:not([hidden]) .xterm-rows > div")
      .count();
    const cell = terminal.height / rows;
    await page.mouse.move(terminal.x + terminal.width / 2, terminal.y + terminal.height / 2);
    // Small pixel deltas like a macOS trackpad: 20 × 8px.
    for (let i = 0; i < 20; i++) await page.mouse.wheel(0, -8);
    const expected = Math.floor(160 / cell);
    const reports = async () =>
      ((await output(page, id)).split("wheel-probe").at(-1)!.match(/\[<64;/g) ?? []).length;
    // xterm alone sent one report per ~50px here (3 for this swipe).
    await expect.poll(reports).toBeGreaterThanOrEqual(expected - 1);
    expect(await reports()).toBeLessThanOrEqual(expected + 1);
    await write(page, id, "\x03");
  });
});
