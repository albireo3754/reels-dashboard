import fs from "node:fs";
import path from "node:path";
import { ingestSchema, type ReferenceInput } from "../schema";
import { hash, referenceIdentity } from "../identity";
import { fail, iso, refuseInput, type DB, type Row } from "../types";
import { insert } from "../sqlite";
import { walk, json, jsonl } from "./files";
export function parseReference(input: unknown): ReferenceInput {
  const result = ingestSchema.safeParse(input);
  if (!result.success)
    refuseInput(
      "INVALID_REFERENCE",
      "Reference input does not satisfy schema v1.",
      result.error,
    );
  const value = result.data;
  validateDocumentSize(value.reference);
  referenceIdentity(value.reference.source_url, value.reference.platform);
  if (Buffer.byteLength(JSON.stringify(value)) > 2 * 1024 * 1024)
    fail("INPUT_TOO_LARGE", "Reference input exceeds 2 MiB.");
  return value;
}
export function validateDocumentSize(row: Row) {
  const takeaways =
    typeof row.takeaways_json === "string"
      ? JSON.parse(row.takeaways_json)
      : (row.takeaways_json ?? []);
  const text = [
    row.title,
    row.summary,
    row.hook_text,
    row.structure_pattern,
    ...takeaways,
    ...(row.tags ?? []),
  ]
    .filter(Boolean)
    .join("\n")
    .normalize("NFC");
  if (Buffer.byteLength(text) > 1024 * 1024)
    fail("DOCUMENT_TOO_LARGE", "Reference document exceeds 1 MiB.");
}
export function document(db: DB, row: Row) {
  for (const key of ["title", "body", "tags"])
    row[key] = String(row[key] ?? "").normalize("NFC");
  if (Buffer.byteLength(row.title + row.body + row.tags) > 1024 * 1024)
    fail("DOCUMENT_TOO_LARGE", "Document exceeds 1 MiB.");
  const keys = Object.keys(row);
  db.prepare(
    `INSERT INTO unstructured_docs (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")}) ON CONFLICT(doc_id) DO UPDATE SET ${keys
      .filter((k) => k !== "doc_id")
      .map((k) => `${k}=excluded.${k}`)
      .join(",")}`,
  ).run(...keys.map((k) => row[k] ?? null));
}
export function applyReference(
  db: DB,
  input: ReferenceInput,
  file: string,
  eventId = input.event_id ?? hash(input),
  body?: string,
  replayWarnings?: string[],
) {
  const r = { ...input.reference },
    id = referenceIdentity(r.source_url, r.platform),
    refId = id.refId;
  if (
    r.project_id &&
    !db
      .prepare("SELECT 1 FROM dim_projects WHERE project_id=?")
      .get(r.project_id)
  ) {
    if (!replayWarnings)
      fail(
        "PROJECT_MISSING",
        "Reference project is unknown; sync the project first.",
      );
    replayWarnings.push("reference_project_missing");
    r.project_id = null;
  }
  const old = db
    .prepare("SELECT * FROM dim_references WHERE ref_id=?")
    .get(refId) as Row | undefined;
  const row: Row = {
    ...old,
    ref_id: refId,
    channel: r.channel,
    platform: r.platform,
    native_id: id.nativeId,
    source_url: id.url,
    collected_at: r.collected_at,
    source_file: file,
    takeaways_json: old?.takeaways_json ?? "[]",
    raw_metrics_json: old?.raw_metrics_json ?? "{}",
  };
  for (const [k, v] of Object.entries(r))
    if (k !== "tags" && k !== "source_url" && v !== undefined)
      row[k] = k.endsWith("_json") ? JSON.stringify(v) : v;
  const keys = Object.keys(row);
  db.prepare(
    `INSERT INTO dim_references (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")}) ON CONFLICT(ref_id) DO UPDATE SET ${keys
      .filter((k) => k !== "ref_id")
      .map((k) => `${k}=excluded.${k}`)
      .join(",")}`,
  ).run(...keys.map((k) => row[k] ?? null));
  if (r.project_id)
    insert(
      db,
      "reference_project_links",
      { ref_id: refId, project_id: r.project_id },
      "INSERT OR IGNORE",
    );
  if (r.tags) {
    db.prepare("DELETE FROM ref_tags WHERE ref_id=?").run(refId);
    for (const tag of new Set(r.tags.map((t) => t.normalize("NFC"))))
      insert(db, "ref_tags", { ref_id: refId, tag: tag.normalize("NFC") });
  }
  for (const m of input.metrics)
    insert(
      db,
      "fact_reference_metrics",
      {
        ...m,
        ref_id: refId,
        snapshot_id: eventId,
        source_file: m.source_file ?? file,
      },
      "INSERT OR IGNORE",
    );
  const tags = db
    .prepare("SELECT tag FROM ref_tags WHERE ref_id=? ORDER BY tag")
    .all(refId)
    .map((t) => t.tag)
    .join(" ");
  document(db, {
    doc_id: `reference:${refId}`,
    entity_type: r.channel === "blog" ? "reference_blog" : "reference_reel",
    entity_id: refId,
    project_id: row.project_id,
    channel: r.channel,
    ownership: "reference",
    title: row.title ?? "",
    body: [
      row.summary,
      row.hook_text,
      row.structure_pattern,
      ...JSON.parse(row.takeaways_json),
      body,
    ]
      .filter(Boolean)
      .join("\n"),
    tags,
    source_path: file,
    updated_at: r.collected_at,
  });
  return refId;
}
function imported(url: string, collected: string, extra: Row): ReferenceInput {
  const id = referenceIdentity(url);
  if (!["instagram", "naver_blog"].includes(id.platform))
    fail(
      "UNSUPPORTED_REFERENCE",
      "Structured source has an unsupported platform.",
    );
  return parseReference({
    schema_version: 1,
    reference: {
      channel: id.platform === "instagram" ? "reels" : "blog",
      platform: id.platform,
      source_url: url,
      collected_at: collected,
      ...extra,
    },
  });
}
export function readReferences(
  root: string,
  db: DB,
  projectId?: string | null,
) {
  const files = walk(root, (f) => /\.(json|jsonl)$/.test(f), 4);
  let count = 0;
  const warnings: string[] = [];
  for (const file of files) {
    const name = path.basename(file);
    if (name === "restore-report.json" || name === "reference-templates.json")
      continue;
    if (name === "reference-structures.json") {
      const structures = json(file),
        reportFile = path.join(path.dirname(file), "restore-report.json");
      const reports = fs.existsSync(reportFile)
        ? (json(reportFile).entries ?? [])
        : [];
      if (!Array.isArray(structures))
        fail("SOURCE_PARSE", "Reference structures must be an array.");
      for (const s of structures) {
        const report = reports.find(
          (r: Row) => r.url === s.url || r.name === s.name,
        );
        const body = (s.blocks ?? [])
          .flatMap((b: Row) =>
            (b.paragraphs ?? []).map((p: Row) =>
              (p.runs ?? []).map((r: Row) => r.text ?? "").join(""),
            ),
          )
          .join("\n");
        const blocks: Row[] = s.blocks ?? [];
        const photoCount = blocks.some((b) => typeof b.className === "string")
          ? blocks.reduce((n, b) => n + (
              /(?:^|\s)se-image(?:Strip|Group)?(?:\s|$)/.test(b.className ?? "")
                ? (b.images?.length ?? 0) : 0
            ), 0)
          : undefined;
        const oldTitle = db.prepare("SELECT title FROM dim_references WHERE ref_id=?")
          .get(referenceIdentity(s.url ?? s.pageUrl).refId)?.title;
        const input = imported(s.url ?? s.pageUrl, iso(s.capturedAt)!, {
          title:
            typeof report?.title === "string"
              ? report.title
              : (report?.title?.text ?? oldTitle ?? s.name),
          project_id: projectId ?? undefined,
          photo_count: photoCount,
          ...(report?.warnings?.length
            ? { raw_metrics_json: { warnings: report.warnings } }
            : {}),
        });
        applyReference(db, input, file, hash([input, file]), body);
        count++;
      }
      continue;
    }
    const data = file.endsWith(".jsonl")
      ? jsonl(file)
      : { data: json(file), pending: 0 };
    if (data.pending) warnings.push("pending_jsonl_tail");
    const values = Array.isArray(data.data) ? data.data : [data.data];
    for (const value of values) {
      if (value?.reference) {
        applyReference(db, parseReference(value), file);
        count++;
      } else if (value?.units) {
        for (const unit of value.units)
          for (const ref of unit.refs ?? []) {
            // Freeform metric strings have no observation instant: retain raw, never manufacture facts.
            const input = imported(ref.url, iso(value.updatedAt)!, {
              creator_handle: ref.account,
              title: unit.title,
              hook_text: ref.hook,
              raw_metrics_json: { metric: ref.metric ?? null },
              project_id: projectId ?? undefined,
            });
            applyReference(db, input, file);
            count++;
          }
      } else if (name === "accounts-reels.json" && value.url) {
        const observed = value.observed_at ?? value.collected_at;
        const collected = observed ?? new Date().toISOString();
        if (!observed) warnings.push("reference_metrics_time_unknown");
        const raw = Object.fromEntries(
          ["views", "likes", "comments", "shares", "reposts", "pinned", "is_ad"]
            .filter((k) => k in value)
            .map((k) => [k, value[k]]),
        );
        const input = imported(value.url, iso(collected)!, {
          creator_handle: value.account,
          hook_family: value.opening_type,
          hook_text: value.first_caption_overlay,
          title: value.caption_first_line,
          summary: [
            value.first_frame_0s,
            value.frame_1_5s,
            value.frame_3s,
            value.note,
          ]
            .filter(Boolean)
            .join("\n"),
          raw_metrics_json: raw,
        });
        for (const metric of [
          "views",
          "likes",
          "comments",
          "shares",
          "reposts",
        ])
          if (observed && typeof value[metric] === "number")
            input.metrics.push({
              metric,
              native_metric: metric,
              unit: "count",
              basis: "cumulative",
              value: value[metric],
              status: "ok",
              observed_at: iso(collected)!,
              collection_method: "manual",
            });
        applyReference(db, parseReference(input), file);
        count++;
      } else if (file.endsWith(".jsonl") || name === "accounts-reels.json")
        fail(
          "UNSUPPORTED_REFERENCE",
          "Unsupported structured reference record.",
        );
    }
  }
  return { count, warnings };
}
