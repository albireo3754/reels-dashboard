import { useCallback, useEffect, useMemo, useState } from "react";
import { BlogBody, type BlogBlock } from "../../../../../packages/briefing/ui";
import type { DashboardBridge } from "../../../../middleware/ipc/contract";
import { errorMessage } from "../../../../shared/lib/errors";
import type {
  ContentDocumentText,
  ContentMediaItem,
} from "../../../../domain/editing/content-media";
import { parse } from "../../../../domain/blog/blog-markup";
import { DEFAULT_LAYOUT_CSS, publicationPage } from "../../../../domain/blog/blog-page";
import { MarkdownView } from "../../../ui/MarkdownView";
import {
  blogAssetPath,
  defaultDocumentView,
  documentViewLabels,
  documentViewModes,
  isBlogMarkup,
  splitFrontmatter,
  type DocumentViewMode,
} from "../model/document-view";

/** Photos fetched for one blog preview; the rest stay as labelled placeholders. */
const BLOG_PHOTO_LIMIT = 40;

/**
 * Reader for a linked text document: rendered Markdown, plain text, or the blog
 * markup as the finished post. Nothing in the file runs: Markdown goes through
 * react-markdown without raw HTML, and the blog view is the same page and the
 * same `BlogBody` frame the mobile site shows, where scripts are blocked.
 */
export function DocumentViewer({
  item,
  doc,
  projectId,
  bridge,
}: {
  item: ContentMediaItem;
  doc: ContentDocumentText;
  projectId: string;
  bridge: DashboardBridge;
}) {
  const modes = documentViewModes(item.path);
  const [mode, setMode] = useState<DocumentViewMode>(() =>
    defaultDocumentView(item.path, doc.text),
  );
  return (
    <div className="board-document">
      {modes.length > 1 && (
        <div
          className="board-document-modes"
          role="group"
          aria-label="문서 보기 방식"
        >
          {modes.map((m) => (
            <button
              key={m}
              type="button"
              className="small"
              aria-pressed={mode === m}
              onClick={() => setMode(m)}
            >
              {documentViewLabels[m]}
            </button>
          ))}
        </div>
      )}
      {!doc.text.trim() ? (
        <p className="board-document-empty">내용이 비어 있어요.</p>
      ) : mode === "blog" ? (
        <BlogView
          item={item}
          text={doc.text}
          styles={doc.blogStyles ?? DEFAULT_LAYOUT_CSS}
          projectId={projectId}
          bridge={bridge}
        />
      ) : mode === "markdown" ? (
        <MarkdownDocument item={item} text={doc.text} />
      ) : (
        <pre
          className="board-document-text"
          tabIndex={0}
          aria-label={`${item.label} 본문`}
        >
          {doc.text}
        </pre>
      )}
    </div>
  );
}

function MarkdownDocument({
  item,
  text,
}: {
  item: ContentMediaItem;
  text: string;
}) {
  const { frontmatter, body } = splitFrontmatter(text);
  return (
    <article
      className="board-document-markdown"
      tabIndex={0}
      aria-label={`${item.label} 본문`}
    >
      {frontmatter && (
        <details className="board-document-frontmatter">
          <summary>문서 속성</summary>
          <pre>{frontmatter}</pre>
        </details>
      )}
      <MarkdownView>{body}</MarkdownView>
    </article>
  );
}

function BlogView({
  item,
  text,
  styles,
  projectId,
  bridge,
}: {
  item: ContentMediaItem;
  text: string;
  styles: string;
  projectId: string;
  bridge: DashboardBridge;
}) {
  const markup = isBlogMarkup(text);
  const parsed = useMemo((): {
    page?: ReturnType<typeof publicationPage>;
    media?: string;
    error?: string;
  } => {
    if (!markup) return {};
    try {
      const doc = parse(text);
      return {
        page: publicationPage(doc, styles),
        media: String(doc.metadata?.media ?? ""),
      };
    } catch (e) {
      return { error: errorMessage(e) };
    }
  }, [markup, text, styles]);
  const [photos, setPhotos] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!parsed.page) return;
    let live = true;
    const names = new Set(parsed.page.photos.filter(Boolean));
    for (const name of [...names].slice(0, BLOG_PHOTO_LIMIT)) {
      const file = blogAssetPath(item.path, parsed.media ?? "", name);
      if (!file) continue;
      void bridge
        .contentMedia!.open(projectId, file)
        .then(({ url }) => {
          if (live) setPhotos((p) => ({ ...p, [name]: url }));
        })
        .catch(() => {});
    }
    return () => {
      live = false;
    };
  }, [parsed, item.path, projectId, bridge]);
  const blocks = useMemo(
    (): BlogBlock[] =>
      parsed.page
        ? [
            { kind: "publication", value: parsed.page.html },
            ...parsed.page.photos.map((name) => ({
              kind: "photo" as const,
              value: photos[name] ?? "",
              motion: /\.gif$/i.test(name) ? name : undefined,
            })),
          ]
        : [],
    [parsed, photos],
  );
  const media = parsed.media ?? "";
  const loadMotion = useCallback(
    async (name: string) => {
      const file = blogAssetPath(item.path, media, name);
      if (!file) throw new Error("원본이 없어요.");
      return (await bridge.contentMedia!.open(projectId, file, { animated: true })).url;
    },
    [bridge, item.path, media, projectId],
  );
  return (
    <div className="board-document-blog">
      {parsed.error && (
        <p className="board-document-notice" role="status">
          블로그 마크업을 해석하지 못해 Markdown으로 보여드려요. {parsed.error}
        </p>
      )}
      {parsed.page ? (
        <div className="board-document-post">
          <BlogBody
            blocks={blocks}
            title={`${item.label} 블로그 미리보기`}
            loadMotion={loadMotion}
          />
        </div>
      ) : (
        <article
          className="board-document-se"
          tabIndex={0}
          aria-label={`${item.label} 블로그 미리보기`}
        >
          <MarkdownView>{splitFrontmatter(text).body}</MarkdownView>
        </article>
      )}
    </div>
  );
}
