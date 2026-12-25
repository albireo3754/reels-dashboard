"use client";
import { useEffect, useRef, useState } from "react";
import "./blog-body.css";

/**
 * A rendered post: the first block is the page HTML made on the Mac, the rest are its photos in
 * slot order. `motion` names a separately stored moving version of a photo.
 */
export type BlogBlock = {
  kind: "publication" | "photo";
  value: string;
  motion?: string;
};

const image = (value: string | undefined) =>
  value && /^data:image\/[a-z+]+[;,]/i.test(value) ? value : undefined;

// The page is isolated from the host's theme, cannot run scripts or load remote resources, and
// the host scrolls the whole post.
const policy =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'";

export function BlogBody({
  blocks,
  title = "발행용 미리보기",
  loadMotion,
}: {
  blocks: BlogBlock[];
  title?: string;
  /** Returns the moving version as an image data URL. Without it photos stay still. */
  loadMotion?: (key: string) => Promise<string>;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const observer = useRef<ResizeObserver | null>(null);
  const [loads, setLoads] = useState(0);
  useEffect(() => () => observer.current?.disconnect(), []);
  const html = blocks[0]?.kind === "publication" ? blocks[0].value : "";
  const page = html.replace(/(src|poster)="preview-photo:(\d+)"/g, 'data-$1-slot="$2"');

  // Photos are set on the loaded page, so one arriving late does not reload the post.
  useEffect(() => {
    const document = frame.current?.contentDocument;
    if (!loads || !document) return;
    let live = true;
    const motions: [HTMLImageElement, string][] = [];
    for (const attr of ["src", "poster"] as const)
      for (const el of document.querySelectorAll(`[data-${attr}-slot]`)) {
        const photo = blocks[Number(el.getAttribute(`data-${attr}-slot`)) + 1];
        const value = image(photo?.value);
        if (value && !el.hasAttribute("data-moving") && el.getAttribute(attr) !== value)
          el.setAttribute(attr, value);
        if (attr === "src" && photo?.motion && !el.hasAttribute("data-moving"))
          motions.push([el as HTMLImageElement, photo.motion]);
      }
    void (async () => {
      if (!loadMotion) return;
      // One at a time: the stills already show the whole post.
      for (const [el, key] of motions) {
        const value = image(await loadMotion(key).catch(() => undefined));
        if (!live) return;
        if (!value) continue;
        el.setAttribute("data-moving", "");
        el.src = value;
      }
    })();
    return () => {
      live = false;
    };
  }, [blocks, loads, loadMotion]);

  function onLoad() {
    observer.current?.disconnect();
    const element = frame.current;
    const body = element?.contentDocument?.body;
    if (!element || !body) return;
    observer.current = new ResizeObserver(() => {
      element.style.height =
        Math.ceil(body.getBoundingClientRect().height) + "px";
    });
    observer.current.observe(body);
    setLoads((n) => n + 1);
  }
  return (
    <iframe
      ref={frame}
      className="blog-body"
      title={title}
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      onLoad={onLoad}
      srcDoc={`<!doctype html><html lang="ko"><head><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>${page}</body></html>`}
    />
  );
}
