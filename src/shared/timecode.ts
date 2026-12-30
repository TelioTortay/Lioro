// Timecode SMPTE : conversions images <-> HH:MM:SS:FF (drop-frame en 29.97), repris d'Arielo.

import type { FrameRate } from './types';

export interface Timecode {
  h: number;
  m: number;
  s: number;
  f: number;
}

export const ZERO_TC: Timecode = { h: 0, m: 0, s: 0, f: 0 };

export function nominalFps(fps: FrameRate): number {
  return fps === 29.97 ? 30 : fps;
}

export function realFps(fps: FrameRate): number {
  return fps === 29.97 ? 30000 / 1001 : fps;
}

/** Images (temps réel) dans 24 h. */
/** Code de cadence commun à l'Art-Net et au MTC : 0 = 24, 1 = 25, 2 = 29.97 DF, 3 = 30. */
export function fpsCode(fps: FrameRate): number {
  return fps === 24 ? 0 : fps === 25 ? 1 : fps === 29.97 ? 2 : 3;
}

/** Cadence d'après ce code. */
export function fpsFromCode(code: number): FrameRate {
  return ([24, 25, 29.97, 30] as FrameRate[])[code & 3];
}

export function dayFrames(fps: FrameRate): number {
  return fps === 29.97 ? 24 * 6 * 17982 : 24 * 3600 * fps;
}

/** Convertit un nombre d'images (temps réel) en timecode, avec drop-frame en 29.97 ; boucle sur 24 h. */
export function framesToTc(frames: number, fps: FrameRate): Timecode {
  const nom = nominalFps(fps);
  const day = dayFrames(fps);
  frames = ((Math.floor(frames) % day) + day) % day;
  if (fps === 29.97) {
    const d = Math.floor(frames / 17982);
    const r = frames % 17982;
    // 2 numéros d'image sautés chaque minute sauf toutes les 10 minutes
    frames += 18 * d + (r > 1 ? 2 * Math.floor((r - 2) / 1798) : 0);
  }
  return {
    f: frames % nom,
    s: Math.floor(frames / nom) % 60,
    m: Math.floor(frames / (nom * 60)) % 60,
    h: Math.floor(frames / (nom * 3600)) % 24,
  };
}

/** Timecode -> nombre d'images (temps réel). */
export function tcToFrames(tc: Timecode, fps: FrameRate): number {
  const nom = nominalFps(fps);
  let frames = ((tc.h * 60 + tc.m) * 60 + tc.s) * nom + tc.f;
  if (fps === 29.97) {
    const totalMinutes = tc.h * 60 + tc.m;
    frames -= 2 * (totalMinutes - Math.floor(totalMinutes / 10));
  }
  return frames;
}

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatTc(tc: Timecode, fps?: FrameRate): string {
  return `${pad2(tc.h)}:${pad2(tc.m)}:${pad2(tc.s)}${fps === 29.97 ? ';' : ':'}${pad2(tc.f)}`;
}

/** Parse "HH:MM:SS:FF" (ou ';' / '.' comme séparateurs). Renvoie null si invalide. */
export function parseTc(str: string, fps: FrameRate): Timecode | null {
  const m = /^\s*(\d{1,2})[:.;](\d{1,2})[:.;](\d{1,2})[:;.](\d{1,2})\s*$/.exec(str);
  if (!m) return null;
  const tc = { h: +m[1], m: +m[2], s: +m[3], f: +m[4] };
  if (tc.h > 23 || tc.m > 59 || tc.s > 59 || tc.f >= nominalFps(fps)) return null;
  return tc;
}

/** Image (réelle, fractionnaire) du timecode à une position du média (s). */
export function frameAt(seconds: number, tcStart: string, fps: FrameRate): number {
  const start = tcToFrames(parseTc(tcStart, fps) ?? ZERO_TC, fps);
  return start + seconds * realFps(fps);
}

/** Timecode à une position du média (s), pré-roll compris (positions négatives). */
export function tcAt(seconds: number, tcStart: string, fps: FrameRate): Timecode {
  return framesToTc(Math.floor(frameAt(seconds, tcStart, fps) + 1e-6), fps);
}

export function formatTcAt(seconds: number, tcStart: string, fps: FrameRate): string {
  return formatTc(tcAt(seconds, tcStart, fps), fps);
}

/** Timecode saisi -> position dans le média (s), ou null. */
export function tcToSeconds(str: string, tcStart: string, fps: FrameRate): number | null {
  const tc = parseTc(str, fps);
  if (!tc) return null;
  const start = tcToFrames(parseTc(tcStart, fps) ?? ZERO_TC, fps);
  return (tcToFrames(tc, fps) - start) / realFps(fps);
}

/** Durée lisible : "3:07.4" ou "-0:02.1". */
export function formatClock(sec: number, decimals = 0): string {
  if (!isFinite(sec)) sec = 0;
  const neg = sec < 0;
  const a = Math.abs(sec);
  const m = Math.floor(a / 60);
  const s = a - m * 60;
  const ss = decimals ? s.toFixed(decimals).padStart(3 + decimals, '0') : pad2(Math.floor(s));
  return `${neg ? '-' : ''}${m}:${ss}`;
}
