# Image des Ticketsystems: Anwendung, HTTPS (Caddy), Office-Vorschau (LibreOffice) und Virenscanner
# (ClamAV). Basis ist Debian 13: nur dort bekommt LibreOffice noch Sicherheitskorrekturen (Security-Audit
# R-33). Sie ist fuer alle Stufen dieselbe, auf einen Digest festgelegte Node-Version -- dieselbe
# Hauptversion testet die CI (.github/workflows/ci.yml, Security-Audit R-22).
# Build-Kontext ist das Verzeichnis app/; .dockerignore laesst nur die hier kopierten Dateien zu
# (Security-Audit R-31: keine Schluessel, Sicherungen oder .env-Dateien im Build-Kontext).
FROM node:26-trixie-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818 AS build
WORKDIR /build
COPY package.json package-lock.json ./
COPY server/package.json server/package.json
# Ohne Installationsskripte: Ein manipuliertes Paket koennte sonst schon beim Bauen Befehle ausfuehren. argon2 und
# esbuild bringen ihre fertigen Programme im Paket mit.
RUN npm ci --ignore-scripts
COPY tsconfig.base.json ./
COPY server/tsconfig.json ./server/tsconfig.json
COPY server/src ./server/src
RUN npm run build

# Nur Laufzeit-Abhaengigkeiten (Security-Audit R-31): typescript, tsx, vitest und @types gehoeren
# nicht ins Produktiv-Image.
FROM node:26-trixie-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818 AS deps
WORKDIR /build
COPY package.json package-lock.json ./
COPY server/package.json server/package.json
# @types/node kommt nur als Peer-Abhaengigkeit von mysql2 mit (reine Typdefinitionen).
RUN npm ci --omit=dev --ignore-scripts && rm -rf node_modules/@types && npm cache clean --force

# Das fertige Caddy-Image enthaelt noch verwundbare Go-Abhaengigkeiten.
# Bis upstream nachzieht, alle im Scan gemeldeten Module beim Build korrigieren.
# Go/xcaddy bleiben in dieser Build-Stufe; das Laufzeit-Image bekommt nur das Binary,
# ohne Dateiberechtigung zum Binden privilegierter Ports (wir verwenden Port 8443).
FROM caddy:2.11.9-builder-alpine@sha256:9b3b78b3c3217d80a9c3b1ed0bef225f88a08b13b6ab49d2acb9c25236ce2d8b AS caddy
# Das Builder-Image setzt XCADDY_SETCAP=1. Explizit abschalten: eine Datei mit
# cap_net_bind_service scheitert unter cap_drop: ALL beim exec mit EPERM.
# caddy-dns/cloudflare: Let's-Encrypt-Zertifikat per DNS-Bestaetigung, ohne dass der Server aus dem
# Internet erreichbar ist. Keine weiteren Zusatzmodule.
RUN XCADDY_SETCAP=0 CGO_ENABLED=0 xcaddy build v2.11.9 --output /caddy \
      --with github.com/caddy-dns/cloudflare@v0.2.4 \
      --replace golang.org/x/net=golang.org/x/net@v0.64.0 \
      --replace github.com/klauspost/compress=github.com/klauspost/compress@v1.20.2 \
      --replace go.opentelemetry.io/otel=go.opentelemetry.io/otel@v1.47.0 \
      --replace go.opentelemetry.io/otel/sdk=go.opentelemetry.io/otel/sdk@v1.47.0 \
      --replace go.opentelemetry.io/otel/sdk/log=go.opentelemetry.io/otel/sdk/log@v1.47.0 \
      --replace go.opentelemetry.io/otel/trace=go.opentelemetry.io/otel/trace@v1.47.0 \
    && getcap /caddy > /tmp/caddy-capabilities \
    && test ! -s /tmp/caddy-capabilities \
    && go version -m /caddy > /tmp/caddy-build-info \
    && for module in golang.org/x/net@v0.64.0 github.com/klauspost/compress@v1.20.2 \
         go.opentelemetry.io/otel@v1.47.0 go.opentelemetry.io/otel/sdk@v1.47.0 \
         go.opentelemetry.io/otel/sdk/log@v1.47.0 go.opentelemetry.io/otel/trace@v1.47.0; do \
         awk -v name="${module%@*}" -v version="${module##*@}" \
           '$1 == "=>" && $2 == name && $3 == version { found=1 } END { exit !found }' /tmp/caddy-build-info || exit 1; \
       done \
    && /caddy list-modules > /tmp/caddy-modules \
    && grep -qx 'dns.providers.cloudflare' /tmp/caddy-modules \
    && /caddy version

