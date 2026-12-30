#!/bin/bash
# Signature Developer ID de l'app Mac (runtime renforcé et horodatage, exigés par la notarisation).
#   bash scripts/sign-mac.sh <chemin de Lioro.app>
# Le certificat « Developer ID Application » est pris dans le trousseau. Rien de secret ici.
# On signe de l'intérieur vers l'extérieur : bibliothèques, frameworks, apps auxiliaires, puis l'app.
# Droits (entitlements.mac.plist) : JIT pour Chromium, entrée audio pour le LTC reçu. Le moteur audio tourne
# dans une app auxiliaire : elles les reçoivent aussi.
set -euo pipefail
app="${1:?chemin de Lioro.app}"
ent="$(cd "$(dirname "$0")" && pwd)/entitlements.mac.plist"
id="${LIORO_SIGN_ID:-Developer ID Application}"
sign() { codesign --force --timestamp --options runtime --sign "$id" "$@"; }

# tous les binaires Mach-O, reconnus à leur contenu : une liste de noms en oublierait à une mise à jour d'Electron
machos() { find "$app/Contents" -type f -print0 | xargs -0 file --no-pad | sed -n 's/: *Mach-O.*//p'; }
list="$(machos)"

while IFS= read -r f; do
  # exécutables des apps et binaires principaux des frameworks : signés avec leur dossier, plus bas
  case "$f" in */Contents/MacOS/*) continue ;; esac
  case "$f" in *"/$(basename "$f").framework/Versions/"*"/$(basename "$f")") continue ;; esac
  sign "$f"
done <<< "$list"
for f in "$app"/Contents/Frameworks/*.framework; do sign "$f"; done
for f in "$app"/Contents/Frameworks/*.app; do sign --entitlements "$ent" "$f"; done
sign --entitlements "$ent" "$app"
codesign --verify --deep --strict --verbose=1 "$app"

# ce qu'Apple refuse à la notarisation, contrôlé ici sur chaque binaire
bad=0
while IFS= read -r f; do
  info="$(codesign -dv --verbose=2 "$f" 2>&1 || true)"
  for want in 'Authority=Developer ID Application' 'Timestamp=' '(runtime)'; do
    grep -qF "$want" <<< "$info" || { echo "manque « $want » : $f" >&2; bad=1; }
  done
done <<< "$list"
[ "$bad" = 0 ] || exit 1
echo "$(wc -l <<< "$list" | tr -d ' ') binaires signés et vérifiés"
