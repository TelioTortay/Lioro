// Rendu d'une icône SVG en PNG à plusieurs tailles (canvas avec transparence), lancé par make-icon.mjs :
//   electron render-icon.cjs <fichier.svg> <dossier> <préfixe>  ->  <dossier>/<préfixe>-<taille>.png
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const [svgFile, outDir, prefix] = process.argv.slice(-3);
const SIZES = [16, 24, 32, 48, 64, 128, 256, 512, 1024];

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
  await win.loadURL('data:text/html,<html><body></body></html>');
  const svg = fs.readFileSync(svgFile, 'utf8');
  const urls = await win.webContents.executeJavaScript(`(async () => {
    const img = new Image();
    img.src = 'data:image/svg+xml;base64,' + ${JSON.stringify(Buffer.from(svg).toString('base64'))};
    await img.decode();
    const out = {};
    for (const s of ${JSON.stringify(SIZES)}) {
      const c = document.createElement('canvas');
      c.width = c.height = s;
      const g = c.getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.drawImage(img, 0, 0, s, s);
      out[s] = c.toDataURL('image/png');
    }
    return out;
  })()`);
  for (const s of SIZES) fs.writeFileSync(path.join(outDir, `${prefix}-${s}.png`), Buffer.from(urls[s].split(',')[1], 'base64'));
  app.quit();
});
