// Import de cues depuis un CSV : le format de l'export de Lioro (Morceau ; N° ; Timecode ; Type ; Nom ; Fondu ;
// Note, ou les mêmes en anglais ; chaque langue relit l'export de l'autre), un tableur, ou un autre logiciel (colonnes en anglais : Track, Type, Position, Cue No, Label, Fade, Notes).
// Séparateur « ; », « , » ou tabulation ; colonnes reconnues par leur titre (ordre libre ; Morceau, Timecode et
// Type obligatoires).

import { EXTRA_CUE_TYPES, newTrack, sanitizeCueType, TYPE_COLORS, uid } from './defaults';
import { T } from './i18n';
import { parseTc, tcToSeconds } from './timecode';
import type { Cue, CueType, Settings, Show } from './types';

/** Lignes d'un CSV (guillemets, retours à la ligne dans les champs). */
export function parseCsv(text: string): string[][] {
  text = text.replace(/^﻿/, '');
  const first = text.split(/\r?\n/, 1)[0] ?? '';
  const count = (c: string) => first.split(c).length;
  const sep = count('\t') > count(';') && count('\t') > count(',') ? '\t' : count(';') >= count(',') ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') (cell += '"'), i++;
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === sep) row.push(cell), (cell = '');
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      if (row.some((x) => x.trim() !== '')) rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== '')) rows.push(row);
  return rows;
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\(.*\)/, '')
    .trim();

const COLS: Record<'track' | 'tc' | 'type' | 'label' | 'fade' | 'note', string[]> = {
  track: ['morceau', 'track', 'titre', 'song'],
  tc: ['timecode', 'tc', 'temps', 'time', 'position'],
  type: ['type', 'departement', 'dept'],
  label: ['nom', 'name', 'label', 'cue'],
  fade: ['fondu', 'fade'],
  note: ['note', 'notes', 'commentaire', 'comment'],
};


export interface CsvImport {
  show: Show;
  added: number;
  /** Lignes ignorées : morceau inconnu, timecode illisible, doublon. */
  skipped: { line: number; reason: string }[];
  newTypes: string[];
  /** Morceaux du fichier absents du show (non créés). */
  unknownTracks: string[];
  /** Morceaux créés (sans média) pour les noms absents du show. */
  createdTracks: string[];
  /** Cues recalées sur l'heure de leur timecode (TC de début du morceau différent dans le fichier). */
  rebased: number;
}

/** Nom comparé sans casse ni accents (parenthèses gardées : « Intro (alt) » ≠ « Intro »). */
const nameKey = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

/** Nom de morceau sans numéro de tête ni extension : « 03 - Nocturne.wav » → « nocturne ». */
export const looseName = (s: string) =>
  nameKey(s)
    .replace(/\.(wav|aiff?|mp3|m4a|flac|ogg)$/, '')
    .replace(/^\d+\s*[-–.)_]?\s*/, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** Ajoute au show les cues d'un CSV (sans doublon : même morceau, temps, type et nom). */
