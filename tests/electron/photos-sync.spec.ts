import { test, expect, type ElectronApplication } from "@playwright/test";
import { Client, type StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { access, readdir } from "node:fs/promises";
import path from "node:path";
import { writeFakeAside } from "../fixtures/scheduler";
import { launchApp, closeApp, makeProfile, cleanProfile, mcpTransport } from "./helpers";

// Synthetic Photos only (REELS_PHOTOS_DEMO_QA). The fake aside is what lets a QA app start its scheduler.
test.describe("daily Photos sync", () => {
  test.skip(process.env.REELS_EDITOR_QA !== "1", "Requires bundled editor runtime and synthetic media only.");
  test.setTimeout(180_000);
  let app: ElectronApplication | undefined, client: Client, transport: StreamableHTTPClientTransport, profile: string;
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args }, { timeout: 60_000 });
    expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
    return result.structuredContent as any;
  };
  test.beforeEach(async () => {
    profile = await makeProfile();
    await writeFakeAside(profile);
    app = await launchApp(profile, false, { REELS_PHOTOS_DEMO_QA: "1", REELS_ASIDE_BIN: path.join(profile, "aside") });
    await app.firstWindow();
    await expect.poll(() => access(path.join(profile, "agent/connection.json")).then(() => true, () => false)).toBe(true);
    client = new Client({ name: "reels-photos-sync-qa", version: "1" });
    transport = mcpTransport(profile);
    await client.connect(transport);
  });
  test.afterEach(async () => {
    await client?.close();
    await transport?.close();
    await closeApp(app);
    app = undefined;
    await cleanProfile(profile);
  });

  test("a scheduled run copies into app storage, and MCP and the library show the same report", async () => {
    expect((await call("reels_get_photos_sync")).reports).toEqual([]);
    await call("reels_set_schedule", { id: "photos-sync", action: { kind: "photos-sync" } });
    await call("reels_run_schedule_now", { id: "photos-sync" });
    await expect.poll(async () => (await call("reels_get_photos_sync")).reports[0]?.status, { timeout: 90_000 }).toBe("copied");
    const [report] = (await call("reels_get_photos_sync")).reports;
    expect(report.skipped.screenshots).toBe(1);
    const copied = report.copied.videos + report.copied.photos;
    expect(await readdir(path.join(profile, "native/editor-sources"))).toHaveLength(copied);
    expect((await call("reels_list_projects")).dashboard.projects).toEqual([]);
    await expect.poll(async () => (await call("reels_get_schedule_runs")).runs[0].status).toBe("ok");

    const page = await app!.firstWindow();
    await page.getByRole("button", { name: "촬영 보관함" }).first().click();
    const section = page.getByRole("region", { name: "Photos 자동 동기화" });
    await expect(section.getByRole("status")).toContainText(`영상 ${report.copied.videos}개 · 사진 ${report.copied.photos}개 복사`);
    await expect(section).toContainText("연결된 카드 없음");
    await page.screenshot({ path: test.info().outputPath("photos-sync.png") });
  });
});
