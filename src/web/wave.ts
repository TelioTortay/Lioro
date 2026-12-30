// Waveform : un seul gris, symétrique, dessinée d'après la répartition des
// niveaux des échantillons plutôt que leurs crêtes. Pour chaque tranche de 5 ms, le cache garde le niveau
// atteint par 50, 25, 10 et 2 % des échantillons ; chaque colonne (pixel physique) superpose ces niveaux en
// semi-transparence. Le corps du son est plein, les pointes (coups, attaques) fines et estompées, et un master
// très fort garde son relief (ses crêtes, elles, touchent le maximum partout). Rendu fait une fois dans un
// calque hors écran, réutilisé tant que la vue, la taille et les canaux ne changent pas.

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
  /** Taille du calque (pixels CSS) et densité de l'écran. */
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

function renderInto(g: CanvasRenderingContext2D, p: WaveParams): void {
  const { peaks, pps, mode } = p;
  const S = PEAK_STRIDE;
  const Q = QUANTILES.length;
  const n = Math.floor(peaks.length / S);
  const W = Math.ceil(p.w * p.dpr);
  const mid = (p.h * p.dpr) / 2;
  const amp = (p.amp * p.dpr) / 127;
  const spp = p.spp / p.dpr; // secondes par pixel physique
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
  const paths = Array.from({ length: K * Q }, () => new Path2D());
  let first = -1;
  let last = -1;
  for (let x = 0; x < W; x++) {
    const ra = (p.t0 + x * spp) * pps;
    const rb = ra + per;
    if (rb <= 0 || ra >= n) continue;
    if (first < 0) first = x;
    last = x;
    for (let s = 0; s < K; s++) {
      let a: number;
      let b: number;
      if (per < 1) {
        a = Math.max(0, Math.min(n - 1, Math.floor((ra + rb) / 2)));
        b = a + 1;
      } else {
        a = Math.max(0, Math.floor(ra + (s * per) / K));
        b = Math.min(n, Math.max(a + 1, Math.floor(ra + ((s + 1) * per) / K)));
      }
      for (let k = 0; k < Q; k++) {
        // moyenne des tranches du paquet
        let v = 0;
        for (let i = a; i < b; i++) v += lvl(i, k);
        const hgt = SHAPE[Math.round(v / (b - a))] * amp;
        paths[s * Q + k].rect(x, mid - hgt, 1, Math.max(1, 2 * hgt));
      }
    }
  }
  g.fillStyle = p.color;
  paths.forEach((path, j) => {
    // opacité d'un niveau répartie sur les K tranches
    g.globalAlpha = 1 - Math.pow(1 - LEVEL_ALPHA[j % Q], 1 / K);
    g.fill(path);
  });
  // ligne du centre (silence), sur l'étendue du média
  if (first >= 0) {
    g.globalAlpha = 0.55;
    g.fillRect(first, Math.round(mid - p.dpr / 2), last - first + 1, Math.max(1, Math.round(p.dpr / 2)));
  }
  g.globalAlpha = 1;
}

const layers = new Map<string, HTMLCanvasElement>();

/** Calque de la waveform (canvas hors écran, aux pixels physiques), mis en cache. */
export function waveLayer(p: WaveParams): HTMLCanvasElement {
  const key = [p.peaks.length, p.pps, p.mode, p.t0, p.spp, p.w, p.h, p.dpr, p.amp, p.color, peaksId(p.peaks)].join('|');
  let c = layers.get(key);
  if (c) {
    // récemment utilisé : remis en fin de liste
    layers.delete(key);
    layers.set(key, c);
    return c;
  }
  c = document.createElement('canvas');
  c.width = Math.max(1, Math.ceil(p.w * p.dpr));
  c.height = Math.max(1, Math.ceil(p.h * p.dpr));
  renderInto(c.getContext('2d')!, p);
  layers.set(key, c);
  while (layers.size > 12) layers.delete(layers.keys().next().value!);
  return c;
}

/** Identifiant d'un tableau de crêtes (deux médias de même longueur ne partagent pas leur calque). */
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
  const idle = waveLayer({ ...base, color: WAVE_COLOR });
  if (playedX === undefined || playedX <= 0) {
    g.drawImage(idle, x, y, base.w, base.h);
    return;
  }
  const played = waveLayer({ ...base, color: WAVE_PLAYED_COLOR });
  const px = Math.min(base.w, playedX);
  const sx = px * base.dpr;
  // partie jouée, puis le reste (découpes aux pixels physiques : pas de couture)
  if (sx > 0) g.drawImage(played, 0, 0, sx, played.height, x, y, px, base.h);
  if (px < base.w) g.drawImage(idle, sx, 0, idle.width - sx, idle.height, x + px, y, base.w - px, base.h);
}
