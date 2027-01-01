// Moteur audio : morceau chargé, transport, interfaces audio (audio + LTC) et Art-Net, timecode entrant
// (Art-Net, LTC ici ; MTC décodé par l'interface) et son suivi (« Follow TC »).

import dgram from 'node:dgram';
import fs from 'node:fs';
import os from 'node:os';
import { type Msg, msg, msgOf, raw } from '../shared/i18n/messages';
import { followStep, TcClock } from '../shared/tcin';
import { encodeOsc, parseOscText } from '../shared/osc';
import type { AudioApi, EngineStatus, EngineTrack, Settings, SlotStatus, TcInStatus } from '../shared/types';
import type { FromAudio, ToAudio } from '../shared/ipc';
import { framesToTc, parseTc, realFps, tcToFrames, ZERO_TC } from '../shared/timecode';
import { ArtnetReceiver, ArtnetSender } from './artnet';
import { LtcStreamDecoder } from './ltc';
import { findInterface } from './netifaces';
import { apiName, AudioInput, audioAvailable, listDevices, refreshDevices, SlotOutput } from './output';
import { SlotRenderer, type RenderContext } from './render';
import { now, Transport } from './transport';

const dbToGain = (db: number) => (db <= -60 ? 0 : Math.pow(10, db / 20));

interface Slot {
  renderer: SlotRenderer | null;
  output: SlotOutput | null;
  status: SlotStatus;
  /** Signature de la config qui a ouvert l'interface (pour ne la rouvrir que si elle change). */
  key: string;
}

export class AudioEngine {
  settings: Settings | null = null;
  readonly transport = new Transport();
  private track: EngineTrack | null = null;
  private pcm: Float32Array | null = null;
  private loading = false;
  private loadSeq = 0;
  private slots: Slot[] = [];
  private artnet: ArtnetSender | null = null;
  private artnetKey = '';
  private artnetSeq = 0;
  private artnetStatus: EngineStatus['artnet'] = { state: 'off', message: msg('off') };
  private lastArtnetKey = Number.NaN;
  private ticker: NodeJS.Timeout | null = null;
  private retry: NodeJS.Timeout | null = null;
  private lastStatus = 0;
  private lastSent = '';
  private apiLabel = '';
  private lastSentAt = 0;
  private ctx: RenderContext;
  /** OSC au passage des cues : socket, dernière position vue en lecture (NaN : à l'arrêt). */
  private osc: dgram.Socket | null = null;
  private oscPrev = Number.NaN;
  /** Timecode entrant et suivi. */
  private tcClock = new TcClock();
  private tcKey = '';
  private tcSeq = 0;
  private tcState: { state: TcInStatus['state']; message: Msg } = { state: 'off', message: msg('tcin.none') };
  private tcArtnet: ArtnetReceiver | null = null;
  private tcLtc: AudioInput | null = null;
  private follow = false;
  private closed = false;

  constructor(private emit: (m: FromAudio) => void) {
    this.ctx = {
      transport: this.transport,
      pcm: null,
      sampleRate: 48000,
      tcStartFrame: 0,
      fps: 25,
      offsetFrames: 0,
      outGain: 1,
      audio: 'stereo',
      ltcAmp: dbToGain(-10),
      whenPaused: 'stop',
      hasTrack: false,
      tempo: null,
      clickAmp: dbToGain(-12),
    };
    this.ticker = setInterval(() => this.tick(), 2);
    // interfaces débranchées / rebranchées : nouvelle tentative régulière
    this.retry = setInterval(() => this.reopenFailed(), 3000);
  }

