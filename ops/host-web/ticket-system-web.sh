#!/usr/bin/env bash
# Host-Dienst fuer die Erreichbarkeit (Setup bzw. Systemeinstellungen > Domain & HTTPS): stellt Adresse,
# Zertifikat, Ports, Office und Virenscan um, ohne dass jemand per SSH Befehle ausfuehren muss.
# Laeuft ausschliesslich auf dem Host (systemd); kein Container hat Zugriff auf den Docker-Socket.
#
# Die App spricht den Dienst nur ueber ein Austauschverzeichnis an (gleiche Bauweise wie ops/host-updater):
#   $BRIDGE/requests  (gehoert dem App-Benutzer, uid 10001): je Anfrage EINE Datei <name>.req
#   $BRIDGE/state     (gehoert root, fuer die App nur lesbar): accepted.env, apply.env, apply.log,
#                     current.env (aktuelle Einstellungen) und ca.crt (oeffentliches CA-Zertifikat)
#   $BRIDGE/work      (nur root): Anfragen werden vor dem Lesen hierher verschoben (kein Symlink-Trick)
#   $BRIDGE/backup    (nur root): Stand vor einer Umstellung (.env, eigenes Zertifikat, Tunnel-Token)
#
# Anfrage: erste Zeile "<aktion> <nonce>", danach nur bekannte Schluessel "name=wert", jeder mit eigener
# Pruefung. Es gibt keine Pfade, Befehle oder freien Text; Zertifikat, Schluessel und Tunnel-Token kommen
# als Base64 und werden hier erneut geprueft (openssl bzw. install.sh).
#   apply   Umstellung: Sicherung -> install.sh --web-only <gepruefte Optionen> -> Pruefung der Webseite.
#           Schlaegt etwas fehl, wird sofort zurueckgestellt. Sonst "pending": Wird die neue Adresse nicht
#           innerhalb von 10 Minuten aus dem Browser bestaetigt, stellt ein Timer automatisch zurueck --
#           so sperrt man sich nicht aus (wie beim Aendern der Bildschirmaufloesung).
#   confirm Bestaetigung der neuen Adresse (die App prueft vorher den Bestaetigungscode).
#   revert  Sofort zurueckstellen (Abbrechen in der Oberflaeche bzw. Timer nach Ablauf der Frist).
set -euo pipefail
umask 022

CONF_FILE="${TICKET_SYSTEM_WEB_CONF:-/etc/ticket-system-web.conf}"
[[ -r "$CONF_FILE" ]] || { echo "Konfiguration $CONF_FILE fehlt" >&2; exit 1; }
# shellcheck disable=SC1090
source "$CONF_FILE"
: "${REPO_DIR:?REPO_DIR fehlt}" "${BRIDGE_DIR:=/var/lib/ticket-system-web}" "${CONFIRM_SECONDS:=600}"
REQ_DIR="$BRIDGE_DIR/requests"; STATE_DIR="$BRIDGE_DIR/state"; WORK_DIR="$BRIDGE_DIR/work"; BACKUP_DIR="$BRIDGE_DIR/backup"
LOCK_FILE="$BRIDGE_DIR/job.lock"
INSTALLER=(bash "$REPO_DIR/install.sh" --web-only)
SELF="$(readlink -f "$0")"
MAX_REQUEST_BYTES=200000
WEB_FILES=(ops/docker/.env ops/tls/custom/cert.pem ops/tls/custom/key.pem ops/secrets/cloudflared-token)

