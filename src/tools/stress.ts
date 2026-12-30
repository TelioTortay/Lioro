// Banc de stress (sans interface audio) : opérations aléatoires en grand nombre et entrées corrompues, pour
// chercher instabilités et bugs. Reproductible : même graine, mêmes essais.
//   node scripts/build.mjs && node dist/tools/stress.js [graine] [--long]
// « ÉCHEC » : une règle est cassée (plantage, valeur non finie, timecode faux…). « CONSTAT » : comportement
// discutable, à examiner.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decodeLtc, LtcStreamDecoder } from '../audio/ltc';
import { SlotRenderer, type RenderContext } from '../audio/render';
import { Transport } from '../audio/transport';
import { collectShow, resolveMoved } from '../main/files';
import { CommonClock } from '../shared/clock';
import { importCuesCsv } from '../shared/cuecsv';
import { defaultSettings, newShow, newTrack, sanitizeShow } from '../shared/defaults';
import { planMtc } from '../shared/mtc';
import { decodeOsc, encodeOsc, parseOscText } from '../shared/osc';
import { computePeaks, slicePeaks } from '../shared/peaks';
import { scrubPosition } from '../shared/scrub';
import { followStep, MtcReader, TcClock } from '../shared/tcin';
import { formatTc, framesToTc, parseTc, realFps, tcToFrames } from '../shared/timecode';
import type { FrameRate, Show } from '../shared/types';

const args = process.argv.slice(2);
const SEED = Number(args.find((a) => /^\d+$/.test(a)) ?? Date.now() % 1_000_000);
const LONG = args.includes('--long');
const SCALE = LONG ? 5 : 1;

let failures = 0;
let findings = 0;
let passes = 0;
function ok(name: string, detail = ''): void {
  passes++;
  console.log(`✓ ${name}${detail ? ` — ${detail}` : ''}`);
}
function fail(name: string, detail: string): void {
  failures++;
  console.log(`✗ ÉCHEC ${name} — ${detail}`);
}
function finding(name: string, detail: string): void {
  findings++;
  console.log(`! CONSTAT ${name} — ${detail}`);
}
function expect(name: string, cond: boolean, detail = ''): void {
  if (cond) ok(name, detail);
  else fail(name, detail);
}
/** Exécute `fn` en attrapant toute exception (un plantage est un échec). */
function guard<T>(name: string, fn: () => T): T | undefined {
  try {
    return fn();
  } catch (e) {
    fail(name, `exception : ${(e as Error).stack?.split('\n').slice(0, 3).join(' | ')}`);
    return undefined;
  }
}

function mulberry(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const R = mulberry(SEED);
const ri = (a: number, b: number) => a + Math.floor(R() * (b - a + 1));
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(R() * xs.length)];
const FPS: FrameRate[] = [24, 25, 29.97, 30];

console.log(`Banc de stress Lioro — graine ${SEED}${LONG ? ' (long)' : ''}\n`);

// ================================================================ timecode : 24 h complètes, chaque cadence

for (const fps of FPS) {
  const day = fps === 29.97 ? 24 * 6 * 17982 : 24 * 3600 * fps;
  let bad = -1;
  for (let f = 0; f < day; f++) {
    const tc = framesToTc(f, fps);
    if (tcToFrames(tc, fps) !== f || parseTc(formatTc(tc, fps), fps) === null) {
      bad = f;
      break;
    }
  }
  expect(`timecode ${fps} i/s : les ${day} images d'une journée font l'aller-retour`, bad < 0, bad >= 0 ? `image ${bad}` : '');
  const wrap = framesToTc(day + 5, fps);
  expect(`timecode ${fps} i/s : passage de minuit`, tcToFrames(wrap, fps) === 5, formatTc(wrap, fps));
}
{
  let crashes = 0;
  let accepted = 0;
  const alphabet = '0123456789:;.,- \tabc\u00e9\u0000';
  for (let i = 0; i < 20000 * SCALE; i++) {
    const s = Array.from({ length: ri(0, 14) }, () => pick(alphabet.split(''))).join('');
    try {
      const tc = parseTc(s, pick(FPS));
      if (tc) {
        accepted++;
        if (![tc.h, tc.m, tc.s, tc.f].every((v) => Number.isInteger(v) && v >= 0)) crashes++;
      }
    } catch {
      crashes++;
    }
  }
  expect('timecode : 20 000 textes aléatoires lus sans erreur', crashes === 0, `${accepted} acceptés`);
}

// ================================================================ moteur : transport + rendu audio/LTC

interface RunResult {
  nonFinite: number;
  overRange: number;
  ltcChecked: number;
  ltcWrong: number;
  ltcWorst: number;
  audioChecked: number;
  audioWrong: number;
  pausedNoise: number;
  outOfBounds: number;
  seekClicks: number;
  maxStep: number;
  dropouts: number;
  ops: number;
}

/**
 * Lecture simulée : `seconds` de rendu en buffers de `block` images, avec des opérations aléatoires (lecture,
 * pause, déplacements, sauts hors bornes), une horloge d'interface qui dérive et des rappels irréguliers.
 * Le média est une rampe (gauche / droite donne l'échantillon joué) : on vérifie que l'audio joué et le LTC
 * émis correspondent à la position, image par image.
 */
