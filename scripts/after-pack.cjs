// electron-builder, après l'assemblage et AVANT la signature :
//  - contenu de l'app vérifié, sur tous les systèmes (scripts/app-content.cjs) ;
//  - module audio corrigé, sous Linux (scripts/patch-audify.cjs) ;
//  - identifiant propre (LC_UUID) pour l'exécutable principal de l'app Mac.
//
// macOS reconnaît une app, pour l'autorisation « Réseau local » (macOS 15+), par l'UUID Mach-O de son
// exécutable principal (note technique Apple TN3179), pas par son nom ni son identifiant de bundle. Toutes les
// apps construites avec la même version d'Electron partagent le même exécutable, donc le même UUID : macOS les
// confond (ancienne Axis.app, autres apps Electron…), ne pose pas la question, et Lioro hérite d'une décision
// qui n'est pas la sienne. On remplace cet UUID par un UUID propre à Lioro, stable d'une version à l'autre
// (l'autorisation donnée une fois reste valable après une mise à jour).

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { checkAppContent, listFiles } = require('./app-content.cjs');
const { AUDIFY, patchAudify } = require('./patch-audify.cjs');

const LC_UUID = 0x1b;

/** UUID stable dérivé d'un nom (format v5 : SHA-1, bits de version et de variante). */
function uuidFor(name) {
  const h = crypto.createHash('sha1').update(`lioro-lc-uuid:${name}`).digest().subarray(0, 16);
  h[6] = (h[6] & 0x0f) | 0x50;
  h[8] = (h[8] & 0x3f) | 0x80;
  return Buffer.from(h);
}

/** Remplace l'UUID d'un binaire Mach-O 64 bits (fin ou universel). Renvoie le nombre d'UUID remplacés. */
function patchMachO(buf, uuid) {
  const patchThin = (off) => {
    if (buf.readUInt32LE(off) !== 0xfeedfacf) return 0; // Mach-O 64 bits petit-boutiste (arm64, x86_64)
    const ncmds = buf.readUInt32LE(off + 16);
    let p = off + 32;
    for (let i = 0; i < ncmds; i++) {
      const cmd = buf.readUInt32LE(p), size = buf.readUInt32LE(p + 4);
      if (cmd === LC_UUID) {
        uuid.copy(buf, p + 8);
        return 1;
      }
      p += size;
    }
    return 0;
  };
  if (buf.readUInt32BE(0) === 0xcafebabe) {
    // binaire universel : une tranche par architecture (en-têtes gros-boutistes)
    let n = 0;
    const count = buf.readUInt32BE(4);
    for (let i = 0; i < count; i++) n += patchThin(buf.readUInt32BE(8 + i * 20 + 8));
    return n;
  }
  return patchThin(0);
}

exports.default = async function afterPack(context) {
  const platform = context.electronPlatformName;
  const name = context.packager.appInfo.productFilename;
  const resources = platform === 'darwin' ? path.join(`${name}.app`, 'Contents', 'Resources') : 'resources';
  checkAppContent(listFiles(path.join(context.appOutDir, resources, 'app')), platform);
  // fiche des logithèques : la version livrée doit y être décrite
  const version = context.packager.appInfo.version;
  if (platform === 'linux' && !fs.readFileSync('build/linux/fr.lioro.app.metainfo.xml', 'utf8').includes(`<release version="${version}"`)) throw new Error(`Version ${version} absente de build/linux/fr.lioro.app.metainfo.xml`);
  if (platform === 'linux') patchAudify(path.join(context.appOutDir, resources, 'app', AUDIFY));
  if (platform !== 'darwin') return;
  const exe = path.join(context.appOutDir, `${name}.app`, 'Contents', 'MacOS', name);
  const buf = fs.readFileSync(exe);
  const uuid = uuidFor(context.packager.appInfo.id);
  const n = patchMachO(buf, uuid);
  if (!n) throw new Error(`LC_UUID introuvable dans ${exe}`);
  fs.writeFileSync(exe, buf);
  const hex = uuid.toString('hex').toUpperCase();
  console.log(`  • LC_UUID propre à ${name} : ${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`);
};

exports.patchMachO = patchMachO;
exports.uuidFor = uuidFor;
