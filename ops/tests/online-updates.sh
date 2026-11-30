#!/usr/bin/env bash
# Prueft ops/online-updates.sh und die Freigabe im Host-Updater ohne Systemeingriff (eigenes
# Wurzelverzeichnis, kein systemd, lokales Git-Origin statt GitHub).
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
fixture=$(mktemp -d "${TMPDIR:-/tmp}/ticket-online-updates.XXXXXXXX")
case "$fixture" in */ticket-online-updates.*) ;; *) exit 1;; esac
trap 'rm -rf -- "$fixture"' EXIT
export GIT_CONFIG_GLOBAL="$fixture/gitconfig" GIT_CONFIG_NOSYSTEM=1
git config --global user.name Test; git config --global user.email test@example.invalid
git config --global init.defaultBranch main; git config --global commit.gpgsign false
mkdir -p "$fixture/sys" "$fixture/gpg" "$fixture/src/ops/host-updater" "$fixture/src/ops/docker"
chmod 0700 "$fixture/gpg"

# Quell-Repository wie auf GitHub: Skripte, Manifest (SHA-256 aller Dateien ausser README/Manifest).
src="$fixture/src"
cp "$root/ops/online-updates.sh" "$root/ops/verify-and-pull.sh" "$src/ops/"
cp "$root/ops/host-updater/"* "$src/ops/host-updater/"
printf 'ops/docker/.env\n' > "$src/.gitignore"
printf 'Version 1\n' > "$src/app.txt"
printf '# Test\n' > "$src/README.md"
manifest() { (cd "$src" && git ls-files --cached --others --exclude-standard | grep -vxE 'README\.md|install-manifest\.sha256' | LC_ALL=C sort | xargs sha256sum > install-manifest.sha256); }
commit() { manifest; git -C "$src" add -A; git -C "$src" commit -qm "$1" "${@:2}"; git -C "$src" push -q origin HEAD:main; git -C "$src" rev-parse HEAD; }
git init -q "$src"
git init -q --bare "$fixture/origin.git"
git -C "$src" remote add origin "$fixture/origin.git"
v1="$(commit 'Version 1')"

# Installation = Klon von origin, mit .env (nicht versioniert).
repo="$fixture/repo"
git clone -q "$fixture/origin.git" "$repo"
mkdir -p "$repo/ops/docker"
printf 'DB_NAME=ticketsystem\nUPDATE_ALLOW_MAIN_DEPLOY=true\n' > "$repo/ops/docker/.env"
export ONLINE_UPDATES_ROOT="$fixture/sys" ONLINE_UPDATES_NO_SYSTEMD=1
sys="$fixture/sys"; arm="$sys/etc/ticket-system-updater/armed"
run() { bash "$repo/ops/online-updates.sh" "$@" </dev/null; }
expect_fail() { if run "$@" >"$fixture/out" 2>&1; then echo "expected failure: $*" >&2; cat "$fixture/out" >&2; exit 1; fi; }

# Ohne Terminal und ohne --commit: Abbruch mit dem genauen Befehl; nichts eingerichtet, nichts freigegeben.
expect_fail enable
grep -q -- "enable --commit=$v1" "$fixture/out"
grep -q 'Pruefsummen OK' "$fixture/out"
[[ ! -e "$arm" && ! -e "$sys/etc/ticket-system-updater.conf" ]]

# Server ist aktuell: Freigabe nur fuer Erneut ausrollen/Zuruecksetzen.
run enable "--commit=$v1" > "$fixture/out"
grep -q 'keine -- der Server ist aktuell' "$fixture/out"
grep -qx "commit=$v1" "$arm"
run disable > /dev/null

