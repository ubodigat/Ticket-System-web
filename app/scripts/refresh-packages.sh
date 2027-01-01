#!/usr/bin/env bash
# The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
# Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
# The Original Code is Ticket-System-web.
# The Original Developer is the Initial Developer: U:Bodigat.
# The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
# Contributors: see CONTRIBUTORS.md and CHANGES.md.
#
# Holt Sicherheitsupdates der Systempakete (LibreOffice, ClamAV, OpenSSL, MariaDB ...) in die beiden Images, auch ohne
# neue Version des Ticketsystems (Security-Audit R-46). Laeuft taeglich (ticket-system-refresh.timer), als root:
#   bash app/scripts/refresh-packages.sh            nur, wenn es Updates gibt
#   bash app/scripts/refresh-packages.sh --force    beide Images in jedem Fall neu bauen
#
# Gibt es nichts Neues, passiert nichts: kein Neubau, kein Neustart. Sonst: neu bauen (das Ticketsystem laeuft dabei
# weiter), Datensicherung, betroffene Container neu starten, auf den Healthcheck warten. Scheitert etwas, laufen wieder
# die bisherigen Images. Am Code des Ticketsystems aendert sich nie etwas. Ausschalten: PACKAGE_REFRESH=false in
# app/config/.env. Das Ergebnis steht unter Systemeinstellungen > Info & Updates.
set -euo pipefail
umask 022

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ENV_FILE="$REPO_DIR/app/config/.env"
FORCE=false
case "${1:-}" in
  "") ;;
  --force) FORCE=true ;;
  *) echo "Verwendung: $0 [--force]" >&2; exit 2 ;;
esac
[[ -f "$ENV_FILE" ]] || { echo "Nicht gefunden: $ENV_FILE -- zuerst install.sh ausfuehren." >&2; exit 1; }
env_value() { grep -m1 "^$1=" "$ENV_FILE" | cut -d= -f2- || true; }
BRIDGE_DIR="$(env_value UPDATE_BRIDGE_HOST_DIR)"; BRIDGE_DIR="${BRIDGE_DIR:-/var/lib/ticket-system-update}"
STATE_FILE="$BRIDGE_DIR/state/packages.env"
MIN_FREE_MB="${MIN_FREE_MB:-4096}"
COMPOSE=(docker compose -f "$REPO_DIR/app/docker/docker-compose.yml" --env-file "$ENV_FILE")
[[ -w "$BRIDGE_DIR/state" ]] || { echo "Kein Schreibrecht auf $BRIDGE_DIR/state -- bitte als root ausfuehren." >&2; exit 1; }

info() { printf '==> %s\n' "$1"; }
now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
write_state() { # ok fehler [aktualisiert]
  local tmp updated="${3:-}"
  [[ -n "$updated" ]] || updated="$(grep -m1 '^updatedAt=' "$STATE_FILE" 2>/dev/null | cut -d= -f2- || true)"
  tmp="$(mktemp "$BRIDGE_DIR/state/.packages.XXXXXX")"
  printf 'checkedAt=%s\nok=%s\nerror=%s\nupdatedAt=%s\n' "$(now)" "$1" "$2" "$updated" > "$tmp"
  chmod 0644 "$tmp"
  mv -f "$tmp" "$STATE_FILE"
}
fail() { # code text
  write_state 0 "$1"
  echo "FEHLER: $2" >&2
  exit 1
}

# Nie gleichzeitig mit einem Online-Update (dieselbe Sperre wie der Host-Updater).
exec 9>"$BRIDGE_DIR/job.lock"
flock -w "${LOCK_WAIT:-7200}" 9 || fail busy "Es laeuft noch ein Update. Naechster Versuch morgen."

# Neu gebaut wird genau der Stand, der laeuft. Sonst kaeme hier ungeprueft neuer Code ohne Datenbankabgleich zum Einsatz.
container="$("${COMPOSE[@]}" ps --quiet app | head -n 1)"
[[ -n "$container" ]] || fail not_running "Das Ticketsystem laeuft nicht. Nichts geaendert."
commit="$(git -C "$REPO_DIR" -c safe.directory="$REPO_DIR" rev-parse HEAD)"
running="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$container" | sed -n 's/^APP_COMMIT=//p')"
[[ "$running" == "$commit" && -z "$(git -C "$REPO_DIR" -c safe.directory="$REPO_DIR" status --porcelain)" ]] \
  || fail code_changed "Der Code auf dem Server entspricht nicht der laufenden Version oder wurde geaendert (git status). Eigene Aenderungen zuruecknehmen, dann ausfuehren: bash $REPO_DIR/install/install.sh"

