// Icônes (traits 1.6 px, 20 × 20).

import type { JSX } from 'preact';

const S = (props: { size?: number; children: JSX.Element | JSX.Element[]; fill?: boolean }) => (
  <svg
    viewBox="0 0 20 20"
    width={props.size ?? 18}
    height={props.size ?? 18}
    fill={props.fill ? 'currentColor' : 'none'}
    stroke={props.fill ? 'none' : 'currentColor'}
    stroke-width="1.6"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    {props.children}
  </svg>
);

type P = { size?: number };

export const IconPlay = (p: P) => (
  <S size={p.size} fill>
    <path d="M6 3.8v12.4c0 .8.9 1.3 1.6.8l9.3-6.2c.6-.4.6-1.2 0-1.6L7.6 3c-.7-.5-1.6 0-1.6.8z" />
  </S>
);
export const IconPause = (p: P) => (
  <S size={p.size} fill>
    <rect x="4.5" y="3.5" width="4" height="13" rx="1.2" />
    <rect x="11.5" y="3.5" width="4" height="13" rx="1.2" />
  </S>
);
export const IconToStart = (p: P) => (
  <S size={p.size}>
    <path d="M5 4v12" />
    <path d="M15.5 4.8v10.4c0 .6-.7 1-1.2.6L7.6 10.6a.8.8 0 010-1.2l6.7-5.2c.5-.4 1.2 0 1.2.6z" fill="currentColor" stroke="none" />
  </S>
);
/** Reculer / avancer : deux triangles (retour / avance rapide). */
export const IconSkip = ({ dir, size = 20 }: { dir: -1 | 1; size?: number }) => (
  <svg viewBox="0 0 20 20" width={size} height={size} fill="currentColor" aria-hidden="true" style={dir > 0 ? { transform: 'scaleX(-1)' } : undefined}>
    <path d="M9.6 4.9v10.2c0 .7-.8 1.1-1.3.6L2.6 10.6a.8.8 0 010-1.2l5.7-5.1c.5-.5 1.3-.1 1.3.6z" />
    <path d="M17.6 4.9v10.2c0 .7-.8 1.1-1.3.6l-5.7-5.1a.8.8 0 010-1.2l5.7-5.1c.5-.5 1.3-.1 1.3.6z" />
  </svg>
);
/** Langue. */
export const IconGlobe = (p: P) => (
  <S size={p.size}>
    <circle cx="10" cy="10" r="7" />
    <path d="M3 10h14" />
    <path d="M10 3c2.4 2 3.4 4.4 3.4 7s-1 5-3.4 7c-2.4-2-3.4-4.4-3.4-7S7.6 5 10 3z" />
  </S>
);
/** Retour au point de départ à la pause. */
export const IconReturn = (p: P) => (
  <S size={p.size}>
    <path d="M12.6 2.8v4.4M15.8 2.8v4.4" />
    <path d="M16 10v1.4a3 3 0 01-3 3H4.8" />
    <path d="M7.4 11.8l-2.6 2.6 2.6 2.6" />
  </S>
);
export const IconLoop = (p: P) => (
  <S size={p.size}>
    <path d="M3.5 9.2v-.7a3 3 0 013-3h10" />
    <path d="M14 2.9l2.6 2.6L14 8.1" />
    <path d="M16.5 10.8v.7a3 3 0 01-3 3h-10" />
    <path d="M6 17.1l-2.6-2.6L6 11.9" />
  </S>
);
export const IconVideo = (p: P) => (
  <S size={p.size}>
    <rect x="2.5" y="4.5" width="11" height="11" rx="2.2" />
    <path d="M13.5 8.6l3.4-2.2c.5-.3 1.1 0 1.1.6v6c0 .6-.6.9-1.1.6l-3.4-2.2" />
  </S>
);
export const IconGear = (p: P) => (
  <S size={p.size}>
    <circle cx="10" cy="10" r="2.6" />
    <path d="M10 1.8v2.1M10 16.1v2.1M18.2 10h-2.1M3.9 10H1.8M15.8 4.2l-1.5 1.5M5.7 14.3l-1.5 1.5M15.8 15.8l-1.5-1.5M5.7 5.7L4.2 4.2" />
    <circle cx="10" cy="10" r="5.6" />
  </S>
);
export const IconPlus = (p: P) => (
  <S size={p.size}>
    <path d="M10 4v12M4 10h12" />
  </S>
);
export const IconDots = (p: P) => (
  <S size={p.size} fill>
    <circle cx="4.5" cy="10" r="1.5" />
    <circle cx="10" cy="10" r="1.5" />
    <circle cx="15.5" cy="10" r="1.5" />
  </S>
);
export const IconWave = (p: P) => (
  <S size={p.size}>
    <path d="M2 10h1.5M5 7v6M8 4v12M11 6.5v7M14 8v4M17 9.2v1.6" />
  </S>
);
export const IconTrash = (p: P) => (
  <S size={p.size}>
    <path d="M3.5 5.5h13M8 5.5V3.8h4v1.7M5.2 5.5l.8 11h8l.8-11" />
  </S>
);
export const IconFolder = (p: P) => (
  <S size={p.size}>
    <path d="M2.5 5.5c0-.8.7-1.5 1.5-1.5h3.6l1.6 1.8H16c.8 0 1.5.7 1.5 1.5v7.2c0 .8-.7 1.5-1.5 1.5H4c-.8 0-1.5-.7-1.5-1.5z" />
  </S>
);
export const IconClock = (p: P) => (
  <S size={p.size}>
    <circle cx="10" cy="10" r="7" />
    <path d="M10 6v4.2l2.8 1.6" />
  </S>
);
export const IconList = (p: P) => (
  <S size={p.size}>
    <path d="M7 5.5h10M7 10h10M7 14.5h10M3.5 5.5h.01M3.5 10h.01M3.5 14.5h.01" />
  </S>
);
export const IconPlug = (p: P) => (
  <S size={p.size}>
    <path d="M3 10h4M13 10h4M7 6.5h3.5a3.5 3.5 0 010 7H7z" />
  </S>
);
export const IconKey = (p: P) => (
  <S size={p.size}>
    <rect x="2" y="5" width="16" height="10" rx="2" />
    <path d="M5.5 8.5h.01M8.5 8.5h.01M11.5 8.5h.01M14.5 8.5h.01M6 11.8h8" />
  </S>
);
export const IconNetwork = (p: P) => (
  <S size={p.size}>
    <circle cx="10" cy="4.5" r="2" />
    <circle cx="4.5" cy="15.5" r="2" />
    <circle cx="15.5" cy="15.5" r="2" />
    <path d="M10 6.5v4M10 10.5l-4.2 3.4M10 10.5l4.2 3.4" />
  </S>
);

