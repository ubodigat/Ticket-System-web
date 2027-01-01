#!/usr/bin/env bash
# The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
# Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
# The Original Code is Ticket-System-web.
# The Original Developer is the Initial Developer: U:Bodigat.
# The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
# Contributors: see CONTRIBUTORS.md and CHANGES.md.
#
# Server-Sicherung in zwei getrennten Teilen (Review 11/2026, Punkt 4):
#
#   backup.sh                  Datensicherung: MariaDB-Dump, direkt gestreamt (kein Klartext auf der
#                              Platte), komprimiert und ASYMMETRISCH mit den oeffentlichen
#                              Sicherungsschluesseln verschluesselt: klassisch (OpenPGP) UND quantensicher
#                              (ML-KEM-1024, post-quantum.sh). Die privaten Schluessel liegen NICHT
#                              auf dem Server -- ein Angreifer mit Serverzugriff kann alte Sicherungen
#                              nicht lesen. Danach quantensicher signiert (ML-DSA-87): Eine ausgetauschte
#                              Datei faellt beim Wiederherstellen auf. Laeuft automatisch vor jedem Update
#                              und taeglich (Timer).
#   backup.sh --init-keys      Einmalig: erzeugt das Sicherungs-Schluesselpaar und das
#                              Wiederherstellungs-Kit. Nur die oeffentlichen Schluessel bleiben hier.
#   backup.sh --renew-keys     Neue Schluessel und neues Kit, zum Beispiel wenn der quantensichere noch fehlt.
#                              Das bisherige Kit bleibt fuer die bisherigen Sicherungen noetig.
#   backup.sh --signing-key    Nur den Signaturschluessel ergaenzen, wenn du eigene Sicherungsschluessel benutzt
#                              (install.sh --backup-public-key).
#   backup.sh --recovery-kit   Wiederherstellungs-Kit neu erzeugen (nach einer KEK-Rotation): KEK,
#                              .env-Geheimnisse und TLS-Material, symmetrisch mit einer Passphrase.
#
# Datensicherungen enthalten weder KEK noch .env. Fuer eine Wiederherstellung braucht man die
# Datensicherung UND das Wiederherstellungs-Kit samt Passphrase (restore.sh).
#
# Externe Kopie (dringend empfohlen, sonst warnt die Oberflaeche): NAS/Windows-Freigabe oder eigenes
# Backup-Programm, einzurichten unter Systemeinstellungen > Datensicherung oder mit backup-target.sh. Sonst:
#   BACKUP_RESTIC_REPOSITORY + BACKUP_RESTIC_PASSWORD_FILE   restic, z.B. rest-server --append-only
#   BACKUP_S3_URI (s3://bucket/pfad)                          aws CLI; Bucket mit Object Lock
# Beides in app/config/.env eintragen.
#
# Rueckgabewert 3: lokal gesichert, aber die externe Kopie ist fehlgeschlagen. Updates laufen dann weiter.
set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
COMPOSE_FILE="$APP_DIR/docker/docker-compose.yml"
ENV_FILE="$APP_DIR/config/.env"
SECRETS_DIR="$APP_DIR/config/secrets"
TLS_DIR="$APP_DIR/config/tls/mariadb"
RECIPIENT_KEY="$SECRETS_DIR/backup-recipient.asc"
RECIPIENT_PQ_KEY="$SECRETS_DIR/backup-recipient-pq.pem"
SIGNING_KEY="$SECRETS_DIR/backup-signing-pq.key"
SIGNING_PUBLIC_KEY="$SECRETS_DIR/backup-signing-pq.pem"
# Pruefsummen aller Sicherungen, nur fuer root: zweiter, vom Ablageort unabhaengiger Vergleich.
CHECKSUM_LOG="$APP_DIR/config/backup-checksums.log"
BACKUP_DIR="${BACKUP_DIR:-$APP_DIR/backups}"
STATE_DIR="${UPDATE_BRIDGE_HOST_DIR:-/var/lib/ticket-system-update}/state"

