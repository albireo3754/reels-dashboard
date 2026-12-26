import { test, expect } from "@playwright/test";
import { createServer } from "node:http";
import { realpath } from "node:fs/promises";
import path from "node:path";
import { startWorkflowServer } from "../../src/middleware/workflow-http/server";
import { STALE_WORKFLOW_SERVER_MESSAGE, WORKFLOW_PROTOCOL_VERSION } from "../../src/domain/workflow/workflow";
import { launchApp, makeProfile, closeApp, cleanProfile } from "./helpers";

const USER_WORKFLOW_SERVER_URL = "http://127.0.0.1:4318";

async function expectServerReleased(url: string, dataRoot: string) {
  await expect(fetch(url + "/api/workflows")).rejects.toThrow();
  const reopened = await startWorkflowServer({
    root: dataRoot,
    port: 0,
    sdkEnv: {},
  });
  await reopened.close();
}

async function startServerWithoutActionList() {
  const capabilities = { sdk: true, apiKeyConfigured: false, priority: ["codex-login"], automaticAdvance: false };
  const server = createServer((req, res) => {
    res.writeHead(req.url === "/api/workflows/capabilities" || req.url === "/api/workflows" ? 200 : 404, {
      "Content-Type": "application/json",
    });
    res.end(
      JSON.stringify(
        req.url === "/api/workflows/capabilities"
          ? capabilities
          : req.url === "/api/workflows"
            ? { runs: [] }
            : { error: "Unknown workflow action" },
      ),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return server;
}

test("desktop embeds the workflow server and releases it on quit", async () => {
  const profile = await makeProfile();
  const profileDataRoot = path.join(profile, "workflow-data");
  let app;
  try {
    app = await launchApp(profile, true);
    const page = await app.firstWindow();
    const status = await page.evaluate(() => window.reels!.workflow!.hostStatus!());
    expect(status.state).toBe("embedded");
    expect(status.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(status.url).not.toBe(USER_WORKFLOW_SERVER_URL);
    const capability = await page.evaluate(() => window.reels!.workflow!.request("capabilities"));
    const mainPid = await app.evaluate(() => process.pid);
    expect(capability.server).toMatchObject({
      embedded: true,
      pid: mainPid,
      protocol: WORKFLOW_PROTOCOL_VERSION,
      root: await realpath(profileDataRoot),
    });
    expect(capability.server.actions).toContain("suggest-inline");
    expect((await page.evaluate(() => window.reels!.workflow!.request("list"))).runs).toEqual([]);
    await expect(page.getByRole("button", { name: "대시보드", exact: true })).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);

    await closeApp(app);
    app = undefined;
    await expectServerReleased(status.url, profileDataRoot);
  } finally {
    await closeApp(app);
    await cleanProfile(profile);
  }
});

test("an outdated server on the workflow port is reported, not reused or replaced", async () => {
  const profile = await makeProfile();
  const old = await startServerWithoutActionList();
  const port = (old.address() as { port: number }).port;
  let app;
  try {
    app = await launchApp(profile, true, { REELS_WORKFLOW_PORT: String(port) });
    const page = await app.firstWindow();
    const status = await page.evaluate(() => window.reels!.workflow!.hostStatus!());
    expect(status).toEqual({
      state: "stale",
      url: `http://127.0.0.1:${port}`,
      message: STALE_WORKFLOW_SERVER_MESSAGE,
    });
    const appShellAlert = page.getByRole("alert").filter({ hasText: STALE_WORKFLOW_SERVER_MESSAGE });
    await expect(appShellAlert).toBeVisible();
    const requestActionMissingFromOldServer = () =>
      page.evaluate(() => window.reels!.workflow!.request("forms-list", {}));
    await expect(requestActionMissingFromOldServer()).rejects.toThrow(STALE_WORKFLOW_SERVER_MESSAGE);
  } finally {
    await closeApp(app);
    await new Promise<void>((resolve) => old.close(() => resolve()));
    await cleanProfile(profile);
  }
});
