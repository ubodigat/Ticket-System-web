# Datenschutz und Verschlüsselungsumfang

Stand: 20.12.2026. Ausgangspunkt ist eine Neuinstallation mit dem ausgelieferten Docker-Compose-Stack.
Dieses Dokument beschreibt technische Maßnahmen und offene Betreiberentscheidungen. Es ist keine
Zertifizierung und keine Zusicherung einer weltweit oder branchenübergreifend zulässigen Verarbeitung.

## Technischer Schutz

| Daten / Speicherort | Umsetzung | Grenze |
| --- | --- | --- |
| Tickettexte, Nachrichten, Wissensartikel, Anhänge, Name/E-Mail, Profile, Präferenzen, Integrationsgeheimnisse | Feldverschlüsselung AES-256-GCM; Zwecke und Spalten in `app/server/src/crypto/rotation.ts` | Berechtigte Funktionen entschlüsseln im Arbeitsspeicher |
| Datenbank-Metadaten, nicht einzeln verschlüsselte Felder und Indizes | MariaDB-Dateiverschlüsselung für Anwendungsdaten mit `innodb_encrypt_tables=FORCE`, verschlüsselten Logs und temporären Daten; `app/docker/mariadb/encryption.cnf` | Kein Schutz vor Root auf dem laufenden Server oder Zugriff auf Schlüssel und Daten zusammen |
| Eigene Todo-Tätigkeitsnotizen | Verschlüsselte Zeiteinträge; Schlüsselrotation und persönlicher Datenexport umfassen die neue Tabelle | Zugeordnete Teilaufgaben buchen weiterhin in das Ticket |
| Geräteverwaltung: Notizen an Geräten, Wartungen und Verträgen, Gerätedateien (Name und Inhalt), Kommentare zu Ticketbewertungen | Feldverschlüsselung wie oben; der Datenexport umfasst Standorte, zugeordnete Geräte und Bewertungen, die Ticket-Anonymisierung auch Bewertung und Geräteverknüpfung. QR-Codes auf Etiketten enthalten nur die Adresse `/a/<Geräte-ID>`, keine Namen | Inventarnummer, Seriennummer, Status, Zuordnungen und die Werte eigener Felder bleiben für Suche, Filter und Berichte unverschlüsselt (Dateiverschlüsselung der Datenbank); eigene Felder deshalb nicht für besonders schutzwürdige Angaben nutzen. Der Geräteverlauf steht im Systemprotokoll und folgt dessen Frist |
| Gebäudeplan: Raumflächen, Gerätepositionen, hochgeladene Grundrisse | Grundrisse liegen als Bild (PNG, JPEG oder WebP, Signatur geprüft, höchstens 4 MB) in der Datenbank; sie sehen nur Admins mit Zugang zur Geräteverwaltung. Der Plan zeigt das Kürzel der Person am Gerät | Grundrisse und Positionen sind nicht feldverschlüsselt (Dateiverschlüsselung der Datenbank). Keine Pläne mit Sicherheitsangaben wie Alarmanlagen oder Schließplänen hochladen |
| Webhooks: Zieladresse und Signaturschlüssel | Feldverschlüsselung; der Ausgang (`webhook_deliveries`) speichert nur Kennungen, Status, Priorität und Kategorie und wird nach 14 Tagen gelöscht. Titel, Standort und Namen werden erst beim Senden gelesen und nur bei „Details senden“ | Was beim Empfänger (Discord, Slack, Teams, eigenes System) ankommt, unterliegt dessen Speicherung und Löschfristen |
| Freigabelink des Monitorings | Nur der SHA-256-Hash des Schlüssels wird gespeichert; die freigegebene Ansicht enthält Zahlen nach Status, Priorität, Kategorie und Gruppe (also die Namen von Kategorien und Gruppen), aber keine Personen, Bearbeiter oder Tickettexte | Wer den Link kennt, sieht die Zahlen ohne Anmeldung; bei Verdacht einen neuen Link erzeugen |
| Kennwörter | Argon2id-Hash statt wiederherstellbarer Speicherung | Für selbst gewählte Kennwörter gelten die konfigurierten Anforderungen |
| Browser, Datenbank, SMTP, LDAP, Protokollserver | HTTPS; Datenbank nur über einen Unix-Socket auf demselben Server, ohne Netz; SMTP-TLS verpflichtend; LDAP nur verschlüsselt (LDAPS oder StartTLS) mit Zertifikatsprüfung; Protokollübertragung nur über TLS mit Zertifikatsprüfung | Interne CA muss auf Endgeräten vertrauenswürdig eingerichtet werden; Anbieter/Netzkonfiguration bleiben Betreiberaufgabe |
| Datensicherungen | Klassisch und quantensicher verschlüsselte, signierte Sicherungen; standardmäßig 14 lokale Sicherungen, über `BACKUP_KEEP_LOCAL` anpassbar. Sicherungen aus der Oberfläche mit zufälliger, einmal angezeigter Passphrase | Kopien auf einem NAS löscht das Ticketsystem nach der eingestellten Anzahl; Papierkorb, Schnappschüsse, andere externe Kopien und Herausgabe sind getrennt zu verwalten |
| Diagnoseprotokolle | Keine Query-Strings, Cookies oder Auth-Header im Request-Serializer; Fehlertexte/SQL werden durch Fehlerklasse, Code und Aufrufstellen ersetzt; Kontoidentifikatoren redigiert | Kein Vollverschlüsselungsversprechen für sämtliche Host-, Docker- oder Fremddienstprotokolle |
| Docker-Diagnosen | Lokaler Logging-Treiber mit Rotation: je Dienst maximal drei Dateien à 10 MB | Größenrotation ist keine zeitgesteuerte Löschfrist |

