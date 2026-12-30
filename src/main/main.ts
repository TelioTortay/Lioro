// Application Electron : fenêtre, menus, fichiers de show, cache des médias, et processus audio isolé.

import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, powerSaveBlocker, shell, utilityProcess, type MenuItem, type MenuItemConstructorOptions, type UtilityProcess } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import pkg from '../../package.json';
import type { InitData, MenuAction, MenuNode, SaveResult } from '../shared/api';
import { mergeSettings, newShow, sanitizeShow } from '../shared/defaults';
import { detectLang, type Lang, setLang, T } from '../shared/i18n';
import { msg, raw } from '../shared/i18n/messages';
import type { FromAudio, ToAudio } from '../shared/ipc';
import { effectiveAudio, type AudioDevice, type EngineTrack, type LtcAnalysis, type Settings, type Show, type Track } from '../shared/types';
import { analyzeLtc } from '../audio/ltc';
import { formatTc, framesToTc } from '../shared/timecode';
import { listInterfaces } from '../audio/netifaces';
import { OscInput } from './control';
import { AUDIO_EXTS, matchAudioFiles } from '../shared/cuecsv';
import { collectShow, cuesCsv, cuesHtml, resolveMoved, safeFileName } from './files';
import { MediaCache } from './media';
import { slicePeaks } from '../shared/peaks';
import { WebServer } from './web';

const APP_NAME = 'Lioro';
app.setName(APP_NAME);
// LIORO_APPDATA : essais seulement (dossier de données séparé)
const DATA = path.join(process.env.LIORO_APPDATA || app.getPath('appData'), APP_NAME);
app.setPath('userData', DATA);
fs.mkdirSync(DATA, { recursive: true });
// une seule instance (par dossier de données) : un show ouvert par double-clic alors que Lioro tourne déjà
// arrive dans la fenêtre existante (« second-instance ») au lieu de lancer un second moteur audio
if (!app.requestSingleInstanceLock()) app.exit(0);

const SETTINGS_FILE = path.join(DATA, 'settings.json');
const UNTITLED_FILE = path.join(DATA, 'Sans titre.lioro');
const cache = new MediaCache(path.join(DATA, 'cache'));

let win: BrowserWindow | null = null;
/** Dernier show connu (enregistrements de la page) : pour la page web. */
let currentShow: Show | null = null;
const web = new WebServer(
  path.join(__dirname, '..', 'web'),
  pkg.version,
  (id) => {
    const t = currentShow?.tracks.find((x) => x.id === id);
    const info = t?.media ? cache.info(t.media, settings.audio.sampleRate) : null;
    return info?.peaks ? { data: info.peaks, pps: info.pps } : null;
  },
  (s) => win?.webContents.send('web', s),
);
const oscIn = new OscInput(
  (c) => win?.webContents.send('control', c),
  (s) => win?.webContents.send('control-status', s),
);
function publishShow(show: Show): void {
  currentShow = show;
  web.setShow(show, settings);
}
let audio: UtilityProcess | null = null;
let devices: AudioDevice[] = [];
let devicesWaiters: ((d: AudioDevice[]) => void)[] = [];
let showPath: string | null = null;
let pendingOpen: string | null = null;

// ---------------------------------------------------------------- réglages

