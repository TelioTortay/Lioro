// Position de lecture extrapolée entre deux états du moteur, et boucle d'animation partagée.

import { useEffect, useRef, useState } from 'preact/hooks';
import { now } from '../shared/clock';
import { scrubPosition, type Scrub } from '../shared/scrub';
import { api, getState } from './store';

export function nowMs(): number {
  return now();
}

/** Position (s) entendue maintenant. */
export function playPosition(): number {
  return positionAt(nowMs());
}

/** Position (s) entendue à l'instant `ms` (même horloge que nowMs), proche de maintenant. */
export function positionAt(ms: number): number {
  const st = getState().status?.transport;
  if (!st) return 0;
  const engine = st.playing ? Math.min(st.position + (ms - st.at) / 1000, st.duration) : st.position;
  const s = scrubPosition(scrub, engine, st.playing, ms);
  if (s === null) {
    if (scrub && !scrub.held) scrub = null;
    return engine;
  }
  return st.duration ? Math.min(s, st.duration) : s;
}

let scrub: Scrub | null = null;

/** Tête de lecture déplacée à la souris (bouton enfoncé) : affichée là tout de suite, et le moteur y est envoyé. */
export function scrubTo(position: number): void {
  scrub = { position, at: nowMs(), held: true };
  api.engine({ t: 'seek', position });
}

/** Fin du déplacement : la position demandée reste affichée jusqu'à ce que le moteur l'ait rejointe. */
export function endScrub(): void {
  if (scrub) scrub.held = false;
}

export function isPlaying(): boolean {
  return !!getState().status?.transport.playing;
}

const frameCallbacks = new Set<() => void>();
let rafId = 0;
function loop(): void {
  frameCallbacks.forEach((cb) => cb());
  rafId = frameCallbacks.size ? requestAnimationFrame(loop) : 0;
}

/** Appelle `cb` à chaque image d'affichage. */
export function useFrame(cb: () => void): void {
  const ref = useRef(cb);
  ref.current = cb;
  useEffect(() => {
    const f = () => ref.current();
    frameCallbacks.add(f);
    if (!rafId) rafId = requestAnimationFrame(loop);
    return () => void frameCallbacks.delete(f);
  }, []);
}

/** Valeur calculée à chaque image ; le composant n'est redessiné que si elle change. */
export function useFrameValue<T>(compute: () => T): T {
  const [v, setV] = useState(compute);
  const last = useRef(v);
  useFrame(() => {
    const n = compute();
    if (n !== last.current) {
      last.current = n;
      setV(n);
    }
  });
  return v;
}

/** Timecode entrant (s depuis 00:00:00:00) maintenant, ou null. */
export function tcInSeconds(): number | null {
  const t = getState().status?.tcIn;
  if (!t || t.seconds === null) return null;
  return t.running ? t.seconds + (nowMs() - t.at) / 1000 : t.seconds;
}
