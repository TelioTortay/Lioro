// LTC (SMPTE 12M) : trames de 80 bits en codage biphase mark, calculées échantillon par échantillon à partir de
// la position de lecture. Chaque trame LTC commence exactement au début de son image : le timecode est aligné
// sur l'audio du morceau à l'échantillon près, quels que soient les sauts (lecture, pause, déplacement).

import { type Msg, msg } from '../shared/i18n/messages';
import type { FrameRate } from '../shared/types';
import { framesToTc, realFps, tcToFrames, type Timecode } from '../shared/timecode';

const SYNC_WORD = [0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1]; // bits 64..79

/** Les 80 bits d'une trame LTC (LSB en premier dans chaque champ). */
export function ltcFrameBits(tc: Timecode, fps: FrameRate): Uint8Array {
  const bits = new Uint8Array(80);
  const put = (start: number, len: number, v: number) => {
    for (let i = 0; i < len; i++) bits[start + i] = (v >> i) & 1;
  };
  put(0, 4, tc.f % 10);
  put(8, 2, Math.floor(tc.f / 10));
  bits[10] = fps === 29.97 ? 1 : 0; // drop frame
  put(16, 4, tc.s % 10);
  put(24, 3, Math.floor(tc.s / 10));
  put(32, 4, tc.m % 10);
  put(40, 3, Math.floor(tc.m / 10));
  put(48, 4, tc.h % 10);
  put(56, 2, Math.floor(tc.h / 10));
  for (let i = 0; i < 16; i++) bits[64 + i] = SYNC_WORD[i];
  // bit de correction de polarité : nombre pair de "0" (donc de "1") sur la trame
  const parityBit = fps === 25 ? 59 : 27;
  let ones = 0;
  for (let i = 0; i < 80; i++) if (i !== parityBit) ones += bits[i];
  bits[parityBit] = ones & 1;
  return bits;
}

/**
 * Générateur LTC d'un flux. Pour chaque buffer, on donne l'image (réelle, fractionnaire) du premier
 * échantillon et l'avance par échantillon :
 *  - lecture : image = départ du morceau + position × fps, avance = fps / taux d'échantillonnage ;
 *  - figé (pause, mode « freeze ») : la même trame est répétée en continu ;
 *  - arrêt : silence.
 */
export class LtcRenderer {
  private level = 1;
  private lastHalf = Number.NaN; // dernier demi-bit (compteur absolu) émis
  private smooth = 0;
  private bitsCache = new Map<number, Uint8Array>();
  private freezePhase = 0; // compteur de demi-bits en mode figé

  constructor(private sampleRate: number, private fps: FrameRate) {}

  private bitsFor(frame: number): Uint8Array {
    let b = this.bitsCache.get(frame);
    if (!b) {
      if (this.bitsCache.size > 64) this.bitsCache.clear();
      b = ltcFrameBits(framesToTc(frame, this.fps), this.fps);
      this.bitsCache.set(frame, b);
    }
    return b;
  }

  /**
   * Remplit `out[offset + i*stride]` (i < frames).
   * @param startFrame image fractionnaire du 1er échantillon (null = silence)
   * @param frozen répète la trame `floor(startFrame)` au lieu d'avancer
   */
  render(out: Float32Array, offset: number, stride: number, frames: number, startFrame: number | null, frozen: boolean, amplitude: number): void {
    if (startFrame === null) {
      // silence (avec retour doux à zéro)
      for (let i = 0; i < frames; i++) {
        this.smooth *= 0.35;
        out[offset + i * stride] += this.smooth;
      }
      this.lastHalf = Number.NaN;
      return;
    }
    const perSample = realFps(this.fps) / this.sampleRate; // images par échantillon
    const halvesPerSample = perSample * 160;
    const frozenFrame = Math.floor(startFrame + 1e-9);
    for (let i = 0; i < frames; i++) {
      let half: number; // compteur absolu de demi-bits (monotone en lecture normale)
      let frame: number;
      if (frozen) {
        this.freezePhase += halvesPerSample;
        half = Math.floor(this.freezePhase);
        frame = frozenFrame;
      } else {
        const f = startFrame + i * perSample;
        half = Math.floor(f * 160 + 1e-7);
        frame = Math.floor(half / 160);
      }
      if (half !== this.lastHalf) {
        if (half === this.lastHalf + 1) {
          const inFrame = ((half % 160) + 160) % 160;
          if ((inFrame & 1) === 0) this.level = -this.level; // début de bit : transition systématique
          else if (this.bitsFor(frame)[inFrame >> 1]) this.level = -this.level; // milieu de bit : "1"
        }
        // saut (déplacement, reprise) : pas de transition, le signal repart du niveau courant
        this.lastHalf = half;
      }
      // légère pente (temps de montée ~25 µs à 48 kHz) pour limiter les harmoniques
      this.smooth += (this.level * amplitude - this.smooth) * 0.65;
      out[offset + i * stride] += this.smooth;
    }
    if (!frozen) this.freezePhase = 0;
  }
}

