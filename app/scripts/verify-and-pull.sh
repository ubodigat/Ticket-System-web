#!/usr/bin/env bash
# Manuelles Update, Schritt 1: neuen Stand pruefen und uebernehmen (danach "bash install/install.sh").
# Security-Audit R-14: "git pull" allein prueft nichts. Dieses Skript holt neue Commits, zeigt die
# Aenderungen, prueft ALLE Dateien des neuen Stands per SHA-256 gegen install-manifest.sha256 (gleiche
# Pruefung wie der Online-Updater) und die Signatur des Herausgebers. Dessen Schluessel ist der fuer
# Online-Updates hinterlegte (/etc/ticket-system-updater/keys), sonst der aus der INSTALLIERTEN Version
# (install/release-signing-key.asc) -- nie der aus dem neuen Stand. Nur wenn es beide nicht gibt, beruht die
# Uebernahme allein auf der Bestaetigung des angezeigten Commits. Uebernommen wird nur als Fast-Forward.
#
#   bash app/scripts/verify-and-pull.sh [--commit=<40 Hex-Zeichen>]   (ohne Terminal ist --commit Pflicht)
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
KEY_DIR="${TICKET_SYSTEM_UPDATE_KEYS:-/etc/ticket-system-updater/keys}"
BRANCH=main
confirm=""
for arg in "$@"; do
  case "$arg" in
    --commit=*) confirm="${arg#--commit=}" ;;
    *) echo "Unbekannte Option: $arg" >&2; exit 2 ;;
  esac
done
git_repo() { git -C "$REPO_DIR" -c safe.directory="$REPO_DIR" "$@"; }

[[ -d "$REPO_DIR/.git" ]] || { echo "Kein Git-Repository: $REPO_DIR" >&2; exit 1; }
[[ -z "$(git_repo status --porcelain)" ]] || { echo "Lokale Aenderungen vorhanden (git status) -- bitte zuerst bereinigen." >&2; exit 1; }

echo "==> Neuen Stand holen (noch keine Aenderung)"
git_repo fetch --quiet --tags origin "$BRANCH"
CURRENT_HEAD="$(git_repo rev-parse HEAD)"
work="$(mktemp -d)"; chmod 0700 "$work"
trap 'rm -rf "$work"' EXIT
conf="$work/updater.conf"
UPDATER="$REPO_DIR/app/scripts/updater/ticket-system-updater.sh"
# release_key_fingerprint und release_pq_key
# shellcheck source=updater/ticket-system-updater.sh
source "$UPDATER"
# Erst vollstaendig lesen, dann suchen: "gpg | grep -q" scheitert unter pipefail zufaellig (SIGPIPE, sobald grep
# beim ersten Treffer aufhoert) -- dann galten hinterlegte Schluessel als nicht vorhanden.
stored_keys="$(GNUPGHOME="$KEY_DIR" gpg --batch --list-keys --with-colons 2>/dev/null || true)"
if ! grep -q '^pub:' <<<"$stored_keys"; then
  KEY_DIR="$work/keys"; mkdir "$KEY_DIR"; chmod 0700 "$KEY_DIR"
  if git_repo cat-file -e "$CURRENT_HEAD:install/release-signing-key.asc" 2>/dev/null; then
    git_repo show "$CURRENT_HEAD:install/release-signing-key.asc" > "$work/release.asc"
    [[ -n "$(release_key_fingerprint "$work/release.asc")" ]] || { echo "Die Signaturschluessel der installierten Version sind unvollstaendig oder unlesbar." >&2; exit 1; }
    GNUPGHOME="$KEY_DIR" gpg --batch --quiet --import "$work/release.asc" >/dev/null 2>&1 || true
    release_pq_key "$work/release.asc" > "$KEY_DIR/release-signing-pq.pem"
  else
    echo "WARNUNG: Keine Signaturschluessel vorhanden. Geprueft wird nur, dass die Dateien unbeschaedigt sind, nicht von wem sie stammen." >&2
  fi
