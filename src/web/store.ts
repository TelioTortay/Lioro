// État de l'interface : show (avec annuler / rétablir), réglages, état du moteur, médias décodés.

import { useEffect, useRef, useState } from 'preact/hooks';
import type { ControlStatus, InitData, SaveResult, WebStatus } from '../shared/api';
import { newTrack, uid } from '../shared/defaults';
import { setLang, T, type Lang } from '../shared/i18n';
import { msg, MsgError, msgOf, tr, type Msg } from '../shared/i18n/messages';
import { fillOscText } from '../shared/osc';
import { snapToBeat } from '../shared/tempo';
import { formatTcAt, realFps } from '../shared/timecode';
import { effectiveAudio, type AudioDevice, type ControlAction, type Cue, type EngineStatus, type LtcAnalysis, type NetInterface, type Settings, type Show, type Track } from '../shared/types';

export const api = window.lioro;

export interface MediaState {
  state: 'none' | 'missing' | 'decoding' | 'ready' | 'error';
  peaks: Int8Array | null;
  pps: number;
  message?: Msg;
}

export type SettingsSection = 'cues' | 'tracks' | 'audio' | 'timecode' | 'web' | 'control' | 'shortcuts' | 'language';

export interface State {
  ready: boolean;
  /** Langue du système (réglage « Automatique »). */
  systemLang: Lang;
  version: string;
  platform: string;
  settings: Settings;
  show: Show;
  showPath: string | null;
  devices: AudioDevice[];
  interfaces: NetInterface[];
  status: EngineStatus | null;
  web: WebStatus;
  media: Record<string, MediaState>;
  /** LTC enregistré lu dans le média ou le fichier LTC séparé, par morceau (source « LTC enregistré »). */
  ltc: Record<string, LtcAnalysis & { key: string }>;
  /** Modificateur tenu : saut des boutons reculer / avancer (Maj : 1 s, ⌘ / Ctrl : 1 image). */
  skipMod: 'none' | 'second' | 'frame';
  selectedCue: string | null;
  /** Cue dont le nom est en cours de saisie dans la liste. */
  editingCue: string | null;
  editTrack: string | null;
  settingsOpen: SettingsSection | null;
  /** Gestionnaire des types de cue ouvert. */
  typesOpen: boolean;
  aboutOpen: boolean;
  versions: { electron: string; chrome: string; node: string } | null;
  /** Entrée OSC : état de l'écoute. */
  control: ControlStatus;
  /** Entrées MIDI vues, erreur d'accès, action en attente d'apprentissage. */
  midiInputs: string[];
  midiError: Msg | null;
  midiLearn: ControlAction | null;
  midiOutputs: string[];
  /** Sortie MTC : état (null : désactivée). */
  mtcStatus: Msg | null;
  /** Setlist : heure (Date.now) du lancement du morceau suivant, pendant le blanc. */
  chainAt: number | null;
  fullscreen: boolean;
  toast: string | null;
  /** Son des vidéos liées (waveform), par chemin de la vidéo. */
  videoAudio: Record<string, VideoAudioState>;
  /** Waveform du son de la vidéo superposée à celle du morceau. */
  videoWave: boolean;
  /** Vidéo agrandie sous la timeline (sinon : vignette sous la liste des morceaux). */
  videoBig: boolean;
}

export interface VideoAudioState {
  state: 'decoding' | 'ready' | 'error';
  peaks: Int8Array | null;
  pps: number;
  duration: number;
  message?: Msg;
}

let state: State = {
  ready: false,
  systemLang: 'en',
  version: '',
  platform: api.platform,
  settings: null as unknown as Settings,
  show: null as unknown as Show,
  showPath: null,
  devices: [],
  interfaces: [],
  status: null,
  web: { state: 'off', message: msg('off'), urls: [], clients: 0 },
  media: {},
  ltc: {},
  skipMod: 'none',
  selectedCue: null,
  editingCue: null,
  editTrack: null,
  settingsOpen: null,
  typesOpen: false,
  aboutOpen: false,
  versions: null,
  control: { state: 'off', message: msg('off'), last: null },
  midiInputs: [],
  midiError: null,
  midiLearn: null,
  midiOutputs: [],
  mtcStatus: null,
  chainAt: null,
  fullscreen: false,
  toast: null,
  videoAudio: {},
  videoWave: false,
  videoBig: false,
};

const listeners = new Set<() => void>();

export function getState(): State {
  return state;
}

