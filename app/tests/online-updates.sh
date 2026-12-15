#!/usr/bin/env bash
# Prueft app/scripts/online-updates.sh und die Freigabe im Host-Updater ohne Systemeingriff (eigenes
# Wurzelverzeichnis, kein systemd, lokales Git-Origin statt GitHub).
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
fixture=$(mktemp -d "${TMPDIR:-/tmp}/ticket-online-updates.XXXXXXXX")
case "$fixture" in */ticket-online-updates.*) ;; *) exit 1;; esac
trap 'rm -rf -- "$fixture"' EXIT
# Ohne Meldung liesse sich ein Fehlschlag in der CI nicht zuordnen.
set -E
trap 'echo "online-updates: Zeile $LINENO fehlgeschlagen: $BASH_COMMAND" >&2; [[ ! -s "$fixture/out" ]] || tail -n 20 "$fixture/out" >&2' ERR
export GIT_CONFIG_GLOBAL="$fixture/gitconfig" GIT_CONFIG_NOSYSTEM=1
git config --global user.name Test; git config --global user.email test@example.invalid
git config --global init.defaultBranch main; git config --global commit.gpgsign false
mkdir -p "$fixture/sys" "$fixture/src/app/scripts/updater" "$fixture/src/app/docker" "$fixture/src/install"

# Quell-Repository wie auf GitHub: Skripte, Manifest (SHA-256 aller Dateien in app/ und install/).
src="$fixture/src"
cp "$root/app/scripts/online-updates.sh" "$root/app/scripts/verify-and-pull.sh" "$src/app/scripts/"
cp "$root/app/scripts/updater/"* "$src/app/scripts/updater/"
printf 'app/config/\n' > "$src/.gitignore"
printf 'Version 1\n' > "$src/app/app.txt"
printf '# Test\n' > "$src/README.md"
manifest() { (cd "$src" && git ls-files --cached --others --exclude-standard -- app install | grep -vxF install/install-manifest.sha256 | LC_ALL=C sort | xargs sha256sum --text > install/install-manifest.sha256); }
commit() { manifest; git -C "$src" add -A; git -C "$src" commit -qm "$1"; git -C "$src" push -q origin HEAD:main; git -C "$src" rev-parse HEAD; }
git init -q "$src"
git init -q --bare "$fixture/origin.git"
git -C "$src" remote add origin "$fixture/origin.git"
v1="$(commit 'Version 1')"

# Installation = Klon von origin, mit .env (nicht versioniert).
repo="$fixture/repo"
git clone -q "$fixture/origin.git" "$repo"
mkdir -p "$repo/app/config"
printf 'DB_NAME=ticketsystem\nUPDATE_ALLOW_MAIN_DEPLOY=true\n' > "$repo/app/config/.env"
export ONLINE_UPDATES_ROOT="$fixture/sys" ONLINE_UPDATES_NO_SYSTEMD=1
sys="$fixture/sys"; arm="$sys/etc/ticket-system-updater/armed"
run() { bash "$repo/app/scripts/online-updates.sh" "$@" </dev/null; }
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
printf 'Version 2\n' > "$src/app/app.txt"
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
grep -q '^ONLINE_UPDATES=true$' "$repo/app/config/.env"
! grep -q '^UPDATE_ALLOW_MAIN_DEPLOY=' "$repo/app/config/.env"
grep -q '^DB_NAME=ticketsystem$' "$repo/app/config/.env"
run status > "$fixture/out"; grep -q "Freigabe: Version ${v2:0:7}" "$fixture/out"

# Host-Updater: Freigabe gilt fuer genau den freigegebenen Commit und genau einen Lauf.
bridge="$fixture/bridge"; mkdir -p "$bridge/requests" "$bridge/state" "$fixture/bin"
printf '#!/bin/sh\nprintf "%%s\\n" "$*" >> "%s"\n' "$fixture/spawned" > "$fixture/bin/systemd-run"
chmod +x "$fixture/bin/systemd-run"
printf 'REPO_DIR=%q\nBRIDGE_DIR=%q\nARM_FILE=%q\nPOLICY_FILE=%q\n' "$repo" "$bridge" "$arm" "$sys/etc/ticket-system-updater/policy" > "$fixture/updater.conf"
dispatch() { printf '%s\n' "$1" > "$bridge/requests/$(date +%s%N).req"; PATH="$fixture/bin:$PATH" TICKET_SYSTEM_UPDATER_CONF="$fixture/updater.conf" bash "$repo/app/scripts/updater/ticket-system-updater.sh" dispatch; }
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

