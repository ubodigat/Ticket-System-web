# Änderungen

## 31.12.2026 – Sicherheitsprüfung: sieben Befunde behoben

Behoben sind alle sieben Befunde der Prüfung am Web-System. Die Befunde zur Handy-App (A-1 bis A-8) gehören in das
Repository der App.

- **Mobil-API (R-51, mittel):** Die Geräte-Verlängerung beachtet jetzt dieselben Anmelderegeln wie der Login. Wird die
  Zwei-Faktor-Pflicht erst nach dem Binden eingeführt oder ein Konto zum Admin befördert, verlängert ein ohne zweiten
  Faktor gebundenes Gerät nicht mehr. Bei Konten mit LDAP-Freigabe wird das Verzeichnis per Dienstkonto gefragt; ein dort
  gelöschtes oder deaktiviertes Konto beendet das Gerät. Ist das Verzeichnis nicht erreichbar, wird nicht verlängert, das
  Gerät bleibt aber bestehen. Prüfung und Ausstellen laufen in einer Transaktion mit gesperrter Benutzerzeile.
- **Anhänge (R-52, mittel):** Der ältere Upload prüft die Anmeldung, bevor er den bis zu 21 MB großen Inhalt liest. Je
  Konto wird eine solche Anfrage gleichzeitig verarbeitet, insgesamt drei. Das Tageskontingent wird mit gesperrter
  Benutzerzeile geprüft und der Anhang in derselben Transaktion gespeichert.
- **Gruppen (R-53, mittel):** Das Recht „Benutzerverwaltung“ öffnet keine abgeschotteten Gruppen mehr. Mitgliedschaften
  von Admin- und Superadmin-Konten – auch die eigene – ändert nur ein Superadmin, ebenso das Verschieben einer Gruppe.
- **Einstellungen (R-54):** Lesen und Schreiben der Systemeinstellungen laufen in einer Transaktion mit gesperrter Zeile.
  Ein gleichzeitiges Speichern kann eine frisch verschärfte Sicherheitsvorgabe nicht mehr zurücksetzen.
- **Datenreste (R-55):** Der Wartungslauf entfernt stündlich abgelaufene Antwortkopien (24 Stunden), seit 90 Tagen
  widerrufene Geräte und angefangene, nie beendete Uploads.
- **Protokoll (R-56):** Zusatzrechte, LDAP-Freigabe und Gruppenwechsel erzeugen einen eigenen Eintrag mit vorher und
  nachher; bei Gruppen mit Kontokennungen statt nur einer Anzahl.
- **Sperre (R-57):** Sperren und Archivieren beenden Sitzungen und gebundene Geräte, wie der Kontoablauf.

## 31.12.2026 – Schnittstellen für die Android- und iOS-App

Alle Erweiterungen sind rückwärtskompatibel; Browser und ältere Apps verhalten sich wie bisher. Vertrag:
[MOBILE_API.md](MOBILE_API.md).

**Gerätegebundene Sitzungen**

- Die App bindet nach der vollständigen Anmeldung (Passwort und MFA) einen nicht exportierbaren P-256-Schlüssel an
  ihre Sitzung.
- Eine abgelaufene Sitzung verlängert sie nur mit einer Signatur über eine einmalige Challenge. Die Challenge gilt
  2 Minuten; ein Replay wird abgewiesen.
- Ein Gerät verfällt nach 30 Tagen ohne Nutzung, spätestens nach 180 Tagen. Höchstens 10 Geräte je Person.
- Geräte sind im eigenen Konto und für Admins mit dem Recht „2FA verwalten“ einsehbar und widerrufbar; jeder Vorgang
  steht im Sicherheitsprotokoll.
- Abmelden, Passwortwechsel, MFA-Reset, Kontorettung, Sperre, Archivierung und Kontoablauf beenden die Geräte
  automatisch.

**Push und Passkeys**

- **Push als inhaltsleeres Wecksignal:** über Web Push (RFC 8291/8292, z. B. UnifiedPush), ohne Google- oder
  Apple-Konto.
  - Abonnement und privater VAPID-Schlüssel liegen verschlüsselt vor.
  - Ziele im internen Netz werden abgelehnt.
  - Erloschene Abonnements werden gelöscht.
  - Ausgelöst wird bei Benachrichtigungen für den Kanal „Handy-App“ und bei jeder Timeränderung auf einem anderen
    Gerät.
- **Passkeys in der Android-App:**
  - `MOBILE_ANDROID_PACKAGE` und `MOBILE_ANDROID_CERT_SHA256` erlauben zusätzlich die Herkunft der signierten App.
  - `/.well-known/assetlinks.json` liefert nur die Relation `get_login_creds`.
  - Für iOS ist `MOBILE_IOS_APP_IDS` vorbereitet; das setzt eine kostenpflichtige Apple-Mitgliedschaft voraus.

**Zeiterfassung und Synchronisation**

- **Abgleich über mehrere Geräte:**
  - Jede Timeränderung erhöht eine Revision.
  - Antworten enthalten `server_time` und einen ETag.
  - Abfragen mit `If-None-Match` liefern 304, solange sich nichts geändert hat.
  - Aktionen mit veraltetem Stand (`If-Match`) bekommen 412 und den aktuellen Timer, statt die Änderung eines anderen
    Geräts zu überschreiben.
  - Wird ein bereits anderswo abgeschlossener Timer erneut abgeschlossen, meldet der Server `timer_not_found`.
- **Idempotenz:** Timer-Start, -Stopp, -Pause und -Fortsetzen sind zusätzlich idempotent (`Idempotency-Key`).
- **Tickets:** `GET`/`PATCH /api/v2/tickets/:id` liefern einen ETag; `PATCH` mit `If-Match` ändert nur einen
  unveränderten Stand (sonst 412 `ticket_changed`).
- **Offline-Richtlinie:** abrufbar über `/api/v2/mobile/sync-policy`. Offline-Schreiben ist voreingestellt aus und
  nur durch Superadmins einschaltbar.

**Fehlerbehebungen**

- Monatshistorie der Zeiterfassung: Die Abfragen wurden nicht ausgeführt, die Route antwortete mit Fehler 500.
- Web-Timer: Nach einem Abschluss auf einem anderen Gerät lädt der Dialog den aktuellen Stand nach.

## 31.12.2026 – PassLink in der Kopfzeile, Monitoring-Einstellungen, LDAP und LDAPS

- **PassLink:** Eigenes Symbol in der Kopfzeile des Boards. Es öffnet ein Popup zum Erstellen und Verwalten; der Eintrag
  im Admin-Menü entfällt dafür. Sichtbar mit eingeschaltetem Modul und dem Recht „PassLink“.
- **Monitoring:** Eigener Bereich in den Systemeinstellungen unter „Module“ mit Freigabelink und Hintergrund, vorher unter
  „Webhooks & Monitoring“ (jetzt „Webhooks“).
- **Monitoring:** Der Abstand der automatischen Aktualisierung ist einstellbar, von 15 Sekunden bis 60 Minuten
  (voreingestellt 1 Minute). Er gilt auch für den Freigabelink.
- **LDAP:** Neben LDAPS (`ldaps://`, Port 636) geht jetzt auch LDAP (`ldap://`, Port 389) mit verpflichtendem StartTLS.
  Ohne Verschlüsselung wird nie ein Passwort gesendet.
- **LDAP:** Das Stammzertifikat einer eigenen Zertifizierungsstelle lässt sich hinterlegen, zum Beispiel für Active
  Directory. Der Verbindungstest nennt den Grund eines Fehlers.
- **E-Mail:** Das Firmenlogo wird nicht mehr in E-Mails eingebettet. Auf Ausdrucken erscheint es weiterhin.
- **Jahresangaben:** Keine Jahreszahl muss mehr von Hand nachgetragen werden. Die Fußzeilen von Anwendung, Einrichtung
  und Webseite tragen im Markup nur das Startjahr und ergänzen das laufende Jahr beim Anzeigen; auch eine lange laufende
  Installation zeigt also die richtige Spanne. Die Vermerke in Lizenz, NOTICE und allen Quelldateien pflegt
  `node app/scripts/update-copyright.mjs`, das `create-release.sh manifest` mitausführt und die CI prüft. Beispiele und
  Platzhalter in der Oberfläche (Feiertage, Fälligkeitsdatum, Ticketnummer, Etikettenvorschau, Importvorlage) nennen
  ebenfalls das laufende Jahr. Fremde Urheberrechtsvermerke bleiben unberührt.

## 30.12.2026 – Monitoring, Virenscanner-Auswertung und Oberfläche

**Monitoring**

- Die Monitoring-Seite passt auf Bildschirmen ab 1000 × 700 Pixeln ohne Scrollen auf eine Seite: Kennzahlen in einer
  Zeile, darunter drei Reihen, lange Listen mit „+ N weitere“.
- Eigener Hintergrund für die Monitoring-Seite und den Freigabelink (wie das Portal, Sternenhimmel, schlicht, Vorlage
  oder eigenes Bild), unabhängig von den persönlichen Einstellungen.
- Neues Modul „Monitoring“ (voreingestellt an). Ausgeschaltet sind Seite, Menüeintrag und Freigabelink gesperrt.
- Webhooks: Der Platzhalter der Adresse passt jetzt zum gewählten Ziel (Discord, Slack, Teams, eigenes System).

**Virenscanner**

- Statt nur „Bereit“ zeigt die Seite eine Auswertung: Scanner- und Signaturstand mit Warnung bei veralteten
  Signaturen, geprüfte, saubere und blockierte Dateien, Prüffehler und die letzten Funde.
- Selbsttest mit der EICAR-Testdatei.

**E-Mail**

- Ein hinterlegtes Firmenlogo erscheint im Kopf jeder Mail (eingebettet, nicht nachgeladen; höchstens 1 MB). Ist ein
  Logo hinterlegt, bekommt die Mail dafür einen HTML-Teil; der Textteil bleibt erhalten. Gilt auch für S/MIME.

**Oberfläche**

- Info & Updates: Das Update steht jetzt über der Systeminfo.
- Systemeinstellungen bleiben nach dem Speichern geöffnet.
- Genehmigungsworkflow: Bei Ersatzpersonen je Gruppe oder Kategorie haben Ziel- und Personenauswahl eine Suche.
- Kategorie bearbeiten: mehr Abstand unter der Zeile „Tipps“.
- Hover-Effekte für bisher starre Elemente, u. a. die Liste „Überfällige Tickets“, Auswahlkarten, aufklappbare
  Abschnitte, Dateianhänge im Chat und Filter.
- Gebäudeplan: Jeder Standort kann einen Plan bekommen. Neu angelegte Standorte erscheinen sofort, auch ohne
  Unterstandorte. Standorte lassen sich direkt im Gebäudeplan anlegen, auch wenn noch keiner existiert.
- Standort-Etiketten: neu gestaltete Auswahl mit „Alle Standorte“, Zähler und Drucker-Symbol im Kopf statt „Weiter“.
- Etikettendruck: Brother QL-800 (USB) steht als vorhandener Drucker und Druckprofil bereit (Druck über den
  Browser-Druckdialog mit dem Brother-Treiber).
- Geräteseite: Abstand zwischen „Wartungspläne“ und „Durchgeführte Maßnahmen“.

## 21.12.2026 – Korrekturen aus dem Sicherheitsaudit

**Etikettendrucker (R-49)**

- Direktdruck an Netzwerkdrucker erfordert jetzt das Recht „Etiketten“; ohne dieses Recht wird auch die Druckerliste
  nicht geladen.
- Der Server reicht nur noch Druckdaten weiter, wie sie die Oberfläche erzeugt (Positivliste für ZPL, EPL2 und TSPL
  einschließlich der Länge eingebetteter Bilddaten). Befehle wie ZPL `~JR`, `^JU`, `^NS` oder TSPL `SET`/`KILL`
  werden mit `invalid_print_data` abgelehnt und protokolliert.
- Das Druckziel wird einmal aufgelöst und genau die geprüfte Adresse verbunden. Gesperrt sind der eigene Rechner,
  unbestimmte, Link-Local- und Multicast-Adressen, auch über Hostnamen, `::ffff:7f00:1`, `::127.0.0.1`, 6to4, NAT64
  und Teredo.

**PassLink (I-27)**

- Neue Option „Nur einmal lesbar“, voreingestellt: Die Nachricht wird beim ersten Abruf atomar gelöscht.
  Voreingestellte Laufzeit 1 Tag.
- Abrufe brauchen einen Zugriffsnachweis aus dem Link-Schlüssel. Wer nur die Kennung kennt, erhält nichts, verbraucht
  keine Passwortversuche und kann keine Einmal-Nachricht vernichten.
- Format v2: Die Einmal-Option ist Teil der authentifizierten Zusatzdaten. Vorher erstellte Links funktionieren nicht
  mehr; noch offene Nachrichten bitte neu erstellen.

**Webhooks (I-28)**

- Zusätzlich zum Leerlauf-Limit gilt eine Gesamtfrist von 15 Sekunden je Zustellung, auch wenn die Gegenstelle
  langsam, aber stetig Daten schickt.
- 6to4 (`2002::/16`) mit eingebetteter interner IPv4-Adresse, IPv4-kompatible Adressen, Teredo (`2001::/32`) und
  lokales NAT64 (`64:ff9b:1::/48`) gelten als intern.

**Weitere Punkte**

- Öffentliche Monitoring-Ansicht (I-29): Hinweis und Datenschutzdoku nennen jetzt, dass Namen von Kategorien und
  Gruppen sichtbar sind, aber keine Personen oder Tickettexte.
- Geräteliste (I-30): Ein unbekannter Sortierschlüssel wie `constructor` führt nicht mehr zu einem Serverfehler.
- Abhängigkeiten (I-31): nodemailer 10.6.10, file-type 22.4.0, @fastify/rate-limit 11.3.1. `npm audit` meldet keine
  Schwachstellen.
- Installationsmanifest (R-50) neu erzeugt.

## 21.12.2026 – Installer: genaue Fehlerstelle statt pauschalem Abbruch

- Der Installer meldet Fehler auch innerhalb von Funktionen und Subshells mit Exitcode,
  Funktion und Zeile; in GitHub erscheint die Stelle direkt als Fehlerannotation. Befehle,
  Argumente und Umgebungsvariablen werden dabei nicht ausgegeben.
- Der Container-Job legt auch bei einem Installationsabbruch einen Statusbericht an. So fehlt
  das Diagnoseartefakt nicht mehr allein deshalb, weil die nachfolgenden Scans nicht gestartet wurden.
- Regressionstest für Fehlercode, Funktionskontext, Abbruch und Geheimnisfreiheit; zusätzlich ein
  isolierter Ersteinrichtungs-Vorlauf bis vor den Image-Build unter Linux mit ersetzter Paket-/Dockerinstallation.
- Diese Änderung verbessert die Diagnose. Die Ursache des gemeldeten 36-Sekunden-Abbruchs ist
  anhand des bereitgestellten, eingeklappten Logs noch nicht nachgewiesen und damit nicht als behoben bestätigt.

## 21.12.2026 – Sicherheitskorrektur: SVG-Grundrissimport (CodeQL #30)

- SVG-Dateien werden nicht mehr mit `DOMParser` in Dokumentknoten umgewandelt und anschließend
  serialisiert. Der Dateiinhalt bleibt ausschließlich in einem SVG-Bild-Blob für `Image`/Canvas;
  hochgeladen werden nur neu erzeugte PNG-/WebP-/JPEG-Rasterdaten.
- Bildabmessungen und Seitenverhältnis kommen aus dem Bilddecoder; ungültige Abmessungen oder
  Decoderfehler brechen den Import ab. Die längere Seite wird weiterhin auf 4.000 Pixel skaliert.
- Regressionstests verhindern DOM-Parsing/-Serialisierung im SVG-Pfad und prüfen Rasterausgabe,
  Seitenverhältnis, Fehlerbehandlung und Freigabe der Blob-URL. Die Tests verwenden Bild-/Canvas-Doubles,
  keinen echten Browserrenderer. Die Bestätigung von CodeQL #30 erfolgt durch den nächsten CodeQL-Lauf.
