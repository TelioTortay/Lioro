// Icônes de Lioro : SVG générés ici (source unique), puis PNG / .icns (macOS) / .ico (Windows) rendus par Electron.
//   node scripts/make-icon.mjs   ->  build/icon.svg, build/icon.png (1024), build/icon.icns, build/icon.ico (l'app)
//                                    build/lioro.svg, lioro.png, lioro.icns, lioro.ico (les fichiers de show .lioro ;
//                                    nom attendu par electron-builder pour l'extension « lioro »)
//
// Dessin : même gabarit qu'Arielo (carré arrondi sombre, 824 px dans 1024, halo violet), avec le motif de Lioro :
// un grand repère de cue (tête triangulaire, tige blanche) posé sur une waveform lissée, jouée en violet avant
// lui et grise après, entre deux petits repères aux couleurs des types de cue.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const out = path.resolve('build');
fs.mkdirSync(out, { recursive: true });

// ---- SVG ----
// waveform lissée (comme dans l'app) : enveloppe symétrique autour de y = 664
const W0 = 196, W1 = 828, WY = 664, STEM = 512;
const ampAt = (x) => {
  const u = (x - W0) / (W1 - W0);
  const win = Math.sin(Math.PI * u) ** 0.7; // fondu aux deux bouts
  const body = 0.55 + 0.25 * Math.sin(u * 19.0 + 0.6) + 0.15 * Math.sin(u * 41.0 + 1.3) + 0.1 * Math.sin(u * 7.0);
  return 8 + 136 * win * Math.max(0.12, body);
};
const pts = [];
for (let x = W0; x <= W1; x += 4) pts.push([x, ampAt(x)]);
const top = pts.map(([x, a], i) => `${i ? 'L' : 'M'}${x} ${(WY - a).toFixed(1)}`).join(' ');
const bot = pts.slice().reverse().map(([x, a]) => `L${x} ${(WY + a).toFixed(1)}`).join(' ');
const wave = `${top} ${bot} Z`;
// cœur (niveau moyen) : même forme, plus fine
const coreTop = pts.map(([x, a], i) => `${i ? 'L' : 'M'}${x} ${(WY - a * 0.55).toFixed(1)}`).join(' ');
const coreBot = pts.slice().reverse().map(([x, a]) => `L${x} ${(WY + a * 0.55).toFixed(1)}`).join(' ');
const core = `${coreTop} ${coreBot} Z`;

