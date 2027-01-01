// Audio interfaces on Linux. RtAudio (the "audify" module) knows two ways in, and neither is enough as it is:
//  - PulseAudio: it keeps only one output among those with the same description (a USB mixer often has several), and
//    lets the server mix the channels of an output that isn't stereo: LTC in the music;
//  - ALSA: it goes through PipeWire with the "default" device, or opens a card directly ("hw:").
// So Lioro has two drivers:
//  - "system" (shared): every PipeWire output and input, listed by pw-dump and opened through ALSA's "default"
//    device, pointed to it (PIPEWIRE_ALSA variable), with no channel mixing. Without PipeWire: PulseAudio, in stereo;
//  - "alsa" (direct): the cards themselves, all channels, no sound server; Lioro has them to itself.
// Nothing here depends on the native module: the parsers are covered by the self-tests.

import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// ---------------------------------------------------------------- PipeWire

export interface PwNode {
  /** Technical name, stable from one launch to the next (connection target). */
  node: string;
  /** Name shown and saved in the settings: the description, unique in the list. */
  name: string;
  output: boolean;
  /** Position of each channel (FL, FR, AUX0…), in the interface's order. */
  positions: string[];
  isDefault: boolean;
}

interface PwObject {
  type?: string;
  info?: { props?: Record<string, unknown> };
  props?: Record<string, unknown>;
  metadata?: { key?: string; value?: unknown }[];
}