function loadSettings(): Settings {
  try {
    return mergeSettings(JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')));
  } catch {
    return mergeSettings(null);
  }
}
let settings = loadSettings();

/** Langue du système (connue une fois l'app prête). */
let systemLang: Lang = 'en';
/** Menus et dialogues dans la langue des réglages. */
function applyLang(): void {
  setLang(settings.ui.language === 'auto' ? systemLang : settings.ui.language);
  buildMenu();
}

let settingsTimer: NodeJS.Timeout | null = null;
function saveSettingsSoon(): void {
  if (settingsTimer) clearTimeout(settingsTimer);
  settingsTimer = setTimeout(() => writeJsonAtomic(SETTINGS_FILE, settings), 400);
}

function writeJsonAtomic(file: string, data: unknown): void {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

// ---------------------------------------------------------------- processus audio

function toAudio(m: ToAudio): void {
  audio?.postMessage(m);
}

function startAudio(): void {
  audio = utilityProcess.fork(path.join(__dirname, '..', 'audio', 'process.js'), [], { serviceName: 'Lioro Audio', stdio: 'inherit' });
  audio.on('message', (m: FromAudio) => {
    switch (m.t) {
      case 'status':
        win?.webContents.send('status', m.status);
        web.setTransport(m.status.transport);
        break;
      case 'devices':
        devices = m.devices;
        devicesWaiters.forEach((w) => w(devices));
        devicesWaiters = [];
        break;
      case 'ended':
        win?.webContents.send('ended', m.trackId);
        break;
      case 'log':
        console.log('[audio]', m.message);
        break;
    }
  });
  audio.on('exit', (code) => {
    console.error(`[audio] processus terminé (${code})`);
    audio = null;
    // relance : on ne laisse jamais le show sans moteur
    if (!quitting) setTimeout(() => {
      startAudio();
      toAudio({ t: 'settings', settings });
      if (lastTrack) toAudio({ t: 'track', track: lastTrack });
    }, 500);
  });
  toAudio({ t: 'settings', settings });
}

function refreshDevices(): Promise<AudioDevice[]> {
  return new Promise((resolve) => {
    devicesWaiters.push(resolve);
    toAudio({ t: 'devices' });
    setTimeout(() => resolve(devices), 4000);
  });
}

let lastTrack: EngineTrack | null = null;
function engineTrack(t: (Track & { oscCues?: EngineTrack['oscCues'] }) | null): EngineTrack | null {
  if (!t) return null;
  return {
    id: t.id,
    pcmPath: t.media ? cache.pcmPath(t.media, settings.audio.sampleRate) : null,
    duration: t.duration,
    tcStart: t.tcStart,
    fps: t.fps,
    preRoll: t.preRoll,
    audio: effectiveAudio(t),
    oscCues: Array.isArray(t.oscCues) ? t.oscCues : [],
    tempo: t.tempo ?? null,
  };
}

// ---------------------------------------------------------------- shows

/** Lit un show ; ses médias déplacés à côté de lui (dossier rassemblé, copié sur un autre poste) sont retrouvés. */
function readShow(file: string): Show {
  return resolveMoved(sanitizeShow(JSON.parse(fs.readFileSync(file, 'utf8'))), file).show;
}

function rememberShow(file: string | null): void {
  showPath = file;
  settings.lastShow = file;
  if (file) settings.recentShows = [file, ...settings.recentShows.filter((f) => f !== file)].slice(0, 10);
  saveSettingsSoon();
  buildMenu();
}

function initialShow(): Show {
  for (const file of [pendingOpen, settings.lastShow]) {
    if (!file) continue;
    try {
      const show = readShow(file);
      rememberShow(file);
      return show;
    } catch {
      /* fichier déplacé ou illisible */
    }
  }
  showPath = null;
  try {
    return readShow(UNTITLED_FILE);
  } catch {
    return newShow();
  }
}

async function openShowFile(file?: string): Promise<{ show: Show; path: string } | null> {
  if (!file) {
    const r = await dialog.showOpenDialog(win!, { title: T.dialog.openShow, filters: [{ name: T.dialog.showFile, extensions: ['lioro'] }], properties: ['openFile'] });
    if (r.canceled || !r.filePaths[0]) return null;
    file = r.filePaths[0];
  }
  try {
    const show = readShow(file);
    rememberShow(file);
    publishShow(show);
    return { show, path: file };
  } catch (e) {
    await dialog.showMessageBox(win!, { type: 'error', message: T.dialog.openFailed, detail: (e as Error).message });
    return null;
  }
}

// ---------------------------------------------------------------- menus

function sendMenu(a: MenuAction): void {
  win?.webContents.send('menu', a);
}

function buildMenu(): void {
  const m = T.menu;
  const isMac = process.platform === 'darwin';
  const recent: MenuItemConstructorOptions[] = settings.recentShows.length
    ? settings.recentShows.map((f) => ({ label: path.basename(f, '.lioro'), sublabel: f, click: () => sendMenu(`recent:${f}`) }))
    : [{ label: m.none, enabled: false }];
  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: APP_NAME,
            submenu: [
              { label: m.about(APP_NAME), click: () => sendMenu('about') },
              { type: 'separator' as const },
              { label: m.settings, accelerator: 'Cmd+,', click: () => sendMenu('settings') },
              { type: 'separator' as const },
              { role: 'hide' as const, label: m.hide(APP_NAME) },
              { role: 'hideOthers' as const, label: m.hideOthers },
              { role: 'unhide' as const, label: m.unhide },
              { type: 'separator' as const },
              { role: 'quit' as const, label: m.quitApp(APP_NAME) },
            ],
          },
        ]
      : []),
    {
      label: m.file,
      submenu: [
        { label: m.newShow, accelerator: 'CmdOrCtrl+N', click: () => sendMenu('new') },
        { label: m.open, accelerator: 'CmdOrCtrl+O', click: () => sendMenu('open') },
        { label: m.recent, submenu: recent },
        { type: 'separator' },
        { label: m.save, accelerator: 'CmdOrCtrl+S', click: () => sendMenu('save') },
        { label: m.saveAs, accelerator: 'Shift+CmdOrCtrl+S', click: () => sendMenu('saveAs') },
        { type: 'separator' },
        { label: m.addTracks, accelerator: 'CmdOrCtrl+Shift+A', click: () => sendMenu('addTrack') },
        { type: 'separator' },
        { label: m.collect, click: () => sendMenu('collect') },
        {
          label: m.exportCues,
          submenu: [
            { label: m.pdf, accelerator: 'CmdOrCtrl+P', click: () => sendMenu('exportPdf') },
            { label: m.csv, click: () => sendMenu('exportCsv') },
          ],
        },
        { label: m.importCsv, click: () => sendMenu('importCsv') },
        ...(!isMac ? [{ type: 'separator' as const }, { label: m.settings, accelerator: 'Ctrl+,', click: () => sendMenu('settings') }, { role: 'quit' as const, label: m.quit }] : []),
      ],
    },
    {
      label: m.edit,
      submenu: [
        // annuler / rétablir : gérés par la page (show) ; dans un champ texte, le navigateur s'en charge
        { label: m.undo, accelerator: 'CmdOrCtrl+Z', click: () => sendMenu('undo') },
        { label: m.redo, accelerator: 'Shift+CmdOrCtrl+Z', click: () => sendMenu('redo') },
        { type: 'separator' },
        { label: m.cueTypes, accelerator: 'CmdOrCtrl+T', click: () => sendMenu('cueTypes') },
        { type: 'separator' },
        { role: 'cut', label: m.cut, accelerator: 'CmdOrCtrl+X' },
        { role: 'copy', label: m.copy, accelerator: 'CmdOrCtrl+C' },
        { role: 'paste', label: m.paste, accelerator: 'CmdOrCtrl+V' },
        { role: 'selectAll', label: m.selectAll, accelerator: 'CmdOrCtrl+A' },
      ],
    },
    {
      label: m.view,
      submenu: [
        { role: 'togglefullscreen', label: m.fullscreen, ...(isMac ? {} : { accelerator: 'F11' }) },
        { role: 'resetZoom', label: m.actualSize, accelerator: 'CmdOrCtrl+0' },
        { role: 'zoomIn', label: m.zoomIn, accelerator: 'CmdOrCtrl+Plus' },
        { role: 'zoomOut', label: m.zoomOut, accelerator: 'CmdOrCtrl+-' },
        ...(app.isPackaged
          ? []
          : [
              { type: 'separator' as const },
              { role: 'toggleDevTools' as const, label: m.devTools, accelerator: isMac ? 'Alt+Cmd+I' : 'Ctrl+Shift+I' },
              { role: 'reload' as const, label: m.reload, accelerator: 'CmdOrCtrl+R' },
            ]),
      ],
    },
    // Windows : réduire / agrandir / fermer sont dans la barre du haut, pas de menu Fenêtre
    ...(isMac ? [
          {
            role: 'window' as const,
            label: m.window,
            submenu: [
              { role: 'minimize' as const, label: m.minimize },
              { role: 'zoom' as const, label: m.zoomWindow },
              { type: 'separator' as const },
              { role: 'front' as const, label: m.front },
            ],
          },
        ] : [{ label: m.help, submenu: [{ label: m.about(APP_NAME), click: () => sendMenu('about') }] }]),
  ];
  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
  // Windows : menus et raccourcis assurés par la page seule (pas de double déclenchement d'un raccourci)
  if (!isMac) win?.removeMenu();
  menuItems = [];
  menuNodes = toNodes(menu.items);
  win?.webContents.send('menu-tree', menuNodes);
}

