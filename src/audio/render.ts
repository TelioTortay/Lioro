// Rendu d'un buffer pour une interface audio : audio du morceau (gauche, droite, mono) et LTC, routés canal
// par canal. Sans dépendance au module natif : testé tel quel par les autotests.

import type { Tempo } from '../shared/tempo';
import type { ChannelSource, FrameRate, TrackAudio } from '../shared/types';
import { realFps } from '../shared/timecode';
import { LtcRenderer } from './ltc';
import type { Transport } from './transport';

export interface RenderContext {
  transport: Transport;
  /** PCM stéréo entrelacé du morceau (null = rien de chargé). */
  pcm: Float32Array | null;
  sampleRate: number;
  /** Timecode du début du média, en images (réelles). */
  tcStartFrame: number;
  fps: FrameRate;
  offsetFrames: number;
  outGain: number;
  /** Canaux du média joués (gauche ou droite seule : envoyée des deux côtés). */
  audio: TrackAudio;
  ltcAmp: number;
  whenPaused: 'stop' | 'freeze';
  /** Un morceau est chargé (le timecode n'est émis que dans ce cas). */
  hasTrack: boolean;
  /** Piste de clic : tempo du morceau (null : silence) et niveau. */
  tempo: Tempo | null;
  clickAmp: number;
}

/** Clic : durée (s), fréquences du premier temps de la mesure et des autres. */
const CLICK_S = 0.035;
const CLICK_HZ_BAR = 1760;
const CLICK_HZ_BEAT = 1175;

/**
 * Échantillon de clic à la position `t` (s, dans le média) : bref bip amorti sur chaque temps, plus aigu sur
 * le premier temps de la mesure. Continu avant le média (pré-roll : décompte).
 */
export function clickSample(t: number, tempo: Tempo): number {
  const len = 60 / tempo.bpm;
  const k = Math.floor((t - tempo.offset) / len);
  const tau = t - (tempo.offset + k * len);
  if (tau < 0 || tau >= CLICK_S) return 0;
  const bar = ((k % tempo.beats) + tempo.beats) % tempo.beats === 0;
  const attack = Math.min(1, tau / 0.0008);
  return Math.sin(2 * Math.PI * (bar ? CLICK_HZ_BAR : CLICK_HZ_BEAT) * tau) * attack * Math.exp(-tau / 0.009) * (bar ? 1 : 0.7);
}

/** Écart toléré entre la position d'une interface et celle du transport avant recalage (s). */
const RESYNC_S = 0.03;
/** Même seuil pour l'interface maître, que l'horloge suit : seulement en cas d'écart énorme (s). */
const MASTER_RESYNC_S = 0.5;
/** Durée des fondus anti-clic (s). */
const RAMP_S = 0.006;

export class SlotRenderer {
  private idx: number | null = null; // prochain échantillon (stéréo) du morceau à jouer
  private epoch = -1;
  private env = 0; // enveloppe anti-clic 0..1
  // anciennes positions qui s'éteignent après un déplacement en lecture (fondu croisé, sans coupure sèche) ;
  // plusieurs à la fois quand on fait glisser la tête de lecture à la souris
  private fades: { idx: number; env: number }[] = [];
  private ltc: LtcRenderer;
  private ltcBuf = new Float32Array(0);
  private ltcFps: FrameRate;

  constructor(public channels: ChannelSource[], private sampleRate: number, fps: FrameRate, public isMaster: boolean) {
    this.ltc = new LtcRenderer(sampleRate, fps);
    this.ltcFps = fps;
  }

  /** Position (s) du prochain échantillon joué, ou null. */
  get position(): number | null {
    return this.idx === null ? null : this.idx / this.sampleRate;
  }