clean() { printf '%s' "${1:-}" | tr '\r\n\t' '   ' | tr -cd '[:print:]' | cut -c1-300; }
write_state() { # datei schluessel=wert...
  local file="$1" tmp pair; shift
  tmp="$(mktemp "$STATE_DIR/.tmp.XXXXXX")"
  for pair in "$@"; do printf '%s=%s\n' "${pair%%=*}" "$(clean "${pair#*=}")" >>"$tmp"; done
  chmod 0644 "$tmp"; mv -f "$tmp" "$STATE_DIR/$file"
}
state_value() { sed -n "s/^$2=//p" "$STATE_DIR/$1" 2>/dev/null | head -n 1; }
log_line() { clean "$1" >>"$STATE_DIR/apply.log"; printf '\n' >>"$STATE_DIR/apply.log"; }
env_value() { sed -n "s/^$1=//p" "$REPO_DIR/ops/docker/.env" 2>/dev/null | tail -n 1; }
iso() { date -u -d "@$1" +%Y-%m-%dT%H:%M:%SZ; }

# --- Pruefungen (zusaetzlich zur App und zu install.sh) ---------------------------------------------
valid_port() { [[ "$1" =~ ^[1-9][0-9]{0,4}$ ]] && ((10#$1 <= 65535)); }
valid_ipv4() {
  local octet IFS=.
  [[ "$1" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || return 1
  for octet in $1; do [[ "$octet" == 0 || "$octet" != 0* ]] && ((10#$octet <= 255)) || return 1; done
}
valid_host() {
  [[ ${#1} -le 253 && "$1" =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$ ]] && ! [[ "$1" =~ ^[0-9.]+$ ]]
}
valid_value() { # schluessel wert
  case "$1" in
    variant) [[ "$2" =~ ^(ip|dns|dns-custom|mdns|company-nat|company-proxy|company-tunnel|internet)$ ]] ;;
    domain|office_domain) valid_host "$2" ;;
    address) valid_ipv4 "$2" ;;
    email) [[ ${#2} -le 254 && "$2" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,63}$ ]] ;;
    https_port|office_port) valid_port "$2" ;;
    trusted_proxy) [[ "$2" == local || "$2" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}(/[0-9]{1,2})?$ ]] ;;
    office|antivirus) [[ "$2" =~ ^(on|off)$ ]] ;;
    office_mode) [[ "$2" =~ ^(port|subdomain)$ ]] ;;
    cert_b64|key_b64|token_b64) [[ "$2" =~ ^[A-Za-z0-9+/]+={0,2}$ ]] ;;
    confirm_hash) [[ "$2" =~ ^[0-9a-f]{64}$ ]] ;;
    # Abschlusszeile: eine unvollstaendig geschriebene Anfrage wird nie ausgefuehrt.
    end) [[ "$2" == ok ]] ;;
    *) return 1 ;;
  esac
}

# Liest eine Anfrage in das assoziative Feld REQ; jede unbekannte oder ungueltige Zeile verwirft alles.
parse_request() { # datei
  local line key value first=1
  REQ=()
  while IFS= read -r line || [[ -n "$line" ]]; do
    if [[ $first == 1 ]]; then first=0; continue; fi
    [[ -n "$line" ]] || continue
    [[ "$line" =~ ^([a-z][a-z0-9_]{0,19})=(.*)$ ]] || return 1
    key="${BASH_REMATCH[1]}"; value="${BASH_REMATCH[2]}"
    [[ -z "${REQ[end]+x}" ]] || return 1
    [[ -z "${REQ[$key]+x}" ]] || return 1
    valid_value "$key" "$value" || return 1
    REQ[$key]="$value"
  done <"$1"
  [[ -n "${REQ[variant]:-}" && "${REQ[end]:-}" == ok ]] || return 1
}

server_addresses() { (hostname -I 2>/dev/null || true) | tr ' ' '\n' | grep -E '^[0-9]+(\.[0-9]+){3}$' | grep -v '^127\.' || true; }

# Ein neuer Port muss frei sein -- ausser er gehoert bereits dieser Installation.
port_available() { # port
  local own
  for own in "$(env_value HTTPS_PORT)" "$(env_value OFFICE_PORT)"; do [[ "$1" != "$own" ]] || return 0; done
  [[ -z "$(ss -Hltn "sport = :$1" 2>/dev/null)" ]]
}

decode_to() { # base64 ziel max_bytes
  printf '%s' "$1" | base64 -d >"$2" 2>/dev/null || return 1
  chmod 0600 "$2"
  [[ -s "$2" && "$(wc -c <"$2")" -le "$3" ]]
}

# Uebersetzt eine gepruefte Anfrage in Optionen fuer install.sh --web-only (Feld ARGS).
build_args() { # arbeitsverzeichnis
  local work="$1" variant="${REQ[variant]}" domain="${REQ[domain]:-}" port
  ARGS=(--web-variant="$variant")
  case "$variant" in
    ip)
      [[ -n "${REQ[address]:-}" ]] || { log_line "IP-Adresse fehlt."; return 1; }
      server_addresses | grep -qx "${REQ[address]}" || { log_line "Die IP-Adresse gehoert nicht zu diesem Server."; return 1; }
      ARGS+=(--web-mode=direct --domain="${REQ[address]}" --tls=internal) ;;
    dns) [[ -n "$domain" && "$domain" != *.local ]] || { log_line "DNS-Name fehlt."; return 1; }
      ARGS+=(--web-mode=direct --domain="$domain" --tls=internal) ;;
    mdns) [[ "$domain" =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.local$ ]] || { log_line "Der Name muss die Form name.local haben."; return 1; }
      ARGS+=(--web-mode=direct --domain="$domain" --tls=internal) ;;
    dns-custom)
      [[ -n "$domain" && -n "${REQ[cert_b64]:-}" && -n "${REQ[key_b64]:-}" ]] || { log_line "Name, Zertifikat oder Schluessel fehlt."; return 1; }
      decode_to "${REQ[cert_b64]}" "$work/cert.pem" 65536 && decode_to "${REQ[key_b64]}" "$work/key.pem" 16384 \
        || { log_line "Zertifikat oder Schluessel ist ungueltig oder zu gross."; return 1; }
      ARGS+=(--web-mode=direct --domain="$domain" --tls=custom --tls-cert-file="$work/cert.pem" --tls-key-file="$work/key.pem") ;;
    company-nat|internet)
      [[ -n "$domain" && "$domain" != *.local && -n "${REQ[email]:-}" ]] || { log_line "Domain oder E-Mail-Adresse fehlt."; return 1; }
      ARGS+=(--web-mode=direct --domain="$domain" --tls=acme --acme-email="${REQ[email]}") ;;
    company-proxy)
      [[ -n "$domain" && -n "${REQ[trusted_proxy]:-}" ]] || { log_line "Domain oder Adresse des Reverse Proxys fehlt."; return 1; }
      ARGS+=(--web-mode=proxy --domain="$domain" --trusted-proxy="${REQ[trusted_proxy]}") ;;
    company-tunnel)
      [[ -n "$domain" ]] || { log_line "Domain fehlt."; return 1; }
      ARGS+=(--web-mode=tunnel --domain="$domain")
      if [[ -n "${REQ[token_b64]:-}" ]]; then
        decode_to "${REQ[token_b64]}" "$work/token" 4096 || { log_line "Tunnel-Token ist ungueltig."; return 1; }
        ARGS+=(--tunnel-token-file="$work/token")
      fi ;;
  esac
  # Nur HTTPS: es gibt genau einen Port (HTTPS). Der Tunnel spricht Caddy intern an und hat keinen;
  # Let's Encrypt prueft ausschliesslich ueber Port 443 (TLS-ALPN-01).
  if [[ -n "${REQ[https_port]:-}" ]]; then
    [[ "$variant" != company-tunnel ]] || { log_line "Beim Tunnel gibt es keinen HTTPS-Port nach aussen."; return 1; }
    if [[ ( "$variant" == company-nat || "$variant" == internet ) && "${REQ[https_port]}" != 443 ]]; then
      log_line "Let's Encrypt prueft nur ueber Port 443."; return 1
    fi
    port_available "${REQ[https_port]}" || { log_line "Port ${REQ[https_port]} ist auf dem Server bereits belegt."; return 1; }
    ARGS+=(--https-port="${REQ[https_port]}")
  fi
  case "${REQ[office]:-}" in
    on)
      ARGS+=(--enable-office-viewer --office-mode="${REQ[office_mode]:-port}")
      if [[ "${REQ[office_mode]:-port}" == port ]]; then
        port="${REQ[office_port]:-8443}"
        port_available "$port" || { log_line "Office-Port $port ist auf dem Server bereits belegt."; return 1; }
        ARGS+=(--office-port="$port")
      elif [[ -n "${REQ[office_domain]:-}" ]]; then
        ARGS+=(--office-domain="${REQ[office_domain]}")
      fi ;;
    off) ARGS+=(--disable-office-viewer) ;;
  esac
  case "${REQ[antivirus]:-}" in on) ARGS+=(--enable-antivirus) ;; off) ARGS+=(--disable-antivirus) ;; esac
}