image_of() { if [[ "$1" == mariadb ]]; then echo ticket-system-mariadb:local; else docker inspect --format '{{.Config.Image}}' "$container"; fi; }
APP_IMAGE="$(image_of app)"; DB_IMAGE="$(image_of mariadb)"
image_name() { if [[ "$1" == app ]]; then echo "$APP_IMAGE"; else echo "$DB_IMAGE"; fi; }

# Dieselbe Rechnung wie beim Bauen (apt-get upgrade), aber nur simuliert. Eine nicht erreichbare Paketquelle ist ein
# Fehler und heisst nie "alles aktuell".
pending_updates() { # image
  docker run --rm --pull never --user 0:0 --entrypoint sh "$1" -ec \
    'apt-get -qq -o APT::Update::Error-Mode=any update >&2; apt-get -s upgrade > /tmp/upgrade; grep -c "^Inst " /tmp/upgrade || true'
}
services=()
for service in app mariadb; do
  count="$(pending_updates "$(image_name "$service")")" || fail check_failed "Die Paketquellen sind nicht erreichbar. Nichts geaendert."
  [[ "$count" =~ ^[0-9]+$ ]] || fail check_failed "Unerwartete Antwort der Paketverwaltung. Nichts geaendert."
  info "$service: $count Paketupdates verfuegbar"
  if [[ "$count" != 0 || "$FORCE" == true ]]; then services+=("$service"); fi
done
if [[ ${#services[@]} == 0 ]]; then write_state 1 ""; info "Alle Systempakete sind aktuell."; exit 0; fi

free="$(df -Pm "$(docker info --format '{{.DockerRootDir}}')" | awk 'NR==2 {print $4}')"
[[ "$free" -ge "$MIN_FREE_MB" ]] || fail disk_full "Zu wenig freier Speicher ($free MB, benoetigt $MIN_FREE_MB MB). Nichts geaendert."

# Bisherige Images behalten, bis die neuen nachweislich laufen.
previous() { echo "${1%%:*}:previous"; }
for service in "${services[@]}"; do docker tag "$(image_name "$service")" "$(previous "$(image_name "$service")")"; done
restore_images() { for service in "${services[@]}"; do docker tag "$(previous "$(image_name "$service")")" "$(image_name "$service")"; done; }
drop_previous() { for service in "${services[@]}"; do docker image rm "$(previous "$(image_name "$service")")" >/dev/null 2>&1 || true; done; }
abort() { restore_images; drop_previous; fail "$1" "$2"; }

build() {
  local service
  for service in "${services[@]}"; do
    info "$service: Image mit aktuellen Paketen bauen"
    if [[ "$service" == mariadb ]]; then "${COMPOSE[@]}" build --no-cache mariadb || return 1
    else "${COMPOSE[@]}" build --build-arg "PACKAGES_STAMP=$(now)" --build-arg "APP_COMMIT=$commit" --build-arg "APP_BUILT_AT=$(now)" app || return 1; fi
  done
}
# Startet nur neu, was sich geaendert hat. Die App haelt waehrend eines Neustarts der Datenbank an.
restart() {
  if [[ " ${services[*]} " == *" mariadb "* ]]; then
    "${COMPOSE[@]}" stop --timeout 30 app || return 1
    "${COMPOSE[@]}" up -d --no-deps --no-build --force-recreate --wait --wait-timeout 180 mariadb || return 1
  fi
  "${COMPOSE[@]}" up -d --no-deps --no-build --force-recreate --wait --wait-timeout 180 app
}

build || abort build_failed "Der Neubau ist gescheitert. Das Ticketsystem laeuft unveraendert weiter."
if [[ -f "$REPO_DIR/app/config/secrets/backup-recipient.asc" ]]; then
  info "Datensicherung"
  rc=0
  # 9>&-: Ein Hilfsprozess von gpg darf die Sperre nicht behalten. 3: lokal gesichert, nur die externe Kopie fehlt.
  bash "$REPO_DIR/app/scripts/backup.sh" 9>&- || rc=$?
  [[ "$rc" == 0 || "$rc" == 3 ]] || abort backup_failed "Die Datensicherung ist gescheitert. Das Ticketsystem laeuft unveraendert weiter."
fi
info "Neu starten: ${services[*]}"
if ! restart; then
  echo "Das Ticketsystem startet mit den neuen Paketen nicht. Zurueck auf die bisherigen Images." >&2
  restore_images
  restart || fail rollback_failed "Auch mit den bisherigen Images nicht betriebsbereit. Bitte ausfuehren: bash $REPO_DIR/install/install.sh"
  drop_previous
  fail restart_failed "Die neuen Pakete wurden zurueckgenommen. Das Ticketsystem laeuft wieder wie vorher."
fi
drop_previous
write_state 1 "" "$(now)"
info "Systempakete aktualisiert: ${services[*]}"