/** Audio outputs and inputs of a `pw-dump`. Throws if the text isn't JSON. */
export function parsePwDump(text: string): PwNode[] {
  const objects = JSON.parse(text) as PwObject[];
  const defaults = new Map<string, string>();
  for (const o of objects) {
    if (o.props?.['metadata.name'] !== 'default') continue;
    for (const m of o.metadata ?? []) {
      const name = (m.value as { name?: unknown } | null)?.name;
      if (m.key && typeof name === 'string') defaults.set(m.key, name);
    }
  }
  const nodes: PwNode[] = [];
  for (const o of objects) {
    const p = o.info?.props;
    const cls = p?.['media.class'];
    if (!p || (cls !== 'Audio/Sink' && cls !== 'Audio/Source') || typeof p['node.name'] !== 'string') continue;
    const output = cls === 'Audio/Sink';
    const node = p['node.name'];
    // "[ FL, FR ]", "FL,FR" or an actual list, depending on the version
    const raw = p['audio.position'];
    const listed = (Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' ? raw.split(/[\s,[\]]+/) : []).filter(Boolean);
    const n = Number(p['audio.channels']) || listed.length || 2;
    nodes.push({
      node,
      name: String(p['node.description'] || p['node.nick'] || node),
      output,
      positions: Array.from({ length: n }, (_, i) => listed[i] ?? `AUX${i}`),
      isDefault: defaults.get(output ? 'default.audio.sink' : 'default.audio.source') === node,
    });
  }
  // two identical interfaces: told apart by their technical name
  const twin = (a: PwNode) => nodes.some((b) => b !== a && b.output === a.output && b.name === a.name);
  return nodes.map((a) => (twin(a) ? { ...a, name: `${a.name} [${a.node}]` } : a));
}

/** ALSA's channel order from 5 channels up (below that, it's the interface's own). */
const ALSA_ORDER = ['FL', 'FR', 'RL', 'RR', 'FC', 'LFE', 'SL', 'SR'];

/**
 * Place of each interface channel in the ALSA stream, or null if the order is the same. Without known positions
 * (AUX0, AUX1…: pro interfaces), PipeWire links the channels in order.
 */
export function alsaChannelMap(positions: string[]): number[] | null {
  const n = positions.length;
  if (n < 5 || n > ALSA_ORDER.length) return null;
  const order = ALSA_ORDER.slice(0, n);
  // "side" 5.1 (SL, SR): ALSA only knows rear channels there
  const rear = positions.includes('RL');
  const map = positions.map((p) => order.indexOf(!rear && p === 'SL' ? 'RL' : !rear && p === 'SR' ? 'RR' : p));
  if (map.includes(-1) || new Set(map).size !== n || map.every((v, i) => v === i)) return null;
  return map;
}

/**
 * Stream properties, read by PipeWire's ALSA plugin on opening: the target and nothing else (no channel mixing, and
 * no fallback to another output if it goes away: LTC would end up in the monitors), always at 0 dB (the system
 * mixer would otherwise bring back the last level used).
 */
export function pwStreamProps(node: string, title: string): string {
  const s = JSON.stringify;
  return [
    '{',
    `target.object = ${s(node)}`,
    'stream.dont-remix = true',
    'node.dont-fallback = true',
    'node.dont-reconnect = true',
    'state.restore-props = false',
    'state.restore-target = false',
    `application.name = "Lioro"`,
    `media.name = ${s(title)}`,
    '}',
  ].join(' ');
}

/** ALSA's "default" device leads to PipeWire (pipewire-alsa package; Flatpak: build/linux/alsa.conf). */
function pipewireAlsa(): boolean {
  const own = process.env.ALSA_CONFIG_PATH;
  return [...(own ? [path.dirname(own)] : []), '/etc/alsa/conf.d', '/usr/share/alsa/alsa.conf.d'].some((d) => {
    try {
      return fs.readdirSync(d).some((f) => /pipewire-default\.conf$/.test(f));
    } catch {
      return false;
    }
  });
}

/**
 * PipeWire is usable (PulseAudio takes over otherwise): ALSA plugin and pw-dump present, and at least one output.
 * Some systems only use it for video, and keep PulseAudio for sound.
 */
let usable: boolean | undefined;
export function pipewire(): boolean {
  usable ??= pipewireAlsa() && (process.env.PATH ?? '/usr/bin').split(':').some((d) => d && fs.existsSync(path.join(d, 'pw-dump'))) && pwNodes().some((n) => n.output);
  return usable;
}

/** Last known list. */
let nodes: PwNode[] | undefined;
const DUMP = { encoding: 'utf8' as const, timeout: 3000, maxBuffer: 64 << 20 };

function keep(text: string): void {
  try {
    nodes = parsePwDump(text);
  } catch {
    /* unreadable answer: keep the last list */
  }
}

/** Reads the list again without blocking the engine (during playback). */
export function refreshPwNodes(): Promise<void> {
  // maybe it wasn't running yet the first time: try again
  if (!usable) usable = undefined;
  if (!pipewire()) return Promise.resolve();
  return new Promise((resolve) => {
    execFile('pw-dump', DUMP, (e, out) => {
      if (!e) keep(out);
      resolve();
    });
  });
}

/** Known list, read on the spot the first time (interfaces opened at launch). */
export function pwNodes(): PwNode[] {
  if (!nodes?.length) {
    try {
      keep(execFileSync('pw-dump', { ...DUMP, stdio: ['ignore', 'pipe', 'ignore'] }));
    } catch {
      /* PipeWire isn't running yet: read again on the next attempt */
    }
  }
  return nodes ?? [];
}

/** Runs `open` with an environment variable, read by the audio library when the stream opens. */
export function withEnv<R>(name: string, value: string, open: () => R): R {
  const before = process.env[name];
  process.env[name] = value;
  try {
    return open();
  } finally {
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  }
}

// ---------------------------------------------------------------- ALSA cards

export interface AlsaPcm {
  /** RtAudio's name: "card (id)"; several devices of a card can share it. */
  rtName: string;
  /** Name shown and saved in the settings, unique in the list. */
  name: string;
  /** Already open, in Lioro or another app: RtAudio doesn't list it. */
  busy: boolean;
}

/**
 * Cards from /proc/asound (`cards` and `pcm` files), in the order RtAudio goes through them. `isBusy` tells whether a
 * device is open ("p": output, "c": input).
 */
export function parseAlsa(cards: string, pcm: string, isBusy: (card: number, dev: number, dir: 'p' | 'c') => boolean): AlsaPcm[] {
  const names = new Map<number, { id: string; name: string }>();
  for (const m of cards.matchAll(/^\s*(\d+) \[(\S+)\s*\]: .*? - (.*)$/gm)) names.set(Number(m[1]), { id: m[2], name: m[3].trim() });
  const out: (AlsaPcm & { hw: string })[] = [];
  for (const line of pcm.split('\n')) {
    const m = /^(\d+)-(\d+): (.*?) : (.*?) :(.*)$/.exec(line);
    const card = m && names.get(Number(m[1]));
    if (!m || !card) continue;
    const dev = Number(m[2]);
    out.push({
      rtName: `${card.name} (${m[3].trim()})`,
      name: `${card.name} (${m[4].trim() || m[3].trim()})`,
      hw: `${card.id},${dev}`,
      busy: isBusy(Number(m[1]), dev, m[5].includes('playback') ? 'p' : 'c'),
    });
  }
  // two identical cards: told apart by their ALSA id
  return out.map(({ hw, ...a }) => (out.filter((b) => b.name === a.name).length > 1 ? { ...a, name: `${a.name} [${hw}]` } : a));
}

/**
 * Unique name of each interface listed by RtAudio (which skips those already open). Null: not a card ("Default ALSA
 * Device"), or namesakes that can't be told apart (better not to offer it than to pick the wrong output).
 */
export function alsaNames(pcms: AlsaPcm[], rtNames: string[]): (string | null)[] {
  const rank = new Map<string, number>();
  return rtNames.map((rt) => {
    const free = pcms.filter((p) => p.rtName === rt && !p.busy);
    const k = rank.get(rt) ?? 0;
    rank.set(rt, k + 1);
    return free.length === rtNames.filter((x) => x === rt).length ? free[k].name : null;
  });
}

const PROC = '/proc/asound';

export function alsaPcms(): AlsaPcm[] {
  try {
    return parseAlsa(fs.readFileSync(path.join(PROC, 'cards'), 'utf8'), fs.readFileSync(path.join(PROC, 'pcm'), 'utf8'), (card, dev, dir) => {
      try {
        return fs.readFileSync(path.join(PROC, `card${card}`, `pcm${dev}${dir}`, 'sub0', 'status'), 'utf8').trim() !== 'closed';
      } catch {
        return false;
      }
    });
  } catch {
    return []; // no sound card
  }
}

// ---------------------------------------------------------------- lost stream

/**
 * Unplugged interface: RtAudio only raises a warning, then calls back in a loop, thousands of times faster than the
 * sound (or not at all). It shows in the pace of the blocks, compared to the clock.
 */
export class StreamWatch {
  private since = Number.NaN;
  private blocks = 0;
  private last = Number.NaN;

  /** `blockMs`: length of a block; `slack`: blocks allowed ahead of time (queues filling up). */
  constructor(private blockMs: number, private slack = 32) {}

  /** A block just went by; returns false if the pace is impossible. */
  block(t: number): boolean {
    this.last = t;
    if (!(t - this.since < 1000)) {
      this.since = t;
      this.blocks = 0;
    }
    return ++this.blocks <= this.slack + (3 * (t - this.since)) / this.blockMs;
  }

  /** No block for a long time. */
  stalled(t: number): boolean {
    return t - this.last > 2000;
  }
}