# Neue Ports in der Server-Firewall freigeben (nur wenn ufw bzw. firewalld aktiv ist).
open_ports() {
  local port ports=()
  [[ "$(env_value WEB_MODE)" == direct ]] && ports+=("$(env_value HTTPS_PORT)")
  [[ "$(env_value ONLYOFFICE_ENABLED)" == true && "$(env_value OFFICE_MODE)" == port ]] && ports+=("$(env_value OFFICE_PORT)")
  for port in "${ports[@]}"; do
    valid_port "$port" || continue
    if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -qi '^Status: active'; then ufw allow "$port/tcp" >/dev/null || true; fi
    if command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then firewall-cmd --permanent --add-port="$port/tcp" >/dev/null || true; fi
  done
  if command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then firewall-cmd --reload >/dev/null || true; fi
}

backup_files() { # ziel
  local file
  rm -rf "$1"; install -d -m 0700 "$1"
  for file in "${WEB_FILES[@]}"; do
    if [[ -f "$REPO_DIR/$file" ]]; then mkdir -p "$1/$(dirname "$file")"; cp -p "$REPO_DIR/$file" "$1/$file"; fi
  done
}
restore_files() { # quelle
  local file
  [[ -f "$1/ops/docker/.env" ]] || return 1
  for file in "${WEB_FILES[@]}"; do
    if [[ -f "$1/$file" ]]; then
      if [[ "$file" == ops/docker/.env ]]; then cat "$1/$file" >"$REPO_DIR/$file"; else mkdir -p "$REPO_DIR/$(dirname "$file")"; cp -p "$1/$file" "$REPO_DIR/$file"; fi
    else
      rm -f "$REPO_DIR/$file"
    fi
  done
}

