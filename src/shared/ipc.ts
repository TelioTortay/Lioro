// Messages entre le processus principal et le processus audio.

import type { AudioDevice, EngineStatus, EngineTrack, FrameRate, Settings } from './types';

export type ToAudio =
  | { t: 'settings'; settings: Settings }
  | { t: 'track'; track: EngineTrack | null }
  | { t: 'play' }
  | { t: 'pause' }
  | { t: 'toggle' }
  | { t: 'seek'; position: number }
  /** Déplacement relatif (s). */
  | { t: 'nudge'; delta: number }
  | { t: 'devices' }
  /** Timecode MTC reçu par l'interface (Web MIDI) : image au début de laquelle on était à `at` (ms). */
  | { t: 'tcIn'; frames: number; fps: FrameRate; at: number; running: boolean }
  /** Follow TC. */
  | { t: 'follow'; on: boolean }
  | { t: 'quit' };

export type FromAudio =
  | { t: 'status'; status: EngineStatus }
  | { t: 'devices'; devices: AudioDevice[] }
  | { t: 'ended'; trackId: string }
  | { t: 'log'; message: string };
