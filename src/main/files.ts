// Fichiers du show : médias déplacés (retrouvés à côté du show), « Rassembler le show et ses médias »,
// export de la liste des cues (CSV, PDF).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DICTS, T } from '../shared/i18n';
import { formatTcAt } from '../shared/timecode';
import { visibleCues, type Show } from '../shared/types';

/** Dossiers de médias d'un show rassemblé, dans toutes les langues (un show passe d'un poste à l'autre). */
const MEDIA_DIRS = Object.values(DICTS).map((d) => d.files.mediaDir);

/**
 * Médias introuvables à leur chemin : cherchés à côté du show (et dans son dossier « Médias » ou « Media »), là où
 * « Rassembler » les range. Renvoie le show corrigé et le nombre de chemins retrouvés.
 */
export function resolveMoved(show: Show, showFile: string): { show: Show; fixed: number } {
  const dir = path.dirname(showFile);
  let fixed = 0;
  const find = (p: string | null): string | null => {
    if (!p || fs.existsSync(p)) return p;
    const base = path.basename(p.replace(/\\/g, '/'));
    for (const c of [path.join(dir, base), ...MEDIA_DIRS.map((d) => path.join(dir, d, base))]) {
      if (fs.existsSync(c)) {
        fixed++;
        return c;
      }
    }
    return p;
  };
  const tracks = show.tracks.map((t) => ({ ...t, media: find(t.media), video: find(t.video), ltcFile: find(t.ltcFile) }));
  return { show: { ...show, tracks }, fixed };
}

/**
 * Show passé en argument (double-clic sous Windows et Linux), ou undefined. Les bureaux Linux donnent une adresse
 * « file:// » ; un chemin relatif part du dossier `cwd`, celui du lancement.
 */
export function showArg(argv: string[], cwd: string): string | undefined {
  for (const a of argv.slice(1)) {
    if (!a.toLowerCase().endsWith('.lioro')) continue;
    try {
      const file = a.startsWith('file://') ? fileURLToPath(a) : path.resolve(cwd, a);
      if (fs.existsSync(file)) return file;
    } catch {
      /* adresse illisible */
    }
  }
  return undefined;
}

/** Nom de fichier tiré du nom du show : sans les caractères interdits sous Mac et Windows (« 12/03 » → « 12-03 »). */
export function safeFileName(name: string): string {
  const s = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/^[\s.]+|[\s.]+$/g, '');
  return s || 'Show';
}

/** Copie le show et tous ses médias dans `dest` (dossier créé). Renvoie le chemin du nouveau show. */
export async function collectShow(show: Show, dest: string): Promise<{ file: string; copied: number; missing: string[]; mediaDir: string }> {
  // copie déjà faite dans une autre langue : on garde son dossier de médias
  const mediaDir = path.join(dest, MEDIA_DIRS.find((d) => fs.existsSync(path.join(dest, d))) ?? T.files.mediaDir);
  await fs.promises.mkdir(mediaDir, { recursive: true });
  const mapped = new Map<string, string>();
  const taken = new Set<string>();
  const missing: string[] = [];
  let copied = 0;
  const place = async (p: string | null): Promise<string | null> => {
    if (!p) return p;
    const known = mapped.get(p);
    if (known) return known;
    if (!fs.existsSync(p)) {
      missing.push(p);
      return p;
    }
    // deux fichiers du même nom venant de dossiers différents : suffixe
    const ext = path.extname(p);
    const stem = path.basename(p, ext);
    let name = `${stem}${ext}`;
    for (let k = 2; taken.has(name.toLowerCase()); k++) name = `${stem} (${k})${ext}`;
    taken.add(name.toLowerCase());
    const target = path.join(mediaDir, name);
    const st = await fs.promises.stat(p);
    const there = await fs.promises.stat(target).catch(() => null);
    if (!there || there.size !== st.size) {
      await fs.promises.copyFile(p, target);
      copied++;
    }
    mapped.set(p, target);
    return target;
  };
  const tracks = [];
  for (const t of show.tracks) tracks.push({ ...t, media: await place(t.media), video: await place(t.video), ltcFile: await place(t.ltcFile) });
  const file = path.join(dest, `${safeFileName(show.name)}.lioro`);
  await fs.promises.writeFile(file, JSON.stringify({ ...show, tracks }, null, 2));
  return { file, copied, missing, mediaDir: path.basename(mediaDir) };
}

// ---------------------------------------------------------------- export des cues

interface Row {
  track: string;
  n: number;
  tc: string;
  type: string;
  color: string;
  label: string;
  fade: number;
  note: string;
}

