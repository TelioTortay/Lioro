// Panneau de droite : grand timecode, compte à rebours avant la prochaine cue, liste des cues (modifiable).

import { memo } from 'preact/compat';
import { useEffect, useRef, useState } from 'preact/hooks';
import { T, type Dict } from '../../shared/i18n';
import { formatTcAt, tcToSeconds } from '../../shared/timecode';
import { visibleCues, type Cue, type CueType, type FrameRate, type Track } from '../../shared/types';
import { isPlaying, playPosition, useFrameValue } from '../clock';
import { IconLock } from '../icons';
import { api, currentTrack, deleteCue, getState, setState, snapToFrame, updateCue, useStore } from '../store';
import { Dropdown, MenuItem } from './Dropdown';
import { InlineEdit } from './ui';

/** Index de la dernière cue passée (-1 si aucune). */
export function currentCueIndex(cues: Cue[], pos: number): number {
  let i = -1;
  for (let k = 0; k < cues.length; k++) if (cues[k].time <= pos + 1e-6) i = k;
  return i;
}

function BigClock({ track }: { track: Track | null }) {
  const tc = useFrameValue(() => (track ? formatTcAt(playPosition(), track.tcStart, track.fps) : '--:--:--:--'));
  const playing = useStore((s) => !!s.status?.transport.playing);
  const pre = useFrameValue(() => !!track && playPosition() < 0);
  return <div class={`big-tc mono ${playing ? 'running' : ''} ${pre ? 'preroll' : ''}`}>{tc}</div>;
}

