// App macOS (Apple Silicon) construite depuis Windows ou Linux, non signée : release/Lioro-<version>-mac-arm64.zip
//   node scripts/build.mjs && node scripts/fetch-natives.mjs darwin arm64 && node scripts/pack-mac.mjs
//
// electron-builder refuse de construire pour macOS hors d'un Mac. On assemble donc l'app à la main, sans
// jamais extraire Electron sur le disque (ses liens symboliques internes ne survivraient pas sous Windows) :
// l'archive officielle d'Electron pour macOS est modifiée entrée par entrée, attributs Unix compris.
//  - Electron.app -> Lioro.app (nom, identifiant), sans l'application par défaut d'Electron ; exécutable et
//    apps auxiliaires renommés « Lioro » / « Lioro Helper… » (comme electron-packager) : sinon macOS nomme
//    « Electron » l'app qui demande l'accès au micro ou au réseau local ;
//  - Contents/Resources/app : dist/ + package.json + modules natifs nécessaires à l'exécution, en version macOS ;
// L'app sort non signée : scripts/release-mac.sh la signe, la notarise et fait le .dmg.

import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const AdmZip = require('adm-zip');
const { downloadArtifact } = require('@electron/get');
const { MODULES, checkAppContent } = require('./app-content.cjs');

const arch = 'arm64';
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const electronVersion = JSON.parse(fs.readFileSync(require.resolve('electron/package.json'), 'utf8')).version;
const out = path.resolve('release', `Lioro-${pkg.version}-mac-${arch}.zip`);

console.log(`Electron ${electronVersion} macOS ${arch}…`);
const electronZip = await downloadArtifact({ version: electronVersion, platform: 'darwin', arch, artifactName: 'electron' });
const zip = new AdmZip(electronZip);

const APP = 'Lioro.app/';
const RES = `${APP}Contents/Resources/`;
// droits Unix (adm-zip ajoute lui-même le type « fichier ») ; les entrées ajoutées sont marquées « créées
// sous Unix », sinon l'utilitaire d'archive de macOS ignore leurs droits
const FILE = 0o644;


// licences d'Electron et de Chromium : à côté de l'app dans l'archive d'Electron, rangées ici dans l'app
for (const [from, to] of [['LICENSE', 'LICENSE.electron.txt'], ['LICENSES.chromium.html', 'LICENSES.chromium.html']]) {
  const e = zip.getEntries().find((x) => x.entryName === from);
  if (!e) throw new Error(`${from} absent de l'archive d'Electron`);
  e.entryName = RES + to;
}
// numéro de version d'Electron, à côté de l'app : il apparaîtrait dans la fenêtre du .dmg
zip.deleteEntry('version');
// renommage de l'app, sans l'application par défaut d'Electron
for (const e of zip.getEntries()) {
  if (!e.entryName.startsWith('Electron.app/')) continue;
  if (e.entryName === 'Electron.app/Contents/Resources/default_app.asar') {
    zip.deleteEntry(e);
    continue;
  }
  e.entryName = APP + e.entryName.slice('Electron.app/'.length);
}
// exécutable et apps auxiliaires : « Lioro », « Lioro Helper (GPU) »… Electron cherche ses auxiliaires sous
// le nom de l'app (CFBundleName) ; leurs Info.plist sont mis à jour plus bas
const HELPERS = ['', ' (GPU)', ' (Plugin)', ' (Renderer)'];
for (const e of zip.getEntries()) {
  let n = e.entryName;
  if (n === `${APP}Contents/MacOS/Electron`) n = `${APP}Contents/MacOS/Lioro`;
  for (const h of HELPERS) {
    const from = `${APP}Contents/Frameworks/Electron Helper${h}.app/`;
    if (!n.startsWith(from)) continue;
    n = `${APP}Contents/Frameworks/Lioro Helper${h}.app/` + n.slice(from.length).replace(`Contents/MacOS/Electron Helper${h}`, `Contents/MacOS/Lioro Helper${h}`);
  }
  e.entryName = n;
}
for (const h of HELPERS) {
  const entry = zip.getEntries().find((e) => e.entryName === `${APP}Contents/Frameworks/Lioro Helper${h}.app/Contents/Info.plist`);
  if (!entry) throw new Error(`Info.plist de Lioro Helper${h} introuvable`);
  let p = entry.getData().toString('utf8');
  const set = (key, value) => {
    const re = new RegExp(`(<key>${key}</key>\\s*<string>)[^<]*(</string>)`);
    if (re.test(p)) p = p.replace(re, `$1${value}$2`);
  };
  // Electron ne déclare pas l'exécutable de ses apps auxiliaires : on l'ajoute, sinon rcodesign ne les scelle pas
  // et la signature de l'app est incomplète
  if (!p.includes('<key>CFBundleExecutable</key>')) p = p.replace('<dict>', '<dict>\n\t<key>CFBundleExecutable</key>\n\t<string></string>');
  set('CFBundleExecutable', `Lioro Helper${h}`);
  set('CFBundleName', `Lioro Helper${h}`);
  set('CFBundleDisplayName', `Lioro Helper${h}`);
  set('CFBundleIdentifier', `fr.lioro.app.helper${h ? '.' + h.slice(2, -1).toLowerCase() : ''}`);
  entry.setData(Buffer.from(p, 'utf8'));
}

