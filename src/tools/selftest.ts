// Autotests du moteur (sans interface audio) : node dist/tools/selftest.js

import dgram from 'node:dgram';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { collectShow, cuesCsv, cuesHtml, resolveMoved, showArg } from '../main/files';
import { alsaChannelMap, alsaNames, parseAlsa, parsePwDump, pwStreamProps, StreamWatch } from '../audio/linux';
import { importCuesCsv, matchAudioFiles } from '../shared/cuecsv';
import { buildArtTimecode, ArtnetReceiver, ArtnetSender, parseArtTimecode } from '../audio/artnet';
import { analyzeLtc, decodeLtc, LtcRenderer, LtcStreamDecoder, ltcFrameBits } from '../audio/ltc';
import { followStep, MtcReader, TcClock } from '../shared/tcin';
import { clickSample, SlotRenderer, type RenderContext } from '../audio/render';
import { mtcFullFrame, mtcQuarterFrame, planMtc } from '../shared/mtc';
import { barBeat, beatsBetween, detectTempo, snapToBeat } from '../shared/tempo';
import { Transport } from '../audio/transport';
import { sanitizeShow, mergeSettings, newShow, newTrack } from '../shared/defaults';
import { formatTc, formatTcAt, framesToTc, parseTc, realFps, tcToFrames, tcToSeconds } from '../shared/timecode';
import { decodeOsc, encodeOsc, fillOscText, parseOscText } from '../shared/osc';
import { VideoSync, type VideoLike } from '../shared/videosync';
import { alignPeaks } from '../shared/align';
import { computePeaks, PEAK_STRIDE, PPS, slicePeaks } from '../shared/peaks';
import { accelText, matchAccel, nativeEditing } from '../shared/accel';
import { scrubPosition, SCRUB_TIMEOUT_MS } from '../shared/scrub';
import { cueLanes, cueSegments, formatIn, laneHeight, pickCue, runningSegments, upcoming } from '../shared/lanes';
import { detectLang, DICTS, type Dict, type Lang, setLang, T } from '../shared/i18n';
import { msg, MsgError, msgOf, tr } from '../shared/i18n/messages';
import { CommonClock } from '../shared/clock';
import { effectiveAudio, runningFades, visibleCues, type Cue, type FrameRate } from '../shared/types';

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}

// ---------------------------------------------------------------- timecode

for (const fps of [24, 25, 29.97, 30] as FrameRate[]) {
  let ok = true;
  for (let f = 0; f < 200000 && ok; f += 37) ok = tcToFrames(framesToTc(f, fps), fps) === f;
  check(`aller-retour images <-> TC à ${fps} i/s`, ok);
}
check('29.97 DF : 00:00:59;29 + 1 = 00:01:00;02', formatTc(framesToTc(tcToFrames({ h: 0, m: 0, s: 59, f: 29 }, 29.97) + 1, 29.97), 29.97) === '00:01:00;02');
check('29.97 DF : 00:10:00;00 existe', formatTc(framesToTc(tcToFrames({ h: 0, m: 10, s: 0, f: 0 }, 29.97), 29.97), 29.97) === '00:10:00;00');
check('TC à 2,5 s depuis 01:00:00:00 (25)', formatTcAt(2.5, '01:00:00:00', 25) === '01:00:02:12');
check('pré-roll : -2 s depuis 01:00:00:00', formatTcAt(-2, '01:00:00:00', 25) === '00:59:58:00');
check('pré-roll sous minuit', formatTcAt(-1, '00:00:00:00', 25) === '23:59:59:00');
check('saisie TC -> secondes', Math.abs((tcToSeconds('01:00:10:00', '01:00:00:00', 25) ?? 0) - 10) < 1e-9);
check('saisie TC invalide', parseTc('01:00:00:25', 25) === null && parseTc('1:2:3:4', 30) !== null);

// ---------------------------------------------------------------- LTC

{
  const bits = ltcFrameBits({ h: 1, m: 2, s: 3, f: 4 }, 25);
  let ones = 0;
  for (const b of bits) ones += b;
  check('LTC : nombre pair de 1 (polarité)', ones % 2 === 0);
  check('LTC : mot de synchro', bits.slice(64).join('') === '0011111111111101');
}

function renderSeconds(opts: { fps: FrameRate; seconds: number; start: number; sr?: number; frozen?: boolean; buffer?: number; whenPaused?: 'stop' | 'freeze' }) {
  const sr = opts.sr ?? 48000;
  const tr = new Transport();
  tr.min = -10;
  tr.max = 1000;
  const t0 = 1_000_000;
  tr.seek(opts.start, t0);
  if (!opts.frozen) tr.play(t0);
  const pcm = new Float32Array(sr * 2 * 20);
  for (let i = 0; i < sr * 20; i++) {
    pcm[2 * i] = Math.sin((2 * Math.PI * 440 * i) / sr) * 0.5;
    pcm[2 * i + 1] = -pcm[2 * i];
  }
  const ctx: RenderContext = {
    transport: tr,
    pcm,
    sampleRate: sr,
    tcStartFrame: tcToFrames({ h: 1, m: 0, s: 0, f: 0 }, opts.fps),
    fps: opts.fps,
    offsetFrames: 0,
    outGain: 1,
    audio: 'stereo',
    ltcAmp: 0.5,
    whenPaused: opts.whenPaused ?? 'stop',
    hasTrack: true,
    tempo: null,
    clickAmp: 0,
  };
  const r = new SlotRenderer(['left', 'right', 'ltc', 'none'], sr, opts.fps, true);
  const block = opts.buffer ?? 512;
  const total = Math.floor(opts.seconds * sr);
  const out = new Float32Array(total * 4);
  for (let off = 0; off < total; off += block) {
    const n = Math.min(block, total - off);
    const buf = new Float32Array(n * 4);
    // horloge idéale : le buffer sort exactement à son heure
    r.render(buf, 4, n, t0 + (off / sr) * 1000, ctx);
    out.set(buf, off * 4);
  }
  const ch = (c: number) => {
    const a = new Float32Array(total);
    for (let i = 0; i < total; i++) a[i] = out[i * 4 + c];
    return a;
  };
  return { sr, left: ch(0), right: ch(1), ltc: ch(2), none: ch(3), tr };
}

for (const fps of [24, 25, 29.97, 30] as FrameRate[]) {
  const { sr, ltc } = renderSeconds({ fps, seconds: 3, start: 1 });
  const frames = decodeLtc(ltc, sr, fps);
  // chaque trame décodée : son timecode doit correspondre à l'instant où elle commence (alignement)
  let maxErr = 0;
  let seq = true;
  for (let k = 0; k < frames.length; k++) {
    const expect = tcToFrames({ h: 1, m: 0, s: 0, f: 0 }, fps) + (1 + frames[k].start / sr) * realFps(fps);
    maxErr = Math.max(maxErr, Math.abs(tcToFrames(frames[k].tc, fps) - expect));
    if (k && tcToFrames(frames[k].tc, fps) !== tcToFrames(frames[k - 1].tc, fps) + 1) seq = false;
  }
  check(`LTC ${fps} i/s : ${frames.length} trames décodées, suite continue`, frames.length >= Math.floor(3 * realFps(fps)) - 2 && seq);
  check(`LTC ${fps} i/s : trame alignée sur son image (écart ${(maxErr * 1000 / realFps(fps)).toFixed(2)} ms)`, maxErr < 0.05);
}

{
  const { sr, ltc } = renderSeconds({ fps: 25, seconds: 1, start: 4, frozen: true, whenPaused: 'freeze' });
  const frames = decodeLtc(ltc, sr, 25);
  check('LTC figé : la même trame répétée', frames.length >= 20 && frames.every((f) => formatTc(f.tc) === '01:00:04:00'), `${frames.length} trames`);
}
{
  const { ltc } = renderSeconds({ fps: 25, seconds: 0.5, start: 4, frozen: true, whenPaused: 'stop' });
  check('LTC arrêté en pause : silence', ltc.every((v) => Math.abs(v) < 1e-3));
}

// ---------------------------------------------------------------- audio du morceau

{
  const { sr, left, right, none } = renderSeconds({ fps: 25, seconds: 1, start: 2 });
  // au-delà du fondu d'entrée, l'échantillon i correspond à l'échantillon 2 s + i du morceau
  let maxErr = 0;
  for (let i = sr * 0.01; i < sr; i++) {
    const expect = Math.sin((2 * Math.PI * 440 * (2 * sr + i)) / sr) * 0.5;
    maxErr = Math.max(maxErr, Math.abs(left[i] - expect), Math.abs(right[i] + expect));
  }
  check('audio : gauche / droite à la bonne position', maxErr < 1e-4, `écart max ${maxErr.toExponential(1)}`);
  check('audio : canal « aucun » silencieux', none.every((v) => v === 0));
  check('audio : fondu d\'entrée sans clic', Math.abs(left[0]) < 0.01);
}
{
  const { sr, left } = renderSeconds({ fps: 25, seconds: 1, start: -0.5 });
  check('pré-roll : audio muet avant 0, puis le morceau', left.slice(0, sr * 0.49).every((v) => v === 0) && left.slice(sr * 0.6).some((v) => Math.abs(v) > 0.4));
}

