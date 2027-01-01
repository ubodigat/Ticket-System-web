#!/usr/bin/env bash
# The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
# Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
# The Original Code is Ticket-System-web.
# The Original Developer is the Initial Developer: U:Bodigat.
# The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
# Contributors: see CONTRIBUTORS.md and CHANGES.md.
# One-command installer for the ticket system.
# Installiert das Ticketsystem bzw. aktualisiert eine bestehende Installation. Ein Befehl, keine Fragen:
# Adresse, Zertifikat, Proxy und Virenscanner stellt man danach in der Oberflaeche ein.
#   1. Als einzelne heruntergeladene Datei: Grundpakete und Docker einrichten, Repository klonen und
#      pruefen, dann von dort weitermachen.
#   2. Im geklonten Repository (bash install/install.sh): Schluessel erzeugen, bauen, starten, pruefen.
#
# Optionen (alle optional):
#   --https-port=N              anderer HTTPS-Port (Standard 443)
#   --reset-address             Adresse, Zertifikat und Proxy auf den Auslieferungszustand setzen (Notfall)
#   --enable-updates            Online-Updates dauerhaft erlauben (ohne diese Option fragt die Ersteinrichtung)
#   --disable-updates           Online-Updates entfernen
#   --backup-public-key=DATEI   eigene oeffentliche Sicherungsschluessel statt neu erzeugter: OpenPGP, dahinter in
#                               derselben Datei der quantensichere (ML-KEM-1024, "BEGIN PUBLIC KEY")
set -Eeuo pipefail

# ERR auch in Funktionen/Subshells: der Aufrufer sieht sonst nur "install.sh fehlgeschlagen".
# Niemals BASH_COMMAND, Argumente oder die Umgebung ausgeben: sie koennen Schluessel enthalten.
report_install_failure() {
  local code="$1" line="$2" context="$3"
  trap - ERR
  printf 'Installation abgebrochen: Exitcode %s, install/install.sh:%s, Funktion %s.\n' "$code" "$line" "$context" >&2
  if [[ "${CI:-}" == true ]]; then
    printf '::error file=install/install.sh,line=%s,title=Installer fehlgeschlagen::Exitcode %s; Funktion %s. Die Ausgabe direkt davor nennt die Ursache.\n' "$line" "$code" "$context" >&2
  fi
  return "$code"
}
trap 'report_install_failure "$?" "$LINENO" "${FUNCNAME[0]:-main}"' ERR

REPO_URL="${REPO_URL:-https://github.com/ubodigat/Ticket-System-web.git}"
INSTALL_MANIFEST_SHA256="${INSTALL_MANIFEST_SHA256:-}"
# Vertrauensanker (Review 11/2026, Punkt 6): Installation eines signierten Release-Tags. Der
# Fingerabdruck des Signaturschluessels wird an einer zweiten, vom Repository unabhaengigen Stelle
# veroeffentlicht und hier uebergeben -- ein kompromittiertes Repository allein reicht dann nicht.
INSTALL_REF="${INSTALL_REF:-}"
INSTALL_SIGNER_FINGERPRINT="${INSTALL_SIGNER_FINGERPRINT:-}"
INSTALL_DIR="${INSTALL_DIR:-/opt/ticket-system}"
HTTPS_PORT_ARG=""
RESET_ADDRESS=false
ENABLE_UPDATES=false
DISABLE_UPDATES=false
BACKUP_PUBLIC_KEY_ARG=""
RECOVERY_KIT_PATH=""
RECOVERY_KIT_PASSPHRASE=""
RECOVERY_KIT_RENEWED=false

for arg in "$@"; do
  case "$arg" in
    --https-port=*) HTTPS_PORT_ARG="${arg#--https-port=}" ;;
    --reset-address) RESET_ADDRESS=true ;;
    --enable-updates) ENABLE_UPDATES=true ;;
    --disable-updates) DISABLE_UPDATES=true ;;
    --backup-public-key=*) BACKUP_PUBLIC_KEY_ARG="${arg#--backup-public-key=}" ;;
    *) echo "Unbekannte Option: $arg" >&2; exit 1 ;;
  esac
done
if [[ "$ENABLE_UPDATES" == true && "$DISABLE_UPDATES" == true ]]; then
  echo "--enable-updates und --disable-updates schliessen sich aus." >&2; exit 1
