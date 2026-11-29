#!/usr/bin/env bash
# The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
# Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
# The Original Code is Ticket-System-web.
# The Original Developer is the Initial Developer: U:Bodigat.
# The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026 U:Bodigat. All Rights Reserved.
# Contributors: see CONTRIBUTORS.md and CHANGES.md.
# One-command installer for the ticket system.
# Works in two modes:
# 1. Inside a cloned repository: configure secrets, TLS and Docker stack.
# 2. As downloaded standalone script: install base packages, clone repository, re-run from clone.
set -euo pipefail

REPO_URL="${REPO_URL:-https://github.com/ubodigat/Ticket-System-web.git}"
INSTALL_MANIFEST_SHA256="${INSTALL_MANIFEST_SHA256:-}"
# Vertrauensanker (Review 11/2026, Punkt 6): Installation eines signierten Release-Tags. Der
# Fingerabdruck des Signaturschluessels wird an einer zweiten, vom Repository unabhaengigen Stelle
# veroeffentlicht und hier uebergeben -- ein kompromittiertes Repository allein reicht dann nicht.
INSTALL_REF="${INSTALL_REF:-}"
INSTALL_SIGNER_FINGERPRINT="${INSTALL_SIGNER_FINGERPRINT:-}"
INSTALL_DIR="${INSTALL_DIR:-/opt/ticket-system}"
DEV_MODE=false
ASSUME_YES=true
ENABLE_UPDATES=false
DISABLE_UPDATES=false
ENABLE_ANTIVIRUS=false
ENABLE_OFFICE_VIEWER=false
PUBLIC_DOMAIN_ARG=""
ACME_EMAIL_ARG=""
TLS_MODE_ARG=""
WEB_ONLY=false
OFFICE_DOMAIN_ARG=""
BACKUP_PUBLIC_KEY_ARG=""
RECOVERY_KIT_PATH=""
RECOVERY_KIT_PASSPHRASE=""
# Betriebsart der Webseite: direct (Caddy holt das Zertifikat selbst), proxy (vorgeschalteter Reverse
# Proxy beendet HTTPS) oder tunnel (Cloudflare Zero-Trust-Tunnel, keine eingehenden Ports).
WEB_MODE_ARG=""
TRUSTED_PROXY_ARG=""
HTTP_PORT_ARG=""
TUNNEL_TOKEN_FILE_ARG=""

for arg in "$@"; do
  case "$arg" in
    --dev) DEV_MODE=true ;;
    --no-assume-yes) ASSUME_YES=false ;;
    --enable-updates) ENABLE_UPDATES=true ;;
    --disable-updates) DISABLE_UPDATES=true ;;
    --enable-antivirus) ENABLE_ANTIVIRUS=true ;;
    --enable-office-viewer) ENABLE_OFFICE_VIEWER=true ;;
    --domain=*) PUBLIC_DOMAIN_ARG="${arg#--domain=}" ;;
    --acme-email=*) ACME_EMAIL_ARG="${arg#--acme-email=}" ;;
    --tls=*) TLS_MODE_ARG="${arg#--tls=}" ;;
    --web-only) WEB_ONLY=true ;;
    --office-domain=*) OFFICE_DOMAIN_ARG="${arg#--office-domain=}" ;;
    --backup-public-key=*) BACKUP_PUBLIC_KEY_ARG="${arg#--backup-public-key=}" ;;
    --web-mode=*) WEB_MODE_ARG="${arg#--web-mode=}" ;;
    --trusted-proxy=*) TRUSTED_PROXY_ARG="${arg#--trusted-proxy=}" ;;
    --http-port=*) HTTP_PORT_ARG="${arg#--http-port=}" ;;
    --tunnel-token-file=*) TUNNEL_TOKEN_FILE_ARG="${arg#--tunnel-token-file=}" ;;
    *) echo "Unknown option: $arg" >&2; exit 1 ;;
  esac
done
if [[ -n "$WEB_MODE_ARG" && "$WEB_MODE_ARG" != direct && "$WEB_MODE_ARG" != proxy && "$WEB_MODE_ARG" != tunnel ]]; then
  echo "--web-mode must be direct, proxy or tunnel." >&2; exit 1
fi
if [[ "$ENABLE_UPDATES" == "true" && "$DISABLE_UPDATES" == "true" ]]; then
  echo "--enable-updates and --disable-updates cannot be combined." >&2
  exit 1
fi
if [[ -n "$TLS_MODE_ARG" && "$TLS_MODE_ARG" != internal && "$TLS_MODE_ARG" != acme && "$TLS_MODE_ARG" != auto ]]; then
  echo "--tls must be internal, acme or auto." >&2; exit 1
fi
if [[ "$WEB_ONLY" == true && ( "$ENABLE_UPDATES" == true || "$DISABLE_UPDATES" == true || "$ENABLE_ANTIVIRUS" == true || "$ENABLE_OFFICE_VIEWER" == true || -n "$OFFICE_DOMAIN_ARG" || -n "$BACKUP_PUBLIC_KEY_ARG" ) ]]; then
  echo "--web-only configures the existing website only; do not combine it with installation options." >&2; exit 1
fi

if [[ -n "${BASH_SOURCE[0]:-}" ]]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
else
  SCRIPT_DIR="$PWD"
fi

log() {
  printf '\n==> %s\n' "$1"
}

warn() {
  printf '\nWARN: %s\n' "$1" >&2
}

print_installation_summary() {
  local reset='' bold='' green='' cyan='' dim='' setup_token
  if [[ -t 1 && "${TERM:-dumb}" != 'dumb' && -z "${NO_COLOR+x}" ]]; then
    reset=$'\033[0m'
    bold=$'\033[1m'
    green=$'\033[32m'
    cyan=$'\033[36m'
    dim=$'\033[2m'
  fi
  setup_token=$(grep '^SETUP_TOKEN=' "$ENV_FILE" | cut -d= -f2-)
  printf '\n%s%s%s\n' "$dim" '------------------------------------------------------------------------' "$reset"
  printf '  %s%sTICKET-SYSTEM%s\n' "$bold" "$cyan" "$reset"
  printf '  %s[OK] Installation abgeschlossen%s\n' "$green" "$reset"
  printf '  Container und lokale Webdateien erfolgreich geprüft.\n'
  printf '%s%s%s\n' "$dim" '------------------------------------------------------------------------' "$reset"

  printf '\n  %sZUGANG%s\n' "$bold" "$reset"
  printf '  Portal    %s%s%s\n' "$cyan" "$PUBLIC_URL" "$reset"
  printf '  Setup     %s%s/setup%s\n' "$cyan" "$PUBLIC_URL" "$reset"

  printf '\n  %sERSTE EINRICHTUNG%s\n' "$bold" "$reset"
  printf '  1. Setup-Adresse im Browser öffnen.\n'
  printf '  2. Setup-Token eingeben und das erste Superadmin-Konto anlegen.\n'
  printf '\n  Setup-Token (vertraulich):\n'
  printf '  %s%s%s\n' "$bold" "$setup_token" "$reset"
  printf '  Bis zum Abschluss der Einrichtung geheim halten.\n'

  if [[ -n "${RECOVERY_KIT_PATH:-}" ]]; then
    printf '\n  %sWIEDERHERSTELLUNGS-KIT (nur jetzt sichtbar)%s\n' "$bold" "$reset"
    printf '  Datei       %s\n' "${RECOVERY_KIT_PATH:-}"
    printf '  Passphrase  %s%s%s\n' "$bold" "${RECOVERY_KIT_PASSPHRASE:-}" "$reset"
    printf '  Ohne Kit und Passphrase lassen sich Datensicherungen nicht einspielen.\n'
    printf '  %sJETZT ERLEDIGEN:%s Datei vom Server herunterladen, getrennt von der\n' "$bold" "$reset"
    printf '  Passphrase aufbewahren und danach auf dem Server löschen:\n'
    printf '    shred -u %s\n' "${RECOVERY_KIT_PATH:-}"
    printf '  Solange das Kit auf dem Server liegt, warnt die Oberfläche (Info & Updates).\n'
  fi

  if [[ "$(public_env_value WEB_MODE)" == proxy || "$(public_env_value WEB_MODE)" == tunnel ]]; then
    printf '\n  %sVORGESCHALTETER DIENST%s\n' "$bold" "$reset"
    print_upstream_hints
    printf '\n  %sINSTALLATIONSPFADE%s\n' "$bold" "$reset"
    printf '  Verzeichnis    %s\n' "$SCRIPT_DIR"
    printf '  Konfiguration  %s\n' "$ENV_FILE"
    printf '%s%s%s\n\n' "$dim" '------------------------------------------------------------------------' "$reset"
    return 0
  fi

  printf '\n  %sBEI VERBINDUNGSPROBLEMEN%s\n' "$bold" "$reset"
  printf '  Die vollständige HTTPS-Adresse verwenden, nicht nur die IP.\n'
  printf '  Firewall auf Server, Virtualisierungs-Host und Router prüfen (Ports 80/443\n'
  printf '  bzw. die in der Konfiguration festgelegten Ports).\n'
  printf '\n  Auf Server und Arbeitsplatz testen:\n'
  printf '    curl -k -I %s/index.html\n' "$PUBLIC_URL"
  printf '\n  Bei internen Zertifikaten die Caddy-CA auf den Endgeräten\n'
  printf '  als vertrauenswürdig installieren. -k überspringt nur im\n'
  printf '  Diagnosebefehl die Zertifikatsprüfung.\n'
  printf '  /health ist öffentlich absichtlich gesperrt (404).\n'
  if [[ -n "${WEB_PROBE_CA_FILE:-}" ]]; then
    printf '  Öffentliches CA-Zertifikat: %s\n' "$WEB_PROBE_CA_FILE"
    openssl x509 -in "$WEB_PROBE_CA_FILE" -noout -fingerprint -sha256
  fi

  printf '\n  %sINSTALLATIONSPFADE%s\n' "$bold" "$reset"
  printf '  Verzeichnis    %s\n' "$SCRIPT_DIR"
  printf '  Konfiguration  %s\n' "$ENV_FILE"
  printf '%s%s%s\n\n' "$dim" '------------------------------------------------------------------------' "$reset"
}

