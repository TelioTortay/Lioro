// Interface de Lioro.

import { render } from 'preact';
import { useEffect } from 'preact/hooks';
import type { MenuAction } from '../shared/api';
import { isPlaying, playPosition, useFrameValue } from './clock';
import { CuePanel } from './components/CuePanel';
import { About } from './components/About';
import { CueTypesModal } from './components/CueTypes';
import { SettingsModal } from './components/Settings';
import { Stage } from './components/Stage';
import { Timeline } from './components/Timeline';
import { TopBar } from './components/TopBar';
import { TrackEditor } from './components/TrackEditor';
import { pickAndAddTracks, TrackList } from './components/TrackList';
import { goToStart, modOf, skipStep, stepTrack, TransportBar } from './components/TransportBar';
import { dropVideo, VideoView } from './components/VideoView';
import { cancelChain, following, onTrackEnded, runControl, seekCue, setFollow, syncMidi } from './control';
import { syncMtc } from './mtc';
import { togglePlay } from './playback';
import { T } from '../shared/i18n';
import { importCuesCsv } from '../shared/cuecsv';
import { addCue, api, currentTrack, selectTrack, deleteCue, flushSave, getState, init, loadShow, redo, setState, updateShow, toast, undo, updateCue, useStore } from './store';
import { realFps } from '../shared/timecode';

// ---------------------------------------------------------------- lecture


// ---------------------------------------------------------------- clavier

function isTyping(e: KeyboardEvent): boolean {
  const el = e.target as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
}

/** Maj / ⌘ / Ctrl tenus : les boutons reculer / avancer affichent leur saut (1 s, 1 image). */
function trackMods(e: KeyboardEvent): void {
  const m = modOf(e);
  if (m !== getState().skipMod) setState({ skipMod: m });
}

function onKey(e: KeyboardEvent): void {
  trackMods(e);
  const s = getState();
  if (!s.ready || s.settingsOpen || s.editTrack || s.typesOpen || s.aboutOpen) return;
  if (isTyping(e)) return;
  if (e.metaKey || e.ctrlKey) return; // raccourcis des menus
  const t = currentTrack();
  const frame = t ? 1 / realFps(t.fps) : 0.04;
  const k = e.key;
  if (k === ' ') {
    e.preventDefault();
    togglePlay();
  } else if (/^[1-9]$/.test(k) && !e.altKey) {
    // les touches suivent les boutons affichés : un type masqué n'en a pas
    const type = s.show.cueTypes.filter((x) => x.visible !== false)[Number(k) - 1];
    if (type && t) {
      e.preventDefault();
      addCue(type.id, playPosition());
    }
  } else if (k === 'Enter' || k === 'Home') {
    e.preventDefault();
    goToStart();
  } else if (k === 'ArrowLeft' || k === 'ArrowRight') {
    e.preventDefault();
    const dir = k === 'ArrowLeft' ? -1 : 1;
    if (e.altKey) seekCue(dir);
    else api.engine({ t: 'nudge', delta: dir * (e.shiftKey ? 1 : frame) });
  } else if (k === '[' || k === ']') {
    api.engine({ t: 'nudge', delta: (k === '[' ? -1 : 1) * skipStep(modOf(e)).seconds });
  } else if (k === 'ArrowUp' || k === 'ArrowDown') {
    e.preventDefault();
    stepTrack(k === 'ArrowUp' ? -1 : 1);
  } else if ((k === 'Delete' || k === 'Backspace') && s.selectedCue) {
    e.preventDefault();
    void deleteCue(s.selectedCue);
  } else if (k === 'Escape') {
    cancelChain();
    setState({ selectedCue: null, editingCue: null });
  } else if ((k === 'f' || k === 'F') && !e.metaKey && !e.ctrlKey && !e.altKey && s.settings.timecode.input.source !== 'off') {
    setFollow(!following());
  } else if (k === 'F2' && s.selectedCue) {
    setState({ editingCue: s.selectedCue });
  } else if ((k === ',' || k === '.') && s.selectedCue && t) {
    // déplace la cue sélectionnée d'une image
    const c = t.cues.find((x) => x.id === s.selectedCue);
    if (c) updateCue(c.id, { time: Math.max(-t.preRoll, c.time + (k === ',' ? -frame : frame)) }, `nudge:${c.id}`);
  }
}