- Bildkontext-Beschränkungen: https://developer.mozilla.org/en-US/docs/Web/SVG/Guides/SVG_as_an_image.

## 20.12.2026 – Etikettendrucker, Handscanner, Gebäudeplan mit Möbeln und Fehlerbehebungen

**Fehlerbehebungen**

- E-Mail- und LDAP-Einstellungen gingen verloren: Die Felder wurden nur über ihre eigenen Knöpfe gespeichert, das
  allgemeine „Speichern“ meldete trotzdem Erfolg. Jetzt speichert „Speichern“ geänderte Server-Einstellungen mit und
  wechselt bei einem Fehler auf den betroffenen Reiter. „Speichern und testen“ speichert auch ohne eigene
  E-Mail-Adresse im Profil.
- E-Mails wurden nicht zugestellt, wenn Port und Verschlüsselung nicht zusammenpassten (z. B. Port 587 mit
  „SSL/TLS“). Port 465 nutzt jetzt immer direktes TLS, 587 und 25 immer STARTTLS. Fehlgeschlagener Versand steht mit
  Grund im Systemprotokoll (`system.mail_failed`, `system.mail_undeliverable`), der Verbindungstest nennt die Ursache
  (Anmeldung, Zertifikat, TLS, Servername, Verbindung, abgelehnt).
- Der Kalender für Fälligkeiten zeigte bei Aufgaben ungeordnete Zahlen: Die Styles der Uhrzeitauswahl fehlten seit
  der Aufteilung des Stylesheets. Bei reinen Datumsfeldern ist die Uhrzeit jetzt ganz ausgeblendet.
- Ticketdruck: Beteiligte Personen werden mit Namen statt Kennungen gedruckt, ohne die zuständige Person doppelt
  aufzuführen, und lange Listen laufen über die ganze Breite.

**Etiketten**

- Neue Ausgaben für Etikettendrucker: ZPL als Grafik (genau wie die Vorschau), EPL2 und TSPL, bei 152, 203, 300
  oder 600 dpi und mit einstellbarem Abstand zwischen den Etiketten. Einzelne Etiketten lassen sich um 90° drehen.
- Netzwerk-Etikettendrucker (RAW/JetDirect, Port 9100–9109) legen Superadmins im Druckdialog an; die Druckdaten gehen
  über den Server direkt an den Drucker. Der eigene Server ist als Ziel gesperrt.
- Bögen in A4, A5, A3, Letter, Legal oder eigener Größe; Vorlagen für gängige Rollen und Bögen (DYMO, Brother DK,
  Zebra, Avery Zweckform).
- QR-Codes: Die Adresse kommt immer aus `PUBLIC_BASE_URL` (sonst `WEBAUTHN_ORIGIN`), nicht aus der Adresse, über die
  gerade gedruckt wird. Um jeden Code bleibt die Ruhezone von vier Modulen frei, und ohne fertigen Code wird nicht
  gedruckt.

**Scannen**

- Handscanner funktionieren auf der ganzen Inventarseite: Ein Scan öffnet das Gerät, in einer laufenden Inventur wird
  es gebucht. Scanner mit US-Tastaturbelegung an deutschen Rechnern (`ß` statt `-`, vertauschte Y/Z) und
  Scanner-Präfixe wie `]Q1` werden erkannt.
- Kamera-Scan funktioniert jetzt in allen aktuellen Browsern: Fehlt `BarcodeDetector` (Firefox, Safari), liest die
  mitgelieferte Bibliothek jsQR 1.4.0 (Apache-2.0) den Code.

**Gebäudeplan**

- Möbel, Gebäudeteile und Ausstattung (29 Arten, z. B. Schreibtisch, Schrank, Wand, Tür, Treppe, Drucker,
  Serverschrank, Access Point, Netzwerkdose, Feuerlöscher) lassen sich in den Plan ziehen, verschieben, in der Größe
  ändern, drehen und beschriften.
- Eigene Symbole je Gerät und Plan-Objekt: aus der Symbolbibliothek oder als hochgeladenes Bild (im Browser auf
  128 × 128 Pixel als PNG umgerechnet, Signatur geprüft, höchstens 256 KB).
- Grundrisse auch aus Architektenformaten: PDF (Seite wählbar), SVG, DXF (ASCII), GIF und BMP. Der Browser wandelt sie
  in ein Bild um; der Server nimmt weiterhin nur geprüfte PNG-, JPEG- und WebP-Dateien an. DWG muss im CAD-Programm
  als DXF oder PDF gespeichert werden.

**Sonstiges**

- Das Modul für vertrauliche Nachrichten heißt jetzt „PassLink“.
- Neue Tabellen `label_printers`, `asset_icons` und `location_plan_items`, neue Spalte `devices.icon`; der
  Schema-Abgleich legt sie beim Start an.

## 20.12.2026 – Neues Modul „PassLink“

- Passwörter, Zugangsdaten und vertrauliche Texte lassen sich jetzt verschlüsselt per Link weitergeben, auch an
  Personen ohne Konto. Verschlüsselt wird im Browser (AES-256-GCM über WebCrypto); der Schlüssel steht nur im Link
  nach `#` und erreicht den Server nie. Der Server speichert nur Chiffretext.
- Ablaufzeit 10 Minuten bis 7 Tage, optional ein Zusatzpasswort. Mit Passwort gibt der Server den Chiffretext erst
  nach dem richtigen Nachweis heraus und löscht die Nachricht nach fünf Fehlversuchen, auch bei parallelen Anfragen.
- Erstellen dürfen Admins mit dem neuen Recht „PassLink“ (Admin-Menü, Systemeinstellungen oder Schloss-Knopf
  in der Ticket-Antwort, der nur den Link einfügt). Das Modul ist standardmäßig aus.
- Leseseite `/s/<kennung>`: ohne Anmeldung und Cookies, kein Zwischenspeichern, kein Referrer, nicht für
  Suchmaschinen. Nicht vorhandene, abgelaufene und gelöschte Nachrichten ergeben dieselbe Antwort.
- Nicht in Sicherungen und nicht im Datenexport. Sicherheitsmodell und Grenzen: `app/docs/CRYPTOGRAPHY.md`.

## 20.12.2026 – Manuelles Update übergeht hinterlegte Signaturschlüssel nicht mehr

**Startseite ohne Dateinamen**

- Die Anmeldeseite liegt jetzt direkt unter der Adresse selbst (`https://<adresse>/`). `/index.html` und `/login`
  leiten dorthin um; Parameter wie `?next=` bleiben erhalten.
- Installer und Containertest prüfen die Erreichbarkeit jetzt über `/dashboard.html`, weil `/index.html` umleitet.

**Zwei-Faktor-Anmeldung für neue Konten**

- Nach dem Anlegen eines Kontos bietet die Benutzerverwaltung direkt den einmaligen Einrichtungscode für die
  Zwei-Faktor-Anmeldung an (24 Stunden gültig). Bisher gab es ihn nur über das Schlüssel-Symbol in der Benutzerliste.
  Ohne Mailversand konnte eine neue Person den zweiten Faktor bei der ersten Anmeldung sonst nicht einrichten.
- Die Anmeldeseite nennt das Format (`XXXX-XXXX-XXXX`) und wo die Admin-Person den Code erzeugt.

**Sicherheit**

- `verify-and-pull.sh` prüfte mit `gpg --list-keys | grep -q '^pub:'`, ob Schlüssel des Herausgebers hinterlegt
  sind. Unter `pipefail` endet diese Pipeline zufällig mit Fehler: `grep -q` hört beim ersten Treffer auf, gpg
  schreibt weiter und bekommt SIGPIPE. Dann galten die hinterlegten Schlüssel als nicht vorhanden. Das Skript
  griff auf den Schlüssel der installierten Version zurück oder prüfte nur die Prüfsummen. Jetzt liest es die
  Ausgabe erst vollständig und sucht dann.
- Updater und `verify-and-pull.sh` wählten bei zwei Release-Tags aus derselben Sekunde den älteren als neue
  Version, weil `git tag --sort=-creatordate` gleiche Zeiten alphabetisch aufsteigend sortiert. Bei gleicher Zeit
  entscheidet jetzt die höhere Versionsnummer. Das war die Ursache des CI-Fehlers in „Online updates“.
- Dasselbe Muster ist überall entfernt, wo der Leser vorzeitig aufhört:
  - `install.sh`: Healthcheck, ufw-Status (sonst blieb der HTTPS-Port eventuell zu) und Erkennung des
    eigenen Sicherungsschlüssels
  - `backup.sh`: Fingerabdruck des Sicherungsschlüssels
  - `backup-target.sh`: neueste Sicherung, bei vielen Sicherungen
  - sieben Shell-Tests
- `online-updates.sh` (Test) läuft mit `set -E`. Ein Fehler in einer Hilfsfunktion wie `pull`, `dispatch` oder
  `run` wird damit ebenfalls mit Funktion, Zeile und Ausgabe gemeldet.

## 20.12.2026 – Shell-Tests: wirksame Negativprüfungen, Fehlerstelle in CI

- `app/tests/online-updates.sh` meldet eine fehlgeschlagene Prüfung jetzt mit Zeile und Befehl als CI-Fehler.
  Dazu zeigt es die zuletzt geschriebene Ausgabe und die Zustandsdateien des Updaters (nur Testdaten).
  Bisher endete der Schritt ohne Hinweis mit „exit code 1“.
- Prüfungen der Form `! grep …` brechen unter `set -e` nie ab, weil Bash negierte Befehle ausnimmt. In
  `online-updates.sh` (drei Stellen) und `installer-security.sh` (fünf Stellen) prüfen sie jetzt wirklich:
  über `absent` bzw. `refute`.

## 20.12.2026 – CI: Datumsfilter, Statuslabels und verdeckte Testfehler korrigiert

- Datumsvergleiche in Geräteübersicht, Wartung, Monitoring, Erinnerungen und Webhook-Warteschlange
  übergeben jetzt `Date`-Werte an die entsprechend typisierten Datenbankspalten. ISO-Kalendertage
  werden als UTC gelesen; der MariaDB-Treiber arbeitet ebenfalls in UTC. Die strenge Typprüfung bleibt aktiv.
- Optionale Statuslabels mit `undefined` werden beim Laden der Gerätekonfiguration weggelassen;
  eigene Beschriftungen bleiben erhalten. Ein Regressionstest prüft beide Fälle.
- Der Datenbank-Testersatz unterstützt die für die Ticket-Standortprüfung benötigten Inner Joins
  einschließlich qualifizierter Spalten und Auswahl. Der Ticket-Erstellungstest erreicht wieder die echte Route.
- HTML-Text- und Attributwerte der neuen Geräte-, Monitoring- und Bewertungsansichten werden maskiert.
  Zahlen in dynamischen Attributfragmenten werden explizit konvertiert. Zusammengesetzte lokale HTML-/XML-
  Fragmente sind mit ihrer geprüften Herkunft im XSS-Test dokumentiert; dessen Negativtests bleiben aktiv.
- Browser-Testkatalog um `HTMLSelectElement` und `HTMLOptionElement` ergänzt; Release-Stand auf `2026.12.20` angeglichen.

## 20.12.2026 – Sicherheitsprüfung: MariaDB 12.3, signierte Versionen, Suche in der Geräteverwaltung

**Sicherheit**

- **MariaDB wieder 12.3 LTS (R-47):** Dependabot hatte das Image auf 13.1 gehoben. `app/docker/mariadb/Dockerfile`
  steht wieder auf `mariadb:12.3` mit festem Digest; CI und Containertest nutzen dieselbe Version
  (`mariadb-image.test.ts` prüft das). Ein Wechsel der MariaDB-Reihe lässt sich nicht zurückrollen. Updater,
  `verify-and-pull.sh` und `install.sh` brechen deshalb ab, wenn eine neue Version die Reihe wechselt, außer der
  Betreiber gibt sie ausdrücklich frei (`touch /etc/ticket-system-updater/allow-dbseries-<Reihe>`). Ein Rollback über
  eine Reihengrenze lehnt der Updater immer ab und verweist auf `restore.sh`.
- **Server, die schon mit 13.1 laufen:** Das Image lässt sich nicht zurücksetzen, weil MariaDB das Datenformat beim
  ersten Start angehoben hat. Entweder bei 13.1 bleiben und die Reihe freigeben
  (`touch /etc/ticket-system-updater/allow-dbseries-13.1`), bis eine Version mit 13.x erscheint, oder eine Sicherung
  (`backup.sh`) in eine frische Installation mit 12.3 einspielen (`restore.sh`).
- **Signierte Versionen (R-38):** Die Prüfung mit OpenPGP und ML-DSA-87 ist zurück. Online-Updates spielen nur
  signierte Release-Tags ein, deren beide Signaturen zu den hinterlegten Schlüsseln passen; das Manifest wird weiter
  per SHA-256 geprüft. Ohne hinterlegte Schlüssel lassen sich Online-Updates nicht dauerhaft einschalten; Server, auf denen
  sie dauerhaft eingeschaltet waren, fragen bis dahin vor jedem Update nach Freigabe. Maintainer erzeugen die Schlüssel mit
  `app/scripts/create-release.sh init` und signieren Versionen mit `create-release.sh tag`.
- **Abhängigkeiten (R-48, I-24):** sanitize-html 2.19.0, @fastify/cookie 11.1.6, kysely 0.29.10, nodemailer 10.6.8.
- **Dienste (I-25):** `ticket-system-refresh.service` und `ticket-system-backup.service` laufen mit
  `NoNewPrivileges`, `PrivateTmp` und geschützten Kernel-Einstellungen.
- **MFA-Notfallcode (I-26):** `unlock.js --reset-mfa` weist darauf hin, den Befehl erneut auszuführen, falls die
  Sitzung aufgezeichnet wurde; das macht den angezeigten Code ungültig.
- **Schutz von `main` (I-23):** `OPERATIONS.md` beschreibt Regeln für den Branch (Prüfungen, Review, keine direkten
  Pushes) und den Umgang mit Dependabot-PRs.

**Oberfläche**

- **Suche in der Geräteverwaltung:** Auswahlfelder für Personen, Standorte, Kategorien und Organisationseinheiten
  haben jetzt eine Suche (Standorte mit vollem Pfad). Kategorien, Standorte und Organisationseinheiten in der
  Administration haben ein Suchfeld; bei Standorten bleiben die übergeordneten Einträge eines Treffers sichtbar.
  Ebenso durchsuchbar: fällige Wartungen, durchgeführte Maßnahmen, Inventuren und die Geräte einer Inventur.
- **Weniger durchsichtig:** Karten, Felder, Dialoge, Kopfzeile und Ankündigungen haben eine fast deckende Fläche; der
  Hintergrund scheint kaum noch durch.
- **Berichte:** Die Auswahl oben (Status, Kategorie, Standort …) ist eine ruhige Umschaltleiste statt Reitern mit
  hochgezogenen Ecken.
- **Standorte (Systemeinstellungen):** neuer Button **Personen anzeigen** je Standort mit Liste, Anzahl und Suche. Der
  Dialog „Personen zuordnen“ hat wie die anderen Dialoge das Speichern-Symbol im Kopf.
- **Webseite:** Bildschirmfotos öffnen sich in einer Vorschau auf der Seite (Zurück, Weiter, Esc) statt in einem neuen
  Tab. Die Fotos zeigen das neue Aussehen.

## 20.12.2026 – Gebäudeplan, Geräte von Personen und Büros, Webhooks, Monitoring und Webseite mit Demo

- **Geräte einer Person oder einem Büro zuordnen:** „Zuweisen“ fragt zuerst, ob das Gerät einer Person oder einem Raum
  gehört. Für eine Person wird ihr Büro vorgeschlagen, Platz oder Raumdetail sind optional. Die Standortart „Raum“
  heißt jetzt „Raum / Büro“.
- **Geräte im Ticket:** Das Personenmenü im Ticket hat den Eintrag **Geräte**. Er zeigt die Geräte der Person und die
  ihres Büros mit Status und Platz; ein Klick verknüpft ein Gerät mit dem Ticket oder öffnet es im Inventar.
