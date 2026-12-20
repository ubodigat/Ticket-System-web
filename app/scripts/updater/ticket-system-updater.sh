#!/usr/bin/env bash
# Host-Updater: laeuft ausschliesslich auf dem Host (systemd), kein Container hat Zugriff auf den
# Docker-Socket.
#
# Die App spricht den Updater nur ueber ein Austauschverzeichnis an:
#   $BRIDGE/requests  (gehoert dem App-Benutzer, uid 10001): je Anfrage eine Datei mit einer Zeile
#                     "<aktion> <nonce> <commit|->", aktion = status | run | repair | rollback | allow | restrict
#                     oder "backup-target <nonce> -" und danach key=value-Zeilen fuer die externe Kopie der
#                     Datensicherungen (prueft app/scripts/backup-target.sh vollstaendig)
#   $BRIDGE/state     (gehoert root, fuer die App nur lesbar): status.env, accepted.env, job.env, job.log,
#                     changes.log, backup.env
#   $BRIDGE/work      (nur root): Anfragen werden vor dem Lesen hierher verschoben (kein Symlink-/TOCTOU-Trick)
# Die Anfragen koennen nichts Beliebiges ausloesen. Was sie duerfen, steht in $POLICY_FILE (nur root):
#   always    Updates sind dauerhaft erlaubt; eingespielt wird immer nur ein Commit von origin/<branch>, den
#             die hinterlegten Schluessel des Herausgebers signiert haben. Ohne Schluessel gilt approve.
#   approve   jede Aenderung braucht eine FREIGABE von root (app/scripts/online-updates.sh enable) fuer genau
#             einen Commit, genau einen Lauf und hoechstens 24 Stunden, auch wenn der Lauf scheitert
#   setup     frisch installiert: die Ersteinrichtung im Browser entscheidet EINMAL (allow oder restrict)
# Verschaerfen (restrict) geht jederzeit, lockern nur bei der Ersteinrichtung oder durch root.
# Vor jedem Lauf werden alle Dateien des Ziel-Commits gegen install-manifest.sha256
# (SHA-256) geprueft. Sind die Schluessel des Herausgebers hinterlegt, muss ein auf den Commit zeigender
# Release-Tag zusaetzlich mit beiden signiert sein (OpenPGP und ML-DSA-87). Ohne Signatur geht es nur mit einer Einzelfreigabe durch
# root, und dieser Dienst selbst wird dann nicht ersetzt (Security-Audit R-32): Pruefsummen allein beweisen
# nur, dass nichts beschaedigt ist -- nicht, wer die Version veroeffentlicht hat.
#
# Ablauf eines Updates (ein Klick in der Oberflaeche):
#   check     Vorabpruefung: Pruefsummen, ggf. Signatur, keine lokalen Aenderungen, genug Speicherplatz
#   backup    verschluesselte Datensicherung der Datenbank (app/scripts/backup.sh)
#   download  Code auf den geprueften Commit bringen
#   build     neues App-Image bauen (die laufende App bleibt bis dahin erreichbar)
#   database  Datenbank auf das neue Schema bringen -- nur hinzufuegen/erweitern, Daten bleiben erhalten
#   restart   App neu starten und auf den Healthcheck warten
# Scheitert ein Schritt nach "download", wird automatisch auf den vorherigen Stand zurueckgesetzt
# (Code, Image, Start). Die Daten bleiben dabei erhalten, weil das Schema nur erweitert wurde.

# >>> Signatur einer Version -- gleichlautend in install/install.sh und app/scripts/updater/ticket-system-updater.sh
# Eine Version ist signiert, wenn ein Release-Tag auf ihren Commit zeigt und BEIDE Signaturen darauf gueltig sind:
# OpenPGP (Git) und ML-DSA-87 (FIPS 204, in der Nachricht des Tags). Wer eine Version unterschieben will, muesste beide
# Verfahren brechen -- auch mit einem Quantencomputer genuegt das klassische allein nicht.
# Beide Schluessel stehen in install/release-signing-key.asc: zuerst OpenPGP, dahinter "BEGIN PUBLIC KEY".
release_pq_key() { tr -d '\r' < "$1" | sed -n '/^-----BEGIN PUBLIC KEY-----$/,/^-----END PUBLIC KEY-----$/p'; }

# "<OpenPGP, 40 Hex>:<SHA-256 des ML-DSA-87-Schluessels, 64 Hex>"; leer, wenn einer fehlt oder mehrfach vorkommt.
release_key_fingerprint() { # datei
  local home pgp pq=""
  home="$(mktemp -d)"; chmod 0700 "$home"
  GNUPGHOME="$home" gpg --batch --quiet --import "$1" >/dev/null 2>&1 || true
  pgp="$(GNUPGHOME="$home" gpg --batch --with-colons --fingerprint 2>/dev/null | awk -F: '$1 == "pub" { n++ } $1 == "fpr" && f == "" { f = $10 } END { if (n == 1) print toupper(f) }')" || pgp=""
  if [[ "$(grep -c '^-----BEGIN PUBLIC KEY-----' "$1")" == 1 ]]; then
    release_pq_key "$1" | sed '/^-----/d' | base64 -d > "$home/pq" 2>/dev/null || true
    # 22 Byte Kennung und 2592 Byte Schluessel (SubjectPublicKeyInfo von ML-DSA-87).
    if [[ "$(wc -c < "$home/pq" | tr -d ' ')" == 2614 ]]; then pq="$(sha256sum < "$home/pq" | cut -c1-64)"; fi
  fi
  rm -rf "$home"
  if [[ "$pgp" =~ ^[0-9A-F]{40}$ && "$pq" =~ ^[0-9a-f]{64}$ ]]; then printf '%s:%s' "$pgp" "$pq"; fi
}
release_fingerprint_matches() { # fingerabdruck erwartet (Gross-/Kleinschreibung egal)
  [[ "$2" =~ ^[A-Fa-f0-9]{40}:[A-Fa-f0-9]{64}$ && "${1^^}" == "${2^^}" ]]
}