function rows(show: Show): { track: Show['tracks'][number]; rows: Row[] }[] {
  const types = new Map(show.cueTypes.map((t) => [t.id, t]));
  return show.tracks.map((t) => ({
    track: t,
    rows: visibleCues(t.cues, show.cueTypes).map((c, i) => ({
      track: t.name,
      n: i + 1,
      tc: formatTcAt(c.time, t.tcStart, t.fps),
      type: types.get(c.type)?.name ?? c.type,
      color: types.get(c.type)?.color ?? '#888888',
      label: c.label,
      fade: c.fade,
      note: c.note,
    })),
  }));
}

/** CSV lisible par Excel / Numbers dans la langue en cours (« ; » et virgule décimale en français), BOM UTF-8. */
export function cuesCsv(show: Show): string {
  const sep = T.files.csvSep;
  const q = (v: string | number) => {
    const s = String(v);
    return s.includes(sep) || /["\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [T.files.csvHead.join(sep)];
  for (const g of rows(show)) for (const r of g.rows) lines.push([r.track, r.n, r.tc, r.type, r.label, T.num(r.fade), r.note].map(q).join(sep));
  return '﻿' + lines.join('\r\n') + '\r\n';
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** Liste des cues en page HTML à imprimer (rendue en PDF par le processus principal). */
export function cuesHtml(show: Show): string {
  const date = new Date().toLocaleDateString(T.files.locale, { day: 'numeric', month: 'long', year: 'numeric' });
  const sections = rows(show)
    .map(
      (g, i) => `
    <section>
      <h2><span class="n">${i + 1}.</span> ${esc(g.track.name)}</h2>
      <p class="meta">TC ${esc(g.track.tcStart)} · ${T.rate(g.track.fps)} · ${T.files.cues(g.rows.length)}</p>
      ${
        g.rows.length
          ? `<table><thead><tr><th class="c-n">${T.files.number}</th><th class="c-tc">Timecode</th><th class="c-type">${T.type}</th><th>${T.name}</th><th class="c-fade">${T.fade}</th><th>${T.files.note}</th></tr></thead><tbody>
        ${g.rows
          .map(
            (r) =>
              `<tr><td class="c-n">${r.n}</td><td class="c-tc mono">${r.tc}</td><td class="c-type"><i style="background:${esc(r.color)}"></i>${esc(r.type)}</td><td class="c-name">${esc(r.label || '—')}</td><td class="c-fade mono">${r.fade ? `${T.num(r.fade)} s` : ''}</td><td class="c-note">${esc(r.note)}</td></tr>`,
          )
          .join('')}
      </tbody></table>`
          : `<p class="empty">${T.files.noCue}</p>`
      }
    </section>`,
    )
    .join('');
  return `<!DOCTYPE html><html lang="${T.files.lang}"><head><meta charset="utf-8"><title>${esc(show.name)}</title><style>
  @page { size: A4; margin: 14mm 12mm; }
  body { font: 10pt -apple-system, "Segoe UI", system-ui, sans-serif; color: #16161a; margin: 0; }
  header { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 2px solid #16161a; padding-bottom: 6px; margin-bottom: 14px; }
  header h1 { font-size: 18pt; margin: 0; }
  header span { color: #666; font-size: 9pt; }
  section { margin-bottom: 18px; }
  h2 { font-size: 12.5pt; margin: 0 0 2px; break-after: avoid; }
  h2 .n { color: #888; font-weight: 500; }
  .meta { margin: 0 0 6px; color: #666; font-size: 8.5pt; }
  table { width: 100%; border-collapse: collapse; }
  thead { display: table-header-group; }
  th { text-align: left; font-size: 7.5pt; text-transform: uppercase; letter-spacing: .5px; color: #666; border-bottom: 1px solid #bbb; padding: 4px 6px; }
  td { padding: 4px 6px; border-bottom: 1px solid #e4e4e8; vertical-align: top; }
  tr { break-inside: avoid; }
  .mono { font-family: "SF Mono", Menlo, Consolas, monospace; font-size: 9pt; }
  .c-n { width: 22px; color: #888; } .c-tc { width: 86px; } .c-type { width: 96px; white-space: nowrap; } .c-fade { width: 46px; text-align: right; }
  .c-name { font-weight: 600; } .c-note { color: #444; }
  .c-type i { display: inline-block; width: 8px; height: 8px; border-radius: 2px; margin-right: 6px; vertical-align: 0; }
  .empty { color: #888; font-style: italic; }
  </style></head><body><header><h1>${esc(show.name)}</h1><span>${T.files.cueList} · ${date}</span></header>${sections}</body></html>`;
}