# Neue Version auf "GitHub": Version, Aenderungen und Pruefsummen werden gezeigt.
printf 'Version 2\n' > "$src/app.txt"
v2="$(commit 'Version 2: neue Funktion')"
expect_fail enable "--commit=$v1"
grep -q 'passt NICHT' "$fixture/out"
[[ ! -e "$arm" ]]
run enable "--commit=$v2" > "$fixture/out"
grep -q 'Version 2: neue Funktion' "$fixture/out"
grep -q 'Pruefsummen OK' "$fixture/out"
grep -q 'FREIGEGEBEN' "$fixture/out"
grep -qx "commit=$v2" "$arm"
expires="$(sed -n 's/^expires=//p' "$arm")"
now="$(date +%s)"
(( expires > now + 86000 && expires <= now + 86400 ))
[[ "$(stat -c %a "$arm")" == 600 ]]
[[ "$(stat -c %a "$sys/etc/ticket-system-updater")" == 700 ]]
conf="$sys/etc/ticket-system-updater.conf"
[[ "$(stat -c %a "$conf")" == 600 ]]
grep -q '^ARM_FILE=/etc/ticket-system-updater/armed$' "$conf"
! grep -q 'ALLOW_MAIN_DEPLOY' "$conf"
[[ -x "$sys/usr/local/libexec/ticket-system-updater" && -f "$sys/etc/systemd/system/ticket-system-updater.path" ]]
grep -qx 'enabled=1' "$sys/var/lib/ticket-system-update/state/agent.env"
grep -q '^ONLINE_UPDATES=true$' "$repo/ops/docker/.env"
! grep -q '^UPDATE_ALLOW_MAIN_DEPLOY=' "$repo/ops/docker/.env"
grep -q '^DB_NAME=ticketsystem$' "$repo/ops/docker/.env"
run status > "$fixture/out"; grep -q "Freigabe: Version ${v2:0:7}" "$fixture/out"
grep -q 'Signaturpruefung: aus' "$fixture/out"

# Host-Updater: Freigabe gilt fuer genau den freigegebenen Commit und genau einen Lauf.
bridge="$fixture/bridge"; mkdir -p "$bridge/requests" "$bridge/state" "$fixture/bin"
printf '#!/bin/sh\nprintf "%%s\\n" "$*" >> "%s"\n' "$fixture/spawned" > "$fixture/bin/systemd-run"
chmod +x "$fixture/bin/systemd-run"
printf 'REPO_DIR=%q\nBRIDGE_DIR=%q\nKEY_DIR=%q\nARM_FILE=%q\n' "$repo" "$bridge" "$sys/etc/ticket-system-updater/keys" "$arm" > "$fixture/updater.conf"
dispatch() { printf '%s\n' "$1" > "$bridge/requests/$(date +%s%N).req"; PATH="$fixture/bin:$PATH" TICKET_SYSTEM_UPDATER_CONF="$fixture/updater.conf" bash "$repo/ops/host-updater/ticket-system-updater.sh" dispatch; }
nonce=0123456789abcdef0123456789abcdef
dispatch "status $nonce -"
grep -qx 'armed=1' "$bridge/state/status.env"
grep -qx "armedCommit=$v2" "$bridge/state/status.env"
grep -q '^armedUntil=20[0-9][0-9]-' "$bridge/state/status.env"
dispatch "run $nonce $v1"
grep -qx 'result=commit_mismatch' "$bridge/state/accepted.env"
[[ -f "$arm" && ! -e "$fixture/spawned" ]]
dispatch "run $nonce $v2"
grep -qx 'result=started' "$bridge/state/accepted.env"
grep -q "job run $nonce $v2" "$fixture/spawned"
[[ ! -e "$arm" ]]
dispatch "run $nonce $v2"
grep -qx 'result=update_not_armed' "$bridge/state/accepted.env"
dispatch "repair $nonce -"
grep -qx 'result=update_not_armed' "$bridge/state/accepted.env"
[[ "$(wc -l < "$fixture/spawned")" == 1 ]]
dispatch "status $nonce -"
grep -qx 'armed=0' "$bridge/state/status.env"
# Abgelaufene oder kaputte Freigaben zaehlen nicht und werden entfernt.
printf 'commit=%s\nexpires=%s\n' "$v2" "$(( $(date +%s) - 1 ))" > "$arm"
dispatch "run $nonce $v2"
grep -qx 'result=update_not_armed' "$bridge/state/accepted.env"
[[ ! -e "$arm" ]]
printf 'commit=%s\n' "$v2" > "$arm"
dispatch "repair $nonce -"
grep -qx 'result=update_not_armed' "$bridge/state/accepted.env"
[[ ! -e "$arm" ]]

# Manipulierte Versionen werden nicht freigegeben: geaenderte Datei bzw. zusaetzliche Datei ohne Manifest.
run enable "--commit=$v2" > /dev/null
printf 'Version 3\n' > "$src/app.txt"
v3="$(commit 'Version 3')"
printf 'Boeswillig\n' > "$src/app.txt"
git -C "$src" commit -qam 'Datei ohne Manifest geaendert'; git -C "$src" push -q origin HEAD:main
bad="$(git -C "$src" rev-parse HEAD)"
expect_fail enable "--commit=$bad"
grep -q 'Pruefsumme passt nicht: app.txt' "$fixture/out"
grep -qx "commit=$v2" "$arm"
printf 'Version 3\n' > "$src/app.txt"
fixed="$(commit 'Version 3 wiederhergestellt')"
printf 'extra\n' > "$src/extra.txt"
git -C "$src" add extra.txt; git -C "$src" commit -qm 'Datei ausserhalb des Manifests'; git -C "$src" push -q origin HEAD:main
extra="$(git -C "$src" rev-parse HEAD)"
expect_fail enable "--commit=$extra"
grep -q 'Dateiliste' "$fixture/out"
grep -qx "commit=$v2" "$arm"

