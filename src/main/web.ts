// Page web en lecture seule : sert l'interface « remote » (téléphones, autres postes) sur l'interface réseau
// choisie, et pousse le show et la position de lecture par Server-Sent Events (/api/events). Aucune route ne
// modifie quoi que ce soit, et les chemins des fichiers ne sont jamais envoyés.

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { WebStatus } from '../shared/api';
import { msg, raw } from '../shared/i18n/messages';
import type { RemoteEvent, RemoteShow } from '../shared/remote';
import { effectiveAudio, type Settings, type Show, type TransportState } from '../shared/types';
import { findInterface, listInterfaces } from '../audio/netifaces';
import { now } from '../audio/transport';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};
const FILES = ['remote.html', 'remote.js', 'remote.css', 'icon.svg', 'icon.png', 'fonts/archivo-latin.woff2', 'fonts/archivo-latin-ext.woff2'];

export class WebServer {
  private server: http.Server | null = null;
  private clients = new Set<http.ServerResponse>();
  private key = '';
  private show: RemoteShow | null = null;
  private transport: TransportState | null = null;
  private lastStatusSent = 0;
  status: WebStatus = { state: 'off', message: msg('off'), urls: [], clients: 0 };

  constructor(
    private root: string,
    private version: string,
    /** Crêtes de la waveform d'un morceau (cache des médias). */
    private peaksOf: (trackId: string) => { data: Int8Array; pps: number } | null,
    private onStatus: (s: WebStatus) => void,
  ) {
    // battement : garde les connexions ouvertes à travers les proxys et détecte les clients partis
    setInterval(() => this.write(': ping\n\n'), 15000).unref();
  }

  async apply(s: Settings): Promise<void> {
    const w = s.web;
    const iface = w.enabled && w.iface ? findInterface(w.iface) : null;
    const key = JSON.stringify([w.enabled, w.iface, iface?.address, w.port]);
    if (key === this.key) return;
    this.key = key;
    await this.stop();
    if (!w.enabled) return this.setStatus({ state: 'off', message: msg('off'), urls: [], clients: 0 });
    if (w.iface && !iface) return this.setStatus({ state: 'error', message: msg('net.noAddress', { name: w.iface }), urls: [], clients: 0 });
    const host = iface ? iface.address : '0.0.0.0';
    const srv = http.createServer((req, res) => this.handle(req, res));
    const err = await new Promise<NodeJS.ErrnoException | null>((resolve) => {
      srv.once('error', resolve);
      srv.listen(w.port, host, () => {
        srv.off('error', resolve);
        resolve(null);
      });
    });
    if (err) {
      srv.close();
      return this.setStatus({ state: 'error', message: err.code === 'EADDRINUSE' ? msg('net.portUsed', { port: w.port }) : raw(err.message), urls: [], clients: 0 });
    }
    srv.on('error', (e) => console.error(`[web] ${e.message}`));
    this.server = srv;
    const urls = (iface ? [iface] : listInterfaces()).map((i) => `http://${i.address}:${w.port}/`);
    this.setStatus({ state: 'ok', message: iface ? raw(`${iface.name} (${iface.address})`) : msg('net.all'), urls, clients: 0 });
  }

  private setStatus(s: WebStatus): void {
    this.status = s;
    this.onStatus(s);
  }

  async stop(): Promise<void> {
    for (const c of this.clients) c.end();
    this.clients.clear();
    const srv = this.server;
    this.server = null;
    if (srv) await new Promise((r) => srv.close(() => r(null)));
  }

  /** Show courant (à chaque enregistrement) : envoyé aux pages ouvertes. */
  setShow(show: Show, settings: Settings): void {
    this.show = {
      name: show.name,
      cueTypes: show.cueTypes,
      countdown: settings.cues.countdown,
      version: this.version,
      tracks: show.tracks.map((t) => {
        const a = effectiveAudio(t);
        return { id: t.id, name: t.name, duration: t.duration, tcStart: t.tcStart, fps: t.fps, preRoll: t.preRoll, cues: t.cues, wave: a === 'stereo' ? 'mix' : a };
      }),
    };
    this.send({ t: 'show', show: this.show });
  }

  /** Position de lecture : relayée à chaque état du moteur (toutes les 250 ms en lecture). */
  setTransport(tr: TransportState): void {
    this.transport = tr;
    const t = now();
    if (!this.clients.size || (t - this.lastStatusSent < 200 && tr.playing)) return;
    this.lastStatusSent = t;
    this.send({ t: 'status', transport: tr, serverTime: t });
  }

  private send(ev: RemoteEvent): void {
    this.write(`data: ${JSON.stringify(ev)}\n\n`);
  }

  private write(chunk: string): void {
    for (const c of this.clients) c.write(chunk);
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
      return;
    }
    const url = new URL(req.url ?? '/', 'http://x');
    const p = url.pathname;
    if (p === '/api/events') return this.events(req, res);
    if (p === '/api/peaks') {
      const r = this.peaksOf(url.searchParams.get('track') ?? '');
      if (!r) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'X-PPS': String(r.pps), 'Cache-Control': 'no-store' });
      res.end(Buffer.from(r.data.buffer, r.data.byteOffset, r.data.byteLength));
      return;
    }
    const name = p === '/' ? 'remote.html' : p.slice(1);
    if (!FILES.includes(name)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
      return;
    }
    fs.readFile(path.join(this.root, name), (err, data) => {
      if (err) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(name)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(data);
    });
  }

  private events(req: http.IncomingMessage, res: http.ServerResponse): void {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write('retry: 1500\n\n');
    this.clients.add(res);
    if (this.show) res.write(`data: ${JSON.stringify({ t: 'show', show: this.show } satisfies RemoteEvent)}\n\n`);
    if (this.transport) res.write(`data: ${JSON.stringify({ t: 'status', transport: this.transport, serverTime: now() } satisfies RemoteEvent)}\n\n`);
    this.setStatus({ ...this.status, clients: this.clients.size });
    req.on('close', () => {
      this.clients.delete(res);
      this.setStatus({ ...this.status, clients: this.clients.size });
    });
  }
}
