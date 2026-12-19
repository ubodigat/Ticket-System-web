# Upstream bleibt per Digest fixiert; dessen Ubuntu-Pakete bekommen die offiziellen
# Sicherheitsupdates, bevor das Image ausgeliefert wird. Niemals Pakete beim DB-Start installieren.
FROM mariadb:13.1@sha256:396c449ce655b679f6abca2ecbcf7c2dfe1df233b3f22d83f2db17d5fcd1006c
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y --no-install-recommends \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libc6)" ge '2.39-0ubuntu8.13' \
    && mariadbd --version \
    && rm -rf /var/lib/apt/lists/*
# Den Socket erreichen nur die Datenbank selbst und der App-Dienst (Gruppe 10001, server/src/supervisor/services.ts) --
# nicht Webserver, Office-Vorschau und Virenscanner, die im selben Container wie die App laufen. Ein neues, leeres
# Docker-Volume uebernimmt Eigentuemer und Rechte dieses Verzeichnisses.
RUN groupadd --gid 10001 ticket-app \
    && install -d -o mysql -g 10001 -m 0750 /run/mysqld \
    && test "$(stat -c '%U:%g:%a' /run/mysqld)" = 'mysql:10001:750'
# Mindestversion oben: CVE-2026-136270, Ubuntu 24.04.
# https://ubuntu.com/security/CVE-2026-136270