// ---------------------------------------------------------------- menus

async function onMenu(a: MenuAction): Promise<void> {
  const s = getState();
  if (a === 'settings') setState({ settingsOpen: s.settingsOpen ? null : 'audio' });
  else if (a === 'addTrack') void pickAndAddTracks();
  else if (a === 'about') setState({ aboutOpen: !s.aboutOpen, settingsOpen: null, typesOpen: false });
  else if (a === 'cueTypes') setState({ typesOpen: !s.typesOpen, settingsOpen: null });
  else if (a === 'exportPdf' || a === 'exportCsv') {
    await flushSave();
    const p = await api.exportCues(getState().show, a === 'exportPdf' ? 'pdf' : 'csv');
    if (p) toast(T.io.exported);
  } else if (a === 'importCsv') {
    const f = await api.pickCuesCsv();
    if (!f) return;
    let r = importCuesCsv(getState().show, f.text);
    if ('error' in r) return void (await api.confirm(T.io.importFailed(f.name), r.error));
    // morceaux du fichier absents du show : les créer (sans audio), tout mettre dans le morceau sélectionné
    // (s'il n'y en a qu'un), ou ignorer leurs cues
    if (r.unknownTracks.length) {
      const cur = currentTrack();
      const n = r.unknownTracks.length;
      const one = n === 1 && cur;
      const list = r.unknownTracks.slice(0, 10).map((x) => `· ${x}`).join('\n') + (n > 10 ? '\n…' : '');
      const actions = ['create', ...(one ? ['put'] : []), 'ignore', 'cancel'];
      const buttons = [T.io.create(n), ...(one ? [T.io.putIn(cur.name)] : []), T.io.ignore, T.cancel];
      const k = await api.choose(
        T.io.absent(n, r.unknownTracks[0]),
        `${list}\n\n${T.io.createHelp(n)}`,
        buttons,
      );
      const choice = actions[k];
      if (!choice || choice === 'cancel') return;
      const again = choice === 'create'
        ? importCuesCsv(getState().show, f.text, { createTracks: getState().settings })
        : choice === 'put' && cur
          ? importCuesCsv(getState().show, f.text, { fallbackTrackId: cur.id })
          : r;
      if (!('error' in again)) r = again;
    }
    if (r.added) updateShow(() => r.show);
    const lines = [
      T.io.added(r.added),
      r.createdTracks.length ? T.io.createdTracks(r.createdTracks.join(', ')) : '',
      r.newTypes.length ? T.io.newTypes(r.newTypes.join(', ')) : '',
      r.rebased ? T.io.rebased(r.rebased) : '',
      r.skipped.length ? `${T.io.skipped(r.skipped.length)}\n${r.skipped.slice(0, 8).map((x) => T.io.line(x.line, x.reason)).join('\n')}${r.skipped.length > 8 ? '\n…' : ''}` : '',
      r.added ? T.undo : '',
    ].filter(Boolean);
    // show vide : le premier morceau créé est sélectionné
    if (r.createdTracks.length && !currentTrack()) {
      const first = getState().show.tracks.find((t) => t.name === r.createdTracks[0]);
      if (first) selectTrack(first.id);
    }
    if (r.skipped.length || r.rebased || r.createdTracks.length || !r.added) await api.confirm(T.io.importOf(f.name), lines.join('\n'));
    else toast(lines.slice(0, 2).join(' '));
  } else if (a === 'collect') {
    await flushSave();
    const r = await api.collectShow(getState().show);
    if (!r) return;
    const name = r.file.split(/[\\/]/).pop()!;
    const missing = r.missing.length ? `\n${T.io.notCopied(r.missing.length)}` : '';
    if (missing) toast(T.io.notCopied(r.missing.length));
    if (await api.confirm(T.io.collected(name), `${T.io.copied(r.copied, r.mediaDir)}${missing}\n\n${T.io.openCopy}`)) await onMenu(`recent:${r.file}`);
  }
  else if (a === 'undo' || a === 'redo') {
    // dans un champ texte, annuler concerne le texte
    const el = document.activeElement as HTMLElement | null;
    if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) document.execCommand(a);
    else if (a === 'undo') undo();
    else redo();
  } else if (a === 'save') {
    if (s.showPath) {
      await flushSave();
      toast(T.io.saved);
    } else await saveAs();
  } else if (a === 'saveAs') await saveAs();
  else if (a === 'new' || a === 'open' || a.startsWith('recent:')) {
    if (isPlaying() && !(await api.confirm(T.io.changeShow, T.io.willStop))) return;
    await flushSave();
    const r = a === 'new' ? await api.newShow() : await api.openShow(a.startsWith('recent:') ? a.slice(7) : undefined);
    if (!r) return;
    api.engine({ t: 'pause' });
    loadShow(r.show, r.path);
  }
}

