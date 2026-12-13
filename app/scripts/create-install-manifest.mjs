// Pflege der Pruefsummen: nach jeder Aenderung an app/ oder install/ ausfuehren, vor dem Veroeffentlichen.
//   node app/scripts/create-install-manifest.mjs [--check]
// Erfasst nur das Ticketsystem (app/ und install/). Alles im Hauptverzeichnis -- README und Webseite --
// gehoert nicht dazu und laesst sich aendern, ohne die Pruefsummen neu zu erzeugen.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('../../', import.meta.url)));
const MANIFEST = 'install/install-manifest.sha256';
const INSTALLER = 'install/install.sh';
const check = process.argv.includes('--check');
const sha256 = data => createHash('sha256').update(data).digest('hex');
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', 'app', 'install'], { encoding: 'utf8' })
  .split('\0').filter(path => path && path !== MANIFEST && existsSync(path)); // ohne geloeschte, noch indizierte Dateien
const manifest = [...new Set(files)].sort().map(path => {
  let bytes = readFileSync(path);
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    if (!bytes.includes(0)) bytes = Buffer.from(text.replace(/\r\n/g, '\n'));
  } catch { /* Binaerdateien unveraendert */ }
  return `${sha256(bytes)}  ${path}`;
}).join('\n') + '\n';
if (check) {
  if (readFileSync(MANIFEST, 'utf8') !== manifest) throw new Error('Pruefsummen sind veraltet: node app/scripts/create-install-manifest.mjs');
} else writeFileSync(MANIFEST, manifest);
const manifestHash = sha256(manifest);
console.log('INSTALL_MANIFEST_SHA256=' + manifestHash);

const installerHash = sha256(readFileSync(INSTALLER, 'utf8').replace(/\r\n/g, '\n'));
const readme = readFileSync('README.md', 'utf8');
const updated = readme.replace(/^bash -c 'set -e[^\r\n]*raw\.githubusercontent\.com\/ubodigat\/Ticket-System-web\/main\/install\/install\.sh[^\r\n]*$/gm, line => {
  const args = line.match(/ bash "\$f"([^'\r\n]*)'$/)?.[1];
  if (args === undefined) throw new Error('Installationsbefehl im README hat ein unbekanntes Format');
  return `bash -c 'set -euo pipefail; if ! command -v curl >/dev/null; then apt-get update && apt-get install -y curl ca-certificates; fi; f=$(mktemp); trap "rm -f \\"$f\\"" EXIT; curl -fsSL https://raw.githubusercontent.com/ubodigat/Ticket-System-web/main/${INSTALLER} -o "$f"; printf "%s  %s\\n" "${installerHash}" "$f" | sha256sum -c -; INSTALL_MANIFEST_SHA256=${manifestHash} bash "$f"${args}'`;
});
if (!updated.includes(installerHash)) throw new Error('README enthaelt keinen Installationsbefehl mit Pruefsumme');
if (check) {
  if (updated !== readme) throw new Error('Pruefsummen im README sind veraltet: node app/scripts/create-install-manifest.mjs');
} else writeFileSync('README.md', updated);