probe_public_asset() {
  local response
  local tls_options=() resolve_options=()
  if [[ -n "${WEB_PROBE_CA_FILE:-}" ]]; then tls_options=(--cacert "$WEB_PROBE_CA_FILE"); fi
  if [[ -n "${WEB_PROBE_RESOLVE:-}" ]]; then resolve_options=(--resolve "$WEB_PROBE_RESOLVE"); fi
  # Check certificate trust AND the hostname. Internal TLS uses the exported public Caddy CA.
  response=$(curl "${tls_options[@]}" "${resolve_options[@]}" --silent --show-error --noproxy '*' --connect-timeout 3 --max-time 10 \
    --output /dev/null --write-out '%{http_code} %{content_type}' "$1" 2>/dev/null) || return 1
  [[ "$response" == "200 $2"* ]]
}

verify_public_web() {
  local base_url="$1" attempt file
  for ((attempt = 1; attempt <= 20; attempt++)); do
    if probe_public_asset "${base_url}/index.html" 'text/html'; then break; fi
    if [[ "$attempt" -eq 20 ]]; then
      echo "Public login page is not ready: ${base_url}/index.html" >&2
      return 1
    fi
    sleep 3
  done
  for file in script.js vendor/lucide.min.js; do
    if ! probe_public_asset "${base_url}/${file}" 'application/javascript'; then
      echo "Required JavaScript asset unavailable: ${base_url}/${file}" >&2
      return 1
    fi
  done
  for file in "$SCRIPT_DIR"/js/*.js; do
    [[ -f "$file" ]] || continue
    if ! probe_public_asset "${base_url}/js/${file##*/}" 'application/javascript'; then
      echo "Required frontend module unavailable: ${base_url}/js/${file##*/}" >&2
      return 1
    fi
  done
  probe_public_asset "${base_url}/style.css" 'text/css' || {
    echo "Required stylesheet unavailable: ${base_url}/style.css" >&2
    return 1
  }
}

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

# Wie run_root, reicht aber genau eine Umgebungsvariable durch (sudo verwirft sie sonst) --
# Geheimnisse landen so nie in der Prozessliste.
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

apt_install() {
  if [[ "$ASSUME_YES" == "true" ]]; then
    run_root apt-get install -y "$@"
  else
    run_root apt-get install "$@"
  fi
}

