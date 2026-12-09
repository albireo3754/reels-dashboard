// Serve the built briefing Worker from this Mac to the tailnet, without a hosted server.
//
//   tailscale serve (HTTPS, adds Tailscale-User-Login) → gateway (127.0.0.1:gatewayPort)
//     → Worker in Miniflare with persisted D1/R2 (127.0.0.1:sitePort) ← bridge.mjs (loopback, bridge key)
//
// The gateway is the only door for browsers. It drops any client-supplied site identity and
// bridge key, maps the Tailscale login to the site's signed-in headers, and lets only listed
// logins through: owners may do everything, viewers may only read. See docs/mobile-briefing.md.
import { spawn, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Miniflare } from "miniflare";

const site = path.resolve(import.meta.dirname, "..");
const repo = path.resolve(site, "../..");
const dataDir = process.env.REELS_TAILNET_DIR
  ?? path.join(os.homedir(), "Library/Application Support/Reels Dashboard/tailnet-briefing");
const log = (message) => console.log(new Date().toISOString(), message);

const defaults = {
  gatewayPort: 4330,
  sitePort: 4331,
  owners: [],
  viewers: [],
  bridge: true,
  vars: { INSTRUCTIONS_ENABLED: "true", MEDIA_PREVIEWS_ENABLED: "true", MEDIA_READS_ENABLED: "false" },
};

