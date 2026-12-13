#!/usr/bin/env bash
# Manuelles Update, Schritt 1: neuen Stand pruefen und uebernehmen (danach "bash install/install.sh").
# Security-Audit R-14: "git pull" allein prueft nichts. Dieses Skript holt neue Commits, zeigt die
# Aenderungen, prueft ALLE Dateien des neuen Stands per SHA-256 gegen install-manifest.sha256 (gleiche
# Pruefung wie der Online-Updater) und -- falls fuer Online-Updates ein GPG-Schluessel hinterlegt ist
# (/etc/ticket-system-updater/keys) -- zusaetzlich die Signatur. Uebernommen wird erst nach Bestaetigung
# des angezeigten Commits und nur als Fast-Forward.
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
NEW_HEAD="$(git_repo rev-parse "origin/$BRANCH")"
CURRENT_HEAD="$(git_repo rev-parse HEAD)"
if [[ "$NEW_HEAD" == "$CURRENT_HEAD" ]]; then
  echo "Bereits auf dem neuesten Stand."
  exit 0
fi
git_repo merge-base --is-ancestor "$CURRENT_HEAD" "$NEW_HEAD" || { echo "Kein Fast-Forward moeglich -- bitte manuell pruefen." >&2; exit 1; }

printf '\nInstalliert:   %s\nNeue Version:  %s\nCommit:        %s\n\nAenderungen:\n' \
  "$(git_repo log -1 --date=short --pretty='%h  %ad  %s' "$CURRENT_HEAD")" \
  "$(git_repo log -1 --date=short --pretty='%h  %ad  %s' "$NEW_HEAD")" "$NEW_HEAD"
git_repo log --no-merges --max-count=30 --date=short --pretty='  %ad %h %s' "$CURRENT_HEAD..$NEW_HEAD"
printf '\n==> Pruefsummen'
[[ -d "$KEY_DIR" ]] && printf ' und Signatur'
printf '\n'
conf="$(mktemp)"
trap 'rm -f "$conf"' EXIT
printf 'REPO_DIR=%q\nBRIDGE_DIR=%q\nKEY_DIR=%q\nARM_FILE=%q\n' "$REPO_DIR" /nonexistent "$KEY_DIR" /nonexistent > "$conf"
TICKET_SYSTEM_UPDATER_CONF="$conf" bash "$REPO_DIR/app/scripts/updater/ticket-system-updater.sh" verify "$NEW_HEAD" \
  || { echo "Pruefung fehlgeschlagen -- nichts uebernommen." >&2; exit 1; }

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
