import { readFileSync } from "node:fs";
import { parse } from "../../src/domain/blog/blog-markup";
import { publicationPage } from "../../src/domain/blog/blog-page";
import { embeddedStyles } from "../../src/backend/blog/blog-page-styles";

// Reads a manuscript on stdin; argv[2] is where it lives, which decides its layout.
// Only the rendered post is printed. The scripts and editorial notes stay on the Mac.
async function main() {
  const doc = parse(readFileSync(0, "utf8"));
  const page = publicationPage(doc, await embeddedStyles(process.argv[2], doc.metadata));
  process.stdout.write(JSON.stringify({ ...page, media: doc.metadata?.media ?? "." }));
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