  handle(m: ToAudio): void {
    switch (m.t) {
      case 'settings':
        void this.applySettings(m.settings);
        break;
      case 'track':
        void this.loadTrack(m.track);
        break;
      // lecture, pause : l'opérateur reprend la main, le suivi s'arrête (les déplacements, eux, sont
      // aussitôt recalés sur le timecode tant que le suivi est actif)
      case 'play':
        this.follow = false;
        this.play();
        break;
      case 'pause':
        this.follow = false;
        this.transport.pause();
        break;
      case 'toggle':
        this.follow = false;
        if (this.transport.playing) this.transport.pause();
        else this.play();
        break;
      case 'tcIn':
        // MTC : toutes les deux images ; l'état part au rythme habituel (pas à chaque message)
        if (this.settings?.timecode.input.source === 'mtc') this.tcClock.update(m.frames, m.fps, m.at, m.running);
        return;
      case 'follow':
        this.follow = m.on && (this.settings?.timecode.input.source ?? 'off') !== 'off';
        break;
      case 'seek':
        this.transport.seek(m.position);
        break;
      case 'nudge':
        this.transport.seek(this.transport.position() + m.delta);
        break;
      case 'devices':
        void refreshDevices(this.api).then(() => this.emit({ t: 'devices', devices: listDevices(this.api) }));
        // entrée LTC perdue ou introuvable : nouvelle tentative quand l'interface relit la liste (réglages
        // ouverts) ; pas de tentatives périodiques, qui bloqueraient le moteur pendant la lecture
        if (this.settings?.timecode.input.source === 'ltc' && (!this.tcLtc || this.tcLtc.failed)) {
          this.tcKey = '';
          void this.applyTcInput().then(() => this.sendStatus(true));
        }
        break;
      case 'quit':
        this.shutdown();
        break;
    }
    this.sendStatus(true);
  }

  /** API audio choisie, selon le système. */
  private get api(): AudioApi {
    const a = this.settings?.audio;
    return process.platform === 'linux' ? (a?.linuxApi ?? 'system') : (a?.windowsApi ?? 'wasapi');
  }

  private play(): void {
    if (!this.track || this.loading) return;
    const tr = this.transport;
    // depuis le tout début : pré-roll (timecode seul, audio muet)
    if (tr.position() === 0 && this.track.preRoll > 0) tr.seek(-this.track.preRoll);
    if (tr.position() >= tr.max - 0.001) return;
    tr.play();
  }

  // ---------------------------------------------------------------- morceau

