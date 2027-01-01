// Barre de menus dessinée par la page, sous Windows et Linux : la barre de titre est masquée pour accueillir les
// boutons de fenêtre dans la barre du haut, ce qui masque aussi la barre de menus native (et ses raccourcis).
// Mêmes menus que sur Mac, envoyés par le processus principal ; fenêtre étroite : un seul bouton ☰.

import { useEffect, useRef, useState } from 'preact/hooks';
import { T } from '../../shared/i18n';
import { accelText, matchAccel, nativeEditing } from '../../shared/accel';
import type { MenuNode } from '../../shared/api';
import { api, useStore } from '../store';

/** En dessous de cette largeur de fenêtre, les menus se rangent sous un seul bouton. */
const COMPACT_BELOW = 1600;

function isTyping(e: KeyboardEvent): boolean {
  const el = e.target as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
}

/** Éléments lançables d'un arbre, à plat (pour les raccourcis). */
function flat(nodes: MenuNode[], out: Extract<MenuNode, { kind: 'item' }>[] = []) {
  for (const n of nodes) {
    if (n.kind === 'item') out.push(n);
    else if (n.kind === 'sub') flat(n.items, out);
  }
  return out;
}

function MenuList({ items, close, top }: { items: MenuNode[]; close: () => void; top?: boolean }) {
  const [sub, setSub] = useState<number | null>(null);
  return (
    <div class={`dd-menu mb-menu ${top ? 'mb-drop' : 'mb-flyout'}`} onMouseDown={(e) => e.preventDefault()}>
      {items.map((n, i) =>
        n.kind === 'sep' ? (
          <div class="mb-sep" />
        ) : n.kind === 'sub' ? (
          <div class="mb-subwrap" onMouseEnter={() => setSub(i)} onMouseLeave={() => setSub((s) => (s === i ? null : s))}>
            <button class={`dd-item ${sub === i ? 'hover' : ''}`} onClick={() => setSub(i)}>
              <span class="dd-check" />
              <span class="dd-text">{n.label}</span>
              <span class="mb-arrow">›</span>
            </button>
            {sub === i && <MenuList items={n.items} close={close} />}
          </div>
        ) : (
          <button
            class="dd-item"
            disabled={!n.enabled}
            onMouseEnter={() => setSub(null)}
            onClick={() => {
              close();
              api.runMenu(n.id);
            }}
          >
            <span class="dd-check" />
            <span class="dd-text">{n.label}</span>
            {n.accel && <span class="dd-hint">{accelText(n.accel)}</span>}
          </button>
        ),
      )}
    </div>
  );
}

export function MenuBar() {
  const platform = useStore((s) => s.platform);
  const [tree, setTree] = useState<MenuNode[]>([]);
  const [open, setOpen] = useState<number | null>(null);
  const [compact, setCompact] = useState(() => window.innerWidth < COMPACT_BELOW);
  const bar = useRef<HTMLDivElement>(null);
  const enabled = platform !== 'darwin';

  useEffect(() => {
    if (!enabled) return;
    void api.menuTree().then(setTree);
    api.onMenuTree(setTree);
    const onResize = () => setCompact(window.innerWidth < COMPACT_BELOW);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [enabled]);

  // raccourcis des menus
  useEffect(() => {
    if (!enabled || !tree.length) return;
    const items = flat(tree).filter((n) => n.accel);
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey && !e.altKey && !/^F\d+$/.test(e.key)) return;
      const n = items.find((x) => matchAccel(x.accel!, e));
      if (!n || !n.enabled || nativeEditing(n.accel!, isTyping(e))) return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(null);
      api.runMenu(n.id);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [enabled, tree]);

  // fermeture : clic ailleurs, Échap, fenêtre redimensionnée ou quittée
  useEffect(() => {
    if (open === null) return;
    const onDown = (e: MouseEvent) => !bar.current?.contains(e.target as Node) && setOpen(null);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(null);
    const onBlur = () => setOpen(null);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('blur', onBlur);
    window.addEventListener('resize', onBlur);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('resize', onBlur);
    };
  }, [open]);

  if (!enabled || !tree.length) return null;
  const close = () => setOpen(null);
  const tops: { label: string; items: MenuNode[]; burger?: boolean }[] = compact
    ? [{ label: 'Menu', items: tree, burger: true }]
    : tree.filter((n): n is Extract<MenuNode, { kind: 'sub' }> => n.kind === 'sub').map((n) => ({ label: n.label, items: n.items }));

  return (
    <div class="menubar" ref={bar}>
      {tops.map((t, i) => (
        <div class="mb-top">
          <button
            class={`mb-btn ${t.burger ? 'mb-burger' : ''} ${open === i ? 'open' : ''}`}
            title={t.burger ? T.menu.menus : undefined}
            onMouseDown={(e) => (e.preventDefault(), setOpen(open === i ? null : i))}
            // une fois un menu ouvert, survoler les autres les ouvre (comme une barre de menus native)
            onMouseEnter={() => open !== null && open !== i && setOpen(i)}
          >
            {t.burger ? (
              <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                <path d="M2.5 4h11M2.5 8h11M2.5 12h11" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
              </svg>
            ) : (
              t.label
            )}
          </button>
          {open === i && <MenuList key={i} items={t.items} close={close} top />}
        </div>
      ))}
    </div>
  );
}
