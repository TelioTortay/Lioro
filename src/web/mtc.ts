// Sortie MTC (MIDI Timecode) par Web MIDI : quarter frames horodatés à l'avance (l'envoi MIDI les tient à la
// milliseconde), calés sur la position extrapolée du moteur ; full frame à l'arrêt et après chaque saut.

import { T } from '../shared/i18n';
import { msg } from '../shared/i18n/messages';
import { now, toPerf } from '../shared/clock';
import { mtcFullFrame, planMtc } from '../shared/mtc';
import { parseTc, realFps, tcToFrames, ZERO_TC } from '../shared/timecode';
import { midiAccess } from './control';
import { currentTrack, getState, setState } from './store';

/** Avance de programmation des quarter frames (ms). */
const AHEAD_MS = 50;

let timer: number | null = null;
let output: MIDIOutput | null = null;
let outputKey = '';
/** Prochain quarter frame à programmer (en quarts d'image depuis 00:00:00:00), ou null après un saut. */
let nextQ: number | null = null;
let lastFull = '';
/** Horloge lissée : suit l'état du moteur par petites corrections (pas de saut de quelques ms à chaque état). */
let smooth: { position: number; at: number } | null = null;

function smoothed(tr: { position: number; at: number }, now: number): { position: number; at: number } {
  const target = tr.position + (now - tr.at) / 1000;
  if (!smooth) {
    smooth = { position: target, at: now };
    return smooth;
  }
  const mine = smooth.position + (now - smooth.at) / 1000;
  const err = target - mine;
  // grand écart (saut) : recalage direct ; sinon 10 % de l'écart à chaque tic
  smooth = { position: Math.abs(err) > 0.03 ? target : mine + err * 0.1, at: now };
  return smooth;
}

function pickOutput(access: MIDIAccess, name: string | null): MIDIOutput | null {
  let found: MIDIOutput | null = null;
  access.outputs.forEach((o) => {
    if (!found && (!name || o.name === name)) found = o;
  });
  return found;
}

function tick(): void {
  const s = getState();
  const m = s.settings.timecode.mtc;
  const t = currentTrack();
  const tr = s.status?.transport;
  if (!m.enabled || !output || !t || !tr) return;
  const fps = t.fps;
  const rf = realFps(fps);
  const start = tcToFrames(parseTc(t.tcStart, fps) ?? ZERO_TC, fps) + s.settings.timecode.offsetFrames;
  if (!tr.playing) {
    nextQ = null;
    smooth = null;
    const frame = Math.floor(start + tr.position * rf + 1e-6);
    const key = `${t.id}|${frame}|${fps}`;
    if (key !== lastFull) {
      lastFull = key;
      output.send(mtcFullFrame(frame, fps));
    }
    return;
  }
  lastFull = '';
  // horloge commune (comme le moteur) ; repère performance.now() pour l'horodatage des envois
  const t0 = now();
  const plan = planMtc(nextQ, smoothed(tr, t0), start, fps, rf, t0, AHEAD_MS);
  nextQ = plan.nextQ;
  for (const m of plan.sends) output.send(m.data, toPerf(m.at));
}

/** Démarre ou arrête la sortie MTC selon les réglages (appelé au lancement et à chaque changement). */
export async function syncMtc(): Promise<void> {
  const m = getState().settings.timecode.mtc;
  if (!m.enabled) {
    if (timer) clearInterval(timer);
    timer = null;
    output = null;
    outputKey = '';
    setState({ mtcStatus: null });
    return;
  }
  const access = await midiAccess();
  if (!access) return setState({ mtcStatus: getState().midiError ?? msg('midi.unavailable') });
  const key = `${m.device}`;
  if (key !== outputKey || !output) {
    outputKey = key;
    output = pickOutput(access, m.device);
    nextQ = null;
    lastFull = '';
  }
  setState({ mtcStatus: output ? msg('midi.output', { name: output.name ?? T.midi.output }) : m.device ? msg('midi.missing', { name: m.device }) : msg('midi.noOutput') });
  if (!timer) timer = window.setInterval(tick, 10);
}
