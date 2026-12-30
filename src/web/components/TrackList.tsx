// Liste des morceaux du show : sélection, ajout (bouton ou fichiers déposés), ordre (glisser), édition.

import { useState } from 'preact/hooks';
import { T } from '../../shared/i18n';
import { tr } from '../../shared/i18n/messages';
import { formatClock } from '../../shared/timecode';
import { isPlaying } from '../clock';
import { IconDots, IconPlus, IconVideo } from '../icons';
import { addTracks, api, getState, moveTrack, relinkMedia, removeTrack, selectTrack, setState, updateTrack, useStore } from '../store';
import { Dropdown, MenuItem } from './Dropdown';
import { VideoView } from './VideoView';

const AUDIO = /\.(wav|aiff?|mp3|flac|m4a|aac|ogg)$/i;

export async function pickAndAddTracks(at?: number): Promise<void> {
  const paths = await api.pickMedia(true);
  addTracks(paths, at);
}

export async function trySelectTrack(id: string): Promise<void> {
  if (id === getState().show.currentTrackId) return;
  // en lecture, changer de morceau arrête le show : on demande
  if (isPlaying() && !(await api.confirm(T.tracks.change, T.tracks.willStop))) return;
  selectTrack(id);
}

export function TrackList() {
  const tracks = useStore((s) => s.show.tracks);
  const current = useStore((s) => s.show.currentTrackId);
  const media = useStore((s) => s.media);
  const thumb = useStore((s) => !s.videoBig && !!s.show.tracks.find((t) => t.id === s.show.currentTrackId)?.video);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);

  const filesOf = (e: DragEvent) => Array.from(e.dataTransfer?.files ?? []).filter((f) => AUDIO.test(f.name));

  const onDragOver = (e: DragEvent, i: number) => {
    const hasFiles = e.dataTransfer?.types.includes('Files');
    if (!hasFiles && !dragId) return;
    e.preventDefault();
    const row = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setDropAt(e.clientY > row.top + row.height / 2 ? i + 1 : i);
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    const at = dropAt ?? tracks.length;
    setDropAt(null);
    if (dragId) {
      moveTrack(dragId, at);
      setDragId(null);
      return;
    }
    const paths = filesOf(e).map((f) => api.pathForFile(f)).filter(Boolean);
    addTracks(paths, at);
  };

  return (
    <aside class="track-panel">
      <div
        class={`track-list ${dropAt !== null ? 'dropping' : ''}`}
        onDragOver={(e) => onDragOver(e, tracks.length)}
        onDragLeave={(e) => {
          if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setDropAt(null);
        }}
        onDrop={onDrop}
      >
        {tracks.map((t, i) => {
          const m = media[t.id];
          return (
            <div
              key={t.id}
              class={`track-row ${t.id === current ? 'current' : ''} ${dropAt === i ? 'drop-before' : ''} ${dropAt === i + 1 && i === tracks.length - 1 ? 'drop-after' : ''}`}
              draggable
              onDragStart={(e) => {
                setDragId(t.id);
                e.dataTransfer!.effectAllowed = 'move';
              }}
              onDragEnd={() => {
                setDragId(null);
                setDropAt(null);
              }}
              onDragOver={(e) => (e.stopPropagation(), onDragOver(e, i))}
              onDrop={(e) => (e.stopPropagation(), onDrop(e))}
              onClick={() => void trySelectTrack(t.id)}
              onDblClick={() => setState({ editTrack: t.id })}
            >
              <span class="track-num">{i + 1}</span>
              <span class="track-name">
                {t.name}
                {t.video && <IconVideo size={13} />}
              </span>
              <span class={`track-state ${m?.state ?? 'none'}`} title={tr(m?.message) || (m?.state === 'decoding' ? T.tracks.decoding : '')}>
                {m?.state === 'decoding' ? <i class="spin" /> : m?.state === 'missing' || m?.state === 'error' ? '!' : t.duration ? formatClock(t.duration) : ''}
              </span>
              <span class="track-tools" onClick={(e) => e.stopPropagation()}>
                <Dropdown bare btnClass="icon-btn" label={<IconDots size={14} />} align="left">
                  {(close) => (
                    <>
                      {m?.state === 'missing' && <MenuItem onClick={() => (close(), void relinkMedia(t.id))}>{T.tracks.find}</MenuItem>}
                      {!t.media && <MenuItem onClick={() => (close(), void relinkMedia(t.id))}>{T.tracks.link}</MenuItem>}
                      <MenuItem onClick={() => (setState({ editTrack: t.id }), close())}>{T.tracks.editItem}</MenuItem>
                      {t.media && <MenuItem onClick={() => (api.reveal(t.media!), close())}>{T.tracks.revealFile}</MenuItem>}
                      <MenuItem
                        onClick={async () => {
                          close();
                          const [p] = await api.pickMedia(false, 'video');
                          if (p) updateTrack(t.id, (x) => ({ ...x, video: p }));
                        }}
                      >
                        {t.video ? T.tracks.replaceVideo : T.tracks.linkVideo}
                      </MenuItem>
                      {t.video && <MenuItem onClick={() => (updateTrack(t.id, (x) => ({ ...x, video: null, videoOffset: 0 })), close())}>{T.tracks.removeVideo}</MenuItem>}
                      <MenuItem
                        danger
                        onClick={async () => {
                          close();
                          if (await api.confirm(T.tracks.removeAsk(t.name), T.tracks.removeDetail(t.cues.length))) removeTrack(t.id);
                        }}
                      >
                        {T.tracks.removeItem}
                      </MenuItem>
                    </>
                  )}
                </Dropdown>
              </span>
            </div>
          );
        })}
        {!tracks.length && <div class="track-drop">{T.tracks.drop}</div>}
      </div>
      <div class="panel-foot">
        <button class="ghost-btn" onClick={() => void pickAndAddTracks()}>
          <IconPlus size={15} /> {T.tracks.add}
        </button>
        {current && (
          <button class="ghost-btn" onClick={() => setState({ editTrack: current })}>
            {T.tracks.edit}
          </button>
        )}
      </div>
      {thumb && <VideoView />}
    </aside>
  );
}
