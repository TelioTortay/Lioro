// Tempo d'un morceau : grille de temps (affichage, aimantation des cues, piste de clic) et détection du BPM.

export interface Tempo {
  /** Battements par minute. */
  bpm: number;
  /** Position (s, dans le média) d'un premier temps de mesure. */
  offset: number;
  /** Temps par mesure. */
  beats: number;
}

export function beatLength(t: Tempo): number {
  return 60 / t.bpm;
}

/** Index du temps (non borné, négatif avant `offset`) le plus proche de `time`. */
export function nearestBeatIndex(time: number, t: Tempo): number {
  return Math.round((time - t.offset) / beatLength(t));
}

export function beatTime(index: number, t: Tempo): number {
  return t.offset + index * beatLength(t);
}

/** Temps le plus proche (aimantation). */
export function snapToBeat(time: number, t: Tempo): number {
  return beatTime(nearestBeatIndex(time, t), t);
}

/** Temps entre `from` et `to` : index, position, premier temps d'une mesure. */
export function beatsBetween(from: number, to: number, t: Tempo): { index: number; time: number; downbeat: boolean }[] {
  const len = beatLength(t);
  if (!(len > 0) || to <= from) return [];
  const out: { index: number; time: number; downbeat: boolean }[] = [];
  for (let i = Math.ceil((from - t.offset) / len); ; i++) {
    const time = t.offset + i * len;
    if (time > to || out.length > 20000) break;
    out.push({ index: i, time, downbeat: ((i % t.beats) + t.beats) % t.beats === 0 });
  }
  return out;
}

/** Numéro de mesure (1 = celle qui commence à `offset`) et temps dans la mesure (1..beats). */
export function barBeat(index: number, t: Tempo): { bar: number; beat: number } {
  const bar = Math.floor(index / t.beats);
  return { bar: bar + 1, beat: index - bar * t.beats + 1 };
}

export function sanitizeTempo(raw: unknown): Tempo | null {
  const r = raw as Partial<Tempo> | null;
  if (!r || typeof r !== 'object') return null;
  const bpm = Number(r.bpm);
  if (!(bpm >= 20 && bpm <= 400)) return null;
  return { bpm, offset: Number(r.offset) || 0, beats: Math.max(1, Math.min(16, Math.round(Number(r.beats) || 4))) };
}

// ---------------------------------------------------------------- détection

/**
 * BPM et calage d'un morceau d'après son niveau (`level`, `pps` valeurs par seconde) : les attaques (hausses
 * du niveau) sont autocorrélées sur 60 à 200 BPM, en favorisant les tempos usuels et la période de base face à
 * ses multiples ; puis le calage est le décalage qui fait tomber le plus d'attaques sur la grille.
 * `confidence` : 0 (pas de pulsation nette) à 1.
 */
export function detectTempo(level: Float32Array, pps: number): { bpm: number; offset: number; confidence: number } | null {
  const n = Math.min(level.length, Math.round(pps * 180)); // 3 minutes suffisent
  if (n < pps * 6) return null;
  // attaques : hausse du niveau, moins sa moyenne locale
  const on = new Float32Array(n);
  for (let i = 1; i < n; i++) on[i] = Math.max(0, level[i] - level[i - 1]);
  const win = Math.round(pps * 0.25);
  const flux = new Float32Array(n);
  let acc = 0;
  for (let i = 0; i < n; i++) {
    acc += on[i];
    if (i >= 2 * win) acc -= on[i - 2 * win];
    const c = i - win;
    if (c >= 0) flux[c] = Math.max(0, on[c] - acc / (2 * win));
  }
  let energy = 0;
  for (let i = 0; i < n; i++) energy += flux[i] * flux[i];
  if (energy <= 0) return null;

  const ac = (lag: number): number => {
    const l0 = Math.floor(lag);
    const f = lag - l0;
    let s = 0;
    for (let i = 0; i + l0 + 1 < n; i++) s += flux[i] * (flux[i + l0] * (1 - f) + flux[i + l0 + 1] * f);
    return s / energy;
  };
  const minLag = (60 * pps) / 200;
  const maxLag = (60 * pps) / 60;
  let best = 0;
  let bestScore = -Infinity;
  const raw = new Map<number, number>();
  for (let lag = Math.floor(minLag); lag <= Math.ceil(maxLag); lag++) raw.set(lag, ac(lag));
  for (let lag = Math.floor(minLag); lag <= Math.ceil(maxLag); lag++) {
    const bpm = (60 * pps) / lag;
    // préférence douce pour ~120 BPM, et pour la période dont le double est aussi marqué
    const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 120) / 0.9, 2));
    const score = (raw.get(lag)! + 0.5 * ac(2 * lag)) * prior;
    if (score > bestScore) {
      bestScore = score;
      best = lag;
    }
  }
  // affinage : période et calage ensemble, sur toute la durée (une période juste reste alignée jusqu'au bout)
  const comb = (period: number, phase: number): number => {
    let sum = 0;
    for (let x = phase; x < n - 1; x += period) {
      const i = Math.floor(x);
      sum += Math.max(flux[i], flux[i + 1]);
    }
    return sum;
  };
  const bestPhase = (period: number, step: number): [number, number] => {
    let ph = 0;
    let sc = -1;
    for (let p = 0; p < period; p += step) {
      const v = comb(period, p);
      if (v > sc) {
        sc = v;
        ph = p;
      }
    }
    return [ph, sc];
  };
  let period = best;
  let [phase, score] = bestPhase(best, 1);
  for (let d = -1.2; d <= 1.2; d += 0.02) {
    const [ph, sc] = bestPhase(best + d, 1);
    if (sc > score) [period, phase, score] = [best + d, ph, sc];
  }
  let bpm = (60 * pps) / period;
  // BPM presque rond : rond (musique produite sur une grille)
  if (Math.abs(bpm - Math.round(bpm)) < 0.15) bpm = Math.round(bpm);
  period = (60 * pps) / bpm;
  [phase] = bestPhase(period, 0.25);
  // netteté du pic : 0 si l'autocorrélation est plate (pas de pulsation), vers 1 pour un rythme franc
  const all = [...raw.values()];
  const mean = all.reduce((a, b) => a + b, 0) / all.length;
  const peak = ac(period);
  const confidence = peak > 0 ? Math.max(0, Math.min(1, ((peak - mean) / peak) * 1.6)) : 0;
  return { bpm, offset: phase / pps, confidence };
}