fi
if [[ -n "$HTTPS_PORT_ARG" ]] && { [[ ! "$HTTPS_PORT_ARG" =~ ^[1-9][0-9]{0,4}$ ]] || ((10#$HTTPS_PORT_ARG > 65535)); }; then
  echo "--https-port muss zwischen 1 und 65535 liegen." >&2; exit 1
fi

if [[ -n "${BASH_SOURCE[0]:-}" ]]; then SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; else SCRIPT_DIR="$PWD"; fi
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
APP_DIR="$REPO_DIR/app"
CONFIG_DIR="$APP_DIR/config"
SECRETS_DIR="$CONFIG_DIR/secrets"
TLS_DIR="$CONFIG_DIR/tls/mariadb"
ENV_FILE="$CONFIG_DIR/.env"
COMPOSE_FILE="$APP_DIR/docker/docker-compose.yml"
UPDATE_BRIDGE_HOST_DIR=/var/lib/ticket-system-update

log() { printf '\n==> %s\n' "$1"; }
warn() { printf '\nWARNUNG: %s\n' "$1" >&2; }

run_root() {
  if [[ "${EUID:-$(id -u)}" -eq 0 ]]; then
    "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo "$@"
  else
    echo "This step needs root permissions. Run the installer as root or install sudo." >&2
    exit 1
  fi
}

run_root_keep_env() {
  local name="$1"; shift
  if [[ "${EUID:-$(id -u)}" -eq 0 ]]; then
    "$@"
  else
    sudo --preserve-env="$name" "$@"
  fi
}

retry_root() {
  local max_attempts="$1"
  shift
  local attempt=1
  local delay=3
  until run_root "$@"; do
    if [[ "$attempt" -ge "$max_attempts" ]]; then
      return 1
    fi
    warn "Command failed; retrying in ${delay}s (${attempt}/${max_attempts}): $*"
    sleep "$delay"
    attempt=$((attempt + 1))
    delay=$((delay * 2))
  done
}

compose() { run_root docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" "$@"; }
# Befehle der App im laufenden Container, als App-Benutzer (nie als root).
app_cli() { compose exec -T --user 10001:10001 app node dist/cli/server.js "$@"; }

apt_install() { run_root apt-get install -y "$@"; }

ensure_apt_system() {
  if ! command -v apt-get >/dev/null 2>&1; then
    echo "Automatic bootstrap currently supports Debian/Ubuntu systems with apt-get." >&2
    echo "Manual path: install git, docker, docker compose and openssl, then run: bash install/install.sh" >&2
    exit 1
  fi
}

ensure_base_packages() {
  ensure_apt_system
  log "Installing base packages"
  run_root apt-get update
  apt_install ca-certificates curl git openssl gnupg lsb-release
}

ensure_docker() {
  if command -v docker >/dev/null 2>&1 && run_root docker compose version >/dev/null 2>&1; then
    return
  fi

  ensure_apt_system
  log "Installing Docker and Docker Compose plugin"

  if ! command -v docker >/dev/null 2>&1 || ! run_root docker compose version >/dev/null 2>&1; then
    # Use Docker's signed apt repository instead of piping a downloaded shell script into sh.
    # This keeps the bootstrap auditable and lets apt verify package signatures.
    . /etc/os-release
    local distro="${ID:-debian}"
    local codename="${VERSION_CODENAME:-}"
    if [[ -z "$codename" && -r /etc/debian_version ]]; then
      codename="$(. /etc/os-release && printf '%s' "${VERSION_CODENAME:-}")"
    fi
    if [[ "$distro" != "ubuntu" ]]; then
      distro="debian"
    fi
    if [[ -z "$codename" ]]; then
      echo "Could not detect Debian/Ubuntu codename for Docker repository." >&2
      exit 1
    fi

    run_root install -m 0755 -d /etc/apt/keyrings
    run_root rm -f /etc/apt/keyrings/docker.asc
    curl -fsSL "https://download.docker.com/linux/${distro}/gpg" -o /tmp/docker.asc
    run_root install -m 0644 /tmp/docker.asc /etc/apt/keyrings/docker.asc
    rm -f /tmp/docker.asc

    echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/${distro} ${codename} stable" \
      | run_root tee /etc/apt/sources.list.d/docker.list >/dev/null
    run_root apt-get update
    apt_install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  fi

  if ! run_root docker compose version >/dev/null 2>&1; then
    echo "Docker was installed, but 'docker compose' is still unavailable." >&2
    echo "Please install the Docker Compose plugin and run this installer again." >&2
    exit 1
  fi

  run_root systemctl enable --now docker >/dev/null 2>&1 || true
}

valid_ipv4() {
  local octet address="$1"
  [[ "$address" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || return 1
  local IFS=.
  for octet in $address; do
    [[ "$octet" == 0 || "$octet" != 0* ]] || return 1
    ((10#$octet <= 255)) || return 1
  done
}

# IPv4-Adressen des Servers, die Hauptadresse zuerst, ohne die internen Netze von Docker.
server_addresses() {
  local primary address result=()
  primary="$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -n 1 || true)"
  while IFS= read -r address; do
    valid_ipv4 "$address" && [[ "$address" != 127.* && " ${result[*]-} " != *" $address "* ]] && result+=("$address")
  done < <(printf '%s\n' "$primary"; ip -4 -o addr show scope global 2>/dev/null | awk '$2 !~ /^(docker|br-|veth)/ { sub(/\/.*/, "", $4); print $4 }'; [[ -n "$primary" ]] || hostname -I 2>/dev/null | tr ' ' '\n')
  (IFS=,; printf '%s\n' "${result[*]:0:8}")
}

set_env_var() {
  local key="$1"
  local value="$2"
  local file="$3"

  if grep -q "^${key}=" "$file" 2>/dev/null; then
    local tmp_file
    tmp_file="$(mktemp)"
    awk -v key="$key" -v value="$value" 'BEGIN { prefix=key "=" } index($0, prefix) == 1 { print key "=" value; next } { print }' "$file" > "$tmp_file"
    cat "$tmp_file" > "$file"
    rm -f "$tmp_file"
  else
    printf '%s=%s\n' "$key" "$value" >> "$file"
  fi
}

public_env_value() {
  awk -v prefix="$1=" 'index($0, prefix) == 1 { value=substr($0, length(prefix)+1) } END { print value }' "$ENV_FILE"
}

ensure_update_bridge() {
  run_root mkdir -p "$UPDATE_BRIDGE_HOST_DIR/requests" "$UPDATE_BRIDGE_HOST_DIR/state" "$UPDATE_BRIDGE_HOST_DIR/work"
  run_root chown root:root "$UPDATE_BRIDGE_HOST_DIR" "$UPDATE_BRIDGE_HOST_DIR/state" "$UPDATE_BRIDGE_HOST_DIR/work"
  run_root chmod 0755 "$UPDATE_BRIDGE_HOST_DIR" "$UPDATE_BRIDGE_HOST_DIR/state"
  run_root chmod 0700 "$UPDATE_BRIDGE_HOST_DIR/work"
  run_root chown 10001:10001 "$UPDATE_BRIDGE_HOST_DIR/requests"
  run_root chmod 0700 "$UPDATE_BRIDGE_HOST_DIR/requests"
}

UPDATE_KEY_DIR=/etc/ticket-system-updater/keys
stored_pgp_fingerprints() {
  run_root env GNUPGHOME="$UPDATE_KEY_DIR" gpg --batch --with-colons --fingerprint 2>/dev/null | awk -F: '$1 == "pub" { want = 1 } $1 == "fpr" && want { print toupper($10); want = 0 }'
}
signing_key_stored() { run_root test -s "$UPDATE_KEY_DIR/release-signing-pq.pem" && [[ -n "$(stored_pgp_fingerprints)" ]]; }

# Beide Schluessel des Herausgebers fuer alle spaeteren Updates festhalten. Einmal hinterlegt, tauscht sie keine neue
# Version mehr aus (Schluesselwechsel: app/scripts/online-updates.sh enable --key=...). Fehlt nur der quantensichere, kommt er
# dazu, wenn der OpenPGP-Schluessel daneben genau der schon hinterlegte ist.
trust_release_key_for_updates() {
  local key="$REPO_DIR/install/release-signing-key.asc" fpr stored
  [[ -f "$key" && ! -L "$key" ]] || return 0
  fpr="$(release_key_fingerprint "$key")"
  if [[ -n "$INSTALL_REF" ]]; then
    release_fingerprint_matches "$fpr" "$INSTALL_SIGNER_FINGERPRINT" || { echo "Release-Schluessel passt nicht zum Fingerabdruck -- nicht fuer Online-Updates hinterlegt." >&2; return 1; }
  fi
  if signing_key_stored; then return 0; fi
  [[ -n "$fpr" ]] || { warn "install/release-signing-key.asc enthaelt nicht genau einen OpenPGP- und einen ML-DSA-87-Schluessel -- nicht hinterlegt."; return 0; }
  stored="$(stored_pgp_fingerprints)"
  [[ -z "$stored" || "$stored" == "${fpr%%:*}" ]] || { warn "Auf dem Server ist ein anderer Signaturschluessel hinterlegt als in dieser Version -- nichts geaendert."; return 0; }
  # gpg meldet den angehaengten zweiten Schluessel als unbekannt; entscheidend ist, was danach hinterlegt ist.
  run_root env GNUPGHOME="$UPDATE_KEY_DIR" gpg --batch --quiet --import "$key" >/dev/null 2>&1 || true
  [[ "$(stored_pgp_fingerprints)" == "${fpr%%:*}" ]] || { echo "Signaturschluessel konnte nicht hinterlegt werden." >&2; return 1; }
  release_pq_key "$key" | run_root tee "$UPDATE_KEY_DIR/release-signing-pq.pem" >/dev/null
  log "Signaturschluessel des Herausgebers fuer Updates hinterlegt"
}

# Was der Update-Dienst einspielen darf (siehe app/scripts/updater). Neue Installation: "setup", die
# Ersteinrichtung im Browser entscheidet einmal. Eine getroffene Wahl bleibt bestehen; sonst gilt die
# strengere Einstellung "approve" (jedes Update einzeln auf dem Server freigeben).
set_update_policy() {
  local file=/etc/ticket-system-updater/policy value=approve
  if [[ "$ENABLE_UPDATES" == true ]]; then
    if signing_key_stored; then value=always; else warn "Dauerhafte Online-Updates brauchen signierte Versionen; dieser Version liegt kein Signaturschluessel bei. Jedes Update wird einzeln freigegeben."; fi
  elif run_root test -f "$file"; then return 0
  elif grep -q '^ONLINE_UPDATES=setup$' "$ENV_FILE"; then value=setup; fi
  printf '%s\n' "$value" | run_root tee "$file" >/dev/null
  run_root chmod 0600 "$file"
}

install_host_updater() {
  command -v systemctl >/dev/null 2>&1 || { warn "Kein systemd gefunden -- Online-Updates sind auf diesem Server nicht moeglich."; return 0; }
  ensure_update_bridge
  run_root install -d -m 0700 /etc/ticket-system-updater /etc/ticket-system-updater/keys
  trust_release_key_for_updates
  run_root install -d -m 0755 /usr/local/libexec
  run_root install -m 0755 "$APP_DIR/scripts/updater/ticket-system-updater.sh" /usr/local/libexec/ticket-system-updater
  set_update_policy
  printf 'REPO_DIR=%q\nBRIDGE_DIR=%q\nUPDATE_BRANCH=main\nKEY_DIR=/etc/ticket-system-updater/keys\nARM_FILE=/etc/ticket-system-updater/armed\nPOLICY_FILE=/etc/ticket-system-updater/policy\n' \
    "$REPO_DIR" "$UPDATE_BRIDGE_HOST_DIR" | run_root tee /etc/ticket-system-updater.conf >/dev/null
  run_root chmod 0600 /etc/ticket-system-updater.conf
  run_root install -m 0644 "$APP_DIR/scripts/updater/ticket-system-updater.service" /etc/systemd/system/ticket-system-updater.service
  run_root install -m 0644 "$APP_DIR/scripts/updater/ticket-system-updater.path" /etc/systemd/system/ticket-system-updater.path
  run_root systemctl daemon-reload
  run_root systemctl enable --now ticket-system-updater.path
  printf 'enabled=1\nsigning=%s\n' "$(signing_key_stored && echo 1 || echo 0)" | run_root tee "$UPDATE_BRIDGE_HOST_DIR/state/agent.env" >/dev/null
  set_env_var ONLINE_UPDATES true "$ENV_FILE"
}

install_backup_timer() {
  command -v systemctl >/dev/null 2>&1 || { warn "Kein systemd gefunden -- die taegliche Sicherung (bash app/scripts/backup.sh) bitte selbst einplanen."; return 0; }
  sed "s#@REPO_DIR@#$REPO_DIR#g" "$APP_DIR/scripts/ticket-system-backup.service" | run_root tee /etc/systemd/system/ticket-system-backup.service >/dev/null
  run_root install -m 0644 "$APP_DIR/scripts/ticket-system-backup.timer" /etc/systemd/system/ticket-system-backup.timer
  run_root systemctl daemon-reload
  run_root systemctl enable --now ticket-system-backup.timer >/dev/null
}

# Taeglich Sicherheitsupdates der Systempakete, auch ohne neue Version. Abschalten: PACKAGE_REFRESH=false in app/config/.env.
install_refresh_timer() {
  command -v systemctl >/dev/null 2>&1 || { warn "Kein systemd gefunden -- die taegliche Paketaktualisierung (bash app/scripts/refresh-packages.sh) bitte selbst einplanen."; return 0; }
  if [[ "$(public_env_value PACKAGE_REFRESH)" == false ]]; then
    run_root systemctl disable --now ticket-system-refresh.timer >/dev/null 2>&1 || true
    run_root rm -f /etc/systemd/system/ticket-system-refresh.timer /etc/systemd/system/ticket-system-refresh.service "$UPDATE_BRIDGE_HOST_DIR/state/packages.env"
    run_root systemctl daemon-reload
    return 0
  fi
  sed "s#@REPO_DIR@#$REPO_DIR#g" "$APP_DIR/scripts/ticket-system-refresh.service" | run_root tee /etc/systemd/system/ticket-system-refresh.service >/dev/null
  run_root install -m 0644 "$APP_DIR/scripts/ticket-system-refresh.timer" /etc/systemd/system/ticket-system-refresh.timer
  # Gerade frisch gebaut: Das ist der erste bekannte Stand.
  printf 'checkedAt=%s\nok=1\nerror=\nupdatedAt=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" | run_root tee "$UPDATE_BRIDGE_HOST_DIR/state/packages.env" >/dev/null
  run_root systemctl daemon-reload
  run_root systemctl enable --now ticket-system-refresh.timer >/dev/null
}

remove_host_updater() {
  if command -v systemctl >/dev/null 2>&1; then
    run_root systemctl disable --now ticket-system-updater.path >/dev/null 2>&1 || true
    run_root rm -f /etc/systemd/system/ticket-system-updater.path /etc/systemd/system/ticket-system-updater.service
    run_root systemctl daemon-reload >/dev/null 2>&1 || true
  fi
  run_root rm -f /usr/local/libexec/ticket-system-updater /etc/ticket-system-updater.conf "$UPDATE_BRIDGE_HOST_DIR/state/agent.env" \
    /etc/ticket-system-updater/armed /etc/ticket-system-updater/policy
  run_root find "$UPDATE_BRIDGE_HOST_DIR/requests" -mindepth 1 -delete 2>/dev/null || true
}

repo_host() {
  local without_scheme="${REPO_URL#*://}"
  printf '%s\n' "${without_scheme%%/*}"
}

print_clone_help() {
  cat >&2 <<HELP

Das Repository konnte nicht geladen werden. Bitte auf dem Server pruefen:
  - Namensaufloesung und Netzwerk zu: $(repo_host)
  - ausgehendes HTTPS (Port 443)
  - REPO_URL, falls ein eigener Spiegel verwendet wird
HELP
}

# Geprueft wird nur, was zum Ticketsystem gehoert (app/ und install/) -- die Webseite im
# Hauptverzeichnis des Repositorys wird nie ausgefuehrt und darf sich unabhaengig davon aendern.
verify_installation() {
  local dir="$1" manifest=install/install-manifest.sha256
  (
    cd "$dir"
    printf '%s  %s\n' "$INSTALL_MANIFEST_SHA256" "$manifest" | sha256sum -c - || exit 1
    sha256sum --strict --quiet -c "$manifest" || exit 1
    # Auch zusaetzliche Dateien koennen einen Build beeinflussen.
    diff -u <(git ls-files -- app install | grep -vxF "$manifest" | LC_ALL=C sort) \
      <(sed 's/^[a-f0-9]\{64\}  //' "$manifest" | LC_ALL=C sort)
  )
}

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

release_docker() { run_root docker "$@"; }
# Auf einem neuen Server gibt es das Image des Ticketsystems noch nicht. Gebraucht wird nur Node.js, fest auf einen Digest.
RELEASE_VERIFY_IMAGE=node:26-trixie-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818

verify_release_tag() {
  local dir="$1" home status commit rc=0
  [[ -n "$INSTALL_REF" ]] || return 0
  [[ "$INSTALL_REF" =~ ^(v|release-)[0-9A-Za-z._-]+$ ]] || { echo "INSTALL_REF muss ein Release-Tag sein, z. B. v2026.11.1." >&2; return 1; }
  [[ "$INSTALL_SIGNER_FINGERPRINT" =~ ^[A-Fa-f0-9]{40}:[A-Fa-f0-9]{64}$ ]] || { echo "INSTALL_SIGNER_FINGERPRINT (40 Hex-Zeichen, Doppelpunkt, 64 Hex-Zeichen) fehlt -- ohne unabhaengig veroeffentlichten Fingerabdruck keine Tag-Installation." >&2; return 1; }
  [[ -f "$dir/install/release-signing-key.asc" ]] || { echo "install/release-signing-key.asc fehlt im Release." >&2; return 1; }
  if ! release_fingerprint_matches "$(release_key_fingerprint "$dir/install/release-signing-key.asc")" "$INSTALL_SIGNER_FINGERPRINT"; then
    echo "Der Signaturschluessel im Repository passt NICHT zum veroeffentlichten Fingerabdruck (oder enthaelt weitere Schluessel). Abbruch." >&2
    return 1
  fi
  home="$(mktemp -d)"; chmod 0700 "$home"
  GNUPGHOME="$home" gpg --batch --quiet --import "$dir/install/release-signing-key.asc" >/dev/null 2>&1 || true
  commit="$(git -C "$dir" -c safe.directory="$dir" rev-parse -q --verify "refs/tags/$INSTALL_REF^{commit}")" || { echo "Release-Tag $INSTALL_REF fehlt." >&2; rc=1; }
  if [[ "$rc" == 0 ]]; then
    status="$(GNUPGHOME="$home" git -C "$dir" -c safe.directory="$dir" verify-tag --raw "refs/tags/$INSTALL_REF" 2>&1 >/dev/null || true)"
    if ! awk -v want="$(tr '[:lower:]' '[:upper:]' <<<"${INSTALL_SIGNER_FINGERPRINT%%:*}")" '$1 == "[GNUPG:]" && $2 == "VALIDSIG" && toupper($NF) == want { ok = 1 } END { exit !ok }' <<<"$status"; then
      echo "Release-Tag $INSTALL_REF ist nicht mit dem veroeffentlichten Schluessel signiert. Abbruch." >&2; rc=1
    fi
  fi
  if [[ "$rc" == 0 && "$(openssl list -signature-algorithms 2>/dev/null)" != *ML-DSA-87* ]]; then
    release_docker pull --quiet "$RELEASE_VERIFY_IMAGE" >/dev/null || { echo "Das Image zum Pruefen der quantensicheren Signatur laesst sich nicht laden." >&2; rc=1; }
  fi
  if [[ "$rc" == 0 ]] && ! pq_verify_release "$dir" "$INSTALL_REF" "$commit" "$dir/install/release-signing-key.asc"; then
    echo "Die quantensichere Signatur (ML-DSA-87) des Release-Tags $INSTALL_REF fehlt oder ist ungueltig. Abbruch." >&2; rc=1
  fi
  if [[ "$rc" == 0 && "$commit" != "$(git -C "$dir" -c safe.directory="$dir" rev-parse HEAD)" ]]; then
    echo "Ausgecheckter Stand entspricht nicht dem Release-Tag $INSTALL_REF. Abbruch." >&2; rc=1
  fi
  rm -rf "$home"
  return "$rc"
}

assert_clean_install_checkout() {
  local dir="$1" untracked
  untracked="$(run_root git -C "$dir" -c safe.directory="$dir" ls-files --others --exclude-standard)" || return 1
  if ! run_root git -C "$dir" -c safe.directory="$dir" diff --quiet \
    || ! run_root git -C "$dir" -c safe.directory="$dir" diff --cached --quiet \
    || [[ -n "$untracked" ]]; then
    echo "Existing checkout has local changes or untracked source files. Preserve/review them before updating; nothing was reset or overwritten." >&2
    return 1
  fi
}

# Security-Audit R-47: Ein Wechsel der MariaDB-Reihe schreibt die Datenbankdateien um und laesst sich nicht zuruecknehmen.
# Wie im Online-Updater nur mit einer Freigabe durch root fuer genau die Zielreihe.
assert_db_series_allowed() { # repo ziel
  local dir="$1" from to allow
  series_of() { run_root git -C "$dir" -c safe.directory="$dir" show "$1:app/docker/mariadb/Dockerfile" 2>/dev/null \
    | sed -n 's/^FROM mariadb:\([0-9][0-9]*\.[0-9][0-9]*\)[@:].*/\1/p' | head -n 1; }
  from="$(series_of HEAD)"; to="$(series_of "$2")"
  # Ohne lesbare Reihe auf einer Seite (z. B. kein Upstream) entscheidet der folgende git-Befehl.
  [[ -z "$from" || -z "$to" || "$from" == "$to" ]] && return 0
  allow="/etc/ticket-system-updater/allow-dbseries-$to"
  if run_root test -f "$allow" && ! run_root test -L "$allow"; then log "MariaDB-Wechsel $from -> $to ist von root freigegeben"; return 0; fi
  cat >&2 <<EOM
Die neue Version wechselt MariaDB von $from auf ${to:-?}. Das ist nicht umkehrbar: Danach startet die bisherige Version
nicht mehr auf dieser Datenbank. Nichts wurde geaendert.
Vorher sichern (bash $dir/app/scripts/backup.sh), dann freigeben und den Befehl erneut ausfuehren:
  sudo install -d -m 0700 /etc/ticket-system-updater && sudo touch $allow
EOM
  return 1
}

rerun_from_clone_if_needed() {
  if [[ -f "$COMPOSE_FILE" && -f "$APP_DIR/package.json" ]]; then
    if [[ -n "$INSTALL_MANIFEST_SHA256" ]]; then verify_installation "$REPO_DIR"; fi
    return
  fi
  # Bei einem Release ist der Hash des Manifests Teil der Signatur und muss nicht angegeben werden.
  if [[ ! "$INSTALL_MANIFEST_SHA256" =~ ^[a-f0-9]{64}$ ]] && [[ -n "$INSTALL_MANIFEST_SHA256" || -z "$INSTALL_REF" ]]; then
    echo 'Bitte den vollstaendigen Befehl aus dem README verwenden (mit INSTALL_MANIFEST_SHA256). Ungeprueftes "curl | bash" wird nicht unterstuetzt.' >&2
    exit 1
  fi

  ensure_base_packages
  ensure_docker

  log "Repository laden"
  if [[ -d "$INSTALL_DIR/.git" ]]; then
    assert_clean_install_checkout "$INSTALL_DIR" || exit 1
    if [[ -n "$INSTALL_REF" ]]; then
      retry_root 5 git -C "$INSTALL_DIR" -c safe.directory="$INSTALL_DIR" fetch --tags origin || { print_clone_help; exit 1; }
      assert_db_series_allowed "$INSTALL_DIR" "refs/tags/$INSTALL_REF" || exit 1
      retry_root 5 bash -c 'git -C "$1" -c safe.directory="$1" fetch --tags origin && git -C "$1" -c safe.directory="$1" switch --detach "$2"' _ "$INSTALL_DIR" "$INSTALL_REF" \
        || { print_clone_help; exit 1; }
    else
      retry_root 5 git -C "$INSTALL_DIR" -c safe.directory="$INSTALL_DIR" fetch origin || { print_clone_help; exit 1; }
      assert_db_series_allowed "$INSTALL_DIR" '@{upstream}' || exit 1
      retry_root 5 git -C "$INSTALL_DIR" -c safe.directory="$INSTALL_DIR" pull --ff-only || { print_clone_help; exit 1; }
    fi
  else
    run_root mkdir -p "$(dirname "$INSTALL_DIR")"
    if [[ -e "$INSTALL_DIR" ]] && [[ -n "$(ls -A "$INSTALL_DIR" 2>/dev/null)" ]]; then
      echo "Das Installationsverzeichnis ist nicht leer und kein Git-Repository: $INSTALL_DIR" >&2; exit 1
    fi
    if [[ -n "$INSTALL_REF" ]]; then
      retry_root 5 git clone --branch "$INSTALL_REF" "$REPO_URL" "$INSTALL_DIR" || { print_clone_help; exit 1; }
    else
      retry_root 5 git clone "$REPO_URL" "$INSTALL_DIR" || { print_clone_help; exit 1; }
    fi
  fi

  run_root chown -R "$(id -u):$(id -g)" "$INSTALL_DIR" 2>/dev/null || true
  verify_release_tag "$INSTALL_DIR" || exit 1
  if [[ -z "$INSTALL_MANIFEST_SHA256" ]]; then
    INSTALL_MANIFEST_SHA256="$(git -C "$INSTALL_DIR" -c safe.directory="$INSTALL_DIR" cat-file blob HEAD:install/install-manifest.sha256 | sha256sum | cut -c1-64)"
  fi
  verify_installation "$INSTALL_DIR"
  export INSTALL_MANIFEST_SHA256 INSTALL_REF INSTALL_SIGNER_FINGERPRINT
  log "Weiter mit $INSTALL_DIR"
  exec bash "$INSTALL_DIR/install/install.sh" "$@"
}

make_uuid() {
  if [[ -r /proc/sys/kernel/random/uuid ]]; then
    cat /proc/sys/kernel/random/uuid
  elif command -v uuidgen >/dev/null 2>&1; then
    uuidgen | tr '[:upper:]' '[:lower:]'
  else
    local hex
    hex="$(openssl rand -hex 16)"
    printf '%s-%s-%s-%s-%s\n' "${hex:0:8}" "${hex:8:4}" "${hex:12:4}" "${hex:16:4}" "${hex:20:12}"
  fi
}

# Aeltere Installationen (Verzeichnis ops/, mehrere Container): Einstellungen und Schluessel uebernehmen.
# Ohne sie waere die vorhandene Datenbank nicht mehr lesbar. Es wird nur verschoben, nichts geloescht.
migrate_old_layout() {
  local old="$REPO_DIR/ops" key
  [[ -f "$old/docker/.env" && ! -f "$ENV_FILE" ]] || return 0
  log "Bestehende Installation uebernehmen (Einstellungen und Schluessel nach app/config)"
  run_root mkdir -p "$CONFIG_DIR/tls"
  run_root mv "$old/docker/.env" "$ENV_FILE"
  if [[ -d "$old/secrets" ]]; then run_root mv "$old/secrets" "$SECRETS_DIR"; fi
  if [[ -d "$old/tls/mariadb" ]]; then run_root mv "$old/tls/mariadb" "$TLS_DIR"; fi
  if [[ -d "$old/backups" && ! -e "$APP_DIR/backups" ]]; then run_root mv "$old/backups" "$APP_DIR/backups"; fi
  run_root find "$old" -maxdepth 1 -type f -name 'recovery-kit-*' -exec mv -t "$APP_DIR" {} + 2>/dev/null || true
  run_root chown -R "$(id -u):$(id -g)" "$ENV_FILE" 2>/dev/null || true
  # Einstellungen, die es nicht mehr gibt: Adresse und Virenscanner stellt man jetzt in der Oberflaeche ein.
  for key in PUBLIC_DOMAIN PUBLIC_URL ACME_EMAIL TLS_MODE TLS_POLICY WEB_MODE WEB_VARIANT CADDY_SITE_MODE UPSTREAM_PROXY_CIDR TUNNEL_SUBNET MDNS_ADDRESS \
    OFFICE_MODE OFFICE_PORT OFFICE_DOMAIN OFFICE_PUBLIC_URL OFFICE_PORT_BINDING ONLYOFFICE_ENABLED ONLYOFFICE_JWT_SECRET \
    CLAMAV_HOST CLAMAV_PORT COMPOSE_PROFILES HTTP_PORT WEB_BRIDGE_HOST_DIR UPDATE_ALLOW_MAIN_DEPLOY; do
    sed -i "/^$key=/d" "$ENV_FILE"
  done
  if command -v systemctl >/dev/null 2>&1; then
    run_root systemctl disable --now ticket-system-web.path ticket-system-mdns.service >/dev/null 2>&1 || true
    run_root rm -f /etc/systemd/system/ticket-system-web.path /etc/systemd/system/ticket-system-web.service /etc/systemd/system/ticket-system-mdns.service \
      /usr/local/libexec/ticket-system-web /etc/ticket-system-web.conf
    run_root systemctl daemon-reload >/dev/null 2>&1 || true
  fi
}

# Hier wie ueberall "grep ... >/dev/null" statt "grep -q" hinter einer Pipe: grep -q hoert beim ersten Treffer auf,
# der Schreiber bekommt SIGPIPE, und unter pipefail gilt dann die ganze Pruefung zufaellig als fehlgeschlagen.
wait_healthy() { # dienst hoechstversuche
  local attempt
  for ((attempt = 1; attempt <= $2; attempt++)); do
    if compose ps "$1" --format json 2>/dev/null | grep '"Health":"healthy"' >/dev/null; then return 0; fi
    sleep 3
  done
  echo "Der Container \"$1\" ist nicht betriebsbereit geworden. Protokoll anzeigen:" >&2
  echo "docker compose -f '$COMPOSE_FILE' --env-file '$ENV_FILE' logs --tail=100 $1" >&2
  return 1
}

probe_public_asset() { # url erwarteter_inhaltstyp
  local response options=()
  if [[ -n "${WEB_PROBE_CA_FILE:-}" ]]; then options+=(--cacert "$WEB_PROBE_CA_FILE"); fi
  if [[ -n "${WEB_PROBE_RESOLVE:-}" ]]; then options+=(--resolve "$WEB_PROBE_RESOLVE"); fi
  response=$(curl "${options[@]}" --silent --show-error --noproxy '*' --connect-timeout 3 --max-time 10 \
    --output /dev/null --write-out '%{http_code} %{content_type}' "$1" 2>/dev/null) || return 1
  [[ "$response" == "200 $2"* ]]
}

# Anmeldeseite und alle Programmdateien der Oberflaeche muessen mit gueltigem Zertifikat geladen werden.
verify_public_web() { # basis-url
  local base_url="$1" attempt file
  for ((attempt = 1; attempt <= 20; attempt++)); do
    if probe_public_asset "$base_url/dashboard.html" 'text/html'; then break; fi
    if [[ "$attempt" -eq 20 ]]; then echo "Die Oberflaeche antwortet nicht: $base_url/dashboard.html" >&2; return 1; fi
    sleep 3
  done
  while IFS= read -r -d '' file; do
    probe_public_asset "$base_url/${file#"$APP_DIR/web/"}" 'application/javascript' || { echo "Datei der Oberflaeche fehlt: ${file#"$APP_DIR/web/"}" >&2; return 1; }
  done < <(find "$APP_DIR/web" -type f -name '*.js' -print0)
  probe_public_asset "$base_url/style.css" 'text/css' || { echo "Datei der Oberflaeche fehlt: style.css" >&2; return 1; }
}

# Nur HTTPS: geoeffnet wird genau der HTTPS-Port, nie Port 80.
open_firewall_port() { # port
  if command -v ufw >/dev/null 2>&1 && run_root ufw status 2>/dev/null | grep -i '^Status: active' >/dev/null; then
    log "Port $1/tcp in ufw freigeben"; run_root ufw allow "$1/tcp" >/dev/null || true
  fi
  if command -v firewall-cmd >/dev/null 2>&1 && run_root firewall-cmd --state >/dev/null 2>&1; then
    log "Port $1/tcp in firewalld freigeben"
    run_root firewall-cmd --permanent --add-port="$1/tcp" >/dev/null || true
    run_root firewall-cmd --reload >/dev/null || true
  fi
}

print_installation_summary() {
  local reset='' bold='' green='' cyan='' dim='' setup_token
  if [[ -t 1 && "${TERM:-dumb}" != 'dumb' && -z "${NO_COLOR+x}" ]]; then
    reset=$'\033[0m'; bold=$'\033[1m'; green=$'\033[32m'; cyan=$'\033[36m'; dim=$'\033[2m'
  fi
  setup_token=$(grep '^SETUP_TOKEN=' "$ENV_FILE" | cut -d= -f2-)
  printf '\n%s%s%s\n' "$dim" '------------------------------------------------------------------------' "$reset"
  printf '  %s%sTICKET-SYSTEM%s\n' "$bold" "$cyan" "$reset"
  printf '  %s[OK] Installation abgeschlossen%s\n' "$green" "$reset"
  printf '%s%s%s\n' "$dim" '------------------------------------------------------------------------' "$reset"

  printf '\n  %sERSTE EINRICHTUNG%s\n' "$bold" "$reset"
  printf '  1. Im Browser öffnen:  %s%s/setup%s\n' "$cyan" "$PUBLIC_URL" "$reset"
  printf '     Die Zertifikatswarnung ist beim ersten Aufruf normal (selbst signiertes Zertifikat).\n'
  printf '  2. Setup-Token eingeben und das erste Administrator-Konto anlegen:\n'
  printf '     %s%s%s\n' "$bold" "$setup_token" "$reset"
  printf '  3. Eigenen Namen und Zertifikat einstellen: Systemeinstellungen > Adresse & HTTPS.\n'
  if [[ -n "${WEB_PROBE_CA_FILE:-}" && -s "${WEB_PROBE_CA_FILE:-}" ]]; then
    printf '\n  Fingerabdruck des Stammzertifikats (zum Vergleich mit dem Browser):\n  %s\n' \
      "$(openssl x509 -in "$WEB_PROBE_CA_FILE" -noout -fingerprint -sha256 | cut -d= -f2)"
  fi

  if [[ -n "${RECOVERY_KIT_PATH:-}" ]]; then
    printf '\n  %sWIEDERHERSTELLUNGS-KIT (nur jetzt sichtbar)%s\n' "$bold" "$reset"
    printf '  Datei       %s\n' "${RECOVERY_KIT_PATH:-}"
    printf '  Passphrase  %s%s%s\n' "$bold" "${RECOVERY_KIT_PASSPHRASE:-}" "$reset"
    printf '  Ohne Kit und Passphrase lassen sich Datensicherungen nicht einspielen.\n'
    printf '  %sJETZT ERLEDIGEN:%s Datei vom Server herunterladen, getrennt von der\n' "$bold" "$reset"
    printf '  Passphrase aufbewahren und danach auf dem Server löschen:\n'
    printf '    shred -u %s\n' "${RECOVERY_KIT_PATH:-}"
    if [[ "${RECOVERY_KIT_RENEWED:-}" == true ]]; then
      printf '  Das bisherige Kit weiter aufbewahren: Nur damit lassen sich ältere Sicherungen lesen.\n'
    fi
  fi

  printf '\n  %sWENN DIE SEITE NICHT ERREICHBAR IST%s\n' "$bold" "$reset"
  printf '  Firewall von Server, Virtualisierung und Router prüfen: nur HTTPS (Port %s), kein Port 80.\n' "$(public_env_value HTTPS_PORT)"
  printf '  Falsche Adresse oder falsches Zertifikat eingestellt: über die IP-Adresse des Servers\n'
  printf '  anmelden oder zurücksetzen mit: bash %s --reset-address\n' "$REPO_DIR/install/install.sh"

  printf '\n  Verzeichnis    %s\n' "$REPO_DIR"
  printf '  Konfiguration  %s\n' "$ENV_FILE"
  printf '%s%s%s\n\n' "$dim" '------------------------------------------------------------------------' "$reset"
}

# --- Ablauf ------------------------------------------------------------------------------------------
rerun_from_clone_if_needed "$@"

if [[ "$RESET_ADDRESS" == true ]]; then
  [[ -f "$ENV_FILE" ]] || { echo "Keine bestehende Installation gefunden ($ENV_FILE fehlt)." >&2; exit 1; }
  app_cli reset
  compose restart app
  wait_healthy app 60 || exit 1
  printf '\nZurückgesetzt. Die Oberfläche ist erreichbar unter: %s\n' "$(app_cli url)"
  exit 0
fi

ensure_base_packages
ensure_docker
migrate_old_layout

run_root mkdir -p "$SECRETS_DIR" "$TLS_DIR"
run_root chown "$(id -u):$(id -g)" "$CONFIG_DIR" "$SECRETS_DIR" "$CONFIG_DIR/tls" "$TLS_DIR" 2>/dev/null || true
run_root chmod 0755 "$CONFIG_DIR" "$SECRETS_DIR"

if [[ -f "$ENV_FILE" ]]; then
  log "Bestehende Installation gefunden: Schluessel und Einstellungen bleiben erhalten"
else
  log "Schluessel und Zugangsdaten erzeugen"
  # Es gibt noch Daten, aber keine Zugangsdaten dazu: nicht raten, sonst waere die Datenbank unlesbar.
  if run_root docker volume inspect ticket-system_mariadb-data >/dev/null 2>&1; then
    echo "Es gibt bereits eine Datenbank einer frueheren Installation, aber $ENV_FILE fehlt." >&2
    echo "Wiederherstellen: bash $APP_DIR/scripts/restore.sh --with-secrets <kit> <datensicherung>" >&2
    echo "Oder, wenn die alten Daten nicht mehr gebraucht werden: docker volume rm ticket-system_mariadb-data" >&2
    exit 1
  fi
  ( umask 077; cat > "$ENV_FILE" <<ENV
DB_NAME=ticketsystem
DB_USER=ticketapp
DB_PASSWORD=$(openssl rand -base64 32)
DB_ROOT_PASSWORD=$(openssl rand -hex 32)
DB_RUNTIME_USER=ticketapp_rt
DB_RUNTIME_PASSWORD=$(openssl rand -base64 32)
COOKIE_SECRET=$(openssl rand -base64 48)
SETUP_TOKEN=$(openssl rand -hex 32)
INSTALLATION_ID=$(make_uuid)
HTTPS_PORT=443
BIND_ADDRESS=0.0.0.0
ONLINE_UPDATES=setup
ENV
  )
fi
chmod 600 "$ENV_FILE"

if [[ -n "$HTTPS_PORT_ARG" ]]; then set_env_var HTTPS_PORT "$HTTPS_PORT_ARG" "$ENV_FILE"; fi
HTTPS_PORT="$(public_env_value HTTPS_PORT)"; HTTPS_PORT="${HTTPS_PORT:-443}"
set_env_var HTTPS_PORT "$HTTPS_PORT" "$ENV_FILE"
set_env_var SERVER_ADDRESSES "$(server_addresses)" "$ENV_FILE"
set_env_var UPDATE_BRIDGE_HOST_DIR "$UPDATE_BRIDGE_HOST_DIR" "$ENV_FILE"
# Damit die Oberflaeche Server-Befehle mit absolutem Pfad zeigt (funktionieren aus jedem Verzeichnis).
set_env_var HOST_INSTALL_DIR "$REPO_DIR" "$ENV_FILE"
if [[ "$ENABLE_UPDATES" == true ]]; then set_env_var ONLINE_UPDATES true "$ENV_FILE"; fi
if [[ "$DISABLE_UPDATES" == true ]]; then set_env_var ONLINE_UPDATES false "$ENV_FILE"; fi

KEK_PATH="$SECRETS_DIR/app.kek"
if [[ ! -f "$KEK_PATH" ]]; then
  if run_root docker volume inspect ticket-system_mariadb-data >/dev/null 2>&1; then
    echo "Der Schluessel $KEK_PATH fehlt, obwohl es bereits Daten gibt. Ohne ihn sind sie nicht lesbar." >&2
    echo "Bitte aus dem Wiederherstellungs-Kit zurueckholen (app/scripts/restore.sh --with-secrets). Nichts wurde geaendert." >&2
    exit 1
  fi
  ( umask 077; printf '1:%s\n' "$(openssl rand -base64 32)" > "$KEK_PATH" )
  chmod 600 "$KEK_PATH"
fi
run_root chown 10001 "$KEK_PATH"

# Schluessel fuer die Dateiverschluesselung von MariaDB (Review 11/2026, Punkt 7). Format nach
# MariaDB-Dokumentation: "<id>;<hex>" je Zeile, mit einem zufaelligen Dateischluessel verschluesselt.
DB_ENC_DIR="$SECRETS_DIR/mariadb-encryption"
if ! run_root test -f "$DB_ENC_DIR/keyfile.enc" || ! run_root test -f "$DB_ENC_DIR/keyfile.key"; then
  run_root install -d -m 0700 "$DB_ENC_DIR"
  ( umask 077
    openssl rand -hex 64 | run_root tee "$DB_ENC_DIR/keyfile.key" >/dev/null
    printf '1;%s\n2;%s\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" \
      | run_root openssl enc -aes-256-cbc -md sha1 -pass "file:$DB_ENC_DIR/keyfile.key" -out "$DB_ENC_DIR/keyfile.enc" )
fi
# Lesbar nur fuer den Benutzer "mysql" (uid 999) im MariaDB-Container.
run_root chown -R 999:999 "$DB_ENC_DIR"
run_root chmod 0500 "$DB_ENC_DIR"
run_root chmod 0400 "$DB_ENC_DIR/keyfile.key" "$DB_ENC_DIR/keyfile.enc"

if [[ ! -f "$TLS_DIR/ca.pem" || ! -f "$TLS_DIR/server-cert.pem" ]]; then
  log "Zertifikate fuer die verschluesselte Datenbankverbindung erzeugen"
  openssl genrsa -out "$TLS_DIR/ca-key.pem" 4096 >/dev/null 2>&1
  openssl req -x509 -new -nodes -key "$TLS_DIR/ca-key.pem" -sha256 -days 3650 -subj "/CN=TicketSystem-Internal-CA" -out "$TLS_DIR/ca.pem" >/dev/null 2>&1
  openssl genrsa -out "$TLS_DIR/server-key.pem" 2048 >/dev/null 2>&1
  openssl req -new -key "$TLS_DIR/server-key.pem" -subj "/CN=mariadb" -out "$TLS_DIR/server.csr" >/dev/null 2>&1
  openssl x509 -req -in "$TLS_DIR/server.csr" -CA "$TLS_DIR/ca.pem" -CAkey "$TLS_DIR/ca-key.pem" -CAcreateserial \
    -out "$TLS_DIR/server-cert.pem" -days 3650 -sha256 >/dev/null 2>&1
  rm -f "$TLS_DIR/server.csr"
  chmod 600 "$TLS_DIR/ca-key.pem" "$TLS_DIR/server-key.pem"
  chmod 644 "$TLS_DIR/ca.pem" "$TLS_DIR/server-cert.pem"
fi
run_root chown 999 "$TLS_DIR/ca-key.pem" "$TLS_DIR/server-key.pem"

ensure_update_bridge

log "Ticketsystem bauen (beim ersten Mal einige Minuten)"
set_env_var APP_COMMIT "$(git -C "$REPO_DIR" -c safe.directory="$REPO_DIR" rev-parse HEAD 2>/dev/null || echo unknown)" "$ENV_FILE"
set_env_var APP_BUILT_AT "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$ENV_FILE"
sed -i '/^PACKAGES_MONTH=/d' "$ENV_FILE"
set_env_var PACKAGES_STAMP "$(date -u +%Y-%m-%d)" "$ENV_FILE"
compose build app
# Frische Sicherheitsupdates auch dann, wenn der Upstream-Digest unveraendert ist.
compose build --no-cache mariadb

# Sicherungsschluessel: der oeffentliche bleibt auf dem Server, der private nur im
# Wiederherstellungs-Kit (Review 11/2026, Punkt 4).
BACKUP_RECIPIENT="$SECRETS_DIR/backup-recipient.asc"
BACKUP_RECIPIENT_PQ="$SECRETS_DIR/backup-recipient-pq.pem"
BACKUP_SIGNING_KEY="$SECRETS_DIR/backup-signing-pq.key"
create_backup_keys() { # --init-keys | --renew-keys
  RECOVERY_KIT_PASSPHRASE="$(openssl rand -base64 30 | tr -d '/+=' | cut -c1-32)"
  export BACKUP_KIT_PASSPHRASE="$RECOVERY_KIT_PASSPHRASE"
  RECOVERY_KIT_PATH="$(run_root_keep_env BACKUP_KIT_PASSPHRASE bash "$APP_DIR/scripts/backup.sh" "$1" | sed -n 's/^==> Wiederherstellungs-Kit: //p')"
  unset BACKUP_KIT_PASSPHRASE
}
# Vom Ticketsystem erzeugt, nicht mit --backup-public-key vorgegeben?
generated_backup_key() {
  run_root cat "$BACKUP_RECIPIENT" | gpg --batch --with-colons --import-options show-only --import 2>/dev/null | grep 'backup@ticket-system\.invalid' >/dev/null
}
if [[ -n "$BACKUP_PUBLIC_KEY_ARG" ]]; then
  log "Eigenen Sicherungsschluessel verwenden"
  sed -n '/BEGIN PGP PUBLIC KEY BLOCK/,/END PGP PUBLIC KEY BLOCK/p' "$BACKUP_PUBLIC_KEY_ARG" | run_root tee "$BACKUP_RECIPIENT" >/dev/null
  run_root test -s "$BACKUP_RECIPIENT" || { run_root rm -f "$BACKUP_RECIPIENT"; echo "$BACKUP_PUBLIC_KEY_ARG enthaelt keinen oeffentlichen OpenPGP-Schluessel (ASCII-Format)." >&2; exit 1; }
  run_root chmod 0644 "$BACKUP_RECIPIENT"
  if grep -q 'BEGIN PUBLIC KEY' "$BACKUP_PUBLIC_KEY_ARG"; then
    sed -n '/BEGIN PUBLIC KEY/,/END PUBLIC KEY/p' "$BACKUP_PUBLIC_KEY_ARG" | run_root tee "$BACKUP_RECIPIENT_PQ" >/dev/null
    run_root chmod 0644 "$BACKUP_RECIPIENT_PQ"
  else
    run_root rm -f "$BACKUP_RECIPIENT_PQ"
    warn "Die Datei enthaelt keinen quantensicheren Schluessel (ML-KEM-1024). Sicherungen sind damit nur klassisch verschluesselt."
  fi
elif [[ ! -f "$BACKUP_RECIPIENT" ]]; then
  log "Sicherungsschluessel und Wiederherstellungs-Kit erzeugen"
  create_backup_keys --init-keys
elif { ! run_root test -f "$BACKUP_RECIPIENT_PQ" || ! run_root test -f "$BACKUP_SIGNING_KEY"; } && generated_backup_key; then
  log "Sicherungsschluessel auf quantensichere Verschluesselung und Signatur umstellen (neues Wiederherstellungs-Kit)"
  create_backup_keys --renew-keys
  RECOVERY_KIT_RENEWED=true
fi
# Eigener Sicherungsschluessel: Der zum Signieren entsteht trotzdem hier, er gehoert zum Server.
if ! run_root test -f "$BACKUP_SIGNING_KEY"; then run_root bash "$APP_DIR/scripts/backup.sh" --signing-key; fi
if [[ -z "$RECOVERY_KIT_PATH" || "$RECOVERY_KIT_RENEWED" == true ]] && compose ps mariadb --format json 2>/dev/null | grep '"Health":"healthy"' >/dev/null; then
  log "Datensicherung vor der Aenderung"
  backup_result=0
  run_root bash "$APP_DIR/scripts/backup.sh" || backup_result=$?
  # 3: lokal gesichert, nur die externe Kopie ist fehlgeschlagen.
  [[ "$backup_result" == 0 || "$backup_result" == 3 ]] || { echo "Datensicherung fehlgeschlagen -- nichts wurde geaendert." >&2; exit 1; }
fi

log "Datenbank starten"
# --remove-orphans entfernt auch die zusaetzlichen Container frueherer Versionen.
compose up -d --remove-orphans mariadb
wait_healthy mariadb 40 || exit 1
run_root sh "$APP_DIR/scripts/provision-db.sh" "$REPO_DIR"

log "Datenbankschema abgleichen (vorhandene Daten bleiben erhalten)"
compose stop --timeout 30 app
# Das volle Datenbankkonto steht nie in der Umgebung des laufenden Containers, nur hier kurz per stdin.
printf '%s\n%s\n' "$(public_env_value DB_USER)" "$(public_env_value DB_PASSWORD)" \
  | compose run --rm --no-deps -T --user 10001:10001 app sh -c \
    'set -eu; IFS= read -r DB_USER; IFS= read -r DB_PASSWORD; export DB_USER DB_PASSWORD; exec node dist/cli/schema.js'

log "Ticketsystem starten"
open_firewall_port "$HTTPS_PORT"
compose up -d --force-recreate --remove-orphans app
wait_healthy app 60 || exit 1
if grep -Eq '^ONLINE_UPDATES=(true|setup)$' "$ENV_FILE"; then install_host_updater; else remove_host_updater; fi
install_backup_timer
install_refresh_timer

log "Webseite pruefen"
WEB_PROBE_CA_FILE="$CONFIG_DIR/tls/ticket-system-ca.crt"
app_cli ca > "$WEB_PROBE_CA_FILE"
BIND="$(public_env_value BIND_ADDRESS)"; if [[ -z "$BIND" || "$BIND" == 0.0.0.0 ]]; then BIND=127.0.0.1; fi
WEB_PROBE_RESOLVE="localhost:$HTTPS_PORT:$BIND"
if ! verify_public_web "https://localhost:$HTTPS_PORT"; then
  echo "Protokoll anzeigen: docker compose -f '$COMPOSE_FILE' --env-file '$ENV_FILE' logs --tail=100 app" >&2
  exit 1
fi
PUBLIC_URL="$(app_cli url)"
print_installation_summary
