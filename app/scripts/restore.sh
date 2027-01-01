#!/usr/bin/env bash
# The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
# Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
# The Original Code is Ticket-System-web.
# The Original Developer is the Initial Developer: U:Bodigat.
# The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
# Contributors: see CONTRIBUTORS.md and CHANGES.md.
#
# Wiederherstellung einer mit backup.sh erstellten Datensicherung. Gebraucht werden die
# Datensicherung und das Wiederherstellungs-Kit samt Passphrase (enthaelt den privaten
# Sicherungsschluessel und die KEK).
#
#   restore.sh --verify  <kit> <datensicherung>   Restore-Test: entschluesseln, Integritaet und Inhalt
#                                                  pruefen -- die Datenbank bleibt unveraendert.
#   restore.sh           <kit> <datensicherung>   Datenbank ersetzen (fragt nach "ja").
#   restore.sh --with-secrets <kit> <datensicherung>  zusaetzlich KEK, .env und TLS aus dem Kit
#                                                  zurueckspielen (neuer, leerer Server).
#   --allow-unsigned               davor angeben: Sicherung ohne gueltigen Nachweis der Herkunft trotzdem annehmen
#                                                  (nur fuer Dateien aus der Zeit vor der Signatur).
# Vor dem Entschluesseln wird die Signatur geprueft (ML-DSA-87, Schluessel aus dem Kit).
# Danach bringt "node dist/cli/schema.js" (macht der Installer) eine aeltere Sicherung auf das
# aktuelle Schema -- vorhandene Daten bleiben erhalten.
set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
COMPOSE_FILE="$APP_DIR/docker/docker-compose.yml"
ENV_FILE="$APP_DIR/config/.env"
SECRETS_DIR="$APP_DIR/config/secrets"
TLS_DIR="$APP_DIR/config/tls"
die() { echo "$*" >&2; exit 1; }
# shellcheck source=post-quantum.sh
source "$SCRIPT_DIR/post-quantum.sh"

MODE=restore ALLOW_UNSIGNED=false
while [[ "${1:-}" == --* ]]; do
  case "$1" in
    --verify) MODE=verify ;;
    --with-secrets) MODE=secrets ;;
    --allow-unsigned) ALLOW_UNSIGNED=true ;;
    *) die "Unbekannte Option: $1" ;;
  esac
  shift
done
KIT="${1:-}"; DATA="${2:-}"
[[ -f "$KIT" && -f "$DATA" ]] || die "Verwendung: $0 [--allow-unsigned] [--verify|--with-secrets] <wiederherstellungs-kit.tar.gz.gpg> <ticket-system-data-*.sql.gz.gpg>"
command -v gpg >/dev/null 2>&1 || die "gpg nicht gefunden -- 'apt-get install -y gnupg' und erneut versuchen."

WORK_PARENT="$APP_DIR/backups"
mkdir -p "$WORK_PARENT"; chmod 0700 "$WORK_PARENT"
WORK_DIR="$(mktemp -d "$WORK_PARENT/.restore.XXXXXX")"
trap 'close_gpg_home; rm -rf "$WORK_DIR"' EXIT
open_gpg_home || die "Kein temporäres Verzeichnis für gpg."

PASSPHRASE="${BACKUP_KIT_PASSPHRASE:-}"
if [[ -z "$PASSPHRASE" ]]; then read -rsp "Passphrase des Wiederherstellungs-Kits: " PASSPHRASE; echo; fi

echo "==> Öffne Wiederherstellungs-Kit..."
mkdir "$WORK_DIR/kit"
gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-fd 3 --decrypt "$KIT" 3<<<"$PASSPHRASE" | tar -C "$WORK_DIR/kit" -xzf - \
  || die "Kit konnte nicht entschlüsselt werden (falsche Passphrase oder beschädigt)."
unset PASSPHRASE
[[ -f "$WORK_DIR/kit/backup-private.asc" ]] || die "Das Kit enthält keinen privaten Sicherungsschlüssel -- das Kit aus 'backup.sh --init-keys' verwenden."
[[ -f "$WORK_DIR/kit/secrets/app.kek" ]] || die "Das Kit enthält keine KEK."
gpg --batch --quiet --import "$WORK_DIR/kit/backup-private.asc"

