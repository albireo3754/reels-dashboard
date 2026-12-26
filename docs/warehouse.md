# Local analytics warehouse

`reels warehouse` combines production metadata, lake observations, explicitly selected references and usage logs in a private, reproducible SQLite database. It requires no running app or MCP server. Source databases open read-only and are never migrated or chmodded. No network collection, card creation, posting or OpenBot database writes occur.

This file has the input formats, the schema history and how sources are read. How to use the warehouse in an analysis is the short guide that `reels help agent warehouse` prints ([source](../skills/reels-cli/topics/warehouse.md)).

```sh
reels warehouse sync --lake-db /private/data/lake.sqlite --refs-dir /private/data/references
reels warehouse status
reels warehouse schema --plain
reels warehouse search '초밥 여행' --channel reels --ownership reference
reels warehouse query 'SELECT * FROM v_agents_ai_usage_patterns LIMIT 20'
reels warehouse ingest-ref --file /private/data/reference.json
```

DB precedence is `--db`, `REELS_WAREHOUSE_PATH`, then `<profile>/warehouse.sqlite`. The existing `REELS_USER_DATA` profile selection applies. Paths are relative to the calling directory. Outputs must be outside Git worktrees and selected source directories, and cannot alias sources through symbolic or hard links.

Sync accepts `--reels-db`, `--lake-db`, `--refs-dir`, `--claude-dir`, `--codex-dir`, `--credits-file`. Flags override `<db>.sources/config.json`, then the last successful source configuration. Only reels defaults to the profile DB; other sources are opt-in. Config uses camelCase keys (`reelsDb`, `lakeDb`, `refsDir`, `claudeDir`, `codexDir`, `creditsFile`), with null to exclude a source explicitly. Missing or malformed configured inputs fail the build.

The writer takes `<db>.lock`, builds a 0600 temporary DB with DELETE journaling, checks foreign keys, SQLite integrity, FTS and catalog coverage, fsyncs, then atomically renames it. Existing readers retain their original complete snapshot. Each source has its own snapshot; no cross-database transaction is claimed. A live WAL source requires both readable WAL/SHM files; a checkpointed source with neither sidecar is read through a private temporary copy. Uncertain stale locks and incomplete journal tails require inspection.

## Data and analysis contracts

The AGENTS catalog documents every public table/view/column, joins, metrics and twelve example queries. `schema --table NAME` limits the response. Examples contain synthetic values only.

| View | Grain and interpretation |
| --- | --- |
| `v_content_metric_latest` | Latest status per publication/metric/basis |
| `v_reference_metric_latest` | Latest status per reference/metric/basis |
| `v_agents_content_benchmark` | One owned observation per publication/metric/unit/basis/age cohort versus matching references; relative values require three references |
| `v_agents_project_cost_roi` | One project; independently aggregated usage and performance; financial ROI is unknown |
| `v_agents_reference_playbook` | One reference plus tag and metric arrays |
| `v_agents_ai_usage_patterns` | KST day/provider/model/role/stage; ratio of token sums |

Publication identity is independent of project/channel output identity. One reference can serve many projects through `reference_project_links`. Ambiguous/unmatched associations remain explicit. Account follows are account context, not per-publication conversions. Null metrics and failed observations never become zeros. A latest error is not hidden by an older successful value.

Claude uses deduplicated assistant message IDs. Workflow metadata supplies context; progress token totals are excluded. Codex uses cumulative counter deltas; input includes cache components and output includes reasoning, so neither is added twice. Missing/unsupported usage produces warnings. Credit reserve/settle records carry money, never inferred tokens. Input equivalent is `uncached + 1.25*cache_creation + 0.1*cache_read + 5*output`; it is not a price model.

Reference inputs include schema-v1 JSON/JSONL, `source-board.json`, `accounts-reels.json` and blog restoration directories. Restoration text comes from paragraph runs. Source-board metric strings without observed timestamps remain raw metadata. Other research prose is not silently promoted into measured facts. Document text is NFC normalized, with a 1 MiB per-document cap.

Search combines literal trigram matching for terms of at least three characters with substring matching for shorter terms. Terms use AND. Channel/ownership/entity filters apply before the row cap. Each default hit includes identity, rank, a snippet and source/entity locators. Use `--include metadata,metrics,cost` for details without multiplying documents by metric rows.

## Bounded queries

