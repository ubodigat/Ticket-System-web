#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
fixture=$(mktemp -d "${TMPDIR:-/tmp}/ticket-installer-test.XXXXXXXX")
# Only the explicit mktemp-created directory may be recursively removed.
case "$fixture" in */ticket-installer-test.*) ;; *) exit 1;; esac
trap 'rm -rf -- "$fixture"' EXIT
# "! befehl" bricht unter set -e nie ab (negierte Befehle sind ausgenommen) -- deshalb refute.
refute() { if "$@"; then echo "::error file=app/tests/installer-security.sh::unerwartet erfolgreich: $*" >&2; return 1; fi; }
mkdir -p "$fixture/bin" "$fixture/repo/app/docker" "$fixture/repo/app/config"
cp "$root/app/tests/fixtures/docker" "$root/app/tests/fixtures/mariadb" "$fixture/bin/"
chmod +x "$fixture/bin/docker" "$fixture/bin/mariadb"
export PATH="$fixture/bin:$PATH"
export FIXTURE_LOG="$fixture/commands"
# Den echten Prolog ohne Installationsablauf pruefen: Funktionsfehler muessen eine sichere
# Zeilendiagnose erzeugen und mit dem urspruenglichen Fehlercode abbrechen.
sed '/^# --- Ablauf /,$d' "$root/install/install.sh" > "$fixture/error-probe.sh"
cat >> "$fixture/error-probe.sh" <<'PROBE'
diagnostic_probe() {
  local secret='DO-NOT-LOG-THIS-CREDENTIAL'
  bash -c 'exit 23' "$secret"
}
diagnostic_probe
echo 'UNEXPECTED-CONTINUATION'
PROBE
probe_code=0
CI=true bash "$fixture/error-probe.sh" > "$fixture/error-probe.log" 2>&1 || probe_code=$?
[[ "$probe_code" == 23 ]] || { cat "$fixture/error-probe.log"; echo 'Installer lost failure status' >&2; exit 1; }
grep -q '::error file=install/install.sh,line=' "$fixture/error-probe.log"
grep -q 'Exitcode 23; Funktion diagnostic_probe' "$fixture/error-probe.log"
refute grep -q 'DO-NOT-LOG-THIS-CREDENTIAL\|UNEXPECTED-CONTINUATION' "$fixture/error-probe.log"

# Echter Ersteinrichtungs-Kontrollfluss bis vor den Image-Build, ausschliesslich im Temp-Verzeichnis.
# Paket-/Dockerinstallation und chown werden ersetzt; kryptografische Dateien entstehen mit dem
# bereits vorhandenen openssl. Es werden weder Dienste noch Container gestartet.
if [[ "$(uname -s)" == Linux ]]; then
sed '/^# --- Ablauf /,$d' "$root/install/install.sh" > "$fixture/fresh-probe.sh"
cat >> "$fixture/fresh-probe.sh" <<'FRESH'
REPO_DIR="$FRESH_FIXTURE"
APP_DIR="$REPO_DIR/app"; CONFIG_DIR="$APP_DIR/config"; SECRETS_DIR="$CONFIG_DIR/secrets"
TLS_DIR="$CONFIG_DIR/tls/mariadb"; ENV_FILE="$CONFIG_DIR/.env"
UPDATE_BRIDGE_HOST_DIR="$REPO_DIR/bridge"
rerun_from_clone_if_needed() { :; }
ensure_base_packages() { :; }
ensure_docker() { :; }
migrate_old_layout() { :; }
server_addresses() { printf '192.0.2.1\n'; }
run_root() {
  case "$1" in
    docker) [[ "$*" == 'docker volume inspect ticket-system_mariadb-data' ]] || exit 99; return 1 ;;
    chown) return 0 ;;
    *) "$@" ;;
  esac
}
FRESH
sed -n '/^# --- Ablauf /,$p' "$root/install/install.sh" | sed '/^log "Ticketsystem bauen/,$d' >> "$fixture/fresh-probe.sh"
FRESH_FIXTURE="$fixture/fresh" CI=true bash "$fixture/fresh-probe.sh" --https-port=8443 > "$fixture/fresh-probe.log" 2>&1 \
  || { cat "$fixture/fresh-probe.log"; exit 1; }