function engineRun(fps: FrameRate, block: number, seconds: number, opRate: number, preRoll: number, tcStart: string): RunResult {
  const sr = 48000;
  const N = sr * 40;
  const pcm = new Float32Array(N * 2);
  for (let i = 0; i < N; i++) {
    pcm[2 * i] = 0.25 + 0.5 * (i / N);
    pcm[2 * i + 1] = 0.25;
  }
  const tr = new Transport();
  tr.min = -preRoll;
  tr.max = N / sr;
  const t0 = 2_000_000;
  tr.seek(0, t0);
  const startFrame = tcToFrames(parseTc(tcStart, fps)!, fps);
  const ctx: RenderContext = {
    transport: tr, pcm, sampleRate: sr, tcStartFrame: startFrame, fps, offsetFrames: 0, outGain: 1, audio: 'stereo',
    ltcAmp: 0.5, whenPaused: 'stop', hasTrack: true, tempo: null, clickAmp: 0,
  };
  const r = new SlotRenderer(['left', 'right', 'ltc'], sr, fps, true);
  const total = Math.floor(seconds * sr);
  const L = new Float32Array(total);
  const Rt = new Float32Array(total);
  const ltc = new Float32Array(total);
  /** Échantillon du média joué à chaque échantillon de sortie (NaN : rien ou pré-roll). */
  const idxAt = new Float64Array(total).fill(NaN);
  const res: RunResult = { nonFinite: 0, overRange: 0, ltcChecked: 0, ltcWrong: 0, ltcWorst: 0, audioChecked: 0, audioWrong: 0, pausedNoise: 0, outOfBounds: 0, seekClicks: 0, maxStep: 0, dropouts: 0, ops: 0 };
  const drift = 1 + (R() - 0.5) * 4e-4; // ±200 ppm
  let pausedSince = -1;
  let prevL = 0;
  let jumpAt = -1;
  for (let off = 0; off < total; off += block) {
    const n = Math.min(block, total - off);
    const ideal = t0 + (off / sr) * 1000 * drift;
    // rappel irrégulier : gigue, et de temps en temps un processus occupé (rappel très en retard)
    const late = R() < 0.002 ? 30 + R() * 120 : 0;
    const playoutAt = ideal + (R() - 0.5) * 4 + late;
    const nowMs = playoutAt - 20;
    if (R() < opRate) {
      res.ops++;
      const k = R();
      if (k < 0.3) {
        if (tr.playing) tr.pause(nowMs);
        else tr.play(nowMs);
      } else if (k < 0.75) {
        // hors bornes de temps en temps : le transport doit borner
        tr.seek(R() < 0.15 ? (R() - 0.5) * 200 : -preRoll + R() * (tr.max + preRoll), nowMs);
        jumpAt = off;
      } else {
        tr.seek(tr.position(nowMs) + (R() - 0.5) * 2, nowMs);
        jumpAt = off;
      }
    }
    const p = tr.position(nowMs);
    if (!tr.playing && (p < tr.min - 1e-9 || p > tr.max + 1e-9)) res.outOfBounds++;
    const buf = new Float32Array(n * 3);
    const startIdx = r.position;
    r.render(buf, 3, n, playoutAt, ctx);
    const endIdx = r.position;
    const playing = tr.playing;
    for (let i = 0; i < n; i++) {
      const l = buf[3 * i];
      const rr = buf[3 * i + 1];
      const lt = buf[3 * i + 2];
      if (!Number.isFinite(l) || !Number.isFinite(rr) || !Number.isFinite(lt)) res.nonFinite++;
      if (Math.abs(l) > 1.0001 || Math.abs(rr) > 1.0001 || Math.abs(lt) > 1.0001) res.overRange++;
      L[off + i] = l;
      Rt[off + i] = rr;
      ltc[off + i] = lt;
      const step = Math.abs(l - prevL);
      if (step > res.maxStep) res.maxStep = step;
      if (step > 0.05 && off - jumpAt < block * 2) res.seekClicks++;
      prevL = l;
    }
    if (playing && startIdx !== null && endIdx !== null && Math.round((endIdx - startIdx) * sr) === n) {
      for (let i = 0; i < n; i++) idxAt[off + i] = startIdx * sr + i;
    }
    if (!playing) {
      if (pausedSince < 0) pausedSince = off;
      // 20 ms après la pause : plus de son
      if (off - pausedSince > sr * 0.02) for (let i = 0; i < n; i++) if (Math.abs(buf[3 * i]) > 1e-4) res.pausedNoise++;
    } else pausedSince = -1;
  }
  // audio : l'échantillon joué (rampe) est bien celui de la position
  const fadeLen = Math.ceil(0.006 * sr) + 1; // fondu croisé après un déplacement : deux positions mélangées
  for (let s = fadeLen; s < total; s += 97) {
    const idx = idxAt[s];
    if (!Number.isFinite(idx) || idx < 0 || idx >= N || Rt[s] < 0.2) continue;
    if (idxAt[s - fadeLen] !== idx - fadeLen) continue;
    res.audioChecked++;
    const heard = ((L[s] / Rt[s] - 1) / 2) * N;
    if (Math.abs(heard - idx) > 2) res.audioWrong++;
  }
  // LTC : chaque trame décodée porte l'image de la position où elle commence
  const rf = realFps(fps);
  const day = fps === 29.97 ? 24 * 6 * 17982 : 24 * 3600 * fps;
  const frameLen = Math.round(sr / rf);
  const frames = decodeLtc(ltc, sr, fps);
  let lastGood = -1;
  for (const fr of frames) {
    const s = fr.start;
    if (s + frameLen >= total) continue;
    const a = idxAt[s];
    const b = idxAt[s + frameLen];
    if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(b - a - frameLen) > 1) continue;
    res.ltcChecked++;
    const exp = startFrame + (a / sr) * rf;
    let err = tcToFrames(fr.tc, fps) - exp;
    err = ((((err + day / 2) % day) + day) % day) - day / 2;
    res.ltcWorst = Math.max(res.ltcWorst, Math.abs(err));
    if (Math.abs(err) > 0.1) res.ltcWrong++;
    if (lastGood >= 0 && s - lastGood > frameLen * 1.6 && s - lastGood < frameLen * 3 && Number.isFinite(idxAt[lastGood]) && Math.abs(idxAt[s] - idxAt[lastGood] - (s - lastGood)) < 2) res.dropouts++;
    lastGood = s;
  }
  return res;
}

