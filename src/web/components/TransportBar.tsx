// Barre du bas : réglages, morceau et progression, transport (début, -10 images, lecture,
// +10 images, retour au départ à la pause, boucle, Follow TC), niveaux de sortie (morceau, LTC).

import { useRef, useState } from 'preact/hooks';
import { T } from '../../shared/i18n';
import { tr } from '../../shared/i18n/messages';
import { tcOfSeconds } from '../../shared/tcin';
import { formatClock, formatTc, realFps } from '../../shared/timecode';
import { endScrub, playPosition, scrubTo, tcInSeconds, useFrameValue } from '../clock';
import { setFollow } from '../control';
import { IconGear, IconLoop, IconPause, IconPlay, IconReturn, IconSkip, IconToStart } from '../icons';
import { togglePlay } from '../playback';
import { api, currentTrack, getState, setState, updateSettings, useStore } from '../store';
import { trySelectTrack } from './TrackList';

export function goToStart(): void {
  api.engine({ t: 'seek', position: 0 });
}

export function stepTrack(dir: 1 | -1): void {
  const s = getState();
  const i = s.show.tracks.findIndex((t) => t.id === s.show.currentTrackId);
  const t = s.show.tracks[i + dir];
  if (t) void trySelectTrack(t.id);
}

function Progress() {
  const track = useStore((s) => currentTrack(s));
  const bar = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const v = useFrameValue(() => {
    if (!track || !track.duration) return '0|0:00|0:00';
    const p = playPosition();
    const f = Math.max(0, Math.min(1, p / track.duration));
    return `${f.toFixed(4)}|${formatClock(p)}|${formatClock(Math.max(0, track.duration - Math.max(0, p)))}`;
  });
  const [f, el, rem] = v.split('|');
  const seek = (e: MouseEvent) => {
    if (!track?.duration) return;
    const r = bar.current!.getBoundingClientRect();
    scrubTo(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * track.duration);
  };
  return (
    <div class="progress">
      <div class="progress-title">{track?.name ?? '—'}</div>
      <div class="progress-row">
        <span class="mono">{el}</span>
        <div
          class={`progress-bar ${dragging ? 'drag' : ''}`}
          ref={bar}
          onMouseDown={(e) => {
            seek(e);
            setDragging(true);
            const move = (ev: MouseEvent) => seek(ev);
            const up = () => {
              endScrub();
              setDragging(false);
              window.removeEventListener('mousemove', move);
              window.removeEventListener('mouseup', up);
            };
            window.addEventListener('mousemove', move);
            window.addEventListener('mouseup', up);
          }}
        >
          <span class="progress-track">
            <i style={{ width: `${Number(f) * 100}%` }} />
          </span>
          <b class="progress-knob" style={{ left: `${Number(f) * 100}%` }} />
        </div>
        <span class="mono">-{rem}</span>
      </div>
    </div>
  );
}

function Level({ label, value, min, onChange }: { label: string; value: number; min: number; onChange: (v: number) => void }) {
  return (
    <label class="level">
      <span>{label}</span>
      <input
        type="range"
        min={min}
        max={6}
        step={0.5}
        value={value}
        onInput={(e) => onChange(Number((e.target as HTMLInputElement).value))}
        onDblClick={() => onChange(label === 'LTC' ? -10 : 0)}
        style={{ '--f': `${((value - min) / (6 - min)) * 100}%` }}
      />
      <span class="mono db">{value <= min ? '-∞' : `${value > 0 ? '+' : ''}${value}`} dB</span>
    </label>
  );
}

/** Saut des boutons reculer / avancer : réglage (images), Maj : 1 s, ⌘ / Ctrl : 1 image. */
export function skipStep(mod: 'none' | 'second' | 'frame'): { seconds: number; label: string } {
  const s = getState();
  const t = currentTrack(s);
  const f = realFps(t?.fps ?? s.settings.playback.defaultFps);
  if (mod === 'second') return { seconds: 1, label: '1 s' };
  if (mod === 'frame') return { seconds: 1 / f, label: T.framesTiny(1) };
  const n = s.settings.playback.skipFrames;
  return { seconds: n / f, label: T.framesTiny(n) };
}

export function modOf(e: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }): 'none' | 'second' | 'frame' {
  return e.metaKey || e.ctrlKey ? 'frame' : e.shiftKey ? 'second' : 'none';
}