# Ausgabe des Installers bereinigt ins Protokoll (nur druckbare Zeichen, begrenzte Laenge).
run_installer() { # optionen...
  local rc line
  set +e
  "${INSTALLER[@]}" "$@" 2>&1 </dev/null | while IFS= read -r line || [[ -n "$line" ]]; do log_line "$line"; done
  rc="${PIPESTATUS[0]}"
  set -e
  return "$rc"
}

apply_state() { # status [zusaetzliche schluessel=wert]
  write_state apply.env "nonce=$JOB_NONCE" "status=$1" "startedAt=$JOB_STARTED" "updatedAt=$(iso "$(date +%s)")" "${@:2}"
}

run_apply() { # nonce
  JOB_NONCE="$1"; JOB_STARTED="$(iso "$(date +%s)")"
  local request="$WORK_DIR/job-$1.req" work="$WORK_DIR/job-$1" deadline
  : >"$STATE_DIR/apply.log"; chmod 0644 "$STATE_DIR/apply.log"
  declare -gA REQ
  if ! parse_request "$request"; then rm -f "$request"; apply_state failed "message=invalid_request"; return 1; fi
  rm -f "$request"
  install -d -m 0700 "$work"
  apply_state running "step=check"
  if ! build_args "$work"; then rm -rf "$work"; apply_state failed "message=check_failed"; return 1; fi
  backup_files "$BACKUP_DIR/$1"
  apply_state running "step=apply"
  log_line "Neue Einstellungen werden angewendet und geprueft."
  if ! run_installer "${ARGS[@]}"; then
    rm -rf "$work"
    log_line "Umstellung fehlgeschlagen -- der vorherige Stand wurde wiederhergestellt."
    # install.sh stellt bei Fehlern selbst zurueck; zur Sicherheit den gesicherten Stand erneut anwenden.
    restore_files "$BACKUP_DIR/$1" && run_installer >/dev/null 2>&1 || true
    rm -rf "${BACKUP_DIR:?}/$1"
    apply_state failed "message=apply_failed"
    return 1
  fi
  rm -rf "$work"
  open_ports
  deadline=$(( $(date +%s) + CONFIRM_SECONDS ))
  apply_state pending "url=$(env_value PUBLIC_URL)" "deadline=$(iso "$deadline")" "confirmHash=${REQ[confirm_hash]:-}"
  log_line "Umgestellt auf $(env_value PUBLIC_URL). Bitte innerhalb von $((CONFIRM_SECONDS / 60)) Minuten ueber die neue Adresse bestaetigen."
  # Ohne Bestaetigung automatisch zurueck (eigene, kurzlebige systemd-Unit).
  systemd-run --quiet --collect --unit "ticket-system-web-revert-${1:0:12}" --on-active="$CONFIRM_SECONDS" "$SELF" revert "$1" \
    || log_line "WARNUNG: Zeitgeber fuer das automatische Zuruecksetzen konnte nicht gestartet werden."
}

run_revert() { # nonce
  JOB_NONCE="$1"; JOB_STARTED="$(state_value apply.env startedAt)"
  [[ "$(state_value apply.env nonce)" == "$1" && "$(state_value apply.env status)" == pending ]] || return 0
  [[ -d "$BACKUP_DIR/$1" ]] || { apply_state failed "message=backup_missing"; return 1; }
  apply_state running "step=revert"
  log_line "Neue Adresse nicht bestaetigt -- der vorherige Stand wird wiederhergestellt."
  restore_files "$BACKUP_DIR/$1" || { apply_state failed "message=backup_missing"; return 1; }
  if run_installer; then apply_state reverted "url=$(env_value PUBLIC_URL)"; else apply_state failed "message=revert_failed"; fi
  rm -rf "${BACKUP_DIR:?}/$1"
}

