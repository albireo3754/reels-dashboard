import fs from "node:fs";
import path from "node:path";
import { fail, type Row } from "../types";
import { hash } from "../identity";
export function walk(
  root: string,
  accept: (file: string) => boolean,
  depth = 12,
): string[] {
  if (!fs.existsSync(root))
    fail("SOURCE_MISSING", "A configured source directory is missing.");
  if (!fs.statSync(root).isDirectory())
    fail("INVALID_SOURCE", "Source must be a directory.");
  const result: string[] = [];
  for (const entry of fs
    .readdirSync(root, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.isSymbolicLink()) continue;
    const file = path.join(root, entry.name);
    if (
      entry.isDirectory() &&
      depth > 0 &&
      ![
        ".git",
        "node_modules",
        "captures",
        "bundle-review-runs",
        "tmp",
      ].includes(entry.name)
    )
      result.push(...walk(file, accept, depth - 1));
    else if (entry.isFile() && accept(file)) result.push(file);
  }
  return result;
}
export function json(file: string): any {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fail("SOURCE_PARSE", "Configured JSON source is invalid.");
  }
}
export function jsonl(file: string) {
  const fd = fs.openSync(file, "r");
  let bytes: Buffer;
  try {
    const size = fs.fstatSync(fd).size;
    bytes = Buffer.alloc(size);
    let n = 0;
    while (n < size) {
      const got = fs.readSync(fd, bytes, n, size - n, n);
      if (!got) break;
      n += got;
    }
    bytes = bytes.subarray(0, n);
  } finally {
    fs.closeSync(fd);
  }
  const end = bytes.lastIndexOf(10) + 1,
    complete = bytes.subarray(0, end),
    pending = bytes.length - end;
  const data: Row[] = [];
  for (const line of complete.toString("utf8").split("\n"))
    if (line.trim()) {
      try {
        data.push(JSON.parse(line));
      } catch {
        fail("SOURCE_PARSE", "Configured JSONL has an invalid completed line.");
      }
    }
  return { data, pending, bytes: end, hash: hash(complete.toString("utf8")) };
}
