#!/usr/bin/env bash
# Prueft app/scripts/backup-target.sh ohne Netz und ohne Systemeingriff: systemd-run und smbclient sind
# nachgebaut (Freigabe = lokaler Ordner). Mit einem echten Samba-Server prueft backup-target-samba.sh.
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
work="$(mktemp -d "${TMPDIR:-/tmp}/ticket-backup-target.XXXXXXXX")"; trap 'rm -rf -- "$work"' EXIT
fail() { echo "FEHLER: $*" >&2; exit 1; }
fake="$work/repo"; nas="$work/nas"; bridge="$work/bridge"; bin="$work/bin"
mkdir -p "$fake/app/scripts/updater" "$fake/app/config/secrets" "$fake/app/backups" "$nas/backup/Archiv 1" "$bridge/state" "$bridge/requests" "$bin" "$work/run"
cp "$root/app/scripts/backup-target.sh" "$fake/app/scripts/"
printf 'DB_NAME=x\nINSTALLATION_ID=12345678-1234-4234-8234-123456789012\n' > "$fake/app/config/.env"
script="$fake/app/scripts/backup-target.sh"
own=ticket-system-12345678

# systemd-run: reicht Zugangsdaten als CREDENTIALS_DIRECTORY weiter und haelt die Befehlszeile fest.
cat > "$bin/systemd-run" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$TEST_WORK/systemd.log"
if [[ "$*" != *DynamicUser=yes* ]]; then printf '%s\n' "$*" >> "$TEST_WORK/jobs.log"; exit "${TEST_JOB_RC:-0}"; fi
creds="$(mktemp -d "$TEST_WORK/creds.XXXXXX")"
while [[ $# -gt 0 && "$1" != /bin/sh ]]; do
  case "$1" in LoadCredential=*) pair="${1#LoadCredential=}"; cp "${pair#*:}" "$creds/${pair%%:*}" ;; esac
  shift
done
rc=0; CREDENTIALS_DIRECTORY="$creds" "$@" || rc=$?
rm -rf "$creds"; exit "$rc"
EOF
# smbclient: nur so viel, wie das Skript benutzt. Ausgabeformat wie source3/client/client.c (display_finfo).
cat > "$bin/smbclient" <<'EOF'
#!/usr/bin/env bash
service="$1"; shift; printf '%s\n' "$service $*" >> "$TEST_WORK/smb.log"
[[ "$*" == *"--client-protection=encrypt"* && "$*" == *"client min protocol=SMB3"* ]] || { echo "unverschluesselt"; exit 1; }
while [[ $# -gt 0 ]]; do case "$1" in -A) auth="$2"; shift ;; -D) dir="$2"; shift ;; -c) command="$2"; shift ;; esac; shift; done
echo "$(head -n 2 "$auth" | tail -n 1)" >> "$TEST_WORK/logins.log"
grep -qxF 'password = geheim "$(id)" ; =x' "$auth" || { echo 'session setup failed: NT_STATUS_LOGON_FAILURE'; exit 1; }
share="$TEST_WORK/nas/${service##*/}"
[[ -d "$share" ]] || { echo 'tree connect failed: NT_STATUS_BAD_NETWORK_NAME'; exit 1; }
[[ -d "$share/$dir" ]] || { echo "cd $dir: NT_STATUS_OBJECT_NAME_NOT_FOUND"; exit 1; }
cd "$share/$dir"; name="$(sed -nE 's/^[a-z]+ (- )?"?([^"]*)"?$/\2/p' <<<"$command")"
show() { printf '  %-30s%7.7s %8.0f  Mon Dec 14 12:00:00 2026\n' "$1" A "$(stat -c %s "$1")"; }
case "$command" in
  pwd) echo 'Current directory is ok' ;;
  mkdir*) [[ ! -e "$TEST_WORK/readonly" ]] || { echo "NT_STATUS_ACCESS_DENIED making remote directory"; exit 1; }; mkdir "$name" ;;
  put*) if [[ -e "$TEST_WORK/full" ]]; then head -c 3 > "$name"; echo 'cli_push returned NT_STATUS_DISK_FULL' >&2; exit 1; fi
        if [[ -e "$TEST_WORK/short" ]]; then head -c 3 > "$name"; exit 0; fi; cat > "$name" ;;
  "ls ticket-system-data-*") for f in *; do show "$f"; done; echo '  ../../etc/passwd   A   5  Mon Dec 14 12:00:00 2026' ;;
  ls*) [[ -e "$name" ]] || { echo "NT_STATUS_NO_SUCH_FILE listing $name"; exit 1; }; show "$name" ;;
  del*) printf '%s\n' "$name" >> "$TEST_WORK/deleted.log"; rm -- "$name" ;;
  *) echo "command not found: $command"; exit 1 ;;