{
  const runs = 8 * SCALE;
  for (let k = 0; k < runs; k++) {
    const fps = FPS[k % 4];
    const block = pick([64, 128, 256, 480, 512, 1024, 2048]);
    const preRoll = pick([0, 0, 2, 5]);
    const tcStart = k % 4 === 3 ? '23:59:50:00' : pick(['00:00:00:00', '01:00:00:00', '10:59:58:12']);
    const r = guard(`moteur ${fps} i/s`, () => engineRun(fps, block, 30, 0.02, preRoll, tcStart));
    if (!r) continue;
    const name = `moteur ${fps} i/s, buffer ${block}, pré-roll ${preRoll} s, départ ${tcStart}, ${r.ops} opérations`;
    const problems: string[] = [];
    if (r.nonFinite) problems.push(`${r.nonFinite} échantillons non finis`);
    if (r.overRange) problems.push(`${r.overRange} échantillons hors [-1, 1]`);
    if (r.outOfBounds) problems.push(`${r.outOfBounds} positions hors bornes`);
    if (r.audioWrong) problems.push(`${r.audioWrong}/${r.audioChecked} échantillons audio décalés`);
    if (r.ltcWrong) problems.push(`${r.ltcWrong}/${r.ltcChecked} trames LTC fausses (pire ${r.ltcWorst.toFixed(2)} image)`);
    if (r.pausedNoise) problems.push(`${r.pausedNoise} échantillons non muets en pause`);
    if (r.dropouts) problems.push(`${r.dropouts} trames LTC manquantes en lecture continue`);
    if (r.ltcChecked < 20) problems.push(`trop peu de trames LTC vérifiées (${r.ltcChecked})`);
    if (problems.length) fail(name, problems.join(', '));
    else ok(name, `${r.ltcChecked} trames LTC et ${r.audioChecked} échantillons audio exacts`);
    if (r.seekClicks) finding(`clic audio sur un déplacement en lecture (${fps} i/s)`, `${r.seekClicks} sauts de plus de 0,05 juste après un déplacement (saut max ${r.maxStep.toFixed(2)})`);
  }
}

// lecture longue sans aucune opération : continuité du LTC (drop-frame, minuit), pas de dérive
for (const fps of FPS) {
  const r = guard(`lecture longue ${fps}`, () => {
    const sr = 48000;
    const tr = new Transport();
    tr.min = 0;
    tr.max = 100000;
    const t0 = 3_000_000;
    tr.seek(0, t0);
    tr.play(t0);
    const ctx: RenderContext = {
      transport: tr, pcm: null, sampleRate: sr, tcStartFrame: tcToFrames(parseTc('23:58:58:00', fps)!, fps), fps, offsetFrames: 0, outGain: 1,
      audio: 'stereo', ltcAmp: 0.5, whenPaused: 'stop', hasTrack: true, tempo: null, clickAmp: 0,
    };
    const rend = new SlotRenderer(['ltc'], sr, fps, true);
    const seconds = 150 * SCALE;
    const total = sr * seconds;
    const out = new Float32Array(total);
    for (let off = 0; off < total; off += 512) {
      const buf = new Float32Array(512);
      rend.render(buf, 1, 512, t0 + (off / sr) * 1000 * 1.0001, ctx);
      out.set(buf.subarray(0, Math.min(512, total - off)), off);
    }
    const frames = decodeLtc(out, sr, fps);
    let breaks = 0;
    for (let i = 1; i < frames.length; i++) {
      const a = tcToFrames(frames[i - 1].tc, fps);
      const b = tcToFrames(frames[i].tc, fps);
      const day = fps === 29.97 ? 24 * 6 * 17982 : 24 * 3600 * fps;
      if ((b - a + day) % day !== 1) breaks++;
    }
    return { frames: frames.length, expected: Math.floor(seconds * realFps(fps)), breaks, last: frames.length ? formatTc(frames[frames.length - 1].tc, fps) : '-' };
  });
  if (r) expect(`LTC ${fps} i/s : ${150 * SCALE} s d'affilée en passant minuit`, r.breaks === 0 && r.frames >= r.expected - 2, `${r.frames}/${r.expected} trames, ${r.breaks} ruptures, dernière ${r.last}`);
}

// ================================================================ LTC entrant : bruit, niveau, vitesse

