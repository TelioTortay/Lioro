// Tête de lecture déplacée à la souris : l'interface montre tout de suite la position demandée, sans attendre
// l'aller-retour jusqu'au moteur audio (sinon elle traîne derrière la souris et semble accrocher quand on change
// de sens), puis rend la main au moteur dès qu'il a rejoint cette position.

export interface Scrub {
  /** Position demandée (s). */
  position: number;
  /** Instant de la demande (ms, horloge commune). */
  at: number;
  /** Bouton de la souris encore enfoncé. */
  held: boolean;
}

/** Écart (s) sous lequel la position du moteur est considérée comme rejointe. */
export const SCRUB_TOLERANCE = 0.03;
/** Au-delà (ms après la dernière demande, souris relâchée), le moteur reprend la main quoi qu'il arrive. */
export const SCRUB_TIMEOUT_MS = 500;

/**
 * Position à afficher à l'instant `now` pendant un déplacement, ou null quand c'est celle du moteur
 * (`engine`, déjà extrapolée à `now`) qui fait foi. Pendant la lecture, la position demandée avance avec le temps.
 */
export function scrubPosition(s: Scrub | null, engine: number, playing: boolean, now: number): number | null {
  if (!s) return null;
  const expected = s.position + (playing ? Math.max(0, now - s.at) / 1000 : 0);
  if (s.held) return expected;
  if (now - s.at > SCRUB_TIMEOUT_MS || Math.abs(engine - expected) < SCRUB_TOLERANCE) return null;
  return expected;
}
