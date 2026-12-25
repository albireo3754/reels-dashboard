import { useEffect, useState } from "react";
import { EpisodeTranscription } from "./EpisodeTranscription";
import { isYoutubeEpisode } from "../../../domain/transcription/episode-transcription";
import { ClipUploadControls } from "./ClipUploadControls";
import { EditsFinalShare } from "./EditsFinalShare";
import { canShareInstagramFromEdits } from "../../../domain/publishing/edits-final-share";
import type { DashboardBridge } from "../../../middleware/ipc/contract";
import type { LocalResource, Project } from "../../../domain/content/project";
import { ContentMediaCard, StageProgress } from "../../features/content-board";
import { ContentRouteMap } from "../../features/route-map";
import { ProjectAnalysis } from "../../features/media-analysis";
import { Icon } from "../../ui/elements";
import {
  publicationChannelLabels,
  publicationStatusLabels,
} from "../../../domain/content/publications";
import {
  publishReadinessLabels,
  type PublishReadiness,
} from "../../../domain/publishing/publish-readiness";
import type { ProjectProgress } from "../../../domain/content/project-progress";

/** Booked publish time in this computer's time zone, e.g. 11/20 15:56. */
const scheduledLabel = (iso: string) => {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

const dateBasisLabels: Record<NonNullable<Project["dateBasis"]>, string> = {
  capture: "촬영",
  publication: "게시",
  record: "기록",
};
const resourceRoleLabels: Record<LocalResource["role"], string> = {
  footage: "촬영본",
  final: "완성본",
  cover: "표지",
  draft: "시안",
  document: "문서",
  folder: "폴더",
};

/**
 * One content card on the dashboard board. The poster is the card's subject;
 * secondary actions (촬영 지도, 메타데이터 분석, 클립 업로드 묶음, 수정) stay in the DOM but only
 * show on hover or keyboard focus (.ui-hover-reveal; always shown on touch).
 */
export function ProjectCard({
  project,
  bridge,
  readOnly,
  busy,
  onEdit,
  onReveal,
  onTerminal,
  progress,
  onOpenRecall,
  onOpenManuscript,
}: {
  project: Project;
  /** The card's latest workflow run, derived from the unified store (never stored on the card). */
  progress?: ProjectProgress;
  bridge: DashboardBridge;
  readOnly: boolean;
  busy: boolean;
  onEdit: () => void;
  onReveal?: (path: string) => void;
  onTerminal?: () => void;
  /** Opens the card's run in the blog tab's recall workbench when it waits for the recall note (desktop). */
  onOpenManuscript?: () => void;
  onOpenRecall?: (runId: string) => void;
}) {
  const resources = project.resources ?? [];
  const publications = project.publications ?? [];
  const readiness = useInstagramReadiness(project, bridge);
  return (
    <article className="project-card ui-hover-host">
      <ContentMediaCard
        key={project.id + JSON.stringify(project.resources)}
        project={project}
        progress={progress}
        bridge={bridge}
      />
      <div className="project-body">
        <div className="project-title-row">
          <h3>{project.title}</h3>
          {!readOnly && (
            <button
              className="icon-button small ui-hover-reveal"
              aria-label={`${project.title} 수정`}
              title="수정"
              onClick={onEdit}
            >
              <Icon name="edit" />
            </button>
          )}
        </div>
        <p className="project-meta">
          {project.priority !== undefined && (
            <span className="priority-indicator" title="작업 순번 (1이 먼저)">
              순번 {project.priority}
            </span>
          )}
          <span>
            {project.dateBasis ? `${dateBasisLabels[project.dateBasis]} ` : ""}
            {project.date || "날짜 미정"}
          </span>
          {project.shared && <span className="share-indicator">모바일 공유</span>}
          {project.publicURL && !publications.length && (
            <a href={project.publicURL} target="_blank" rel="noreferrer">
              게시물 보기 ↗
            </a>
          )}
        </p>
        {publications.length > 0 && (
          <ul className="project-channels" aria-label="채널별 게시 상태">
            {publications.map((p) => {
              const ready =
                p.channel === "instagram" && p.status === "planned"
                  ? readiness
                  : undefined;
              const label = `${publicationChannelLabels[p.channel]}${p.channel === "youtube" && p.format === "shorts" ? " 쇼츠" : ""} · ${
                p.status === "published" && p.publishedAt
                  ? `${p.publishedAt} 게시`
                  : p.status === "scheduled" && p.scheduledAt
                    ? `${scheduledLabel(p.scheduledAt)} 공개 예약`
                    : ready
                    ? publishReadinessLabels[ready.state]
                    : publicationStatusLabels[p.status]
              }`;
              return (
                <li
                  key={p.channel}
                  data-status={p.status}
                  data-readiness={ready?.state}
                  title={ready?.message}
                >
                  {p.url ? (
                    <a href={p.url} target="_blank" rel="noreferrer">
                      {label}{p.channel === "blog" && p.status === "published" ? " · 공개 글 보기" : ""} ↗
                    </a>
                  ) : (
                    label
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {onOpenManuscript && (
          <button type="button" className="small" onClick={onOpenManuscript} disabled={busy}>블로그 원고 열기</button>
        )}
        <StageProgress project={project} progress={progress} onOpenRecall={onOpenRecall} />
        {!readOnly && bridge.editsFinalShare && canShareInstagramFromEdits(project) && (
          <EditsFinalShare project={project} bridge={bridge.editsFinalShare} disabled={busy} />
        )}
        <p className="project-next">
          {project.nextAction || "다음 할 일을 정해보세요."}
        </p>
        {!readOnly && bridge.episodeTranscription && isYoutubeEpisode(project) &&
          <EpisodeTranscription project={project} bridge={bridge.episodeTranscription} />}
        {onTerminal && (
          <button type="button" className="small" onClick={onTerminal} disabled={busy}>
            프로젝트 터미널
          </button>
        )}
        {!readOnly && resources.length > 0 && (
          <details className="local-resources">
            <summary>연결 자료 {resources.length}개</summary>
            {project.localNotes && <p>{project.localNotes}</p>}
            <ul>
              {resources.map((resource) => (
                <li key={`${resource.role}:${resource.path}`}>
                  <span>
                    {resourceRoleLabels[resource.role]} · {resource.label}
                  </span>
                  <button
                    className="small"
                    disabled={!onReveal || busy}
                    onClick={() => onReveal?.(resource.path)}
                  >
                    위치 열기
                  </button>
                  <small className="resource-path">{resource.path}</small>
                </li>
              ))}
            </ul>
          </details>
        )}
        <div className="project-actions ui-hover-reveal">
          <ContentRouteMap project={project} bridge={bridge} />
          <ProjectAnalysis project={project} bridge={bridge} />
          {!readOnly && <ClipUploadControls bridge={bridge} project={project} />}
        </div>
      </div>
    </article>
  );
}

const READINESS_POLL_MS = 20_000;

/**
 * Instagram readiness for a planned Instagram post that already has an iCloud
 * outbound folder. Re-checked when a new delivery lands, and polled while
 * iCloud is still uploading or reporting an error (often transient).
 */
function useInstagramReadiness(project: Project, bridge: DashboardBridge) {
  const [readiness, setReadiness] = useState<PublishReadiness>();
  const planned = project.publications?.some(
    (p) => p.channel === "instagram" && p.status === "planned",
  );
  const generation = project.outbound?.generation ?? 0;
  const icloud = bridge.icloud;
  useEffect(() => {
    if (!planned || !generation || !icloud?.readiness) {
      setReadiness(undefined);
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () =>
      icloud
        .readiness({ projectId: project.id, channel: "instagram" })
        .then((next) => {
          if (cancelled) return;
          setReadiness(next);
          if (next.state === "uploading" || next.state === "upload-failed")
            timer = setTimeout(check, READINESS_POLL_MS);
        })
        .catch(() => {
          // Keep the last known state and try again; a single failed read
          // (helper busy, files being replaced) must not freeze the chip.
          if (!cancelled) timer = setTimeout(check, READINESS_POLL_MS);
        });
    void check();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [planned, generation, icloud, project.id]);
  return readiness;
}
