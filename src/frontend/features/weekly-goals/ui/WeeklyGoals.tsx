import { WeeklyChannelCard, GoalMeter } from "../../../../../packages/briefing/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Project } from "../../../../domain/content/project";
import type { Planning, PlanningBridge } from "../../../../domain/planning/planning";
import { addDays, weekStart, weekStartsOnOf, weekdayLabels } from "../../../../domain/planning/planning";
import { finishedBlogRuns, goalChannels, goalChannelLabels, goalPhaseLabels, weeklyGoalsView, type ChannelQueue, type ChannelWeek, type GoalChannel, type GoalPhase, type WeeklyTargets } from "../../../../domain/planning/weekly-goals";
import { errorMessage } from "../../../../shared/lib/errors";
import { workflowCall } from "../../../../middleware/ipc/workflow-client";
import { Badge, Button, Notice, Section, SectionHeader } from "../../../ui/primitives";
import { Popover } from "../../../ui/Popover";
import "./weekly-goals.css";

const at = (day: string) => new Date(`${day}T12:00:00Z`);
const monthDay = (day: string) => at(day).toLocaleDateString("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric" });
const weekday = (day: string) => `(${at(day).toLocaleDateString("ko-KR", { timeZone: "Asia/Seoul", weekday: "short" })})`;
const dayLabel = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", weekday: "short" });
/** What each phase still needs, for the title tooltip. */
const phaseHint: Record<GoalPhase, string> = {
  draft: "채널에 임시저장됨 · 예약·발행만 남음",
  final: "검토 끝난 완성본 · 채널에 올리기 전 (블로그는 blog run 완료)",
  review: "검토 대기 · 검토를 마치면 예약 제안에 올라와요",
  production: "아직 제작 중",
  reuse: "인스타 릴스를 클립으로 재업",
};
/** Work still to do on our side is the warning; reviewed work waiting for the channel is the primary tone. */
const phaseTone: Record<GoalPhase, "primary" | "neutral" | "warning"> = { draft: "primary", final: "neutral", review: "warning", production: "warning", reuse: "neutral" };
const PhaseBadge = ({ phase }: { phase: GoalPhase }) => <Badge tone={phaseTone[phase]} data-phase={phase}>{goalPhaseLabels[phase]}</Badge>;

/**
 * This week's goal per channel, what to fill it with, and the two-week posting queue ("게시 대기열") for every
 * channel, the blog included.
 * Read-only on channels: it suggests what to book; booking itself happens on the channel and is then
 * recorded on the project. Without a planning bridge (shared view) it renders nothing.
 */