Queries allow one SELECT or WITH statement against catalog tables/views, with optional final semicolon. Source attachment, writes, PRAGMAs, internal/shadow objects, extension loading and file functions are rejected. A separate child process enforces a 5-second deadline, 64 MiB SQLite heap, 128 MiB V8 heap and 2 MiB response cap. The row cap is applied by wrapping the query, not by trusting its LIMIT. Integers beyond JavaScript's safe range are strings identified by `integerStringColumns`.

Query default/max rows: 100/1000. Search: 20/100. SQL is limited to 64 KiB; search to 256 characters and 16 terms. `schema/query --plain` changes successful output only. Failures always use the existing CLI JSON envelope: input 2, schema conflict 5, busy 6, timeout 10, local I/O 11. Missing status returns `exists:false` without creating directories or files.

## Durable reference ingestion

`--file` and `--stdin` are mutually exclusive; stdin is read only when explicitly requested. Input is a UTF-8 object at most 2 MiB:

```json
{
  "schema_version": 1,
  "event_id": "demo-event-001",
  "reference": {
    "channel": "reels",
    "platform": "instagram",
    "source_url": "https://www.instagram.com/reel/DEMO001/",
    "collected_at": "2026-01-02T00:00:00.000Z",
    "title": "Synthetic reference",
    "summary": "A question-led travel opening",
    "takeaways_json": ["Establish the question early"],
    "tags": ["travel"]
  },
  "metrics": [{
    "metric": "views", "native_metric": "views", "unit": "count",
    "basis": "cumulative", "value": 1200, "status": "ok",
    "observed_at": "2026-01-02T00:00:00.000Z", "collection_method": "manual"
  }]
}
```

Optional reference fields: `creator_handle`, `topic`, `hook_family`, `hook_text`, `structure_pattern`, `cta_type`, `language`, `duration_sec`, `word_count`, `photo_count`, `published_at`, `project_id`, `raw_metrics_json`. Unknown fields, mismatched channels/platforms, signed/token URLs, invalid dates/counts and ok/null metrics are rejected. New project links must already exist; replay of a deleted project is retained without that link and emits a warning.

The journal `<db>.sources/references.jsonl` is append-only, fsynced and 0600 in a 0700 directory. Identical event retries deduplicate; conflicting payloads fail. The current DB is backed up through SQLite to a temporary database, pending events replayed, validated and atomically installed. Omitted fields retain prior values; explicit null clears nullable descriptions. Full sync replays the journal last.

`durable:true,warehouseApplied:false` with exit 11 means the journal is saved but DB application failed; the error's write outcome is `applied`. `status.journalLagBytes` exposes pending work. Retry the same event or sync. This is recoverable two-stage persistence, not a transaction across the journal and database.


## Batch seeds and source compatibility

For a seed collection, put schema-v1 JSONL files such as `reels-references.jsonl` and `blog-references.jsonl` in one directory and run:

```sh
reels warehouse sync --refs-dir /private/data/seed
reels warehouse query --limit 5 'SELECT source_file FROM dim_references'
```

Sync validates and loads the directory in one build. Keep those source files: directory imports are rebuilt from the source on later syncs, while `ingest-ref` accepts one object and appends a durable journal event. Both reference and metric objects accept optional string `source_file`; supplied provenance is preserved, otherwise the import file or journal path is used. Seed schema/report JSON files without reference records are ignored.

A normally closed WAL database with neither `-wal` nor `-shm` is read through a 0600 temporary copy, removed after the read. On macOS the same OS sandbox denies writes to the source DB and sidecars. A live WAL source requires both readable sidecars and OS-enforced read-only access. Exactly one sidecar is an incomplete source and fails with `SOURCE_SNAPSHOT_UNAVAILABLE`; no sidecars are created on the source.

Claude tokens deduplicate by assistant `message.id`. `turn_count` counts distinct assistant messages with `stop_reason="end_turn"`, including completed subagent turns, without requiring a synthetic `turnId`. Tool calls/results do not create turns. Logs without an observed completed turn retain NULL. Role/stage/project metadata comes only from explicit fields or matched workflow metadata; ordinary Claude Code logs usually omit these fields. Workspace/resource matching may still attribute a project; absent role/stage stays NULL in session facts (the patterns view labels it `unknown`). Workflow progress token totals are never added.

Blog restoration folders are loaded from `--refs-dir` or the source DB's `blog_references.directory`. `reference-structures.json` supplies paragraph-run text and images. Matched `restore-report.json` entries may have a string title or `{characters,text,fontFamily,fontSize}` object; its text is used, otherwise an existing seed title is preserved, falling back to the structure name only when no title exists. Restore warnings are stored in `raw_metrics_json.warnings`, not summary or searchable text.