release_statement() { # repo tag commit -> was mit ML-DSA-87 unterschrieben wird
  local manifest
  manifest="$(git -C "$1" -c safe.directory="$1" cat-file blob "$3:install/install-manifest.sha256" 2>/dev/null | sha256sum | cut -c1-64)" || return 1
  printf 'ticket-system-release-v1 tag=%s commit=%s manifest=%s' "$2" "$3" "$manifest"
}

# Gerechnet wird mit OpenSSL ab 3.5, sonst mit Node.js in einem Container ohne Netz und ohne Rechte.
pq_verify_release() { # repo tag commit schluesseldatei
  local statement signature
  signature="$(git -C "$1" -c safe.directory="$1" cat-file tag "refs/tags/$2" 2>/dev/null | tr -d '\r' \
    | sed -n '/^-----BEGIN TICKET-SYSTEM ML-DSA-87 SIGNATURE-----$/,/^-----END TICKET-SYSTEM ML-DSA-87 SIGNATURE-----$/p' | sed '/^-----/d' | tr -d '\n')" || return 1
  [[ ${#signature} == 6172 && "$signature" =~ ^[A-Za-z0-9+/]+=*$ ]] || return 1
  statement="$(release_statement "$1" "$2" "$3")" || return 1
  if [[ "$(openssl list -signature-algorithms 2>/dev/null)" == *ML-DSA-87* ]]; then
    { printf '%s\n%s\n' "$statement" "$signature"; release_pq_key "$4"; } | sh -c 'set -eu; umask 077; d="$(mktemp -d)"; trap "rm -rf \"\$d\"" EXIT; cd "$d"
      IFS= read -r m; printf "%s" "$m" > m; IFS= read -r s; printf "%s" "$s" | openssl base64 -d -A -out s; cat > p
      openssl pkeyutl -verify -rawin -pubin -inkey p -in m -sigfile s' >/dev/null 2>&1
  else
    { printf '%s\n%s\n' "$statement" "$signature"; release_pq_key "$4"; } | release_docker run --rm -i --pull never --network none --read-only --cap-drop ALL \
      --security-opt no-new-privileges --log-driver none --user 10001:10001 --entrypoint node "$RELEASE_VERIFY_IMAGE" -e 'const { createPublicKey, verify } = require("node:crypto");
        const [statement, signature, ...pem] = require("node:fs").readFileSync(0, "utf8").split("\n"); const key = createPublicKey(pem.join("\n"));
        process.exit(key.asymmetricKeyType === "ml-dsa-87" && verify(null, Buffer.from(statement), key, Buffer.from(signature, "base64")) ? 0 : 1);' >/dev/null 2>&1
  fi
}
# <<< Signatur einer Version

# MariaDB-Reihe (z. B. 12.3) eines Commits, gelesen aus app/docker/mariadb/Dockerfile (Security-Audit R-47).
# Ein Wechsel der Reihe schreibt die Datenbankdateien um und laesst sich nicht zuruecknehmen: Ein aelteres Image
# startet auf diesen Dateien nicht mehr. Deshalb nur mit einer Freigabe durch root fuer genau die Zielreihe:
#   touch /etc/ticket-system-updater/allow-dbseries-<reihe>
db_series() { # repo commit
  git -C "$1" -c safe.directory="$1" show "$2:app/docker/mariadb/Dockerfile" 2>/dev/null \
    | sed -n 's/^FROM mariadb:\([0-9][0-9]*\.[0-9][0-9]*\)[@:].*/\1/p' | head -n 1
}
db_series_allowed() { # repo von nach freigabe_verzeichnis; setzt DB_SERIES_FROM und DB_SERIES_TO
  DB_SERIES_FROM="$(db_series "$1" "$2")"; DB_SERIES_TO="$(db_series "$1" "$3")"
  [[ -n "$DB_SERIES_TO" ]] || return 1
  [[ "$DB_SERIES_FROM" == "$DB_SERIES_TO" ]] && return 0
  [[ -f "$4/allow-dbseries-$DB_SERIES_TO" && ! -L "$4/allow-dbseries-$DB_SERIES_TO" ]]
}

release_docker() { docker "$@"; }
RELEASE_VERIFY_IMAGE=ticket-system-app
# online-updates.sh, verify-and-pull.sh und create-release.sh binden die Datei ein und brauchen nur die Pruefung oben.
[[ "${BASH_SOURCE[0]}" == "$0" ]] || return 0

set -euo pipefail
umask 022

CONF_FILE="${TICKET_SYSTEM_UPDATER_CONF:-/etc/ticket-system-updater.conf}"
[[ -r "$CONF_FILE" ]] || { echo "Konfiguration $CONF_FILE fehlt" >&2; exit 1; }
# shellcheck disable=SC1090
source "$CONF_FILE"
: "${REPO_DIR:?REPO_DIR fehlt}" "${BRIDGE_DIR:=/var/lib/ticket-system-update}" "${UPDATE_BRANCH:=main}"
: "${KEY_DIR:=/etc/ticket-system-updater/keys}" "${ARM_FILE:=/etc/ticket-system-updater/armed}" "${POLICY_FILE:=/etc/ticket-system-updater/policy}" "${MIN_FREE_MB:=2048}"
REQ_DIR="$BRIDGE_DIR/requests"; PQ_KEY="$KEY_DIR/release-signing-pq.pem"; STATE_DIR="$BRIDGE_DIR/state"; WORK_DIR="$BRIDGE_DIR/work"
COMPOSE=(docker compose -f "$REPO_DIR/app/docker/docker-compose.yml" --env-file "$REPO_DIR/app/config/.env")
HISTORY_FILE="$REPO_DIR/.git/ticket-system-update-history"
LOCK_FILE="$BRIDGE_DIR/job.lock"
SELF="$(readlink -f "$0")"
JOB_LOG="$STATE_DIR/job.log"

git_repo() { git -C "$REPO_DIR" -c safe.directory="$REPO_DIR" "$@"; }

# Werte fuer die *.env-Dateien: eine Zeile, nur druckbare Zeichen, begrenzte Laenge.
clean() { printf '%s' "${1:-}" | tr '\r\n\t' '   ' | tr -cd '[:print:]' | cut -c1-300; }

# Schreibt eine key=value-Datei atomar (erst temporaer, dann umbenennen).
write_state() {
  local file="$1"; shift
  local tmp
  tmp="$(mktemp "$STATE_DIR/.tmp.XXXXXX")"
  local pair
  for pair in "$@"; do printf '%s=%s\n' "${pair%%=*}" "$(clean "${pair#*=}")" >>"$tmp"; done
  chmod 0644 "$tmp"
  mv -f "$tmp" "$STATE_DIR/$file"
}

log_line() { clean "$1" >>"$JOB_LOG"; printf '\n' >>"$JOB_LOG"; }

# Freigabe von root (app/scripts/online-updates.sh enable): "commit=<40 Hex>" und "expires=<Unix-Zeit>".
# Ungueltige oder abgelaufene Freigaben werden geloescht.
read_arm() {
  ARM_COMMIT=""; ARM_EXPIRES=""
  [[ -f "$ARM_FILE" && ! -L "$ARM_FILE" ]] || return 1
  ARM_COMMIT="$(sed -n 's/^commit=\([0-9a-f]\{40\}\)$/\1/p' "$ARM_FILE" | head -n 1)"
  ARM_EXPIRES="$(sed -n 's/^expires=\([0-9]\{1,12\}\)$/\1/p' "$ARM_FILE" | head -n 1)"
  if [[ -z "$ARM_COMMIT" || -z "$ARM_EXPIRES" ]] || (( ARM_EXPIRES <= $(date +%s) )); then
    rm -f -- "$ARM_FILE"; ARM_COMMIT=""; ARM_EXPIRES=""; return 1
  fi
}

# Fehlt die Datei oder steht etwas Unbekanntes darin, gilt die strengere Einstellung. Dasselbe gilt fuer
# "always" ohne Signaturschluessel.
read_policy() {
  local value=""
  if [[ -f "$POLICY_FILE" && ! -L "$POLICY_FILE" ]]; then value="$(head -n 1 "$POLICY_FILE")"; fi
  if [[ "$value" == always ]] && has_signing_keys; then printf always
  elif [[ "$value" == setup ]]; then printf setup
  else printf approve; fi
}
write_policy() {
  local tmp
  tmp="$(mktemp "$(dirname "$POLICY_FILE")/.policy.XXXXXX")"
  printf '%s\n' "$1" >"$tmp"
  chmod 0600 "$tmp"
  mv -fT "$tmp" "$POLICY_FILE"
}

# Alle Dateien eines Commits muessen exakt install-manifest.sha256 entsprechen (SHA-256, gleiche
# Dateiliste wie beim Installer). Geprueft wird der Inhalt aus Git selbst, vor dem Auschecken.
verify_manifest() { # commit
  local commit="$1" manifest line hash path count=0
  manifest="$(git_repo cat-file blob "$commit:install/install-manifest.sha256" 2>/dev/null)" || { log_line "install-manifest.sha256 fehlt im Ziel-Commit."; return 1; }
  while IFS= read -r line; do
    [[ "$line" =~ ^([0-9a-f]{64})\ \ (.+)$ ]] || { log_line "Ungueltige Zeile in install-manifest.sha256."; return 1; }
    hash="${BASH_REMATCH[1]}"; path="${BASH_REMATCH[2]}"
    [[ "$(git_repo cat-file blob "$commit:$path" 2>/dev/null | sha256sum | cut -c1-64)" == "$hash" ]] \
      || { log_line "Pruefsumme passt nicht: $path"; return 1; }
    count=$((count + 1))
  done <<<"$manifest"
  if ! diff -q <(git_repo ls-tree -r --name-only "$commit" -- app install | grep -vxF 'install/install-manifest.sha256' | LC_ALL=C sort) \
    <(sed 's/^[a-f0-9]\{64\}  //' <<<"$manifest" | LC_ALL=C sort) >/dev/null; then
    log_line "Dateiliste des Ziel-Commits passt nicht zu install-manifest.sha256."; return 1
  fi
  log_line "Pruefsummen OK: $count Dateien entsprechen install-manifest.sha256 (SHA-256 des Manifests $(printf '%s\n' "$manifest" | sha256sum | cut -c1-64))."
}

# Signaturpruefung mit einer frischen, privaten Kopie des Schluesselbunds (der Bestand bleibt unveraendert).
with_keyring() {
  local home rc=0
  home="$(mktemp -d)"
  cp -a "$KEY_DIR/." "$home/" 2>/dev/null || true
  find "$home" \( -name 'S.*' -o -name '*.lock' -o -name '.#lk*' \) -delete 2>/dev/null || true
  chmod 0700 "$home"
  GNUPGHOME="$home" "$@" || rc=$?
  rm -rf "$home"
  return "$rc"
}
has_pgp_key() { with_keyring sh -c 'gpg --batch --list-keys --with-colons 2>/dev/null | grep -q "^pub:"'; }
has_signing_keys() { [[ -s "$PQ_KEY" ]] && has_pgp_key; }
# Sind die Schluessel hinterlegt, ist die Signatur Pflicht: ein Release-Tag, der genau auf den Commit zeigt und mit BEIDEN
# signiert ist. Fehlt einer der Schluessel, gilt nichts als signiert. Ohne Schluessel zaehlt nur die Einzelfreigabe durch
# root fuer genau diesen Commit; SIGNATURE_VERIFIED bleibt dann 0.
SIGNATURE_VERIFIED=0
verify_signature() { # commit
  local commit="$1" tag
  SIGNATURE_VERIFIED=0
  if ! has_signing_keys; then
    if [[ ! -e "$PQ_KEY" ]] && ! has_pgp_key; then log_line "NICHT SIGNIERT GEPRUEFT: Kein Schluessel des Herausgebers hinterlegt -- Grundlage ist allein die Einzelfreigabe durch root fuer diesen Commit."; return 0; fi
    log_line "Vom Herausgeber ist nur einer der beiden Schluessel hinterlegt (OpenPGP und ML-DSA-87). Bitte auf dem Server \"bash install/install.sh\" ausfuehren."; return 1
  fi
  while read -r tag; do
    [[ "$tag" =~ ^(v|release-)[0-9A-Za-z._-]+$ ]] || continue
    with_keyring git -C "$REPO_DIR" -c safe.directory="$REPO_DIR" verify-tag "$tag" >>"$JOB_LOG" 2>&1 || continue
    if pq_verify_release "$REPO_DIR" "$tag" "$commit" "$PQ_KEY"; then
      log_line "Signatur OK: Release-Tag $tag (OpenPGP und ML-DSA-87)."; SIGNATURE_VERIFIED=1; return 0
    fi
    log_line "Release-Tag $tag: Die quantensichere Signatur (ML-DSA-87) fehlt oder ist ungueltig."
  done < <(git_repo tag --points-at "$commit")
  log_line "Keine gueltige Signatur der hinterlegten Schluessel."
  return 1
}

# Was als neue Version gilt. Mit Schluesseln: die neueste signierte, die den installierten Stand fortsetzt. Spaetere
# Commits ohne Release-Tag (z. B. ein automatisches Update der Abhaengigkeiten) halten Updates so nicht auf. Gibt es
# keine signierte, der neueste Stand des Zweigs -- er wird angezeigt, aber nicht eingespielt.
target_commit() {
  local tag commit count=0
  if has_signing_keys; then
    while read -r tag; do
      [[ "$tag" =~ ^(v|release-)[0-9A-Za-z._-]+$ ]] || continue
      commit="$(git_repo rev-parse -q --verify "refs/tags/$tag^{commit}" 2>/dev/null)" || continue
      git_repo merge-base --is-ancestor HEAD "$commit" || continue
      count=$((count + 1)); [[ $count -le 5 ]] || break
      if JOB_LOG=/dev/null verify_signature "$commit"; then printf '%s' "$commit"; return 0; fi
    # Neueste zuerst; bei gleicher Sekunde entscheidet die hoehere Versionsnummer (sonst stuende v2026.12.60 vor
    # v2026.12.70). Bei mehreren --sort ist der letzte der Hauptschluessel.
    done < <(git_repo tag --merged "origin/$UPDATE_BRANCH" --sort=-v:refname --sort=-creatordate 2>/dev/null)
  fi
  git_repo rev-parse "origin/$UPDATE_BRANCH" 2>/dev/null
}
verify_target() { verify_manifest "$1" && verify_signature "$1"; }
backup_ready() { [[ -f "$REPO_DIR/app/config/secrets/backup-recipient.asc" ]]; }

do_status() {
  local nonce="$1" error="" local_commit remote_commit behind rollback signed=0 armed=0 armed_until="" remote_signed=0
  has_signing_keys && signed=1
  if read_arm; then armed=1; armed_until="$(date -u -d "@$ARM_EXPIRES" +%Y-%m-%dT%H:%M:%SZ)"; fi
  if ! timeout 20 git -C "$REPO_DIR" -c safe.directory="$REPO_DIR" fetch --quiet --tags origin "$UPDATE_BRANCH" 2>/dev/null; then error="${error:-github_unreachable}"; fi
  local_commit="$(git_repo rev-parse HEAD 2>/dev/null || true)"
  remote_commit="$(target_commit || true)"
  # Nur ein Hinweis fuer die Oberflaeche; verbindlich geprueft wird beim Einspielen.
  if [[ "$signed" == 1 && "$remote_commit" =~ ^[0-9a-f]{40}$ ]] && JOB_LOG=/dev/null verify_signature "$remote_commit"; then remote_signed=1; fi
  behind="$(git_repo rev-list --count "HEAD..${remote_commit:-HEAD}" 2>/dev/null || echo 0)"
  rollback="$(head -c 40 "$HISTORY_FILE" 2>/dev/null || true)"
  [[ "$rollback" =~ ^[0-9a-f]{40}$ ]] || rollback=""
  # Aenderungsliste fuer die Oberflaeche: Datum, Kurz-Hash und Betreff der neuen Commits.
  local tmp
  tmp="$(mktemp "$STATE_DIR/.tmp.XXXXXX")"
  git_repo log --no-merges --max-count=30 --date=short --pretty='%ad %h %s' "HEAD..${remote_commit:-HEAD}" 2>/dev/null \
    | while IFS= read -r line; do clean "$line"; printf '\n'; done >"$tmp" || true
  chmod 0644 "$tmp"; mv -f "$tmp" "$STATE_DIR/changes.log"
  write_state status.env "nonce=$nonce" "policy=$(read_policy)" "armed=$armed" "armedCommit=$ARM_COMMIT" "armedUntil=$armed_until" "signingKeys=$signed" "remoteSigned=$remote_signed" \
    "backupReady=$(backup_ready && echo 1 || echo 0)" "backupTargets=1" "freeMb=$(df -Pm "$REPO_DIR" | awk 'NR==2 {print $4}')" \
    "recoveryKits=$(find "$REPO_DIR/app" -maxdepth 1 -type f -name 'recovery-kit-*' 2>/dev/null | wc -l | tr -d ' ')" \
    "branch=$UPDATE_BRANCH" "localCommit=$local_commit" "remoteCommit=$remote_commit" \
    "localSubject=$(git_repo log -1 --pretty=%s HEAD 2>/dev/null || true)" \
    "remoteSubject=$(git_repo log -1 --pretty=%s "${remote_commit:-HEAD}" 2>/dev/null || true)" \
    "localDate=$(git_repo log -1 --pretty=%cI HEAD 2>/dev/null || true)" \
    "remoteDate=$(git_repo log -1 --pretty=%cI "${remote_commit:-HEAD}" 2>/dev/null || true)" \
    "commitsBehind=$behind" "rollbackCommit=$rollback" "error=$error" "checkedAt=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
}

job_state() { # running ok failed step [needsInstaller] [rolledBack]
  write_state job.env "nonce=$JOB_NONCE" "action=$JOB_ACTION" "running=$1" "ok=$2" "failed=$3" "step=$4" \
    "needsInstaller=${5:-0}" "rolledBack=${6:-0}" "startedAt=$JOB_STARTED" "finishedAt=$([[ "$1" == 1 ]] || date -u +%Y-%m-%dT%H:%M:%SZ)"
}

step() { # label, command...
  JOB_STEP="$1"; shift
  job_state 1 0 0 "$JOB_STEP"
  log_line "\$ $*"
  "$@" >>"$STATE_DIR/job.log" 2>&1
}

# Datenbank auf das Schema des ausgecheckten Codes bringen (volle DB-Zugangsdaten nur per stdin).
sync_database() {
  sh "$REPO_DIR/app/scripts/provision-db.sh" "$REPO_DIR" >>"$STATE_DIR/job.log" 2>&1 || return 1
  local env_file="$REPO_DIR/app/config/.env"
  printf '%s\n%s\n' "$(grep '^DB_USER=' "$env_file" | cut -d= -f2-)" "$(grep '^DB_PASSWORD=' "$env_file" | cut -d= -f2-)" \
    | "${COMPOSE[@]}" run --rm --no-deps -T --user 10001:10001 app sh -c \
      'set -eu; IFS= read -r DB_USER; IFS= read -r DB_PASSWORD; export DB_USER DB_PASSWORD; exec node dist/cli/schema.js' >>"$STATE_DIR/job.log" 2>&1
}

build_app() { # commit
  "${COMPOSE[@]}" build --build-arg "PACKAGES_STAMP=$(date -u +%Y-%m-%d)" --build-arg "APP_COMMIT=$1" --build-arg "APP_BUILT_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)" app || return 1
  "${COMPOSE[@]}" build --no-cache mariadb
}

# Code, Image und Datenbankschema eines Commits ausrollen und auf den Healthcheck warten.
deploy_commit() { # commit changed_files
  local commit="$1" changed="$2"
  step build build_app "$commit" || return 1
  if grep -q '^app/docker/mariadb/' <<<"$changed"; then step database "${COMPOSE[@]}" up -d --force-recreate --wait --wait-timeout 180 mariadb || return 1
  else step database "${COMPOSE[@]}" up -d --wait --wait-timeout 180 mariadb || return 1; fi
  step database "${COMPOSE[@]}" stop --timeout 30 app || return 1
  JOB_STEP=database; job_state 1 0 0 database
  log_line "\$ docker compose run --rm --no-deps app node dist/cli/schema.js (Zugangsdaten per stdin)"
  sync_database || return 1
  step restart "${COMPOSE[@]}" up -d --no-deps --force-recreate --wait --wait-timeout 180 app || return 1
}

preflight() { # commit
  local free
  [[ -z "$(git_repo status --porcelain)" ]] || { log_line "Auf dem Server gibt es lokale Aenderungen am Code. Update abgebrochen; nichts wurde veraendert."; return 1; }
  free="$(df -Pm "$REPO_DIR" | awk 'NR==2 {print $4}')"
  [[ "$free" -ge "$MIN_FREE_MB" ]] || { log_line "Zu wenig freier Speicher (${free} MB, benoetigt ${MIN_FREE_MB} MB). Update abgebrochen."; return 1; }
  verify_target "$1" || { log_line "Pruefung des Ziel-Commits fehlgeschlagen -- Update abgebrochen; nichts wurde veraendert."; return 1; }
}

backup_before_change() {
  if backup_ready; then
    local rc=0
    step backup bash "$REPO_DIR/app/scripts/backup.sh" || rc=$?
    # 3: lokal gesichert, nur das NAS bzw. der externe Speicher war nicht erreichbar.
    if [[ $rc -eq 3 ]]; then log_line "HINWEIS: Die Sicherung liegt auf diesem Server, die externe Kopie ist fehlgeschlagen."; return 0; fi
    [[ $rc -eq 0 ]] || { log_line "Datensicherung fehlgeschlagen -- Update abgebrochen; nichts wurde veraendert."; return 1; }
  else
    JOB_STEP=backup; job_state 1 0 0 backup
    log_line "HINWEIS: Kein Sicherungsschluessel eingerichtet (bash app/scripts/backup.sh --init-keys) -- keine Sicherung vor dem Update."
  fi
}

# Automatische Rueckkehr auf den vorherigen Stand nach einem Fehlschlag.
auto_rollback() { # previous failed_step
  local previous="$1" failed_step="$2"
  log_line "Schritt \"$failed_step\" fehlgeschlagen -- setze automatisch auf $previous zurueck."
  ROLLED_BACK=1
  git_repo switch --quiet --detach "$previous" >>"$STATE_DIR/job.log" 2>&1 || git_repo reset --hard "$previous" >>"$STATE_DIR/job.log" 2>&1 || return 1
  if deploy_commit "$previous" "$(git_repo diff --name-only "$previous" "${TARGET:-HEAD}" 2>/dev/null || true)"; then
    log_line "Vorheriger Stand laeuft wieder. Die Daten sind erhalten."
    JOB_STEP="$failed_step"
    return 0
  fi
  log_line "Automatisches Zuruecksetzen fehlgeschlagen -- bitte auf dem Server \"bash install/install.sh\" ausfuehren."
  JOB_STEP="$failed_step"
  return 1
}

# Auch diesen Dienst auf den Stand des gerade geprueften und eingespielten Commits bringen. Ersetzt wird
# durch Umbenennen: der laufende Prozess liest seine alte Datei zu Ende.
refresh_updater() {
  local source="$REPO_DIR/app/scripts/updater"
  [[ "$SELF" == /usr/local/libexec/ticket-system-updater ]] || return 0
  install -m 0755 "$source/ticket-system-updater.sh" "$SELF.new" && mv -fT "$SELF.new" "$SELF" || return 1
  install -m 0644 "$source/ticket-system-updater.service" "$source/ticket-system-updater.path" /etc/systemd/system/ || return 1
  systemctl daemon-reload
}

run_update() {
  local expected="$1" previous changed needs_installer=0
  step check git -C "$REPO_DIR" -c safe.directory="$REPO_DIR" fetch --tags origin "$UPDATE_BRANCH" || return 1
  JOB_STEP=check; job_state 1 0 0 check
  # Eingespielt wird genau der freigegebene Commit: er muss auf origin/<branch> liegen und den
  # installierten Stand fortsetzen (nur Fast-Forward).
  TARGET="$expected"
  git_repo cat-file -e "$TARGET^{commit}" 2>/dev/null || { log_line "Freigegebener Commit $TARGET ist nicht vorhanden."; return 1; }
  git_repo merge-base --is-ancestor "$TARGET" "origin/$UPDATE_BRANCH" || { log_line "Freigegebener Commit liegt nicht auf origin/$UPDATE_BRANCH. Abgebrochen."; return 1; }
  git_repo merge-base --is-ancestor HEAD "$TARGET" || { log_line "Freigegebener Commit setzt den installierten Stand nicht fort. Abgebrochen."; return 1; }
  # Security-Audit R-47: Ein Wechsel der MariaDB-Reihe ist nicht umkehrbar und braucht eine Freigabe durch root.
  if ! db_series_allowed "$REPO_DIR" HEAD "$TARGET" "$(dirname "$POLICY_FILE")"; then
    if [[ -z "$DB_SERIES_TO" ]]; then log_line "Die MariaDB-Version des Ziel-Commits ist nicht lesbar (app/docker/mariadb/Dockerfile). Abgebrochen."
    else log_line "MariaDB-Wechsel ${DB_SERIES_FROM:-?} -> $DB_SERIES_TO ist nicht umkehrbar und braucht eine Freigabe durch root: vorher sichern, dann \"touch $(dirname "$POLICY_FILE")/allow-dbseries-$DB_SERIES_TO\". Abgebrochen; nichts wurde veraendert."; fi
    return 1
  fi
  preflight "$TARGET" || return 1
  backup_before_change || return 1
  previous="$(git_repo rev-parse HEAD)"
  step download git -C "$REPO_DIR" -c safe.directory="$REPO_DIR" merge --ff-only "$TARGET" || return 1
  changed="$(git_repo diff --name-only "$previous" "$TARGET")"
  if ! deploy_commit "$TARGET" "$changed"; then
    auto_rollback "$previous" "$JOB_STEP"
    return 1
  fi
  # Der Update-Dienst laeuft als root und entscheidet, was eingespielt wird: er ersetzt sich nur durch eine
  # signierte Version. Sonst uebernimmt ihn root selbst mit dem Installer.
  if grep -q '^app/scripts/updater/' <<<"$changed"; then
    if [[ "$SIGNATURE_VERIFIED" != 1 ]]; then
      needs_installer=1; log_line "Der Update-Dienst bleibt unveraendert, weil diese Version nicht signiert geprueft wurde."
    elif ! refresh_updater; then
      needs_installer=1; log_line "Der Update-Dienst konnte nicht erneuert werden."
    fi
  fi
  if grep -q '^install/install\.sh$' <<<"$changed"; then needs_installer=1; fi
  if [[ "$needs_installer" == 1 ]]; then
    log_line "HINWEIS: Diese Version aendert auch die Einrichtung des Servers. Bitte zusaetzlich auf dem Server \"bash install/install.sh\" ausfuehren."
  fi
  printf '%s\n' "$previous" >"$HISTORY_FILE"
  NEEDS_INSTALLER=$needs_installer
}

# Aktuellen Stand erneut ausrollen (nach einem abgebrochenen Lauf oder Serverneustart).
run_repair() {
  local head
  head="$(git_repo rev-parse HEAD)"
  JOB_STEP=check; job_state 1 0 0 check
  [[ -z "$(git_repo status --porcelain)" ]] || { log_line "Lokale Aenderungen vorhanden. Abgebrochen."; return 1; }
  verify_target "$head" || { log_line "Pruefung des aktuellen Stands fehlgeschlagen. Abgebrochen."; return 1; }
  backup_before_change || return 1
  deploy_commit "$head" ""
}

run_rollback() {
  local expected="$1" previous current
  previous="$(head -c 40 "$HISTORY_FILE" 2>/dev/null || true)"
  [[ "$previous" =~ ^[0-9a-f]{40}$ && "$previous" == "$expected" ]] || { log_line "Rollback-Ziel passt nicht zum bekannten vorherigen Commit. Abgebrochen."; return 1; }
  [[ -z "$(git_repo status --porcelain)" ]] || { log_line "Lokale Aenderungen vorhanden. Rollback abgebrochen."; return 1; }
  # Zurueck ueber eine MariaDB-Reihe hinweg startet die Datenbank nicht mehr (Security-Audit R-47).
  if ! db_series_allowed "$REPO_DIR" HEAD "$previous" /nonexistent; then
    log_line "Die vorherige Version nutzt MariaDB ${DB_SERIES_TO:-?}, installiert ist ${DB_SERIES_FROM:-?}. Dahin fuehrt kein Zuruecksetzen, nur eine Wiederherstellung aus der Sicherung (app/scripts/restore.sh). Abgebrochen."
    return 1
  fi
  JOB_STEP=check; job_state 1 0 0 check
  verify_target "$previous" || { log_line "Pruefung des Rollback-Ziels fehlgeschlagen. Abgebrochen."; return 1; }
  backup_before_change || return 1
  current="$(git_repo rev-parse HEAD)"
  step download git -C "$REPO_DIR" -c safe.directory="$REPO_DIR" switch --detach "$previous" || return 1
  # Das Schema wurde vom neueren Stand nur erweitert -- der aeltere Code laeuft darauf, die
  # zusaetzlichen Spalten und Tabellen bleiben mit ihren Daten erhalten.
  if ! deploy_commit "$previous" "$(git_repo diff --name-only "$previous" "$current")"; then
    TARGET="$previous"; auto_rollback "$current" "$JOB_STEP"
    return 1
  fi
  rm -f "$HISTORY_FILE"
}

run_job() {
  JOB_ACTION="$1"; JOB_NONCE="$2"; local commit="$3"
  exec 9>"$LOCK_FILE"
  flock -n 9 || exit 0
  JOB_STARTED="$(date -u +%Y-%m-%dT%H:%M:%SZ)"; JOB_STEP=check; NEEDS_INSTALLER=0; ROLLED_BACK=0
  : >"$STATE_DIR/job.log"; chmod 0644 "$STATE_DIR/job.log"
  job_state 1 0 0 check
  local ok=0
  case "$JOB_ACTION" in
    run) run_update "$commit" && ok=1 ;;
    repair) run_repair && ok=1 ;;
    rollback) run_rollback "$commit" && ok=1 ;;
  esac
  if [[ "$ok" == 1 ]]; then job_state 0 1 0 done "$NEEDS_INSTALLER"; else job_state 0 0 1 "$JOB_STEP" 0 "$ROLLED_BACK"; fi
}

# Ziel der externen Sicherungskopie. Die Anfrage wird erst in eine eigene Datei von root kopiert: den Inhalt der
# verschobenen Datei koennte die App ueber einen noch offenen Deskriptor nachtraeglich aendern.
dispatch_backup_target() { # datei nonce
  local copy="$WORK_DIR/backup-target-$2"
  ( umask 077; head -c 4096 "$1" | tail -n +2 >"$copy" )
  if systemd-run --quiet --collect --unit ticket-system-backup-target --property=RuntimeMaxSec=8h \
    bash "$REPO_DIR/app/scripts/backup-target.sh" request "$copy" "$2"; then write_state accepted.env "nonce=$2" "result=started"
  else rm -f -- "$copy"; write_state accepted.env "nonce=$2" "result=busy"; fi
}

dispatch() {
  mkdir -p "$WORK_DIR"; chmod 0700 "$WORK_DIR"
  local file name entry="$WORK_DIR/entry" line action nonce commit policy count=0
  # Jeder Eintrag (auch Symlinks, Verzeichnisse oder falsch benannte Dateien) wird erst atomar in das
  # root-eigene Verzeichnis verschoben, dort geprueft und danach immer entfernt. So bleibt nichts liegen,
  # was den systemd-Pfad-Trigger (DirectoryNotEmpty) dauerhaft erneut ausloesen wuerde.
  while IFS= read -r -d '' file; do
    count=$((count + 1)); [[ $count -le 20 ]] || break
    name="$(basename -- "$file")"
    rm -rf -- "$entry"
    mv -fT -- "$file" "$entry" 2>/dev/null || continue
    if [[ ! "$name" =~ ^[0-9A-Za-z._-]{1,80}\.req$ || -L "$entry" || ! -f "$entry" ]]; then rm -rf -- "$entry"; continue; fi
    line="$(head -c 200 "$entry" | head -n 1)"
    if [[ "$line" =~ ^backup-target\ ([0-9a-f]{32})\ -$ ]]; then dispatch_backup_target "$entry" "${BASH_REMATCH[1]}"; rm -f -- "$entry"; continue; fi
    rm -f -- "$entry"
    [[ "$line" =~ ^(status|run|repair|rollback|allow|restrict)\ ([0-9a-f]{32})\ ([0-9a-f]{40}|-)$ ]] || continue
    action="${BASH_REMATCH[1]}"; nonce="${BASH_REMATCH[2]}"; commit="${BASH_REMATCH[3]}"
    if [[ "$action" == status ]]; then do_status "$nonce"; continue; fi
    policy="$(read_policy)"
    case "$action" in
      allow)
        if [[ "$policy" == setup ]]; then
          if has_signing_keys; then write_policy always; policy=always; else policy=signing_key_missing; fi
        elif [[ "$policy" != always ]]; then policy=policy_locked; fi
        write_state accepted.env "nonce=$nonce" "result=$policy"; continue ;;
      restrict)
        write_policy approve; rm -f -- "$ARM_FILE"
        write_state accepted.env "nonce=$nonce" "result=approve"; continue ;;
    esac
    if [[ "$policy" == always ]]; then ARM_COMMIT="$commit"
    elif ! read_arm; then write_state accepted.env "nonce=$nonce" "result=update_not_armed"; continue; fi
    if [[ "$action" == run && ( "$commit" == - || "$commit" != "$ARM_COMMIT" ) ]]; then write_state accepted.env "nonce=$nonce" "result=commit_mismatch"; continue; fi
    if ! flock -n "$LOCK_FILE" true; then write_state accepted.env "nonce=$nonce" "result=update_already_running"; continue; fi
    # Einzelfreigabe verbrauchen, bevor der Lauf startet: genau ein Lauf je Freigabe, auch wenn er scheitert.
    rm -f -- "$ARM_FILE"
    systemd-run --quiet --collect --unit "ticket-system-update-job-${nonce:0:12}" --property=TimeoutStartSec=3600 \
      "$SELF" job "$action" "$nonce" "$commit"
    write_state accepted.env "nonce=$nonce" "result=started"
  done < <(find "$REQ_DIR" -mindepth 1 -maxdepth 1 -print0 2>/dev/null | sort -z)
}

case "${1:-dispatch}" in
  dispatch) dispatch ;;
  # Fuer app/scripts/online-updates.sh: Pruefsummen (und ggf. Signatur) eines Commits vor der Freigabe pruefen.
  verify)
    [[ "${2:-}" =~ ^[0-9a-f]{40}$ ]] || exit 2
    JOB_LOG="$(mktemp)"; rc=0
    verify_target "$2" || rc=$?
    cat "$JOB_LOG"; rm -f "$JOB_LOG"; exit "$rc" ;;
  # Fuer online-updates.sh und verify-and-pull.sh: Commit der neuen Version (siehe target_commit).
  target) target_commit ;;
  job) [[ "${2:-}" =~ ^(run|repair|rollback)$ && "${3:-}" =~ ^[0-9a-f]{32}$ && "${4:-}" =~ ^([0-9a-f]{40}|-)$ ]] && run_job "$2" "$3" "$4" ;;
  *) echo "Verwendung: $0 [dispatch|verify <commit>|target|job <aktion> <nonce> <commit>]" >&2; exit 2 ;;
esac
