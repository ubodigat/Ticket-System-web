#!/usr/bin/env bash
# The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
# Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
# The Original Code is Ticket-System-web.
# The Original Developer is the Initial Developer: U:Bodigat.
# The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
# Contributors: see CONTRIBUTORS.md and CHANGES.md.
#
# Taegliche Paketaktualisierung (app/scripts/refresh-packages.sh) mit nachgebautem docker. Mit echten Containern: container.sh.
set -Eeuo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
fixture="$(mktemp -d)"
trap 'rm -rf "$fixture"' EXIT
trap 'echo "refresh-packages: Zeile $LINENO fehlgeschlagen: $BASH_COMMAND" >&2; tail -n 30 "$fixture/out" "$fixture/calls" >&2 2>/dev/null || true' ERR
export GIT_CONFIG_GLOBAL="$fixture/gitconfig" GIT_CONFIG_NOSYSTEM=1
git config --global user.name Test; git config --global user.email test@example.invalid; git config --global init.defaultBranch main

repo="$fixture/repo"
mkdir -p "$repo/app/scripts" "$repo/app/config/secrets" "$repo/app/docker" "$fixture/bridge/state" "$fixture/bin" "$fixture/images"
cp "$root/app/scripts/refresh-packages.sh" "$repo/app/scripts/"
printf 'app/config/\n' > "$repo/.gitignore"
printf '#!/usr/bin/env bash\necho backup >> "$CALLS"\nexit "${BACKUP_RC:-0}"\n' > "$repo/app/scripts/backup.sh"
git init -q "$repo"; git -C "$repo" add -A; git -C "$repo" commit -qm Test
printf 'UPDATE_BRIDGE_HOST_DIR=%s\n' "$fixture/bridge" > "$repo/app/config/.env"
touch "$repo/app/config/secrets/backup-recipient.asc"
export CALLS="$fixture/calls" IMAGES="$fixture/images" COMMIT
COMMIT="$(git -C "$repo" rev-parse HEAD)"
state="$fixture/bridge/state/packages.env"

