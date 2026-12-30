// Calage d'une vidéo muette sur la position de lecture du moteur audio.
//
// Un déplacement dans une vidéo (seek) prend du temps : décodage depuis l'image clé précédente, parfois
// plusieurs centaines de ms. Se placer sur la position actuelle puis lancer la lecture donne une vidéo en
// retard d'autant, qui se replace, prend encore du retard… d'où des secondes de saccade. Ici :
//  - en lecture, la vidéo se place un peu en avance (durée d'un seek, mesurée et retenue), reste en pause,
//    puis démarre quand l'audio atteint cette image ;
//  - ensuite, l'écart restant est rattrapé par une petite correction de vitesse, sans nouveau saut ;
//  - l'écart est mesuré sur les images réellement affichées (requestVideoFrameCallback) quand c'est
//    possible : position de l'image affichée comparée à celle de l'audio au même instant.

/** Ce que le calage utilise d'un HTMLVideoElement. */
export interface VideoLike {
  currentTime: number;
  readonly duration: number;
  readonly paused: boolean;
  readonly seeking: boolean;
  readonly readyState: number;
  playbackRate: number;
  play(): Promise<void> | void;
  pause(): void;
}

/** Vidéo en retard de plus de ça (s) : replacée par un seek plutôt que rattrapée par la vitesse. */
export const BEHIND_S = 0.15;
/** Vidéo en avance de plus de ça (s) : mise en pause jusqu'à ce que l'audio la rejoigne (pas de seek). */
export const AHEAD_S = 0.12;
/** Saut de la position de lecture (s) : clic sur la timeline, raccourci… */
const JUMP_S = 0.2;
/** Écart toléré sans correction, en fraction d'image. */
const DEADBAND_FRAMES = 0.25;
/** Correction de vitesse : par seconde d'écart, et au plus. */
const GAIN = 2.2;
const MAX_RATE = 0.08;
/** Démarrage manqué de plus de ça : nouveau seek (au plus deux fois de suite). */
const LATE_START_S = 0.12;
const MAX_RETRIES = 3;

export type SyncPhase = 'idle' | 'seeking' | 'armed' | 'running' | 'out';

export class VideoSync {
  phase: SyncPhase = 'idle';
  /** Durée d'un seek (s), retenue (lissée, mais suit vite une hausse). */
  seekLatency = 0.3;
  /** Avance donnée à play() : délai entre l'appel et la première image en mouvement. */
  startLead = 0.03;
  /** Seeks faits en lecture (statistique, essais). */
  seeks = 0;
  private seekTo = 0;
  private seekAt = 0;
  private seekLead = 0;
  private lastTarget: number | null = null;
  private lastNow = 0;
  private retries = 0;
  private startedAt = 0;
  private learned = false;
  /** Écart mesuré sur les images affichées (s, positif : vidéo en avance), et instant de la mesure. */
  private frameDrift: number | null = null;
  private frameDriftAt = 0;

  /** Écart actuel connu (s, positif : vidéo en avance), ou null. */
  drift: number | null = null;

  /** Oublie l'état (autre vidéo). */
  reset(): void {
    this.phase = 'idle';
    this.frameDrift = null;
    this.drift = null;
    this.retries = 0;
    this.lastTarget = null;
  }

  /**
   * Image affichée (requestVideoFrameCallback) : `mediaTime` de l'image, `target` = position vidéo attendue
   * à l'instant où elle s'affiche ; `now` en secondes.
   */
  onFrame(mediaTime: number, target: number, now: number): void {
    if (this.phase !== 'running') return;
    const d = mediaTime - target;
    this.frameDrift = this.frameDrift === null || now - this.frameDriftAt > 0.5 ? d : this.frameDrift + (d - this.frameDrift) * 0.25;
    this.frameDriftAt = now;
  }

