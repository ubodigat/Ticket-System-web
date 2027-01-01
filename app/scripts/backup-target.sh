#!/usr/bin/env bash
# The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
# Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
# The Original Code is Ticket-System-web.
# The Original Developer is the Initial Developer: U:Bodigat.
# The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
# Contributors: see CONTRIBUTORS.md and CHANGES.md.
#
# Externe Kopie der Datensicherungen (docs/OPERATIONS.md, "Externe Kopie"). Zwei Wege:
#   smb        Jede Sicherung wird auf eine Freigabe eines NAS oder Windows-Servers kopiert (SMB 3, immer
#              verschluesselt uebertragen).
#   external   Ein eigenes Backup-Programm (Veeam, Synology Active Backup, ...) holt die Dateien aus
#              app/backups ab. Hier wird nur festgehalten, dass es das gibt.
#
#   backup-target.sh smb //nas/backup[/Ordner] --user=NAME [--keep=30]    Passwort wird abgefragt
#   backup-target.sh external | none | status
#   backup-target.sh copy             neueste Sicherung (erneut) auf die Freigabe kopieren
#   backup-target.sh external-done    vom Backup-Programm nach erfolgreichem Lauf aufzurufen (optional)
# Intern: push ARCHIV (von backup.sh), request DATEI NONCE (vom Host-Updater fuer die Oberflaeche).
#
# Sicherheit:
# - Es verlassen nur Dateien den Server, die backup.sh bereits asymmetrisch verschluesselt hat.
# - smbclient spricht mit einem fremden Geraet. Es laeuft deshalb nie als root, sondern als kurzlebiger
#   Benutzer ohne Rechte in einer abgeschotteten systemd-Unit. Die Sicherung bekommt es nur als geoeffneten
#   Datenstrom, die Zugangsdaten nur ueber systemd-Credentials.
# - Angaben aus der Oberflaeche gelten als nicht vertrauenswuerdig und werden hier vollstaendig geprueft.
#   Nichts davon wird ausgefuehrt, auf eine Befehlszeile gesetzt oder mit "source" gelesen.
# - Das gespeicherte Passwort gilt nur fuer denselben Server und Benutzer. Ein anderes Ziel verlangt eine
#   neue Eingabe, sonst liesse es sich an einen fremden Server umleiten.
set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
ENV_FILE="$APP_DIR/config/.env"
BACKUP_DIR="${BACKUP_DIR:-$APP_DIR/backups}"
TARGET_FILE="$APP_DIR/config/secrets/backup-target.env"
STATE_DIR="${UPDATE_BRIDGE_HOST_DIR:-/var/lib/ticket-system-update}/state"
APP_GID=10001
ARCHIVE_RE='^ticket-system-data-[0-9]{8}-[0-9]{6}\.sql\.gz\.gpg$'
# Weniger laesst die Oberflaeche nicht zu: Wer sie uebernimmt, soll nicht alle aelteren Kopien loeschen koennen.
MIN_KEEP=7

die() { echo "$*" >&2; exit 1; }
# Fehlt die Datei oder der Eintrag, ist das Ergebnis leer (kein Fehler).
field() { { sed -n "s/^$1=//p" "$2" 2>/dev/null || true; } | head -n 1; }
now() { date -u +%Y-%m-%dT%H:%M:%SZ; }

WORK=""
trap '[[ -z "$WORK" ]] || rm -rf -- "$WORK"' EXIT
work_dir() { [[ -n "$WORK" ]] || WORK="$(mktemp -d "${BACKUP_RUN_DIR:-/run}/ticket-system-backup.XXXXXX")"; }

write_file() { # ziel modus zeilen...
  local file="$1" mode="$2" tmp; shift 2
  tmp="$(mktemp "$(dirname "$file")/.backup.XXXXXX")"
  printf '%s\n' "$@" >"$tmp"
  chmod "$mode" "$tmp"
  mv -f "$tmp" "$file"
}

