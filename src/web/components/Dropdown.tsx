import type { ComponentChildren } from 'preact';
import { createPortal } from 'preact/compat';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';

interface Props {
  /** Classe du bouton (en plus de dd-btn). */
  btnClass?: string;
  icon?: ComponentChildren;
  label: ComponentChildren;
  title?: string;
  align?: 'left' | 'right';
  /** Masque le chevron (boutons d'action compacts). */
  bare?: boolean;
  children: (close: () => void) => ComponentChildren;
}

/**
 * Bouton + menu déroulant (se ferme au clic extérieur, sur Échap, au défilement ou au redimensionnement).
 * Le menu est rendu au niveau du document, en position fixe : il passe au-dessus de tout (lignes animées,
 * listes qui défilent) et s'ouvre vers le haut s'il n'y a pas la place en dessous.
 */
export function Dropdown({ btnClass = '', icon, label, title, align = 'right', bare, children }: Props) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left?: number; right?: number; up: boolean } | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !menu.current?.contains(t)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    // défilement d'une liste (pas du menu lui-même) ou fenêtre redimensionnée : le menu ne suivrait plus son bouton
    const onScroll = (e: Event) => !menu.current?.contains(e.target as Node) && setOpen(false);
    const onResize = () => setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [open]);

  // placement sous le bouton (ou au-dessus s'il manque de place), mesuré avant l'affichage
  useLayoutEffect(() => {
    if (!open) return setPos(null);
    const b = ref.current?.getBoundingClientRect();
    if (!b) return;
    const h = menu.current?.offsetHeight ?? 0;
    const up = b.bottom + 6 + h > window.innerHeight - 8 && b.top - 6 - h > 8;
    const top = up ? b.top - 6 - h : b.bottom + 6;
    setPos(align === 'right' ? { top, right: window.innerWidth - b.right, up } : { top, left: b.left, up });
  }, [open]);

  return (
    <div class="dd" ref={ref}>
      <button class={`dd-btn ${btnClass} ${open ? 'open' : ''}`} title={title} onClick={() => setOpen(!open)}>
        {icon && <span class="dd-icon">{icon}</span>}
        <span class="dd-btn-label">{label}</span>
        {!bare && (
          <svg class="chev" viewBox="0 0 10 6" width="9" height="6" aria-hidden="true">
            <path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
          </svg>
        )}
      </button>
      {open &&
        createPortal(
          <div
            ref={menu}
            class={`dd-menu dd-floating ${align} ${pos?.up ? 'up' : ''}`}
            // première mesure invisible, puis affichage à la bonne place (l'animation démarre alors)
            style={pos ? { top: `${pos.top}px`, left: pos.left !== undefined ? `${pos.left}px` : 'auto', right: pos.right !== undefined ? `${pos.right}px` : 'auto' } : { visibility: 'hidden', top: '0px', left: '0px' }}
            key={pos ? 'shown' : 'measure'}
          >
            {children(() => setOpen(false))}
          </div>,
          document.body,
        )}
    </div>
  );
}

export function MenuItem({ active, onClick, children, hint, danger, disabled }: { active?: boolean; onClick: () => void; children: ComponentChildren; hint?: string; danger?: boolean; disabled?: boolean }) {
  return (
    <button class={`dd-item ${active ? 'active' : ''} ${danger ? 'danger' : ''}`} onClick={onClick} disabled={disabled}>
      <span class="dd-check">{active ? '✓' : ''}</span>
      <span class="dd-text">{children}</span>
      {hint && <span class="dd-hint">{hint}</span>}
    </button>
  );
}

