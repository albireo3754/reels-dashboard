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
    [query, setQuery] = useState(""),
    [filter, setFilter] = useState("전체");
  useEffect(() => {
    let live = true;
    const current = new URLSearchParams(location.search).get("content") || "";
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
  const recallOf = (i: Entry) => recalls?.find((r) => r.projectId === i.id);
  const status = (i: Entry) =>
    i.published ? "게시 완료" : recallOf(i) ? "경험 쓰기" : i.key ? "검토 가능" : "원고 대기";
  const visible = index?.items.filter(
    (i) =>
      (filter === "전체" || status(i) === filter) &&
      (i.title + " " + i.label)
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  return (
    <main className={blocks ? "blog-library blog-publication" : "blog-library"}>
      <div className="blog-nav">
        <a href={id ? "/blog" : "/"}>← {id ? "블로그 목록" : "제작 현황"}</a>
        {item && recallOf(item) && <a href={recallHref(recallOf(item)!.id)}>경험 쓰기</a>}
        {id && <a href={"/blog/edit?content=" + encodeURIComponent(id)}>수정</a>}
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
            <a className="blog-jump" href="/blog">
              목록으로 돌아가기
            </a>
          </article>
        )
      ) : (
        <>
          <h1>블로그 원고</h1>
          <small>
            {index.items.length}편 ·{" "}
            {new Date(index.updated).toLocaleString("ko-KR")} 동기화
          </small>
          <input
            type="search"
            placeholder="제목이나 장소 검색"
            aria-label="원고 검색"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="blog-filters">
            {["전체", "경험 쓰기", "검토 가능", "원고 대기", "게시 완료"].map((f) => (
              <button
                key={f}
                aria-pressed={f === filter}
                onClick={() => setFilter(f)}
              >
                {f}{" "}
                {
                  index.items.filter((i) => f === "전체" || status(i) === f)
                    .length
                }
              </button>
            ))}
          </div>
          {visible?.map((i) => (
            <a
              className="blog-entry"
              key={i.id}
              href={
                recallOf(i)
                  ? recallHref(recallOf(i)!.id)
                  : (i.key ? "/blog" : "/") + "?content=" + encodeURIComponent(i.id)
              }
            >
              <small>
                {status(i)} · {i.label} ·{" "}
                {i.key ? i.photos + "장" : "카드 열기"} · {i.date}
              </small>
              <strong>{i.title}</strong>
            </a>
          ))}
          {!visible?.length && <p>해당하는 글이 없어요.</p>}
        </>
      )}
    </main>
  );
}
