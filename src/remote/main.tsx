// Page web de Lioro, en lecture seule (téléphone, tablette, autre poste). Même disposition et même style que l'app.
//  - À l'arrivée : choix des cues à suivre (toutes, ou un type : vidéo, lumière, son…), modifiable ensuite.
//  - Téléphone, trois onglets : « Cues » (timecode, prochaine cue, liste), « À venir » (voir Sequence) et « Waveform » (avec la liste dessous).
//  - Grand écran : tout à la fois, comme dans l'app : morceaux ; waveform, actions à venir, prochaine
//    cue ; timecode et liste des cues.
// Les données arrivent par Server-Sent Events (/api/events) ; la position est extrapolée entre deux états, sur
// l'horloge du serveur (écart d'horloge estimé à chaque message).

import { render } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { detectLang, isLang, LANGS, type LangPref, setLang, T } from '../shared/i18n';
import type { RemoteEvent, RemoteShow, RemoteTrack } from '../shared/remote';
import { formatClock, formatTcAt } from '../shared/timecode';
import { runningFades, visibleCues as shownCues, type Cue, type CueType, type TransportState } from '../shared/types';
import { cueSegments, formatIn, runningSegments, upcoming } from '../shared/lanes';
import { prepare } from '../web/canvas';
import { CueShape, Logo } from '../web/icons';
import { drawWaveBand, WAVE_BG } from '../web/wave';

// ---------------------------------------------------------------- état

type Filter = 'all' | string[];
type Tab = 'cues' | 'seq' | 'wave';

interface State {
  show: RemoteShow | null;
  tr: TransportState | null;
  connected: boolean;
  filter: Filter | null;
  tab: Tab;
  sheet: boolean;
  /** Langue de cet appareil ('auto' : celle du navigateur). */
  lang: LangPref;
}

const LANG_KEY = 'lioro.remote.lang';
const FILTER_KEY = 'lioro.remote.filter';
const TAB_KEY = 'lioro.remote.tab';

function loadFilter(): Filter | null {
  try {
    const v = JSON.parse(localStorage.getItem(FILTER_KEY) ?? 'null');
    return v === 'all' || (Array.isArray(v) && v.length) ? v : null;
  } catch {
    return null;
  }
}

function loadLang(): LangPref {
  const v = localStorage.getItem(LANG_KEY);
  return isLang(v) ? v : 'auto';
}

function applyLang(pref: LangPref): void {
  const lang = pref === 'auto' ? detectLang(navigator.languages ?? [navigator.language]) : pref;
  setLang(lang);
  document.documentElement.lang = lang;
}

let state: State = {
  show: null,
  tr: null,
  connected: false,
  filter: loadFilter(),
  tab: (['cues', 'seq', 'wave'] as Tab[]).find((t) => t === localStorage.getItem(TAB_KEY)) ?? 'cues',
  sheet: false,
  lang: loadLang(),
};
applyLang(state.lang);
const listeners = new Set<() => void>();
function setState(p: Partial<State>): void {
  state = { ...state, ...p };
  if (p.filter !== undefined) localStorage.setItem(FILTER_KEY, JSON.stringify(p.filter));
  if (p.tab) localStorage.setItem(TAB_KEY, p.tab);
  if (p.lang) {
    localStorage.setItem(LANG_KEY, p.lang);
    applyLang(p.lang);
  }
  listeners.forEach((l) => l());
}
function useAppState(): State {
  const [, force] = useState(0);
  useEffect(() => {
    const l = () => force((n) => n + 1);
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
  return state;
}

// ---------------------------------------------------------------- horloge

/** Écart (ms) entre l'horloge du serveur et celle de cette page : max des derniers échantillons (latence min). */
const offsets: number[] = [];
let offset = 0;
function sampleOffset(serverTime: number): void {
  offsets.push(serverTime - Date.now());
  if (offsets.length > 40) offsets.shift();
  offset = Math.max(...offsets);
}

function position(): number {
  const tr = state.tr;
  if (!tr) return 0;
  if (!tr.playing) return tr.position;
  return Math.min(tr.duration, tr.position + (Date.now() + offset - tr.at) / 1000);
}

/** Appelle fn à chaque image, sans rendu. */
function useFrame(fn: () => void): void {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    let id = 0;
    const loop = () => {
      id = requestAnimationFrame(loop);
      ref.current();
    };
    id = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(id);
  }, []);
}