# Images sind Dateien: Name -> Inhalt. Jeder Neubau ergibt "neu".
cat > "$fixture/bin/docker" <<'DOCKER'
#!/usr/bin/env bash
args="$*"
echo "$args" >> "$CALLS"
file() { echo "$IMAGES/${1//:/@}"; }
case "$args" in
  "compose "*" ps --quiet app") [[ "${APP_RUNNING:-1}" == 0 ]] || echo container ;;
  "inspect --format {{.Config.Image}} "*) echo ticket-system-app:local ;;
  "inspect "*) printf 'APP_COMMIT=%s\n' "${RUNNING_COMMIT:-$COMMIT}" ;;
  "run "*) [[ "${SOURCES_DOWN:-0}" == 0 ]] || exit 100
    if [[ "$args" == *mariadb* ]]; then echo "${DB_UPDATES:-0}"; else echo "${APP_UPDATES:-0}"; fi ;;
  "info "*) echo / ;;
  "tag "*) cp "$(file "$2")" "$(file "$3")" ;;
  "image rm "*) rm "$(file "$3")" ;;
  "compose "*" build "*) image=app; [[ "$args" != *mariadb* ]] || image=mariadb
    echo neu > "$(file "ticket-system-$image:local")"
    [[ "${BUILD_FAILS:-}" != "$image" ]] || exit 1 ;;
  "compose "*" up "*)
    # Mit den neuen Images startet nichts (START_FAILS=new) oder auch mit den alten nicht (always).
    if [[ "${START_FAILS:-}" == always ]] || { [[ "${START_FAILS:-}" == new ]] && grep -q neu "$IMAGES"/*@local; }; then exit 1; fi ;;
esac
DOCKER
# Git Bash kennt kein flock.
command -v flock >/dev/null 2>&1 || printf '#!/usr/bin/env bash\nexit 0\n' > "$fixture/bin/flock"
chmod +x "$fixture/bin/"*
export PATH="$fixture/bin:$PATH" MIN_FREE_MB=0

run() { # erwarteter Exitcode, danach VAR=wert ... [--force]
  local want="$1" got=0 force=(); shift
  if [[ "${*: -1}" == --force ]]; then force=(--force); set -- "${@:1:$#-1}"; fi
  echo alt > "$IMAGES/ticket-system-app@local"; echo alt > "$IMAGES/ticket-system-mariadb@local"; : > "$CALLS"
  env "$@" bash "$repo/app/scripts/refresh-packages.sh" "${force[@]}" > "$fixture/out" 2>&1 || got=$?
  [[ "$got" == "$want" ]] || { echo "Exitcode $got statt $want" >&2; return 1; }
  [[ -z "$(find "$IMAGES" -name '*@previous')" ]] || [[ "${KEEP_PREVIOUS:-0}" == 1 ]] || { echo "Altes Image blieb liegen" >&2; return 1; }
}
called() { grep -qE -- "$1" "$CALLS"; }
not_called() { if called "$1"; then echo "Unerwarteter Aufruf: $1" >&2; return 1; fi; }
image() { [[ "$(cat "$IMAGES/ticket-system-$1@local")" == "$2" ]]; }
result() { grep -qx "ok=$1" "$state"; grep -qx "error=$2" "$state"; grep -qE '^checkedAt=[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}Z$' "$state"; }

# Nichts Neues: kein Neubau, keine Sicherung, kein Neustart.
run 0 X=1
result 1 ""; not_called ' (build|up|stop) |^backup$'
grep -qx 'updatedAt=' "$state"
called 'run --rm --pull never --user 0:0 --entrypoint sh ticket-system-app:local'

# Nur die App hat Updates: Die Datenbank bleibt unberuehrt. Erst bauen, dann sichern, dann neu starten.
run 0 APP_UPDATES=3
result 1 ""; image app neu; image mariadb alt
not_called 'build --no-cache mariadb| stop |up .* mariadb$'
called 'build --build-arg PACKAGES_STAMP=[^ ]+ --build-arg APP_COMMIT='"$COMMIT"
[[ "$(grep -nE ' build ' "$CALLS" | cut -d: -f1)" -lt "$(grep -n '^backup$' "$CALLS" | cut -d: -f1)" ]]
[[ "$(grep -n '^backup$' "$CALLS" | cut -d: -f1)" -lt "$(grep -nE ' up ' "$CALLS" | cut -d: -f1)" ]]
updated="$(grep '^updatedAt=2' "$state")"

# Nur die Datenbank hat Updates: Die App haelt waehrenddessen an und startet wieder.
run 0 DB_UPDATES=1
image mariadb neu; image app alt; called ' stop --timeout 30 app$'; called 'up .* mariadb$'; called 'up .* app$'

# --force baut beide; eine fehlende externe Kopie der Sicherung (3) haelt nicht auf.
run 0 BACKUP_RC=3 --force
image app neu; image mariadb neu

# Fehler: In jedem Fall laufen danach wieder die bisherigen Images, und der letzte Erfolg bleibt stehen.
printf '%s\n' "$updated" > "$state"
run 1 SOURCES_DOWN=1; result 0 check_failed; not_called ' (build|up|stop) '
run 1 APP_UPDATES=viele; result 0 check_failed; not_called ' build '
run 1 APP_UPDATES=1 DB_UPDATES=1 BUILD_FAILS=mariadb; result 0 build_failed; image app alt; image mariadb alt; not_called ' (up|stop) '
run 1 APP_UPDATES=1 BACKUP_RC=1; result 0 backup_failed; image app alt; not_called ' (up|stop) '
run 1 APP_UPDATES=1 DB_UPDATES=1 START_FAILS=new; result 0 restart_failed; image app alt; image mariadb alt
KEEP_PREVIOUS=1 run 1 APP_UPDATES=1 START_FAILS=always; result 0 rollback_failed; image app alt
rm -f "$IMAGES"/*@previous
run 1 APP_UPDATES=1 MIN_FREE_MB=999999999; result 0 disk_full; not_called ' build '
run 1 APP_UPDATES=1 APP_RUNNING=0; result 0 not_running; not_called '^run '
grep -qxF "$updated" "$state"

# Nie ungepruefter Code: anderer Commit oder geaenderte Dateien.
run 1 APP_UPDATES=1 RUNNING_COMMIT=0000000; result 0 code_changed; not_called ' build '
echo '# geaendert' >> "$repo/app/scripts/backup.sh"
run 1 APP_UPDATES=1; result 0 code_changed; not_called ' build '
git -C "$repo" checkout -q -- .
if bash "$repo/app/scripts/refresh-packages.sh" --unbekannt >/dev/null 2>&1; then exit 1; fi

echo "refresh-packages: OK"
