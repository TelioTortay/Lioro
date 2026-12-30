// Waveform : un seul gris, symétrique, dessinée d'après la répartition des
// niveaux des échantillons plutôt que leurs crêtes. Pour chaque tranche de 5 ms, le cache garde le niveau
// atteint par 50, 25, 10 et 2 % des échantillons ; chaque colonne (pixel physique) superpose ces niveaux en
// semi-transparence. Le corps du son est plein, les pointes (coups, attaques) fines et estompées, et un master
// très fort garde son relief (ses crêtes, elles, touchent le maximum partout). Le rendu se fait par tuiles
// calées sur le temps, gardées en cache : défiler ne calcule que ce qui entre dans la vue.

import { PEAK_STRIDE, QUANTILES } from '../shared/peaks';
import { effectiveAudio, type Track } from '../shared/types';

export { PEAK_STRIDE, QUANTILES };

/** Canaux affichés : les deux (enveloppe commune), ou un seul (l'autre porte du LTC, ou n'est pas joué). */
export type WaveMode = 'mix' | 'left' | 'right';

export function waveMode(t: Pick<Track, 'audio' | 'ltcChannel'>): WaveMode {
  const a = effectiveAudio(t);
  return a === 'stereo' ? 'mix' : a;
}

export const WAVE_COLOR = '#80808a';
/** Partie déjà jouée : le même rendu, teinté de violet. */
export const WAVE_PLAYED_COLOR = '#a497e6';
export const WAVE_BG = '#131316';

export interface WaveParams {
  peaks: Int8Array;
  pps: number;
  mode: WaveMode;
  /** Temps (s) au bord gauche, et secondes par pixel (CSS). */
  t0: number;
  spp: number;
  /** Taille de la bande (pixels CSS) et densité de l'écran. */
  w: number;
  h: number;
  dpr: number;
  /** Amplitude d'une pleine échelle (pixels CSS, de part et d'autre du centre). */
  amp: number;
  color: string;
}

/** Tranches superposées par colonne au plus. */
const MAX_SLICES = 4;
/** Opacité de chaque niveau (médiane, 75, 90, 98 %) : corps plein, pointes estompées. */
const LEVEL_ALPHA = [0.7, 0.45, 0.25, 0.12];
/** Courbe appliquée aux niveaux (0..127) : creuse le corps d'un master fort pour faire ressortir les coups. */
const SHAPE = Int8Array.from({ length: 128 }, (_, v) => Math.round(127 * Math.pow(v / 127, 1.5)));

/** Opacité (0..255) d'après la somme des log(1 - opacité) superposés, multipliée par -LUT_SCALE. */
const LUT_SCALE = 1024;
const ALPHA_LUT = Uint8Array.from({ length: 8 * LUT_SCALE }, (_, i) => Math.round(255 * (1 - Math.exp(-i / LUT_SCALE))));
const LINE_ALPHA = 0.55;

/** Rendu des colonnes `col`.. (pixels physiques, depuis le début des données) dans tout le canvas `c`. */
function renderTile(c: HTMLCanvasElement, p: WaveParams, col: number, spp: number): void {
  const { peaks, pps, mode } = p;
  const S = PEAK_STRIDE;
  const Q = QUANTILES.length;
  const n = Math.floor(peaks.length / S);
  const W = c.width;
  const H = c.height;
  const mid = (p.h * p.dpr) / 2;
  const amp = (p.amp * p.dpr) / 127;
  const per = spp * pps; // points (tranches de 5 ms) par colonne
  // niveau k (0..127) d'un point, du canal affiché ou des deux
  const lvl =
    mode === 'mix'
      ? (i: number, k: number) => Math.max(peaks[S * i + 4 + k], peaks[S * i + 4 + Q + k])
      : mode === 'left'
        ? (i: number, k: number) => peaks[S * i + 4 + k]
        : (i: number, k: number) => peaks[S * i + 4 + Q + k];
  // chaque colonne superpose K tranches × Q niveaux en semi-transparence : l'opacité à une hauteur donnée
  // suit la part des échantillons qui l'atteignent (corps plein, pointes estompées)
  const K = per >= 1 ? Math.max(1, Math.min(MAX_SLICES, Math.floor(per))) : 1;
  // opacité d'un niveau répartie sur les K tranches
  const alphas = LEVEL_ALPHA.map((a) => 1 - Math.pow(1 - a, 1 / K));
  const g = c.getContext('2d')!;
  const img = g.createImageData(W, H);
  const px = new Uint32Array(img.data.buffer);
  const rgb = parseInt(p.color.slice(1), 16);
  const bgr = ((rgb & 0xff) << 16) | (rgb & 0xff00) | (rgb >> 16);
  // superposer des opacités, c'est additionner des log(1 - a) : `edge` note où chaque bande commence et finit
  // (sommé en descendant la colonne), `part` ses lignes de bord, couvertes en partie
  const edge = new Float32Array(H + 1);
  const part = new Float32Array(H + 1);
  let lo = H;
  let hi = 0;
  const band = (top: number, bottom: number, a: number) => {
    const t = Math.max(0, top);
    const b = Math.min(H, bottom);
    if (b <= t) return;
    const i0 = Math.ceil(t);
    const i1 = Math.floor(b);
    lo = Math.min(lo, Math.floor(t));
    hi = Math.max(hi, Math.ceil(b));
    if (i1 < i0) {
      part[i1] += Math.log(1 - a * (b - t));
      return;
    }
    const l = Math.log(1 - a);
    edge[i0] += l;
    edge[i1] -= l;
    if (i0 > t) part[i0 - 1] += Math.log(1 - a * (i0 - t));
    if (b > i1) part[i1] += Math.log(1 - a * (b - i1));
  };
  // ligne du centre (silence), sur l'étendue du média
  const line = Math.round(mid - p.dpr / 2);
  const lineH = Math.max(1, Math.round(p.dpr / 2));
  for (let x = 0; x < W; x++) {
    const ra = (col + x) * per;
    const rb = ra + per;
    if (rb <= 0 || ra >= n) continue;
    lo = H;
    hi = 0;
    for (let s = 0; s < K; s++) {
      let a: number;
      let b: number;
      if (per < 1) {
        a = Math.max(0, Math.min(n - 1, Math.floor((ra + rb) / 2)));
        b = a + 1;
      } else {
        a = Math.max(0, Math.min(n - 1, Math.floor(ra + (s * per) / K)));
        b = Math.min(n, Math.max(a + 1, Math.floor(ra + ((s + 1) * per) / K)));
      }
      for (let k = 0; k < Q; k++) {
        // moyenne des tranches du paquet
        let v = 0;
        for (let i = a; i < b; i++) v += lvl(i, k);
        const hgt = SHAPE[Math.round(v / (b - a))] * amp;
        band(mid - hgt, mid - hgt + Math.max(1, 2 * hgt), alphas[k]);
      }
    }
    band(line, line + lineH, LINE_ALPHA);
    let sum = 0;
    for (let y = lo; y < hi; y++) {
      sum += edge[y];
      px[y * W + x] = ((ALPHA_LUT[Math.max(0, Math.round(-(sum + part[y]) * LUT_SCALE))] << 24) | bgr) >>> 0;
    }
    edge.fill(0, lo, hi + 1);
    part.fill(0, lo, hi + 1);
  }
  g.putImageData(img, 0, 0);
}