/** Valeur recalculée à chaque image ; rendu seulement si elle change. */
function useFrameValue<T>(fn: () => T): T {
  const [v, setV] = useState(fn);
  const ref = useRef(fn);
  ref.current = fn;
  const last = useRef(v);
  useEffect(() => {
    let id = 0;
    const loop = () => {
      const n = ref.current();
      if (n !== last.current) {
        last.current = n;
        setV(n);
      }
      id = requestAnimationFrame(loop);
    };
    id = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(id);
  }, []);
  return v;
}

// ---------------------------------------------------------------- connexion

function connect(): void {
  const es = new EventSource('/api/events');
  es.onopen = () => setState({ connected: true });
  es.onerror = () => setState({ connected: false });
  es.onmessage = (m) => {
    let ev: RemoteEvent;
    try {
      ev = JSON.parse(m.data);
    } catch {
      return;
    }
    if (ev.t === 'show') setState({ show: ev.show, connected: true });
    else if (ev.t === 'status') {
      sampleOffset(ev.serverTime);
      setState({ tr: ev.transport, connected: true });
    }
  };
}

// ---------------------------------------------------------------- utilitaires

function currentTrack(s: State): RemoteTrack | null {
  if (!s.show) return null;
  return s.show.tracks.find((t) => t.id === s.tr?.trackId) ?? null;
}

/** Cues affichées : types visibles dans Lioro, puis filtre choisi sur cette page. */
function visibleCues(show: RemoteShow, t: RemoteTrack | null, filter: Filter | null): Cue[] {
  if (!t) return [];
  const cues = shownCues(t.cues, show.cueTypes);
  return filter === 'all' || !filter ? cues : cues.filter((c) => filter.includes(c.type));
}

const sec = (v: number) => T.num(Math.round(v * 10) / 10);

function lastIndexAt(cues: Cue[], pos: number): number {
  let i = -1;
  for (let k = 0; k < cues.length; k++) if (cues[k].time <= pos + 1e-6) i = k;
  return i;
}

function filterLabel(f: Filter | null, types: CueType[]): string {
  if (!f || f === 'all') return T.remote.allCues;
  const names = f.map((id) => types.find((t) => t.id === id)?.name).filter(Boolean);
  return names.length > 2 ? T.remote.nTypes(names.length) : names.join(' + ');
}

// ---------------------------------------------------------------- choix des cues

/** Langue de cette page, sur cet appareil. */
function LangPicker() {
  const opts: [LangPref, string][] = [['auto', T.remote.auto], ...(Object.entries(LANGS) as [LangPref, string][])];
  return (
    <div class="lang" role="group" aria-label={T.remote.language}>
      {opts.map(([v, label]) => (
        <button class={state.lang === v ? 'on' : ''} aria-pressed={state.lang === v} onClick={() => setState({ lang: v })}>
          {label}
        </button>
      ))}
    </div>
  );
}

function Chooser({ show, sheet }: { show: RemoteShow; sheet?: boolean }) {
  const counts = useMemo(() => {
    const m: Record<string, number> = {};
    for (const t of show.tracks) for (const c of t.cues) m[c.type] = (m[c.type] ?? 0) + 1;
    return m;
  }, [show]);
  const cur = state.filter;
  const selected = (id: string) => Array.isArray(cur) && cur.includes(id);
  const pick = (id: string) => {
    if (!sheet) return setState({ filter: [id] });
    // dans le panneau : plusieurs types possibles
    const list = Array.isArray(cur) ? cur : [];
    const next = list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
    setState({ filter: next.length ? next : 'all' });
  };
  return (
    <div class={sheet ? 'sheet-body' : 'chooser'}>
      {!sheet && (
        <header class="chooser-head">
          <div class="brand">
            <Logo /> Lioro
          </div>
          <h1>{show.name}</h1>
          <p>{T.remote.which}</p>
        </header>
      )}
      <button class={`pick all ${cur === 'all' ? 'on' : ''}`} onClick={() => setState({ filter: 'all', sheet: false })}>
        <span class="pick-name">{T.remote.allCues}</span>
        <span class="pick-count">{Object.values(counts).reduce((a, b) => a + b, 0)}</span>
      </button>
      <div class="pick-grid">
        {show.cueTypes.filter((t) => t.visible !== false).map((t) => (
          <button class={`pick ${selected(t.id) ? 'on' : ''}`} style={{ '--c': t.color }} onClick={() => pick(t.id)}>
            <CueShape shape={t.shape} color={t.color} size={14} />
            <span class="pick-name">{t.name}</span>
            <span class="pick-count">{counts[t.id] ?? 0}</span>
          </button>
        ))}
      </div>
      {sheet && <p class="sheet-hint">{T.remote.combine}</p>}
      <LangPicker />
    </div>
  );
}

