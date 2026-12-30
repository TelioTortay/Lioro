// Sortie multicanal sur une interface audio (RtAudio via le module natif « audify »).

import { execFileSync } from 'node:child_process';
import { msg, MsgError, type Msg } from '../shared/i18n/messages';
import type { AudioDevice } from '../shared/types';

type Audify = typeof import('audify');
type RtAudio = InstanceType<Audify['RtAudio']>;

/** RtAudioFormat.RTAUDIO_FLOAT32 (les enums d'audify sont des « const enum » ambiants). */
const RTAUDIO_FLOAT32 = 0x10;
/** RtAudioErrorType : WARNING = 0, DEBUG_WARNING = 1, les erreurs ensuite. */
const RTAUDIO_DEBUG_WARNING = 1;
/** RtAudioApi : WINDOWS_ASIO, WINDOWS_WASAPI, WINDOWS_DS. */
const WIN_API = { asio: 6, wasapi: 7, ds: 8 } as const;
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

export type WinApi = keyof typeof WIN_API;

function newRtAudio(api: WinApi): RtAudio {
  if (!audify) throw new MsgError(msg('audio.missing', { detail: loadError }));
  return process.platform === 'win32' ? new audify.RtAudio(WIN_API[api] as never) : new audify.RtAudio();
}

export function apiName(api: WinApi): string {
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

function rawDevices(api: WinApi): RawDevice[] {
  try {
    return newRtAudio(api).getDevices() as RawDevice[];
  } catch {
    return [];
  }
}

export function listDevices(api: WinApi): AudioDevice[] {
  return rawDevices(api)
    .filter((d) => d.outputChannels > 0 || d.inputChannels > 0)
    .map((d) => ({ name: fixDeviceName(d.name), outputChannels: d.outputChannels, inputChannels: d.inputChannels, sampleRates: d.sampleRates, isDefault: !!d.isDefaultOutput }));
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

  constructor(
    private api: WinApi,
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
    const dev = (rt.getDevices() as RawDevice[]).find((d) => d.outputChannels > 0 && fixDeviceName(d.name) === this.deviceName);
    if (!dev) throw new MsgError(msg('audio.notFound'));
    if (dev.sampleRates.length && !dev.sampleRates.includes(this.sampleRate)) {
      throw new MsgError(msg('audio.badRate', { rate: this.sampleRate, rates: dev.sampleRates }));
    }
    this.channels = dev.outputChannels;
    this.frameSize =
      rt.openStream(
        { deviceId: dev.id, nChannels: this.channels, firstChannel: 0 },
        null,
        RTAUDIO_FLOAT32 as never,
        this.sampleRate,
        this.frameSize,
        'Lioro',
        null,
        () => {
          this.queued = Math.max(0, this.queued - 1);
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
      ) || this.frameSize;
    this.rt = rt;
    let devLatency = 0;
    try {
      devLatency = rt.getStreamLatency();
    } catch {
      /* non fourni par l'API */
    }
    // latence annoncée par le pilote, en images : une valeur absurde (négative, ou de plusieurs secondes) décalerait
    // toute l'horloge de lecture d'autant ; elle est alors ignorée
    if (!Number.isFinite(devLatency) || devLatency < 0 || devLatency > this.sampleRate * MAX_DEVICE_LATENCY_S) devLatency = 0;
    this.devLatencyMs = (devLatency / this.sampleRate) * 1000;
    this.latencyMs = (this.prefill * this.frameSize * 1000) / this.sampleRate + this.devLatencyMs;
    for (let i = 0; i < this.prefill; i++) this.push();
    rt.start();
  }

  private push(): void {
    if (!this.rt) return;
    // le buffer écrit maintenant sortira après ceux déjà en file
    const playoutAt = this.clock() + ((this.queued * this.frameSize) / this.sampleRate) * 1000 + this.devLatencyMs;
    const buf = new Float32Array(this.frameSize * this.channels);
    try {
      this.render(buf, this.channels, this.frameSize, playoutAt);
    } catch (e) {
      this.failed = (e as Error).message;
    }
    this.rt.write(Buffer.from(buf.buffer));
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
    private api: WinApi,
    private deviceName: string,
    private channel: number,
    private sampleRate: number,
    private bufferSize: number,
    private onData: (samples: Float32Array, endAt: number) => void,
    private clock: () => number,
  ) {}

  start(): void {
    const rt = newRtAudio(this.api);
    const dev = (rt.getDevices() as RawDevice[]).find((d) => d.inputChannels > 0 && fixDeviceName(d.name) === this.deviceName);
    if (!dev) throw new MsgError(msg('audio.notFound'));
    if (this.channel >= dev.inputChannels) throw new MsgError(msg('audio.noInput', { input: this.channel + 1, n: dev.inputChannels }));
    if (dev.sampleRates.length && !dev.sampleRates.includes(this.sampleRate)) {
      throw new MsgError(msg('audio.badRate', { rate: this.sampleRate, rates: dev.sampleRates }));
    }
    rt.openStream(
      null,
      { deviceId: dev.id, nChannels: 1, firstChannel: this.channel },
      RTAUDIO_FLOAT32 as never,
      this.sampleRate,
      this.bufferSize,
      'Lioro LTC',
      (data: Buffer) => {
        const at = this.clock();
        // copie : le tampon du module natif n'est pas forcément aligné sur 4 octets
        const f = new Float32Array(data.buffer.slice(data.byteOffset, data.byteOffset + (data.length & ~3)));
        this.onData(f, at);
      },
      null,
      0 as never,
      (type, msg) => {
        if ((type as number) <= RTAUDIO_DEBUG_WARNING) return;
        this.failed = msg;
      },
    );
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
