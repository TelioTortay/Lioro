// Build Lioro : processus principal, processus audio et interface, via esbuild.
import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { AUDIFY, patchAudify } from './patch-audify.cjs';

// module audio : correction nécessaire avec Electron sous Linux
if (process.platform === 'linux' && existsSync(AUDIFY) && patchAudify(AUDIFY)) console.log('audify: memory release patched');

const watch = process.argv.includes('--watch');
const common = { bundle: true, sourcemap: true, logLevel: 'info' };

await build({
  ...common,
  entryPoints: {
    'main/main': 'src/main/main.ts',
    'main/preload': 'src/main/preload.ts',
    // moteur audio (utilityProcess) : audio du morceau, LTC, Art-Net
    'audio/process': 'src/audio/process.ts',
    'tools/selftest': 'src/tools/selftest.ts',
    'tools/stress': 'src/tools/stress.ts',
    'tools/linux-e2e': 'src/tools/linux-e2e.ts',
  },
  outdir: 'dist',
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  external: ['electron', 'audify'],
});

await build({
  ...common,
  entryPoints: { app: 'src/web/main.tsx' },
  outdir: 'dist/web',
  platform: 'browser',
  target: ['chrome120'],
  format: 'iife',
  jsx: 'automatic',
  jsxImportSource: 'preact',
  minify: !watch,
});

// page web en lecture seule (téléphones), servie par Lioro
await build({
  ...common,
  entryPoints: { remote: 'src/remote/main.tsx' },
  outdir: 'dist/web',
  platform: 'browser',
  target: ['safari15', 'chrome100'],
  format: 'iife',
  jsx: 'automatic',
  jsxImportSource: 'preact',
  minify: !watch,
});

mkdirSync('dist/web', { recursive: true });
cpSync('src/remote/remote.html', 'dist/web/remote.html');
cpSync('src/remote/remote.css', 'dist/web/remote.css');
cpSync('src/web/index.html', 'dist/web/index.html');
cpSync('src/web/styles.css', 'dist/web/styles.css');
cpSync('src/web/fonts', 'dist/web/fonts', { recursive: true });
for (const f of ['icon.svg', 'icon.png']) if (existsSync(`build/${f}`)) cpSync(`build/${f}`, `dist/web/${f}`);