# Geprueft und eingespielt wird dieselbe private Kopie: Auf einem NAS koennte die Datei sonst nach der Pruefung wechseln.
echo "==> Prüfe Herkunft der Datensicherung..."
cp -- "$DATA" "$WORK_DIR/data"; chmod 600 "$WORK_DIR/data"
checksum="$(sha256sum < "$WORK_DIR/data")"
pq_detach_signature "$WORK_DIR/data"
if [[ -n "$PQ_SIGNATURE" && -f "$WORK_DIR/kit/backup-signing-pq.pem" ]]; then
  pq_openssl 'openssl version' </dev/null >/dev/null 2>&1 \
    || die "Die Signatur lässt sich hier nicht prüfen. Nötig ist OpenSSL 3.5 oder Docker mit dem Image des Ticketsystems (zuerst den Installer ausführen)."
  # Eine falsche Signatur ist nie ein Altfall: --allow-unsigned gilt hier nicht.
  pq_verify_backup "$WORK_DIR/kit/backup-signing-pq.pem" "$WORK_DIR/data" \
    || die "Die Signatur ist ungültig: Die Datei wurde verändert, oder sie stammt nicht von dem Server, zu dem dieses Kit gehört. Nichts wurde geändert."
  echo "    Signatur gültig. Erstellt am ${PQ_SIGNED_AT:6:2}.${PQ_SIGNED_AT:4:2}.${PQ_SIGNED_AT:0:4} um ${PQ_SIGNED_AT:9:2}:${PQ_SIGNED_AT:11:2} Uhr -- bitte prüfen, ob das die erwartete Sicherung ist."
elif [[ "$ALLOW_UNSIGNED" == true ]]; then
  echo "WARNUNG: Die Herkunft dieser Sicherung ist nicht nachgewiesen." >&2
elif [[ -n "$PQ_SIGNATURE" ]]; then
  die "Dieses Kit enthält keinen Schlüssel zum Prüfen der Signatur -- das Kit verwenden, das zu dieser Sicherung gehört."
else
  die "Die Sicherung ist nicht signiert. Ist sie älter als die Signaturfunktion und stammt sicher von dir, dieselbe Zeile mit --allow-unsigned als erster Option ausführen."
fi
if [[ -r "$APP_DIR/config/backup-checksums.log" ]]; then
  if grep -q "^${checksum%% *}  " "$APP_DIR/config/backup-checksums.log"; then echo "    Prüfsumme steht im Verzeichnis dieses Servers."
  else echo "    Hinweis: Die Prüfsumme steht nicht im Verzeichnis dieses Servers (andere Installation oder länger her)."; fi
fi

# Aussen OpenPGP, innen AES-256 mit dem Schluessel aus ML-KEM-1024 (post-quantum.sh). Aeltere Sicherungen haben nur
# die aeussere Schicht und bleiben lesbar.
outer_layer() { gpg --batch --quiet --decrypt "$WORK_DIR/data"; }
HEADER="$(outer_layer 2>/dev/null | head -c 2300 | head -n 1 | tr -d '\000' || true)"
if [[ "$HEADER" =~ ^$PQ_MAGIC\ ([A-Za-z0-9+/=]+)$ ]]; then
  [[ -f "$WORK_DIR/kit/backup-private-pq.pem" ]] || die "Das Kit enthält keinen quantensicheren Schlüssel -- das Kit verwenden, das zusammen mit den Schlüsseln dieser Sicherung erzeugt wurde."
  pq_decapsulate "$WORK_DIR/kit/backup-private-pq.pem" "${BASH_REMATCH[1]}" \
    || die "Quantensichere Entschlüsselung nicht möglich. Nötig ist OpenSSL 3.5 oder Docker mit dem Image des Ticketsystems (zuerst den Installer ausführen)."
  decrypt_data() {
    outer_layer | { IFS= read -r _; gpg --batch --quiet --pinentry-mode loopback --no-symkey-cache --passphrase-fd 3 --decrypt 3<<<"$PQ_SECRET"; } | gunzip -c
  }
else
  echo "HINWEIS: Sicherung ohne quantensichere Schicht (älter oder mit einem eigenen Schlüssel erstellt)."
  decrypt_data() { outer_layer | gunzip -c; }
fi