// ---------------------------------------------------------------- menus dessinés par la page (Windows)

/** Éléments des menus, par id (pour `menu:run`), et leur arbre envoyé à la page. */
let menuItems: MenuItem[] = [];
let menuNodes: MenuNode[] = [];

/** Raccourci envoyé à la page (Windows) : « Ctrl+Shift+A », modificateurs dans cet ordre. */
function accelLabel(a: string): string {
  const parts = a.split(/\+(?!$)/);
  const key = parts.pop()!;
  const mods = new Set(parts.map((k) => ({ CmdOrCtrl: 'Ctrl', CommandOrControl: 'Ctrl', Control: 'Ctrl' })[k] ?? k));
  return [...['Ctrl', 'Shift', 'Alt'].filter((m) => mods.has(m)), key === '+' ? 'Plus' : key].join('+');
}

function toNodes(items: MenuItem[]): MenuNode[] {
  const out: MenuNode[] = [];
  for (const it of items) {
    if (!it.visible) continue;
    if (it.type === 'separator') {
      if (out.length && out[out.length - 1].kind !== 'sep') out.push({ kind: 'sep' });
    } else if (it.submenu) out.push({ kind: 'sub', label: it.label, items: toNodes(it.submenu.items) });
    else {
      out.push({ kind: 'item', id: menuItems.length, label: it.label, accel: typeof it.accelerator === 'string' ? accelLabel(it.accelerator) : undefined, enabled: it.enabled });
      menuItems.push(it);
    }
  }
  while (out.length && out[out.length - 1].kind === 'sep') out.pop();
  return out;
}

