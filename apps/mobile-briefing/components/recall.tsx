"use client";
import { useEffect, useRef, useState } from "react";
import type { NoteState } from "../lib/recall";
import "./recall.css";

type Draft = { task: string; blocks: { text: string; src?: string }[] };
async function read<T>(suffix = ""): Promise<T> {
  const r = await fetch("/api/recall" + suffix, { cache: "no-store" });
  if (!r.ok) throw Error();
  return r.json();
}
export function RecallLink() {
  const [note, set] = useState<NoteState | null>(null);
  useEffect(() => {
    read<NoteState | null>()
      .then(set)
      .catch(() => {});
  }, []);
  return note && !note.closed ? (
    <a className="recall-link" href="/recall">
      <b>사진 초안 · 경험 쓰기 →</b>
      <span>{note.title}</span>
    </a>
  ) : null;
}
export function Recall() {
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
  const form = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    let active = true,
      timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const next = await read<NoteState | null>();
        if (!active) return;
        if (next && !next.closed && next.task !== draft?.task) {
          const article = await read<Draft>("/draft");
          if (!active) return;
          if (!article || article.task !== next.task) throw Error();
          show(article);
        }
        set(next);
        if (next && sending.current?.id === next.ack && sending.current) {
          const saved = sending.current.text;
          edit((value) => (value === saved ? "" : value));
          sending.current = null;
          say("Mac 기억 메모에 저장됐어요.");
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
  }, [retry, draft?.task]);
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
      const r = await fetch("/api/recall", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      if (r.ok) say("사이트에 저장했어요. Mac 반영을 기다리고 있어요.");
      else if (r.status === 409)
        say("먼저 저장된 메모가 있어요. 내용을 확인하고 다시 추가해 주세요.");
      else if (r.status === 413)
        say("메모가 너무 길어요. 나눠서 저장해 주세요.");
      else throw Error();
    } catch {
      say("저장 여부를 확인할 수 없어요. 다시 불러온 뒤 확인해 주세요.");
    } finally {
      lock(false);
      bump((i) => i + 1);
    }
  }
  return (
    <main className="memory">
      <header>
        <a href="/">‹ 제작 현황</a>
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
      {(state === null || state?.closed) && <p>현재 열린 초안이 없어요.</p>}
      {draft && state && !state.closed && state.task === draft.task && (
        <>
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
          <section>
            <h2>내 경험</h2>
            {state.text && (
              <>
                <b>Mac에 저장한 메모</b>
                <p>{state.text}</p>
              </>
            )}
            {state.pending && (
              <p role="status">
                {state.conflict
                  ? "Mac에서 메모가 바뀌었어요. 원문을 보존한 채 확인 중이에요."
                  : "Mac 반영 대기 중"}
                <br />
                {state.pending.text}
              </p>
            )}
            <textarea
              aria-label="내 경험"
              ref={form}
              placeholder="사진을 보며 떠오른 대화나 고칠 내용을 적어 주세요."
              value={text}
              maxLength={6000}
              onChange={(e) => {
                edit(e.target.value);
                say("");
              }}
            />
            <button
              disabled={busy || !!state.pending || !text.trim()}
              onClick={save}
            >
              {busy ? "저장 중…" : "기억 메모에 추가"}
            </button>
            <small>기존 메모 뒤에 추가돼요. 발행되지는 않아요.</small>
          </section>
          <button
            className="jump"
            onClick={() => {
              form.current?.scrollIntoView({ block: "center" });
              form.current?.focus();
            }}
          >
            경험 쓰기 ↓
          </button>
        </>
      )}
      <p role="status">{notice}</p>
    </main>
  );
}
