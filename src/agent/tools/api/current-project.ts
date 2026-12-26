import type { AgentPorts } from "./ports";

/** The saved project a write is based on. Refuses unsaved UI edits and a revision that is no longer the newest. */
export async function currentProject(
  { editor, session }: AgentPorts,
  { projectId, expectedUpdatedAt }: { projectId: string; expectedUpdatedAt: string },
) {
  session.assertWritable(projectId);
  const project = await editor.load(projectId);
  if (project.updatedAt !== expectedUpdatedAt)
    throw new Error("STALE_PROJECT: 프로젝트를 다시 조회해주세요.");
  return project;
}