export function setState(patch: Partial<State>): void {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

/** Abonnement d'un composant : rendu quand la valeur sélectionnée change. */
export function useStore<T>(sel: (s: State) => T): T {
  const [, force] = useState(0);
  // sélecteur du dernier rendu (il peut dépendre de props ou d'autres valeurs du composant)
  const selRef = useRef(sel);
  selRef.current = sel;
  const value = sel(state);
  const last = useRef(value);
  last.current = value;
  useEffect(() => {
    const l = () => {
      const v = selRef.current(state);
      if (v !== last.current) {
        last.current = v;
        force((n) => n + 1);
      }
    };
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
  return value;
}

// ---------------------------------------------------------------- show : modifications, annuler / rétablir

const undoStack: Show[] = [];
const redoStack: Show[] = [];
let lastCoalesce: { key: string; at: number } | null = null;
let saveTimer: number | null = null;

/** Applique une modification au show. `coalesce` : regroupe les modifications rapprochées (glisser) en une. */
export function updateShow(fn: (s: Show) => Show, coalesce?: string): void {
  const before = state.show;
  const after = fn(before);
  if (after === before) return;
  const t = performance.now();
  const merge = coalesce && lastCoalesce && lastCoalesce.key === coalesce && t - lastCoalesce.at < 1500;
  if (!merge) {
    undoStack.push(before);
    if (undoStack.length > 200) undoStack.shift();
  }
  lastCoalesce = coalesce ? { key: coalesce, at: t } : null;
  redoStack.length = 0;
  commitShow(after);
}

function commitShow(show: Show): void {
  const prev = state.show;
  setState({ show });
  scheduleSave();
  syncEngineTrack(prev, show);
  ensureAllMedia();
  checkStriped();
}

export function undo(): void {
  const s = undoStack.pop();
  if (!s) return;
  redoStack.push(state.show);
  lastCoalesce = null;
  commitShow(s);
}

export function redo(): void {
  const s = redoStack.pop();
  if (!s) return;
  undoStack.push(state.show);
  lastCoalesce = null;
  commitShow(s);
}

function scheduleSave(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    saveTimer = null;
    void save();
  }, 500);
  updateTitle();
}

export function flushSave(): Promise<void> {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  return save();
}

let lastSaveError = '';

/** Enregistre le show ; ne rejette jamais (sinon l'action qui suit, ouvrir ou rassembler par exemple, ne se ferait pas). */
async function save(): Promise<void> {
  let r: SaveResult;
  try {
    r = await api.saveShow(state.show);
  } catch (e) {
    r = { error: (e as Error).message };
  }
  if (r.lost) {
    lastSaveError = '';
    setState({ showPath: null });
    updateTitle();
    const name = r.lost.split(/[\\/]/).pop();
    toast(T.io.lost(name ?? ''));
  } else if (r.error) {
    // une seule fois par erreur, pas à chaque enregistrement automatique
    if (r.error !== lastSaveError) toast(T.io.saveFailed(r.error));
    lastSaveError = r.error;
  } else lastSaveError = '';
}

function updateTitle(): void {
  const t = currentTrack();
  const name = state.showPath ? state.show.name : T.io.unsavedTitle(state.show.name);
  api.setTitle(t ? `${name} | ${t.name}` : name, false);
}

export function currentTrack(s: State = state): Track | null {
  return s.show.tracks.find((t) => t.id === s.show.currentTrackId) ?? null;
}

export function updateTrack(id: string, fn: (t: Track) => Track, coalesce?: string): void {
  updateShow((s) => ({ ...s, tracks: s.tracks.map((t) => (t.id === id ? fn(t) : t)) }), coalesce);
}

export function selectTrack(id: string): void {
  if (id === state.show.currentTrackId) return;
  // pas dans l'historique : changer de morceau n'est pas une modification à annuler
  const show = { ...state.show, currentTrackId: id };
  const prev = state.show;
  setState({ show, selectedCue: null, editingCue: null });
  scheduleSave();
  syncEngineTrack(prev, show);
  ensureAllMedia();
}

/** Ajoute des morceaux (fichiers audio), avec un timecode de départ par heure : 01:00:00:00, 02:00:00:00… */
export function addTracks(paths: string[], at?: number): void {
  if (!paths.length) return;
  const s = state.settings;
  updateShow((show) => {
    const tracks = show.tracks.slice();
    const usedHours = new Set(tracks.map((t) => parseInt(t.tcStart, 10)));
    const fresh = paths.map((p) => {
      let h = 1;
      while (usedHours.has(h) && h < 23) h++;
      usedHours.add(h);
      const name = p.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, '');
      return newTrack(name, p, s, `${String(h).padStart(2, '0')}:00:00:00`);
    });
    tracks.splice(at ?? tracks.length, 0, ...fresh);
    return { ...show, tracks, currentTrackId: show.currentTrackId ?? fresh[0].id };
  });
}

