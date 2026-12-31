// Images de l'installeur Windows (build/nsis/*.bmp), dans l'esprit de la fenêtre du .dmg : fond sombre, waveform et
// tête de lecture du logo.
//   npx electron scripts/make-installer-images.cjs
// Tailles imposées par NSIS (pixels) : 164 × 314 pour les pages d'accueil et de fin, 150 × 57 pour le bandeau. Rendu en
// 4x puis réduit par moyenne ; le résultat est versionné.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'build/nsis');
const BG = '#0b0b0d'; // le même que MUI_BGCOLOR (build/installer.nsh)
const SCALE = 4;

/** Demi-hauteur (0..1) de la waveform au point t (0..1) : quelques bosses, qui s'éteignent aux deux bouts. */
const level = (t) => {
  const v = 0.46 + 0.3 * Math.sin(t * 9 + 1.5) + 0.17 * Math.sin(t * 23 + 3.4) + 0.1 * Math.sin(t * 51 + 2.3);
  return Math.pow(Math.sin(Math.PI * t), 0.6) * Math.max(0.08, v);
};
const wave = (x0, x1, y, amp) => {
  const p = [];
  for (let x = x0; x <= x1; x++) p.push([x, Math.max(0.7, amp * level((x - x0 + 1) / (x1 - x0 + 2)))]);
  return [...p.map(([x, h]) => `${x},${y - h}`), ...p.reverse().map(([x, h]) => `${x},${y + h}`)].join(' ');
};
const cue = (x, y, bottom, s, color, w) => `<path d="M${x - s} ${y}h${2 * s}l${-s} ${s * 1.5}z" fill="${color}"/><rect x="${x - w / 2}" y="${y}" width="${w}" height="${bottom - y}" fill="${color}"/>`;

/** Waveform sur toute la largeur : jouée en violet à gauche de la tête, à venir en gris à droite, une cue de chaque côté. */
const strip = (w, y, amp, head, k) => `
  <clipPath id="l"><rect width="${head}" height="999"/></clipPath><clipPath id="r"><rect x="${head}" width="999" height="999"/></clipPath>
  <g clip-path="url(#l)"><polygon points="${wave(-6, w + 6, y, amp)}" fill="#3a2f8f"/><polygon points="${wave(-6, w + 6, y, amp * 0.56)}" fill="#8f7bff"/></g>
  <g clip-path="url(#r)"><polygon points="${wave(-6, w + 6, y, amp)}" fill="#2b2b33"/><polygon points="${wave(-6, w + 6, y, amp * 0.56)}" fill="#5c5c69"/></g>
  ${cue(Math.round(head - 46 * k) + 0.5, y - amp * 1.02, y + amp * 0.98, 4 * k, '#ef4444', 1)}${cue(Math.round(head + 40 * k) + 0.5, y - amp * 1.02, y + amp * 0.98, 4 * k, '#38bdf8', 1)}
  ${cue(head, y - amp * 1.62, y + amp * 1.3, 9 * k, '#ffffff', 2)}`;

const svg = (w, h, body) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="${BG}"/>${body}</svg>`;
const IMAGES = {
  sidebar: [164, 314, `<text x="20" y="46" font-family="Archivo" font-weight="800" font-size="25" letter-spacing="-.6" style="font-stretch:112%" fill="#fff">Lioro</text>${strip(164, 206, 44, 84, 1)}`],
  header: [150, 57, strip(150, 31, 12, 86, 0.6)],
};

/** BMP 24 bits, sans compression (le seul format que NSIS lit à coup sûr). `px` : BGRA de Chromium, en SCALE. */
function bmp(px, w, h) {
  const row = Math.ceil((w * 3) / 4) * 4;
  const b = Buffer.alloc(54 + row * h);
  b.write('BM');
  b.writeUInt32LE(b.length, 2);
  b.writeUInt32LE(54, 10);
  b.writeUInt32LE(40, 14);
  b.writeInt32LE(w, 18);
  b.writeInt32LE(h, 22);
  b.writeUInt16LE(1, 26);
  b.writeUInt16LE(24, 28);
  b.writeUInt32LE(row * h, 34);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      for (let c = 0; c < 3; c++) {
        let v = 0;
        for (let j = 0; j < SCALE; j++) for (let i = 0; i < SCALE; i++) v += px[((y * SCALE + j) * w * SCALE + x * SCALE + i) * 4 + c];
        b[54 + (h - 1 - y) * row + x * 3 + c] = Math.round(v / SCALE ** 2);
      }
  return b;
}

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'lioro-images-')));
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('force-color-profile', 'srgb');
app.whenReady().then(async () => {
  const font = fs.readFileSync(path.join(ROOT, 'src/web/fonts/archivo-latin.woff2')).toString('base64');
  const b = new BrowserWindow({ show: false });
  await b.loadURL('data:text/html,');
  for (const [name, [w, h, body]] of Object.entries(IMAGES)) {
    const html = `<style>@font-face{font-family:Archivo;font-weight:100 900;font-stretch:62% 125%;src:url(data:font/woff2;base64,${font})}</style>${svg(w, h, body)}`;
    const px = await b.webContents.executeJavaScript(`(async () => {
      const html = ${JSON.stringify(html)};
      const style = html.slice(0, html.indexOf('</style>') + 8), svg = html.slice(style.length);
      const im = new Image();
      im.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg.replace('>', '>' + style));
      await im.decode();
      const c = new OffscreenCanvas(${w * SCALE}, ${h * SCALE}), g = c.getContext('2d');
      g.drawImage(im, 0, 0, c.width, c.height);
      await new Promise((r) => setTimeout(r, 300));
      g.drawImage(im, 0, 0, c.width, c.height);
      const d = g.getImageData(0, 0, c.width, c.height).data;
      for (let i = 0; i < d.length; i += 4) [d[i], d[i + 2]] = [d[i + 2], d[i]];
      return new Uint8Array(d.buffer);
    })()`);
    fs.writeFileSync(path.join(OUT, `${name}.bmp`), bmp(px, w, h));
  }
  app.exit(0);
}).catch((e) => { console.error(e); app.exit(1); });