export function WeeklyGoals({ api, projects, revision, onOpenProject, onPlanningSaved }: { api?: PlanningBridge; projects: Project[]; revision: string; onOpenProject?: (projectId: string, channel: GoalChannel) => void; onPlanningSaved?: () => void }) {
  const [planning, setPlanning] = useState<Planning | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  const [finishedBlogs, setFinishedBlogs] = useState<ReadonlySet<string>>(() => new Set());
  const load = useCallback(async () => {
    if (!api) return;
    // A finished blog run makes its post bookable; without the workflow host the queue keeps the last answer.
    // With the unified store the app answers from its run records; otherwise ask the workflow server.
    void (window.reels?.projects?.progress?.() ?? Promise.resolve(null)).catch(() => null).then(snapshot =>
      snapshot ? setFinishedBlogs(new Set(snapshot.finishedBlogs))
        : workflowCall("list").then(list => setFinishedBlogs(finishedBlogRuns(list)), () => {}));
    try { setPlanning(await api.get()); setError(""); } catch (e) { setError(errorMessage(e)); }
  }, [api]);
  useEffect(() => { void load(); }, [load, revision]);
  useEffect(() => {
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, [load]);
  const view = useMemo(() => (planning ? weeklyGoalsView(planning, projects, new Date(), { finishedBlogs }) : null), [planning, projects, finishedBlogs]);
  if (!api || (!view && !error)) return null;
  const week = view?.thisWeek;
  return (
    <Section className="weekly-goals" aria-label="이번 주 목표" data-testid="weekly-goals">
      <SectionHeader
        level={3}
        title="이번 주 목표"
        description={week ? `${dayLabel(week.from)} – ${dayLabel(addDays(week.to, -1))} · ${week.totals.target}개 중 ${week.totals.done}개 · 남은 ${week.totals.remaining}개` : undefined}
        actions={view && <Button variant="quiet" size="small" onClick={() => setEditing(v => !v)} aria-expanded={editing}>{editing ? "닫기" : "목표 수정"}</Button>}
      />
      {error && <Notice tone="warning">주간 목표를 읽지 못했어요 · {error}</Notice>}
      {view && planning && editing && <TargetEditor api={api} planning={planning} targets={view.targets} onSaved={next => { setPlanning(next); setEditing(false); onPlanningSaved?.(); }} />}
      {week && <div className="weekly-goal-grid">{week.channels.map(c => <ChannelTile key={c.channel} week={c} onOpenProject={onOpenProject && (id => onOpenProject(id, c.channel))} />)}</div>}
      {view && <BookingQueue channels={view.queue.channels} until={view.queue.until} onOpenProject={onOpenProject} />}
    </Section>
  );
}

function ProjectName({ id, title, hint, onOpenProject }: { id: string; title: string; hint?: string; onOpenProject?: (projectId: string) => void }) {
  const tip = hint ? `${title} · ${hint}` : title;
  return onOpenProject
    ? <button type="button" className="quiet weekly-goals-open" title={tip} onClick={() => onOpenProject(id)}>{title}</button>
    : <span title={tip}>{title}</span>;
}

function ChannelTile({ week, onOpenProject }: { week: ChannelWeek; onOpenProject?: (projectId: string) => void }) {
  const count = week.published + week.scheduled;
  const fill = week.candidates.slice(0, Math.max(week.remaining, 0));
  return (
    <WeeklyChannelCard goal={week} period="이번 주" meterLabel={`${week.label} ${count}/${week.target}`}>
      {week.posts.length > 0 && (
        <ol className="weekly-goal-posts" aria-label={`${week.label} 이번 주 게시·예약`}>{week.posts.map(post => (
          <li key={post.key} data-status={post.status}>
            <time dateTime={post.day}>{monthDay(post.day)}<span className="weekday"> {weekday(post.day)}</span></time>
            <ProjectName id={post.projectId} title={post.title} hint={post.status === "published" ? "게시 완료" : "공개 예약"} onOpenProject={onOpenProject} />
            <Badge tone={post.status === "published" ? "primary" : "neutral"}>{post.status === "published" ? "게시" : "예약"}</Badge>
          </li>))}</ol>
      )}
      {week.remaining > 0 && (
        fill.length
          ? <ol className="weekly-goal-fill" aria-label={`${week.label} 채울 것`}>{fill.map(c => (
            <li key={c.projectId}>
              <ProjectName id={c.projectId} title={c.title} hint={phaseHint[c.phase]} onOpenProject={onOpenProject} />
              <PhaseBadge phase={c.phase} />
            </li>))}</ol>
          : <p className="weekly-goal-empty">채울 후보 없음 · 새 소재가 필요해요</p>
      )}
    </WeeklyChannelCard>
  );
}

const shownRows = 4;
function QueueRow({ q, onOpenProject }: { q: ChannelQueue; onOpenProject?: (projectId: string) => void }) {
  const [all, setAll] = useState(false);
  const ahead = q.booked.length + q.beyond.length;
  const rows = [...q.booked.map(b => ({ ...b, kind: "booked" as const })), ...q.slots.map(s => ({ ...s, kind: "slot" as const }))]
    .sort((a, b) => a.day.localeCompare(b.day));
  const visible = all ? rows : rows.slice(0, shownRows);
  const left = q.open - q.slots.length;
  return (
    <article className="booking-row" aria-label={`${q.label} 예약`} data-full={q.full ? "" : undefined}>
      <header>
        <h5>{q.label}</h5>
        <span className="booking-count">앞으로 예약 {ahead} / {q.cap}</span>
        <span className="booking-state">{q.cap === 0 ? "목표 없음" : q.full ? "2주치 예약 완료" : `${q.open}개 더 예약 가능`}</span>
      </header>
      <GoalMeter published={0} scheduled={ahead} target={q.cap} label={`${q.label} 앞으로 예약 ${ahead}/${q.cap}`} />
      {q.beyond.length > 0 && <Notice tone="warning">2주 넘게 앞선 예약 {q.beyond.length}개 · {q.beyond.map(b => `${dayLabel(b.day)} ${b.title}`).join(", ")}</Notice>}
      {rows.length > 0 && <ul className="booking-list">
        {visible.map(row => <li key={`${row.kind}:${row.projectId}`} className={row.kind}><time>{dayLabel(row.day)}</time><ProjectName id={row.projectId} title={row.title} hint={row.kind === "slot" ? phaseHint[row.phase] : undefined} onOpenProject={onOpenProject} />{row.kind === "booked" ? <Badge>예약됨</Badge> : <><span className="booking-phase" data-phase={row.phase}>{goalPhaseLabels[row.phase]}</span><Badge tone="primary">예약 제안</Badge></>}</li>)}
      </ul>}
      {rows.length > shownRows && <Button size="small" className="booking-more" onClick={() => setAll(v => !v)} aria-expanded={all}>{all ? "접기" : `${rows.length - shownRows}개 더 보기`}</Button>}
      {!q.full && q.cap > 0 && left > 0 && (
        <p className="weekly-goal-empty">{q.slots.length < q.ready.length
          ? `나머지 ${left}칸은 2주 안에 남는 날이 없어요`
          : `나머지 ${left}칸은 ${q.channel === "blog" ? "새 글의 blog run이 끝나면" : "새 완성본이 생기면"} 채워져요`}</p>
      )}
      {q.cap > 0 && q.production.length > 0 && (
        <p className="booking-review" aria-label={`${q.label} 제작 중`}>
          <Badge tone="warning">제작 중 {q.production.length}</Badge>
          <span className="booking-review-names">{q.production.map((c, i) => <span key={c.projectId}>{i > 0 && " · "}<ProjectName id={c.projectId} title={c.title} hint={c.nextAction || phaseHint.production} onOpenProject={onOpenProject} /></span>)}</span>
        </p>
      )}
      {q.cap > 0 && q.inReview.length > 0 && (
        <p className="booking-review" aria-label={`${q.label} 검토 대기`}>
          <Badge tone="warning">검토 대기 {q.inReview.length}</Badge>
          <span className="booking-review-names">{q.inReview.map((c, i) => <span key={c.projectId}>{i > 0 && " · "}<ProjectName id={c.projectId} title={c.title} hint={phaseHint.review} onOpenProject={onOpenProject} /></span>)}</span>
        </p>
      )}
    </article>
  );
}

function BookingQueue({ channels, until, onOpenProject }: { channels: ChannelQueue[]; until: string; onOpenProject?: (projectId: string, channel: GoalChannel) => void }) {
  return (
    <section className="booking-queue" aria-label="게시 대기열">
      <h4>게시 대기열 <span>오늘부터 2주 · {dayLabel(addDays(until, -1))}까지 · 검토 끝난 것만</span>
        <Popover label="게시 대기열 안내">
          <p className="booking-help">블로그 글과 영상을 채널마다 주간 목표의 2배(2주치)까지만 예약해 둬요. 검토가 끝난 것(채널 임시저장·완성본·재업 후보)만 작업 순서대로 빈 날에 제안하고, 14일 뒤로는 제안하지 않아요. 블로그는 blog run을 마친 글(visual_review 통과)과 임시저장한 글을 제안해요. 아직 만드는 글은 ‘제작 중’ 줄에 제목으로 보여요. 검토 대기는 따로 모아 두고 검토를 마치면 제안에 올라와요. 앱은 채널에 직접 예약·게시하지 않아요. 블로그는 발행 예약, 영상은 공개 예약을 한 뒤 프로젝트 게시 상태를 ‘공개 예약’으로 기록하면 ‘예약됨’으로 바뀌어요. 위 타일의 ‘이번 주 예약’은 이번 주 안의 예약(지난 시각 포함), 여기 숫자는 지금 이후 예약이에요.</p>
        </Popover>
      </h4>
      <div className="booking-rows">{channels.map(q => <QueueRow key={q.channel} q={q} onOpenProject={onOpenProject && (id => onOpenProject(id, q.channel))} />)}</div>
    </section>
  );
}

function TargetEditor({ api, planning, targets, onSaved }: { api: PlanningBridge; planning: Planning; targets: WeeklyTargets; onSaved: (next: Planning) => void }) {
  const [draft, setDraft] = useState<WeeklyTargets>(targets);
  const [startsOn, setStartsOn] = useState(weekStartsOnOf(planning));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const save = async () => {
    setBusy(true); setError("");
    try { onSaved(await api.update({ expectedUpdatedAt: planning.updatedAt, weeklyTargets: draft, weekStartsOn: startsOn })); }
    catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  };
  return (
    <form className="weekly-target-editor" aria-label="주간 목표 수정" onSubmit={e => { e.preventDefault(); void save(); }}>
      {goalChannels.map(channel => (
        <label key={channel}>
          <span>{goalChannelLabels[channel]}</span>
          <input type="number" min={0} max={14} value={draft[channel]} onChange={e => setDraft(d => ({ ...d, [channel]: Math.max(0, Math.min(14, Math.trunc(Number(e.target.value) || 0))) }))} />
          <small>2주 예약 {draft[channel] * 2}개까지</small>
        </label>
      ))}
      <label>
        <span>주 시작</span>
        <select aria-label="주 시작 요일" value={startsOn} onChange={e => setStartsOn(Number(e.target.value))}>
          {weekdayLabels.map((label, day) => <option key={label} value={day}>{label}요일</option>)}
        </select>
        <small>이번 주 {weekStart(new Date(), startsOn)}부터 7일</small>
      </label>
      <Button type="submit" size="small" disabled={busy}>{busy ? "저장 중…" : "저장"}</Button>
      {error && <Notice tone="warning">{error}</Notice>}
    </form>
  );
}