export function removeTrack(id: string): void {
  updateShow((s) => {
    const i = s.tracks.findIndex((t) => t.id === id);
    const tracks = s.tracks.filter((t) => t.id !== id);
    const cur = s.currentTrackId === id ? (tracks[Math.min(i, tracks.length - 1)]?.id ?? null) : s.currentTrackId;
    return { ...s, tracks, currentTrackId: cur };
  });
}

export function moveTrack(id: string, to: number): void {
  updateShow((s) => {
    const tracks = s.tracks.slice();
    const from = tracks.findIndex((t) => t.id === id);
    if (from < 0) return s;
    const [t] = tracks.splice(from, 1);
    tracks.splice(to > from ? to - 1 : to, 0, t);
    return { ...s, tracks };
  });
}

// ---------------------------------------------------------------- cues

export function sortCues(cues: Cue[]): Cue[] {
  return cues.slice().sort((a, b) => a.time - b.time);
}

/** Position arrondie à l'image la plus proche. */
export function snapToFrame(t: Track, sec: number): number {
  const f = realFps(t.fps);
  return Math.round(sec * f) / f;
}

/** Position d'une cue : sur le temps le plus proche (tempo du morceau, réglage actif, sauf `free`), sinon sur l'image. */
export function snapCueTime(t: Track, sec: number, free = false): number {
  if (t.tempo && state.settings.cues.snapBeats && !free) return snapToFrame(t, snapToBeat(sec, t.tempo));
  return snapToFrame(t, sec);
}

/** Cue d'un type verrouillé : ni déplacée, ni modifiée, ni supprimée. */
export function isLocked(c: Cue): boolean {
  return !!state.show.cueTypes.find((t) => t.id === c.type)?.locked;
}

function lockedToast(c: Cue): void {
  const ty = state.show.cueTypes.find((t) => t.id === c.type);
  toast(T.cues.lockedToast(ty?.name ?? ''));
}

export function addCue(typeId: string, time: number): string | null {
  const t = currentTrack();
  if (!t || !state.show.cueTypes.some((c) => c.id === typeId)) return null;
  const cue: Cue = { id: uid(), time: Math.max(-t.preRoll, snapCueTime(t, time)), type: typeId, label: '', fade: 0, note: '' };
  updateTrack(t.id, (tr) => ({ ...tr, cues: sortCues([...tr.cues, cue]) }));
  setState({ selectedCue: cue.id, editingCue: state.settings.cues.labelOnCreate ? cue.id : null });
  return cue.id;
}

export function updateCue(id: string, patch: Partial<Cue>, coalesce?: string): void {
  const t = currentTrack();
  const cue = t?.cues.find((c) => c.id === id);
  if (!t || !cue) return;
  if (isLocked(cue)) return lockedToast(cue);
  updateTrack(t.id, (tr) => ({ ...tr, cues: sortCues(tr.cues.map((c) => (c.id === id ? { ...c, ...patch } : c))) }), coalesce);
}

export async function deleteCue(id: string): Promise<void> {
  const t = currentTrack();
  const cue = t?.cues.find((c) => c.id === id);
  if (!t || !cue) return;
  if (isLocked(cue)) return lockedToast(cue);
  if (state.settings.cues.confirmDelete && !(await api.confirm(T.cues.removeAsk(cue.label), T.undo))) return;
  updateTrack(t.id, (tr) => ({ ...tr, cues: tr.cues.filter((c) => c.id !== id) }));
  if (state.selectedCue === id) setState({ selectedCue: null, editingCue: null });
}

// ---------------------------------------------------------------- réglages

/** Textes de l'interface dans la langue des réglages (à appeler avant le rendu qui suit). */
function applyLang(s: Settings, system: Lang): void {
  const lang = s.ui.language === 'auto' ? system : s.ui.language;
  setLang(lang);
  document.documentElement.lang = lang;
}