- **Gebäudeplan** (Inventar › Gebäudeplan): Etagen und Räume als Plan mit Gerätesymbolen je Kategorie, Statusfarbe und
  Kürzel der Person. Geräte per Ziehen in einen anderen Raum verschieben (mit Eintrag im Verlauf), noch nicht platzierte
  Geräte auf den Plan ziehen, Räume einzeichnen, verschieben und in der Größe ändern, Grundriss als PNG, JPEG oder WebP
  bis 4 MB hochladen, Suche nach Gerät, Person oder Raum. Rechte: Geräte-Grundeinstellungen für Pläne, Geräte verwalten
  zum Verschieben. Neue Tabelle `location_plan_images`, neue Spalten für Planmaße, Raumflächen und Gerätepositionen.
- **Webhooks** (Systemeinstellungen › Webhooks & Monitoring, nur Superadmins): Discord, Slack/Mattermost, Microsoft
  Teams oder eigenes System (JSON mit HMAC-Signatur). Ereignisse: neues Ticket, Status geändert, zugewiesen,
  geschlossen, Frist überschritten, Erinnerungen der Geräteverwaltung, Fehler im System und tägliche Zusammenfassung.
  Mindestpriorität und Sprache je Ziel. Ohne „Details senden“ gehen keine Titel, Standorte und Namen hinaus. Interne
  Ziele und `http` nur nach ausdrücklicher Freigabe, sensible Änderungen mit Passwortbestätigung. Zustellung über einen
  Ausgang mit bis zu sechs Versuchen, Zustellprotokoll mit erneutem Senden, „Test senden“. Adresse und Schlüssel sind
  feldverschlüsselt und Teil der Schlüsselrotation. Neue Tabellen `webhooks` und `webhook_deliveries` (14 Tage).
- **Monitoring** (`monitoring.html`, Recht Auswertung): offene Tickets nach Status, Priorität, Kategorie, Gruppe,
  Bearbeiter und Alter, Kennzahlen des Tages, Ø erste Antwort, Ø Bearbeitungszeit und eingehaltene Fristen über 30 Tage,
  Verlauf über 14 Tage, Geräte- und Zufriedenheitszahlen und für Superadmins der Zustand des Systems. Ein Superadmin
  kann einen **Freigabelink** für einen Bildschirm erzeugen: ohne Anmeldung, nur Zahlen, Schlüssel nur als Hash
  gespeichert, jederzeit zurückziehbar.
- **Systemprotokoll:** neue Einträge `webhook.created`, `webhook.updated`, `webhook.deleted`, `monitoring.share_created`
  und `monitoring.share_removed`.
- **Kleinigkeiten:** „1 Tipp“ statt „1 Tipps“ bei den Tipps einer Kategorie; Abstand zwischen Symbol und Titel in den
  einklappbaren Abschnitten der Systemeinstellungen.
- **Webseite** (GitHub Pages, Hauptordner, nicht Teil der Installation): mehrere Seiten statt einer – Start, Funktionen
  mit Bildschirmfotos der echten Oberfläche, Demo, Installation und Dokumentation. Die Dokumentation zeigt die
  Markdown-Dateien des Repositorys direkt auf der Seite an (`site/js/docs.js`).
- **Demo** (`demo.html`, `demo/`): die echte Oberfläche aus `app/web` mit Testdaten einer erfundenen Firma, ganz im
  Browser. Ein Service Worker beantwortet die API-Aufrufe; die Daten liegen im Browser und lassen sich zurücksetzen.
  Rollen Administration, Bearbeitung und Mitarbeitende. Der Test `demo-site.test.ts` hält Demo, Webseite und Anwendung
  zusammen (Stylesheets, Ziele, Rollen, Verweise, nur erfundene Kontaktdaten).

## 19.12.2026 – Standorte, Geräteverwaltung, Zufriedenheitsumfrage und Ankündigungen

- **Standorte:** Unter **Systemeinstellungen › Standorte** legen Benutzerverwalter Standorte mit Name und Adresse an,
  archivieren sie und ordnen Personen zu. Eine Person kann mehreren Standorten angehören; zugeordnet wird auch im
  Benutzer-Assistenten. Beim Ticket gilt: ein Standort wird automatisch übernommen, bei mehreren muss die Person den
  richtigen auswählen, ohne Standort entfällt die Frage. Der Server setzt das durch (`location_required`, `invalid_location`).
  Admins wählen beim Erstellen für eine Person aus deren Standorten oder, wenn sie keinen hat, aus allen und ändern den
  Standort später im Ticket. Ein Standort, den Tickets oder Geräte nutzen, lässt sich nur archivieren, nicht löschen.
- **Geräteverwaltung (Modul, standardmäßig aus):** Die Grundeinstellungen stehen unter **Systemeinstellungen ›
  Geräteverwaltung**: Präfix und Stellen der Inventarnummer, Währung, Vorlauf der Garantiewarnung, Ticket-Kategorie für
  Defektmeldungen und ob Benutzer ihre Geräte sehen. Alles Weitere liegt auf der Seite **Inventar** (`inventar.html`, Knopf
  im Board) mit eigener Navigation:
  - **Übersicht** mit Kennzahlen (Bestand, ohne Person, Garantie, überfällige Prüfungen, offene Inventuren,
    Anschaffungswert), Verteilung nach Status und Kategorie, fälligen Terminen, auslaufenden Verträgen und letzten Änderungen.
  - **Geräte & Inventar:** Suche, Filter (Kategorie, Status, Standort, Person, Organisation, Zustand, Garantie, Archiv),
    Sortierung, seitenweise Anzeige, Sammelbearbeitung. Je Gerät: Stammdaten, Zuordnung (Person, Standort mit Platz,
    Organisationseinheit, Kostenstelle, übergeordnetes Gerät), Beschaffung, eigene Felder, Dateien (verschlüsselt), Wartung,
    Verträge, Tickets und lückenloser Verlauf mit „alt → neu“.
  - **Kategorien mit frei definierbaren Feldern** (15 Feldtypen, u. a. Text, Zahl, Betrag, Datum, Ja/Nein, Auswahl,
    Mehrfachauswahl, Person, Standort, Gerät, Link, E-Mail und automatischer Wert) mit Pflichtfeld, Standardwert,
    Prüfmuster, Grenzen, Sichtbarkeit und Bearbeitungsrecht. Der Server prüft alle Werte.
  - **Lebenszyklus:** Status mit Farbe, „zuweisbar“ und „gesperrt“ sowie erlaubten Folgestatus. Ein ausgemustertes Gerät
    lässt sich nur mit dem Recht „Lebenszyklus“ wieder zuweisen.
  - **Standorte als Baum** (Unternehmen, Gebäude, Etage, Raum, Lagerplatz) und **Organisationseinheiten**.
  - **Labels & Vorlagen:** Etiketten-Designer in Millimetern mit Ziehen und Größe ändern, Raster und Einrasten, Ebenen,
    Gruppen, Ausrichten, Rückgängig/Wiederholen, Text, QR-Code, Barcode (Code 128), Bild, Rechteck, Ellipse und Linie sowie
    Platzhaltern wie `{{asset.inventory_id}}`. Vorlagen werden versioniert. Druck einzeln oder als Sammeldruck, ein Etikett
    pro Seite oder als A4-Bogen, Ausgabe als PDF (Druckdialog, exakte Größe) oder ZPL; Druckprofile im Browser, Druckverlauf
    auf dem Server. Der QR-Code enthält nur die dauerhafte Adresse `/a/<id>`, keine personenbezogenen Daten.
  - **Scannen:** Kamera (Chromium-Browser, Android) oder Handscanner; Schnellaktionen am gefundenen Gerät.
  - **Inventuren** je Standort oder Kategorie mit Scannen, fehlenden, unerwarteten und umgezogenen Geräten, Abschluss und CSV.
  - **Wartung & Prüfungen:** Pläne mit Intervall und Checkliste, Erfassung mit Ergebnis und Kosten, nächster Termin automatisch.
  - **Verträge & Lizenzen:** Leasing, Miete, Wartung, Support, Garantie, Lizenzen mit Laufzeit, Kündigungsfrist und Kosten,
    verknüpft mit Geräten.
  - **Berichte** nach Status, Kategorie, Standort, Organisation, Kostenstelle, Zustand, Wartungs- und Vertragskosten,
    **Aktivitätsprotokoll** und **Import/Export:** CSV und Excel (.xlsx) mit Spaltenzuordnung und Probelauf, Export als CSV,
    Excel oder PDF.
  - **Tickets:** „Defekt melden“ legt ein verknüpftes Ticket an; die Tickets eines Geräts stehen am Gerät. Benutzer wählen beim
    Ticket ihr betroffenes Gerät, Admins verknüpfen Geräte im Ticket.
  - **Erinnerungen** stündlich für ablaufende Garantien, fällige Wartungen und Prüfungen sowie auslaufende Verträge.
- **Zufriedenheitsumfrage (Modul, standardmäßig aus):** Nach dem Schließen bewertet die Person ihr Ticket mit 1 bis 5 Sternen,
  auf Wunsch mit verschlüsseltem Kommentar, innerhalb einer einstellbaren Frist. Bewertungen mit 1 oder 2 Sternen melden
  sich bei der zuständigen Person. Die Auswertung in den Systemeinstellungen zeigt Durchschnitt, Verteilung, Rücklaufquote
  und die neuesten Bewertungen für 30, 90 oder 365 Tage.
- **Ankündigungen (Modul, standardmäßig aus):** Banner für Wartung, Störung, Info oder Entwarnung oben auf Board, Dashboard
  und Inventar. Mit Zeitraum, Zielgruppe (alle, nur Benutzer, nur Admins) und optional einem Standort. Jede Person kann
  einen Hinweis für sich ausblenden; nach einer Änderung erscheint er wieder.
- **Neue Rechte** in der Gruppe Module: Geräte verwalten, Geräte: Lebenszyklus, Etiketten, Inventuren, Wartung und
  Verträge, Geräte-Grundeinstellungen, Ankündigungen und Zufriedenheit (Umfrage einstellen, Auswertung sehen). Das
  Inventar sehen alle Admins, sobald das Modul an ist. Abgeschaltete Module sind auch auf dem Server gesperrt
  (`module_disabled`).
- **Kamera:** Die Permissions-Policy erlaubt die Kamera jetzt für die eigene Seite (`camera=(self)`), sonst könnte das
  Inventar keine Codes scannen. Der Browser fragt weiterhin vor dem ersten Zugriff.
- **Sprachdateien:** Die Texte der Geräteverwaltung liegen in `js/lang/de-assets.js` und `js/lang/en-assets.js`.
- **Noch nicht enthalten** (bewusst, für spätere Ausbaustufen): strikt getrennte Mandanten, Verbrauchsmaterial und
  Beschaffung (Bestellungen, Lieferanten), Ausleihe und Reservierung, frei definierbare Wenn-dann-Automatisierungen,
  API-Tokens und Webhooks, SSO/SAML/SCIM, automatische Netzwerkerkennung, DataMatrix-Codes, direkter Druck ohne
  Druckdialog, Rechte je Standort oder Kategorie sowie Abschreibung und Gesamtkosten über die Kostenberichte hinaus.
- **Datenschutz:** Der Datenexport einer Person enthält ihre Standorte, ihr zugeordnete Geräte und ihre Bewertungen. Beim
  Anonymisieren eines Tickets werden Bewertung und Verknüpfungsangaben mit anonymisiert.
- **Systemeinstellungen › Info & Updates:** Unter dem Knopf **Prüfen** fehlte der Abstand zur Anleitung.
- **Webseite:** Projektseite für GitHub Pages als `index.html` im Hauptordner des Repositorys (Quelle: Branch `main`,
  Ordner `/`; nicht Teil der Installation).

## 19.12.2026 – Datenbank-Image ohne Go-Programme

- **Image-Prüfung:** Das offizielle MariaDB-Image enthält zwei Go-Programme mit fest eingebauter Go-Laufzeit, die kein
  Paketupdate erreicht: `gosu` (go1.24.6) und `pebble` (go1.27.3), Canonicals Dienstmanager aus dem Ubuntu-26.04-Basis-Image.
  Die Schwachstellen von go1.27.3 (unter anderem GO-2026-7051, GO-2026-7052, GO-2026-7037, GO-2026-7038, hoch) ließen die
  Image-Prüfung scheitern.
- Das Datenbank-Image ersetzt `gosu` durch ein kurzes Skript mit `setpriv` aus util-linux, das die Sicherheitsupdates der
  Ubuntu-Pakete bekommt. Der Wechsel auf den Benutzer `mysql` funktioniert wie zuvor; der Build prüft Benutzer, Gruppe,
  `HOME` und lehnt andere Angaben ab.
- `pebble` wird entfernt; MariaDB startet wie bisher über `docker-entrypoint.sh` und braucht es nicht. Bringt ein künftiges
  Basis-Image wieder ein Go-Programm mit, bricht schon der Build mit einem Hinweis ab und nicht erst die Image-Prüfung.

## 19.12.2026 – Englisch durchgängig

- **Oberfläche:** Noch fest deutsche Texte stehen jetzt in beiden Sprachdateien, unter anderem Kontextmenü, Tabellen- und
  Link-Dialog im Editor, PDF-Vorschau, Ticket-Historie, Genehmigung, Chat bearbeiten, Vertretungshinweis, Benachrichtigungsarten
  in den Systemeinstellungen, Fehlermeldungen beim Laden und Speichern sowie Titel und Bedienhilfen einzelner Knöpfe.
- **Sprache des Browsers:** Ohne eigene Wahl gilt die Browsersprache (Deutsch, sonst Englisch), auch vor der Anmeldung. Bei der
  ersten Anmeldung wird sie in den persönlichen Einstellungen gespeichert.
- **Benachrichtigungen und E-Mails** kommen in der Sprache der Person an, auch Erinnerungen, Sicherheitshinweise
  (neuer Browser, 2FA, Passkey, geänderte E-Mail-Adresse) und zugewiesene Aufgaben. Status und Prioritäten erscheinen darin mit
  ihren englischen Namen. Die Freischaltung einer Kontoanfrage geht in beiden Sprachen hinaus, weil die Person noch keine
  Einstellung hat. Der Dateiname des eigenen Datenexports folgt ebenfalls der Sprache.
- **Einrichtungsseite:** folgt der Browsersprache und lässt sich oben umschalten. Der Server meldet Fehler zusätzlich als Code,
  die Seite zeigt sie in der gewählten Sprache.
- **Entfernt:** Die Schaltfläche „LDAP-Sync“ in der Benutzerverwaltung meldete einen Abgleich, den es nicht gibt. Ebenso entfernt
  sind die nicht mehr verwendete Anmelde- und Platzhalterseite des Servers (`/auth/login.js`, `/auth/app.js`, `/auth/auth.css`).