Für Host-Dateien außerhalb der Datenbank, Protokolle, Schlüssel, Swap und externe Sicherungen ist
zusätzlich eine geeignete Verschlüsselung der Host-Datenträger erforderlich. Der Installer richtet
keine Festplattenverschlüsselung ein. `/tmp` der App ist ein flüchtiges tmpfs; dessen Schutz vor
Auslagerung hängt von der Host-/Swap-Konfiguration ab. Bereits heruntergeladene Exporte, Druckdateien
und E-Mails unterliegen der Schutzverantwortung ihrer Empfänger. Dies ist keine Ende-zu-Ende-Verschlüsselung.

## Auskunft, Zugriff und Aufbewahrung

- Serverrechte begrenzen Ticket-, Anhangs- und Kontaktzugriff. Export fremder Personen nur durch
  Superadmins mit erneuter Authentifizierung/MFA; eigene Auskunft ebenfalls mit Identitätsprüfung.
- Der persönliche Export enthält eigene Todo-Zeiten, aber keine Zugangsschlüssel oder Zeiten anderer
  Personen. Der Export ist entschlüsselt und muss nach dem Herunterladen entsprechend geschützt werden.
- Exporte können bei mehr als 10.000 Datensätzen je Abschnitt gekürzt sein; die Antwort kennzeichnet
  dies und muss bei Auskunftsersuchen auf Vollständigkeit geprüft werden.
- Auswertungen zeigen Zahlen je Person nur, wenn ein Superadmin das für die Organisation einschaltet.
  Standard ist aus. Vorher die Beteiligung von Betriebs- oder Personalrat klären.

- Kontaktdaten: Admins sehen von anderen Personen zunächst nur E-Mail, Telefon und Abteilung. Weitere Angaben
  gibt ein Superadmin bei Bedarf frei, allgemein, je Gruppe oder je Person.

### Cookies und Speicher im Browser

Es gibt nur technisch notwendige Cookies, keine Analyse und keine Einbindung fremder Dienste. Alle gelten nur für das
Ticketsystem und werden nur über HTTPS gesendet:

| Cookie | Zweck | Dauer |
| --- | --- | --- |
| `__Host-ticket_session` | Anmeldung | bis zur Abmeldung oder zum Ablauf der Sitzung |
| `__Host-csrf_token` | Schutz vor untergeschobenen Anfragen | wie die Sitzung |
| `__Host-ticket_device` | erkennt bekannte Browser: lockert die Anmeldesperre und verhindert Hinweise auf „neue“ Browser | 180 Tage |
| `__Host-ticket_mfa_device` | merkt sich bei TOTP + Passkey das freigegebene Gerät; nur wenn diese Regel eingestellt ist | 365 Tage; die Freigabe endet nach der eingestellten Frist |

Im lokalen Speicher des Browsers stehen nur Ansichten wie Sortierung und eingeklappte Bereiche.

