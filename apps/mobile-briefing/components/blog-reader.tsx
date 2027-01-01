"use client";
import { useEffect, useState } from "react";
type Entry = {
  id: string;
  title: string;
  label: string;
  key?: string;
  photos: number;
  date: string;
  published: boolean;
};
import { BlogBody, type BlogBlock as Block } from "@briefing/ui";
import { recallHref, useRecallItems } from "./recall";
type Index = { items: Entry[]; updated: string };
const route = "/api/blog-reader";
async function get<T>(url: string) {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw Error(String(res.status));
  return res.json() as Promise<T>;
}
async function loadMotion(key: string) {
  const doc = await get<{ blocks: Block[] }>(route + "?key=" + key);
  return doc.blocks[0].value;
}
export default function Reader() {
  const [index, setIndex] = useState<Index>(),
    [id, setId] = useState(""),
    [blocks, setBlocks] = useState<Block[]>(),
    [failed, setFailed] = useState(false),
    [published, setPublished] = useState(false),
    [query, setQuery] = useState(""),
    [filter, setFilter] = useState("전체");
  useEffect(() => {
    let live = true;
    const params = new URLSearchParams(location.search);
    const current = params.get("content") || "";
    setPublished(params.get("tab") === "published");
    setId(current);
    get<Index>(route)
      .then(async (data: Index) => {
        if (!live) return;
        setIndex(data);
        const item = data.items.find((i) => i.id === current);
        if (item?.key) {
          const doc = await get<{ id: string; blocks: Block[] }>(
            route + "?key=" + item.key,
          );
          if (doc.id !== current) throw Error("mismatch");
          if (live) setBlocks(doc.blocks);
        }
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, []);
  const item = index?.items.find((i) => i.id === id);
  const recalls = useRecallItems();
  const recallOf = (i: Entry) =>
    i.published ? undefined : recalls?.find((r) => r.projectId === i.id);
  const status = (i: Entry) =>
    i.published
      ? "게시 완료"
      : recallOf(i)
        ? "경험 쓰기"
        : i.key
          ? "검토 가능"
          : "원고 대기";
  const items = index?.items ?? [];
  const manuscripts = items.filter((i) => i.key);
  const publishedCount = manuscripts.filter((i) => i.published).length;
  const selected = items.filter((i) => i.published === published);
  const listUrl = item?.published ? "/blog?tab=published" : "/blog";
  function switchTab(next: boolean) {
    if (next === published) return;
    setPublished(next);
    setFilter("전체");
    setQuery("");
    const url = new URL(location.href);
    if (next) url.searchParams.set("tab", "published");
    else url.searchParams.delete("tab");
    history.replaceState(history.state, "", url);
  }
  const visible = selected.filter(
    (i) =>
      (filter === "전체" || status(i) === filter) &&
      (i.title + " " + i.label)
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  return (
    <main className={blocks ? "blog-library blog-publication" : "blog-library"}>
      <div className="blog-nav">
        <a href={id ? listUrl : "/"}>← {id ? "블로그 목록" : "제작 현황"}</a>
        {item && recallOf(item) && (
          <a href={recallHref(recallOf(item)!.id)}>경험 쓰기</a>
        )}
        {item && !item.published && (
          <a href={"/blog/edit?content=" + encodeURIComponent(id)}>수정</a>
        )}
        {id && <a href={"/?content=" + encodeURIComponent(id)}>카드 열기 ↗</a>}
      </div>
      {failed ? (
        <p role="alert">
          불러오지 못했어요. <a href="">다시 시도</a>
        </p>
      ) : !index ? (
        <p role="status">블로그 목록을 불러오고 있어요.</p>
      ) : id ? (
        !item ? (
          <p>목록에 없는 글이에요.</p>
        ) : (
          <article>
            <small>
              {status(item)} · {item.label} · {item.photos}장
            </small>
            {!blocks && <h1>{item.title}</h1>}
            {!item.key ? (
              <p>아직 연결된 원고가 없어요.</p>
            ) : !blocks ? (
              <p role="status">사진과 원고를 불러오고 있어요.</p>
            ) : (
              <BlogBody blocks={blocks} loadMotion={loadMotion} />
            )}
            <a className="blog-jump" href={listUrl}>
              목록으로 돌아가기
            </a>
          </article>
        )
      ) : (
        <>
          <h1>블로그 원고</h1>
          <div className="blog-tabs" role="group" aria-label="발행 상태">
            <button aria-pressed={!published} onClick={() => switchTab(false)}>
              미발행 <span>{manuscripts.length - publishedCount}</span>
            </button>
            <button aria-pressed={published} onClick={() => switchTab(true)}>
              발행본 <span>{publishedCount}</span>
            </button>
          </div>
          <small className="blog-sync">
            {new Date(index.updated).toLocaleString("ko-KR")} 동기화
          </small>
          <input
            type="search"
            placeholder="제목이나 장소 검색"
            aria-label="원고 검색"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {!published && (
            <div className="blog-filters" role="group" aria-label="작업 단계">
              {["전체", "경험 쓰기", "검토 가능"].map((f) => (
                <button
                  key={f}
                  aria-pressed={f === filter}
                  onClick={() => setFilter(f)}
                >
                  {f}
                </button>
              ))}
            </div>
          )}
          {["원고", "원고 대기"].map((section) => {
            const entries = visible.filter(
              (i) => Boolean(i.key) === (section === "원고"),
            );
            if (!entries.length) return null;
            return (
              <section key={section} aria-label={section}>
                {section === "원고 대기" && (
                  <h2 className="blog-waiting">
                    원고 대기 · 카드 {entries.length}건
                  </h2>
                )}
                {entries.map((i) => (
                  <a
                    className="blog-entry"
                    key={i.id}
                    href={
                      recallOf(i)
                        ? recallHref(recallOf(i)!.id)
                        : (i.key ? "/blog" : "/") +
                          "?content=" +
                          encodeURIComponent(i.id)
                    }
                  >
                    <small>
                      {!published && status(i) + " · "}
                      {i.label} · {i.key ? i.photos + "장" : "카드 열기"} ·{" "}
                      {i.date}
                    </small>
                    <strong>{i.title}</strong>
                  </a>
                ))}
              </section>
            );
          })}
          {!visible.length && <p>해당하는 글이 없어요.</p>}
        </>
      )}
    </main>
  );
}
