#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
fixture=$(mktemp -d "${TMPDIR:-/tmp}/ticket-web-tls.XXXXXXXX")
case "$fixture" in */ticket-web-tls.*) ;; *) exit 1;; esac
trap 'rm -rf -- "$fixture"' EXIT
for fn in set_env_var public_env_value valid_ipv4 valid_public_host valid_proxy_cidr subnet_gateway_cidr ensure_public_env_defaults probe_public_asset \
  configure_web_only office_public_url set_compose_profile valid_tunnel_token ensure_tunnel_token apply_tunnel_service verify_web_for_mode \
  print_upstream_hints assert_clean_install_checkout; do
  sed -n "/^${fn}() {/,/^}/p" "$root/install.sh" >> "$fixture/functions.sh"
done
source "$fixture/functions.sh"
log() { :; }; warn() { :; }
detect_primary_ip() { printf '192.0.2.55\n'; }
PUBLIC_DOMAIN_ARG=''; ACME_EMAIL_ARG=''; TLS_MODE_ARG=''; DEV_MODE=false
ENV_FILE="$fixture/.env"
# Fresh installation: no saved configuration, ports or TLS policy.
touch "$ENV_FILE"
ensure_public_env_defaults
[[ "$(public_env_value PUBLIC_DOMAIN)" == 192.0.2.55 ]]
[[ "$(public_env_value PUBLIC_URL)" == https://192.0.2.55 ]]
[[ "$(public_env_value TLS_POLICY)" == internal ]]
[[ "$(public_env_value HTTP_PORT)" == 80 && "$(public_env_value HTTPS_PORT)" == 443 ]]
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
[[ "$(public_env_value HTTP_PORT)" == 8080 && "$(public_env_value BIND_ADDRESS)" == 192.0.2.55 ]]
grep -q '^DB_PASSWORD=preserve-secret==$' "$ENV_FILE"
grep -q '^COOKIE_SECRET=preserve-cookie$' "$ENV_FILE"
grep -q '^INSTALLATION_ID=preserve-id$' "$ENV_FILE"
ACME_EMAIL_ARG=operator@example.org; TLS_MODE_ARG=internal
ensure_public_env_defaults
ACME_EMAIL_ARG=''; TLS_MODE_ARG=''; PUBLIC_DOMAIN_ARG=''
ensure_public_env_defaults
[[ "$(public_env_value TLS_POLICY)" == internal ]] # Internal mode survives an email and rerun.
TLS_MODE_ARG=acme; ensure_public_env_defaults
[[ "$(public_env_value TLS_POLICY)" == operator@example.org ]]
TLS_MODE_ARG=internal; ensure_public_env_defaults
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
# A rerun without options keeps the mode and the trusted proxy.
WEB_MODE_ARG=''; TRUSTED_PROXY_ARG=''; PUBLIC_DOMAIN_ARG=''
ensure_public_env_defaults
[[ "$(public_env_value WEB_MODE)" == proxy && "$(public_env_value UPSTREAM_PROXY_CIDR)" == 192.0.2.10/32 ]]
WEB_MODE_ARG=proxy; TRUSTED_PROXY_ARG=local; HTTP_PORT_ARG=8080
ensure_public_env_defaults
[[ "$(public_env_value UPSTREAM_PROXY_CIDR)" == 172.30.250.1/32 && "$(public_env_value HTTP_PORT)" == 8080 ]]
TRUSTED_PROXY_ARG=192.0.2.0/24; HTTP_PORT_ARG=''
ensure_public_env_defaults
[[ "$(public_env_value UPSTREAM_PROXY_CIDR)" == 192.0.2.0/24 ]]
WEB_MODE_ARG=tunnel
if ensure_public_env_defaults >/dev/null 2>&1; then echo '--trusted-proxy accepted in tunnel mode' >&2; exit 1; fi
TRUSTED_PROXY_ARG=''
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
SCRIPT_DIR="$fixture/repo"
docker() { :; }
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
grep -q 'caddy:80' "$fixture/tunnel-output"
if grep -q "$token" "$fixture/docker-commands" "$fixture/tunnel-output" "$ENV_FILE"; then echo 'Tunnel token leaked' >&2; exit 1; fi
# Back to direct removes the tunnel container again.
WEB_MODE_ARG=direct; TLS_MODE_ARG=internal; : > "$fixture/docker-commands"
configure_web_only < /dev/null > /dev/null
grep -q -- '--profile tunnel rm -sf cloudflared' "$fixture/docker-commands"
[[ -z "$(public_env_value COMPOSE_PROFILES)" && "$(public_env_value WEB_MODE)" == direct ]]
WEB_MODE_ARG=''; TLS_MODE_ARG=''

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
bash -n "$root/install.sh"
echo 'Web TLS: hostname/SNI configuration, LAN mode, reverse proxy and tunnel modes, port/secret preservation, strict probes and repair rollback: OK'
