// Entrée OSC (UDP) : commandes de transport envoyées par une console, un Stream Deck, Companion, QLab…
// Adresses : celles de CONTROL_ACTIONS (/lioro/play, /lioro/toggle…), plus /lioro/track <n> (numéro du
// morceau, à partir de 1) et /lioro/seek <secondes>. Un argument 0 (bouton relâché) est ignoré.

import dgram from 'node:dgram';
import { msg, raw } from '../shared/i18n/messages';
import { decodeOsc } from '../shared/osc';
import type { ControlCommand, ControlStatus } from '../shared/api';
import { CONTROL_ACTIONS, type Settings } from '../shared/types';

export class OscInput {
  status: ControlStatus = { state: 'off', message: msg('off'), last: null };
  private sock: dgram.Socket | null = null;
  private key = '';

  constructor(
    private onCommand: (c: ControlCommand) => void,
    private onStatus: (s: ControlStatus) => void,
  ) {}

  apply(s: Settings): void {
    const o = s.control.oscIn;
    const key = JSON.stringify([o.enabled, o.port]);
    if (key === this.key) return;
    this.key = key;
    this.stop();
    if (!o.enabled) return this.setStatus({ state: 'off', message: msg('off'), last: null });
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    sock.on('error', (e: NodeJS.ErrnoException) => {
      this.setStatus({ state: 'error', message: e.code === 'EADDRINUSE' ? msg('net.portUsed', { port: o.port }) : raw(e.message), last: null });
      sock.close();
      if (this.sock === sock) this.sock = null;
    });
    sock.on('message', (buf) => {
      for (const m of decodeOsc(buf)) this.handle(m.address, m.args);
    });
    sock.bind(o.port, () => this.setStatus({ state: 'ok', message: msg('net.listening', { port: o.port }), last: null }));
    this.sock = sock;
  }

  private handle(address: string, args: unknown[]): void {
    const a = address.toLowerCase().replace(/\/+$/, '');
    const n = typeof args[0] === 'number' ? args[0] : typeof args[0] === 'string' && args[0].trim() !== '' ? Number(args[0]) : undefined;
    let cmd: ControlCommand | null = null;
    if (a === '/lioro/track' && n !== undefined && isFinite(n)) cmd = { action: 'track', arg: n };
    else if (a === '/lioro/seek' && n !== undefined && isFinite(n)) cmd = { action: 'seek', arg: n };
    else {
      const act = CONTROL_ACTIONS.find((x) => x.osc === a);
      // bouton relâché (argument 0 ou false) : ignoré
      if (act && args[0] !== 0 && args[0] !== false) cmd = { action: act.id };
    }
    this.setStatus({ ...this.status, last: address });
    if (cmd) this.onCommand(cmd);
  }

  private setStatus(s: ControlStatus): void {
    this.status = s;
    this.onStatus(s);
  }

  stop(): void {
    try {
      this.sock?.close();
    } catch {
      /* déjà fermée */
    }
    this.sock = null;
  }
}