ipcMain.handle('menu:tree', () => menuNodes);
ipcMain.on('menu:run', (_e, id: number) => {
  const it = menuItems[id];
  // click d'un élément de menu : son action, ou son rôle (couper, zoom, plein écran, quitter…)
  if (it?.enabled && win) it.click(undefined, win, win.webContents);
});

// ---------------------------------------------------------------- IPC

ipcMain.handle('init', async (): Promise<InitData> => {
  const show = initialShow();
  publishShow(show);
  return {
    settings,
    show,
    showPath,
    systemLang,
    platform: process.platform,
    version: pkg.version,
    versions: { electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node },
    // liste des interfaces audio : demandée par la page juste après, sans retarder l'affichage
    devices,
    interfaces: listInterfaces(),
    web: web.status,
    control: oscIn.status,
  };
});

ipcMain.on('settings', (_e, s: Settings) => {
  const rateChanged = s.audio.sampleRate !== settings.audio.sampleRate;
  const langChanged = s.ui.language !== settings.ui.language;
  settings = { ...s, lastShow: settings.lastShow, recentShows: settings.recentShows };
  saveSettingsSoon();
  if (langChanged) applyLang();
  toAudio({ t: 'settings', settings });
  void web.apply(settings);
  oscIn.apply(settings);
  if (currentShow) web.setShow(currentShow, settings);
  // autre taux d'échantillonnage : le cache du morceau ne correspond plus, l'interface le redécode
  if (rateChanged && lastTrack) toAudio({ t: 'track', track: null });
});

