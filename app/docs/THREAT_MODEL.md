# Bedrohungsmodell

Stand: 12/2026. Dieses Dokument beschreibt, wovor Ticket-System-web schützt, welche Annahmen dabei
gelten und wo die Grenzen liegen. Es wird bei jeder sicherheitsrelevanten Änderung mitgepflegt.

## 1. Schutzgüter

| Schutzgut | Beispiele | Schutzziel |
| --- | --- | --- |
| Ticketinhalte | Beschreibungen, Nachrichten, interne Notizen, Lösungen, Anhänge | Vertraulichkeit, Integrität |
| Personenbezogene Daten | Name, E-Mail, Telefon, Profil, Arbeitszeiten, Profilbild | Vertraulichkeit (DSGVO) |
| Zugangsdaten | Passwort-Hashes, TOTP-Geheimnisse, Passkeys, Sitzungen | Vertraulichkeit, Integrität |
| Integrationsgeheimnisse | SMTP- und LDAP-Zugangsdaten, Cloudflare-Token | Vertraulichkeit |
| Schlüsselmaterial | KEK, DEKs, Schlüssel der Dateiverschlüsselung, Sicherungsschlüssel | Vertraulichkeit, Verfügbarkeit |
| Protokolle | Systemprotokoll, Ticketverlauf | Integrität, Nachvollziehbarkeit |

## 2. Angreifer

1. **Anonym aus dem Internet**: Anmeldeversuche, Kontoanfragen, Ausnutzung von Eingaben.
2. **Angemeldete Person mit geringen Rechten**: versucht, fremde Tickets oder Daten zu sehen oder sich mehr Rechte zu verschaffen.
3. **Admin mit Teilrechten**: versucht, sich Rechte anderer Admins oder eines Superadmins anzueignen.
4. **Gestohlene Sitzung** (z. B. durch Schadsoftware auf einem Arbeitsplatz).
5. **Zugriff auf Datenträger oder Sicherungen** (gestohlene Platte, offen liegende Sicherung).
6. **Kompromittierte Lieferkette** (Abhängigkeiten, Container-Images, Repository).
7. **Mitschnitt auf Vorrat**: verschlüsselte Daten heute kopieren und später mit einem Quantencomputer lesen.

Nicht abgedeckt: ein Angreifer mit dauerhaftem Root-Zugriff auf den laufenden Server. Er kann den
Arbeitsspeicher der App lesen und damit entschlüsselte Daten sehen.

## 3. Maßnahmen je Angreifer

