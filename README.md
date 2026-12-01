# Ticket-System / Support Portal

Selbst gehostetes Ticketsystem mit Benutzerportal, Admin-Board, Aufgaben, Genehmigungen,
Benachrichtigungen und Dokumentenvorschau. Daten werden serverseitig in MariaDB gespeichert.

## Installation mit einem Befehl

Ausgangspunkt ist ein **frischer Debian-/Ubuntu-Server** (ohne vorhandenes Ticketsystem, Docker
oder Datenbank). Auf diesem Server **als root** ausführen; Docker und alle benötigten Pakete
installiert der Befehl selbst. Empfohlen: mindestens 3 GB RAM, für den optionalen Virenscan
zusätzlich 1–2 GB, für die optionale Office-Ansicht zusätzlich 4 GB.

```bash
bash -c 'set -euo pipefail; if ! command -v curl >/dev/null; then apt-get update && apt-get install -y curl ca-certificates; fi; f=$(mktemp); trap "rm -f \"$f\"" EXIT; curl -fsSL https://raw.githubusercontent.com/ubodigat/Ticket-System-web/main/install.sh -o "$f"; printf "%s  %s\n" "133c2b55df7c8bef72519a2f028929fd42b2b302bfc0185e9ed9a909f789cd6b" "$f" | sha256sum -c -; INSTALL_MANIFEST_SHA256=9b6f69ca9b426de32ce00398dbf84bd14872ba85865bc8e1334f8c24cf1824d8 bash "$f"'
```

