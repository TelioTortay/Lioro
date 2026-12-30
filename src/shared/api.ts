// Pont exposé à l'interface par le preload (window.lioro).

import type { Lang } from './i18n';
import type { Msg } from './i18n/messages';
import type { ToAudio } from './ipc';
import type { AudioDevice, ControlAction, EngineStatus, EngineTrack, LtcAnalysis, NetInterface, Settings, Show, Track } from './types';

export interface InitData {
  settings: Settings;
  show: Show;
  showPath: string | null;
  /** Langue du système (réglage « Automatique »). */
  systemLang: Lang;
  platform: string;
  version: string;
  /** Versions d'Electron, de Chromium et de Node (fenêtre « À propos »). */
  versions: { electron: string; chrome: string; node: string };
  devices: AudioDevice[];
  interfaces: NetInterface[];
  web: WebStatus;
  control: ControlStatus;
}

/** Entrée OSC : état de l'écoute. */
export interface ControlStatus {
  state: 'off' | 'ok' | 'error';
  message: Msg;
  last: string | null;
}

export type ControlCommand = { action: ControlAction | 'track' | 'seek'; arg?: number };

/** Page web en lecture seule : état du serveur. */
export interface WebStatus {
  state: 'off' | 'ok' | 'error';
  message: Msg;
  urls: string[];
  clients: number;
}

export interface MediaInfo {
  /** Le fichier existe. */
  exists: boolean;
  /** Décodé au taux du moteur et en cache. */
  cached: boolean;
  duration: number;
  peaks: Int8Array | null;
  pps: number;
}

/**
 * Menus de l'app, pour la barre de menus dessinée par la page (Windows : la barre de titre masquée emporte
 * la barre de menus native). `id` : élément à lancer par `runMenu`.
 */
export type MenuNode =
  /** `accel` : « Ctrl+Shift+A », modificateurs non traduits (l'affichage s'en charge). */
  | { kind: 'item'; id: number; label: string; accel?: string; enabled: boolean }
  | { kind: 'sep' }
  | { kind: 'sub'; label: string; items: MenuNode[] };

export type MenuAction =
  | 'new'
  | 'open'
  | 'save'
  | 'saveAs'
  | 'settings'
  | 'addTrack'
  | 'undo'
  | 'redo'
  | 'collect'
  | 'exportPdf'
  | 'exportCsv'
  | 'importCsv'
  | 'cueTypes'
  | 'about'
  | `recent:${string}`;

/** Résultat d'un enregistrement : `lost`, dossier du show disparu (le show est gardé comme show sans nom). */
export interface SaveResult {
  lost?: string;
  error?: string;
}

export interface LioroApi {
  platform: string;
  init(): Promise<InitData>;
  setSettings(s: Settings): void;
  /** Enregistre le show (fichier ouvert, sinon sauvegarde automatique du show sans nom). */
  saveShow(show: Show): Promise<SaveResult>;
  saveShowAs(show: Show): Promise<string | null>;
  openShow(path?: string): Promise<{ show: Show; path: string } | null>;
  newShow(): Promise<{ show: Show; path: null }>;
  pickMedia(multi: boolean, kind?: 'audio' | 'video'): Promise<string[]>;
  /** Lit le LTC enregistré dans un canal du média (déjà décodé). */
  /** `auto` : fichier qui ne porte que du LTC, canal gauche puis droit. */
  analyzeLtc(path: string, channel: 'left' | 'right' | 'auto'): Promise<LtcAnalysis>;
  /** URL file:// d'un chemin local (vidéo). */
  fileUrl(path: string): string;
  pathForFile(f: File): string;
  mediaInfo(path: string): Promise<MediaInfo>;
  readMedia(path: string): Promise<ArrayBuffer>;
  /**
   * Waveform détaillée d'un passage (vue zoomée), calculée sur le PCM en cache : `cols` tranches de t0 à t1,
   * au format du cache. `origin` : temps de la première tranche. null si le média n'est pas décodé.
   */
  detailPeaks(path: string, t0: number, t1: number, cols: number): Promise<{ peaks: Int8Array; pps: number; origin: number } | null>;
  storeDecoded(path: string, pcm: Float32Array, peaks: Int8Array, duration: number): Promise<void>;
  /** Waveform du son d'une vidéo, en cache (null : à décoder). */
  videoPeaks(path: string): Promise<{ peaks: Int8Array; duration: number; pps: number } | null>;
  storeVideoPeaks(path: string, peaks: Int8Array, duration: number): Promise<void>;
  /** Morceau à charger, avec les messages OSC de ses cues (remplis). */
  loadTrack(track: (Track & { oscCues: EngineTrack['oscCues'] }) | null): void;
  engine(cmd: ToAudio): void;
  refreshDevices(): Promise<{ devices: AudioDevice[]; interfaces: NetInterface[] }>;
  reveal(path: string): void;
  confirm(message: string, detail?: string): Promise<boolean>;
  /** Boîte à plusieurs boutons : index du bouton choisi (le dernier = annuler). */
  choose(message: string, detail: string, buttons: string[]): Promise<number>;
  /** Fichiers audio d'un dossier correspondant aux noms de morceaux (chemin complet ou null). */
  findAudio(dir: string, names: string[]): Promise<(string | null)[]>;
  setTitle(title: string, edited: boolean): void;
  onStatus(cb: (s: EngineStatus) => void): void;
  onEnded(cb: (trackId: string) => void): void;
  onMenu(cb: (a: MenuAction) => void): void;
  /** Menus de l'app (barre de menus de la page), et leurs mises à jour (récents). */
  menuTree(): Promise<MenuNode[]>;
  onMenuTree(cb: (t: MenuNode[]) => void): void;
  runMenu(id: number): void;
  onFullscreen(cb: (on: boolean) => void): void;
  onWeb(cb: (s: WebStatus) => void): void;
  onControl(cb: (c: ControlCommand) => void): void;
  onControlStatus(cb: (s: ControlStatus) => void): void;
  /** Fichiers existants (dans l'ordre des chemins). */
  existing(paths: string[]): Promise<boolean[]>;
  collectShow(show: Show): Promise<{ file: string; copied: number; missing: string[]; mediaDir: string } | null>;
  exportCues(show: Show, format: 'csv' | 'pdf'): Promise<string | null>;
  pickCuesCsv(): Promise<{ name: string; text: string } | null>;
  openExternal(url: string): void;
  copy(text: string): void;
}

declare global {
  interface Window {
    lioro: LioroApi;
  }
}
