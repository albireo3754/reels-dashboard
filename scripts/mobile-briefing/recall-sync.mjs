// The Mac decides which runs go up: every run waiting on its recall step. The Site cannot choose a local run or a file path.
import { createHash } from "node:crypto";

// Photos go up one object each; the draft only names them. `upload` returns the phone's URL.
export async function articleForPhone(draft, image, upload = (src) => src) {
  const blocks = [];
  for (const part of draft.split(/\n\s*\n/)) {
    const text = part.trim();
    if (text === "---") break;
    if (!text) continue;
    const photo = text.match(/^!\[([^\]]*)\]\(\/recall-image\/([^)]+)\)$/);
    if (photo) {
      const { src } = await image(decodeURIComponent(photo[2]));
      if (!/^data:image\/(jpeg|png|webp);base64,/.test(src))
        throw Error("INVALID_PREVIEW");
      blocks.push({ text: photo[1], src: await upload(src) });
    } else if (
      !text.includes("/Users/") &&
      !text.includes("/recall-image/") &&
      !text.includes("![[") &&
      text !== "*" + blocks.at(-1)?.text + "*"
    ) {
      blocks.push({ text });
    }
  }
  if (!blocks.length) throw Error("EMPTY_DRAFT");
  return blocks;
}

export function createRecallSync({ target, workflow, request }) {
  const { runId, taskId: task, projectId } = target;
  let uploaded = null;
  const key = { runId, taskId: task };
  const base = "/api/bridge/recall/" + runId;
  let sentDraft = null;
  const put = (path, body, version) =>
    request(base + path, {
      method: "PUT",
      body: JSON.stringify(body),
      headers: {
        "Content-Type": "application/json",
        ...(version ? { "If-Match": version } : {}),
      },
    });
  return async function sync() {
    const res = await request(base);
    const state = await res.json();
    const etag = res.headers.get("etag") ?? "new";
    if (state?.task !== task && state?.pending) throw Error("UNSAVED_NOTE");
    if (state?.task === task && state.closed) return;
    const current = state?.task === task ? state : null;
    let local;
    try {
      local = await workflow("recall-read", key);
    } catch (e) {
      if (current && !current.pending && e.message.includes("STALE_TASK"))
        await put("", { task, closed: true }, etag);
      else throw e;
      return;
    }
    const { draft } = local;
    if (sentDraft !== draft || !current) {
      if (!uploaded) {
        // Photos the site already holds for this run are not sent again after a restart.
        const held = await (await request(base + "/draft")).text();
        uploaded = new Set(held.match(/[a-f0-9]{64}/g) ?? []);
      }
      const blocks = await articleForPhone(
        draft,
        (preview) => workflow("recall-image", { ...key, preview }),
        async (src) => {
          const [, type, data] = /^data:(image\/[a-z]+);base64,(.*)$/s.exec(src);
          const bytes = Buffer.from(data, "base64");
          const hash = createHash("sha256").update(bytes).digest("hex");
          if (!uploaded.has(hash)) {
            await request(base + "/image/" + hash, { method: "PUT", body: bytes, headers: { "Content-Type": type } });
            uploaded.add(hash);
          }
          return "/api/recall/" + runId + "/image/" + hash;
        },
      );
      await put("/draft", { task, blocks });
      sentDraft = draft;
    }
    let ack = current?.ack;
    if (current?.pending) {
      const { text, id } = current.pending;
      const append = (base) =>
        workflow("recall-append", {
          ...key,
          revision: base.revision,
          noteLength: base.noteLength,
          text,
        });
      try {
        local = await append(current);
      } catch (e) {
        if (!e.message.includes("STALE_RECALL")) throw e;
        // Rebase an append only on a fresh revision. Never replace existing notes.
        if (!("\n\n" + local.text + "\n\n").includes("\n\n" + text + "\n\n"))
          local = await append(local);
      }
      ack = id;
    } else if (current?.revision === local.revision) return;
    await put(
      "",
      {
        task,
        projectId,
        title: /^# +\S/.test(draft) ? draft.split("\n")[0].replace(/^# +/, "").trim() : target.title || draft.split("\n")[0],
        revision: local.revision,
        noteLength: local.noteLength,
        text: local.text,
        ack,
      },
      etag,
    );
  };
}

/**
 * Keeps every waiting recall run on the site: one sync per run, and a run that left the recall
 * step is removed there unless the phone still holds a note the Mac has not taken.
 */
export function createRecallBoard({ request, workflow, choose }) {
  const syncs = new Map();
  return async function tick() {
    const { runs } = await workflow("list", {});
    const live = new Set();
    let failed = 0;
    for (const run of choose(runs)) {
      const taskId = run.task.taskId;
      live.add(run.runId);
      let entry = syncs.get(run.runId);
      if (entry?.taskId !== taskId) {
        entry = {
          taskId,
          sync: createRecallSync({
            target: { runId: run.runId, taskId, projectId: run.projectId ?? run.runId, title: (run.title ?? "").replace(/\s*·?\s*블로그(\s*v\d+)?$/, "") },
            workflow,
            request,
          }),
        };
        syncs.set(run.runId, entry);
      }
      try {
        await entry.sync();
      } catch {
        failed += 1;
      }
    }
    for (const id of [...syncs.keys()]) if (!live.has(id)) syncs.delete(id);
    const { items } = await (await request("/api/bridge/recall")).json();
    for (const item of items) {
      if (live.has(item.id) || item.pending) continue;
      await request("/api/bridge/recall/" + item.id, { method: "DELETE" }).catch(() => {
        failed += 1;
      });
    }
    if (failed) throw Error("RECALL_PARTIAL");
  };
}