// repère de cue : tête triangulaire arrondie + tige
const head = (cx, y, w, h, fill, extra = '') =>
  `<path d="M${cx - w / 2} ${y} L${cx + w / 2} ${y} L${cx} ${y + h} Z" fill="${fill}" stroke="${fill}" stroke-width="${Math.round(w * 0.16)}" stroke-linejoin="round" ${extra}/>`;

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#1d1836"/>
      <stop offset="1" stop-color="#07060c"/>
    </linearGradient>
    <linearGradient id="rim" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#a48bff" stop-opacity="0.55"/>
      <stop offset="1" stop-color="#a48bff" stop-opacity="0.08"/>
    </linearGradient>
    <linearGradient id="cue" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ffffff"/>
      <stop offset="0.45" stop-color="#c2b2ff"/>
      <stop offset="1" stop-color="#7c5cff"/>
    </linearGradient>
    <linearGradient id="played" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#6d4aff"/>
      <stop offset="0.5" stop-color="#c2b2ff"/>
      <stop offset="1" stop-color="#6d4aff"/>
    </linearGradient>
    <linearGradient id="ahead" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#3a3a46"/>
      <stop offset="0.5" stop-color="#9a9aa8"/>
      <stop offset="1" stop-color="#3a3a46"/>
    </linearGradient>
    <radialGradient id="halo" cx="0.5" cy="0.42" r="0.55">
      <stop offset="0" stop-color="#7c5cff" stop-opacity="0.38"/>
      <stop offset="1" stop-color="#7c5cff" stop-opacity="0"/>
    </radialGradient>
    <clipPath id="left"><rect x="0" y="0" width="${STEM}" height="1024"/></clipPath>
    <clipPath id="right"><rect x="${STEM}" y="0" width="${1024 - STEM}" height="1024"/></clipPath>
    <filter id="glow" x="-50%" y="-50%" width="200%" height="200%">
      <feGaussianBlur stdDeviation="16"/>
    </filter>
    <filter id="shadow" x="-10%" y="-10%" width="120%" height="125%">
      <feDropShadow dx="0" dy="14" stdDeviation="18" flood-color="#000" flood-opacity="0.45"/>
    </filter>
  </defs>
  <g filter="url(#shadow)">
    <rect x="100" y="100" width="824" height="824" rx="185" fill="url(#bg)"/>
  </g>
  <rect x="100" y="100" width="824" height="824" rx="185" fill="url(#halo)"/>
  <rect x="101.5" y="101.5" width="821" height="821" rx="183.5" fill="none" stroke="url(#rim)" stroke-width="3"/>

  <!-- waveform : jouée (violet) avant le repère, à venir (gris) après -->
  <g clip-path="url(#left)">
    <path d="${wave}" fill="#7c5cff" opacity="0.35"/>
    <path d="${core}" fill="url(#played)"/>
  </g>
  <g clip-path="url(#right)">
    <path d="${wave}" fill="#9a9aa8" opacity="0.22"/>
    <path d="${core}" fill="url(#ahead)"/>
  </g>

  <!-- petits repères de cue (couleurs des types de l'app) -->
  <rect x="303" y="520" width="8" height="268" rx="4" fill="#ef4444" opacity="0.9"/>
  ${head(307, 488, 52, 40, '#ef4444')}
  <rect x="715" y="520" width="8" height="268" rx="4" fill="#38bdf8" opacity="0.9"/>
  ${head(719, 488, 52, 40, '#38bdf8')}

  <!-- grand repère : la cue en cours -->
  <rect x="${STEM - 9}" y="300" width="18" height="508" rx="9" fill="#ffffff" filter="url(#glow)" opacity="0.7"/>
  ${head(STEM, 226, 250, 190, '#a48bff', 'filter="url(#glow)" opacity="0.55"')}
  <rect x="${STEM - 7}" y="300" width="14" height="508" rx="7" fill="#ffffff"/>
  ${head(STEM, 226, 250, 190, 'url(#cue)')}
</svg>
`;

/** SVG -> <nom>.svg, <nom>.png (1024), <nom>.icns, <nom>.ico dans build/. */
function writeIcons(name, svgText) {
  fs.writeFileSync(path.join(out, `${name}.svg`), svgText);
  // ---- rendu PNG par Electron (canvas avec transparence) ----
  const electron = require('electron');
  const r = spawnSync(electron, [path.resolve('scripts', 'render-icon.cjs'), path.join(out, `${name}.svg`), out, name], { stdio: 'inherit' });
  if (r.status) process.exit(r.status);

  // ---- .icns (macOS) : entrées PNG ----
  // Pas d'icp4 / icp5 / icp6 (16, 32, 64 px) : macOS lit mal du PNG sous ces types et affiche les petites
  // icônes (Dock réduit, Finder en liste, menus) comme du bruit coloré. Il les calcule très bien à partir des
  // tailles « Retina » ic11 (16@2x) et ic12 (32@2x), et des grandes.
  const png = (s) => fs.readFileSync(path.join(out, `${name}-${s}.png`));
  const ICNS = [
    ['ic11', 32], ['ic12', 64], ['ic07', 128], ['ic13', 256], ['ic08', 256], ['ic14', 512], ['ic09', 512], ['ic10', 1024],
  ];
  const parts = ICNS.map(([type, s]) => {
    const data = png(s);
    const head = Buffer.alloc(8);
    head.write(type, 0, 'ascii');
    head.writeUInt32BE(data.length + 8, 4);
    return Buffer.concat([head, data]);
  });
  const icnsHead = Buffer.alloc(8);
  icnsHead.write('icns', 0, 'ascii');
  icnsHead.writeUInt32BE(8 + parts.reduce((s, p) => s + p.length, 0), 4);
  fs.writeFileSync(path.join(out, `${name}.icns`), Buffer.concat([icnsHead, ...parts]));

  // ---- .ico (Windows) : entrées PNG ----
  const ICO = [16, 24, 32, 48, 64, 128, 256];
  const images = ICO.map((s) => png(s));
  const dir = Buffer.alloc(6 + 16 * ICO.length);
  dir.writeUInt16LE(0, 0);
  dir.writeUInt16LE(1, 2);
  dir.writeUInt16LE(ICO.length, 4);
  let offset = dir.length;
  ICO.forEach((s, i) => {
    const o = 6 + i * 16;
    dir.writeUInt8(s >= 256 ? 0 : s, o);
    dir.writeUInt8(s >= 256 ? 0 : s, o + 1);
    dir.writeUInt16LE(1, o + 4);
    dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(images[i].length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += images[i].length;
  });
  fs.writeFileSync(path.join(out, `${name}.ico`), Buffer.concat([dir, ...images]));
  fs.copyFileSync(path.join(out, `${name}-1024.png`), path.join(out, `${name}.png`));
  for (const s of [16, 24, 32, 48, 64, 128, 256, 512, 1024]) fs.rmSync(path.join(out, `${name}-${s}.png`), { force: true });
  console.log(`build/${name}.svg, ${name}.png, ${name}.icns, ${name}.ico`);
}

// ---- fichier de show (.lioro) : page sombre à coin plié, motif de l'app réduit, « LIORO » en bas ----
// Page de 600 × 800 dans 1024 (proportions des icônes de document macOS), coin plié en haut à droite.
const PAGE = 'M262 112 H664 L812 260 V862 Q812 912 762 912 H262 Q212 912 212 862 V162 Q212 112 262 112 Z';
const FOLD = 'M664 112 V214 Q664 260 710 260 H812 Z';
const motif = svg.slice(svg.indexOf('<!-- waveform'), svg.lastIndexOf('</svg>'));
const docSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  ${svg.slice(svg.indexOf('<defs>'), svg.indexOf('</defs>'))}
    <linearGradient id="page" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#211b3d"/>
      <stop offset="1" stop-color="#0b0912"/>
    </linearGradient>
    <linearGradient id="fold" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#6b5aa8"/>
      <stop offset="1" stop-color="#c2b2ff"/>
    </linearGradient>
    <clipPath id="pageclip"><path d="${PAGE}"/></clipPath>
  </defs>
  <g filter="url(#shadow)"><path d="${PAGE}" fill="url(#page)"/></g>
  <g clip-path="url(#pageclip)">
    <rect x="0" y="0" width="1024" height="1024" fill="url(#halo)"/>
    <g transform="translate(512 470) scale(0.6) translate(-512 -517)">${motif}</g>
    <rect x="212" y="770" width="600" height="142" fill="#7c5cff" opacity="0.16"/>
    <text x="512" y="866" text-anchor="middle" font-family="-apple-system, 'SF Pro Display', 'Segoe UI', system-ui, sans-serif" font-size="92" font-weight="800" letter-spacing="10" fill="#c2b2ff">LIORO</text>
  </g>
  <path d="${PAGE}" fill="none" stroke="url(#rim)" stroke-width="4"/>
  <path d="${FOLD}" fill="url(#fold)"/>
</svg>
`;

writeIcons('icon', svg);
writeIcons('lioro', docSvg);
