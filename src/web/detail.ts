// Waveform détaillée d'une vue zoomée. Le cache du média (200 points par seconde) suffit tant qu'une tranche
// couvre au moins un pixel ; au-delà, le passage visible (plus une marge de chaque côté, pour défiler sans
// attendre) est recalculé sur le PCM décodé, une tranche par pixel physique, avec le même rendu par niveaux.
// En attendant la réponse, la vue garde le meilleur rendu disponible.

import { api, getState } from './store';

interface Detail {
  key: string;
  peaks: Int8Array;
  pps: number;
  origin: number;
  t0: number;
  t1: number;
}

export interface WaveSource {
  peaks: Int8Array;
  pps: number;
  /** Temps de la première tranche. */
  origin: number;
}

/** Le détail n'est demandé qu'au-delà de 1,5 pixel par tranche du cache. */
const DETAIL_ABOVE = 1.5;

let cur: Detail | null = null;
let busy = false;
let next: { file: string; key: string; t0: number; t1: number; cols: number } | null = null;

function request(file: string, key: string, t0: number, t1: number, cols: number): void {
  if (busy) {
    next = { file, key, t0, t1, cols };
    return;
  }
  busy = true;
  void api
    .detailPeaks(file, t0, t1, cols)
    .then((r) => {
      if (r) cur = { key, peaks: r.peaks, pps: r.pps, origin: r.origin, t0, t1 };
    })
    .catch(() => undefined)
    .finally(() => {
      busy = false;
      const n = next;
      next = null;
      if (n) request(n.file, n.key, n.t0, n.t1, n.cols);
    });
}

/**
 * Données à dessiner pour la vue `start`..`end` sur `cols` pixels physiques : le cache du média, ou le
 * détail calculé pour cette vue (demandé au besoin).
 */
export function waveSource(file: string, coarse: { peaks: Int8Array; pps: number }, start: number, end: number, cols: number): WaveSource {
  const span = end - start;
  const need = cols / span; // tranches par seconde voulues
  const base: WaveSource = { peaks: coarse.peaks, pps: coarse.pps, origin: 0 };
  if (!(span > 0) || need <= coarse.pps * DETAIL_ABOVE) return base;
  const sr = getState().settings.audio.sampleRate;
  const key = `${file}|${sr}`;
  const covers = cur && cur.key === key && cur.t0 <= start + 1e-9 && cur.t1 >= end - 1e-9;
  const fits = covers && cur!.pps >= need * 0.9 && cur!.pps <= need * 1.6;
  if (!fits) {
    const margin = span / 2;
    request(file, key, start - margin, end + margin, Math.ceil(cols * 2));
  }
  // en attendant : l'ancien détail s'il couvre la vue et reste plus fin que le cache
  if (covers && cur!.pps > coarse.pps) return { peaks: cur!.peaks, pps: cur!.pps, origin: cur!.origin };
  return base;
}
