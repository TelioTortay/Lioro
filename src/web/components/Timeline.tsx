// Timeline du morceau : règle en timecode et waveform, puis une ligne par type de cue, puis la barre de zoom.
// Même échelle de temps partout ; dessinée sur des canvas à chaque image.
//  - clic : déplace la lecture (glisser : défilement) ; clic sur une cue de sa ligne : sélection, glisser :
//    déplacement ; double-clic : son nom ;
//  - tête de ligne (numéro et nom du type) : ajoute une cue de ce type à la tête de lecture ;
//  - molette / pincement : zoom autour du pointeur ; défilement horizontal : déplacement de la vue ;
//  - barre du bas : glisser la zone ou ses bords ;
//  - clic molette : la main, qui saisit la timeline et la déplace (comme dans un PDF) ;
//  - son de la vidéo affiché (outils de la vidéo) : sa waveform, en orange, par-dessus celle du morceau ;
//    Alt + glisser la déplace (décalage de la vidéo, à l'image près).

import { useEffect, useRef, useState } from 'preact/hooks';
import { T } from '../../shared/i18n';
import { msg, tr } from '../../shared/i18n/messages';
import { cueLanes, laneHeight, pickCue } from '../../shared/lanes';
import { trackStartSeconds } from '../../shared/tcin';
import { formatTcAt, parseTc, realFps, ZERO_TC } from '../../shared/timecode';
import type { Track } from '../../shared/types';
import { IconLock } from '../icons';
import { barBeat, beatsBetween } from '../../shared/tempo';
import { endScrub, isPlaying, playPosition, scrubTo, tcInSeconds, useFrame } from '../clock';
import { addCue, api, ensureVideoAudio, getState, isLocked, setState, snapCueTime, snapToFrame, updateCue, updateTrack, useStore, currentTrack } from '../store';
import { prepare, wrap } from '../canvas';
import { drawWave, drawWaveBand, waveMode, WAVE_BG } from '../wave';
import { waveSource } from '../detail';

const RULER = 24;
/** Zone de saisie d'une cue sur sa ligne : un peu avant son repère, et le début de son nom (pixels). */
const HIT_BEFORE = 6;
const HIT_AFTER = 60;
const FONT = 'Archivo, system-ui, sans-serif';

interface View {
  start: number;
  end: number;
}

const views = new Map<string, View>();

// le pré-roll n'est pas affiché : la vue commence au début du média (la tête de lecture y reste calée
// pendant le pré-roll)
function fullRange(t: Track): View {
  // sans audio (durée inconnue) : jusqu'après la dernière cue
  const last = t.cues.length ? t.cues[t.cues.length - 1].time + 5 : 0;
  return { start: 0, end: Math.max(t.duration || last, 1) };
}

/** Durée affichée la plus courte (zoom maximal) : 8 images. */
function minSpan(t: Track): number {
  return (1 / realFps(t.fps)) * 8;
}

function clampView(v: View, t: Track): View {
  const full = fullRange(t);
  const fullSpan = full.end - full.start;
  let span = Math.min(fullSpan, Math.max(minSpan(t), v.end - v.start));
  let start = Math.min(full.end - span, Math.max(full.start, v.start));
  if (!isFinite(start)) start = full.start;
  if (!isFinite(span)) span = fullSpan;
  return { start, end: start + span };
}

/** Waveform du son de la vidéo. */
const VIDEO_WAVE = '#f97316';

const NICE = [0.04, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200];

type Drag =
  | { kind: 'seek' }
  | { kind: 'cue'; id: string; grab: number; moved: boolean; startX: number }
  | { kind: 'zoom-pan'; grab: number; view: View }
  | { kind: 'hand'; x: number; y: number; view: View; top: number }
  | { kind: 'video'; grab: number; offset: number }
  | { kind: 'zoom-a' }
  | { kind: 'zoom-b' };

type Zone = 'wave' | 'lanes' | 'zoom';