// ---------------------------------------------------------------- en-tête, timecode

function TopBar({ show, track }: { show: RemoteShow; track: RemoteTrack | null }) {
  const s = state;
  return (
    <header class="bar">
      <div class="bar-title">
        <span class="show">{show.name}</span>
        <span class="track">{track?.name ?? T.noTrack}</span>
      </div>
      <button class="filter-btn" onClick={() => setState({ sheet: true })}>
        <span class="filter-marks">
          {(s.filter === 'all' || !s.filter ? show.cueTypes : show.cueTypes.filter((t) => (s.filter as string[]).includes(t.id))).slice(0, 6).map((t) => (
            <i style={{ background: t.color }} />
          ))}
        </span>
        {filterLabel(s.filter, show.cueTypes)}
      </button>
    </header>
  );
}

function Clock({ track, compact }: { track: RemoteTrack | null; compact?: boolean }) {
  const tc = useFrameValue(() => (track ? formatTcAt(position(), track.tcStart, track.fps) : '--:--:--:--'));
  const rem = useFrameValue(() => (track ? formatClock(Math.max(0, track.duration - Math.max(0, position()))) : ''));
  const playing = !!state.tr?.playing;
  const pre = useFrameValue(() => position() < 0);
  return (
    <div class={`clock ${compact ? 'compact' : ''}`}>
      <div class={`tc ${playing ? 'run' : ''} ${pre ? 'pre' : ''}`}>{tc}</div>
      <div class="clock-meta">
        <span class="clock-state">{!state.connected ? T.remote.offline : playing ? (pre ? T.preRoll : T.remote.playing) : T.remote.paused}</span>
        {track && <span>{T.remote.left(rem)}</span>}
        {track && <span>{T.rate(track.fps)}</span>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- prochaine cue

/** Bandeau de la prochaine cue, qui se remplit avant son passage, puis la cue en cours et ses fondus (comme l'app). */
function Stage({ show, track, cues }: { show: RemoteShow; track: RemoteTrack | null; cues: Cue[] }) {
  const idx = useFrameValue(() => lastIndexAt(cues, position()));
  const typeOf = (id: string) => show.cueTypes.find((t) => t.id === id);
  const up = upcoming(cues, cues[idx]?.time ?? -Infinity);
  const next = up?.next;
  const type = next && typeOf(next.type);
  const counted = type?.countdown !== false;

  // compte à rebours et remplissage écrits à chaque image, hors du rendu
  const band = useRef<HTMLDivElement>(null);
  useFrame(() => {
    const el = band.current;
    if (!el || !next) return;
    const d = next.time - position();
    const armed = counted && d <= show.countdown;
    el.classList.toggle('armed', armed);
    const text = counted ? formatIn(d) : '';
    el.querySelectorAll('.next-in').forEach((c) => c.textContent !== text && (c.textContent = text));
    const hidden = armed && show.countdown > 0 ? Math.min(100, Math.max(0, (d / show.countdown) * 100)) : 100;
    (el.lastElementChild as HTMLElement).style.clipPath = `inset(0 ${hidden}% 0 0)`;
  });

  const fadeSig = useFrameValue(() =>
    runningFades(cues, position())
      .map((f) => `${f.cue.id}|${formatIn(f.left)}`)
      .join('\n'),
  );
  // recalculés sur les cues actuelles : la signature (image précédente) peut désigner une cue qui n'existe plus
  const fades = fadeSig ? runningFades(cues, position()).reverse().slice(0, 2) : [];
  const bar = useRef<HTMLElement>(null);
  useFrame(() => {
    if (!bar.current) return;
    const f = runningFades(cues, position()).pop();
    bar.current.style.transform = `scaleX(${f ? f.progress : 0})`;
  });

  const cur = cues[idx];
  const content = next && track && (
    <>
      <span class="next-type">
        {type?.name ?? T.noType}
        {next.fade > 0 && T.bandFade(next.fade)}
        {!!up.together.length && T.bandWith(up.together.map((c) => `${c.label || T.noName} (${typeOf(c.type)?.name ?? T.noType})`).join(', '))}
      </span>
      <span class="next-tc">{formatTcAt(next.time, track.tcStart, track.fps)}</span>
      <span class="next-name">{next.label || T.noName}</span>
      <span class="next-in" />
    </>
  );
  return (
    <div class="stage">
      {content ? (
        <div class="next" ref={band} style={{ '--c': type?.color ?? '#888888' }} key={next.id}>
          <div>{content}</div>
          <div class="next-fill" aria-hidden="true">
            {content}
          </div>
        </div>
      ) : (
        <div class="next-empty">{!track ? T.remote.waiting : cues.length ? T.noMoreCues : T.remote.noneOfType}</div>
      )}
      <div class="now">
        {cur && (
          <>
            <span class="muted">{T.current}</span>
            <b>{cur.label || T.noName}</b>
          </>
        )}
        <span class="now-fades">
          {fades.map((f) => (
            <span>
              {T.fadeLeft(f.cue.id === cur?.id ? T.fade : f.cue.label || T.noName, formatIn(f.left))}
            </span>
          ))}
        </span>
        {!!fades.length && <i ref={bar} style={{ '--c': typeOf(fades[0].cue.type)?.color ?? '#888888' }} />}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- liste

function CueList({ show, track, cues }: { show: RemoteShow; track: RemoteTrack; cues: Cue[] }) {
  const idx = useFrameValue(() => lastIndexAt(cues, position()));
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // la cue en cours reste visible, la suivante juste en dessous
    const row = list.current?.querySelector<HTMLElement>(`[data-i="${Math.max(0, idx)}"]`);
    row?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [idx, track.id]);
  if (!cues.length) return <div class="list-empty">{T.remote.noneInTrack}</div>;
  return (
    <div class="cue-list" ref={list}>
      <div class="cue cue-cols">
        <span>{T.time}</span>
        <span>{T.type}</span>
        <span>{T.name}</span>
        <span class="cue-fade">{T.fade}</span>
      </div>
      {cues.map((c, i) => {
        const t = show.cueTypes.find((x) => x.id === c.type);
        return (
          <div class={`cue ${i < idx ? 'past' : i === idx ? 'cur' : i === idx + 1 ? 'next-row' : ''}`} data-i={i} style={{ '--c': t?.color ?? '#888' }} key={c.id}>
            <span class="cue-tc mono">{formatTcAt(c.time, track.tcStart, track.fps)}</span>
            <span class="cue-type">
              <CueShape shape={t?.shape ?? 'triangle'} color={t?.color ?? '#888'} size={10} />
              {t?.name ?? T.noType}
            </span>
            <span class={`cue-name ${c.label ? '' : 'muted'}`}>{c.label || T.noName}</span>
            <span class="cue-fade mono">{c.fade > 0 ? sec(c.fade) : ''}</span>
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------- actions à venir

const SPAN_KEY = 'lioro.remote.span';
const SPANS = [10, 20, 40, 80];
/** Place de « maintenant » dans la zone des barres (fraction de sa largeur). */
const NOW_AT = 0.06;
const SEQ_ROWS = 16;

/** Écart des graduations (s) pour une échelle donnée. */
const tickStep = (span: number) => (span <= 10 ? 1 : span <= 20 ? 2 : span <= 40 ? 5 : 10);

/** Durée courte : « 3 s », « 1:05 ». */
function shortDur(v: number): string {
  const s = Math.max(0, Math.round(v));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * Actions en cours et à venir. Chaque ligne a son segment, de la cue à la suivante du même type, sur une échelle de
 * temps commune qui défile (maintenant au bord gauche) : des cues lancées ensemble montrent chacune le leur.
 */
function Sequence({ show, track, cues }: { show: RemoteShow; track: RemoteTrack; cues: Cue[] }) {
  const [span, setSpanState] = useState(() => {
    const v = Number(localStorage.getItem(SPAN_KEY));
    return SPANS.includes(v) ? v : 20;
  });
  const setSpan = (v: number) => {
    localStorage.setItem(SPAN_KEY, String(v));
    setSpanState(v);
  };
  const segs = useMemo(() => cueSegments(cues, track.duration), [cues.map((c) => `${c.id}${c.type}${c.time}`).join(), track.duration]);
  const seqOf = () => runningSegments(segs, position(), SEQ_ROWS);
  // rendu seulement quand une cue part ou se termine
  useFrameValue(() => {
    const q = seqOf();
    return `${q.running.map((x) => x.cue.id).join()}|${q.next[0]?.cue.id ?? ''}`;
  });
  const { running, next } = seqOf();
  const rows = [...running, ...next];
  // temps restant de chaque ligne (dixièmes) : rendu seulement quand l'affichage change
  const until = useFrameValue(() => {
    const now = position();
    return rows.map((x) => (x.cue.time - now > 0.001 ? formatIn(x.cue.time - now) : '')).join('|');
  }).split('|');
  // barres et graduations : placées à chaque image, sans rendu
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let id = 0;
    const x = (t: number, now: number) => (NOW_AT + ((t - now) / span) * (1 - NOW_AT)) * 100;
    const loop = () => {
      id = requestAnimationFrame(loop);
      const el = box.current;
      if (!el) return;
      const now = position();
      el.querySelectorAll<HTMLElement>('[data-a]').forEach((b) => {
        const a = x(Number(b.dataset.a), now);
        const e = x(Number(b.dataset.b), now);
        const l = Math.max(0, a);
        const r = Math.min(100, e);
        b.style.display = r <= l ? 'none' : '';
        b.style.left = `${l}%`;
        b.style.width = `${Math.max(0.4, r - l)}%`;
        b.classList.toggle('open', a < 0);
      });
      // graduations : toutes les `step` s, alignées sur le temps du morceau ; libellé sur une graduation sur
      // deux ou plus si la place manque
      const step = tickStep(span);
      const head = el.querySelector<HTMLElement>('.seq-head .seq-bars');
      const tickPx = ((head?.clientWidth ?? 400) * (1 - NOW_AT) * step) / span;
      const every = Math.max(1, Math.ceil(40 / Math.max(1, tickPx)));
      el.querySelectorAll<HTMLElement>('.seq-tick').forEach((tk, k) => {
        const n = Math.floor(now / step) + k;
        const t = n * step;
        const p = x(t, now);
        tk.style.display = p < 0 || p > 100 ? 'none' : '';
        tk.style.left = `${p}%`;
        // repères fixes en temps du morceau : ils défilent avec les barres
        (tk.firstChild as HTMLElement).textContent = n % every === 0 && t >= 0 && p > NOW_AT * 100 + 3 && p < 92 ? shortDur(t) : '';
      });
    };
    id = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(id);
  }, [span, track.id]);

  if (!cues.length) return <div class="seq-empty">{T.remote.noneInTrack}</div>;
  const ticks = Math.ceil(span / tickStep(span)) + 2;
  return (
    <div class="seq" ref={box}>
      <div class="seq-top">
        <span class="seq-zoom">
          <span class="muted">{T.remote.scale}</span>
          {SPANS.map((v) => (
            <button class={v === span ? 'on' : ''} onClick={() => setSpan(v)}>
              {v} s
            </button>
          ))}
        </span>
      </div>
      <div class="seq-row seq-head">
        <span class="seq-n" />
        <span class="seq-type-h">{T.type}</span>
        <span>{T.name}</span>
        <span class="seq-dur">{T.remote.duration}</span>
        <span class="seq-until">{T.remote.in}</span>
        <span class="seq-bars">
          {Array.from({ length: ticks }, () => (
            <i class="seq-tick">
              <b />
            </i>
          ))}
          <i class="seq-now" />
        </span>
      </div>
      <div class="seq-body">
        {rows.map(({ cue: c, index: i, end }, k) => {
          const t = show.cueTypes.find((x) => x.id === c.type);
          const col = t?.color ?? '#888';
          const cur = k < running.length;
          const soon = !cur && c.time - next[0].cue.time < 0.1;
          return (
            <div class={`seq-row ${cur ? 'cur' : ''} ${soon ? 'next-row' : ''}`} style={{ '--c': col, '--dim': String(Math.max(0.28, 1 - Math.max(0, k - running.length - 4) * 0.09)) }} key={c.id}>
              <span class="seq-n mono">{i + 1}</span>
              <span class="seq-type" title={t?.name ?? T.noType}>
                <CueShape shape={t?.shape ?? 'triangle'} color={col} size={10} />
                <span class="tn">{t?.name ?? T.noType}</span>
              </span>
              <span class="seq-name">
                {c.label || T.noName}
                {c.fade > 0 && <em class="mono">{T.remote.fade(c.fade)}</em>}
              </span>
              <span class="seq-dur mono">{shortDur(end - c.time)}</span>
              <span class="seq-until mono">{cur ? T.remote.now : until[k]}</span>
              <span class="seq-bars">
                <i class="seq-bar" data-a={c.time} data-b={end} />
                <i class="seq-now" />
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- waveform

const peaksCache = new Map<string, Promise<{ data: Int8Array; pps: number } | null>>();
function loadPeaks(t: RemoteTrack): Promise<{ data: Int8Array; pps: number } | null> {
  const key = `${t.id}|${t.duration}`;
  let p = peaksCache.get(key);
  if (!p) {
    p = fetch(`/api/peaks?track=${encodeURIComponent(t.id)}`)
      .then(async (r) => (r.ok ? { data: new Int8Array(await r.arrayBuffer()), pps: Number(r.headers.get('X-PPS')) || 200 } : null))
      .catch(() => null);
    peaksCache.set(key, p);
    // pas encore décodé côté Lioro : on retentera
    void p.then((v) => !v && setTimeout(() => peaksCache.delete(key), 3000));
  }
  return p;
}

const RULER = 24;
const FONT = 'Archivo, system-ui, sans-serif';
const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200, 3600];
/** Règle et waveform du morceau entier, avec un trait par cue. */
function Wave({ show, track, cues }: { show: RemoteShow; track: RemoteTrack; cues: Cue[] }) {
  const cv = useRef<HTMLCanvasElement>(null);
  const [peaks, setPeaks] = useState<{ data: Int8Array; pps: number } | null>(null);
  useEffect(() => {
    let live = true;
    setPeaks(null);
    const tryLoad = () =>
      void loadPeaks(track).then((p) => {
        if (!live) return;
        if (p) setPeaks(p);
        else setTimeout(() => live && tryLoad(), 3200);
      });
    tryLoad();
    return () => void (live = false);
  }, [track.id, track.duration]);

  useFrame(() => {
    const c = cv.current;
    if (!c) return;
    const w = c.clientWidth;
    const h = c.clientHeight;
    if (!w || !h) return;
    const dpr = window.devicePixelRatio || 1;
    const g = prepare(c, w, h);
    // sans le pré-roll : la tête de lecture attend au début du média
    const dur = Math.max(track.duration, 1);
    const X = (t: number) => (t / dur) * w;
    const pos = position();
    const px = Math.max(1, Math.round(X(Math.max(0, pos))));
    const waveH = h - RULER;

    // règle
    const step = STEPS.find((s) => X(s) >= 92) ?? 3600;
    g.font = `500 12px ${FONT}`;
    g.textBaseline = 'middle';
    for (let s = 0; s <= dur; s += step) {
      const x = Math.round(X(s));
      g.fillStyle = '#2a2a32';
      g.fillRect(x, 4, 1, RULER - 4);
      if (x + 84 < w) {
        g.fillStyle = '#888894';
        g.fillText(formatTcAt(s, track.tcStart, track.fps), x + 5, 12);
      }
    }

    // waveform
    g.fillStyle = WAVE_BG;
    g.fillRect(0, RULER, w, waveH);
    if (peaks) drawWaveBand(g, { peaks: peaks.data, pps: peaks.pps, mode: track.wave, t0: 0, spp: dur / w, w, h: waveH, dpr, amp: waveH / 2 - 6 }, 0, RULER, pos > 0 ? px : 0);
    else {
      g.fillStyle = '#5c5c68';
      g.font = `13px ${FONT}`;
      g.textAlign = 'center';
      g.fillText(T.remote.preparing, w / 2, RULER + waveH / 2);
      g.textAlign = 'left';
    }
    for (const cue of cues) {
      g.globalAlpha = cue.time <= pos ? 0.3 : 0.5;
      g.fillStyle = show.cueTypes.find((t) => t.id === cue.type)?.color ?? '#888888';
      g.fillRect(Math.round(X(cue.time)), RULER, 1, waveH);
    }
    g.globalAlpha = 1;

    // tête de lecture
    g.fillStyle = '#ffffff';
    g.fillRect(px - 1, 0, 2, h);
  });

  return <canvas class="wave" ref={cv} />;
}

// ---------------------------------------------------------------- app

/** Grand écran (ordinateur, tablette en paysage) : mise en page de bureau, comme l'app ; sinon onglets. */
const DESKTOP_MQ = '(min-width: 1000px) and (min-height: 600px)';
function useDesktop(): boolean {
  const [on, setOn] = useState(() => window.matchMedia(DESKTOP_MQ).matches);
  useEffect(() => {
    const mq = window.matchMedia(DESKTOP_MQ);
    const f = () => setOn(mq.matches);
    mq.addEventListener('change', f);
    return () => mq.removeEventListener('change', f);
  }, []);
  return on;
}

function TrackList({ show }: { show: RemoteShow }) {
  const cur = state.tr?.trackId;
  return (
    <aside class="d-tracks">
        {show.tracks.map((t, i) => (
          <div class={`d-track ${t.id === cur ? 'cur' : ''}`} key={t.id}>
            <span class="n">{i + 1}</span>
            <span class="name">{t.name}</span>
            <span class="dur mono">{t.duration ? formatClock(t.duration) : ''}</span>
          </div>
        ))}
    </aside>
  );
}

function Desktop({ s }: { s: State }) {
  const show = s.show!;
  const track = currentTrack(s);
  const cues = visibleCues(show, track, s.filter);
  return (
    <div class={`desk ${s.tr?.playing ? 'live' : ''}`}>
      <header class="d-bar">
        <div class="brand">
          <Logo /> Lioro
        </div>
        <TopBar show={show} track={track} />
      </header>
      {!s.connected && <Offline />}
      <div class="d-layout">
        <TrackList show={show} />
        <section class="d-center">
          {track ? <Wave show={show} track={track} cues={cues} /> : <div class="list-empty">{T.noTrack}</div>}
          {track && <Sequence show={show} track={track} cues={cues} />}
          <Stage show={show} track={track} cues={cues} />
        </section>
        <section class="d-right">
          <Clock track={track} />
          {track && <CueList show={show} track={track} cues={cues} />}
        </section>
      </div>
      {s.sheet && <FilterSheet show={show} />}
    </div>
  );
}

function Offline() {
  return <div class="offline">{T.remote.lost}</div>;
}

function FilterSheet({ show }: { show: RemoteShow }) {
  return (
    <div class="sheet-back" onClick={(e) => e.target === e.currentTarget && setState({ sheet: false })}>
      <div class="sheet">
        <div class="sheet-head">
          <b>{T.remote.shown}</b>
          <button onClick={() => setState({ sheet: false })}>{T.ok}</button>
        </div>
        <Chooser show={show} sheet />
      </div>
    </div>
  );
}

function App() {
  const s = useAppState();
  const desktop = useDesktop();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setState({ sheet: false });
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  if (!s.show)
    return (
      <div class="boot">
        <Logo />
        <span>{s.connected ? T.remote.loading : T.remote.connecting}</span>
      </div>
    );
  if (!s.filter) return <Chooser show={s.show} />;
  if (desktop) return <Desktop s={s} />;
  const track = currentTrack(s);
  const cues = visibleCues(s.show, track, s.filter);
  return (
    <div class={`app ${s.tr?.playing ? 'live' : ''}`}>
      <TopBar show={s.show} track={track} />
      {!s.connected && <Offline />}
      <main class={`tab-${s.tab}`}>
        <div class="lead">
          <Clock track={track} compact={s.tab !== 'cues'} />
          <Stage show={s.show} track={track} cues={cues} />
        </div>
        {!track ? (
          <div class="list-empty">{T.noTrack}</div>
        ) : s.tab === 'cues' ? (
          <CueList show={s.show} track={track} cues={cues} />
        ) : s.tab === 'seq' ? (
          <Sequence show={s.show} track={track} cues={cues} />
        ) : (
          <div class="wave-tab">
            <Wave show={s.show} track={track} cues={cues} />
            <CueList show={s.show} track={track} cues={cues} />
          </div>
        )}
      </main>
      <nav class="tabs">
        <button class={s.tab === 'cues' ? 'on' : ''} onClick={() => setState({ tab: 'cues' })}>
          {T.remote.tabCues}
        </button>
        <button class={s.tab === 'seq' ? 'on' : ''} onClick={() => setState({ tab: 'seq' })}>
          {T.remote.tabNext}
        </button>
        <button class={s.tab === 'wave' ? 'on' : ''} onClick={() => setState({ tab: 'wave' })}>
          {T.remote.tabWave}
        </button>
      </nav>
      {s.sheet && <FilterSheet show={s.show} />}
    </div>
  );
}

render(<App />, document.getElementById('root')!);
connect();
