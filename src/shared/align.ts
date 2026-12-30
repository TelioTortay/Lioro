// Calage automatique d'une vidéo sur l'audio du morceau, d'après le son de la vidéo.
//
// Le son d'une vidéo est souvent un autre mixage, compressé, à un autre niveau, parfois avec le public : on
// ne compare pas les échantillons mais deux descriptions, tranche de 5 ms par tranche de 5 ms :
//  - les attaques (hausses de niveau) : précises, mais sur une musique très régulière un décalage d'un temps
//    ressemble presque autant ;
//  - l'enveloppe de volume (en log, lissée sur 50 ms) : moins précise, mais elle distingue les mesures et les
//    sections entre elles.
// Pour chaque décalage, la corrélation (de Pearson, sur la partie commune aux deux sons) de chacune est
// calculée par FFT ; le décalage retenu maximise leur somme, affiné entre deux tranches.

import { PEAK_STRIDE, QUANTILES } from './peaks';

export type AlignChannels = 'mix' | 'left' | 'right';

/** Niveau par tranche (0..1), d'après le cache de waveform (niveau atteint par 25 % des échantillons). */
export function levels(peaks: Int8Array, mode: AlignChannels = 'mix'): Float32Array {
  const S = PEAK_STRIDE;
  const Q = QUANTILES.length;
  const n = Math.floor(peaks.length / S);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const l = peaks[S * i + 4 + 1];
    const r = peaks[S * i + 4 + Q + 1];
    out[i] = (mode === 'left' ? l : mode === 'right' ? r : Math.max(l, r)) / 127;
  }
  return out;
}

/** Moyenne glissante sur ±w points. */
function smooth(x: Float32Array, w: number): Float32Array {
  const n = x.length;
  const out = new Float32Array(n);
  let acc = 0;
  for (let i = 0; i < n + w; i++) {
    if (i < n) acc += x[i];
    if (i - 2 * w - 1 >= 0) acc -= x[i - 2 * w - 1];
    const c = i - w;
    if (c >= 0 && c < n) out[c] = acc / (Math.min(n - 1, c + w) - Math.max(0, c - w) + 1);
  }
  return out;
}

/** Attaques : hausse du niveau (compressé), moins la moyenne locale, positive seulement. */
export function onsets(level: Float32Array, pps: number): Float32Array {
  const n = level.length;
  const on = new Float32Array(n);
  for (let i = 1; i < n; i++) on[i] = Math.max(0, Math.sqrt(level[i]) - Math.sqrt(level[i - 1]));
  const mean = smooth(on, Math.max(1, Math.round(pps * 0.1)));
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.max(0, on[i] - mean[i]);
  return out;
}

/** Enveloppe de volume : niveau en log (indifférent au gain), lissée sur ±25 ms. */
export function envelope(level: Float32Array, pps: number): Float32Array {
  const lg = new Float32Array(level.length);
  for (let i = 0; i < level.length; i++) lg[i] = Math.log(level[i] + 0.003);
  return smooth(lg, Math.max(1, Math.round(pps * 0.025)));
}

/**
 * Corrélation de Pearson de `v` décalé de k contre `a` (a[i + k] face à v[i]), sur la partie commune, pour
 * k de `lo` à `hi`. Sommes croisées par FFT, sommes de chaque côté par cumuls.
 */
