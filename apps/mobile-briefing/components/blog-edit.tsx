"use client";
import { useCallback, useEffect, useRef, useState } from "react";

// Paragraph edits for the Mac manuscript. The Mac file is the original: this screen only sends one-paragraph
// proposals and shows what the Mac did with them. What is being typed lives in `drafts`, apart from the
// polled list, so a refresh never clears it.
type Paragraph = { id: string; bundle: string; text: string; locked?: true };
type Outline = {
  contentId: string;
  title: string;
  revision: string;
  updatedAt: string;
  paragraphs: Paragraph[];
};
type EditItem = {
  id: string;
  contentId: string;
  paragraphId: string;
  baseRevision: string;
  before: string;
  text: string;
  origin: "mobile" | "chat";
  status: "queued" | "applied" | "conflict" | "rejected" | "cancelled";
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
  resultRevision: string | null;
  errorCode: string | null;
  warning: string | null;
};
type Content = {
  contentId: string;
  title: string;
  revision: string;
  updatedAt: string;
  paragraphCount: number;
};
type Data = {
  enabled: boolean;
  applierOnline: boolean;
  outline?: Outline | null;
  contents?: Content[];
  items: EditItem[];
};
type Proposal = {
  idempotencyKey: string;
  contentId: string;
  baseRevision: string;
  paragraphId: string;
  before: string;
  text: string;
};
type Draft = {
  text: string;
  /** The listed paragraph this text was written against. */
  before: string;
  open: boolean;
  error?: string;
  /** A request whose outcome is unknown. Sending again repeats it byte for byte, so it registers once. */
  unsure?: Proposal;
  /** Another proposal already waiting on this paragraph. */
  blocker?: string;
};
type ApiError = { error?: string; id?: string };

const API = "/api/blog-edits";
const TEXT_MAX = 1200;
const FAST_MS = 5000;
const SLOW_MS = 30000;
// The Mac reports a result just before it uploads the new list, so keep reading quickly for a moment.
const SETTLE_MS = 60000;

const clean = (text: string) => text.replace(/\r\n?/g, "\n").trim();
const unchanged = (text: string, before: string) =>
  clean(text) === clean(before);
