#!/usr/bin/env bash
# The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
# Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
# The Original Code is Ticket-System-web.
# The Original Developer is the Initial Developer: U:Bodigat.
# The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
# Contributors: see CONTRIBUTORS.md and CHANGES.md.
# Prueft die fertige Installation mit echten Containern. Nur auf einem Wegwerf-System ausfuehren (CI):
# das Skript installiert das Ticketsystem auf diesem Rechner und aendert danach dessen Einstellungen.
#   sudo bash app/tests/container.sh
set -euo pipefail
[[ "${CI:-}" == true ]] || { echo "Nur fuer die CI (oder mit CI=true auf einem Wegwerf-System)." >&2; exit 1; }
[[ "$(id -u)" == 0 ]] || { echo "Bitte als root ausfuehren." >&2; exit 1; }

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
APP="$REPO/app"
PORT=8443
CA="$APP/config/tls/ticket-system-ca.crt"
WORK="$(mktemp -d)"
compose() { docker compose -f "$APP/docker/docker-compose.yml" --env-file "$APP/config/.env" "$@"; }
# JavaScript (von der Standardeingabe) im Container als App-Benutzer ausfuehren.
in_app() { compose exec -T --user 10001:10001 app node --input-type=module -; }
step() { printf '\n### %s\n' "$1"; }
# ::error:: erscheint auf GitHub in der Zusammenfassung des Laufs, auch ohne das lange Protokoll zu oeffnen.
fail() { echo "::error::$1" >&2; echo "FEHLER: $1" >&2; exit 1; }
trap 'echo "::error::container.sh Zeile $LINENO: $BASH_COMMAND" >&2' ERR
cleanup() {
  local code=$?
  [[ "$code" == 0 ]] || compose logs --tail=150 >&2 || true
  rm -rf "$WORK"
  exit "$code"
}
trap cleanup EXIT

