// Notes d'une version, tirées de CHANGELOG.md (section « ## <version> », jusqu'à la suivante).
//   node scripts/release-notes.mjs 0.4.1 > notes.md
// Essai de la CI (étiquette vX.Y.Z-ciN) : la section « ## Prochaine version » si la version n'est pas encore notée.
import fs from 'node:fs';

const version = (process.argv[2] ?? '').replace(/^v/, '');
const trial = process.argv.includes('--trial');
const lines = fs.readFileSync('CHANGELOG.md', 'utf8').split('\n');
let start = lines.findIndex((l) => l.startsWith(`## ${version} `) || l.trim() === `## ${version}`);
if (start < 0 && trial) start = lines.findIndex((l) => l.trim() === '## Prochaine version');
if (start < 0) {
  console.error(`Version ${version} absente de CHANGELOG.md`);
  process.exit(1);
}
let end = lines.findIndex((l, i) => i > start && l.startsWith('## '));
if (end < 0) end = lines.length;
const body = lines.slice(start + 1, end).join('\n').trim();
const install = `

---

**Install**
- **Mac (Apple Silicon, macOS 13 or later)**: open the \`.dmg\` and drag Lioro to Applications.
- **Windows (64-bit)**: run \`Lioro-${version}-win-x64.exe\`. The installer isn't signed, so SmartScreen may show a warning: "More info", then "Run anyway".
- **Linux (64-bit)**: \`sudo apt install ./Lioro-${version}-linux-amd64.deb\` (Debian 13, Ubuntu 24.04 or later), \`sudo dnf install ./Lioro-${version}-linux-x86_64.rpm\` (Fedora), or \`flatpak install --user ./Lioro-${version}-linux-x86_64.flatpak\` (any distribution with Flathub, including Bazzite and SteamOS). The \`.AppImage\` runs without installing.
- Your settings and shows are kept when you update.`;
process.stdout.write(body + install + '\n');
