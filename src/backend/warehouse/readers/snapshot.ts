import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { readOnly, rows, version } from "../sqlite";
import { fail, type Row } from "../types";
import { hash } from "../identity";
const supportedTables = new Set([
  "projects",
  "outputs",
  "workflow_runs",
  "blog_references",
  "media_dim",
  "content_channel_map",
  "metric_observations",
  "account_daily",
]);
/** SQLite's readOnly flag does not stop writable SHM read-mark updates. The OS
 * sandbox forces SQLite's read-only SHM path, without changing source permissions. Checkpointed files use a private copy. */
const snapshotScript = String.raw`
const fs=require('node:fs');
const request=JSON.parse(fs.readFileSync(0,'utf8'));
const {DatabaseSync}=require('node:sqlite');
let db, scratch;
try {
 let file=request.file;
 if(request.checkpointed) {
  const path=require('node:path');
  scratch=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'warehouse-snapshot-'));
  fs.chmodSync(scratch,0o700);
  file=path.join(scratch,'snapshot.sqlite');
  const before=fs.statSync(request.file);
  const src=fs.openSync(request.file,'r'), dst=fs.openSync(file,'wx',0o600);
  try {
   const buf=Buffer.alloc(1024*1024);
   let n;
   while((n=fs.readSync(src,buf,0,buf.length,null))>0) {
    let written=0;
    while(written<n) written+=fs.writeSync(dst,buf,written,n-written);
   }
  } finally {fs.closeSync(src);fs.closeSync(dst);}
  const after=fs.statSync(request.file);
  if(before.ino!==after.ino || before.size!==after.size || before.mtimeMs!==after.mtimeMs ||
     fs.existsSync(request.file+'-wal') || fs.existsSync(request.file+'-shm')) throw Error('source changed');
 }
 db=new DatabaseSync(file,{readOnly:true,allowExtension:false});
 db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=250; BEGIN');
 const version=db.prepare('PRAGMA user_version').get().user_version;
 const tables={};
 for(const name of request.tables) tables[name]=db.prepare('SELECT * FROM "'+name+'"').all();
 process.stdout.write(JSON.stringify({version,tables}));
} catch { process.exitCode=1; } finally {if(db)db.close();if(scratch)fs.rmSync(scratch,{recursive:true,force:true});}
`;
export function sourceSnapshot(file: string, tables: string[]) {
  if (tables.some((t) => !supportedTables.has(t)))
    fail("INVALID_SOURCE", "Unsupported source table.");
  if (!fs.existsSync(file))
    fail("SOURCE_MISSING", "A configured source is missing.");
  const snapshotAt = new Date().toISOString();
  let result: { version: number; tables: Record<string, Row[]> };
  // Read the SQLite file header to detect WAL even if its sidecars are missing.
  const fd = fs.openSync(file, "r"),
    header = Buffer.alloc(20);
  try {
    fs.readSync(fd, header, 0, 20, 0);
  } finally {
    fs.closeSync(fd);
  }
  const wal = header[18] === 2 || header[19] === 2;
  if (wal) {
    const hasWal = fs.existsSync(`${file}-wal`),
      hasShm = fs.existsSync(`${file}-shm`);
    const checkpointed = !hasWal && !hasShm;
    if (hasWal !== hasShm)
      fail(
        "SOURCE_SNAPSHOT_UNAVAILABLE",
        "WAL source requires readable existing WAL/SHM sidecars.",
        "local_io",
      );
    const sandbox =
      process.platform === "darwin" && fs.existsSync("/usr/bin/sandbox-exec");
    if (sandbox || checkpointed) {
      const literals = [file, `${file}-wal`, `${file}-shm`, `${file}-journal`]
        .map(
          (p) =>
            `(literal ${JSON.stringify(fs.realpathSync(file) + p.slice(file.length))})`,
        )
        .join(" ");
      try {
        const out = execFileSync(
          sandbox ? "/usr/bin/sandbox-exec" : process.execPath,
          [
            ...(sandbox
              ? [
                  "-p",
                  `(version 1)(allow default)(deny file-write* ${literals})`,
                  process.execPath,
                ]
              : []),
            "--no-warnings",
            "-e",
            snapshotScript,
          ],
          {
            input: JSON.stringify({
              file: fs.realpathSync(file),
              tables,
              checkpointed,
            }),
            encoding: "utf8",
            timeout: 30000,
            maxBuffer: 64 * 1024 * 1024,
            env: {
              ...process.env,
              ...(process.versions.electron
                ? { ELECTRON_RUN_AS_NODE: "1" }
                : {}),
            },
            stdio: ["pipe", "pipe", "pipe"],
          },
        );
        result = JSON.parse(out);
      } catch {
        return fail(
          "SOURCE_SNAPSHOT_UNAVAILABLE",
          "OS-enforced read-only WAL snapshot is unavailable.",
          "local_io",
        );
      }
    } else {
      // On other systems require existing OS read-only permissions; never alter them.
      for (const p of [file, `${file}-wal`, `${file}-shm`]) {
        let writable = true;
        try {
          fs.accessSync(p, fs.constants.W_OK);
        } catch {
          writable = false;
        }
        if (writable)
          fail(
            "SOURCE_SNAPSHOT_UNAVAILABLE",
            "WAL source requires OS-enforced read-only access.",
            "local_io",
          );
      }
      const db = readOnly(file);
      try {
        result = {
          version: version(db),
          tables: Object.fromEntries(tables.map((t) => [t, rows(db, t)])),
        };
      } finally {
        db.close();
      }
    }
  } else {
    const db = readOnly(file);
    try {
      result = {
        version: version(db),
        tables: Object.fromEntries(tables.map((t) => [t, rows(db, t)])),
      };
    } finally {
      db.close();
    }
  }
  return { ...result, snapshotAt, contentHash: hash(result) };
}
