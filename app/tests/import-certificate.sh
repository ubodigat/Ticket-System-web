#!/usr/bin/env bash
# Prueft app/scripts/import-certificate.sh mit nachgebildetem Docker: Was kommt im Container an, was wird abgelehnt?
# Die Uebernahme selbst prueft server/test/server-control.test.ts, mit echten Containern container.sh.
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
work="$(mktemp -d "${TMPDIR:-/tmp}/ticket-import-certificate.XXXXXXXX")"; trap 'rm -rf -- "$work"' EXIT
fail() { echo "FEHLER: $*" >&2; exit 1; }
mkdir -p "$work/bin" "$work/live/a.example.test" "$work/other folder" "$work/leer"
cat > "$work/bin/docker" <<'DOCKER'
#!/usr/bin/env bash
printf '%s\n' "$@" > "$TEST_WORK/args"; cat > "$TEST_WORK/stdin"; exit "${TEST_RC:-0}"
DOCKER
chmod +x "$work/bin/docker"
export TEST_WORK="$work" PATH="$work/bin:$PATH" CERTBOT_LIVE_DIR="$work/live"
unset RENEWED_LINEAGE
for folder in "$work/live/a.example.test" "$work/other folder"; do
  printf -- '-----BEGIN CERTIFICATE-----\nKETTE\n-----END CERTIFICATE-----' > "$folder/fullchain.pem" # ohne Zeilenende
  printf -- '-----BEGIN PRIVATE KEY-----\nGEHEIM\n-----END PRIVATE KEY-----\n' > "$folder/privkey.pem"
done
run() { rm -f "$work/args" "$work/stdin"; bash "$root/app/scripts/import-certificate.sh" "$@"; }
last() { tail -n "$1" "$work/args" | tr '\n' ' '; }

run A.example.test
[[ "$(last 7)" == "--user 10001:10001 app node dist/cli/server.js certificate a.example.test " ]] || fail "Falscher Befehl: $(last 7)"
grep -qx -- '-----END CERTIFICATE-----' "$work/stdin" && grep -qx GEHEIM "$work/stdin" || fail "Zertifikat oder Schluessel kommt nicht an"
if grep -q GEHEIM "$work/args"; then fail "Schluessel steht auf der Befehlszeile"; fi

run a.example.test "$work/other folder"
grep -qx GEHEIM "$work/stdin" || fail "Eigener Ordner wird nicht gelesen"

RENEWED_LINEAGE="$work/live/a.example.test" run
[[ "$(last 2)" == "dist/cli/server.js certificate " ]] || fail "Die Erneuerung darf keinen Namen vorgeben: $(last 2)"

refused() { if run "$@" >/dev/null 2>&1; then fail "Haette abgelehnt werden muessen: $*"; fi; [[ ! -e "$work/args" ]] || fail "Docker wurde trotzdem aufgerufen: $*"; }
refused
for name in ../a.example.test a..example.test '/etc' '-x' 'a b' '$(id)' '' fehlt.example.test; do refused "$name"; done
refused a.example.test "$work/leer"
refused a.example.test "$work/other folder" zuviel
if TEST_RC=1 run a.example.test; then fail "Ein Fehler im Container wird verschluckt"; fi
echo "OK: Zertifikat direkt vom Server uebernehmen"