Der Befehl prüft das Installationsskript **vor der Ausführung** und danach alle Dateien des
Installationsstands gegen ein festgelegtes SHA-256-Manifest; bei Abweichungen bricht er ab. Immer
den vollständigen Befehl aus diesem README verwenden, nicht durch ein ungeprüftes `curl | bash`
ersetzen. Für den Produktivbetrieb gibt es zusätzlich signierte Releases:
[docs/OPERATIONS.md](docs/OPERATIONS.md#signiertes-release-installieren).

Am Ende zeigt der Installer die Adresse (`https://<IP-des-Servers>`), das **Setup-Token** und den
Fingerabdruck des CA-Zertifikats. Installationsverzeichnis: `/opt/ticket-system`.

## Einrichtung im Browser

Alles Weitere passiert im Setup-Assistenten – ohne weitere Befehle auf dem Server:

1. **Adresse öffnen.** Beim ersten Aufruf zeigt der Browser eine Zertifikatswarnung, weil das
   Zertifikat von der internen Zertifizierungsstelle (CA) des Ticketsystems stammt. Den
   Fingerabdruck mit der Ausgabe des Installers vergleichen und fortfahren – oder gleich das
   CA-Zertifikat unter `https://<IP-des-Servers>/ticket-system-ca.crt` laden und auf dem Arbeitsplatz
   als vertrauenswürdige Stammzertifizierungsstelle einrichten.
2. **Konto:** Setup-Token, Unternehmen und das erste Superadmin-Konto.
3. **Erreichbarkeit:** Wie Arbeitsplätze das Ticketsystem erreichen, dazu Ports sowie optional die
   Office-Ansicht und der Virenscan.
4. **Abschluss:** Der Server stellt selbst um. Danach die neue Adresse öffnen und dort bestätigen –
   ohne Bestätigung stellt er nach 10 Minuten automatisch zurück, man sperrt sich also nicht aus.

| Erreichbarkeit | Was nötig ist | Zertifikat |
|---|---|---|
| Lokal über die IP-Adresse | nichts | interne CA (herunterladbar) |
| Lokal mit eigenem DNS-Namen | A-Eintrag im eigenen DNS-Server | interne CA (herunterladbar) |
| Lokal mit eigenem DNS-Namen und eigenem Zertifikat | A-Eintrag, Zertifikat und Schlüssel (PEM) aus der Firmen-PKI | eigenes, im Setup hochgeladen |
| Lokal mit Namen im Ticketsystem (`name.local`) | nichts – der Server meldet den Namen per mDNS selbst an | interne CA (herunterladbar) |
| Öffentlich über die Firmen-Firewall | Portweiterleitung (NAT), Reverse Proxy/WAF oder Zero-Trust-Tunnel | Let’s Encrypt bzw. vom Proxy/Tunnel |
| Öffentlich im Internet mit eigener Domain | öffentlicher DNS-Eintrag, Port 443 offen | Let’s Encrypt |

Es gibt **nur HTTPS**: Port 80 bleibt geschlossen, auch eine Weiterleitung von `http://` gibt es
nicht – die Adresse immer mit `https://` aufrufen. Der HTTPS-Port ist im Setup frei wählbar
(Standard 443; mit Let’s Encrypt nur 443, geprüft wird ohne Port 80). Alles lässt sich später unter
**Systemeinstellungen › Domain & HTTPS** ändern, wieder mit Bestätigung über die neue Adresse.

Gut zu wissen:

- **Ohne Internet** funktionieren alle lokalen Varianten. Let’s Encrypt sowie das Einschalten von
  Office und Virenscan brauchen Internet (einmaliger Download).
- **`name.local`** funktioniert unter Windows 10/11, macOS, iOS/iPadOS und Linux (Avahi), aber nur
  im selben Netzsegment, nicht über VPN oder Router hinweg.
- **HTTPS ist immer aktiv**, weil die Anmeldung nur über sichere Verbindungen läuft. Ohne gekauftes
  Zertifikat stellt das Ticketsystem eines über seine interne CA aus.
- **Passkeys** brauchen einen Namen statt einer IP-Adresse und ein vertrauenswürdiges Zertifikat.
- Details zu Reverse Proxy, Tunnel, Zertifikaten und Diagnose:
  [docs/OPERATIONS.md](docs/OPERATIONS.md#https-und-domainwechsel).

## Was enthalten ist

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
<summary>Office-Ansicht (nur lesen)</summary>

Die Office-Ansicht nutzt einen zusätzlichen ONLYOFFICE-Dienst: Tabellen mit Arbeitsblättern,
Word-Dokumente und Präsentationen werden in dessen Office-Oberfläche geöffnet. Die Ansicht
ist schreibgeschützt; Änderungen am Original sind gesperrt. Fehlende Schriftarten oder
besondere Office-Funktionen können weiterhin zu Abweichungen von Microsoft Office führen.
Neue Office-Uploads sind für DOCX, XLSX, PPTX und ODT/ODS/ODP freigegeben; die zusätzlichen
Formate müssen zur erkannten Dateistruktur passen. Makroformate bleiben gesperrt.

Eingeschaltet wird sie im Setup oder unter **Systemeinstellungen › Domain & HTTPS**. Aus
Sicherheitsgründen läuft sie unter einer **eigenen Herkunft**, damit eine Schwachstelle im
Office-Dienst nicht an die Anmeldung im Ticketsystem kommt:

- **Eigener Port** derselben Adresse (Standard, z. B. `https://helpdesk.local:8443`): funktioniert
  mit IP-Adresse, eigenem DNS-Namen und `name.local`, ohne zweiten DNS-Eintrag und mit demselben
  Zertifikat. Den Port gegebenenfalls in der Firewall freigeben.
- **Eigene Subdomain** (z. B. `office.example.com`): für öffentliche Varianten möglich, hinter
  Reverse Proxy oder Tunnel Pflicht. Dafür braucht es einen DNS-Eintrag bzw. eine Proxy- oder
  Tunnel-Route.

Mit interner CA muss das CA-Zertifikat auf dem Arbeitsplatz eingerichtet sein, sonst kann der
Browser die eingebettete Office-Ansicht nicht laden (die Seite zeigt dann einen Hinweis mit Link).
Beim ersten Start braucht ONLYOFFICE einige Minuten; bis dahin bleibt die PDF-Vorschau verfügbar.
Mindestens etwa **7 GB RAM für den gesamten Stack** vorsehen, mit Virenscanner entsprechend mehr.
Dateien über 15 MiB bleiben auf den Download beschränkt. Die Dokumentendienste halten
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

Die In-App-Sicherung ist mit einer Passphrase verschlüsselt (AES-256-GCM, Schlüssel per scrypt) und
lässt sich in **jede** Installation einspielen – auch in eine neuere Version (mit Warnhinweis und
Bestätigung). Details: [docs/OPERATIONS.md](docs/OPERATIONS.md#sicherung-in-der-oberfläche).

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

Am einfachsten über die Oberfläche (siehe **Online-Updates** unten). Manuell, auf dem Server als root:

```bash
cd /opt/ticket-system
bash ops/docker/backup.sh
bash ops/verify-and-pull.sh
bash install.sh
```

`verify-and-pull.sh` holt den neuen Stand, zeigt die Änderungen, prüft alle Dateien per SHA-256
gegen `install-manifest.sha256` und übernimmt erst nach Bestätigung des angezeigten Commits
(Fast-Forward). Ist für Online-Updates ein GPG-Schlüssel hinterlegt, muss der Stand zusätzlich damit
signiert sein (Security-Audit R-14).

Der Installer übernimmt bestehende Daten und Schlüssel, sichert die Datenbank, prüft das
Laufzeit-Datenbankkonto und bringt die Datenbank auf das aktuelle Schema. Es gibt keine
Migrationsdateien: `apps/server/src/db/schema.ts` beschreibt das vollständige Schema, der Abgleich
legt nur Fehlendes an und erweitert Spalten verlustfrei – **vorhandene Daten werden nie gelöscht**.
Würde eine Anpassung Daten kosten, bricht er ab, bevor etwas geändert wird. Der dauerhaft laufende
App-Container besitzt absichtlich keine DDL-Zugangsdaten. Details: [docs/OPERATIONS.md](docs/OPERATIONS.md).

**Online-Updates:** Standardmäßig gesperrt. Jedes Update wird einzeln auf dem Server freigegeben
und dann in der Oberfläche eingespielt; danach sperrt sich der Updater automatisch wieder. Er läuft
als systemd-Dienst direkt auf dem Server, kein Container erhält Zugriff auf den Docker-Socket.
Details unten.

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

### Online-Updates: Freigabe je Update

Updates sind standardmäßig gesperrt. Ein Update läuft in drei Schritten:

1. **Freigeben** – per SSH als root auf dem Server (`/opt/ticket-system` ist das
   Standard-Installationsverzeichnis; als normaler Benutzer `sudo` voranstellen):

   ```bash
   bash /opt/ticket-system/ops/online-updates.sh enable
   ```

   Beim ersten Mal richtet der Befehl den Update-Dienst ein. Er holt den neuen Stand, zeigt Version,
   Änderungen und das Ergebnis der Prüfsummenkontrolle und fragt nach einer Bestätigung. Freigegeben
   ist danach genau dieser Commit – für ein Update und höchstens 24 Stunden.
2. **Einspielen** – in der Oberfläche unter Systemeinstellungen › Info & Updates auf
   **Jetzt aktualisieren** klicken und mit Passwort (und 2FA-Code) bestätigen.
3. **Automatisch gesperrt** – der Updater verbraucht die Freigabe beim Start. Danach ist er wieder
   gesperrt, auch wenn das Update scheitert.

Die Oberfläche zeigt neue Versionen mit „Was ist neu?“ und den Freigabe-Befehl bereits mit dem
tatsächlichen Installationsverzeichnis.

Schutzmaßnahmen:

- Der Updater ist ein systemd-Dienst auf dem Host (`ops/host-updater`). Die App legt nur eng
  begrenzte Anfragen in `/var/lib/ticket-system-update/requests` ab. Kein Container hat Zugriff auf
  den Docker-Socket. Ohne Freigabe kann der Dienst nur den Stand melden.
- Eingespielt wird nur der freigegebene Commit, nur von `origin/main` und nur als Fortsetzung des
  installierten Stands (Fast-Forward).
- Vor jedem Lauf prüft der Server alle Dateien des Ziel-Commits per SHA-256 gegen
  `install-manifest.sha256`, einschließlich der Dateiliste. Eine geänderte oder zusätzliche Datei
  bricht ab.
- Vorher entsteht eine verschlüsselte Datensicherung. Schlägt ein Schritt fehl, wird automatisch die
  bisherige Version wiederhergestellt.
- Nur Superadmins können Updates starten, mit erneuter Bestätigung von Passwort und 2FA-Code. Jede
  Aktion wird protokolliert.
- Optional: `enable --key=/pfad/schluessel.asc` hinterlegt den GPG-Schlüssel des Herausgebers. Der
  Befehl zeigt den Fingerabdruck zum Vergleich. Danach muss jede Version zusätzlich mit diesem
  Schlüssel signiert sein (Commit oder Release-Tag `v…`/`release-…`). Bei einer Installation über
  einen signierten Release-Tag ist dieser Schlüssel automatisch hinterlegt.

Weitere Befehle (als root):

```bash
bash /opt/ticket-system/ops/online-updates.sh status                   # Dienst, Freigabe, Signaturprüfung
bash /opt/ticket-system/ops/online-updates.sh enable --commit=<HASH>   # ohne Rückfrage (Automatisierung)
bash /opt/ticket-system/ops/online-updates.sh disable                  # Freigabe zurückziehen, Dienst entfernen
```

`disable` entfernt Dienst, Konfiguration und hinterlegte Schlüssel. Daten und Einstellungen bleiben
erhalten. Ein Lauf von `install.sh` behält den Zustand bei (`ONLINE_UPDATES` in `ops/docker/.env`).
Rollbacks mit Schemaänderungen sind gesperrt und erfordern eine Wiederherstellung mit passendem
Datenbank-Backup.

### Installer-Optionen

Für den normalen Betrieb nicht nötig – alles Übrige wird im Setup bzw. in den Systemeinstellungen
eingestellt. Für Automatisierung und Sonderfälle: [docs/OPERATIONS.md](docs/OPERATIONS.md#installer-optionen-automatisierung).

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
