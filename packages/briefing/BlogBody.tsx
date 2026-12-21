"use client";
import React, { useEffect, useRef, useState } from "react";
import "./blog-body.css";

export type BlogBlock = {
  kind:
    | "text"
    | "heading"
    | "photo"
    | "sticker"
    | "emoticon"
    | "emoji"
    | "capture"
    | "publication";
  value: string;
  src?: string;
  alt?: string;
  width?: number;
  align?: "left" | "center" | "right";
};

function Block({ block, index }: { block: BlogBlock; index: number }) {
  const [failed, setFailed] = useState(false);
  const { kind, value, alt, align, width } = block;
  const style = { textAlign: align };
  if (kind === "heading") return <h2 style={style}>{value}</h2>;
  const graphic = ["sticker", "emoticon", "emoji"].includes(kind);
  if (!graphic && kind !== "photo" && kind !== "capture")
    return <p style={style}>{value}</p>;
  const src = block.src || value || "";
  const image =
    /^(?:data:image\/(?:png|gif|jpe?g|webp|avif);base64,|https:\/\/|\/(?!\/))/i.test(
      src,
    );
  const label =
    alt ||
    (graphic ? "이모티콘" : kind === "capture" ? "원문 캡처" : "본문 사진") +
      " " +
      (index + 1);
  if (
    graphic &&
    !image &&
    !block.src &&
    value &&
    !/^(?:data:|https?:|\/)/i.test(value)
  )
    return (
      <p className="blog-emoji" style={style}>
        {value}
      </p>
    );
  if (failed || !image)
    return <p style={style}>{label}을 불러오지 못했어요.</p>;
  return (
    <img
      className={graphic ? "blog-sticker" : "blog-" + kind}
      style={{
        width: width && width > 0 ? width : undefined,
        marginLeft: align === "left" ? 0 : undefined,
        marginRight: align === "right" ? 0 : undefined,
      }}
      src={src}
      referrerPolicy="no-referrer"
      alt={label}
      onError={() => setFailed(true)}
    />
  );
}

// Only the Mac supplies publication markup. Isolate its theme from the site,
// deny scripts and remote resources, and let the parent scroll the whole post.
function Publication({ blocks }: { blocks: BlogBlock[] }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const observer = useRef<ResizeObserver | null>(null);
  useEffect(() => () => observer.current?.disconnect(), []);
  const html = blocks[0].value.replace(
    /(src|poster)="preview-photo:(\d+)"/g,
    (_, attr, index) => {
      const photo = blocks[Number(index) + 1];
      return photo?.kind === "photo" &&
        /^data:image\/jpeg;base64,[a-zA-Z0-9+/]+=*$/.test(photo.value)
        ? attr + '="' + photo.value + '"'
        : "";
    },
  );
  const policy =
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'";
  function resize() {
    observer.current?.disconnect();
    const element = frame.current;
    const body = element?.contentDocument?.body;
    if (!element || !body) return;
    observer.current = new ResizeObserver(() => {
      element.style.height =
        Math.ceil(body.getBoundingClientRect().height) + "px";
    });
    observer.current.observe(body);
  }
  return (
    <iframe
      ref={frame}
      title="발행용 미리보기"
      sandbox="allow-same-origin"
      referrerPolicy="no-referrer"
      onLoad={resize}
      srcDoc={`<!doctype html><html lang="ko"><head><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>${html}</body></html>`}
    />
  );
}

export function BlogBody({ blocks }: { blocks: BlogBlock[] }) {
  if (blocks[0]?.kind === "publication") return <Publication blocks={blocks} />;
  return (
    <div className="blog-body">
      {blocks.map((block, index) => (
        <Block
          key={
            index +
            ":" +
            block.kind +
            ":" +
            (block.src || block.value || "").slice(-32)
          }
          block={block}
          index={index}
        />
      ))}
    </div>
  );
}
