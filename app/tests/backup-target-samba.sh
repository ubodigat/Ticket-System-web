#!/usr/bin/env bash
# Prueft app/scripts/backup-target.sh mit einem echten Samba-Server, dem echten smbclient und der echten
# Abschottung durch systemd. Veraendert das System (Pakete, Benutzer, smb.conf): nur fuer CI-Wegwerfserver.
set -euo pipefail
[[ "${CI:-}" == true && "$(id -u)" == 0 ]] || { echo "Nur in der CI als root ausfuehren." >&2; exit 1; }
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
work="$(mktemp -d /var/tmp/ticket-samba.XXXXXXXX)"; trap 'rm -rf -- "$work"' EXIT
fail() { echo "FEHLER: $*" >&2; testparm -s 2>/dev/null | head -n 40 >&2; exit 1; }
DEBIAN_FRONTEND=noninteractive apt-get update -q
DEBIAN_FRONTEND=noninteractive apt-get install -q -y --no-install-recommends samba

password='Nas Passwort "$(id)" ; =ä 1'
useradd -M -s /usr/sbin/nologin nastest
printf '%s\n%s\n' "$password" "$password" | smbpasswd -a -s nastest
mkdir -p "$work/nas/Archiv 1" "$work/readonly"; chmod 0755 "$work"; chown -R nastest "$work/nas" "$work/readonly"
share_config() { # globale zusatzzeile
  cat > /etc/samba/smb.conf <<EOF
[global]
  server role = standalone server
  server min protocol = SMB2_10
  map to guest = never
  load printers = no
  $1
[backup]
  path = $work/nas
  valid users = nastest
  read only = no
[nurlesen]
  path = $work/readonly
  valid users = nastest
  read only = yes
EOF
  systemctl restart smbd
  local _; for _ in $(seq 1 30); do if bash -c 'exec 3<>/dev/tcp/127.0.0.1/445' 2>/dev/null; then return 0; fi; sleep 1; done
  fail 'smbd startet nicht'
}

# Die Installation liegt unter einem Pfad, den nur root lesen darf.
install="$work/install"; bridge="$work/bridge"; mkdir -p "$install/app/scripts" "$install/app/config/secrets" "$install/app/backups" "$bridge/state"
chmod 0700 "$install" "$install/app/backups"
cp "$root/app/scripts/backup-target.sh" "$install/app/scripts/"
printf 'INSTALLATION_ID=12345678-1234-4234-8234-123456789012\n' > "$install/app/config/.env"
export UPDATE_BRIDGE_HOST_DIR="$bridge"
script="$install/app/scripts/backup-target.sh"; nonce=0123456789abcdef0123456789abcdef
state() { sed -n "s/^$2=//p" "$bridge/state/$1"; }
send() { # erwarteter fehler (oder "*"), zeilen
  local expected="$1" got; shift
  printf '%s\n' "$@" > "$work/request"
  bash "$script" request "$work/request" "$nonce" || true
  got="$(state backup-job.env error)"
  if [[ "$expected" == '*' ]]; then [[ -n "$got" ]] || fail "kein Fehler gemeldet: $*"; echo "    gemeldet: $got"
  else [[ "$got" == "$expected" ]] || fail "erwartet '$expected', erhalten '$got' (${*:1:3})"; fi
}
target() { printf '%s\n' type=smb host=localhost "share=${share:-backup}" "folder=${folder:-}" username=nastest "password=${pass:-$password}" "keep=${keep:-30}"; }
try() { local expected="$1" lines; mapfile -t lines < <(target); send "$expected" "${lines[@]}"; }
archive() { head -c "${2:-200000}" /dev/urandom > "$install/app/backups/ticket-system-data-$1.sql.gz.gpg"; chmod 0600 "$install/app/backups/ticket-system-data-$1.sql.gz.gpg"; }
same() { cmp -s "$install/app/backups/ticket-system-data-$1.sql.gz.gpg" "$work/nas/${2:-}ticket-system-12345678/ticket-system-data-$1.sql.gz.gpg"; }