/** Largeur d'une tuile (pixels physiques), et nombre de tuiles gardées (plusieurs vues d'un écran large). */
const TILE = 512;
const MAX_TILES = 96;
const tiles = new Map<string, HTMLCanvasElement>();

function tile(p: WaveParams, k: number, spp: number): HTMLCanvasElement {
  const key = [peaksId(p.peaks), p.pps, p.mode, spp, p.h, p.dpr, p.amp, p.color, k].join('|');
  let c = tiles.get(key);
  // récemment utilisée : remise en fin de liste
  if (c) tiles.delete(key);
  else {
    if (tiles.size >= MAX_TILES) {
      // la plus ancienne laisse sa place, et son canvas
      const [old, canvas] = tiles.entries().next().value!;
      tiles.delete(old);
      c = canvas;
    } else c = document.createElement('canvas');
    const h = Math.max(1, Math.ceil(p.h * p.dpr));
    if (c.width !== TILE) c.width = TILE;
    if (c.height !== h) c.height = h;
    renderTile(c, p, k * TILE, spp);
  }
  tiles.set(key, c);
  return c;
}

/**
 * Dessine la waveform dans `g`, au pixel physique près : `x`, `y` = coin haut gauche de la bande (pixels CSS).
 * `from`, `to` : partie de la bande à dessiner (pixels physiques).
 */
export function drawWave(g: CanvasRenderingContext2D, p: WaveParams, x: number, y: number, from = 0, to = Math.ceil(p.w * p.dpr)): void {
  // arrondi : pendant un défilement, l'échelle recalculée à chaque image varie d'un rien
  const spp = Number((p.spp / p.dpr).toPrecision(9));
  const col = Math.round(p.t0 / spp);
  const x0 = Math.round(x * p.dpr);
  const y0 = Math.round(y * p.dpr);
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  for (let a = col + from; a < col + to; ) {
    const k = Math.floor(a / TILE);
    const b = Math.min(col + to, (k + 1) * TILE);
    const c = tile(p, k, spp);
    g.drawImage(c, a - k * TILE, 0, b - a, c.height, x0 + a - col, y0, b - a, c.height);
    a = b;
  }
  g.restore();
}

/** Identifiant d'un tableau de crêtes (deux médias ne partagent pas leurs tuiles). */
const ids = new WeakMap<Int8Array, number>();
let nextId = 1;
function peaksId(a: Int8Array): number {
  let id = ids.get(a);
  if (!id) ids.set(a, (id = nextId++));
  return id;
}

/**
 * Dessine la waveform dans `g` (coordonnées CSS) : `x`, `y` = coin haut gauche de la bande, `w` × `h`.
 * Avec `playedX`, la partie à gauche de ce point est teintée (déjà jouée).
 */
export function drawWaveBand(
  g: CanvasRenderingContext2D,
  base: Omit<WaveParams, 'color'>,
  x: number,
  y: number,
  playedX?: number,
): void {
  const end = Math.ceil(base.w * base.dpr);
  const cut = Math.max(0, Math.min(end, Math.round((playedX ?? 0) * base.dpr)));
  if (cut > 0) drawWave(g, { ...base, color: WAVE_PLAYED_COLOR }, x, y, 0, cut);
  if (cut < end) drawWave(g, { ...base, color: WAVE_COLOR }, x, y, cut, end);
}
