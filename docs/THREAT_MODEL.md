# Bedrohungsmodell

Stand: 11/2026. Dieses Dokument beschreibt, wovor Ticket-System-web schützt, welche Annahmen dabei
gelten und wo die Grenzen liegen. Es wird bei jeder sicherheitsrelevanten Änderung mitgepflegt.

## 1. Schutzgüter

| Schutzgut | Beispiele | Schutzziel |
| --- | --- | --- |
| Ticketinhalte | Beschreibungen, Nachrichten, interne Notizen, Lösungen, Anhänge | Vertraulichkeit, Integrität |
| Personenbezogene Daten | Name, E-Mail, Telefon, Profil, Arbeitszeiten, Profilbild | Vertraulichkeit (DSGVO) |
| Zugangsdaten | Passwort-Hashes, TOTP-Geheimnisse, Passkeys, Sitzungen | Vertraulichkeit, Integrität |
| Integrationsgeheimnisse | SMTP-, LDAP-, Outlook-Zugangsdaten, Refresh-Tokens | Vertraulichkeit |
| Schlüsselmaterial | KEK, DEKs, Schlüssel der Dateiverschlüsselung, Sicherungsschlüssel | Vertraulichkeit, Verfügbarkeit |
| Protokolle | Systemprotokoll, Ticketverlauf | Integrität, Nachvollziehbarkeit |

## 2. Angreifer

1. **Anonym aus dem Internet**: Anmeldeversuche, Kontoanfragen, Ausnutzung von Eingaben.
2. **Angemeldete Person mit geringen Rechten**: versucht, fremde Tickets oder Daten zu sehen oder sich mehr Rechte zu verschaffen.
3. **Admin mit Teilrechten**: versucht, sich Rechte anderer Admins oder eines Superadmins anzueignen.
4. **Gestohlene Sitzung** (z. B. durch Schadsoftware auf einem Arbeitsplatz).
5. **Zugriff auf Datenträger oder Sicherungen** (gestohlene Platte, offen liegende Sicherung).
6. **Kompromittierte Lieferkette** (Abhängigkeiten, Container-Images, Repository).

Nicht abgedeckt: ein Angreifer mit dauerhaftem Root-Zugriff auf den laufenden Server. Er kann den
Arbeitsspeicher der App lesen und damit entschlüsselte Daten sehen.

## 3. Maßnahmen je Angreifer

| Angreifer | Maßnahmen |
| --- | --- |
| 1 | Argon2id, Anmeldedrosselung in der Datenbank, persistente Rate-Limits für Anmeldung/MFA/Setup, CSRF-Schutz, strikte CSP ohne `unsafe-inline`, serverseitige Validierung (zod), Bereinigung von Rich-Text |
| 2 | Rechteprüfung ausschließlich serverseitig (`domain/ticketAccess.ts`): zentrale Prüfung jeder Route unter `/api/v2/tickets/:id` (404 ohne Zugriff, für alle Rollen), abgeschottete Gruppen, Benachrichtigungen nur an Konten mit Zugriff, Anhänge nur mit Ticketzugriff, verwandte Tickets und Berichte nur im Sichtbarkeitsbereich; Autorisierungstest je Route mit „Admin anderer Gruppe“ und „fremdes Konto“ |
| 3 | Nur Superadmins vergeben Rollen und Zusatzrechte; Admins mit „Benutzerverwaltung“ verwalten nur Konten der Rolle „Benutzer“ (`users.ts`, `grantsPrivileges`); Step-up (Passwort + zweiter Faktor) vor Update, Rollback, Sicherung, Wiederherstellung und Änderung der Erreichbarkeit |
| 4 | Widerrufbare, serverseitige Sitzungen mit Leerlauf- und Gesamtablauf, Zwei-Faktor-Pflicht für Admin-Konten (Standard neuer Installationen), Step-up für folgenreiche Aktionen |
| 5 | Feldverschlüsselung (AES-256-GCM, siehe [Kryptografie](CRYPTOGRAPHY.md)), Dateiverschlüsselung von MariaDB (Tabellen, Logs, temporäre Dateien), asymmetrisch verschlüsselte Datensicherungen ohne Schlüsselmaterial, KEK nur im Wiederherstellungs-Kit |
| 6 | Auf Digest gepinnte Images, auf Commit-SHA gepinnte Actions, Installationsmanifest mit Hash, signierte Release-Tags mit unabhängig veröffentlichtem Fingerabdruck (geprüft wird der Hauptschlüssel der Signatur, Schlüsseldatei mit genau einem Schlüssel), Online-Update nur nach Freigabe durch root je Update (genau ein Commit, einmalig, höchstens 24 h) mit SHA-256-Prüfung aller Dateien gegen das Manifest, bei hinterlegtem Schlüssel zusätzlich signierte Commits oder Tags, Build-Kontext als Positivliste (`.dockerignore`), Laufzeit-Image ohne Dev-Abhängigkeiten, `npm audit` und OSV-Scan in der CI |