export function updateSettings(fn: (s: Settings) => Settings): void {
  const prevRate = state.settings.audio.sampleRate;
  const prevLang = state.settings.ui.language;
  const settings = fn(state.settings);
  if (settings.ui.language !== prevLang) applyLang(settings, state.systemLang);
  setState({ settings });
  api.setSettings(settings);
  if (settings.ui.language !== prevLang) updateTitle();
  if (settings.audio.sampleRate !== prevRate) {
    // nouveau taux : tous les médias sont à redécoder
    setState({ media: {}, ltc: {} });
    lastEngineKey = '';
    ensureAllMedia();
  }
}

// ---------------------------------------------------------------- moteur : morceau chargé

let lastEngineKey = '';

/** Messages OSC des cues du morceau (types visibles ou non : l'affichage ne change pas ce qui part). */
function oscCues(t: Track): { time: number; message: string }[] {
  const types = new Map(state.show.cueTypes.map((c) => [c.id, c]));
  const out: { time: number; message: string }[] = [];
  t.cues.forEach((c, i) => {
    const ty = types.get(c.type);
    const text = (ty?.osc ?? '').trim();
    if (!text) return;
    out.push({ time: c.time, message: fillOscText(text, { label: c.label, type: ty?.name ?? c.type, tc: formatTcAt(c.time, t.tcStart, t.fps), fade: c.fade, track: t.name, n: i + 1 }) });
  });
  return out;
}

function engineKey(t: Track | null): string {
  const m = t ? state.media[t.id] : null;
  return t ? JSON.stringify([t.id, t.media, t.duration, t.tcStart, t.fps, t.preRoll, effectiveAudio(t), m?.state, oscCues(t), t.tempo]) : '';
}

function syncEngineTrack(_prev: Show | null, _next: Show): void {
  const t = currentTrack();
  const key = engineKey(t);
  if (key === lastEngineKey) return;
  lastEngineKey = key;
  const m = t ? state.media[t.id] : null;
  // le moteur ne reçoit le morceau qu'une fois décodé (sinon sans audio)
  api.loadTrack(t ? { ...t, media: m?.state === 'ready' ? t.media : null, oscCues: oscCues(t) } : null);
  updateTitle();
}

// ---------------------------------------------------------------- médias : décodage en arrière-plan

let decoding: string | null = null;

function setMedia(trackId: string, m: MediaState): void {
  setState({ media: { ...state.media, [trackId]: m } });
}

/** Lance le décodage des médias manquants : morceau courant d'abord, puis les autres, un à la fois. */
export function ensureAllMedia(): void {
  if (decoding) return;
  const cur = currentTrack();
  const order = [...(cur ? [cur] : []), ...state.show.tracks.filter((t) => t !== cur)];
  const next = order.find((t) => t.media && !state.media[t.id]);
  if (!next) return;
  decoding = next.id;
  void loadMedia(next).finally(() => {
    decoding = null;
    syncEngineTrack(null, state.show);
    ensureAllMedia();
    checkStriped();
  });
}

/** Le média d'un morceau a changé (remplacé) : il sera rechargé. */
export function resetMedia(trackId: string): void {
  const media = { ...state.media };
  delete media[trackId];
  setState({ media });
  lastEngineKey = '';
  ensureAllMedia();
}

/**
 * Média introuvable : l'utilisateur le désigne ; les autres médias introuvables rangés dans le même dossier
 * (même nom de fichier) sont corrigés du même coup.
 */
export async function relinkMedia(trackId: string): Promise<void> {
  const [picked] = await api.pickMedia(false);
  if (!picked) return;
  const cut = Math.max(picked.lastIndexOf('/'), picked.lastIndexOf('\\'));
  const dir = picked.slice(0, cut + 1);
  const base = (p: string) => p.split(/[\\/]/).pop()!;
  const others = state.show.tracks.filter((t) => t.id !== trackId && t.media && state.media[t.id]?.state === 'missing');
  const cands = others.map((t) => dir + base(t.media!));
  const ok = cands.length ? await api.existing(cands) : [];
  const fix = new Map<string, string>([[trackId, picked]]);
  others.forEach((t, i) => ok[i] && fix.set(t.id, cands[i]));
  // morceaux sans audio (créés par un import) : fichier du même dossier qui porte leur nom
  const bare = state.show.tracks.filter((t) => t.id !== trackId && !t.media);
  if (bare.length) {
    const found = await api.findAudio(dir, bare.map((t) => t.name));
    bare.forEach((t, i) => {
      const f = found[i];
      if (f && f !== picked && ![...fix.values()].includes(f)) fix.set(t.id, f);
    });
  }
  updateShow((s) => ({ ...s, tracks: s.tracks.map((t) => (fix.has(t.id) ? { ...t, media: fix.get(t.id)! } : t)) }));
  const media = { ...state.media };
  for (const id of fix.keys()) delete media[id];
  setState({ media });
  lastEngineKey = '';
  ensureAllMedia();
  if (fix.size > 1) toast(T.io.relinked(fix.size));
}