ensure_apt_system() {
  if ! command -v apt-get >/dev/null 2>&1; then
    echo "Automatic bootstrap currently supports Debian/Ubuntu systems with apt-get." >&2
    echo "Manual path: install git, docker, docker compose and openssl, then run ./install.sh." >&2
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

detect_primary_ip() {
  local ip
  ip="$(hostname -I 2>/dev/null | awk '{print $1}')"
  printf '%s\n' "${ip:-localhost}"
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

# Security-Audit N-3: In-App-Updates laufen ueber den Host-Dienst ops/host-updater (systemd) statt
# ueber einen Container mit Docker-Socket. App (uid 10001) und Host tauschen sich nur ueber dieses
# Verzeichnis aus: requests/ gehoert der App, state/ und work/ gehoeren root.
UPDATE_BRIDGE_HOST_DIR=/var/lib/ticket-system-update
ensure_update_bridge() {
  run_root mkdir -p "$UPDATE_BRIDGE_HOST_DIR/requests" "$UPDATE_BRIDGE_HOST_DIR/state" "$UPDATE_BRIDGE_HOST_DIR/work"
  run_root chown root:root "$UPDATE_BRIDGE_HOST_DIR" "$UPDATE_BRIDGE_HOST_DIR/state" "$UPDATE_BRIDGE_HOST_DIR/work"
  run_root chmod 0755 "$UPDATE_BRIDGE_HOST_DIR" "$UPDATE_BRIDGE_HOST_DIR/state"
  run_root chmod 0700 "$UPDATE_BRIDGE_HOST_DIR/work"
  run_root chown 10001:10001 "$UPDATE_BRIDGE_HOST_DIR/requests"
  run_root chmod 0700 "$UPDATE_BRIDGE_HOST_DIR/requests"
}

# Security-Audit R-14: lief die Installation ueber einen signierten Release-Tag, gilt derselbe (per
# Fingerabdruck gepruefte) Schluessel auch fuer Online-Updates -- ohne manuelles Hinterlegen.
trust_release_key_for_updates() {
  local key="$SCRIPT_DIR/ops/release-signing-key.asc"
  [[ -n "$INSTALL_REF" && -f "$key" ]] || return 0
  release_key_matches "$key" || { echo "Release-Schluessel passt nicht zum Fingerabdruck -- nicht fuer Online-Updates hinterlegt." >&2; return 1; }
  run_root env GNUPGHOME=/etc/ticket-system-updater/keys gpg --batch --quiet --import "$key"
  log "Release signing key $INSTALL_SIGNER_FINGERPRINT trusted for online updates"
}

install_host_updater() {
  if ! command -v systemctl >/dev/null 2>&1; then
    echo "In-App-Updates benoetigen systemd auf dem Host (Host-Updater)." >&2
    exit 1
  fi
  ensure_update_bridge
  run_root install -d -m 0700 /etc/ticket-system-updater /etc/ticket-system-updater/keys
  if [[ -d "$COMPOSE_DIR/update-keys" ]]; then
    run_root cp -a "$COMPOSE_DIR/update-keys/." /etc/ticket-system-updater/keys/
  fi
  trust_release_key_for_updates
  run_root install -d -m 0755 /usr/local/libexec
  run_root install -m 0755 "$SCRIPT_DIR/ops/host-updater/ticket-system-updater.sh" /usr/local/libexec/ticket-system-updater
  printf 'REPO_DIR=%q\nBRIDGE_DIR=%q\nUPDATE_BRANCH=main\nALLOW_MAIN_DEPLOY=true\nKEY_DIR=/etc/ticket-system-updater/keys\n' \
    "$SCRIPT_DIR" "$UPDATE_BRIDGE_HOST_DIR" | run_root tee /etc/ticket-system-updater.conf >/dev/null
  run_root chmod 0600 /etc/ticket-system-updater.conf
  run_root install -m 0644 "$SCRIPT_DIR/ops/host-updater/ticket-system-updater.service" /etc/systemd/system/ticket-system-updater.service
  run_root install -m 0644 "$SCRIPT_DIR/ops/host-updater/ticket-system-updater.path" /etc/systemd/system/ticket-system-updater.path
  run_root systemctl daemon-reload
  run_root systemctl enable --now ticket-system-updater.path
  printf 'enabled=1\n' | run_root tee "$UPDATE_BRIDGE_HOST_DIR/state/agent.env" >/dev/null
}

# Taegliche, verschluesselte Datensicherung (systemd-Timer).
install_backup_timer() {
  command -v systemctl >/dev/null 2>&1 || { warn "systemd not found -- schedule 'bash ops/docker/backup.sh' yourself (e.g. cron)."; return 0; }
  sed "s#@REPO_DIR@#$SCRIPT_DIR#g" "$SCRIPT_DIR/ops/docker/ticket-system-backup.service" | run_root tee /etc/systemd/system/ticket-system-backup.service >/dev/null
  run_root install -m 0644 "$SCRIPT_DIR/ops/docker/ticket-system-backup.timer" /etc/systemd/system/ticket-system-backup.timer
  run_root systemctl daemon-reload
  run_root systemctl enable --now ticket-system-backup.timer >/dev/null
}

remove_host_updater() {
  if command -v systemctl >/dev/null 2>&1; then
    run_root systemctl disable --now ticket-system-updater.path >/dev/null 2>&1 || true
    run_root rm -f /etc/systemd/system/ticket-system-updater.path /etc/systemd/system/ticket-system-updater.service
    run_root systemctl daemon-reload >/dev/null 2>&1 || true
  fi
  run_root rm -f /usr/local/libexec/ticket-system-updater /etc/ticket-system-updater.conf "$UPDATE_BRIDGE_HOST_DIR/state/agent.env"
  run_root find "$UPDATE_BRIDGE_HOST_DIR/requests" -mindepth 1 -delete 2>/dev/null || true
}

# Frueherer Updater-Container (root + Docker-Socket) aus aelteren Versionen entfernen.
remove_legacy_updater_container() {
  local ids
  ids="$(run_root docker ps -aq --filter 'label=com.docker.compose.project=ticket-system' --filter 'label=com.docker.compose.service=updater' 2>/dev/null || true)"
  if [[ -n "$ids" ]]; then
    # shellcheck disable=SC2086
    run_root docker rm -f $ids >/dev/null
  fi
}

public_env_value() {
  awk -v prefix="$1=" 'index($0, prefix) == 1 { value=substr($0, length(prefix)+1) } END { print value }' "$ENV_FILE"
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

valid_public_host() {
  local host="$1"
  [[ ${#host} -le 253 ]] || return 1
  if [[ "$host" =~ ^[0-9.]+$ ]]; then valid_ipv4 "$host"; return; fi
  [[ "$host" =~ ^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$ ]]
}

# Absender, dem Caddy im Proxy-Betrieb vertraut: genau eine IPv4-Adresse oder ein Netz von /16 bis /32.
# Breitere Netze wuerden zu vielen Geraeten erlauben, den Proxy zu umgehen und Client-Adressen vorzutaeuschen.
valid_proxy_cidr() {
  local address="${1%/*}" prefix=32
  [[ "$1" == */* ]] && prefix="${1#*/}"
  valid_ipv4 "$address" || return 1
  [[ "$prefix" =~ ^[0-9]{1,2}$ ]] && ((10#$prefix >= 16 && 10#$prefix <= 32)) || return 1
  [[ "$address" != 0.* && "$address" != 127.* && "$address" != 255.* ]]
}

# Erste Adresse eines IPv4-Netzes "a.b.c.d/n" plus eins (Gateway des Docker-Netzes) als /32.
subnet_gateway_cidr() {
  local subnet="$1" address prefix a b c d value mask
  address="${subnet%/*}"; prefix="${subnet#*/}"
  valid_ipv4 "$address" && [[ "$prefix" =~ ^[0-9]{1,2}$ ]] && ((10#$prefix >= 8 && 10#$prefix <= 30)) || return 1
  IFS=. read -r a b c d <<<"$address"
  mask=$(( (0xFFFFFFFF << (32 - 10#$prefix)) & 0xFFFFFFFF ))
  value=$(( ((10#$a << 24 | 10#$b << 16 | 10#$c << 8 | 10#$d) & mask) + 1 ))
  printf '%d.%d.%d.%d/32\n' $((value >> 24 & 255)) $((value >> 16 & 255)) $((value >> 8 & 255)) $((value & 255))
}

ensure_public_env_defaults() {
  local domain email mode http_port https_port bind stored_policy requested web_mode stored_web_mode trusted
  domain="${PUBLIC_DOMAIN_ARG:-$(public_env_value PUBLIC_DOMAIN)}"
  if [[ -z "$domain" || ( -z "${PUBLIC_DOMAIN_ARG:-}" && ( "$domain" == localhost || "$domain" == 127.0.0.1 ) ) ]]; then domain="$(detect_primary_ip)"; fi
  domain="${domain,,}"; domain="${domain%.}"
  email="${ACME_EMAIL_ARG:-$(public_env_value ACME_EMAIL)}"
  email="${email:-admin@example.invalid}"
  http_port="${HTTP_PORT_ARG:-${HTTP_PORT:-$(public_env_value HTTP_PORT)}}"; http_port="${http_port:-80}"
  https_port="${HTTPS_PORT:-$(public_env_value HTTPS_PORT)}"; https_port="${https_port:-443}"
  bind="${BIND_ADDRESS:-$(public_env_value BIND_ADDRESS)}"; bind="${bind:-0.0.0.0}"
  stored_web_mode="$(public_env_value WEB_MODE)"
  web_mode="${WEB_MODE_ARG:-${stored_web_mode:-direct}}"
  if ! valid_public_host "$domain"; then echo "PUBLIC_DOMAIN must be a bare DNS name or IPv4 address, without scheme, port or path." >&2; return 1; fi
  if [[ ! "$email" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,63}$ ]]; then echo "Invalid ACME_EMAIL." >&2; return 1; fi
  local port
  for port in "$http_port" "$https_port"; do
    if [[ ! "$port" =~ ^[1-9][0-9]{0,4}$ ]] || ((10#$port > 65535)); then echo "HTTP_PORT/HTTPS_PORT must be between 1 and 65535." >&2; return 1; fi
  done
  if [[ "$http_port" == "$https_port" ]]; then echo "HTTP_PORT and HTTPS_PORT must differ." >&2; return 1; fi
  if ! valid_ipv4 "$bind" && [[ ! "$bind" =~ ^\[[0-9a-fA-F:]+\]$ ]]; then echo "Invalid BIND_ADDRESS (IPv4 or bracketed IPv6 required)." >&2; return 1; fi
  if [[ "$web_mode" != direct && "$web_mode" != proxy && "$web_mode" != tunnel ]]; then echo "Invalid WEB_MODE: choose direct, proxy or tunnel." >&2; return 1; fi
  if [[ -n "${TRUSTED_PROXY_ARG:-}" && "$web_mode" != proxy ]]; then echo "--trusted-proxy is only used with --web-mode=proxy." >&2; return 1; fi
  if [[ "$web_mode" != direct ]]; then
    # Reverse Proxy und Tunnel beenden HTTPS selbst; Caddy spricht dann nur noch HTTP mit genau diesem Dienst.
    if [[ "${DEV_MODE:-false}" == true || "$domain" == localhost ]] || valid_ipv4 "$domain"; then
      echo "--web-mode=$web_mode needs a DNS name, e.g. --domain=support.example.com (no IP address)." >&2; return 1
    fi
    if [[ -n "${TLS_MODE_ARG:-}" || -n "${ACME_EMAIL_ARG:-}" ]]; then
      echo "--tls and --acme-email only apply to --web-mode=direct; with --web-mode=$web_mode the reverse proxy or tunnel provides the certificate." >&2; return 1
    fi
    if [[ "$web_mode" == proxy ]]; then
      trusted="${TRUSTED_PROXY_ARG:-}"
      if [[ -z "$trusted" && "$stored_web_mode" == proxy ]]; then trusted="$(public_env_value UPSTREAM_PROXY_CIDR)"; fi
      if [[ -z "$trusted" ]]; then echo "--web-mode=proxy needs --trusted-proxy=<IPv4 address of the reverse proxy> (or 'local' if it runs directly on this server)." >&2; return 1; fi
      if [[ "$trusted" == local ]]; then
        # Verbindungen vom Server selbst kommen ueber das Gateway des Docker-Netzes "edge" bei Caddy an.
        trusted="$(subnet_gateway_cidr "${EDGE_SUBNET:-$(public_env_value EDGE_SUBNET)}" 2>/dev/null || subnet_gateway_cidr 172.30.250.0/24)"
      fi
      if ! valid_proxy_cidr "$trusted"; then echo "Invalid --trusted-proxy: use one IPv4 address or network between /16 and /32 (not 0.x, 127.x), or 'local'." >&2; return 1; fi
      [[ "$trusted" == */* ]] || trusted="$trusted/32"
    else
      trusted="${TUNNEL_SUBNET:-$(public_env_value TUNNEL_SUBNET)}"; trusted="${trusted:-172.30.251.0/24}"
      if ! valid_proxy_cidr "$trusted"; then echo "Invalid TUNNEL_SUBNET." >&2; return 1; fi
      # Der Tunnel braucht keine eingehenden Ports: Caddy nur noch lokal binden.
      bind=127.0.0.1
    fi
    if [[ "$web_mode" == proxy && "$stored_web_mode" == tunnel && -z "${BIND_ADDRESS:-}" && "$bind" == 127.0.0.1 ]]; then bind=0.0.0.0; fi
    set_env_var PUBLIC_DOMAIN "$domain" "$ENV_FILE"
    set_env_var HTTP_PORT "$http_port" "$ENV_FILE"
    set_env_var HTTPS_PORT "$https_port" "$ENV_FILE"
    set_env_var BIND_ADDRESS "$bind" "$ENV_FILE"
    set_env_var WEB_MODE "$web_mode" "$ENV_FILE"
    set_env_var CADDY_SITE_MODE proxy "$ENV_FILE"
    set_env_var UPSTREAM_PROXY_CIDR "$trusted" "$ENV_FILE"
    # Der Browser sieht immer https://<domain> auf Port 443 des Proxys bzw. von Cloudflare.
    set_env_var PUBLIC_URL "https://$domain" "$ENV_FILE"
    if [[ "$web_mode" == proxy ]]; then
      log "Reverse proxy mode for $domain: forward https://$domain to http://<this server>:$http_port. Only $trusted is accepted."
    else
      log "Zero Trust tunnel mode for $domain: route the public hostname to http://caddy:80 in the tunnel configuration. No inbound ports are needed."
    fi
    return 0
  fi
  # Rueckkehr in den Direktbetrieb nach einem Tunnel: wieder auf allen Adressen lauschen.
  if [[ "$stored_web_mode" == tunnel && -z "${BIND_ADDRESS:-}" && "$bind" == 127.0.0.1 ]]; then bind=0.0.0.0; fi
  requested="${TLS_MODE_ARG:-}"
  mode="$requested"
  stored_policy="$(public_env_value TLS_POLICY)"
  if [[ -z "$mode" ]]; then
    # An explicitly supplied ACME email requests public certificates; otherwise preserve the existing mode.
    if [[ -n "${ACME_EMAIL_ARG:-}" ]]; then mode=auto; else mode="$(public_env_value TLS_MODE)"; fi
    if [[ -z "$mode" ]]; then
      if [[ "$stored_policy" == internal ]]; then mode=internal
      elif [[ -n "$stored_policy" ]]; then mode=acme
      else mode=auto; fi
    fi
  fi
  if [[ "$mode" != internal && "$mode" != acme && "$mode" != auto ]]; then echo "Invalid TLS_MODE: choose internal or acme." >&2; return 1; fi
  if [[ "${DEV_MODE:-false}" == true || "$domain" == localhost ]] || valid_ipv4 "$domain"; then
    if [[ "$requested" == acme ]]; then echo "ACME mode requires a DNS name and cannot be combined with --dev or an IP address." >&2; return 1; fi
    mode=internal
  elif [[ "$mode" == auto ]]; then
    if [[ "$email" == admin@example.invalid ]]; then mode=internal; else mode=acme; fi
  fi
  if [[ "$mode" == acme && "$email" == admin@example.invalid ]]; then echo "ACME requires --acme-email=your-address@example.com. Use --tls=internal for a LAN-only domain." >&2; return 1; fi
  # Validate everything BEFORE touching the existing configuration.
  set_env_var PUBLIC_DOMAIN "$domain" "$ENV_FILE"
  set_env_var ACME_EMAIL "$email" "$ENV_FILE"
  set_env_var HTTP_PORT "$http_port" "$ENV_FILE"
  set_env_var HTTPS_PORT "$https_port" "$ENV_FILE"
  set_env_var BIND_ADDRESS "$bind" "$ENV_FILE"
  set_env_var WEB_MODE direct "$ENV_FILE"
  set_env_var CADDY_SITE_MODE direct "$ENV_FILE"
  set_env_var UPSTREAM_PROXY_CIDR "" "$ENV_FILE"
  set_env_var TLS_MODE "$mode" "$ENV_FILE"
  if [[ "$mode" == internal ]]; then
    set_env_var TLS_POLICY internal "$ENV_FILE"
    warn "Internal HTTPS for $domain: client devices must trust the Caddy root CA. A DNS name alone does not make the certificate publicly trusted."
  else
    set_env_var TLS_POLICY "$email" "$ENV_FILE"
    log "Public ACME HTTPS for $domain: public DNS and validation access on ports 80/443 are required. LAN-only DNS needs --tls=internal or a separately configured DNS-01 issuer."
  fi
  local url="https://$domain"
  if [[ "$https_port" != 443 ]]; then url="$url:$https_port"; fi
  set_env_var PUBLIC_URL "$url" "$ENV_FILE"
}

prepare_web_probe() {
  local domain port bind attempt ca_file
  domain="$(public_env_value PUBLIC_DOMAIN)"; port="$(public_env_value HTTPS_PORT)"; bind="$(public_env_value BIND_ADDRESS)"
  [[ "$bind" != 0.0.0.0 ]] || bind=127.0.0.1
  [[ "$bind" != '[::]' ]] || bind='[::1]'
  WEB_PROBE_RESOLVE="$domain:$port:$bind"
  WEB_PROBE_CA_FILE=""
  if [[ "$(public_env_value TLS_POLICY)" == internal ]]; then
    ca_file="$SCRIPT_DIR/ops/tls/caddy-root.crt"
    mkdir -p "$(dirname "$ca_file")" || return 1
    local ca_tmp
    ca_tmp="$(mktemp "${ca_file}.XXXXXX")" || return 1
    chmod 0600 "$ca_tmp" || { rm -f "$ca_tmp"; return 1; }
    for ((attempt=1; attempt<=30; attempt++)); do
      if run_root docker compose -f "$COMPOSE_DIR/docker-compose.yml" --env-file "$ENV_FILE" exec -T caddy cat /data/caddy/pki/authorities/local/root.crt > "$ca_tmp" 2>/dev/null \
        && openssl x509 -in "$ca_tmp" -noout >/dev/null 2>&1; then
        mv "$ca_tmp" "$ca_file" && chmod 0644 "$ca_file" || { rm -f "$ca_tmp"; return 1; }
        WEB_PROBE_CA_FILE="$ca_file"; return 0
      fi
      sleep 2
    done
    rm -f "$ca_tmp"
    echo "Cannot read the PUBLIC Caddy root CA. Check the caddy container logs." >&2
    return 1
  fi
}

web_failure_help() {
  local web_mode
  web_mode="$(public_env_value WEB_MODE)"
  if [[ "$web_mode" == proxy || "$web_mode" == tunnel ]]; then
    printf '\nWeb check failed for %s (mode: %s)\n' "$(public_env_value PUBLIC_URL)" "$web_mode" >&2
    printf "docker compose -f '%s/docker-compose.yml' --env-file '%s' logs --tail=80 caddy app%s\n" "$COMPOSE_DIR" "$ENV_FILE" "$([[ "$web_mode" == tunnel ]] && printf ' cloudflared')" >&2
    return 0
  fi
  printf '\nHTTPS check failed for %s\n' "$(public_env_value PUBLIC_URL)" >&2
  printf 'Configured hostname (SNI): %s; TLS mode: %s; HTTPS port: %s\n' "$(public_env_value PUBLIC_DOMAIN)" "$(public_env_value TLS_MODE)" "$(public_env_value HTTPS_PORT)" >&2
  printf '%s\n' 'For a LAN-only domain use: bash install.sh --web-only --domain=YOUR-DOMAIN --tls=internal' \
    'For ACME check public DNS, port forwarding and certificate issuance. No insecure fallback is performed.' >&2
  printf "docker compose -f '%s/docker-compose.yml' --env-file '%s' logs --tail=80 caddy app\n" "$COMPOSE_DIR" "$ENV_FILE" >&2
}

# Compose-Profil in .env ein- oder ausschalten, ohne andere Profile anzufassen.
set_compose_profile() { # name on|off
  local name="$1" state="$2" current profile next=()
  current="$(public_env_value COMPOSE_PROFILES)"
  for profile in ${current//,/ }; do [[ -z "$profile" || "$profile" == "$name" ]] || next+=("$profile"); done
  [[ "$state" != on ]] || next+=("$name")
  set_env_var COMPOSE_PROFILES "$(IFS=,; printf '%s' "${next[*]}")" "$ENV_FILE"
}

# Cloudflare-Tunnel-Token: base64-kodiertes JSON (Konto, Tunnel-ID, Geheimnis), ohne Leer-/Sonderzeichen.
valid_tunnel_token() {
  local decoded
  [[ "$1" =~ ^[A-Za-z0-9+/_=-]{60,4096}$ ]] || return 1
  decoded="$(printf '%s' "$1" | base64 -d 2>/dev/null || true)"
  [[ "$decoded" == *'"t"'* && "$decoded" == *'"s"'* ]]
}

# Token als Datei ablegen (nur fuer den cloudflared-Benutzer lesbar), nie als Argument oder in .env:
# Befehlszeilen landen in der Shell-Historie und sind in der Prozessliste fuer alle sichtbar.
ensure_tunnel_token() {
  local file="$SCRIPT_DIR/ops/secrets/cloudflared-token" token="" tmp
  if [[ -n "${TUNNEL_TOKEN_FILE_ARG:-}" ]]; then
    [[ -f "$TUNNEL_TOKEN_FILE_ARG" && -r "$TUNNEL_TOKEN_FILE_ARG" ]] || { echo "Tunnel token file not readable: $TUNNEL_TOKEN_FILE_ARG" >&2; return 1; }
    token="$(tr -d ' \r\n\t' < "$TUNNEL_TOKEN_FILE_ARG")"
  elif [[ -n "${CLOUDFLARE_TUNNEL_TOKEN:-}" ]]; then
    token="$(printf '%s' "$CLOUDFLARE_TUNNEL_TOKEN" | tr -d ' \r\n\t')"
  elif [[ -s "$file" ]]; then
    return 0
  elif [[ -t 0 ]]; then
    read -rsp 'Cloudflare tunnel token (input hidden): ' token; printf '\n'
    token="$(printf '%s' "$token" | tr -d ' \r\n\t')"
  else
    echo "--web-mode=tunnel needs the tunnel token: --tunnel-token-file=/path/to/token, the environment variable CLOUDFLARE_TUNNEL_TOKEN or an interactive terminal." >&2
    return 1
  fi
  valid_tunnel_token "$token" || { echo "This does not look like a Cloudflare tunnel token (copy only the token after 'cloudflared service install')." >&2; return 1; }
  run_root mkdir -p "$(dirname "$file")" || return 1
  tmp="$(mktemp "$file.XXXXXX")" || return 1
  chmod 0600 "$tmp" && printf '%s\n' "$token" > "$tmp" && chmod 0400 "$tmp" || { rm -f "$tmp"; return 1; }
  # cloudflared laeuft im Container als uid 65532 und braucht nur Lesezugriff.
  run_root chown 65532:65532 "$tmp" 2>/dev/null || true
  run_root mv -f "$tmp" "$file" || { run_root rm -f "$tmp"; return 1; }
}

# Im Proxy-/Tunnel-Betrieb gibt es kein oeffentliches HTTPS am Server selbst: geprueft wird ueber Caddy
# innerhalb seines Containers (127.0.0.1 ist dort zugelassen) mit dem richtigen Hostnamen.
probe_internal_asset() { # path expected-content-type
  local headers
  headers="$(run_root docker compose -f "$COMPOSE_DIR/docker-compose.yml" --env-file "$ENV_FILE" exec -T caddy \
    wget -S -q -O /dev/null -T 10 --header "Host: $(public_env_value PUBLIC_DOMAIN)" "http://127.0.0.1$1" 2>&1)" || return 1
  grep -Eq '^ *HTTP/[0-9.]+ 200' <<<"$headers" && grep -Eiq "^ *content-type: $2" <<<"$headers"
}

verify_proxy_web() {
  local attempt file
  for ((attempt = 1; attempt <= 20; attempt++)); do
    if probe_internal_asset /index.html text/html; then break; fi
    if [[ "$attempt" -eq 20 ]]; then echo "Login page is not served by Caddy for $(public_env_value PUBLIC_DOMAIN)." >&2; return 1; fi
    sleep 3
  done
  for file in /script.js /vendor/lucide.min.js; do
    probe_internal_asset "$file" application/javascript || { echo "Required JavaScript asset unavailable: $file" >&2; return 1; }
  done
  probe_internal_asset /style.css text/css || { echo "Required stylesheet unavailable: /style.css" >&2; return 1; }
}

verify_tunnel_connection() {
  local attempt logs
  for ((attempt = 1; attempt <= 30; attempt++)); do
    logs="$(run_root docker compose -f "$COMPOSE_DIR/docker-compose.yml" --env-file "$ENV_FILE" logs --no-color cloudflared 2>&1 || true)"
    if [[ "$logs" == *'Registered tunnel connection'* ]]; then return 0; fi
    sleep 2
  done
  echo "The Zero Trust tunnel did not connect. Check the token and outbound access (TCP/UDP 7844) to Cloudflare." >&2
  return 1
}

# Startet bzw. entfernt den Tunnel-Container passend zur Betriebsart.
apply_tunnel_service() {
  if [[ "$(public_env_value WEB_MODE)" == tunnel ]]; then
    run_root docker compose -f "$COMPOSE_DIR/docker-compose.yml" --env-file "$ENV_FILE" --profile tunnel up -d --no-deps --force-recreate cloudflared
  else
    run_root docker compose -f "$COMPOSE_DIR/docker-compose.yml" --env-file "$ENV_FILE" --profile tunnel rm -sf cloudflared >/dev/null 2>&1 || true
  fi
}

# Pruefung der Webseite passend zur Betriebsart; setzt bei "direct" WEB_PROBE_CA_FILE fuer die Ausgabe.
verify_web_for_mode() {
  case "$(public_env_value WEB_MODE)" in
    proxy) verify_proxy_web ;;
    tunnel) verify_proxy_web && verify_tunnel_connection ;;
    *) prepare_web_probe && verify_public_web "$(public_env_value PUBLIC_URL)" ;;
  esac
}

# Hinweise nach erfolgreicher Umstellung auf Reverse Proxy oder Tunnel.
print_upstream_hints() {
  local web_mode domain office
  web_mode="$(public_env_value WEB_MODE)"; domain="$(public_env_value PUBLIC_DOMAIN)"
  office="$(public_env_value OFFICE_DOMAIN)"; [[ "$(public_env_value ONLYOFFICE_ENABLED)" == true ]] || office=""
  if [[ "$web_mode" == proxy ]]; then
    printf '\nReverse proxy: forward https://%s%s to http://<IP of this server>:%s\n' "$domain" "${office:+ and https://$office}" "$(public_env_value HTTP_PORT)"
    printf '  Keep the Host header, send X-Forwarded-For, allow WebSockets and large uploads (>= 16 MB per request).\n'
    printf '  Only %s may connect; other clients are disconnected by Caddy.\n' "$(public_env_value UPSTREAM_PROXY_CIDR)"
    printf '  Firewall: allow TCP %s only from the reverse proxy, e.g.: ufw allow from %s to any port %s proto tcp\n' \
      "$(public_env_value HTTP_PORT)" "$(public_env_value UPSTREAM_PROXY_CIDR)" "$(public_env_value HTTP_PORT)"
  elif [[ "$web_mode" == tunnel ]]; then
    printf '\nZero Trust tunnel connected. In the tunnel configuration (Public hostnames) route:\n'
    printf '  %s -> HTTP  caddy:80\n' "$domain"
    [[ -z "$office" ]] || printf '  %s -> HTTP  caddy:80\n' "$office"
    printf '  No inbound ports or port forwarding are needed; ports 80/443 are bound to 127.0.0.1 only.\n'
  fi
}

configure_web_only() {
  COMPOSE_DIR="$SCRIPT_DIR/ops/docker"
  ENV_FILE="$COMPOSE_DIR/.env"
  [[ -f "$ENV_FILE" ]] || { echo "--web-only needs an existing installation (.env missing)." >&2; return 1; }
  command -v docker >/dev/null && command -v curl >/dev/null && command -v openssl >/dev/null || { echo "docker, curl and openssl are required." >&2; return 1; }
  local backup
  backup="$(mktemp "$COMPOSE_DIR/.env.web-backup.XXXXXX")"
  chmod 0600 "$backup"; cp "$ENV_FILE" "$backup"
  if ! ensure_public_env_defaults; then cat "$backup" > "$ENV_FILE"; rm -f "$backup"; return 1; fi
  if [[ "$(public_env_value ONLYOFFICE_ENABLED)" == true && "$(public_env_value OFFICE_DOMAIN)" == "$(public_env_value PUBLIC_DOMAIN)" ]]; then
    cat "$backup" > "$ENV_FILE"; rm -f "$backup"; echo "Main and Office domains must differ." >&2; return 1
  fi
  if [[ "$(public_env_value ONLYOFFICE_ENABLED)" == true ]]; then
    set_env_var OFFICE_PUBLIC_URL "$(office_public_url "$(public_env_value OFFICE_DOMAIN)")" "$ENV_FILE"
  fi
  if [[ "$(public_env_value WEB_MODE)" == tunnel ]]; then
    if ! ensure_tunnel_token; then cat "$backup" > "$ENV_FILE"; rm -f "$backup"; return 1; fi
    set_compose_profile tunnel on
  else
    set_compose_profile tunnel off
  fi
  if ! run_root docker compose -f "$COMPOSE_DIR/docker-compose.yml" --env-file "$ENV_FILE" run --rm --no-deps caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile; then
    cat "$backup" > "$ENV_FILE"; rm -f "$backup"; echo "Invalid Caddy configuration; previous .env restored. Running containers were not replaced." >&2; return 1
  fi
  # PUBLIC_URL/WEBAUTHN_ORIGIN also change in the app. Keep images, DB, backups, CA and keys.
  if ! run_root docker compose -f "$COMPOSE_DIR/docker-compose.yml" --env-file "$ENV_FILE" up -d --no-deps --force-recreate app caddy; then web_failure_help; return 1; fi
  if ! apply_tunnel_service; then web_failure_help; return 1; fi
  if ! verify_web_for_mode; then web_failure_help; return 1; fi
  printf '\nWeb configuration updated: %s\nPrevious configuration: %s\n' "$(public_env_value PUBLIC_URL)" "$backup"
  if [[ "$(public_env_value WEB_MODE)" != direct ]]; then
    print_upstream_hints
    return 0
  fi
  if [[ -n "$WEB_PROBE_CA_FILE" ]]; then
    printf 'Public root CA for client trust: %s\n' "$WEB_PROBE_CA_FILE"
    openssl x509 -in "$WEB_PROBE_CA_FILE" -noout -fingerprint -sha256
  fi
  printf '%s\n' 'Verified locally with the configured hostname and certificate validation. Client DNS, firewall and CA trust must also match.'
}

# Oeffentliche Adresse der Office-Subdomain: im Direktbetrieb mit abweichendem HTTPS-Port, hinter Proxy
# oder Tunnel immer Port 443.
office_public_url() {
  local url="https://$1"
  if [[ "$(public_env_value WEB_MODE)" != proxy && "$(public_env_value WEB_MODE)" != tunnel && "$(public_env_value HTTPS_PORT)" != 443 ]]; then
    url="$url:$(public_env_value HTTPS_PORT)"
  fi
  printf '%s\n' "$url"
}

open_firewall_ports() {
  local opened=false

  if command -v ufw >/dev/null 2>&1 && run_root ufw status 2>/dev/null | grep -qi '^Status: active'; then
    log "Opening firewall ports 80/tcp and 443/tcp with ufw"
    run_root ufw allow 80/tcp >/dev/null || true
    run_root ufw allow 443/tcp >/dev/null || true
    opened=true
  fi

  if command -v firewall-cmd >/dev/null 2>&1 && run_root firewall-cmd --state >/dev/null 2>&1; then
    log "Opening firewall ports 80/tcp and 443/tcp with firewalld"
    run_root firewall-cmd --permanent --add-service=http >/dev/null || true
    run_root firewall-cmd --permanent --add-service=https >/dev/null || true
    run_root firewall-cmd --reload >/dev/null || true
    opened=true
  fi

  if [[ "$opened" == "false" ]]; then
    warn "No active ufw/firewalld detected. If the site is unreachable from another device, allow TCP ports 80 and 443 in the server, VM, router or provider firewall."
  fi
}

repo_host() {
  local without_scheme="${REPO_URL#*://}"
  printf '%s\n' "${without_scheme%%/*}"
}

print_clone_help() {
  local host
  host="$(repo_host)"
  cat >&2 <<EOF

Repository download failed.

Check these points on the server:
  - DNS/network access to: $host
  - outbound HTTPS on port 443
  - REPO_URL if you use a fork or private mirror

Manual fallback:
  git clone "$REPO_URL" "$INSTALL_DIR"
  cd "$INSTALL_DIR"
  ./install.sh
EOF
}

verify_installation() {
  local dir="$1"
  (
    cd "$dir"
    printf '%s  install-manifest.sha256\n' "$INSTALL_MANIFEST_SHA256" | sha256sum -c - || exit 1
    sha256sum --strict -c install-manifest.sha256 || exit 1
    # Additional tracked files can affect a Docker build even when all known files match.
    diff -u <(git ls-files | grep -v -E '^(README.md|install-manifest.sha256)$' | LC_ALL=C sort) \
      <(sed 's/^[a-f0-9]\{64\}  //' install-manifest.sha256 | LC_ALL=C sort)
  )
}

# Genau ein Hauptschluessel in der Datei, und es ist der veroeffentlichte. Gibt 0 zurueck, wenn ja.
release_key_matches() {
  local key="$1" home pubs fpr rc=0
  home="$(mktemp -d)"; chmod 0700 "$home"
  GNUPGHOME="$home" gpg --batch --quiet --import "$key" 2>/dev/null || rc=1
  pubs="$(GNUPGHOME="$home" gpg --batch --with-colons --list-keys 2>/dev/null | awk -F: '$1=="pub" {n++} END {print n+0}')"
  fpr="$(GNUPGHOME="$home" gpg --batch --with-colons --fingerprint 2>/dev/null | awk -F: '/^fpr:/ {print $10; exit}')"
  rm -rf "$home"
  [[ "$rc" == 0 && "$pubs" == 1 && "${fpr^^}" == "${INSTALL_SIGNER_FINGERPRINT^^}" ]]
}

# Prueft, dass INSTALL_REF ein vom erwarteten Schluessel signierter Tag ist und auf HEAD zeigt.
# Massgeblich ist der Fingerabdruck des Hauptschluessels in der Signatur selbst (VALIDSIG) -- ein an
# release-signing-key.asc angehaengter Fremdschluessel genuegt damit nicht (Security-Audit R-14).
verify_release_tag() {
  local dir="$1" home status rc=0
  [[ -n "$INSTALL_REF" ]] || return 0
  [[ "$INSTALL_SIGNER_FINGERPRINT" =~ ^[A-Fa-f0-9]{40}$ ]] || { echo "INSTALL_SIGNER_FINGERPRINT (40 Hex-Zeichen) fehlt -- ohne unabhaengig veroeffentlichten Fingerabdruck keine Tag-Installation." >&2; return 1; }
  [[ -f "$dir/ops/release-signing-key.asc" ]] || { echo "ops/release-signing-key.asc fehlt im Release." >&2; return 1; }
  if ! release_key_matches "$dir/ops/release-signing-key.asc"; then
    echo "Der Signaturschluessel im Repository passt NICHT zum veroeffentlichten Fingerabdruck (oder enthaelt weitere Schluessel). Abbruch." >&2
    return 1
  fi
  home="$(mktemp -d)"; chmod 0700 "$home"
  GNUPGHOME="$home" gpg --batch --quiet --import "$dir/ops/release-signing-key.asc" 2>/dev/null || rc=1
  if [[ "$rc" == 0 ]]; then
    status="$(GNUPGHOME="$home" git -C "$dir" -c safe.directory="$dir" verify-tag --raw "$INSTALL_REF" 2>&1 >/dev/null || true)"
    if ! awk -v want="${INSTALL_SIGNER_FINGERPRINT^^}" '$1 == "[GNUPG:]" && $2 == "VALIDSIG" && toupper($NF) == want { ok = 1 } END { exit !ok }' <<<"$status"; then
      echo "Release-Tag $INSTALL_REF ist nicht mit dem veroeffentlichten Schluessel signiert. Abbruch." >&2; rc=1
    fi
  fi
  if [[ "$rc" == 0 && "$(git -C "$dir" -c safe.directory="$dir" rev-parse "$INSTALL_REF^{commit}")" != "$(git -C "$dir" -c safe.directory="$dir" rev-parse HEAD)" ]]; then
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

rerun_from_clone_if_needed() {
  if [[ -f "$SCRIPT_DIR/ops/docker/docker-compose.yml" && -f "$SCRIPT_DIR/package.json" ]]; then
    if [[ -n "$INSTALL_MANIFEST_SHA256" ]]; then
      verify_installation "$SCRIPT_DIR"
    fi
    return
  fi

  if [[ "$WEB_ONLY" == true ]]; then
    echo "Run --web-only from the existing installation directory; no bootstrap packages will be installed." >&2
    exit 1
  fi

  if [[ ! "$INSTALL_MANIFEST_SHA256" =~ ^[a-f0-9]{64}$ ]]; then
    echo 'Standalone installation requires INSTALL_MANIFEST_SHA256 from the reviewed README command. Unverified curl | bash is not supported.' >&2
    exit 1
  fi

  ensure_base_packages
  ensure_docker

  log "Cloning repository"
  if [[ -d "$INSTALL_DIR/.git" ]]; then
    assert_clean_install_checkout "$INSTALL_DIR" || exit 1
    if [[ -n "$INSTALL_REF" ]]; then
      retry_root 5 bash -c 'git -C "$1" fetch --tags origin && git -C "$1" switch --detach "$2"' _ "$INSTALL_DIR" "$INSTALL_REF" \
        || { print_clone_help; exit 1; }
    else
      retry_root 5 git -C "$INSTALL_DIR" pull --ff-only \
        || { print_clone_help; exit 1; }
    fi
  else
    run_root mkdir -p "$(dirname "$INSTALL_DIR")"
    if [[ -e "$INSTALL_DIR" && ! -d "$INSTALL_DIR/.git" ]]; then
      echo "Installation directory exists but is not a Git repository: $INSTALL_DIR" >&2
      exit 1
    fi
    if [[ -n "$INSTALL_REF" ]]; then
      retry_root 5 git clone --branch "$INSTALL_REF" "$REPO_URL" "$INSTALL_DIR" || { print_clone_help; exit 1; }
    else
      retry_root 5 git clone "$REPO_URL" "$INSTALL_DIR" || { print_clone_help; exit 1; }
    fi
  fi

  run_root chown -R "$(id -u):$(id -g)" "$INSTALL_DIR" 2>/dev/null || true
  verify_release_tag "$INSTALL_DIR" || exit 1
  verify_installation "$INSTALL_DIR"
  export INSTALL_MANIFEST_SHA256 INSTALL_REF INSTALL_SIGNER_FINGERPRINT
  log "Continuing installation from $INSTALL_DIR"
  exec bash "$INSTALL_DIR/install.sh" "$@"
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

rerun_from_clone_if_needed "$@"
if [[ "$WEB_ONLY" == true ]]; then configure_web_only; exit $?; fi
ensure_base_packages
ensure_docker

COMPOSE_DIR="$SCRIPT_DIR/ops/docker"
SECRETS_DIR="$SCRIPT_DIR/ops/secrets"
TLS_DIR="$SCRIPT_DIR/ops/tls/mariadb"
ENV_FILE="$COMPOSE_DIR/.env"

run_root mkdir -p "$SECRETS_DIR" "$TLS_DIR"
run_root chown -R "$(id -u):$(id -g)" "$SCRIPT_DIR/ops" 2>/dev/null || true

if [[ -f "$ENV_FILE" ]]; then
  log "Existing installation found; reusing secrets"
else
  log "Generating installation secrets"
  DB_NAME="ticketsystem"
  DB_USER="ticketapp"
  DB_PASSWORD="$(openssl rand -base64 32)"
  DB_ROOT_PASSWORD="$(openssl rand -hex 32)"
  DB_RUNTIME_USER="${DB_USER}_rt"
  DB_RUNTIME_PASSWORD="$(openssl rand -base64 32)"
  COOKIE_SECRET="$(openssl rand -base64 48)"
  SETUP_TOKEN="$(openssl rand -hex 32)"
  INSTALLATION_ID="$(make_uuid)"

  DEFAULT_IP=$(detect_primary_ip)
  cat > "$ENV_FILE" <<EOF
DB_NAME=$DB_NAME
DB_USER=$DB_USER
DB_PASSWORD=$DB_PASSWORD
DB_ROOT_PASSWORD=$DB_ROOT_PASSWORD
DB_RUNTIME_USER=$DB_RUNTIME_USER
DB_RUNTIME_PASSWORD=$DB_RUNTIME_PASSWORD
COOKIE_SECRET=$COOKIE_SECRET
SETUP_TOKEN=$SETUP_TOKEN
INSTALLATION_ID=$INSTALLATION_ID
HTTP_PORT=80
HTTPS_PORT=443
BIND_ADDRESS=0.0.0.0
PUBLIC_DOMAIN=${DEFAULT_IP:-localhost}
ACME_EMAIL=admin@example.invalid
EOF
  chmod 600 "$ENV_FILE"
fi

# Security-Audit N9: eingeschraenktes Laufzeit-DB-Konto fuer Installationen von VOR diesem
# Update nachtragen (neue Installationen bekommen es bereits oben in .env).
if ! grep -q '^DB_RUNTIME_USER=' "$ENV_FILE"; then
  EXISTING_DB_USER="$(grep '^DB_USER=' "$ENV_FILE" | cut -d= -f2-)"
  set_env_var "DB_RUNTIME_USER" "${EXISTING_DB_USER}_rt" "$ENV_FILE"
  set_env_var "DB_RUNTIME_PASSWORD" "$(openssl rand -base64 32)" "$ENV_FILE"
fi

# Runtime accounts are provisioned after the DB healthcheck with verified root credentials.
# This also works for existing volumes; initdb.d scripts only run on empty volumes.

# Wer zwischen Installation und erstem Setup-Aufruf die Server-IP erreicht, würde sonst das
# erste (Superadmin-)Konto anlegen können (B4 im Security-Audit) -- Installationen von vor
# diesem Fix bekommen das Token bei einem erneuten install.sh-Lauf nachgetragen.
if ! grep -q '^SETUP_TOKEN=' "$ENV_FILE"; then
  set_env_var "SETUP_TOKEN" "$(openssl rand -hex 32)" "$ENV_FILE"
fi

ensure_public_env_defaults

# ensure_public_env_defaults also synchronizes PUBLIC_URL (WebAuthn, links and callbacks).

COMPOSE_PROFILES_LIST=""
# Security-Audit R-24: ONLYOFFICE nur unter einer eigenen Subdomain (eigene Herkunft), nie unter
# /office/ der Hauptdomain -- eine XSS-Luecke im Document Server wirkt sonst direkt im Ticketsystem.
OFFICE_SITE_FILE="$COMPOSE_DIR/caddy-sites/office.caddy"
if [[ "$ENABLE_OFFICE_VIEWER" == "true" ]] || grep -q '^ONLYOFFICE_ENABLED=true$' "$ENV_FILE"; then
  OFFICE_MAIN_DOMAIN="$(grep '^PUBLIC_DOMAIN=' "$ENV_FILE" | cut -d= -f2-)"
  OFFICE_DOMAIN_VALUE="${OFFICE_DOMAIN_ARG:-$({ grep '^OFFICE_DOMAIN=' "$ENV_FILE" || true; } | cut -d= -f2-)}"
  if [[ -z "$OFFICE_DOMAIN_VALUE" ]]; then OFFICE_DOMAIN_VALUE="office.${OFFICE_MAIN_DOMAIN}"; fi
  if [[ "$OFFICE_MAIN_DOMAIN" =~ ^[0-9.]+$ || "$OFFICE_MAIN_DOMAIN" == "localhost" || "$OFFICE_DOMAIN_VALUE" == "$OFFICE_MAIN_DOMAIN" \
        || ! "$OFFICE_DOMAIN_VALUE" =~ ^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$ ]]; then
    if [[ "$ENABLE_OFFICE_VIEWER" == "true" ]]; then
      echo "Die Office-Oberflaeche braucht eine eigene Subdomain (z.B. office.example.com). Mit einer IP-Adresse ist das nicht moeglich -- bitte mit --domain=... und optional --office-domain=... installieren." >&2
      exit 1
    fi
    warn "ONLYOFFICE was disabled: it now requires its own subdomain (Security-Audit R-24). Re-run with --domain=... --enable-office-viewer."
    set_env_var "ONLYOFFICE_ENABLED" "false" "$ENV_FILE"
    set_env_var "OFFICE_DOMAIN" "" "$ENV_FILE"
    set_env_var "OFFICE_PUBLIC_URL" "" "$ENV_FILE"
    rm -f "$OFFICE_SITE_FILE"
  else
    log "Enabling read-only ONLYOFFICE view on https://$OFFICE_DOMAIN_VALUE (reserve an additional 4 GB RAM)"
    COMPOSE_PROFILES_LIST="office-viewer"
    set_env_var "ONLYOFFICE_ENABLED" "true" "$ENV_FILE"
    if ! grep -q '^ONLYOFFICE_JWT_SECRET=.' "$ENV_FILE"; then
      set_env_var "ONLYOFFICE_JWT_SECRET" "$(openssl rand -hex 32)" "$ENV_FILE"
    fi
    set_env_var "OFFICE_DOMAIN" "$OFFICE_DOMAIN_VALUE" "$ENV_FILE"
    set_env_var "OFFICE_PUBLIC_URL" "$(office_public_url "$OFFICE_DOMAIN_VALUE")" "$ENV_FILE"
    install -m 0644 "$COMPOSE_DIR/office.caddy" "$OFFICE_SITE_FILE"
    case "$(public_env_value WEB_MODE)" in
      proxy) warn "Reverse proxy: also forward https://$OFFICE_DOMAIN_VALUE (with WebSockets) to this server." ;;
      tunnel) warn "Tunnel: also route the public hostname $OFFICE_DOMAIN_VALUE to http://caddy:80." ;;
      *) warn "DNS: $OFFICE_DOMAIN_VALUE must resolve to this server (A/AAAA record), otherwise no certificate can be issued." ;;
    esac
  fi
else
  rm -f "$OFFICE_SITE_FILE"
fi
# Aeltere Installationen: Einstellungen des frueheren Updater-Containers entfernen.
sed -i '/^UPDATE_SERVICE_URL=/d; /^UPDATE_TOKEN=/d; /^UPDATE_REPO_DIR=/d' "$ENV_FILE"
LEGACY_PROFILES="$({ grep '^COMPOSE_PROFILES=' "$ENV_FILE" || true; } | cut -d= -f2- | tr ',' '\n' | { grep -vx 'dangerous-updater' || true; } | paste -sd, -)"
if grep -q '^COMPOSE_PROFILES=' "$ENV_FILE"; then set_env_var "COMPOSE_PROFILES" "$LEGACY_PROFILES" "$ENV_FILE"; fi
set_env_var "UPDATE_BRIDGE_HOST_DIR" "$UPDATE_BRIDGE_HOST_DIR" "$ENV_FILE"
if [[ "$ENABLE_UPDATES" == "true" ]]; then
  log "Enabling in-app updates (host service, signed commits or release tags only)"
  set_env_var "UPDATE_ALLOW_MAIN_DEPLOY" "true" "$ENV_FILE"
  # Ohne geprueften Schluessel lehnt der Updater jedes Update ab -- frueh und deutlich warnen.
  UPDATE_KEYS="$( { command -v gpg >/dev/null 2>&1 && { gpg --homedir "$COMPOSE_DIR/update-keys" --list-keys --with-colons 2>/dev/null; run_root env GNUPGHOME=/etc/ticket-system-updater/keys gpg --batch --list-keys --with-colons 2>/dev/null; }; } || true)"
  if ! grep -q '^pub:' <<<"$UPDATE_KEYS" && [[ -z "$INSTALL_REF" ]]; then
    echo "WARNING: no trusted signing key found -- every update will be rejected until a verified key is stored: sudo bash ops/online-updates.sh enable" >&2
  fi
fi
if [[ "$DISABLE_UPDATES" == "true" ]]; then
  log "Disabling in-app updates (removing the host updater service)"
  set_env_var "UPDATE_ALLOW_MAIN_DEPLOY" "false" "$ENV_FILE"
fi
if [[ "$ENABLE_ANTIVIRUS" == "true" ]]; then
  # Security-Audit B7: ClamAV-Virenscan fuer Anhaenge, optional (deutlicher Ressourcenbedarf --
  # ca. 1-2GB RAM, erster Start dauert wegen des Signatur-Downloads mehrere Minuten).
  log "Enabling ClamAV virus scanning for attachments (several minutes on first start, ~1-2GB RAM)"
  COMPOSE_PROFILES_LIST="${COMPOSE_PROFILES_LIST:+$COMPOSE_PROFILES_LIST,}antivirus"
  set_env_var "CLAMAV_HOST" "clamav" "$ENV_FILE"
  set_env_var "CLAMAV_PORT" "3310" "$ENV_FILE"
fi
if [[ -n "$COMPOSE_PROFILES_LIST" ]]; then
  set_env_var "COMPOSE_PROFILES" "$COMPOSE_PROFILES_LIST" "$ENV_FILE"
fi
if [[ "$(public_env_value WEB_MODE)" == tunnel ]]; then
  ensure_tunnel_token || exit 1
  set_compose_profile tunnel on
else
  set_compose_profile tunnel off
fi

KEK_PATH="$SECRETS_DIR/app.kek"
if [[ -f "$KEK_PATH" ]]; then
  log "Existing KEK found; keeping it"
else
  log "Generating KEK"
  ( umask 077; printf '1:%s\n' "$(openssl rand -base64 32)" > "$KEK_PATH" )
  chmod 600 "$KEK_PATH"
fi
run_root chown 10001 "$KEK_PATH" 2>/dev/null || true

# Schluessel fuer die Dateiverschluesselung von MariaDB (Review 11/2026, Punkt 7). Format nach
# MariaDB-Dokumentation: "<id>;<hex>" je Zeile, mit einem zufaelligen Dateischluessel verschluesselt.
DB_ENC_DIR="$SECRETS_DIR/mariadb-encryption"
if [[ -f "$DB_ENC_DIR/keyfile.enc" && -f "$DB_ENC_DIR/keyfile.key" ]]; then
  log "Existing database encryption keys found; keeping them"
else
  log "Generating database encryption keys (encryption at rest)"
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

CA_KEY="$TLS_DIR/ca-key.pem"
CA_CERT="$TLS_DIR/ca.pem"
SERVER_KEY="$TLS_DIR/server-key.pem"
SERVER_CERT="$TLS_DIR/server-cert.pem"

if [[ -f "$CA_CERT" && -f "$SERVER_CERT" ]]; then
  log "Existing MariaDB TLS certificates found; keeping them"
else
  log "Generating internal MariaDB TLS certificates"
  openssl genrsa -out "$CA_KEY" 4096 >/dev/null 2>&1
  openssl req -x509 -new -nodes -key "$CA_KEY" -sha256 -days 3650 \
    -subj "/CN=TicketSystem-Internal-CA" -out "$CA_CERT" >/dev/null 2>&1

  openssl genrsa -out "$SERVER_KEY" 2048 >/dev/null 2>&1
  openssl req -new -key "$SERVER_KEY" -subj "/CN=mariadb" \
    -out "$TLS_DIR/server.csr" >/dev/null 2>&1
  openssl x509 -req -in "$TLS_DIR/server.csr" -CA "$CA_CERT" -CAkey "$CA_KEY" \
    -CAcreateserial -out "$SERVER_CERT" -days 3650 -sha256 >/dev/null 2>&1
  rm -f "$TLS_DIR/server.csr"
  chmod 600 "$CA_KEY" "$SERVER_KEY"
  chmod 644 "$CA_CERT" "$SERVER_CERT"
fi
run_root chown 999 "$CA_KEY" "$SERVER_KEY" 2>/dev/null || true

if [[ "$DEV_MODE" == "true" ]]; then
  log "Development mode active; using internal HTTPS certificates"
fi

case "$(public_env_value WEB_MODE)" in
  # Der Tunnel baut nur ausgehende Verbindungen auf; hinter einem Reverse Proxy soll nur dieser den
  # HTTP-Port erreichen (Caddy trennt zusaetzlich alle anderen Absender).
  tunnel) log "Zero Trust tunnel: no inbound firewall ports are opened" ;;
  proxy) warn "Reverse proxy: allow TCP $(public_env_value HTTP_PORT) only from $(public_env_value UPSTREAM_PROXY_CIDR), e.g. ufw allow from $(public_env_value UPSTREAM_PROXY_CIDR) to any port $(public_env_value HTTP_PORT) proto tcp" ;;
  *) open_firewall_ports ;;
esac

ensure_update_bridge

log "Building and starting Docker stack"
set_env_var "APP_COMMIT" "$(git -C "$SCRIPT_DIR" rev-parse HEAD 2>/dev/null || echo unknown)" "$ENV_FILE"
set_env_var "APP_BUILT_AT" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$ENV_FILE"
run_root docker compose -f "$COMPOSE_DIR/docker-compose.yml" --env-file "$ENV_FILE" build --no-cache app
if [[ -f "$ENV_FILE" ]] && ! grep -q '^DB_ROOT_PASSWORD=.' "$ENV_FILE"; then
  log "Recovering existing database root credential before container replacement"
  run_root sh "$SCRIPT_DIR/ops/docker/provision-db.sh" "$SCRIPT_DIR" --recover-only
fi
run_root docker compose -f "$COMPOSE_DIR/docker-compose.yml" --env-file "$ENV_FILE" up -d --force-recreate --remove-orphans mariadb

log "Waiting for database healthcheck"
ATTEMPTS=0
MAX_ATTEMPTS=40
until run_root docker compose -f "$COMPOSE_DIR/docker-compose.yml" --env-file "$ENV_FILE" ps mariadb --format json \
  | grep -q '"Health":"healthy"'; do
  ATTEMPTS=$((ATTEMPTS + 1))
  if [[ $ATTEMPTS -ge $MAX_ATTEMPTS ]]; then
    echo "The database did not become healthy after ${MAX_ATTEMPTS} attempts." >&2
    echo "Check logs with:" >&2
    echo "docker compose -f '$COMPOSE_DIR/docker-compose.yml' --env-file '$ENV_FILE' logs mariadb" >&2
    exit 1
  fi
  sleep 3
done

log "Provisioning and verifying runtime database credentials"
run_root sh "$SCRIPT_DIR/ops/docker/provision-db.sh" "$SCRIPT_DIR"

# Sicherungsschluessel: der oeffentliche bleibt auf dem Server, der private nur im
# Wiederherstellungs-Kit (Review 11/2026, Punkt 4).
BACKUP_RECIPIENT="$SECRETS_DIR/backup-recipient.asc"
if [[ -n "$BACKUP_PUBLIC_KEY_ARG" ]]; then
  log "Using the provided public backup key"
  run_root install -m 0644 "$BACKUP_PUBLIC_KEY_ARG" "$BACKUP_RECIPIENT"
elif [[ ! -f "$BACKUP_RECIPIENT" ]]; then
  log "Creating backup encryption keys and the recovery kit"
  RECOVERY_KIT_PASSPHRASE="$(openssl rand -base64 30 | tr -d '/+=' | cut -c1-32)"
  export BACKUP_KIT_PASSPHRASE="$RECOVERY_KIT_PASSPHRASE"
  RECOVERY_KIT_PATH="$(run_root_keep_env BACKUP_KIT_PASSPHRASE bash "$SCRIPT_DIR/ops/docker/backup.sh" --init-keys | sed -n 's/^==> Wiederherstellungs-Kit: //p')"
  unset BACKUP_KIT_PASSPHRASE
elif run_root docker compose -f "$COMPOSE_DIR/docker-compose.yml" --env-file "$ENV_FILE" ps app --format json 2>/dev/null | grep -q '"State":"running"'; then
  log "Backing up the database before changing the installation"
  run_root bash "$SCRIPT_DIR/ops/docker/backup.sh" || { echo "Backup failed -- nothing was changed. Fix the backup or the offsite target first." >&2; exit 1; }
fi

log "Preparing the database schema (existing data is kept)"
run_root docker compose -f "$COMPOSE_DIR/docker-compose.yml" --env-file "$ENV_FILE" stop --timeout 30 app
# DB_USER/DB_PASSWORD (volle DDL-Rechte) stehen nicht in der staendigen Service-Umgebung von
# "app" (siehe docker-compose.yml) -- nur fuer diesen kurzlebigen Aufruf, per stdin.
printf '%s\n%s\n' "$(grep '^DB_USER=' "$ENV_FILE" | cut -d= -f2-)" \
  "$(grep '^DB_PASSWORD=' "$ENV_FILE" | cut -d= -f2-)" \
  | run_root docker compose -f "$COMPOSE_DIR/docker-compose.yml" --env-file "$ENV_FILE" run --rm --no-deps -T \
    app sh -c 'set -eu; IFS= read -r DB_USER; IFS= read -r DB_PASSWORD; export DB_USER DB_PASSWORD; exec node dist/cli/schema.js'

remove_legacy_updater_container

log "Starting application stack"
if grep -q '^ONLYOFFICE_ENABLED=true$' "$ENV_FILE"; then
  run_root docker compose -f "$COMPOSE_DIR/docker-compose.yml" --env-file "$ENV_FILE" --profile office-viewer up -d --force-recreate documentserver
fi
if grep -q '^UPDATE_ALLOW_MAIN_DEPLOY=true$' "$ENV_FILE"; then
  log "Installing the host updater service"
  install_host_updater
else
  remove_host_updater
fi
install_backup_timer
if [[ "$ENABLE_ANTIVIRUS" == "true" ]]; then
  run_root docker compose -f "$COMPOSE_DIR/docker-compose.yml" --env-file "$ENV_FILE" --profile antivirus up -d --force-recreate clamav
fi
run_root docker compose -f "$COMPOSE_DIR/docker-compose.yml" --env-file "$ENV_FILE" up -d --force-recreate --remove-orphans app caddy
apply_tunnel_service

log "Waiting for app healthcheck"
ATTEMPTS=0
MAX_ATTEMPTS=40
until run_root docker compose -f "$COMPOSE_DIR/docker-compose.yml" --env-file "$ENV_FILE" ps app --format json \
  | grep -q '"Health":"healthy"'; do
  ATTEMPTS=$((ATTEMPTS + 1))
  if [[ $ATTEMPTS -ge $MAX_ATTEMPTS ]]; then
    echo "The application did not become healthy after ${MAX_ATTEMPTS} attempts." >&2
    echo "Check logs with:" >&2
    echo "docker compose -f '$COMPOSE_DIR/docker-compose.yml' --env-file '$ENV_FILE' logs app" >&2
    exit 1
  fi
  sleep 3
done

PUBLIC_URL="$(public_env_value PUBLIC_URL)"

log "Checking public login page and frontend assets"
if ! verify_web_for_mode; then
  web_failure_help
  echo "Installation is not ready: the public website or a required asset could not be loaded." >&2
  echo "Internal app health alone does not verify the reverse proxy or login scripts." >&2
  echo "Check logs with:" >&2
  echo "docker compose -f '$COMPOSE_DIR/docker-compose.yml' --env-file '$ENV_FILE' logs --tail=80 app caddy" >&2
  exit 1
fi

print_installation_summary