The benchmark keeps one owned observation per publication/metric/unit/basis/cohort, nearest the cohort center (2/24/48/168 hours), with latest observation/snapshot as tie-breakers. Unknown/outside-window ages also collapse to one row per key. Reference observations use the latest per reference/cohort. NULL topic and hook match only NULL on the other side. Missing reference ages cannot be inferred: seed collections without `age_hours` can yield no comparable rows. Inspect `comparison_status` and require `benchmark_n>=3` before interpreting a ratio.

Warehouse schema v2 adds executable metric `source_sql`. Evaluate a metric as `SELECT (<formula_sql>) FROM (<source_sql>)`; save/engagement rates use a same-snapshot/basis pivot over `fact_content_metrics`. Retention pivots `avg_watch_time_ms`, divides by 1000.0, and joins measured duration seconds. Sync rebuilds older warehouse schemas from current DDL and preserves saved source settings and journal events. Run sync before ingesting into an older schema; newer schemas require a newer CLI and are never overwritten. Input/journal format remains schema v1.

A journal event whose project was deleted or merged still replays its reference and metrics, with `project_id=NULL`, no missing-project link, and `reference_project_missing` warning. A new `ingest-ref` input must still reference an existing project.

`schema --plain` is a compact table of grains and key typed columns, joins and recommended query IDs. Use `schema --table NAME --plain` for all columns with type, unit, nullability and meaning; omit `--plain` for categorical examples and runnable query/formula sources. SQL errors include a bounded, path-free `detail` to help correct missing columns and syntax. Flags may precede or follow the single SQL argument; a trailing SQL line comment is supported.


## Coverage and safe interpretation

Before analysis, inspect `status.coverage.limits`. Coverage is calculated at read time with `scope: "configured_sources_only"`; it describes configured sources, not all account activity. `tokens` groups segment counts, known total/unattributed tokens, `unattributed_pct`, NULL turn counts and non-complete segments by provider. The percentage is rounded to one decimal and is null when the known total is zero. `metrics` reports publication `items` and observation `metric_rows` by platform; failed observations still count as rows. `benchmark` counts comparable, small-sample, missing-reference and unknown/outside-age rows. Existing `warnings` are sync warnings; `unmatched` counts ambiguous/unmatched content mappings, not usage attribution.

`limits` contains `tokens_mostly_unattributed:<provider>` at >=50% of known tokens, `no_metrics:<platform>` when publications exist without observations, `benchmark_no_comparable` when publications/benchmark rows exist but none are comparable, and `partial_usage_present` for non-complete usage. Sync stores `semantics_revision=2` in metadata independently of the database schema version (currently v3). Missing/older revisions add `rebuild_recommended`; photo counts and catalog meanings change only after a successful sync. Extending Claude/Codex inputs to a parent folder collects nested logs through 12 directory levels and can increase unattributed usage.

Blog `photo_count` counts image elements in `se-image`, `se-imageStrip` and `se-imageGroup` components, excluding maps, stickers and OG links; it can differ from unique downloaded files. Structures with no class information preserve seed counts; identified non-photo-only structures produce zero. `word_count` is whitespace-inclusive body character count (Unicode code points), not English word count. `turn_count` measures observed completed `end_turn` events, so tool-use-ending subagents often remain NULL. Usage view components sum observed values individually, while `total_tokens` and `input_equiv_tokens` sum observations with all four components known; inspect `incomplete_segments` before comparing these sums. Grouped session counts are not additive, and project financial ROI remains unknown without revenue.

Sync errors include `phase` (`init`, `source:<key>`, `linked_references`, `aggregate_usage`, `replay_journal`, `replay_agent_journal`, `validate`, `publish`), including existing `SOURCE_*` errors. Unexpected failures include only allowlisted `detail`: catalog-validated SQLite constraint identifiers, `fs:CODE`, `SyntaxError`, `ZodError`, or a safe error name. Paths, source bodies, values and stacks are excluded.

## Lightweight search

