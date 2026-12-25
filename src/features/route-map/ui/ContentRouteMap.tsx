import { errorMessage } from "../../../shared/lib/errors";
import { useEffect, useRef, useState } from "react";
import type { DashboardBridge } from "../../../middleware/ipc/contract";
import type { Project } from "../../../domain/content/project";
import { ROUTE_MAP_FILENAME, type LocalRouteMap } from "../../../domain/photos/route-map";
import { Button, Dialog, Notice, StatusText } from "../../../shared/ui/primitives";
import { playbackCopyStatus, useContentPlayback } from "../../../shared/ui/useContentPlayback";
import { RouteMapView } from "./RouteMapView";

export function ContentRouteMap({ project, bridge }: { project: Project; bridge: DashboardBridge }) {
  const [opened, setOpened] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  if (!bridge.routeMap || !project.resources?.some(r => r.role === "document" && r.path.split(/[\\/]/).at(-1) === ROUTE_MAP_FILENAME)) return null;
  return <><button className="route-map-open" ref={opener} onClick={() => setOpened(true)}>촬영 지도 · 동선 보기</button>{opened && <RouteDialog project={project} bridge={bridge} close={() => { setOpened(false); requestAnimationFrame(() => opener.current?.focus()); }} />}</>;
}
function RouteDialog({ project, bridge, close }: { project: Project; bridge: DashboardBridge; close: () => void }) {
  const [loaded, setLoaded] = useState<LocalRouteMap | null>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const old = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = old; };
  }, []);
  useEffect(() => {
    let live = true;
    const load = () => bridge.routeMap!.load(project.id).then(value => { if (live) { setLoaded(value); setError(""); } }).catch(e => { if (live) setError(errorMessage(e, "지도를 불러오지 못했어요.")); });
    void load(); const timer = setInterval(() => void load(), 30000);
    return () => { live = false; clearInterval(timer); };
  }, [bridge, project.id, retry]);
  return <Dialog open onClose={close} className="route-map-dialog" aria-label={`${project.title} 촬영 지도`} title={`${project.title} · 촬영 지도`} closeLabel="촬영 지도 닫기">
    {error && <Notice tone="danger"><span>{error}</span> <Button size="small" onClick={() => setRetry(v => v + 1)}>다시 불러오기</Button></Notice>}
    {loaded === undefined && !error && <StatusText live busy>촬영 지도를 불러오고 있어요.</StatusText>}
    {loaded === null && <p className="route-map-small">연결한 촬영 지도 문서가 없어요.</p>}
    {loaded && <RouteMapView data={loaded.data} renderMedia={asset => <RouteMedia key={`${asset.name}:${loaded.mediaByName[asset.name] ?? ""}`} projectId={project.id} file={loaded.mediaByName[asset.name]} name={asset.name} bridge={bridge} />} />}
  </Dialog>;
}
function RouteMedia({ bridge, projectId, file, name }: { bridge: DashboardBridge; projectId: string; file?: string; name: string }) {
  const [requested, setRequested] = useState(false);
  const { media, error, preparingCopy, playbackFailed } = useContentPlayback(bridge.contentMedia, projectId, file, requested);
  if (!file) return <p className="route-map-small">이 촬영분의 원본은 아직 연결되지 않았어요. Photos에서 촬영일과 파일명으로 확인할 수 있어요.</p>;
  return <div className="route-map-media">
    {!requested && <Button variant="secondary" onClick={() => setRequested(true)}>선택한 촬영분 열기</Button>}
    {requested && !media && !error && <StatusText live busy>{preparingCopy ? playbackCopyStatus : "원본을 열고 있어요."}</StatusText>}
    {error && <Notice tone="danger">{error}</Notice>}
    {media && !error && (media.kind === "video" ? <video key={media.url} controls preload="metadata" src={media.url} aria-label={`${name} 재생`} onError={() => playbackFailed("영상을 재생하지 못했어요.")} onLoadedMetadata={(e) => { if (!e.currentTarget.videoWidth) playbackFailed("영상을 재생하지 못했어요."); }} /> : <img src={media.url} alt={name} onError={() => playbackFailed("사진을 열지 못했어요.")} />)}
  </div>;
}
