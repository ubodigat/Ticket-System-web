#!/usr/bin/env bash
# Regressionstest fuer die Server-Sicherung (Review 11/2026, Punkt 4) mit einem Fake-"docker", der
# einen Dump liefert: Schluesselerzeugung, Wiederherstellungs-Kit, asymmetrische Datensicherung ohne
# KEK/.env, kein privater Schluessel und kein Klartext auf dem Server, Restore-Test mit dem Kit.
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
command -v gpg >/dev/null || { echo "gpg fehlt" >&2; exit 1; }
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
# "! cmd" bricht unter set -e nicht ab -- deshalb ausdruecklich pruefen.
refute() { if "$@" >/dev/null 2>&1; then echo "Unerwartet erfolgreich: $*" >&2; exit 1; fi; }
# Langer Installationspfad: gpg-agent darf daran nicht scheitern (Sockets hoechstens 107 Zeichen).
fake="$work/repo-$(printf 'x%.0s' $(seq 1 90))"; run="$work/run"
mkdir -p "$run" "$fake/app/docker" "$fake/app/scripts" "$fake/app/config/secrets" "$work/bin" "$work/state"
cp "$root/app/scripts/backup.sh" "$root/app/scripts/backup-target.sh" "$root/app/scripts/restore.sh" "$root/app/scripts/post-quantum.sh" "$fake/app/scripts/"
printf 'DB_NAME=ticketsystem\nDB_USER=ticketapp\nDB_PASSWORD=Secret-DB-Password==\nCOOKIE_SECRET=cookie-secret-value-cookie-secret-value\n' > "$fake/app/config/.env"
touch "$fake/app/docker/docker-compose.yml"
printf '1:%s\n' "$(head -c 32 /dev/urandom | base64)" > "$fake/app/config/secrets/app.kek"
kek="$(cut -d: -f2 "$fake/app/config/secrets/app.kek")"
cat > "$work/bin/docker" <<'EOF'
#!/usr/bin/env bash
# Fake: "docker compose ... exec -T mariadb sh -c <script> _ <db>" liefert einen Dump;
# die Zugangsdaten muessen ueber stdin kommen, nie als Argument.
args="$*"
if [[ "$args" == *"Secret-DB-Password"* ]]; then echo "password on command line" >&2; exit 9; fi
if [[ "$args" == *"exec -T mariadb"* ]]; then
  cnf="$(cat)"; [[ "$cnf" == *"password=Secret-DB-Password=="* ]] || { echo "no credentials on stdin" >&2; exit 8; }
  printf 'CREATE TABLE `users` (id int);\n'
  for i in $(seq 1 20); do printf 'CREATE TABLE `t%s` (id int);\nINSERT INTO `t%s` VALUES (%s);\n' "$i" "$i" "$i"; done
  printf 'INSERT INTO `users` VALUES (424242);\n'
  # Viele Daten hinter der Benutzertabelle: Die Pruefung muss bis zum Ende lesen.
  head -c 3000000 /dev/urandom | base64 | sed 's/^/-- /'
  exit 0
fi
# Server ohne OpenSSL 3.5: Die Schluesseloperationen laufen im Image. Hier rechnet Node mit demselben Verfahren.
if [[ "$args" == "run --rm -i"* ]]; then
  [[ "$args" == *"--network none"* && "$args" == *"--log-driver none"* && "$args" == *"--user 10001:10001"* ]] || { echo "image not isolated" >&2; exit 7; }
  if [[ "$args" == *"BEGIN "* ]]; then echo "key on command line" >&2; exit 9; fi
  printf 'run\n' >> "$TEST_WORK/image.log"
  exec node "$TEST_WORK/kem.mjs" "$args"