  private async loadTrack(track: EngineTrack | null): Promise<void> {
    const seq = ++this.loadSeq;
    const same = track && this.track && track.id === this.track.id && track.pcmPath === this.track.pcmPath;
    if (same) {
      // mêmes données audio : seuls les réglages de timecode changent, la lecture continue
      this.track = track;
      this.updateTrackContext();
      return;
    }
    this.transport.pause();
    this.track = track;
    this.pcm = null;
    this.ctx.pcm = null;
    this.updateTrackContext();
    this.transport.seek(0);
    if (!track?.pcmPath) return;
    this.loading = true;
    this.sendStatus(true);
    try {
      const buf = await fs.promises.readFile(track.pcmPath);
      if (seq !== this.loadSeq) return;
      this.pcm = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength >> 2);
      this.ctx.pcm = this.pcm;
    } catch (e) {
      this.emit({ t: 'log', message: `Lecture du média impossible : ${(e as Error).message}` });
    } finally {
      if (seq === this.loadSeq) this.loading = false;
      this.sendStatus(true);
    }
  }

  private updateTrackContext(): void {
    const t = this.track;
    this.ctx.hasTrack = !!t;
    if (t) {
      this.ctx.audio = t.audio ?? 'stereo';
      this.ctx.tempo = t.tempo ?? null;
      this.ctx.fps = t.fps;
      this.ctx.tcStartFrame = tcToFrames(parseTc(t.tcStart, t.fps) ?? ZERO_TC, t.fps);
    }
    this.transport.min = t ? -Math.max(0, t.preRoll) : 0;
    this.transport.max = t ? t.duration : 0;
    this.transport.seek(this.transport.position());
  }

  // ---------------------------------------------------------------- réglages, interfaces

  private async applySettings(s: Settings): Promise<void> {
    this.settings = s;
    this.ctx.sampleRate = s.audio.sampleRate;
    this.ctx.outGain = dbToGain(s.audio.outDb);
    this.ctx.ltcAmp = dbToGain(s.audio.ltcDb);
    this.ctx.clickAmp = dbToGain(s.audio.clickDb ?? -12);
    this.ctx.whenPaused = s.timecode.whenPaused;
    this.ctx.offsetFrames = s.timecode.offsetFrames;
    this.apiLabel = apiName(this.api);
    this.applySlots();
    await this.applyArtnet();
    await this.applyTcInput();
  }

  // ---------------------------------------------------------------- timecode entrant

  private async applyTcInput(): Promise<void> {
    const s = this.settings!;
    const i = s.timecode.input;
    const key = JSON.stringify([i.source, i.artnetPort, i.ltcDevice, i.ltcChannel, s.audio.sampleRate, this.api]);
    if (key === this.tcKey && !this.tcLtc?.failed) return;
    this.tcKey = key;
    const seq = ++this.tcSeq;
    this.tcArtnet?.stop();
    this.tcArtnet = null;
    this.tcLtc?.stop();
    this.tcLtc = null;
    this.tcClock.reset();
    if (i.source === 'off') this.follow = false;
    if (i.source === 'off') this.tcState = { state: 'off', message: msg('tcin.none') };
    else if (i.source === 'mtc') this.tcState = { state: 'ok', message: msg('tcin.mtc') };
    else if (i.source === 'artnet') {
      // nos propres paquets (sortie Art-Net du même poste) sont ignorés
      const local = new Set(
        Object.values(os.networkInterfaces())
          .flat()
          .map((x) => x?.address)
          .filter(Boolean) as string[],
      );
      const rx = new ArtnetReceiver(i.artnetPort, (tc, fps, _stream, from) => {
        if (from.port === this.artnet?.localPort && local.has(from.address)) return;
        this.tcClock.update(tcToFrames(tc, fps), fps, now());
      });
      try {
        await rx.start();
        if (seq !== this.tcSeq) return rx.stop();
        this.tcArtnet = rx;
        this.tcState = { state: 'ok', message: msg('tcin.artnet', { port: i.artnetPort }) };
      } catch (e) {
        if (seq === this.tcSeq) this.tcState = { state: 'error', message: msg('net.portFailed', { port: i.artnetPort, detail: (e as Error).message }) };
      }
    } else if (i.source === 'ltc') {
      if (!i.ltcDevice) {
        this.tcState = { state: 'error', message: msg('tcin.noDevice') };
        return;
      }
      const sr = s.audio.sampleRate;
      const dec = new LtcStreamDecoder(sr);
      const input = new AudioInput(
        this.api,
        i.ltcDevice,
        i.ltcChannel,
        sr,
        s.audio.bufferSize,
        (samples, endAt) => {
          const end = dec.samples + samples.length;
          for (const f of dec.push(samples)) this.tcClock.update(tcToFrames(f.tc, f.fps), f.fps, endAt - ((end - f.start) / sr) * 1000);
        },
        now,
      );
      try {
        input.start();
        this.tcLtc = input;
        this.tcState = { state: 'ok', message: msg('tcin.ltc', { device: i.ltcDevice, input: i.ltcChannel + 1 }) };
      } catch (e) {
        input.stop();
        this.tcState = { state: 'error', message: msg('tcin.failed', { device: i.ltcDevice, cause: msgOf(e) }) };
      }
    }
  }

  /** Suivi du timecode entrant par le morceau chargé. */
  private followTick(t: number): void {
    if (!this.follow || !this.track || this.loading) return;
    const tr = this.transport;
    const tc = this.tcClock.snapshot(t);
    const a = followStep({
      tc,
      trackStart: this.ctx.tcStartFrame / realFps(this.track.fps),
      playing: tr.playing,
      position: tr.position(t),
      min: tr.min,
      max: tr.max,
      tol: 1.5 / realFps(tc?.fps ?? this.track.fps),
    });
    if (a.act === 'none') return;
    if (a.act === 'pause') {
      tr.pause(t);
      tr.seek(a.pos, t);
    } else {
      tr.seek(a.pos, t);
      if (a.act === 'play') tr.play(t);
    }
    this.sendStatus(true);
  }

  private tcInStatus(t: number): TcInStatus {
    const tc = this.tcClock.snapshot(t);
    const source = this.settings?.timecode.input.source ?? 'off';
    const alive = this.tcClock.alive(t);
    return {
      source,
      state: this.tcState.state,
      message: this.tcState.state === 'ok' && !alive ? msg('tcin.quiet', { source: this.tcState.message }) : this.tcState.message,
      seconds: tc ? tc.seconds : null,
      at: t,
      fps: tc?.fps ?? 25,
      running: !!tc?.running,
      follow: this.follow,
    };
  }

  private slotKey(i: number): string {
    const s = this.settings!;
    const slot = s.audio.slots[i];
    return JSON.stringify([slot.enabled, slot.device, s.audio.sampleRate, s.audio.bufferSize, this.api]);
  }

  private applySlots(): void {
    const s = this.settings!;
    const n = Math.max(s.audio.slots.length, this.slots.length);
    let masterTaken = false;
    for (let i = 0; i < n; i++) {
      const cfg = s.audio.slots[i];
      let slot = this.slots[i];
      if (!slot) slot = this.slots[i] = { renderer: null, output: null, status: { state: 'off', message: msg('off'), channels: 0, latencyMs: 0 }, key: '' };
      const key = cfg ? this.slotKey(i) : '';
      if (slot.key !== key) {
        slot.output?.stop();
        slot.output = null;
        slot.renderer = null;
        slot.key = key;
        if (cfg?.enabled && cfg.device) this.openSlot(i);
        else slot.status = { state: 'off', message: cfg?.device ? msg('audio.off') : msg('audio.noDevice'), channels: 0, latencyMs: 0 };
      }
      // routage modifiable à chaud
      if (slot.renderer && cfg) slot.renderer.channels = cfg.channels.slice();
      // l'horloge de lecture suit la première interface qui tourne
      if (slot.renderer) {
        slot.renderer.isMaster = !masterTaken && slot.status.state === 'ok';
        if (slot.renderer.isMaster) masterTaken = true;
      }
    }
  }

  private openSlot(i: number): void {
    const s = this.settings!;
    const cfg = s.audio.slots[i];
    const slot = this.slots[i];
    const avail = audioAvailable();
    if (!avail.ok) {
      slot.status = { state: 'error', message: avail.message, channels: 0, latencyMs: 0 };
      return;
    }
    const renderer = new SlotRenderer(cfg.channels.slice(), s.audio.sampleRate, this.ctx.fps, false);
    const out = new SlotOutput(
      this.api,
      cfg.device!,
      s.audio.sampleRate,
      s.audio.bufferSize,
      3,
      (buf, ch, frames, at) => renderer.render(buf, ch, frames, at, this.ctx),
      now,
    );
    try {
      out.start();
      slot.output = out;
      slot.renderer = renderer;
      slot.status = { state: 'ok', message: msg('audio.connected', { n: out.channels }), channels: out.channels, latencyMs: out.latencyMs };
    } catch (e) {
      out.stop();
      slot.status = { state: 'error', message: msgOf(e), channels: 0, latencyMs: 0 };
    }
  }

  private reopenFailed(): void {
    if (!this.settings) return;
    for (const slot of this.slots) slot.output?.checkAlive();
    const lost = this.slots.some((slot, i) => {
      const cfg = this.settings!.audio.slots[i];
      return cfg?.enabled && cfg.device && (!slot.output || slot.output.failed);
    });
    // liste du système relue d'abord : une interface rebranchée y revient
    if (lost) void refreshDevices(this.api).then(() => this.reopenNow());
  }

  private reopenNow(): void {
    if (!this.settings || this.closed) return;
    let changed = false;
    this.slots.forEach((slot, i) => {
      const cfg = this.settings!.audio.slots[i];
      if (!cfg?.enabled || !cfg.device) return;
      if (slot.output && slot.output.failed) {
        // erreur du flux (interface débranchée…) : fermeture puis nouvelle tentative
        slot.output.stop();
        slot.output = null;
        slot.renderer = null;
        slot.status = { state: 'error', message: msg('audio.lost'), channels: 0, latencyMs: 0 };
        changed = true;
      }
      if (!slot.output) {
        this.openSlot(i);
        changed = true;
      }
    });
    if (changed) {
      this.applySlots();
      this.sendStatus(true);
    }
  }

  private async applyArtnet(): Promise<void> {
    const a = this.settings!.timecode.artnet;
    const iface = a.enabled ? findInterface(a.iface, a.target === 'broadcast' ? undefined : a.target) : null;
    const target = a.target === 'broadcast' || !a.target ? iface?.broadcast : a.target;
    const key = JSON.stringify([a.enabled, iface?.address, target, a.port]);
    if (key === this.artnetKey) return;
    this.artnetKey = key;
    const seq = ++this.artnetSeq;
    this.artnet?.stop();
    this.artnet = null;
    if (!a.enabled) {
      this.artnetStatus = { state: 'off', message: msg('off') };
      return;
    }
    if (!iface || !target) {
      this.artnetStatus = { state: 'error', message: a.iface ? msg('net.noAddress', { name: a.iface }) : msg('net.none') };
      return;
    }
    try {
      const sender = new ArtnetSender(iface.address, target, a.port);
      await sender.start();
      // réglages changés pendant l'ouverture : celle-ci est déjà périmée
      if (seq !== this.artnetSeq) return sender.stop();
      this.artnet = sender;
      this.artnetStatus = { state: 'ok', message: raw(`${iface.address} (${iface.name}) → ${target}:${a.port}`) };
    } catch (e) {
      if (seq === this.artnetSeq) this.artnetStatus = { state: 'error', message: msgOf(e) };
    }
  }

  // ---------------------------------------------------------------- boucle : fin de morceau, Art-Net, état

  private tick(): void {
    const t = now();
    const tr = this.transport;
    if (this.tcLtc?.failed) {
      this.tcState = { state: 'error', message: msg('tcin.lost', { detail: this.tcLtc.failed }) };
      this.tcLtc.stop();
      this.tcLtc = null;
      this.tcClock.reset();
    }
    this.followTick(t);
    if (tr.playing && this.track && tr.position(t) >= tr.max) {
      // en suivi, c'est le timecode qui mène : ni boucle ni enchaînement
      if (this.follow) {
        tr.pause(t);
        tr.seek(tr.max, t);
      } else if (this.settings?.playback.loop && tr.max > 0.5) {
        // boucle : reprise au début du média (sans pré-roll), la lecture continue
        tr.seek(0, t);
      } else {
        tr.pause(t);
        tr.seek(tr.max, t);
        this.emit({ t: 'ended', trackId: this.track.id });
      }
      this.sendStatus(true);
    }
    this.artnetTick(t);
    this.oscTick(t);
    if (t - this.lastStatus > 250) this.sendStatus(false);
  }

  private artnetTick(t: number): void {
    const s = this.settings;
    if (!this.artnet || !s || !this.track) return;
    const tr = this.transport;
    const fps = this.track.fps;
    const frame = Math.floor(this.ctx.tcStartFrame + tr.position(t) * realFps(fps) + s.timecode.offsetFrames + 1e-6);
    let key: number;
    if (tr.playing) key = frame;
    else if (s.timecode.whenPaused === 'freeze') key = Math.floor((t / 1000) * realFps(fps)); // répété à la cadence
    else {
      this.lastArtnetKey = Number.NaN;
      return;
    }
    if (key === this.lastArtnetKey) return;
    this.lastArtnetKey = key;
    this.artnet.send(framesToTc(frame, fps), fps, s.timecode.artnet.stream);
  }

  /** Cues franchies depuis le dernier passage (lecture continue seulement : un saut n'envoie rien). */
  private oscTick(t: number): void {
    const tr = this.transport;
    const o = this.settings?.control.oscOut;
    if (!tr.playing || !this.track || !o?.enabled) {
      this.oscPrev = Number.NaN;
      return;
    }
    const pos = tr.position(t);
    const prev = this.oscPrev;
    this.oscPrev = pos;
    // premier passage après le départ, ou saut (en arrière, ou de plus d'une demi-seconde) : rien n'est envoyé
    if (Number.isNaN(prev) || pos < prev || pos - prev > 0.5) {
      // départ pile sur une cue : elle part
      if (Number.isNaN(prev)) for (const c of this.track.oscCues ?? []) if (Math.abs(c.time - pos) < 0.02) this.sendOsc(c.message);
      return;
    }
    for (const c of this.track.oscCues ?? []) if (c.time > prev && c.time <= pos) this.sendOsc(c.message);
  }

  private sendOsc(text: string): void {
    const o = this.settings?.control.oscOut;
    const m = parseOscText(text);
    if (!o || !m) return;
    if (!this.osc) {
      this.osc = dgram.createSocket('udp4');
      this.osc.on('error', (e) => this.emit({ t: 'log', message: `OSC : ${e.message}` }));
      this.osc.bind(0, () => this.osc?.setBroadcast(true));
    }
    try {
      this.osc.send(encodeOsc(m), o.port, o.host || '127.0.0.1');
    } catch (e) {
      this.emit({ t: 'log', message: `OSC : ${(e as Error).message}` });
    }
  }

  status(): EngineStatus {
    const tr = this.transport;
    const ltcSlots = this.slots.filter((sl, i) => sl.status.state === 'ok' && this.settings?.audio.slots[i]?.channels.includes('ltc'));
    return {
      transport: {
        playing: tr.playing,
        // bornée : entre la fin du média et le tick qui arrête la lecture, la droite dépasse de quelques µs
        position: tr.clamp(tr.position()),
        at: now(),
        duration: this.track?.duration ?? 0,
        trackId: this.track?.id ?? null,
        loading: this.loading,
      },
      slots: this.slots.map((s) => (s.output ? { ...s.status, latencyMs: s.output.latencyMs } : s.status)),
      artnet: this.artnet && this.artnet.errors > 0 ? { state: 'error', message: raw(this.artnet.lastError) } : this.artnetStatus,
      ltc: {
        active: ltcSlots.length > 0,
        message: ltcSlots.length ? msg('ltc.outputs', { n: ltcSlots.length }) : msg('ltc.noChannel'),
      },
      audioApi: this.apiLabel,
      audioAvailable: audioAvailable().ok,
      tcIn: this.tcInStatus(now()),
    };
  }

  private sendStatus(force: boolean): void {
    const st = this.status();
    this.lastStatus = st.transport.at;
    // en lecture : toutes les 250 ms (l'interface extrapole la position entre deux) ; à l'arrêt, sur changement
    // ou toutes les 2 s
    // l'heure et la position d'un timecode qui défile changent sans cesse : l'interface les extrapole
    const sig = JSON.stringify({ ...st, transport: { ...st.transport, at: 0 }, tcIn: { ...st.tcIn, at: 0, seconds: st.tcIn.running ? 0 : st.tcIn.seconds } });
    if (!force && !st.transport.playing && sig === this.lastSent && st.transport.at - this.lastSentAt < 2000) return;
    this.lastSent = sig;
    this.lastSentAt = st.transport.at;
    this.emit({ t: 'status', status: st });
  }

  shutdown(): void {
    this.closed = true;
    if (this.ticker) clearInterval(this.ticker);
    if (this.retry) clearInterval(this.retry);
    for (const s of this.slots) s.output?.stop();
    this.artnet?.stop();
    this.tcArtnet?.stop();
    this.tcLtc?.stop();
    this.osc?.close();
  }
}
