// Types partagés entre le processus principal, le processus audio et l'interface.

import type { LangPref } from './i18n';
import type { Msg } from './i18n/messages';
import type { Tempo } from './tempo';

export type FrameRate = 24 | 25 | 29.97 | 30;
export const FRAME_RATES: FrameRate[] = [24, 25, 29.97, 30];

// ---------------------------------------------------------------- Show (fichier .lioro)

export type CueShapeKind = 'triangle' | 'circle' | 'square' | 'shield' | 'diamond';
export const CUE_SHAPES: CueShapeKind[] = ['triangle', 'circle', 'square', 'shield', 'diamond'];

export interface CueType {
  id: string;
  name: string;
  color: string;
  /** Forme du repère sur la timeline. */
  shape: CueShapeKind;
  /** Cues de ce type affichées (timeline, liste, prochaine cue, page web). */
  visible: boolean;
  /** Cues de ce type verrouillées : ni déplacées, ni modifiées, ni supprimées. */
  locked: boolean;
  /** Compte à rebours avant les cues de ce type. */
  countdown: boolean;
  /** Message OSC envoyé au passage d'une cue de ce type (vide : aucun). Ex. /gma3/cmd "Go+ Sequence {label}". */
  osc: string;
}

/** Cues affichées : celles dont le type est visible (un type inconnu reste visible). */
export function visibleCues(cues: Cue[], types: CueType[]): Cue[] {
  const hidden = new Set(types.filter((t) => t.visible === false).map((t) => t.id));
  return hidden.size ? cues.filter((c) => !hidden.has(c.type)) : cues;
}

/** Fondus en cours à une position : cue, avancement (0..1), temps restant (s). */
export function runningFades(cues: Cue[], pos: number): { cue: Cue; progress: number; left: number }[] {
  const out: { cue: Cue; progress: number; left: number }[] = [];
  for (const c of cues) if (c.fade > 0 && pos >= c.time && pos < c.time + c.fade) out.push({ cue: c, progress: (pos - c.time) / c.fade, left: c.time + c.fade - pos });
  return out;
}

export interface Cue {
  id: string;
  /** Position dans le morceau, en secondes (0 = début du média). */
  time: number;
  type: string;
  label: string;
  /** Durée de fondu (s), affichée sur la timeline et dans la liste. */
  fade: number;
  note: string;
}

export interface Track {
  id: string;
  name: string;
  /** Chemin absolu du média principal. */
  media: string | null;
  /** Durée du média (s), connue après décodage. */
  duration: number;
  /** Timecode au début du média, "HH:MM:SS:FF". */
  tcStart: string;
  fps: FrameRate;
  /** Secondes de timecode envoyées avant le début du média (audio muet). */
  preRoll: number;
  /** Canaux du média joués comme audio du morceau (gauche ou droite seule : envoyée des deux côtés). */
  audio: TrackAudio;
  /** Canal du média qui porte un LTC enregistré (« striped ») : il n'est jamais joué comme audio. */
  ltcChannel: 'none' | 'left' | 'right';
  /**
   * Fichier séparé qui ne porte que le LTC enregistré (jamais joué), aligné sur le début du média. Exclut
   * `ltcChannel` : le média est alors joué en entier.
   */
  ltcFile: string | null;
  /**
   * Source du timecode : générateur (TC de départ + cadence réglés à la main) ou LTC enregistré dans le
   * média (TC de départ et cadence lus dans le fichier).
   */
  tcSource: 'generator' | 'striped';
  /** Vidéo liée, affichée sous la timeline et calée sur la lecture. */
  video: string | null;
  /** Décalage de la vidéo (s) : positif, elle commence plus tard que l'audio. */
  videoOffset: number;
  /** Tempo (grille de temps, aimantation des cues, piste de clic) ; null : aucun. */
  tempo: Tempo | null;
  cues: Cue[];
}

export type TrackAudio = 'stereo' | 'left' | 'right';

/** Canaux réellement joués : le canal du LTC enregistré est exclu. */
export function effectiveAudio(t: Pick<Track, 'audio' | 'ltcChannel'>): TrackAudio {
  if (t.ltcChannel === 'left') return 'right';
  if (t.ltcChannel === 'right') return 'left';
  return t.audio;
}

