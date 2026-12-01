#!/usr/bin/env bash
# Prueft den Host-Dienst ops/host-web (Erreichbarkeit aus Setup und Systemeinstellungen) ohne Systemeingriff:
# install.sh, systemd-run, systemctl, hostname und ss sind Attrappen, das Austauschverzeichnis ist ein Fixture.
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
fixture=$(mktemp -d "${TMPDIR:-/tmp}/ticket-host-web.XXXXXXXX")
case "$fixture" in */ticket-host-web.*) ;; *) exit 1;; esac
trap 'rm -rf -- "$fixture"' EXIT
repo="$fixture/repo"; bridge="$fixture/bridge"; bin="$fixture/bin"
mkdir -p "$repo/ops/docker" "$repo/ops/host-web" "$bridge/requests" "$bridge/state" "$bin"
# Wie install.sh (install -m 0755): das Git-Dateirecht darf keine Rolle spielen, der Dienst startet sich per
# systemd-run selbst.
install -m 0755 "$root/ops/host-web/ticket-system-web.sh" "$repo/ops/host-web/ticket-system-web.sh"
agent="$repo/ops/host-web/ticket-system-web.sh"
cat > "$repo/ops/docker/.env" <<'ENV'
DB_PASSWORD=keep-this-secret
PUBLIC_DOMAIN=192.0.2.10
PUBLIC_URL=https://192.0.2.10
HTTP_PORT=80
HTTPS_PORT=443
WEB_MODE=direct
ENV
cp "$repo/ops/docker/.env" "$fixture/env-initial"

# install.sh-Attrappe: protokolliert die Optionen, uebernimmt Domain/Port in .env, scheitert fuer fail.example.test.
cat > "$repo/install.sh" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
dir="$(cd "$(dirname "$0")" && pwd)"
printf '%s\n' "$*" >> "$dir/../installer-calls"
domain=''; https=443
for arg in "$@"; do
  case "$arg" in
    --domain=*) domain="${arg#--domain=}" ;;
    --https-port=*) https="${arg#--https-port=}" ;;
    --tls-cert-file=*) cp "${arg#--tls-cert-file=}" "$dir/../received-cert.pem" ;;
    --tls-key-file=*) cp "${arg#--tls-key-file=}" "$dir/../received-key.pem" ;;
    --tunnel-token-file=*) cp "${arg#--tunnel-token-file=}" "$dir/../received-token" ;;
  esac
done
if [[ -n "$domain" ]]; then
  sed -i '/^PUBLIC_DOMAIN=/d; /^PUBLIC_URL=/d' "$dir/ops/docker/.env"
  printf 'PUBLIC_DOMAIN=%s\nPUBLIC_URL=https://%s%s\n' "$domain" "$domain" "$([[ "$https" == 443 ]] || printf ':%s' "$https")" >> "$dir/ops/docker/.env"