# Stand der externen Kopie fuer die Oberflaeche; die Angaben zur letzten Sicherung bleiben erhalten.
record_offsite() { # art zeitpunkt fehler
  [[ -d "$STATE_DIR" ]] || return 0
  local state="$STATE_DIR/backup.env"
  write_file "$state" 0644 "lastBackupAt=$(field lastBackupAt "$state")" "lastBackupFile=$(field lastBackupFile "$state")" \
    "offsite=$1" "lastOffsiteAt=$2" "error=$3"
}
# Ziel ohne Passwort, damit die Oberflaeche es anzeigen kann (nur root und die App duerfen es lesen).
publish_target() {
  [[ -d "$STATE_DIR" ]] || return 0
  local file="$STATE_DIR/backup-target.env"
  write_file "$file" 0600 "type=$(field type "$TARGET_FILE")" "host=$(field host "$TARGET_FILE")" "share=$(field share "$TARGET_FILE")" \
    "folder=$(field folder "$TARGET_FILE")" "username=$(field username "$TARGET_FILE")" "keep=$(field keep "$TARGET_FILE")"
  if chgrp "$APP_GID" "$file" 2>/dev/null; then chmod 0640 "$file"; fi
}
job_state() { # nonce laeuft schritt fehler
  [[ -d "$STATE_DIR" ]] || return 0
  write_file "$STATE_DIR/backup-job.env" 0644 "nonce=$1" "running=$2" "step=$3" "error=$4"
}

