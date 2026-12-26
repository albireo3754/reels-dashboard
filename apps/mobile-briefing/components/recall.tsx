"use client";
import { useEffect, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import type { NoteState, NoteSummary } from "../lib/recall";
import "./recall.css";

type Draft = { task: string; blocks: { text: string; src?: string }[] };
async function read<T>(suffix = ""): Promise<T> {
  const r = await fetch("/api/recall" + suffix, { cache: "no-store" });
  if (!r.ok) throw Error();
  return r.json();
}
export const recallHref = (id: string) => "/recall?id=" + encodeURIComponent(id);
/** undefined while loading, null when the list could not be read. */
export function useRecallItems() {
  const [items, set] = useState<NoteSummary[] | null>();
  useEffect(() => {
    read<{ items: NoteSummary[] }>()
      .then((data) => set(data.items))
      .catch(() => set(null));
  }, []);
  return items;
}
function noteLabel(item: NoteSummary) {
  if (item.pending) return { tone: "wait", text: "보낸 메모를 Mac에 붙이는 중" };
  if (item.noteChars) return { tone: "done", text: "적은 메모 " + item.noteChars.toLocaleString("ko-KR") + "자 · 이어서 쓰기" };
  return { tone: "empty", text: "아직 적은 경험이 없어요" };
}
export function RecallRows({ items }: { items: NoteSummary[] }) {
  return (
    <ul className="todo-list">
      {items.map((item) => {
        const label = noteLabel(item);
        return (
          <li key={item.id}>
            <a href={recallHref(item.id)}>
              <div>
                <strong>{item.title || "제목 없는 초안"}</strong>
                <span className={"note-" + label.tone}>{label.text}</span>
              </div>
              <ChevronRight size={20} aria-hidden />
            </a>
          </li>
        );
      })}
    </ul>
  );
}
/** Home: the drafts that wait for the writer's own experience. */
export function RecallTodo({ items }: { items: NoteSummary[] | null | undefined }) {
  return (
    <div className="todo-card">
      <div className="todo-head">
        <h3>경험 쓰기</h3>
        {items && items.length > 0 && <span className="todo-count">{items.length}편 대기</span>}
      </div>
      <p className="todo-help">
        {items === undefined
          ? "경험을 기다리는 초안을 확인하고 있어요."
          : items === null
            ? "경험 쓰기 목록을 불러오지 못했어요. 위의 새로고침을 눌러 주세요."
            : items.length
              ? "초안과 사진을 보면서 그날 있었던 일을 적어요. 적은 내용은 Mac의 기억 메모에 붙고, 발행되지는 않아요."
              : "지금 경험을 기다리는 초안이 없어요. 긴 초안이 준비되면 여기에 떠요."}
      </p>
      {items && items.length > 0 && <RecallRows items={items} />}
    </div>
  );
}
function RecallIndex() {
  const items = useRecallItems();
  return (
    <main className="memory memory-index">
      <header>
        <a href="/">‹ 제작 현황</a>
      </header>
      <h1>경험 쓰기</h1>
      {items === undefined && <p>사진과 글을 불러오는 중이에요.</p>}
      {items === null && <p role="alert">목록을 불러오지 못했어요. 연결을 확인하고 다시 열어 주세요.</p>}
      {items && !items.length && <p>지금 경험을 기다리는 초안이 없어요.</p>}
      {items && items.length > 0 && (
        <>
          <p className="memory-guide">글을 고르면 초안과 사진이 열려요. 보면서 떠오른 일을 적어 주세요.</p>
          <div className="todo-card">
            <RecallRows items={items} />
          </div>
        </>
      )}
    </main>
  );
}
function RecallDraft({ id }: { id: string }) {
  const [state, set] = useState<NoteState | null>(),
    [draft, show] = useState<Draft>(),
    [text, edit] = useState(""),
    [notice, say] = useState(""),
    [busy, lock] = useState(false);
  const [retry, bump] = useState(0);
  const sending = useRef<{
    id: string;
    text: string;
    task: string;
    revision: string;
  } | null>(null);
  const base = "/" + id;
  useEffect(() => {
    let active = true,
      timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const next = await read<NoteState | null>(base);
        if (!active) return;
        if (next && !next.closed && next.task !== draft?.task) {
          const article = await read<Draft>(base + "/draft");
          if (!active) return;
          if (!article || article.task !== next.task) throw Error();
          show(article);
        }
        set(next);
        if (next && sending.current?.id === next.ack && sending.current) {
          const saved = sending.current.text;
          edit((value) => (value === saved ? "" : value));
          sending.current = null;
          say("Mac 기억 메모에 붙였어요.");
        }
      } catch {
        if (active)
          say(
            "연결을 확인하고 다시 불러와 주세요. 입력한 내용은 이 화면에 남아 있어요.",
          );
      }
      if (active) timer = setTimeout(refresh, sending.current ? 4000 : 20000);
    }
    void refresh();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [retry, draft?.task, base]);
  async function save() {
    if (!state || busy || !text.trim()) return;
    const last = sending.current;
    const input =
      last &&
      last.text === text &&
      last.task === state.task &&
      last.revision === state.revision
        ? last
        : {
            task: state.task,
            revision: state.revision,
            text,
            id: crypto.randomUUID(),
          };
    sending.current = input;
    lock(true);
    try {
      const r = await fetch("/api/recall" + base, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      if (r.ok) say("사이트에 저장했어요. Mac이 기억 메모에 붙이면 알려 드려요.");
      else if (r.status === 409)
        say("먼저 보낸 메모가 있어요. 그 메모가 붙은 뒤에 다시 추가해 주세요.");
      else if (r.status === 413)
        say("메모가 너무 길어요. 나눠서 추가해 주세요.");
      else throw Error();
    } catch {
      say("저장됐는지 확인하지 못했어요. 다시 불러온 뒤 확인해 주세요.");
    } finally {
      lock(false);
      bump((i) => i + 1);
    }
  }
  const open = draft && state && !state.closed && state.task === draft.task;
  return (
    <main className="memory">
      <header>
        <a href="/recall">‹ 경험 쓰기 목록</a>
        <button
          onClick={() => {
            say("");
            bump((i) => i + 1);
          }}
        >
          다시 불러오기
        </button>
      </header>
      {state === undefined && !notice && <p>사진과 글을 불러오는 중이에요.</p>}
      {(state === null || state?.closed) && (
        <p>
          이 초안은 Mac에서 다음 단계로 넘어갔어요. <a href="/recall">다른 초안 보기</a>
        </p>
      )}
      {open && (
        <>
          <p className="memory-guide">
            초안과 사진을 보다가 떠오른 일을 아래 입력칸에 적어요. 기억 메모에만 붙고 발행되지 않아요.
          </p>
          {(state.text || state.pending) && (
            <details className="memory-saved">
              <summary>
                지금까지 적은 메모 {state.text.length.toLocaleString("ko-KR")}자
                {state.pending ? " · 1건 붙이는 중" : ""}
              </summary>
              {state.text && <p>{state.text}</p>}
              {state.pending && (
                <p role="status">
                  <b>
                    {state.conflict
                      ? "Mac에서 메모가 바뀌었어요. 원문을 보존한 채 확인 중이에요."
                      : "Mac에 붙이는 중"}
                  </b>
                  <br />
                  {state.pending.text}
                </p>
              )}
            </details>
          )}
          <article>
            {draft.blocks.map(({ text: t, src }, i) => {
              if (src)
                return (
                  <figure key={i}>
                    <img loading="lazy" src={src} alt={t} />
                    <figcaption>{t}</figcaption>
                  </figure>
                );
              if (t.startsWith("# ")) return <h1 key={i}>{t.slice(2)}</h1>;
              if (t.startsWith("## ")) return <h2 key={i}>{t.slice(3)}</h2>;
              if (t.startsWith("### ")) return <h3 key={i}>{t.slice(4)}</h3>;
              const link = t.match(/^\[([^\]]+)\]\((https:\/\/[^)]+)\)$/);
              if (link)
                return (
                  <a key={i} href={link[2]} target="_blank" rel="noreferrer">
                    {link[1]} ↗
                  </a>
                );
              return (
                <p key={i}>
                  {t
                    .split("**")
                    .map((part, k) =>
                      k % 2 ? <strong key={k}>{part}</strong> : part,
                    )}
                </p>
              );
            })}
          </article>
          <div className="composer">
            {notice && <p role="status">{notice}</p>}
            <div>
              <textarea
                aria-label="내 경험"
                placeholder="이때 있었던 일, 맛, 대화, 고칠 내용"
                value={text}
                maxLength={6000}
                rows={1}
                onChange={(e) => {
                  edit(e.target.value);
                  say("");
                }}
              />
              <button
                disabled={busy || !!state.pending || !text.trim()}
                onClick={save}
              >
                {busy ? "저장 중…" : state.pending ? "붙이는 중…" : "메모 추가"}
              </button>
            </div>
          </div>
        </>
      )}
      {!open && <p role="status">{notice}</p>}
    </main>
  );
}
export function Recall() {
  const [id, setId] = useState<string | null>();
  useEffect(() => {
    setId(new URLSearchParams(window.location.search).get("id"));
  }, []);
  if (id === undefined)
    return (
      <main className="memory">
        <p>사진과 글을 불러오는 중이에요.</p>
      </main>
    );
  return id && /^[a-f0-9-]{36}$/.test(id) ? <RecallDraft id={id} /> : <RecallIndex />;
}
