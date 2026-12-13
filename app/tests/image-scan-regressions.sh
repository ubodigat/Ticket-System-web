#!/usr/bin/env bash
# Tests only the scan orchestration with a Docker double. No images or programs are downloaded.
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
fixture="$(mktemp -d "${TMPDIR:-/tmp}/ticket-image-scan-test.XXXXXXXX")"
case "$fixture" in */ticket-image-scan-test.*) ;; *) exit 1 ;; esac
trap 'rm -rf -- "$fixture"' EXIT
mkdir -p "$fixture/bin"
export SCAN_TEST_LOG="$fixture/commands"
cat > "$fixture/bin/docker" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >> "$SCAN_TEST_LOG"
case "$1" in
  ps) printf 'fixture-container\n' ;;
  inspect) printf 'sha256:fixture-image\n' ;;
  save) : ;;
  run)
    case "$*" in
      *docker-archive:/images/mariadb.tar*) exit "${SCAN_TEST_MARIADB_EXIT:-0}" ;;
      *docker-archive:/images/app.tar*) exit "${SCAN_TEST_APP_EXIT:-0}" ;;
      *) exit 99 ;;
    esac ;;
  *) exit 98 ;;
esac
MOCK
chmod +x "$fixture/bin/docker"
export PATH="$fixture/bin:$PATH"

bash "$root/app/tests/image-scan.sh" > "$fixture/success.log" 2>&1
grep -q 'Keine behebbaren Schwachstellen' "$fixture/success.log"
grep -q 'docker-archive:/images/app.tar --only-fixed --fail-on high' "$SCAN_TEST_LOG"
if grep -q -- '--exclude' "$SCAN_TEST_LOG"; then
  echo 'An image component was excluded from the scan' >&2; exit 1
fi
[[ "$(grep -c '^run ' "$SCAN_TEST_LOG")" == 2 ]]

expect_failure() {
  local variable="$1" code="$2" result=0
  : > "$SCAN_TEST_LOG"
  env "$variable=$code" bash "$root/app/tests/image-scan.sh" > "$fixture/failure.log" 2>&1 || result=$?
  [[ "$result" == "$code" ]] || { cat "$fixture/failure.log"; echo "Expected exit $code, got $result" >&2; exit 1; }
  if grep -q 'Keine behebbaren Schwachstellen' "$fixture/failure.log"; then
    echo 'Failed scan reported success' >&2; exit 1
  fi
}
expect_failure SCAN_TEST_APP_EXIT 2 # vulnerability threshold
expect_failure SCAN_TEST_APP_EXIT 1 # scanner/database/network failure
expect_failure SCAN_TEST_MARIADB_EXIT 1
if grep -q 'docker-archive:/images/app.tar' "$SCAN_TEST_LOG"; then
  echo 'Continued after an incomplete MariaDB scan' >&2; exit 1
fi
printf 'Image scan regressions passed (success, findings and scanner failures).\n'