fi
echo "installer output for $domain"
[[ "$domain" != fail.example.test ]]
STUB
cat > "$bin/systemd-run" <<STUB
#!/usr/bin/env bash
if [[ "\$*" == *--on-active=* ]]; then printf 'TIMER %s\n' "\$*" >> "$fixture/timers"; exit 0; fi
exec "\${@: -4}"
STUB
printf '#!/bin/sh\nprintf "%%s\\n" "$*" >> "%s/systemctl-calls"\n' "$fixture" > "$bin/systemctl"
printf '#!/bin/sh\necho "192.0.2.10 10.0.0.5 172.17.0.1 "\n' > "$bin/hostname"
# Port 8080 ist "belegt"; alle anderen frei.
printf '#!/bin/sh\ncase "$*" in *:8080*) echo "LISTEN 0 4096 0.0.0.0:8080 0.0.0.0:*";; esac\n' > "$bin/ss"
chmod +x "$repo/install.sh" "$bin"/*
printf 'REPO_DIR=%q\nBRIDGE_DIR=%q\n' "$repo" "$bridge" > "$fixture/web.conf"

nonce_n=0
request() { # aktion [zeilen...] -> verarbeitet und liefert die Nonce in $nonce
  nonce_n=$((nonce_n + 1)); nonce="$(printf '%032x' "$nonce_n")"
  { printf '%s %s\n' "$1" "$nonce"; shift; printf '%s\n' "$@"; } > "$bridge/requests/$nonce_n.req"
  PATH="$bin:$PATH" TICKET_SYSTEM_WEB_CONF="$fixture/web.conf" bash "$agent" dispatch
}
state() { sed -n "s/^$2=//p" "$bridge/state/$1" | head -n 1; }
calls() { cat "$fixture/installer-calls" 2>/dev/null || true; }
hash="$(printf 'code' | sha256sum | cut -c1-64)"

# Ungueltige Anfragen: nichts wird umgestellt.
for bad in 'variant=dns|domain=bad name.example|end=ok' 'variant=dns|domain=ok.example.test|evil=1|end=ok' 'variant=dns|domain=ok.example.test' \
  'variant=dns|domain=ok.example.test|domain=other.example.test|end=ok' 'variant=nope|end=ok' 'variant=dns|domain=a.example.test;id|end=ok' \
  'variant=ip|address=192.0.2.99|end=ok' 'variant=dns|domain=ok.example.test|http_port=8080|end=ok' 'variant=internet|domain=ok.example.test|email=a@example.org|https_port=8443|end=ok' 'variant=company-tunnel|domain=ok.example.test|https_port=8443|end=ok' 'variant=dns|domain=helpdesk.local|end=ok' \
  'variant=mdns|domain=helpdesk.example.test|end=ok' 'variant=dns-custom|domain=ok.example.test|cert_b64=@@@|key_b64=AAAA|end=ok'; do
  IFS='|' read -r -a lines <<<"$bad"
  request apply "${lines[@]}"
  [[ "$(state apply.env status)" == failed ]] || { echo "Invalid request not rejected: $bad" >&2; exit 1; }
  [[ -z "$(calls)" ]] || { echo "Installer ran for invalid request: $bad" >&2; exit 1; }
done
cmp "$fixture/env-initial" "$repo/ops/docker/.env"
# Symlinks, Verzeichnisse, falsche Namen und uebergrosse Dateien werden verworfen, ohne etwas auszuloesen.
printf 'keep\n' > "$fixture/outside"
ln -s "$fixture/outside" "$bridge/requests/9.req"
mkdir "$bridge/requests/8.req"
printf 'apply %032x\nvariant=ip\n' 99 > "$bridge/requests/7.txt"
head -c 300000 /dev/zero | tr '\0' 'a' > "$bridge/requests/6.req"
PATH="$bin:$PATH" TICKET_SYSTEM_WEB_CONF="$fixture/web.conf" bash "$agent" dispatch
[[ -z "$(ls -A "$bridge/requests")" && "$(cat "$fixture/outside")" == keep && -z "$(calls)" ]]

# Erfolgreiche Umstellung: genau die erwarteten Optionen, danach "pending" mit Frist und Zeitgeber.
request apply variant=dns domain=helpdesk.example.test https_port=8443 office=on office_mode=port office_port=9443 antivirus=on \
  "confirm_hash=$hash" end=ok
[[ "$(state accepted.env result)" == started && "$(state apply.env status)" == pending ]]
[[ "$(calls)" == '--web-only --web-variant=dns --web-mode=direct --domain=helpdesk.example.test --tls=internal --https-port=8443 --enable-office-viewer --office-mode=port --office-port=9443 --enable-antivirus' ]]
[[ "$(state apply.env url)" == https://helpdesk.example.test:8443 && "$(state apply.env confirmHash)" == "$hash" ]]
[[ "$(state apply.env deadline)" =~ ^20[0-9]{2}-[0-9]{2}-[0-9]{2}T ]]
grep -q -- "--on-active=600 .* revert $nonce" "$fixture/timers"
grep -q 'installer output for helpdesk.example.test' "$bridge/state/apply.log"
[[ -f "$bridge/backup/$nonce/ops/docker/.env" ]]
pending="$nonce"
# Waehrend eine Umstellung offen ist, wird keine weitere angenommen.
: > "$fixture/installer-calls"
request apply variant=dns domain=second.example.test end=ok
[[ "$(state accepted.env result)" == web_change_in_progress && -z "$(calls)" ]]
# Bestaetigen: nur fuer die offene Umstellung.
request confirm
[[ "$(state accepted.env result)" == nothing_pending ]]
nonce_n=$((nonce_n - 1)); nonce="$pending"
printf 'confirm %s\n' "$pending" > "$bridge/requests/confirm.req"
PATH="$bin:$PATH" TICKET_SYSTEM_WEB_CONF="$fixture/web.conf" bash "$agent" dispatch
[[ "$(state accepted.env result)" == confirmed && "$(state apply.env status)" == ok && ! -e "$bridge/backup/$pending" ]]
grep -q "stop ticket-system-web-revert-${pending:0:12}.timer" "$fixture/systemctl-calls"
cp "$repo/ops/docker/.env" "$fixture/env-confirmed"

# Ohne Bestaetigung: der Zeitgeber stellt den vorherigen Stand wieder her und wendet ihn erneut an.
: > "$fixture/installer-calls"
request apply variant=mdns domain=helpdesk.local "confirm_hash=$hash" end=ok
[[ "$(state apply.env status)" == pending ]]
grep -q '^PUBLIC_DOMAIN=helpdesk.local$' "$repo/ops/docker/.env"
PATH="$bin:$PATH" TICKET_SYSTEM_WEB_CONF="$fixture/web.conf" bash "$agent" revert "$nonce"
[[ "$(state apply.env status)" == reverted ]]
cmp "$fixture/env-confirmed" "$repo/ops/docker/.env"
[[ "$(calls | tail -n 1)" == --web-only && ! -e "$bridge/backup/$nonce" ]]
# Ein zweiter Ablauf des Zeitgebers aendert nichts mehr.
PATH="$bin:$PATH" TICKET_SYSTEM_WEB_CONF="$fixture/web.conf" bash "$agent" revert "$nonce"
[[ "$(state apply.env status)" == reverted ]]

# Fehlgeschlagene Umstellung: sofort zurueck, nichts bleibt offen.
: > "$fixture/installer-calls"
request apply variant=dns domain=fail.example.test end=ok
[[ "$(state apply.env status)" == failed && "$(state apply.env message)" == apply_failed ]]
cmp "$fixture/env-confirmed" "$repo/ops/docker/.env"
[[ "$(calls | tail -n 1)" == --web-only && -z "$(ls -A "$bridge/backup")" ]]

# Eigenes Zertifikat und Tunnel-Token: als Dateien uebergeben, danach entfernt, nie im Zustand/Protokoll.
printf -- '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n' > "$fixture/cert.pem"
printf -- '-----BEGIN PRIVATE KEY-----\nSECRETKEY\n-----END PRIVATE KEY-----\n' > "$fixture/key.pem"
request apply variant=dns-custom domain=helpdesk.example.test "cert_b64=$(base64 -w0 "$fixture/cert.pem")" "key_b64=$(base64 -w0 "$fixture/key.pem")" end=ok
cmp "$fixture/cert.pem" "$fixture/received-cert.pem" && cmp "$fixture/key.pem" "$fixture/received-key.pem"
calls | tail -n 1 | grep -q -- '--tls=custom --tls-cert-file='
printf 'confirm %s\n' "$nonce" > "$bridge/requests/c2.req"
PATH="$bin:$PATH" TICKET_SYSTEM_WEB_CONF="$fixture/web.conf" bash "$agent" dispatch
[[ "$(state apply.env status)" == ok ]]
token='eyJhIjoiMDEyMzQ1Njc4OWFiY2RlZiIsInQiOiJ0dW5uZWwiLCJzIjoic2VjcmV0c2VjcmV0c2VjcmV0In0='
request apply variant=company-tunnel domain=support.example.test "token_b64=$(printf '%s' "$token" | base64 -w0)" end=ok
[[ "$(cat "$fixture/received-token")" == "$token" ]]
if grep -rq -e SECRETKEY -e "$token" "$bridge/state" "$bridge/work" 2>/dev/null; then echo 'Secret leaked into state or work' >&2; exit 1; fi
[[ -z "$(find "$bridge/work" -mindepth 1 -name 'job-*' 2>/dev/null)" ]]
# Hinter Proxy/Tunnel werden keine HTTPS-Ports weitergegeben.
! calls | tail -n 1 | grep -q -- '--https-port'
echo 'host-web: requests validated, pending/confirm/revert, rollback on failure, secrets as files only: OK'