function newKey() {
  // randomUUID is missing on plain-http origins.
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 15) | 64;
  b[8] = (b[8] & 63) | 128;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return [
    h.slice(0, 8),
    h.slice(8, 12),
    h.slice(12, 16),
    h.slice(16, 20),
    h.slice(20),
  ].join("-");
}
function clock(iso: string) {
  const at = new Date(iso);
  const time =
    String(at.getHours()).padStart(2, "0") +
    ":" +
    String(at.getMinutes()).padStart(2, "0");
  return at.toDateString() === new Date().toDateString()
    ? time
    : at.getMonth() + 1 + "월 " + at.getDate() + "일 " + time;
}
function errorText(code?: string) {
  switch (code) {
    case "UNAUTHORIZED":
      return "로그인이 필요해요.";
    case "CROSS_SITE":
      return "보안 확인에 실패했어요. 쓴 글을 복사해 두고 이 페이지를 새로 열어 주세요.";
    case "DISABLED":
      return "수정 기능이 꺼져 있어요.";
    case "TEXT_REQUIRED":
      return "바꿀 글을 적어 주세요.";
    case "TEXT_TOO_LONG":
    case "BODY_TOO_LARGE":
      return "1,200자 이하로 줄여 주세요.";
    case "TEXT_INVALID":
      return "보이지 않는 제어 문자가 섞여 있어요. 내용을 다시 입력해 주세요.";
    case "NO_CHANGE":
      return "바뀐 내용이 없어요.";
    case "CONTENT_UNKNOWN":
      return "Mac이 이 글의 수정용 목록을 내렸어요. 지금은 보낼 수 없어요.";
    case "PARAGRAPH_CHANGED":
      return "그 사이 문단이 바뀌었어요. 최신 글을 확인해 주세요. 쓴 글은 그대로 있어요.";
    case "PARAGRAPH_LOCKED":
      return "이 문단은 PC에서만 고칠 수 있어요.";
    case "PARAGRAPH_PENDING":
      return "이 문단에 먼저 보낸 글이 Mac 반영을 기다리고 있어요.";
    case "RATE_LIMITED":
      return "1분에 10건까지 보낼 수 있어요. 잠시 뒤 다시 보내 주세요.";
    case "QUEUE_FULL":
      return "Mac 반영을 기다리는 수정이 30건이라 더 받을 수 없어요.";
    case "IDEMPOTENCY_CONFLICT":
      return "요청 번호가 겹쳤어요. 한 번 더 보내 주세요.";
    default:
      return "보내지 못했어요. 연결을 확인하고 다시 보내 주세요. 다시 보내도 한 번만 등록돼요.";
  }
}
function statusText(item: EditItem) {
  switch (item.status) {
    case "queued":
      return "Mac 반영 대기";
    case "applied":
      return item.warning === "CONCURRENT_EDIT"
        ? "반영됐지만 같은 순간 PC에서도 고쳤어요. PC에서 확인해 주세요"
        : "반영됨 " + clock(item.finishedAt ?? item.updatedAt);
    case "conflict":
      return item.errorCode === "PARAGRAPH_MISSING"
        ? "그 사이 문단이 없어져서 반영하지 않았어요"
        : "그 사이 문단이 바뀌었어요. 최신 글을 보고 다시 고쳐 주세요";
    case "rejected":
      switch (item.errorCode) {
        case "CONTENT_UNAVAILABLE":
          return "이 글은 지금 Mac에서 고칠 수 없어요";
        case "TEXT_INVALID":
          return "보낸 글을 원고 형식으로 바꾸지 못했어요. 고쳐서 다시 보내 주세요";
        case "VALIDATION_FAILED":
          return "원고 검사에 걸려 저장하지 않았어요. 고쳐서 다시 보내 주세요";
        default:
          return "Mac에서 저장하지 못했어요. 잠시 뒤 다시 보내 주세요";
      }
    default:
      return "";
  }
}
/** The newest proposal of each paragraph. A cancelled one shows nothing. */
function latestByParagraph(items: EditItem[]) {
  const latest = new Map<string, EditItem>();
  for (const item of items) {
    const seen = latest.get(item.paragraphId);
    if (!seen || item.createdAt > seen.createdAt)
      latest.set(item.paragraphId, item);
  }
  for (const [id, item] of latest)
    if (item.status === "cancelled") latest.delete(id);
  return latest;
}

