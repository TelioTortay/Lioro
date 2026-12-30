"""Fond de la fenêtre du .dmg (build/dmg/background.svg) : fond sombre, deux cases blanches pour les icônes, et entre
elles une petite waveform dessinée comme celle du logo.

Le Finder ne sait pas masquer le nom des icônes, mais il l'écrit en noir : les cases s'arrêtent juste au-dessus, et le
nom se perd dans le fond sombre. Ne pas éclaircir le fond, ni agrandir les cases vers le bas.
    python3 scripts/make-dmg-background.py
Le rendu (background.tiff, 1x et 2x) et la disposition (DS_Store) sont faits une fois sur un Mac, et versionnés.
"""
import math, random

W, H, Y = 660, 400, 186            # fenêtre ; centre des icônes (128 px, posées à x = 170 et 490, noms en corps 10)
BOX = 146                          # côté des cases
X0, X1, HEAD = 278, 382, 330       # waveform et tête de lecture


def wave(amp):
    rnd = random.Random(3)
    ph = [rnd.uniform(0, 6.28) for _ in range(3)]
    pts = []
    for x in range(X0, X1 + 1):
        t = (x - X0) / (X1 - X0)
        v = 0.45 + 0.28 * math.sin(t * 9 + ph[0]) + 0.17 * math.sin(t * 21 + ph[1]) + 0.10 * math.sin(t * 47 + ph[2])
        pts.append((x, max(0.8, amp * math.sin(math.pi * t) ** 0.7 * max(0.06, v))))
    return ' '.join([f'{x},{Y - h:.1f}' for x, h in pts] + [f'{x},{Y + h:.1f}' for x, h in reversed(pts)])


big, small = wave(26), wave(15)
svg = f'''<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">
<rect width="{W}" height="{H}" fill="#0b0b0d"/>
<clipPath id="l"><rect width="{HEAD}" height="{H}"/></clipPath>
<clipPath id="r"><rect x="{HEAD}" width="{W}" height="{H}"/></clipPath>
<g clip-path="url(#l)"><polygon points="{big}" fill="#5b45f5" opacity=".55"/><polygon points="{small}" fill="#8f7bff"/></g>
<g clip-path="url(#r)"><polygon points="{big}" fill="#3a3a44"/><polygon points="{small}" fill="#5c5c69"/></g>
<rect x="{HEAD - 0.75}" y="{Y - 40}" width="1.5" height="80" fill="#fff"/>
<path d="M{HEAD - 6} {Y - 46}h12l-6 9z" fill="#fff"/>
<rect x="{170 - BOX / 2:g}" y="{Y - BOX / 2:g}" width="{BOX}" height="{BOX}" rx="32" fill="#fff"/>
<rect x="{490 - BOX / 2:g}" y="{Y - BOX / 2:g}" width="{BOX}" height="{BOX}" rx="32" fill="#fff"/>
</svg>
'''
open('build/dmg/background.svg', 'w').write(svg)