// horloge de la carte un peu plus lente que l'horloge système : l'interface maître reste continue, le
// transport la suit
{
  const sr = 48000;
  const tr = new Transport();
  tr.max = 1000;
  const t0 = 5_000_000;
  tr.seek(0, t0);
  tr.play(t0);
  const pcm = new Float32Array(sr * 2 * 30);
  const ctx: RenderContext = { transport: tr, pcm, sampleRate: sr, tcStartFrame: 0, fps: 25, offsetFrames: 0, outGain: 1, audio: 'stereo', ltcAmp: 0.5, whenPaused: 'stop', hasTrack: true, tempo: null, clickAmp: 0 };
  const r = new SlotRenderer(['left'], sr, 25, true);
  const drift = 1.0002; // 200 ppm
  let jumps = 0;
  let last: number | null = null;
  for (let k = 0; k < 2000; k++) {
    const at = t0 + ((k * 512) / sr) * 1000 * drift + (Math.random() - 0.5) * 3; // gigue de 3 ms
    r.render(new Float32Array(512), 1, 512, at, ctx);
    const p = r.position!;
    if (last !== null && Math.abs(p - last - 512 / sr) > 1e-9) jumps++;
    last = p;
  }
  const at = t0 + ((2000 * 512) / sr) * 1000 * drift;
  check('dérive 200 ppm + gigue : lecture continue (aucun saut)', jumps === 0, `${jumps} sauts`);
  check('dérive : le transport suit la carte', Math.abs(tr.position(at) - (2000 * 512) / sr) < 0.01, `écart ${((tr.position(at) - (2000 * 512) / sr) * 1000).toFixed(2)} ms`);
}

// rappels en retard (processus occupé 100 ms) : l'interface maître ne saute pas dans le son
{
  const sr = 48000;
  const t0 = 1_000_000;
  const tr = new Transport();
  tr.min = -5;
  tr.max = 60;
  tr.seek(0, t0);
  tr.play(t0);
  const pcm = new Float32Array(sr * 2 * 30);
  const ctx: RenderContext = { transport: tr, pcm, sampleRate: sr, tcStartFrame: 0, fps: 25, offsetFrames: 0, outGain: 1, audio: 'stereo', ltcAmp: 0.5, whenPaused: 'stop', hasTrack: true, tempo: null, clickAmp: 0 };
  const r = new SlotRenderer(['left'], sr, 25, true);
  let jumps = 0;
  let last: number | null = null;
  const blk = (512 / sr) * 1000;
  for (let k = 0; k < 600; k++) {
    // au bloc 200, la boucle est bloquée 100 ms : les rappels suivants arrivent groupés, en retard
    let at = t0 + k * blk;
    if (k >= 200 && k < 210) at = t0 + 200 * blk + 100 + (k - 200) * 0.2;
    r.render(new Float32Array(512), 1, 512, at, ctx);
    const p = r.position!;
    if (last !== null && Math.abs(p - last - 512 / sr) > 1e-9) jumps++;
    last = p;
  }
  check('rappels en retard de 100 ms : lecture continue sur l\'interface maître', jumps === 0, `${jumps} sauts`);
}

// ---------------------------------------------------------------- LTC enregistré dans un média

{
  const sr = 48000;
  const cases: { fps: FrameRate; start: string; shift: number }[] = [
    { fps: 25, start: '10:00:00:00', shift: 0.3 },
    { fps: 24, start: '01:59:58:12', shift: 0 },
    { fps: 30, start: '03:00:00:00', shift: 0.7 },
    { fps: 29.97, start: '00:09:59;20', shift: 0.1 },
  ];
  for (const c of cases) {
    const n = sr * 8;
    const pcm = new Float32Array(n * 2);
    // gauche : musique (sinus + bruit) ; droite : LTC décalé de `shift` image, atténué, bruité, inversé
    const ltc = new Float32Array(n);
    const F = tcToFrames(parseTc(c.start, c.fps)!, c.fps);
    new LtcRenderer(sr, c.fps).render(ltc, 0, 1, n, F - c.shift, false, 0.3);
    let seed = 1;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2;
    let lp = 0;
    for (let i = 0; i < n; i++) {
      pcm[2 * i] = Math.sin((2 * Math.PI * 220 * i) / sr) * 0.4 + rnd() * 0.2;
      lp += (-ltc[i] - lp) * 0.5; // filtrage (fronts adoucis)
      pcm[2 * i + 1] = lp + rnd() * 0.02;
    }
    const r = analyzeLtc(pcm, sr, 2, 1);
    // image au début du média : F si le décalage est sous la demi-image, sinon F - 1
    const want = c.shift < 0.5 ? F : F - 1;
    const wantPhase = c.shift < 0.5 ? -c.shift : 1 - c.shift;
    check(
      `LTC enregistré ${c.fps} i/s : cadence, TC de départ et écart lus`,
      r.ok && r.fps === c.fps && r.startFrame === want && Math.abs((r.phase ?? 9) - wantPhase) < 0.05 && r.breaks === 0,
      r.ok ? `${formatTc(framesToTc(r.startFrame!, r.fps!), r.fps)} à ${r.fps}, écart ${r.phase!.toFixed(3)}, ${r.frames} trames` : tr(r.message),
    );
    if (c.fps === 25) {
      const music = analyzeLtc(pcm, sr, 2, 0);
      check('LTC enregistré : rien sur un canal de musique', !music.ok, tr(music.message));
    }
  }
}

// ---------------------------------------------------------------- canaux joués

{
  check('canaux : le canal du LTC n\'est pas joué', effectiveAudio({ audio: 'stereo', ltcChannel: 'right' }) === 'left' && effectiveAudio({ audio: 'right', ltcChannel: 'none' }) === 'right');
  const sr = 48000;
  const tr = new Transport();
  tr.max = 10;
  tr.seek(1, 1000);
  tr.play(1000);
  const pcm = new Float32Array(sr * 2 * 10);
  for (let i = 0; i < sr * 10; i++) {
    pcm[2 * i] = 0.25;
    pcm[2 * i + 1] = -0.5;
  }
  const ctx: RenderContext = { transport: tr, pcm, sampleRate: sr, tcStartFrame: 0, fps: 25, offsetFrames: 0, outGain: 1, audio: 'right', ltcAmp: 0, whenPaused: 'stop', hasTrack: true, tempo: null, clickAmp: 0 };
  const r = new SlotRenderer(['left', 'right'], sr, 25, true);
  const out = new Float32Array(2 * 4096);
  for (let k = 0; k < 4; k++) r.render(out.subarray(k * 2048, (k + 1) * 2048), 2, 1024, 1000 + (k * 1024 * 1000) / sr, ctx);
  const tail = out.subarray(2 * 3000);
  check('canaux : « droite seule » envoyée à gauche et à droite', tail.every((v) => Math.abs(v + 0.5) < 1e-6));
  // piste de clic : 2 s à 120 BPM depuis la position 1 s (temps à 0,25 s + k × 0,5 s) : 4 clics, canal 2 seul
  const ck: RenderContext = { ...ctx, tempo: { bpm: 120, offset: 0.25, beats: 4 }, clickAmp: 0.5 };
  const cr = new SlotRenderer(['left', 'click'], sr, 25, true);
  const t2 = new Transport();
  t2.max = 10;
  t2.seek(1, 5000);
  t2.play(5000);
  ck.transport = t2;
  const co = new Float32Array(2 * sr * 2);
  for (let k = 0; k < (sr * 2) / 1024; k++) cr.render(co.subarray(k * 2048, (k + 1) * 2048), 2, 1024, 5000 + (k * 1024 * 1000) / sr, ck);
  const bursts: number[] = [];
  for (let i = 0; i < sr * 2; i++) if (Math.abs(co[2 * i + 1]) > 0.05 && (!bursts.length || i - bursts[bursts.length - 1] > sr * 0.1)) bursts.push(i);
  check('clic : rendu sur son canal, calé sur les temps', bursts.length === 4 && Math.abs(bursts[0] / sr - 0.25) < 0.003 && Math.abs((bursts[1] - bursts[0]) / sr - 0.5) < 0.002);
}

// ---------------------------------------------------------------- Art-Net

{
  const p = buildArtTimecode({ h: 1, m: 2, s: 3, f: 4 }, 25, 7);
  check('Art-Net : paquet ArtTimeCode', p.toString('ascii', 0, 7) === 'Art-Net' && p.readUInt16LE(8) === 0x9700 && p[13] === 7 && p[14] === 4 && p[17] === 1 && p[18] === 1);
}

async function artnetLoopback(): Promise<void> {
  const rx = dgram.createSocket('udp4');
  await new Promise<void>((res) => rx.bind(0, '127.0.0.1', () => res()));
  const port = (rx.address() as { port: number }).port;
  const got = new Promise<Buffer>((res) => rx.once('message', (m) => res(m)));
  const tx = new ArtnetSender('127.0.0.1', '127.0.0.1', port);
  await tx.start();
  tx.send({ h: 10, m: 20, s: 30, f: 12 }, 30, 0);
  const m = await Promise.race([got, new Promise<null>((r) => setTimeout(() => r(null), 1000))]);
  check('Art-Net : envoi UDP reçu', !!m && m[17] === 10 && m[16] === 20 && m[15] === 30 && m[14] === 12 && m[18] === 3);
  tx.stop();
  rx.close();
}

// ---------------------------------------------------------------- timecode entrant