share_config 'server smb encrypt = desired'
archive 20261201-023000 30000000
echo '==> Fehlerfaelle werden erkannt und nichts wird gespeichert'
pass=falsch try login_failed
share=fehlt try share_not_found
folder=fehlt try folder_not_found
share=nurlesen try access_denied
mapfile -t lines < <(target | sed 's/^host=.*/host=gibt-es-nicht.invalid/'); send unreachable "${lines[@]}"
[[ ! -e "$install/app/config/secrets/backup-target.env" ]] || fail 'Einstellung trotz Fehler gespeichert'

echo '==> Einrichten, kopieren, erneut kopieren'
try ''; same 20261201-023000 || fail 'Kopie stimmt nicht'
[[ "$(stat -c %a "$install/app/config/secrets/backup-target.env")" == 600 ]] || fail 'Zugangsdaten sind lesbar'
[[ "$(stat -c '%a %g' "$bridge/state/backup-target.env")" == '640 10001' ]] || fail 'Status hat falsche Rechte'
send '' type=copy
folder='Archiv 1' try ''; same 20261201-023000 'Archiv 1/' || fail 'Unterordner nicht benutzt'
try ''
# Falsch grosse Datei am Ziel wird ersetzt.
head -c 10 /dev/zero > "$work/nas/ticket-system-12345678/ticket-system-data-20261201-023000.sql.gz.gpg"
send '' type=copy; same 20261201-023000 || fail 'unvollstaendige Kopie nicht ersetzt'

echo '==> Aufbewahrung'
touch "$work/nas/ticket-system-12345678/wichtig.txt"
for day in 02 03 04 05 06 07 08 09; do archive "202612$day-023000"; bash "$script" push "$install/app/backups/ticket-system-data-202612$day-023000.sql.gz.gpg"; done
keep=7 try ''
[[ "$(find "$work/nas/ticket-system-12345678" -name '*.gpg' | wc -l)" == 7 && -e "$work/nas/ticket-system-12345678/wichtig.txt" ]] || fail 'Aufbewahrung falsch'
same 20261209-023000 && same 20261203-023000 || fail 'falsche Sicherungen geloescht'

echo '==> Ohne Verschluesselung wird nichts uebertragen'
share_config 'server smb encrypt = off'
archive 20261210-023000
send '*' type=copy
[[ ! -e "$work/nas/ticket-system-12345678/ticket-system-data-20261210-023000.sql.gz.gpg" ]] || fail 'unverschluesselt uebertragen'

echo '==> Nur AES-256: ein Ziel, das nur AES-128 kann, bekommt nichts'
share_config 'server smb3 encryption algorithms = AES-128-GCM AES-128-CCM'
send '*' type=copy
[[ ! -e "$work/nas/ticket-system-12345678/ticket-system-data-20261210-023000.sql.gz.gpg" ]] || fail 'mit AES-128 uebertragen'
share_config 'server smb encrypt = required'
send '' type=copy; same 20261210-023000 || fail 'mit AES-256 nicht uebertragen'

echo '==> Keine Zugangsdaten in Protokoll, Status oder Arbeitsverzeichnis'
if journalctl --no-pager -q 2>/dev/null | grep -F 'Nas Passwort' >/dev/null; then fail 'Passwort im Journal'; fi
if grep -rqF 'Nas Passwort' "$bridge"; then fail 'Passwort im Status'; fi
if compgen -G '/run/ticket-system-backup.*' >/dev/null; then fail 'Arbeitsverzeichnis blieb liegen'; fi
send '' type=none
if grep -rqF 'Nas Passwort' "$install/app/config"; then fail 'Passwort nach dem Ausschalten noch gespeichert'; fi
echo "Backup target with Samba: OK"