fi
exit 0
EOF
cat > "$work/kem.mjs" <<'EOF'
import { createPrivateKey, createPublicKey, decapsulate, encapsulate, generateKeyPairSync, sign, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
const args = process.argv[2];
const input = /genpkey|openssl version/.test(args) ? '' : readFileSync(0, 'utf8');
const lines = input.split('\n');
if (args.includes('openssl version')) {
  console.log('OpenSSL 3.5');
} else if (args.includes('pkeyutl -sign')) {
  console.log(sign(null, Buffer.from(lines[0]), createPrivateKey(lines.slice(1).join('\n'))).toString('base64'));
} else if (args.includes('pkeyutl -verify')) {
  process.exit(verify(null, Buffer.from(lines[0]), createPublicKey(lines.slice(2).join('\n')), Buffer.from(lines[1], 'base64')) ? 0 : 1);
} else if (args.includes('genpkey')) {
  const pair = generateKeyPairSync(args.includes('ML-DSA-87') ? 'ml-dsa-87' : 'ml-kem-1024');
  process.stdout.write(pair.privateKey.export({ type: 'pkcs8', format: 'pem' }) + pair.publicKey.export({ type: 'spki', format: 'pem' }));
} else if (args.includes('-encap')) {
  const result = encapsulate(createPublicKey(input));
  console.log(result.ciphertext.toString('base64') + '\n' + result.sharedKey.toString('hex'));
} else {
  const line = input.indexOf('\n');
  console.log(decapsulate(createPrivateKey(input.slice(line + 1)), Buffer.from(input.slice(0, line), 'base64')).toString('hex'));
}
EOF
chmod +x "$work/bin/docker"
export TEST_WORK="$work" PATH="$work/bin:$PATH" UPDATE_BRIDGE_HOST_DIR="$work" BACKUP_DIR="$fake/app/backups" BACKUP_RUN_DIR="$run"
mkdir -p "$work/state"

# 1. Schluessel + Kit: nur der oeffentliche Schluessel bleibt auf dem Server.
BACKUP_KIT_PASSPHRASE='kit-passphrase-1234567890' bash "$fake/app/scripts/backup.sh" --init-keys > "$work/init.log"
kit="$(sed -n 's/^==> Wiederherstellungs-Kit: //p' "$work/init.log")"
[[ -f "$kit" && -f "$fake/app/config/secrets/backup-recipient.asc" ]]
grep -q 'BEGIN PGP PUBLIC KEY BLOCK' "$fake/app/config/secrets/backup-recipient.asc"
grep -q 'BEGIN PUBLIC KEY' "$fake/app/config/secrets/backup-recipient-pq.pem"
# Auf dem Server bleibt nur der Schluessel zum Signieren, keiner zum Lesen.
[[ "$(grep -rlE --exclude='*.sh' --exclude="$(basename "$kit")" 'PRIVATE KEY( BLOCK)?-----' "$fake/app")" == "$fake/app/config/secrets/backup-signing-pq.key" ]]
refute grep -a -q "$kek" "$kit"

# 2. Datensicherung: verschluesselt, ohne KEK/.env, kein Klartext-Rest, Status fuer die Oberflaeche.
bash "$fake/app/scripts/backup.sh" > "$work/backup.log"
data="$(ls "$fake/app/backups"/ticket-system-data-*.sql.gz.gpg)"
refute grep -a -q 'CREATE TABLE' "$data"
refute gpg --batch --quiet --decrypt "$data"   # ohne privaten Schluessel nicht lesbar
[[ -z "$(find "$fake/app/backups" -name '.work.*' -o -name '*.partial')" ]]
grep -q '^offsite=none$' "$work/state/backup.env"
grep -q '^lastBackupAt=20' "$work/state/backup.env"
grep -q '^postQuantum=1$' "$work/state/backup.env"; grep -q '^signed=1$' "$work/state/backup.env"
grep -q "^$(sha256sum < "$data" | cut -d' ' -f1)  $(basename "$data")  20" "$fake/app/config/backup-checksums.log"
grep -q 'Keine externe Kopie' "$work/backup.log"

# 3. Restore-Test mit Kit: entschluesseln und Inhalt pruefen, ohne etwas zu veraendern.
BACKUP_KIT_PASSPHRASE='kit-passphrase-1234567890' bash "$fake/app/scripts/restore.sh" --verify "$kit" "$data" > "$work/verify.log"
grep -q 'Restore-Test erfolgreich' "$work/verify.log"; grep -q 'Signatur gültig' "$work/verify.log"; grep -q 'Prüfsumme steht im Verzeichnis' "$work/verify.log"
refute env BACKUP_KIT_PASSPHRASE='falsche-passphrase-123456' bash "$fake/app/scripts/restore.sh" --verify "$kit" "$data"
# Abgeschnittene Sicherung faellt auf, obwohl alle Tabellen vorne stehen.
head -c "$(($(wc -c < "$data") - 2000))" "$data" > "$work/cut.sql.gz.gpg"
refute env BACKUP_KIT_PASSPHRASE='kit-passphrase-1234567890' bash "$fake/app/scripts/restore.sh" --verify "$kit" "$work/cut.sql.gz.gpg"
# Kein Schluesselbund und kein privater Schluessel bleiben liegen.
[[ -z "$(ls -A "$run")" && -z "$(find "$fake/app/backups" -name '.restore.*')" ]]

# Eigenes Backup-Programm eingetragen: keine Warnung mehr. Freigabe nicht erreichbar: Die lokale Sicherung bleibt
# gueltig, Rueckgabewert 3 (Updates laufen weiter), der Fehler steht im Status.
target="$fake/app/config/secrets/backup-target.env"
printf 'type=external\n' > "$target"
bash "$fake/app/scripts/backup.sh" > "$work/external.log"
grep -q '^offsite=external$' "$work/state/backup.env"; refute grep -q 'Keine externe Kopie' "$work/external.log"
printf 'type=smb\nhost=nas\nshare=backup\nfolder=\nusername=u\npassword=\nkeep=30\n' > "$target"
rc=0; bash "$fake/app/scripts/backup.sh" > /dev/null 2>"$work/smb.log" || rc=$?
[[ "$rc" == 3 ]] || { echo "Rueckgabewert $rc statt 3" >&2; exit 1; }
grep -q '^offsite=smb$' "$work/state/backup.env"; grep -q '^error=password_required$' "$work/state/backup.env"
rm "$target"

# 4. Das Kit enthaelt KEK, .env und den privaten Sicherungsschluessel.
mkdir "$work/kit"
gpg --batch --quiet --pinentry-mode loopback --passphrase 'kit-passphrase-1234567890' --decrypt "$kit" | tar -C "$work/kit" -xzf -
[[ -f "$work/kit/secrets/app.kek" && -f "$work/kit/env" && -f "$work/kit/backup-private.asc" && -f "$work/kit/backup-private-pq.pem" && -f "$work/kit/backup-signing-pq.key" && -f "$work/kit/backup-signing-pq.pem" ]]

# Herkunft: Wer nur die oeffentlichen Schluessel oder den Ablageort hat, kann keine Sicherung unterschieben.
restore_fails() { # erwartete meldung, dann die argumente fuer restore.sh
  local expected="$1"; shift
  if BACKUP_KIT_PASSPHRASE='kit-passphrase-1234567890' bash "$fake/app/scripts/restore.sh" "$@" > "$work/refused.log" 2>&1; then echo "Angenommen trotz: $expected" >&2; exit 1; fi
  grep -q "$expected" "$work/refused.log" || { cat "$work/refused.log" >&2; exit 1; }
}
signature_bytes=6208
body=$(($(wc -c < "$data") - signature_bytes))
head -c "$body" "$data" > "$work/stripped"
restore_fails 'nicht signiert' --verify "$kit" "$work/stripped"
BACKUP_KIT_PASSPHRASE='kit-passphrase-1234567890' bash "$fake/app/scripts/restore.sh" --allow-unsigned --verify "$kit" "$work/stripped" > "$work/unsigned.log" 2>&1
grep -q 'nicht nachgewiesen' "$work/unsigned.log"; grep -q 'Restore-Test erfolgreich' "$work/unsigned.log"
# Anderer Inhalt, anderer Zeitpunkt oder die Signatur eines fremden Servers: abgelehnt, auch mit --allow-unsigned.
{ head -c $((body - 1)) "$data"; printf 'X'; tail -c "$signature_bytes" "$data"; } > "$work/changed"
{ head -c "$body" "$data"; tail -c "$signature_bytes" "$data" | sed 's/^TICKET-SYSTEM-SIG1 20/TICKET-SYSTEM-SIG1 21/'; } > "$work/redated"
cp "$work/stripped" "$work/foreign"
( export WORK_DIR="$work"; source "$fake/app/scripts/post-quantum.sh"; pq_generate_signing "$work/foreign.key" "$work/foreign.pem"; pq_sign_backup "$work/foreign.key" "$work/foreign" 20260101-000000 )
for file in changed redated foreign; do
  restore_fails 'Signatur ist ungültig' --verify "$kit" "$work/$file"
  restore_fails 'Signatur ist ungültig' --allow-unsigned --verify "$kit" "$work/$file"
done

# 5. Beide Schichten wirken: Mit dem klassischen Schluessel allein (Annahme: gebrochen) bleibt der Inhalt zu.
broken="$work/broken"; (umask 077; mkdir "$broken")
GNUPGHOME="$broken" gpg --batch --quiet --import "$work/kit/backup-private.asc"
outer() { head -c -"$signature_bytes" "$1" | GNUPGHOME="$broken" gpg --batch --quiet --decrypt 2>/dev/null; }
outer "$data" > "$work/outer"
[[ "$(head -c 18 "$work/outer")" == 'TICKET-SYSTEM-PQ1 ' ]]
tail -n +2 "$work/outer" > "$work/inner"
refute grep -a -q 'CREATE TABLE' "$work/inner"; refute gunzip -t "$work/inner"
# Verfahren 9 ist AES-256.
{ GNUPGHOME="$broken" gpg --batch --list-packets --pinentry-mode loopback --passphrase falsch "$work/inner" 2>/dev/null || true; } | grep -q 'symkey enc packet.*cipher 9'
newest() { ls -t "$fake/app/backups"/ticket-system-data-*.sql.gz.gpg | head -n 1; }
# Jede Sicherung bekommt einen eigenen Schluessel.
sleep 1; bash "$fake/app/scripts/backup.sh" > /dev/null
outer "$(newest)" > "$work/second"
if cmp -s <(head -n 1 "$work/second") <(head -n 1 "$work/outer"); then echo "Schluessel wiederverwendet" >&2; exit 1; fi

# 6. Server ohne OpenSSL 3.5: gleiches Ergebnis ueber das Image.
printf '#!/bin/sh\nexit 9\n' > "$work/bin/openssl"; chmod +x "$work/bin/openssl"
rm -f "$work/image.log"
verify() { BACKUP_KIT_PASSPHRASE="$1" bash "$fake/app/scripts/restore.sh" --verify "$2" "$3" > "$work/verify-more.log"; grep -q 'Restore-Test erfolgreich' "$work/verify-more.log"; }
verify kit-passphrase-1234567890 "$kit" "$data"
[[ -s "$work/image.log" ]]

# 7. Aeltere Installation ohne quantensicheren Schluessel: Die Sicherung laeuft mit Warnung weiter. Nach dem Erneuern gilt
# das neue Kit, das alte liest weiter die alten Sicherungen.
rm "$fake/app/config/secrets/backup-recipient-pq.pem" "$fake/app/config/secrets/backup-signing-pq.key"; sleep 1
bash "$fake/app/scripts/backup.sh" > /dev/null 2> "$work/classic.log"
grep -q 'renew-keys' "$work/classic.log"; grep -q '^postQuantum=0$' "$work/state/backup.env"; grep -q '^signed=0$' "$work/state/backup.env"
classic="$(newest)"
refute env BACKUP_KIT_PASSPHRASE='kit-passphrase-1234567890' bash "$fake/app/scripts/backup.sh" --init-keys
sleep 1; BACKUP_KIT_PASSPHRASE='kit-passphrase-0987654321' bash "$fake/app/scripts/backup.sh" --renew-keys > "$work/renew.log"
new_kit="$(sed -n 's/^==> Wiederherstellungs-Kit: //p' "$work/renew.log")"
sleep 1; bash "$fake/app/scripts/backup.sh" > /dev/null
restore_fails 'nicht signiert' --verify "$kit" "$classic"
BACKUP_KIT_PASSPHRASE='kit-passphrase-1234567890' bash "$fake/app/scripts/restore.sh" --allow-unsigned --verify "$kit" "$classic" > /dev/null 2>&1
verify kit-passphrase-0987654321 "$new_kit" "$(newest)"
refute verify kit-passphrase-1234567890 "$kit" "$(newest)"

# 8. Geht die quantensichere Schicht nicht, entsteht keine schwaechere Sicherung, sondern ein Fehler.
before="$(ls "$fake/app/backups" | wc -l)"; printf 'kaputt\n' > "$fake/app/config/secrets/backup-recipient-pq.pem"; sleep 1
refute bash "$fake/app/scripts/backup.sh"
[[ "$(ls "$fake/app/backups" | wc -l)" == "$before" ]]

# 9. Eigene Sicherungsschluessel (install.sh --backup-public-key): nur den Signaturschluessel ergaenzen, nie ueberschreiben.
rm "$fake/app/config/secrets/backup-signing-pq.key" "$fake/app/config/secrets/backup-signing-pq.pem"
bash "$fake/app/scripts/backup.sh" --signing-key > "$work/signing.log"
grep -q 'BEGIN PUBLIC KEY' "$fake/app/config/secrets/backup-signing-pq.pem"
refute bash "$fake/app/scripts/backup.sh" --signing-key
echo "Backup: hybrid post-quantum data backups, ML-DSA-87 signatures, separate recovery kit, no secrets or plaintext left on the server, restore test: OK"