  render(buf: Float32Array, nch: number, frames: number, playoutAt: number, ctx: RenderContext): void {
    const { transport: tr, pcm, sampleRate: sr } = ctx;
    if (ctx.fps !== this.ltcFps) {
      this.ltc = new LtcRenderer(sr, ctx.fps);
      this.ltcFps = ctx.fps;
    }
    const playing = tr.playing && ctx.hasTrack;
    const target = tr.position(playoutAt);

    if (playing) {
      const drift = this.idx === null ? Infinity : Math.abs(target - this.idx / sr);
      // L'interface maître fait foi : l'horloge la suit (follow). Un écart vient alors d'un rappel en retard
      // (processus occupé), pas d'une vraie dérive : sauter dans le son créerait la coupure qu'on veut éviter.
      // Elle ne se recale que sur un saut, ou si l'écart devient énorme.
      const limit = this.isMaster ? MASTER_RESYNC_S : RESYNC_S;
      if (this.idx === null || this.epoch !== tr.epoch || drift > limit) {
        // saut (lecture, déplacement) : fondu d'entrée ; simple dérive d'une interface secondaire : recalage direct
        const smallDrift = this.idx !== null && this.epoch === tr.epoch && drift <= 0.25;
        if (!smallDrift) {
          // son en cours : il s'éteint pendant que la nouvelle position monte
          if (this.idx !== null && this.env > 0) {
            this.fades.push({ idx: this.idx, env: this.env });
            // au-delà de quatre, la plus faible s'arrête (déjà presque éteinte)
            if (this.fades.length > 4) this.fades.sort((a, b) => b.env - a.env).length = 4;
          }
          this.env = 0;
        }
        this.idx = Math.round(target * sr);
        this.epoch = tr.epoch;
      }
      if (this.isMaster) tr.follow(this.idx / sr, playoutAt);
    }

    // ---- audio du morceau
    const step = 1 / (RAMP_S * sr);
    const wantAudio = this.channels.some((c) => c === 'left' || c === 'right' || c === 'mono');
    const startIdx = this.idx;
    if (this.idx !== null && (playing || this.env > 0 || this.fades.length)) {
      const g = ctx.outGain;
      const len = pcm ? pcm.length >> 1 : 0;
      const li = ctx.audio === 'right' ? 1 : 0; // canal du média lu pour la gauche
      const ri = ctx.audio === 'left' ? 0 : 1;
      const fades = this.fades;
      for (let i = 0; i < frames; i++) {
        this.env = playing ? Math.min(1, this.env + step) : Math.max(0, this.env - step);
        for (const f of fades) f.env = Math.max(0, f.env - step);
        if (!wantAudio || !pcm) continue;
        let l = 0;
        let r = 0;
        const s = this.idx + i;
        if (s >= 0 && s < len) {
          const e = this.env * g;
          l = pcm[2 * s + li] * e;
          r = pcm[2 * s + ri] * e;
        }
        for (const f of fades) {
          const o = f.idx + i;
          if (f.env > 0 && o >= 0 && o < len) {
            const e = f.env * g;
            l += pcm[2 * o + li] * e;
            r += pcm[2 * o + ri] * e;
          }
        }
        if (l === 0 && r === 0) continue;
        for (let c = 0; c < nch; c++) {
          const src = this.channels[c];
          if (src === 'left') buf[i * nch + c] = l;
          else if (src === 'right') buf[i * nch + c] = r;
          else if (src === 'mono') buf[i * nch + c] = (l + r) * 0.5;
        }
      }
      this.idx += frames;
      if (fades.length) {
        for (const f of fades) f.idx += frames;
        this.fades = fades.filter((f) => f.env > 0);
      }
      if (!playing && this.env === 0 && !this.fades.length) this.idx = null;
    } else if (!playing) {
      this.idx = null;
      this.fades = [];
    }

    // ---- clic (en lecture seulement)
    if (playing && startIdx !== null && ctx.tempo && this.channels.includes('click')) {
      const tempo = ctx.tempo;
      for (let i = 0; i < frames; i++) {
        const v = clickSample((startIdx + i) / sr, tempo) * ctx.clickAmp;
        if (v === 0) continue;
        for (let c = 0; c < nch; c++) if (this.channels[c] === 'click') buf[i * nch + c] = v;
      }
    }

    // ---- LTC
    if (!this.channels.includes('ltc')) return;
    if (this.ltcBuf.length < frames) this.ltcBuf = new Float32Array(frames);
    const lb = this.ltcBuf;
    lb.fill(0, 0, frames);
    let startFrame: number | null = null;
    let frozen = false;
    if (ctx.hasTrack) {
      const pos = playing && startIdx !== null ? startIdx / sr : target;
      const f = ctx.tcStartFrame + pos * realFps(ctx.fps) + ctx.offsetFrames;
      if (playing) startFrame = f;
      else if (ctx.whenPaused === 'freeze') {
        startFrame = f;
        frozen = true;
      }
    }
    this.ltc.render(lb, 0, 1, frames, startFrame, frozen, ctx.ltcAmp);
    for (let c = 0; c < nch; c++) {
      if (this.channels[c] !== 'ltc') continue;
      for (let i = 0; i < frames; i++) buf[i * nch + c] = lb[i];
    }
  }
}
