# Ticket-System / Support Portal

Selbst gehostetes Ticketsystem mit Benutzerportal, Admin-Board, Aufgaben, Genehmigungen,
Benachrichtigungen und Dokumentenvorschau. Daten werden serverseitig in MariaDB gespeichert.

## Installation mit einem Befehl

Ausgangspunkt ist ein **frischer Debian-/Ubuntu-Server** (ohne vorhandenes Ticketsystem, Docker
oder Datenbank). Auf diesem Server **als root** ausführen; Docker und alle benötigten Pakete
installiert der Befehl selbst. Empfohlen: mindestens 4 GB RAM, mit Virenscanner 6 GB.

```bash
bash -c 'set -euo pipefail; if ! command -v curl >/dev/null; then apt-get update && apt-get install -y curl ca-certificates; fi; f=$(mktemp); trap "rm -f \"$f\"" EXIT; curl -fsSL https://raw.githubusercontent.com/ubodigat/Ticket-System-web/main/install/install.sh -o "$f"; printf "%s  %s\n" "f11f2ec1cfb37efef44a40fe060a6d215fe435bf5de4dd88f8086d844d86279a" "$f" | sha256sum -c -; INSTALL_MANIFEST_SHA256=29e66d630c3b6a0c46421bac6dfa171a8f565a914ddecb72f05e2de3f73e1152 bash "$f"'
```

Der Befehl prüft das Installationsskript **vor der Ausführung** und danach alle Dateien des
Installationsstands gegen ein festgelegtes SHA-256-Manifest; bei Abweichungen bricht er ab. Immer
den vollständigen Befehl aus diesem README verwenden, nicht durch ein ungeprüftes `curl | bash`
ersetzen.

Am Ende zeigt der Installer die Adresse (`https://<IP-des-Servers>/setup`), das **Setup-Token**, den
Fingerabdruck des Stammzertifikats und das **Wiederherstellungs-Kit** mit Passphrase. Das Kit sofort
herunterladen und getrennt von der Passphrase aufbewahren: Ohne beides lassen sich die automatischen
Datensicherungen nicht einspielen. Installationsverzeichnis: `/opt/ticket-system`.

Auf dem Server laufen danach genau **zwei Container**:

| Container | Inhalt |
|---|---|
| `app` | Ticketsystem mit HTTPS, Office-Vorschau und zuschaltbarem Virenscanner |
| `mariadb` | Datenbank ohne Netzverbindung, nur für `app` erreichbar |

## Einrichtung im Browser

1. **Adresse öffnen.** Beim ersten Aufruf zeigt der Browser eine Zertifikatswarnung, weil das
   Zertifikat selbst signiert ist. Den Fingerabdruck mit der Ausgabe des Installers vergleichen und
   fortfahren.
2. **Setup ausfüllen:** Setup-Token, Unternehmen, das erste Superadmin-Konto, Zwei-Faktor-Pflicht (alle, nur Admins oder
   keine; empfohlen: alle), Virenscanner (empfohlen) und Updates. Danach anmelden.
3. **Adresse und Zertifikat festlegen** unter **Systemeinstellungen › Adresse & HTTPS**. Im internen
   Netz ohne eigenen Namen kann alles bleiben, wie es ist.

| Ich möchte … | Adresse | Zertifikat | Was sonst nötig ist |
|---|---|---|---|
| nur im internen Netz arbeiten | leer (IP) oder eigener Name | Selbst signiert | bei einem Namen: A-Eintrag im eigenen DNS |
| nur intern arbeiten, aber ohne Zertifikatswarnung auf allen Geräten | öffentliche Domain, intern auf den Server zeigend | Let’s Encrypt, nur intern erreichbar | Domain bei Cloudflare und ein API-Token; sonst certbot (Anleitung in der Oberfläche) |
| ein Zertifikat der eigenen Firmen-PKI verwenden | eigener Name | Eigenes Zertifikat hochladen | Zertifikat und Schlüssel als PEM |
| aus dem Internet erreichbar sein | öffentliche Domain | Let’s Encrypt | öffentlicher DNS-Eintrag, Port 443 erreichbar |
| einen Reverse Proxy oder Tunnel davorsetzen | öffentliche Domain | Selbst signiert | IP-Adresse des Proxys eintragen |

