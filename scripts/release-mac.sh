#!/bin/bash
# App Mac prête à distribuer : signée, notarisée par Apple, en .dmg et en .zip (à lancer sur un Mac).
#   node scripts/build.mjs && node scripts/fetch-natives.mjs darwin arm64 && node scripts/pack-mac.mjs
#   bash scripts/release-mac.sh
# Notarisation : profil rangé dans le trousseau par « xcrun notarytool store-credentials » (« notarisation » par
# défaut, sinon LIORO_NOTARY_PROFILE). Aucun secret ici.
set -euo pipefail
cd "$(dirname "$0")/.."
version="$(node -p "require('./package.json').version")"
profile="${LIORO_NOTARY_PROFILE:-notarisation}"
base="release/Lioro-$version-mac-arm64"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

notarize() { # fichier envoyé à Apple ; en cas de refus, on affiche le détail et on s'arrête
  xcrun notarytool submit "$1" --keychain-profile "$profile" --wait --timeout 45m --output-format json > "$work/result.json"
  node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1]));console.log("Apple :",r.status);process.exit(r.status==="Accepted"?0:1)' "$work/result.json" && return
  xcrun notarytool log "$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1])).id' "$work/result.json")" --keychain-profile "$profile"
  exit 1
}

mkdir "$work/dmg"
ditto -x -k "$base.zip" "$work/dmg"
app="$work/dmg/Lioro.app"
bash scripts/sign-mac.sh "$app"
ditto -c -k --keepParent "$app" "$work/app.zip"
notarize "$work/app.zip"
xcrun stapler staple "$app"

rm "$base.zip"
ditto -c -k --keepParent "$app" "$base.zip"
ln -s /Applications "$work/dmg/Applications"
rm -f "$base.dmg"
# habillage de la fenêtre (build/dmg) : la disposition retrouve le fond par le nom du volume, toujours « Lioro »
cp build/dmg/DS_Store "$work/dmg/.DS_Store"
cp build/dmg/background.tiff "$work/dmg/.background.tiff"
hdiutil create -quiet -volname Lioro -srcfolder "$work/dmg" -fs HFS+ -format UDZO "$base.dmg"
codesign --timestamp --sign "${LIORO_SIGN_ID:-Developer ID Application}" "$base.dmg"
notarize "$base.dmg"
xcrun stapler staple "$base.dmg"
xcrun stapler validate "$base.dmg"
ls -l "$base".*