// LTC en continu : blocs de 512, signal filtré, bruité, inversé ; cadence reconnue, trames consécutives et datées
for (const c of [
  { fps: 25 as FrameRate, start: '03:00:00:00' },
  { fps: 24 as FrameRate, start: '01:59:59:20' },
  { fps: 30 as FrameRate, start: '10:00:00:00' },
  { fps: 29.97 as FrameRate, start: '00:09:59;20' },
]) {
  const sr = 48000;
  const n = sr * 3;
  const sig = new Float32Array(n);
  const F = tcToFrames(parseTc(c.start, c.fps)!, c.fps);
  new LtcRenderer(sr, c.fps).render(sig, 0, 1, n, F, false, 0.25);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2;
  let lp = 0;
  for (let i = 0; i < n; i++) {
    lp += (-sig[i] - lp) * 0.5;
    sig[i] = lp + rnd() * 0.01;
  }
  const dec = new LtcStreamDecoder(sr);
  const frames: { f: number; start: number; fps: FrameRate }[] = [];
  for (let off = 0; off < n; off += 512) {
    for (const fr of dec.push(sig.subarray(off, Math.min(n, off + 512)))) frames.push({ f: tcToFrames(fr.tc, fr.fps), start: fr.start, fps: fr.fps });
  }
  const rf = realFps(c.fps);
  const tail = frames.slice(5);
  const seq = tail.every((x, k) => k === 0 || x.f === tail[k - 1].f + 1);
  // chaque trame commence à l'échantillon de son image (± 2 échantillons)
  const align = Math.max(...tail.map((x) => Math.abs(x.start - ((x.f - F) / rf) * sr)));
  check(
    `LTC entrant ${c.fps} i/s : trames consécutives, cadence, alignement`,
    tail.length > rf * 2.5 && seq && tail.every((x) => x.fps === c.fps) && align < 3,
    `${tail.length} trames, écart ${align.toFixed(1)} éch.`,
  );
}

// MTC : quarter frames de Lioro relus (image et heure du premier morceau), full frame à l'arrêt
{
  const fps: FrameRate = 25;
  const F = tcToFrames(parseTc('02:00:10:04', fps)!, fps);
  const r = new MtcReader();
  const got: { frames: number; at: number; running: boolean }[] = [];
  // départ au milieu d'un bloc : ignoré jusqu'au début du suivant
  for (let q = 3; q < 8 * 6; q++) {
    const frame = F + 2 * Math.floor(q / 8);
    const x = r.feed(mtcQuarterFrame(frame, q % 8, fps), 1000 + q * 10);
    if (x) got.push(x);
  }
  check('MTC entrant : blocs relus, heure du premier morceau', got.length === 5 && got.every((x, k) => x.frames === F + 2 * (k + 1) && x.at === 1000 + (k + 1) * 80 && x.running));
  const ff = r.feed(mtcFullFrame(F, 29.97), 5000);
  check('MTC entrant : full frame (arrêt)', !!ff && ff.frames === F && ff.running === false);
}

// horloge du timecode reçu : trames en retard aléatoire (0 à 8 ms), arrêt, image figée
{
  const clk = new TcClock();
  const fps: FrameRate = 25;
  let seed = 3;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const F = 10000;
  let worst = 0;
  for (let k = 0; k < 200; k++) {
    const truth = 50_000 + k * 40; // début de l'image F + k
    clk.update(F + k, fps, truth + rnd() * 8);
    const probe = truth + 20;
    const snap = clk.snapshot(probe)!;
    if (k > 20) worst = Math.max(worst, Math.abs(snap.seconds - ((F + k) / 25 + 0.02)));
  }
  check('TC reçu : position lissée (retards réseau)', worst < 0.004, `écart max ${(worst * 1000).toFixed(1)} ms`);
  const last = 50_000 + 199 * 40;
  check('TC reçu : arrêt détecté', clk.snapshot(last + 100)!.running && !clk.snapshot(last + 400)!.running);
  clk.update(F + 300, fps, last + 1000);
  clk.update(F + 300, fps, last + 1040);
  check('TC reçu : image figée = arrêté', !clk.snapshot(last + 1050)!.running && Math.abs(clk.snapshot(last + 1050)!.seconds - (F + 300) / 25) < 1e-9);
}

// suivi : lancement, recalage, arrêt, hors du morceau, sans timecode
{
  const base = { trackStart: 3 * 3600, min: -2, max: 180, tol: 0.06 };
  const tc = (sec: number, running = true) => ({ seconds: 3 * 3600 + sec, fps: 25 as FrameRate, running });
  const a1 = followStep({ ...base, tc: tc(12.5), playing: false, position: 0 });
  const a2 = followStep({ ...base, tc: tc(12.5), playing: true, position: 12.53 });
  const a3 = followStep({ ...base, tc: tc(12.5), playing: true, position: 12.7 });
  const a4 = followStep({ ...base, tc: tc(12.5, false), playing: true, position: 12.7 });
  const a5 = followStep({ ...base, tc: tc(400), playing: true, position: 179 });
  const a6 = followStep({ ...base, tc: tc(-3600), playing: false, position: 30 });
  const a7 = followStep({ ...base, tc: null, playing: false, position: 30 });
  check(
    'Follow TC : décisions',
    a1.act === 'play' && a1.pos === 12.5 && a2.act === 'none' && a3.act === 'seek' && a4.act === 'pause' && a4.pos === 12.5 && a5.act === 'pause' && a5.pos === 180 && a6.act === 'seek' && a6.pos === -2 && a7.act === 'none',
  );
}

async function artnetReceive(): Promise<void> {
  check('Art-Net : paquet relu', JSON.stringify(parseArtTimecode(buildArtTimecode({ h: 3, m: 1, s: 2, f: 24 }, 29.97, 5))) === JSON.stringify({ tc: { f: 24, s: 2, m: 1, h: 3 }, fps: 29.97, stream: 5 }));
  const port = 30000 + Math.floor(Math.random() * 20000);
  const got = new Promise<string>((res) => {
    const rx = new ArtnetReceiver(port, (tc, fps) => {
      rx.stop();
      res(`${tc.h}:${tc.m}:${tc.s}:${tc.f}@${fps}`);
    });
    void rx.start().then(async () => {
      const tx = new ArtnetSender('127.0.0.1', '127.0.0.1', port);
      await tx.start();
      tx.send({ h: 4, m: 5, s: 6, f: 7 }, 24, 0);
      setTimeout(() => tx.stop(), 200);
    });
  });
  const r = await Promise.race([got, new Promise<string>((r) => setTimeout(() => r('rien'), 1500))]);
  check('Art-Net : réception du timecode', r === '4:5:6:7@24', r);
}

// ---------------------------------------------------------------- fichiers

{
  const show = sanitizeShow({ name: 'Test', tracks: [{ id: 'a', name: 'A', fps: 33, cues: [{ time: 1, type: 'x' }, { nope: 1 }] }] });
  check('show : lecture tolérante', show.tracks[0].fps === 25 && show.tracks[0].cues.length === 1 && show.currentTrackId === 'a');
  const t = show.tracks[0];
  check('show 0.1 : canaux, LTC et vidéo par défaut', t.audio === 'stereo' && t.ltcChannel === 'none' && t.tcSource === 'generator' && t.video === null && t.videoOffset === 0);
  check('show 0.1 : pas de fichier LTC séparé', t.ltcFile === null);
  const lf = sanitizeShow({ tracks: [
    { id: 'a', ltcFile: '/x/ltc.wav', ltcChannel: 'left', tcSource: 'striped' },
    { id: 'b', ltcFile: '', ltcChannel: 'right', tcSource: 'striped' },
    { id: 'c', ltcFile: null, ltcChannel: 'none', tcSource: 'striped' },
  ] }).tracks;
  check('show : fichier LTC séparé (exclut le canal LTC, garde la source « LTC enregistré »)', lf[0].ltcFile === '/x/ltc.wav' && lf[0].ltcChannel === 'none' && lf[0].tcSource === 'striped');
  check('show : sans fichier LTC, canal et source gardés ou ramenés au générateur', lf[1].ltcFile === null && lf[1].ltcChannel === 'right' && lf[1].tcSource === 'striped' && lf[2].tcSource === 'generator');
  const s = mergeSettings({ audio: { slots: [{ enabled: true, device: 'X', channels: ['ltc'] }] } });
  check('réglages : complétés', s.audio.slots.length === 3 && s.audio.slots[0].device === 'X' && s.audio.sampleRate === 48000 && s.playback.skipFrames === 10 && s.playback.loop === false);
}

// ---------------------------------------------------------------- types de cue, fondus, OSC

{
  const show = sanitizeShow({ name: 'T', cueTypes: [{ id: 'a', name: 'A', color: '#fff', shape: 'circle' }, { id: 'b', name: 'B', color: '#000', shape: 'blob', visible: false }] });
  const [a, b] = show.cueTypes;
  check('types 0.3 : drapeaux par défaut', a.visible && !a.locked && a.countdown && a.osc === '' && a.shape === 'circle' && b.shape === 'triangle' && !b.visible);
  check('nouveau show : sans Notes ni Stage', !sanitizeShow({}).cueTypes.some((t) => t.id === 'notes' || t.id === 'stage') && sanitizeShow({}).cueTypes.length === 6);
  const cues: Cue[] = [
    { id: '1', time: 1, type: 'a', label: '', fade: 2, note: '' },
    { id: '2', time: 2, type: 'b', label: '', fade: 0, note: '' },
  ];
  check('types masqués : cues exclues', visibleCues(cues, show.cueTypes).map((c) => c.id).join() === '1');
  const f = runningFades(cues, 2.5);
  check('fondu en cours : avancement et reste', f.length === 1 && Math.abs(f[0].progress - 0.75) < 1e-9 && Math.abs(f[0].left - 0.5) < 1e-9 && runningFades(cues, 3).length === 0);
}
{
  const m = parseOscText('/gma3/cmd "Go+ Sequence 12" 3 0,5 1.0 true');
  check('OSC : texte lu', !!m && m.address === '/gma3/cmd' && m.args[0] === 'Go+ Sequence 12' && m.args[1] === 3 && (m.args[2] as { float: number }).float === 0.5 && (m.args[3] as { float: number }).float === 1 && m.args[4] === true);
  const back = decodeOsc(encodeOsc(m!))[0];
  check('OSC : encodage / décodage', back.address === '/gma3/cmd' && back.args[0] === 'Go+ Sequence 12' && back.args[1] === 3 && back.args[2] === 0.5 && back.args[3] === 1 && back.args[4] === true && encodeOsc(m!).length % 4 === 0);
  check('OSC : champs remplis', fillOscText('/cue {n} "{label}" {tc}', { label: 'Drop', type: 'Lighting', tc: '01:00:02:00', fade: 1, track: 'T', n: 4 }) === '/cue 4 "Drop" 01:00:02:00');
  check('OSC : adresse obligatoire', parseOscText('go 1') === null && parseOscText('') === null);
  const s = mergeSettings({ playback: { atEnd: 'next' }, control: { midi: { enabled: true, map: { toggle: 'note:1:60' } } } });
  check('réglages : commandes complétées', s.control.oscIn.port === 8000 && s.control.oscOut.host === '127.0.0.1' && s.control.midi.map.toggle === 'note:1:60' && s.playback.chainGap === 2);
}

