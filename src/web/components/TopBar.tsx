// Barre du haut : logo, menus (Windows, Linux), nom du show, état des sorties. Elle tient lieu de barre de titre.

import { T } from '../../shared/i18n';
import { tr } from '../../shared/i18n/messages';
import { Logo } from '../icons';
import { setState, useStore } from '../store';
import { MenuBar } from './MenuBar';
import { Dot } from './ui';

export function TopBar() {
  const status = useStore((s) => s.status);
  const showName = useStore((s) => s.show.name);
  const saved = useStore((s) => !!s.showPath);
  const web = useStore((s) => s.web);

  const audioOk = status?.slots.some((s) => s.state === 'ok');
  const audioErr = status?.slots.some((s) => s.state === 'error');
  const art = status?.artnet.state ?? 'off';

  return (
    <header class="topbar">
      <div class="brand">
        <Logo /> Lioro
      </div>
      <MenuBar />
      <div class="show-name" title={saved ? showName : T.top.unsavedHint}>
        <span>{showName}</span>
        {!saved && <em>{T.top.unsaved}</em>}
      </div>
      <div class="top-right">
        <button class="status-chip" title={status?.slots.map((s, i) => T.top.slot(i + 1, tr(s.message))).join('\n')} onClick={() => setState({ settingsOpen: 'audio' })}>
          <Dot state={audioErr ? 'err' : audioOk ? 'ok' : 'off'} /> Audio
        </button>
        <button class="status-chip" title={tr(status?.ltc.message)} onClick={() => setState({ settingsOpen: 'audio' })}>
          <Dot state={status?.ltc.active ? 'ok' : 'off'} /> LTC
        </button>
        <button class="status-chip" title={tr(status?.artnet.message)} onClick={() => setState({ settingsOpen: 'timecode' })}>
          <Dot state={art === 'ok' ? 'ok' : art === 'error' ? 'err' : 'off'} /> Art-Net
        </button>
        {web.state !== 'off' && (
          <button class="status-chip" title={web.state === 'ok' ? `${web.urls.join('\n')}\n${T.top.pages(web.clients)}` : tr(web.message)} onClick={() => setState({ settingsOpen: 'web' })}>
            <Dot state={web.state === 'ok' ? 'ok' : 'err'} /> Web{web.clients ? ` · ${web.clients}` : ''}
          </button>
        )}
      </div>
    </header>
  );
}