## 4. Annahmen

- TLS wird von Caddy beendet; es gibt nur HTTPS (kein Port 80). Auch Reverse Proxy und Tunnel
  sprechen Caddy per HTTPS an und prüfen das Zertifikat. Zwischen App und MariaDB ist TLS Pflicht.
- Genau eine App-Instanz läuft (In-Prozess-Wartungsjobs, globales Grob-Rate-Limit im Speicher).
- Betreiber bewahren Wiederherstellungs-Kit und Passphrase getrennt und außerhalb des Servers auf.
- Sicherungen aus der Oberfläche sind in jede Installation einspielbar: Wer Sicherungsdatei UND
  Sicherungs-Passphrase hat, kann alle Daten lesen. Die Passphrase muss stark sein (geprüft beim
  Erstellen) und wird getrennt von der Datei aufbewahrt.

## 5. Bekannte Grenzen

- Das globale Grob-Limit (1000 Anfragen/Minute je Adresse) liegt im Speicher und beginnt bei einem
  Neustart neu. Alle engen, sicherheitsrelevanten Limits liegen in der Datenbank.
- Online-Updates ohne hinterlegten GPG-Schlüssel stützen die Echtheit auf die Freigabe durch root
  (Version und Commit werden vorher angezeigt) sowie auf GitHub und HTTPS; die Manifestprüfung erkennt
  Übertragungsfehler und am Manifest vorbei geänderte Dateien, nicht ein übernommenes GitHub-Konto.
  Mit hinterlegtem Schlüssel ist die Signatur zusätzlich Pflicht. Die Installation über Release-Tags
  setzt signierte Releases voraus (`ops/release/create-release.sh`).
- Zwei Host-Dienste (systemd) nehmen Aufträge der App über Austauschverzeichnisse an: der Updater
  (nur mit Freigabe durch root) und der Dienst für die Erreichbarkeit (`ops/host-web`). Beide prüfen
  jeden Wert erneut und akzeptieren keine Pfade, Befehle oder freien Text. Wer die App vollständig
  übernimmt, kann über den zweiten Dienst Adresse, Ports, Zertifikat, Office und Virenscan ändern –
  nicht aber beliebigen Code als root ausführen. Jede Änderung muss über die neue Adresse bestätigt
  werden, sonst wird sie nach 10 Minuten zurückgenommen.
- Mehrmandantenfähigkeit mit strikter Trennung ist nicht vorgesehen.

## 6. Prüfungen

Jede Änderung durchläuft in der CI: Typprüfung, Unit-Tests, Installer- und Sicherungstests,
MariaDB-Integration (UTC und Europe/Berlin), Nachweis der Dateiverschlüsselung, Manifestprüfung.

## 7. Abhängigkeiten

`npm audit --audit-level=high` und der OSV-Scan müssen ohne Befund durchlaufen. Dependabot prüft
npm, Docker-Images und GitHub Actions regelmäßig.
