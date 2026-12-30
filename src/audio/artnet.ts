// Art-Net Timecode (OpCode 0x9700), repris d'Arielo.

import dgram from 'node:dgram';
import type { FrameRate } from '../shared/types';
import { fpsCode, fpsFromCode, type Timecode } from '../shared/timecode';


/** Paquet ArtTimeCode. Octet 13 = StreamId (Art-Net 4). */
export function buildArtTimecode(tc: Timecode, fps: FrameRate, streamId: number): Buffer {
  const b = Buffer.alloc(19);
  b.write('Art-Net\0', 0, 'ascii');
  b.writeUInt16LE(0x9700, 8);
  b[10] = 0; // ProtVerHi
  b[11] = 14; // ProtVerLo
  b[12] = 0;
  b[13] = streamId & 0xff;
  b[14] = tc.f;
  b[15] = tc.s;
  b[16] = tc.m;
  b[17] = tc.h;
  b[18] = fpsCode(fps); // type : 0 = Film 24, 1 = EBU 25, 2 = DF 29.97, 3 = SMPTE 30
  return b;
}

export class ArtnetSender {
  private sock: dgram.Socket | null = null;
  errors = 0;
  lastError = '';

  constructor(private bindAddress: string, private target: string, private port: number) {}

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      s.once('error', reject);
      // port 0 : on n'écoute pas, on envoie depuis l'interface choisie (routage par l'adresse source)
      s.bind({ address: this.bindAddress, port: 0 }, () => {
        s.setBroadcast(true);
        s.removeAllListeners('error');
        s.on('error', (e) => {
          this.errors++;
          this.lastError = e.message;
        });
        this.sock = s;
        resolve();
      });
    });
  }

  send(tc: Timecode, fps: FrameRate, streamId: number): void {
    this.sock?.send(buildArtTimecode(tc, fps, streamId), this.port, this.target, (e) => {
      if (e) {
        this.errors++;
        this.lastError = e.message;
      }
    });
  }

  /** Port local d'envoi (pour reconnaître nos propres paquets à la réception). */
  get localPort(): number | null {
    try {
      return this.sock?.address().port ?? null;
    } catch {
      return null;
    }
  }

  stop(): void {
    try {
      this.sock?.close();
    } catch {
      /* déjà fermé */
    }
    this.sock = null;
  }
}

/** Lit un paquet ArtTimeCode ; null si ce n'en est pas un. */
export function parseArtTimecode(b: Buffer): { tc: Timecode; fps: FrameRate; stream: number } | null {
  if (b.length < 19 || b.toString('ascii', 0, 8) !== 'Art-Net\0' || b.readUInt16LE(8) !== 0x9700) return null;
  const tc = { f: b[14], s: b[15], m: b[16], h: b[17] };
  if (tc.f > 29 || tc.s > 59 || tc.m > 59 || tc.h > 23) return null;
  return { tc, fps: fpsFromCode(b[18]), stream: b[13] };
}

/**
 * Réception du timecode Art-Net (toutes les interfaces). Port partagé avec les autres logiciels du poste
 * (une console sur le même ordinateur écoute souvent le même port).
 */
export class ArtnetReceiver {
  private sock: dgram.Socket | null = null;

  constructor(
    private port: number,
    private onTc: (tc: Timecode, fps: FrameRate, stream: number, from: { address: string; port: number }) => void,
  ) {}

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      s.once('error', reject);
      s.on('message', (msg, rinfo) => {
        const p = parseArtTimecode(msg);
        if (p) this.onTc(p.tc, p.fps, p.stream, rinfo);
      });
      s.bind(this.port, () => {
        s.removeAllListeners('error');
        s.on('error', () => {
          /* paquet illisible, interface perdue : l'écoute continue */
        });
        this.sock = s;
        resolve();
      });
    });
  }

  stop(): void {
    try {
      this.sock?.close();
    } catch {
      /* déjà fermé */
    }
    this.sock = null;
  }
}
