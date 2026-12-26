// `npm run cli:docs`: writes the lists and tables of docs.ts into the documents. Run it in the repository.
import { readFile, writeFile } from "node:fs/promises";
import { documents, withParts } from "./docs";

for (const file of Object.keys(documents)) {
  const text = await readFile(file, "utf8");
  const filled = withParts(file, text);
  if (filled === text) continue;
  await writeFile(file, filled);
  console.log(`wrote ${file}`);
}