# Wahl bei der Ersteinrichtung: "allow" gilt nur, solange noch nichts entschieden ist; "restrict" geht immer.
policy="$sys/etc/ticket-system-updater/policy"
grep -qx approve "$policy"
dispatch "allow $nonce -"
grep -qx 'result=policy_locked' "$bridge/state/accepted.env"; grep -qx approve "$policy"
rm -f "$policy"
dispatch "allow $nonce -"
grep -qx 'result=policy_locked' "$bridge/state/accepted.env"; [[ ! -e "$policy" ]]
printf 'setup\n' > "$policy"
dispatch "status $nonce -"; grep -qx 'policy=setup' "$bridge/state/status.env"
dispatch "run $nonce $v2"
grep -qx 'result=update_not_armed' "$bridge/state/accepted.env"
dispatch "allow $nonce -"
grep -qx 'result=always' "$bridge/state/accepted.env"; grep -qx always "$policy"
[[ "$(stat -c %a "$policy")" == 600 ]]
dispatch "status $nonce -"; grep -qx 'policy=always' "$bridge/state/status.env"
run status > "$fixture/out"; grep -q 'dauerhaft erlaubt' "$fixture/out"
# Dauerhaft erlaubt: jeder Lauf startet ohne Einzelfreigabe, ein Update aber nie ohne Ziel-Commit.
dispatch "run $nonce -"
grep -qx 'result=commit_mismatch' "$bridge/state/accepted.env"
dispatch "run $nonce $v2"; grep -qx 'result=started' "$bridge/state/accepted.env"
dispatch "run $nonce $v2"; grep -qx 'result=started' "$bridge/state/accepted.env"
[[ "$(wc -l < "$fixture/spawned")" == 3 ]]
dispatch "restrict $nonce -"
grep -qx 'result=approve' "$bridge/state/accepted.env"; grep -qx approve "$policy"
dispatch "run $nonce $v2"; grep -qx 'result=update_not_armed' "$bridge/state/accepted.env"
dispatch "allow $nonce -"; grep -qx 'result=policy_locked' "$bridge/state/accepted.env"
# root schaltet dauerhaft ein; eine Einzelfreigabe beendet das wieder.
expect_fail enable --always "--commit=$v2"
run enable --always > "$fixture/out"; grep -q 'EINGESCHALTET' "$fixture/out"; grep -qx always "$policy"; [[ ! -e "$arm" ]]
# Eine unbekannte Einstellung zaehlt nicht als Erlaubnis.
printf 'immer\n' > "$policy"
dispatch "status $nonce -"; grep -qx 'policy=approve' "$bridge/state/status.env"
dispatch "run $nonce $v2"; grep -qx 'result=update_not_armed' "$bridge/state/accepted.env"
# Jeder Lauf prueft die Dateien selbst noch einmal und bricht vor jeder Aenderung ab, wenn etwas nicht passt.
printf 'Boeswillig\n' > "$src/app/app.txt"
git -C "$src" commit -qam 'Datei ohne Manifest geaendert'; git -C "$src" push -q origin HEAD:main
updater() { TICKET_SYSTEM_UPDATER_CONF="$fixture/updater.conf" bash "$repo/app/scripts/updater/ticket-system-updater.sh" "$@"; }
updater job run "$nonce" "$(git -C "$src" rev-parse HEAD)" >/dev/null 2>&1 || true
grep -qx 'failed=1' "$bridge/state/job.env"; grep -qx 'step=check' "$bridge/state/job.env"
grep -q 'Pruefsumme passt nicht: app/app.txt' "$bridge/state/job.log"
[[ "$(git -C "$repo" rev-parse HEAD)" == "$v1" ]]
git -C "$src" reset -q --hard "$v2"; git -C "$src" push -q --force origin HEAD:main
grep -q '^POLICY_FILE=/etc/ticket-system-updater/policy$' "$conf"
run enable "--commit=$v2" > /dev/null; grep -qx approve "$policy"

