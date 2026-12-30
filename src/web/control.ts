// Commandes externes et enchaînement des morceaux :
//  - actions reçues en OSC (via le processus principal) ou en MIDI (Web MIDI, ici) ;
//  - apprentissage MIDI : la prochaine note / le prochain contrôleur reçu est associé à l'action choisie ;
//  - setlist : en fin de morceau, chargement du suivant puis lancement après un blanc.

import { T } from '../shared/i18n';
import { msg, msgOf } from '../shared/i18n/messages';
import { fromPerf, now } from '../shared/clock';
import { MtcReader } from '../shared/tcin';
import { visibleCues, type ControlAction } from '../shared/types';
import { isPlaying, playPosition } from './clock';
import { togglePlay } from './playback';
import { api, currentTrack, getState, selectTrack, setState, toast, updateSettings } from './store';

// ---------------------------------------------------------------- actions

/** Cue visible suivante / précédente. */
export function seekCue(dir: 1 | -1): void {
  const t = currentTrack();
  if (!t) return;
  const pos = playPosition();
  const cues = visibleCues(t.cues, getState().show.cueTypes);
  const cue = dir > 0 ? cues.find((c) => c.time > pos + 0.001) : [...cues].reverse().find((c) => c.time < pos - 0.05);
  if (cue) {
    api.engine({ t: 'seek', position: cue.time });
    setState({ selectedCue: cue.id });
  } else if (dir < 0) api.engine({ t: 'seek', position: 0 });
}

/** Changement de morceau commandé de l'extérieur : pas de question, la lecture s'arrête. */
function gotoTrack(index: number): void {
  const s = getState();
  const t = s.show.tracks[index];
  if (!t) return;
  cancelChain();
  // en suivi du timecode, le moteur met lui-même en pause au changement de morceau, puis se recale : une
  // pause d'ici arrêterait le suivi
  if (isPlaying() && !following()) api.engine({ t: 'pause' });
  selectTrack(t.id);
}

/** Follow TC actif. */
export function following(): boolean {
  return !!getState().status?.tcIn.follow;
}

/** Active ou coupe Follow TC (sans source de timecode, rien). */
export function setFollow(on: boolean): void {
  if (on && getState().settings.timecode.input.source === 'off') return void toast(T.transport.noTcInput);
  cancelChain();
  api.engine({ t: 'follow', on });
}

export function runControl(action: ControlAction | 'track' | 'seek', arg?: number): void {
  const s = getState();
  const i = s.show.tracks.findIndex((t) => t.id === s.show.currentTrackId);
  switch (action) {
    case 'toggle':
      togglePlay();
      break;
    case 'play':
      if (!isPlaying()) togglePlay();
      break;
    case 'pause':
      if (isPlaying()) togglePlay();
      break;
    case 'stop':
      cancelChain();
      api.engine({ t: 'pause' });
      api.engine({ t: 'seek', position: 0 });
      break;
    case 'toStart':
      api.engine({ t: 'seek', position: 0 });
      break;
    case 'nextTrack':
      gotoTrack(i + 1);
      break;
    case 'prevTrack':
      gotoTrack(i - 1);
      break;
    case 'nextCue':
      seekCue(1);
      break;
    case 'prevCue':
      seekCue(-1);
      break;
    case 'track':
      if (arg !== undefined) gotoTrack(Math.round(arg) - 1);
      break;
    case 'follow':
      setFollow(!following());
      break;
    case 'followOn':
      setFollow(true);
      break;
    case 'followOff':
      setFollow(false);
      break;
    case 'seek':
      if (arg !== undefined && isFinite(arg)) api.engine({ t: 'seek', position: arg });
      break;
  }
}

// ---------------------------------------------------------------- setlist : enchaînement

let chain: { trackId: string; timer: number | null; poll: number | null } | null = null;

export function cancelChain(): void {
  if (!chain) return;
  if (chain.timer) clearTimeout(chain.timer);
  if (chain.poll) clearInterval(chain.poll);
  chain = null;
  setState({ chainAt: null });
}

/** Fin d'un morceau : selon le réglage, rien, chargement du suivant, ou enchaînement. */
export function onTrackEnded(trackId: string): void {
  const s = getState();
  const mode = s.settings.playback.atEnd;
  if (mode === 'stop') return;
  const i = s.show.tracks.findIndex((t) => t.id === trackId);
  const next = s.show.tracks[i + 1];
  if (!next) return;
  selectTrack(next.id);
  if (mode !== 'play') return;
  cancelChain();
  const gap = Math.max(0, s.settings.playback.chainGap) * 1000;
  const startAt = performance.now() + gap;
  chain = { trackId: next.id, timer: null, poll: null };
  setState({ chainAt: Date.now() + gap });
  // on attend que le moteur ait chargé le morceau, puis le blanc
  chain.poll = window.setInterval(() => {
    const st = getState();
    if (!chain || st.show.currentTrackId !== chain.trackId) return cancelChain();
    const tr = st.status?.transport;
    if (!tr || tr.trackId !== chain.trackId || tr.loading || st.media[chain.trackId]?.state !== 'ready') return;
    clearInterval(chain.poll!);
    chain.poll = null;
    chain.timer = window.setTimeout(() => {
      const ok = chain && getState().show.currentTrackId === chain.trackId;
      cancelChain();
      if (ok && !isPlaying()) {
        api.engine({ t: 'seek', position: 0 });
        togglePlay();
      }
    }, Math.max(0, startAt - performance.now()));
  }, 50);
}