/** Repère d'un type de cue (forme + couleur). */
/** Commandes externes : curseurs. */
export const IconSliders = (p: P) => (
  <S size={p.size}>
    <path d="M5 3v14M10 3v14M15 3v14" />
    <rect x="3" y="11" width="4" height="3" rx="1" fill="currentColor" />
    <rect x="8" y="5" width="4" height="3" rx="1" fill="currentColor" />
    <rect x="13" y="9" width="4" height="3" rx="1" fill="currentColor" />
  </S>
);
export const IconEye = (p: P) => (
  <S size={p.size}>
    <path d="M1.8 10s3-5.6 8.2-5.6S18.2 10 18.2 10s-3 5.6-8.2 5.6S1.8 10 1.8 10z" />
    <circle cx="10" cy="10" r="2.6" />
  </S>
);
export const IconEyeOff = (p: P) => (
  <S size={p.size}>
    <path d="M7.6 4.8A8.6 8.6 0 0110 4.4c5.2 0 8.2 5.6 8.2 5.6a14 14 0 01-2.1 2.8M12.1 14.9a8 8 0 01-2.1.3c-5.2 0-8.2-5.6-8.2-5.6a14 14 0 013-3.5" />
    <path d="M3 3l14 14" />
  </S>
);
export const IconLock = (p: P) => (
  <S size={p.size}>
    <rect x="4" y="8.6" width="12" height="8.4" rx="2" />
    <path d="M6.8 8.6V6.2a3.2 3.2 0 016.4 0v2.4" />
  </S>
);
export const IconUnlock = (p: P) => (
  <S size={p.size}>
    <rect x="4" y="8.6" width="12" height="8.4" rx="2" />
    <path d="M6.8 8.6V6.2a3.2 3.2 0 016.2-1.1" />
  </S>
);
export const IconTimer = (p: P) => (
  <S size={p.size}>
    <circle cx="10" cy="11" r="6.4" />
    <path d="M10 11V7.8M8 2.4h4" />
  </S>
);

export function CueShape({ shape, color, size = 12 }: { shape: string; color: string; size?: number }) {
  return (
    <svg viewBox="0 0 12 12" width={size} height={size} aria-hidden="true">
      {shape === 'circle' ? (
        <circle cx="6" cy="6" r="5" fill={color} />
      ) : shape === 'diamond' ? (
        <path d="M6 .8L11.2 6 6 11.2.8 6z" fill={color} />
      ) : shape === 'square' ? (
        <rect x="1.5" y="1.5" width="9" height="9" rx="1" fill={color} />
      ) : shape === 'shield' ? (
        <path d="M1.5 1.5h9v5.2L6 10.8 1.5 6.7z" fill={color} />
      ) : (
        <path d="M1 1.5h10L6 10.5z" fill={color} />
      )}
    </svg>
  );
}

/** Logo de la barre du haut (app et page web). */
export function Logo() {
  return (
    <svg viewBox="0 0 24 22" width="24" height="22" fill="none" stroke-width="2" stroke-linecap="round" aria-hidden="true">
      <path d="M2 12v3M6 9.5v8" stroke="#5a4a9e" />
      <path d="M10.5 2v18" stroke="#fff" />
      <path d="M11 2.5h6.500l-2 2.500 2 2.500H11z" fill="#fff" />
      <path d="M15 11v6M19 12.5v3M22.5 13.5v1" stroke="#a48bff" />
    </svg>
  );
}