/** Follow TC : le bouton, et le timecode reçu dessous. */
function FollowTc() {
  const tci = useStore((s) => s.status?.tcIn);
  const source = useStore((s) => s.settings.timecode.input.source);
  const tc = useFrameValue(() => {
    const sec = tcInSeconds();
    return sec === null ? '--:--:--:--' : formatTc(tcOfSeconds(sec, getState().status!.tcIn.fps), getState().status!.tcIn.fps);
  });
  if (source === 'off') return null;
  const follow = !!tci?.follow;
  const state = tci?.state === 'error' ? 'err' : tci?.running ? 'run' : tci?.seconds !== null && tci?.seconds !== undefined ? 'idle' : 'none';
  const src = source === 'artnet' ? 'Art-Net' : source.toUpperCase();
  return (
    <div class={`follow-tc ${follow ? 'on' : ''}`}>
      <button
        class={`t-btn follow-btn ${follow ? 'on' : ''}`}
        aria-pressed={follow}
        title={
          follow
            ? T.transport.followOn
            : T.transport.followOff(src)
        }
        onClick={() => setFollow(!follow)}
      >
        Follow TC
      </button>
      <span class={`follow-tc-in mono ${state}`} title={tr(tci?.message)}>
        <i />
        {src} {tc}
      </span>
    </div>
  );
}

export function TransportBar() {
  const playing = useStore((s) => !!s.status?.transport.playing);
  const loading = useStore((s) => !!s.status?.transport.loading);
  const hasTrack = useStore((s) => !!currentTrack(s));
  const mod = useStore((s) => s.skipMod);
  useStore((s) => s.settings.playback.skipFrames);
  useStore((s) => currentTrack(s)?.fps);
  const returnOnPause = useStore((s) => s.settings.playback.returnOnPause);
  const loop = useStore((s) => s.settings.playback.loop);
  const outDb = useStore((s) => s.settings.audio.outDb);
  const ltcDb = useStore((s) => s.settings.audio.ltcDb);
  const step = skipStep(mod);
  const mac = getState().platform === 'darwin';
  const modKey = mac ? '⌘' : 'Ctrl';
  const skip = (dir: -1 | 1, e: MouseEvent) => api.engine({ t: 'nudge', delta: dir * skipStep(modOf(e)).seconds });
  const setP = (patch: Partial<ReturnType<typeof getState>['settings']['playback']>) => updateSettings((s) => ({ ...s, playback: { ...s.playback, ...patch } }));
  return (
    <footer class="transport-bar">
      <button class="icon-btn big" title={T.transport.settings} onClick={() => setState({ settingsOpen: 'audio' })}>
        <IconGear size={20} />
      </button>
      <Progress />
      <div class="transport">
        <button class="t-btn" title={T.transport.toStart} disabled={!hasTrack} onClick={goToStart}>
          <IconToStart size={20} />
        </button>
        <button class="t-btn skip" title={T.transport.back(skipStep('none').label, modKey)} disabled={!hasTrack} onClick={(e) => skip(-1, e)}>
          <IconSkip dir={-1} size={17} />
          <span class="skip-label mono">{step.label}</span>
        </button>
        <button class={`t-btn play ${playing ? 'on' : ''}`} title={T.transport.play} disabled={!hasTrack || loading} onClick={() => togglePlay()}>
          {playing ? <IconPause size={22} /> : <IconPlay size={22} />}
        </button>
        <button class="t-btn skip" title={T.transport.forward(skipStep('none').label, modKey)} disabled={!hasTrack} onClick={(e) => skip(1, e)}>
          <IconSkip dir={1} size={17} />
          <span class="skip-label mono">{step.label}</span>
        </button>
        <button
          class={`t-btn toggle ${returnOnPause ? 'on' : ''}`}
          title={T.transport.returnOnPause(returnOnPause)}
          aria-pressed={returnOnPause}
          onClick={() => setP({ returnOnPause: !returnOnPause })}
        >
          <IconReturn size={20} />
        </button>
        <button class={`t-btn toggle ${loop ? 'on' : ''}`} title={T.transport.loop(loop)} aria-pressed={loop} onClick={() => setP({ loop: !loop })}>
          <IconLoop size={20} />
        </button>
        <FollowTc />
      </div>
      <div class="levels">
        <Level label="OUT" value={outDb} min={-40} onChange={(v) => updateSettings((s) => ({ ...s, audio: { ...s.audio, outDb: v <= -40 ? -60 : v } }))} />
        <Level label="LTC" value={ltcDb} min={-40} onChange={(v) => updateSettings((s) => ({ ...s, audio: { ...s.audio, ltcDb: v <= -40 ? -60 : v } }))} />
      </div>
    </footer>
  );
}
