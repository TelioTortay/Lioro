// Langues de Lioro. En ajouter une : copier en.ts, traduire, puis l'inscrire dans LANGS et DICTS.
// Un texte oublié empêche la compilation (type Dict).
//
// `T` est le dictionnaire en cours : à lire au moment de l'affichage, jamais dans une constante de module (elle
// garderait la langue du démarrage). Chaque programme (processus principal, interface, page web) a le sien.
// Le processus audio n'en a pas besoin : il envoie des messages codés (messages.ts), jamais des phrases.

import { en } from './en';
import { fr } from './fr';

export type Dict = typeof fr;
export const LANGS = { fr: 'Français', en: 'English' } as const;
export type Lang = keyof typeof LANGS;
export type LangPref = Lang | 'auto';
export const DICTS: Record<Lang, Dict> = { fr, en };

export let T: Dict = fr;

export function setLang(l: Lang): void {
  T = DICTS[l];
}

export const isLang = (v: unknown): v is Lang => typeof v === 'string' && Object.hasOwn(DICTS, v);

/** Première langue voulue (système, navigateur) que Lioro connaît ; sinon l'anglais. */
export function detectLang(wanted: readonly string[]): Lang {
  for (const w of wanted) {
    const l = w.toLowerCase().split(/[-_]/)[0];
    if (isLang(l)) return l;
  }
  return 'en';
}
