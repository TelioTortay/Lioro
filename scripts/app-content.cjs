// Contenu de l'app livrée (dossier resources/app) : ce qui est permis, et ce qui est indispensable.
//
// Vérifié à la fin de chaque build, Windows et Linux (scripts/after-pack.cjs) comme Mac (scripts/pack-mac.mjs) : un fichier
// inattendu (sources, notes, shows, clés, autotests…) ou un module manquant arrête la construction. Un réglage de
// electron-builder ou un filtre peut se tromper sans rien dire ; ici on regarde le résultat.
// Un nouveau module externe (voir `external` dans scripts/build.mjs) s'ajoute ici ET dans `build.files` de package.json.

const fs = require('node:fs');
const path = require('node:path');

/** Modules nécessaires à l'exécution (le reste est dans les bundles), et leurs seuls fichiers utiles. */
const MODULES = {
  audify: ['index.js', 'package.json', 'LICENSE'],
  bindings: ['bindings.js', 'package.json', 'LICENSE.md'],
  'file-uri-to-path': ['index.js', 'package.json', 'LICENSE'],
};

const NATIVES = 'node_modules/audify/build/Release/';
const natives = {
  darwin: [/^audify\.node$/, /^librtaudio[\d.]*\.dylib$/, /^libopus[\d.]*\.dylib$/],
  win32: [/^audify\.node$/, /^rtaudio\.dll$/, /^opus\.dll$/],
  linux: [/^audify\.node$/, /^librtaudio\.so[\d.]*$/, /^libopus\.so[\d.]*$/],
};

const REQUIRED = [
  'package.json',
  // licence de Lioro et mentions des bibliothèques embarquées (exigées par leurs licences)
  'LICENSE',
  'THIRD_PARTY_LICENSES.md',
  'dist/audio/process.js',
  'dist/main/main.js',
  'dist/main/preload.js',
  ...Object.entries(MODULES).flatMap(([m, files]) => files.map((f) => `node_modules/${m}/${f}`)),
  ...['index.html', 'app.js', 'styles.css', 'remote.html', 'remote.js', 'remote.css'].map((f) => `dist/web/${f}`),
];
// interface et page web : seulement ce qu'un navigateur charge, et la licence de la police
const WEB = /^dist\/web\/(?:[\w-]+\.(?:html|css|js|svg|png)|fonts\/(?:[\w-]+\.woff2|OFL\.txt))$/;

/** Vérifie une liste de fichiers (chemins relatifs à resources/app, séparés par des « / »). Lève une erreur sinon. */
function checkAppContent(files, platform) {
  const libs = natives[platform];
  if (!libs) throw new Error(`Contenu de l'app : système inconnu (${platform})`);
  const required = new Set(REQUIRED);
  const isNative = (f) => f.startsWith(NATIVES) && libs.some((re) => re.test(f.slice(NATIVES.length)));
  const extra = files.filter((f) => !required.has(f) && !WEB.test(f) && !isNative(f));
  const present = new Set(files);
  const missing = REQUIRED.filter((f) => !present.has(f));
  for (const re of libs) if (!files.some((f) => f.startsWith(NATIVES) && re.test(f.slice(NATIVES.length)))) missing.push(`${NATIVES}${re.source}`);
  if (extra.length || missing.length) {
    const list = (title, l) => (l.length ? `\n${title} (${l.length}) :\n${l.slice(0, 20).map((f) => `  - ${f}`).join('\n')}${l.length > 20 ? '\n  - …' : ''}` : '');
    throw new Error(`Contenu de l'app incorrect (voir scripts/app-content.cjs)${list('Fichiers inattendus', extra)}${list('Fichiers manquants', missing)}`);
  }
  console.log(`  • contenu de l'app vérifié : ${files.length} fichiers`);
}

/** Tous les fichiers d'un dossier, en chemins relatifs séparés par des « / ». */
function listFiles(dir, base = '') {
  return fs.readdirSync(path.join(dir, base), { withFileTypes: true }).flatMap((f) => {
    const rel = base ? `${base}/${f.name}` : f.name;
    return f.isDirectory() ? listFiles(dir, rel) : [rel];
  });
}

module.exports = { MODULES, checkAppContent, listFiles };