// ---------------------------------------------------------------- tempo, clic

{
  const pps = 200;
  for (const [bpm, off] of [[128, 0.37], [92, 1.1], [174, 0.05]] as const) {
    // niveau : une attaque par temps (décroissance), un temps sur deux plus faible, un peu de bruit
    const n = pps * 60;
    const level = new Float32Array(n);
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (let i = 0; i < n; i++) {
      const t = i / pps;
      const ph = (t - off) / (60 / bpm);
      const k = Math.floor(ph);
      const tau = (ph - k) * (60 / bpm);
      level[i] = 0.2 + (t >= off ? (k % 2 ? 0.5 : 0.8) * Math.exp(-tau / 0.06) : 0) + rnd() * 0.05;
    }
    const r = detectTempo(level, pps);
    // à l'octave près (un temps sur deux plus fort : la moitié du tempo est aussi une lecture juste)
    const k = r ? [0.5, 1, 2].find((f) => Math.abs(r.bpm - bpm * f) < 0.2) : undefined;
    const len = 60 / Math.min(bpm, r?.bpm ?? bpm);
    const dOff = r ? Math.abs((r.offset - off) / len - Math.round((r.offset - off) / len)) * len : 1;
    check(`tempo détecté : ${bpm} BPM (${r?.bpm})`, !!k && dOff < 0.012 && r!.confidence > 0.6);
  }
  {
    // bruit sans pulsation : confiance faible
    let seed = 3;
    const noise = Float32Array.from({ length: pps * 40 }, () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 0.3);
    const r = detectTempo(noise, pps);
    check(`tempo : bruit sans pulsation peu sûr (${r?.confidence.toFixed(2)})`, !r || r.confidence < 0.35);
  }
  const tp = { bpm: 120, offset: 0.25, beats: 4 };
  check('tempo : aimantation et mesures', snapToBeat(1.1, tp) === 1.25 && beatsBetween(0, 2.3, tp).filter((b) => b.downbeat).map((b) => b.time).join() === '0.25,2.25' && barBeat(5, tp).bar === 2 && barBeat(5, tp).beat === 2);
  // crête du clic sur 10 ms à partir de t
  const at = (t: number) => Math.max(...Array.from({ length: 480 }, (_, i) => Math.abs(clickSample(t + i / 48000, tp))));
  check('clic : sur les temps seulement', at(0.25) > 0.5 && at(0.5 + 0.04) === 0 && at(0.75) > 0.3 && at(0.75) < at(0.25) && at(-0.25) > 0.3);
}

// ---------------------------------------------------------------- MTC

{
  // 01:02:03:04 à 25 i/s
  const f = tcToFrames({ h: 1, m: 2, s: 3, f: 4 }, 25);
  const q = Array.from({ length: 8 }, (_, k) => mtcQuarterFrame(f, k, 25)[1]);
  check('MTC : quarter frames', q.join() === [0x04, 0x10, 0x23, 0x30, 0x42, 0x50, 0x61, 0x72].join());
  const ff = mtcFullFrame(tcToFrames({ h: 10, m: 0, s: 0, f: 0 }, 29.97), 29.97);
  // 3 s de lecture à 25 i/s, tic toutes les 10 ms (±3 ms), état du moteur toutes les 250 ms avec une erreur
  // de ±2 ms : quarter frames tous les 10 ms (à l'erreur de l'état près), dans l'ordre, et le timecode
  // décodé suit la lecture
  {
    const start = tcToFrames({ h: 1, m: 0, s: 0, f: 0 }, 25);
    const t0 = 1_000_000;
    let nq: number | null = null;
    let clock = { position: 0, at: t0 };
    const sent: { data: number[]; at: number }[] = [];
    let seed = 5;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) - 0.5;
    for (let now = t0; now < t0 + 3000; now += 10 + rnd() * 6) {
      if (now - clock.at > 250) clock = { position: (now - t0) / 1000 + rnd() * 0.004, at: now };
      const p = planMtc(nq, clock, start, 25, 25, now, 50);
      nq = p.nextQ;
      sent.push(...p.sends);
    }
    const qf = sent.filter((m) => m.data[0] === 0xf1);
    const gaps = qf.slice(1).map((m, i) => m.at - qf[i].at);
    const inOrder = qf.every((m, i) => i === 0 || (m.data[1] >> 4) === (((qf[i - 1].data[1] >> 4) + 1) % 8));
    // timecode du 3e bloc complet (8 pièces) : image paire, et proche de la position à l'envoi de sa pièce 0
    const first0 = qf.findIndex((m) => m.data[1] >> 4 === 0);
    const blk = qf.slice(first0 + 16, first0 + 24).map((m) => m.data[1] & 15);
    const fr = blk[0] | (blk[1] << 4);
    const sec = blk[2] | (blk[3] << 4);
    const expect = ((qf[first0 + 16].at - t0) / 1000) * 25;
    check(
      'MTC : programmation des quarter frames',
      sent.filter((m) => m.data[0] === 0xf0).length === 1 && inOrder && Math.max(...gaps.map((g) => Math.abs(g - 10))) < 3.5 && fr % 2 === 0 && Math.abs(sec * 25 + fr - expect) < 1.01,
    );
  }
  check('MTC : full frame 29.97 DF', ff.join() === [0xf0, 0x7f, 0x7f, 0x01, 0x01, (2 << 5) | 10, 0, 0, 0, 0xf7].join());
}