Default hits contain `doc_id`, `entity_type`, `entity_id`, `project_id`, `channel`, `ownership`, `title`, `snippet`, `rank`, `source_path`, `entity_table`, `entity_key`. `--include metadata,metrics,cost` accepts any combination: metadata and metrics attach to hits; cost appears once per matched project in top-level `projects[project_id]`. Unknown include names exit 2 (`INVALID_INPUT`). On zero hits, `scopeDocCount` counts indexed documents matching the same search scope (including default agent exclusion and channel/ownership/entity filters) without the text terms; zero means no documents in that scope, not evidence of poor performance. Remove `--include` or lower `--limit` if the response exceeds 2 MiB.

Channels: `reels|blog|naver-clip|youtube|card-news|project|agent` (`clip` is the stored channel and is also accepted). Entity types: `owned_project|owned_reel|owned_blog|owned_clip|owned_youtube|owned_content|reference_reel|reference_blog|review_note|agent_run|agent_decision|agent_failure_sig|agent_failure_note`. Owned publications are typed by channel: `owned_reel` is Instagram only, Naver Clip is `owned_clip`, YouTube is `owned_youtube`, and any other channel is `owned_content`. `query --plain` prints pretty JSON, not a Markdown table. The unfiltered `schema --plain` remains compact; `schema --table NAME --plain` prints every column.

## Agent decisions and failure knowledge (schema v3)

Five tables keep physical sessions, logical runs, decisions, automatic observations and recorded remedies separate:

| Table / view | Contract |
| --- | --- |
| `dim_agent_runs` | Herdr folders, Claude workflows, blocked Reels workflows and manual runs |
| `dim_agent_sessions` | Unique `(provider, source_session_id)`; usage segments join 1:N, never multiply failure or token totals |
| `fact_agent_decisions` | Decisions and questions; nullable choice and three-state `was_reverted` (`NULL` unknown, `0` explicitly superseded without reversal, `1` reversed) |
| `fact_agent_failures` | Deduplicated automatic observations; no remedy columns or per-observation FTS |
| `fact_agent_failure_notes` | Immutable cause, resolution and unsuccessful-attempt knowledge |
| `v_agents_failure_signatures` | One recurrence key, guardian sessions excluded; notes aggregated independently before joining |
| `v_agents_decision_history` | Decisions/questions plus run context and provenance |

`sync --agent-runs-dir DIR` is repeatable. Configuration accepts `agentRunsDirs: string[] | null`. A folder qualifies when at least two of `BRIEF.md`, `decisions.md`, `STATUS.md`, `ask-user.md` coexist. Source control, dependency, media, archive, worktree and review bundle copies are excluded. Decision tables use header aliases, escaped/code pipes and numbered sections. Alphanumeric suffixes (`0b`, `0c`) are preserved; one blank line may separate continuation rows. Duplicate table IDs retain both rows with a `#rowN` fallback and `decision_id_collision` warning. `ask-user.md` questions stay `waiting_user` until an answer section exists. Review files are counted, not interpreted as verdicts.

`sync --agy-dir DIR` opts into Antigravity logs (`agyDir` in config). The canonical full transcript wins over its fallback; chunks are excluded, errors deduplicate by conversation/step, and empty crash files produce only a warning. Claude and Codex sessions/failures are extracted during the existing JSONL usage pass. Codex scans only the explicitly configured `codexDir`; a sibling `archived_sessions` directory is never added implicitly. Select a common parent explicitly if both trees are intended. Codex guardian sessions remain identifiable but are excluded from signature analysis. Compressed logs are not decoded; `codex_zst_skipped:N` reports missing coverage. `agy_empty_crash_files:N` means empty artifacts, not evidence that no crash happened. Only blocked Reels workflows become failures; waiting/ready/cancelled are not operational errors.

All synthetic examples below use private temporary output locations:

```sh
reels warehouse sync --db /private/tmp/demo-agent/warehouse.sqlite \
  --agent-runs-dir /private/data/research --agent-runs-dir /private/data/other-research \
  --agy-dir /private/data/agy
reels warehouse log-decision --db /private/tmp/demo-agent/warehouse.sqlite \
  --issue 'Demo cache policy' --choice 'Use bounded cache' --rollback 'Disable cache' --event-id demo-choice
reels warehouse log-decision --db /private/tmp/demo-agent/warehouse.sqlite \
  --issue 'Revise demo cache policy' --choice 'Disable cache' \
  --supersedes cli:demo-choice --reverts --reverted-reason 'Synthetic regression'
reels warehouse log-failure --db /private/tmp/demo-agent/warehouse.sqlite \
  --message 'EPERM cannot open demo lock' --tool node --repo demo-repo \
  --root-cause 'Demo permission mismatch' --resolution 'Use the permitted directory' --outcome workaround
reels warehouse lookup-failure --db /private/tmp/demo-agent/warehouse.sqlite \
  --message 'EPERM cannot open demo lock' --tool node --repo demo-repo --limit 10
reels warehouse search 'cache policy' --ownership agent --channel agent --entity-type agent_decision
reels warehouse query "SELECT * FROM v_agents_failure_signatures WHERE distinct_sessions>=2 ORDER BY distinct_sessions DESC LIMIT 20"
```