{
  const sr = 48000;
  // bruit seul : aucune trame inventée
  const dec = new LtcStreamDecoder(sr);
  let ghosts = 0;
  for (let k = 0; k < 60 * SCALE; k++) {
    const x = new Float32Array(sr);
    const amp = pick([0.001, 0.05, 0.5, 1]);
    for (let i = 0; i < sr; i++) x[i] = (R() * 2 - 1) * amp;
    ghosts += guard('LTC entrant : bruit', () => dec.push(x).length) ?? 0;
  }
  expect(`LTC entrant : ${60 * SCALE} s de bruit blanc, aucune trame inventée`, ghosts === 0, `${ghosts} trames`);
}
for (const fps of FPS) {
  const sr = 48000;
  // LTC propre rendu par le moteur, puis abîmé : bruit, niveau qui varie, vitesse ±8 %, morceaux de taille variable
  const tr = new Transport();
  tr.max = 1000;
  const t0 = 1_000_000;
  tr.seek(0, t0);
  tr.play(t0);
  const ctx: RenderContext = {
    transport: tr, pcm: null, sampleRate: sr, tcStartFrame: tcToFrames({ h: 5, m: 0, s: 0, f: 0 }, fps), fps, offsetFrames: 0, outGain: 1,
    audio: 'stereo', ltcAmp: 0.5, whenPaused: 'stop', hasTrack: true, tempo: null, clickAmp: 0,
  };
  const rend = new SlotRenderer(['ltc'], sr, fps, true);
  const secs = 20;
  const clean = new Float32Array(sr * secs);
  for (let off = 0; off < clean.length; off += 512) {
    const buf = new Float32Array(512);
    rend.render(buf, 1, 512, t0 + (off / sr) * 1000, ctx);
    clean.set(buf.subarray(0, Math.min(512, clean.length - off)), off);
  }
  for (const speed of [0.92, 1, 1.08]) {
    const n = Math.floor(clean.length / speed);
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const p = i * speed;
      const j = Math.floor(p);
      const v = j + 1 < clean.length ? clean[j] + (clean[j + 1] - clean[j]) * (p - j) : 0;
      const gain = 0.1 + 0.9 * (0.5 + 0.5 * Math.sin(i / sr));
      x[i] = v * gain + (R() * 2 - 1) * 0.02;
    }
    const dec = new LtcStreamDecoder(sr);
    const got: { tc: number }[] = [];
    let at = 0;
    while (at < n) {
      const len = ri(1, 4096);
      const out = guard('LTC entrant abîmé', () => dec.push(x.subarray(at, Math.min(n, at + len)))) ?? [];
      for (const f of out) got.push({ tc: tcToFrames(f.tc, fps) });
      at += len;
    }
    let seqBreaks = 0;
    for (let i = 1; i < got.length; i++) if (got[i].tc !== got[i - 1].tc + 1) seqBreaks++;
    const exp = Math.floor(secs * realFps(fps));
    expect(`LTC entrant ${fps} i/s, vitesse ×${speed}, bruit et niveau variable`, got.length >= exp * 0.97 && seqBreaks <= 1, `${got.length}/${exp} trames, ${seqBreaks} ruptures`);
  }
}

// ================================================================ Follow TC : gigue, pertes, sauts

{
  type Ev = { t: number; tc: number | null };
  const scenarios: { name: string; fps: FrameRate; events: (rf: number) => Ev[] }[] = [];
  const run = (from: number, to: number, startTc: number, rf: number, jitter: number, loss: number): Ev[] => {
    const out: Ev[] = [];
    for (let k = 0; (k * 1000) / rf < to - from; k++) {
      if (R() < loss) continue;
      out.push({ t: from + (k * 1000) / rf + R() * jitter, tc: startTc + k / rf });
    }
    return out;
  };
  for (const fps of FPS) {
    scenarios.push({ name: `TC stable, gigue 6 ms, 5 % de pertes (${fps} i/s)`, fps, events: (rf) => run(0, 8000, 3610, rf, 6, 0.05) });
    scenarios.push({
      name: `TC qui saute en avant puis en arrière (${fps} i/s)`, fps,
      events: (rf) => [...run(0, 3000, 3610, rf, 3, 0.02), ...run(3000, 6000, 3625, rf, 3, 0.02), ...run(6000, 9000, 3605, rf, 3, 0.02)],
    });
    scenarios.push({ name: `TC qui s'arrête puis reprend (${fps} i/s)`, fps, events: (rf) => [...run(0, 3000, 3610, rf, 3, 0), ...run(5000, 8000, 3613, rf, 3, 0)] });
    scenarios.push({ name: `TC hors du morceau (${fps} i/s)`, fps, events: (rf) => [...run(0, 2000, 3500, rf, 3, 0), ...run(2000, 4000, 3700, rf, 3, 0)] });
  }
  for (const sc of scenarios) {
    const rf = realFps(sc.fps);
    const tr = new Transport();
    tr.min = 0;
    tr.max = 60;
    const clock = new TcClock();
    const trackStart = 3600;
    const ev = sc.events(rf).sort((a, b) => a.t - b.t);
    let e = 0;
    let seeks = 0;
    let worst = 0;
    let bad = 0;
    let steadySeeks = 0;
    let lastJump = 0;
    let prevTc: number | null = null;
    for (let t = 0; t < (ev[ev.length - 1]?.t ?? 0) + 1000; t += 2) {
      // TC disparu : l'arrêt du suivi qui en découle n'est pas une « chasse »
      if (e > 0 && e < ev.length && t - ev[e - 1].t > 200 && ev[e].t > t) lastJump = t;
      while (e < ev.length && ev[e].t <= t) {
        const tc = ev[e].tc!;
        // saut de timecode, ou reprise après un silence : nouveau régime
        if (prevTc !== null && (Math.abs(tc - prevTc) > 0.5 || (e > 0 && ev[e].t - ev[e - 1].t > 200))) lastJump = t;
        prevTc = tc;
        clock.update(Math.round(tc * rf), sc.fps, ev[e].t);
        e++;
      }
      const snap = clock.snapshot(t);
      const a = followStep({ tc: snap, trackStart, playing: tr.playing, position: tr.position(t), min: tr.min, max: tr.max, tol: 1.5 / rf });
      if (a.act !== 'none') {
        seeks++;
        if (t - lastJump > 600) steadySeeks++;
        if (a.act === 'pause') {
          tr.pause(t);
          tr.seek(a.pos, t);
        } else {
          tr.seek(a.pos, t);
          if (a.act === 'play') tr.play(t);
        }
      }
      const p = tr.position(t);
      if (p < tr.min - 1e-9 || p > tr.max + 1e-6) bad++;
      if (snap?.running && t - lastJump > 600) {
        const target = snap.seconds - trackStart;
        if (target > 0.5 && target < tr.max - 0.5) worst = Math.max(worst, Math.abs(p - target) * rf);
      }
    }
    if (bad) fail(`Follow TC : ${sc.name}`, `${bad} positions hors du morceau`);
    else if (worst > 2) fail(`Follow TC : ${sc.name}`, `écart de ${worst.toFixed(2)} images en régime établi`);
    else if (steadySeeks > 2) finding(`Follow TC : ${sc.name}`, `${steadySeeks} recalages en régime établi (« chasse »)`);
    else ok(`Follow TC : ${sc.name}`, `écart max ${worst.toFixed(2)} image, ${seeks} actions`);
  }
}