run_confirm() { # nonce
  JOB_NONCE="$1"; JOB_STARTED="$(state_value apply.env startedAt)"
  [[ "$(state_value apply.env nonce)" == "$1" && "$(state_value apply.env status)" == pending ]] || return 1
  systemctl stop "ticket-system-web-revert-${1:0:12}.timer" >/dev/null 2>&1 || true
  rm -rf "${BACKUP_DIR:?}/$1"
  apply_state ok "url=$(env_value PUBLIC_URL)"
  log_line "Neue Adresse bestaetigt."
}

job() { # aktion nonce
  exec 9>"$LOCK_FILE"
  flock 9
  case "$1" in
    apply) run_apply "$2" || true ;;
    revert) run_revert "$2" || true ;;
  esac
}

dispatch() {
  install -d -m 0700 "$WORK_DIR" "$BACKUP_DIR"
  local file name entry="$WORK_DIR/entry" head action nonce count=0
  # Jeder Eintrag wird atomar in das root-eigene Verzeichnis verschoben, dort geprueft und danach
  # immer entfernt -- auch Symlinks, Verzeichnisse und falsch benannte Dateien.
  while IFS= read -r -d '' file; do
    count=$((count + 1)); [[ $count -le 20 ]] || break
    name="$(basename -- "$file")"
    rm -rf -- "$entry"
    mv -fT -- "$file" "$entry" 2>/dev/null || continue
    if [[ ! "$name" =~ ^[0-9A-Za-z._-]{1,80}\.req$ || -L "$entry" || ! -f "$entry" ]] || (( $(wc -c <"$entry") > MAX_REQUEST_BYTES )); then
      rm -rf -- "$entry"; continue
    fi
    head="$(head -c 100 "$entry" | head -n 1)"
    [[ "$head" =~ ^(apply|confirm|revert)\ ([0-9a-f]{32})$ ]] || { rm -f -- "$entry"; continue; }
    action="${BASH_REMATCH[1]}"; nonce="${BASH_REMATCH[2]}"
    case "$action" in
      apply)
        if ! flock -n "$LOCK_FILE" true || [[ "$(state_value apply.env status)" == pending ]]; then
          rm -f -- "$entry"; write_state accepted.env "nonce=$nonce" "result=web_change_in_progress"; continue
        fi
        mv -f -- "$entry" "$WORK_DIR/job-$nonce.req"
        systemd-run --quiet --collect --unit "ticket-system-web-job-${nonce:0:12}" --property=TimeoutStartSec=3600 "$SELF" job apply "$nonce"
        write_state accepted.env "nonce=$nonce" "result=started" ;;
      confirm)
        rm -f -- "$entry"
        if run_confirm "$nonce"; then write_state accepted.env "nonce=$nonce" "result=confirmed"
        else write_state accepted.env "nonce=$nonce" "result=nothing_pending"; fi ;;
      revert)
        rm -f -- "$entry"
        if [[ "$(state_value apply.env nonce)" == "$nonce" && "$(state_value apply.env status)" == pending ]]; then
          systemctl stop "ticket-system-web-revert-${nonce:0:12}.timer" >/dev/null 2>&1 || true
          systemd-run --quiet --collect --unit "ticket-system-web-job-r${nonce:0:11}" --property=TimeoutStartSec=3600 "$SELF" job revert "$nonce"
          write_state accepted.env "nonce=$nonce" "result=started"
        else
          write_state accepted.env "nonce=$nonce" "result=nothing_pending"
        fi ;;
    esac
  done < <(find "$REQ_DIR" -mindepth 1 -maxdepth 1 -print0 2>/dev/null | sort -z)
}

case "${1:-dispatch}" in
  dispatch) dispatch ;;
  job) [[ "${2:-}" =~ ^(apply|revert)$ && "${3:-}" =~ ^[0-9a-f]{32}$ ]] && job "$2" "$3" ;;
  # Vom Timer: nach Ablauf der Frist ohne Bestaetigung zurueckstellen.
  revert) [[ "${2:-}" =~ ^[0-9a-f]{32}$ ]] && job revert "$2" ;;
  *) echo "Verwendung: $0 [dispatch|job <apply|revert> <nonce>|revert <nonce>]" >&2; exit 2 ;;
esac
