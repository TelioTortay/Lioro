// Cache des médias décodés : PCM stéréo float32 entrelacé au taux du moteur (.pcm), waveform par canal (.peaks) et
// durée (.json). La clé dépend du fichier (chemin, taille, date) et du taux d'échantillonnage : un fichier
// modifié ou un changement de taux redemandent un décodage.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { MediaInfo } from '../shared/api';
import { msg, MsgError } from '../shared/i18n/messages';
import { PPS } from '../shared/peaks';

export { PPS };

export class MediaCache {
  constructor(private dir: string) {
    fs.mkdirSync(dir, { recursive: true });
  }

  /** `sampleRate` : taux du PCM en cache, ou 'video' (son d'une vidéo : waveform seulement). */
  key(file: string, sampleRate: number | 'video'): string | null {
    try {
      const st = fs.statSync(file);
      return crypto.createHash('sha1').update(`${path.resolve(file)}|${st.size}|${st.mtimeMs}|${sampleRate}|v4`).digest('hex').slice(0, 24);
    } catch {
      return null;
    }
  }

  private paths(key: string) {
    const base = path.join(this.dir, key);
    return { pcm: `${base}.pcm`, peaks: `${base}.peaks`, meta: `${base}.json` };
  }

  pcmPath(file: string, sampleRate: number): string | null {
    const key = this.key(file, sampleRate);
    if (!key) return null;
    const p = this.paths(key);
    return fs.existsSync(p.pcm) && fs.existsSync(p.meta) ? p.pcm : null;
  }

  info(file: string, sampleRate: number): MediaInfo {
    const key = this.key(file, sampleRate);
    if (!key) return { exists: false, cached: false, duration: 0, peaks: null, pps: PPS };
    const p = this.paths(key);
    try {
      const meta = JSON.parse(fs.readFileSync(p.meta, 'utf8')) as { duration: number };
      if (!fs.existsSync(p.pcm)) throw new Error('pcm');
      const raw = fs.readFileSync(p.peaks);
      const peaks = new Int8Array(raw.buffer, raw.byteOffset, raw.byteLength);
      // dernière utilisation (pour le nettoyage du cache)
      const t = new Date();
      fs.utimes(p.meta, t, t, () => undefined);
      return { exists: true, cached: true, duration: meta.duration, peaks, pps: PPS };
    } catch {
      return { exists: true, cached: false, duration: 0, peaks: null, pps: PPS };
    }
  }

  store(file: string, sampleRate: number, pcm: Float32Array, peaks: Int8Array, duration: number): void {
    const key = this.key(file, sampleRate);
    if (!key) throw new MsgError(msg('media.missing'));
    const p = this.paths(key);
    const tmp = `${p.pcm}.tmp`;
    fs.writeFileSync(tmp, Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength));
    fs.renameSync(tmp, p.pcm);
    fs.writeFileSync(p.peaks, Buffer.from(peaks.buffer, peaks.byteOffset, peaks.byteLength));
    fs.writeFileSync(p.meta, JSON.stringify({ file, duration, sampleRate }));
    this.prune(4e9);
  }

  /** Waveform du son d'une vidéo, si elle est en cache. */
  videoPeaks(file: string): { peaks: Int8Array; duration: number; pps: number } | null {
    const key = this.key(file, 'video');
    if (!key) return null;
    const p = this.paths(key);
    try {
      const meta = JSON.parse(fs.readFileSync(p.meta, 'utf8')) as { duration: number };
      const raw = fs.readFileSync(p.peaks);
      const t = new Date();
      fs.utimes(p.meta, t, t, () => undefined);
      return { peaks: new Int8Array(raw.buffer, raw.byteOffset, raw.byteLength), duration: meta.duration, pps: PPS };
    } catch {
      return null;
    }
  }

  storeVideoPeaks(file: string, peaks: Int8Array, duration: number): void {
    const key = this.key(file, 'video');
    if (!key) throw new MsgError(msg('media.missing'));
    const p = this.paths(key);
    fs.writeFileSync(p.peaks, Buffer.from(peaks.buffer, peaks.byteOffset, peaks.byteLength));
    fs.writeFileSync(p.meta, JSON.stringify({ file, duration, video: true }));
  }

  /** Garde le cache sous `maxBytes` en retirant les médias les moins récemment utilisés. */
  prune(maxBytes: number): void {
    try {
      const metas = fs
        .readdirSync(this.dir)
        .filter((f) => f.endsWith('.json'))
        .map((f) => {
          const key = f.slice(0, -5);
          const p = this.paths(key);
          const size = (fs.existsSync(p.pcm) ? fs.statSync(p.pcm).size : 0) + (fs.existsSync(p.peaks) ? fs.statSync(p.peaks).size : 0);
          return { p, size, used: fs.statSync(p.meta).mtimeMs };
        })
        .sort((a, b) => b.used - a.used);
      let total = 0;
      for (const m of metas) {
        total += m.size;
        if (total > maxBytes) for (const f of [m.p.pcm, m.p.peaks, m.p.meta]) fs.rmSync(f, { force: true });
      }
    } catch {
      /* nettoyage au mieux */
    }
  }
}
