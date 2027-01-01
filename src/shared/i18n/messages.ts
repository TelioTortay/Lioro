// Messages d'état (moteur audio, serveurs, médias) : un code et ses valeurs, jamais une phrase. L'interface les
// écrit dans sa langue, et les réécrit quand elle change. Textes : fr.ts, en.ts (rubrique `msg`).

import { T } from './index';

type None = Record<string, never>;

export interface MsgArgs {
  /** Texte brut (erreur du système ou d'une bibliothèque) : non traduit. */
  raw: { text: string };
  off: None;
  /** Interface choisie, mais désactivée. */
  'audio.off': None;
  'audio.noDevice': None;
  'audio.connected': { n: number };
  'audio.lost': None;
  'audio.missing': { detail: string };
  'audio.notFound': None;
  'audio.busy': None;
  'audio.badRate': { rate: number; rates: number[] };
  'audio.noInput': { input: number; n: number };
  'net.noAddress': { name: string };
  'net.none': None;
  'net.all': None;
  'net.portUsed': { port: number };
  'net.portFailed': { port: number; detail: string };
  'net.listening': { port: number };
  'ltc.outputs': { n: number };
  'ltc.noChannel': None;
  'ltc.unreadable': None;
  'ltc.badRate': { rate: number };
  'ltc.notContinuous': None;
  'ltc.continuous': None;
  'ltc.breaks': { n: number };
  'tcin.none': None;
  'tcin.mtc': None;
  'tcin.artnet': { port: number };
  'tcin.ltc': { device: string; input: number };
  'tcin.noDevice': None;
  'tcin.failed': { device: string; cause: Msg };
  'tcin.lost': { detail: string };
  /** Source ouverte, mais rien n'arrive. */
  'tcin.quiet': { source: Msg };
  'media.missing': None;
  'media.notDecoded': None;
  'media.notStored': None;
  'media.decodeFailed': { cause: Msg };
  'video.noSound': None;
  'video.tooBig': None;
  'midi.unavailable': None;
  'midi.refused': None;
  'midi.output': { name: string };
  'midi.missing': { name: string };
  'midi.noOutput': None;
}

export type MsgKey = keyof MsgArgs;
export type Msg = { [K in MsgKey]: { k: K; a: MsgArgs[K] } }[MsgKey];
/** Textes des messages dans une langue ; `r` écrit un message contenu dans un autre (cause). */
export type MsgDict = { [K in MsgKey]: (a: MsgArgs[K], r: (m: Msg) => string) => string };

export function msg<K extends MsgKey>(k: K, ...a: MsgArgs[K] extends None ? [] : [MsgArgs[K]]): Msg {
  return { k, a: a[0] ?? {} } as unknown as Msg;
}

export const raw = (text: string): Msg => msg('raw', { text });

/** Texte d'un message, dans la langue en cours (ou celle de `d`). */
export function tr(m: Msg | null | undefined, d: MsgDict = T.msg): string {
  if (!m) return '';
  const f = d[m.k] as ((a: unknown, r: (m: Msg) => string) => string) | undefined;
  return f ? f(m.a, (x) => tr(x, d)) : String(m.k);
}

/** Erreur à montrer à l'utilisateur. */
export class MsgError extends Error {
  constructor(readonly msg: Msg) {
    super(tr(msg));
  }
}

export const msgOf = (e: unknown): Msg => (e instanceof MsgError ? e.msg : raw(e instanceof Error ? e.message : String(e)));
