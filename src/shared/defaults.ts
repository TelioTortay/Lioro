// Valeurs par défaut : réglages de l'app et nouveau show.

import { isLang, T } from './i18n';
import { sanitizeTempo } from './tempo';
import { parseTc } from './timecode';
import { CUE_SHAPES, type CueType, type FrameRate, type Settings, type Show, type Track } from './types';

const ct = (id: string, name: string, color: string, shape: CueType['shape']): CueType => ({ id, name, color, shape, visible: true, locked: false, countdown: true, osc: '' });

/** Types d'un nouveau show. */
export const DEFAULT_CUE_TYPES: CueType[] = [
  ct('lighting', 'Lighting', '#ef4444', 'triangle'),
  ct('video', 'Video', '#f97316', 'triangle'),
  ct('pyro', 'Pyro', '#22c55e', 'triangle'),
  ct('choreo', 'Choreo', '#eab308', 'triangle'),
  ct('automation', 'Automation', '#38bdf8', 'triangle'),
  ct('audio', 'Audio', '#60a5fa', 'circle'),
];

/** Types proposés en plus, à ajouter depuis le gestionnaire des types. */
/** Couleurs proposées pour les types de cue (gestionnaire de types, types créés par un import). */
export const TYPE_COLORS = ['#eab308', '#f97316', '#ef4444', '#f472b6', '#c084fc', '#7c5cff', '#60a5fa', '#38bdf8', '#2dd4bf', '#22c55e', '#94a3b8', '#ffffff'];

export const EXTRA_CUE_TYPES: CueType[] = [ct('stage', 'Stage', '#c084fc', 'circle'), ct('notes', 'Notes', '#94a3b8', 'square')];

/** Complète un type lu sur disque (versions antérieures). */
export function sanitizeCueType(c: Partial<CueType> & { id: string }): CueType {
  return {
    id: c.id,
    name: String(c.name ?? 'Type'),
    color: typeof c.color === 'string' ? c.color : '#94a3b8',
    shape: CUE_SHAPES.includes(c.shape as CueType['shape']) ? c.shape! : 'triangle',
    visible: c.visible !== false,
    locked: c.locked === true,
    countdown: c.countdown !== false,
    osc: typeof c.osc === 'string' ? c.osc : '',
  };
}

export const MAX_SLOTS = 3;

export function defaultSettings(): Settings {
  return {
    audio: {
      sampleRate: 48000,
      bufferSize: 512,
      windowsApi: 'wasapi',
      linuxApi: 'system',
      slots: Array.from({ length: MAX_SLOTS }, () => ({ enabled: false, device: null, channels: [] })),
      outDb: 0,
      ltcDb: -10,
      clickDb: -12,
    },
    timecode: {
      artnet: { enabled: false, iface: null, target: 'broadcast', port: 6454, stream: 0 },
      mtc: { enabled: false, device: null },
      whenPaused: 'stop',
      offsetFrames: 0,
      input: { source: 'off', artnetPort: 6454, mtcDevice: null, ltcDevice: null, ltcChannel: 0 },
    },
    cues: { labelOnCreate: true, countdown: 5, confirmDelete: true, autoScroll: true, rowHeight: 'medium', snapBeats: true },
    playback: { returnOnPause: false, atEnd: 'stop', chainGap: 2, loop: false, defaultFps: 25, defaultPreRoll: 0, skipFrames: 10 },
    web: { enabled: false, iface: null, port: 4290 },
    control: {
      oscIn: { enabled: false, port: 8000 },
      oscOut: { enabled: false, host: '127.0.0.1', port: 8001 },
      midi: { enabled: false, device: null, map: {} },
    },
    ui: { showTracks: true, showCues: true, language: 'auto' },
    lastShow: null,
    recentShows: [],
  };
}

/** Complète des réglages lus sur disque (versions antérieures, champs manquants). */
export function mergeSettings(raw: unknown): Settings {
  const d = defaultSettings();
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Settings>;
  const s: Settings = {
    audio: { ...d.audio, ...(r.audio ?? {}) },
    timecode: { ...d.timecode, ...(r.timecode ?? {}), artnet: { ...d.timecode.artnet, ...(r.timecode?.artnet ?? {}) }, mtc: { ...d.timecode.mtc, ...(r.timecode?.mtc ?? {}) }, input: { ...d.timecode.input, ...(r.timecode?.input ?? {}) } },
    cues: { ...d.cues, ...(r.cues ?? {}) },
    playback: { ...d.playback, ...(r.playback ?? {}) },
    web: { ...d.web, ...(r.web ?? {}) },
    control: {
      oscIn: { ...d.control.oscIn, ...(r.control?.oscIn ?? {}) },
      oscOut: { ...d.control.oscOut, ...(r.control?.oscOut ?? {}) },
      midi: { ...d.control.midi, ...(r.control?.midi ?? {}), map: { ...(r.control?.midi?.map ?? {}) } },
    },
    ui: { ...d.ui, ...(r.ui ?? {}), language: isLang(r.ui?.language) ? r.ui.language : 'auto' },
    lastShow: r.lastShow ?? null,
    recentShows: Array.isArray(r.recentShows) ? r.recentShows.slice(0, 10) : [],
  };
  delete (s.playback as { skipSeconds?: number }).skipSeconds; // remplacé par skipFrames (0.2)
  const slots = Array.isArray(s.audio.slots) ? s.audio.slots : [];
  s.audio.slots = Array.from({ length: MAX_SLOTS }, (_, i) => ({ ...d.audio.slots[i], ...(slots[i] ?? {}) }));
  return s;
}