export default function BlogEdit({ contentId }: { contentId: string }) {
  const [data, setData] = useState<Data | null>(null);
  const [access, setAccess] = useState<"ok" | "denied" | "error">("ok");
  const [fast, setFast] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [working, setWorking] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const busy = useRef(false);
  const reading = useRef<AbortController | null>(null);

  // force: after a write, replace any in-flight read so the list reflects the change.
  const load = useCallback(
    async (force = false) => {
      if (reading.current && !force) return;
      reading.current?.abort();
      const controller = new AbortController();
      reading.current = controller;
      const timeout = setTimeout(() => controller.abort(), 12000);
      try {
        const res = await fetch(
          API + (contentId ? "?content=" + encodeURIComponent(contentId) : ""),
          { cache: "no-store", signal: controller.signal },
        );
        if (res.status === 401 || res.redirected) {
          if (reading.current !== controller) return;
          setData(null);
          setAccess("denied");
          return;
        }
        if (!res.ok) throw Error(String(res.status));
        const body = (await res.json()) as Data;
        if (reading.current !== controller) return;
        setData(body);
        setAccess("ok");
        // A request that seemed to fail but did arrive is already in the list.
        setDrafts((all) => {
          const left = Object.entries(all).filter(
            ([, { unsure }]) =>
              !unsure ||
              !body.items.some(
                (i) =>
                  (i.status === "queued" || i.status === "applied") &&
                  i.paragraphId === unsure.paragraphId &&
                  i.baseRevision === unsure.baseRevision &&
                  i.before === unsure.before &&
                  i.text === unsure.text,
              ),
          );
          return left.length === Object.keys(all).length
            ? all
            : Object.fromEntries(left);
        });
        setFast(
          body.items.some(
            (i) =>
              i.status === "queued" ||
              (i.status === "applied" &&
                Date.now() - Date.parse(i.finishedAt ?? i.updatedAt) <
                  SETTLE_MS),
          ),
        );
      } catch {
        if (reading.current === controller) setAccess("error");
      } finally {
        clearTimeout(timeout);
        if (reading.current === controller) reading.current = null;
      }
    },
    [contentId],
  );
  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    return () => {
      clearTimeout(first);
      reading.current?.abort();
      reading.current = null;
    };
  }, [load]);
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "visible") void load();
    };
    const timer = setInterval(tick, fast ? FAST_MS : SLOW_MS);
    document.addEventListener("visibilitychange", tick);
    window.addEventListener("online", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("online", tick);
    };
  }, [load, fast]);

  const patchDraft = (id: string, change: Partial<Draft>) =>
    setDrafts((all) =>
      all[id] ? { ...all, [id]: { ...all[id], ...change } } : all,
    );
  const dropDraft = (id: string) =>
    setDrafts((all) => {
      const rest = { ...all };
      delete rest[id];
      return rest;
    });
  function openEditor(p: Paragraph, text = p.text) {
    setNotice("");
    setDrafts((all) => ({
      ...all,
      [p.id]: all[p.id]
        ? { ...all[p.id], open: true }
        : { text, before: p.text, open: true },
    }));
  }
  function closeEditor(id: string, draft: Draft) {
    if (unchanged(draft.text, draft.before)) dropDraft(id);
    else patchDraft(id, { open: false });
  }
  const write = async (path: string, body: unknown) => {
    const res = await fetch(API + path, {
      method: "POST",
      cache: "no-store",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const answer = (await res.json().catch(() => ({}))) as ApiError & {
      item?: EditItem;
    };
    return { ok: res.ok, status: res.status, answer };
  };
  /** One write at a time. */
  async function exclusive(id: string, run: () => Promise<void>) {
    if (busy.current) return;
    busy.current = true;
    setWorking(id);
    setNotice("");
    try {
      await run();
    } finally {
      busy.current = false;
      setWorking(null);
    }
  }
  const cancel = (item: EditItem) =>
    exclusive(item.id, async () => {
      try {
        const { ok, status } = await write("/" + item.id + "/cancel", {});
        setNotice(
          ok
            ? "취소했어요."
            : status === 409
              ? "이미 Mac이 처리해서 취소할 수 없어요."
              : "취소하지 못했어요. 다시 시도해 주세요.",
        );
      } catch {
        setNotice("취소하지 못했어요. 연결을 확인해 주세요.");
      }
      await load(true);
    });
  const send = (
    p: Paragraph,
    draft: Draft,
    revision: string,
    blocker?: string,
  ) =>
    exclusive(p.id, async () => {
      patchDraft(p.id, { error: undefined });
      if (blocker) {
        const cancelled = await write("/" + blocker + "/cancel", {}).catch(
          () => null,
        );
        if (!cancelled?.ok) {
          patchDraft(p.id, {
            blocker: undefined,
            error:
              cancelled?.status === 409
                ? "먼저 보낸 글을 Mac이 이미 처리했어요. 최신 글을 확인하고 다시 보내 주세요."
                : "먼저 보낸 글을 취소하지 못했어요. 다시 시도해 주세요.",
          });
          await load(true);
          return;
        }
      }
      const proposal: Proposal = (!blocker && draft.unsure) || {
        idempotencyKey: newKey(),
        contentId,
        baseRevision: revision,
        paragraphId: p.id,
        before: draft.before,
        text: clean(draft.text),
      };
      try {
        const { ok, status, answer } = await write("", proposal);
        const item = answer.item;
        if (ok && item) {
          dropDraft(p.id);
          setData((d) =>
            d
              ? {
                  ...d,
                  items: [item, ...d.items.filter((i) => i.id !== item.id)],
                }
              : d,
          );
          setFast(true);
        } else
          patchDraft(p.id, {
            error: errorText(answer.error),
            blocker:
              answer.error === "PARAGRAPH_PENDING" ? answer.id : undefined,
            // A definite refusal stored nothing, so the next try is a new request.
            unsure: ok || status >= 500 ? proposal : undefined,
          });
      } catch {
        patchDraft(p.id, { error: errorText(), unsure: proposal });
      }
      await load(true);
    });

  const outline = data?.outline;
  const latest = latestByParagraph(data?.items ?? []);
  const editable = new Set(
    outline?.paragraphs.filter((p) => !p.locked).map((p) => p.id),
  );
  // Paragraphs without text only hold a place in the Mac file.
  const shown = outline?.paragraphs.filter((p) => p.text.trim()) ?? [];
  const listed = new Set(outline?.paragraphs.map((p) => p.id));
  // Proposals and unsent text whose paragraph is gone must not disappear with it.
  const strayItems = [...latest.values()].filter(
    (i) => !listed.has(i.paragraphId) && i.status !== "applied",
  );
  const strayDrafts = Object.entries(drafts).filter(
    ([id]) => !editable.has(id),
  );

  const status = (item: EditItem, p?: Paragraph) => (
    <div className={"edit-status " + item.status} role="status">
      <strong>{statusText(item)}</strong>
      {item.status !== "applied" && (
        <>
          <small>
            {clock(item.createdAt)}에{" "}
            {item.origin === "chat" && "GPT 채팅에서 "}
            보낸 글
          </small>
          <p className="edit-sent">{item.text}</p>
        </>
      )}
      {item.status === "queued" && (
        <button
          type="button"
          className="edit-secondary"
          disabled={!!working}
          onClick={() => void cancel(item)}
        >
          {working === item.id ? "취소하는 중…" : "취소"}
        </button>
      )}
      {p &&
        !p.locked &&
        data?.enabled &&
        !drafts[p.id] &&
        (item.status === "conflict" ||
          (item.status === "rejected" &&
            item.errorCode !== "CONTENT_UNAVAILABLE")) && (
          <button
            type="button"
            className="edit-secondary"
            onClick={() => openEditor(p, item.text)}
          >
            보낸 글 다시 넣기
          </button>
        )}
    </div>
  );

  const editor = (p: Paragraph, draft: Draft, revision: string) => {
    const item = latest.get(p.id);
    const blocker = item?.status === "queued" ? item.id : draft.blocker;
    const stale = draft.before !== p.text;
    const size = clean(draft.text).length;
    const sending = working === p.id;
    return (
      <div className="edit-form">
        {stale && (
          <div className="edit-stale" role="alert">
            <strong>
              고치는 사이 문단이 바뀌었어요. 최신 글을 확인해 주세요
            </strong>
            <p className="edit-sent">{p.text}</p>
            <button
              type="button"
              className="edit-secondary"
              disabled={sending}
              onClick={() =>
                patchDraft(p.id, {
                  before: p.text,
                  unsure: undefined,
                  error: undefined,
                })
              }
            >
              내가 쓴 글로 계속
            </button>
            <button
              type="button"
              className="edit-secondary"
              disabled={sending}
              onClick={() =>
                patchDraft(p.id, {
                  before: p.text,
                  text: p.text,
                  unsure: undefined,
                  error: undefined,
                })
              }
            >
              최신 글에서 다시 시작
            </button>
          </div>
        )}
        <textarea
          aria-label="문단 수정"
          rows={6}
          value={draft.text}
          disabled={sending}
          onChange={(e) =>
            patchDraft(p.id, {
              text: e.target.value,
              unsure: undefined,
              error: undefined,
            })
          }
        />
        <small className={size > TEXT_MAX ? "over" : undefined}>
          빈 줄을 넣으면 새 문단이 돼요 · {size.toLocaleString("ko-KR")} /{" "}
          {TEXT_MAX.toLocaleString("ko-KR")}자
        </small>
        {draft.error && (
          <p className="edit-error" role="alert">
            {draft.error}
          </p>
        )}
        <div className="edit-actions">
          <button
            type="button"
            className="edit-secondary"
            disabled={sending}
            onClick={() => closeEditor(p.id, draft)}
          >
            닫기
          </button>
          <button
            type="button"
            className="edit-primary"
            aria-busy={sending}
            disabled={
              !!working ||
              !data?.enabled ||
              stale ||
              !size ||
              size > TEXT_MAX ||
              unchanged(draft.text, draft.before)
            }
            onClick={() => void send(p, draft, revision, blocker)}
          >
            {sending
              ? "보내는 중…"
              : blocker
                ? "취소 후 다시 보내기"
                : "Mac에 보내기"}
          </button>
        </div>
      </div>
    );
  };

  const paragraph = (p: Paragraph, revision: string) => {
    const item = latest.get(p.id);
    const draft = p.locked ? undefined : drafts[p.id];
    const canOpen = data?.enabled && !p.locked && item?.status !== "queued";
    return (
      <div className="edit-paragraph" key={p.id} data-paragraph={p.id}>
        {draft?.open ? (
          editor(p, draft, revision)
        ) : (
          <>
            <p
              className="edit-text"
              onClick={
                canOpen
                  ? () => {
                      // Selecting text to copy is not a tap.
                      if (!window.getSelection()?.toString()) openEditor(p);
                    }
                  : undefined
              }
            >
              {p.text}
            </p>
            {p.locked ? (
              <small>PC에서만 수정</small>
            ) : (
              (canOpen || draft) && (
                <button
                  type="button"
                  className="edit-open"
                  onClick={() => openEditor(p)}
                >
                  {draft ? "쓰던 글 이어서 고치기" : "수정"}
                </button>
              )
            )}
          </>
        )}
        {item && status(item, p)}
      </div>
    );
  };

  return (
    <main className="blog-edit">
      <nav className="edit-nav">
        <a
          href={
            contentId
              ? "/blog?content=" + encodeURIComponent(contentId)
              : "/blog"
          }
        >
          ← {contentId ? "원고 보기" : "블로그 목록"}
        </a>
      </nav>
      {access === "denied" ? (
        <>
          <p role="alert">
            로그인이 필요해요. <a href="">사이트 다시 열기</a>
          </p>
          {Object.entries(drafts).map(([id, draft]) => (
            <div className="edit-status rejected" key={id}>
              <strong>아직 보내지 않은 글이에요. 필요하면 복사해 두세요</strong>
              <p className="edit-sent">{draft.text}</p>
            </div>
          ))}
        </>
      ) : access === "error" ? (
        <p role="alert">
          {data ? "최신 상태를 불러오지 못했어요. " : "불러오지 못했어요. "}
          <button
            type="button"
            className="edit-secondary"
            onClick={() => void load(true)}
          >
            다시 시도
          </button>
        </p>
      ) : (
        !data && <p role="status">수정용 원고를 불러오고 있어요.</p>
      )}
      {data && (
        <>
          <h1>{contentId ? (outline?.title ?? "원고 수정") : "원고 수정"}</h1>
          {data.enabled ? (
            <p
              className={
                "edit-mac " + (data.applierOnline ? "online" : "offline")
              }
            >
              {data.applierOnline
                ? "Mac 연결됨"
                : "Mac이 꺼져 있어요. 보내 두면 켜질 때 반영돼요"}
            </p>
          ) : (
            <p className="edit-mac offline">
              수정 기능이 꺼져 있어요. 지금은 PC에서만 고칠 수 있어요
            </p>
          )}
          {notice && (
            <p className="edit-notice" role="status">
              {notice}
            </p>
          )}
          {!contentId ? (
            <>
              {data.contents?.map((c) => (
                <a
                  className="edit-entry"
                  key={c.contentId}
                  href={"/blog/edit?content=" + encodeURIComponent(c.contentId)}
                >
                  <strong>{c.title}</strong>
                  <small>문단 {c.paragraphCount}개</small>
                </a>
              ))}
              {!data.contents?.length && <p>수정할 수 있는 글이 없어요.</p>}
            </>
          ) : outline ? (
            <>
              <small>
                문단 목록 {clock(outline.updatedAt)} 기준 · 굵게·색 같은 서식은
                Mac에서 그대로 유지돼요
              </small>
              {shown.map((p, n) => (
                <div key={p.id}>
                  {p.bundle && p.bundle !== shown[n - 1]?.bundle && (
                    <h2>{p.bundle}</h2>
                  )}
                  {paragraph(p, outline.revision)}
                </div>
              ))}
            </>
          ) : (
            data.enabled && (
              <p>이 글은 아직 Mac이 수정용 목록을 올리지 않았어요.</p>
            )
          )}
          {contentId && (strayItems.length > 0 || strayDrafts.length > 0) && (
            <section aria-label="목록에 없는 문단">
              <h2>지금은 고칠 수 없는 문단</h2>
              {strayDrafts.map(([id, draft]) => (
                <div className="edit-status rejected" key={id}>
                  <strong>
                    쓰던 문단이 바뀌어서 보낼 수 없어요. 필요하면 복사해 두세요
                  </strong>
                  <p className="edit-sent">{draft.text}</p>
                </div>
              ))}
              {strayItems.map((item) => (
                <div key={item.id}>{status(item)}</div>
              ))}
            </section>
          )}
        </>
      )}
    </main>
  );
}