### Impressum und Datenschutzhinweise

Unter **Systemeinstellungen › Unternehmen & Branding** trägt man die Adressen von Impressum und Datenschutzhinweisen ein.
Beide sind dann schon auf der Anmeldeseite und danach auf jeder Seite unten verlinkt. Den Inhalt der beiden Seiten liefert
der Betreiber.

### Hinweis bei neuem Browser

Meldet sich ein Konto in einem bisher unbekannten Browser an, bekommt die Person eine E-Mail mit Zeitpunkt, Browser,
Betriebssystem und gekürztem Netz (z. B. `192.0.2.x`). Voraussetzung ist eingerichteter Mailversand.

### Verbindungen nach außen

Das Ticketsystem sendet keine Nutzungsdaten. Verbindungen nach außen gibt es nur hier; übertragen
wird dabei die IP-Adresse des Servers, Inhalte gehen nur an eigene, selbst eingerichtete Dienste:

| Empfänger | Wann | Was |
| --- | --- | --- |
| GitHub | Installation, Suche nach Updates, Update | Abruf des Programmcodes |
| Docker Hub, Debian, npm, GitHub | Installation und Update | Abruf von Images und Paketen |
| Let’s Encrypt | nur bei diesem Zertifikat | Adresse des Ticketsystems und die angegebene E-Mail-Adresse; der Name erscheint in öffentlichen Zertifikatsverzeichnissen |
| Cloudflare | nur bei Let’s Encrypt mit DNS-Bestätigung | Adresse des Ticketsystems, ein kurzlebiger DNS-Eintrag und das dafür hinterlegte Token |
| ClamAV | nur bei eingeschaltetem Virenscanner | Abruf der Signaturen; Dateien werden lokal geprüft |
| Eigenes NAS, Windows-Freigabe, restic- oder S3-Speicher | nur wenn für Sicherungen eingerichtet | Verschlüsselte Datensicherungen |
| Eigener Mail- bzw. LDAP-Server | nur wenn eingerichtet | Benachrichtigungen bzw. Anmeldung und Profildaten |
| Eigener Protokollserver (SIEM) | nur wenn eingerichtet | Systemprotokoll mit Benutzernamen und IP-Adressen. Die Löschfristen des Ticketsystems gelten dort nicht |
| Webhook-Ziele (Discord, Slack, Mattermost, Microsoft Teams, eigenes System) | nur wenn ein Superadmin sie einrichtet | Ticketnummer, Status, Priorität, Kategorie, Gruppe und ein Link; mit „Details senden“ zusätzlich Titel, Standort und Benutzername der bearbeitenden Person. Tägliche Zusammenfassung und Systemwarnungen enthalten nur Zahlen. Discord, Slack und Microsoft Teams sind Dienste von Anbietern außerhalb der EU: vor dem Einrichten Auftragsverarbeitung und Drittlandübermittlung prüfen und „Details senden“ nur für Kanäle mit ausschließlich berechtigten Mitgliedern einschalten |

### Löschregeln

Unter **Systemeinstellungen › Aufbewahrung & Löschung** legen Superadmins fest, was wann gelöscht wird.
Archivieren ist kein Löschen: **Ohne eigene Regel bleiben Tickets, Anhänge und Konten unbegrenzt
erhalten.** Nur Protokolle und Sitzungen haben von Anfang an Fristen.

| Daten | Standard | Frist beginnt |
| --- | --- | --- |
| Tickets, je Kategorie abweichend möglich | behalten | Schließen, sonst Archivieren |
| Anhänge geschlossener Tickets | behalten | Schließen, sonst Archivieren |
| Archivierte Konten | behalten | Archivieren des Kontos |
| Erledigte Kontoanfragen, Benachrichtigungen | behalten | Entscheidung bzw. Erstellung |
| Zugriffe im Systemprotokoll | 90 Tage (mindestens 7) | Eintrag |
| Ereignisse im Systemprotokoll | 365 Tage (mindestens 365) | Eintrag |
| Zugriffe im Ticketprotokoll | 365 Tage (mindestens 30) | Eintrag |
| IP-Adressen im Systemprotokoll | 30 Tage | Eintrag |
| Abgelaufene Sitzungen | 30 Tage | Ablauf |