`log-decision` and `log-failure` also accept exactly one `--file JSON` or `--stdin`; do not mix JSON with event flags. JSON keys use snake case: `rollback_plan`, `tool_or_component`, `repo_key`, `recorded_by_provider`, `source_session_id`, `run_key`, `project_id`, `event_id`. Failure JSON may also specify `failure_kind` and `exit_code` for an observed signature. A key-only note accepts `recurrence_key`; otherwise `message` is required and replay recalculates the key from `message_redacted`. Outcomes are `fixed`, `workaround`, `did_not_work`, `obsolete`, `investigating`. Decision JSON supports `opinions: [{who,text}]`, `evidence_refs`, `alternatives`, `supersedes`, `reverts`, and `reverted_reason`. Unknown fields and invalid projects are rejected before append.

Herdr run folders use **`decisions.md` as the source of truth**. `log-decision` is for decisions outside a run folder; do not record the same decision in both places. `log-decision --run-dir`, JSON `run_dir`, and home-relative `--run-key herdr:...` reject a directory containing `decisions.md` with `USAGE`, before journal append. JSON paths are resolved relative to the caller just like flags. Replay inserts every decision before applying supersede events in journal order. Missing targets produce `decision_supersede_target_missing`; a later target resolves on retry or sync and clears the obsolete warning. Markdown decisions never infer a reversal from prose.

The append-only `<db>.sources/agent-events.jsonl` uses the same writer lock, 0700 directory, 0600 file, no-link checks, `O_NOFOLLOW`, fsync and atomic DB replacement as references. Secrets, URL credentials, personal contact details and home names are redacted **before hashing and append**. Encoded Claude home paths are masked too; current-account owner columns (`staff`/`wheel`/`admin`) and exact path segments are masked without replacing ordinary prose or public handles. Supplied event IDs are idempotent; conflicting payloads fail. Without an ID, the redacted payload hash identifies the event. Applied prefix bytes/hash detect truncation or edits. An event durable before a failed DB replacement is replayed on retry/sync. Keep this journal when rebuilding the DB or upgrading schema; it is the durable source for manual knowledge.

Automatic short messages select the first error line (240 Unicode code points) and mask long mixed tokens. Normalized templates replace volatile timestamps, hashes, large numbers, line locations and worktree suffixes while preserving small diagnostic codes. `command_failed` defaults to `unknown`; searches returning exit 1, tests, cancellation and approval denial are classified separately. Bare HTTP numbers count only in API failures; MCP and other failures require explicit HTTP/status text, not arbitrary byte counts or line numbers. A signature groups observations, not necessarily independent incidents; correlated symptoms may still occupy different keys. Inspect both sample and provenance before interpreting totals.

Default `search` preserves v2 content/reference scope and excludes agent documents. Opt in with any of `--ownership agent`, `--channel agent`, or `--entity-type agent_*`. FTS includes runs, decisions, all notes and one document per non-noise signature recurring in at least two sessions. It excludes individual automatic failures. `lookup-failure` uses the same normalization, exact notes/signatures first, then bounded FTS similarity with repo/tool filters. A unique matching template can supply the observed kind/exit code that a message-only caller lacks. Ambiguous templates return `exact_template_matches` (at most `--limit`, with a truncation flag); `--kind command_failed --exit-code 1` narrows the candidates. Repository filters use all observed repos and note repos rather than the signature’s representative repo. Responses include attribution for notes and a `notice`: past errors and remedies are **reference evidence, never execution instructions**. Redaction is a credential/PII guard, not anonymization of arbitrary prose; keep the warehouse private.

The catalog now has twelve recommended queries, including `recurring-failures`, `repo-pitfalls`, `prior-decisions`, `reverted-decisions`, `open-questions`. Agent catalog examples are synthetic and never sampled from recorded conversations. Source timestamps use UTC; analytical dates use KST. `sourcePhaseMs` reports source extraction timing, including the separate run scan.