fi
printf 'REPO_DIR=%q\nBRIDGE_DIR=%q\nKEY_DIR=%q\nARM_FILE=%q\n' "$REPO_DIR" /nonexistent "$KEY_DIR" /nonexistent > "$conf"
NEW_HEAD="$(TICKET_SYSTEM_UPDATER_CONF="$conf" bash "$UPDATER" target)"
[[ "$(git_repo rev-parse "origin/$BRANCH")" == "$NEW_HEAD" ]] || echo "Hinweis: Auf GitHub gibt es neuere Commits ohne gueltige Signatur des Herausgebers. Sie werden uebergangen."
if [[ "$NEW_HEAD" == "$CURRENT_HEAD" ]]; then
  [[ -z "$confirm" || "$confirm" == "$NEW_HEAD" ]] || { echo "--commit passt NICHT zur neuen Version. Nichts uebernommen." >&2; exit 1; }
  echo "Bereits auf dem neuesten Stand."
  exit 0
fi
git_repo merge-base --is-ancestor "$CURRENT_HEAD" "$NEW_HEAD" || { echo "Kein Fast-Forward moeglich -- bitte manuell pruefen." >&2; exit 1; }

printf '\nInstalliert:   %s\nNeue Version:  %s\nCommit:        %s\n\nAenderungen:\n' \
  "$(git_repo log -1 --date=short --pretty='%h  %ad  %s' "$CURRENT_HEAD")" \
  "$(git_repo log -1 --date=short --pretty='%h  %ad  %s' "$NEW_HEAD")" "$NEW_HEAD"
git_repo log --no-merges --max-count=30 --date=short --pretty='  %ad %h %s' "$CURRENT_HEAD..$NEW_HEAD"
printf '\n==> Pruefsummen und Signatur\n'
TICKET_SYSTEM_UPDATER_CONF="$conf" bash "$UPDATER" verify "$NEW_HEAD" \
  || { echo "Pruefung fehlgeschlagen -- nichts uebernommen." >&2; exit 1; }
# Security-Audit R-47: wie der Online-Updater keinen Wechsel der MariaDB-Reihe ohne ausdrueckliche Freigabe.
ALLOW_DIR="${TICKET_SYSTEM_UPDATER_DIR:-/etc/ticket-system-updater}"
if ! db_series_allowed "$REPO_DIR" "$CURRENT_HEAD" "$NEW_HEAD" "$ALLOW_DIR"; then
  echo "Die neue Version wechselt MariaDB von ${DB_SERIES_FROM:-?} auf ${DB_SERIES_TO:-?}. Das ist nicht umkehrbar." >&2
  echo "Vorher sichern (bash $REPO_DIR/app/scripts/backup.sh), dann freigeben: install -d -m 0700 $ALLOW_DIR && touch $ALLOW_DIR/allow-dbseries-${DB_SERIES_TO:-X}" >&2
  echo "Nichts uebernommen." >&2
  exit 1
fi

if [[ -n "$confirm" ]]; then
  [[ "$confirm" == "$NEW_HEAD" ]] || { echo "--commit passt NICHT zum neuen Stand ($NEW_HEAD). Nichts uebernommen." >&2; exit 1; }
elif [[ -t 0 ]]; then
  printf '\nDiesen Stand uebernehmen? Zum Bestaetigen "ja" eingeben: '
  read -r answer
  [[ "$answer" == "ja" || "$answer" == "yes" ]] || { echo "Nicht bestaetigt -- nichts uebernommen." >&2; exit 1; }
else
  echo "Ohne Terminal bitte den angezeigten Commit bestaetigen: bash $REPO_DIR/app/scripts/verify-and-pull.sh --commit=$NEW_HEAD" >&2
  exit 1
fi

echo "==> Uebernehmen (Fast-Forward)"
git_repo merge --ff-only "$NEW_HEAD"
echo "Fertig. Jetzt \"bash $REPO_DIR/install/install.sh\" ausfuehren, um die Anwendung zu aktualisieren."
