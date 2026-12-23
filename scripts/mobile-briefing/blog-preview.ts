import { readFileSync } from "node:fs";
import { parse } from "../../src/shared/blog-markup";
import {
  renderHtml,
  MARKUP_STYLE_CSS,
} from "../../src/shared/blog-markup-render";
import { escapeHtml } from "../../src/shared/canonical-blog";

// Only reuse layout styles. The old article, scripts and editorial metadata stay on the Mac.
const doc = parse(readFileSync(0, "utf8"));
const layout = readFileSync(process.argv[2], "utf8");
const styles = layout.match(/<style\b[^>]*>[\s\S]*?<\/style>/gi);
if (!styles || !layout.includes("<article"))
  throw Error("Missing publication layout");
const css = styles
  .filter((s) => !s.includes('id="blog-markup-theme"'))
  .join("");
const photos: string[] = [];
const article = renderHtml(doc, {
  assetUrl(file, kind) {
    return kind === "photo" ? "preview-photo:" + (photos.push(file) - 1) : "";
  },
}).replace(/ data-bundle-name="[^"]*"/g, "");
const title = String(doc.metadata?.title ?? "");
const html =
  css +
  MARKUP_STYLE_CSS +
  '<main><header class="post-title"><h1>' +
  escapeHtml(title) +
  "</h1></header>" +
  article +
  "</main>";
process.stdout.write(
  JSON.stringify({ title, html, photos, media: doc.metadata?.media ?? "." }),
);
