// OSC 1.0 : encodage / décodage des messages (UDP), et messages des cues écrits en texte.
// Texte d'un message : l'adresse puis les arguments, séparés par des espaces ; un argument entre guillemets
// est une chaîne (espaces permis), un nombre entier est envoyé en int32, un nombre à virgule en float32, le
// reste en chaîne. Ex. : /gma3/cmd "Go+ Sequence 12 Cue {label}"    /cue/fire 3 0.5
// Champs remplis au passage d'une cue : {label} {type} {tc} {fade} {track} {n} (numéro de la cue dans le morceau).

/** `{ float }` : nombre envoyé en float32 même s'il est entier (1.0). */
export type OscArg = number | string | boolean | { float: number };
export interface OscMessage {
  address: string;
  args: OscArg[];
}

function pad4(n: number): number {
  return (n + 3) & ~3;
}

function oscString(s: string): Buffer {
  const b = Buffer.from(s, 'utf8');
  const out = Buffer.alloc(pad4(b.length + 1));
  b.copy(out);
  return out;
}

/** Arguments typés : entier → i, nombre → f, booléen → T/F, sinon chaîne. */
export function encodeOsc(m: OscMessage): Buffer {
  let tags = ',';
  const parts: Buffer[] = [];
  for (const a of m.args) {
    if (typeof a === 'boolean') tags += a ? 'T' : 'F';
    else if (typeof a === 'object') {
      tags += 'f';
      const b = Buffer.alloc(4);
      b.writeFloatBE(a.float);
      parts.push(b);
    }
    else if (typeof a === 'number' && Number.isInteger(a) && Math.abs(a) < 2 ** 31) {
      tags += 'i';
      const b = Buffer.alloc(4);
      b.writeInt32BE(a);
      parts.push(b);
    } else if (typeof a === 'number') {
      tags += 'f';
      const b = Buffer.alloc(4);
      b.writeFloatBE(a);
      parts.push(b);
    } else {
      tags += 's';
      parts.push(oscString(a));
    }
  }
  return Buffer.concat([oscString(m.address), oscString(tags), ...parts]);
}

function readString(b: Buffer, at: number): [string, number] {
  let end = at;
  while (end < b.length && b[end] !== 0) end++;
  return [b.toString('utf8', at, end), pad4(end + 1)];
}

/** Messages d'un paquet (les bundles sont dépliés). */
export function decodeOsc(b: Buffer): OscMessage[] {
  if (b.length < 4) return [];
  if (b.toString('ascii', 0, 8) === '#bundle\0') {
    const out: OscMessage[] = [];
    let at = 16;
    while (at + 4 <= b.length) {
      const n = b.readInt32BE(at);
      at += 4;
      if (n <= 0 || at + n > b.length) break;
      out.push(...decodeOsc(b.subarray(at, at + n)));
      at += n;
    }
    return out;
  }
  const [address, a1] = readString(b, 0);
  if (!address.startsWith('/')) return [];
  if (a1 >= b.length) return [{ address, args: [] }];
  const [tags, a2] = readString(b, a1);
  let at = a2;
  const args: OscArg[] = [];
  for (const t of tags.slice(1)) {
    if (t === 'i' && at + 4 <= b.length) args.push(b.readInt32BE(at)), (at += 4);
    else if (t === 'f' && at + 4 <= b.length) args.push(b.readFloatBE(at)), (at += 4);
    else if (t === 'd' && at + 8 <= b.length) args.push(b.readDoubleBE(at)), (at += 8);
    else if (t === 's' || t === 'S') {
      const [s, next] = readString(b, at);
      args.push(s);
      at = next;
    } else if (t === 'T') args.push(true);
    else if (t === 'F') args.push(false);
    else if (t === 'h' && at + 8 <= b.length) args.push(Number(b.readBigInt64BE(at))), (at += 8);
    else break;
  }
  return [{ address, args }];
}

/** Message écrit en texte → message OSC (null si l'adresse manque). */
export function parseOscText(text: string): OscMessage | null {
  const tokens: { v: string; quoted: boolean }[] = [];
  const re = /"((?:[^"\\]|\\.)*)"|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text.trim()))) tokens.push(m[1] !== undefined ? { v: m[1].replace(/\\(.)/g, '$1'), quoted: true } : { v: m[2], quoted: false });
  const head = tokens.shift();
  if (!head || !head.v.startsWith('/')) return null;
  const args = tokens.map(({ v, quoted }): OscArg => {
    if (quoted) return v;
    if (/^-?\d+$/.test(v)) return parseInt(v, 10);
    if (/^-?\d*[.,]\d+$|^-?\d+[.,]$/.test(v)) return { float: parseFloat(v.replace(',', '.')) };
    if (v === 'true' || v === 'false') return v === 'true';
    return v;
  });
  return { address: head.v, args };
}

/** Remplit les champs d'un message de cue. */
export function fillOscText(text: string, f: { label: string; type: string; tc: string; fade: number; track: string; n: number }): string {
  return text.replace(/\{(label|type|tc|fade|track|n)\}/g, (_, k: keyof typeof f) => String(f[k]));
}
