// Dessin sur canvas, commun à l'app et à la page web : netteté de l'écran, textes coupés à la place disponible.

/** Canvas aux pixels physiques de l'écran, en coordonnées CSS. Suivi à chaque image : la fenêtre passée d'un écran
 * à un autre (Retina ou non) change la densité sans changer la taille, et le ResizeObserver ne le voit pas. */
export function prepare(c: HTMLCanvasElement, w: number, h: number): CanvasRenderingContext2D {
  const g = c.getContext('2d')!;
  const dpr = window.devicePixelRatio || 1;
  const pw = Math.round(w * dpr);
  const ph = Math.round(h * dpr);
  if (c.width !== pw || c.height !== ph) {
    c.width = pw;
    c.height = ph;
  }
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  return g;
}

/** Largeurs de texte déjà mesurées (des centaines de noms à chaque image). */
const widths = new Map<string, number>();
document.fonts.addEventListener('loadingdone', () => widths.clear());
function textWidth(g: CanvasRenderingContext2D, text: string): number {
  const k = `${g.font}|${text}`;
  let v = widths.get(k);
  if (v === undefined) {
    if (widths.size > 5000) widths.clear();
    widths.set(k, (v = g.measureText(text).width));
  }
  return v;
}

/** Texte coupé à la place disponible ('' s'il n'en resterait rien de lisible). */
function shorten(g: CanvasRenderingContext2D, text: string, room: number): string {
  if (textWidth(g, text) <= room) return text;
  let n = Math.min(text.length - 1, Math.ceil(room / 4));
  while (n > 2 && textWidth(g, `${text.slice(0, n)}…`) > room) n--;
  return n > 2 ? `${text.slice(0, n).trimEnd()}…` : '';
}

/** Nom d'une cue sur une ou deux lignes. */
export function wrap(g: CanvasRenderingContext2D, text: string, room: number, two: boolean): string[] {
  const words = text.split(' ');
  if (two && words.length > 1 && textWidth(g, text) > room) {
    let k = words.length - 1;
    while (k > 0 && textWidth(g, words.slice(0, k).join(' ')) > room) k--;
    if (k > 0) return [words.slice(0, k).join(' '), shorten(g, words.slice(k).join(' '), room)].filter(Boolean);
  }
  const one = shorten(g, text, room);
  return one ? [one] : [];
}