ipcMain.handle('show:save', (_e, show: Show): SaveResult => {
  publishShow(show);
  // dossier du show supprimé ou déplacé pendant qu'il est ouvert : on ne le recrée pas ; le show redevient
  // « non enregistré » et ses modifications sont gardées dans la sauvegarde du show sans nom
  if (showPath && !fs.existsSync(path.dirname(showPath))) {
    const lost = showPath;
    rememberShow(null);
    try {
      writeJsonAtomic(UNTITLED_FILE, show);
    } catch {
      // rien de mieux à faire : le show reste en mémoire
    }
    return { lost };
  }
  try {
    writeJsonAtomic(showPath ?? UNTITLED_FILE, show);
    return {};
  } catch (e) {
    return { error: (e as Error).message };
  }
});

ipcMain.handle('show:saveAs', async (_e, show: Show) => {
  const r = await dialog.showSaveDialog(win!, {
    title: T.dialog.saveShow,
    defaultPath: showPath ?? path.join(app.getPath('documents'), `${safeFileName(show.name)}.lioro`),
    filters: [{ name: T.dialog.showFile, extensions: ['lioro'] }],
  });
  if (r.canceled || !r.filePath) return null;
  writeJsonAtomic(r.filePath, { ...show, name: path.basename(r.filePath, '.lioro') });
  rememberShow(r.filePath);
  return r.filePath;
});

ipcMain.handle('show:open', (_e, file?: string) => openShowFile(file));

ipcMain.handle('show:new', () => {
  rememberShow(null);
  const show = newShow();
  publishShow(show);
  writeJsonAtomic(UNTITLED_FILE, show);
  return { show, path: null };
});


const VIDEO_EXT = ['mp4', 'mov', 'm4v', 'webm', 'mkv'];

ipcMain.handle('media:pick', async (_e, multi: boolean, kind: 'audio' | 'video' = 'audio') => {
  const r = await dialog.showOpenDialog(win!, {
    title: kind === 'video' ? T.dialog.pickVideo : T.dialog.pickAudio,
    filters: [kind === 'video' ? { name: T.dialog.video, extensions: VIDEO_EXT } : { name: T.dialog.audio, extensions: AUDIO_EXTS }],
    properties: multi ? ['openFile', 'multiSelections'] : ['openFile'],
  });
  return r.canceled ? [] : r.filePaths;
});

// LTC enregistré dans un canal du média, ou dans un fichier séparé (lu sur le PCM en cache)
const ltcResults = new Map<string, LtcAnalysis>();
ipcMain.handle('media:ltc', async (_e, file: string, channel: 'left' | 'right' | 'auto'): Promise<LtcAnalysis> => {
  const pcmPath = cache.pcmPath(file, settings.audio.sampleRate);
  if (!pcmPath) return { ok: false, message: msg('media.notDecoded') };
  const key = `${pcmPath}|${channel}`;
  const known = ltcResults.get(key);
  if (known) return known;
  try {
    const b = await fs.promises.readFile(pcmPath);
    const pcm = new Float32Array(b.buffer, b.byteOffset, b.byteLength >> 2);
    const read = (ch: 'left' | 'right'): LtcAnalysis => {
      const fit = analyzeLtc(pcm, settings.audio.sampleRate, 2, ch === 'left' ? 0 : 1);
      return fit.ok
        ? {
            ok: true,
            message: fit.message,
            fps: fit.fps,
            tcStart: formatTc(framesToTc(fit.startFrame!, fit.fps!), fit.fps!),
            frames: fit.frames,
            breaks: fit.breaks,
            phaseMs: (fit.phase! / (fit.fps! === 29.97 ? 30000 / 1001 : fit.fps!)) * 1000,
            channel: ch,
          }
        : { ok: false, message: fit.message };
    };
    let r = read(channel === 'right' ? 'right' : 'left');
    if (!r.ok && channel === 'auto') {
      const right = read('right');
      if (right.ok) r = right;
    }
    ltcResults.set(key, r);
    return r;
  } catch (e) {
    return { ok: false, message: raw((e as Error).message) };
  }
});