grep -q '^HTTPS_PORT=8443$' "$fixture/fresh/app/config/.env"
test -s "$fixture/fresh/app/config/secrets/app.kek"
test -s "$fixture/fresh/app/config/secrets/mariadb-encryption/keyfile.enc"
test -s "$fixture/fresh/app/config/tls/mariadb/server-cert.pem"
test -d "$fixture/fresh/bridge/requests"
chmod u+w "$fixture/fresh/app/config/secrets/mariadb-encryption"
else
  printf 'Fresh-install OpenSSL preflight: Linux-only (skipped on this host).\n'
fi
envfile="$fixture/repo/app/config/.env"
printf 'DB_NAME=ticketsystem\nDB_USER=ticketapp\nDB_PASSWORD=MigrationPassword==\nDB_RUNTIME_USER=ticketapp_rt\nDB_RUNTIME_PASSWORD=RuntimePassword==\nDB_ROOT_PASSWORD=RootPassword==\n' > "$envfile"
sh "$root/app/scripts/provision-db.sh" "$fixture/repo"
grep -q "IDENTIFIED BY 'RuntimePassword=='" "$FIXTURE_LOG"
grep -q 'password="RuntimePassword=="' "$FIXTURE_LOG"
grep -q 'REVOKE ALL PRIVILEGES' "$FIXTURE_LOG"
# So wie die App: ueber den Unix-Socket, die Datenbank hat kein Netz.
grep -q -- '--protocol=socket' "$FIXTURE_LOG.args"
refute grep -q 'Password' "$FIXTURE_LOG.args"
grep -q '^DB_PASSWORD=MigrationPassword==$' "$envfile"
grep -q '^DB_RUNTIME_PASSWORD=RuntimePassword==$' "$envfile"
sed '/^DB_ROOT_PASSWORD=/d; /^DB_RUNTIME_/d' "$envfile" > "$envfile.next"
mv "$envfile.next" "$envfile"
sh "$root/app/scripts/provision-db.sh" "$fixture/repo" --recover-only
grep -q '^DB_ROOT_PASSWORD=recovered-root$' "$envfile"
sh "$root/app/scripts/provision-db.sh" "$fixture/repo"
grep -q '^DB_RUNTIME_USER=ticketapp_rt$' "$envfile"
cp "$envfile" "$fixture/before"
if MOCK_DB_FAIL=1 sh "$root/app/scripts/provision-db.sh" "$fixture/repo"; then echo 'Expected account verification failure' >&2; exit 1; fi
cmp "$envfile" "$fixture/before"
sed '/^DB_ROOT_PASSWORD=/d' "$envfile" > "$envfile.next"
mv "$envfile.next" "$envfile"
if MOCK_ROOT_MISSING=1 sh "$root/app/scripts/provision-db.sh" "$fixture/repo" --recover-only; then echo 'Missing root password must fail closed' >&2; exit 1; fi
# Test the real verification function without running the installer's system operations.
sed -n '/^verify_installation() {/,/^}/p' "$root/install/install.sh" > "$fixture/verify.sh"
source "$fixture/verify.sh"
mkdir -p "$fixture/verified/app" "$fixture/verified/install"
(
  cd "$fixture/verified"
  git init -q
  printf 'reviewed source\n' > app/app.txt
  printf 'website\n' > index.html
  sha256sum --text app/app.txt > install/install-manifest.sha256
  git add -- app/app.txt index.html install/install-manifest.sha256
)
INSTALL_MANIFEST_SHA256=$(sha256sum "$fixture/verified/install/install-manifest.sha256" | cut -d' ' -f1)
# Die Webseite im Hauptverzeichnis gehoert nicht zum Ticketsystem: ihre Aenderung stoert nicht.
printf 'changed website\n' > "$fixture/verified/index.html"
verify_installation "$fixture/verified"
printf 'injected source\n' >> "$fixture/verified/app/app.txt"
if verify_installation "$fixture/verified" >/dev/null 2>&1; then echo 'Modified source must fail verification' >&2; exit 1; fi
printf 'reviewed source\n' > "$fixture/verified/app/app.txt"
printf 'unexpected execution input\n' > "$fixture/verified/app/injected.txt"
git -C "$fixture/verified" add -- app/injected.txt
if verify_installation "$fixture/verified" >/dev/null 2>&1; then echo 'Additional tracked source must fail verification' >&2; exit 1; fi
bash -n "$root/install/install.sh"
# Probe public pages, never the intentionally blocked /health path. Simulate Caddy
# starting late, a missing module and a misleading HTML fallback for JavaScript.
sed -n '/^probe_public_asset() {/,/^}/p; /^verify_public_web() {/,/^}/p' "$root/install/install.sh" > "$fixture/web-probe.sh"
source "$fixture/web-probe.sh"
mkdir -p "$fixture/site/web/js/admin"
touch "$fixture/site/web/script.js" "$fixture/site/web/js/admin/extra-probe.js"
APP_DIR="$fixture/site"
curl() {
  local url="${!#}"
  printf '%s\n' "$url" >> "$fixture/web-requests"
  if [[ "$url" == */health ]]; then return 1; fi
  if [[ "$url" == */dashboard.html ]]; then
    if [[ "$PROBE_CASE" == 'starting' && ! -f "$fixture/started" ]]; then
      touch "$fixture/started"; return 7
    fi
    if [[ "$PROBE_CASE" == 'unreachable' ]]; then return 7; fi
    printf '200 text/html; charset=utf-8'
  elif [[ "$url" == */style.css ]]; then printf '200 text/css; charset=utf-8'
  elif [[ "$url" == */extra-probe.js && "$PROBE_CASE" == 'missing' ]]; then printf '404 text/plain'
  elif [[ "$url" == */extra-probe.js && "$PROBE_CASE" == 'html-fallback' ]]; then printf '200 text/html'
  else printf '200 application/javascript; charset=utf-8'; fi
}
sleep() { :; }
PROBE_CASE=starting
verify_public_web 'https://192.0.2.1:8443'
grep -q 'https://192.0.2.1:8443/js/admin/extra-probe.js' "$fixture/web-requests"
refute grep -q '/health' "$fixture/web-requests"
for PROBE_CASE in missing html-fallback unreachable; do
  if verify_public_web 'https://192.0.2.1' >/dev/null 2>&1; then
    echo "Public website verification must fail for $PROBE_CASE" >&2; exit 1
  fi
