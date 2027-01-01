// Sortie multicanal sur une interface audio (RtAudio via le module natif « audify »).

import { execFileSync } from 'node:child_process';
import { msg, MsgError, type Msg } from '../shared/i18n/messages';
import type { AudioApi, AudioDevice } from '../shared/types';
import { alsaChannelMap, alsaNames, alsaPcms, pipewire, pwNodes, pwStreamProps, refreshPwNodes, StreamWatch, withEnv } from './linux';

type Audify = typeof import('audify');
type RtAudio = InstanceType<Audify['RtAudio']>;

/** RtAudioFormat.RTAUDIO_FLOAT32 (les enums d'audify sont des « const enum » ambiants). */
const RTAUDIO_FLOAT32 = 0x10;
/** RtAudioErrorType : WARNING = 0, DEBUG_WARNING = 1, les erreurs ensuite. */
const RTAUDIO_DEBUG_WARNING = 1;
/** RtAudioApi : LINUX_ALSA, LINUX_PULSE, WINDOWS_ASIO, WINDOWS_WASAPI, WINDOWS_DS. */
const ALSA = 2;
const PULSE = 4;
const WIN_API: Partial<Record<AudioApi, number>> = { asio: 6, wasapi: 7, ds: 8 };
const LINUX = process.platform === 'linux';
/** Latence d'interface au-delà de laquelle la valeur du pilote est tenue pour fausse (s). */
const MAX_DEVICE_LATENCY_S = 1;

let audify: Audify | null = null;
let loadError = '';
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  audify = require('audify') as Audify;
} catch (e) {
  loadError = (e as Error).message;
}

export function audioAvailable(): { ok: true } | { ok: false; message: Msg } {
  return audify ? { ok: true } : { ok: false, message: msg('audio.missing', { detail: loadError }) };
}

function newRtAudio(api: AudioApi): RtAudio {
  if (!audify) throw new MsgError(msg('audio.missing', { detail: loadError }));
  if (LINUX) return new audify.RtAudio((api === 'alsa' || pipewire() ? ALSA : PULSE) as never);
  return process.platform === 'win32' ? new audify.RtAudio(WIN_API[api] as never) : new audify.RtAudio();
}

export function apiName(api: AudioApi): string {
  // PipeWire est ouvert par son module ALSA : le nom de RtAudio tromperait
  if (LINUX && audify) return api === 'alsa' ? 'ALSA' : pipewire() ? 'PipeWire' : 'PulseAudio';
  try {
    return newRtAudio(api).getApi();
  } catch {
    return '';
  }
}

// ---- Noms des interfaces sous macOS
// RtAudio rend les caractères non ASCII des noms CoreAudio en « � » (ex. « R�DE: RODECaster »). On retrouve le
// vrai nom dans la liste du système (system_profiler) quand il n'y a pas d'ambiguïté.
let macNames: string[] | null = null;
function systemAudioNames(): string[] {
  if (macNames) return macNames;
  macNames = [];
  try {
    const json = JSON.parse(execFileSync('system_profiler', ['SPAudioDataType', '-json'], { timeout: 8000, encoding: 'utf8' }));
    const walk = (o: unknown) => {
      if (Array.isArray(o)) o.forEach(walk);
      else if (o && typeof o === 'object') {
        const r = o as Record<string, unknown>;
        if (typeof r._name === 'string') macNames!.push(r._name);
        if (typeof r.coreaudio_device_manufacturer === 'string' && typeof r._name === 'string') macNames!.push(`${r.coreaudio_device_manufacturer}: ${r._name}`);
        Object.values(r).forEach(walk);
      }
    };
    walk(json);
  } catch {
    /* pas de system_profiler : noms laissés tels quels */
  }
  return macNames;
}

