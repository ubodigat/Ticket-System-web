# Ticket-System / Support Portal

Selbst gehostetes Ticketsystem mit Benutzerportal, Admin-Board, Aufgaben, Genehmigungen,
Benachrichtigungen und Dokumentenvorschau. Daten werden serverseitig in MariaDB gespeichert.

## Installation mit einem Befehl

Ausgangspunkt ist ein **frischer Debian-/Ubuntu-Server**, ohne vorhandenes Ticketsystem,
Repository, Docker-Installation oder Datenbank. Auf diesem Zielserver **als root** ausführen.
Auf dem Arbeitsplatz-PC muss nichts installiert werden. Docker, Docker Compose und die
benötigten Pakete werden automatisch installiert. Empfohlen: mindestens 3 GB RAM;
für den optionalen Virenscanner zusätzlich 1-2 GB, für die Office-Oberfläche zusätzlich
4 GB. Die Grundinstallation verwendet die PDF-Vorschau; die Office-Oberfläche wird mit
`--enable-office-viewer` aktiviert (Anleitung unten).

```bash
bash -c 'set -euo pipefail; if ! command -v curl >/dev/null; then apt-get update && apt-get install -y curl ca-certificates; fi; f=$(mktemp); trap "rm -f \"$f\"" EXIT; curl -fsSL https://raw.githubusercontent.com/ubodigat/Ticket-System-web/main/install.sh -o "$f"; printf "%s  %s\n" "5f28fb543ce01bf06468963356af7495830ebfbf36011e35d71a7e02758a5096" "$f" | sha256sum -c -; INSTALL_MANIFEST_SHA256=afb678d0700f49e4ddc7ab770ccc18cc4b4cf1e18535789fc40508355c3f4275 bash "$f"'
```

Der Befehl prüft das Installationsskript **vor seiner Ausführung** und anschließend die
Dateien des gesamten Installationsstands gegen ein festgelegtes SHA-256-Manifest. Bei
Abweichungen wird abgebrochen. Immer den vollständigen Befehl aus diesem README verwenden,
nicht durch ein ungeprüftes `curl | bash` ersetzen. Skript, Manifest und README müssen
gemeinsam veröffentlicht sein; vor dem Push ist der neue Befehl noch nicht verwendbar.

### Signiertes Release installieren (empfohlen für den Produktivbetrieb)

Der Befehl oben prüft gegen Hashes aus diesem README – das schützt vor Übertragungsfehlern, nicht vor
einem kompromittierten Repository. Für den Produktivbetrieb daher ein signiertes Release verwenden.
`TAG` ist die aktuelle Version von der Releases-Seite, `FPR` der Fingerabdruck des
Signaturschlüssels von einer **zweiten, unabhängigen Stelle** (Website des Herausgebers):

```bash
TAG=vJJJJ.MM.N FPR=<40-stelliger-Fingerabdruck> bash -c 'set -euo pipefail; apt-get update -qq && apt-get install -y -qq curl gnupg ca-certificates >/dev/null; d=$(mktemp -d); trap "rm -rf \"$d\"" EXIT; export GNUPGHOME="$d/gpg"; mkdir -m 700 "$GNUPGHOME"; gpg --batch --keyserver hkps://keys.openpgp.org --recv-keys "$FPR"; u=https://github.com/ubodigat/Ticket-System-web/releases/download/$TAG; curl -fsSL "$u/install.sh" -o "$d/install.sh"; curl -fsSL "$u/install.sh.asc" -o "$d/install.sh.asc"; curl -fsSL "$u/install-manifest.sha256.txt" -o "$d/manifest-hash"; gpg --batch --status-fd 1 --verify "$d/install.sh.asc" "$d/install.sh" | grep -q "VALIDSIG $FPR"; INSTALL_REF=$TAG INSTALL_SIGNER_FINGERPRINT=$FPR INSTALL_MANIFEST_SHA256=$(cat "$d/manifest-hash") bash "$d/install.sh"'
```