async function loadMedia(t: Track): Promise<void> {
  const path = t.media!;
  setMedia(t.id, { state: 'decoding', peaks: null, pps: 200 });
  try {
    let info = await api.mediaInfo(path);
    if (!info.exists) {
      setMedia(t.id, { state: 'missing', peaks: null, pps: 200, message: msg('media.missing') });
      return;
    }
    if (!info.cached) {
      const { decodeMedia } = await import('./decode');
      await decodeMedia(path, state.settings.audio.sampleRate);
      info = await api.mediaInfo(path);
      if (!info.cached) throw new MsgError(msg('media.notStored'));
    }
    setMedia(t.id, { state: 'ready', peaks: info.peaks, pps: info.pps });
    // durée exacte, connue au décodage
    const cur = state.show.tracks.find((x) => x.id === t.id);
    if (cur && Math.abs(cur.duration - info.duration) > 1e-6) {
      const show = { ...state.show, tracks: state.show.tracks.map((x) => (x.id === t.id ? { ...x, duration: info.duration } : x)) };
      setState({ show });
      scheduleSave();
    }
  } catch (e) {
    setMedia(t.id, { state: 'error', peaks: null, pps: 200, message: msgOf(e) });
  }
}

// ---------------------------------------------------------------- LTC enregistré (canal du média ou fichier séparé)

const ltcPending = new Set<string>();

function ltcKey(t: Track): string {
  return `${t.ltcFile ?? t.media}|${t.ltcFile ? 'auto' : t.ltcChannel}|${state.settings.audio.sampleRate}`;
}

/** Fichier qui ne porte que du LTC : décodé dans le cache comme un média, puis lu. */
async function analyzeLtcFile(path: string): Promise<LtcAnalysis> {
  let info = await api.mediaInfo(path);
  if (!info.exists) return { ok: false, message: msg('media.missing') };
  if (!info.cached) {
    try {
      const { decodeMedia } = await import('./decode');
      await decodeMedia(path, state.settings.audio.sampleRate);
    } catch (e) {
      return { ok: false, message: msg('media.decodeFailed', { cause: msgOf(e) }) };
    }
    info = await api.mediaInfo(path);
    if (!info.cached) return { ok: false, message: msg('media.notStored') };
  }
  return api.analyzeLtc(path, 'auto');
}

/**
 * Morceaux dont le timecode vient du LTC enregistré : lecture du LTC (une fois par fichier et canal), puis
 * timecode de départ et cadence du morceau réglés d'après lui.
 */
export function checkStriped(): void {
  for (const t of state.show.tracks) {
    if (t.tcSource !== 'striped') continue;
    if (!t.ltcFile && (t.ltcChannel === 'none' || !t.media || state.media[t.id]?.state !== 'ready')) continue;
    const key = ltcKey(t);
    const known = state.ltc[t.id];
    if (known?.key === key) {
      applyStriped(t.id, known);
      continue;
    }
    if (ltcPending.has(t.id)) continue;
    ltcPending.add(t.id);
    const job = t.ltcFile ? analyzeLtcFile(t.ltcFile) : api.analyzeLtc(t.media!, t.ltcChannel as 'left' | 'right');
    void job
      .then((r) => {
        setState({ ltc: { ...state.ltc, [t.id]: { ...r, key } } });
        applyStriped(t.id, r);
      })
      .finally(() => {
        ltcPending.delete(t.id);
        // le réglage a pu changer pendant la lecture
        const cur = state.show.tracks.find((x) => x.id === t.id);
        if (cur && cur.tcSource === 'striped' && ltcKey(cur) !== key) checkStriped();
      });
  }
}

function applyStriped(id: string, r: LtcAnalysis): void {
  const t = state.show.tracks.find((x) => x.id === id);
  if (!t || t.tcSource !== 'striped' || !r.ok || !r.tcStart || !r.fps) return;
  if (t.tcStart === r.tcStart && t.fps === r.fps) return;
  // réglage dérivé du fichier : hors de l'historique d'annulation
  const show = { ...state.show, tracks: state.show.tracks.map((x) => (x.id === id ? { ...x, tcStart: r.tcStart!, fps: r.fps! } : x)) };
  const prev = state.show;
  setState({ show });
  scheduleSave();
  syncEngineTrack(prev, show);
}

