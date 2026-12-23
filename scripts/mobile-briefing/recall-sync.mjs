// Explicit opt-in only. The Site cannot choose a local run or a file path.
export async function articleForPhone(draft, image) {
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
      blocks.push({ text: photo[1], src });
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
  const key = { runId, taskId: task };
  let sent = false;
  const put = (path, body, version) =>
    request("/api/bridge/recall" + path, {
      method: "PUT",
      body: JSON.stringify(body),
      headers: {
        "Content-Type": "application/json",
        ...(version ? { "If-Match": version } : {}),
      },
    });
  return async function sync() {
    const res = await request("/api/bridge/recall");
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
    if (!sent || !current) {
      const blocks = await articleForPhone(draft, (preview) =>
        workflow("recall-image", { ...key, preview }),
      );
      await put("/draft", { task, blocks });
      sent = true;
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
        title: draft.split("\n")[0].replace(/^# +/, ""),
        revision: local.revision,
        noteLength: local.noteLength,
        text: local.text,
        ack,
      },
      etag,
    );
  };
}