// ================================================================ MTC sortant : rafales, à-coups de l'interface

{
  for (const fps of FPS) {
    const rf = realFps(fps);
    const start = tcToFrames({ h: 1, m: 0, s: 0, f: 0 }, fps);
    let nq: number | null = null;
    let clock = { position: 0, at: 0 };
    const sent: { data: number[]; at: number }[] = [];
    let now = 0;
    let stalls = 0;
    while (now < 20000 * SCALE) {
      // images de 16 ms, parfois un à-coup de 50 à 400 ms (page occupée)
      const stall = R() < 0.01;
      if (stall) stalls++;
      now += stall ? 50 + R() * 350 : 14 + R() * 4;
      if (now - clock.at > 250) clock = { position: now / 1000 + (R() - 0.5) * 0.004, at: now };
      const p = guard(`MTC ${fps}`, () => planMtc(nq, clock, start, fps, rf, now, 50));
      if (!p) break;
      nq = p.nextQ;
      sent.push(...p.sends);
    }
    let backwards = 0;
    let order = 0;
    let burst = 0;
    const qf = sent.filter((m) => m.data[0] === 0xf1);
    for (let i = 1; i < sent.length; i++) if (sent[i].at < sent[i - 1].at - 1e-9) backwards++;
    for (let i = 1; i < qf.length; i++) {
      const a = qf[i - 1].data[1] >> 4;
      const b = qf[i].data[1] >> 4;
      if (b !== (a + 1) % 8 && b !== 0) order++;
    }
    // après un à-coup : combien de quarter frames partent au même instant (rafale)
    const byAt = new Map<number, number>();
    for (const m of qf) byAt.set(m.at, (byAt.get(m.at) ?? 0) + 1);
    for (const c of byAt.values()) burst = Math.max(burst, c);
    const full = sent.filter((m) => m.data[0] === 0xf0).length;
    if (backwards || order) fail(`MTC ${fps} i/s avec ${stalls} à-coups`, `${backwards} envois dans le désordre, ${order} quarter frames hors séquence`);
    else ok(`MTC ${fps} i/s avec ${stalls} à-coups de la page`, `${qf.length} quarter frames dans l'ordre, ${full} full frames`);
    if (burst > 8) finding(`MTC ${fps} i/s : rafale après un à-coup`, `${burst} quarter frames envoyées au même instant`);
  }
}

// ================================================================ entrées corrompues

function randomJson(depth: number): unknown {
  const k = R();
  if (depth <= 0 || k < 0.35) {
    return pick<unknown>([null, true, false, 0, -1, 1e308, -1e308, 0.5, NaN, Infinity, '', 'x', '01:00:00:00', '99:99:99:99', '\u0000', 'é'.repeat(ri(0, 50)), ri(-1e6, 1e6), [], {}]);
  }
  if (k < 0.6) return Array.from({ length: ri(0, 6) }, () => randomJson(depth - 1));
  const keys = ['id', 'name', 'time', 'type', 'label', 'fade', 'note', 'tracks', 'cues', 'cueTypes', 'fps', 'tcStart', 'preRoll', 'duration', 'media', 'tempo', 'bpm', 'beats', 'offset', 'color', 'shape', 'osc', 'video', 'videoOffset', 'ltcFile', 'ltcChannel', 'tcSource', 'audio', 'currentTrackId', '__proto__', 'constructor'];
  const o: Record<string, unknown> = {};
  for (let i = 0; i < ri(0, 8); i++) o[pick(keys)] = randomJson(depth - 1);
  return o;
}