/** Résultat de la lecture du LTC enregistré dans un canal du média. */
export interface LtcAnalysis {
  ok: boolean;
  message: Msg;
  /** Timecode à la position 0 du média. */
  tcStart?: string;
  fps?: FrameRate;
  /** Trames lues. */
  frames?: number;
  /** Ruptures (le timecode ne suit pas la position du média). */
  breaks?: number;
  /** Écart entre les trames du fichier et la grille d'images de Lioro (ms, -½ à +½ image). */
  phaseMs?: number;
  /** Canal où le LTC a été lu (fichier séparé : choisi automatiquement). */
  channel?: 'left' | 'right';
}

export interface Show {
  version: 1;
  name: string;
  cueTypes: CueType[];
  tracks: Track[];
  /** Dernier morceau sélectionné. */
  currentTrackId: string | null;
}

// ---------------------------------------------------------------- Réglages de l'app

/** Ce que reçoit un canal d'une interface audio. */
export type ChannelSource = 'none' | 'left' | 'right' | 'mono' | 'ltc' | 'click';

export interface AudioSlot {
  enabled: boolean;
  /** Nom de l'interface (les identifiants numériques changent d'un lancement à l'autre). */
  device: string | null;
  /** Une entrée par canal de sortie de l'interface. */
  channels: ChannelSource[];
}

/** API audio, parmi celles du système. */
export type AudioApi = Settings['audio']['windowsApi'] | Settings['audio']['linuxApi'];

export interface Settings {
  audio: {
    sampleRate: number;
    /** Taille de buffer (échantillons) : latence et robustesse. */
    bufferSize: number;
    /** API audio de Windows (WASAPI, ASIO, DirectSound) ; ignoré ailleurs. */
    windowsApi: 'wasapi' | 'asio' | 'ds';
    /** Pilote audio de Linux : partagé (PipeWire ou PulseAudio) ou direct (ALSA) ; ignoré ailleurs. */
    linuxApi: 'system' | 'alsa';
    slots: AudioSlot[];
    /** Volume du morceau (dB). */
    outDb: number;
    /** Niveau du LTC (dB FS). */
    ltcDb: number;
    /** Niveau de la piste de clic (dB FS). */
    clickDb: number;
  };
  timecode: {
    artnet: {
      enabled: boolean;
      /** Nom de l'interface réseau (ex. "en0"), null = automatique. */
      iface: string | null;
      /** IP de destination, ou "broadcast" pour l'adresse de diffusion de l'interface. */
      target: string;
      port: number;
      /** Art-Net 4 : numéro de flux (StreamId). */
      stream: number;
    };
    /** MIDI Timecode : sortie MIDI (null = la première). */
    mtc: { enabled: boolean; device: string | null };
    /** En pause : timecode figé (répété) ou arrêté. */
    whenPaused: 'stop' | 'freeze';
    /** Décalage appliqué à la sortie (images), pour compenser une latence. */
    offsetFrames: number;
    /** Timecode entrant : affiché (deuxième tête de lecture), suivi seulement avec « Follow TC ». */
    input: {
      source: TcInputSource;
      /** Art-Net : port d'écoute (toutes les interfaces). */
      artnetPort: number;
      /** MTC : entrée MIDI (null = toutes). */
      mtcDevice: string | null;
      /** LTC : interface audio et voie d'entrée (0 = entrée 1). */
      ltcDevice: string | null;
      ltcChannel: number;
    };
  };
  cues: {
    /** Demander le nom à la création. */
    labelOnCreate: boolean;
    /** Compte à rebours affiché avant une cue (s). */
    countdown: number;
    confirmDelete: boolean;
    autoScroll: boolean;
    rowHeight: 'small' | 'medium' | 'large';
    /** Cues créées ou déplacées calées sur le temps le plus proche (morceaux avec un tempo ; Maj : sans). */
    snapBeats: boolean;
  };
  playback: {
    /** En pause, revenir là où la lecture a commencé. */
    returnOnPause: boolean;
    /** À la fin d'un morceau : s'arrêter, charger le suivant (sans le lancer) ou enchaîner (setlist). */
    atEnd: 'stop' | 'next' | 'play';
    /** Enchaînement : blanc avant le morceau suivant (s). */
    chainGap: number;
    /** Lecture en boucle du morceau. */
    loop: boolean;
    defaultFps: FrameRate;
    defaultPreRoll: number;
    /** Saut des boutons reculer / avancer (images) ; Maj : 1 s, ⌘ / Ctrl : 1 image. */
    skipFrames: number;
  };
  /** Page web en lecture seule (téléphones, autres postes). */
  web: {
    enabled: boolean;
    /** Interface réseau (ex. "en0"), null = toutes. */
    iface: string | null;
    port: number;
  };
  /** Commandes externes : OSC (entrée, sortie au passage des cues) et MIDI (entrée). */
  control: {
    oscIn: { enabled: boolean; port: number };
    oscOut: { enabled: boolean; host: string; port: number };
    midi: { enabled: boolean; /** Nom de l'entrée MIDI, null = toutes. */ device: string | null; map: Partial<Record<ControlAction, string>> };
  };
  ui: {
    /** Plus utilisés (morceaux et cues sont toujours affichés) : gardés pour les versions qui lisent les mêmes réglages. */
    showTracks: boolean;
    showCues: boolean;
    /** Langue de l'app ('auto' : celle du système). */
    language: LangPref;
  };
  lastShow: string | null;
  recentShows: string[];
}

