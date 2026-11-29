'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, FileText, Film, Image as ImageIcon, X } from 'lucide-react';
import { isMediaErrorCode, mediaErrors, type MediaErrorCode } from '../lib/media-errors.mjs';

export function MediaPreviewDialog({ name, label, onClose, children }: {
  name: string;
  label: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const trigger = document.activeElement;
    closeButton.current?.focus();
    return () => {
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    };
  }, []);

  return (
    <div className="media-backdrop" role="dialog" aria-modal="true" aria-label={name}>
      <div className="media-top">
        <strong>{label}</strong>
        <button ref={closeButton} onClick={onClose} aria-label="미리보기 닫기"><X /></button>
      </div>
      <div className="media-body">{children}</div>
    </div>
  );
}

export function MediaPlaceholder({ kind, children }: {
  kind: 'image' | 'video' | 'file';
  children: ReactNode;
}) {
  const Icon = kind === 'image' ? ImageIcon : kind === 'video' ? Film : FileText;
  return <div className="media-placeholder"><Icon size={28} aria-hidden="true" />{children}</div>;
}

// Ask the relay why a file cannot be opened without starting one. A network failure leaves the
// cause unknown, and the dialog then shows its own generic sentence.
async function probeMedia(id: string): Promise<MediaErrorCode | null> {
  try {
    const response = await fetch(`/api/media/${id}/state`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(8_000),
    });
    if (response.ok) return null;
    const body = await response.json().catch(() => null) as { error?: unknown } | null;
    return typeof body?.error === 'string' && isMediaErrorCode(body.error) ? body.error : null;
  } catch {
    return null;
  }
}

export function OriginalMediaPreview({ id, label, mimeType, onClose }: {
  id: string;
  label: string;
  mimeType: string;
  onClose: () => void;
}) {
  const url = `/api/media/${id}`;
  const image = mimeType.startsWith('image/');
  const video = mimeType.startsWith('video/');
  const kind = image ? 'image' : video ? 'video' : 'file';
  const [attempt, setAttempt] = useState(0);
  const [screen, setScreen] = useState<'checking' | 'loading' | 'ready' | 'failed'>('checking');
  const [error, setError] = useState<MediaErrorCode | null>(null);

  useEffect(() => {
    if (!image && !video) return;
    const controller = new AbortController();
    setScreen('checking');
    setError(null);
    void probeMedia(id).then(code => {
      if (controller.signal.aborted) return;
      setError(code);
      setScreen(code ? 'failed' : 'loading');
    });
    return () => controller.abort();
  }, [attempt, id, image, video]);

  // A media element only says that it failed; the relay's state names the cause.
  const explain = () => {
    void probeMedia(id).then(code => {
      setError(code);
      setScreen('failed');
    });
  };
  const retry = () => setAttempt(value => value + 1);
  const message = error
    ? mediaErrors[error].message
    : image ? '이미지를 표시할 수 없어요. 원본 파일을 열어서 확인해주세요.'
    : '영상을 재생할 수 없어요. 원본 파일을 열어서 확인해주세요.';
  const canRetry = error ? mediaErrors[error].retry : true;

  return (
    <MediaPreviewDialog name="자료 미리보기" label={label} onClose={onClose}>
      <div className="media-viewport">
        {kind === 'file' ? (
          <MediaPlaceholder kind="file"><p>문서·자료 파일은 저장해서 확인할 수 있어요.</p></MediaPlaceholder>
        ) : screen === 'failed' ? (
          <MediaPlaceholder kind={kind}>
            <p role="alert">{message}</p>
            {canRetry && <button className="video-preview-retry" onClick={retry}>다시 시도</button>}
          </MediaPlaceholder>
        ) : image ? (
          <>
            {screen !== 'ready' && <MediaPlaceholder kind="image"><p role="status">사진을 불러오고 있어요.</p></MediaPlaceholder>}
            {(screen === 'loading' || screen === 'ready') &&
              <img key={attempt} src={url} alt={label} data-loading={screen !== 'ready' || undefined}
                onLoad={() => setScreen('ready')} onError={explain} />}
          </>
        ) : (
          <>
            {screen !== 'ready' && <MediaPlaceholder kind="video"><p className="video-preview-status" role="status">영상을 불러오고 있어요.</p></MediaPlaceholder>}
            {(screen === 'loading' || screen === 'ready') &&
              <video key={attempt} src={url} aria-label={label} controls playsInline preload="metadata"
                onLoadedData={() => setScreen('ready')}
                onLoadedMetadata={event => { if (!event.currentTarget.videoWidth) explain(); }}
                onError={explain} />}
          </>
        )}
      </div>
      {kind !== 'file' && screen === 'ready' &&
        <p className="video-preview-status" role="status">{image ? '원본 사진을 보고 있어요.' : '원본 영상을 보고 있어요.'}</p>}
      <a href={url} target="_blank" rel="noreferrer">원본 파일 열기 <ArrowUpRight size={15} /></a>
    </MediaPreviewDialog>
  );
}
