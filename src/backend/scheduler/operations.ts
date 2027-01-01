import { DatabaseSync } from "node:sqlite";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, readdir, statfs } from "node:fs/promises";
import { cpus, homedir } from "node:os";
import { join } from "node:path";
import { sha256Hex } from "../../shared/node/hash";
import {
  failedJobs,
  priority,
  summarize,
  type Activity,
  type Operations,
  type Tick,
  type Health,
} from "../../domain/scheduler/operations";
import { safeText } from "../warehouse";

const home = homedir();
const local = (name: string) => join(home, name);
const label = (x: unknown, max = 80) =>
  safeText(
    String(x ?? "")
      .replace(/https?:\/\/\S+|\S+@\S+|[\w-]{32,}/g, "…")
      .replace(/\s+/g, " "),
    max,
  ).text;
const time = (x: unknown) => Date.parse(String(x)) || 0;
function query<T>(file: string, read: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(local(file), { readOnly: true });
  try {
    db.exec("PRAGMA query_only=ON; PRAGMA busy_timeout=50");
    return read(db);
  } finally {
    db.close();
  }
}
const openbot = "Library/Application Support/OpenBot/openbot.db";
const shared = "OpenBot/Shared/";
const run = promisify(execFile);
async function command(bin: string, args: string[]) {
  const { stdout } = await run(bin, args, {
    timeout: 4000,
    maxBuffer: 2 * 1024 * 1024,
    env: {
      ...process.env,
      PATH:
        local(".local/bin") +
        ":/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:" +
        process.env.PATH,
    },
  });
  return stdout;
}
export function tick(at: number, status: string, error: unknown): Tick {
  const state: Health =
    (
      {
        failed: "실패",
        interrupted: "실패",
        succeeded: "정상",
        completed: "정상",
        done: "정상",
        running: "실행중",
        queued: "대기",
        cancelled: "건너뜀",
        skipped: "건너뜀",
        missed: "누락",
      } as Record<string, Health>
    )[status] ?? "미확인";
  if (state !== "실패" || !error) return { at, state };
  const msg = String(error);
  const hint = /login|unauthorized|로그인|인증|401/i.test(msg)
    ? "로그인 상태와 인증 만료 여부를 먼저 확인하세요."
    : /quota|credit|크레딧|잔액/i.test(msg)
      ? "사용 한도와 잔액을 확인하세요."
      : undefined;
  return {
    state,
    at,
    hint,
    reason: label(msg, 300),
    cause: sha256Hex(hint || msg.replace(/\d+/g, "#")).slice(0, 12),
  };
}
/** The ledger often has no message for a failed job, only its exit code. */
export function exitReason(status: unknown): string | undefined {
  const code = /^exit=(-?\d+)$/.exec(String(status))?.[1];
  return code && "종료 코드 " + code;
}
function schedules(d: Operations) {
  return query(openbot, (db) => {
    const agents = db
      .prepare(
        "select agent_id,json_extract(agent_json,'$.name') name from projection_agents",
      )
      .all();
    const owners = new Map(agents.map((a) => [a.agent_id, label(a.name)]));
    const active = db
      .prepare(
        "select agent_id,title from projection_threads where active_turn_id is not null group by agent_id",
      )
      .all();
    const runs = db.prepare(
      "select status,created_at as at,error,missed_count from projection_routine_runs where routine_id=? order by created_at desc limit 12",
    );
    const flows = db.prepare(
      "select status,started_at as at,error from workflow_runs where workflow_id=? order by started_at desc limit 12",
    );
    const defs = db
      .prepare(
        `select r.routine_id id,r.name,r.agent_id,min(t.next_run_at) due,0 flow from projection_agent_routines r left join projection_routine_triggers t using(routine_id) where r.active=1 group by r.routine_id
 union all select w.workflow_id,w.title,null,min(t.next_due_at),1 from workflows w join workflow_triggers t using(workflow_id) where w.paused=0 and t.kind='schedule' group by w.workflow_id`,
      )
      .all();
    const list = defs.map((r) => {
      const hist = (r.flow ? flows : runs).all(r.id).flatMap((x) => {
        const at = time(x.at);
        return [
          tick(at, String(x.status), x.error),
          ...(Number(x.missed_count) > 0 ? [tick(at - 1, "missed", null)] : []),
        ];
      });
      return summarize(
        label(r.name),
        r.flow
          ? "OpenBot · 워크플로"
          : "OpenBot · " + (owners.get(r.agent_id) || "루틴"),
        time(r.due),
        hist,
        d.at,
      );
    });
    d.routines.push(...list);
    return {
      name: "OpenBot",
      status: "비서 " + agents.length + " · 실행 " + active.length,
      items: agents.map((a) => {
        const task = active.find((t) => t.agent_id === a.agent_id);
        return task
          ? "실행 중 · " + label(a.name) + " · " + label(task.title)
          : "대기 · " + label(a.name);
      }),
    };
  });
}
function ledger(d: Operations) {
  query(shared + "ops-ledger/ops.db", (db) => {
    const src = db
      .prepare(
        "select last_ok_at,max_age_s,state from sources where name like 'launchd.%' and state='ok' order by last_ok_at desc limit 1",
      )
      .get();
    const checked = time(src?.last_ok_at);
    const fresh =
      checked > 0 && d.at - checked <= Number(src?.max_age_s) * 1000;
    d.ledgerAt = checked;
    if (!fresh) d.issues.push("예약 장부 갱신 지연");
    const groups = new Map<string, { next: number; history: Tick[] }>();
    for (const r of db
      .prepare(
        "select title,derived_work_state state,due_at,source_status,detail from items_now where platform='launchd' and kind='scheduled' order by due_at desc limit 1800",
      )
      .all()) {
      const at = time(r.due_at);
      if (!at) continue;
      const name = label(r.title)
        .replace(/\boutreach$/, "이웃 소통")
        .replace(/\bcomment24h$/, "발행 후 댓글")
        .replace(/\breciprocation$/, "답방")
        .replace(/\bsync$/, "동기화");
      const g = groups.get(name) ?? { next: 0, history: [] };
      groups.set(name, g);
      if (at > d.at) {
        g.next = at;
        continue;
      }
      if (g.history.length >= 12) continue;
      if (r.state === "expected") {
        if (fresh && at + 900000 < checked)
          g.history.push(tick(at, "missed", null));
        continue;
      }
      let cause;
      try {
        cause = JSON.parse(String(r.detail)).failure;
      } catch {}
      const run = tick(
        at,
        /no_recent_post|skipped|no_candidate/.test(String(r.source_status))
          ? "skipped"
          : String(r.state),
        cause,
      );
      if (run.state === "실패") run.reason ??= exitReason(r.source_status);
      g.history.push(run);
    }
    for (const [name, g] of groups) {
      const s = summarize(name, "launchd · 장부", g.next, g.history, d.at);
      if (!fresh || (!g.next && d.at - (g.history[0]?.at || 0) > 86400000)) {
        s.state = "미확인";
        delete s.advice;
      }
      d.routines.push(s);
    }
  });
}
type Entry = {
  status?: string;
  agent?: string;
  provider?: string;
  name?: string;
  where?: string;
  pid?: number;
};
function activity(name: string, rows: Entry[]): Activity {
  const busy = rows.filter((x) =>
    ["working", "running", "busy", "active", "streaming"].includes(
      x.status ?? "",
    ),
  );
  const rest = rows.filter((x) => !busy.includes(x));
  return {
    name,
    status: busy.length
      ? "실행 " + busy.length
      : rows.length
        ? "기록 " + rows.length
        : "없음",
    items: [...busy, ...rest]
      .slice(0, 36)
      .map((x) =>
        label(
          [x.status || "미확인", x.agent || x.provider, x.name || x.where]
            .filter(Boolean)
            .join(" · "),
        ),
      ),
  };
}
async function external(
  name: string,
  fn: () => Promise<Activity>,
): Promise<Activity> {
  try {
    return await fn();
  } catch {
    return { name, status: "미연결", items: [], offline: true };
  }
}
async function claude() {
  const dir = local(".claude/sessions");
  const rows: Entry[] = [];
  for (const f of (await readdir(dir)).filter((f) => f.endsWith(".json"))) {
    try {
      const x: Entry = JSON.parse(await readFile(join(dir, f), "utf8"));
      if (x.pid && x.pid > 0 && x.status) {
        process.kill(x.pid, 0);
        rows.push(x);
      }
    } catch {
      /* closed during read */
    }
  }
  return activity("Claude", rows);
}
function codex(now: number) {
  return query(".codex/state_5.sqlite", (db) => {
    const rows = db
      .prepare(
        "select title,updated_at from threads where archived=0 and source not like '{%' order by updated_at desc limit 12",
      )
      .all();
    return {
      name: "Codex",
      status:
        "최근 5분 " +
        rows.filter((x) => now - Number(x.updated_at) * 1000 < 300000).length,
      items: rows.map(
        (x) =>
          new Date(Number(x.updated_at) * 1000).toLocaleString("ko-KR") +
          " · " +
          label(x.title),
      ),
    };
  });
}
async function grok() {
  const ps = await command("/bin/ps", ["-axo", "comm="]);
  const names = ["Grok Bot", "Grok Build"].filter((n) =>
    ps.includes("/" + n + ".app/Contents/MacOS/"),
  );
  return {
    name: "Grok",
    status: names.length ? "앱 열림" : "앱 닫힘",
    items: [...names, "앱 프로세스만 확인 · 내부 작업 미확인"],
  };
}
function sample() {
  const ticks = cpus().map((c) => c.times);
  return {
    idle: ticks.reduce((n, t) => n + t.idle, 0),
    all: ticks.reduce(
      (n, t) => n + t.idle + t.user + t.nice + t.sys + t.irq,
      0,
    ),
  };
}
async function collect(): Promise<Operations> {
  const at = Date.now(),
    start = sample();
  const d: Operations = {
    at,
    sources: [],
    routines: [],
    issues: [],
    requests: [],
    cpu: null,
    cost: null,
    diskGiB: null,
    unpriced: 0,
  };
  const add = (title: string, fn: () => void) => {
    try {
      fn();
    } catch {
      d.issues.push(title + " 조회 실패");
    }
  };
  const pending = Promise.all([
    external("OpenBot", async () => schedules(d)),
    external("Herdr", async () =>
      activity(
        "Herdr",
        JSON.parse(
          await command(local(".local/bin/hc"), ["ls", "--json"]),
        ).terminals.filter(
          (x: Entry) => !["zsh", "bash", "fish"].includes(x.agent || ""),
        ),
      ),
    ),
    external("Paseo", async () =>
      activity(
        "Paseo",
        JSON.parse(
          await command("/opt/homebrew/bin/paseo", [
            "agent",
            "ls",
            "-g",
            "--background",
            "--json",
          ]),
        ),
      ),
    ),
    external("Codex", async () => codex(at)),
    external("Claude", claude),
    external("Grok", grok),
  ]);
  add("예약 장부", () => ledger(d));
  add("접수함", () => {
    d.requests = query(shared + "Data/agent-data.db", (db) =>
      db
        .prepare(
          "select assigned_agent_name,request from intake_queue where status='waiting_user' order by datetime(updated_at) desc",
        )
        .all()
        .map((x) => label(x.assigned_agent_name) + " · " + label(x.request)),
    );
  });
  add("비용", () =>
    query(openbot, (db) => {
      const x = db
        .prepare(
          "select sum(estimated_cost_usd) cost,count(*)-count(estimated_cost_usd) missing from agent_usage_records where occurred_at>=?",
        )
        .get(
          new Date(
            Math.floor((at + 32400000) / 86400000) * 86400000 - 32400000,
          ).toISOString(),
        );
      d.cost = x?.cost == null ? null : Number(x.cost);
      d.unpriced = Number(x?.missing || 0);
    }),
  );
  try {
    const fs = await statfs(home);
    d.diskGiB = Math.floor((fs.bavail * fs.bsize) / 2 ** 30);
  } catch {
    d.issues.push("디스크 조회 실패");
  }
  try {
    for (const job of failedJobs(await command("/bin/launchctl", ["list"])))
      d.issues.push(`예약 작업 실패 · ${job.label.split(".").slice(2).join(".")}(종료 ${job.exit})`);
  } catch {
    d.issues.push("launchd 작업 조회 실패");
  }
  d.sources = await pending;
  if (d.sources[0].offline) d.issues.push("OpenBot 루틴 조회 실패");
  const end = sample();
  if (end.all > start.all)
    d.cpu = Math.round(
      100 * (1 - (end.idle - start.idle) / (end.all - start.all)),
    );
  d.routines.sort(
    (a, b) =>
      priority(a) - priority(b) ||
      (a.next || Infinity) - (b.next || Infinity) ||
      a.name.localeCompare(b.name, "ko"),
  );
  return d;
}
let latest: Promise<Operations> | undefined,
  expires = 0;
export function readOperations(demo = false): Promise<Operations> {
  if (demo) return Promise.resolve(example());
  if (!latest || Date.now() >= expires) {
    expires = Date.now() + 15000;
    latest = collect();
  }
  return latest;
}
function example(): Operations {
  const at = Date.now();
  return {
    at,
    issues: ["예시 데이터"],
    sources: ["OpenBot", "Herdr", "Paseo", "Codex", "Claude", "Grok"].map(
      (name) => ({ name, status: "예시", items: ["테스트 작업"] }),
    ),
    requests: [],
    cpu: 28,
    diskGiB: 32,
    cost: 1.23,
    unpriced: 0,
    routines: [
      "블로그 통계",
      "사진 동기화",
      "댓글 점검",
      "영상 분석",
      "일일 수집",
      "주간 점검",
    ].map((name, j) =>
      summarize(
        name,
        "예시",
        at + 3600000,
        Array.from({ length: 12 }, (_, i) =>
          tick(
            at - 3600000 * i,
            !j && i < 2 ? "failed" : j === 1 && !i ? "running" : "done",
            "timeout",
          ),
        ),
        at,
      ),
    ),
  };
}