die() { echo "$*" >&2; exit 1; }
# shellcheck source=post-quantum.sh
source "$SCRIPT_DIR/post-quantum.sh"
[[ -f "$ENV_FILE" ]] || die "Nicht gefunden: $ENV_FILE -- zuerst install.sh ausführen."
command -v gpg >/dev/null 2>&1 || die "gpg nicht gefunden -- 'apt-get install -y gnupg' und erneut versuchen."
env_value() { grep -m1 "^$1=" "$ENV_FILE" | cut -d= -f2- || true; }
# Aufbewahrung lokal (Loeschkonzept, docs/OPERATIONS.md): die neuesten N Datensicherungen.
KEEP_LOCAL="${BACKUP_KEEP_LOCAL:-$(env_value BACKUP_KEEP_LOCAL)}"
KEEP_LOCAL="${KEEP_LOCAL:-14}"
[[ "$KEEP_LOCAL" =~ ^[1-9][0-9]{0,3}$ ]] || die "BACKUP_KEEP_LOCAL muss eine Zahl von 1 bis 9999 sein."

# Privates Arbeitsverzeichnis neben den Sicherungen statt im gemeinsam genutzten /tmp.
mkdir -p "$BACKUP_DIR"
chmod 0700 "$BACKUP_DIR"
WORK_DIR="$(mktemp -d "$BACKUP_DIR/.work.XXXXXX")"
PARTIAL=""
trap 'close_gpg_home; rm -rf "$WORK_DIR"; [[ -z "$PARTIAL" ]] || rm -f "$PARTIAL"' EXIT
open_gpg_home || die "Kein temporäres Verzeichnis für gpg."

write_state() {
  [[ -d "$STATE_DIR" ]] || return 0
  local tmp
  tmp="$(mktemp "$STATE_DIR/.backup.XXXXXX")"
  local pair
  for pair in "$@"; do printf '%s\n' "$pair" >>"$tmp"; done
  chmod 0644 "$tmp"
  mv -f "$tmp" "$STATE_DIR/backup.env"
}
previous_state() { grep -m1 "^$1=" "$STATE_DIR/backup.env" 2>/dev/null | cut -d= -f2- || true; }