echo "==> Prüfe Datensicherung (Signatur der Verschlüsselung, Kompression, Inhalt)..."
# Immer bis zum Ende lesen: Erst dann hat gpg die ganze Datei geprüft, und ein Abbruch beim ersten Treffer gälte
# wegen pipefail als Fehler.
CREATED="$(decrypt_data | grep '^CREATE TABLE ')" || die "Die Datensicherung ist unvollständig oder beschädigt."
TABLES="$(wc -l <<<"$CREATED" | tr -d ' ')"
[[ "$TABLES" -gt 10 ]] || die "Die Datensicherung ist unvollständig oder beschädigt ($TABLES Tabellen gefunden)."
[[ $'\n'"$CREATED" == *$'\n''CREATE TABLE `users`'* ]] || die "Die Datensicherung enthält keine Benutzertabelle."
echo "    $TABLES Tabellen, lesbar und vollständig."
if [[ "$MODE" == verify ]]; then
  echo "==> Restore-Test erfolgreich. Es wurde nichts verändert."
  exit 0
fi

[[ -f "$ENV_FILE" ]] || die "Nicht gefunden: $ENV_FILE -- zuerst install.sh ausführen (bei einem neuen Server mit --with-secrets wiederherstellen)."
echo "WARNUNG: Dies ersetzt die aktuelle Datenbank dieser Installation vollständig."
read -rp "Fortfahren? Tippe GENAU 'ja': " CONFIRM
[[ "$CONFIRM" == "ja" ]] || die "Abgebrochen."

if [[ "$MODE" == secrets ]]; then
  echo "==> Stelle KEK, .env und TLS-Material aus dem Kit wieder her..."
  mkdir -p "$SECRETS_DIR" "$TLS_DIR"
  install -m 0600 "$WORK_DIR/kit/secrets/app.kek" "$SECRETS_DIR/app.kek"
  install -m 0600 "$WORK_DIR/kit/env" "$ENV_FILE"
  [[ -f "$WORK_DIR/kit/backup-recipient.asc" ]] && install -m 0644 "$WORK_DIR/kit/backup-recipient.asc" "$SECRETS_DIR/backup-recipient.asc"
  if [[ -f "$WORK_DIR/kit/backup-recipient-pq.pem" ]]; then install -m 0644 "$WORK_DIR/kit/backup-recipient-pq.pem" "$SECRETS_DIR/backup-recipient-pq.pem"; else rm -f "$SECRETS_DIR/backup-recipient-pq.pem"; fi
  if [[ -f "$WORK_DIR/kit/backup-signing-pq.key" ]]; then
    install -m 0600 "$WORK_DIR/kit/backup-signing-pq.key" "$SECRETS_DIR/backup-signing-pq.key"
    install -m 0644 "$WORK_DIR/kit/backup-signing-pq.pem" "$SECRETS_DIR/backup-signing-pq.pem"
  else rm -f "$SECRETS_DIR/backup-signing-pq.key" "$SECRETS_DIR/backup-signing-pq.pem"; fi
  [[ -d "$WORK_DIR/kit/tls-mariadb" ]] && { rm -rf "$TLS_DIR/mariadb"; cp -r "$WORK_DIR/kit/tls-mariadb" "$TLS_DIR/mariadb"; }
fi
env_value() { grep -m1 "^$1=" "$ENV_FILE" | cut -d= -f2- || true; }

echo "==> Stoppe Anwendung (Datenbank bleibt für den Import erreichbar)..."
docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" stop app

echo "==> Spiele Datensicherung ein..."
# Zugangsdaten nie als Kommandozeilenargument: erster Aufruf legt eine nur im Container lesbare
# Optionsdatei an (stdin), der zweite streamt den entschluesselten Dump hinein.
CNF_PATH="$(printf '[client]\nuser=%s\npassword=%s\n' "$(env_value DB_USER)" "$(env_value DB_PASSWORD)" \
  | docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" exec -T mariadb sh -c 'umask 077; cnf="$(mktemp)"; cat > "$cnf"; printf "%s" "$cnf"')"
decrypt_data | docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" exec -T mariadb sh -c '
  cnf="$1"; db="$2"; trap "rm -f \"$cnf\"" EXIT
  mariadb --defaults-extra-file="$cnf" "$db"
' _ "$CNF_PATH" "$(env_value DB_NAME)"

echo "==> Datenbank wiederhergestellt. Jetzt 'bash install/install.sh' ausführen: bringt das Schema auf den"
echo "    aktuellen Stand (ohne Datenverlust) und startet die Anwendung."