function validShowJson(): Show {
  const s = defaultSettings();
  const show = newShow('Essai');
  for (let i = 0; i < 3; i++) {
    const t = newTrack(`M${i}`, `/tmp/m${i}.wav`, s);
    t.cues = Array.from({ length: 5 }, (_, j) => ({ id: `c${i}${j}`, time: j * 2, type: 'lighting', label: `${j}`, fade: 0, note: '' }));
    show.tracks.push(t);
  }
  return show;
}

/** Mutation d'un show valide : valeurs remplacées par des valeurs étranges, à n'importe quelle profondeur. */
function mutate(v: unknown, rate: number): unknown {
  if (R() < rate) return randomJson(2);
  if (Array.isArray(v)) return v.map((x) => mutate(x, rate));
  if (v && typeof v === 'object') {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) if (R() > rate / 3) o[k] = mutate(x, rate);
    return o;
  }
  return v;
}

{
  let crashes = 0;
  const bad: Record<string, number> = {};
  const note = (k: string) => (bad[k] = (bad[k] ?? 0) + 1);
  const firstCrash: string[] = [];
  for (let i = 0; i < 20000 * SCALE; i++) {
    const raw = i % 2 ? randomJson(5) : mutate(validShowJson(), 0.08);
    // aller-retour par du texte JSON, comme un vrai fichier (1e400 devient Infinity, NaN devient null)
    const text = JSON.stringify(raw)?.replace(/1e\+308/g, '1e400') ?? 'null';
    let show: Show;
    try {
      show = sanitizeShow(JSON.parse(text));
    } catch (e) {
      crashes++;
      if (firstCrash.length < 3) firstCrash.push(`${(e as Error).message} :: ${text.slice(0, 160)}`);
      continue;
    }
    // ce que le reste de Lioro suppose d'un show lu
    const ids = new Set<string>();
    for (const t of show.tracks) {
      if (ids.has(t.id)) note('morceaux de même id');
      ids.add(t.id);
      if (!Number.isFinite(t.duration) || t.duration < 0) note('durée non finie ou négative');
      if (!Number.isFinite(t.preRoll) || t.preRoll < 0) note('pré-roll non fini ou négatif');
      if (!Number.isFinite(t.videoOffset)) note('décalage vidéo non fini');
      if (parseTc(t.tcStart, t.fps) === null) note('TC de départ illisible');
      if (typeof t.name !== 'string') note('nom de morceau non texte');
      const cids = new Set<string>();
      for (const c of t.cues) {
        if (!Number.isFinite(c.time)) note('temps de cue non fini');
        if (!Number.isFinite(c.fade) || c.fade < 0) note('fondu non fini ou négatif');
        if (typeof c.type !== 'string') note('type de cue non texte');
        if (typeof c.id !== 'string' || !c.id) note('id de cue non texte');
        else if (cids.has(c.id)) note('cues de même id');
        else cids.add(c.id);
      }
      for (let k = 1; k < t.cues.length; k++) if (t.cues[k].time < t.cues[k - 1].time) {
        note('cues non triées');
        break;
      }
    }
    const tids = new Set<string>();
    for (const c of show.cueTypes) {
      if (tids.has(c.id)) note('types de cue de même id');
      tids.add(c.id);
    }
    if (show.currentTrackId !== null && !show.tracks.some((t) => t.id === show.currentTrackId)) note('morceau courant inexistant');
  }
  expect(`show : ${20000 * SCALE} fichiers corrompus ou aléatoires ouverts sans plantage`, crashes === 0, firstCrash.join(' || '));
  const keys = Object.keys(bad);
  if (keys.length) finding('show : valeurs douteuses laissées passer à l’ouverture', keys.map((k) => `${k} (${bad[k]})`).join(', '));
  else ok('show : toutes les valeurs ouvertes sont cohérentes');
}

