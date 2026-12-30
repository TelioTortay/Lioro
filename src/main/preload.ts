// Pont entre la page et le processus principal (window.lioro).

import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { LioroApi } from '../shared/api';

const on = (ch: string) => (cb: (...a: any[]) => void) => {
  ipcRenderer.on(ch, (_e, ...a) => cb(...a));
};

const api: LioroApi = {
  platform: process.platform,
  init: () => ipcRenderer.invoke('init'),
  setSettings: (s) => ipcRenderer.send('settings', s),
  saveShow: (show) => ipcRenderer.invoke('show:save', show),
  saveShowAs: (show) => ipcRenderer.invoke('show:saveAs', show),
  openShow: (path) => ipcRenderer.invoke('show:open', path),
  newShow: () => ipcRenderer.invoke('show:new'),
  pickMedia: (multi, kind) => ipcRenderer.invoke('media:pick', multi, kind),
  analyzeLtc: (path, channel) => ipcRenderer.invoke('media:ltc', path, channel),
  fileUrl: (p) => {
    let s = p.replace(/\\/g, '/');
    if (!s.startsWith('/')) s = `/${s}`;
    return `file://${s.split('/').map(encodeURIComponent).join('/').replace(/^\/([A-Za-z])%3A/, '/$1:')}`;
  },
  pathForFile: (f) => webUtils.getPathForFile(f),
  mediaInfo: (path) => ipcRenderer.invoke('media:info', path),
  readMedia: (path) => ipcRenderer.invoke('media:read', path),
  detailPeaks: (path, t0, t1, cols) => ipcRenderer.invoke('media:detail', path, t0, t1, cols),
  storeDecoded: (path, pcm, peaks, duration) => ipcRenderer.invoke('media:store', path, pcm, peaks, duration),
  videoPeaks: (path) => ipcRenderer.invoke('media:videoPeaks', path),
  storeVideoPeaks: (path, peaks, duration) => ipcRenderer.invoke('media:storeVideoPeaks', path, peaks, duration),
  loadTrack: (t) => ipcRenderer.send('track', t),
  engine: (cmd) => ipcRenderer.send('engine', cmd),
  refreshDevices: () => ipcRenderer.invoke('devices'),
  reveal: (path) => ipcRenderer.send('reveal', path),
  confirm: (message, detail) => ipcRenderer.invoke('confirm', message, detail),
  choose: (message, detail, buttons) => ipcRenderer.invoke('choose', message, detail, buttons),
  findAudio: (dir, names) => ipcRenderer.invoke('media:findAudio', dir, names),
  setTitle: (title, edited) => ipcRenderer.send('title', title, edited),
  onStatus: on('status'),
  onEnded: on('ended'),
  onMenu: on('menu'),
  menuTree: () => ipcRenderer.invoke('menu:tree'),
  onMenuTree: on('menu-tree'),
  runMenu: (id) => ipcRenderer.send('menu:run', id),
  onFullscreen: on('fullscreen'),
  onWeb: on('web'),
  onControl: on('control'),
  onControlStatus: on('control-status'),
  existing: (paths) => ipcRenderer.invoke('media:exists', paths),
  collectShow: (show) => ipcRenderer.invoke('show:collect', show),
  exportCues: (show, format) => ipcRenderer.invoke('cues:export', show, format),
  pickCuesCsv: () => ipcRenderer.invoke('cues:pickCsv'),
  openExternal: (url) => ipcRenderer.send('open-external', url),
  copy: (text) => ipcRenderer.send('copy', text),
};

contextBridge.exposeInMainWorld('lioro', api);
