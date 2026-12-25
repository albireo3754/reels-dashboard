import type { MarkupDoc } from "./blog-markup";
import { MARKUP_STYLE_CSS, renderHtml } from "./blog-markup-render";
import { escapeHtml } from "./canonical-blog";

/** Layout CSS of a post that has neither its own layout file nor a profile template. */
export const DEFAULT_LAYOUT_CSS =
  "body{margin:0;background:#f4f3ef;color:#252525}main{max-width:860px;margin:0 auto;background:white;padding:32px 24px}article .paragraph{margin:24px 0}article figure{margin:26px 0}article img{display:block;width:100%;height:auto}article h2{margin:32px 0 20px;word-break:keep-all}article .photo-grid4{display:grid;grid-template-columns:1fr 1fr;gap:8px}article .source{font-size:15px;color:#6b6b6b}article .visit-card{padding:20px;border:1px solid #ddd;margin-top:36px}article .native-card{padding:20px;background:#f6f8f6}article .tags{font-size:13px;color:#6b6b6b}@media(max-width:600px){main{padding:24px 20px}}";

/** Page box around the post. It follows the layout's CSS, so every screen gets the same column. */
export const PAGE_CSS =
  "body{background:white}main,main.mobile{width:100%;margin:0 auto;padding:16px 20px 24px;box-sizing:border-box}header{margin-bottom:20px}";

/**
 * The one place a blog post becomes a page. The editor frame, the document viewer and the mobile
 * site all use it; `chromeCss` is only for editing controls and must not restyle the post.
 */
export function blogPage(page: {
  styles: string;
  heading: string;
  article: string;
  chromeCss?: string;
}): string {
  return `<style>body{margin:0}img{max-width:100%;height:auto}${page.styles}
${PAGE_CSS}${page.chromeCss ?? ""}
</style>${MARKUP_STYLE_CSS}<main><header class="post-title">${page.heading}</header>${page.article}</main>`;
}

/** Read-only page for `BlogBody`: photos are numbered slots, so no local path or file name leaves the Mac. */
export function publicationPage(doc: MarkupDoc, styles: string) {
  const photos: string[] = [];
  let title = String(doc.metadata?.title ?? "");
  const bundles = doc.bundles.map((b) => ({
    ...b,
    nodes: b.nodes.filter((n) => {
      if (n.kind !== "component" || n.tag !== "Title") return true;
      title ||= n.text ?? "";
      return false;
    }),
  }));
  const article = renderHtml(
    { ...doc, bundles },
    {
      assetUrl: (file, kind) =>
        kind === "photo" ? "preview-photo:" + (photos.push(file) - 1) : "",
    },
  ).replace(/ data-bundle-name="[^"]*"/g, "");
  return {
    title,
    photos,
    html: blogPage({ styles, heading: `<h1>${escapeHtml(title)}</h1>`, article }),
  };
}