// ---------------------------------------------------------------- MIDI

let access: MIDIAccess | null = null;
let learning: ControlAction | null = null;

/** Clé d'un message : note:canal:numéro, cc:canal:numéro, pc:canal:numéro ; null si ignoré. */
const ccState = new Map<string, number>();
function midiKey(d: Uint8Array): string | null {
  const kind = d[0] & 0xf0;
  const ch = (d[0] & 0x0f) + 1;
  if (kind === 0x90 && d[2] > 0) return `note:${ch}:${d[1]}`;
  if (kind === 0xc0) return `pc:${ch}:${d[1]}`;
  if (kind === 0xb0) {
    // contrôleur : déclenché au passage au-dessus de la moitié
    const k = `cc:${ch}:${d[1]}`;
    const was = ccState.get(k) ?? 0;
    ccState.set(k, d[2]);
    return d[2] >= 64 && was < 64 ? k : null;
  }
  return null;
}

const NOTE = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
/** Texte lisible d'une clé MIDI. */
export function midiLabel(key: string | undefined): string {
  if (!key) return '—';
  const [kind, ch, n] = key.split(':');
  const num = Number(n);
  if (kind === 'note') return T.midi.onChannel(`Note ${NOTE[num % 12]}${Math.floor(num / 12) - 1} (${num})`, ch);
  if (kind === 'cc') return T.midi.onChannel(`CC ${num}`, ch);
  return T.midi.onChannel(`Program ${num + 1}`, ch);
}

// MTC entrant : décodé ici, l'image et son heure (horloge commune) partent au moteur
const mtcIn = new MtcReader();

function onMidi(e: MIDIMessageEvent, name: string): void {
  const s = getState();
  const tci = s.settings.timecode.input;
  if (tci.source === 'mtc' && e.data && (e.data[0] === 0xf1 || e.data[0] === 0xf0) && (!tci.mtcDevice || tci.mtcDevice === name)) {
    // horodatage de l'événement MIDI (repère performance.now()), sur l'horloge commune ; sinon maintenant
    const at = e.timeStamp > 0 ? fromPerf(e.timeStamp) : now();
    const r = mtcIn.feed(e.data, at);
    if (r) api.engine({ t: 'tcIn', frames: r.frames, fps: r.fps, at: r.at, running: r.running });
    return;
  }
  const m = s.settings.control.midi;
  if (!m.enabled || !e.data) return;
  if (m.device && m.device !== name) return;
  const key = midiKey(e.data);
  if (!key) return;
  if (learning) {
    const action = learning;
    learning = null;
    setState({ midiLearn: null });
    updateSettings((x) => {
      // une clé ne commande qu'une action
      const map = Object.fromEntries(Object.entries(x.control.midi.map).filter(([, v]) => v !== key));
      return { ...x, control: { ...x.control, midi: { ...x.control.midi, map: { ...map, [action]: key } } } };
    });
    toast(T.midi.learned(midiLabel(key)));
    return;
  }
  const action = (Object.entries(m.map) as [ControlAction, string][]).find(([, v]) => v === key)?.[0];
  if (action) runControl(action);
}

function bindInputs(): void {
  if (!access) return;
  const names: string[] = [];
  const outs: string[] = [];
  access.inputs.forEach((input) => {
    names.push(input.name ?? T.midi.input);
    input.onmidimessage = (e) => onMidi(e, input.name ?? '');
  });
  access.outputs.forEach((o) => outs.push(o.name ?? T.midi.output));
  setState({ midiInputs: names, midiOutputs: outs });
}

let accessPending: Promise<MIDIAccess | null> | null = null;
/** Accès MIDI (avec SysEx, pour le full frame MTC), demandé une fois. */
export function midiAccess(): Promise<MIDIAccess | null> {
  if (access) return Promise.resolve(access);
  if (!accessPending)
    accessPending = (async () => {
      if (!navigator.requestMIDIAccess) {
        setState({ midiError: msg('midi.unavailable') });
        return null;
      }
      try {
        access = await navigator.requestMIDIAccess({ sysex: true });
        access.onstatechange = () => {
          bindInputs();
          void import('./mtc').then((m) => m.syncMtc());
        };
        bindInputs();
        setState({ midiError: null });
        return access;
      } catch (e) {
        setState({ midiError: (e as Error).message ? msgOf(e) : msg('midi.refused') });
        accessPending = null;
        return null;
      }
    })();
  return accessPending;
}

/** Démarre l'écoute MIDI quand elle est activée. */
export async function syncMidi(): Promise<void> {
  const s = getState().settings;
  if (s.control.midi.enabled || s.timecode.input.source === 'mtc') await midiAccess();
}

export function learnMidi(action: ControlAction | null): void {
  learning = action;
  setState({ midiLearn: action });
}
