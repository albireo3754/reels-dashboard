import { expect, test } from "@playwright/test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { launchApp, makeProfile, closeApp, cleanProfile } from "./helpers";

test("background QA has no notification polling or badge, and the app has no run-opening channel", async () => {
  const profile = await makeProfile();
  const runs = ["first", "target"].map((name) => ({
    runId: name,
    title: `Synthetic ${name}`,
    workspace: "/synthetic",
    instructions: "Synthetic workflow",
    trackedFiles: [],
    maxRevisions: 2,
    revisions: 0,
    sequence: 0,
    stage: "prepare",
    status: "waiting",
    history: [],
    textApproval: {},
    layoutFiles: [],
  }));
  let reads = 0;
  const server = createServer((_req, res) => {
    reads++;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ runs }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  let electron;
  try {
    const { port } = server.address() as AddressInfo;
    electron = await launchApp(profile, true, {
      REELS_WORKFLOW_URL: `http://127.0.0.1:${port}`,
    });
    const page = await electron.firstWindow();
    await expect(page.getByRole("button", { name: "대시보드", exact: true })).toBeVisible();
    // Screens may read the run list once when they load (weekly goals do); background QA
    // must not poll it. Let the first reads settle, then no new read may arrive.
    await page.waitForTimeout(1500);
    const settled = reads;
    await page.waitForTimeout(3200);
    expect(reads).toBe(settled);
    expect(await electron.evaluate(({ app }) => app.getBadgeCount())).toBe(0);
    // A notification click only brings the window forward: there is no workflow screen to open.
    expect(await page.evaluate(() => "onOpen" in (window.reels?.workflow ?? {}))).toBe(false);
    await expect(page.getByRole("button", { name: "워크플로", exact: true })).toHaveCount(0);
  } finally {
    await closeApp(electron);
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    await cleanProfile(profile);
  }
});