export function fixDeviceName(raw: string): string {
  if (!raw.includes('�')) return raw;
  if (process.platform === 'darwin') {
    const escaped = raw.split(/�+/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const re = new RegExp(`^${escaped.join('.{1,3}')}$`, 'u');
    const hits = [...new Set(systemAudioNames().filter((n) => re.test(n)))];
    if (hits.length === 1) return hits[0];
  }
  return raw.replace(/�+/g, '?');
}

interface RawDevice {
  id: number;
  name: string;
  outputChannels: number;
  inputChannels: number;
  sampleRates: number[];
  isDefaultOutput: number;
}

function rawDevices(api: AudioApi): RawDevice[] {
  try {
    return newRtAudio(api).getDevices() as RawDevice[];
  } catch {
    return [];
  }
}

/** Met à jour ce que `listDevices` et l'ouverture d'une interface savent du système, sans bloquer le moteur. */
export function refreshDevices(api: AudioApi): Promise<void> {
  return LINUX && api === 'system' ? refreshPwNodes() : Promise.resolve();
}

// ---- Linux (voir linux.ts)

/** PipeWire convertit lui-même la fréquence d'échantillonnage. */
const PW_RATES = [44100, 48000, 88200, 96000, 176400, 192000];
/** Interface « default » d'ALSA, dans la liste de RtAudio. */
const ALSA_DEFAULT = 'Default ALSA Device';
/** Blocs en file dans le tampon d'ALSA (valeur de RtAudio). */
const ALSA_PERIODS = 4;
/** PulseAudio : canaux au plus. Au-delà, le serveur mélange les canaux (le LTC irait dans la musique). */
const PULSE_CHANNELS = 2;

/** Cartes ALSA déjà vues : RtAudio ne liste plus celles qui sont ouvertes, à commencer par les nôtres. */
const alsaSeen = new Map<string, AudioDevice>();

/** Cartes ALSA libres, sous leur nom unique. */
function alsaDevices(rt: RtAudio): RawDevice[] {
  const pcms = alsaPcms();
  const raw = rt.getDevices() as RawDevice[];
  const names = alsaNames(pcms, raw.map((d) => d.name));
  const out = raw.flatMap((d, i) => (names[i] ? [{ ...d, name: names[i]! }] : []));
  for (const d of out) alsaSeen.set(d.name, { name: d.name, outputChannels: d.outputChannels, inputChannels: d.inputChannels, sampleRates: d.sampleRates, isDefault: false });
  return out;
}

function listLinux(api: AudioApi): AudioDevice[] {
  if (api === 'alsa') {
    const pcms = alsaPcms();
    // l'examen des cartes bloque le moteur quelques dizaines de ms : seulement s'il y a du nouveau
    if (pcms.some((p) => !p.busy && !alsaSeen.has(p.name))) alsaDevices(newRtAudio(api));
    return pcms.flatMap((p) => alsaSeen.get(p.name) ?? []);
  }
  if (!pipewire()) return rawDevices(api).map((d) => ({ name: d.name, outputChannels: Math.min(PULSE_CHANNELS, d.outputChannels), inputChannels: Math.min(PULSE_CHANNELS, d.inputChannels), sampleRates: d.sampleRates, isDefault: !!d.isDefaultOutput }));
  return pwNodes().map((n) => ({ name: n.name, outputChannels: n.output ? n.positions.length : 0, inputChannels: n.output ? 0 : n.positions.length, sampleRates: PW_RATES, isDefault: n.output && n.isDefault }));
}

/** Interface trouvée, prête à ouvrir. */
interface Target {
  id: number;
  channels: number;
  sampleRates: number[];
  /** Place de chaque canal de l'interface dans le flux (null : même ordre). */
  map: number[] | null;
  /** Ouvre le flux avec les réglages propres au système. */
  open: <R>(f: () => R) => R;
}

function findDevice(rt: RtAudio, api: AudioApi, name: string, output: boolean, bufferMs: number): Target {
  const count = (d: RawDevice) => (output ? d.outputChannels : d.inputChannels);
  const plain = (d: RawDevice | undefined, max = Infinity): Target => {
    if (!d) throw new MsgError(msg('audio.notFound'));
    return { id: d.id, channels: Math.min(max, count(d)), sampleRates: d.sampleRates, map: null, open: (f) => f() };
  };
  if (!LINUX) return plain((rt.getDevices() as RawDevice[]).find((d) => count(d) > 0 && fixDeviceName(d.name) === name));
  // Linux : absence et occupation se voient sans RtAudio, dont l'examen des cartes bloquerait le moteur à
  // chaque nouvelle tentative
  if (api === 'alsa') {
    const pcm = alsaPcms().find((p) => p.name === name);
    if (!pcm) throw new MsgError(msg('audio.notFound'));
    if (pcm.busy) throw new MsgError(msg('audio.busy'));
    return plain(alsaDevices(rt).find((d) => count(d) > 0 && d.name === name));
  }
  if (!pipewire()) {
    const t = plain((rt.getDevices() as RawDevice[]).find((d) => count(d) > 0 && d.name === name), PULSE_CHANNELS);
    // sans consigne, PulseAudio met jusqu'à deux secondes de son en file
    return { ...t, open: (f) => withEnv('PULSE_LATENCY_MSEC', String(Math.ceil(ALSA_PERIODS * bufferMs)), f) };
  }
  const node = pwNodes().find((n) => n.output === output && n.name === name);
  const dev = node && (rt.getDevices() as RawDevice[]).find((d) => d.name === ALSA_DEFAULT);
  if (!node || !dev) throw new MsgError(msg('audio.notFound'));
  const props = pwStreamProps(node.node, output ? 'Lioro' : 'Lioro LTC');
  return { id: dev.id, channels: node.positions.length, sampleRates: PW_RATES, map: alsaChannelMap(node.positions), open: (f) => withEnv('PIPEWIRE_ALSA', props, f) };
}

export function listDevices(api: AudioApi): AudioDevice[] {
  if (LINUX) return audify ? listLinux(api) : [];
  return rawDevices(api)
    .filter((d) => d.outputChannels > 0 || d.inputChannels > 0)
    .map((d) => ({ name: fixDeviceName(d.name), outputChannels: d.outputChannels, inputChannels: d.inputChannels, sampleRates: d.sampleRates, isDefault: !!d.isDefaultOutput }));
}

/** Canaux d'un buffer entrelacé, rangés à leur place dans le flux. */
function reorder(buf: Float32Array, map: number[]): Float32Array<ArrayBuffer> {
  const n = map.length;
  const out = new Float32Array(buf.length);
  for (let i = 0; i < buf.length; i += n) for (let c = 0; c < n; c++) out[i + map[c]] = buf[i + c];
  return out;
}

/**
 * Flux de sortie d'une interface. `render(buf, channels, frames, playoutAt)` remplit un buffer float32 entrelacé ;
 * `playoutAt` est l'heure estimée de sortie de son premier échantillon (file d'attente comprise).
 */
export class SlotOutput {
  private rt: RtAudio | null = null;
  private frameSize: number;
  private queued = 0;
  channels = 0;
  latencyMs = 0;
  private devLatencyMs = 0;
  failed: string | null = null;
  private map: number[] | null = null;
  /** Linux : cadence des blocs (interface débranchée) et latence, connue seulement une fois le flux lancé. */
  private watch: StreamWatch | null = null;
  private measured = false;

  constructor(
    private api: AudioApi,
    private deviceName: string,
    private sampleRate: number,
    bufferSize: number,
    private prefill: number,
    private render: (buf: Float32Array, channels: number, frames: number, playoutAt: number) => void,
    private clock: () => number,
  ) {
    this.frameSize = bufferSize;
  }

  start(): void {
    const rt = newRtAudio(this.api);
    const dev = findDevice(rt, this.api, this.deviceName, true, (this.frameSize * 1000) / this.sampleRate);
    if (dev.sampleRates.length && !dev.sampleRates.includes(this.sampleRate)) {
      throw new MsgError(msg('audio.badRate', { rate: this.sampleRate, rates: dev.sampleRates }));
    }
    this.channels = dev.channels;
    this.map = dev.map;
    this.frameSize =
      dev.open(() => rt.openStream(
        { deviceId: dev.id, nChannels: this.channels, firstChannel: 0 },
        null,
        RTAUDIO_FLOAT32 as never,
        this.sampleRate,
        this.frameSize,
        'Lioro',
        null,
        () => {
          this.queued = Math.max(0, this.queued - 1);
          if (this.watch && !this.watch.block(this.clock())) this.failed ??= 'flux interrompu';
          // plus rien à écrire dans un flux perdu : le module natif cesse aussitôt de rappeler
          if (this.watch && this.failed) return;
          this.push();
        },
        // options du flux : 0 et pas undefined (le module natif lit cet argument comme un nombre dès qu'il est
        // présent, et il l'est puisqu'on passe ensuite la fonction d'erreur)
        0 as never,
        (type, msg) => {
          // RtAudio signale aussi de simples avertissements (types 0 et 1), par exemple « closeStream(): no open
          // stream to close! » quand une instance temporaire (liste des interfaces) est libérée. Ce ne sont pas
          // des pannes : les prendre pour telles faisait fermer puis rouvrir l'interface, d'où des coupures.
          if ((type as number) <= RTAUDIO_DEBUG_WARNING) return;
          this.failed = msg;
        },
      )) || this.frameSize;
    this.rt = rt;
    if (LINUX) this.watch = new StreamWatch((this.frameSize * 1000) / this.sampleRate);
    let devLatency = 0;
    try {
      devLatency = rt.getStreamLatency();
    } catch {
      /* non fourni par l'API */
    }
    // latence annoncée par le pilote, en images : une valeur absurde (négative, ou de plusieurs secondes) décalerait
    // toute l'horloge de lecture d'autant ; elle est alors ignorée
    if (!Number.isFinite(devLatency) || devLatency < 0 || devLatency > this.sampleRate * MAX_DEVICE_LATENCY_S) devLatency = 0;
    // Linux : mesurée en cours de route (measureLatency) ; d'ici là, le tampon demandé
    if (LINUX && !devLatency) devLatency = ALSA_PERIODS * this.frameSize;
    this.devLatencyMs = (devLatency / this.sampleRate) * 1000;
    this.latencyMs = (this.prefill * this.frameSize * 1000) / this.sampleRate + this.devLatencyMs;
    for (let i = 0; i < this.prefill; i++) this.push();
    rt.start();
  }

  /** Linux : latence du flux, relue à chaque bloc et lissée (l'horloge de lecture en dépend). */
  private measureLatency(): void {
    const frames = this.rt!.getStreamLatency();
    if (!(frames > 0) || frames > this.sampleRate * MAX_DEVICE_LATENCY_S) return; // PulseAudio : non fournie
    const ms = (frames / this.sampleRate) * 1000;
    this.devLatencyMs = this.measured ? this.devLatencyMs + (ms - this.devLatencyMs) * 0.05 : ms;
    this.measured = true;
    // valeur affichée : pas de changement pour une fraction de bloc
    const total = (this.prefill * this.frameSize * 1000) / this.sampleRate + this.devLatencyMs;
    if (Math.abs(total - this.latencyMs) > 3) this.latencyMs = total;
  }

  /** Flux perdu sans que le pilote le dise (Linux). */
  checkAlive(): void {
    if (this.watch?.stalled(this.clock())) this.failed ??= 'flux interrompu';
  }

  private push(): void {
    if (!this.rt) return;
    if (LINUX) this.measureLatency();
    // le buffer écrit maintenant sortira après ceux déjà en file
    const playoutAt = this.clock() + ((this.queued * this.frameSize) / this.sampleRate) * 1000 + this.devLatencyMs;
    const buf = new Float32Array(this.frameSize * this.channels);
    try {
      this.render(buf, this.channels, this.frameSize, playoutAt);
    } catch (e) {
      this.failed = (e as Error).message;
    }
    this.rt.write(Buffer.from((this.map ? reorder(buf, this.map) : buf).buffer));
    this.queued++;
  }

  get running(): boolean {
    try {
      return !!this.rt?.isStreamRunning();
    } catch {
      return false;
    }
  }

  stop(): void {
    const rt = this.rt;
    this.rt = null;
    if (!rt) return;
    try {
      rt.stop();
      rt.closeStream();
    } catch {
      /* déjà fermé */
    }
  }
}

/**
 * Entrée audio d'une voie (LTC reçu). `onData(samples, endAt)` : échantillons du bloc et heure estimée de la fin
 * du bloc (horloge commune ; la latence d'entrée de l'interface est négligée, quelques ms).
 */
export class AudioInput {
  private rt: RtAudio | null = null;
  failed: string | null = null;

  constructor(
    private api: AudioApi,
    private deviceName: string,
    private channel: number,
    private sampleRate: number,
    private bufferSize: number,
    private onData: (samples: Float32Array, endAt: number) => void,
    private clock: () => number,
  ) {}

  start(): void {
    const rt = newRtAudio(this.api);
    const blockMs = (this.bufferSize * 1000) / this.sampleRate;
    const dev = findDevice(rt, this.api, this.deviceName, false, blockMs);
    if (this.channel >= dev.channels) throw new MsgError(msg('audio.noInput', { input: this.channel + 1, n: dev.channels }));
    if (dev.sampleRates.length && !dev.sampleRates.includes(this.sampleRate)) {
      throw new MsgError(msg('audio.badRate', { rate: this.sampleRate, rates: dev.sampleRates }));
    }
    // Linux : tous les canaux, et la voie choisie ici. Un flux d'un seul canal serait le mélange de tous
    const n = LINUX ? dev.channels : 1;
    const pick = LINUX ? (dev.map?.[this.channel] ?? this.channel) : 0;
    // beaucoup de blocs d'avance permis : ils s'accumulent quand le processus est occupé
    const watch = LINUX ? new StreamWatch(blockMs, 1500) : null;
    dev.open(() => rt.openStream(
      null,
      { deviceId: dev.id, nChannels: n, firstChannel: LINUX ? 0 : this.channel },
      RTAUDIO_FLOAT32 as never,
      this.sampleRate,
      this.bufferSize,
      'Lioro LTC',
      (data: Buffer) => {
        const at = this.clock();
        if (this.failed) return;
        if (watch && !watch.block(at)) {
          this.failed = 'flux interrompu';
          return;
        }
        // copie : le tampon du module natif n'est pas forcément aligné sur 4 octets
        const f = new Float32Array(data.buffer.slice(data.byteOffset, data.byteOffset + (data.length & ~3)));
        this.onData(n === 1 ? f : f.filter((_, i) => i % n === pick), at);
      },
      null,
      0 as never,
      (type, msg) => {
        if ((type as number) <= RTAUDIO_DEBUG_WARNING) return;
        this.failed = msg;
      },
    ));
    this.rt = rt;
    rt.start();
  }

  stop(): void {
    const rt = this.rt;
    this.rt = null;
    if (!rt) return;
    try {
      rt.stop();
      rt.closeStream();
    } catch {
      /* déjà fermé */
    }
  }
}