| Angreifer | Maßnahmen |
| --- | --- |
| 1 | Argon2id, Ablehnung häufiger Passwörter, Anmeldedrosselung in der Datenbank, persistente Rate-Limits für Anmeldung/MFA/Setup, Limit für jede verändernde Route, CSRF-Schutz in drei Schichten (`SameSite=Strict`, Herkunftsprüfung auch ohne Anmeldung, an die Sitzung gebundenes Token), strikte CSP ohne `unsafe-inline`, maskierte Werte in allen HTML-Vorlagen, serverseitige Validierung (zod), Bereinigung von Rich-Text |
| 2 | Rechteprüfung ausschließlich serverseitig (`domain/ticketAccess.ts`), in Listen und Auswertungen schon in der Datenbankabfrage: zentrale Prüfung jeder Route unter `/api/v2/tickets/:id` (404 ohne Zugriff, für alle Rollen), abgeschottete Gruppen, Benachrichtigungen nur an Konten mit Zugriff, Anhänge nur mit Ticketzugriff, verwandte Tickets und Berichte nur im Sichtbarkeitsbereich; Autorisierungstest je Route mit „Admin anderer Gruppe“ und „fremdes Konto“ |
| 3 | Nur Superadmins vergeben Rollen und Zusatzrechte; Admins mit „Benutzerverwaltung“ verwalten nur Konten der Rolle „Benutzer“ (`users.ts`, `grantsPrivileges`); Step-up (Passwort + zweiter Faktor) vor Update, Rollback, Sicherung, Wiederherstellung, Änderung der Erreichbarkeit und der Löschregeln; Zahlen je Person in Auswertungen nur nach Freigabe durch einen Superadmin |
| 4 | Widerrufbare, serverseitige Sitzungen mit Leerlauf- und Gesamtablauf, Zwei-Faktor-Pflicht wählbar für alle Konten (Voreinstellung im Setup), nur für Admins oder gar nicht, Step-up für folgenreiche Aktionen, Hinweis per E-Mail bei Anmeldung in einem neuen Browser; geänderte Löschregeln greifen erst nach 24 Stunden, Protokolle haben Mindestfristen |
| 5 | Feldverschlüsselung (AES-256-GCM, siehe [Kryptografie](CRYPTOGRAPHY.md)), Dateiverschlüsselung von MariaDB (Tabellen, Logs, temporäre Dateien), asymmetrisch und quantensicher verschlüsselte Datensicherungen ohne Schlüsselmaterial, Signatur jeder Datensicherung (ML-DSA-87) gegen Austausch am Ablageort, KEK nur im Wiederherstellungs-Kit |
| 6 | Auf Digest gepinnte Images, tägliche Sicherheitsupdates der Systempakete (`refresh-packages.sh`, nur für den schon laufenden Code), auf Commit-SHA gepinnte Actions, Installationsmanifest mit Hash, Online-Update in der Voreinstellung nur nach Freigabe durch root je Update (genau ein Commit, einmalig, höchstens 24 h), dauerhaft aktivierte Updates nur mit hinterlegten Schlüsseln des Herausgebers und zwei Signaturen je Version (OpenPGP und ML-DSA-87 am Release-Tag) nach Bestätigung durch einen Superadmin mit Passwort und zweitem Faktor, kein Wechsel der MariaDB-Reihe ohne Freigabe durch root, immer mit SHA-256-Prüfung aller Dateien gegen das Manifest, Build-Kontext als Positivliste (`.dockerignore`), Laufzeit-Image ohne Dev-Abhängigkeiten, keine Installationsskripte von npm-Paketen beim Bauen, `npm audit`, OSV-Scan und Scan des fertigen Images in der CI, Stücklisten (SBOM) und Herkunftsnachweis |
| 7 | Sicherungen zusätzlich mit ML-KEM-1024, TLS 1.3 mit X25519MLKEM768, sonst AES-256; was sich noch nicht umstellen lässt, steht unter [Kryptografie](CRYPTOGRAPHY.md#schutz-vor-quantencomputern) |

## 4. Annahmen

- TLS wird von Caddy im Container `app` beendet; es gibt nur HTTPS (kein Port 80). Auch Reverse Proxy und
  Tunnel sprechen den Server per HTTPS an und sollen das Zertifikat prüfen. Angenommen wird nur TLS 1.3. Die App
  erreicht MariaDB über einen Unix-Socket; der Datenbank-Container hat kein Netz.
- Genau eine App-Instanz läuft (In-Prozess-Wartungsjobs, globales Grob-Rate-Limit im Speicher).
- Betreiber bewahren Wiederherstellungs-Kit und Passphrase getrennt und außerhalb des Servers auf.
- Sicherungen aus der Oberfläche sind in jede Installation einspielbar: Wer Sicherungsdatei UND
  Sicherungs-Passphrase hat, kann alle Daten lesen. Die Passphrase erzeugt der Server zufällig; sie wird
  getrennt von der Datei aufbewahrt.

- Das optionale Cloudflare-Token (Let’s Encrypt per DNS) kann die DNS-Einträge einer Domain ändern. Es ist mit der
  KEK verschlüsselt gespeichert; im Klartext liegt es nur in einem tmpfs, lesbar für App und Webserver. Weder
  Webserver-Konfiguration noch Protokoll oder Schnittstelle enthalten es. Betreiber beschränken es auf eine Domain.

- Überträgt das Ticketsystem sein Protokoll an ein SIEM, verlassen Benutzernamen und IP-Adressen den Server. Der Empfang
  muss mit einem gültigen Zertifikat nachgewiesen sein; unverschlüsselt wird nie übertragen.

- Das optionale NAS-Konto für die externe Kopie darf nur seinen Ordner lesen und beschreiben. Sein Passwort liegt in
  einer nur für root lesbaren Datei auf dem Server; die App sieht es nur beim Einrichten und kann es danach nicht mehr
  lesen. Es gilt nur für denselben Server und Benutzer, lässt sich also nicht an ein anderes Ziel umleiten.
  SMB kennt keinen zweiten Faktor; das Passwort allein schützt den Zugriff.

- Der Befehl `import-certificate.sh` ändert Adresse und Zertifikat ohne Passwort und 2FA-Code. Er braucht root auf dem
  Server, und root kann Schlüssel und Einstellungen ohnehin lesen und ändern. Im Container nimmt ihn ein eigener Socket
  entgegen, dessen Verzeichnis nur der App-Benutzer betreten darf; über das Netz ist er nicht erreichbar.

## 5. Bekannte Grenzen

- Das globale Grob-Limit (1000 Anfragen/Minute) und der gemeinsame Zähler für Änderungen (300/Minute) liegen im Speicher und
  beginnen bei einem Neustart neu. Alle engen, sicherheitsrelevanten Limits liegen in der Datenbank.
- Anfragebegrenzung schützt nicht vor einer Überlastung aus sehr vielen Netzen gleichzeitig (DDoS). Wer das Ticketsystem im
  Internet betreibt, setzt dafür einen Anbieter oder eine Firewall davor.
- Sind Online-Updates dauerhaft aktiviert, entfällt die Freigabe durch root. Wer ein Superadmin-Konto samt
  zweitem Faktor übernimmt, kann dann ein Update auf einen neueren Stand von `origin/main` auslösen, aber
  keinen anderen Code angeben; auch dieser Stand muss vom Herausgeber signiert sein. Wer das nicht möchte, lässt Updates
  deaktiviert.
- Ohne hinterlegte Signaturschlüssel stützt sich die Echtheit eines Updates auf die Freigabe durch root (Version und Commit
  werden vorher angezeigt) sowie auf GitHub und HTTPS. Die Manifestprüfung erkennt Übertragungsfehler und am Manifest
  vorbei geänderte Dateien, nicht ein übernommenes GitHub-Konto. Dauerhaft aktivierte Updates gibt es deshalb nur mit
  Schlüsseln (Security-Audit R-38); die Oberfläche weist auf fehlende Schlüssel hin.
- Die Schlüssel des Herausgebers kommen bei einer Installation über den README-Befehl aus demselben Repository wie der Code.
  Davor, dass schon die erste Installation verfälscht ist, schützt nur der Vergleich des Fingerabdrucks mit einer
  unabhängigen Stelle oder ein Installationsbefehl für ein signiertes Release von dort
  ([Release erstellen](OPERATIONS.md#release-erstellen-maintainer)).
- Die Signaturen belegen, dass der Herausgeber eine Version freigegeben hat, nicht dass sie fehlerfrei ist. Wer den Rechner
  des Herausgebers samt beiden Passphrasen übernimmt, kann gültige Versionen veröffentlichen.
- Ein Wechsel der MariaDB-Reihe lässt sich nicht zurücknehmen. Updater, `verify-and-pull.sh` und Installer verlangen dafür
  eine Freigabedatei von root; wer den Wechsel freigibt, sollte vorher sichern ([MariaDB-Version](OPERATIONS.md#mariadb-version)).
- Ein Host-Dienst (systemd), der Updater, nimmt Aufträge der App über ein Austauschverzeichnis an.
  Er prüft jeden Wert erneut und akzeptiert keine Pfade, Befehle oder freien Text. Ob Updates aktiviert
  sind, steht in `/etc/ticket-system-updater/policy` (nur root schreibt). Die App darf diese Einstellung
  nur einmal während der Ersteinrichtung treffen und danach nur noch verschärfen.
- Webserver, Anwendung, Office-Vorschau und Virenscanner teilen sich einen Container. Getrennt sind sie
  durch eigene Benutzer, einzeln zugeordnete Sockets und eine Umgebung ohne Geheimnisse. Die Office-Vorschau
  hat zusätzlich kein Netzwerk und darf nur in ihr Arbeitsverzeichnis schreiben (Seccomp, Landlock); eine
  Lücke im Linux-Kernel könnte diese Grenze überwinden. Alle Container teilen sich den Kernel des Servers; wer das
  ausschließen muss, betreibt das Ticketsystem auf einer eigenen virtuellen Maschine ohne weitere Dienste. ClamAV braucht Internet für seine Signaturen: Eine
  Schwachstelle dort könnte Verbindungen aufbauen, hätte aber weder Zugangsdaten noch Schlüssel.
- Landlock braucht einen Kernel ab 5.13 (Debian 12, Ubuntu 22.04 oder neuer). Fehlt es, bleiben Netzsperre,
  eigener Benutzer und schreibgeschütztes Dateisystem; das Protokoll von `app` nennt das beim Start.
- Wird die externe Kopie in der Oberfläche eingerichtet, installiert der Host-Updater einmalig das Paket `smbclient` aus
  den Paketquellen des Servers. Der Paketname steht fest im Skript, und root kann das vermeiden, indem das Paket vorher
  von Hand installiert wird.
- Das Startprogramm im Container läuft als root mit genau vier Rechten (Verzeichnisse zuweisen, Benutzer
  wechseln, Dienste beenden). Es nimmt nur feste Befehle der App entgegen.
- Die externe Kopie auf ein NAS überträgt ein eigener Prozess ohne Rechte (`smbclient` in einer abgeschotteten
  systemd-Unit, kurzlebiger Benutzer). Er erhält nur die schon verschlüsselte Sicherung und die Zugangsdaten des NAS.
  SMB 3 mit AES-256 ist Pflicht; ein NAS, das nur AES-128 kann, wird abgelehnt. Die Echtheit des NAS stützt sich auf die Anmeldung (NTLMv2), nicht auf ein
  Zertifikat; NAS und Ticketserver gehören deshalb in ein vertrauenswürdiges Netz.
- Wer die App übernimmt, kann die externe Kopie abschalten oder die Zahl der Kopien auf 7 senken, aber keine
  bestimmten Kopien löschen. Wer root auf dem Server wird, kann alle Kopien löschen, die das NAS-Konto löschen darf.
  Dagegen helfen nur unveränderliche Schnappschüsse auf dem NAS.
- Wer die App vollständig übernimmt, kann Adresse, Zertifikat und Virenscanner ändern, aber keinen Code als
  root auf dem Server ausführen und mit dem Stammzertifikat keine Zertifikate für fremde Webseiten ausstellen.
- Der Schlüssel, der Datensicherungen signiert, liegt auf dem Server. Die Signatur schützt vor dem Austausch am Ablageort,
  nicht vor jemandem mit root auf dem Server.
- Sicherungen aus der Zeit vor der Umstellung auf ML-KEM sind nur klassisch verschlüsselt, auch ihre externen Kopien. Wer
  sie nicht mehr braucht, löscht sie.
- Ohne Zwei-Faktor-Pflicht genügt ein gestohlenes Passwort für den Zugriff. Die Pflicht ist bewusst wählbar; das Setup nennt
  diese Folge.
- Ein Superadmin kann für ein SIEM jede Adresse eintragen, auch im internen Netz. Aus der Fehlermeldung ist nicht zu erkennen,
  ob dort ein Port offen ist; die Dauer bis zur Antwort verrät es weiterhin ungefähr. Höchstens 10 Versuche in 10 Minuten, jeder
  braucht erneut das Passwort und, falls eingerichtet, den zweiten Faktor.
- Bilder von Internetadressen in der E-Mail-Signatur lädt das Programm des Empfängers. Deren Betreiber sieht Zeitpunkt und
  IP-Adresse. Eingebettete Bilder vermeiden das.
- TOTP schützt nicht vor einer nachgebauten Anmeldeseite, die den Code sofort weiterreicht. Dagegen helfen nur Passkeys.
- Ist die automatische Übernahme von Dependabot-Updates eingeschaltet, gelangen kleine Updates ohne menschliche Prüfung
  nach `main`. Davor stehen eine Wartezeit von 7 Tagen (npm, außer bei Sicherheitslücken), die komplette CI und feste
  Regeln. Ein unauffällig manipuliertes Paket kann das überstehen. Auf Server mit hinterlegten Schlüsseln kommt es erst,
  wenn der Herausgeber den Stand prüft und als Release signiert; ohne Schlüssel erst mit der Freigabe durch root.
- Mehrmandantenfähigkeit mit strikter Trennung ist nicht vorgesehen.

## 6. Prüfungen

Jede Änderung durchläuft in der CI: Typprüfung, Unit-Tests, Installer- und Sicherungstests,
MariaDB-Integration (UTC und Europe/Berlin), Nachweis der Dateiverschlüsselung, Manifestprüfung. Danach installiert sie
beide Container, scannt die Images und prüft die laufende Oberfläche von außen mit OWASP ZAP (`app/tests/dast.sh`, nur
passiv und ohne Anmeldung). Statische Codeanalyse leistet CodeQL in der Standardeinrichtung von GitHub. Ein unabhängiger
Penetrationstest hat nicht stattgefunden.

## 7. Abhängigkeiten

`npm audit --audit-level=high` und der OSV-Scan müssen ohne Befund durchlaufen. Die fertigen Images werden bei
jeder Änderung und wöchentlich gescannt (`app/tests/image-scan.sh`): Behebbare Lücken ab „hoch“ lassen die CI
fehlschlagen, einschließlich Caddy. Der Caddy-Build ersetzt derzeit `golang.org/x/net` durch `v0.64.0`,
`github.com/klauspost/compress` durch `v1.20.2` und die betroffenen OpenTelemetry-Module durch `v1.47.0`.
Der Build prüft diese Ersatzversionen im erzeugten Binary. Das MariaDB-Image baut auf
einem fixierten Upstream-Digest auf und installiert beim Build die offiziellen Ubuntu-Paketupdates.
Installer und Updater bauen es ohne Cache neu; die Mindestversion für CVE-2026-136270 wird geprüft.
Beide Images haben dieselbe Scan-Schwelle. Der vollständige Befund einschließlich der Lücken ohne verfügbare Korrektur
liegt als Stückliste im CycloneDX-Format an jedem CI-Lauf ([Prüfstand](VERIFICATION.md#nachweise-herunterladen)). Auch nach einem Fehler wird das zweite Image geprüft;
der Gesamtlauf schlägt bei behebbaren hohen/kritischen Befunden oder technischen Scannerfehlern fehl.
Dependabot prüft npm, Docker-Images und GitHub Actions regelmäßig
([Automatische Updates der Abhängigkeiten](OPERATIONS.md#automatische-updates-der-abhängigkeiten-maintainer)).