read_passphrase() {
  local value="${BACKUP_KIT_PASSPHRASE:-}"
  if [[ -z "$value" ]]; then
    [[ -t 0 ]] || die "Keine Passphrase: BACKUP_KIT_PASSPHRASE setzen oder interaktiv ausführen."
    read -rsp "Passphrase für das Wiederherstellungs-Kit (mind. 16 Zeichen): " value; echo
  fi
  [[ ${#value} -ge 16 ]] || die "Die Passphrase muss mindestens 16 Zeichen lang sein."
  printf '%s' "$value"
}

# Wiederherstellungs-Kit: KEK, .env, TLS-Material und (bei neuen Schluesseln) die privaten
# Sicherungsschluessel. Symmetrisch, authentifiziert (gpg MDC), Passphrase nur ueber einen Deskriptor.
write_recovery_kit() {
  local passphrase="$1" new_keys="${2:-}" kit
  kit="$APP_DIR/recovery-kit-$(date +%Y%m%d-%H%M%S).tar.gz.gpg"
  mkdir -p "$WORK_DIR/kit/secrets"
  cp "$SECRETS_DIR/app.kek" "$WORK_DIR/kit/secrets/app.kek"
  cp "$ENV_FILE" "$WORK_DIR/kit/env"
  [[ -d "$TLS_DIR" ]] && cp -r "$TLS_DIR" "$WORK_DIR/kit/tls-mariadb"
  [[ -d "$SECRETS_DIR/mariadb-encryption" ]] && cp -r "$SECRETS_DIR/mariadb-encryption" "$WORK_DIR/kit/mariadb-encryption"
  [[ -f "$RECIPIENT_KEY" ]] && cp "$RECIPIENT_KEY" "$WORK_DIR/kit/backup-recipient.asc"
  [[ -f "$RECIPIENT_PQ_KEY" ]] && cp "$RECIPIENT_PQ_KEY" "$WORK_DIR/kit/backup-recipient-pq.pem"
  [[ -f "$SIGNING_PUBLIC_KEY" ]] && cp "$SIGNING_PUBLIC_KEY" "$WORK_DIR/kit/backup-signing-pq.pem"
  [[ -f "$SIGNING_KEY" ]] && cp "$SIGNING_KEY" "$WORK_DIR/kit/backup-signing-pq.key"
  [[ -n "$new_keys" ]] && cp "$new_keys"/* "$WORK_DIR/kit/"
  tar -C "$WORK_DIR/kit" -czf - . | gpg --batch --yes --pinentry-mode loopback --passphrase-fd 3 \
    --symmetric --cipher-algo AES256 --s2k-mode 3 --s2k-count 65011712 --output "$kit" 3<<<"$passphrase"
  rm -rf "$WORK_DIR/kit"
  chmod 600 "$kit"
  echo "$kit"
}

install_signing_key() { # verzeichnis
  install -m 0600 "$1/backup-signing-pq.key" "$SIGNING_KEY.new"
  install -m 0644 "$1/backup-signing-pq.pem" "$SIGNING_PUBLIC_KEY.new"
  mv -f "$SIGNING_KEY.new" "$SIGNING_KEY"; mv -f "$SIGNING_PUBLIC_KEY.new" "$SIGNING_PUBLIC_KEY"
}

init_keys() {
  local passphrase new="$WORK_DIR/keys"
  passphrase="$(read_passphrase)"
  mkdir -m 0700 "$new"
  pq_generate "$new/backup-private-pq.pem" "$new/backup-recipient-pq.pem" \
    || die "Der quantensichere Schlüssel konnte nicht erzeugt werden (nötig: OpenSSL 3.5 oder das gebaute Image des Ticketsystems)."
  pq_generate_signing "$new/backup-signing-pq.key" "$new/backup-signing-pq.pem" \
    || die "Der Signaturschlüssel konnte nicht erzeugt werden (nötig: OpenSSL 3.5 oder das gebaute Image des Ticketsystems)."
  gpg --batch --pinentry-mode loopback --passphrase '' --quick-generate-key \
    "Ticket-System Datensicherung <backup@ticket-system.invalid>" rsa4096 encr never >/dev/null 2>&1 \
    || die "Der klassische Sicherungsschlüssel (RSA-4096) konnte nicht erzeugt werden."
  gpg --batch --armor --export > "$new/backup-recipient.asc"
  gpg --batch --armor --pinentry-mode loopback --passphrase '' --export-secret-keys > "$new/backup-private.asc"
  # Erst das Kit, dann die neuen Schluessel benutzen: Scheitert etwas, gelten die bisherigen weiter.
  local kit
  kit="$(write_recovery_kit "$passphrase" "$new")"
  mkdir -p "$SECRETS_DIR"
  install -m 0644 "$new/backup-recipient-pq.pem" "$RECIPIENT_PQ_KEY.new"
  install -m 0644 "$new/backup-recipient.asc" "$RECIPIENT_KEY.new"
  install_signing_key "$new"
  mv -f "$RECIPIENT_PQ_KEY.new" "$RECIPIENT_PQ_KEY"; mv -f "$RECIPIENT_KEY.new" "$RECIPIENT_KEY"
  rm -rf "$new"
  echo "==> Wiederherstellungs-Kit: $kit"
  echo "    Enthält die einzigen privaten Sicherungsschlüssel. JETZT vom Server herunterladen,"
  echo "    getrennt von der Passphrase aufbewahren und danach hier löschen."
}

log_checksum() { # datei
  local digest
  digest="$(sha256sum < "$1")"
  { tail -n 999 "$CHECKSUM_LOG" 2>/dev/null || true; printf '%s  %s  %s\n' "${digest%% *}" "$(basename "$1")" "$(date -u +%Y-%m-%dT%H:%M:%SZ)"; } > "$CHECKSUM_LOG.new"
  chmod 600 "$CHECKSUM_LOG.new"
  mv -f "$CHECKSUM_LOG.new" "$CHECKSUM_LOG"
}

data_backup() {
  [[ -f "$RECIPIENT_KEY" ]] || die "Kein Sicherungsschlüssel vorhanden -- einmalig 'bash app/scripts/backup.sh --init-keys' ausführen."
  local stamp archive tmp db_name db_user db_password post_quantum=0 signed=0
  stamp="$(date +%Y%m%d-%H%M%S)"
  archive="$BACKUP_DIR/ticket-system-data-$stamp.sql.gz.gpg"
  tmp="$archive.partial"
  PARTIAL="$tmp"
  gpg --batch --quiet --import "$RECIPIENT_KEY"
  local fingerprint
  # awk liest alles (kein "exit"): sonst kann gpg unter pipefail an SIGPIPE scheitern.
  fingerprint="$(gpg --batch --with-colons --list-keys | awk -F: '$1 == "fpr" && f == "" { f = $10 } END { print f }')"
  db_name="$(env_value DB_NAME)"; db_user="$(env_value DB_USER)"; db_password="$(env_value DB_PASSWORD)"
  echo "==> Datensicherung (konsistenter Dump, direkt verschlüsselt)..."
  if [[ -f "$RECIPIENT_PQ_KEY" ]]; then
    pq_encapsulate "$RECIPIENT_PQ_KEY" || die "Quantensichere Verschlüsselung nicht möglich -- keine Sicherung angelegt. Läuft Docker, und ist das Image des Ticketsystems gebaut?"
    post_quantum=1
  else
    echo "WARNUNG: Es fehlt der quantensichere Sicherungsschlüssel. Einmalig 'bash app/scripts/backup.sh --renew-keys' ausführen." >&2
  fi
  # Zugangsdaten als Optionsdatei ueber stdin in den Container -- nie als Kommandozeilenargument.
  dump() {
    docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" exec -T mariadb sh -c '
      set -e; umask 077; cnf="$(mktemp)"; trap "rm -f \"$cnf\"" EXIT
      cat > "$cnf"
      exec mariadb-dump --defaults-extra-file="$cnf" --single-transaction --routines --triggers --hex-blob "$1"
    ' _ "$db_name" < <(printf '[client]\nuser=%s\npassword=%s\n' "$db_user" "$db_password") | gzip -9
  }
  # Innere Schicht: AES-256 mit dem Schluessel aus ML-KEM-1024, davor eine Zeile mit dem zugehoerigen Ciphertext.
  inner() {
    if [[ "$post_quantum" == 0 ]]; then dump; return; fi
    printf '%s %s\n' "$PQ_MAGIC" "$PQ_CIPHERTEXT"
    dump | gpg --batch --yes --pinentry-mode loopback --no-symkey-cache --passphrase-fd 3 \
      --symmetric --cipher-algo AES256 --compress-algo none --s2k-mode 3 --s2k-count 65011712 --output - 3<<<"$PQ_SECRET"
  }
  inner | gpg --batch --yes --trust-model always --cipher-algo AES256 --compress-algo none \
    --encrypt --recipient "$fingerprint" --output "$tmp"
  unset PQ_SECRET
  chmod 600 "$tmp"
  if [[ -f "$SIGNING_KEY" ]]; then
    pq_sign_backup "$SIGNING_KEY" "$tmp" "$stamp" || die "Die Sicherung konnte nicht signiert werden -- keine Sicherung angelegt."
    signed=1
  else
    echo "WARNUNG: Es fehlt der Signaturschlüssel; ein Austausch dieser Sicherung fiele nicht auf. Einmalig 'bash app/scripts/backup.sh --renew-keys' ausführen." >&2
  fi
  mv -f "$tmp" "$archive"
  PARTIAL=""
  log_checksum "$archive"
  echo "==> Gesichert: $archive"

  # Alte lokale Datensicherungen entfernen (die neuesten KEEP_LOCAL bleiben).
  ls -1t "$BACKUP_DIR"/ticket-system-data-*.sql.gz.gpg 2>/dev/null | tail -n +"$((KEEP_LOCAL + 1))" | xargs -r rm -f --

  local offsite="none" offsite_at error=""
  offsite_at="$(previous_state lastOffsiteAt)"
  local restic_repo s3_uri target
  target="$(bash "$SCRIPT_DIR/backup-target.sh" type)"
  restic_repo="$(env_value BACKUP_RESTIC_REPOSITORY)"; s3_uri="$(env_value BACKUP_S3_URI)"
  if [[ "$target" == smb ]]; then
    offsite="smb"
    if error="$(bash "$SCRIPT_DIR/backup-target.sh" push "$archive")"; then error=""; offsite_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    else error="${error:-copy_failed}"; fi
  elif [[ "$target" == external ]]; then
    offsite="external"
  elif [[ -n "$restic_repo" ]]; then
    offsite="restic"
    if RESTIC_REPOSITORY="$restic_repo" RESTIC_PASSWORD_FILE="$(env_value BACKUP_RESTIC_PASSWORD_FILE)" \
      restic backup --quiet --tag ticket-system "$archive"; then offsite_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    else error="offsite_failed"; fi
  elif [[ -n "$s3_uri" ]]; then
    offsite="s3"
    if aws s3 cp --only-show-errors "$archive" "${s3_uri%/}/$(basename "$archive")"; then offsite_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    else error="offsite_failed"; fi
  fi
  write_state "lastBackupAt=$(date -u +%Y-%m-%dT%H:%M:%SZ)" "lastBackupFile=$(basename "$archive")" \
    "offsite=$offsite" "lastOffsiteAt=$offsite_at" "error=$error" "postQuantum=$post_quantum" "signed=$signed"
  if [[ "$offsite" == none ]]; then
    echo "HINWEIS: Keine externe Kopie eingerichtet (Systemeinstellungen > Datensicherung oder app/scripts/backup-target.sh)."
    echo "         Eine Sicherung nur auf diesem Server schützt nicht vor Ausfall oder Kompromittierung."
  elif [[ -n "$error" ]]; then
    echo "WARNUNG: Externe Kopie fehlgeschlagen ($error) -- die lokale Sicherung ist vorhanden." >&2
    return 3
  fi
}

case "${1:-}" in
  "") data_backup ;;
  --init-keys)
    [[ ! -f "$RECIPIENT_KEY" ]] || die "Sicherungsschlüssel existiert bereits ($RECIPIENT_KEY). Neue Schlüssel: $0 --renew-keys"
    init_keys ;;
  --renew-keys)
    init_keys
    echo "    Das bisherige Kit weiter aufbewahren: Nur damit lassen sich ältere Sicherungen lesen." ;;
  --signing-key)
    [[ ! -f "$SIGNING_KEY" ]] || die "Signaturschlüssel existiert bereits ($SIGNING_KEY)."
    mkdir -m 0700 "$WORK_DIR/keys"
    pq_generate_signing "$WORK_DIR/keys/backup-signing-pq.key" "$WORK_DIR/keys/backup-signing-pq.pem" \
      || die "Der Signaturschlüssel konnte nicht erzeugt werden (nötig: OpenSSL 3.5 oder das gebaute Image des Ticketsystems)."
    install_signing_key "$WORK_DIR/keys"
    echo "==> Öffentlicher Signaturschlüssel: $SIGNING_PUBLIC_KEY"
    echo "    Eine Kopie zusammen mit deinen eigenen Sicherungsschlüsseln aufbewahren: Damit prüfst du später die Herkunft." ;;
  --recovery-kit)
    kit="$(write_recovery_kit "$(read_passphrase)")"
    echo "==> Wiederherstellungs-Kit: $kit (vom Server herunterladen und hier löschen)" ;;
  *) die "Verwendung: $0 [--init-keys | --renew-keys | --signing-key | --recovery-kit]" ;;
esac