// ---------------------------------------------------------------- démarrage, fichiers

export function loadShow(show: Show, path: string | null): void {
  undoStack.length = 0;
  redoStack.length = 0;
  lastEngineKey = '';
  setState({ show, showPath: path, media: {}, ltc: {}, selectedCue: null, editingCue: null, editTrack: null, typesOpen: false });
  syncEngineTrack(null, show);
  ensureAllMedia();
  updateTitle();
}

export function init(d: InitData): void {
  applyLang(d.settings, d.systemLang);
  setState({ ready: true, systemLang: d.systemLang, version: d.version, versions: d.versions, settings: d.settings, devices: d.devices, interfaces: d.interfaces, web: d.web, control: d.control });
  // interfaces audio : listées par le moteur, sans retarder l'affichage
  void api.refreshDevices().then((r) => setState({ devices: r.devices, interfaces: r.interfaces }));
  loadShow(d.show, d.showPath);
}

export function toast(msg: string): void {
  setState({ toast: msg });
  window.setTimeout(() => {
    if (state.toast === msg) setState({ toast: null });
  }, 2600);
}

// ---------------------------------------------------------------- son des vidéos liées, calage

const videoPending = new Map<string, Promise<VideoAudioState>>();

/** Waveform du son de la vidéo (cache, sinon décodage) ; une seule lecture à la fois par vidéo. */
export function ensureVideoAudio(path: string): Promise<VideoAudioState> {
  const cur = state.videoAudio[path];
  if (cur && cur.state !== 'decoding') return Promise.resolve(cur);
  let p = videoPending.get(path);
  if (p) return p;
  const set = (v: VideoAudioState) => (setState({ videoAudio: { ...state.videoAudio, [path]: v } }), v);
  set({ state: 'decoding', peaks: null, pps: 200, duration: 0 });
  p = (async () => {
    try {
      const cached = await api.videoPeaks(path);
      if (cached) return set({ state: 'ready', ...cached });
      const { decodeVideoAudio } = await import('./decode');
      const r = await decodeVideoAudio(path);
      return set({ state: 'ready', peaks: r.peaks, pps: 200, duration: r.duration });
    } catch (e) {
      const m = (e as Error).message;
      return set({ state: 'error', peaks: null, pps: 200, duration: 0, message: /2 ?GiB|too large/i.test(m) ? msg('video.tooBig') : msgOf(e) });
    } finally {
      videoPending.delete(path);
    }
  })();
  videoPending.set(path, p);
  return p;
}

/** Affiche / masque la waveform du son de la vidéo sur la timeline. */
export function toggleVideoWave(on = !state.videoWave): void {
  setState({ videoWave: on });
  const v = on ? currentTrack()?.video : null;
  if (v) void ensureVideoAudio(v);
}

/** Cale la vidéo du morceau sur son audio, d'après le son de la vidéo. */
export async function autoAlignVideo(trackId: string): Promise<void> {
  const t = state.show.tracks.find((x) => x.id === trackId);
  if (!t?.video) return;
  const m = state.media[t.id];
  if (!m?.peaks) {
    toast(T.video.noAudioYet);
    return;
  }
  toast(T.video.analysingSound);
  const va = await ensureVideoAudio(t.video);
  if (!va.peaks) {
    toast(T.video.alignFailed(tr(va.message) || T.video.soundUnreadable));
    return;
  }
  const { alignPeaks } = await import('../shared/align');
  const a = effectiveAudio(t);
  const r = alignPeaks(m.peaks, va.peaks, va.pps, a === 'stereo' ? 'mix' : a);
  if (!r || r.confidence < 0.08) {
    toast(T.video.tooDifferent);
    return;
  }
  const fps = realFps(t.fps);
  // à l'image près : c'est ce que la vidéo peut montrer
  const offset = Math.round(r.offset * fps) / fps;
  const before = t.videoOffset;
  updateTrack(t.id, (x) => ({ ...x, videoOffset: offset }));
  setState({ videoWave: true });
  const frames = Math.round(offset * fps);
  const diff = Math.round((offset - before) * fps);
  toast(T.video.aligned(frames, diff, r.confidence >= 0.25));
}
