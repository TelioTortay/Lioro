// Télécharge les binaires précompilés d'audify (sortie audio et LTC) pour une autre plateforme que la machine de build :
// app Mac construite depuis Windows ou Linux, app Windows construite ailleurs que sous Windows.
//   node scripts/fetch-natives.mjs darwin arm64   -> build/natives/audify-darwin-arm64
//   node scripts/fetch-natives.mjs win32 x64      -> build/natives/audify-win32-x64
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const platform = process.argv[2] || 'darwin';
const arch = process.argv[3] || 'arm64';
const require = createRequire(import.meta.url);
const dir = path.resolve('build', 'natives', `audify-${platform}-${arch}`);
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
copyFileSync(require.resolve('audify/package.json'), path.join(dir, 'package.json'));
const bin = require.resolve('prebuild-install/bin.js');
const r = spawnSync(process.execPath, [bin, '-r', 'napi', '--platform', platform, '--arch', arch], { cwd: dir, stdio: 'inherit' });
if (r.status) process.exit(r.status);
console.log(`audify : binaire ${platform} ${arch} prêt dans ${dir}`);