export function CuePanel() {
  const track = useStore((s) => currentTrack(s));
  const types = useStore((s) => s.show.cueTypes);
  const selected = useStore((s) => s.selectedCue);
  const editing = useStore((s) => s.editingCue);
  const rowHeight = useStore((s) => s.settings.cues.rowHeight);
  const autoScroll = useStore((s) => s.settings.cues.autoScroll);
  const cues = track ? visibleCues(track.cues, types) : [];
  const cur = useFrameValue(() => currentCueIndex(cues, playPosition()));
  const list = useRef<HTMLDivElement>(null);
  // champ temps / fondu en cours d'édition : un état local, pour que la liste se redessine aussitôt
  const [editField, setEditField] = useState<{ id: string; field: 'time' | 'fade' } | null>(null);

  // la cue en cours reste visible pendant la lecture. On ne défile que si elle sort de la vue : relancer un
  // défilement doux à chaque cue coûtait cher quand elles se suivent de près (des dizaines de ms par image).
  const lastScroll = useRef(0);
  useEffect(() => {
    const box = list.current;
    if (!autoScroll || !isPlaying() || cur < 0 || !box) return;
    const row = box.querySelector(`[data-i="${cur}"]`) as HTMLElement | null;
    if (!row) return;
    const r = row.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    if (r.top >= b.top && r.bottom <= b.bottom) return;
    const t = performance.now();
    // cues très rapprochées : saut direct plutôt qu'une animation sans cesse relancée
    row.scrollIntoView({ block: 'nearest', behavior: t - lastScroll.current < 400 ? 'auto' : 'smooth' });
    lastScroll.current = t;
  }, [cur]);
  // cue sélectionnée (repère cliqué, cue créée) : visible
  useEffect(() => {
    const row = list.current?.querySelector(`[data-id="${selected}"]`) as HTMLElement | null;
    row?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  const typeOf = (id: string) => types.find((t) => t.id === id);

  return (
    <aside class="cue-panel">
      <div class="tc-head">
        <BigClock track={track} />
        <div class="tc-side">
          <span class="fps">{track ? T.rate(track.fps) : ''}</span>
        </div>
      </div>
      <div class={`cue-cols rh-${rowHeight}`}>
        <span>{T.time}</span>
        <span>{T.type}</span>
        <span>{T.name}</span>
        <span class="r">{T.fade}</span>
      </div>
      <div class={`cue-list rh-${rowHeight}`} ref={list}>
        {!cues.length && (
          <div class="cue-empty">
            {track ? (
              <>
                {T.cues.emptyClick} {T.cues.emptyKeys(Math.min(9, types.filter((x) => x.visible !== false).length))}
              </>
            ) : (
              T.noTrack
            )}
          </div>
        )}
        {cues.map((c, i) => (
          <CueRow
            key={c.id}
            cue={c}
            i={i}
            ty={typeOf(c.type)}
            types={types}
            tcStart={track?.tcStart ?? ''}
            fps={track?.fps ?? 25}
            preRoll={track?.preRoll ?? 0}
            state={i === cur ? 'current' : i < cur ? 'past' : ''}
            selected={c.id === selected}
            editingLabel={editing === c.id}
            editField={editField?.id === c.id ? editField.field : null}
            setEditField={setEditField}
            texts={T}
          />
        ))}
      </div>
    </aside>
  );
}

/**
 * Ligne de la liste des cues. Mémorisée : quand la cue en cours change (souvent, en lecture), seules les lignes
 * dont l'état change sont redessinées, pas toute la liste (qui ralentissait l'affichage avec des centaines de cues).
 */
const CueRow = memo(function CueRow(p: {
  cue: Cue;
  i: number;
  ty: CueType | undefined;
  types: CueType[];
  tcStart: string;
  fps: FrameRate;
  preRoll: number;
  state: 'current' | 'past' | '';
  selected: boolean;
  editingLabel: boolean;
  editField: 'time' | 'fade' | null;
  setEditField: (f: { id: string; field: 'time' | 'fade' } | null) => void;
  /** Dictionnaire en cours : un changement de langue redessine la ligne. */
  texts: Dict;
}) {
  const { cue: c, i, ty, types, tcStart, fps, preRoll, setEditField } = p;
  const col = ty?.color ?? '#888';
  const locked = !!ty?.locked;
  const hasTrack = !!tcStart;
  return (
    <div
      data-i={i}
      data-id={c.id}
      class={`cue-row ${locked ? 'locked' : ''} ${p.state} ${p.selected ? 'selected' : ''}`}
      style={{ '--c': col }}
      onMouseDown={() => {
        if (getState().selectedCue !== c.id) setState({ selectedCue: c.id, editingCue: null });
      }}
      onDblClick={() => {
        // double-clic sur la ligne : la lecture va à la cue (à l'arrêt seulement)
        if (!isPlaying()) api.engine({ t: 'seek', position: c.time });
      }}
    >
      <InlineEdit
        clickToEdit
        class="mono cue-time"
        value={hasTrack ? formatTcAt(c.time, tcStart, fps) : ''}
        editing={p.editField === 'time'}
        onStart={() => {
          if (locked) return;
          setEditField({ id: c.id, field: 'time' });
          setState({ editingCue: null, selectedCue: c.id });
        }}
        validate={(v) => hasTrack && tcToSeconds(v, tcStart, fps) !== null}
        onCommit={(v) => {
          setEditField(null);
          const track = currentTrack();
          const s = hasTrack ? tcToSeconds(v, tcStart, fps) : null;
          if (track && s !== null && s !== undefined) updateCue(c.id, { time: Math.max(-preRoll, snapToFrame(track, s)) });
        }}
        onCancel={() => {
          setEditField(null);
        }}
      />
      <Dropdown
        btnClass="cue-type"
        bare
        align="left"
        label={
          <span style={{ color: col }}>
            {ty?.name ?? T.noType}
          </span>
        }
      >
        {(close) =>
          types.map((t) => (
            <MenuItem
              active={t.id === c.type}
              onClick={() => {
                updateCue(c.id, { type: t.id });
                close();
              }}
            >
              <span style={{ color: t.color }}>
                {t.name}
              </span>
            </MenuItem>
          ))
        }
      </Dropdown>
      <InlineEdit
        clickToEdit
        class="cue-label"
        value={c.label}
        placeholder={T.noName}
        editing={p.editingLabel}
        onStart={() => {
          if (locked) return;
          setEditField(null);
          setState({ editingCue: c.id, selectedCue: c.id });
        }}
        onCommit={(v) => {
          if (v !== c.label) updateCue(c.id, { label: v.trim() });
          setState({ editingCue: null });
        }}
        onCancel={() => setState({ editingCue: null })}
      />
      <InlineEdit
        clickToEdit
        class="mono cue-fade r"
        value={c.fade ? T.num(c.fade) : ''}
        placeholder="0"
        editing={p.editField === 'fade'}
        onStart={() => {
          if (locked) return;
          setEditField({ id: c.id, field: 'fade' });
          setState({ editingCue: null, selectedCue: c.id });
        }}
        validate={(v) => isFinite(Number(v.replace(',', '.'))) && Number(v.replace(',', '.')) >= 0}
        onCommit={(v) => {
          setEditField(null);
          updateCue(c.id, { fade: Math.min(600, Number(v.replace(',', '.'))) });
        }}
        onCancel={() => {
          setEditField(null);
        }}
      />
      {locked ? (
        <span class="cue-lock" title={T.cues.typeLocked(ty?.name ?? '')}>
          <IconLock size={12} />
        </span>
      ) : (
        <button class="cue-del" title={T.cues.remove} onClick={(e) => (e.stopPropagation(), void deleteCue(c.id))}>
          ×
        </button>
      )}
    </div>
  );
});
