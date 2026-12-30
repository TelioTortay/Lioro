// MIDI Timecode (MTC) : messages quarter frame (en lecture) et full frame (calage à l'arrêt, après un saut).

import { fpsCode, framesToTc } from './timecode';
import type { FrameRate } from './types';


/**
 * Quarter frame `piece` (0..7) du bloc de huit qui commence à l'image `frame` (en images réelles depuis
 * 00:00:00:00). Les huit morceaux portent le timecode de `frame` ; le récepteur y ajoute deux images.
 */
export function mtcQuarterFrame(frame: number, piece: number, fps: FrameRate): [number, number] {
  const tc = framesToTc(frame, fps);
  const nib = [tc.f & 15, (tc.f >> 4) & 1, tc.s & 15, (tc.s >> 4) & 3, tc.m & 15, (tc.m >> 4) & 3, tc.h & 15, ((tc.h >> 4) & 1) | (fpsCode(fps) << 1)][piece];
  return [0xf1, (piece << 4) | nib];
}

/** Full frame (SysEx universel temps réel) : position exacte, à l'arrêt ou après un saut. */
export function mtcFullFrame(frame: number, fps: FrameRate): number[] {
  const tc = framesToTc(frame, fps);
  return [0xf0, 0x7f, 0x7f, 0x01, 0x01, (fpsCode(fps) << 5) | tc.h, tc.m, tc.s, tc.f, 0xf7];
}

/** Position de lecture (s) connue à l'instant `at` (ms, horloge commune). */
export interface MtcClock {
  position: number;
  at: number;
}

/**
 * Quarter frames à envoyer d'ici `now + aheadMs` (horloge commune, ms), à partir de `nextQ` (quarts d'image
 * depuis 00:00:00:00 ; null : départ ou saut, un full frame part d'abord et les blocs reprennent sur une image
 * paire). `start` : image du début du média (TC de départ + décalage), `rf` : images par seconde réelles.
 */
export function planMtc(nextQ: number | null, clock: MtcClock, start: number, fps: FrameRate, rf: number, now: number, aheadMs: number): { sends: { data: number[]; at: number }[]; nextQ: number } {
  const qTime = (q: number) => clock.at + ((q / 4 - start) / rf - clock.position) * 1000;
  const fNow = start + (clock.position + (now - clock.at) / 1000) * rf;
  const sends: { data: number[]; at: number }[] = [];
  let q = nextQ;
  if (q === null || Math.abs(qTime(q) - now) > 120) {
    sends.push({ data: mtcFullFrame(Math.floor(fNow), fps), at: now });
    q = Math.ceil((fNow * 4) / 8) * 8;
  }
  while (qTime(q) < now + aheadMs) {
    const piece = ((q % 8) + 8) % 8;
    sends.push({ data: mtcQuarterFrame((q - piece) / 4, piece, fps), at: Math.max(now, qTime(q)) });
    q++;
  }
  return { sends, nextQ: q };
}