async function loadConfig() {
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const file = path.join(dataDir, "config.json");
  const saved = existsSync(file) ? JSON.parse(await readFile(file, "utf8")) : {};
  const config = { ...defaults, ...saved, vars: { ...defaults.vars, ...saved.vars } };
  if (!config.owners.length) {
    // First run: the Mac's own Tailscale login is the owner.
    const status = JSON.parse(execFileSync("tailscale", ["status", "--json"], { encoding: "utf8" }));
    const login = status.User?.[status.Self?.UserID]?.LoginName;
    if (!login) throw new Error("Could not read this Mac's Tailscale login; set owners in " + file);
    config.owners = [login];
  }
  await writeFile(file, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
  // The instruction runner is switched per bridge folder; start from the Sites bridge's switch.
  const bridgeDir = path.join(dataDir, "bridge");
  const switchFile = path.join(os.homedir(), "Library/Application Support/Reels Dashboard/mobile-bridge/instructions.json");
  await mkdir(bridgeDir, { recursive: true, mode: 0o700 });
  if (!existsSync(path.join(bridgeDir, "instructions.json")) && existsSync(switchFile)) {
    await writeFile(path.join(bridgeDir, "instructions.json"), await readFile(switchFile), { mode: 0o600 });
  }
  return config;
}

async function bridgeKey() {
  const file = path.join(dataDir, "bridge.key");
  if (!existsSync(file)) await writeFile(file, randomBytes(32).toString("hex") + "\n", { mode: 0o600 });
  await chmod(file, 0o600);
  return { file, key: (await readFile(file, "utf8")).trim() };
}

async function startWorker(config, key) {
  const root = path.join(site, "dist/server");
  const wrangler = JSON.parse(await readFile(path.join(root, "wrangler.json"), "utf8"));
  const files = await readdir(root, { recursive: true });
  const modules = [wrangler.main, ...files.filter((f) => f !== wrangler.main && f.endsWith(".js"))]
    .map((f) => ({ type: "ESModule", path: path.join(root, f) }));
  const state = path.join(dataDir, "state");
  const worker = new Miniflare({
    host: "127.0.0.1",
    port: config.sitePort,
    modules,
    modulesRoot: root,
    compatibilityDate: wrangler.compatibility_date,
    compatibilityFlags: wrangler.compatibility_flags,
    assets: { directory: path.resolve(root, wrangler.assets.directory), routerConfig: { has_user_worker: true } },
    d1Databases: ["DB"],
    r2Buckets: ["BUCKET"],
    d1Persist: path.join(state, "d1"),
    r2Persist: path.join(state, "r2"),
    bindings: { ...config.vars, BRIDGE_SECRET: key },
  });
  await worker.ready;
  const db = await worker.getD1Database("DB");
  await db.prepare("CREATE TABLE IF NOT EXISTS _tailnet_migrations (name TEXT PRIMARY KEY)").run();
  const applied = new Set((await db.prepare("SELECT name FROM _tailnet_migrations").all()).results.map((r) => r.name));
  for (const name of (await readdir(path.join(site, "drizzle"))).filter((f) => f.endsWith(".sql")).sort()) {
    if (applied.has(name)) continue;
    const sql = await readFile(path.join(site, "drizzle", name), "utf8");
    await db.batch([
      ...sql.split("--> statement-breakpoint").map((s) => s.trim()).filter(Boolean).map((s) => db.prepare(s)),
      db.prepare("INSERT INTO _tailnet_migrations (name) VALUES (?)").bind(name),
    ]);
    log(`Applied migration ${name}.`);
  }
  return worker;
}

const hopByHop = new Set(["connection", "keep-alive", "proxy-connection", "transfer-encoding", "upgrade", "te", "trailer"]);
const page = (res, status, text) => {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
  res.end(text + "\n");
};

export function roleFor(config, login) {
  if (!login) return null;
  if (config.owners.includes(login)) return "owner";
  if (config.viewers.includes(login)) return "viewer";
  return null;
}

/** Headers the Worker sees: only what the gateway vouches for. */
export function forwardHeaders(incoming, login, name) {
  const headers = {};
  for (const [key, value] of Object.entries(incoming)) {
    const k = key.toLowerCase();
    if (hopByHop.has(k) || k.startsWith("oai-") || k.startsWith("tailscale-") || k === "x-reels-bridge-key") continue;
    headers[k] = value;
  }
  headers["oai-authenticated-user-id"] = "tailnet:" + login;
  headers["oai-authenticated-user-email"] = login;
  if (name) {
    headers["oai-authenticated-user-full-name"] = encodeURIComponent(name);
    headers["oai-authenticated-user-full-name-encoding"] = "percent-encoded-utf-8";
  }
  headers["x-forwarded-proto"] = "https";
  // The Worker sees http://<Host>; tailscale serve ended TLS for the same host. Only that exact
  // origin is mapped, so the site's same-origin write check still rejects every other origin.
  if (headers.host && headers.origin === `https://${headers.host}`) headers.origin = `http://${headers.host}`;
  return headers;
}

function startGateway(config) {
  const server = http.createServer((req, res) => {
    const login = req.headers["tailscale-user-login"];
    const role = roleFor(config, typeof login === "string" ? login : null);
    if (!role) return page(res, 403, `이 Mac의 브리핑에 접근 권한이 없어요${login ? ` (${login})` : ""}.`);
    const url = new URL(req.url, "https://tailnet.local");
    if (url.pathname.startsWith("/api/bridge")) return page(res, 404, "Not found");
    if (url.pathname === "/signin-with-chatgpt" || url.pathname === "/signout-with-chatgpt") {
      const back = url.searchParams.get("return_to") ?? "/";
      res.writeHead(302, { location: back.startsWith("/") && !back.startsWith("//") ? back : "/" });
      return res.end();
    }
    if (role === "viewer" && req.method !== "GET" && req.method !== "HEAD") {
      return page(res, 403, "보기 전용 사용자예요.");
    }
    const name = req.headers["tailscale-user-name"];
    const upstream = http.request({
      host: "127.0.0.1", port: config.sitePort, method: req.method, path: req.url,
      headers: forwardHeaders(req.headers, login, typeof name === "string" ? name : null),
    }, (up) => {
      const headers = { ...up.headers };
      for (const k of Object.keys(headers)) if (hopByHop.has(k)) delete headers[k];
      res.writeHead(up.statusCode ?? 502, headers);
      up.pipe(res);
    });
    upstream.on("error", () => { if (!res.headersSent) page(res, 502, "브리핑 Worker가 응답하지 않아요."); else res.destroy(); });
    req.pipe(upstream);
  });
  // Browsers have no WebSocket route here; the bridge talks to the Worker on loopback.
  server.on("upgrade", (_req, socket) => socket.destroy());
  return new Promise((resolve) => server.listen(config.gatewayPort, "127.0.0.1", () => resolve(server)));
}

function superviseBridge(config, keyFile, stopping) {
  let child;
  const run = () => {
    if (stopping.aborted) return;
    child = spawn(process.execPath, [path.join(repo, "scripts/mobile-briefing/bridge.mjs")], {
      cwd: repo,
      stdio: "inherit",
      env: {
        ...process.env,
        REELS_BRIDGE_URL: `http://127.0.0.1:${config.sitePort}`,
        REELS_BRIDGE_KEY_FILE: keyFile,
        REELS_BRIDGE_DATA_DIR: path.join(dataDir, "bridge"),
      },
    });
    child.on("exit", (code, signal) => {
      if (stopping.aborted) return;
      log(`Bridge exited (${signal ?? code}); restarting in 10s.`);
      setTimeout(run, 10_000);
    });
  };
  run();
  // Miniflare's own signal hooks may exit first; the exit hook still reaches the bridge.
  process.on("exit", () => child?.kill("SIGTERM"));
  return () => child?.kill("SIGTERM");
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  const config = await loadConfig();
  const { file: keyFile, key } = await bridgeKey();
  const worker = await startWorker(config, key);
  const gateway = await startGateway(config);
  log(`Worker on 127.0.0.1:${config.sitePort}, gateway on 127.0.0.1:${config.gatewayPort}. Owners: ${config.owners.length}, viewers: ${config.viewers.length}.`);
  const stopping = new AbortController();
  const stopBridge = config.bridge ? superviseBridge(config, keyFile, stopping.signal) : () => {};
  const stop = async () => {
    if (stopping.signal.aborted) return;
    stopping.abort();
    stopBridge();
    gateway.close();
    await worker.dispose();
    process.exit(0);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
