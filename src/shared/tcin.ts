// Timecode entrant (Art-Net, MTC, LTC) : horloge du timecode reçu, lecteur MTC, et décision du suivi
// (« Follow TC »). Sans dépendance : utilisé par le moteur audio, l'interface et les autotests.

import { fpsFromCode, framesToTc, realFps, tcToFrames, type Timecode } from './timecode';
import type { FrameRate } from './types';

/** Sans nouvelle trame depuis ce délai (ms), le timecode est considéré arrêté. */
export const TC_TIMEOUT_MS = 250;

export interface TcSnapshot {
  /** Position du timecode reçu (s depuis 00:00:00:00), à l'instant demandé. */
  seconds: number;
  fps: FrameRate;
  /** Le timecode défile (sinon : arrêté, ou figé sur une image). */
  running: boolean;
}

/**
 * Horloge du timecode reçu. Chaque trame donne une image et son heure d'arrivée ; les trames arrivent plus ou
 * moins en retard (réseau, rappels audio), jamais en avance : on garde l'écart le plus favorable entre le
 * timecode et l'horloge locale, qu'on laisse glisser lentement pour suivre une dérive.
 */
export class TcClock {
  private fps: FrameRate = 25;
  private lastFrames: number | null = null;
  private lastAt = 0;
  private running = false;
  /** Timecode (s) moins horloge locale (s), quand le timecode défile. */
  private anchor: number | null = null;

  /** Une trame : image `frames` (comptée depuis 00:00:00:00) au début de laquelle on était à `at` (ms). */
  update(frames: number, fps: FrameRate, at: number, running?: boolean): void {
    const rf = realFps(fps);
    const prev = this.lastFrames;
    const fresh = this.lastAt === 0 || at - this.lastAt > TC_TIMEOUT_MS || fps !== this.fps;
    // défile : indiqué par la source (MTC), sinon image suivante (ou quelques-unes plus loin)
    const moving = running ?? (prev !== null && !fresh && frames > prev && frames - prev <= 8);
    const e = frames / rf - at / 1000;
    if (!moving || this.anchor === null || !this.running || Math.abs(e - this.anchor) > 0.1) this.anchor = e;
    // le plus favorable (trame la moins retardée), avec un glissement lent (0,1 ms par trame : 2,5 ms/s à
    // 25 i/s, bien plus qu'une vraie dérive d'horloge)
    else this.anchor = Math.max(e, this.anchor - 0.0001);
    this.fps = fps;
    this.lastFrames = frames;
    this.lastAt = at;
    this.running = moving;
  }

  /** Oublie le timecode (source changée). */
  reset(): void {
    this.lastFrames = null;
    this.lastAt = 0;
    this.running = false;
    this.anchor = null;
  }

  snapshot(now: number): TcSnapshot | null {
    if (this.lastFrames === null) return null;
    const running = this.running && now - this.lastAt < TC_TIMEOUT_MS;
    const rf = realFps(this.fps);
    const seconds = running && this.anchor !== null ? this.anchor + now / 1000 : this.lastFrames / rf;
    return { seconds, fps: this.fps, running };
  }

  /** Une trame a été reçue récemment. */
  alive(now: number): boolean {
    return this.lastFrames !== null && now - this.lastAt < 2000;
  }
}

/** Timecode lisible d'une position (s) à une cadence. */
export function tcOfSeconds(seconds: number, fps: FrameRate): Timecode {
  return framesToTc(Math.floor(seconds * realFps(fps) + 1e-6), fps);
}

/**
 * Lecteur MTC : quarter frames (huit morceaux sur deux images) et full frame (SysEx, calage à l'arrêt).
 * Rend l'image et l'heure du premier morceau du bloc (le timecode porté vaut pour cet instant).
 */
export class MtcReader {
  private nib = new Array<number>(8).fill(0);
  private expect = 0;
  private start = 0;

  feed(d: ArrayLike<number>, at: number): { frames: number; fps: FrameRate; at: number; running: boolean } | null {
    if (d[0] === 0xf1 && d.length >= 2) {
      const piece = (d[1] >> 4) & 7;
      if (piece !== this.expect) {
        // hors séquence (départ, retour arrière) : on attend le début d'un bloc
        this.expect = piece === 0 ? 1 : 0;
        if (piece === 0) {
          this.start = at;
          this.nib[0] = d[1] & 15;
        }
        return null;
      }
      if (piece === 0) this.start = at;
      this.nib[piece] = d[1] & 15;
      this.expect = (piece + 1) & 7;
      if (piece !== 7) return null;
      const n = this.nib;
      const fps = fpsFromCode((n[7] >> 1) & 3);
      const tc = { f: n[0] | ((n[1] & 1) << 4), s: n[2] | ((n[3] & 3) << 4), m: n[4] | ((n[5] & 3) << 4), h: n[6] | ((n[7] & 1) << 4) };
      if (tc.f > 29 || tc.s > 59 || tc.m > 59 || tc.h > 23) return null;
      return { frames: tcToFrames(tc, fps), fps, at: this.start, running: true };
    }
    // full frame : F0 7F <canal> 01 01 hh mm ss ff F7
    if (d[0] === 0xf0 && d.length >= 10 && d[1] === 0x7f && d[3] === 0x01 && d[4] === 0x01) {
      const fps = fpsFromCode((d[5] >> 5) & 3);
      const tc = { h: d[5] & 31, m: d[6], s: d[7], f: d[8] };
      if (tc.f > 29 || tc.s > 59 || tc.m > 59 || tc.h > 23) return null;
      this.expect = 0;
      return { frames: tcToFrames(tc, fps), fps, at, running: false };
    }
    return null;
  }
}

export type FollowAction = { act: 'none' } | { act: 'play'; pos: number } | { act: 'seek'; pos: number } | { act: 'pause'; pos: number };

/**
 * Suivi du timecode reçu par le morceau chargé (seul : aucun changement de morceau automatique).
 * Le timecode défile dans le morceau : lecture calée dessus, recalage au-delà de `tol` (s). Il s'arrête ou
 * sort du morceau : pause, la tête de lecture reste sur sa position (bornée au morceau).
 */
export function followStep(o: {
  tc: TcSnapshot | null;
  /** Début du média, en s depuis 00:00:00:00. */
  trackStart: number;
  playing: boolean;
  position: number;
  min: number;
  max: number;
  tol: number;
}): FollowAction {
  if (!o.tc) return o.playing ? { act: 'pause', pos: o.position } : { act: 'none' };
  const target = o.tc.seconds - o.trackStart;
  const clamped = Math.min(o.max, Math.max(o.min, target));
  if (o.tc.running && target >= o.min && target < o.max - 0.02) {
    if (!o.playing) return { act: 'play', pos: target };
    return Math.abs(target - o.position) > o.tol ? { act: 'seek', pos: target } : { act: 'none' };
  }
  if (o.playing) return { act: 'pause', pos: clamped };
  return Math.abs(clamped - o.position) > o.tol ? { act: 'seek', pos: clamped } : { act: 'none' };
}

/** Début d'un morceau en s depuis 00:00:00:00. */
export function trackStartSeconds(tcStart: Timecode, fps: FrameRate): number {
  return tcToFrames(tcStart, fps) / realFps(fps);
}