done
unset -f curl sleep
# Render the real summary with fake credentials; redirected logs must contain no ANSI codes.
sed -n '/^print_installation_summary() {/,/^}/p; /^public_env_value() {/,/^}/p' "$root/install/install.sh" > "$fixture/summary.sh"
source "$fixture/summary.sh"
PUBLIC_URL='https://192.0.2.1:8443'
REPO_DIR="$fixture/repo"
ENV_FILE="$fixture/repo/app/config/.env"
printf 'HTTPS_PORT=8443\nSETUP_TOKEN=example-token%%with-equals==\n' >> "$ENV_FILE"
NO_COLOR=1 print_installation_summary > "$fixture/summary.txt"
grep -Fq '[OK] Installation abgeschlossen' "$fixture/summary.txt"
grep -Fq 'https://192.0.2.1:8443/setup' "$fixture/summary.txt"
grep -Fq 'example-token%with-equals==' "$fixture/summary.txt"
grep -Fq "Konfiguration  $ENV_FILE" "$fixture/summary.txt"
grep -Fq -- '--reset-address' "$fixture/summary.txt"
grep -Fq 'nur HTTPS (Port 8443)' "$fixture/summary.txt"
refute grep -Fq '$PUBLIC_URL' "$fixture/summary.txt"
refute grep -q $'\033' "$fixture/summary.txt"
TERM=xterm print_installation_summary > "$fixture/summary-default.txt"
refute grep -q $'\033' "$fixture/summary-default.txt"
sh -n "$root/app/scripts/provision-db.sh"
# Unbekannte und frueher gueltige Optionen brechen ab, bevor irgendetwas geaendert wird.
for option in --public-domain=helpdesk.example.test --https-port=0 --https-port=70000 '--https-port=443;id' --enable-updates\ --disable-updates; do
  # shellcheck disable=SC2086
  if bash "$root/install/install.sh" $option >/dev/null 2>&1; then echo "Option must be rejected: $option" >&2; exit 1; fi