export function importCuesCsv(
  show: Show,
  text: string,
  opts: { fallbackTrackId?: string; /** crée les morceaux absents, sans média */ createTracks?: Settings } = {},
): CsvImport | { error: string } {
  const rows = parseCsv(text);
  if (rows.length < 2) return { error: T.csv.empty };
  const head = rows[0].map(norm);
  const col = Object.fromEntries(Object.entries(COLS).map(([k, names]) => [k, head.findIndex((h) => names.includes(h))])) as Record<keyof typeof COLS, number>;
  if (col.track < 0 || col.tc < 0 || col.type < 0) return { error: T.csv.columns };
  const types: CueType[] = show.cueTypes.slice();
  const newTypes: string[] = [];
  const tracks = show.tracks.map((t) => ({ ...t, cues: t.cues.slice() }));
  const skipped: CsvImport['skipped'] = [];
  const unknown = new Set<string>();
  let added = 0;
  let rebased = 0;
  const findTrack = (tn: string) =>
    tracks.find((t) => nameKey(t.name) === nameKey(tn)) ?? (looseName(tn) ? tracks.find((t) => looseName(t.name) === looseName(tn)) : undefined);
  // un seul morceau inconnu dans le fichier : ses cues peuvent aller dans le morceau indiqué
  const names = new Set(rows.slice(1).map((r) => (col.track < r.length ? (r[col.track] ?? '').trim() : '')));
  const missing = [...names].filter((n) => !findTrack(n));
  const fallback = opts.fallbackTrackId && missing.length === 1 ? tracks.find((t) => t.id === opts.fallbackTrackId) : undefined;
  // morceaux absents créés dans l'ordre du fichier ; timecode de début : l'heure de leur première cue
  // (souvent, chaque morceau est placé sur une heure : 03:00:00:00…)
  const created: string[] = [];
  if (opts.createTracks && !fallback) {
    const st = opts.createTracks;
    for (const name of missing) {
      if (!name) continue;
      const hours = rows
        .slice(1)
        .filter((r) => (r[col.track] ?? '').trim() === name)
        .map((r) => parseTc((r[col.tc] ?? '').trim(), st.playback.defaultFps)?.h)
        .filter((h): h is number => h !== undefined);
      const h = hours.length ? Math.min(...hours) : 1;
      tracks.push(newTrack(name, null, st, `${String(h).padStart(2, '0')}:00:00:00`));
      created.push(name);
    }
  }
  rows.slice(1).forEach((r, k) => {
    const line = k + 2;
    const get = (c: number) => (c >= 0 ? (r[c] ?? '').trim() : '');
    const tn = get(col.track);
    const track = findTrack(tn) ?? fallback;
    if (!track) {
      unknown.add(tn);
      return void skipped.push({ line, reason: T.csv.noTrack(tn) });
    }
    let time = tcToSeconds(get(col.tc), track.tcStart, track.fps);
    if (time === null) return void skipped.push({ line, reason: T.csv.badTc(get(col.tc)) });
    // hors du morceau : le fichier part sans doute d'un autre TC de début (souvent HH:00:00:00).
    // On recale sur l'heure du timecode de la cue.
    const inside = (x: number) => x >= -track.preRoll - 0.5 && (!track.duration || x <= track.duration + 0.5);
    if (!inside(time)) {
      const tc = parseTc(get(col.tc), track.fps);
      const alt = tc ? tcToSeconds(get(col.tc), `${String(tc.h).padStart(2, '0')}:00:00:00`, track.fps) : null;
      if (alt !== null && inside(alt)) {
        time = alt;
        rebased++;
      } else return void skipped.push({ line, reason: T.csv.outside(get(col.tc), track.name) });
    }
    const at = time;
    const typeName = get(col.type) || 'Notes';
    let type = types.find((t) => norm(t.name) === norm(typeName) || t.id === typeName);
    if (!type) {
      // Notes, Stage : le modèle de Lioro (couleur, forme)
      const tpl = EXTRA_CUE_TYPES.find((t) => norm(t.name) === norm(typeName) && !types.some((x) => x.id === t.id));
      type = tpl ? { ...tpl } : sanitizeCueType({ id: uid(), name: typeName, color: TYPE_COLORS.find((c) => !types.some((x) => x.color === c)) ?? TYPE_COLORS[types.length % TYPE_COLORS.length], shape: 'triangle' });
      types.push(type);
      newTypes.push(typeName);
    }
    const label = get(col.label);
    const fade = Math.max(0, Number(get(col.fade).replace(',', '.').replace(/\s*s$/, '')) || 0);
    if (track.cues.some((c) => Math.abs(c.time - at) < 1e-3 && c.type === type!.id && c.label === label)) return void skipped.push({ line, reason: T.csv.duplicate });
    const cue: Cue = { id: uid(), time: at, type: type.id, label, fade, note: get(col.note) };
    track.cues.push(cue);
    added++;
  });
  for (const t of tracks) t.cues.sort((a, b) => a.time - b.time);
  return { show: { ...show, cueTypes: types, tracks }, added, skipped, newTypes, unknownTracks: [...unknown], createdTracks: created, rebased };
}

/** Extensions audio reconnues. */
export const AUDIO_EXTS = ['wav', 'aif', 'aiff', 'mp3', 'flac', 'm4a', 'aac', 'ogg'];

/**
 * Fichier audio d'un dossier pour chaque nom de morceau : même nom (extension ôtée), sinon même nom sans le
 * numéro de tête (« 03 - Nocturne » ↔ « Nocturne.wav »). Un fichier ne sert qu'une fois ; null si rien.
 */
export function matchAudioFiles(files: string[], names: string[]): (string | null)[] {
  const audio = files.filter((f) => AUDIO_EXTS.includes(f.split('.').pop()!.toLowerCase()));
  const used = new Set<string>();
  const stem = (f: string) => f.replace(/\.[^.]+$/, '');
  const pick = (test: (f: string) => boolean) => {
    const f = audio.find((x) => !used.has(x) && test(x));
    if (f) used.add(f);
    return f ?? null;
  };
  // d'abord les noms exacts, pour qu'une correspondance souple ne prenne pas le fichier d'un autre morceau
  const exact = names.map((n) => pick((f) => nameKey(stem(f)) === nameKey(n)));
  return names.map((n, i) => exact[i] ?? (looseName(n) ? pick((f) => looseName(stem(f)) === looseName(n)) : null));
}