async function filesTest(): Promise<void> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lioro-test-'));
  try {
    fs.mkdirSync(path.join(tmp, 'a'));
    fs.mkdirSync(path.join(tmp, 'b'));
    fs.writeFileSync(path.join(tmp, 'a', 'son.wav'), 'AAAA');
    fs.writeFileSync(path.join(tmp, 'b', 'son.wav'), 'BBBBBB');
    const show = sanitizeShow({
      name: 'Tournée',
      tracks: [
        { id: 't1', name: 'Un', media: path.join(tmp, 'a', 'son.wav'), cues: [{ time: 1, type: 'lighting', label: 'Go; "big"', fade: 1.5 }] },
        { id: 't2', name: 'Deux', media: path.join(tmp, 'b', 'son.wav'), video: path.join(tmp, 'absent.mp4'), cues: [] },
        { id: 't3', name: 'Trois', media: path.join(tmp, 'a', 'son.wav'), cues: [] },
      ],
    });
    const r = await collectShow(show, path.join(tmp, 'out'));
    const saved = sanitizeShow(JSON.parse(fs.readFileSync(r.file, 'utf8')));
    const m = saved.tracks.map((t) => t.media!);
    check(
      'rassembler : copies, noms distincts, même fichier une fois',
      r.copied === 2 && r.missing.length === 1 && path.basename(m[0]) === 'son.wav' && path.basename(m[1]) === 'son (2).wav' && m[2] === m[0] && fs.readFileSync(m[1], 'utf8') === 'BBBBBB',
    );
    // dossier déplacé (autre poste) : les médias sont retrouvés à côté du show
    fs.renameSync(path.join(tmp, 'out'), path.join(tmp, 'moved'));
    const movedFile = path.join(tmp, 'moved', 'Tournée.lioro');
    const fixed = resolveMoved(sanitizeShow(JSON.parse(fs.readFileSync(movedFile, 'utf8'))), movedFile);
    check('médias déplacés retrouvés', fixed.fixed === 3 && fixed.show.tracks.every((t) => fs.existsSync(t.media!)));
    const csv = cuesCsv(show);
    check('export CSV', csv.startsWith('﻿Morceau;') && csv.includes('Un;1;01:00:01:00;Lighting;"Go; ""big""";1,5;'));
    // aller-retour : l'export réimporté dans le show vidé redonne les mêmes cues
    const empty = { ...show, tracks: show.tracks.map((t) => ({ ...t, cues: [] })) };
    const back = importCuesCsv(empty, csv);
    const c0 = 'show' in back ? back.show.tracks[0].cues[0] : null;
    check('import CSV : aller-retour', 'show' in back && back.added === 1 && !!c0 && Math.abs(c0.time - 1) < 1e-6 && c0.type === 'lighting' && c0.label === 'Go; "big"' && c0.fade === 1.5);
    const other = importCuesCsv(show, 'Track,Time,Type,Name\nDeux,01:00:05:00,Laser,Burst\nAbsent,01:00:00:00,Video,X\nUn,xx,Video,Y\nUn,01:00:01:00,Lighting,"Go; ""big"""\n');
    check(
      'import CSV : virgules, nouveau type, lignes ignorées',
      'show' in other && other.added === 1 && other.newTypes.join() === 'Laser' && other.skipped.map((x) => x.line).join() === '3,4,5' && other.show.tracks[1].cues[0].time === 5,
    );
    check('export HTML (PDF)', cuesHtml(show).includes('Go; &quot;big&quot;') && cuesHtml(show).includes('1,5 s'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- import d'un CSV aux colonnes en anglais

{
  const csv = '"Track","Type","Position","Cue No","Label","Fade","Notes"\n"03 - NOCTURNE","Audio","03:00:04:13","1","Le son","0",""\n"03 - NOCTURNE","Video","03:00:10:13","2","La vidéo","0",""\n"03 - NOCTURNE","Lighting","03:00:14:01","3","Plein feu","1,5",""\n"03 - NOCTURNE","Notes","03:00:16:11","4","Repère","0","à voir"\n';
  const st = mergeSettings({});
  const mk = (name: string, tc: string) => ({ ...newTrack(name, null, st, tc), duration: 42 });
  const base = { ...newShow('Import'), tracks: [mk('Intro', '01:00:00:00'), mk('03 - NOCTURNE', '03:00:00:00')] };
  const r = importCuesCsv(base, csv);
  const cues = 'show' in r ? r.show.tracks[1].cues : [];
  const notes = 'show' in r ? r.show.cueTypes.find((t) => t.name === 'Notes') : undefined;
  check(
    'import CSV anglais : colonnes, timecodes, types',
    'show' in r && r.added === 4 && !r.skipped.length && Math.abs(cues[0].time - 4.52) < 1e-6 && cues[1].label === 'La vidéo' && cues[2].type === 'lighting' && cues[2].fade === 1.5 && cues[3].note === 'à voir',
  );
  check('import CSV anglais : Notes reprend le modèle de Lioro', !!notes && notes.id === 'notes' && notes.shape === 'square' && 'show' in r && r.newTypes.join() === 'Notes');
  // nom sans numéro, TC de début différent (01:00:00:00 dans Lioro, 03:00:00:00 dans le fichier)
  const loose = importCuesCsv({ ...base, tracks: [mk('NOCTURNE', '01:00:00:00')] }, csv);
  check('import CSV anglais : nom sans numéro, recalage sur l\'heure du TC', 'show' in loose && loose.added === 4 && loose.rebased === 4 && Math.abs(loose.show.tracks[0].cues[0].time - 4.52) < 1e-6);
  // morceau absent : signalé, puis importé dans le morceau choisi
  const other = { ...base, tracks: [mk('Autre chose', '03:00:00:00')] };
  const miss = importCuesCsv(other, csv);
  const fb = importCuesCsv(other, csv, { fallbackTrackId: other.tracks[0].id });
  check('import CSV anglais : morceau absent, puis morceau choisi', 'show' in miss && miss.added === 0 && miss.unknownTracks.join() === '03 - NOCTURNE' && 'show' in fb && fb.added === 4);
  // morceaux absents créés (sans audio), dans l'ordre du fichier, TC de début à l'heure de leurs cues
  const two = csv + '"04 - Rappel","Lighting","04:00:01:00","1","Go","0",""\n';
  const made = importCuesCsv(newShow('Vide'), two, { createTracks: st });
  check(
    'import CSV anglais : morceaux créés, TC de début déduit',
    'show' in made &&
      made.added === 5 &&
      made.createdTracks.join('|') === '03 - NOCTURNE|04 - Rappel' &&
      made.show.tracks.map((t) => `${t.name}@${t.tcStart}:${t.cues.length}:${t.media}`).join('|') === '03 - NOCTURNE@03:00:00:00:4:null|04 - Rappel@04:00:00:00:1:null' &&
      Math.abs(made.show.tracks[0].cues[0].time - 4.52) < 1e-6 &&
      made.show.tracks[1].cues[0].time === 1,
  );
  // fichiers audio retrouvés par leur nom
  const files = ['03 - NOCTURNE.wav', 'Rappel.mp3', 'notes.txt', 'Intro (alt).wav', 'Intro.wav'];
  check('fichiers audio retrouvés par nom', matchAudioFiles(files, ['03 - NOCTURNE', '04 - Rappel', 'Intro', 'Absent']).join('|') === '03 - NOCTURNE.wav|Rappel.mp3|Intro.wav|');
}

// ---------------------------------------------------------------- vidéo : calage sur la lecture

/** Vidéo simulée : seek long (décodage depuis l'image clé), démarrage de lecture un peu tardif. */
class FakeVideo implements VideoLike {
  duration = 300;
  paused = true;
  seeking = false;
  readyState = 4;
  playbackRate = 1;
  seeks = 0;
  private pos = 0;
  private seekDone = 0;
  private runFrom = 0;
  constructor(private clock: { now: number }, private seekLat: number, private playLat: number) {}
  get currentTime(): number {
    return this.pos;
  }
  set currentTime(t: number) {
    this.pos = t;
    this.seeking = true;
    this.readyState = 1;
    this.seeks++;
    // durée variable (images clés plus ou moins loin)
    this.seekDone = this.clock.now + this.seekLat * (0.8 + 0.4 * ((this.seeks * 7919) % 11) / 10);
  }
  play(): void {
    if (this.paused) this.runFrom = this.clock.now + this.playLat;
    this.paused = false;
  }
  pause(): void {
    this.paused = true;
  }
  step(dt: number): void {
    const now = this.clock.now;
    if (this.seeking && now >= this.seekDone) {
      this.seeking = false;
      this.readyState = 4;
    }
    if (!this.paused && !this.seeking && now >= this.runFrom) this.pos += dt * this.playbackRate;
  }
}

function simulateVideo(seekLat: number, useFrames: boolean): { settle: number[]; seeks: number[]; endDrift: number; maxRate: number } {
  const clock = { now: 0 };
  const v = new FakeVideo(clock, seekLat, 0.05);
  const sync = new VideoSync();
  const dt = 1 / 60;
  const frame = 1 / 25;
  // lecture depuis 10 s ; déplacements à 3 s (vers 60 s) et à 8 s (vers 30 s)
  const jumps = [
    { at: 3, to: 60 },
    { at: 8, to: 30 },
  ];
  let base = 10;
  let baseAt = 0;
  let lastFrame = -1;
  const settle: number[] = [];
  const seeks: number[] = [];
  let jumpIdx = -1;
  let seeksAtJump = 0;
  let okSince: number | null = null;
  let maxRate = 1;
  for (let i = 0; i < 13 * 60; i++) {
    clock.now = i * dt;
    const j = jumps[jumpIdx + 1];
    if (j && clock.now >= j.at) {
      if (jumpIdx >= 0) seeks.push(v.seeks - seeksAtJump);
      jumpIdx++;
      base = j.to;
      baseAt = clock.now;
      okSince = null;
      seeksAtJump = v.seeks;
    }
    const target = base + (clock.now - baseAt);
    v.step(dt);
    if (useFrames && !v.paused && !v.seeking) {
      const f = Math.floor(v.currentTime / frame + 1e-9);
      if (f !== lastFrame) sync.onFrame(f * frame, target, clock.now);
      lastFrame = f;
    }
    sync.update(v, target, true, clock.now, frame);
    if (clock.now > 1) maxRate = Math.max(maxRate, Math.abs(v.playbackRate - 1) + 1);
    const ok = !v.paused && !v.seeking && Math.abs(v.currentTime - target) < frame / 2;
    if (ok && okSince === null) okSince = clock.now;
    if (!ok) okSince = null;
    // calé et resté calé 0,5 s : délai depuis le départ (segment 0) ou depuis le déplacement
    const seg = jumpIdx + 1;
    const from = jumpIdx >= 0 ? jumps[jumpIdx].at : 0;
    if (okSince !== null && clock.now - okSince >= 0.5 && settle.length === seg) settle.push(okSince - from);
  }
  seeks.push(v.seeks - seeksAtJump);
  const target = base + (clock.now - baseAt);
  return { settle, seeks, endDrift: Math.abs(v.currentTime - target), maxRate };
}

for (const lat of [0.08, 0.35, 0.7]) {
  for (const frames of [false, true]) {
    const r = simulateVideo(lat, frames);
    check(
      `vidéo : seek de ${lat * 1000} ms${frames ? ' (écart mesuré sur les images)' : ''}, calée vite après un déplacement`,
      r.settle.length === 3 && r.settle[0] < 2.5 && r.settle.slice(1).every((x) => x < lat * 1.4 + 0.3) && r.seeks.every((n) => n <= 3) && r.endDrift < 0.02,
      `calée en ${r.settle.map((x) => x.toFixed(2)).join(' / ')} s, seeks ${r.seeks.join(' / ')}, écart final ${(r.endDrift * 1000).toFixed(1)} ms, vitesse max ×${r.maxRate.toFixed(3)}`,
    );
  }
}
{
  // tête de lecture glissée pendant la lecture : la cible saute toutes les 50 ms pendant 1,2 s (en avant, en
  // arrière), puis la lecture reprend normalement : la vidéo doit se recaler vite
  for (const lat of [0.25, 0.6]) {
    const clock = { now: 0 };
    const v = new FakeVideo(clock, lat, 0.05);
    const sync = new VideoSync();
    const dt = 1 / 60;
    const r = rng(5);
    let base = 20;
    let baseAt = 0;
    let settled: number | null = null;
    let okSince: number | null = null;
    const release = 3.2;
    for (let i = 0; i < 9 * 60; i++) {
      clock.now = i * dt;
      if (clock.now >= 2 && clock.now < release && Math.floor(clock.now / 0.05) !== Math.floor((clock.now - dt) / 0.05)) {
        base = 40 + (r() - 0.6) * 30;
        baseAt = clock.now;
      }
      const target = base + (clock.now - baseAt);
      v.step(dt);
      sync.update(v, target, true, clock.now, 0.04);
      const ok = !v.paused && !v.seeking && Math.abs(v.currentTime - target) < 0.02;
      if (clock.now >= release) {
        if (ok && okSince === null) okSince = clock.now;
        if (!ok) okSince = null;
        if (settled === null && okSince !== null && clock.now - okSince > 1) settled = okSince - release;
      }
    }
    check(`vidéo : clics rapides sur la timeline en lecture (seek de ${lat * 1000} ms), recalée vite au lâcher`, settled !== null && settled < lat * 1.4 + 0.5, settled === null ? 'jamais recalée' : `recalée en ${settled.toFixed(2)} s`);
  }
}
{
  // arrêt : la vidéo montre l'image de la position, sans lecture
  const clock = { now: 0 };
  const v = new FakeVideo(clock, 0.1, 0.05);
  const sync = new VideoSync();
  for (let i = 0; i < 60; i++) {
    clock.now = i / 60;
    v.step(1 / 60);
    sync.update(v, 42.5, false, clock.now, 0.04);
  }
  check('vidéo à l\'arrêt : image de la position', v.paused && !v.seeking && Math.abs(v.currentTime - 42.5) < 1e-9 && v.seeks === 1);
}

// ---------------------------------------------------------------- vidéo : calage automatique sur le son

function rng(seed: number): () => number {
  let x = seed >>> 0;
  return () => ((x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

/** Son de morceau simulé : coups (bruit qui décroît) à des instants irréguliers, sur une nappe. */
function synthTrack(sr: number, seconds: number, seed: number): Float32Array {
  const r = rng(seed);
  const out = new Float32Array(Math.round(sr * seconds));
  for (let i = 0; i < out.length; i++) out[i] = 0.05 * Math.sin((2 * Math.PI * 110 * i) / sr);
  let t = 0.2;
  while (t < seconds) {
    const at = Math.round(t * sr);
    const amp = 0.3 + 0.6 * r();
    const decay = 0.03 + 0.15 * r();
    for (let i = 0; i < sr * 0.5 && at + i < out.length; i++) out[at + i] += amp * (r() * 2 - 1) * Math.exp(-i / (decay * sr));
    t += 0.15 + 0.45 * r();
  }
  return out;
}

/** Son de la vidéo : extrait du morceau à `start` (s), autre gain, filtré, bruité, autre taux. */
function videoFrom(track: Float32Array, sr: number, start: number, seconds: number, vsr: number, pad: number, seed: number): Float32Array {
  const r = rng(seed);
  const out = new Float32Array(Math.round(vsr * (seconds + pad)));
  let lp = 0;
  for (let i = 0; i < out.length; i++) {
    const tt = i / vsr - pad + start;
    const k = tt * sr;
    const a = Math.floor(k);
    const x = a >= 0 && a + 1 < track.length ? track[a] + (track[a + 1] - track[a]) * (k - a) : 0;
    lp += (x - lp) * 0.35;
    out[i] = 0.45 * lp + 0.04 * (r() * 2 - 1);
  }
  return out;
}

// raccourcis des menus dessinés par la page (Windows)
{
  const k = (key: string, code: string, m: { ctrl?: boolean; shift?: boolean; alt?: boolean } = {}) => ({ key, code, ctrlKey: !!m.ctrl, shiftKey: !!m.shift, altKey: !!m.alt, metaKey: false });
  check('raccourcis : Ctrl+S, mais pas S seul ni Ctrl+Maj+S', matchAccel('Ctrl+S', k('s', 'KeyS', { ctrl: true })) && !matchAccel('Ctrl+S', k('s', 'KeyS')) && !matchAccel('Ctrl+S', k('S', 'KeyS', { ctrl: true, shift: true })));
  check('raccourcis : Ctrl+Maj+S', matchAccel('Ctrl+Shift+S', k('S', 'KeyS', { ctrl: true, shift: true })));
  check('raccourcis AZERTY : Ctrl+Z par le caractère, Ctrl+1 par la position', matchAccel('Ctrl+Z', k('z', 'KeyW', { ctrl: true })) && matchAccel('Ctrl+1', k('&', 'Digit1', { ctrl: true })) && !matchAccel('Ctrl+1', k('1', 'Digit1')));
  check('raccourcis : Ctrl+Plus (avec ou sans Maj), Ctrl+-, Ctrl+, et F11', matchAccel('Ctrl+Plus', k('+', 'Equal', { ctrl: true, shift: true })) && matchAccel('Ctrl+Plus', k('=', 'Equal', { ctrl: true })) && matchAccel('Ctrl+-', k('-', 'Digit6', { ctrl: true })) && matchAccel('Ctrl+,', k(',', 'KeyM', { ctrl: true })) && matchAccel('F11', k('F11', 'F11')));
  check('raccourcis : copier / coller au navigateur, annuler aussi dans un champ', nativeEditing('Ctrl+C', false) && nativeEditing('Ctrl+Z', true) && !nativeEditing('Ctrl+Z', false) && !nativeEditing('Ctrl+S', true));
}

// waveform détaillée (vue zoomée) : même calcul que le cache, sur le PCM entrelacé
{
  const sr = 48000;
  const n = sr * 2;
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    l[i] = 0.8 * Math.sin((2 * Math.PI * 220 * i) / sr) * (i / n);
    r[i] = 0.5 * Math.sin((2 * Math.PI * 330 * i) / sr);
  }
  const pcm = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    pcm[2 * i] = l[i];
    pcm[2 * i + 1] = r[i];
  }
  const a = computePeaks(l, r, sr);
  const b = slicePeaks(pcm, pcm, 2, 0, 1, n, sr / PPS);
  check('waveform détaillée : identique au cache au même pas', a.length === b.length && a.every((v, i) => v === b[i]));
  // 1 tranche pour 10 échantillons : les crêtes d'une tranche suivent le signal (signe compris)
  const d = slicePeaks(pcm, pcm, 2, 0, 1, n, 10);
  const p = 4321;
  const want = Math.round(Math.max(0, ...Array.from(l.subarray(p * 10, p * 10 + 10))) * 127);
  check('waveform détaillée : crêtes par tranche fine', d.length === (n / 10) * PEAK_STRIDE && d[PEAK_STRIDE * p + 1] === want);
  // fenêtre d'analyse de 48 échantillons pour des tranches de 5 : autant de tranches, crêtes de la fenêtre
  const w = slicePeaks(pcm, pcm, 2, 0, 1, n, 5, 48);
  const c = 3000;
  const ctr = (c + 0.5) * 5;
  const wantW = Math.round(Math.max(0, ...Array.from(l.subarray(Math.floor(ctr - 24), Math.floor(ctr + 24)))) * 127);
  check('waveform détaillée : fenêtre minimale centrée sur la tranche', w.length === (n / 5) * PEAK_STRIDE && w[PEAK_STRIDE * c + 1] === wantW);
}

{
  const sr = 16000;
  const vsr = 12000;
  const track = synthTrack(sr, 70, 7);
  const tp = computePeaks(track, track, sr);
  // vidéo qui commence dans le morceau (7,3 s), puis vidéo qui commence avant lui (3 s d'images en plus)
  for (const [start, pad, expect] of [
    [7.3, 0, 7.3],
    [0, 3, -3],
    [12.345, 0, 12.345],
  ] as const) {
    const vid = videoFrom(track, sr, start, 40, vsr, pad, 11);
    const vp = computePeaks(vid, vid, vsr);
    const t0 = performance.now();
    const res = alignPeaks(tp, vp, PPS);
    const ms = performance.now() - t0;
    check(
      `calage vidéo automatique : décalage de ${expect} s retrouvé`,
      !!res && Math.abs(res.offset - expect) < 0.006 && res.confidence > 0.25,
      res ? `${res.offset.toFixed(4)} s, confiance ${res.confidence.toFixed(2)}, ${ms.toFixed(0)} ms` : 'aucun résultat',
    );
  }
  const other = synthTrack(vsr, 40, 99);
  const res = alignPeaks(tp, computePeaks(other, other, vsr), PPS);
  check('calage vidéo : son sans rapport, confiance faible', !res || res.confidence < 0.2, res ? `confiance ${res.confidence.toFixed(2)}` : '');
}

// ---------------------------------------------------------------- horloge commune

{
  // heure du système (wall) et compteur haute résolution (perf) qui, comme sur Mac, s'arrête pendant la veille
  let wall = 1_700_000_000_000;
  let perfA = 1000; // processus lancé avant la veille
  const a = new CommonClock(() => perfA, () => Math.floor(wall));
  const advance = (ms: number, sleeping = false) => {
    wall += ms;
    if (!sleeping) perfA += ms;
  };
  advance(60_000);
  advance(282_000, true); // 282 s de veille
  advance(5_000);
  // moteur relancé après la veille
  const perfB = 50;
  const b = new CommonClock(() => perfB, () => Math.floor(wall));
  const ea = Math.abs(a.now() - wall);
  const eb = Math.abs(b.now() - wall);
  check('horloge commune : processus lancé avant une veille de 282 s, recalé sur l’heure du système', ea < 2 && eb < 2, `${ea.toFixed(2)} / ${eb.toFixed(2)} ms`);
  check('horloge commune : processus lancé avant et après une veille, même heure', Math.abs(a.now() - b.now()) < 2, `${(a.now() - b.now()).toFixed(2)} ms`);
  // compteur 30 ppm plus lent que l'heure du système, pendant 2 h, lu toutes les 2 ms : écart borné, pas de saut
  let maxErr = 0;
  let maxBack = 0;
  let last = a.now();
  for (let i = 0; i < 3_600_000; i++) {
    wall += 2;
    perfA += 2 * (1 - 30e-6);
    const t = a.now();
    maxErr = Math.max(maxErr, Math.abs(t - wall));
    maxBack = Math.max(maxBack, last - t);
    last = t;
  }
  check('horloge commune : dérive de 30 ppm rattrapée en douceur (écart < 3 ms, sans retour en arrière)', maxErr < 3 && maxBack <= 0, `écart max ${maxErr.toFixed(2)} ms, recul max ${maxBack.toFixed(4)} ms`);
  const p = 12_345.678;
  check('horloge commune : aller-retour vers le repère performance.now()', Math.abs(a.toPerf(a.fromPerf(p)) - p) < 0.01);
}

// ---------------------------------------------------------------- tête de lecture à la souris

{
  const held = { position: 12, at: 1000, held: true };
  check('déplacement : position demandée affichée tout de suite, en pause', scrubPosition(held, 30, false, 1010) === 12);
  check('déplacement : en lecture, la position demandée avance avec le temps', Math.abs(scrubPosition(held, 30, true, 1500)! - 12.5) < 1e-9);
  const up = { ...held, held: false };
  check('relâché : affichée tant que le moteur n’a pas rejoint', scrubPosition(up, 30, false, 1050) === 12);
  check('relâché : le moteur reprend la main une fois rejoint', scrubPosition(up, 12.01, false, 1050) === null);
  check('relâché, en lecture : rejoint malgré le temps écoulé', scrubPosition(up, 12.2, true, 1200) === null);
  check('relâché : le moteur reprend la main après le délai', scrubPosition(up, 30, false, 1000 + SCRUB_TIMEOUT_MS + 1) === null);
  check('sans déplacement : position du moteur', scrubPosition(null, 30, true, 1000) === null);
}

// ---------------------------------------------------------------- lignes de cues de la timeline

{
  const cue = (id: string, time: number, type: string) => ({ id, time, type, label: id, fade: 0, note: '' });
  const type = (id: string, visible = true) => ({ id, name: id, color: '#fff', shape: 'triangle' as const, visible, locked: false, countdown: true, osc: '' });
  const cues = [cue('a', 1, 'lum'), cue('b', 2, 'vid'), cue('c', 5, 'lum'), cue('d', 5.05, 'pyro'), cue('e', 6, 'disparu')];
  const lanes = cueLanes(cues, [type('lum'), type('vid', false), type('pyro'), type('son')]);
  check('lignes : une par type visible, même vide, dans l’ordre des types', lanes.map((l) => l.type?.id ?? '-').join() === 'lum,pyro,son,-');
  check('lignes : chaque cue sur celle de son type', lanes.map((l) => l.cues.map((c) => c.id).join('')).join() === 'ac,d,,e');
  check('lignes : un type masqué ne passe pas pour un type inconnu', !lanes.some((l) => l.cues.some((c) => c.id === 'b')));
  check('lignes : hauteur plafonnée avec peu de types, place partagée ensuite, puis défilement', laneHeight(600, 2) === 84 && laneHeight(600, 10) === 60 && laneHeight(600, 40) === 24 && laneHeight(600, 0) === 84);
  check('lignes : pas de ligne en plus si tous les types existent', cueLanes(cues.slice(0, 4), [type('lum'), type('vid'), type('pyro')]).length === 3);
  check('cue visée : la plus proche dans la tolérance', pickCue(cues, 1.8, 0.5, 1)?.id === 'b' && pickCue(cues, 3.8, 0.5, 1) === null);
  check('cue visée : son nom, à droite du repère, compte aussi', pickCue(cues, 2.9, 0.1, 1)?.id === 'b');
  const u = upcoming(cues, 2);
  check('prochaine cue : celle d’après, avec celles qui tombent en même temps', u?.next.id === 'c' && u.together.map((c) => c.id).join() === 'd');
  check('prochaine cue : aucune après la dernière', upcoming(cues, 6) === null);
  const both = [cue('l1', 10, 'lum'), cue('p1', 10, 'pyro'), cue('v1', 10, 'vid'), cue('l2', 14, 'lum'), cue('l3', 14.04, 'lum'), cue('v2', 20, 'vid')];
  const segs = cueSegments(both, 60);
  check('segments : jusqu’à la prochaine cue du même type, ou la fin du morceau', segs.map((s) => s.end).join() === '14,60,20,60,60,60');
  const at = (pos: number) => {
    const r = runningSegments(segs, pos, 2);
    return `${r.running.map((s) => s.cue.id).join(' ')}/${r.next.map((s) => s.cue.id).join(' ')}`;
  };
  check('segments : cues de types différents lancées ensemble, toutes en cours', at(10) === 'l1 p1 v1/l2 l3');
  check('segments : une cue ne ferme que celle de son type', at(15) === 'p1 v1 l2 l3/v2' && at(20) === 'p1 l2 l3 v2/');
  check('segments : rien en cours avant la première ni à la fin', at(5) === '/l1 p1' && at(60) === '/');
  check('compte à rebours : écriture', [3.62, 9.97, 59.9, 64.2, -1].map(formatIn).join('|') === '3,6 s|9 s|59 s|1 min 04|0,0 s');
}

// ---------------------------------------------------------------- langues

{
  // Tous les textes d'un dictionnaire, les fonctions appelées avec des valeurs repérables (7, 8, 9…).
  const walk = (o: unknown, at: string, out: Map<string, string>): Map<string, string> => {
    if (typeof o === 'string') out.set(at, o);
    else if (typeof o === 'function') walk((o as (...a: unknown[]) => unknown)(...Array.from({ length: o.length }, (_, i) => 7 + i)), at, out);
    else if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) walk(v, `${at}.${k}`, out);
    return out;
  };
  const texts = (d: Dict) => walk({ ...d, msg: null }, '', new Map());
  const langs = Object.keys(DICTS) as Lang[];
  const fr = texts(DICTS.fr);
  for (const l of langs) {
    const t = texts(DICTS[l]);
    const empty = [...t].filter(([, v]) => !v.trim()).map(([k]) => k);
    const values = (v = '') => ['7', '8', '9', '10', '11', '12'].filter((x) => new RegExp(`(^|\\D)${x}(\\D|$)`).test(v));
    const lost = [...fr].filter(([k, v]) => values(v).some((x) => !values(t.get(k)).includes(x))).map(([k]) => k);
    check(`textes (${l}) : aucun vide, toutes les valeurs écrites`, t.size === fr.size && !empty.length && !lost.length, [...empty, ...lost].join(' ') || `${t.size} textes`);
  }
  // un texte français laissé tel quel dans l'anglais se repère à ses accents, guillemets ou espace avant « : »
  const frenchLeft = [...texts(DICTS.en)].filter(([k, v]) => k !== '.about.by' && /[àâçèêëîïôûùÀÉÊ«»]|é| [:;?!]/.test(v)).map(([k]) => k);
  check('textes (en) : rien de français', !frenchLeft.length, frenchLeft.join(' '));

  // messages d'état : chaque code écrit toutes ses valeurs, dans chaque langue
  const samples = [
    msg('audio.connected', { n: 71 }), msg('audio.missing', { detail: 'D72' }), msg('audio.badRate', { rate: 73, rates: [74, 75] }), msg('audio.noInput', { input: 76, n: 77 }),
    msg('net.noAddress', { name: 'N78' }), msg('net.portUsed', { port: 79 }), msg('net.portFailed', { port: 80, detail: 'D81' }), msg('net.listening', { port: 82 }),
    msg('ltc.outputs', { n: 83 }), msg('ltc.badRate', { rate: 84 }), msg('ltc.breaks', { n: 85 }), msg('tcin.artnet', { port: 86 }), msg('tcin.ltc', { device: 'D87', input: 88 }),
    msg('tcin.failed', { device: 'D89', cause: msg('audio.noInput', { input: 90, n: 91 }) }), msg('tcin.lost', { detail: 'D92' }), msg('tcin.quiet', { source: msg('tcin.artnet', { port: 93 }) }),
    msg('media.decodeFailed', { cause: msg('raw', { text: 'R94' }) }), msg('midi.output', { name: 'N95' }), msg('midi.missing', { name: 'N96' }),
  ];
  for (const l of langs) {
    // aller-retour JSON : les messages passent d'un processus à l'autre
    const bad = samples.filter((m) => {
      const s = tr(JSON.parse(JSON.stringify(m)), DICTS[l].msg);
      return (JSON.stringify(m.a).match(/[A-Z]?\d+/g) ?? []).some((v) => !s.includes(v));
    });
    const bare = Object.entries(DICTS[l].msg).filter(([k, f]) => !samples.some((m) => m.k === k || k === 'raw') && !(f as (a: object, r: () => string) => string)({}, () => '').trim());
    check(`messages d'état (${l}) : toutes les valeurs écrites`, !bad.length && !bare.length, [...bad.map((m) => m.k), ...bare.map(([k]) => k)].join(' '));
  }
  check("messages d'état : erreur codée ou brute", msgOf(new MsgError(msg('audio.lost'))).k === 'audio.lost' && tr(msgOf(new Error('EIO'))) === 'EIO' && tr(null) === '');

  check('langue : celle du système, sinon anglais', detectLang(['fr-CA', 'en']) === 'fr' && detectLang(['en_US']) === 'en' && detectLang(['de-DE', 'fr-FR']) === 'fr' && detectLang(['de-DE', 'ja']) === 'en' && detectLang([]) === 'en');
  const pref = (ui: unknown) => mergeSettings({ ui }).ui.language;
  check('réglage de langue : anciens réglages et valeurs inconnues en automatique', mergeSettings(null).ui.language === 'auto' && pref({ showTracks: true }) === 'auto' && pref({ language: 'xx' }) === 'auto' && pref({ language: 'toString' }) === 'auto' && pref({ language: 'en' }) === 'en');

  // exports : chaque langue relit ceux de l'autre
  const show = sanitizeShow({ name: 'Tour', tracks: [{ id: 't', name: 'Un, deux; trois', cues: [{ time: 1, type: 'lighting', label: 'Go, "big"', fade: 1.5, note: 'a;b' }] }] });
  const csv = {} as Record<Lang, string>;
  const html = {} as Record<Lang, string>;
  const added: string[] = [];
  const inTexts: string[] = [];
  const accels: string[] = [];
  for (const l of langs) {
    setLang(l);
    csv[l] = cuesCsv(show);
    html[l] = cuesHtml(show);
    inTexts.push([3.62, 12.4, 64.2].map(formatIn).join('|'));
    accels.push(accelText('Ctrl+Shift+S'));
  }
  const empty = { ...show, tracks: show.tracks.map((t) => ({ ...t, cues: [] })) };
  for (const from of langs)
    for (const to of langs) {
      setLang(to);
      const r = importCuesCsv(empty, csv[from]);
      const c = 'show' in r ? r.show.tracks[0].cues[0] : undefined;
      if (c?.label === 'Go, "big"' && c.fade === 1.5 && c.note === 'a;b' && Math.abs(c.time - 1) < 1e-6) added.push(`${from}>${to}`);
    }
  setLang('en');
  const bad = importCuesCsv(empty, 'Nope,Nada\n1,2\n');
  const defaults = newShow().name;
  setLang('fr');
  check('export CSV : séparateur et décimales de la langue', csv.fr.includes(';1,5;') && csv.en.startsWith('\ufeffTrack,') && csv.en.includes(',1.5,'));
  check("export CSV : relu d'une langue à l'autre", added.length === langs.length ** 2, added.join(' '));
  check('export PDF : dans la langue', html.fr.includes('lang="fr"') && html.fr.includes('Liste des cues') && html.en.includes('lang="en"') && html.en.includes('Cue list') && html.en.includes('1.5 s') && !/Fondu|Nom<|i\/s/.test(html.en));
  check('erreurs et noms par défaut dans la langue', 'error' in bad && bad.error.includes('“Track”') && defaults === 'New show' && newShow().name === 'Nouveau show' && T === DICTS.fr);
  check('raccourcis affichés dans la langue', accels.join(' ') === 'Ctrl+Maj+S Ctrl+Shift+S', accels.join(' '));
  check('temps restant dans la langue', inTexts.join(' ') === '3,6 s|12 s|1 min 04 3.6 s|12 s|1 min 04', inTexts.join(' '));
}

// ---------------------------------------------------------------- Linux

{
  const node = (cls: string, name: string, desc: string, channels: number | undefined, position: unknown) => ({
    type: 'PipeWire:Interface:Node',
    info: { props: { 'media.class': cls, 'node.name': name, 'node.description': desc, 'audio.channels': channels, 'audio.position': position } },
  });
  const nodes = parsePwDump(
    JSON.stringify([
      { type: 'PipeWire:Interface:Core', info: { props: {} } },
      node('Audio/Sink', 'table.a', 'Table Musique', 2, '[ FL, FR ]'),
      node('Audio/Sink/Internal', 'table.hw', 'Table', 10, '[AUX0,AUX1]'),
      node('Audio/Sink', 'hdmi.1', 'HDMI', 2, 'FL,FR'),
      node('Audio/Sink', 'hdmi.2', 'HDMI', 2, ['FL', 'FR']),
      node('Audio/Source', 'micro', 'HDMI', undefined, undefined),
      node('Audio/Sink', 'pro', 'Pro', 4, undefined),
      { type: 'PipeWire:Interface:Metadata', props: { 'metadata.name': 'default' }, metadata: [{ key: 'default.audio.sink', value: { name: 'table.a' } }] },
    ]),
  );
  check('PipeWire : sorties et entrées, sans les nœuds internes', nodes.map((n) => `${n.name}${n.output ? '>' : '<'}${n.positions.length}`).join('|') === 'Table Musique>2|HDMI [hdmi.1]>2|HDMI [hdmi.2]>2|HDMI<2|Pro>4', nodes.map((n) => n.name).join('|'));
  check('PipeWire : sortie par défaut et positions', nodes.filter((n) => n.isDefault).map((n) => n.node).join() === 'table.a' && nodes[0].positions.join() === 'FL,FR' && nodes[4].positions.join() === 'AUX0,AUX1,AUX2,AUX3');
  const map = (s: string) => alsaChannelMap(s.split(','))?.join('') ?? 'même';
  check('PipeWire : ordre des canaux 7.1, 5.1 et 5.1 latéral', map('FL,FR,FC,LFE,RL,RR,SL,SR') === '01452367' && map('FL,FR,FC,LFE,RL,RR') === '014523' && map('FL,FR,FC,LFE,SL,SR') === '014523' && map('FL,FR,FC,RL,RR') === '01423');
  check('PipeWire : interfaces sans position, ordre gardé', ['FL,FR', 'FL,FR,FC', 'FL,FR,SL,SR', 'FL,FR,RL,RR,FC,LFE', 'AUX0,AUX1,AUX2,AUX3,AUX4,AUX5,AUX6,AUX7', 'FL,FR,FC,LFE,AUX4,AUX5'].every((s) => map(s) === 'même'));
  const props = pwStreamProps('a "b"', 'Lioro');
  check('PipeWire : flux sans mélange ni repli, nom protégé', props.includes('stream.dont-remix = true') && props.includes('node.dont-fallback = true') && props.includes('target.object = "a \\"b\\""'));

  const cards = ' 0 [NVidia         ]: HDA-Intel - HDA NVidia\n                      HDA NVidia at 0xfc080000 irq 71\n 3 [II             ]: USB-Audio - Table Pro\n                      Table - Pro at usb-1\n 4 [X              ]: USB-Audio - Jumelle\n                      J\n 5 [X_1            ]: USB-Audio - Jumelle\n                      J\n';
  const pcm = '00-03: HDMI 0 : HDMI 0 : playback 1\n03-00: USB Audio : USB Audio : playback 1 : capture 1\n03-01: USB Audio : USB Audio #1 : playback 1 : capture 1\n04-00: USB Audio : USB Audio : playback 1\n05-00: USB Audio : USB Audio : capture 1\n';
  const pcms = parseAlsa(cards, pcm, (c, d) => c === 3 && d === 0);
  check('ALSA : un nom par périphérique, même carte ou cartes jumelles', pcms.map((p) => p.name).join('|') === 'HDA NVidia (HDMI 0)|Table Pro (USB Audio)|Table Pro (USB Audio #1)|Jumelle (USB Audio) [X,0]|Jumelle (USB Audio) [X_1,0]', pcms.map((p) => p.name).join('|'));
  const named = alsaNames(pcms, ['Default ALSA Device', 'HDA NVidia (HDMI 0)', 'Table Pro (USB Audio)', 'Jumelle (USB Audio)', 'Jumelle (USB Audio)']);
  check('ALSA : périphérique occupé sauté, les autres gardent leur nom', named.join('|') === '|HDA NVidia (HDMI 0)|Table Pro (USB Audio #1)|Jumelle (USB Audio) [X,0]|Jumelle (USB Audio) [X_1,0]', named.join('|'));
  check("ALSA : homonymes impossibles à départager, pas d'erreur de sortie", alsaNames(pcms, ['Jumelle (USB Audio)'])[0] === null);

  const w = new StreamWatch(10);
  let fine = true;
  let t = 0;
  for (let i = 0; i < 2000; i++) fine &&= w.block((t += i % 50 ? 10 : 2)); // rappels groupés compris
  let spin = 0;
  while (spin < 5000 && w.block((t += 0.01))) spin++;
  check('interface débranchée : cadence impossible vue, cadence normale acceptée', fine && spin < 200 && !w.stalled(t + 100) && w.stalled(t + 3000), `${spin} blocs`);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lioro-arg-'));
  const show = path.join(dir, 'Été 100%.lioro');
  fs.writeFileSync(show, '{}');
  const args = [show, pathToFileURL(show).href, path.basename(show)].map((a) => showArg(['lioro', '--flag', a], dir));
  check('show passé en argument : chemin, adresse file://, chemin relatif', args.every((a) => a === show) && showArg(['lioro', 'file://%zz.lioro', 'absent.lioro'], dir) === undefined);
  fs.rmSync(dir, { recursive: true });
}

void Promise.all([artnetLoopback(), artnetReceive(), filesTest()]).then(() => {
  console.log(`\n${passed} réussis, ${failed} échoués`);
  process.exit(failed ? 1 : 0);
});