done
# Uebernahme einer aelteren Installation: Schluessel und Zugangsdaten bleiben, alte Schalter entfallen.
sed -n '/^migrate_old_layout() {/,/^}/p' "$root/install/install.sh" > "$fixture/migrate.sh"
source "$fixture/migrate.sh"
log() { :; }
run_root() { if [[ "$1" == systemctl || "$1" == rm ]]; then return 0; fi; "$@"; }
REPO_DIR="$fixture/old"; APP_DIR="$REPO_DIR/app"; CONFIG_DIR="$APP_DIR/config"; SECRETS_DIR="$CONFIG_DIR/secrets"; TLS_DIR="$CONFIG_DIR/tls/mariadb"; ENV_FILE="$CONFIG_DIR/.env"
mkdir -p "$REPO_DIR/ops/docker" "$REPO_DIR/ops/secrets" "$REPO_DIR/ops/tls/mariadb" "$APP_DIR"
printf 'DB_PASSWORD=a==\nWEB_MODE=direct\nHTTPS_PORT=8443\nONLYOFFICE_ENABLED=true\n' > "$REPO_DIR/ops/docker/.env"
printf 'kek' > "$REPO_DIR/ops/secrets/app.kek"; printf 'ca' > "$REPO_DIR/ops/tls/mariadb/ca.pem"
migrate_old_layout
[[ "$(cat "$ENV_FILE")" == $'DB_PASSWORD=a==\nHTTPS_PORT=8443' ]] || { echo 'Old settings were not taken over correctly' >&2; exit 1; }
[[ "$(cat "$SECRETS_DIR/app.kek")" == kek && "$(cat "$TLS_DIR/ca.pem")" == ca ]] || { echo 'Old keys were not taken over' >&2; exit 1; }
unset -f run_root log
# Host-Updater (Security-Audit N-3): nur gueltige Anfragen, keine Symlinks, Antwort je Anfrage.
bash -n "$root/app/scripts/updater/ticket-system-updater.sh"
bridge="$fixture/bridge"
mkdir -p "$bridge/requests" "$bridge/state" "$fixture/updrepo" "$fixture/keys"
git -C "$fixture/updrepo" init -q
printf 'REPO_DIR=%q\nBRIDGE_DIR=%q\nKEY_DIR=%q\nARM_FILE=%q\n' "$fixture/updrepo" "$bridge" "$fixture/keys" "$fixture/armed" > "$fixture/updater.conf"
run_nonce=0123456789abcdef0123456789abcdef
status_nonce=fedcba9876543210fedcba9876543210
printf 'run %s %s\n' "$run_nonce" aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa > "$bridge/requests/1-a.req"
printf 'status %s -\n' "$status_nonce" > "$bridge/requests/2-b.req"
printf 'run %s ; rm -rf /\n' "$run_nonce" > "$bridge/requests/3-c.req"
printf 'keep me\n' > "$fixture/outside"
ln -s "$fixture/outside" "$bridge/requests/4-d.req"
ln -s "$fixture/outside" "$bridge/requests/5-e.txt"
printf 'junk\n' > "$bridge/requests/6-f.tmp"
mkdir "$bridge/requests/7-g.req" "$bridge/requests/8-h"
printf 'keep me too\n' > "$fixture/outside2"
ln -s "$fixture/outside2" "$bridge/requests/8-h/link"
# Unter Linux (CI, Server) muss ln -s einen echten Symlink anlegen; Git Bash unter Windows kopiert nur.
if [[ "$(uname -s)" == Linux && ! -L "$bridge/requests/4-d.req" ]]; then echo 'Symlink fixture was not created' >&2; exit 1; fi
TICKET_SYSTEM_UPDATER_CONF="$fixture/updater.conf" bash "$root/app/scripts/updater/ticket-system-updater.sh" dispatch
grep -q "^nonce=$run_nonce$" "$bridge/state/accepted.env"
grep -q '^result=update_not_armed$' "$bridge/state/accepted.env"
grep -q "^nonce=$status_nonce$" "$bridge/state/status.env"
grep -q '^armed=0$' "$bridge/state/status.env"
[[ -z "$(ls -A "$bridge/requests")" ]] || { echo "Updater left request entries behind: $(ls -A "$bridge/requests")" >&2; exit 1; }
grep -q '^keep me$' "$fixture/outside"
grep -q '^keep me too$' "$fixture/outside2"
echo 'Installer credential preservation, root recovery, account verification and failure handling: OK'