Das sind technische Standardwerte, keine für jeden Zweck rechtlich gerechtfertigten Fristen.

- **Löschen** entfernt das Ticket mit Nachrichten, Notizen, Anhängen, Zeiten und Verlauf.
- **Anonymisieren** entfernt dieselben Inhalte sowie Titel, Beschreibung, Zusatzfelder und alle Personen.
  Nummer, Kategorie, Gruppe, Priorität, Status und Zeitpunkte bleiben für die Auswertung. Ist eine Kategorie
  oder Gruppe so klein, dass sie auf eine Person schließen lässt, stattdessen löschen.
- **Löschsperre:** Ein Superadmin kann ein einzelnes Ticket von allen Regeln ausnehmen, zum Beispiel bei
  einem Rechtsstreit. Das Konto der anfragenden Person bleibt dann ebenfalls erhalten.
- **Schutz vor Versehen:** Die Vorschau zeigt vor dem Speichern, wie viele Datensätze betroffen sind.
  Speichern verlangt Passwort und 2FA-Code, und eine Änderung greift frühestens nach 24 Stunden.
- **Konten:** Superadmins und Personen mit offenen Tickets werden nie automatisch gelöscht. In vorhandenen
  Tickets und Protokollen bleibt der Benutzername eines gelöschten Kontos stehen, bis deren eigene Frist
  abläuft.
- **Nachweis:** Jede Löschung steht im Systemprotokoll (`retention.*`), mit Ticketnummern und Regel, ohne
  Inhalte.
- **Sicherungen** enthalten gelöschte Daten, bis sie selbst ablaufen. Ihre Aufbewahrung gehört deshalb ins
  Löschkonzept und ins Verarbeitungsverzeichnis
  ([Löschkonzept für Sicherungen](OPERATIONS.md#löschkonzept-für-sicherungen)). Wird eine Sicherung über die
  Oberfläche eingespielt, gelten die darin enthaltenen Regeln nach 24 Stunden wieder.
- Ein Löschverlangen einer einzelnen Person (Art. 17) ersetzt das nicht; es wird wie bisher einzeln
  bearbeitet.

## Vor einem produktiven Einsatz festlegen

Die DSGVO verlangt unter anderem eine Rechtsgrundlage, Datenminimierung, transparente Informationen,
angemessene Aufbewahrung und risikogerechte technische und organisatorische Maßnahmen. Verschlüsselung
allein erfüllt diese Anforderungen nicht. Maßgeblich sind insbesondere Art. 5, 6, 13/14, 15–22, 25 und 32
der [DSGVO](https://eur-lex.europa.eu/eli/reg/2016/679/oj/deu).

Der Betreiber muss Verantwortlichen/Kontakt, Zwecke und Rechtsgrundlagen, Empfänger/Dienstleister,
Fristen und Rechteverfahren dokumentieren und den Betroffenen bereitstellen. Auftragsverarbeitung,
Drittlandtransfers, besondere Datenkategorien, Beschäftigten- und behördliche Daten können zusätzliche
Prüfungen erfordern. Ein einziges „strengstes“ Profil kann kollidierende Aufbewahrungs- und Löschpflichten
nicht entscheiden. Für Deutschland sind gegebenenfalls das [BDSG](https://www.gesetze-im-internet.de/bdsg_2018/)
und bereichsspezifische Regeln zu berücksichtigen. Hinweise zur Rollenverteilung liefert der
[Europäische Datenschutzausschuss](https://www.edpb.europa.eu/sme/learn-the-basics/data-controller-or-data-processor_de).

Vorhandene technische Funktionen ersetzen weder den Nachweis der gewählten Rechtsgrundlage noch
Verarbeitungsverzeichnis, geeignete Verträge, ein Löschkonzept und gegebenenfalls eine
Datenschutz-Folgenabschätzung. Open Source ändert diese Anforderungen nicht.

## Prüfgrenze

Automatisierte Tests prüfen Export-Isolation, Entschlüsselung, Berechtigungen und das Ausblenden von
Geheimnissen in Diagnoseobjekten. `app/tests/mariadb-encryption-at-rest.sh` ist für den echten
Datenträgerverschlüsselungsnachweis in CI vorgesehen. Nicht geprüft werden der Host-Datenträger und
externe Anbieter; siehe [Prüfstand und Grenzen](VERIFICATION.md).
