// Raccourcis des menus dessinés par la page (Windows, Linux) : la barre de titre masquée emporte la barre de menus
// native, et avec elle ses raccourcis. Les raccourcis arrivent sous la forme « Ctrl+Shift+A », quelle que soit la
// langue ; `accelText` les écrit pour l'affichage.

import { T } from './i18n';

export interface KeyLike {
  key: string;
  code: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}

/**
 * Le raccourci `accel` correspond-il à la touche ? Lettres d'après le caractère (Ctrl+Z reste Ctrl+Z en
 * AZERTY), chiffres d'après la position (en AZERTY, « 1 » demande Maj), « + » avec ou sans Maj.
 */
export function matchAccel(accel: string, e: KeyLike): boolean {
  const parts = accel.split('+');
  const key = parts.pop()!;
  const ctrl = parts.includes('Ctrl');
  const shift = parts.includes('Shift');
  const alt = parts.includes('Alt');
  if (e.ctrlKey !== ctrl || e.altKey !== alt || e.metaKey) return false;
  if (key === 'Plus') return e.key === '+' || e.key === '=' || e.code === 'NumpadAdd';
  if (e.shiftKey !== shift) return false;
  if (/^[A-Z]$/.test(key)) return e.key.toUpperCase() === key;
  if (/^[0-9]$/.test(key)) return e.code === `Digit${key}` || e.code === `Numpad${key}`;
  if (key === '-') return e.key === '-' || e.code === 'NumpadSubtract';
  return e.key === key;
}

/** Raccourci à afficher : « Ctrl+Maj+A » en français. */
export const accelText = (accel: string): string => accel.replace('Shift', T.shift);

/** Raccourcis d'édition laissés au navigateur dans un champ texte (et copier / coller partout). */
export function nativeEditing(accel: string, typing: boolean): boolean {
  if (['Ctrl+X', 'Ctrl+C', 'Ctrl+V', 'Ctrl+A'].includes(accel)) return true;
  return typing && ['Ctrl+Z', 'Ctrl+Shift+Z', 'Ctrl+Y'].includes(accel);
}