# --- Pruefung der Angaben --------------------------------------------------------------------------------
# Zeichen, die in SMB-Namen nicht vorkommen oder in smbclient-Befehlen eine Bedeutung haetten.
unsafe() { [[ "$1" == *[[:cntrl:]]* || "$1" == *[\"\'\`\;\|\<\>\*\?:%\\=]* ]]; }
check_target() { # setzt ERROR; nutzt T_*
  ERROR=""
  [[ "$T_HOST" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$ && "$T_HOST" != *..* ]] || { ERROR=invalid_host; return 1; }
  if [[ -z "$T_SHARE" || ${#T_SHARE} -gt 80 || "$T_SHARE" == */* || "$T_SHARE" == .* ]] || unsafe "$T_SHARE"; then ERROR=invalid_share; return 1; fi
  if [[ ${#T_FOLDER} -gt 200 || "/$T_FOLDER/" == */./* || "/$T_FOLDER/" == */../* || "$T_FOLDER" == /* || "$T_FOLDER" == */ || "$T_FOLDER" == *//* ]] \
    || unsafe "$T_FOLDER"; then ERROR=invalid_folder; return 1; fi
  if [[ ! "$T_USER" =~ ^([^\\/\"]{1,64}\\)?[^\\/\"]{1,128}$ || "$T_USER" == *[[:cntrl:]]* ]]; then ERROR=invalid_username; return 1; fi
  if [[ -z "$T_PASSWORD" ]]; then ERROR=password_required; return 1; fi
  if [[ ${#T_PASSWORD} -gt 256 || "$T_PASSWORD" == *[[:cntrl:]]* || "$T_PASSWORD" == [[:space:]]* || "$T_PASSWORD" == *[[:space:]] ]]; then ERROR=invalid_password; return 1; fi
  [[ "$T_KEEP" =~ ^(0|[1-9][0-9]{0,3})$ ]] && (( T_KEEP == 0 || T_KEEP >= MIN_KEEP )) || { ERROR=invalid_keep; return 1; }
}
load_target() {
  T_HOST="$(field host "$TARGET_FILE")"; T_SHARE="$(field share "$TARGET_FILE")"; T_FOLDER="$(field folder "$TARGET_FILE")"
  T_USER="$(field username "$TARGET_FILE")"; T_PASSWORD="$(field password "$TARGET_FILE")"; T_KEEP="$(field keep "$TARGET_FILE")"
}
save_target() {
  mkdir -p "$(dirname "$TARGET_FILE")"
  write_file "$TARGET_FILE" 0600 "type=smb" "host=$T_HOST" "share=$T_SHARE" "folder=$T_FOLDER" "username=$T_USER" "password=$T_PASSWORD" "keep=$T_KEEP"
}
# Eigener Unterordner je Installation: Aufraeumen betrifft nie die Dateien einer anderen.
own_folder() {
  local id
  id="$(field INSTALLATION_ID "$ENV_FILE")"
  [[ "$id" =~ ^[0-9A-Fa-f]{8}- ]] || die "INSTALLATION_ID fehlt in $ENV_FILE."
  printf 'ticket-system-%s' "${id:0:8}"
}

# --- Uebertragung ----------------------------------------------------------------------------------------
# Laeuft in der abgeschotteten Unit. Kein ${...} und kein $$ verwenden: das wuerde systemd ersetzen.
# Argumente: probe | put NAME | size NAME | list | delete NAME
# shellcheck disable=SC2016
# Nur AES-256: ohne gemeinsames Verfahren kommt keine Verbindung zustande (Windows Server ab 2022, Samba ab 4.15).
SMB_SCRIPT='
dir=$CREDENTIALS_DIRECTORY
service=$(sed -n 1p "$dir/target"); parent=$(sed -n 2p "$dir/target"); own=$(sed -n 3p "$dir/target")
smb() {
  smbclient "$service" --configfile=/dev/null -A "$dir/auth" --max-protocol=SMB3 --option="client min protocol=SMB3" \
    --option="client smb3 encryption algorithms=AES-256-GCM AES-256-CCM" \
    --client-protection=encrypt --use-kerberos=off -t 60 -D "$1" -c "$2" 2>&1
}
case "$1" in
  probe)
    # Nur bei fehlendem Ordner ein zweiter Versuch: mehrere falsche Anmeldungen sperren den Server am NAS aus.
    output=$(smb "$parent/$own" "pwd") && exit 0
    case "$output" in *OBJECT_NAME_NOT_FOUND*|*OBJECT_PATH_NOT_FOUND*) ;; *) printf "%s\n" "$output"; exit 1 ;; esac
    smb "$parent" "mkdir \"$own\"" && smb "$parent/$own" "pwd" ;;
  put) smb "$parent/$own" "put - \"$2\"" && smb "$parent/$own" "ls \"$2\"" ;;
  size) smb "$parent/$own" "ls \"$2\"" ;;
  list) smb "$parent/$own" "ls ticket-system-data-*" ;;
  delete) smb "$parent/$own" "del \"$2\"" ;;
esac'

smb_run() { # argumente fuer SMB_SCRIPT; stdin wird durchgereicht, Ausgabe nach SMB_OUTPUT
  local rc=0 user="$T_USER" domain=""
  command -v systemd-run >/dev/null 2>&1 || { ERROR=systemd_missing; return 1; }
  command -v smbclient >/dev/null 2>&1 || { ERROR=client_missing; return 1; }
  work_dir
  if [[ "$user" == *\\* ]]; then domain="${user%%\\*}"; user="${user#*\\}"; fi
  printf 'username = %s\npassword = %s\n' "$user" "$T_PASSWORD" >"$WORK/auth"
  [[ -z "$domain" ]] || printf 'domain = %s\n' "$domain" >>"$WORK/auth"
  printf '//%s/%s\n/%s\n%s\n' "$T_HOST" "$T_SHARE" "$T_FOLDER" "$(own_folder)" >"$WORK/target"
  systemd-run --quiet --pipe --wait --collect \
    -p DynamicUser=yes -p "LoadCredential=auth:$WORK/auth" -p "LoadCredential=target:$WORK/target" \
    -p NoNewPrivileges=yes -p ProtectSystem=strict -p ProtectHome=yes -p PrivateTmp=yes -p PrivateDevices=yes \
    -p ProtectKernelTunables=yes -p ProtectKernelModules=yes -p ProtectKernelLogs=yes -p ProtectControlGroups=yes \
    -p ProtectProc=invisible -p RestrictNamespaces=yes -p RestrictSUIDSGID=yes -p RestrictRealtime=yes -p LockPersonality=yes \
    -p "RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK" -p SystemCallFilter=@system-service \
    -p InaccessiblePaths=-/var/lib/docker -p MemoryMax=512M -p TasksMax=32 -p RuntimeMaxSec=6h \
    /bin/sh -c "$SMB_SCRIPT" backup-target "$@" >"$WORK/output" 2>&1 || rc=$?
  SMB_OUTPUT="$(head -c 200000 "$WORK/output" | tr -cd '\n[:print:]')"
  rm -f "$WORK/auth" "$WORK/target" "$WORK/output"
  if [[ $rc -ne 0 ]]; then ERROR="$(smb_error "$SMB_OUTPUT")"; return 1; fi
}
smb_error() {
  case "$1" in
    *LOGON_FAILURE*|*WRONG_PASSWORD*|*ACCOUNT_*|*PASSWORD_EXPIRED*|*PASSWORD_MUST_CHANGE*|*NO_SUCH_USER*) echo login_failed ;;
    *"nvalid option"*|*"nknown option"*|*"nknown assignment"*|*"nknown parameter"*|*"rror setting option"*) echo client_outdated ;;
    *BAD_NETWORK_NAME*) echo share_not_found ;;
    *DISK_FULL*|*QUOTA*) echo target_full ;;
    *HOST_UNREACHABLE*|*NETWORK_UNREACHABLE*|*IO_TIMEOUT*|*CONNECTION_*|*NT_STATUS_NOT_FOUND*|*NT_STATUS_UNSUCCESSFUL*|*BAD_NETWORK_PATH*) echo unreachable ;;
    *NOT_SUPPORTED*|*INVALID_NETWORK_RESPONSE*|*REVISION_MISMATCH*|*PROTOCOL_*) echo encryption_unsupported ;;
    *ACCESS_DENIED*|*MEDIA_WRITE_PROTECTED*|*PRIVILEGE_NOT_HELD*) echo access_denied ;;
    *OBJECT_NAME_NOT_FOUND*|*OBJECT_PATH_NOT_FOUND*|*NOT_A_DIRECTORY*|*"not a directory"*) echo folder_not_found ;;
    *) echo copy_failed ;;
  esac
}
# Groesse aus einer smbclient-Zeile "  NAME   A   12345  Mon Dec 14 ...".
listed_size() { sed -nE "s/^ +${1//./\\.} +([A-Za-z]+ +)?([0-9]+) +[A-Z][a-z]{2} .*/\\2/p" <<<"$SMB_OUTPUT" | head -n 1; }

# Nicht zweimal gleichzeitig; ein zweiter Lauf wartet.
lock() { mkdir -p "$BACKUP_DIR"; exec 8>"$BACKUP_DIR/.target.lock"; flock -w "$1" 8; }

push_archive() { # archiv
  local archive="$1" name size remote names
  name="$(basename -- "$archive")"
  [[ "$name" =~ $ARCHIVE_RE && -f "$archive" && ! -L "$archive" ]] || { ERROR=copy_failed; return 1; }
  size="$(stat -c %s "$archive")"
  smb_run probe </dev/null || return 1
  # Schon vollstaendig vorhanden (erneuter Versuch): nicht ueberschreiben, WORM-Freigaben lehnen das ab.
  if ! smb_run size "$name" </dev/null || [[ "$(listed_size "$name")" != "$size" ]]; then
    ERROR=""
    smb_run put "$name" <"$archive" || return 1
    [[ "$(listed_size "$name")" == "$size" ]] || { ERROR=copy_incomplete; return 1; }
  fi
  ERROR=""
  (( T_KEEP > 0 )) || return 0
  # Aelteste eigene Kopien entfernen. Die Liste kommt vom Geraet: nur Namen im erwarteten Format zaehlen.
  if smb_run list </dev/null; then
    names="$(awk '{print $1}' <<<"$SMB_OUTPUT" | grep -E "$ARCHIVE_RE" | sort -r | tail -n +"$((T_KEEP + 1))" | head -n 50 || true)"
    while IFS= read -r remote; do
      [[ -n "$remote" && "$remote" != "$name" ]] || continue
      smb_run delete "$remote" </dev/null || { echo "HINWEIS: $remote liess sich auf der Freigabe nicht loeschen." >&2; break; }
    done <<<"$names"
  fi
  ERROR=""
}
# "sed -n 1p" statt "head -n 1": liest alles, sonst bricht sort bei vielen Sicherungen unter pipefail an SIGPIPE ab.
newest_archive() { find "$BACKUP_DIR" -maxdepth 1 -type f -name 'ticket-system-data-*.sql.gz.gpg' 2>/dev/null | sort -r | sed -n 1p; }

ensure_client() {
  command -v smbclient >/dev/null 2>&1 && return 0
  command -v apt-get >/dev/null 2>&1 || { ERROR=client_missing; return 1; }
  { DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=120 update -q \
    && DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=120 install -q -y --no-install-recommends smbclient; } </dev/null >&2 \
    || { ERROR=client_missing; return 1; }
}
# Ziel pruefen (Anmeldung, Ordner anlegen), erst dann speichern und die neueste Sicherung gleich kopieren.
apply_smb() { # nonce
  check_target || return 1
  ensure_client || return 1
  job_state "$1" 1 connect ""
  smb_run probe </dev/null || return 1
  save_target; publish_target
  record_offsite smb "" ""
  copy_newest "$1"
}
copy_newest() { # nonce
  local archive
  archive="$(newest_archive)"
  [[ -n "$archive" ]] || return 0
  job_state "$1" 1 copy ""
  if push_archive "$archive"; then record_offsite smb "$(now)" ""
  else record_offsite smb "$(field lastOffsiteAt "$STATE_DIR/backup.env")" "$ERROR"; return 1; fi
}
apply_simple() { # external | none
  rm -f -- "$TARGET_FILE"
  if [[ "$1" == external ]]; then mkdir -p "$(dirname "$TARGET_FILE")"; write_file "$TARGET_FILE" 0600 type=external; fi
  publish_target
  record_offsite "$1" "" ""
}

# Auftrag aus der Oberflaeche: key=value-Zeilen, von uid 10001 geschrieben, vom Host-Updater hierher verschoben.
run_request() { # datei nonce
  local file="$1" nonce="$2" type
  [[ "$nonce" =~ ^[0-9a-f]{32}$ && -f "$file" && ! -L "$file" ]] || exit 2
  ERROR=""
  if ! lock 1; then rm -f -- "$file"; job_state "$nonce" 0 failed busy; return 1; fi
  job_state "$nonce" 1 check ""
  type="$(field type "$file")"
  case "$type" in
    smb)
      T_HOST="$(field host "$file")"; T_SHARE="$(field share "$file")"; T_FOLDER="$(field folder "$file")"
      T_USER="$(field username "$file")"; T_PASSWORD="$(field password "$file")"; T_KEEP="$(field keep "$file")"
      if [[ -z "$T_PASSWORD" && "$T_HOST" == "$(field host "$TARGET_FILE")" && "$T_USER" == "$(field username "$TARGET_FILE")" ]]; then
        T_PASSWORD="$(field password "$TARGET_FILE")"
      fi
      rm -f -- "$file"
      apply_smb "$nonce" || true ;;
    external|none) rm -f -- "$file"; apply_simple "$type" ;;
    copy)
      rm -f -- "$file"
      if [[ "$(field type "$TARGET_FILE")" == smb ]]; then
        load_target
        if check_target && ensure_client; then copy_newest "$nonce" || true; fi
      else ERROR=target_missing; fi ;;
    *) rm -f -- "$file"; ERROR=invalid_request ;;
  esac
  if [[ -z "$ERROR" ]]; then job_state "$nonce" 0 done ""; else job_state "$nonce" 0 failed "$ERROR"; return 1; fi
}