Geprüft wird in dieser Reihenfolge: Schlüssel über den vollständigen Fingerabdruck, Signatur von
`install.sh` vor der Ausführung, danach im Installer die Signatur des Release-Tags und das
Installationsmanifest. Wie ein Release erstellt wird: [docs/OPERATIONS.md](docs/OPERATIONS.md#release-erstellen-maintainer).

Nach erfolgreichem Start zeigt der Installer die Adresse und das Setup-Token an.
Vor der Erfolgsmeldung prüft er die öffentliche Anmeldeseite, JavaScript-Module und
Stylesheets über Caddy. Fehlen erforderliche Dateien oder startet der Webzugang nicht,
bricht er mit einer Fehlermeldung ab. `/health` ist öffentlich absichtlich gesperrt
(404); dieser Pfad wird nur intern für den Container-Healthcheck verwendet.
Adresse öffnen, Token eingeben und das erste Superadmin-Konto einrichten.
Installation: `/opt/ticket-system`; Konfiguration: `ops/docker/.env`.

**Zugriff:** Ports 80/443 müssen vom Arbeitsplatz aus erreichbar sein. Bei Zugriff über
eine lokale IP verwendet Caddy ein internes Zertifikat; dessen CA muss auf den Endgeräten
als vertrauenswürdig eingerichtet werden. Ein gesunder Container allein bestätigt noch
nicht die Erreichbarkeit durch eine externe Firewall oder einen vorgelagerten Virtualisierungs-Host.

### Mit öffentlich erreichbarer Domain

Öffentliches DNS und die ACME-Validierung über Port 80/443 müssen den Server erreichen.
Für eine nur intern erreichbare Domain den folgenden Abschnitt verwenden.
Beispielwerte im Befehl ersetzen:

```bash
bash -c 'set -euo pipefail; if ! command -v curl >/dev/null; then apt-get update && apt-get install -y curl ca-certificates; fi; f=$(mktemp); trap "rm -f \"$f\"" EXIT; curl -fsSL https://raw.githubusercontent.com/ubodigat/Ticket-System-web/main/install.sh -o "$f"; printf "%s  %s\n" "5f28fb543ce01bf06468963356af7495830ebfbf36011e35d71a7e02758a5096" "$f" | sha256sum -c -; INSTALL_MANIFEST_SHA256=afb678d0700f49e4ddc7ab770ccc18cc4b4cf1e18535789fc40508355c3f4275 bash "$f" --domain=support.example.com --acme-email=admin@example.com'
```

### Mit interner Domain (nur im eigenen Netz erreichbar)

Ist die Domain nur im internen DNS eingetragen und von außen nicht erreichbar, kann kein öffentlich
vertrauenswürdiges Zertifikat ausgestellt werden. Dann `--tls=internal` verwenden: Caddy stellt das
Zertifikat über eine eigene, interne CA aus.

Voraussetzung: Im internen DNS zeigt ein Eintrag (A/AAAA) für die gewünschte Domain auf die
IP-Adresse des Servers. Die Beispieldomain im Befehl ersetzen:

```bash
bash -c 'set -euo pipefail; if ! command -v curl >/dev/null; then apt-get update && apt-get install -y curl ca-certificates; fi; f=$(mktemp); trap "rm -f \"$f\"" EXIT; curl -fsSL https://raw.githubusercontent.com/ubodigat/Ticket-System-web/main/install.sh -o "$f"; printf "%s  %s\n" "5f28fb543ce01bf06468963356af7495830ebfbf36011e35d71a7e02758a5096" "$f" | sha256sum -c -; INSTALL_MANIFEST_SHA256=afb678d0700f49e4ddc7ab770ccc18cc4b4cf1e18535789fc40508355c3f4275 bash "$f" --domain=support.example.com --tls=internal'
```

Der Installer installiert die benötigten Pakete und Docker, lädt den geprüften Projektstand,
erstellt Konfiguration und Schlüssel, baut die App, richtet die Datenbank ein und startet den
gesamten Stack. Danach die angezeigte Setup-Adresse öffnen und mit dem ausgegebenen Setup-Token
das erste Superadmin-Konto erstellen.

Der Installer exportiert das **öffentliche** CA-Zertifikat nach `ops/tls/caddy-root.crt`
und zeigt dessen SHA-256-Fingerabdruck. Das Zertifikat über einen
vertrauenswürdigen Weg auf die Endgeräte übertragen, den Fingerabdruck vergleichen und dort
als vertrauenswürdige Stammzertifizierungsstelle importieren. Private CA-Schlüssel bleiben
auf dem Server. Es wird nichts automatisch auf den Endgeräten installiert.

Domain später einrichten oder ändern, auch zusammen mit der Office-Oberfläche: In den
Systemeinstellungen unter **Domain & HTTPS** die gewünschte Domain, die Anbindung und die
Erreichbarkeit angeben; daraus entsteht eine Schritt-für-Schritt-Anleitung (DNS, Proxy bzw.
Tunnel, Ports, Zertifikat) mit dem passenden Befehl, der als root auf dem Server ausgeführt wird.

### Hinter einem Reverse Proxy oder über einen Zero-Trust-Tunnel

Statt das Zertifikat selbst zu holen, kann das Ticketsystem auch hinter einem vorhandenen
Reverse Proxy (z. B. Nginx, Nginx Proxy Manager, Traefik, HAProxy) oder über einen
Cloudflare-Zero-Trust-Tunnel betrieben werden. Die Optionen lassen sich bei der Erstinstallation
an den geprüften Befehl oben anhängen oder später im Installationsverzeichnis ausführen:

```bash
cd /opt/ticket-system
# Reverse Proxy mit der Adresse 192.0.2.10; er leitet https://support.example.com an http://<dieser Server>:8080 weiter
bash install.sh --web-only --domain=support.example.com --web-mode=proxy --trusted-proxy=192.0.2.10 --http-port=8080
# Zero-Trust-Tunnel; der Tunnel-Token wird verdeckt abgefragt
bash install.sh --web-only --domain=support.example.com --web-mode=tunnel
```

- **Reverse Proxy:** Der Proxy beendet HTTPS und spricht per HTTP mit diesem Server. Caddy
  nimmt dann nur noch Verbindungen von der mit `--trusted-proxy` angegebenen Adresse an (eine
  IPv4-Adresse oder ein Netz von /16 bis /32; `local`, wenn der Proxy direkt auf dem Server läuft)
  und trennt alle anderen. Nur diesem Proxy wird die Client-Adresse aus `X-Forwarded-For`
  geglaubt. Der Proxy muss den Host-Header unverändert weitergeben, WebSockets erlauben und darf
  Anfragen nicht zusätzlich in der Größe begrenzen.
- **Zero-Trust-Tunnel:** Im Cloudflare-Dashboard unter *Zero Trust › Networks › Tunnels* einen
  Tunnel anlegen, nur dessen Token kopieren und unter *Public Hostnames* die Domain (und ggf. die
  Office-Subdomain) auf `HTTP` mit der URL `caddy:80` leiten. Der Installer startet `cloudflared`
  abgesichert im Container. Der Server braucht keine eingehenden Ports; Caddy lauscht danach nur
  noch lokal. Den Token nie in die Befehlszeile schreiben: Er wird verdeckt abgefragt oder mit
  `--tunnel-token-file=/pfad/zur/datei` aus einer nur für root lesbaren Datei gelesen.

Mit `--web-mode=direct --tls=…` geht es zurück zum direkten Betrieb.

Die lokale Prüfung verwendet den eingestellten Hostnamen einschließlich SNI und prüft das
Zertifikat, ohne `-k`. Client-DNS, externe Firewalls und der Vertrauensspeicher des Browsers
müssen zusätzlich stimmen. [HTTPS-Diagnose und Grenzen](docs/OPERATIONS.md#https-und-domainwechsel).

### Was enthalten ist

- Benutzerkontoanfragen, optionale Kontogültigkeit, Rollen und serverseitige Berechtigungsprüfung.
- Ticket-Board und Listenansicht, Prioritäten, Fristen, Geschäftszeiten, Archiv und Störungen.
- Nachrichten, Anhänge, Teilaufgaben, eigene/geteilte/wiederkehrende Aufgaben und Genehmigungen.
- Play/Stop-Zeiterfassung direkt an Todos: Teilaufgaben buchen auf ihr Ticket, eigene Aufgaben
  haben einen persönlichen Zeitverlauf mit verschlüsselter Tätigkeitsdokumentation.
- Ticket-Sichtbarkeit wird serverseitig durchgesetzt: normale Konten sehen eigene Tickets, Admins
  nicht zugewiesene, eigene, beteiligte und Tickets ihrer Gruppe (inklusive Ober- und Untergruppen)
  sowie die Kategorie „Allgemein“, Superadmins alles. Genehmigen kann jedes aktive Konto; die
  prüfende Person sieht dabei nur Ticketkopf, Zusatzfelder, direkte Anhänge und die Begründung.
  Anfrage und Entscheidung bleiben als Verlauf am Ticket. Ohne vorgesetzte Person
  greift zuerst die Ersatzperson der Ticket-Kategorie, dann die der Gruppe, dann die allgemeine.
- Benutzer werden über einen Assistenten angelegt (Konto, Organisation, Kontakt und Arbeitszeiten,
  Rechte, Übersicht) – identisch beim Annehmen einer Kontoanfrage. Zusatzangaben wie Personalnummer,
  Kostenstelle, Gebäude/Raum, Eintrittsdatum und Arbeitstage liegen verschlüsselt.
- PDF-Vorschau und optionale, schreibgeschützte Office-Oberfläche über isolierte Dokumentendienste.
- SMTP mit verschlüsselter, dauerhafter Versandqueue; LDAP und Outlook nach Einrichtung.
- Argon2id, widerrufbare Sitzungen, MFA mit TOTP/Passkeys, CSRF-Schutz und Feldverschlüsselung.
- Benutzerbezogenes Design über mehrere Geräte und Ticket-Timer mit verpflichtender Tätigkeitsdokumentation.

Die Liste beschreibt den Funktionsumfang des Codes, keine Zusicherung eines vollständigen
Funktionstests jeder Installation oder von Fehlerfreiheit. Externe Dienste benötigen passende
Konfiguration und eigene Tests. [Prüfstand und Grenzen](docs/VERIFICATION.md).

**Personenbezogene Daten:** Verschlüsselungsumfang, Aufbewahrung, Datenexport und notwendige
Betreiberentscheidungen stehen in [Datenschutz](docs/DATENSCHUTZ.md). Der Installer allein stellt
keine allgemeine DSGVO-Konformität her.

<details>
<summary>Office-Oberfläche aktivieren (nur lesen)</summary>

Die Office-Ansicht nutzt einen zusätzlichen ONLYOFFICE-Dienst: Tabellen mit Arbeitsblättern,
Word-Dokumente und Präsentationen werden in dessen Office-Oberfläche geöffnet. Die Ansicht
ist schreibgeschützt; Änderungen am Original sind gesperrt. Fehlende Schriftarten oder
besondere Office-Funktionen können weiterhin zu Abweichungen von Microsoft Office führen.
Neue Office-Uploads sind für DOCX, XLSX, PPTX und ODT/ODS/ODP freigegeben; die zusätzlichen
Formate müssen zur erkannten Dateistruktur passen. Makroformate bleiben gesperrt.

Die Office-Oberfläche läuft aus Sicherheitsgründen unter einer **eigenen Subdomain**
(Standard: `office.<deine-domain>`, abweichend mit `--office-domain=…`). So kann eine
Schwachstelle im Office-Dienst nicht auf die Anmeldung im Ticketsystem zugreifen. Deshalb ist
eine Domain nötig: öffentlich mit `--domain=… --acme-email=…` oder nur intern mit
`--domain=… --tls=internal`. Für die Subdomain muss ein DNS-Eintrag (A/AAAA) auf denselben Server zeigen. Mit einer reinen IP-Adresse lässt sich die Office-Oberfläche
nicht aktivieren; die PDF-Vorschau funktioniert weiterhin.

Bei der Erstinstallation diesen verifizierten Befehl verwenden und `--domain=… --acme-email=…`
hinter `--enable-office-viewer` ergänzen:

```bash
bash -c 'set -euo pipefail; if ! command -v curl >/dev/null; then apt-get update && apt-get install -y curl ca-certificates; fi; f=$(mktemp); trap "rm -f \"$f\"" EXIT; curl -fsSL https://raw.githubusercontent.com/ubodigat/Ticket-System-web/main/install.sh -o "$f"; printf "%s  %s\n" "5f28fb543ce01bf06468963356af7495830ebfbf36011e35d71a7e02758a5096" "$f" | sha256sum -c -; INSTALL_MANIFEST_SHA256=afb678d0700f49e4ddc7ab770ccc18cc4b4cf1e18535789fc40508355c3f4275 bash "$f" --enable-office-viewer'
```

Bei einem bereits aktualisierten Checkout auf dem Server:

```bash
cd /opt/ticket-system
bash install.sh --enable-office-viewer --domain=support.example.com --acme-email=it@example.com
```

Der Installer aktiviert das Compose-Profil `office-viewer`, erstellt ein dauerhaftes
JWT-Geheimnis, legt die Caddy-Site für die Office-Subdomain an (`ops/docker/caddy-sites/office.caddy`)
und startet den Dienst ohne öffentliche Zusatzports in einem eigenen Netz. Beim ersten Start
braucht ONLYOFFICE einige Minuten. Bis er bereit ist, bleibt die PDF-Vorschau verfügbar.
Mindestens etwa **7 GB RAM für den gesamten Stack** vorsehen, mit Virenscanner entsprechend
mehr. Dateien über 15 MiB bleiben auf den Download beschränkt. Die Dokumentendienste halten
entschlüsselte Arbeitskopien im Container; Zugriff auf Docker/Server bleibt deshalb privilegiert.

Technische Grundlage: [ONLYOFFICE Docker-Installation](https://helpcenter.onlyoffice.com/docs/installation/docs-community-install-docker.aspx)
und [JWT-Absicherung](https://api.onlyoffice.com/docs/docs-api/get-started/how-it-works/security/).

</details>

<details>
<summary>MFA, Gerätefreigabe und Wiederherstellung</summary>

Unter **Systemeinstellungen → Sicherheit → MFA-Methoden** stehen nach dem Passwort
TOTP, Passkey, TOTP oder Passkey sowie TOTP + Passkey zur Auswahl. Die Pflicht kann für
alle Konten, Admins inklusive Superadmins oder Benutzer gelten. Bei TOTP + Passkey beträgt
die zusätzliche Gerätefreigabe standardmäßig **14 Tage**; `0` verlangt den Passkey bei jeder
Anmeldung. Das Gerät wird über ein HttpOnly-Cookie und einen benutzergebundenen
Datenbanknachweis erkannt. Ein neues Gerät benötigt einen neuen Nachweis. Eine reine
Passkey-Regel verlangt den Passkey weiterhin bei jeder Anmeldung.

Passkeys benötigen einen **Domainnamen mit vertrauenswürdigem HTTPS**, nicht nur eine
LAN-IP. `PUBLIC_URL` wird vom Installer inklusive HTTPS-Port gesetzt und als
`WEBAUTHN_ORIGIN` an die App übergeben. Nach einer Domainänderung Installer erneut ausführen;
Passkeys sind an ihre bisherige Domain gebunden und müssen bei einer anderen Domain neu
registriert werden. Die Pflicht zu Passkeys kann nur über die passend konfigurierte
HTTPS-Domain aktiviert werden. Bestehende Sitzungen behalten ihre normale Laufzeit;
die neue Anmelderegel greift bei der nächsten Anmeldung.

Eigene Verfahren unter **Persönliche Einstellungen → Sicherheit → MFA / Passkeys verwalten**
einrichten. Zuerst TOTP aktivieren. Neue Passkeys sowie das Entfernen von Schlüsseln oder
Erzeugen neuer Wiederherstellungscodes verlangen das aktuelle Passwort und einen frischen
TOTP-Code. Handy-Passkeys, Computer und FIDO2-Sicherheitsschlüssel werden über den Browser
ausgewählt; SMS/Push sind ohne zusätzlichen Anbieter nicht enthalten. Für Passkeys wird
Benutzerverifikation verlangt (z. B. Geräte-PIN oder Biometrie).

Die zehn Wiederherstellungscodes werden **nur einmal angezeigt** und gehasht gespeichert.
Offline aufbewahren. Passwort + ein unbenutzter Code setzen bisherige MFA-Verfahren und
Sitzungen zurück; vor dem Login müssen die vorgeschriebenen Verfahren neu eingerichtet
werden. Neue Codes ersetzen alle alten. Ohne Code kann ein entsprechend berechtigter
Superadmin zurücksetzen. Als letzter Rettungsweg auf dem Server:

```bash
cd /opt/ticket-system
docker compose -f ops/docker/docker-compose.yml --env-file ops/docker/.env exec app node dist/cli/unlock.js admin --reset-mfa
```

Dieser explizite Serverbefehl widerruft die bisherigen Verfahren/Sitzungen des genannten
Kontos und wird protokolliert. Er ersetzt kein Passwort und deaktiviert keine globale MFA-Regel.
Protokollimplementierung: [SimpleWebAuthn](https://simplewebauthn.dev/docs/packages/server).

</details>

<details>
<summary>Persönliches Design, einklappbare Einstellungen und Ticket-Timer</summary>

Design, Akzentfarbe, Sprache und eigenes Hintergrundbild liegen für angemeldete Personen
verschlüsselt in MariaDB. Ein anderer Browser desselben Kontos übernimmt diese Werte.
Änderungen werden einzeln zusammengeführt, damit eine neue Akzentfarbe kein Bild überschreibt.
Vor der Anmeldung bleiben die Einstellungen browserbezogen. Vorhandene, nicht eindeutig
einem Konto zuordenbare Browserbilder werden nicht automatisch in ein fremdes Konto importiert;
das gewünschte Bild nach dem Update einmal im eigenen Konto auswählen.

Unterüberschriften der Systemeinstellungen lassen sich auf-/zuklappen. Ihr Zustand wird
sofort für das jeweilige Konto gespeichert und beim nächsten Öffnen vom Server geladen.

Admins starten die Zeiterfassung über das Play-Icon im Ticketkopf. Das Stop-Icon hält die
Zeit an und öffnet die Tätigkeitsdokumentation. Ohne eine nicht leere Beschreibung lässt
sich die Erfassung nicht abschließen. Optionale Lösungsschritte werden als interne
Lösungsnotiz gespeichert. Zeit und Notiz werden gemeinsam in einer Transaktion geschrieben;
angefangene Minuten zählen als volle Minuten. Pro Admin kann ein Timer aktiv oder noch
undokumentiert sein. Laufende und angehaltene Timer bleiben nach Neuladen erhalten.
Ein Browser/Tab selbst kann geschlossen werden; beim nächsten Besuch erscheint die noch
ausstehende Dokumentation erneut.


</details>

<details>
<summary>Passwortregeln und große Anhänge</summary>

**Passwortregeln:** Unter Systemeinstellungen → Sicherheit lassen sich Mindestlänge
(14–128 Zeichen) und Mindestanzahl an Klein-/Großbuchstaben, Ziffern und Sonderzeichen
festlegen. Sie gelten beim Anlegen und Ändern von Passwörtern; bestehende Passwörter
werden nicht rückwirkend ungültig. Für das erste Setup gelten mindestens 14 Zeichen.

**Anhänge:** Die maximale Dateigröße stellt der Superadmin unter Systemeinstellungen >
Allgemein ein (500 bis 2000 MB, Standard 1 GB). Sie gilt für Ticket-Anhänge, Chat-Nachrichten,
interne Kommunikation und die Wissensdatenbank. Erlaubt sind PDF, PNG, JPG, DOCX, XLSX, PPTX,
ODT, ODS, ODP, TXT, CSV und LOG; die Oberfläche lehnt andere Typen sofort mit Begründung ab.
Dateien über 15 MB werden blockweise übertragen und verschlüsselt in MariaDB gespeichert;
die Freigabe erfolgt erst nach vollständiger Prüfung. Das
Tageskontingent beträgt für normale Konten einmal, für Admins viermal die eingestellte
Dateigröße, für die gesamte Installation mindestens 20 GB. Dateien über 15 MB werden
heruntergeladen statt vorgerendert. Die abschließende Prüfung hält jede Datei einmal im
Arbeitsspeicher, höchstens zwei gleichzeitig: Bei 1 GB mindestens 6 GB RAM einplanen, bei
2000 MB mindestens 8 GB. Die In-App-Datenbanksicherung (Systeminfo) ist auf 512 MB begrenzt;
Installationen mit großen Anhängen zusätzlich auf Datenbankebene sichern (`mariadb-dump`).

Optionaler vollständiger 500-MiB-Test (isolierte Datenbank-Nachbildung, ca. 1–2 GB RAM):

```bash
RUN_LARGE_UPLOAD_TEST=1 npm run test --workspace=apps/server -- test/uploads.test.ts
```

Der reguläre Testlauf überspringt diesen großen Test. Der MariaDB-CI-Test prüft separat
das Schema-Upgrade und einen echten verschlüsselten 8-MiB-Datenblock.

</details>

**Browser-Benachrichtigungen:** In den persönlichen Einstellungen unter
Benachrichtigungen einschalten und die Browser-Abfrage erlauben. Die Freigabe gilt pro
Konto und Browser-Gerät. Neue In-App-Meldungen erscheinen dann auch als Desktop-Mitteilung;
ein Klick öffnet das zugehörige Ticket bzw. die Aufgabenliste. Voraussetzung sind ein
unterstützter Desktop-Browser und vertrauenswürdiges HTTPS (bei lokalen IPs Caddy-CA installieren).
Ein Tab des Ticket-Systems muss geöffnet bleiben, auch im Hintergrund. Die Prüfung erfolgt
alle 30 Sekunden, bei Verbindungsfehlern mit längeren Abständen. Bei geschlossener App gibt
es keinen Web-Push. Alte Meldungen werden beim Aktivieren nicht nachträglich eingeblendet.

SMTP, LDAP und Microsoft Graph benötigen eigene Zugangsdaten. Für Graph muss die
Anwendungsberechtigung im Tenant auf das vorgesehene Postfach begrenzt werden.
Tickettermine dürfen nur Admins erstellen, auch mit externen E-Mail-Adressen
(maximal 20 Teilnehmende und 20 Terminerstellungen pro Stunde). Im persönlich verbundenen
Outlook-Kalender gelten dieselben Empfänger-/Ratenlimits für das eigene Konto.

<details>
<summary>Outlook einrichten und E-Mail-Vorlagen</summary>

Unter Systemeinstellungen → Outlook Tenant-ID, Client-ID und das gültige Client-Secret
der eigenen Microsoft-Entra-App speichern. Auch der zentrale Speichern-Button übernimmt
das neu eingegebene Secret. Für persönliche Kalender muss die Redirect-URI
`https://DEIN-HOST/api/v2/outlook/callback` einschließlich eines abweichenden Ports exakt
registriert sein; delegierte Berechtigungen: `Calendars.ReadWrite`, `offline_access`, `User.Read`.
Für Tickettermine zusätzlich App-only-Kalenderberechtigungen und ein begrenztes Supportpostfach
einrichten. Ohne diese externen Zugangsdaten ist keine echte Microsoft-Verbindung möglich.

E-Mail-Vorlagen unterstützen `{{subject}}`, `{{message}}`, `{{recipient}}`,
`{{recipientName}}`, `{{username}}`, `{{company}}`, `{{portalName}}`, `{{portalUrl}}`,
`{{supportEmail}}`, `{{date}}`, `{{time}}` und `{{year}}`. Die Schaltflächen über der
Vorlage fügen Variablen an der Cursorposition ein. Name und Benutzername stehen bei
Kontobenachrichtigungen zur Verfügung; sonst dient die Empfängeradresse als Name.
Datum und Uhrzeit verwenden die ausgewählte Unternehmenszeitzone.
Die Signatur wird anschließend ergänzt. Externe Einladungen benötigen kein Portal-Konto.
Die optionalen ClamAV-Einstellungen für große Dateien liegen in
`ops/docker/clamav/clamd.conf` ([offizielle Konfigurationsdokumentation](https://docs.clamav.net/manual/Installing/Docker.html)).

</details>

<details>
<summary>Verwaltung, Wartefristen und geplante Abwesenheiten</summary>

Bei „Warten auf Benutzer“ beginnen beide Fristen mit dem Beginn der Wartephase.
Eine optionale Erinnerung erfolgt einmal nach der ersten Frist. Für die zweite Frist
ist wählbar, ob automatisch geschlossen und benachrichtigt wird oder das Ticket offen
bleibt. Standard bleibt das bisherige Verhalten: Erinnerung nach 2, Schließen nach 7 Tagen.
Eine Antwort beendet die Wartephase.

Textbausteine lassen sich bearbeiten und durchsuchen. Neuanlage steht bei Textbausteinen,
Wissensartikeln und wiederkehrenden Tickets vor der jeweiligen Liste. „Wissensdatenbank
ansehen“ öffnet eine eigene Leseansicht mit Suche und Filtern. Teilaufgaben in der Todo-Liste
öffnen ihr Ticket durch Anklicken des Titels oder über die Tastatur.

Admins können in den persönlichen Einstellungen mehrere Abwesenheitszeiträume im Voraus
anlegen und einzeln entfernen. Überschneidungen werden abgelehnt. Geplante Zeiträume
übertragen keine Tickets vor ihrem Beginn. Die Wartung aktiviert Vertretungen und beendet
abgelaufene Zeiträume beim nächsten Lauf (standardmäßig alle 5 Minuten und beim Serverstart).
Ist die hinterlegte Vertretung dann gesperrt, archiviert oder abgelaufen, gehen die offenen
Tickets ohne persönliche Zuweisung zurück an das Team. Bereits übertragene Tickets können
über die vorhandene Rückkehrfunktion zurückgenommen werden.

</details>

## Aktualisieren

Vorher ein Backup erstellen. In einem bewusst geprüften lokalen Repository:

```bash
cd /opt/ticket-system
bash ops/docker/backup.sh
bash ops/verify-and-pull.sh
bash install.sh
```

`verify-and-pull.sh` holt neue Commits und bricht ab, falls weder der neue Stand noch ein darauf
zeigender Release-Tag mit einem bekannten Schlüssel signiert ist (Security-Audit R-14) -- bis ein öffentlicher
Signaturschlüssel importiert ist (`gpg --import ...`), muss die Änderung dann bewusst manuell
geprüft werden, statt ungeprüft übernommen zu werden.

Der Installer übernimmt bestehende Daten und Schlüssel, sichert die Datenbank, prüft das
Laufzeit-Datenbankkonto und bringt die Datenbank auf das aktuelle Schema. Es gibt keine
Migrationsdateien: `apps/server/src/db/schema.ts` beschreibt das vollständige Schema, der Abgleich
legt nur Fehlendes an und erweitert Spalten verlustfrei – **vorhandene Daten werden nie gelöscht**.
Würde eine Anpassung Daten kosten, bricht er ab, bevor etwas geändert wird. Der dauerhaft laufende
App-Container besitzt absichtlich keine DDL-Zugangsdaten. Details: [docs/OPERATIONS.md](docs/OPERATIONS.md).

**Online-Updates:** Standardmäßig deaktiviert. Der optionale Updater läuft als systemd-Dienst
direkt auf dem Server; kein Container erhält Zugriff auf den Docker-Socket. Er übernimmt
ausschließlich Stände, deren Commit oder Release-Tag mit einem vom Betreiber hinterlegten
Schlüssel signiert ist. Ohne Schlüssel bleiben Updates gesperrt. Details unten.

<details>
<summary>Betrieb, Fehlersuche, optionale Dienste und Entwicklung</summary>

## Docker Compose

### Befristete Benutzerkonten

In der Benutzerverwaltung beim Anlegen oder Bearbeiten das optionale Feld **Gültig bis
einschließlich** setzen. Das Konto bleibt bis zum Ende dieses Tages nutzbar (Europe/Berlin),
danach werden Anmeldung und bestehende Sitzungen abgewiesen. Ein leeres Datum bedeutet
unbegrenzte Gültigkeit. Das Datum kann mit Benutzerverwaltungsrechten geändert oder entfernt
werden; normale Benutzer können es nicht selbst verlängern. Der letzte dauerhaft verfügbare
Superadmin darf nicht befristet werden. Bestehende Konten bleiben ohne Datum gültig.

### Container verwalten

Alle Befehle im Installationsverzeichnis ausführen:

```bash
docker compose -f ops/docker/docker-compose.yml --env-file ops/docker/.env ps
docker compose -f ops/docker/docker-compose.yml --env-file ops/docker/.env logs --tail=100 app mariadb caddy
docker compose -f ops/docker/docker-compose.yml --env-file ops/docker/.env restart app
```

Der Stack enthält App, MariaDB, Caddy und Gotenberg. Datenbank und Office-Dienst haben
keine veröffentlichten Host-Ports. Images und Node-Basisimages sind per Digest festgelegt;
Sicherheitsaktualisierungen der Digests müssen bewusst geprüft und eingepflegt werden.

Wenn das Proxy-Netz kollidiert, `EDGE_SUBNET` in `ops/docker/.env` auf ein freies privates
Subnetz setzen. Compose und Proxy-Vertrauen verwenden denselben Wert.

### Bestehende Installation startet nicht / Datenbankanmeldung scheitert

`bash install.sh` erhält Passwörter einschließlich aller `=`-Zeichen. Es richtet das
eingeschränkte Laufzeitkonto mit Root-Rechten ein und prüft dessen Anmeldung über TLS,
bevor die App neu gestartet wird. DDL-Zugangsdaten gelangen nicht in die laufende App.

Bei älteren Installationen wird das ursprünglich von MariaDB generierte Root-Passwort
aus den vorhandenen Containerlogs übernommen. Sind diese nicht mehr vorhanden, muss
das tatsächliche bestehende Root-Passwort einmalig als `DB_ROOT_PASSWORD` in
`ops/docker/.env` eingetragen werden. Der Installer kann ein verlorenes Passwort nicht
rekonstruieren und bricht dann ab, ohne Daten oder Volumes zu löschen.

### Online-Updater bewusst aktivieren

Der Updater ist ein systemd-Dienst auf dem Host (`ops/host-updater`). Die App legt lediglich
eng begrenzte Anfragen (Status, Update auf den angezeigten Commit, erneut ausrollen, Rollback) in
`/var/lib/ticket-system-update/requests` ab; der Dienst prüft vor jedem Update die Signatur des
Ziel-Commits bzw. eines darauf zeigenden Release-Tags (`v…` oder `release-…`). Kein Container
hat Zugriff auf den Docker-Socket.

Ein Befehl richtet alles ein; danach läuft jedes Update über die Oberfläche
(System › Info & Updates):

```bash
cd /opt/ticket-system
sudo bash ops/online-updates.sh enable
```

Das Skript nimmt den Signaturschlüssel aus `ops/release-signing-key.asc` (oder
`--key=/pfad/schluessel.asc`), verlangt genau einen Schlüssel, zeigt dessen Fingerabdruck und fragt
nach einer Bestätigung. Ohne Terminal (Automatisierung) den unabhängig veröffentlichten
Fingerabdruck mitgeben: `sudo bash ops/online-updates.sh enable --fingerprint=<40 Hex-Zeichen>`.
Der Schlüssel landet in `/etc/ticket-system-updater/keys` (nur für root lesbar), der Host-Dienst
wird als systemd-Unit eingerichtet. Solange Online-Updates aktiv sind, zeigt die Oberfläche einen
Warnhinweis. `sudo bash ops/online-updates.sh status` zeigt den Zustand.

Unsignierte Stände und unbekannte Signaturen werden abgelehnt. Rollbacks mit Schemaänderungen sind
gesperrt und erfordern eine Wiederherstellung mit passendem Datenbank-Backup. Commits, die direkt
auf GitHub entstehen (Copilot Autofix, Merge-Button), sind mit GitHubs eigenem Schlüssel signiert
und werden abgelehnt, solange kein signierter Release-Tag darauf zeigt.

**Releases signieren (Maintainer):** entweder jeden Commit signieren
(`git config commit.gpgsign true`) oder Releases als signierten Tag veröffentlichen
(`git tag -s v1.2.3 -m "Release 1.2.3" && git push origin v1.2.3`). Den Fingerprint des
Signaturschlüssels an einer zweiten, unabhängigen Stelle veröffentlichen.

### Online-Updater wieder deaktivieren

Entfernt den systemd-Dienst, seine Konfiguration und die hinterlegten Schlüssel und setzt
`UPDATE_ALLOW_MAIN_DEPLOY=false`. Daten und Einstellungen bleiben erhalten:

```bash
cd /opt/ticket-system
sudo bash ops/online-updates.sh disable
```

Ein Lauf von `install.sh` behält den jeweiligen Zustand bei.

### Weitere Optionen

- `--enable-updates` / `--disable-updates`: wie `ops/online-updates.sh`, aber als Teil eines vollständigen Installer-Laufs (Schlüssel vorher hinterlegen).
- `--enable-office-viewer` und optional `--office-domain=office.example.com`: Office-Oberfläche unter eigener Subdomain, siehe oben.
- `--enable-antivirus`: ClamAV aktivieren; ohne funktionierenden Scanner schlagen Uploads bei aktivierter Prüfung fehl.
- `--dev`: lokale Testkonfiguration, nicht für öffentliche Produktionsinstallationen.
- `--domain=... --acme-email=...`: öffentlich vertrauenswürdiges HTTPS über ACME.
- `--no-assume-yes`: Paketinstallationen nicht automatisch bestätigen.

### Backups und Mailzustellung

```bash
bash ops/docker/backup.sh
bash ops/docker/restore.sh
```

Backup-Anweisungen und erforderliche Parameter in den Skripten beachten. KEK,
Installations-ID, Datenbank und Konfiguration gehören zusammen; ein Datenbankdump ohne
passenden KEK ist nicht wiederherstellbar.

Mails werden verschlüsselt in `jobs` gespeichert und getrennt vom HTTP-Request versendet.
Fehler werden mit Wartezeiten bis zu fünfmal versucht; erschöpfte Jobs haben Status `dead`.
Abgeschlossene Nutzdaten werden sofort entfernt, tote Jobs nach sieben Tagen gelöscht.
Bei einem Absturz direkt nach der SMTP-Annahme kann eine Mail doppelt zugestellt werden
(At-least-once-Zustellung). Serverlogs enthalten Job-ID und Versuchszahl, keinen Mailinhalt.

## Entwicklung und Verifikation

Node.js 24+, für Integrationstests eine separate MariaDB-Testdatenbank:

```bash
npm ci
npm run typecheck --workspace=apps/server
npm run test --workspace=apps/server
npm run build --workspace=apps/server
npm audit --audit-level=high
bash ops/tests/installer-security.sh
```

CI prüft zusätzlich den Upgrade-Pfad von Schema 0037 mit Bestandsdaten gegen MariaDB.
Ein lokaler grüner Unit-Testlauf ersetzt keinen erfolgreichen Compose-/Upgrade-Test.

Nach Quellcodeänderungen **vor Veröffentlichung**:

```bash
node ops/create-install-manifest.mjs
node ops/create-install-manifest.mjs --check
```

Der erste Befehl aktualisiert Manifest und Installationsbefehle im README. Alle Änderungen
gemeinsam veröffentlichen. CI weist ein veraltetes Manifest zurück. Das README ist als
Hash-Vertrauensanker selbst nicht Teil des Manifests.

Architektur, Grenzen und Sicherheitsentscheidungen: [docs](docs),
[Sicherheitsmodell](docs/THREAT_MODEL.md), [Kryptografie](docs/CRYPTOGRAPHY.md), [Betrieb](docs/OPERATIONS.md), [Schwachstelle melden](SECURITY.md).

</details>

## Lizenz

CPAL-1.0. Originalprojekt [Ticket-System-web](https://github.com/ubodigat/Ticket-System-web)
von U:Bodigat. Siehe [LICENSE](LICENSE), [NOTICE.md](NOTICE.md) und [CONTRIBUTORS.md](CONTRIBUTORS.md).
