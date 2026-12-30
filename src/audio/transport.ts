// Horloge de lecture.
//
// La position est une droite (position d'ancrage + temps écoulé) sur l'horloge système. Quand une interface
// audio tourne, c'est elle qui fait foi : à chaque buffer, l'interface « maître » rapporte la position réelle
// de ce qu'elle va jouer à l'instant de sortie, et l'ancrage est rapproché en douceur. Le timecode Art-Net et
// l'affichage, lus sur cette droite, suivent donc ce qu'on entend, sans dériver avec l'horloge de la carte.

import { now } from '../shared/clock';

/** Horloge commune (ms depuis l'epoch, haute résolution), comparable d'un processus à l'autre. */
export { now };

export class Transport {
  playing = false;
  private anchorPos = 0;
  private anchorAt = now();
  /** Bornes : -pré-roll .. durée du média. */
  min = 0;
  max = 0;
  /** Incrémenté à chaque saut (lecture, pause, déplacement) : les interfaces audio se recalent. */
  epoch = 0;

  position(at = now()): number {
    if (!this.playing) return this.anchorPos;
    return this.anchorPos + (at - this.anchorAt) / 1000;
  }

  play(at = now()): void {
    if (this.playing) return;
    this.anchorAt = at;
    this.playing = true;
    this.epoch++;
  }

  pause(at = now()): void {
    if (!this.playing) return;
    this.anchorPos = this.clamp(this.position(at));
    this.anchorAt = at;
    this.playing = false;
    this.epoch++;
  }

  seek(pos: number, at = now()): void {
    this.anchorPos = this.clamp(pos);
    this.anchorAt = at;
    this.epoch++;
  }

  clamp(pos: number): number {
    return Math.min(this.max, Math.max(this.min, pos));
  }

  /**
   * L'interface maître va jouer `actual` (s) à l'instant `at` : on rapproche la droite de cette mesure.
   * Petit écart (gigue des rappels, dérive de l'horloge de la carte) : correction douce. Grand écart :
   * recalage direct.
   */
  follow(actual: number, at: number): void {
    if (!this.playing) return;
    const err = actual - this.position(at);
    if (Math.abs(err) > 0.25) {
      this.anchorPos = actual;
      this.anchorAt = at;
    } else this.anchorPos += err * 0.05;
  }
}