[[ -f "$ENV_FILE" ]] || die "Nicht gefunden: $ENV_FILE -- zuerst install.sh ausführen."
ERROR=""
case "${1:-}" in
  type) field type "$TARGET_FILE" ;;
  # Ausgabe fuer backup.sh: leer bei Erfolg, sonst der Fehlercode.
  push)
    load_target
    if check_target && { lock 3600 || { ERROR=busy; false; }; } && push_archive "${2:-}"; then exit 0; fi
    printf '%s\n' "${ERROR:-copy_failed}"; exit 1 ;;
  request) run_request "${2:-}" "${3:-}" ;;
  smb)
    [[ "${2:-}" =~ ^//([^/]+)/([^/]+)(/(.*))?$ ]] || die "Verwendung: $0 smb //SERVER/FREIGABE[/ORDNER] --user=NAME [--keep=30]"
    T_HOST="${BASH_REMATCH[1]}"; T_SHARE="${BASH_REMATCH[2]}"; T_FOLDER="${BASH_REMATCH[4]%/}"; T_USER=""; T_KEEP=30
    for arg in "${@:3}"; do
      case "$arg" in --user=*) T_USER="${arg#--user=}" ;; --keep=*) T_KEEP="${arg#--keep=}" ;; *) die "Unbekannte Option: $arg" ;; esac
    done
    T_PASSWORD="${BACKUP_TARGET_PASSWORD:-}"
    if [[ -z "$T_PASSWORD" ]]; then
      [[ -t 0 ]] || die "Kein Passwort: BACKUP_TARGET_PASSWORD setzen oder interaktiv ausführen."
      read -rsp "Passwort für $T_USER: " T_PASSWORD; echo
    fi
    lock 60 || die "Es läuft gerade eine andere Kopie."
    apply_smb "" || die "Externe Kopie fehlgeschlagen: $ERROR"
    echo "==> Eingerichtet. Jede Sicherung wird ab jetzt auf //$T_HOST/$T_SHARE kopiert." ;;
  external|none) lock 60 || die "Es läuft gerade eine andere Kopie."; apply_simple "$1"; echo "==> Gespeichert: $1" ;;
  copy)
    [[ "$(field type "$TARGET_FILE")" == smb ]] || die "Keine Freigabe eingerichtet."
    load_target; check_target || die "Einstellungen ungültig: $ERROR"
    lock 60 || die "Es läuft gerade eine andere Kopie."
    copy_newest "" || die "Externe Kopie fehlgeschlagen: $ERROR"
    echo "==> Kopiert." ;;
  external-done)
    [[ "$(field type "$TARGET_FILE")" == external ]] || die "Es ist kein eigenes Backup-Programm eingetragen."
    record_offsite external "$(now)" "" ;;
  status) sed 's/^password=.*/password=(gespeichert)/' "$TARGET_FILE" 2>/dev/null || echo "Keine externe Kopie eingerichtet."; cat "$STATE_DIR/backup.env" 2>/dev/null || true ;;
  *) die "Verwendung: $0 smb //SERVER/FREIGABE[/ORDNER] --user=NAME [--keep=30] | external | external-done | none | copy | status" ;;
esac