/** Trame lue dans un signal LTC. */
export interface DecodedFrame {
  /** Échantillon où la trame commence. */
  start: number;
  tc: Timecode;
  /** Bit 10 : drop frame. */
  drop: boolean;
}

/**
 * Décodeur LTC : retrouve les trames dans un signal (enregistré ou généré), quelle que soit sa polarité.
 * Les passages par zéro sont détectés avec une hystérésis (le bruit d'un enregistrement ne crée pas de faux
 * fronts), puis classés en demi-bits / bits d'après la durée attendue d'un demi-bit à la cadence la plus
 * proche (24, 25 et 30 i/s se décodent toutes avec la tolérance utilisée).
 */
export function decodeLtcFrames(signal: Float32Array, sampleRate: number, fps: FrameRate = 25, stride = 1, offset = 0): DecodedFrame[] {
  const n = Math.floor((signal.length - offset) / stride);
  // seuil : 15 % du niveau crête (mesuré sur le signal entier, en ignorant les pics isolés)
  let peak = 0;
  for (let i = 0; i < n; i += 7) {
    const v = Math.abs(signal[offset + i * stride]);
    if (v > peak) peak = v;
  }
  if (peak < 1e-4) return [];
  const th = peak * 0.15;
  const edges: number[] = [];
  let state = 0; // -1 / +1 une fois le seuil franchi
  let lastCross = 0; // dernier passage par zéro (interpolé), pour dater le front
  for (let i = 0; i < n; i++) {
    const v = signal[offset + i * stride];
    const prev = i > 0 ? signal[offset + (i - 1) * stride] : 0;
    if ((prev < 0) !== (v < 0)) lastCross = i;
    if (state <= 0 && v > th) {
      if (state < 0) edges.push(lastCross);
      state = 1;
    } else if (state >= 0 && v < -th) {
      if (state > 0) edges.push(lastCross);
      state = -1;
    }
  }
  const halfLen = sampleRate / (realFps(fps) * 160);
  const bits: { bit: number; at: number }[] = [];
  for (let k = 1; k < edges.length; k++) {
    const d = (edges[k] - edges[k - 1]) / halfLen;
    if (d > 1.5 && d < 2.6) bits.push({ bit: 0, at: edges[k - 1] });
    else if (d > 0.5 && d <= 1.5) {
      const next = edges[k + 1];
      if (next !== undefined && (next - edges[k]) / halfLen <= 1.5) {
        bits.push({ bit: 1, at: edges[k - 1] });
        k++;
      }
    }
  }
  const out: DecodedFrame[] = [];
  const v = (i0: number, s: number, l: number) => {
    let r = 0;
    for (let j = 0; j < l; j++) r |= bits[i0 + s + j].bit << j;
    return r;
  };
  for (let i = 79; i < bits.length; i++) {
    let sync = true;
    for (let j = 0; j < 16 && sync; j++) sync = bits[i - 15 + j].bit === SYNC_WORD[j];
    if (!sync) continue;
    const i0 = i - 79;
    const tc = { f: v(i0, 0, 4) + 10 * v(i0, 8, 2), s: v(i0, 16, 4) + 10 * v(i0, 24, 3), m: v(i0, 32, 4) + 10 * v(i0, 40, 3), h: v(i0, 48, 4) + 10 * v(i0, 56, 2) };
    if (tc.f > 29 || tc.s > 59 || tc.m > 59 || tc.h > 23) continue;
    out.push({ start: bits[i0].at, tc, drop: bits[i0 + 10].bit === 1 });
  }
  return out;
}