{
  // OSC entrant : paquets aléatoires, tronqués, mutés, bundles imbriqués
  let crashes = 0;
  let first = '';
  const valid = [
    encodeOsc({ address: '/lioro/track', args: [3] }),
    encodeOsc({ address: '/lioro/go', args: ['texte', { float: 1.5 }, true] }),
  ];
  const bundle = (inner: Buffer[]) => Buffer.concat([Buffer.from('#bundle\0'), Buffer.alloc(8), ...inner.flatMap((b) => { const n = Buffer.alloc(4); n.writeInt32BE(b.length); return [n, b]; })]);
  for (let i = 0; i < 50000 * SCALE; i++) {
    let b: Buffer;
    const k = R();
    if (k < 0.3) b = Buffer.from(Array.from({ length: ri(0, 64) }, () => ri(0, 255)));
    else if (k < 0.6) {
      b = Buffer.from(pick(valid));
      for (let j = 0; j < ri(1, 4); j++) b[ri(0, b.length - 1)] = ri(0, 255);
      b = b.subarray(0, ri(0, b.length));
    } else if (k < 0.8) {
      let x = pick(valid);
      for (let d = 0; d < ri(1, 40); d++) x = bundle([x]);
      b = Buffer.from(x);
      if (R() < 0.5) b.writeInt32BE(ri(-5, 1e6), 16);
    } else {
      b = Buffer.concat([Buffer.from('/a\0\0,'), Buffer.from(Array.from({ length: ri(0, 30) }, () => pick([...'ifdsSTFhNIb[]'].map((c) => c.charCodeAt(0))))), Buffer.alloc(ri(0, 12))]);
    }
    try {
      const out = decodeOsc(b);
      for (const m of out) if (typeof m.address !== 'string' || !Array.isArray(m.args)) throw new Error('message invalide');
    } catch (e) {
      crashes++;
      if (!first) first = `${(e as Error).message} :: ${b.toString('hex').slice(0, 80)}`;
    }
  }
  expect(`OSC entrant : ${50000 * SCALE} paquets corrompus décodés sans plantage`, crashes === 0, first);
  let textCrashes = 0;
  for (let i = 0; i < 20000 * SCALE; i++) {
    const s = Array.from({ length: ri(0, 40) }, () => pick([...'/ab "\\{}label12.,-\t\n'])).join('');
    try {
      const m = parseOscText(s);
      if (m) encodeOsc(m);
    } catch {
      textCrashes++;
    }
  }
  expect(`OSC sortant : ${20000 * SCALE} messages texte aléatoires lus et encodés sans plantage`, textCrashes === 0, `${textCrashes} plantages`);
}

{
  // MTC entrant : octets aléatoires et messages tronqués
  let crashes = 0;
  let wrong = 0;
  const r = new MtcReader();
  for (let i = 0; i < 100000 * SCALE; i++) {
    const k = R();
    const d = k < 0.5 ? [0xf1, ri(0, 255)] : k < 0.8 ? [0xf0, 0x7f, ri(0, 127), 1, 1, ri(0, 255), ri(0, 255), ri(0, 255), ri(0, 255), 0xf7].slice(0, ri(1, 10)) : Array.from({ length: ri(0, 12) }, () => ri(0, 255));
    try {
      const out = r.feed(d, i);
      if (out && (!Number.isFinite(out.frames) || out.frames < 0 || !FPS.includes(out.fps))) wrong++;
    } catch {
      crashes++;
    }
  }
  expect(`MTC entrant : ${100000 * SCALE} messages aléatoires sans plantage ni valeur absurde`, crashes === 0 && wrong === 0, `${crashes} plantages, ${wrong} valeurs absurdes`);
}

{
  // import CSV : texte aléatoire, guillemets cassés, colonnes manquantes, très gros fichier
  let crashes = 0;
  let first = '';
  let badOut = 0;
  const head = 'Song,Timecode,Type,Name,Fade,Notes';
  const cell = () => pick(['', 'Intro', '"a,b"', '"cassé', '01:00:05:10', '99:99:99:99', '1:2', 'Lighting', 'Pyro', 'Nouveau type', '-3', '1e400', 'é\u0000', '"""', '\r', ri(0, 99).toString()]);
  for (let i = 0; i < 5000 * SCALE; i++) {
    const rows = [R() < 0.9 ? head : Array.from({ length: ri(0, 6) }, cell).join(',')];
    for (let j = 0; j < ri(0, 30); j++) rows.push(Array.from({ length: ri(0, 8) }, cell).join(','));
    const text = rows.join(pick(['\n', '\r\n', '\r']));
    const show = validShowJson();
    try {
      const out = importCuesCsv(show, text, R() < 0.5 ? { createTracks: defaultSettings() } : { fallbackTrackId: show.tracks[0].id });
      if (!('error' in out)) {
        for (const t of out.show.tracks) for (const c of t.cues) if (!Number.isFinite(c.time) || !out.show.cueTypes.some((x) => x.id === c.type)) badOut++;
      }
    } catch (e) {
      crashes++;
      if (!first) first = `${(e as Error).message} :: ${JSON.stringify(text.slice(0, 120))}`;
    }
  }
  expect(`import CSV : ${5000 * SCALE} fichiers aléatoires importés sans plantage`, crashes === 0, first);
  if (badOut) finding('import CSV : cues douteuses créées', `${badOut} cues sans temps fini ou de type inconnu`);
  // gros fichier : 20 000 cues
  const big = [head, ...Array.from({ length: 20000 }, (_, i) => `M0,${formatTc(framesToTc(90000 + i * 7, 25), 25)},Lighting,Q${i},0,`)].join('\n');
  const t0 = performance.now();
  const out = guard('import CSV gros', () => importCuesCsv(validShowJson(), big, { createTracks: defaultSettings() }));
  const ms = performance.now() - t0;
  if (out && !('error' in out)) expect('import CSV : 20 000 cues', out.added === 20000 && ms < 3000, `${out.added} ajoutées en ${ms.toFixed(0)} ms`);
}

{
  // waveform : tailles extrêmes, silence, NaN dans le PCM
  let crashes = 0;
  let nanOut = 0;
  for (let i = 0; i < 300 * SCALE; i++) {
    const n = pick([0, 1, 2, 7, 199, 200, 201, 48000, ri(0, 100000)]);
    const l = new Float32Array(n);
    const r = new Float32Array(n);
    for (let k = 0; k < n; k++) {
      l[k] = R() < 0.001 ? NaN : (R() * 2 - 1) * pick([0, 1e-9, 0.5, 1, 4]);
      r[k] = l[k];
    }
    try {
      const p = computePeaks(l, r, pick([8000, 24000, 44100, 48000, 96000]));
      const s = slicePeaks(l, r, 1, 0, 0, n, Math.max(1, ri(1, 500)), ri(0, 50));
      for (const v of [...p, ...s]) if (!Number.isFinite(v)) nanOut++;
    } catch {
      crashes++;
    }
  }
  expect(`waveform : ${300 * SCALE} médias extrêmes (vides, NaN, saturés)`, crashes === 0 && nanOut === 0, `${crashes} plantages, ${nanOut} valeurs non finies`);
}

