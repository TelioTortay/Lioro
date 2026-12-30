// Gestionnaire des types de cue : liste à gauche (visible,
// verrouillé, compte à rebours, suppression, ordre par glisser), réglages du type choisi à droite (nom,
// couleur, forme, message OSC). Les modifications passent par l'historique du show (annulables).

import { useEffect, useState } from 'preact/hooks';
import { T } from '../../shared/i18n';
import { EXTRA_CUE_TYPES, sanitizeCueType, TYPE_COLORS, uid } from '../../shared/defaults';
import { CUE_SHAPES, type CueType } from '../../shared/types';
import { CueShape, IconEye, IconEyeOff, IconLock, IconPlus, IconTimer, IconTrash, IconUnlock } from '../icons';
import { api, getState, setState, updateShow, useStore } from '../store';
import { Dropdown, MenuItem } from './Dropdown';

const MAX_TYPES = 16;

const setTypes = (fn: (t: CueType[]) => CueType[], coalesce?: string) => updateShow((s) => ({ ...s, cueTypes: fn(s.cueTypes) }), coalesce);
const patchType = (id: string, patch: Partial<CueType>, coalesce?: string) => setTypes((ts) => ts.map((x) => (x.id === id ? { ...x, ...patch } : x)), coalesce);

async function removeType(t: CueType): Promise<void> {
  const s = getState().show;
  const n = s.tracks.reduce((a, tr) => a + tr.cues.filter((c) => c.type === t.id).length, 0);
  if (s.cueTypes.length <= 1) return;
  if (n && !(await api.confirm(T.types.removeAsk(t.name, n), T.undo))) return;
  updateShow((sh) => ({
    ...sh,
    cueTypes: sh.cueTypes.filter((x) => x.id !== t.id),
    tracks: n ? sh.tracks.map((tr) => ({ ...tr, cues: tr.cues.filter((c) => c.type !== t.id) })) : sh.tracks,
  }));
}