status() { # url [weitere curl-optionen]
  local url="$1"; shift
  curl --silent --output /dev/null --write-out '%{http_code}' --max-time 15 --cacert "$CA" "$@" "$url" 2>/dev/null || true
}
wait_for_app() {
  for _ in $(seq 1 60); do
    [[ "$(status "https://localhost:$PORT/dashboard.html")" == 200 ]] && return 0
    sleep 2
  done
  fail "Die Oberflaeche antwortet nicht mehr"
}

step "Installation ohne weitere Angaben"
bash "$REPO/install/install.sh" --https-port="$PORT"

step "Genau zwei Container, beide betriebsbereit"
[[ "$(compose ps --services --status running | sort | tr '\n' ' ')" == "app mariadb " ]] || fail "Andere Container als app und mariadb"
[[ "$(docker ps --quiet | wc -l)" == "${EXPECTED_CONTAINERS:-2}" ]] || { docker ps >&2; fail "Es laufen weitere Container"; }
compose exec -T --user 10002:10002 app /usr/local/bin/caddy version \
  || fail "Caddy kann unter dem Web-Benutzer mit den Container-Sicherheitsregeln nicht starten"
compose exec -T mariadb sh -ec 'dpkg --compare-versions "$(dpkg-query -W -f="\${Version}" libc6)" ge 2.39-0ubuntu8.13' \
  || fail "MariaDB enthaelt nicht die glibc-Korrektur fuer CVE-2026-136270"

compose exec -T app node -e 'const [major, minor] = process.versions.node.split(".").map(Number); console.log("Node.js", process.versions.node); process.exit(major > 26 || (major === 26 && minor >= 15) ? 0 : 1)' \
  || fail "Im Container laeuft ein Node.js ohne die Sicherheitskorrekturen aus 26.15.0"

step "Nur HTTPS, /health nicht von aussen, fremde Namen abgewiesen"
published="$(docker ps --format '{{.Ports}}')"
grep -q ":$PORT->8443" <<<"$published" || fail "HTTPS-Port nicht veroeffentlicht"
[[ "$(grep -o -- '->' <<<"$published" | wc -l)" -le 2 ]] || fail "Zu viele veroeffentlichte Ports: $published"
[[ "$(status "https://localhost:$PORT/health")" == 404 ]] || fail "/health ist von aussen erreichbar"
[[ "$(status "https://localhost:$PORT/" -H 'Host: attacker.example.test')" == 421 ]] || fail "Fremder Name wird bedient"
[[ "$(status "https://localhost:$PORT/ticket-system-ca.crt")" == 200 ]] || fail "Stammzertifikat fehlt"

step "TLS nur ab 1.3 und mit quantensicherem Schluesselaustausch"
# Das OpenSSL im Image kennt ML-KEM; das des CI-Rechners nicht unbedingt.
tls_client() { compose exec -T --user 10002:10002 app openssl s_client -connect 127.0.0.1:8443 -servername localhost "$@" </dev/null 2>&1 || true; }
tls_client -tls1_3 -groups X25519MLKEM768 > "$WORK/tls.txt"
grep -q 'Negotiated TLS1.3 group: X25519MLKEM768' "$WORK/tls.txt" || { cat "$WORK/tls.txt" >&2; fail "Kein quantensicherer Schluesselaustausch (X25519MLKEM768)"; }
[[ "$(status "https://localhost:$PORT/dashboard.html" --tls-max 1.2)" == 000 ]] || fail "TLS 1.2 wird noch angenommen"

step "Quantensichere Datensicherung: erstellen und mit dem Kit lesen"
export BACKUP_KIT_PASSPHRASE=ci-passphrase-fuer-das-testkit
kit="$(bash "$APP/scripts/backup.sh" --renew-keys | sed -n 's/^==> Wiederherstellungs-Kit: //p')"
[[ -f "$kit" ]] || fail "Wiederherstellungs-Kit fehlt"
bash "$APP/scripts/backup.sh" > "$WORK/backup.txt" || { cat "$WORK/backup.txt" >&2; fail "Datensicherung fehlgeschlagen"; }
bash "$APP/scripts/restore.sh" --verify "$kit" "$(sed -n 's/^==> Gesichert: //p' "$WORK/backup.txt")" > "$WORK/restore.txt" 2>&1 || { cat "$WORK/restore.txt" >&2; fail "Datensicherung ist nicht lesbar"; }
if grep -q 'ohne quantensichere Schicht' "$WORK/restore.txt"; then fail "Datensicherung ist nur klassisch verschluesselt"; fi
rm -f "$kit"
unset BACKUP_KIT_PASSPHRASE kit

step "Stammzertifikat gilt nur fuer die eigenen Adressen"
openssl x509 -in "$CA" -noout -text > "$WORK/ca.txt"
grep -A6 'Name Constraints: critical' "$WORK/ca.txt" | grep 'DNS:localhost' >/dev/null || { cat "$WORK/ca.txt" >&2; fail "Stammzertifikat ist nicht beschraenkt"; }
if compose exec -T --user 10002:10002 app test -e /data/caddy/pki; then echo "::warning::Caddy hat eine eigene Zertifizierungsstelle angelegt (wird nicht benutzt und nicht verteilt)"; fi
if compose exec -T --user 10002:10002 app cat /data/server/local-ca.json >/dev/null 2>&1; then fail "Der Webserver kann den Schluessel der Ausstellerstelle lesen"; fi

step "Jeder Dienst laeuft unter eigenem Benutzer ohne Sonderrechte"
in_app <<'JS'
import { readdirSync, readFileSync } from 'node:fs';
const users = {};
for (const pid of readdirSync('/proc').filter(name => /^\d+$/.test(name))) {
  try {
    const text = readFileSync(`/proc/${pid}/status`, 'utf8');
    const field = name => text.match(new RegExp(`^${name}:\\s+(\\S+)`, 'm'))?.[1];
    if (field('Uid') !== '0' && BigInt(`0x${field('CapEff')}`) !== 0n) throw new Error(`Prozess ${field('Name')} hat Sonderrechte`);
    (users[field('Uid')] ??= []).push(field('Name'));
  } catch (error) { if (error.code !== 'ENOENT' && error.code !== 'ESRCH') throw error; }
}
console.log(users);
for (const uid of ['10001', '10002', '10003']) if (!users[uid]) throw new Error(`Dienst mit Benutzer ${uid} fehlt`);
JS
for uid in 10002 10003 10004; do
  if compose exec -T --user "$uid:$uid" app cat /run/secrets/app.kek >/dev/null 2>&1; then fail "Benutzer $uid kann den Hauptschluessel lesen"; fi
done

step "Datenbank ohne Netz, nur fuer den App-Dienst erreichbar"
[[ "$(docker inspect --format '{{.HostConfig.NetworkMode}}' "$(compose ps --quiet mariadb)")" == none ]] || fail "Die Datenbank haengt an einem Netz"
probe_db() { compose exec -T --user "$1:$1" app node -e "require('net').connect('/run/mysqld/mysqld.sock').on('connect', () => process.exit(0)).on('error', error => { console.log(error.code); process.exit(1); })"; }
probe_db 10001 || fail "Die App erreicht die Datenbank nicht"
for uid in 10002 10003 10004; do
  if probe_db "$uid" > "$WORK/probe.txt"; then fail "Benutzer $uid erreicht die Datenbank"; fi
  grep -q EACCES "$WORK/probe.txt" || { cat "$WORK/probe.txt" >&2; fail "Benutzer $uid scheitert aus einem anderen Grund"; }
done

step "Webserver-Konfiguration aller Varianten mit dem echten Caddy"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 30 -subj /CN=helpdesk.example.test \
  -addext subjectAltName=DNS:helpdesk.example.test -keyout "$WORK/key.pem" -out "$WORK/cert.pem" 2>/dev/null
for file in cert key; do
  compose exec -T --user 10001:10001 app sh -c "umask 027; cat > /data/server/$file.pem" < "$WORK/$file.pem"
done
# Platzhalter im richtigen Format, kein echtes Token: "caddy validate" fragt Cloudflare nicht.
printf '%040d' 0 | compose exec -T --user 10001:10001 app sh -c 'umask 027; cat > /run/ticket/app/dns-token'
for uid in 10003 10004; do
  if compose exec -T --user "$uid:$uid" app cat /run/ticket/app/dns-token >/dev/null 2>&1; then fail "Benutzer $uid kann das DNS-Token lesen"; fi
done
build_config() { # JSON der Einstellung
  in_app <<JS
import { buildCaddyfile } from './dist/domain/serverConfig.js';
process.stdout.write(buildCaddyfile($1, { addresses: (process.env.SERVER_ADDRESSES ?? '').split(',').filter(Boolean), httpsPort: $PORT, localGateway: '172.30.250.1' },
  { adminListen: 'unix//run/ticket/web/admin.sock|0660', appUpstream: 'unix//run/ticket/app/app.sock', storage: '/data/caddy', certFile: '/data/server/cert.pem', keyFile: '/data/server/key.pem',
    localCertFile: '/data/server/local-cert.pem', localKeyFile: '/data/server/local-key.pem', dnsTokenFile: '/run/ticket/app/dns-token', port: 8443 }));
JS
}
while IFS= read -r config; do
  echo "$config"
  build_config "$config" > "$WORK/Caddyfile"
  compose exec -T --user 10002:10002 -e XDG_DATA_HOME=/data/caddy -e HOME=/tmp app caddy validate --adapter caddyfile --config - < "$WORK/Caddyfile" > "$WORK/validate.log" 2>&1 \
    || { cat "$WORK/validate.log" "$WORK/Caddyfile" >&2; fail "Caddy lehnt die Konfiguration ab"; }
done <<'CONFIGS'
{"certificate":"internal"}
{"certificate":"internal","address":"192.0.2.77"}
{"certificate":"internal","address":"helpdesk.example.test"}
{"certificate":"internal","address":"helpdesk.example.test","proxy":"127.0.0.1"}
{"certificate":"letsencrypt","address":"support.example.com","email":"it@example.com"}
{"certificate":"letsencrypt","address":"support.example.com","email":"it@example.com","proxy":"192.0.2.0/24"}
{"certificate":"letsencrypt_dns","address":"support.example.com","email":"it@example.com"}
{"certificate":"custom","address":"helpdesk.example.test"}
{"certificate":"custom","address":"helpdesk.example.test","proxy":"192.0.2.5"}
{"certificate":"internal","pqOnly":true}
{"certificate":"letsencrypt_dns","address":"support.example.com","email":"it@example.com","pqOnly":true}
{"certificate":"custom","address":"helpdesk.example.test","pqOnly":true}
CONFIGS
compose exec -T --user 10001:10001 app rm -f /run/ticket/app/dns-token

store_settings() { # JSON fuer server.json, danach Neustart
  printf '%s' "$1" | compose exec -T --user 10001:10001 app sh -c 'umask 077; cat > /data/server/server.json'
  compose restart app
  wait_for_app
}

step "Wechsel im laufenden Betrieb: erst selbst signiert, dann eigenes Zertifikat fuer denselben Namen"
# Ohne Neustart und mit dem echten Caddy -- genau so laeuft es beim Hochladen in der Oberflaeche. Ausgeliefert werden
# muss das neue Zertifikat, auch beim Austausch gegen ein weiteres und auf dem Rueckweg.
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 30 -subj /CN=helpdesk.example.test \
  -addext subjectAltName=DNS:helpdesk.example.test -keyout "$WORK/key2.pem" -out "$WORK/cert2.pem" 2>/dev/null
js_text() { awk 'BEGIN { printf "\"" } { printf "%s\\n", $0 } END { printf "\"" }' "$1"; }
in_app <<JS
import { X509Certificate } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServerRuntime } from './dist/domain/serverRuntime.js';
import { servesCertificate } from './dist/domain/webProbe.js';
const log = { warn: (data, message) => console.log(message), error: (data, message) => console.log(message, data) };
const runtime = createServerRuntime({ log, env: { ...process.env, DATA_DIR: '/data/server', CADDY_ADMIN_SOCKET: '/run/ticket/web/admin.sock', LISTEN_SOCKET: '/run/ticket/app/app.sock', CADDY_STORAGE_DIR: '/data/caddy', HTTPS_PORT: $PORT } });
const address = 'helpdesk.example.test';
const first = { certificatePem: $(js_text "$WORK/cert.pem"), privateKeyPem: $(js_text "$WORK/key.pem") };
const second = { certificatePem: $(js_text "$WORK/cert2.pem"), privateKeyPem: $(js_text "$WORK/key2.pem") };
const own = { certificate: 'custom', address };
const local = () => readFileSync('/data/server/local-cert.pem', 'utf8');
const expectServed = async (pem, text) => { if (!await servesCertificate(pem, address, 8443)) throw new Error(text); console.log('OK', text); };
await runtime.start();
// Der neue Name braucht ein neues Stammzertifikat. Die weiteren Schritte pruefen gegen das bisherige: danach zuruecklegen.
const files = ['local-ca.json', 'local-cert.pem', 'local-key.pem'].map(name => '/data/server/' + name);
const before = files.map(file => readFileSync(file));
await runtime.setWeb({ config: { certificate: 'internal', address } });
await expectServed(local(), 'selbst signiert unter dem eigenen Namen');
await runtime.setWeb({ config: own, ...first });
await expectServed(first.certificatePem, 'eigenes Zertifikat sofort nach dem Hochladen');
if (new X509Certificate(local()).checkHost(address)) throw new Error('Das selbst signierte Zertifikat nennt den Namen noch');
await runtime.setWeb({ config: own, ...second });
await expectServed(second.certificatePem, 'Austausch gegen ein neues Zertifikat');
if ((await runtime.status()).web.delivery?.active !== true) throw new Error('Die Oberflaeche meldet das Zertifikat nicht als aktiv');
await runtime.setWeb({ config: { certificate: 'internal', address } });
await expectServed(local(), 'zurueck zu selbst signiert');
files.forEach((file, index) => writeFileSync(file, before[index]));
process.exit(0);
JS
for file in cert key; do
  compose exec -T --user 10001:10001 app sh -c "umask 027; cat > /data/server/$file.pem" < "$WORK/$file.pem"
done

step "Eigener Name mit eigenem Zertifikat; die IP-Adresse bleibt erreichbar"
store_settings '{"web":{"certificate":"custom","address":"helpdesk.example.test"}}'
[[ "$(curl --silent --output /dev/null --write-out '%{http_code}' --cacert "$WORK/cert.pem" --resolve "helpdesk.example.test:$PORT:127.0.0.1" "https://helpdesk.example.test:$PORT/dashboard.html")" == 200 ]] \
  || fail "Eigenes Zertifikat wird nicht ausgeliefert"
address="$(sed -n 's/^SERVER_ADDRESSES=\([0-9.]*\).*/\1/p' "$APP/config/.env")"
[[ -n "$address" && "$(status "https://$address:$PORT/dashboard.html")" == 200 ]] || fail "Ueber die IP-Adresse $address nicht erreichbar"

step "Auf Wunsch nur quantensichere Verbindungen"
store_settings '{"web":{"certificate":"custom","address":"helpdesk.example.test","pqOnly":true}}'
pq_client() { compose exec -T --user 10002:10002 app openssl s_client -connect 127.0.0.1:8443 "$@" </dev/null 2>&1 || true; }
for name in '-servername helpdesk.example.test' '-noservername'; do
  # shellcheck disable=SC2086 # bewusst in Optionen zerlegt
  pq_client $name -groups X25519 > "$WORK/tls.txt"
  if grep -q 'Negotiated TLS1.3 group: X25519$' "$WORK/tls.txt"; then cat "$WORK/tls.txt" >&2; fail "Klassischer Schluesselaustausch wird trotzdem angenommen ($name)"; fi
  # shellcheck disable=SC2086
  pq_client $name -groups X25519MLKEM768 > "$WORK/tls.txt"
  grep -q 'Negotiated TLS1.3 group: X25519MLKEM768' "$WORK/tls.txt" || { cat "$WORK/tls.txt" >&2; fail "Quantensichere Verbindung scheitert ($name)"; }
done
store_settings '{"web":{"certificate":"custom","address":"helpdesk.example.test"}}'

step "Zertifikat direkt vom Server uebernehmen, ohne Hochladen und ohne Neustart"
served_with() { curl --silent --output /dev/null --write-out '%{http_code}' --cacert "$1" --resolve "helpdesk.example.test:$PORT:127.0.0.1" "https://helpdesk.example.test:$PORT/dashboard.html" || true; }
mkdir -p "$WORK/live/first" "$WORK/live/second" "$WORK/live/foreign"
cp "$WORK/cert.pem" "$WORK/live/first/fullchain.pem"; cp "$WORK/key.pem" "$WORK/live/first/privkey.pem"
cp "$WORK/cert2.pem" "$WORK/live/second/fullchain.pem"; cp "$WORK/key2.pem" "$WORK/live/second/privkey.pem"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 30 -subj /CN=mail.example.test \
  -addext subjectAltName=DNS:mail.example.test -keyout "$WORK/live/foreign/privkey.pem" -out "$WORK/live/foreign/fullchain.pem" 2>/dev/null
bash "$APP/scripts/import-certificate.sh" helpdesk.example.test "$WORK/live/second"
[[ "$(served_with "$WORK/cert2.pem")" == 200 ]] || fail "Uebernommenes Zertifikat wird nicht ausgeliefert"
# So ruft certbot den Hook nach einer Erneuerung auf.
RENEWED_LINEAGE="$WORK/live/first" bash "$APP/scripts/import-certificate.sh"
[[ "$(served_with "$WORK/cert.pem")" == 200 ]] || fail "Erneuertes Zertifikat wird nicht ausgeliefert"
RENEWED_LINEAGE="$WORK/live/foreign" bash "$APP/scripts/import-certificate.sh" | grep Uebersprungen >/dev/null || fail "Fremdes Zertifikat wurde nicht uebersprungen"
if bash "$APP/scripts/import-certificate.sh" helpdesk.example.test "$WORK/live/foreign"; then fail "Unpassendes Zertifikat wurde angenommen"; fi
[[ "$(served_with "$WORK/cert.pem")" == 200 ]] || fail "Nach der Ablehnung gilt nicht mehr das bisherige Zertifikat"
for uid in 10002 10003 10004; do
  if compose exec -T --user "$uid:$uid" app ls /run/ticket/control >/dev/null 2>&1; then fail "Benutzer $uid erreicht den Steueranschluss"; fi
done

step "Unbrauchbare Einstellungen legen die Oberflaeche nicht lahm"
compose exec -T --user 10001:10001 app rm -f /data/server/cert.pem /data/server/key.pem
compose restart app
wait_for_app

step "Zuruecksetzen mit dem Notfallbefehl"
bash "$REPO/install/install.sh" --reset-address
wait_for_app
[[ "$(compose exec -T --user 10001:10001 app node dist/cli/server.js url | tr -d '\r')" == "https://$address:$PORT" ]] || fail "Adresse wurde nicht zurueckgesetzt"

step "Office-Vorschau wandelt ein Dokument um"
in_app <<'JS'
import { convertOfficePreview } from './dist/documents/officePreview.js';
// Kleines DOCX mit dem Text "Pruefung".
const input = Buffer.from([
  'UEsDBAoAAAAIAC8djV26d6ScywAAAFMBAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbJWQvVLDQAyEX+XmWiYnQ0HB2E4BtEDBC2jOsn3D/c1JCe',
  'HtkRNIQUcp7Wq/HfX7U4rmSI1DyYO9dZ3dj/37VyU2qmQe7CpSHwDYr5SQXamUVZlLSyg6tgUq+g9cCO667h58yUJZdrJl2LF/ohkPUczzSdcX',
  'SqPI1jxejBtrsFhrDB5FdTjm6Q9l90Nwenn28Boq36jBwti/av0WJjJv2OQFk8bBZ2kTTMUfkiLcZvwXr8xz8HS939JqK56YQ15SdFclYci/Pe',
  'D8tvEbUEsDBAoAAAAAAC8djV0AAAAAAAAAAAAAAAAGAAAAX3JlbHMvUEsDBAoAAAAIAC8djV3+xpu/lAAAAAUBAAALAAAAX3JlbHMvLnJlbHON',
  'zzsOwjAMBuCrRD5A3DIwoKRdWFgrLhClblrRPOSE1+3JwEARA6N///osq/7hV3EjzksMGlrZQN+pgVZTapDnJWVRGyFrmEtJB8RsZ/Imy5go1M',
  '0U2ZtSR3aYjL0YR7hrmj3ypwFbU5xGDdyCOD8T/SPHaVosHaO9egrlx4GvRpUNOyoa7pFHHN+xrCxgp3DzYPcCUEsDBAoAAAAAAC8djV0AAAAA',
  'AAAAAAAAAAAFAAAAd29yZC9QSwMECgAAAAgALx2NXZM6g8eEAAAArwAAABEAAAB3b3JkL2RvY3VtZW50LnhtbEXOzQ2DMAwF4FVQBsBpDz2gAC',
  't0BUrMj0TsyA7Qbt+EHnr5rKcnW3b9O2zVgaIrU2tutTV9587G87gHpFTlmrQ5W7OkFBsAHRcMg9YckXI3sYQh5SgznCw+Co+outIcNrhb+4Aw',
  'rGTKyRf7T5mxIIXUPWXHaafZQUlFuYyXvw34f9N9AVBLAQIUAAoAAAAIAC8djV26d6ScywAAAFMBAAATAAAAAAAAAAAAAAAAAAAAAABbQ29udG',
  'VudF9UeXBlc10ueG1sUEsBAhQACgAAAAAALx2NXQAAAAAAAAAAAAAAAAYAAAAAAAAAAAAQAAAA/AAAAF9yZWxzL1BLAQIUAAoAAAAIAC8djV3+',
  'xpu/lAAAAAUBAAALAAAAAAAAAAAAAAAAACABAABfcmVscy8ucmVsc1BLAQIUAAoAAAAAAC8djV0AAAAAAAAAAAAAAAAFAAAAAAAAAAAAEAAAAN',
  '0BAAB3b3JkL1BLAQIUAAoAAAAIAC8djV2TOoPHhAAAAK8AAAARAAAAAAAAAAAAAAAAAAACAAB3b3JkL2RvY3VtZW50LnhtbFBLBQYAAAAABQAF',
  'ACABAACzAgAAAAA='
].join(''), 'base64');
for (let attempt = 1; ; attempt++) {
  try {
    const pdf = await convertOfficePreview('test', 'test.docx', input, process.env.OFFICE_SOCKET ?? '/run/ticket/office/office.sock');
    console.log(`PDF mit ${pdf.length} Bytes`);
    break;
  } catch (error) {
    if (attempt === 5) throw new Error(`Umwandlung fehlgeschlagen: ${error.message}`);
    await new Promise(resolve => setTimeout(resolve, 3000));
  }
}
process.exit(0);
JS

step "Office-Vorschau ist eingesperrt: kein Netz, keine fremden Dateien, begrenzter Speicher"
in_app <<'JS'
import { readdirSync, readFileSync } from 'node:fs';
let found = 0;
for (const pid of readdirSync('/proc').filter(name => /^\d+$/.test(name))) {
  try {
    const text = readFileSync(`/proc/${pid}/status`, 'utf8');
    const field = name => text.match(new RegExp(`^${name}:\\s+(\\S+)`, 'm'))?.[1];
    if (field('Uid') !== '10003') continue;
    found++;
    // Filter 1 ist der von Docker, der zweite der eigene Netzwerkfilter.
    if (field('NoNewPrivs') !== '1' || Number(field('Seccomp_filters')) < 2) throw new Error(`${field('Name')} laeuft ohne Netzwerkfilter`);
    if (readFileSync(`/proc/${pid}/oom_score_adj`, 'utf8').trim() !== '1000') throw new Error(`${field('Name')} wird bei Speichermangel nicht zuerst beendet`);
  } catch (error) { if (error.code !== 'ENOENT' && error.code !== 'ESRCH') throw error; }
}
if (!found) throw new Error('Office-Vorschau laeuft nicht');
JS
compose exec -T --user 10003:10003 app node --input-type=module - <<'JS'
import { spawnSync } from 'node:child_process';
import { networkArguments, PATH_LEVELS, pathArguments } from './dist/supervisor/sandbox.js';
import { NETWORK_FILTER, OFFICE_WORK, RUN } from './dist/supervisor/services.js';
// Derselbe Versuch ohne und mit Sperre: nur so ist belegt, dass die Sperre wirkt und nicht etwas anderes.
const attempt = `
  const fs = require('fs'), net = require('net');
  const read = path => { try { fs.readFileSync(path); return 'ok'; } catch (error) { return error.code; } };
  const write = path => { try { fs.writeFileSync(path, 'x'); fs.unlinkSync(path); return 'ok'; } catch (error) { return error.code; } };
  const result = { page: read('/app/public/index.html'), work: write('${OFFICE_WORK}/probe'), tmp: write('/tmp/office-probe') };
  const done = value => { console.log(JSON.stringify({ ...result, net: value })); process.exit(0); };
  net.connect(9, '127.0.0.1').on('connect', () => done('ok')).on('error', error => done(error.code));`;
const run = args => {
  const result = spawnSync('setpriv', [...args, '--', process.execPath, '-e', attempt], { encoding: 'utf8', cwd: '/' });
  if (result.status !== 0) throw new Error(`setpriv: ${result.stderr}`);
  return JSON.parse(result.stdout);
};
const open = run(['--no-new-privs']);
// Jede Stufe: auch die fuer aeltere Kernel muss sperren.
const locked = PATH_LEVELS.map(unsupported => run([...networkArguments(NETWORK_FILTER), ...pathArguments(NETWORK_FILTER, `${RUN}/office`, OFFICE_WORK, unsupported)]));
console.log({ open, locked });
const expected = [[open, { page: 'ok', work: 'ok', tmp: 'ok', net: 'ECONNREFUSED' }], ...locked.map(result => [result, { page: 'EACCES', work: 'ok', tmp: 'EACCES', net: 'EACCES' }])];
for (const [actual, wanted] of expected) for (const key of Object.keys(wanted)) if (actual[key] !== wanted[key]) throw new Error(`${key}: ${actual[key]} statt ${wanted[key]}`);
JS

step "Virenscanner einschalten: die Oberflaeche bleibt dabei durchgehend erreichbar"
store_settings '{"web":{"certificate":"internal"},"antivirus":{"enabled":true,"activated":false}}'
ready=false
for _ in $(seq 1 60); do
  [[ "$(status "https://localhost:$PORT/dashboard.html")" == 200 ]] || fail "Oberflaeche faellt waehrend des Einschaltens aus"
  if compose exec -T --user 10001:10001 app grep -q '"activated": true' /data/server/server.json; then ready=true; break; fi
  sleep 10
done
if [[ "$ready" == true ]]; then
  in_app <<'JS'
import { scanBuffer } from './dist/domain/antivirus.js';
const socket = '/run/ticket/scanner/clamd.sock';
// Harmlose EICAR-Testdatei, erst hier zusammengesetzt (sonst meldet jeder Virenscanner dieses Skript).
const eicar = ['X5O!P%@AP[4\\PZX54(P^)7CC)7}', '$EICAR-STANDARD-', 'ANTIVIRUS-TEST-FILE!$H+H*'].join('');
if (!(await scanBuffer(socket, Buffer.from('harmlos'))).clean) throw new Error('Saubere Datei wurde abgelehnt');
if ((await scanBuffer(socket, Buffer.from(eicar))).clean) throw new Error('Testvirus wurde nicht erkannt');
console.log('Testvirus erkannt, saubere Datei angenommen');
JS
else
  # Die Signaturserver begrenzen Abrufe aus der CI; erreichbar muss die Oberflaeche trotzdem bleiben.
  echo "::warning::Virensignaturen konnten nicht rechtzeitig geladen werden -- Erkennung nicht geprueft"
fi

step "Erneute Installation (Update) behaelt Daten und Einstellungen"
before="$(grep -E '^(INSTALLATION_ID|COOKIE_SECRET|DB_PASSWORD)=' "$APP/config/.env" | sha256sum)"
bash "$REPO/install/install.sh" --https-port="$PORT"
[[ "$(grep -E '^(INSTALLATION_ID|COOKIE_SECRET|DB_PASSWORD)=' "$APP/config/.env" | sha256sum)" == "$before" ]] || fail "Zugangsdaten wurden neu erzeugt"
wait_for_app

step "Taegliche Paketaktualisierung: ohne Updates kein Neustart, sonst neue Images ohne Datenverlust"
packages="/var/lib/ticket-system-update/state/packages.env"
[[ "$(systemctl is-active ticket-system-refresh.timer)" == active ]] || fail "Der Timer der Paketaktualisierung laeuft nicht"
grep -qx ok=1 "$packages" || fail "Der erste Stand der Systempakete fehlt"
app_before="$(compose ps --quiet app)"; image_before="$(docker image inspect --format '{{.Id}}' ticket-system-mariadb:local)"
bash "$APP/scripts/refresh-packages.sh" | tee "$WORK/refresh.txt" || fail "Pruefung auf Paketupdates gescheitert ($(grep -m1 '^error=' "$packages"))"
if grep -q 'Alle Systempakete sind aktuell' "$WORK/refresh.txt"; then [[ "$(compose ps --quiet app)" == "$app_before" ]] || fail "Neustart ohne Anlass"; fi
bash "$APP/scripts/refresh-packages.sh" --force || fail "Paketaktualisierung gescheitert ($(grep -m1 '^error=' "$packages"))"
grep -qx ok=1 "$packages" || { cat "$packages" >&2; fail "Paketaktualisierung meldet einen Fehler"; }
[[ "$(docker image inspect --format '{{.Id}}' ticket-system-mariadb:local)" != "$image_before" && "$(compose ps --quiet app)" != "$app_before" ]] || fail "Die Images wurden nicht erneuert"
[[ "$(compose ps --services --status running | sort | tr '\n' ' ')" == "app mariadb " ]] || fail "Nach der Paketaktualisierung laufen andere Container"
[[ -z "$(docker images --quiet --filter 'reference=ticket-system-*:previous')" ]] || fail "Die bisherigen Images wurden nicht entfernt"
wait_for_app

printf '\nAlle Pruefungen mit echten Containern bestanden.\n'
