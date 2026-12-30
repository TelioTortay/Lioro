// Horloge commune à tous les processus (ms depuis l'epoch, haute résolution) : le moteur date ses états avec,
// l'interface en déduit la position entendue (position + temps écoulé depuis).
//
// performance.timeOrigin + performance.now() ne suffit pas : sur Mac, performance.now() s'arrête pendant la
// mise en veille. Un processus lancé ou rechargé après une veille (moteur audio relancé, page rechargée) se
// trouvait alors décalé de la durée de la veille sur les autres : position extrapolée fausse de plusieurs
// minutes en lecture (faux pré-roll, timecode décalé). L'horloge suit donc l'heure du système (Date.now), avec
// la résolution de performance.now() : petit écart rattrapé en douceur, saut franc (veille, heure changée)
// repris d'un coup.

/** Écart (ms) au-delà duquel l'horloge est recalée d'un coup sur l'heure du système. */
export const CLOCK_STEP_MS = 250;
/** Écart (ms) toléré sans correction (Date.now n'est qu'à la milliseconde). */
const DEADBAND_MS = 1.5;
/** Part de l'écart rattrapée à chaque lecture de l'horloge, au-delà de la tolérance. */
const SLEW = 0.002;

export class CommonClock {
  private base: number;
  private last = -Infinity;

  constructor(
    private perf: () => number,
    private wall: () => number,
  ) {
    this.base = wall() - perf();
  }

  now(): number {
    const p = this.perf();
    const d = this.wall() - (this.base + p);
    if (Math.abs(d) > CLOCK_STEP_MS) {
      // saut franc (veille, heure changée) : repris tel quel, même en arrière
      this.base += d;
      this.last = this.base + p;
      return this.last;
    }
    if (Math.abs(d) > DEADBAND_MS) this.base += d * SLEW;
    // le rattrapage en douceur ne fait jamais reculer l'horloge
    this.last = Math.max(this.last, this.base + p);
    return this.last;
  }

  /** Instant exprimé en performance.now() (horodatage d'un événement) -> horloge commune. */
  fromPerf(p: number): number {
    this.now();
    return this.base + p;
  }

  /** Horloge commune -> performance.now() (envoi MIDI programmé). */
  toPerf(t: number): number {
    this.now();
    return t - this.base;
  }
}

const clock = new CommonClock(
  () => performance.now(),
  () => Date.now(),
);

export const now = (): number => clock.now();
export const fromPerf = (p: number): number => clock.fromPerf(p);
export const toPerf = (t: number): number => clock.toPerf(t);