export function Timeline() {
  const track = useStore((s) => currentTrack(s));
  const media = useStore((s) => (track ? s.media[track.id] : undefined));
  const cueTypes = useStore((s) => s.show.cueTypes);
  const canvas = useRef<HTMLCanvasElement>(null);
  const laneCanvas = useRef<HTMLCanvasElement>(null);
  const zoomCanvas = useRef<HTMLCanvasElement>(null);
  const laneBox = useRef<HTMLDivElement>(null);
  const size = useRef({ w: 0, h: 0 });
  const [laneRoom, setLaneRoom] = useState(0);
  const lanes = cueLanes(track?.cues ?? [], cueTypes);
  const laneH = laneHeight(laneRoom, lanes.length);
  // peu de lignes : la timeline continue dessous (repères, tête de lecture, clic pour déplacer la lecture)
  const lanesH = Math.max(laneRoom, laneH * lanes.length);
  const drag = useRef<Drag | null>(null);
  const hover = useRef<string | null>(null);
  const userAt = useRef(0);
  const videoWave = useStore((s) => s.videoWave);

  // son de la vidéo affiché : lu pour chaque morceau qui en a une
  useEffect(() => {
    if (videoWave && track?.video) void ensureVideoAudio(track.video);
  }, [videoWave, track?.video]);

  useEffect(() => {
    const c = canvas.current!;
    const ro = new ResizeObserver(() => {
      const r = c.getBoundingClientRect();
      size.current = { w: r.width, h: r.height };
      setLaneRoom(laneBox.current!.clientHeight);
    });
    ro.observe(c);
    ro.observe(laneBox.current!);
    return () => ro.disconnect();
  }, []);

  const view = (): View | null => {
    const t = currentTrack();
    if (!t) return null;
    const v = views.get(t.id) ?? fullRange(t);
    return clampView(v, t);
  };
  const setView = (v: View) => {
    const t = currentTrack();
    if (t) views.set(t.id, clampView(v, t));
  };

  const timeAt = (x: number): number => {
    const v = view()!;
    return v.start + (x / size.current.w) * (v.end - v.start);
  };
  const cueAt = (x: number, y: number): string | null => {
    const lane = lanes[Math.floor(y / laneH)];
    if (!lane) return null;
    const v = view()!;
    const spp = (v.end - v.start) / size.current.w;
    return pickCue(lane.cues, timeAt(x), HIT_BEFORE * spp, HIT_AFTER * spp)?.id ?? null;
  };

  // ---------------------------------------------------------------- dessin
  useFrame(() => {
    const c = canvas.current;
    const t = currentTrack();
    if (!c || !size.current.w) return;
    const dpr = window.devicePixelRatio || 1;
    const { w, h } = size.current;
    const lh = lanesH;
    const g = prepare(c, w, h);
    const gl = prepare(laneCanvas.current!, w, lh);
    const zc = zoomCanvas.current!;
    const gz = prepare(zc, w, zc.clientHeight);
    if (!t) return;
    const rawPos = playPosition();
    // pendant le pré-roll, la tête de lecture attend au début du média
    const pos = Math.max(0, rawPos);

    // suivi de la lecture quand on est zoomé (sauf si l'utilisateur vient de bouger la vue)
    let v = view()!;
    const full = fullRange(t);
    if (isPlaying() && v.end - v.start < full.end - full.start - 1e-6 && performance.now() - userAt.current > 2500 && !drag.current) {
      const span = v.end - v.start;
      if (pos > v.start + span * 0.92 || pos < v.start) setView({ start: pos - span * 0.08, end: pos + span * 0.92 });
      v = view()!;
    }
    const span = v.end - v.start;
    const pxPerSec = w / span;
    const X = (time: number) => (time - v.start) * pxPerSec;
    const waveTop = RULER;
    const waveH = h - RULER;
    const mid = waveTop + waveH / 2;

    // fond
    g.fillStyle = WAVE_BG;
    g.fillRect(0, waveTop, w, waveH);

    // règle
    const fps = t.fps;
    let step = NICE.find((s) => s * pxPerSec >= 92) ?? 3600;
    if (step < 1 / realFps(fps)) step = 1 / realFps(fps);
    g.font = `500 12px ${FONT}`;
    g.textBaseline = 'middle';
    const first = Math.ceil(v.start / step) * step;
    for (let s = first - step; s <= v.end + step; s += step) {
      const x = Math.round(X(s)) + 0.5;
      g.strokeStyle = '#2a2a32';
      g.beginPath();
      g.moveTo(x, 4);
      g.lineTo(x, RULER);
      g.stroke();
      for (let k = 1; k < 5; k++) {
        const xm = Math.round(X(s + (k * step) / 5)) + 0.5;
        g.strokeStyle = '#1c1c22';
        g.beginPath();
        g.moveTo(xm, RULER - 5);
        g.lineTo(xm, RULER);
        g.stroke();
      }
      g.fillStyle = '#888894';
      g.fillText(formatTcAt(s, t.tcStart, fps), x + 5, 12);
      gl.fillStyle = '#15151b';
      gl.fillRect(x - 0.5, 0, 1, lh);
    }
    g.strokeStyle = '#1c1c22';
    g.beginPath();
    g.moveTo(0, RULER + 0.5);
    g.lineTo(w, RULER + 0.5);
    g.stroke();

    // waveform (rendu par tuiles, gardées en cache)
    if (media?.peaks) {
      const playX = Math.max(0, Math.min(w, X(pos)));
      // zoomé : détail calculé sur l'audio décodé, une tranche par pixel
      const src = t.media ? waveSource(t.media, { peaks: media.peaks, pps: media.pps }, v.start, v.end, Math.ceil(w * dpr)) : { peaks: media.peaks, pps: media.pps, origin: 0 };
      drawWaveBand(g, { peaks: src.peaks, pps: src.pps, mode: waveMode(t), t0: v.start - src.origin, spp: 1 / pxPerSec, w, h: waveH, dpr, amp: waveH / 2 - 6 }, 0, waveTop, playX);
      // fin du média
      const xe = X(t.duration);
      if (xe < w) {
        g.fillStyle = 'rgba(0,0,0,0.5)';
        g.fillRect(xe, waveTop, w - xe, waveH);
      }
    } else {
      g.fillStyle = '#3a3a44';
      g.textAlign = 'center';
      g.font = `13px ${FONT}`;
      const label = !t.media ? T.timeline.noMedia : media?.state === 'missing' ? tr(msg('media.missing')) : media?.state === 'error' ? T.timeline.error(tr(media.message)) : T.timeline.decoding;
      g.fillText(label, w / 2, mid);
      g.textAlign = 'left';
    }

    // son de la vidéo : sa waveform par-dessus (les parties communes s'éclaircissent), et ses limites
    const st = getState();
    const vw = st.videoWave && t.video ? st.videoAudio[t.video] : undefined;
    if (vw?.peaks) {
      const wave = { peaks: vw.peaks, pps: vw.pps, mode: 'mix', t0: v.start - t.videoOffset, spp: 1 / pxPerSec, w, h: waveH, dpr, amp: waveH / 2 - 6, color: VIDEO_WAVE } as const;
      g.globalCompositeOperation = 'lighter';
      g.globalAlpha = 0.7;
      drawWave(g, wave, 0, waveTop);
      g.globalAlpha = 1;
      g.globalCompositeOperation = 'source-over';
      g.fillStyle = VIDEO_WAVE;
      g.font = `650 11.5px ${FONT}`;
      g.textBaseline = 'middle';
      const fr = Math.round(t.videoOffset * realFps(fps));
      for (const [time, label, end] of [
        [t.videoOffset, T.timeline.videoStart(fr), false],
        [t.videoOffset + vw.duration, T.timeline.videoEnd, true],
      ] as const) {
        const x = Math.round(X(time)) + 0.5;
        if (x < -1 || x > w + 1) continue;
        g.fillRect(x - 0.5, waveTop, 1, waveH);
        const tw = g.measureText(label).width;
        g.fillText(label, end ? x - tw - 4 : x + 4, waveTop + waveH - 9);
      }
    } else if (vw?.state === 'decoding') {
      g.fillStyle = VIDEO_WAVE;
      g.font = `600 11.5px ${FONT}`;
      g.textBaseline = 'middle';
      g.fillText(T.timeline.readingSound, 8, waveTop + waveH - 9);
    }

    // grille de tempo : temps (fins), mesures (plus marquées, numérotées quand la place le permet)
    if (t.tempo) {
      const beatPx = (60 / t.tempo.bpm) * pxPerSec;
      const barPx = beatPx * t.tempo.beats;
      if (barPx >= 6) {
        const showBeats = beatPx >= 7;
        const labelEvery = Math.max(1, Math.pow(2, Math.ceil(Math.log2(Math.max(1, 34 / barPx)))));
        g.font = `600 11.5px ${FONT}`;
        g.textBaseline = 'alphabetic';
        for (const b of beatsBetween(v.start, v.end, t.tempo)) {
          if (!b.downbeat && !showBeats) continue;
          const x = Math.round(X(b.time)) + 0.5;
          g.fillStyle = b.downbeat ? 'rgba(164, 139, 255, 0.28)' : 'rgba(255, 255, 255, 0.07)';
          g.fillRect(x - 0.5, waveTop, 1, waveH);
          if (b.downbeat) {
            const bar = barBeat(b.index, t.tempo).bar;
            if (((bar - 1) % labelEvery + labelEvery) % labelEvery === 0) {
              g.fillStyle = 'rgba(164, 139, 255, 0.75)';
              g.fillText(String(bar), x + 3, waveTop + waveH - 5);
            }
          }
        }
      }
    }

    // cues : un trait discret sur la waveform, et la cue elle-même sur la ligne de son type
    const sel = getState().selectedCue;
    gl.textBaseline = 'middle';
    gl.font = `560 ${laneH < 28 ? 12.5 : laneH < 42 ? 13.5 : 14.5}px ${FONT}`;
    lanes.forEach((lane, i) => {
      const col = lane.type?.color ?? '#888888';
      const y = Math.round(i * laneH);
      const b = Math.round((i + 1) * laneH);
      gl.fillStyle = '#1c1c24';
      gl.fillRect(0, y, w, 1);
      lane.cues.forEach((cue, k) => {
        const x = Math.round(X(cue.time));
        const nextX = k + 1 < lane.cues.length ? X(lane.cues[k + 1].time) : Infinity;
        const fadeW = cue.fade * pxPerSec;
        if (x > w || (nextX < 0 && x + fadeW < 0)) return;
        const past = cue.time <= rawPos;
        const fading = past && cue.fade > 0 && rawPos < cue.time + cue.fade;
        const selected = cue.id === sel;
        g.fillStyle = gl.fillStyle = col;
        g.globalAlpha = selected ? 1 : cue.id === hover.current ? 0.9 : past ? 0.3 : 0.5;
        g.fillRect(x, waveTop, selected ? 2 : 1, waveH);
        g.globalAlpha = 1;
        if (selected) {
          gl.globalAlpha = 0.16;
          gl.fillRect(x, y + 1, Math.min(nextX, w) - x, b - y - 1);
        }
        if (cue.fade > 0) {
          gl.globalAlpha = past && !fading ? 0.12 : 0.28;
          gl.beginPath();
          gl.moveTo(x, y + 1);
          gl.lineTo(x + fadeW, b);
          gl.lineTo(x, b);
          gl.fill();
          if (fading) {
            gl.globalAlpha = 1;
            gl.fillRect(x, y + 1, (rawPos - cue.time) * pxPerSec, b - y - 1);
          }
        }
        gl.globalAlpha = past && !fading && !selected ? 0.45 : 1;
        gl.fillRect(x, y + 1, selected ? 6 : 3, b - y - 1);
        gl.globalAlpha = 1;
        const room = Math.min(nextX, w) - x - 14;
        if (room < 30 || x + 9 + room < 0) return;
        gl.fillStyle = fading || selected ? '#ffffff' : !cue.label ? '#5c5c68' : past ? '#888894' : '#f2f2f5';
        const text = wrap(gl, cue.label || T.noName, room, laneH >= 42);
        text.forEach((line, n) => gl.fillText(line, x + 9, (y + b) / 2 + 1 + (n - (text.length - 1) / 2) * 17));
      });
    });

    // place libre sous la dernière ligne : son bord
    const bottom = Math.round(laneH * lanes.length);
    if (lanes.length && bottom < lh - 1) {
      gl.fillStyle = '#1c1c24';
      gl.fillRect(0, bottom, w, 1);
    }

    // timecode entrant : deuxième tête de lecture (orange, pointillés) ; hors du morceau, une flèche au bord
    const tcs = tcInSeconds();
    if (tcs !== null) {
      const tp = tcs - trackStartSeconds(parseTc(t.tcStart, t.fps) ?? ZERO_TC, t.fps);
      const follow = !!getState().status?.tcIn.follow;
      const amber = '#f5a524';
      g.font = `700 11.5px ${FONT}`;
      g.textBaseline = 'middle';
      const end = t.duration || full.end;
      if (tp >= -0.001 && tp <= end + 0.001) {
        const tx = Math.round(X(tp)) + 0.5;
        if (tx >= -2 && tx <= w + 2) {
          g.strokeStyle = amber;
          g.globalAlpha = follow ? 1 : 0.85;
          g.lineWidth = 1.5;
          g.setLineDash([4, 3]);
          g.beginPath();
          g.moveTo(tx, waveTop);
          g.lineTo(tx, waveTop + waveH);
          g.stroke();
          g.setLineDash([]);
          gl.fillStyle = amber;
          for (let y = 3; y < lh; y += 7) gl.fillRect(tx - 1, y, 1.5, 4);
          // étiquette « TC » sous la règle
          g.fillStyle = amber;
          g.fillRect(tx - 11, waveTop + 2, 22, 15);
          g.fillStyle = '#1a1206';
          g.textAlign = 'center';
          g.fillText('TC', tx, waveTop + 10);
          g.textAlign = 'left';
          g.globalAlpha = 1;
        }
      } else {
        // timecode avant / après ce morceau
        const before = tp < 0;
        const label = before ? T.timeline.tcBefore : T.timeline.tcAfter;
        const tw = g.measureText(label).width + 14;
        const bx = before ? 6 : w - tw - 6;
        g.fillStyle = 'rgba(245, 165, 36, 0.16)';
        g.fillRect(bx, waveTop + 4, tw, 18);
        g.fillStyle = amber;
        g.fillText(label, bx + 7, waveTop + 13);
      }
    }

    // tête de lecture
    // (calée au bord gauche quand elle est au début : la tête reste entière)
    const px = Math.max(1, Math.round(X(pos)));
    if (px <= w + 2 && X(pos) >= -2) {
      g.fillStyle = gl.fillStyle = '#ffffff';
      g.fillRect(px - 1, 0, 2, h);
      gl.fillRect(px - 1, 0, 2, lh);
    }
    // pré-roll en cours : temps restant avant le début du média, à côté de la tête de lecture
    if (rawPos < 0 && px <= w) {
      const label = T.timeline.preRoll(-rawPos);
      g.font = `650 11.5px ${FONT}`;
      const tw = g.measureText(label).width;
      const bx = px + 8;
      const by = waveTop + 8;
      g.fillStyle = '#6b4aff';
      g.fillRect(bx, by, tw + 14, 20);
      g.fillStyle = '#ffffff';
      g.textBaseline = 'middle';
      g.fillText(label, bx + 7, by + 10.5);
    }

    // barre de zoom : la zone affichée, ses deux bords (à glisser) et la tête de lecture
    const zy = Math.round(zc.clientHeight / 2);
    const fx = (time: number) => ((time - full.start) / (full.end - full.start)) * w;
    const za = fx(v.start);
    const zw = Math.max(8, fx(v.end) - za);
    gz.fillStyle = '#25252f';
    gz.fillRect(za, zy - 2, zw, 4);
    gz.fillStyle = '#888894';
    gz.fillRect(za, zy - 5, 3, 10);
    gz.fillRect(za + zw - 3, zy - 5, 3, 10);
    gz.fillStyle = '#ffffff';
    gz.fillRect(fx(pos) - 1, zy - 4, 2, 8);
  });

  // ---------------------------------------------------------------- souris
  const local = (e: MouseEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - laneCanvas.current!.getBoundingClientRect().top };
  };

  const zoomGeom = () => {
    const t = currentTrack()!;
    const full = fullRange(t);
    const w = size.current.w;
    const v = view()!;
    const fx = (time: number) => ((time - full.start) / (full.end - full.start)) * w;
    const tx = (x: number) => full.start + (x / w) * (full.end - full.start);
    return { full, v, a: fx(v.start), b: fx(v.end), tx };
  };

  const onDown = (zone: Zone) => (e: MouseEvent) => {
    const t = currentTrack();
    // clic molette : pas de défilement automatique de Windows
    if (e.button === 1) e.preventDefault();
    const hand = e.button === 1 && zone !== 'zoom';
    if (!t || drag.current || (e.button !== 0 && !hand)) return;
    const { x, y } = local(e);
    userAt.current = performance.now();
    if (hand) {
      drag.current = { kind: 'hand', x: e.clientX, y: e.clientY, view: view()!, top: laneBox.current!.scrollTop };
      document.body.classList.add('hand');
    } else if (zone === 'zoom') {
      const z = zoomGeom();
      if (Math.abs(x - z.a) < 8) drag.current = { kind: 'zoom-a' };
      else if (Math.abs(x - z.b) < 8) drag.current = { kind: 'zoom-b' };
      else if (x > z.a && x < z.b) drag.current = { kind: 'zoom-pan', grab: z.tx(x), view: z.v };
      else {
        // clic hors de la zone : on la centre là
        const span = z.v.end - z.v.start;
        const c = z.tx(x);
        setView({ start: c - span / 2, end: c + span / 2 });
        drag.current = { kind: 'zoom-pan', grab: c, view: view()! };
      }
    } else {
      const id = zone === 'lanes' ? cueAt(x, y) : null;
      const cue = id ? t.cues.find((c) => c.id === id) : undefined;
      if (cue && isLocked(cue)) {
        // type verrouillé : sélection seulement
        setState({ selectedCue: cue.id });
        return;
      }
      if (cue) {
        setState({ selectedCue: cue.id });
        drag.current = { kind: 'cue', id: cue.id, grab: timeAt(x) - cue.time, moved: false, startX: x };
      } else if (e.altKey && videoWaveShown(t)) {
        drag.current = { kind: 'video', grab: timeAt(x), offset: t.videoOffset };
      } else {
        scrubTo(snapToFrame(t, timeAt(x)));
        drag.current = { kind: 'seek' };
      }
    }
    const c = e.currentTarget as HTMLCanvasElement;
    if (drag.current?.kind === 'zoom-pan') c.style.cursor = 'grabbing';
    else if (drag.current?.kind === 'cue') c.style.cursor = 'grabbing';
    else if (drag.current?.kind === 'video') c.style.cursor = 'ew-resize';
    const move = (ev: MouseEvent) => onDrag(ev);
    const up = (ev: MouseEvent) => {
      if (ev.button !== e.button) return;
      document.body.classList.remove('hand');
      if (drag.current?.kind === 'seek') endScrub();
      drag.current = null;
      c.style.cursor = '';
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  const onDrag = (e: MouseEvent) => {
    const d = drag.current;
    const t = currentTrack();
    if (!d || !t) return;
    const { x } = local(e);
    userAt.current = performance.now();
    if (d.kind === 'seek') scrubTo(snapToFrame(t, timeAt(Math.max(0, Math.min(size.current.w, x)))));
    else if (d.kind === 'cue') {
      if (!d.moved && Math.abs(x - d.startX) < 3) return;
      d.moved = true;
      // aimantation sur les temps (Maj : position libre, à l'image)
      const time = Math.max(0, Math.min(t.duration || fullRange(t).end, snapCueTime(t, timeAt(x) - d.grab, e.shiftKey)));
      updateCue(d.id, { time }, `move:${d.id}`);
      // option « déplacer la lecture avec la cue » (sauf Ctrl / Alt)
      if (!isPlaying() && !e.ctrlKey && !e.altKey) api.engine({ t: 'seek', position: time });
    } else if (d.kind === 'hand') {
      // le point saisi reste sous la main ; les lignes suivent aussi en hauteur, quand elles dépassent
      const dt = ((d.x - e.clientX) / size.current.w) * (d.view.end - d.view.start);
      setView({ start: d.view.start + dt, end: d.view.end + dt });
      laneBox.current!.scrollTop = d.top + d.y - e.clientY;
    } else if (d.kind === 'video') {
      // à l'image près
      const fps = realFps(t.fps);
      const offset = Math.round((d.offset + timeAt(x) - d.grab) * fps) / fps;
      if (offset !== t.videoOffset) updateTrack(t.id, (x) => ({ ...x, videoOffset: offset }), `voff:${t.id}`);
    } else {
      const z = zoomGeom();
      if (d.kind === 'zoom-pan') {
        const dt = z.tx(x) - d.grab;
        setView({ start: d.view.start + dt, end: d.view.end + dt });
      } else if (d.kind === 'zoom-a') setView({ start: Math.min(z.tx(x), z.v.end - 0.5), end: z.v.end });
      else setView({ start: z.v.start, end: Math.max(z.tx(x), z.v.start + 0.5) });
    }
  };

  const onMove = (zone: Zone) => (e: MouseEvent) => {
    if (drag.current || !currentTrack()) return;
    const c = e.currentTarget as HTMLCanvasElement;
    const { x, y } = local(e);
    const inZoom = zone === 'zoom';
    const id = zone === 'lanes' ? cueAt(x, y) : null;
    hover.current = id;
    const hovered = id ? currentTrack()!.cues.find((c) => c.id === id) : undefined;
    let cursor = id ? (hovered && isLocked(hovered) ? 'pointer' : 'grab') : e.altKey && videoWaveShown(currentTrack()!) ? 'ew-resize' : 'default';
    if (inZoom) {
      // poignées : zoom ; zone : déplacer la vue ; ailleurs : centrer la vue au clic
      const z = zoomGeom();
      cursor = Math.abs(x - z.a) < 8 || Math.abs(x - z.b) < 8 ? 'ew-resize' : x > z.a && x < z.b ? 'grab' : 'pointer';
    }
    c.style.cursor = cursor;
    // nom entier d'une cue trop serrée pour l'afficher
    c.title = hovered ? `${hovered.label || T.noName}, ${formatTcAt(hovered.time, currentTrack()!.tcStart, currentTrack()!.fps)}` : '';
  };

  const onWheel = (e: WheelEvent) => {
    const t = currentTrack();
    if (!t) return;
    e.preventDefault();
    userAt.current = performance.now();
    const v = view()!;
    const span = v.end - v.start;
    const { x } = local(e);
    const dx = e.shiftKey ? e.deltaY : e.deltaX;
    const dy = e.shiftKey ? 0 : e.deltaY;
    if (Math.abs(dx) > Math.abs(dy)) {
      const dt = (dx / size.current.w) * span;
      setView({ start: v.start + dt, end: v.end + dt });
    } else {
      // durée bornée avant de placer la vue : en butée de zoom, rien ne bouge
      // (sinon la vue glissait vers le pointeur à chaque cran de molette)
      const full = fullRange(t);
      const next = Math.min(full.end - full.start, Math.max(minSpan(t), span * Math.exp(dy * (e.ctrlKey ? 0.02 : 0.004))));
      if (Math.abs(next - span) < 1e-9) return;
      const at = timeAt(x);
      const start = at - ((at - v.start) / span) * next;
      setView({ start, end: start + next });
    }
  };

  const onDbl = (zone: Zone) => (e: MouseEvent) => {
    const { x, y } = local(e);
    if (zone === 'zoom') {
      // double-clic sur la barre : tout le morceau
      const t = currentTrack();
      if (t) views.delete(t.id);
      return;
    }
    const id = zone === 'lanes' ? cueAt(x, y) : null;
    const cue = id ? currentTrack()?.cues.find((c) => c.id === id) : undefined;
    if (cue) setState({ selectedCue: cue.id, editingCue: isLocked(cue) ? null : cue.id });
  };

  const on = (zone: Zone) => ({ onMouseDown: onDown(zone), onMouseMove: onMove(zone), onDblClick: onDbl(zone), onWheel, onMouseLeave: () => (hover.current = null) });
  return (
    <div class="timeline">
      <div class="tl-wave">
        <button class="tl-types" title={T.timeline.typesHint} onClick={() => setState({ typesOpen: true })}>
          <span class="tl-types-long">{T.timeline.types}</span>
          <span class="tl-types-short">…</span>
        </button>
        <canvas ref={canvas} {...on('wave')} />
      </div>
      <div class="tl-lanes" ref={laneBox}>
        <div class="tl-heads">
          {lanes.map((l, i) =>
            l.type ? (
              <button
                key={l.type.id}
                class="tl-head"
                style={{ '--c': l.type.color, height: `${laneH}px` }}
                disabled={!track}
                title={T.timeline.addCue(l.type.name, i < 9 ? i + 1 : null)}
                onContextMenu={(e) => (e.preventDefault(), setState({ typesOpen: true }))}
                onClick={() => addCue(l.type!.id, playPosition())}
              >
                <b>{i < 9 ? i + 1 : ''}</b>
                <span class="tl-name">{l.type.name}</span>
                {l.type.locked && <IconLock size={12} />}
              </button>
            ) : (
              <div key="?" class="tl-head" style={{ '--c': '#888888', height: `${laneH}px` }} title={T.timeline.orphans}>
                <b />
                <span class="tl-name muted">{T.noType}</span>
              </div>
            ),
          )}
        </div>
        <canvas ref={laneCanvas} style={{ height: `${lanesH}px` }} {...on('lanes')} />
      </div>
      <canvas class="tl-zoom" ref={zoomCanvas} {...on('zoom')} />
    </div>
  );
}

/** Waveform du son de la vidéo affichée sur la timeline. */
function videoWaveShown(t: Track): boolean {
  const s = getState();
  return s.videoWave && !!t.video && !!s.videoAudio[t.video]?.peaks;
}