export function correlate(a: Float32Array, v: Float32Array, lo: number, hi: number): Float64Array {
  const na = a.length;
  const nv = v.length;
  let size = 1;
  while (size < na + nv) size <<= 1;
  const ar = new Float64Array(size);
  const ai = new Float64Array(size);
  const vr = new Float64Array(size);
  const vi = new Float64Array(size);
  for (let i = 0; i < na; i++) ar[i] = a[i];
  for (let i = 0; i < nv; i++) vr[i] = v[i];
  fft(ar, ai, false);
  fft(vr, vi, false);
  // A · conj(V) : c[k] = Σ a[i + k] · v[i]
  for (let i = 0; i < size; i++) {
    const re = ar[i] * vr[i] + ai[i] * vi[i];
    const im = ai[i] * vr[i] - ar[i] * vi[i];
    ar[i] = re;
    ai[i] = im;
  }
  fft(ar, ai, true);
  const cum = (x: Float32Array, sq: boolean) => {
    const c = new Float64Array(x.length + 1);
    for (let i = 0; i < x.length; i++) c[i + 1] = c[i] + (sq ? x[i] * x[i] : x[i]);
    return c;
  };
  const sa = cum(a, false);
  const saa = cum(a, true);
  const sv = cum(v, false);
  const svv = cum(v, true);
  const out = new Float64Array(hi - lo + 1);
  for (let k = lo; k <= hi; k++) {
    const a0 = Math.max(0, k);
    const a1 = Math.min(na, nv + k);
    const n = a1 - a0;
    if (n < 2) continue;
    const v0 = a0 - k;
    const v1 = a1 - k;
    const Sa = sa[a1] - sa[a0];
    const Sv = sv[v1] - sv[v0];
    const Saa = saa[a1] - saa[a0];
    const Svv = svv[v1] - svv[v0];
    const Sav = ar[(k + size) % size];
    const den = Math.sqrt(Math.max(0, n * Saa - Sa * Sa) * Math.max(0, n * Svv - Sv * Sv));
    out[k - lo] = den > 1e-12 ? (n * Sav - Sa * Sv) / den : 0;
  }
  return out;
}

export interface AlignResult {
  /** Décalage de la vidéo (s) : un son à t dans la vidéo est à t + offset dans le morceau. */
  offset: number;
  /** 0..1 : ressemblance des deux sons au décalage trouvé, et netteté face au meilleur autre candidat. */
  confidence: number;
  /** Corrélations au décalage trouvé : attaques, enveloppe (-1..1). */
  onsetR: number;
  envelopeR: number;
}

/**
 * Décalage qui superpose au mieux le son de la vidéo à celui du morceau (niveaux par tranche, `pps` points
 * par seconde). Décalages essayés : ceux où les deux sons se recouvrent d'au moins 5 s (ou de la moitié du
 * plus court).
 */
export function alignLevels(track: Float32Array, video: Float32Array, pps: number): AlignResult | null {
  const na = track.length;
  const nv = video.length;
  if (na < pps || nv < pps) return null;
  const minOverlap = Math.min(5 * pps, Math.floor(Math.min(na, nv) / 2));
  const lo = -(nv - minOverlap);
  const hi = na - minOverlap;
  if (hi < lo) return null;
  const on = correlate(onsets(track, pps), onsets(video, pps), lo, hi);
  const env = correlate(envelope(track, pps), envelope(video, pps), lo, hi);
  const score = (i: number) => on[i] + env[i];
  let best = 0;
  for (let i = 1; i < on.length; i++) if (score(i) > score(best)) best = i;
  // meilleur autre candidat, hors du voisinage du pic (±150 ms)
  const excl = Math.round(pps * 0.15);
  let second = -2;
  for (let i = 0; i < on.length; i++) if (Math.abs(i - best) > excl) second = Math.max(second, score(i));
  // affinage entre deux tranches
  let frac = 0;
  if (best > 0 && best < on.length - 1) {
    const y0 = score(best - 1);
    const y1 = score(best);
    const y2 = score(best + 1);
    const den = y0 - 2 * y1 + y2;
    if (den < 0) frac = Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / den));
  }
  const top = score(best);
  const clamp = (x: number) => Math.max(0, Math.min(1, x));
  // ressemblance : nulle sous 0,5 (sons sans rapport), pleine à 1,5 ; netteté : pleine à 0,05 d'avance
  const confidence = clamp((top - 0.5) / 1) * clamp((top - second) / 0.05);
  return { offset: (lo + best + frac) / pps, confidence, onsetR: on[best], envelopeR: env[best] };
}

/** FFT complexe en place (taille : puissance de 2) ; `inverse` divise par la taille. */
export function fft(re: Float64Array, im: Float64Array, inverse: boolean): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inverse ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < half; k++) {
        const a = i + k;
        const b = a + half;
        const xr = re[b] * cr - im[b] * ci;
        const xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr;
        im[b] = im[a] - xi;
        re[a] += xr;
        im[a] += xi;
        const t = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = t;
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
  }
}

/** Calage de la vidéo sur le morceau d'après leurs caches de waveform (même nombre de points par seconde). */
export function alignPeaks(trackPeaks: Int8Array, videoPeaks: Int8Array, pps: number, mode: AlignChannels = 'mix'): AlignResult | null {
  return alignLevels(levels(trackPeaks, mode), levels(videoPeaks, 'mix'), pps);
}