// ================================================================ horloge commune, tête de lecture à la souris

{
  let wall = 1_700_000_000_000;
  let perf = 0;
  const c = new CommonClock(() => perf, () => Math.floor(wall));
  let back = 0;
  let worst = 0;
  let last = c.now();
  for (let i = 0; i < 500000 * SCALE; i++) {
    const k = R();
    if (k < 0.0005) wall += R() * 3_600_000; // veille jusqu'à une heure
    else if (k < 0.0006) wall -= R() * 5000; // heure du système reculée
    else {
      const dt = R() * 20;
      wall += dt * (1 + 5e-5);
      perf += dt;
    }
    const t = c.now();
    worst = Math.max(worst, Math.abs(t - wall));
    if (t < last - 1e-6 && !(k < 0.0006 && k >= 0.0005)) back++;
    last = t;
  }
  expect('horloge commune : veilles et changements d’heure aléatoires', worst < 260, `écart max ${worst.toFixed(1)} ms, ${back} reculs hors changement d'heure`);
  if (back) finding('horloge commune : recul hors changement d’heure', `${back} fois`);
}
{
  let bad = 0;
  for (let i = 0; i < 100000; i++) {
    const s = R() < 0.1 ? null : { position: R() * 100, at: R() * 1e6, held: R() < 0.5 };
    const v = scrubPosition(s, R() * 100, R() < 0.5, R() * 1e6);
    if (v !== null && !Number.isFinite(v)) bad++;
  }
  expect('tête de lecture à la souris : 100 000 états aléatoires', bad === 0, `${bad} valeurs non finies`);
}

// ================================================================ fichiers : rassembler, médias déplacés

async function filesStress(): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lioro-stress-'));
  try {
    const src = path.join(dir, 'sources');
    fs.mkdirSync(path.join(src, 'a'), { recursive: true });
    fs.mkdirSync(path.join(src, 'b'), { recursive: true });
    const names = ['son.wav', 'Son.wav', 'été — ½.wav', 'a b.wav', 'x.WAV', '.cache.wav', 'trés long nom '.repeat(8) + '.wav'];
    const files: string[] = [];
    for (const n of names) for (const d of ['a', 'b']) {
      const f = path.join(src, d, n);
      fs.writeFileSync(f, Buffer.alloc(ri(10, 2000), ri(0, 255)));
      files.push(f);
    }
    const s = defaultSettings();
    const show = newShow('Show / spécial: *?');
    for (let i = 0; i < 40; i++) {
      const t = newTrack(`M${i}`, R() < 0.1 ? path.join(src, 'absent.wav') : pick(files), s);
      t.video = R() < 0.3 ? pick(files) : null;
      t.ltcFile = R() < 0.2 ? pick(files) : null;
      show.tracks.push(t);
    }
    const dest = path.join(dir, 'rassemblé');
    const out = await collectShow(show, dest);
    const again = await collectShow(show, dest); // deuxième fois au même endroit : rien à recopier
    const saved = sanitizeShow(JSON.parse(fs.readFileSync(out.file, 'utf8')));
    const mediaDir = path.join(dest, 'Médias');
    const copied = fs.readdirSync(mediaDir);
    const wrongContent = saved.tracks.filter((t, i) => {
      const orig = show.tracks[i].media;
      if (!t.media || !orig || !fs.existsSync(orig)) return false;
      return !fs.readFileSync(t.media).equals(fs.readFileSync(orig));
    }).length;
    expect('rassembler : 40 morceaux, noms en double et accentués', wrongContent === 0 && out.missing.length > 0 === show.tracks.some((t) => t.media?.endsWith('absent.wav')), `${copied.length} fichiers, ${out.missing.length} manquants, ${wrongContent} contenus faux`);
    expect('rassembler deux fois au même endroit : aucune copie de trop', again.copied === 0, `${again.copied} recopiés`);
    // dossier rassemblé déplacé : les médias sont retrouvés à côté du show
    const moved = path.join(dir, 'déplacé');
    fs.renameSync(dest, moved);
    const file = path.join(moved, path.basename(out.file));
    const reopened = resolveMoved(sanitizeShow(JSON.parse(fs.readFileSync(file, 'utf8'))), file).show;
    const lost = reopened.tracks.filter((t) => t.media && !t.media.endsWith('absent.wav') && !fs.existsSync(t.media)).length;
    expect('dossier rassemblé déplacé : médias retrouvés', lost === 0, `${lost} perdus`);
  } catch (e) {
    fail('fichiers', (e as Error).stack?.split('\n').slice(0, 3).join(' | ') ?? String(e));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

void filesStress().then(() => {
  console.log(`\n${passes} réussis, ${failures} échecs, ${findings} constats — graine ${SEED}`);
  process.exit(failures ? 1 : 0);
});