esac
EOF
command -v flock >/dev/null 2>&1 || printf '#!/bin/sh\nexit 0\n' > "$bin/flock"
chmod +x "$bin"/*
export TEST_WORK="$work" PATH="$bin:$PATH" UPDATE_BRIDGE_HOST_DIR="$bridge" BACKUP_RUN_DIR="$work/run"

state() { sed -n "s/^$2=//p" "$bridge/state/$1"; }
password='geheim "$(id)" ; =x'
nonce=0123456789abcdef0123456789abcdef
request() { # erwarteter fehler, zeilen...
  local expected="$1" got; shift
  printf '%s\n' "$@" > "$work/request"
  bash "$script" request "$work/request" "$nonce" 2>"$work/err" || true
  [[ ! -e "$work/request" ]] || fail "Anfrage mit Passwort blieb liegen"
  [[ "$(state backup-job.env nonce)" == "$nonce" && "$(state backup-job.env running)" == 0 ]] || { cat "$work/err" >&2; fail "kein Abschluss gemeldet"; }
  got="$(state backup-job.env error)"
  [[ "$got" == "$expected" ]] || { cat "$work/err" >&2; fail "erwartet '$expected', erhalten '$got' ($*)"; }
}
smb() { printf '%s\n' type=smb "host=${host-nas}" "share=${share-backup}" "folder=${folder-}" "username=${username-ticket}" "password=${pass-$password}" "keep=${keep-30}"; }
send() { local expected="$1" lines; mapfile -t lines < <(smb); request "$expected" "${lines[@]}"; }
archive() { printf 'verschluesselt %s\n' "$1" > "$fake/app/backups/ticket-system-data-$1.sql.gz.gpg"; }
copies() { find "$nas/backup/${1:-}$own" -type f 2>/dev/null | wc -l | tr -d ' '; }

# Das Skript laeuft als Argument von systemd-run: ${...} und $$ wuerde systemd ersetzen.
if sed -n "/^SMB_SCRIPT='/,/^esac'/p" "$script" | grep -E '\$\{|\$\$' >/dev/null; then fail 'SMB_SCRIPT enthaelt ${ oder $$'; fi

# Ohne eingerichtetes Ziel: leere Antwort ohne Fehler, sonst braeche jede Sicherung ab (backup.sh).
result="$(bash "$script" type)" || fail 'type meldet einen Fehler, wenn nichts eingerichtet ist'
[[ -z "$result" ]] || fail 'unerwartetes Ziel'

# 1. Unzulaessige Angaben erreichen weder smbclient noch die gespeicherte Einstellung.
for bad in 'host=' 'host=-oProxy' 'host=a..b' 'host=nas;id' 'host=nas/x' $'share=a"; del *' 'share=a/b' 'share=..' 'share=' 'folder=../x' 'folder=a/../b' 'folder=/x' 'folder=a;b' 'folder=a"b' \
  'username=' 'username=a/b' 'username=a\b\c' 'password= x' 'keep=1' 'keep=6' 'keep=-1' 'keep=abc' 'keep='; do
  mapfile -t lines < <(smb | sed "/^${bad%%=*}=/d"); lines+=("$bad")
  printf '%s\n' "${lines[@]}" > "$work/request"
  bash "$script" request "$work/request" "$nonce" 2>/dev/null && fail "angenommen: $bad"
  [[ "$(state backup-job.env error)" =~ ^(invalid_[a-z]+|password_required)$ ]] || fail "falscher Fehler fuer $bad: $(state backup-job.env error)"
done
[[ ! -e "$work/smb.log" && ! -e "$fake/app/config/secrets/backup-target.env" ]] || fail 'ungueltige Angaben wurden benutzt'
request invalid_request type=ftp
printf 'type=none\n' > "$work/request"; if bash "$script" request "$work/request" '../x' 2>/dev/null; then fail 'ungueltige Nonce angenommen'; fi

# 2. Fehler beim Verbinden speichern nichts; ein falsches Passwort wird nur einmal versucht (NAS-Sperre).
archive 20261201-023000; archive 20261202-023000
pass=falsch send login_failed
[[ "$(wc -l < "$work/logins.log")" == 1 ]] || fail 'mehrere Anmeldeversuche mit falschem Passwort'
share=fehlt send share_not_found
folder=fehlt send folder_not_found
touch "$work/readonly"; send access_denied; rm "$work/readonly"
[[ ! -e "$fake/app/config/secrets/backup-target.env" ]] || fail 'fehlgeschlagene Einstellung gespeichert'

# 3. Einrichten: Ziel gespeichert, neueste Sicherung kopiert, Passwort weder im Status noch auf einer Befehlszeile.
send ''
[[ "$(copies)" == 1 ]] && cmp -s "$fake/app/backups/ticket-system-data-20261202-023000.sql.gz.gpg" "$nas/backup/$own/ticket-system-data-20261202-023000.sql.gz.gpg" || fail 'neueste Sicherung fehlt auf der Freigabe'
[[ "$(state backup.env offsite)" == smb && "$(state backup.env lastOffsiteAt)" == 20*Z && -z "$(state backup.env error)" ]] || fail 'Status falsch'
[[ "$(state backup-target.env host)" == nas && "$(state backup-target.env keep)" == 30 ]] || fail 'Ziel nicht gemeldet'
if grep -rqF 'geheim' "$bridge" "$work/systemd.log" "$work/smb.log" "$work/err"; then fail 'Passwort ist sichtbar'; fi
[[ -z "$(ls -A "$work/run")" ]] || fail 'Zugangsdaten blieben im Arbeitsverzeichnis'
grep -q 'DynamicUser=yes' "$work/systemd.log" || fail 'smbclient lief nicht abgeschottet'

# 4. Gespeichertes Passwort gilt nur fuer denselben Server und Benutzer.
pass='' folder='Archiv 1' send ''
[[ "$(copies 'Archiv 1/')" == 1 ]] || fail 'Unterordner nicht benutzt'
pass='' host=angreifer send password_required
pass='' username=anderer send password_required
[[ "$(state backup-target.env host)" == nas ]] || fail 'Ziel trotz fehlendem Passwort geaendert'
pass='' send ''

# 5. Erneut kopieren: vorhandene Datei bleibt unangetastet; unvollstaendige und abgebrochene Kopien werden erkannt.
: > "$work/smb.log"; request '' type=copy
if grep -q 'put' "$work/smb.log"; then fail 'vollstaendige Kopie wurde ueberschrieben'; fi
archive 20261203-023000
touch "$work/short"; request copy_incomplete type=copy; rm "$work/short"
[[ "$(state backup.env error)" == copy_incomplete && "$(state backup.env lastOffsiteAt)" == 20*Z ]] || fail 'Fehler nicht gemeldet'
touch "$work/full"; request target_full type=copy; rm "$work/full"
request '' type=copy
cmp -s "$fake/app/backups/ticket-system-data-20261203-023000.sql.gz.gpg" "$nas/backup/$own/ticket-system-data-20261203-023000.sql.gz.gpg" || fail 'Kopie nicht repariert'

# 6. Aufbewahrung: nur eigene Sicherungen im eigenen Ordner, die neuesten bleiben.
mkdir "$nas/backup/ticket-system-99999999"; touch "$nas/backup/ticket-system-99999999/ticket-system-data-20200101-000000.sql.gz.gpg"
touch "$nas/backup/$own/ticket-system-data-wichtig.txt" "$nas/backup/$own/ticket-system-data-20261130-023000.sql.gz.gpg.alt"
for day in 04 05 06 07 08 09 10; do archive "202612$day-023000"; result="$(bash "$script" push "$fake/app/backups/ticket-system-data-202612$day-023000.sql.gz.gpg")" || fail "push: $result"; done
keep=7 pass='' send ''
[[ "$(grep -c 'ticket-system-data-.*gpg$' "$work/deleted.log")" == "$(wc -l < "$work/deleted.log")" ]] || fail 'fremde Datei geloescht'
[[ "$(find "$nas/backup/$own" -name '*.sql.gz.gpg' | wc -l | tr -d ' ')" == 7 && -e "$nas/backup/$own/ticket-system-data-20261210-023000.sql.gz.gpg" ]] || fail 'Aufbewahrung falsch'
[[ -e "$nas/backup/$own/ticket-system-data-wichtig.txt" && -e "$nas/backup/$own/ticket-system-data-20261130-023000.sql.gz.gpg.alt" && -e "$nas/backup/ticket-system-99999999/ticket-system-data-20200101-000000.sql.gz.gpg" ]] || fail 'zu viel geloescht'
if bash "$script" push "$fake/app/config/.env" >/dev/null 2>&1; then fail 'beliebige Datei kopiert'; fi

# 7. Eigenes Backup-Programm und Ausschalten entfernen die Zugangsdaten.
if bash "$script" external-done 2>/dev/null; then fail 'Rueckmeldung ohne eigenes Programm angenommen'; fi
request '' type=external
[[ "$(state backup.env offsite)" == external && -z "$(state backup.env lastOffsiteAt)" ]] || fail 'external nicht gemeldet'
if grep -rqF geheim "$fake/app/config" "$bridge"; then fail 'Zugangsdaten blieben gespeichert'; fi
bash "$script" external-done
[[ "$(state backup.env lastOffsiteAt)" == 20*Z ]] || fail 'Rueckmeldung nicht gemeldet'
request target_missing type=copy
request '' type=none
[[ "$(state backup.env offsite)" == none && ! -e "$fake/app/config/secrets/backup-target.env" ]] || fail 'nicht ausgeschaltet'

# 8. Host-Updater: reicht nur diesen Auftrag weiter, kopiert den Inhalt zuerst in eine eigene Datei.
cp "$root/app/scripts/updater/ticket-system-updater.sh" "$fake/app/scripts/updater/"
printf 'REPO_DIR=%q\nBRIDGE_DIR=%q\nKEY_DIR=%q\nARM_FILE=%q\nPOLICY_FILE=%q\n' "$fake" "$bridge" "$work/keys" "$work/armed" "$work/policy" > "$work/updater.conf"
dispatch() { printf '%s\n' "$@" > "$bridge/requests/1-x.req"; TICKET_SYSTEM_UPDATER_CONF="$work/updater.conf" bash "$fake/app/scripts/updater/ticket-system-updater.sh" dispatch; }
dispatch "backup-target $nonce -" type=external
[[ "$(state accepted.env result)" == started && "$(cat "$bridge/work/backup-target-$nonce")" == type=external ]] || fail 'Auftrag nicht weitergereicht'
grep -qF "backup-target.sh request $bridge/work/backup-target-$nonce $nonce" "$work/jobs.log" || fail 'falscher Aufruf'
rm -f "$work/jobs.log" "$bridge/work/backup-target-$nonce"
for bad in "backup-target $nonce id" "backup-target x -" "backup-target $nonce - ; id"; do dispatch "$bad" type=none; done
[[ ! -e "$work/jobs.log" ]] || fail 'ungueltiger Auftrag gestartet'
TEST_JOB_RC=1 dispatch "backup-target $nonce -" type=none
[[ "$(state accepted.env result)" == busy && ! -e "$bridge/work/backup-target-$nonce" ]] || fail 'laufender Auftrag nicht erkannt'
echo "Backup target: strict input checks, encrypted transfer, verified copies, retention, credentials bound to one server: OK"