async function saveAs(): Promise<void> {
  const s = getState();
  const p = await api.saveShowAs(s.show);
  if (!p) return;
  const name = p.split(/[\\/]/).pop()!.replace(/\.lioro$/, '');
  setState({ showPath: p, show: { ...s.show, name } });
  await flushSave();
  toast(T.io.saved);
}

// ---------------------------------------------------------------- app

/** Setlist : compte à rebours avant le lancement du morceau suivant. */
function ChainBanner() {
  const at = useStore((s) => s.chainAt);
  const name = useStore((s) => currentTrack(s)?.name ?? '');
  const left = useFrameValue(() => (at ? Math.max(0, Math.ceil((at - Date.now()) / 100) / 10) : 0));
  if (!at) return null;
  return (
    <div class="chain-banner">
      <span class="k">{T.chain.title}</span>
      <b>{name}</b>
      <span class="mono">{left > 0 ? T.chain.in(left) : T.chain.loading}</span>
      <button class="ghost-btn" onClick={() => cancelChain()}>
        {T.chain.cancel}
      </button>
    </div>
  );
}

function App() {
  const ready = useStore((s) => s.ready);
  // changement de langue : ce rendu redessine tous les écrans (les textes sont lus dans `T` au rendu)
  useStore((s) => s.settings?.ui.language);
  const big = useStore((s) => s.videoBig);
  const fullscreen = useStore((s) => s.fullscreen);
  const toastMsg = useStore((s) => s.toast);
  const platform = useStore((s) => s.platform);
  const playing = useStore((s) => !!s.status?.transport.playing);
  const trackId = useStore((s) => s.show?.currentTrackId ?? null);
  const hasVideo = useStore((s) => !!s.show?.tracks.find((t) => t.id === s.show.currentTrackId)?.video);

  useEffect(() => {
    document.documentElement.classList.toggle('frame-mac', platform === 'darwin');
    document.documentElement.classList.toggle('frame-win', platform !== 'darwin');
  }, [platform]);
  useEffect(() => void document.documentElement.classList.toggle('fullscreen', fullscreen), [fullscreen]);

  if (!ready) return <div class="boot">Lioro</div>;
  return (
    <div class={`app ${playing ? 'live' : ''}`}>
      <TopBar />
      <main class="layout">
        <TrackList />
        <section class={`center ${hasVideo && big ? 'with-video' : ''}`} onDrop={(e) => trackId && dropVideo(e, trackId)}>
          <Timeline />
          {hasVideo && big && <VideoView big />}
          <Stage />
        </section>
        <CuePanel />
      </main>
      <TransportBar />
      <TrackEditor />
      <SettingsModal />
      <CueTypesModal />
      <About />
      <ChainBanner />
      {toastMsg && <div class="toast">{toastMsg}</div>}
    </div>
  );
}

render(<App />, document.getElementById('root')!);

api.onStatus((status) => setState({ status }));
api.onFullscreen((on) => setState({ fullscreen: on }));
api.onWeb((web) => setState({ web }));
api.onMenu((a) => void onMenu(a));
api.onEnded(onTrackEnded);
api.onControl((c) => runControl(c.action, c.arg));
api.onControlStatus((control) => setState({ control }));
window.addEventListener('keydown', onKey);
window.addEventListener('keyup', trackMods);
window.addEventListener('blur', () => setState({ skipMod: 'none' }));
// un fichier lâché hors de la liste des morceaux ne doit rien ouvrir
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());
window.addEventListener('beforeunload', () => void flushSave());

void api.init().then((d) => {
  init(d);
  void syncMidi();
  void syncMtc();
});