export type TcInputSource = 'off' | 'artnet' | 'mtc' | 'ltc';

/** Commandes reçues en OSC ou en MIDI. */
export type ControlAction = 'toggle' | 'play' | 'pause' | 'stop' | 'toStart' | 'nextTrack' | 'prevTrack' | 'nextCue' | 'prevCue' | 'follow' | 'followOn' | 'followOff';
/** Libellés : `T.actions`. */
export const CONTROL_ACTIONS: { id: ControlAction; osc: string }[] = [
  { id: 'toggle', osc: '/lioro/toggle' },
  { id: 'play', osc: '/lioro/play' },
  { id: 'pause', osc: '/lioro/pause' },
  { id: 'stop', osc: '/lioro/stop' },
  { id: 'toStart', osc: '/lioro/start' },
  { id: 'nextTrack', osc: '/lioro/next' },
  { id: 'prevTrack', osc: '/lioro/prev' },
  { id: 'nextCue', osc: '/lioro/cue/next' },
  { id: 'prevCue', osc: '/lioro/cue/prev' },
  { id: 'follow', osc: '/lioro/follow' },
  { id: 'followOn', osc: '/lioro/follow/on' },
  { id: 'followOff', osc: '/lioro/follow/off' },
];

// ---------------------------------------------------------------- Audio : état et messages

export interface AudioDevice {
  name: string;
  outputChannels: number;
  inputChannels: number;
  sampleRates: number[];
  isDefault: boolean;
}

export interface SlotStatus {
  state: 'off' | 'ok' | 'error';
  message: Msg;
  channels: number;
  latencyMs: number;
}

export interface TransportState {
  playing: boolean;
  /** Position (s) à l'instant `at` (ms, horloge commune Date.now). */
  position: number;
  at: number;
  /** Fin du média (s) ; 0 si rien n'est chargé. */
  duration: number;
  trackId: string | null;
  loading: boolean;
}

export interface EngineStatus {
  transport: TransportState;
  slots: SlotStatus[];
  artnet: { state: 'off' | 'ok' | 'error'; message: Msg };
  ltc: { active: boolean; message: Msg };
  audioApi: string;
  audioAvailable: boolean;
  tcIn: TcInStatus;
}

/** Timecode entrant, vu par le moteur. */
export interface TcInStatus {
  source: TcInputSource;
  state: 'off' | 'ok' | 'error';
  message: Msg;
  /** Position reçue (s depuis 00:00:00:00) à l'instant `at`, ou null (rien reçu). */
  seconds: number | null;
  at: number;
  fps: FrameRate;
  running: boolean;
  /** Suivi actif (« Follow TC »). */
  follow: boolean;
}

export interface NetInterface {
  name: string;
  address: string;
  netmask: string;
  broadcast: string;
}

/** Ce que le moteur audio doit savoir du morceau chargé. */
export interface EngineTrack {
  id: string;
  /** Fichier PCM float32 entrelacé stéréo, au taux d'échantillonnage du moteur. */
  pcmPath: string | null;
  duration: number;
  tcStart: string;
  fps: FrameRate;
  preRoll: number;
  audio: TrackAudio;
  /** Messages OSC à envoyer au passage des cues (position, message déjà rempli). */
  oscCues: { time: number; message: string }[];
  /** Tempo de la piste de clic. */
  tempo: Tempo | null;
}