FROM node:26-trixie-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818 AS runtime
# Der Digest oben nennt keine Version. Aelter als das Sicherheitsrelease vom 09.12.2026 (26.15.0, 17 CVEs) darf sie nicht
# sein (Security-Audit I-19); nach einem neuen Sicherheitsrelease hier anheben.
RUN node -e "const [major, minor] = process.versions.node.split('.').map(Number); if (major !== 26 || minor < 15) { console.error('Node ' + process.versions.node + ' ist zu alt, noetig ist 26.15.0'); process.exit(1); }"
# Aendert sich taeglich (install.sh, Online-Update), damit Sicherheitsupdates der Debian-Pakete ins Image kommen, ohne sie
# bei jedem Build neu zu laden. Zwischen zwei Versionen sorgt scripts/refresh-packages.sh dafuer (Security-Audit R-46).
ARG PACKAGES_STAMP=
# openssl: S/MIME-Signatur ausgehender Mails (domain/smime.ts). LibreOffice ohne grafische Oberflaeche
# und ohne Java; die Schriften sind massgleich mit den ueblichen Office-Schriften. util-linux bringt
# setpriv, prlimit und choom fuer das Einsperren der Vorschau mit (supervisor/sandbox.ts).
RUN echo "Paketstand: ${PACKAGES_STAMP:-unbekannt}" && apt-get update && apt-get upgrade -y \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      ca-certificates openssl util-linux clamav-daemon clamav-freshclam \
      libreoffice-writer-nogui libreoffice-calc-nogui libreoffice-impress-nogui \
      fonts-liberation fonts-crosextra-carlito fonts-crosextra-caladea fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/*
# Paketverwaltung von Node wird zur Laufzeit nicht gebraucht: weniger Programme, weniger Angriffsflaeche.
RUN rm -rf /usr/local/lib/node_modules /opt/yarn-* /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /usr/local/bin/yarn /usr/local/bin/yarnpkg
# Je Dienst ein eigener Benutzer ohne Anmeldung (Nummern: server/src/supervisor/services.ts).
RUN set -eu; for entry in app:10001 web:10002 office:10003 scanner:10004; do \
      groupadd --gid "${entry#*:}" "ticket-${entry%:*}"; \
      useradd --uid "${entry#*:}" --gid "${entry#*:}" --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "ticket-${entry%:*}"; \
    done
WORKDIR /app
COPY --from=caddy /caddy /usr/local/bin/caddy
# Echter Starttest im Ziel-Image: Web-Benutzer, keine Capabilities, keine neuen Rechte.
# Erkennt auch unpassende Binaries/Loader, bevor die Installation das Image startet.
RUN setpriv --bounding-set=-all --no-new-privs --reuid=10002 --regid=10002 --clear-groups \
      /usr/local/bin/caddy version
COPY --from=build /build/server/package.json ./package.json
COPY --from=build /build/server/dist ./dist
COPY --from=deps /build/node_modules ./node_modules
COPY web ./public
COPY docker/clamav ./clamav
# Programm und Oberflaeche gehoeren root: kein Dienst kann sie veraendern.
RUN mkdir -p /data /run/secrets /run/ticket /run/office-work && chmod -R a+rX /app
# Fuer Systemeinstellungen > Info & Updates (Commit + Build-Zeitpunkt der laufenden Version).
ARG APP_COMMIT=unknown
ARG APP_BUILT_AT=unknown
ENV APP_COMMIT=$APP_COMMIT APP_BUILT_AT=$APP_BUILT_AT NODE_ENV=production
EXPOSE 8443
# Das Startprogramm startet jeden Dienst unter eigenem Benutzer; root selbst verarbeitet keine Anfragen.
# Der Schema-Abgleich (node dist/cli/schema.js) laeuft NICHT hier, sondern vorher separat mit dem vollen
# Datenbankkonto; die App startet nur, wenn die Datenbank zum Schema passt.
CMD ["node", "dist/supervisor/main.js"]