export function CueTypesModal() {
  const open = useStore((s) => s.typesOpen);
  const types = useStore((s) => s.show?.cueTypes ?? []);
  const counts = useStore((s) => {
    const m: Record<string, number> = {};
    for (const t of s.show?.tracks ?? []) for (const q of t.cues) m[q.type] = (m[q.type] ?? 0) + 1;
    return JSON.stringify(m);
  });
  const used = JSON.parse(counts) as Record<string, number>;
  const [sel, setSel] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ id: string; over: number } | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setState({ typesOpen: false });
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  if (!open) return null;

  const cur = types.find((t) => t.id === sel) ?? types[0];
  const extras = EXTRA_CUE_TYPES.filter((x) => !types.some((t) => t.id === x.id || t.name.toLowerCase() === x.name.toLowerCase()));
  const add = (base?: CueType) => {
    const t: CueType = base
      ? { ...base }
      : sanitizeCueType({ id: uid(), name: T.make.type, color: TYPE_COLORS.find((c) => !types.some((x) => x.color === c)) ?? TYPE_COLORS[types.length % TYPE_COLORS.length], shape: 'triangle' });
    setTypes((ts) => [...ts, t]);
    setSel(t.id);
  };
  const dropAt = (to: number) => {
    if (!drag) return;
    setTypes((ts) => {
      const a = ts.slice();
      const from = a.findIndex((x) => x.id === drag.id);
      const [x] = a.splice(from, 1);
      a.splice(to > from ? to - 1 : to, 0, x);
      return a;
    });
    setDrag(null);
  };

  return (
    <div class="modal-back" onMouseDown={(e) => e.target === e.currentTarget && setState({ typesOpen: false })}>
      <div class="modal types-modal">
        <header class="tm-head">
          <h2>{T.types.title}</h2>
          <p>{T.types.intro}</p>
          <button class="set-close" title={T.closeEsc} onClick={() => setState({ typesOpen: false })}>
            ×
          </button>
        </header>
        <div class="tm-body">
          <div class="tm-list">
            <div class="tm-cols">
              <span />
              <span>{T.types.visible}</span>
              <span>{T.types.lock}</span>
              <span>{T.types.countdown}</span>
              <span />
            </div>
            <div class="tm-rows" onDragOver={(e) => drag && (e.preventDefault(), setDrag({ ...drag, over: types.length }))} onDrop={() => dropAt(drag?.over ?? types.length)}>
              {types.map((t, i) => (
                <div
                  key={t.id}
                  class={`tm-row ${t.id === cur?.id ? 'on' : ''} ${!t.visible ? 'hidden-type' : ''} ${drag?.over === i ? 'drop-before' : ''}`}
                  style={{ '--c': t.color }}
                  draggable
                  onDragStart={(e) => {
                    setDrag({ id: t.id, over: i });
                    e.dataTransfer!.effectAllowed = 'move';
                  }}
                  onDragEnd={() => setDrag(null)}
                  onDragOver={(e) => {
                    if (!drag) return;
                    e.preventDefault();
                    e.stopPropagation();
                    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                    setDrag({ ...drag, over: e.clientY > r.top + r.height / 2 ? i + 1 : i });
                  }}
                  onDrop={(e) => (e.stopPropagation(), dropAt(drag?.over ?? i))}
                  onClick={() => setSel(t.id)}
                >
                  <span class="tm-name">
                    <span class="tm-key">{i < 9 ? i + 1 : ''}</span>
                    <CueShape shape={t.shape} color={t.color} size={11} />
                    <span class="tm-label">{t.name || T.noName}</span>
                    {!!used[t.id] && <span class="tm-count">{used[t.id]}</span>}
                  </span>
                  <button class={`tm-flag ${t.visible ? 'on' : ''}`} title={t.visible ? T.types.shown : T.types.hidden} onClick={(e) => (e.stopPropagation(), patchType(t.id, { visible: !t.visible }))}>
                    {t.visible ? <IconEye size={16} /> : <IconEyeOff size={16} />}
                  </button>
                  <button class={`tm-flag ${t.locked ? 'on' : ''}`} title={t.locked ? T.types.locked : T.types.unlocked} onClick={(e) => (e.stopPropagation(), patchType(t.id, { locked: !t.locked }))}>
                    {t.locked ? <IconLock size={15} /> : <IconUnlock size={15} />}
                  </button>
                  <button class={`tm-flag ${t.countdown ? 'on' : ''}`} title={t.countdown ? T.types.counted : T.types.notCounted} onClick={(e) => (e.stopPropagation(), patchType(t.id, { countdown: !t.countdown }))}>
                    <IconTimer size={16} />
                  </button>
                  <button class="tm-del" title={types.length <= 1 ? T.types.needOne : T.types.remove} disabled={types.length <= 1} onClick={(e) => (e.stopPropagation(), void removeType(t))}>
                    <IconTrash size={15} />
                  </button>
                </div>
              ))}
              {drag?.over === types.length && <div class="tm-drop-end" />}
            </div>
            <div class="tm-add">
              <button class="ghost-btn" disabled={types.length >= MAX_TYPES} onClick={() => add()}>
                <IconPlus size={15} /> {T.types.add}
              </button>
              {extras.length > 0 && types.length < MAX_TYPES && (
                <Dropdown bare btnClass="ghost-btn" align="left" label={<>{T.types.templates}</>}>
                  {(close) =>
                    extras.map((x) => (
                      <MenuItem onClick={() => (add({ ...x }), close())}>
                        <span style={{ color: x.color, display: 'inline-flex', alignItems: 'center', gap: '7px' }}>
                          <CueShape shape={x.shape} color={x.color} size={10} /> {x.name}
                        </span>
                      </MenuItem>
                    ))
                  }
                </Dropdown>
              )}
            </div>
          </div>
          {cur && (
            <div class="tm-edit" key={cur.id}>
              <label class="tm-field">
                <span>{T.name}</span>
                <input class="tm-input" value={cur.name} onInput={(e) => patchType(cur.id, { name: (e.target as HTMLInputElement).value }, `tname:${cur.id}`)} />
              </label>
              <div class="tm-field">
                <span>{T.types.color}</span>
                <div class="tm-swatches">
                  {TYPE_COLORS.map((c) => (
                    <button class={`tm-swatch ${c === cur.color ? 'on' : ''}`} style={{ background: c }} title={c} onClick={() => patchType(cur.id, { color: c })} />
                  ))}
                </div>
              </div>
              <div class="tm-field">
                <span>{T.types.shape}</span>
                <div class="tm-shapes">
                  {CUE_SHAPES.map((sh) => (
                    <button class={`tm-shape ${cur.shape === sh ? 'on' : ''}`} title={T.types.shapes[sh]} onClick={() => patchType(cur.id, { shape: sh })}>
                      <CueShape shape={sh} color={cur.shape === sh ? cur.color : '#8b8b96'} size={18} />
                    </button>
                  ))}
                </div>
              </div>
              <label class="tm-field">
                <span>{T.types.osc}</span>
                <input
                  class="tm-input mono"
                  value={cur.osc}
                  placeholder='/gma3/cmd "Go+ Sequence 1 Cue {label}"'
                  spellcheck={false}
                  onInput={(e) => patchType(cur.id, { osc: (e.target as HTMLInputElement).value }, `tosc:${cur.id}`)}
                />
                <small>
                  {T.types.oscHelp('{label} {type} {tc} {fade} {track} {n}')}
                </small>
              </label>
              <div class="tm-flags-text">
                {!cur.visible && <p>{T.types.noteHidden}</p>}
                {cur.locked && <p>{T.types.noteLocked}</p>}
                {!cur.countdown && <p>{T.types.noteCountdown}</p>}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