/** Décodeur des autotests (signal généré par Lioro, cadence connue). */
export function decodeLtc(signal: Float32Array, sampleRate: number, fps: FrameRate): { start: number; tc: Timecode }[] {
  return decodeLtcFrames(signal, sampleRate, fps);
}

export interface LtcFit {
  ok: boolean;
  message: Msg;
  fps?: FrameRate;
  /** Image (comptée depuis 00:00:00:00) à la position 0 du média, sur la grille d'images de Lioro. */
  startFrame?: number;
  frames?: number;
  breaks?: number;
  /** Écart des trames du fichier par rapport à cette grille (en images, -0,5 à +0,5). */
  phase?: number;
}

/**
 * Lit le LTC enregistré dans un canal (PCM entrelacé `stride` canaux) : cadence, timecode au début du média,
 * continuité. Le timecode de Lioro est calé sur une grille d'images qui part de la position 0 ; le LTC du
 * fichier peut en être décalé d'une fraction d'image (`phase`).
 */
export function analyzeLtc(pcm: Float32Array, sampleRate: number, stride: number, channel: number): LtcFit {
  const frames = decodeLtcFrames(pcm, sampleRate, 25, stride, channel);
  if (frames.length < 10) return { ok: false, message: msg('ltc.unreadable') };
  // cadence : durée médiane d'une trame, et drapeau drop frame
  const d: number[] = [];
  for (let i = 1; i < frames.length; i++) d.push(frames[i].start - frames[i - 1].start);
  d.sort((a, b) => a - b);
  const rate = sampleRate / d[d.length >> 1];
  const drops = frames.filter((f) => f.drop).length;
  let fps: FrameRate;
  if (drops > frames.length / 2) fps = 29.97;
  else fps = ([24, 25, 30] as FrameRate[]).reduce((a, b) => (Math.abs(b - rate) < Math.abs(a - rate) ? b : a));
  if (Math.abs(rate - realFps(fps)) > 0.6) return { ok: false, message: msg('ltc.badRate', { rate: Math.round(rate * 100) / 100 }) };
  // image au début du média, d'après chaque trame ; la médiane écarte les ruptures
  const rf = realFps(fps);
  const at0 = frames.map((f) => tcToFrames(f.tc, fps) - (f.start / sampleRate) * rf);
  const sorted = at0.slice().sort((a, b) => a - b);
  const med = sorted[sorted.length >> 1];
  let breaks = 0;
  let inBreak = false;
  let consistent = 0;
  for (const a of at0) {
    const off = Math.abs(a - med) > 0.5;
    if (!off) consistent++;
    if (off && !inBreak) breaks++;
    inBreak = off;
  }
  // trames éparses ou incohérentes : pas un vrai LTC (bruit, musique)
  if (consistent < 10 || consistent < frames.length / 2) return { ok: false, message: msg('ltc.notContinuous') };
  const startFrame = Math.round(med);
  return {
    ok: true,
    message: breaks ? msg('ltc.breaks', { n: breaks }) : msg('ltc.continuous'),
    fps,
    startFrame,
    frames: frames.length,
    breaks,
    phase: med - startFrame,
  };
}

/** Trame décodée en continu : timecode, cadence estimée, échantillon (compté depuis le départ) de son début. */
export interface StreamFrame {
  tc: Timecode;
  fps: FrameRate;
  start: number;
}

/**
 * Décodeur LTC en continu (entrée audio) : le signal arrive par blocs. Seuil d'après l'enveloppe du signal,
 * durée d'un demi-bit apprise au fil des fronts (24 à 30 i/s), cadence déduite de la durée des trames et du
 * drapeau drop frame.
 */
