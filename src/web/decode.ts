// Décodage d'un média par le navigateur (mp3, wav, aiff, flac, m4a, ogg…), au taux d'échantillonnage du
// moteur, puis envoi au processus principal : PCM stéréo entrelacé + waveform (cache par tranche de 5 ms).
// Aussi : son d'une vidéo liée (waveform seulement), pour la superposer à celle du morceau et caler la vidéo.

import { msg, MsgError } from '../shared/i18n/messages';
import { computePeaks } from '../shared/peaks';
import { api } from './store';

export async function decodeMedia(path: string, sampleRate: number): Promise<void> {
  const bytes = await api.readMedia(path);
  // le contexte hors ligne fixe le taux de sortie : decodeAudioData rééchantillonne
  const ctx = new OfflineAudioContext(2, 1, sampleRate);
  const buf = await ctx.decodeAudioData(bytes);
  const n = buf.length;
  const l = buf.getChannelData(0);
  const r = buf.numberOfChannels > 1 ? buf.getChannelData(1) : l;
  const pcm = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    pcm[2 * i] = l[i];
    pcm[2 * i + 1] = r[i];
  }
  await api.storeDecoded(path, pcm, computePeaks(l, r, sampleRate), n / sampleRate);
}

/** Taux de décodage du son des vidéos : la waveform et le calage n'ont pas besoin de plus. */
const VIDEO_RATE = 24000;

/** Waveform du son d'une vidéo (mise en cache par le processus principal). */
export async function decodeVideoAudio(path: string): Promise<{ peaks: Int8Array; duration: number }> {
  const bytes = await api.readMedia(path);
  const ctx = new OfflineAudioContext(2, 1, VIDEO_RATE);
  let buf: AudioBuffer;
  try {
    buf = await ctx.decodeAudioData(bytes);
  } catch {
    throw new MsgError(msg('video.noSound'));
  }
  const l = buf.getChannelData(0);
  const r = buf.numberOfChannels > 1 ? buf.getChannelData(1) : l;
  const peaks = computePeaks(l, r, VIDEO_RATE);
  const duration = buf.length / VIDEO_RATE;
  await api.storeVideoPeaks(path, peaks, duration);
  return { peaks, duration };
}