# Optionaler GPG-Schluessel: falscher Fingerabdruck und Datei mit zwei Schluesseln werden abgelehnt;
# mit hinterlegtem Schluessel muss die Version signiert sein.
key() { GNUPGHOME="$fixture/gpg" gpg --batch --quiet --passphrase '' --quick-gen-key "$1" ed25519 sign 1y; GNUPGHOME="$fixture/gpg" gpg --batch --with-colons --fingerprint "$1" | awk -F: '/^fpr:/ {print $10; exit}'; }
fpr="$(key 'Release <release@example.invalid>')"
other="$(key 'Other <other@example.invalid>')"
GNUPGHOME="$fixture/gpg" gpg --batch --armor --export "$fpr" > "$fixture/release.asc"
GNUPGHOME="$fixture/gpg" gpg --batch --armor --export "$fpr" "$other" > "$fixture/two-keys.asc"
expect_fail enable "--key=$fixture/release.asc" "--fingerprint=$other"
grep -q 'passt NICHT' "$fixture/out"
expect_fail enable "--key=$fixture/two-keys.asc" "--fingerprint=$fpr"
grep -q 'genau einen' "$fixture/out"
expect_fail enable "--fingerprint=$fpr"
grep -q 'nur zusammen mit --key' "$fixture/out"
git -C "$src" rm -q extra.txt
printf 'Version 4\n' > "$src/app.txt"
unsigned="$(commit 'Version 4 unsigniert')"
expect_fail enable "--key=$fixture/release.asc" "--fingerprint=${fpr,,}" "--commit=$unsigned"
grep -q 'Keine gueltige Signatur' "$fixture/out"
printf 'Version 5\n' > "$src/app.txt"
signed="$(GNUPGHOME="$fixture/gpg" commit 'Version 5 signiert' -S"$fpr")"
run enable "--commit=$signed" > "$fixture/out"
grep -q 'Signatur OK' "$fixture/out"
grep -qx "commit=$signed" "$arm"
run status > "$fixture/out"; grep -q "Signaturpruefung: $fpr" "$fixture/out"

# Manuelles Update (verify-and-pull.sh): gleiche Pruefung, Uebernahme nur nach Bestaetigung des Commits.
pull() { TICKET_SYSTEM_UPDATE_KEYS="$sys/etc/ticket-system-updater/keys" bash "$repo/ops/verify-and-pull.sh" "$@" </dev/null >"$fixture/out" 2>&1; }
if pull; then echo 'verify-and-pull ohne Bestaetigung uebernommen' >&2; exit 1; fi
grep -q -- "--commit=$signed" "$fixture/out"
if pull "--commit=$v2"; then echo 'verify-and-pull mit falschem Commit uebernommen' >&2; exit 1; fi
[[ "$(git -C "$repo" rev-parse HEAD)" == "$v1" ]]
pull "--commit=$signed"
grep -q 'Signatur OK' "$fixture/out"
[[ "$(git -C "$repo" rev-parse HEAD)" == "$signed" ]]
printf 'Version 6\n' > "$src/app.txt"
git -C "$src" commit -qam 'Version 6 ohne Manifest'; git -C "$src" push -q origin HEAD:main
if pull "--commit=$(git -C "$src" rev-parse HEAD)"; then echo 'verify-and-pull hat manipulierte Version uebernommen' >&2; exit 1; fi
grep -q 'Pruefsumme passt nicht' "$fixture/out"
[[ "$(git -C "$repo" rev-parse HEAD)" == "$signed" ]]

# Ausschalten entfernt Freigabe, Dienst, Konfiguration und Schluessel.
run disable > "$fixture/out"
grep -q 'AUS' "$fixture/out"
[[ ! -e "$arm" && ! -e "$conf" && ! -e "$sys/etc/ticket-system-updater/keys" ]]
[[ ! -e "$sys/var/lib/ticket-system-update/state/agent.env" ]]
[[ ! -e "$sys/usr/local/libexec/ticket-system-updater" && ! -e "$sys/etc/systemd/system/ticket-system-updater.path" ]]
grep -q '^ONLINE_UPDATES=false$' "$repo/ops/docker/.env"
run status > "$fixture/out"; grep -q 'AUS' "$fixture/out"
echo 'online-updates: ok'