export class LtcStreamDecoder {
  private peak = 0;
  private readonly decay: number;
  private state = 0;
  private prev = 0;
  private n = 0;
  private lastCross = 0;
  private lastEdge = -1;
  private halfLen: number;
  private half: number | null = null; // début d'un bit « 1 » dont on a vu la première moitié
  private bits = new Uint8Array(80);
  private bitAt = new Float64Array(80);
  private count = 0;
  private lastStart = -1;
  private period = 0;

  constructor(private sampleRate: number) {
    this.halfLen = sampleRate / (25 * 160);
    this.decay = Math.exp(-1 / (0.3 * sampleRate));
  }

  /** Échantillons lus depuis le départ. */
  get samples(): number {
    return this.n;
  }

  push(x: Float32Array, stride = 1, offset = 0, frames = Math.floor((x.length - offset) / stride)): StreamFrame[] {
    const out: StreamFrame[] = [];
    for (let i = 0; i < frames; i++) {
      const v = x[offset + i * stride];
      const a = v < 0 ? -v : v;
      this.peak = a > this.peak ? a : this.peak * this.decay;
      const th = Math.max(this.peak * 0.15, 0.002);
      if (this.prev < 0 !== v < 0) this.lastCross = this.n;
      if (this.state <= 0 && v > th) {
        if (this.state < 0) this.edge(this.lastCross, out);
        this.state = 1;
      } else if (this.state >= 0 && v < -th) {
        if (this.state > 0) this.edge(this.lastCross, out);
        this.state = -1;
      }
      this.prev = v;
      this.n++;
    }
    return out;
  }

  private edge(at: number, out: StreamFrame[]): void {
    const last = this.lastEdge;
    this.lastEdge = at;
    if (last < 0) return;
    const len = at - last;
    const d = len / this.halfLen;
    if (d > 1.5 && d < 2.6) {
      this.half = null;
      this.adapt(len / 2);
      this.bit(0, last, out);
    } else if (d > 0.5 && d <= 1.5) {
      this.adapt(len);
      if (this.half === null) this.half = last;
      else {
        const s = this.half;
        this.half = null;
        this.bit(1, s, out);
      }
    } else this.half = null; // silence, bruit : on reprend au prochain mot de synchro
  }

  private adapt(halfLen: number): void {
    const sr = this.sampleRate;
    this.halfLen = Math.min(sr / (23 * 160), Math.max(sr / (31 * 160), this.halfLen + (halfLen - this.halfLen) * 0.05));
  }

  private bit(b: number, at: number, out: StreamFrame[]): void {
    this.bits.copyWithin(0, 1);
    this.bitAt.copyWithin(0, 1);
    this.bits[79] = b;
    this.bitAt[79] = at;
    if (++this.count < 80) return;
    for (let j = 0; j < 16; j++) if (this.bits[64 + j] !== SYNC_WORD[j]) return;
    const v = (s: number, l: number) => {
      let r = 0;
      for (let j = 0; j < l; j++) r |= this.bits[s + j] << j;
      return r;
    };
    const tc = { f: v(0, 4) + 10 * v(8, 2), s: v(16, 4) + 10 * v(24, 3), m: v(32, 4) + 10 * v(40, 3), h: v(48, 4) + 10 * v(56, 2) };
    const start = this.bitAt[0];
    if (this.lastStart >= 0) {
      const p = start - this.lastStart;
      // durée d'une trame (lissée) ; une trame manquée ou un saut ne la fausse pas
      if (p > this.sampleRate / 32 && p < this.sampleRate / 22) this.period = this.period ? this.period + (p - this.period) * 0.2 : p;
    }
    this.lastStart = start;
    if (tc.f > 29 || tc.s > 59 || tc.m > 59 || tc.h > 23) return;
    const rate = this.period ? this.sampleRate / this.period : this.sampleRate / (this.halfLen * 160);
    const fps: FrameRate = this.bits[10] ? 29.97 : ([24, 25, 30] as FrameRate[]).reduce((a, c) => (Math.abs(c - rate) < Math.abs(a - rate) ? c : a));
    out.push({ tc, fps, start });
  }
}
