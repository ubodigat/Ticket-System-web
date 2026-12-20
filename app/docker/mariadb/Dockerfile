# Upstream bleibt per Digest fixiert; dessen Ubuntu-Pakete bekommen die offiziellen
# Sicherheitsupdates, bevor das Image ausgeliefert wird. Niemals Pakete beim DB-Start installieren.
# 12.3 hat Langzeitpflege bis 06/2029. Nicht auf eine Version ohne LTS wechseln, siehe .github/dependabot.yml;
# der Updater verlangt fuer jeden Wechsel der MariaDB-Reihe eine Freigabe durch root (ticket-system-updater.sh).
# Derselbe Digest steht in .github/workflows/ci.yml (Test app/server/test/mariadb-image.test.ts).
FROM mariadb:12.3@sha256:b34e1f2b9d369e43e98f3345357ad009bbbe05ccba97c83f1ee616b6f614d021
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y --no-install-recommends \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libc6)" ge '2.39-0ubuntu8.13' \
    && mariadbd --version \
    && rm -rf /var/lib/apt/lists/*
# gosu ist ein Go-Programm mit eigener, fest eingebauter Go-Laufzeit; apt aktualisiert es nicht, und der Image-Scan
# meldet deren Schwachstellen. Der Einstiegspunkt braucht es nur fuer "exec gosu mysql ...". setpriv aus util-linux
# leistet dasselbe (Benutzer, Gruppe, Zusatzgruppen, HOME) und bekommt Sicherheitsupdates mit den Ubuntu-Paketen oben.
RUN gosu_path="$(command -v gosu)" \
    && rm -f "$gosu_path" \
    && printf '%s\n' \
       '#!/bin/sh' \
       '# Ersatz fuer gosu (siehe Dockerfile): startet ein Programm unter einem benannten Benutzer.' \
       'set -eu' \
       'case "${1:-}" in ""|*[!a-z_]*) echo "gosu-Ersatz: nur ein Benutzername ist erlaubt" >&2; exit 64;; esac' \
       'user="$1"; shift' \
       'home="$(getent passwd "$user" | cut -d: -f6)"' \
       '[ -n "$home" ] || { echo "gosu-Ersatz: unbekannter Benutzer $user" >&2; exit 64; }' \
       'export HOME="$home"' \
       'exec setpriv --reuid="$user" --regid="$user" --init-groups -- "$@"' \
       > "$gosu_path" \
    && chmod 0755 "$gosu_path" \
    && test "$(gosu mysql id -un):$(gosu mysql id -gn)" = 'mysql:mysql' \
    && test "$(gosu mysql sh -c 'echo "$HOME"')" = "$(getent passwd mysql | cut -d: -f6)" \
    && ! gosu 'mysql;id' true 2>/dev/null \
    && ! gosu unbekannt true 2>/dev/null
# Das Ubuntu-Basis-Image (ein "Rock" von Canonical) bringt /usr/bin/pebble mit, Canonicals Dienstmanager fuer Rocks.
# Auch das ist ein Go-Programm mit fest eingebauter Go-Laufzeit, kein dpkg-Paket, und apt aktualisiert es nie. MariaDB
# startet ueber docker-entrypoint.sh und braucht pebble nicht. Danach darf kein Go-Programm mehr im Image stecken: bringt
# ein neues Basis-Image wieder eines mit, bricht schon der Build ab und nicht erst der Image-Scan.
RUN rm -rf /usr/bin/pebble /var/lib/pebble \
    && go_programs="$(find / -xdev -type f -perm /111 -exec grep -laF 'Go buildinf:' {} + || true)" \
    && if [ -n "$go_programs" ]; then \
         printf 'Go-Programm im Datenbank-Image, apt aktualisiert es nicht:\n%s\n' "$go_programs" >&2; exit 1; \
       fi
# Den Socket erreichen nur die Datenbank selbst und der App-Dienst (Gruppe 10001, server/src/supervisor/services.ts) --
# nicht Webserver, Office-Vorschau und Virenscanner, die im selben Container wie die App laufen. Ein neues, leeres
# Docker-Volume uebernimmt Eigentuemer und Rechte dieses Verzeichnisses.
RUN groupadd --gid 10001 ticket-app \
    && install -d -o mysql -g 10001 -m 0750 /run/mysqld \
    && test "$(stat -c '%U:%g:%a' /run/mysqld)" = 'mysql:10001:750'
# Mindestversion oben: CVE-2026-136270, Ubuntu 24.04.
# https://ubuntu.com/security/CVE-2026-136270
