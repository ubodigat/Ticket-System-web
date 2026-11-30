#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
fixture=$(mktemp -d "${TMPDIR:-/tmp}/ticket-web-tls.XXXXXXXX")
case "$fixture" in */ticket-web-tls.*) ;; *) exit 1;; esac
trap 'rm -rf -- "$fixture"' EXIT
for fn in set_env_var public_env_value valid_ipv4 valid_public_host valid_proxy_cidr subnet_gateway_cidr ensure_public_env_defaults probe_public_asset \
  configure_web_only office_public_url set_compose_profile valid_tunnel_token ensure_tunnel_token apply_tunnel_service verify_web_for_mode \
  print_upstream_hints assert_clean_install_checkout custom_certificate_ok install_custom_certificate configure_office configure_antivirus \
  compose_profile_on apply_module_services apply_mdns publish_web_state backup_web_files restore_web_files restart_web_services \
  fetch_internal_ca open_firewall_ports; do
  sed -n "/^${fn}() {/,/^}/p" "$root/install.sh" >> "$fixture/functions.sh"
done
source "$fixture/functions.sh"
log() { :; }; warn() { :; }
MDNS_UNIT="$fixture/no-mdns.service"; WEB_BRIDGE_HOST_DIR="$fixture/no-web-bridge"; INTERNAL_CA_FILE="$fixture/no-ca/ca.crt"
HTTPS_PORT_ARG=''; TLS_CERT_FILE_ARG=''; TLS_KEY_FILE_ARG=''; WEB_VARIANT_ARG=''
ENABLE_OFFICE_VIEWER=false; DISABLE_OFFICE_VIEWER=false; OFFICE_MODE_ARG=''; OFFICE_PORT_ARG=''; OFFICE_DOMAIN_ARG=''
ENABLE_ANTIVIRUS=false; DISABLE_ANTIVIRUS=false
detect_primary_ip() { printf '192.0.2.55\n'; }
PUBLIC_DOMAIN_ARG=''; ACME_EMAIL_ARG=''; TLS_MODE_ARG=''; DEV_MODE=false
ENV_FILE="$fixture/.env"
# Fresh installation: no saved configuration, ports or TLS policy.
touch "$ENV_FILE"
ensure_public_env_defaults
[[ "$(public_env_value PUBLIC_DOMAIN)" == 192.0.2.55 ]]
[[ "$(public_env_value PUBLIC_URL)" == https://192.0.2.55 ]]
[[ "$(public_env_value TLS_POLICY)" == internal ]]
# Nur HTTPS: es gibt keinen HTTP-Port.
! grep -q '^HTTP_PORT=' "$ENV_FILE"
[[ "$(public_env_value HTTPS_PORT)" == 443 ]]
[[ "$(public_env_value BIND_ADDRESS)" == 0.0.0.0 ]]
: > "$ENV_FILE"
PUBLIC_DOMAIN_ARG=support.example.com; TLS_MODE_ARG=internal
ensure_public_env_defaults
[[ "$(public_env_value PUBLIC_URL)" == https://support.example.com ]]
[[ "$(public_env_value TLS_POLICY)" == internal ]]
: > "$ENV_FILE"
PUBLIC_DOMAIN_ARG=support.example.com; TLS_MODE_ARG=acme; ACME_EMAIL_ARG=operator@example.org
ensure_public_env_defaults
[[ "$(public_env_value PUBLIC_URL)" == https://support.example.com ]]
[[ "$(public_env_value TLS_POLICY)" == operator@example.org ]]
PUBLIC_DOMAIN_ARG=''; ACME_EMAIL_ARG=''; TLS_MODE_ARG=''
cat > "$ENV_FILE" <<'ENV'
PUBLIC_DOMAIN=192.0.2.55
HTTP_PORT=8080
HTTPS_PORT=8443
BIND_ADDRESS=192.0.2.55
ACME_EMAIL=admin@example.invalid
TLS_POLICY=internal
DB_PASSWORD=preserve-secret==
COOKIE_SECRET=preserve-cookie
INSTALLATION_ID=preserve-id
ENV
chmod 0600 "$ENV_FILE"
PUBLIC_DOMAIN_ARG=support.example.com; TLS_MODE_ARG=internal
ensure_public_env_defaults
[[ "$(public_env_value PUBLIC_DOMAIN)" == support.example.com ]]
[[ "$(public_env_value TLS_MODE)" == internal ]]
[[ "$(public_env_value TLS_POLICY)" == internal ]]
[[ "$(public_env_value PUBLIC_URL)" == https://support.example.com:8443 ]]
[[ "$(public_env_value BIND_ADDRESS)" == 192.0.2.55 ]]
! grep -q '^HTTP_PORT=' "$ENV_FILE" # Ein frueherer HTTP-Port wird entfernt.
grep -q '^DB_PASSWORD=preserve-secret==$' "$ENV_FILE"
grep -q '^COOKIE_SECRET=preserve-cookie$' "$ENV_FILE"
grep -q '^INSTALLATION_ID=preserve-id$' "$ENV_FILE"
ACME_EMAIL_ARG=operator@example.org; TLS_MODE_ARG=internal
ensure_public_env_defaults
ACME_EMAIL_ARG=''; TLS_MODE_ARG=''; PUBLIC_DOMAIN_ARG=''
ensure_public_env_defaults
[[ "$(public_env_value TLS_POLICY)" == internal ]] # Internal mode survives an email and rerun.
# Let's Encrypt prueft ohne HTTP nur ueber Port 443 (TLS-ALPN-01): mit Port 8443 abgelehnt.
cp "$ENV_FILE" "$fixture/acme-before"
TLS_MODE_ARG=acme
if ensure_public_env_defaults >/dev/null 2>&1; then echo 'ACME on port 8443 accepted' >&2; exit 1; fi
cmp "$fixture/acme-before" "$ENV_FILE"
HTTPS_PORT_ARG=443; ensure_public_env_defaults
[[ "$(public_env_value TLS_POLICY)" == operator@example.org ]]
TLS_MODE_ARG=internal; HTTPS_PORT_ARG=8443; ensure_public_env_defaults; HTTPS_PORT_ARG=''
cp "$ENV_FILE" "$fixture/before"
for bad_host in 'https://ticket.example.org' 'ticket.example.org:443' 'ticket.example.org/path' 'ticket.example.org { respond injected }' '256.1.1.1' '001.2.3.4' $'ticket.example.org\nTLS_POLICY=attacker'; do
  PUBLIC_DOMAIN_ARG="$bad_host"
  if ensure_public_env_defaults >/dev/null 2>&1; then echo "Accepted invalid hostname: $bad_host" >&2; exit 1; fi
  cmp "$fixture/before" "$ENV_FILE"
done
PUBLIC_DOMAIN_ARG=support.example.com
HTTPS_PORT=65536
if ensure_public_env_defaults >/dev/null 2>&1; then echo 'Invalid port accepted' >&2; exit 1; fi
cmp "$fixture/before" "$ENV_FILE"; unset HTTPS_PORT
ACME_EMAIL_ARG=$'attacker@example.org\nTLS_POLICY=other'
if ensure_public_env_defaults >/dev/null 2>&1; then echo 'Injected email accepted' >&2; exit 1; fi
cmp "$fixture/before" "$ENV_FILE"; ACME_EMAIL_ARG=''
PUBLIC_DOMAIN_ARG=192.0.2.55; TLS_MODE_ARG=acme
if ensure_public_env_defaults >/dev/null 2>&1; then echo 'ACME with IP accepted' >&2; exit 1; fi
cmp "$fixture/before" "$ENV_FILE"
PUBLIC_DOMAIN_ARG=support.example.com; TLS_MODE_ARG=internal

# Local probes must preserve SNI and verify a certificate; no -k / --insecure.
WEB_PROBE_CA_FILE="$fixture/root.crt"; WEB_PROBE_RESOLVE=support.example.com:8443:127.0.0.1
curl() { printf '%s\n' "$@" > "$fixture/curl-args"; [[ "${REJECT_CERT:-0}" == 0 ]] || return 60; printf '200 text/html; charset=utf-8'; }
probe_public_asset https://support.example.com:8443/index.html text/html
grep -Fxq -- --cacert "$fixture/curl-args"
grep -Fxq -- --resolve "$fixture/curl-args"
grep -Fxq -- https://support.example.com:8443/index.html "$fixture/curl-args"
! grep -Exq -- '-k|--insecure' "$fixture/curl-args"
if REJECT_CERT=1 probe_public_asset https://support.example.com:8443/index.html text/html; then echo 'Certificate failure ignored' >&2; exit 1; fi

# Reverse proxy and Zero Trust tunnel modes.
saved_env="$ENV_FILE"; ENV_FILE="$fixture/mode.env"
cat > "$ENV_FILE" <<'ENV'
PUBLIC_DOMAIN=192.0.2.55
HTTP_PORT=80
HTTPS_PORT=8443
BIND_ADDRESS=0.0.0.0
ACME_EMAIL=admin@example.invalid
TLS_POLICY=internal
TLS_MODE=internal
ENV
[[ "$(subnet_gateway_cidr 172.30.250.0/24)" == 172.30.250.1/32 ]]
[[ "$(subnet_gateway_cidr 10.20.30.77/16)" == 10.20.0.1/32 ]]
if subnet_gateway_cidr 'x/24' >/dev/null 2>&1; then echo 'Invalid subnet accepted' >&2; exit 1; fi
TLS_MODE_ARG=''; ACME_EMAIL_ARG=''; PUBLIC_DOMAIN_ARG=support.example.com; WEB_MODE_ARG=proxy; TRUSTED_PROXY_ARG=''
cp "$ENV_FILE" "$fixture/mode-before"
if ensure_public_env_defaults >/dev/null 2>&1; then echo 'Proxy mode without trusted proxy accepted' >&2; exit 1; fi
cmp "$fixture/mode-before" "$ENV_FILE"
for bad_proxy in 0.0.0.0/0 10.0.0.0/8 127.0.0.1 192.0.2.1/33 '192.0.2.1 respond' $'192.0.2.1\nTLS_POLICY=x' 'local; id' 256.1.1.1 2001:db8::1; do
  TRUSTED_PROXY_ARG="$bad_proxy"
  if ensure_public_env_defaults >/dev/null 2>&1; then echo "Accepted invalid trusted proxy: $bad_proxy" >&2; exit 1; fi
  cmp "$fixture/mode-before" "$ENV_FILE"
done
TRUSTED_PROXY_ARG=192.0.2.10; TLS_MODE_ARG=acme
if ensure_public_env_defaults >/dev/null 2>&1; then echo 'TLS option accepted in proxy mode' >&2; exit 1; fi
TLS_MODE_ARG=''; PUBLIC_DOMAIN_ARG=192.0.2.80
if ensure_public_env_defaults >/dev/null 2>&1; then echo 'Proxy mode with an IP address accepted' >&2; exit 1; fi
cmp "$fixture/mode-before" "$ENV_FILE"
PUBLIC_DOMAIN_ARG=support.example.com
ensure_public_env_defaults
[[ "$(public_env_value WEB_MODE)" == proxy && "$(public_env_value CADDY_SITE_MODE)" == proxy ]]
[[ "$(public_env_value UPSTREAM_PROXY_CIDR)" == 192.0.2.10/32 ]]
[[ "$(public_env_value PUBLIC_URL)" == https://support.example.com ]] # The proxy serves 443, not HTTPS_PORT.
[[ "$(public_env_value TLS_POLICY)" == internal && "$(public_env_value BIND_ADDRESS)" == 0.0.0.0 ]]
# Auch zwischen Proxy und Caddy nur HTTPS (interne CA).
[[ "$(public_env_value TLS_MODE)" == internal ]]
# A rerun without options keeps the mode and the trusted proxy.
WEB_MODE_ARG=''; TRUSTED_PROXY_ARG=''; PUBLIC_DOMAIN_ARG=''
ensure_public_env_defaults
[[ "$(public_env_value WEB_MODE)" == proxy && "$(public_env_value UPSTREAM_PROXY_CIDR)" == 192.0.2.10/32 ]]
WEB_MODE_ARG=proxy; TRUSTED_PROXY_ARG=local; HTTPS_PORT_ARG=9443
ensure_public_env_defaults
[[ "$(public_env_value UPSTREAM_PROXY_CIDR)" == 172.30.250.1/32 && "$(public_env_value HTTPS_PORT)" == 9443 ]]
TRUSTED_PROXY_ARG=192.0.2.0/24; HTTPS_PORT_ARG=8443
ensure_public_env_defaults
[[ "$(public_env_value UPSTREAM_PROXY_CIDR)" == 192.0.2.0/24 ]]
HTTPS_PORT_ARG=''
WEB_MODE_ARG=tunnel
if ensure_public_env_defaults >/dev/null 2>&1; then echo '--trusted-proxy accepted in tunnel mode' >&2; exit 1; fi
TRUSTED_PROXY_ARG=''; HTTPS_PORT_ARG=8443
if ensure_public_env_defaults >/dev/null 2>&1; then echo '--https-port accepted in tunnel mode' >&2; exit 1; fi
HTTPS_PORT_ARG=''
ensure_public_env_defaults
[[ "$(public_env_value WEB_MODE)" == tunnel && "$(public_env_value CADDY_SITE_MODE)" == proxy ]]
[[ "$(public_env_value UPSTREAM_PROXY_CIDR)" == 172.30.251.0/24 && "$(public_env_value BIND_ADDRESS)" == 127.0.0.1 ]]
[[ "$(public_env_value PUBLIC_URL)" == https://support.example.com ]]
# Back to direct HTTPS: listen on all addresses again, trust no upstream, keep the HTTPS port.
WEB_MODE_ARG=direct; TLS_MODE_ARG=internal
ensure_public_env_defaults
[[ "$(public_env_value WEB_MODE)" == direct && "$(public_env_value CADDY_SITE_MODE)" == direct ]]
[[ -z "$(public_env_value UPSTREAM_PROXY_CIDR)" && "$(public_env_value BIND_ADDRESS)" == 0.0.0.0 ]]
[[ "$(public_env_value PUBLIC_URL)" == https://support.example.com:8443 ]]
WEB_MODE_ARG=''; TLS_MODE_ARG=''; PUBLIC_DOMAIN_ARG=''

# Compose profiles are switched individually.
printf 'COMPOSE_PROFILES=office-viewer,antivirus\n' >> "$ENV_FILE"
set_compose_profile tunnel on; set_compose_profile tunnel on
[[ "$(public_env_value COMPOSE_PROFILES)" == office-viewer,antivirus,tunnel ]]
set_compose_profile tunnel off
[[ "$(public_env_value COMPOSE_PROFILES)" == office-viewer,antivirus ]]

# Tunnel tokens: strict format, stored as a read-only file, never taken from the command line.
token="$(printf '%s' '{"a":"0123456789abcdef0123456789abcdef","t":"11111111-2222-4333-8444-555555555555","s":"c2VjcmV0c2VjcmV0c2VjcmV0c2VjcmV0"}' | base64 | tr -d '\n')"
valid_tunnel_token "$token"
for bad_token in abc "$token x" $'line\nTLS_POLICY=x' "$(printf '%s' '{"x":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789"}' | base64 | tr -d '\n')"; do
  if valid_tunnel_token "$bad_token"; then echo 'Invalid tunnel token accepted' >&2; exit 1; fi
done
SCRIPT_DIR="$fixture/tokenrepo"; mkdir -p "$SCRIPT_DIR/ops/secrets"
run_root() { "$@"; }
if ensure_tunnel_token < /dev/null > /dev/null 2>&1; then echo 'Missing tunnel token accepted' >&2; exit 1; fi
CLOUDFLARE_TUNNEL_TOKEN=bogus
if ensure_tunnel_token < /dev/null > /dev/null 2>&1; then echo 'Bogus tunnel token accepted' >&2; exit 1; fi
[[ ! -e "$SCRIPT_DIR/ops/secrets/cloudflared-token" ]]
CLOUDFLARE_TUNNEL_TOKEN="$token" ensure_tunnel_token < /dev/null
[[ "$(cat "$SCRIPT_DIR/ops/secrets/cloudflared-token")" == "$token" ]]
[[ "$(stat -c %a "$SCRIPT_DIR/ops/secrets/cloudflared-token")" == 400 ]]
if ls "$SCRIPT_DIR/ops/secrets" | grep -q 'cloudflared-token\.'; then echo 'Temporary token file left behind' >&2; exit 1; fi
unset CLOUDFLARE_TUNNEL_TOKEN
ensure_tunnel_token < /dev/null # An existing token is kept.
printf '%s\n' "$token" > "$fixture/token-file"
TUNNEL_TOKEN_FILE_ARG="$fixture/token-file" ensure_tunnel_token < /dev/null
unset -f run_root
ENV_FILE="$saved_env"

# Exercise the narrow repair path with command test doubles (not real Docker).
mkdir -p "$fixture/repo/ops/docker"
cp "$ENV_FILE" "$fixture/repo/ops/docker/.env"
SCRIPT_DIR="$fixture/repo"; INTERNAL_CA_FILE="$SCRIPT_DIR/ops/tls/ca/ca.crt"
docker() { :; }
fetch_internal_ca() { printf 'fetch-ca\n' >> "$fixture/docker-commands"; }
run_root() { printf '%s\n' "$*" >> "$fixture/docker-commands"; if [[ "${BAD_CADDY:-0}" == 1 && "$*" == *'caddy validate'* ]]; then return 1; fi; }
prepare_web_probe() { WEB_PROBE_CA_FILE=''; }
verify_public_web() { [[ "$1" == https://support.example.com:8443 ]]; }
web_failure_help() { :; }
configure_web_only > "$fixture/repair-output"
grep -q -- 'up -d --no-deps --force-recreate app caddy' "$fixture/docker-commands"
! grep -Eq -- 'schema|migrate|backup.sh|build|down|volume|mariadb' "$fixture/docker-commands"
[[ "$(public_env_value HTTPS_PORT)" == 8443 ]]
cp "$ENV_FILE" "$fixture/repair-before"
PUBLIC_DOMAIN_ARG=changed.example.org
if BAD_CADDY=1 configure_web_only > /dev/null 2>&1; then echo 'Bad Caddy configuration accepted' >&2; exit 1; fi
cmp "$fixture/repair-before" "$ENV_FILE"
# Switching to the tunnel starts cloudflared; without a token nothing is changed.
PUBLIC_DOMAIN_ARG=support.example.com; TLS_MODE_ARG=''; WEB_MODE_ARG=tunnel
verify_proxy_web() { :; }; verify_tunnel_connection() { :; }
mkdir -p "$fixture/repo/ops/secrets"
: > "$fixture/docker-commands"
if configure_web_only < /dev/null > /dev/null 2>&1; then echo 'Tunnel without token accepted' >&2; exit 1; fi
cmp "$fixture/repair-before" "$ENV_FILE"
if grep -q 'up -d' "$fixture/docker-commands"; then echo 'Containers changed without a token' >&2; exit 1; fi
CLOUDFLARE_TUNNEL_TOKEN="$token" configure_web_only < /dev/null > "$fixture/tunnel-output"
grep -q -- '--profile tunnel up -d --no-deps --force-recreate cloudflared' "$fixture/docker-commands"
[[ "$(public_env_value WEB_MODE)" == tunnel && "$(public_env_value COMPOSE_PROFILES)" == tunnel ]]
# Tunnel -> Caddy nur per HTTPS mit Pruefung gegen die interne CA.
grep -q 'HTTPS  caddy:443   TLS: Origin Server Name support.example.com, CA Pool /etc/ticket-system/ca.crt' "$fixture/tunnel-output"
grep -q 'fetch-ca' "$fixture/docker-commands"
[[ -d "$SCRIPT_DIR/ops/tls/ca" ]]
! grep -q 'caddy:80\|http://' "$fixture/tunnel-output"
if grep -q "$token" "$fixture/docker-commands" "$fixture/tunnel-output" "$ENV_FILE"; then echo 'Tunnel token leaked' >&2; exit 1; fi
# Back to direct removes the tunnel container again.
WEB_MODE_ARG=direct; TLS_MODE_ARG=internal; : > "$fixture/docker-commands"
configure_web_only < /dev/null > /dev/null
grep -q -- '--profile tunnel rm -sf cloudflared' "$fixture/docker-commands"
[[ -z "$(public_env_value COMPOSE_PROFILES)" && "$(public_env_value WEB_MODE)" == direct ]]
WEB_MODE_ARG=''; TLS_MODE_ARG=''

# Failed verification after the switch: previous configuration (.env and own certificate) is restored and reapplied.
cp "$ENV_FILE" "$fixture/verify-before"
PUBLIC_DOMAIN_ARG=other.example.org; TLS_MODE_ARG=internal; : > "$fixture/docker-commands"
verify_public_web() { return 1; }
if configure_web_only < /dev/null > /dev/null 2>&1; then echo 'Failed verification accepted' >&2; exit 1; fi
cmp "$fixture/verify-before" "$ENV_FILE"
[[ "$(grep -c -- 'up -d --no-deps --force-recreate app caddy' "$fixture/docker-commands")" == 2 ]]
verify_public_web() { [[ "$1" == https://support.example.com:8443 || "$1" == https://* ]]; }
PUBLIC_DOMAIN_ARG=''; TLS_MODE_ARG=''

# Own certificate (--tls=custom): checked with openssl, copied to ops/tls/custom, Caddy mode "custom".
mkdir -p "$fixture/pki"
openssl req -x509 -newkey rsa:2048 -nodes -keyout "$fixture/pki/key.pem" -out "$fixture/pki/cert.pem" -days 30 -subj '/CN=helpdesk.example.test' \
  -addext 'subjectAltName=DNS:helpdesk.example.test' >/dev/null 2>&1
openssl req -x509 -newkey rsa:2048 -nodes -keyout "$fixture/pki/other-key.pem" -out "$fixture/pki/other.pem" -days 30 -subj '/CN=other.example.test' \
  -addext 'subjectAltName=DNS:other.example.test' >/dev/null 2>&1
openssl pkey -in "$fixture/pki/key.pem" -aes256 -passout pass:secret -out "$fixture/pki/encrypted-key.pem" >/dev/null 2>&1
custom_certificate_ok "$fixture/pki/cert.pem" "$fixture/pki/key.pem" helpdesk.example.test
for bad in "other.pem key.pem helpdesk.example.test" "cert.pem other-key.pem helpdesk.example.test" "cert.pem key.pem wrong.example.test" \
  "cert.pem encrypted-key.pem helpdesk.example.test" "key.pem key.pem helpdesk.example.test"; do
  read -r c k h <<<"$bad"
  if custom_certificate_ok "$fixture/pki/$c" "$fixture/pki/$k" "$h" 2>/dev/null; then echo "Accepted invalid certificate: $bad" >&2; exit 1; fi
done
ln -s "$fixture/pki/cert.pem" "$fixture/pki/link.pem"
if custom_certificate_ok "$fixture/pki/link.pem" "$fixture/pki/key.pem" helpdesk.example.test 2>/dev/null; then echo 'Symlinked certificate accepted' >&2; exit 1; fi
cp "$ENV_FILE" "$fixture/custom-before"
PUBLIC_DOMAIN_ARG=helpdesk.example.test; TLS_MODE_ARG=custom; TLS_CERT_FILE_ARG="$fixture/pki/other.pem"; TLS_KEY_FILE_ARG="$fixture/pki/other-key.pem"
if configure_web_only < /dev/null > /dev/null 2>&1; then echo 'Certificate for another name accepted' >&2; exit 1; fi
cmp "$fixture/custom-before" "$ENV_FILE"
[[ ! -e "$SCRIPT_DIR/ops/tls/custom/cert.pem" ]]
TLS_CERT_FILE_ARG="$fixture/pki/cert.pem"; TLS_KEY_FILE_ARG="$fixture/pki/key.pem"; WEB_VARIANT_ARG=dns-custom
# Echter Pruefabruf-Aufbau: oeffentlichen Schluessel des hinterlegten Zertifikats festnageln.
source <(sed -n '/^prepare_web_probe() {/,/^}/p' "$root/install.sh")
expected_pin="sha256//$(openssl x509 -in "$fixture/pki/cert.pem" -noout -pubkey | openssl pkey -pubin -outform DER | openssl dgst -sha256 -binary | openssl base64 -A)"
verify_public_web() { [[ "$WEB_PROBE_PIN" == "$expected_pin" && "$1" == https://helpdesk.example.test:8443 ]]; }
configure_web_only < /dev/null > /dev/null
[[ "$(public_env_value TLS_MODE)" == custom && "$(public_env_value CADDY_SITE_MODE)" == custom && "$(public_env_value WEB_VARIANT)" == dns-custom ]]
cmp "$fixture/pki/cert.pem" "$SCRIPT_DIR/ops/tls/custom/cert.pem"
[[ "$(stat -c %a "$SCRIPT_DIR/ops/tls/custom/key.pem")" == 600 && "$(stat -c %a "$SCRIPT_DIR/ops/tls/custom")" == 700 ]]
# Without new files the stored certificate must still cover the (new) name.
TLS_CERT_FILE_ARG=''; TLS_KEY_FILE_ARG=''; PUBLIC_DOMAIN_ARG=other.example.test
cp "$ENV_FILE" "$fixture/custom-after"
if configure_web_only < /dev/null > /dev/null 2>&1; then echo 'Stored certificate reused for another name' >&2; exit 1; fi
cmp "$fixture/custom-after" "$ENV_FILE"
# A failed switch restores the previous certificate files as well.
PUBLIC_DOMAIN_ARG=other.example.test; TLS_CERT_FILE_ARG="$fixture/pki/other.pem"; TLS_KEY_FILE_ARG="$fixture/pki/other-key.pem"
verify_public_web() { return 1; }
if configure_web_only < /dev/null > /dev/null 2>&1; then echo 'Failed custom switch accepted' >&2; exit 1; fi
cmp "$fixture/pki/cert.pem" "$SCRIPT_DIR/ops/tls/custom/cert.pem"
cmp "$fixture/custom-after" "$ENV_FILE"
PUBLIC_DOMAIN_ARG=support.example.com; TLS_MODE_ARG=internal; TLS_CERT_FILE_ARG=''; TLS_KEY_FILE_ARG=''; WEB_VARIANT_ARG=''
verify_public_web() { [[ "$1" == https://* ]]; }
prepare_web_probe() { WEB_PROBE_CA_FILE=''; WEB_PROBE_PIN=''; }
configure_web_only < /dev/null > /dev/null
[[ "$(public_env_value TLS_MODE)" == internal && "$(public_env_value CADDY_SITE_MODE)" == direct ]]
PUBLIC_DOMAIN_ARG=''; TLS_MODE_ARG=''

# Office view: own port by default (works with an IP), subdomain behind proxy/tunnel, never the main origin.
COMPOSE_DIR="$SCRIPT_DIR/ops/docker"; mkdir -p "$COMPOSE_DIR/caddy-sites"; printf 'import x\n' > "$COMPOSE_DIR/office.caddy"
ENABLE_OFFICE_VIEWER=true; OFFICE_PORT_ARG=8443
if configure_office 2>/dev/null; then echo 'Office port equal to HTTPS port accepted' >&2; exit 1; fi
OFFICE_PORT_ARG=9443
configure_office > /dev/null
[[ "$(public_env_value OFFICE_MODE)" == port && "$(public_env_value OFFICE_PUBLIC_URL)" == https://support.example.com:9443 ]]
[[ "$(public_env_value OFFICE_PORT_BINDING)" == 0.0.0.0:9443:8443 && "$(public_env_value ONLYOFFICE_ENABLED)" == true ]]
compose_profile_on office-viewer
[[ -f "$COMPOSE_DIR/caddy-sites/office.caddy" ]]
grep -q '^ONLYOFFICE_JWT_SECRET=.' "$ENV_FILE"
OFFICE_MODE_ARG=subdomain; OFFICE_DOMAIN_ARG=support.example.com
if configure_office 2>/dev/null; then echo 'Office subdomain equal to main domain accepted' >&2; exit 1; fi
OFFICE_DOMAIN_ARG=office.example.com
configure_office > /dev/null 2>&1
[[ "$(public_env_value OFFICE_MODE)" == subdomain && "$(public_env_value OFFICE_PUBLIC_URL)" == https://office.example.com:8443 && -z "$(public_env_value OFFICE_PORT_BINDING)" ]]
ENABLE_OFFICE_VIEWER=false; DISABLE_OFFICE_VIEWER=true; OFFICE_MODE_ARG=''; OFFICE_DOMAIN_ARG=''; OFFICE_PORT_ARG=''
configure_office
[[ "$(public_env_value ONLYOFFICE_ENABLED)" == false && ! -e "$COMPOSE_DIR/caddy-sites/office.caddy" ]]
! compose_profile_on office-viewer
DISABLE_OFFICE_VIEWER=false
ENABLE_ANTIVIRUS=true; configure_antivirus; compose_profile_on antivirus; [[ "$(public_env_value CLAMAV_HOST)" == clamav ]]
ENABLE_ANTIVIRUS=false; DISABLE_ANTIVIRUS=true; configure_antivirus; ! compose_profile_on antivirus; [[ -z "$(public_env_value CLAMAV_HOST)" ]]
DISABLE_ANTIVIRUS=false

# A bootstrap update must preserve source edits, staged changes and untracked inputs.
unset -f run_root
run_root() { "$@"; }
checkout="$fixture/checkout"
git init -q "$checkout"
printf '.env\n' > "$checkout/.gitignore"
printf 'reviewed\n' > "$checkout/source.txt"
git -C "$checkout" add .
git -C "$checkout" -c user.name=Fixture -c user.email=fixture@example.invalid -c commit.gpgsign=false commit -qm fixture
printf 'secret\n' > "$checkout/.env"
assert_clean_install_checkout "$checkout"
printf 'local change\n' >> "$checkout/source.txt"
if assert_clean_install_checkout "$checkout" >/dev/null 2>&1; then echo 'Source change accepted' >&2; exit 1; fi
grep -q 'local change' "$checkout/source.txt"
git -C "$checkout" add source.txt
if assert_clean_install_checkout "$checkout" >/dev/null 2>&1; then echo 'Staged change accepted' >&2; exit 1; fi
git -C "$checkout" -c user.name=Fixture -c user.email=fixture@example.invalid -c commit.gpgsign=false commit -qm fixture-change
printf 'untracked input\n' > "$checkout/new-source.txt"
if assert_clean_install_checkout "$checkout" >/dev/null 2>&1; then echo 'Untracked source accepted' >&2; exit 1; fi
grep -q 'untracked input' "$checkout/new-source.txt"
# Interne CA: oeffentliches Zertifikat aus dem Caddy-Container, lesbar abgelegt (0644).
unset -f fetch_internal_ca run_root
source <(sed -n '/^fetch_internal_ca() {/,/^}/p' "$root/install.sh")
INTERNAL_CA_FILE="$fixture/ca-store/ca.crt"
run_root() { if [[ "$*" == *'exec -T caddy cat /data/caddy/pki/authorities/local/root.crt'* ]]; then cat "$fixture/pki/cert.pem"; else "$@"; fi; }
fetch_internal_ca
cmp "$fixture/pki/cert.pem" "$INTERNAL_CA_FILE"
[[ "$(stat -c %a "$INTERNAL_CA_FILE")" == 644 ]]
ls "$fixture/ca-store" | grep -qv '^ca.crt$' && { echo 'Temporary CA file left behind' >&2; exit 1; }

# Zustand fuer die Oberflaeche: CA auch hinter Proxy/Tunnel, kein HTTP-Port.
WEB_BRIDGE_HOST_DIR="$fixture/web-bridge"; mkdir -p "$WEB_BRIDGE_HOST_DIR/state"
set_env_var WEB_MODE proxy "$ENV_FILE"; set_env_var TLS_MODE internal "$ENV_FILE"; set_env_var TLS_POLICY internal "$ENV_FILE"
printf 'HTTP_PORT=80\n' >> "$ENV_FILE"
publish_web_state
cmp "$fixture/pki/cert.pem" "$WEB_BRIDGE_HOST_DIR/state/ca.crt"
grep -q '^CA_SHA256=' "$WEB_BRIDGE_HOST_DIR/state/current.env"
! grep -q '^HTTP_PORT=' "$WEB_BRIDGE_HOST_DIR/state/current.env"

# Firewall: nur der HTTPS-Port und ggf. der Office-Port, nie Port 80.
ufw() { if [[ "$1" == status ]]; then echo 'Status: active'; else printf '%s\n' "$*" >> "$fixture/ufw-calls"; fi; }
firewall-cmd() { return 1; }
set_env_var HTTPS_PORT 8443 "$ENV_FILE"; set_env_var ONLYOFFICE_ENABLED true "$ENV_FILE"; set_env_var OFFICE_MODE port "$ENV_FILE"; set_env_var OFFICE_PORT 9443 "$ENV_FILE"
open_firewall_ports
[[ "$(cat "$fixture/ufw-calls")" == $'allow 8443/tcp\nallow 9443/tcp' ]]
unset -f ufw firewall-cmd

# Pruefung hinter Proxy/Tunnel: HTTPS im Caddy-Container mit CA und Namen, nie HTTP oder ohne Pruefung.
source <(sed -n '/^probe_internal_asset() {/,/^}/p' "$root/install.sh")
set_env_var PUBLIC_DOMAIN support.example.com "$ENV_FILE"
run_root() { printf '%s\n' "$@" > "$fixture/probe-args"; printf '%s' "${PROBE_RESULT:-200 text/html; charset=utf-8}"; }
probe_internal_asset /index.html text/html
grep -Fxq -- --cacert "$fixture/probe-args"
grep -Fxq -- /data/caddy/pki/authorities/local/root.crt "$fixture/probe-args"
grep -Fxq -- support.example.com:443:127.0.0.1 "$fixture/probe-args"
grep -Fxq -- https://support.example.com/index.html "$fixture/probe-args"
! grep -Eq -- '^(-k|--insecure|--no-check-certificate)$|^http://' "$fixture/probe-args"
if PROBE_RESULT='404 text/html' probe_internal_asset /index.html text/html; then echo 'Probe accepted 404' >&2; exit 1; fi
if PROBE_RESULT='200 text/plain' probe_internal_asset /script.js application/javascript; then echo 'Probe accepted wrong type' >&2; exit 1; fi
unset -f run_root

# Caddy und Compose: kein HTTP-Listener, keine Weiterleitung, keine HTTP-01-Challenge, kein Port 80.
grep -q 'auto_https disable_redirects' "$root/ops/docker/Caddyfile"
grep -q 'disable_http_challenge' "$root/ops/docker/Caddyfile"
! grep -rq 'http://' "$root/ops/docker/caddy-modes" "$root/ops/docker/Caddyfile" "$root/ops/docker/office.caddy"
! grep -Eq ':80"|HTTP_PORT' "$root/ops/docker/docker-compose.yml"
grep -q 'tls internal' "$root/ops/docker/caddy-modes/proxy.caddy"
grep -q 'tls internal' "$root/ops/docker/caddy-modes/proxy-office-subdomain.caddy"
bash -n "$root/install.sh"
echo 'Web TLS: HTTPS only (no port 80), hostname/SNI configuration, LAN mode, reverse proxy and tunnel over HTTPS, port/secret preservation, strict probes and repair rollback: OK'
