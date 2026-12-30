// Cache de waveform : par tranche de 5 ms (PPS points par seconde), min / max du canal gauche, puis du droit,
// puis pour chaque canal la répartition des niveaux (|échantillon| atteint par 50, 25, 10 et 2 % des
// échantillons de la tranche), qui donne le rendu de la waveform et sert au calage automatique.

export const PPS = 200;
/** Niveaux stockés par canal : |échantillon| atteint par 50, 25, 10 et 2 % des échantillons d'une tranche. */
export const QUANTILES = [0.5, 0.75, 0.9, 0.98];
/** Octets par point dans le cache : min G, max G, min D, max D, niveaux G (4), niveaux D (4). */
export const PEAK_STRIDE = 4 + 2 * QUANTILES.length;

/** Cache de waveform de deux canaux (r = l pour un son mono). */
export function computePeaks(l: Float32Array, r: Float32Array, sampleRate: number): Int8Array {
  return slicePeaks(l, r, 1, 0, 0, l.length, sampleRate / PPS);
}

/**
 * Même format que le cache, pour une tranche de `step` échantillons (fractionnaire) : sert aussi au détail
 * d'une vue zoomée, calculé sur le PCM entrelacé (`stride` 2, canaux aux décalages `offL` et `offR`).
 * `n` : nombre d'échantillons par canal. `win` : fenêtre d'analyse minimale (échantillons), centrée sur la
 * tranche, quand les tranches sont très courtes : les niveaux restent ceux d'un son, pas d'un échantillon isolé.
 */
export function slicePeaks(l: Float32Array, r: Float32Array, stride: number, offL: number, offR: number, n: number, step: number, win = 0): Int8Array {
  const points = Math.ceil(n / step);
  const peaks = new Int8Array(points * PEAK_STRIDE);
  const q = (v: number) => Math.max(-127, Math.min(127, Math.round(v * 127)));
  const span = Math.max(step, win);
  const absL = new Float32Array(Math.ceil(span) + 2);
  const absR = new Float32Array(Math.ceil(span) + 2);
  for (let p = 0; p < points; p++) {
    let a = Math.floor(p * step);
    let b = Math.min(n, Math.max(a + 1, Math.floor((p + 1) * step)));
    if (win > step) {
      const c = (p + 0.5) * step;
      a = Math.max(0, Math.floor(c - win / 2));
      b = Math.min(n, Math.max(a + 1, Math.floor(c + win / 2)));
    }
    const m = b - a;
    let llo = 0;
    let lhi = 0;
    let rlo = 0;
    let rhi = 0;
    for (let i = a; i < b; i++) {
      const vl = l[i * stride + offL];
      const vr = r[i * stride + offR];
      absL[i - a] = Math.abs(vl);
      absR[i - a] = Math.abs(vr);
      if (vl < llo) llo = vl;
      if (vl > lhi) lhi = vl;
      if (vr < rlo) rlo = vr;
      if (vr > rhi) rhi = vr;
    }
    const o = PEAK_STRIDE * p;
    peaks[o] = q(llo);
    peaks[o + 1] = q(lhi);
    peaks[o + 2] = q(rlo);
    peaks[o + 3] = q(rhi);
    if (m > 0) {
      const sl = absL.subarray(0, m).sort();
      const sr = absR.subarray(0, m).sort();
      QUANTILES.forEach((f, k) => {
        const idx = Math.min(m - 1, Math.floor(f * m));
        peaks[o + 4 + k] = q(sl[idx]);
        peaks[o + 4 + QUANTILES.length + k] = q(sr[idx]);
      });
    }
  }
  return peaks;
}