export function newShow(name = T.make.show): Show {
  return { version: 1, name, cueTypes: DEFAULT_CUE_TYPES.map((c) => ({ ...c })), tracks: [], currentTrackId: null };
}

export function uid(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

export function newTrack(name: string, media: string | null, s: Settings, tcStart = '01:00:00:00'): Track {
  return {
    id: uid(),
    name,
    media,
    duration: 0,
    tcStart,
    fps: s.playback.defaultFps,
    preRoll: s.playback.defaultPreRoll,
    audio: 'stereo',
    ltcChannel: 'none',
    ltcFile: null,
    tcSource: 'generator',
    video: null,
    videoOffset: 0,
    tempo: null,
    cues: [],
  };
}

/** Nombre fini, sinon `def` (un fichier peut contenir 1e400, lu comme Infinity). */
function finite(v: unknown, def: number): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : def;
}

/** Vérifie et complète un show lu sur disque (fichier abîmé, ancien, ou écrit à la main / par un autre outil). */
export function sanitizeShow(raw: unknown): Show {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Show>;
  const show = newShow(typeof r.name === 'string' ? r.name : 'Show');
  if (Array.isArray(r.cueTypes) && r.cueTypes.length) {
    const seen = new Set<string>();
    const types = r.cueTypes.filter((c) => c && typeof c.id === 'string' && c.id && !seen.has(c.id) && seen.add(c.id)).map(sanitizeCueType);
    if (types.length) show.cueTypes = types;
  }
  // id uniques dans tout le show : un doublon reçoit un nouvel id
  const ids = new Set<string>();
  const uniqueId = (v: unknown): string => {
    let id = typeof v === 'string' && v ? v : uid();
    while (ids.has(id)) id = uid();
    ids.add(id);
    return id;
  };
  if (Array.isArray(r.tracks)) {
    show.tracks = r.tracks
      .filter((t) => t && typeof t === 'object' && typeof t.id === 'string' && t.id)
      .map((t) => {
        const ltcFile = typeof t.ltcFile === 'string' && t.ltcFile ? t.ltcFile : null;
        const ltcChannel = !ltcFile && (['left', 'right'] as const).includes(t.ltcChannel as 'left') ? t.ltcChannel : 'none';
        const fps: FrameRate = ([24, 25, 29.97, 30] as const).includes(t.fps) ? t.fps : 25;
        const id = uniqueId(t.id);
        return {
          id,
          name: String(t.name ?? T.make.track),
          media: typeof t.media === 'string' && t.media ? t.media : null,
          duration: Math.max(0, finite(t.duration, 0)),
          tcStart: typeof t.tcStart === 'string' && parseTc(t.tcStart, fps) ? t.tcStart : '01:00:00:00',
          fps,
          preRoll: Math.min(3600, Math.max(0, finite(t.preRoll, 0))),
          audio: (['stereo', 'left', 'right'] as const).includes(t.audio) ? t.audio : 'stereo',
          ltcChannel,
          ltcFile,
          tcSource: t.tcSource === 'striped' && (ltcFile || ltcChannel !== 'none') ? 'striped' : 'generator',
          video: typeof t.video === 'string' && t.video ? t.video : null,
          videoOffset: finite(t.videoOffset, 0),
          tempo: sanitizeTempo(t.tempo),
          // triées par temps : l'ordre sert à la numérotation, à la liste et à la cue suivante
          cues: Array.isArray(t.cues)
            ? t.cues
                .filter((c) => c && typeof c === 'object' && typeof c.time === 'number' && Number.isFinite(c.time))
                .map((c) => ({
                  id: uniqueId(c.id),
                  time: c.time,
                  type: typeof c.type === 'string' ? c.type : (show.cueTypes[0]?.id ?? ''),
                  label: String(c.label ?? ''),
                  fade: Math.max(0, finite(c.fade, 0)),
                  note: String(c.note ?? ''),
                }))
                .sort((a, b) => a.time - b.time)
            : [],
        };
      });
  }
  show.currentTrackId = show.tracks.some((t) => t.id === r.currentTrackId) ? r.currentTrackId! : (show.tracks[0]?.id ?? null);
  return show;
}