// identifiant propre à Lioro pour l'autorisation « Réseau local » de macOS (voir scripts/after-pack.cjs)
{
  const { patchMachO, uuidFor } = require('./after-pack.cjs');
  const exe = zip.getEntries().find((e) => e.entryName === `${APP}Contents/MacOS/Lioro`);
  const buf = exe.getData();
  if (!patchMachO(buf, uuidFor(pkg.build.appId))) throw new Error('LC_UUID introuvable');
  exe.setData(buf);
}

// Info.plist : nom, identifiant et exécutable
// (recherche dans la liste : l'index interne de l'archive garde les anciens noms)
const plistEntry = zip.getEntries().find((e) => e.entryName === `${APP}Contents/Info.plist`);
let plist = plistEntry.getData().toString('utf8');
const setKey = (key, value) => {
  const re = new RegExp(`(<key>${key}</key>\\s*<string>)[^<]*(</string>)`);
  plist = re.test(plist) ? plist.replace(re, `$1${value}$2`) : plist.replace('<dict>', `<dict>\n\t<key>${key}</key>\n\t<string>${value}</string>`);
};
setKey('CFBundleName', 'Lioro');
setKey('CFBundleDisplayName', 'Lioro');
setKey('CFBundleIdentifier', 'fr.lioro.app');
setKey('CFBundleExecutable', 'Lioro');
setKey('CFBundleShortVersionString', pkg.version);
setKey('CFBundleVersion', pkg.version);
// macOS 15+ : sans cette phrase, pas de demande d'accès au réseau local (et accès refusé en silence)
setKey('NSLocalNetworkUsageDescription', pkg.build.mac.extendInfo.NSLocalNetworkUsageDescription);
// entrée audio (LTC reçu) : la demande d'accès macOS affiche cette phrase
setKey('NSMicrophoneUsageDescription', pkg.build.mac.extendInfo.NSMicrophoneUsageDescription);
// ces phrases en français, quand macOS est en français (InfoPlist.strings) ; en anglais sinon (ci-dessus)
const PLIST_FR = {
  NSLocalNetworkUsageDescription: 'Lioro envoie et reçoit le timecode Art-Net et les commandes OSC, et sert sa page web sur le réseau local.',
  NSMicrophoneUsageDescription: 'Lioro lit le timecode LTC reçu sur une entrée audio, quand vous choisissez cette source.',
};
zip.addFile(`${APP}Contents/Resources/fr.lproj/InfoPlist.strings`, Buffer.from(Object.entries(PLIST_FR).map(([k, v]) => `${k} = "${v}";\n`).join(''), 'utf8'), '', FILE);
// fichiers de show (.lioro) : type déclaré par Lioro (double-clic dans le Finder, icône de document)
if (!plist.includes('<key>CFBundleDocumentTypes</key>')) {
  const doc = `
	<key>CFBundleDocumentTypes</key>
	<array>
		<dict>
			<key>CFBundleTypeName</key>
			<string>Show Lioro</string>
			<key>CFBundleTypeRole</key>
			<string>Editor</string>
			<key>LSHandlerRank</key>
			<string>Owner</string>
			<key>CFBundleTypeIconFile</key>
			<string>lioro.icns</string>
			<key>CFBundleTypeExtensions</key>
			<array><string>lioro</string></array>
			<key>LSItemContentTypes</key>
			<array><string>fr.lioro.show</string></array>
		</dict>
	</array>
	<key>UTExportedTypeDeclarations</key>
	<array>
		<dict>
			<key>UTTypeIdentifier</key>
			<string>fr.lioro.show</string>
			<key>UTTypeDescription</key>
			<string>Show Lioro</string>
			<key>UTTypeIconFile</key>
			<string>lioro.icns</string>
			<key>UTTypeConformsTo</key>
			<array><string>public.data</string><string>public.content</string></array>
			<key>UTTypeTagSpecification</key>
			<dict>
				<key>public.filename-extension</key>
				<array><string>lioro</string></array>
				<key>public.mime-type</key>
				<string>application/x-lioro</string>
			</dict>
		</dict>
	</array>`;
  plist = plist.replace('<dict>', `<dict>${doc}`);
}
plistEntry.setData(Buffer.from(plist, 'utf8'));
{
  const docIcon = path.resolve('build', 'lioro.icns');
  if (!fs.existsSync(docIcon)) throw new Error('build/lioro.icns absent (node scripts/make-icon.mjs)');
  zip.addFile(`${APP}Contents/Resources/lioro.icns`, fs.readFileSync(docIcon), '', FILE);
}