# Manipulierte Versionen werden nicht freigegeben: geaenderte Datei bzw. zusaetzliche Datei ohne Manifest.
run enable "--commit=$v2" > /dev/null
printf 'Version 3\n' > "$src/app/app.txt"
v3="$(commit 'Version 3')"
printf 'Boeswillig\n' > "$src/app/app.txt"
git -C "$src" commit -qam 'Datei ohne Manifest geaendert'; git -C "$src" push -q origin HEAD:main
bad="$(git -C "$src" rev-parse HEAD)"
expect_fail enable "--commit=$bad"
grep -q 'Pruefsumme passt nicht: app/app.txt' "$fixture/out"
grep -qx "commit=$v2" "$arm"
printf 'Version 3\n' > "$src/app/app.txt"
fixed="$(commit 'Version 3 wiederhergestellt')"
printf 'extra\n' > "$src/app/extra.txt"
git -C "$src" add app/extra.txt; git -C "$src" commit -qm 'Datei ausserhalb des Manifests'; git -C "$src" push -q origin HEAD:main
extra="$(git -C "$src" rev-parse HEAD)"
expect_fail enable "--commit=$extra"
grep -q 'Dateiliste' "$fixture/out"
grep -qx "commit=$v2" "$arm"
# Danach wieder eine saubere Version: Sie wird angezeigt und laesst sich freigeben.
git -C "$src" rm -q app/extra.txt
printf 'Version 4\n' > "$src/app/app.txt"
v4="$(commit 'Version 4')"
dispatch "status $nonce -"; grep -qx "remoteCommit=$v4" "$bridge/state/status.env"
run enable "--commit=$v4" > "$fixture/out"
grep -qx "commit=$v4" "$arm"

# Manuelles Update (verify-and-pull.sh): gleiche Pruefung, Uebernahme nur nach Bestaetigung des Commits.
pull() { bash "$repo/app/scripts/verify-and-pull.sh" "$@" </dev/null >"$fixture/out" 2>&1; }
if pull; then echo 'verify-and-pull ohne Bestaetigung uebernommen' >&2; exit 1; fi
grep -q -- "--commit=$v4" "$fixture/out"
if pull "--commit=$v2"; then echo 'verify-and-pull mit falschem Commit uebernommen' >&2; exit 1; fi
[[ "$(git -C "$repo" rev-parse HEAD)" == "$v1" ]]
pull "--commit=$v4"
grep -q 'Pruefsummen OK' "$fixture/out"
[[ "$(git -C "$repo" rev-parse HEAD)" == "$v4" ]]
printf 'Version 5\n' > "$src/app/app.txt"
git -C "$src" commit -qam 'Version 5 ohne Manifest'; git -C "$src" push -q origin HEAD:main
if pull "--commit=$(git -C "$src" rev-parse HEAD)"; then echo 'verify-and-pull hat manipulierte Version uebernommen' >&2; exit 1; fi
grep -q 'Pruefsumme passt nicht' "$fixture/out"
[[ "$(git -C "$repo" rev-parse HEAD)" == "$v4" ]]

# Ausschalten entfernt Erlaubnis, Freigabe, Dienst und Konfiguration.
run disable > "$fixture/out"
grep -q 'AUS' "$fixture/out"
[[ ! -e "$arm" && ! -e "$policy" && ! -e "$conf" ]]
[[ ! -e "$sys/var/lib/ticket-system-update/state/agent.env" ]]
[[ ! -e "$sys/usr/local/libexec/ticket-system-updater" && ! -e "$sys/etc/systemd/system/ticket-system-updater.path" ]]
grep -q '^ONLINE_UPDATES=false$' "$repo/app/config/.env"
run status > "$fixture/out"; grep -q 'AUS' "$fixture/out"
echo 'online-updates: ok'
