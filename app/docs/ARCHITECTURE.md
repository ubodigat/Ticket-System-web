# Architektur

```
                 ┌──────────────── Container "app" ────────────────┐         ┌── Container "mariadb" ─┐
Browser ─HTTPS──▶│ Caddy ─Socket─▶ App (Fastify, Node 26) ──────────┼─Socket─▶│ MariaDB 13, ohne Netz  │
                 │                  ├─Socket─▶ LibreOffice (PDF)    │         │ (Dateiverschlüsselung) │
                 │                  └─Socket─▶ ClamAV (zuschaltbar) │         └────────────────────────┘
                 └──────────────────┬───────────────────────────────┘
                                    └─▶ Austauschverzeichnis ◀── Host-Updater (systemd)
```

Es gibt genau zwei Container. Im Container `app` startet `supervisor/main.ts` die vier Dienste unter je
einem eigenen Benutzer; Einzelheiten unter [Container-Härtung](OPERATIONS.md#container-härtung). Adresse und
Zertifikat prüft die App und übergibt sie Caddy zur Laufzeit (`domain/serverConfig.ts`,
`domain/serverRuntime.ts`). Die Datenbank liegt hinter einem Unix-Socket im gemeinsamen Volume `db-socket`; ihr Container hat
keine Netzverbindung (`network_mode: none`). Selbst signierte Zertifikate stellt die App aus (`domain/localCertificates.ts`).

## Bausteine

| Baustein | Ort | Aufgabe |
| --- | --- | --- |
| Oberfläche | `app/web/` | ES-Module ohne Build-Schritt; strikte CSP |
| API | `app/server/src/http/routes/` | v2-REST-API, Rechteprüfung serverseitig |
| Domäne | `app/server/src/domain/` | Ticketzugriff, SLA, Genehmigungen, MFA, Sicherung |
| Kryptografie | `app/server/src/crypto/` | Feldverschlüsselung, DEKs, KEK, Rotation, abgeleitete Schlüssel |
| Datenbank | `app/server/src/db/` | Schema (`schema.ts`), Abgleich (`schemaSync.ts`), Kysely-Typen |
| Wartung | `app/server/src/jobs/` | In-Prozess-Timer: Abwesenheiten, Archiv, Wiederholungen, Löschfristen, Neuverschlüsselung; Protokollübertragung an ein SIEM in `domain/auditForward.ts` |
| Startprogramm | `app/server/src/supervisor/` | Dienste im Container starten, überwachen und abschotten, Office-Umwandlung |
| Betrieb | `install/`, `app/docker/`, `app/scripts/` | Installer, Compose-Stack, Sicherung, Updater |

## Aufbau von Oberfläche und API

| Ort | Inhalt |
| --- | --- |
| `web/js/admin/` | Adminbereich, eine Datei je Bereich; `admin-board.js` fasst sie zusammen |
| `web/js/store/` | alle API-Aufrufe, nach Bereichen getrennt |
| `web/js/lang/de.js`, `en.js` | Texte, gleiche Schlüssel in beiden Sprachen |
| `web/css/` | Stylesheet in nummerierten Teilen; der Server liefert sie in dieser Reihenfolge als `/style.css` |
| `server/src/http/routes/tickets/`, `users/` | Ticket- und Benutzer-Routen, eine Datei je Aufgabe |

Die Oberfläche kommt bewusst ohne Bundler und Framework aus: Ausgeliefert wird genau der Quelltext, den das
Installationsmanifest prüft, und es gibt
nur zwei mitgelieferte Bibliotheken (`web/vendor/`: DOMPurify, Lucide). Dazu kommen pdf.js und der Browser-Teil von
SimpleWebAuthn aus den npm-Paketen des Servers (`/vendor/pdfjs/`, `/vendor/webauthn.js`), festgelegt durch das Lockfile.
Der Server liest `web/` beim Start ein und liefert nur diese Dateien aus (`routes/staticAssets.ts`); Browser fragen mit ETag nach, ob sich etwas
geändert hat.

Damit Oberfläche und Server nicht auseinanderlaufen, prüft `server/test/web-structure.test.ts` jeden
API-Aufruf in `web/js` gegen die Routen des Servers. Er meldet auch fehlende Importe, unbekannte Namen,
fehlende Sprachschlüssel und zu große Dateien. Neue Bereiche bekommen eine eigene Datei.

## Sprachen

Oberfläche, Einrichtung, Benachrichtigungen und E-Mails gibt es auf Deutsch und Englisch.

- **Oberfläche:** Texte stehen in `web/js/lang/de.js` und `en.js` und werden über `Lang.t()` bzw. `Lang.format()`
  eingesetzt. Ohne eigene Wahl gilt die Sprache des Browsers (Deutsch für `de-*`, sonst Englisch); nach der ersten
  Anmeldung wird sie in den persönlichen Einstellungen gespeichert.
- **Gespeicherte Werte** wie Status (`Neu`, `In Bearbeitung`, …) und Prioritäten bleiben in der Datenbank deutsch.
  Übersetzt wird erst bei der Anzeige (`Lang.status()`, `Lang.prio()`). Selbst angelegte Inhalte wie Kategorien
  erscheinen unverändert; die Kategorie `Allgemein` behält ihren Namen, weil die Ticket-Sichtbarkeit daran hängt.
- **Benachrichtigungen und E-Mails** entstehen auf dem Server in beiden Sprachen; die Zustellung wählt die Sprache
  aus den persönlichen Einstellungen der Person (`domain/userLanguage.ts`). Wer noch kein Konto hat
  (Freischaltung einer Kontoanfrage), bekommt beide Sprachen in einer Mail.
- **Einrichtungsseite** (`http/assets/setupPage.ts`): folgt der Browsersprache und lässt sich umschalten. Fehler meldet
  der Server als Code (`error`), die Seite zeigt den passenden Text.
- **Serverbefehle** (`cli/`, `app/scripts/`) und Protokolle sind für den Betrieb und bleiben deutsch.

## Eine Betriebsart

Alles läuft in den beiden Containern. Auf dem Server selbst gibt es nur den Updater (`scripts/updater/`): Er
baut die Container neu und kann deshalb nicht selbst darin laufen, ohne dass ein Container Zugriff auf den
Docker-Socket und damit Root-Rechte auf dem Server bekäme.

## Weg einer Anfrage

Jede Anfrage durchläuft dieselben Prüfungen, bevor eine Route sie sieht. Eine neue Route ist damit geschützt, auch wenn dort
etwas vergessen wurde. Reihenfolge in `http/app.ts`:

1. **Webserver:** nur TLS 1.3, höchstens 32 KB Kopfzeilen, die innerhalb von 10 Sekunden da sein müssen.
2. **Herkunft** (`http/requestGuards.ts`): Verändernde Anfragen anderer Webseiten enden mit 403, auch vor der Anmeldung.
3. **Kennungen in der Adresse:** Was keine gültige Kennung sein kann, endet mit 404.
4. **Sitzung:** Cookie, Datenbankeintrag, Ablauf, Sperre und aktuelle Rolle.
5. **CSRF-Token:** muss zur Sitzung passen, sonst 403. Der Server leitet es aus der Sitzung ab; ein untergeschobenes Cookie
   hilft also nicht.
6. **Anfragebegrenzung** (`http/rateLimits.ts`): je Person, ohne Anmeldung je Quellnetz ([Werte](OPERATIONS.md#rate-limits)).
7. **Ticketzugriff:** zentrale Prüfung für alles unter `/api/v2/tickets/:id`.
8. **Route:** Rechte und zod-Schema, dann Abfragen mit gebundenen Werten.

Die Antwort bekommt immer die Schutz-Header. Antworten der Schnittstelle speichert kein Browser und kein Proxy zwischen, außer
die Route erlaubt es (Logo, Profilbild).

Auf der anderen Seite setzt die Oberfläche Werte nur maskiert in HTML ein. `server/test/html-templates.test.ts` verfolgt
dafür jeden Wert in jeder Vorlage bis zu seiner Quelle und schlägt fehl, sobald einer ungeschützt ist.

## Datenbankkonten

- **Laufzeitkonto** (`DB_RUNTIME_USER`): nur Zeilen lesen und schreiben – die App kann das Schema
  nicht verändern.
- **Schemakonto** (`DB_USER`): nur für den kurzlebigen Schema-Abgleich und die Schlüsselrotation,
  Zugangsdaten per stdin.

## Zeit

Alle Zeitpunkte werden in UTC gespeichert. Jede Verbindung setzt `time_zone = '+00:00'`, MariaDB
läuft zusätzlich mit `default_time_zone = '+00:00'`. Die Darstellung erfolgt im Browser.

Lösungsfristen berechnet nur der Server (`domain/sla.ts`, `domain/slaCalendar.ts`), in der IANA-Zeitzone
des Unternehmens oder des Standorts. Wiederholungen rechnen ebenfalls in Ortszeit (`domain/recurrence.ts`).

## Ticketlisten, Nummern und Auswertung

- **Listen** (`domain/ticketQuery.ts`): Rechte und Filter stehen in der SQL-Abfrage, geblättert wird mit
  einem Cursor (höchstens 500 je Seite). Listen enthalten keine Beschreibung und keine Zusatzfelder; die
  kommen erst mit dem einzelnen Ticket.
- **Ticketnummern** (`domain/ticketCounter.ts`): Ein Zähler in der Tabelle `counters` ist während des
  Anlegens gesperrt. Gleichzeitige Anfragen bekommen dadurch verschiedene Nummern.
- **Auswertung** (`domain/reports.ts`): Summen, Gruppen und Durchschnitte rechnet die Datenbank, der Browser
  bekommt nur Ergebnisse. Der Zeitpunkt der ersten Antwort liegt am Ticket (`first_response_at`).
- **Aufbewahrung** (`domain/retention.ts`): Vorschau und Ausführung verwenden dieselben Bedingungen. Gelöscht
  wird stündlich in kleinen Transaktionen, höchstens 20 Sekunden je Lauf.

## Healthcheck

`/health` ist nur intern erreichbar (Caddy sperrt ihn nach außen). Die App startet nur, wenn die
Datenbank zum Schema passt; der Updater nutzt den Healthcheck für das automatische Zurücksetzen.
