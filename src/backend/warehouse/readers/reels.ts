import { insert } from "../sqlite";
import { sourceSnapshot } from "./snapshot";
import { outputId, channelOf, referenceIdentity } from "../identity";
import { fail, iso, type DB, type Row } from "../types";
export type ProjectContext = {
  projects: Row[];
  runs: Row[];
  resources: { projectId: string; path: string }[];
  references: Row[];
};
export function readReels(file: string, target: DB) {
  const snapshot = sourceSnapshot(file, [
    "projects",
    "outputs",
    "workflow_runs",
    "blog_references",
  ]);
  {
    // v3 only adds workflow_runs.definition_id, which the warehouse does not read.
    if (snapshot.version !== 2 && snapshot.version !== 3)
      fail("SOURCE_VERSION", "Unsupported reels source schema.", "mismatch");
    const {
      projects,
      outputs,
      workflow_runs: runs,
      blog_references: references,
    } = snapshot.tables;
    const resources: ProjectContext["resources"] = [];
    for (const p of projects) {
      let data: Row;
      try {
        data = JSON.parse(p.data);
      } catch {
        return fail("SOURCE_PARSE", "Project JSON is invalid.");
      }
      for (const r of data.resources ?? [])
        if (typeof r.path === "string")
          resources.push({ projectId: p.id, path: r.path });
      insert(target, "dim_projects", {
        project_id: p.id,
        title: p.title,
        kind: p.kind,
        stage: p.stage,
        project_date: p.date,
        workspace_path: null,
        source_updated_at: iso(data.updatedAt),
        source_file: file,
      });
    }
    for (const o of outputs) {
      const pub = o.publication ? JSON.parse(o.publication) : {};
      insert(target, "dim_outputs", {
        output_id: outputId(o.project_id, o.channel),
        project_id: o.project_id,
        source_channel: o.channel,
        channel: channelOf(o.channel),
        status: o.status,
        registered: o.registered,
        published_at: iso(pub.publishedAt),
        source_url: pub.url ? referenceIdentity(pub.url).url : null,
        created_at: iso(o.created_at),
      });
    }
    for (const r of runs)
      insert(target, "fact_workflow_runs", {
        run_id: r.id,
        project_id: r.project_id,
        output_id:
          r.project_id && r.channel ? outputId(r.project_id, r.channel) : null,
        channel: r.channel ? channelOf(r.channel) : null,
        title: r.title,
        definition: r.definition,
        origin: r.origin,
        status: r.status,
        stage: r.stage,
        step_id: r.step_id,
        step_title: r.step_title,
        waiting_on: r.waiting_on,
        blocked_reason: r.blocked_reason,
        workspace_path: r.workspace,
        started_at: iso(r.created_at),
        updated_at: iso(r.updated_at),
        ended_at: null,
      });
    return { projects, runs, resources, references, snapshot };
  }
}
