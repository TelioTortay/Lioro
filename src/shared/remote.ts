// Page web en lecture seule (téléphones, autres postes) : données envoyées par le serveur de Lioro.

import type { Cue, CueType, FrameRate, TransportState } from './types';

export interface RemoteTrack {
  id: string;
  name: string;
  duration: number;
  tcStart: string;
  fps: FrameRate;
  preRoll: number;
  cues: Cue[];
  /** Les canaux dessinés dans la waveform (le canal d'un LTC enregistré est exclu). */
  wave: 'mix' | 'left' | 'right';
}

export interface RemoteShow {
  name: string;
  cueTypes: CueType[];
  tracks: RemoteTrack[];
  /** Compte à rebours avant une cue (s), comme dans l'app. */
  countdown: number;
  version: string;
}

/** Événements du flux /api/events (Server-Sent Events). */
export type RemoteEvent =
  | { t: 'show'; show: RemoteShow }
  /** `serverTime` : horloge du serveur à l'envoi (ms), pour caler l'horloge du téléphone. */
  | { t: 'status'; transport: TransportState; serverTime: number };
