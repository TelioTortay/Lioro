// Vidéo liée au morceau : en vignette sous la liste des morceaux, ou agrandie sous la timeline (clic sur l'image).
// Elle est muette (le son vient du moteur audio) et suit la position de lecture (voir shared/videosync : seek
// anticipé, puis rattrapage en douceur). Avant le début de la vidéo (décalage, pré-roll) ou après sa fin : écran noir.
// Agrandie, elle montre ses outils de calage (waveform du son de la vidéo sur la timeline, calage automatique,
// décalage à l'image près).

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { T } from '../../shared/i18n';
import { tr } from '../../shared/i18n/messages';
import { fromPerf } from '../../shared/clock';
import { realFps } from '../../shared/timecode';
import { VideoSync } from '../../shared/videosync';
import { isPlaying, nowMs, playPosition, positionAt, useFrame } from '../clock';
import { api, autoAlignVideo, currentTrack, setState, toggleVideoWave, updateTrack, useStore } from '../store';

export const VIDEO_RE = /\.(mp4|mov|m4v|webm|mkv)$/i;

type FrameCb = (now: number, meta: { mediaTime: number; expectedDisplayTime: number }) => void;
type RvfcVideo = HTMLVideoElement & { requestVideoFrameCallback?(cb: FrameCb): number; cancelVideoFrameCallback?(id: number): void };

export function VideoView({ big }: { big?: boolean }) {
  const track = useStore((s) => currentTrack(s));
  const ref = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [outside, setOutside] = useState(false);
  const src = track?.video ? api.fileUrl(track.video) : '';
  // une seule instance : la durée des seeks apprise sert aussi aux vidéos des autres morceaux
  const sync = useMemo(() => new VideoSync(), []);

  useEffect(() => {
    setError(null);
    sync.reset();
  }, [src]);

  // écart mesuré sur chaque image affichée : position de l'image comparée à celle de l'audio au même instant
  useEffect(() => {
    const v = ref.current as RvfcVideo | null;
    if (!v?.requestVideoFrameCallback) return;
    let id = 0;
    const cb: FrameCb = (_now, meta) => {
      const t = currentTrack();
      if (t && isPlaying()) {
        const at = fromPerf(meta.expectedDisplayTime);
        sync.onFrame(meta.mediaTime, positionAt(at) - t.videoOffset, nowMs() / 1000);
      }
      id = v.requestVideoFrameCallback!(cb);
    };
    id = v.requestVideoFrameCallback(cb);
    return () => v.cancelVideoFrameCallback?.(id);
  }, [src, sync]);

  useFrame(() => {
    const v = ref.current;
    const t = currentTrack();
    if (!v || !t || error || v.readyState < 1) return;
    const target = playPosition() - t.videoOffset;
    const dur = v.duration || 0;
    const out = target < 0 || (dur > 0 && target >= dur);
    if (out !== outside) setOutside(out);
    sync.update(v, target, isPlaying(), nowMs() / 1000, 1 / realFps(t.fps));
  });

  if (!track?.video) return null;
  const name = track.video.split(/[\\/]/).pop();

  return (
    <div
      class={`video ${big ? 'big' : 'thumb'}`}
      title={big ? T.video.shrink : T.video.enlarge}
      onClick={() => setState({ videoBig: !big })}
      onDragOver={(e) => e.preventDefault()} onDrop={(e) => dropVideo(e, track.id)}
    >
      <video
        ref={ref}
        key={src}
        src={src}
        muted
        playsInline
        preload="auto"
        class={outside ? 'hidden' : ''}
        onError={() => setError(ref.current?.error?.message || T.video.unsupported)}
      />
      {error && (
        <div class="video-msg">
          <b>{T.video.failed}</b>
          <span class="video-why">
            {T.video.why(name ?? '', error)}
          </span>
          <span class="video-why muted">{T.video.formats}</span>
        </div>
      )}
      {big && <AlignTools />}
    </div>
  );
}

/** Outils de calage de la vidéo : son de la vidéo sur la timeline, calage automatique, décalage. */
function AlignTools() {
  const track = useStore((s) => currentTrack(s));
  const wave = useStore((s) => s.videoWave);
  const va = useStore((s) => (track?.video ? s.videoAudio[track.video] : undefined));
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  if (!track?.video) return null;
  const fps = realFps(track.fps);
  const frames = Math.round(track.videoOffset * fps);
  const nudge = (d: number) => updateTrack(track.id, (t) => ({ ...t, videoOffset: (Math.round(t.videoOffset * fps) + d) / fps }), `voff:${track.id}`);
  const decoding = va?.state === 'decoding';

  // poignée : glisser horizontalement change le décalage, accéléré selon la vitesse du geste
  // (lentement : une image par pixel ; vite : des centaines d'images d'un coup)
  const startDrag = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      /* pointeur déjà relâché */
    }
    setDragging(true);
    let lastX = e.clientX;
    let acc = Math.round(track.videoOffset * fps);
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - lastX;
      lastX = ev.clientX;
      if (!dx) return;
      const gain = ev.shiftKey ? 1 : 1 + Math.pow(Math.abs(dx) / 6, 2);
      acc += dx * gain;
      const f = Math.round(acc);
      updateTrack(track.id, (t) => (Math.round(t.videoOffset * fps) === f ? t : { ...t, videoOffset: f / fps }), `voff:${track.id}`);
    };
    const up = () => {
      setDragging(false);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };
  return (
    <div class="video-tools" onClick={(e) => e.stopPropagation()}>
      <button
        class={wave ? 'on' : ''}
        title={va?.state === 'error' ? T.video.soundError(tr(va.message)) : T.video.soundHint}
        onClick={() => toggleVideoWave()}
      >
        {wave && decoding ? T.video.readingSound : T.video.sound}
      </button>
      <button
        disabled={busy}
        title={T.video.alignHint}
        onClick={async () => {
          setBusy(true);
          try {
            await autoAlignVideo(track.id);
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? T.video.analysing : T.video.autoAlign}
      </button>
      <span class="vt-offset">
        <button title={T.video.earlier} onClick={() => nudge(-1)}>
          −
        </button>
        <span
          class={`vt-handle mono ${dragging ? 'drag' : ''}`}
          title={T.video.dragHint}
          onPointerDown={startDrag}
        >
          <span class="grip" aria-hidden="true" />
          {frames > 0 ? '+' : ''}
          {T.frames(frames)}
        </span>
        <button title={T.video.later} onClick={() => nudge(1)}>
          +
        </button>
      </span>
    </div>
  );
}

/** Vidéo déposée sur la zone centrale ou la vignette : liée au morceau. */
export function dropVideo(e: DragEvent, trackId: string): boolean {
  const f = Array.from(e.dataTransfer?.files ?? []).find((x) => VIDEO_RE.test(x.name));
  if (!f) return false;
  e.preventDefault();
  const p = api.pathForFile(f);
  if (p) updateTrack(trackId, (t) => ({ ...t, video: p }));
  return true;
}