// waveform détaillée d'une vue zoomée : lue dans le PCM en cache (stéréo float32 entrelacé)
ipcMain.handle('media:detail', async (_e, file: string, t0: number, t1: number, cols: number) => {
  const pcmPath = cache.pcmPath(file, settings.audio.sampleRate);
  if (!pcmPath || !(t1 > t0) || !(cols >= 1)) return null;
  const sr = settings.audio.sampleRate;
  const step = ((t1 - t0) * sr) / cols; // échantillons par tranche
  const total = (await fs.promises.stat(pcmPath)).size >> 3;
  const a = Math.max(0, Math.floor(t0 * sr));
  const b = Math.min(total, Math.ceil(t1 * sr));
  if (b <= a || step <= 0) return null;
  const fh = await fs.promises.open(pcmPath, 'r');
  try {
    const buf = Buffer.alloc((b - a) * 8);
    await fh.read(buf, 0, buf.length, a * 8);
    const pcm = new Float32Array(buf.buffer, buf.byteOffset, buf.length >> 2);
    // fenêtre d'au moins 0,5 ms par tranche : au zoom maximal, des niveaux nets mais lisibles (1 ms : flou ; 0,25 ms : bruit)
    return { peaks: slicePeaks(pcm, pcm, 2, 0, 1, b - a, step, sr / 2000), pps: sr / step, origin: a / sr };
  } finally {
    await fh.close();
  }
});

ipcMain.handle('media:info', (_e, file: string) => cache.info(file, settings.audio.sampleRate));

ipcMain.handle('media:read', async (_e, file: string) => {
  const b = await fs.promises.readFile(file);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
});

ipcMain.handle('media:store', (_e, file: string, pcm: Float32Array, peaks: Int8Array, duration: number) => {
  cache.store(file, settings.audio.sampleRate, pcm, peaks, duration);
});

ipcMain.handle('media:videoPeaks', (_e, file: string) => cache.videoPeaks(file));

ipcMain.handle('media:storeVideoPeaks', (_e, file: string, peaks: Int8Array, duration: number) => {
  cache.storeVideoPeaks(file, peaks, duration);
});

ipcMain.on('track', (_e, t: (Track & { oscCues?: EngineTrack['oscCues'] }) | null) => {
  lastTrack = engineTrack(t);
  toAudio({ t: 'track', track: lastTrack });
});

ipcMain.on('engine', (_e, cmd: ToAudio) => {
  if (cmd.t !== 'quit' && cmd.t !== 'settings' && cmd.t !== 'track') toAudio(cmd);
});

ipcMain.handle('devices', async () => ({ devices: await refreshDevices(), interfaces: listInterfaces() }));