  /**
   * Appelé à chaque image d'affichage. `target` : position attendue dans la vidéo (s, peut sortir de la
   * vidéo) ; `now` : horloge en secondes ; `frame` : durée d'une image (s).
   */
  update(v: VideoLike, target: number, playing: boolean, now: number, frame: number): void {
    if (v.readyState < 1) return;
    // saut de la position (clics successifs sur la timeline…) : chaque saut repart de zéro
    const expected = this.lastTarget === null ? target : this.lastTarget + (playing ? now - this.lastNow : 0);
    const jumped = Math.abs(target - expected) > JUMP_S;
    this.lastTarget = target;
    this.lastNow = now;
    if (jumped) this.retries = 0;
    const dur = v.duration || 0;
    // hors de la vidéo : à l'arrêt, prête à repartir de son début si on s'en approche
    if (target < 0 || (dur > 0 && target >= dur)) {
      if (!v.paused) v.pause();
      if (playing && target < 0 && target > -2 - this.seekLatency) {
        if (this.phase !== 'armed' && this.phase !== 'seeking') this.seek(v, 0, now, false);
      } else this.phase = 'out';
      if (this.phase === 'out' || !playing) return;
    }

    if (!playing) {
      this.phase = 'idle';
      this.frameDrift = null;
      this.drift = null;
      if (!v.paused) v.pause();
      if (v.playbackRate !== 1) v.playbackRate = 1;
      if (!v.seeking && Math.abs(v.currentTime - target) > frame / 2) v.currentTime = target;
      return;
    }

    switch (this.phase) {
      case 'idle':
      case 'out': {
        // départ de la lecture : déjà sur la bonne image (arrêt), on démarre tout de suite
        if (!v.seeking && v.readyState >= 2 && Math.abs(v.currentTime - target) < frame) this.start(v, now);
        else this.seek(v, target, now, true);
        return;
      }
      case 'seeking': {
        // nouveau saut pendant un seek : on vise tout de suite la nouvelle position (le seek en cours est
        // abandonné), sauf si elle tombe dans ce que le seek en cours couvre déjà
        if (jumped && (target > this.seekTo || target < this.seekTo - this.seekLead - 0.25)) {
          this.seek(v, target, now, true);
          return;
        }
        if (v.seeking || v.readyState < 2) {
          // seek interminable (fichier lourd) : on repart de la position actuelle
          if (now - this.seekAt > 4) this.seek(v, target, now, true);
          return;
        }
        const lat = now - this.seekAt;
        this.seekLatency = lat > this.seekLatency ? lat : this.seekLatency * 0.7 + lat * 0.3;
        this.phase = 'armed';
        this.armed(v, target, now);
        return;
      }
      case 'armed':
        this.armed(v, target, now);
        return;
      case 'running':
        this.running(v, target, now, frame);
        return;
    }
  }

  private seek(v: VideoLike, target: number, now: number, ahead: boolean): void {
    if (!v.paused) v.pause();
    if (v.playbackRate !== 1) v.playbackRate = 1;
    const dur = v.duration || Infinity;
    const lead = ahead ? Math.min(2.5, this.seekLatency * 1.25 + 0.06) : 0;
    this.seekTo = Math.max(0, Math.min(dur - 0.05, target + lead));
    this.seekLead = this.seekTo - target;
    v.currentTime = this.seekTo;
    this.seekAt = now;
    this.phase = 'seeking';
    this.frameDrift = null;
    this.seeks++;
  }

  private armed(v: VideoLike, target: number, now: number): void {
    const late = target - this.seekTo;
    this.drift = -late;
    // la position est repartie en arrière (nouveau saut) : attendre l'audio serait trop long
    if (late < -(this.seekLead + 0.25)) {
      this.seek(v, target, now, true);
      return;
    }
    if (late < -this.startLead) return;
    if (late > LATE_START_S && this.retries < MAX_RETRIES) {
      // seek plus long que prévu (la durée retenue vient d'augmenter) : on recommence avec plus d'avance
      this.retries++;
      this.seek(v, target, now, true);
      return;
    }
    this.start(v, now);
  }

  private start(v: VideoLike, now: number): void {
    this.retries = 0;
    this.phase = 'running';
    this.startedAt = now;
    this.learned = false;
    this.frameDrift = null;
    if (v.playbackRate !== 1) v.playbackRate = 1;
    const p = v.play();
    if (p && typeof (p as Promise<void>).catch === 'function') (p as Promise<void>).catch(() => undefined);
  }

  private running(v: VideoLike, target: number, now: number, frame: number): void {
    if (v.seeking) return;
    const fresh = this.frameDrift !== null && now - this.frameDriftAt < 0.25;
    const drift = fresh ? this.frameDrift! : v.paused ? null : v.currentTime - target;
    if (drift === null) {
      // play() refusé ou vidéo arrêtée d'elle-même : on recommence
      if (v.paused && now - this.startedAt > 0.5) this.seek(v, target, now, true);
      return;
    }
    this.drift = drift;
    // délai de démarrage appris sur la première mesure fiable
    if (!this.learned && fresh && now - this.startedAt > 0.15) {
      this.learned = true;
      this.startLead = Math.max(0, Math.min(0.2, this.startLead - drift * 0.7));
    }
    if (drift < -BEHIND_S) {
      this.seek(v, target, now, true);
      return;
    }
    if (drift > AHEAD_S) {
      if (drift > 2) {
        this.seek(v, target, now, true);
        return;
      }
      // en avance : la vidéo attend l'audio sur son image actuelle
      v.pause();
      if (v.playbackRate !== 1) v.playbackRate = 1;
      this.seekTo = v.currentTime;
      this.seekLead = drift;
      this.phase = 'armed';
      this.frameDrift = null;
      return;
    }
    const dead = frame * DEADBAND_FRAMES;
    let rate = 1;
    if (Math.abs(drift) > dead) rate = 1 - Math.max(-MAX_RATE, Math.min(MAX_RATE, drift * GAIN));
    // pas de micro-changements (chaque changement de vitesse peut coûter une image)
    if (Math.abs(v.playbackRate - rate) > 0.005 || (rate === 1 && v.playbackRate !== 1)) v.playbackRate = rate;
  }
}