// icône d'Lioro (scripts/make-icon.mjs) à la place de celle d'Electron (fichier désigné par CFBundleIconFile)
{
  const iconFile = (plist.match(/<key>CFBundleIconFile<\/key>\s*<string>([^<]*)/) || [])[1] || 'electron.icns';
  const name = iconFile.endsWith('.icns') ? iconFile : iconFile + '.icns';
  const iconEntry = zip.getEntries().find((e) => e.entryName === `${APP}Contents/Resources/${name}`);
  const icns = path.resolve('build', 'icon.icns');
  if (iconEntry && fs.existsSync(icns)) iconEntry.setData(fs.readFileSync(icns));
  else console.warn('icône : build/icon.icns absent (node scripts/make-icon.mjs) ou entrée introuvable ; icône d\'Electron conservée');
}

let count = 0, bytes = 0;
const added = [];
const add = (entry, file, attr = FILE) => {
  const data = fs.readFileSync(file);
  zip.addFile(entry, data, '', attr);
  added.push(entry);
  count++;
  bytes += data.length;
};
const addDir = (srcDir, destDir, skip = () => false) => {
  for (const f of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const src = path.join(srcDir, f.name), rel = destDir + f.name;
    if (skip(src, f)) continue;
    if (f.isDirectory()) addDir(src, rel + '/', skip);
    else add(rel, src);
  }
};

// application : bundles (sans outils ni sources maps)
addDir('dist', `${RES}app/dist/`, (src, f) => src === path.join('dist', 'tools') || (f.isFile() && f.name.endsWith('.map')));
const appPkg = { name: pkg.name, productName: pkg.productName, version: pkg.version, main: pkg.main, description: pkg.description };
zip.addFile(`${RES}app/package.json`, Buffer.from(JSON.stringify(appPkg, null, 2)), '', FILE);
added.push(`${RES}app/package.json`);
for (const f of ['LICENSE', 'THIRD_PARTY_LICENSES.md']) add(`${RES}app/${f}`, f);

// modules nécessaires à l'exécution (le reste est dans les bundles)
// (dossiers de node_modules : certains paquets n'exposent pas leur package.json via "exports")
const nm = (m) => {
  const d = path.resolve('node_modules', m);
  if (!fs.existsSync(path.join(d, 'package.json'))) throw new Error(`module manquant : ${m}`);
  return d;
};
for (const [m, files] of Object.entries(MODULES)) for (const f of files) add(`${RES}app/node_modules/${m}/${f}`, path.join(nm(m), f));
// audify : binaire macOS précompilé à la place du binaire de la machine de build
const natives = path.resolve('build', 'natives', `audify-darwin-${arch}`, 'build', 'Release');
if (!fs.existsSync(natives)) throw new Error('audify : binaire macOS absent (node scripts/fetch-natives.mjs darwin arm64)');
addDir(natives, `${RES}app/node_modules/audify/build/Release/`);

// rien d'autre que l'app, et rien ne manque : sinon on n'écrit pas l'archive
{
  const beside = zip.getEntries().map((e) => e.entryName).filter((n) => !n.startsWith(APP));
  if (beside.length) throw new Error(`fichiers inattendus à côté de Lioro.app : ${beside.join(', ')}`);
}
checkAppContent(zip.getEntries().filter((e) => !e.isDirectory && e.entryName.startsWith(`${RES}app/`)).map((e) => e.entryName.slice(`${RES}app/`.length)), 'darwin');

{
  const set = new Set(added);
  for (const e of zip.getEntries()) if (set.has(e.entryName)) e.header.made = (3 << 8) | 20;
}

fs.mkdirSync(path.dirname(out), { recursive: true });
zip.writeZip(out);
console.log(`${count} fichiers ajoutés (${Math.round(bytes / 1e6)} Mo) -> ${out} (${Math.round(fs.statSync(out).size / 1e6)} Mo)`);