Die Änderung gilt sofort und ohne Neustart. Über die IP-Adresse des Servers bleibt das Ticketsystem
dabei immer erreichbar; ein Tippfehler sperrt also niemanden aus.

Gut zu wissen:

- **Nur HTTPS:** Port 80 bleibt geschlossen, eine Weiterleitung von `http://` gibt es nicht. Die
  Adresse immer mit `https://` weitergeben.
- **Zertifikatswarnung abstellen:** Beim selbst signierten Zertifikat das Stammzertifikat unter
  `https://<Adresse>/ticket-system-ca.crt` laden und auf den Arbeitsplätzen als vertrauenswürdige
  Stammzertifizierungsstelle einrichten (im Unternehmen am besten per Gruppenrichtlinie). Es gilt nur für
  die Adressen dieses Ticketsystems, nicht für andere Webseiten. Nach einem Wechsel der Adresse das neue
  verteilen.
- **Ohne Internet** funktioniert alles außer Let’s Encrypt und den Signaturen des Virenscanners.
- **Passkeys** brauchen einen Namen statt einer IP-Adresse und ein vertrauenswürdiges Zertifikat.
- Reverse Proxy, Tunnel und Fehlersuche: [Betrieb](app/docs/OPERATIONS.md#adresse-und-https).

## Was enthalten ist

- Benutzerkontoanfragen, optionale Kontogültigkeit, Rollen und serverseitige Berechtigungsprüfung.
- Ticket-Board und Listenansicht, Prioritäten, Archiv und Störungen, auch bei vielen tausend Tickets
  seitenweise geladen.
- Lösungsfristen nach Geschäftszeiten, Pausen und Feiertagen in Ortszeit, mit eigenen Zeitzonen je Standort.
- Standorte: Personen gehören einem oder mehreren Standorten an; bei mehreren wird der Standort beim Ticket abgefragt.
- Geräteverwaltung (zuschaltbares Modul) mit eigener Inventarseite: Kategorien mit frei definierbaren Feldern,
  Lebenszyklus mit erlaubten Statusübergängen, Standorte als Baum, Etiketten-Designer in Millimetern mit QR-Code und
  Barcode (PDF über den Druckdialog, Bögen in A4 bis A3 und Letter, ZPL, EPL2 und TSPL, direkt an Netzwerk-Etikettendrucker),
  Scannen per Kamera oder Handscanner in jedem aktuellen Browser, Inventuren, Wartung und
  Prüfungen, Verträge und Lizenzen, Berichte, Import und Export (CSV, Excel, PDF), lückenloser Verlauf und
  „Defekt melden“ als Ticket. Geräte gehören einer Person oder einem Büro; im Ticket zeigt das Personenmenü die Geräte
  der Person. Ein digitaler Gebäudeplan zeigt Etagen und Räume mit allen Geräten, Möbeln und Ausstattung und ordnet sie
  per Ziehen zu; Grundrisse auch als PDF, SVG oder DXF, eigene Symbole je Gerät.
- Monitoring-Seite mit offenen Tickets nach Status, Bearbeitungszeiten und Fristen, auf Wunsch per Freigabelink ohne
  Anmeldung auf einem Bildschirm. Webhooks für Discord, Slack, Mattermost, Microsoft Teams oder eigene Systeme.
- Weitere zuschaltbare Module: Zufriedenheitsumfrage nach dem Abschluss, Ankündigungen als Banner für Wartung und
  Störungen sowie PassLink: Passwörter und vertrauliche Texte im Browser verschlüsselt per Link
  weitergeben, auch an Personen ohne Konto, mit Ablaufzeit und optionalem Zusatzpasswort.
- Auswertungen nach Zeitraum, Status, Kategorie und Priorität; Zahlen je Person nur nach Freigabe.
- Löschregeln je Kategorie (behalten, anonymisieren, löschen) mit Vorschau, Bedenkzeit und Löschsperre.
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
- Vorschau für PDF- und Office-Dateien direkt im Browser, ohne zusätzlichen Dienst.
- Zuschaltbarer Virenscanner (ClamAV) für alle hochgeladenen Dateien.
- SMTP mit verschlüsselter, dauerhafter Versandqueue; LDAP und LDAPS nach Einrichtung.
- Argon2id, widerrufbare Sitzungen, MFA mit TOTP/Passkeys, CSRF-Schutz und Feldverschlüsselung.
- Benutzerbezogenes Design über mehrere Geräte und Ticket-Timer mit verpflichtender Tätigkeitsdokumentation.
- Deutsch und Englisch: Oberfläche, Einrichtung, Benachrichtigungen und E-Mails, je Person wählbar.

Die Liste beschreibt den Funktionsumfang des Codes, keine Zusicherung eines vollständigen
Funktionstests jeder Installation oder von Fehlerfreiheit. Externe Dienste benötigen passende
Konfiguration und eigene Tests. [Prüfstand und Grenzen](app/docs/VERIFICATION.md).

**Personenbezogene Daten:** Verschlüsselungsumfang, Aufbewahrung, Datenexport und notwendige
Betreiberentscheidungen stehen in [Datenschutz](app/docs/DATENSCHUTZ.md). Der Installer allein stellt
keine allgemeine DSGVO-Konformität her.

<details>
<summary>Office-Vorschau und Virenscanner</summary>

**Office-Vorschau:** DOCX, XLSX, PPTX und ODT/ODS/ODP werden auf dem Server mit LibreOffice in ein PDF
umgewandelt und im Browser angezeigt. Das ist eine reine Ansicht; Schriftarten oder besondere
Office-Funktionen können von Microsoft Office abweichen. Makroformate bleiben gesperrt, Dateien über
15 MB werden heruntergeladen statt angezeigt. Die Vorschau ist immer dabei und muss nicht eingerichtet
werden. Sie läuft abgeschottet unter einem eigenen Benutzer: ohne Netzwerk, ohne Zugriff auf Datenbank,
Schlüssel und Anmeldung.

**Virenscanner:** Im Setup vorausgewählt, später unter **Systemeinstellungen › Adresse & HTTPS**. Er braucht 2 GB freien
Arbeitsspeicher und beim ersten Mal Internet für die Signaturen. Das Ticketsystem läuft während der
Einrichtung normal weiter. Sobald der Scanner bereit ist, wird jede hochgeladene Datei geprüft;
ungeprüfte Dateien werden dann abgelehnt.

</details>

<details>
<summary>MFA, Gerätefreigabe und Wiederherstellung</summary>

Unter **Systemeinstellungen → Sicherheit → MFA-Methoden** stehen nach dem Passwort
TOTP, Passkey, TOTP oder Passkey sowie TOTP + Passkey zur Auswahl. Die Pflicht kann für
alle Konten, Admins inklusive Superadmins oder Benutzer gelten. Ohne Pflicht entscheidet jede Person selbst. Bei TOTP + Passkey beträgt
die zusätzliche Gerätefreigabe standardmäßig **14 Tage**; `0` verlangt den Passkey bei jeder
Anmeldung. Das Gerät wird über ein HttpOnly-Cookie und einen benutzergebundenen
Datenbanknachweis erkannt. Ein neues Gerät benötigt einen neuen Nachweis. Eine reine
Passkey-Regel verlangt den Passkey weiterhin bei jeder Anmeldung.

Passkeys benötigen einen **Namen mit vertrauenswürdigem HTTPS**, eine IP-Adresse reicht nicht. Sie sind
an die Adresse gebunden, unter der sie eingerichtet wurden, und müssen nach einer Änderung der Adresse
neu registriert werden. Das geht auch bei der Anmeldung: Schlägt der Passkey fehl, den Authenticator-Code
eingeben und „Neuen Passkey für diese Adresse einrichten“ wählen. Wer das Ticketsystem über die IP-Adresse
öffnet, bekommt statt des Passkeys einen Knopf zur richtigen Adresse. Die Pflicht zu Passkeys lässt sich nur aktivieren, wenn unter
**Systemeinstellungen › Adresse & HTTPS** ein Name eingetragen ist. Bestehende Sitzungen behalten ihre
normale Laufzeit; die neue Anmelderegel greift bei der nächsten Anmeldung.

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
Superadmin zurücksetzen. Als letzter Rettungsweg auf dem Server, zum Beispiel nach dem Einspielen einer Sicherung ohne
den passenden Authenticator-Eintrag ([Anmeldung nach dem Einspielen](app/docs/OPERATIONS.md#anmeldung-nach-dem-einspielen)):

```bash
cd /opt/ticket-system
docker compose -f app/docker/docker-compose.yml --env-file app/config/.env exec --user 10001:10001 app node dist/cli/unlock.js admin --reset-mfa
```

Dieser explizite Serverbefehl widerruft die bisherigen Verfahren/Sitzungen des genannten
Kontos, zeigt einen einmaligen Einrichtungscode für die Neueinrichtung (24 Stunden gültig) und wird protokolliert. Der Code steht im
Klartext auf der Konsole: nicht in einer aufgezeichneten Fernwartungssitzung ausführen. Er ersetzt kein Passwort und deaktiviert keine globale MFA-Regel.
Protokollimplementierung: [SimpleWebAuthn](https://simplewebauthn.dev/docs/packages/server).

</details>

<details>
<summary>Persönliches Design, einklappbare Einstellungen und Ticket-Timer</summary>

Design, Akzentfarbe, Sprache und eigenes Hintergrundbild liegen für angemeldete Personen
verschlüsselt in MariaDB. Ein anderer Browser desselben Kontos übernimmt diese Werte.
Änderungen werden einzeln zusammengeführt, damit eine neue Akzentfarbe kein Bild überschreibt.
Vor der Anmeldung bleiben die Einstellungen browserbezogen.

**Sprache:** Ohne eigene Wahl gilt die Sprache des Browsers (Deutsch, sonst Englisch). Sie wird bei der ersten
Anmeldung gespeichert und lässt sich in den persönlichen Einstellungen ändern. Benachrichtigungen und E-Mails
kommen in der gewählten Sprache. Status und Prioritäten bleiben in der Datenbank deutsch und werden nur in der
Anzeige übersetzt. Kategorien, Textbausteine und andere selbst angelegte Inhalte erscheinen so, wie sie angelegt wurden.

Vorhandene, nicht eindeutig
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
heruntergeladen statt vorgerendert. Die abschließende Prüfung arbeitet in
Teilstücken von höchstens 8 MB. Die In-App-Datenbanksicherung (Systeminfo) ist auf 512 MB begrenzt;
Installationen mit großen Anhängen zusätzlich auf Datenbankebene sichern (`mariadb-dump`).

Die In-App-Sicherung ist verschlüsselt (AES-256-GCM). Die Passphrase erzeugt der Server und zeigt sie
einmal an; sie getrennt von der Datei aufbewahren. Die Sicherung lässt sich in **jede** Installation einspielen – auch in eine neuere Version (mit Warnhinweis und
Bestätigung). Details: [Betrieb](app/docs/OPERATIONS.md#sicherung-in-der-oberfläche).

Optionaler vollständiger 500-MiB-Test (isolierte Datenbank-Nachbildung, ca. 1–2 GB RAM):

```bash
cd app
RUN_LARGE_UPLOAD_TEST=1 npm run test --workspace=server -- test/uploads.test.ts
```

Der reguläre Testlauf überspringt diesen großen Test. Der MariaDB-CI-Test prüft separat
das Schema-Upgrade und einen echten verschlüsselten 8-MiB-Datenblock.

</details>

**Browser-Benachrichtigungen:** In den persönlichen Einstellungen unter
Benachrichtigungen einschalten und die Browser-Abfrage erlauben. Die Freigabe gilt pro
Konto und Browser-Gerät. Neue In-App-Meldungen erscheinen dann auch als Desktop-Mitteilung;
ein Klick öffnet das zugehörige Ticket bzw. die Aufgabenliste. Voraussetzung sind ein
unterstützter Desktop-Browser und vertrauenswürdiges HTTPS (beim selbst signierten Zertifikat das Stammzertifikat einrichten).
Ein Tab des Ticket-Systems muss geöffnet bleiben, auch im Hintergrund. Die Prüfung erfolgt
alle 30 Sekunden, bei Verbindungsfehlern mit längeren Abständen. Bei geschlossener App gibt
es keinen Web-Push. Alte Meldungen werden beim Aktivieren nicht nachträglich eingeblendet.

SMTP und LDAP benötigen eigene Zugangsdaten.

<details>
<summary>E-Mail-Vorlagen</summary>

E-Mail-Vorlagen unterstützen `{{subject}}`, `{{message}}`, `{{recipient}}`,
`{{recipientName}}`, `{{username}}`, `{{company}}`, `{{portalName}}`, `{{portalUrl}}`,
`{{supportEmail}}`, `{{date}}`, `{{time}}` und `{{year}}`. Die Schaltflächen über der
Vorlage fügen Variablen an der Cursorposition ein. Name und Benutzername stehen bei
Kontobenachrichtigungen zur Verfügung; sonst dient die Empfängeradresse als Name.
Datum und Uhrzeit verwenden die ausgewählte Unternehmenszeitzone.
Die Signatur wird anschließend ergänzt.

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
bash app/scripts/backup.sh
bash app/scripts/verify-and-pull.sh
bash install/install.sh
```

`verify-and-pull.sh` holt den neuen Stand, zeigt die Änderungen, prüft alle Dateien per SHA-256
gegen `install/install-manifest.sha256` und übernimmt erst nach Bestätigung des angezeigten Commits
(Fast-Forward).

Der Installer übernimmt bestehende Daten und Schlüssel, sichert die Datenbank, prüft das
Laufzeit-Datenbankkonto und bringt die Datenbank auf das aktuelle Schema. Es gibt keine
Migrationsdateien: `app/server/src/db/schema.ts` beschreibt das vollständige Schema, der Abgleich
legt Fehlendes an und erweitert Spalten verlustfrei; entfernt werden nur Reste ausdrücklich entfernter
Funktionen. **Tickets, Konten und Einstellungen bleiben erhalten.**
Würde eine Anpassung Daten kosten, bricht er ab, bevor etwas geändert wird. Der dauerhaft laufende
App-Container besitzt absichtlich keine DDL-Zugangsdaten. Details: [Betrieb](app/docs/OPERATIONS.md).

**Online-Updates:** Bei der Ersteinrichtung wählt man, ob Updates direkt in der Oberfläche eingespielt
werden dürfen. Bei „Aktivieren“ genügt danach ein Klick auf **Jetzt aktualisieren**. Bei „Deaktivieren“
(Voreinstellung) gibt root jedes Update einzeln auf dem Server frei. Der Updater läuft als
systemd-Dienst direkt auf dem Server, kein Container erhält Zugriff auf den Docker-Socket. Details unten.

<details>
<summary>Betrieb, Fehlersuche und Entwicklung</summary>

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
docker compose -f app/docker/docker-compose.yml --env-file app/config/.env ps
docker compose -f app/docker/docker-compose.yml --env-file app/config/.env logs --tail=100 app mariadb
docker compose -f app/docker/docker-compose.yml --env-file app/config/.env restart app
```

Es laufen zwei Container: `app` (Ticketsystem, HTTPS, Office-Vorschau, Virenscanner) und `mariadb`.
Nach außen ist nur der HTTPS-Port von `app` offen. Die Basisimages sind per Digest festgelegt;
Aktualisierungen kommen mit den Updates des Ticketsystems.

Kollidiert das Docker-Netz mit dem eigenen Netz, `EDGE_SUBNET` in `app/config/.env` auf ein freies
privates Subnetz setzen und `bash install/install.sh` ausführen.

### Installation startet nicht / Datenbankanmeldung scheitert

`bash install/install.sh` erhält Passwörter einschließlich aller `=`-Zeichen. Es richtet das
eingeschränkte Laufzeitkonto mit Root-Rechten ein und prüft dessen Anmeldung,
bevor die App neu gestartet wird. DDL-Zugangsdaten gelangen nicht in die laufende App.

Fehlt ein Schlüssel oder Passwort zu einer vorhandenen Datenbank, bricht der Installer ab, ohne Daten
oder Volumes zu löschen. Beides steckt im Wiederherstellungs-Kit.

### Online-Updates

| Einstellung | Bedeutung |
| --- | --- |
| **Aktiviert** | Ein Superadmin spielt signierte Updates jederzeit in der Oberfläche ein, bestätigt mit Passwort und 2FA-Code. |
| **Deaktiviert** | Zusätzlich muss root jedes Update auf dem Server freigeben. |

Gewählt wird bei der Ersteinrichtung. Später unter Systemeinstellungen › Info & Updates **Ausschalten**
oder auf dem Server als root (`/opt/ticket-system` ist das Standard-Installationsverzeichnis):

```bash
bash /opt/ticket-system/app/scripts/online-updates.sh enable --always   # dauerhaft aktivieren
```

Nach der Ersteinrichtung lässt sich die Einstellung in der Oberfläche nur noch ausschalten. Wieder
einschalten kann nur root, damit ein übernommenes Konto diese Sperre nicht aufheben kann.

Bei deaktivierten Updates läuft ein Update in drei Schritten:

1. **Freigeben** – per SSH als root auf dem Server (als normaler Benutzer `sudo` voranstellen):

   ```bash
   bash /opt/ticket-system/app/scripts/online-updates.sh enable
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

- Der Updater ist ein systemd-Dienst auf dem Host (`app/scripts/updater`). Die App legt nur eng
  begrenzte Anfragen in `/var/lib/ticket-system-update/requests` ab. Kein Container hat Zugriff auf
  den Docker-Socket. Ob Updates aktiviert sind, steht in einer Datei, die nur root schreiben kann. Sind
  sie deaktiviert und nichts ist freigegeben, kann der Dienst nur den Stand melden.
- Eingespielt wird nur der angezeigte bzw. freigegebene Commit, nur von `origin/main` und nur als Fortsetzung des
  installierten Stands (Fast-Forward).
- Vor jedem Lauf prüft der Server alle Dateien des Ziel-Commits per SHA-256 gegen
  `install/install-manifest.sha256`, einschließlich der Dateiliste. Eine geänderte oder zusätzliche Datei
  bricht ab.
- Vorher entsteht eine verschlüsselte Datensicherung. Schlägt ein Schritt fehl, wird automatisch die
  bisherige Version wiederhergestellt.
- Nur Superadmins können Updates starten, mit erneuter Bestätigung von Passwort und 2FA-Code. Jede
  Aktion wird protokolliert.
- „Aktiviert“ gibt es nur für signierte Versionen: Der Server prüft bei jedem Update beide Signaturen des Herausgebers
  (OpenPGP und quantensicher ML-DSA-87) am Release-Tag. Ohne hinterlegte Schlüssel bleibt nur die Freigabe je Update durch
  root ([Signaturprüfung](app/docs/OPERATIONS.md#signaturprüfung)).
- Ein Wechsel der MariaDB-Reihe (z. B. 12.3 auf 13.1) lässt sich nicht zurücknehmen und braucht deshalb eine eigene
  Freigabe durch root ([MariaDB-Version](app/docs/OPERATIONS.md#mariadb-version)).

Weitere Befehle (als root):

```bash
bash /opt/ticket-system/app/scripts/online-updates.sh status                   # Dienst, Einstellung, Freigabe, Signaturprüfung
bash /opt/ticket-system/app/scripts/online-updates.sh enable --commit=<HASH>   # ohne Rückfrage (Automatisierung)
bash /opt/ticket-system/app/scripts/online-updates.sh disable                  # Updates abschalten, Dienst entfernen
```

`disable` entfernt Dienst, Konfiguration und hinterlegte Schlüssel. Daten und Einstellungen bleiben
erhalten. Ein Lauf von `install/install.sh` behält den Zustand bei (`ONLINE_UPDATES` in `app/config/.env`).
Rollbacks mit Schemaänderungen sind gesperrt und erfordern eine Wiederherstellung mit passendem
Datenbank-Backup.

### Installer-Optionen

Für den normalen Betrieb nicht nötig, alles Übrige steht in den Systemeinstellungen. Anderer
HTTPS-Port, Zurücksetzen der Adresse und Sonderfälle: [Betrieb](app/docs/OPERATIONS.md#installer-optionen).

### Backups und Mailzustellung

```bash
bash app/scripts/backup.sh
bash app/scripts/restore.sh
```

Gesichert wird täglich und vor jedem Update, verschlüsselt und signiert. Eine veränderte Sicherung lehnt die
Wiederherstellung ab. Unter **Systemeinstellungen › Datensicherung › Externe Kopie einrichten**
kopiert das Ticketsystem jede Sicherung verschlüsselt auf ein NAS oder eine Windows-Freigabe, oder ein eigenes
Backup-Programm wie Veeam oder Synology Active Backup holt sie ab: [Externe Kopie](app/docs/OPERATIONS.md#externe-kopie).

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
cd app
npm ci --ignore-scripts
npm run typecheck
npm run test
npm run build
npm audit --audit-level=high
bash tests/installer-security.sh
```

CI prüft zusätzlich den Schema-Abgleich gegen eine echte MariaDB und führt die komplette
Installation mit beiden Containern aus (`app/tests/container.sh`). Ein lokaler grüner Unit-Testlauf ersetzt keinen erfolgreichen Compose-/Upgrade-Test.

Nach Quellcodeänderungen **vor Veröffentlichung**:

```bash
node app/scripts/update-copyright.mjs
node app/scripts/create-install-manifest.mjs
node app/scripts/create-install-manifest.mjs --check
```

Der erste Befehl trägt in jedem Urheberrechtsvermerk die Jahresspanne bis zum laufenden Jahr ein (fremde
Vermerke bleiben unberührt) und muss vor den Prüfsummen laufen, weil er Dateiinhalte ändert. Der zweite
aktualisiert Manifest und Installationsbefehle im README. Alle Änderungen
gemeinsam veröffentlichen. CI weist ein veraltetes Manifest zurück. Das README ist als
Hash-Vertrauensanker selbst nicht Teil des Manifests.

Weiterführend: [Produktanforderungen (PRD)](app/docs/PRD.md), [Architektur](app/docs/ARCHITECTURE.md), [Sicherheitsmodell](app/docs/THREAT_MODEL.md),
[Kryptografie](app/docs/CRYPTOGRAPHY.md), [ISO/IEC 27001](app/docs/ISO27001.md), [Betrieb](app/docs/OPERATIONS.md),
[Entwicklungsprozess](app/docs/SECURE_DEVELOPMENT.md), [Sicherheitsvorgaben](app/docs/SECURITY_TARGET.md),
[Änderungen](app/docs/CHANGES.md), [Schwachstelle melden](.github/SECURITY.md).

</details>

## Aufbau des Repositorys

| Ordner | Inhalt |
|---|---|
| `install/` | Installationsskript und Prüfsummen |
| `app/web/` | Oberfläche (HTML, CSS, JavaScript) |
| `app/server/` | Server (TypeScript) mit Tests |
| `app/docker/` | Dockerfile, Compose-Datei, Einstellungen von Datenbank und Virenscanner |
| `app/scripts/` | Sicherung, Wiederherstellung, Updates, Schlüsselwechsel, Zertifikate, Prüfsummen-Manifest |
| `app/tests/` | Tests für Installer, Container, Sicherung und Datenbank |
| `app/docs/` | Dokumentation |
| `index.html`, `*.html`, `site/` | Webseite für GitHub Pages (Quelle: Branch `main`, Hauptordner; nicht Teil der Installation) |
| `demo/` | Demo der echten Oberfläche mit Testdaten, läuft per Service Worker ganz im Browser |

Auf dem Server kommen `app/config/` (Einstellungen und Schlüssel) und `app/backups/` dazu. Beide
gehören nicht ins Repository und sind von Git ausgeschlossen.

## Lizenz

CPAL-1.0. Originalprojekt [Ticket-System-web](https://github.com/ubodigat/Ticket-System-web)
von U:Bodigat. Siehe [LICENSE](LICENSE), [NOTICE.md](NOTICE.md) und [CONTRIBUTORS.md](app/docs/CONTRIBUTORS.md).