- **Dokumentation:** Abschnitt [Sprachen](ARCHITECTURE.md#sprachen), MariaDB-Version und ausgelieferte Bibliotheken in der
  Architektur korrigiert, Ordnerübersicht im README aktualisiert.
- Tests: `user-language`, `setup-page-language`, Browsersprache in `default-theme`.

## 19.12.2026 – Anmeldung nach dem Einspielen einer Sicherung

- **Zweiter Faktor fehlt nach dem Einspielen:** Nach dem Einspielen gelten die Konten der Sicherung samt deren 2FA. Fehlte
  der passende Authenticator-Eintrag, half bisher auch der Notfallbefehl `unlock.js --reset-mfa` nicht immer: Bei einer
  2FA-Pflicht verlangte die Neueinrichtung einen Code per E-Mail oder von einem weiteren Admin. Der Befehl zeigt jetzt
  selbst einen einmaligen Einrichtungscode (24 Stunden gültig). Alle Wege stehen unter
  [Anmeldung nach dem Einspielen](OPERATIONS.md#anmeldung-nach-dem-einspielen); die Vorschau beim Einspielen weist darauf hin.
- **CI:** Scheitert der Containertest, steht die Ursache jetzt direkt in der Zusammenfassung des Laufs.
- Tests: `account-rescue`.

## 16.12.2026 – Tägliche Sicherheitsupdates der Systempakete, aktuelle Abhängigkeiten

**Auf bestehenden Servern nach dem Update einmal als root `bash install/install.sh` ausführen.** Erst damit läuft die tägliche
Aktualisierung der Systempakete. Daten und Einstellungen bleiben erhalten.

- **Systempakete täglich aktuell:** Sicherheitsupdates für LibreOffice, ClamAV, OpenSSL und MariaDB kamen bisher nur mit einer
  neuen Version. Jetzt prüft der Server das jede Nacht und baut die Images nur bei Bedarf neu, mit Sicherung davor und
  Rückkehr zum alten Stand bei einem Fehler. Den Stand zeigt **Systemeinstellungen › Info & Updates**
  ([Ablauf](OPERATIONS.md#systempakete)).
- **Zwei-Faktor-Pflicht:** Im Setup ist jetzt „Pflicht für alle Konten“ vorausgewählt. „Nur für Admins“ und „Keine Pflicht“
  bleiben wählbar; bei „Keine Pflicht“ steht der Hinweis auf Art. 32 DSGVO. Bestehende Installationen ändern sich nicht.
- **Protokollserver (SIEM):** Scheitert die Verbindung, kommt immer dieselbe Meldung, ob nun der Port geschlossen ist oder das
  Zertifikat nicht passt. Sonst ließen sich darüber fremde Server ausforschen. Die genaue Ursache steht im Protokoll der App.
- **E-Mail-Signatur:** Eingebettete Bilder nur noch als PNG, JPEG oder GIF. Bei Bildern von einer Internetadresse warnt die
  Oberfläche, dass deren Betreiber das Öffnen der E-Mail sieht.
- **Info & Updates:** Die Datenbankverbindung erschien als unverschlüsselt. Sie läuft über einen Unix-Socket ohne jedes Netz;
  das steht jetzt dort.
- **Anleitung certbot, Erneuerung:** Schritt 7 zeigte nur eine Angabe (`--deploy-hook …`), die allein nicht lief. Jetzt steht
  dort ein vollständiger Befehl, der das Zertifikat erneuert und gleich übernimmt, bei jedem DNS-Anbieter. Die Prüfung am
  Arbeitsplatz gibt es für Windows sowie macOS und Linux. Ein vollständiges Beispiel für die automatische Erneuerung mit
  certbot-Plugin steht unter [Adresse und HTTPS](OPERATIONS.md#adresse-und-https).
- **Pakete:** `fastify` 5.12.10, `mysql2` 3.27.0, `nodemailer` 10.6.7, `@simplewebauthn/server` 14.2.1 und `semver` 7.8.6
  (schließt GHSA-rfgr-cjwv-66j6). Neue Basis-Images für Caddy und MariaDB 12.3, `actions/setup-node` 7.2.0.
- **Node.js:** Der Build bricht ab, wenn das Image älter als 26.15.0 ist. Die CI prüft das auch im laufenden Container.
- **MariaDB bleibt bei 12.3 LTS** (Pflege bis Juni 2029). 13.1 endet schon im März 2027, und nach dem Wechsel gäbe es kein
  Zurück zur alten Version. Dependabot schlägt neue Hauptversionen von MariaDB deshalb nicht mehr vor.
- Tests: `app/tests/refresh-packages.sh`, `certificate-guide`, `container.sh`, `audit-forward`, `request-hardening`.

## 15.12.2026 – Eingaben, Anfragen und Sitzungen durchgehend abgesichert, Updates ohne Signatur

Nach dem Update offene Seiten einmal neu laden. Anmeldungen bleiben gültig.

- **Feldkennungen (XSS):** Die Kennung eines Zusatzfelds gelangte ungeprüft in die Oberfläche. Ein Konto, das Kategorien
  bearbeiten darf, hätte darüber HTML einschleusen können. Server und Oberfläche sind korrigiert; die CSP hätte das Ausführen
  von Skripten zusätzlich verhindert.
- **Oberfläche:** Jeder Wert in einer HTML-Vorlage ist maskiert. Ein neuer Test verfolgt alle Werte und meldet ungeschützte.
- **Anfragebegrenzung für jede Änderung**, gezählt je Person. Auch abgewiesene Uploads und unbekannte Adressen zählen jetzt
  ([Werte](OPERATIONS.md#rate-limits)).
- **CSRF:** Das Token gehört fest zur Sitzung. Anfragen anderer Webseiten werden auch vor der Anmeldung abgewiesen.
- **Cookies** mit `SameSite=Strict`; über HTTPS gelten nur noch die Namen mit `__Host-`.
- **Server prüft alles selbst:** Zusatzfelder nach den Regeln der Kategorie, alle Kennungen, Längen und Auswahlwerte. Der
  CSV-Import nimmt höchstens 1000 Zeilen an.
- **Schutz-Header:** `Permissions-Policy` neu, CSP enger, keine Zwischenspeicherung von Antworten der Schnittstelle. Der
  Webserver begrenzt Größe und Dauer der Kopfzeilen.
- **Umgebungsvariablen:** Ungültige oder erratbare Werte verhindern den Start
  ([Umgebungsvariablen](OPERATIONS.md#umgebungsvariablen)).
- **E-Mail-Signatur** in HTML wird beim Versand bereinigt: Gestaltung, Tabellen und Bilder bleiben, Skripte und Formulare nicht.
- **Links in Chatnachrichten** mit mehreren Parametern (`&`) öffnen wieder die richtige Adresse.
- **Versionen ohne Signatur:** Updater, Installer und Oberfläche prüfen keine Signaturen mehr. Schlüsseldatei,
  `create-release.sh` und die Optionen `--key`, `--fingerprint`, `INSTALL_REF` und `INSTALL_SIGNER_FINGERPRINT` entfallen.
  Online-Updates lassen sich wieder ohne Schlüssel dauerhaft aktivieren; als Update gilt der neueste Stand von `main`.
  Es bleiben die SHA-256-Prüfung aller Dateien, die Freigabe und das automatische Zurücksetzen. Die Folge steht unter
  [Bekannte Grenzen](THREAT_MODEL.md#5-bekannte-grenzen). Datensicherungen bleiben signiert.
- **Einmalig bei hinterlegtem Signaturschlüssel:** Der bisherige Updater lehnt diese Version ab. Auf solchen Servern einmal
  den [Installationsbefehl](../../README.md#installation-mit-einem-befehl) ausführen; Daten und Einstellungen bleiben erhalten.
- **Pakete:** `pino` als eigene Abhängigkeit entfernt, es war ungenutzt.
- **Neues Dokument:** [Produktanforderungen (PRD)](PRD.md).
- Tests: `request-hardening`, `html-templates`, `env`, `server-config`, `app/tests/online-updates.sh`.

## 14.12.2026 – Signierte Versionen und Sicherungen, SIEM, wählbare 2FA-Pflicht

**Nach dem Update `bash install/install.sh` ausführen** und das neue Wiederherstellungs-Kit samt Passphrase sicher
verwahren. Das bisherige Kit für ältere Sicherungen behalten.

- **Versionen mit zwei Signaturen** (am 15.12.2026 wieder entfernt): OpenPGP und quantensicher ML-DSA-87. Server mit hinterlegten Schlüsseln nehmen nur noch
  Release-Tags an, die beide tragen; ein signierter Commit genügt nicht mehr. Spätere Änderungen ohne Tag werden übergangen.
  `create-release.sh` erzeugt beide Schlüssel, signiert, prüft und gibt den fertigen Installationsbefehl aus.
- **Signierte Datensicherungen:** Eine veränderte oder ausgetauschte Sicherung lehnt die Wiederherstellung ab. Ältere,
  unsignierte Sicherungen gehen nur noch mit `--allow-unsigned`.
- **Zwei-Faktor-Pflicht wählbar:** Im Setup für alle Konten, nur für Admins (Voreinstellung) oder keine, später änderbar.
  Eine Abschwächung steht eigens im Systemprotokoll.
- **Häufige Passwörter** werden abgelehnt, ebenso solche aus Benutzername oder Firmenname. Geprüft wird auf dem Server.
- **Hinweis per E-Mail** bei einer Anmeldung in einem neuen Browser.
- **Protokoll an ein SIEM:** laufend per Syslog über TLS ([Einrichtung](OPERATIONS.md#protokoll-an-ein-siem-übertragen)).
- **Impressum und Datenschutzhinweise** lassen sich hinterlegen und sind schon auf der Anmeldeseite verlinkt.
- **Datenbank ohne Netz:** Die App erreicht sie über einen Unix-Socket, das interne Docker-Netz entfällt.
- **Nur quantensichere Verbindungen** lassen sich unter Adresse & HTTPS erzwingen (voreingestellt aus).
- **Kopie auf ein NAS nur mit AES-256:** Nötig sind Windows Server 2022 oder Samba 4.15. Ältere Geräte werden abgelehnt.
- **Sicherung aus der Oberfläche:** Die Passphrase steht nicht mehr in einer Kopfzeile der Antwort. Der Download ist einmalig,
  fünf Minuten gültig und an das Konto gebunden.
- **CI:** Stücklisten (SBOM) mit vollständigem Befund, Herkunftsnachweis und Prüfung der laufenden Oberfläche mit OWASP ZAP.
- **Neue Dokumente:** [Sicherheitsvorgaben](SECURITY_TARGET.md) und [Entwicklungsprozess mit
  Nachweismatrix](SECURE_DEVELOPMENT.md), beides ohne Anspruch auf Konformität oder Zertifizierung.
- **Doku korrigiert:** Eine Anmeldung über Microsoft Entra war erwähnt, ist aber nicht enthalten.
- Tests: `security-audit-2026-12`, `audit-forward`, `backup`, `app/tests/release-signature.sh`, `online-updates.sh`,
  `backup-roundtrip.sh`, `backup-target-samba.sh`, `dast.sh`.

## 14.12.2026 – Sicherung und Wiederherstellung bei langem Installationspfad

- **Langer Installationspfad:** Schlüssel erzeugen und Datensicherungen lesen scheiterte mit „failed to start gpg-agent“.
  Der temporäre Schlüsselbund liegt jetzt unter `/run` statt neben den Sicherungen. Er wird danach gelöscht, der
  zugehörige gpg-agent beendet.
- **Prüfung beim Einspielen:** Eine intakte Sicherung konnte bei vielen Daten als beschädigt gelten („enthält keine
  Benutzertabelle“). Die Datei wird jetzt einmal vollständig gelesen; abgeschnittene Sicherungen fallen weiterhin auf.
- Vorhandene Sicherungen und Wiederherstellungs-Kits bleiben gültig.
- Tests: `app/tests/backup-roundtrip.sh`.

## 14.12.2026 – Schutz vor Quantencomputern, nur noch TLS 1.3, Dependabot auf Wunsch automatisch

- **Datensicherungen quantensicher:** Neue Sicherungen sind zusätzlich zu RSA-4096 mit ML-KEM-1024 verschlüsselt.
  `bash install/install.sh` stellt bestehende Installationen um und zeigt ein **neues Wiederherstellungs-Kit samt neuer
  Passphrase**. Das bisherige Kit aufbewahren: Ältere Sicherungen lassen sich nur damit lesen. Bis zur Umstellung steht
  ein Hinweis unter Systemeinstellungen › Datensicherung.
- **Datensicherung als eigener Punkt** in den Systemeinstellungen: Stand der automatischen Sicherung, externe Kopie,
  Sicherung erstellen und einspielen. Unter Info & Updates steht nur noch der Zeitpunkt der letzten Sicherung und ob
  etwas zu erledigen ist.
- **Nur noch TLS 1.3** für Browser und Datenbank. Aktuelle Browser handeln damit einen quantensicheren Schlüsselaustausch
  aus. Geräte ohne TLS 1.3 erreichen das Ticketsystem nicht mehr. Bei einem nginx davor `proxy_ssl_protocols TLSv1.3;`
  eintragen.
- **Noch nicht umstellbar** sind Zertifikate, Passkeys und Signaturen von Versionen; Gründe unter
  [Kryptografie](CRYPTOGRAPHY.md#schutz-vor-quantencomputern).
- **ISO/IEC 27001:** Neue Seite [Beitrag des Ticketsystems](ISO27001.md) ordnet die Funktionen Anhang A zu und nennt, was
  die Organisation selbst regeln muss.
- **Dependabot:** Kleine Updates kann GitHub nach erfolgreicher CI selbst übernehmen, abgeschaltet bis zur Freigabe im
  Repository ([Einrichtung](OPERATIONS.md#automatische-updates-der-abhängigkeiten-maintainer)). Kleine npm-Updates kommen
  gesammelt und erst nach 7 Tagen; für die neu erzeugten Prüfsummen läuft die CI jetzt automatisch.
- **Installationsskripte von npm-Paketen** laufen beim Bauen und in der CI nicht mehr.
- Tests: `dependabot-automerge`, `server-config`, `app/tests/backup-roundtrip.sh`, `app/tests/container.sh`.

## 14.12.2026 – Zertifikat direkt auf dem Server übernehmen, ohne Download und SSH

- **Neuer Befehl** `app/scripts/import-certificate.sh NAME`: übernimmt ein Zertifikat von certbot direkt aus
  `/etc/letsencrypt/live/NAME` und stellt die Adresse mit ein. Geprüft wird wie beim Hochladen; kommt das Zertifikat
  nicht an, gelten wieder die bisherigen Einstellungen. Der private Schlüssel verlässt den Server nicht.
- **Automatische Erneuerung:** Derselbe Befehl eignet sich als `--deploy-hook` für certbot. Er tauscht dann nur das
  gerade benutzte Zertifikat aus. Voraussetzung ist ein certbot-Plugin für den eigenen DNS-Anbieter.
- **Anleitung zu certbot** entsprechend gekürzt: Ein Befehl ersetzt das Herunterladen und Hochladen.
- Die App nimmt den Befehl über einen eigenen Socket im Container entgegen, den nur ihr Benutzer erreicht. Die
  Übernahme steht im Protokoll.
- Tests: `server-control`, `app/tests/import-certificate.sh`, `app/tests/container.sh`.

## 14.12.2026 – Hochgeladenes Zertifikat wird sofort und nachweislich ausgeliefert

- **Wechsel von „Selbst signiert“ auf ein anderes Zertifikat unter derselben Adresse:** Der Webserver konnte für
  diese Adresse weiter das selbst signierte ausliefern. Zwei Ursachen sind beseitigt: Das selbst signierte
  Zertifikat behielt den Namen, und beide Zertifikate konnten im Webserver bis zum Neustart dieselbe Kennung haben.
  Das Stammzertifikat auf den Arbeitsplätzen bleibt gültig.
- **Prüfung nach dem Hochladen:** Das Ticketsystem ruft die Adresse selbst ab und vergleicht das ausgelieferte
  Zertifikat mit dem hochgeladenen. Kommt es nicht an, gelten wieder die bisherigen Einstellungen.
- **Neue Anzeige unter Adresse & HTTPS:** „Auslieferung“ und „Erneuerung“. Hinweise erscheinen bei fehlendem
  Zwischenzertifikat, ab drei Wochen vor dem Ablauf und nach dem Ablauf.
- **Anleitungen immer sichtbar:** Die Knöpfe für certbot und Cloudflare stehen unter Adresse & HTTPS dauerhaft da,
  unabhängig vom gewählten Zertifikat.
- **Anleitungen überarbeitet:** Befehle für root ohne `sudo`, TXT-Eintrag erst nach der Ausstellung löschen, keine
  unnötigen Kopien des privaten Schlüssels, DNS auf allen Geräten (auch IPv6, DNS über HTTPS, Rebind-Schutz), neuer
  Schritt „Ergebnis prüfen“, künftige Laufzeiten von Let’s Encrypt.
- Tests: `server-runtime`, `server-config`, `web-probe`; `app/tests/container.sh` prüft den Wechsel im laufenden
  Betrieb mit dem echten Webserver.

## 14.12.2026 – Anleitungen ohne vorausgefüllte Domain

- Die Anleitungen zu certbot und Cloudflare übernehmen keine Adresse mehr aus den Einstellungen. Oben steht ein leeres
  Feld „Deine Domain“; die Befehle passen sich beim Tippen an. Ohne Eingabe steht dort `DEINE-DOMAIN`.
- **Externe Kopie auf ein NAS:** Dialog und Anleitung erklären, dass SMB keinen 2FA-Code abfragt und deshalb ein eigenes
  Konto nur für diesen Ordner nötig ist.
- Sicherheitslücken werden nur noch über GitHub Security Advisories gemeldet.

## 14.12.2026 – Update-Anzeige bleibt während des Neustarts stehen: behoben

- Während eines Updates startet auch die Datenbank neu. Die App meldete dabei kurz „nicht angemeldet“ (401), obwohl
  die Sitzung gültig war, und die Update-Anzeige blieb stehen. Jetzt antwortet der Server mit „vorübergehend nicht
  verfügbar“ (503). Ohne erreichbare Datenbank gilt weiterhin niemand als angemeldet.
- Die Anzeige behält den letzten Fortschritt, weist auf den Neustart hin und läuft danach von selbst weiter.
- Ist die Sitzung wirklich beendet, steht das dort mit einem Link zur Anmeldung. Bisher erschien „Nur Superadmins
  können Updates prüfen und starten“.

## 14.12.2026 – Sicherungen automatisch auf ein NAS kopieren oder vom eigenen Backup-Programm abholen lassen

- **Neuer Knopf „Externe Kopie einrichten“** unter Systemeinstellungen › Info & Updates und bei der Datensicherung.
  Ist eine Kopie eingerichtet, verschwindet die Warnung „Keine externe Kopie eingerichtet“. Schlägt eine Kopie fehl,
  steht dort der Grund.
  - **NAS oder Windows-Freigabe (SMB):** Jede Sicherung wird nach dem Erstellen kopiert (täglich und vor jedem
    Update). Vor dem Speichern wird die Verbindung geprüft, danach gleich die neueste Sicherung kopiert. Alte Kopien
    werden nach der eingestellten Anzahl gelöscht (Vorgabe 30, mindestens 7).
  - **Eigenes Backup-Programm** (Veeam, Synology Active Backup und andere): Das Programm sichert `app/backups/`. Es
    kann nach jedem Lauf Erfolg melden.
  - Anleitungen für beide Wege lassen sich im Dialog öffnen.
- **Sicherheit:** Übertragen wird nur mit SMB 3 und Verschlüsselung, die Dateien sind schon vorher verschlüsselt. Das
  Passwort liegt nur für root lesbar auf dem Server und wird nie wieder angezeigt; für ein anderes NAS oder einen
  anderen Benutzer muss es neu eingegeben werden. Einrichten dürfen nur Superadmins nach erneuter Bestätigung.
- **Auf der Kommandozeile:** `app/scripts/backup-target.sh`. restic und S3 funktionieren wie bisher.
- Ist nur die externe Kopie fehlgeschlagen, läuft ein Update weiter. `backup.sh` endet dann mit Rückgabewert 3.
- **Bestehende Installationen:** nach dem Update einmal `bash install/install.sh` als root ausführen. Erst dann
  kennt der Dienst auf dem Server die neue Funktion; der Dialog weist darauf hin.
- Tests: `test/backup-target.test.ts`, `app/tests/backup-target.sh`, `app/tests/backup-target-samba.sh` (echter
  Samba-Server in der CI).

## 14.12.2026 – Passkeys: verständlicher Hinweis bei falscher Adresse

- Passkeys gelten nur für die eingestellte Adresse. Wer das Ticketsystem über die IP-Adresse des Servers öffnet,
  sieht jetzt einen Hinweis mit Knopf zur richtigen Adresse. Bisher brach „Mit Passkey bestätigen“ mit der Meldung
  `'rp.id' cannot be used with the current origin` ab. Das gilt auch beim Hinzufügen eines Passkeys.
- **Nach einem Adresswechsel:** Passt kein vorhandener Passkey, lässt sich bei der Anmeldung nach dem
  Authenticator-Code ein neuer einrichten. Bei Passkey-Pflicht half bisher nur ein Wiederherstellungscode.
- Meldungen des Browsers zu Passkeys erscheinen verständlich und in der eingestellten Sprache. Lehnt der Server
  die Passkey-Pflicht ab, nennt die Oberfläche den Grund.

## 14.12.2026 – Gültiges Zertifikat für rein interne Server, Bedienfehler behoben, Vorschau vor dem Speichern

- **Let’s Encrypt ohne Zugriff aus dem Internet:** Neue Auswahl unter Systemeinstellungen › Adresse & HTTPS.
  Bestätigt wird die Domain über einen DNS-Eintrag (DNS-01) bei Cloudflare. Das Ticketsystem legt ihn an, löscht
  ihn wieder und erneuert das Zertifikat selbst. Alle Geräte zeigen die Seite ohne Warnung.
  - Vor dem Speichern wird geprüft, ob das Cloudflare-Token gilt und zur Domain passt.
  - Das Token wird mit der KEK verschlüsselt gespeichert und nie wieder angezeigt. Im Klartext liegt es nur im
    Arbeitsspeicher des Containers. Eine KEK-Rotation verschlüsselt es neu; wird ein anderes Zertifikat gewählt,
    wird es gelöscht.
  - Geprüft wird über öffentliche Nameserver (1.1.1.1 und 1.0.0.1), damit das interne DNS nicht stört.
  - Caddy enthält dafür zusätzlich `caddy-dns/cloudflare v0.2.4`.
- **Anleitungen per Knopf:** Zertifikat mit certbot holen (jeder DNS-Anbieter) und Cloudflare-Token anlegen. Die
  Befehle enthalten die eingetragene Adresse und lassen sich kopieren.
- **Auswahllisten** öffnen direkt am Feld, auch nach oben. Kurze Listen schwebten bisher weit darüber.
- **Todo-Liste:** Das Symbol in der Kopfleiste wird immer geladen.
- **Lösungsfristen:** Neue Standorte lassen sich wieder hinzufügen (Vorgabe: Montag bis Freitag).
- **Dialoge** werden bei jedem Öffnen neu aufgebaut. Nach einer Passwortbestätigung blieben deren Knöpfe ohne
  Funktion im nächsten Dialog stehen, zum Beispiel beim Bearbeiten einer Gruppe. Speichern und Schließen liegen
  wieder einheitlich oben.
- **Office-Vorschau** gibt es jetzt auch für noch nicht gespeicherte Dateien (Ticketformular, Chat) und in der
  Wissensdatenbank. Der Server prüft die Datei wie beim Hochladen, wandelt sie abgeschottet in ein PDF um und
  speichert nichts. Nur mit Anmeldung, höchstens 15 MB und 20 Vorschauen in 10 Minuten je Konto.
- **Dateiprüfung:** Word-, PDF- oder Bilddateien ohne erkennbaren passenden Inhalt werden abgelehnt. Bisher wurde
  zum Beispiel reiner Text mit der Endung `.docx` angenommen.

## 13.12.2026 – Weitere Caddy-Abhängigkeiten aus dem vollständigen Image-Scan korrigiert

- `github.com/klauspost/compress v1.20.2`: GHSA-fpmh-frq8-7rj8 (hoher Befund).
- OpenTelemetry-Kern, SDK, Log-SDK und Trace auf `v1.47.0`: GHSA-q7gw-24fr-5p69 und GO-2026-6975.
- `golang.org/x/net v0.64.0`: GO-2026-7051; ersetzt den vorherigen Fix auf `v0.62.0`.
- Die effektiven Ersatzversionen aller sechs betroffenen Module werden im fertigen Binary geprüft.
  Das per Digest fixierte Builder-Image enthält Go 1.27.5, das auch die Standardbibliotheksseite
  von GO-2026-7051 korrigiert. `XCADDY_SETCAP=0` und der Starttest ohne Sonderrechte bleiben aktiv.
- Quellen: https://github.com/klauspost/compress/security/advisories/GHSA-fpmh-frq8-7rj8,
  https://pkg.go.dev/vuln/GO-2026-6974, https://pkg.go.dev/vuln/GO-2026-6975,
  https://pkg.go.dev/vuln/GO-2026-7051.

## 13.12.2026 – MariaDB-Systempakete aktualisieren und beide Images vollständig prüfen

- Das aktuelle MariaDB-Upstream-Image enthält noch veraltete Ubuntu-Pakete, darunter `glibc`
  mit CVE-2026-136270. Ein abgeleitetes Image installiert beim Build die offiziellen Paketupdates
  und prüft `libc6 >= 2.39-0ubuntu8.13` (https://ubuntu.com/security/CVE-2026-136270).
- Installer und Updater bauen das Datenbank-Image ohne Cache; zur Laufzeit bleibt die Datenbank
  vom externen Netz getrennt. Datenvolume, Verschlüsselung, Einstiegspunkt und Container-Rechte bleiben erhalten.
- Der Verschlüsselungs-Integrationstest verwendet ebenfalls das abgeleitete Image; Dependabot
  verfolgt dessen fixierten Basis-Digest. Der Container-Test prüft die installierte glibc-Version.
- Der Image-Scan verwendet für App und MariaDB ausdrücklich dieselbe Schwelle (`high`, nur behebbare
  Funde). Er prüft beide Images auch nach einem Fehler und gibt anschließend einen Fehlercode zurück.

## 13.12.2026 – Container-Start nach dem Caddy-Build korrigiert

- Das Caddy-Builder-Image aktiviert `XCADDY_SETCAP` standardmäßig. Der neue Build schaltet dies
  explizit aus und prüft, dass das Binary keine Datei-Capabilities trägt. Die zuvor gesetzte
  `cap_net_bind_service` verursachte `spawn EPERM` beim Start im eingeschränkten App-Container.
- Ein echter Starttest im Laufzeit-Image führt Caddy bereits beim Build als Web-Benutzer ohne
  Capabilities und mit `no-new-privs` aus. Der Container-Integrationstest prüft den Start nochmals.
- Die Korrektur von `golang.org/x/net` bleibt enthalten; die Container-Sicherheitsregeln bleiben aktiv.

## 13.12.2026 – Caddy-Abhängigkeit und Image-Sicherheitsprüfung

- Caddy 2.11.9 wird in einer separaten, per Digest fixierten Build-Stufe mit `golang.org/x/net v0.62.0`
  gebaut. Das fertige Upstream-Image enthält noch `v0.60.0`, betroffen von GO-2026-6866
  (https://pkg.go.dev/vuln/GO-2026-6866). Der Build prüft die Ersatzversion im erzeugten Binary.
- Der App-Scan umfasst jetzt auch Caddy ohne Pfadausnahmen. Technische Scannerfehler werden nicht mehr
  als Warnung übergangen. Regressionstests prüfen Erfolg, Schwachstellenfund und Scannerfehler ohne Docker.
- Der tatsächliche Container-Build und Schwachstellenscan müssen in GitHub Actions laufen; lokal wurden
  dafür keine Programme oder Images installiert bzw. heruntergeladen.

## 13.12.2026 – Nur noch zwei Container, Adresse & HTTPS vereinfacht, neue Ordnerstruktur, Fristen in Ortszeit, große Datenbestände, Löschregeln, Updates ab Einrichtung, Outlook entfernt

Ersetzt die Erreichbarkeitsvarianten, den Host-Dienst und die Office-Ansicht vom 30.11.2026.

- **Zwei Container statt bis zu acht:** `app` (Ticketsystem, HTTPS, Office-Vorschau, Virenscanner) und
  `mariadb`. Jeder Dienst in `app` läuft unter einem eigenen Benutzer ohne Sonderrechte. ONLYOFFICE,
  Gotenberg, cloudflared sowie die eigenen Container für Caddy und ClamAV entfallen.
- **Systemeinstellungen › Adresse & HTTPS:** nur noch Adresse, Zertifikat (selbst signiert, Let’s Encrypt
  oder eigenes) und optional die IP-Adresse eines Proxys. Gilt sofort, ohne Neustart, ohne Bestätigungsfrist
  und ohne Host-Dienst. Über die IP-Adresse des Servers bleibt das Ticketsystem immer erreichbar;
  `install/install.sh --reset-address` setzt alles zurück. Das Setup besteht nur noch aus einem Schritt.
- **Behoben:** Das Einschalten von Virenscanner oder Office konnte die ganze Webseite lahmlegen, weil dabei
  App und Webserver neu erstellt wurden. Der Virenscanner startet jetzt im Hintergrund und nur bei
  ausreichend freiem Arbeitsspeicher; alles andere läuft weiter.
- **Office-Dateien** werden als PDF-Vorschau direkt im Browser gezeigt, ohne eigene Adresse und ohne Port.
- **Ordnerstruktur:** Programm unter `app/`, Installation unter `install/`. Das Hauptverzeichnis enthält
  nur noch README, Lizenz und Hinweise.
- **Installer:** nur noch vier Optionen. Fehlt der Schlüssel zu einer vorhandenen Datenbank, bricht er ab,
  statt einen neuen zu erzeugen.
- **Lösungsfristen in Ortszeit:** Geschäftszeiten, Pausen und Feiertage gelten in der Zeitzone des
  Unternehmens, einschließlich Sommer- und Winterzeit. Standorte bekommen je Gruppe eigene Zeitzonen, Zeiten
  und Feiertage. Bisher wurden die Zeiten als UTC gerechnet. Die Fristen offener Tickets werden beim ersten
  Start neu berechnet. Wiederkehrende Tickets und Aufgaben behalten ihre Uhrzeit ebenfalls über die
  Zeitumstellung; nach einem Ausfall entsteht nur ein Ticket statt aller verpassten.
- **Ticketnummern** kommen aus einem gesperrten Zähler. Gleichzeitig angelegte Tickets können keine doppelte
  Nummer mehr bekommen.
- **Große Datenbestände:** Ticketlisten und Archiv laden seitenweise, Rechte prüft schon die Datenbank.
  Beschreibungen werden erst mit dem einzelnen Ticket übertragen. Auswertungen rechnet die Datenbank statt
  der Browser; längere Listen werden nachgeladen.
- **Auswertung je Person** ist standardmäßig aus und wird von einem Superadmin für die Organisation
  eingeschaltet.
- **Aufbewahrung & Löschung** (neu, Systemeinstellungen): Regeln je Kategorie (behalten, anonymisieren,
  löschen), Fristen für Anhänge, archivierte Konten, Kontoanfragen, Benachrichtigungen und Protokolle,
  Löschsperre je Ticket, Vorschau und 24 Stunden Bedenkzeit. Ohne Regel wird wie bisher kein Ticket gelöscht.
- **Sicherung einspielen:** Eine hochgeladene, aber nicht eingespielte Datei wird beim Schließen des Dialogs
  bzw. nach 15 Minuten vom Server entfernt.
- **Sicherheitsprüfung vom 13.12.2026 umgesetzt:**
  - **Office-Vorschau:** aktuelles LibreOffice (Debian 13). Zusätzlich abgeschottet: kein Netzwerk, Schreiben
    nur im eigenen Arbeitsverzeichnis, feste Grenzen für Rechenzeit und Speicher (R-33).
  - **Updates:** Dauerhaft aktivierte Updates gibt es nur noch für signierte Versionen. Der Server hinterlegt
    den mitgelieferten Signaturschlüssel und nimmt danach nichts anderes an; ohne Schlüssel warnt die
    Oberfläche, und root gibt jedes Update frei. Auch das manuelle Update prüft die Signatur (R-32, R-14).
  - **Selbst signiertes Zertifikat:** Das Stammzertifikat gilt nur noch für die Adressen des Ticketsystems,
    sein Schlüssel wird verworfen. **Nach dem Update auf den Arbeitsplätzen das bisherige Stammzertifikat
    entfernen und das neue einrichten** (R-35).
  - **Sicherung in der Oberfläche:** Die Passphrase erzeugt der Server und zeigt sie einmal an; stärkere
    Schlüsselableitung. Erstellen, Hochladen und Einspielen arbeiten mit Dateien statt im Arbeitsspeicher
    (R-37). Der persönliche Datenexport wird ebenfalls stückweise übertragen.
  - **Pakete aktualisiert** (u. a. fastify), npm aus dem Laufzeit-Image entfernt (R-34, R-36). Die CI prüft das
    fertige Image bei jeder Änderung und wöchentlich auf bekannte Lücken.
  - **Virenscanner** ist im Setup vorausgewählt.
  - **Behoben:** Bei eingeschaltetem Virenscanner wurde jede Datei abgelehnt, weil das Ende der Antwort von
    ClamAV nicht richtig gelesen wurde.
  - **Kontaktdaten:** Ohne eigene Auswahl sehen Admins nur E-Mail, Telefon und Abteilung.
  - **Systemprotokoll:** Ereignisse bleiben mindestens 365 Tage; kürzere Einstellungen werden angehoben.
  - **Vorschau großer Uploads** liest jetzt die gespeicherten Teilstücke statt nur deren Verzeichnis.
  - **Hochladen einer Sicherung:** Der Dateipfad kommt nur noch vom Server. Bisher konnte ein Superadmin über eine
    selbst gebaute Anfrage einen anderen Pfad angeben; eine für die App beschreibbare Datei ließ sich so löschen.
  - **Interne Abfragen prüfen das Zertifikat:** Zustandsabfrage und Zertifikatsanzeige bauen keine ungeprüfte
    TLS-Verbindung mehr auf. Die Zustandsabfrage läuft als App-Benutzer statt als root.
  - **Startprogramm:** startet keine Shell mehr; jedes Programm bekommt seine Argumente einzeln.
- **Standarddesign:** Unter Systemeinstellungen › Allgemein lässt sich festlegen, ob das Ticketsystem zunächst hell
  oder dunkel erscheint. Es gilt auf der Anmeldeseite und für alle ohne eigene Auswahl.
- **Setup-Seite:** neues Hintergrundbild, 160 KB statt 2,5 MB.
- **Updates ab der Ersteinrichtung:** Das Setup fragt, ob Updates aktiviert werden. Dann genügt in der
  Oberfläche ein Klick auf „Jetzt aktualisieren“, ohne Freigabe auf dem Server. Voreinstellung ist
  „deaktiviert“. Auf dem Server schaltet `online-updates.sh enable --always` sie dauerhaft ein; die
  Oberfläche kann sie nach der Einrichtung nur noch ausschalten.
- **Outlook vollständig entfernt:** Kalenderanbindung, Tickettermine, Einstellungen, Routen und Texte.
  Gespeicherte Zugangsdaten und Tokens werden beim ersten Start nach dem Update gelöscht.
- **Code aufgeteilt:** Adminbereich, API-Aufrufe, Sprachtexte, Stylesheet sowie Ticket- und Benutzer-Routen
  bestehen aus kleinen Dateien je Bereich statt weniger sehr großer. Nicht mehr genutzte Browser-Bibliotheken
  (mammoth, xlsx, jszip) sind entfernt.
- **Prüfung Oberfläche gegen Server:** Ein Test vergleicht jeden API-Aufruf der Oberfläche mit den Routen und
  findet Syntaxfehler, fehlende Importe und fehlende Texte.
- **Weniger Übertragung:** Browser laden Skripte und Stylesheet nur neu, wenn sie sich geändert haben.
- **Entfernt:** `POST /api/v2/mail/send` (wurde von der Oberfläche nicht verwendet).

## 30.11.2026 – Ein Installationsbefehl, Erreichbarkeit im Setup, Office ohne eigene Domain, nur HTTPS, Sicherungen für jede Installation

- **Nur HTTPS:** Caddy öffnet keinen Port 80 mehr und leitet nichts von `http://` weiter; Compose
  veröffentlicht nur den HTTPS-Port, der Installer öffnet in der Firewall nur ihn (und ggf. den
  Office-Port). Let’s Encrypt prüft per TLS-ALPN-01 über Port 443 (keine HTTP-Challenge), deshalb ist
  mit Let’s Encrypt nur Port 443 möglich. Die Option `--http-port` und das Feld „HTTP-Port“ entfallen.
  Auch hinter Reverse Proxy und Zero-Trust-Tunnel läuft die Verbindung zum Server per HTTPS: Caddy
  nutzt dort ein Zertifikat der internen CA, Proxy bzw. Tunnel prüfen es (nginx-Beispiel im Formular,
  Tunnel-Route `https://caddy:443` mit „Origin Server Name“ und „CA Pool“ `/etc/ticket-system/ca.crt`).
  Die interne Prüfung des Installers läuft ebenfalls per HTTPS mit CA und Namen. Die CA liegt jetzt
  unter `app/config/tls/ca/ca.crt`.
- **Sicherungen für jede Installation und Version** (Systemeinstellungen › Info & Updates):
  - Neues Format 2: Die Datenschlüssel liegen im verschlüsselten Inhalt bei und werden beim
    Einspielen mit dem Hauptschlüssel der Zielinstallation neu umhüllt; alle verschlüsselten Felder
    werden für die Zielinstallation umgeschlüsselt, Verweise auf die Installation umgeschrieben
    (`domain/backupRestore.ts`).
  - Ältere Versionen werden wie bei einem Update angepasst, neuere abgelehnt. Nach dem Hochladen
    zeigt die Oberfläche Version und Herkunft; bei Abweichungen wird erst nach ausdrücklicher
    Bestätigung eingespielt (auch serverseitig geprüft). Danach nennt sie, was angepasst wurde.
  - Die Passphrase muss beim Erstellen stark sein (nicht nur 16 Zeichen); die Oberfläche kann eine
    sichere erzeugen. Der Ersteller steht nicht mehr unverschlüsselt im Dateikopf.
  - Nach dem Einspielen wird der Fortschritt der Neuverschlüsselung zurückgesetzt. Vorher konnte er
    als „fertig“ stehen bleiben, und alte Schlüsselversionen, die die eingespielten Daten noch
    brauchten, hätten entfernt werden können.
  - 2FA-Wiederherstellungscodes gelten ab jetzt auch nach dem Einspielen in eine andere Installation.
  - Die ausstehende 2FA-Neueinrichtung (`users.totp_pending_secret_enc`) wird jetzt von Rotation und
    Umschlüsselung erfasst.
  - Sicherungen von vor dem 30.11.2026 lassen sich weiterhin in derselben Installation einspielen.
  - Tests: `app/tests/mariadb-backup-portability.mjs` (echte MariaDB, zwei Installationen mit
    eigenem Hauptschlüssel, ältere/neuere Version, altes Format), `test/backup-restore.test.ts`,
    `test/version.test.ts`.

- **Ein Befehl:** Das README nennt nur noch einen Installationsbefehl. Der Installer richtet das
  Ticketsystem lokal über die IP ein; alles Weitere passiert im Setup im Browser. Signiertes Release,
  Installer-Optionen und Proxy-/Tunnel-Details stehen in `docs/OPERATIONS.md`.
- **Erreichbarkeit im Setup und unter Domain & HTTPS** (neuer Setup-Schritt, gemeinsames Formular
  `js/web-access-form.js`), mit wählbarem HTTPS-Port:
  - lokal über die IP-Adresse
  - eigener DNS-Name mit herunterladbarer CA
  - eigener DNS-Name mit hochgeladenem Zertifikat
  - Name im Ticketsystem `name.local` per mDNS
  - öffentlich über die Firmen-Firewall (NAT, Reverse Proxy/WAF oder Zero-Trust-Tunnel)
  - öffentlich im Internet mit Let’s Encrypt
  
  Alle lokalen Varianten funktionieren ohne Internet.
- **Der Server stellt selbst um:** Der neue Host-Dienst `ops/host-web` (systemd, gleiche Bauweise
  wie der Updater) nimmt nur geprüfte Werte an, keine Pfade, Befehle oder freien Text. Er sichert
  den Stand und ruft `install.sh --web-only` auf. Schlägt etwas fehl, stellt er sofort zurück. Wird
  die neue Adresse nicht innerhalb von 10 Minuten über sich selbst bestätigt (Link mit einmaligem
  Code), stellt ein Zeitgeber automatisch zurück. Berechtigung: Superadmin mit Passwort und 2FA,
  im Setup das Setup-Token.
- **Eigenes Zertifikat** (`--tls=custom`): Kette und unverschlüsselter Schlüssel als PEM. Geprüft
  werden Format, Ablauf, Name bzw. IP und ob der Schlüssel passt, in der App (`node:crypto`) und auf
  dem Server (openssl). Der Server prüft die Webseite danach gegen genau diesen öffentlichen
  Schlüssel (Pinning).
- **Office ohne eigene Domain:** Die Office-Ansicht läuft standardmäßig über einen eigenen Port
  derselben Adresse. Das ist eine eigene Herkunft wie bei einer Subdomain, nur ohne zweiten
  DNS-Eintrag und mit demselben Zertifikat. Damit geht Office auch mit IP und `name.local`. Hinter
  Proxy und Tunnel bleibt die Subdomain. Office und Virenscan lassen sich im Setup bzw. unter
  Domain & HTTPS ein- und ausschalten. Fehlt die CA auf dem Arbeitsplatz, zeigt die Office-Seite
  einen Hinweis mit Download.
- **CA-Zertifikat:** Das öffentliche CA-Zertifikat liegt zum Download unter `/ticket-system-ca.crt`.
  Den Fingerabdruck zeigen Setup und Systemeinstellungen an.
- **Tests:**
  - `app/tests/host-web.sh`: ungültige Anfragen, Ports, Bestätigen, Zurückstellen, Rückfall bei
    Fehlern, Geheimnisse nur als Dateien
  - Erweiterungen in `app/tests/web-tls.sh`: eigenes Zertifikat, Office über Port oder Subdomain,
    Wiederherstellung nach fehlgeschlagener Prüfung
  - `app/server/test/web-access.test.ts`: Schema je Variante, Zertifikatsprüfung, Rechte, Step-up,
    Bestätigung nur über die neue Adresse, CA-Download, Setup-Status nur mit Token
  
  Echte Caddy-Prüfung aller Kombinationen und Gegenproben für alle Sicherungen.

## 30.11.2026 – Online-Updates: Freigabe je Update, danach automatisch gesperrt

- **Neuer Ablauf:** Updates sind standardmäßig gesperrt. Root gibt jedes Update einzeln auf dem
  Server frei (`bash <Installationsverzeichnis>/app/scripts/online-updates.sh enable`). Beim ersten Mal wird
  dabei der Update-Dienst eingerichtet. Der Befehl holt den neuen Stand, zeigt Version, Änderungen
  und Prüfsummen und fragt nach einer Bestätigung. Ohne Terminal geht das mit `--commit=<hash>`.
  Danach wird das Update in der Oberfläche mit „Jetzt aktualisieren“ eingespielt.
- **Automatische Sperre:** Die Freigabe nennt genau einen Commit und gilt für einen Lauf, höchstens
  24 Stunden (`/etc/ticket-system-updater/armed`, nur root). Der Host-Updater verbraucht sie beim
  Start, auch wenn das Update scheitert. Ohne Freigabe meldet der Dienst nur den Stand.
  „Erneut ausrollen“ und „Zurücksetzen“ brauchen ebenfalls eine Freigabe.
- **Prüfsummen:** Vor jeder Freigabe und vor jedem Lauf werden alle Dateien des Ziel-Commits direkt
  aus Git per SHA-256 gegen `install-manifest.sha256` geprüft, einschließlich der Dateiliste.
  Eingespielt wird nur der freigegebene Commit, nur von `origin/main` und nur als Fast-Forward.
- **Signatur optional:** Updates funktionieren jetzt auch ohne GPG-Signatur. Vorher lehnte der
  Updater jedes unsignierte Update ab. Ist ein Schlüssel hinterlegt (`enable --key=…` oder
  Installation über einen signierten Release-Tag), bleibt die Signatur Pflicht.
- **Oberfläche:** „Neue Version verfügbar“ mit „Was ist neu?“, dazu der Freigabe-Befehl mit
  absolutem Pfad. Mit Freigabe erscheint „Update freigegeben bis …“ und „Jetzt aktualisieren“. Der
  Hinweis auf die Prüfung (Prüfsummen bzw. Signatur) wird angezeigt. Die Anleitung ist neu
  geschrieben.
- **Manuelles Update:** `app/scripts/verify-and-pull.sh` nutzt dieselbe Prüfung: Änderungen zeigen,
  Prüfsummen prüfen, Signatur nur bei hinterlegtem Schlüssel, Übernahme nach Bestätigung des Commits.
- **Installer:** `ONLINE_UPDATES=true|false` ersetzt `UPDATE_ALLOW_MAIN_DEPLOY`; der alte Wert wird
  übernommen. `--enable-updates` richtet nur den Dienst ein, die Freigabe bleibt ein eigener Schritt.
- **Tests:** Freigabe (Commit-Pinning, einmalig, Ablauf, kaputte Freigabe), manipulierte Datei,
  Datei außerhalb des Manifests, Signatur Pflicht bei hinterlegtem Schlüssel, manuelles Update,
  Statusroute und Ablehnung ohne Freigabe in der App. Gegenprobe: Ohne Verbrauch, Ablaufprüfung,
  Commit-Pinning, Hash-, Dateilisten- oder Signaturprüfung schlagen die Tests fehl.

## 29.11.2026 – Wissensdatenbank: mehrere Kategorien, sichtbare Anhänge und Lösungen; Tab und Enter

- **Mehrere Kategorien je Wissensartikel:** neue Tabelle `kb_article_categories` (Reihenfolge, erste
  Kategorie zusätzlich in `kb_articles.category`, ältere Artikel behalten ihre Kategorie). API nimmt
  `categories` (höchstens 20, nur bekannte, ohne Doppelte) an. Editor und Artikelansicht mit
  Mehrfachauswahl; Filter, Zähler, Suche und Kacheln berücksichtigen alle Kategorien. Wird eine eigene
  Kategorie gelöscht, rückt bei betroffenen Artikeln die nächste nach.
- **Anhänge im Artikel-Editor waren unsichtbar:** Die Listen nutzten `.file-preview`, das im CSS
  ausgeblendet ist. Das betraf auch die einem Ticket zugeordneten Lösungen (nur die Anzahl war zu
  sehen, öffnen ging nicht), die Liste eigener Kategorien und Anhänge in Genehmigungen. Alle werden
  jetzt angezeigt; zugeordnete Lösungen öffnen sich per Klick. Die Überschrift behält ihr Symbol.
- Abzeichen „Neu“/„Aktualisiert“ in der Wissensdatenbank: gleiche Höhe wie die Kategorie, Schrift mittig.
- **Tab in Listen:** In Textfeldern rückt Tab Listenpunkte (`- `, `1. `) ein, Umschalt+Tab aus – auch
  für mehrere markierte Zeilen; in Editoren mit Formatierung ebenso für Aufzählungen. Außerhalb von
  Listen bleibt Tab der Feldwechsel. Die Darstellung zeigt eingerückte Punkte als Unterliste.
- **Enter bestätigt Dialoge:** In einzeiligen Feldern eines Dialogs löst Enter die Hauptaktion aus
  (Speichern bzw. hervorgehobene Schaltfläche). Ausgenommen sind Suchfelder, Auswahllisten, Formulare
  mit eigener Absendung und Felder mit eigener Enter-Logik; vorhandene Enter-Handler setzen jetzt
  `preventDefault`, damit nichts doppelt ausgelöst wird. Fokussierbare Elemente mit Button-Rolle
  reagieren ebenfalls auf Enter.
- Tests: mehrere Kategorien (Anlegen, Ersetzen, Anzeigen, Löschen einer Kategorie), Einrücken und
  verschachtelte Listen, CSS-Regressionstest für die sichtbaren Listen.
- **Server-Befehle in der Oberfläche funktionierten nicht überall:** Info & Updates zeigte
  `sudo bash app/scripts/online-updates.sh …` – relativ zum Installationsverzeichnis und mit `sudo`, das auf
  Servern mit root-Anmeldung oft fehlt. Der Installer meldet jetzt das Installationsverzeichnis
  (`HOST_INSTALL_DIR`, nur einfache absolute Pfade, sonst Standard `/opt/ticket-system`). Die
  Oberfläche zeigt alle Server-Befehle mit absolutem Pfad und ohne `sudo` – auch Sicherungsschlüssel,
  Wiederherstellungs-Kit und die Domain-Anleitung. `app/scripts/online-updates.sh` nennt in Hilfe und
  Meldungen ebenfalls den absoluten Pfad. README und Betriebsdoku entsprechend. Tests: Pfadprüfung,
  Statusroute liefert das Verzeichnis nur an Superadmins.

## 23.11.2026 – Reverse Proxy und Zero-Trust-Tunnel, Firmenlogo bis 200 MB, Popups und Einstellungsfenster

- **Domain & HTTPS** kennt drei Anbindungen: direkt (wie bisher), hinter einem Reverse Proxy oder über
  einen Cloudflare-Zero-Trust-Tunnel. Die Seite erzeugt dazu Anleitung und Befehl (inkl. Nginx-Beispiel,
  Nginx Proxy Manager, Tunnel-Hostnamen) und zeigt die aktuelle Anbindung an (`webMode` in
  `/api/v2/system/info`).
- Installer: `--web-mode=direct|proxy|tunnel`, `--trusted-proxy=<IPv4 bzw. Netz /16–/32 | local>`,
  `--http-port=…`, `--tunnel-token-file=…`. Caddy lädt die Site-Blöcke jetzt aus
  `app/docker/caddy-modes/` (`direct` bzw. `proxy`, jeweils auch für die Office-Subdomain). Im
  Proxy-/Tunnel-Betrieb nimmt Caddy nur Verbindungen vom eingetragenen Absender an, trennt alle anderen,
  übernimmt die Client-Adresse nur von dort und von rechts gelesen (`trusted_proxies_strict`) und
  meldet der App immer HTTPS. Mit echtem Caddy geprüft: gefälschte `X-Forwarded-For`-Einträge
  wirken nicht, fremde Absender werden getrennt, `/health` und interne Office-Pfade bleiben gesperrt.
- Neuer optionaler Dienst `cloudflared` (Profil `tunnel`, Version per Digest fixiert): keine
  Capabilities, schreibgeschützt, eigenes Netz für den ausgehenden Weg, Token als 0400-Datei statt als
  Argument oder Umgebungsvariable. Im Tunnel-Betrieb bindet Caddy nur noch an `127.0.0.1` und der
  Installer öffnet keine Firewall-Ports; hinter einem Proxy gibt er die passende, auf den Proxy
  beschränkte Firewall-Regel aus. Der Host-Updater startet Caddy auch bei Änderungen in
  `caddy-modes/` neu und zieht `cloudflared` bei Updates mit.
- **Firmenlogo bis 200 MB:** Das Logo liegt nicht mehr als Base64-Text in den Einstellungen (die jede
  Seite lädt, bisher max. ~650 KB), sondern läuft über den verschlüsselten, gestückelten Upload
  (`purpose: company_logo`, inkl. Virenscan und Kontingenten) und wird über `GET /api/v2/branding/logo`
  gestreamt (nur angemeldet, `inline`, `sandbox`-CSP, Cache je Logo-Version). Nur echte PNG-/JPEG-Bilder
  (Signatur wird geprüft); hochladen darf, wer die Unternehmenseinstellungen ändern darf. Beim Speichern
  wird nur ein fertig geprüfter Logo-Upload angenommen, das ersetzte Logo gelöscht; nie gespeicherte
  Logos werden nach einem Tag verworfen. Logo-URLs und Data-URLs werden nicht mehr angenommen.
- Popups öffnen sich immer über dem aktuell obersten (z. B. „Neue Kategorie“ aus den
  Systemeinstellungen) – zentral für alle Dialoge, unabhängig davon, wie sie erzeugt werden.
- Systemeinstellungen: fester Rahmen, Navigation und Inhalt nutzen die volle Höhe und scrollen getrennt.
- Tests: Logo-Upload, -Auslieferung und -Übernahme (sechs neue Tests), Installer-Betriebsarten,
  Token-Ablage und Tunnel-Umschaltung in `app/tests/web-tls.sh`.

## 22.11.2026 – CodeQL #19 (Resource exhaustion) in den Systemeinstellungen

- Die Längenprüfung der Ticketnummern erzeugte ihre Beispielnummer per `'9'.repeat(Stellenzahl)`. Die
  Stellenzahl stammte aus der zusammengeführten Konfiguration; ein gespeicherter, nicht erneut geprüfter
  Wert konnte so eine beliebig große Zeichenkette erzwingen (bei 1e9: Abbruch mit 500). Jetzt wird die
  Stellenzahl wie in `buildTicketNumber` auf 6–12 begrenzt und die Zahl berechnet (`10 ** n - 1`).
- Regressionstest mit manipulierter Stellenzahl und weiterhin erkannter zu langer Ticketnummer;
  er schlägt mit dem alten Code fehl.

## 22.11.2026 – Abhängigkeiten aktualisiert (Dependabot #17–#22)

- Laufzeit: `@simplewebauthn/server` 14.1.0, `jose` 6.2.17, `nodemailer` 10.5.0, `sanitize-html` 2.18.2
  (weiter exakt fixiert). Test: `vitest` 5.1.1. Node-Basisimage `node:26-bookworm-slim` auf den aktuellen
  Multi-Arch-Digest `5df79989…` (Node 26.13.1).
- Lockfile lokal mit genau diesen Versionen neu aufgelöst (ohne die `peer`-Markierungen einer anderen
  npm-Version aus den Dependabot-Branches); alle geänderten Pakete mit geprüften Registry-Signaturen.

## 06.11.2026 – Domain & HTTPS, Pausen in Geschäftszeiten, Aufgabenfenster

- Systemeinstellungen › **Domain & HTTPS** (nur Superadmins): zeigt Portal-Adresse, Zertifikatsart und
  Office-Oberfläche und erzeugt aus Domain, Erreichbarkeit (öffentlich/intern), ACME-E-Mail und optionaler
  Office-Subdomain eine Anleitung: DNS-Einträge, Ports, Installer-Befehl, Verteilung des Stammzertifikats
  bei internem Zertifikat sowie Hinweise zu Passkeys und Outlook. Die Oberfläche ändert nichts am Server;
  Eingaben werden wie im Installer geprüft, der Befehl enthält keine Shell-Sonderzeichen. Neu dafür:
  `TLS_MODE` wird an die App durchgereicht, `/api/v2/system/info` liefert `tlsMode` und `officeUrl`.
- Geschäftszeiten: je Tag eine optionale Pause (z. B. Mittag), in der die Lösungsfrist nicht läuft.
  Server (`sla.ts`) und Anzeige rechnen nach derselben Regel; der Server lehnt halbe oder außerhalb der
  Geschäftszeit liegende Pausen ab. Sechs neue Tests.
- Schwebendes Aufgabenfenster mit deckendem Glas-Hintergrund und Weichzeichner.

## 06.11.2026 – Zeitraum bei erfasster Zeit

- Zeiteinträge speichern Beginn und Ende (`started_at`/`ended_at` in `ticket_time_entries` und
  `admin_todo_time_entries`). Beim Timer ist das der gemessene Zeitraum; eine angepasste Dauer ändert ihn nicht.
- Manuelle Erfassung im Ticket: optional Datum und Uhrzeit des Beginns, sonst endet der Eintrag jetzt.
  Der Server lehnt Zeiträume ab, die in der Zukunft enden oder mehr als ein Jahr zurückliegen (`invalid_period`).
- Ticket, Druckansicht und Zeitverlauf der Aufgaben zeigen den Zeitraum, z. B. „06.11.2026 18:49 – 18:50“.
  Ältere Einträge ohne Zeitraum zeigen weiter den Erfassungszeitpunkt. Datenexport enthält beide Felder.

## 05.11.2026 – CI: Fremdschlüsselplanung vor neuen Spalten

- Ursache von `Unknown column 'c.todo_id' in 'WHERE'` beseitigt: Der Schema-Planer prüft
  verwaiste Zeilen nur, wenn Quell- und Zielspalten bereits im eingelesenen Schema existieren.
  Neue Fremdschlüssel werden weiterhin nach Tabellen und Spalten angelegt und durch MariaDB geprüft.
- Fünf Regressionstests decken fehlende Quell-/Zielspalten, vorhandene verwaiste Werte sowie
  Neuinstallationen ab. Zwei davon reproduzierten den Fehler vor der Korrektur.
- Der echte MariaDB-CI-Test prüft ausdrücklich Spalten-/Fremdschlüssel-Reihenfolge und das
  Vorhandensein des Todo-Fremdschlüssels nach Abgleich und Neuinstallation.

## 05.11.2026 – Status bei Zuordnung zu einer Großstörung

- Der Server übernimmt bei der Zuordnung den aktuellen Status der Großstörung auch für normale
  Benutzerkonten. Verbindung, Status und Protokoll werden gemeinsam in einer Transaktion gespeichert.
- Warte-/Abschlusszeitpunkte werden konsistent gesetzt; private Texte der Großstörung werden nicht
  kopiert. Erneute identische Zuordnung setzt weder die Wartefrist zurück noch verdoppelt sie den Verlauf.
- Der Admin-Bereich benötigt keinen zusätzlichen Status-PATCH. Der Benutzerbereich zeigt eine
  fehlgeschlagene Zuordnung ausdrücklich an, statt nur eine allgemeine Erfolgsmeldung auszugeben.
- Zehn Regressionstests prüfen aktive Statuswerte, Wiederholung, Zugriffsgrenzen, Zeitstempel und Rollback.

## 05.11.2026 – Wissensartikel, Suchfunktionen und Datenschutz

- Neue Wissensartikel zeigen gewählte Anhänge in einem eigenen Bereich mit Anzahl und Entfernen.
- Wissensdatenbankrechte verstehen JSON-Text und dekodierte Objekte. Zugeordnete Lösungen werden
  mit Anzahl angezeigt; Ladefehler erscheinen als Fehler statt als vermeintlich leere Liste.
- Ticketprotokoll mit Suche nach Person, Aktion, Details und Datum. Kategorie-F&A immer mit Suche.
- Auswertungen mit 7-/30-/90-/365-Tage-Fenstern, aktuellem/vorherigem Monat, Jahr, Gesamtzeitraum
  und freien Von-/Bis-Daten. Der letzte Kalendertag ist vollständig enthalten; nachfolgende Daten
  sind ausgeschlossen. Das neue Browsermodul ist auch im Server-Assetverzeichnis registriert.
- Todo-Optionen öffnen ein eigenes Editorfenster. Das Formular wird beim Schließen zurückgelegt,
  damit Optionen, Bearbeiten und Wiederholungsregeln auch beim erneuten Öffnen funktionieren.
- Kategorien-/Gruppen-Querverweise holen Ziel- und Editorfenster in beide Richtungen nach vorn.
  Gruppenmitglieder mit Suche und kompakter, begrenzter Scroll-Liste; Auswahl bleibt beim Filtern erhalten.
- Persönlicher Export umfasst eigene Todo-Zeiten und entschlüsselte Tätigkeitsnotizen.
  Diagnosen enthalten keine URL-Abfrageparameter, SQL-/Fehlertexte oder Kontoidentifikatoren;
  Docker-Diagnosen werden pro Dienst größenbegrenzt rotiert.
- Datenschutzdokumentation beschreibt Verschlüsselung, technische Fristen und Betreiberpflichten.
  Kein pauschales Konformitätsversprechen für alle Länder oder Einsatzbereiche.
- Typecheck, Build, 618 Tests erfolgreich (ein Test übersprungen), 23 JS-Dateien syntaktisch geprüft.
  Formulartests verwenden DOM-Testersatz; kein neuer visueller Browser-/Docker-Gesamttest.

## 05.11.2026 – Formulare, Gruppen und Todo-Zeiterfassung

- Kategorie beim Anlegen von Benutzer- und Admin-Tickets unter die Anhänge verschoben.
- Auswahllisten dürfen nach oben ausweichen; schwebende Personenmenüs und Mehrfachauswahlen
  werden aus dem scrollbaren Dialog gelöst. Kalender berücksichtigen die verfügbare Fenstergröße.
- Kontaktkarte verbreitert, Todo-Hintergrund stärker abgedunkelt und weichgezeichnet,
  Arbeitszeiten kompakter und Einschätzungen zu Auswirkung/Dringlichkeit dezenter gestaltet.
- Untergruppen einzeln aufklappbar; Benutzerlisten zeigen zunächst zwei Gruppen und einen
  aufklappbaren Rest. Rechte in der Benutzerzusammenfassung nach Bereichen getrennt.
- Überlaufende Gruppenaktionen umbrechen; Systemeinstellungen nutzen ihre Inhaltsbreite,
  Board-Spalten richten ihre Höhe nach dem tatsächlichen Platz unter der Werkzeugleiste.
- Teilaufgaben per Enter erstellen, Fehler beim Speichern anzeigen und danach die eigene
  Person wieder vorauswählen. Doppelte Button-ID zwischen Ticket und Todo-Liste beseitigt.
- Todo-Zeiterfassung: Play/Stop je Aufgabe; Teilaufgaben verwenden die Ticket-Zeiterfassung,
  eigene Todos erhalten eigene, verschlüsselt dokumentierte Zeiteinträge samt Verlaufsansicht.
  Pro Admin ist insgesamt nur ein Timer aktiv; Mitgliedschaft und Sichtbarkeit werden geprüft.
- Genehmigungsrechte und Benutzerprofil unterstützen JSON-Text und vom Treiber dekodierte
  Objekte; nicht berechtigte Konten erhalten keinen ausführbaren Anfordern-Button.
- Typecheck, Build und 610 Tests erfolgreich (ein Test übersprungen); 22 JS-Dateien syntaktisch
  geprüft. Browserkontrolle vom Computer-Use-Werkzeug abgebrochen; kein visueller Gesamtnachweis
  und kein vollständiger Neuinstallationstest mit Docker/MariaDB in diesem lokalen Lauf.

## 04.11.2026 – HTTPS und LAN-Domains

- Explizite TLS-Auswahl mit `--tls=internal|acme|auto`; bestehende Ports, Bind-Adresse
  und TLS-Auswahl bleiben beim erneuten Konfigurieren erhalten.
- `--web-only` repariert die bestehende Domain-/Webkonfiguration mit vorheriger Sicherung
  und Caddy-Validierung, ohne Image-Build oder Datenbankabgleich.
- Lokale Webprüfung mit passendem Hostnamen/SNI und CA-Prüfung, öffentliche interne CA
  zum Einrichten des Client-Vertrauens exportiert; keine unsichere TLS-Ausweichlösung.
- Bootstrap bricht bei lokalen Quellcodeänderungen ab, statt sie per Reset zu löschen.
- LAN-Anleitung, Prüfgrenzen und Shell-Regressionsprüfung ergänzt; Manifestgenerator
  erhält die Argumente der Installationsbefehle beim Aktualisieren der Prüfsummen.

## 04.11.2026 – Ticketformular, F&A, Kontaktdaten, Rechte, Aufgaben, Wissensdatenbank, Online-Updates

### Board und Ticketformular
- Board-Leiste neu: Suche links, Arbeitsansichten in einer Zeile daneben, „Neues Ticket“ und
  „Störung erstellen“ rechts in der Bannerzeile (vorher zerfiel die Leiste in ein Raster mitten in der Seite).
- Benutzer-Dashboard: Kategorie, Betreff, Beschreibung und die Dringlichkeitsangabe sind Pflichtfelder
  (markiert, fehlende Felder werden hervorgehoben); keine Kategorie ist mehr vorausgewählt. Der Server
  verlangt für Benutzer eine bestehende, aktive Kategorie. Dasselbe gilt für „Neues Ticket“ im Admin-Bereich.
- Systemeinstellungen › Ticketformular: Variante „Wer ist betroffen? / Wie dringend?“ oder direkte
  Priorität (Niedrig/Normal/Hoch). Auswirkung und Dringlichkeit werden als eigene Felder gespeichert,
  die Priorität rechnet der Server daraus; im Ticket erscheinen sie deutlich hervorgehoben (Stufe 1–3).

### Themenleiste und F&A
- Je Kategorie „In der Themenleiste anzeigen“; die ganze Leiste lässt sich ausblenden.
- Jede Kachel öffnet zuerst eine F&A-Seite mit schnellen Tipps (Suche ab sechs Einträgen), darunter
  „Ticket erstellen“ mit vorausgewählter Kategorie. Pflege über den Stift an der Kachel oder in den
  Systemeinstellungen (Rechte „Kategorien“ oder „Tipps (F&A) pflegen“); reiner Text mit einfachem Markdown.

### Kategorien und Gruppen
- Kategorien liegen jetzt in den Systemeinstellungen (Suche, Gruppenfilter, Schalter für die
  Themenleiste, Tipps). Symbole verlinken von der Kategorie zur Gruppe und von der Gruppe zu ihren Kategorien.
- Ticketnummern: ab fünf Kategorien gibt es eine Suche in den Kategorieformaten.

### Kontaktdaten und Konto
- Im Ticket öffnet der Name ein Menü (Hover, Fokus oder Klick): „Kontaktdaten anzeigen“ oder „Ticket-Historie“.
- Systemeinstellungen › Kontaktdaten & Profile: welche Angaben Admins sehen (Standard, je Gruppe,
  je Admin-Konto); gilt serverseitig für Kontaktkarte und Personenverzeichnis. Superadmins und die
  Benutzerverwaltung sehen alles.
- Konto in den persönlichen Einstellungen als kompakte Übersicht wie beim Anlegen eines Kontos; jedes
  Feld (auch Gebäude, Raum, Arbeitszeiten, Erreichbarkeit …) einzeln für die Selbstverwaltung freigebbar.
  Der Server übernimmt nur freigegebene Teile des Profils und verwirft nie gespeicherte Angaben.

### Rechte
- Rechte in vier Gruppen mit Sammel-Häkchen: Verwaltung, Funktionen, Module, Systemeinstellungen.
  Neu: einzelne Einstellungsbereiche (Allgemein, Ticketformular, Kategorien, Unternehmen, Ticketnummern,
  Benachrichtigungen, Lösungsfristen, Genehmigungsworkflow) und „Tipps (F&A) pflegen“. Der Server prüft
  jeden geänderten Einstellungsschlüssel; sicherheitsrelevante Bereiche bleiben Superadmins vorbehalten.
  Kategorien anlegen/ändern verlangt jetzt das Recht „Kategorien“ (vorher jede Admin-Person per API).

### Aufgabenliste
- Schnelleingabe (Enter), Gruppierung nach Fälligkeit (überfällig, heute, demnächst, ohne Datum),
  Zähler an den Reitern, klarere Chips für Ticket und Fälligkeit.
- Als verschiebbares Fenster anheftbar: bleibt über Seitenwechsel sichtbar, Position und Größe werden
  gemerkt, mit Tastatur verschiebbar, einklappbar.

### Wissensdatenbank
- Behoben: Anhänge und zugeordnete Tickets wurden nicht angezeigt (Liste war per CSS ausgeblendet).
- Artikelansicht über die volle Breite: Inhalt, Info-Leiste, Anhänge (mit Größe, Löschen, Ziehen &
  Ablegen), zugeordnete Tickets mit Titel und Status (Zuordnung lösbar). Kategorie mit Suche.
- Editor: Überschriften, Absatz, unterstrichen, durchgestrichen, Code, Zitat, Codeblock, Trennlinie,
  Einzug, Formatierung entfernen, Rückgängig/Wiederholen.

### Systemeinstellungen und Updates
- Schmalere Eingabefelder, Knöpfe für Sicherung erstellen/einspielen auf einer Höhe.
- `sudo bash app/scripts/online-updates.sh enable|disable|status`: Online-Updates mit einem Befehl ein- und
  ausschalten (prüft genau einen Signaturschlüssel und den Fingerabdruck). Solange aktiv, zeigt
  Info & Updates einen Warnhinweis mit dem Befehl zum Ausschalten. Test: `app/tests/online-updates.sh` (CI).

### Tests
- `admin-rights-profiles.test.ts`: delegierte Einstellungen (inkl. Ablehnung fremder Bereiche),
  Kategorie- und F&A-Rechte, Sichtbarkeit von Kontaktdaten (Person vor Gruppe vor Standard),
  Selbstverwaltung des Profils, Pflichtkategorie und Priorität aus Auswirkung/Dringlichkeit.

## 04.11.2026 – Security-Audit (Stand d174169): R-14, R-29, R-30, R-31 und Checkliste

### R-30 Gruppen-Sichtbarkeit (hoch)
- Zentrale Prüfung `ticketRouteGuard` (domain/ticketAccess.ts) für jede Route unter
  `/api/v2/tickets/:id` und alle Rollen; ohne Zugriff Antwort 404 (verrät nicht, dass es das Ticket
  gibt). Neue Routen sind automatisch erfasst; Ausnahme nur die Genehmigungsentscheidung.
- Gruppen sind abgeschottet: ein nicht zugewiesenes Ticket einer fremden Gruppe ist nicht mehr für jede
  Admin-Person sichtbar (gleiche Regel im Frontend).
- `first-response-times` liefert nur sichtbare Tickets und keine Zuordnungsdaten; Zusammenführen prüft
  Quelle und Ziel; Benachrichtigungen (auch Erwähnungen und die API `POST /notifications`) nur an Konten
  mit Zugriff; Aufgabenliste, Zeiterfassung, Vertretungsliste, Wissensdatenbank (Zähler, Quellticket)
  und verknüpfte Großstörungen im Sichtbarkeitsbereich; Zuständige einer Teilaufgabe müssen das Ticket
  sehen dürfen.
- Tests: `ticket-route-guard.test.ts` ruft jede Route mit „Admin anderer Gruppe“, „fremdes Konto“ und
  „Superadmin“ gegen die echte App auf (66 Fälle, Gegenprobe ohne Prüfung schlägt fehl);
  `security-audit-2026-11-04.test.ts`.

### R-29 Speicherbedarf (mittel)
- Upload-Abschluss, Typprüfung (file-type als Datenstrom) und Virenscan (clamd INSTREAM) arbeiten
  Teilstück für Teilstück statt mit einem Puffer in Dateigröße.
- Sicherung und Wiederherstellung in der Oberfläche komprimieren und verschlüsseln als Datenstrom; beim
  Einspielen wird der GCM-Tag zuerst über die ganze Datei geprüft, danach stückweise entschlüsselt. Im
  Speicher liegt höchstens die verschlüsselte Datei. Dabei behoben: Beim Überschreiten der Größengrenze
  blieb das Erstellen einer Sicherung hängen.
- Tests: `uploads.test.ts` (keine Allokation in Dateigröße, 500-MiB-Durchlauf), `backup.test.ts`,
  `security-audit-2026-11-04.test.ts` (Office-Erkennung aus Teilstücken, clamd-Protokoll).

### R-31 Build-Kontext und Laufzeit-Image (niedrig)
- `.dockerignore` als Positivliste: Schlüssel, Sicherungen, Kits, TLS-Material und `.env`-Dateien
  erreichen den Docker-Daemon nicht mehr.
- Laufzeit-Abhängigkeiten aus eigener Stufe (`npm ci --omit=dev`): kein typescript, tsx, vitest oder
  @types im Image. Geprüft mit einem echten Image-Build.

### R-14 Signierte Releases (niedrig)
- Behoben: `verify_release_tag` im Installer verglich nur den ersten Fingerabdruck der Schlüsseldatei.
  Ein angehängter Fremdschlüssel konnte Tags signieren. Jetzt zählt der Hauptschlüssel in der Signatur
  selbst (VALIDSIG), und die Schlüsseldatei darf genau einen Schlüssel enthalten.
- `app/scripts/create-release.sh` (init/tag) für signierte Tags und Release-Assets; der Installer
  hinterlegt den geprüften Release-Schlüssel automatisch für Online-Updates.
- Test: `app/tests/release-signature.sh` (in der CI), inklusive drei Angriffsvarianten.

### Checkliste und Empfehlungen
- Warnung in Info & Updates, solange ein Wiederherstellungs-Kit unter `ops/` liegt; deutlichere
  Aufforderung im Installer.
- Auskunft und Datenexport (DSGVO Art. 15/20) vom Server: vollständig, entschlüsselt, ohne Geheimnisse,
  mit Passwort bzw. für andere Personen nur durch Superadmins mit TOTP, protokolliert.
- Löschkonzept für Sicherungen dokumentiert; lokale Aufbewahrung über `BACKUP_KEEP_LOCAL` in `.env`.
- Patch-Updates: fastify 5.12.8, @fastify/rate-limit 11.2.2, argon2 0.45.2, jose 6.2.15, kysely 0.29.8,
  otpauth 9.6.0, vitest 5.1.0, pdfjs-dist 6.5.438 (mit `isEvalSupported: false`), jszip 3.10.2.
  Prüfsummen der Vendor-Bibliotheken werden jetzt getestet.

## 04.11.2026 – Schema ohne Migrationen, Online-Update, Review-Fixes und Arbeitsansichten

### Datenbank und Update
- Keine Migrationsdateien mehr: `app/server/src/db/schema.ts` beschreibt das vollständige Schema,
  `node dist/cli/schema.js` gleicht jede Datenbank ab – fehlende Tabellen, Spalten, Indizes und
  Fremdschlüssel werden angelegt, Spalten nur verlustfrei erweitert, nie etwas gelöscht. Würde eine
  Anpassung Daten kosten, bricht der Abgleich ab, bevor etwas geändert wird. Die App startet nur mit
  passendem Schema (`schema_state`). Test: Upgrade einer bestehenden Installation (Stand 11/2026)
  ohne Datenverlust und Gleichheit mit einer Neuinstallation (`app/tests/mariadb-security.mjs`).
- Online-Update in einem Durchgang: Prüfung, verschlüsselte Sicherung, Signaturprüfung, Build,
  Schema-Abgleich, Neustart mit Healthcheck; bei einem Fehler automatische Rückkehr zur vorherigen
  Version. Neue Oberfläche mit Änderungsliste, Ablauf, Sicherungsstatus und „Erneut ausrollen“.
- Ältere Sicherungen lassen sich nach einem Update einspielen, solange keine gesicherte Spalte fehlt.

### Review vom 02.11.2026
1. Rechteausweitung behoben: nur Superadmins legen Admin-Konten an, befördern oder vergeben
   Zusatzrechte – auch beim CSV-Import. Admins mit „Benutzerverwaltung“ verwalten nur Konten der
   Rolle „Benutzer“ (wie früher „Benutzerverwaltung (nur Benutzer)“). Test: `review-2026-11.test.ts`.
2. Neue Installationen verlangen TOTP oder Passkey für Admin-Konten; das Setup gibt dem ersten
   Superadmin einen Einrichtungscode. Bestehende Installationen werden nicht umgestellt, Superadmins
   sehen einen Hinweis. Test: `review-2026-11.test.ts`.
3. Schlüsselrotation: versioniertes Feldformat (Format, Schlüsselversion, IV, Ciphertext, Tag), DEK-
   Versionen, KEK-Schlüsselbund, AAD-gebundene DEK-Umhüllung, fortsetzbare Neuverschlüsselung,
   `app/scripts/rotate-keys.sh`; `SCHEMA_VERSION` entfällt. Tests: `crypto.test.ts`, MariaDB-Integration.
4. Sicherung neu: asymmetrisch verschlüsselte Datensicherung ohne KEK/.env, direkt gestreamt,
   Wiederherstellungs-Kit getrennt und nicht auf dem Server, externe Kopie über restic oder S3,
   Warnung in der Oberfläche, täglicher Timer, Restore-Test. Test: `app/tests/backup-roundtrip.sh`.
5. Jede Verbindung arbeitet in UTC, MariaDB zusätzlich mit `default_time_zone = '+00:00'`; CI-Lauf
   mit `TZ=Europe/Berlin` für MariaDB und Node. Tests: `db-connection.test.ts`, MariaDB-Integration.
6. Installation signierter Release-Tags mit unabhängig veröffentlichtem Fingerabdruck
   (`INSTALL_REF`, `INSTALL_SIGNER_FINGERPRINT`, README). Der Release-Schlüssel und der erste
   signierte Tag müssen vom Maintainer erstellt werden (docs/OPERATIONS.md).
7. Dateiverschlüsselung von MariaDB (Tabellen, Redo-/Undo-Log, temporäre Dateien, Aria, Binlog).
   Test: `app/tests/mariadb-encryption-at-rest.sh` (kein Klartext im Volume, ohne Schlüssel unlesbar).
8. `app`, `mariadb`, `caddy`: `cap_drop: [ALL]` mit minimalen `cap_add`, `no-new-privileges`,
   Speicher-/CPU-Grenzen, `read_only` für `app` und `caddy`. Mit dem Test aus Punkt 7 geprüft.
9. Kanban auf dem Handy: Spalten untereinander in voller Höhe; Lizenzhinweis im Seitenfuß.
10. Enge Rate-Limits (Anmeldung, MFA, Setup, Passwort, Update …) in der Datenbank, über Neustarts
    hinweg; das grobe globale Limit bleibt bewusst im Speicher (dokumentiert). Test: MariaDB-Integration.
11. Druckansicht ohne Inline-Style (Klassen statt `style=`). Test: `review-2026-11.test.ts`.
12. Anmeldeseite ruft ohne Sitzung keine geschützten Endpunkte mehr auf (`/api/v1/auth/session`).
13. Dokumentation wiederhergestellt: `SECURITY.md` (Meldeweg), `docs/THREAT_MODEL.md`,
    `docs/ARCHITECTURE.md`, `docs/CRYPTOGRAPHY.md`, `docs/OPERATIONS.md`.
14. HSTS ohne `preload` (Caddy und Helmet).
15. Eigener, per HKDF abgeleiteter Schlüssel je Zweck für Office-Token, MFA-Zwischentoken und
    Anmeldedrosselung. Test: `review-2026-11.test.ts`.

### Bedienung (Bewertung 11/2026, Etappe 1)
- Systemeinstellungen breiter und höher.
- Arbeitsansichten über dem Board: Alle offenen, Mir zugewiesen, Nicht zugewiesen, Antwort nötig,
  Frist gefährdet – mit Zählern; geschlossene Tickets standardmäßig ausgeblendet.
- Benutzerportal mit Service-Einstieg („Wie können wir helfen?“); Priorität ergibt sich aus
  Auswirkung und Dringlichkeit statt Selbsteinstufung.
- Ticket: kopierbarer Direktlink, Schutz vor dem Schließen mit ungesendeten Eingaben.
- Tätigkeitsbeschreibung der Zeiterfassung abschaltbar (Systemeinstellungen › Allgemein).

## 29.10.2026 – Verwaltungsdialoge und Planung

- Erklärte Wartefristen mit abschaltbarer Erinnerung und wählbarer automatischer Schließung.
- Zwölf E-Mail-Vorlagenvariablen mit Einfügeschaltflächen und validierte Zeitzonenauswahl.
- Bearbeitbare, durchsuchbare Textbausteine; Neuanlage vor den Verwaltungslisten.
- Separate Wissensdatenbank-Leseansicht und durchsuchbare wiederkehrende Tickets.
- Mehrere Abwesenheitszeiträume mit Überschneidungsprüfung und zeitgerechter Vertretung.
- Personenauswahl innerhalb des sichtbaren Fensters und direkt anklickbare Ticket-Teilaufgaben.
- Neu gegliederte interne Kommunikation; vorhandene Bedienelemente und Funktionen bleiben erhalten.

## 26.10.2026 – persönlicher Arbeitsbereich und MFA

- Optionale, schreibgeschützte ONLYOFFICE-Oberfläche mit signierter Dokumentenkonfiguration,
  zeitlich begrenzten Dateifreigaben und isoliertem Docker-Profil.
- TOTP-/Passkey-Regeln einschließlich zusätzlichem Nachweis alle 14 Tage pro Gerät;
  einmalige Wiederherstellungscodes und expliziter Server-Rettungsweg.
- Verschlüsselte, kontobezogene Darstellungseinstellungen und gespeicherte Klappzustände
  für die Systemeinstellungen.
- Serverseitiger Ticket-Timer mit dauerhafter Erfassung, erforderlicher Tätigkeitsbeschreibung
  und optionalen Lösungsnotizen; gemeinsamer, atomarer Abschluss.
- Migrationen 0050/0051 und zusätzliche Rechte-, Ablauf-, Wiederverwendungs- und Persistenztests.
