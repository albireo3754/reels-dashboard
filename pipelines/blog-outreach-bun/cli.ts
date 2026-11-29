#!/usr/bin/env bun
/**
 * Bun entry of the outreach records: `bun pipelines/blog-outreach-bun/cli.ts <command> …`, or
 * `reels blog-outreach <command> …`, which runs the bundled copy (dist-cli/blog-outreach.js).
 * Same arguments and output as pipelines/blog-outreach/outreach.py, plus `export` (export.py).
 */
import { readFileSync, writeSync } from "node:fs";
import { openDb, openReadonly } from "./bun-sqlite";
import { main } from "./command";

function writeAll(fd: number, text: string) {
  const bytes = Buffer.from(text);
  for (let offset = 0; offset < bytes.length; ) offset += writeSync(fd, bytes, offset);
}

const code = await main(
  process.argv.slice(2),
  {
    env: process.env,
    stdin: () => readFileSync(0),
    stdout: (text) => writeAll(1, text),
    stderr: (text) => writeAll(2, text),
  },
  { open: openDb, openReadonly },
);
// Output is written synchronously; exit now rather than wait on idle sockets or timers.
process.exit(code);
