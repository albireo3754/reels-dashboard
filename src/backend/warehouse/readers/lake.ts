import { rows, insert } from "../sqlite";
import { sourceSnapshot } from "./snapshot";
import {
  channelOf,
  contentKey,
  ownedEntityType,
  referenceIdentity,
} from "../identity";
import { iso, fail, type DB, type Row } from "../types";
import { applyReference, document, parseReference } from "./references";
export function readLake(file: string, target: DB) {
  const snapshot = sourceSnapshot(file, [
    "media_dim",
    "content_channel_map",
    "metric_observations",
    "account_daily",
  ]);
  let count = 0;
  {
    if (snapshot.version > 2)
      fail("SOURCE_VERSION", "Unsupported lake source schema.", "mismatch");
    const {
      media_dim: media,
      content_channel_map: map,
      metric_observations: observations,
    } = snapshot.tables;
    const outputs = rows(target, "dim_outputs");
    const lookup = new Map<string, { key: string; reference: boolean }>();
    const merged = new Map<string, Row>();
    for (const m of map)
      merged.set(contentKey(m.platform, m.native_id), {
        ...m,
        ownership: "owned",
        permalink: m.url,
      });
    for (const m of media)
      merged.set(contentKey(m.platform, m.native_id), {
        ...merged.get(contentKey(m.platform, m.native_id)),
        ...m,
      });
    for (const [key, m] of merged) {
      const channel = channelOf(m.platform),
        url = m.permalink
          ? referenceIdentity(m.permalink, m.platform).url
          : null;
      if (m.ownership === "reference") {
        if (!url)
          fail("SOURCE_PARSE", "Reference media requires a public source URL.");
        const times = observations
          .filter(
            (o) => o.platform === m.platform && o.subject_id === m.native_id,
          )
          .map((o) => iso(o.observed_at_utc)!)
          .sort();
        const collected = times.at(-1);
        if (!collected) continue;
        const refId = applyReference(
          target,
          parseReference({
            schema_version: 1,
            reference: {
              channel,
              platform: m.platform,
              source_url: url,
              collected_at: collected,
              title: m.title,
              topic: m.topic,
              hook_family: m.hook_family,
              duration_sec: m.duration_sec,
              published_at: iso(m.published_at_utc),
            },
          }),
          file,
        );
        lookup.set(key, { key: refId, reference: true });
        continue;
      }
      if (m.ownership !== "owned")
        fail("SOURCE_PARSE", "Unsupported lake ownership.");
      const matches = outputs.filter(
        (o) =>
          o.source_url &&
          url &&
          referenceIdentity(o.source_url, m.platform).url === url,
      );
      const out = matches.length === 1 ? matches[0] : null;
      insert(target, "dim_content_items", {
        content_key: key,
        platform: m.platform,
        native_id: m.native_id,
        account_id: m.account_id,
        project_id: out?.project_id,
        output_id: out?.output_id,
        channel,
        title: m.title,
        topic: m.topic,
        hook_family: m.hook_family,
        source_url: url,
        published_at: iso(m.published_at_utc),
        source_content_id: m.content_id,
        mapping_status:
          matches.length > 1 ? "ambiguous" : out ? "exact" : "unmatched",
      });
      const features: Row = { content_key: key, source_file: file };
      for (const k of [
        "duration_sec",
        "cuts",
        "avg_shot_sec",
        "first_cut_sec",
        "cuts_first3s",
        "cuts_per10s",
        "longest_shot_sec",
        "motion_all",
        "motion_first3s",
        "opening_text",
        "closing_text",
        "has_end_cta",
      ])
        features[k] = m[k];
      insert(target, "dim_video_features", features);
      document(target, {
        doc_id: `content:${key}`,
        entity_type: ownedEntityType(channel),
        entity_id: key,
        project_id: out?.project_id,
        channel,
        ownership: "owned",
        title: m.title ?? "",
        body: [m.caption_full, m.opening_text, m.closing_text]
          .filter(Boolean)
          .join("\n"),
        tags: [m.topic, m.hook_family].filter(Boolean).join(" "),
        source_path: file,
        updated_at: iso(m.published_at_utc) ?? new Date(0).toISOString(),
      });
      lookup.set(key, { key, reference: false });
      count++;
    }
    for (const m of observations) {
      if (m.scope === "account") continue;
      const entity = lookup.get(contentKey(m.platform, m.subject_id));
      if (!entity)
        fail("SOURCE_PARSE", "Content observation has no media identity.");
      const row: Row = {};
      for (const k of [
        "metric",
        "native_metric",
        "unit",
        "basis",
        "value",
        "status",
        "snapshot_id",
        "age_hours",
        "collection_method",
      ])
        row[k] = m[k];
      Object.assign(row, {
        observed_at: iso(m.observed_at_utc),
        source_file: file,
      });
      if (entity.reference) row.ref_id = entity.key;
      else
        Object.assign(row, {
          content_key: entity.key,
          source_day: m.source_day,
          source_tz: m.source_tz,
        });
      insert(
        target,
        entity.reference ? "fact_reference_metrics" : "fact_content_metrics",
        row,
        "INSERT OR IGNORE",
      );
    }
    for (const a of snapshot.tables.account_daily) {
      const row: Row = {
        source_file: file,
        observed_at: iso(a.observed_at_utc),
      };
      for (const k of [
        "platform",
        "account_id",
        "date_kst",
        "source_tz",
        "window_start_utc",
        "window_end_utc",
        "is_partial_day",
        "profile_views",
        "profile_views_status",
        "follows",
        "unfollows",
        "net_follows",
        "follows_status",
      ])
        row[k] = a[k];
      insert(target, "fact_account_daily", row);
    }
    return { count, hash: snapshot.contentHash, snapshot };
  }
}
