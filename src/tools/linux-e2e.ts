// End-to-end test of the app on Linux, as shipped:
//   node dist/tools/linux-e2e.js /opt/Lioro/lioro        (or the AppImage, "flatpak run fr.lioro.app"…)
// It creates a virtual (silent) audio output, has the app play a test show opened as if double-clicked, and reads
// back what comes out: music on the left, LTC on the right, decoded, with no gap. The self-tests go through neither
// Electron, nor the audio module, nor the sound server.
// Needs pactl and parec (PulseAudio, or PipeWire with pipewire-pulse) and a display (xvfb-run on a server).

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { decodeLtc } from '../audio/ltc';
import { formatTc, tcToFrames } from '../shared/timecode';

const command = process.argv.slice(2);
if (!command.length) {
  console.error('usage: node dist/tools/linux-e2e.js <Lioro command>');
  process.exit(2);
}

const SR = 48000;
const FPS = 25;
const START = '02:00:00:00';
const SINK = `lioro_e2e_${process.pid}`;
// in the home folder: the Flatpak can't see /tmp
const dir = fs.mkdtempSync(path.join(os.homedir(), '.lioro-e2e-'));
const showFile = path.join(dir, 'Été test.lioro');
const media = path.join(dir, 'Été sound.wav');

/** 16-bit stereo WAV: a 440 Hz tone. */
function writeWav(file: string, seconds: number): void {
  const n = SR * seconds;
  const b = Buffer.alloc(44 + n * 4);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + n * 4, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(2, 22);
  b.writeUInt32LE(SR, 24);
  b.writeUInt32LE(SR * 4, 28);
  b.writeUInt16LE(4, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) {
    const v = Math.round(6000 * Math.sin((i * 2 * Math.PI * 440) / SR));
    b.writeInt16LE(v, 44 + i * 4);
    b.writeInt16LE(v, 46 + i * 4);
  }
  fs.writeFileSync(file, b);
}

async function main(): Promise<boolean> {
  writeWav(media, 60);
  const track = { id: 'a', name: 'Test', media, duration: 60, tcStart: START, fps: FPS, preRoll: 0, audio: 'stereo', cues: [] };
  fs.writeFileSync(showFile, JSON.stringify({ version: 1, name: 'Test', cueTypes: [], currentTrackId: 'a', tracks: [track] }));
  fs.mkdirSync(path.join(dir, 'Lioro'));
  fs.writeFileSync(path.join(dir, 'Lioro', 'settings.json'), JSON.stringify({ audio: { sampleRate: SR, bufferSize: 512, slots: [{ enabled: true, device: SINK, channels: ['left', 'ltc'] }] } }));

  const sink = execFileSync('pactl', ['load-module', 'module-null-sink', `sink_name=${SINK}`, `sink_properties=device.description=${SINK}`, 'channels=2', `rate=${SR}`], { encoding: 'utf8' }).trim();
  const sound: Buffer[] = [];
  const rec = spawn('parec', ['-d', `${SINK}.monitor`, '--format=float32le', `--rate=${SR}`, '--channels=2'], { stdio: ['ignore', 'pipe', 'inherit'] });
  rec.stdout.on('data', (b: Buffer) => sound.push(b));
  let log = '';
  let code: number | null = null;
  try {
    const app = spawn(command[0], [...command.slice(1), pathToFileURL(showFile).href], {
      env: {
        ...process.env,
        LIORO_APPDATA: dir,
        LIORO_SNAPSHOT: path.join(dir, 'window.png'),
        LIORO_SNAPSHOT_DELAY: '8000',
        LIORO_SNAPSHOT_WAIT: '8000',
        // space bar: play
        LIORO_SNAPSHOT_JS: "window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }))",
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    for (const s of [app.stdout, app.stderr]) s.on('data', (b: Buffer) => (log += b));
    const timer = setTimeout(() => app.kill('SIGKILL'), 60000);
    code = await new Promise<number | null>((resolve) => {
      app.on('exit', resolve);
      app.on('error', (e) => ((log += e.message), resolve(null)));
    });
    clearTimeout(timer);
  } finally {
    rec.kill();
    execFileSync('pactl', ['unload-module', sink]);
  }

  const raw = Buffer.concat(sound);
  const n = raw.length >> 3;
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    left[i] = raw.readFloatLE(i * 8);
    right[i] = raw.readFloatLE(i * 8 + 4);
  }
  const peak = left.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const tcs = decodeLtc(right, SR, FPS).map((f) => f.tc);
  const frames = tcs.map((tc) => tcToFrames(tc, FPS));
  const holes = frames.filter((f, i) => i && f !== frames[i - 1] + 1).length;
  const first = frames.length ? frames[0] - 2 * 3600 * FPS : -1;

  let ok = true;
  const check = (name: string, good: boolean, detail: string) => {
    ok &&= good;
    console.log(`${good ? '✓' : '✗'} ${name} — ${detail}`);
  };
  check('the app starts and quits normally', code === 0, `code ${code}`);
  check('the audio process does not crash', !/processus terminé \((?!0\))/.test(log), (log.match(/processus terminé \(.*?\)/g) ?? []).join(', '));
  check('music on the left', peak > 0.1 && peak < 0.25, `peak ${peak.toFixed(2)}`);
  check('LTC on the right, from the start, with no gap', frames.length >= 100 && first >= 0 && first < 10 && !holes, `${frames.length} frames, ${holes} gaps${tcs.length ? `, from ${formatTc(tcs[0], FPS)} to ${formatTc(tcs[tcs.length - 1], FPS)}` : ''}`);
  if (!ok) console.log(`\n--- app log\n${log}`);
  return ok;
}

main()
  .catch((e) => (console.error(e), false))
  .then((ok) => {
    fs.rmSync(dir, { recursive: true, force: true });
    process.exit(ok ? 0 : 1);
  });