ipcMain.on('reveal', (_e, file: string) => shell.showItemInFolder(file));
ipcMain.on('open-external', (_e, url: string) => {
  if (/^https?:\/\//.test(url)) void shell.openExternal(url);
});
ipcMain.on('copy', (_e, text: string) => clipboard.writeText(String(text)));

ipcMain.handle('media:exists', (_e, paths: string[]) => paths.map((p) => typeof p === 'string' && fs.existsSync(p)));

ipcMain.handle('show:collect', async (_e, show: Show) => {
  const r = await dialog.showOpenDialog(win!, {
    title: T.dialog.collect,
    message: T.dialog.collectWhere,
    buttonLabel: T.dialog.collectHere,
    properties: ['openDirectory', 'createDirectory'],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  const dest = path.join(r.filePaths[0], safeFileName(show.name));
  try {
    const out = await collectShow(show, dest);
    shell.showItemInFolder(out.file);
    return out;
  } catch (e) {
    await dialog.showMessageBox(win!, { type: 'error', message: T.dialog.collectFailed, detail: (e as Error).message });
    return null;
  }
});

/** PDF de la liste des cues (rendu par une fenêtre cachée). */
async function cuesPdf(show: Show): Promise<Buffer> {
  const w = new BrowserWindow({ show: false, webPreferences: { javascript: false } });
  try {
    await w.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(cuesHtml(show))}`);
    return await w.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true });
  } finally {
    w.destroy();
  }
}

ipcMain.handle('cues:export', async (_e, show: Show, format: 'csv' | 'pdf') => {
  const r = await dialog.showSaveDialog(win!, {
    title: format === 'pdf' ? T.dialog.exportPdf : T.dialog.exportCsv,
    defaultPath: path.join(showPath ? path.dirname(showPath) : app.getPath('documents'), `${safeFileName(show.name)} - cues.${format}`),
    filters: [format === 'pdf' ? { name: 'PDF', extensions: ['pdf'] } : { name: 'CSV', extensions: ['csv'] }],
  });
  if (r.canceled || !r.filePath) return null;
  try {
    await fs.promises.writeFile(r.filePath, format === 'pdf' ? await cuesPdf(show) : cuesCsv(show));
    shell.showItemInFolder(r.filePath);
    return r.filePath;
  } catch (e) {
    await dialog.showMessageBox(win!, { type: 'error', message: T.dialog.exportFailed, detail: (e as Error).message });
    return null;
  }
});

ipcMain.handle('cues:pickCsv', async () => {
  const r = await dialog.showOpenDialog(win!, { title: T.dialog.importCsv, filters: [{ name: 'CSV', extensions: ['csv', 'txt', 'tsv'] }], properties: ['openFile'] });
  if (r.canceled || !r.filePaths[0]) return null;
  const b = await fs.promises.readFile(r.filePaths[0]);
  // UTF-8 (avec ou sans BOM), sinon Windows-1252 (Excel en français)
  let text = b.toString('utf8');
  if (text.includes('\ufffd')) text = new TextDecoder('windows-1252').decode(b);
  return { name: path.basename(r.filePaths[0]), text };
});

ipcMain.handle('confirm', async (_e, message: string, detail?: string) => {
  const r = await dialog.showMessageBox(win!, { type: 'question', buttons: [T.cancel, T.ok], defaultId: 1, cancelId: 0, message, detail });
  return r.response === 1;
});

ipcMain.handle('media:findAudio', (_e, dir: string, names: string[]) => {
  try {
    return matchAudioFiles(fs.readdirSync(dir), names).map((f) => (f ? path.join(dir, f) : null));
  } catch {
    return names.map(() => null);
  }
});

ipcMain.handle('choose', async (_e, message: string, detail: string, buttons: string[]) => {
  const r = await dialog.showMessageBox(win!, { type: 'question', buttons, defaultId: 0, cancelId: buttons.length - 1, message, detail });
  return r.response;
});

ipcMain.on('title', (_e, title: string, edited: boolean) => {
  if (!win) return;
  win.setTitle(title);
  win.setDocumentEdited(edited);
  if (showPath && process.platform === 'darwin') win.setRepresentedFilename(showPath);
});

// ---------------------------------------------------------------- fenêtre

let quitting = false;

function createWindow(): void {
  win = new BrowserWindow({
    width: 1480,
    height: 900,
    minWidth: 1040,
    minHeight: 620,
    backgroundColor: '#050507',
    title: APP_NAME,
    // pas de barre de titre : la barre du haut de Lioro accueille les boutons de fenêtre (comme dans Arielo)
    ...(process.platform === 'win32'
      ? { titleBarStyle: 'hidden' as const, titleBarOverlay: { color: '#050507', symbolColor: '#c9c9d1', height: 48 } }
      : process.platform === 'darwin'
        ? { titleBarStyle: 'hidden' as const, trafficLightPosition: { x: 18, y: 17 } }
        : {}),
    icon: path.join(__dirname, '..', 'web', 'icon.png'),
    webPreferences: { backgroundThrottling: false, preload: path.join(__dirname, 'preload.js') },
  });
  // Windows : pas de barre de menus native ; la page dessine la sienne et gère les raccourcis
  if (process.platform === 'win32') win.removeMenu();
  const sendFullscreen = () => win?.webContents.send('fullscreen', win.isFullScreen());
  win.on('enter-full-screen', sendFullscreen);
  win.on('leave-full-screen', sendFullscreen);
  win.webContents.on('did-finish-load', sendFullscreen);
  // un fichier lâché hors d'une zone de dépôt ne doit pas faire naviguer la fenêtre
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.on('closed', () => (win = null));
  void win.loadFile(path.join(__dirname, '..', 'web', 'index.html'));
  // essais : capture de la fenêtre après quelques secondes (LIORO_SNAPSHOT=fichier.png), puis fermeture
  const snap = process.env.LIORO_SNAPSHOT;
  if (snap) {
    setTimeout(async () => {
      if (process.env.LIORO_SNAPSHOT_JS) await win?.webContents.executeJavaScript(process.env.LIORO_SNAPSHOT_JS).catch((e) => console.error(e));
      setTimeout(async () => {
        const img = await win!.webContents.capturePage();
        fs.writeFileSync(snap, img.toPNG());
        app.quit();
      }, Number(process.env.LIORO_SNAPSHOT_WAIT ?? 1500));
    }, Number(process.env.LIORO_SNAPSHOT_DELAY ?? 4000));
  }
}

// double-clic sur un .lioro (macOS : avant ou après le démarrage)
app.on('open-file', (e, file) => {
  e.preventDefault();
  if (win) sendMenu(`recent:${file}`);
  else pendingOpen = file;
});
// Windows : fichier passé en argument
const showArg = (argv: string[]) => argv.slice(1).find((a) => a.toLowerCase().endsWith('.lioro') && fs.existsSync(a));
const argFile = showArg(process.argv);
if (argFile) pendingOpen = argFile;
// Lioro déjà ouvert : la fenêtre revient devant, avec le show double-cliqué (Windows : il arrive en argument)
app.on('second-instance', (_e, argv) => {
  const file = showArg(argv);
  if (!win) {
    if (file) pendingOpen = file;
    return;
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  if (file) sendMenu(`recent:${file}`);
});

app.whenReady().then(() => {
  // en show : pas de mise en veille de l'app (App Nap ralentirait les timers du timecode)
  powerSaveBlocker.start('prevent-app-suspension');
  systemLang = detectLang(app.getPreferredSystemLanguages());
  applyLang();
  // en développement, le Dock montrerait l'icône d'Electron
  if (process.platform === 'darwin' && !app.isPackaged) app.dock?.setIcon(path.join(__dirname, '..', 'web', 'icon.png'));
  startAudio();
  void web.apply(settings);
  oscIn.apply(settings);
  createWindow();
  app.on('activate', () => {
    if (!win) createWindow();
  });
});

app.on('before-quit', () => {
  quitting = true;
  toAudio({ t: 'quit' });
  void web.stop();
  oscIn.stop();
  if (settingsTimer) {
    clearTimeout(settingsTimer);
    writeJsonAtomic(SETTINGS_FILE, settings);
  }
});

app.on('window-all-closed', () => app.quit());
