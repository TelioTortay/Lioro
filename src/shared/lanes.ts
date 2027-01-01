// Lignes et segments de cues de la timeline (une par type affiché), prochaine cue et texte du compte à rebours.

import { T } from './i18n';
import type { Cue, CueType } from './types';

export interface Lane {
  /** Type de la ligne ; null : cues dont le type n'existe plus dans le show. */
  type: CueType | null;
  cues: Cue[];
}

/** Une ligne par type visible, dans l'ordre des types, puis une ligne pour les cues sans type connu (s'il y en a). */
export function cueLanes(cues: Cue[], types: CueType[]): Lane[] {
  const lanes: Lane[] = types.filter((t) => t.visible !== false).map((type) => ({ type, cues: [] }));
  const byId = new Map(lanes.map((l) => [l.type!.id, l]));
  const known = new Set(types.map((t) => t.id));
  const orphans: Cue[] = [];
  for (const c of cues) {
    const l = byId.get(c.type);
    if (l) l.cues.push(c);
    else if (!known.has(c.type)) orphans.push(c);
  }
  if (orphans.length) lanes.push({ type: null, cues: orphans });
  return lanes;
}

/** Cue visée sur une ligne : la plus proche dont le repère est entre `before` à droite et `after` à gauche du point (s). */
export function pickCue(cues: Cue[], time: number, before: number, after: number): Cue | null {
  let best: Cue | null = null;
  let bd = Infinity;
  for (const c of cues) {
    const d = time - c.time;
    if (d < -before || d > after || Math.abs(d) >= bd) continue;
    bd = Math.abs(d);
    best = c;
  }
  return best;
}

/** Prochaine cue (cues triées), et celles qui tombent en même temps qu'elle (moins de 0,1 s après). */
export function upcoming(cues: Cue[], pos: number): { next: Cue; together: Cue[] } | null {
  const i = cues.findIndex((c) => c.time > pos + 1e-6);
  if (i < 0) return null;
  const next = cues[i];
  const together: Cue[] = [];
  for (let k = i + 1; k < cues.length && cues[k].time - next.time < 0.1; k++) together.push(cues[k]);
  return { next, together };
}

export interface Segment {
  cue: Cue;
  /** Rang de la cue dans la liste. */
  index: number;
  /** Fin du segment : prochaine cue du même type, ou fin du morceau. */
  end: number;
}

/**
 * Segment de chaque cue (cues triées), de son départ à la prochaine cue du même type : des cues de types différents
 * lancées ensemble gardent chacune le leur. Deux cues du même type lancées ensemble (moins de 0,1 s) aussi.
 */
export function cueSegments(cues: Cue[], duration: number): Segment[] {
  return cues.map((cue, index) => {
    const after = cues.slice(index + 1).find((c) => c.type === cue.type && c.time - cue.time >= 0.1);
    return { cue, index, end: after?.time ?? Math.max(duration, cue.time) };
  });
}

/** Segments en cours, puis `count` au plus à venir. */
export function runningSegments(segs: Segment[], pos: number, count: number): { running: Segment[]; next: Segment[] } {
  const started = (s: Segment) => s.cue.time <= pos + 1e-6;
  return { running: segs.filter((s) => started(s) && pos + 1e-6 < s.end), next: segs.filter((s) => !started(s)).slice(0, count) };
}

/** « 3,6 s », « 18 s », « 1 min 04 » (dans la langue en cours). */
export function formatIn(d: number): string {
  const v = Math.max(0, d);
  if (v < 9.95) return T.inTenths(v);
  if (v < 60) return T.inSeconds(Math.floor(v));
  return T.inMinutes(Math.floor(v / 60), Math.floor(v % 60));
}

/** Hauteur minimale d'une ligne ; au-delà de la place disponible, les lignes défilent (molette sur leurs têtes). */
const LANE_MIN = 24;
/** Hauteur maximale : avec peu de types, la place qui reste est laissée libre sous les lignes. */
const LANE_MAX = 84;

/** Hauteur d'une ligne : la place partagée entre les lignes, dans des limites lisibles. */
export function laneHeight(room: number, count: number): number {
  return Math.min(LANE_MAX, Math.max(LANE_MIN, room / Math.max(1, count)));
}
