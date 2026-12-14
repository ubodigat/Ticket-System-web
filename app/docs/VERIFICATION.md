# Prüfstand und Grenzen

Stand: 14.12.2026. Diese Seite nennt, was automatisch geprüft wird und was jede Installation selbst prüfen
muss. Erfolgreiche Tests und ein leerer Schwachstellenscan garantieren weder Fehlerfreiheit noch das Fehlen
aller Sicherheitslücken.

Zum Image-Scan-Fix vom 13.12.2026: Die lokalen Scan-Regressionstests (Docker-Testersatz),
Shell-Syntaxprüfung und 14 bestehende Tests in `security-audit-2026-11-04.test.ts` bestehen.
Der Caddy-Build mit korrigiertem `x/net` sowie der vollständige Grype-Scan wurden lokal nicht
ausgeführt; das muss der nächste Container-Job in GitHub Actions bestätigen. Der bereitgestellte
Logauszug zeigt nur einen Medium-Fund und nicht die vollständige Liste, die zum Exitcode 2 führte.

## Automatisch in der CI bei jeder Änderung

Zum Caddy-Abhängigkeitsfix für Lauf `49110683100`: 24 Sicherheits-/Supervisor-Tests,
Scan-/Build-Regressionen mit Docker-/Compose-Testersatz und die Shell-Syntax der Build-Anweisung
bestehen lokal. Die sechs im Screenshot gemeldeten Module werden auf korrigierte Versionen gesetzt
und beim Build im erzeugten Binary überprüft. Der echte Linux-Build und Grype-Scan sind lokal
nicht ausgeführt worden; der nächste GitHub-Container-Job muss sie bestätigen.

Zum MariaDB-Scan-Fix vom 13.12.2026: Scan-Regressionen, Installer-Regressionen, Shell-Syntax und
24 vorhandene Sicherheits-/Supervisor-Tests bestehen lokal. Der separate Online-Updater-Test
ist hier durch Windows-Dateirechte (`install: cannot change permissions`) blockiert. Der tatsächliche
MariaDB-Paketupdate-Build, die Verschlüsselungsintegration und Grype laufen erst in der Linux-CI.

Der Caddy-Build prüft zusätzlich fehlende Datei-Capabilities und startet das fertige Binary im
Laufzeit-Image als Web-Benutzer mit leerem Capability-Bounding-Set und `no-new-privs`.
Dies deckt den im CI-Lauf #170 aufgetretenen `spawn EPERM` ab. Dieser Linux-Starttest wird
beim nächsten Container-Build ausgeführt; er wurde auf dem lokalen Windows-PC nicht ausgeführt.

| Bereich | Prüfung | Grenze |
| --- | --- | --- |
| Server | Typprüfung, Build und Tests unter `app/server/test/` | Die Datenbank ist hier ein Testersatz |
| Oberfläche | `app/server/test/web-structure.test.ts`: Syntax aller Module, Importe, unbekannte Namen, Sprachschlüssel und ob jeder API-Aufruf zu einer vorhandenen Server-Route passt | Keine echte Bedienung, Datenfelder werden nicht verglichen |
| Datenbank | `app/tests/mariadb-*.mjs` gegen eine echte MariaDB: Schema-Abgleich, Sicherung und Wiederherstellung, gleichzeitige Ticketnummern, Blättern, Auswertung, Löschregeln (UTC und Europe/Berlin) | Kleine Datenmengen, kein Lasttest |
| Dateiverschlüsselung | `app/tests/mariadb-encryption-at-rest.sh` sucht Klartext in den Datenbankdateien | Host-Datenträger nicht enthalten |
| Container | `app/tests/container.sh` baut das Image, installiert beide Container und prüft Adresse, Zertifikate (auch den Wechsel im laufenden Betrieb), Vorschau, Virenscanner und die Abschottung der Office-Vorschau | Kein echtes Let’s-Encrypt-Zertifikat |
| Installer und Betrieb | Shell-Tests unter `app/tests/` für Installer, Sicherung, Updater und Signaturen | Docker ist teilweise simuliert |
| Zertifikat vom Server | `app/tests/import-certificate.sh` mit nachgebildetem Docker; `app/tests/container.sh` mit echten Containern | certbot selbst wird nicht ausgeführt |
| Verschlüsselung | `app/tests/container.sh`: quantensicherer Schlüsselaustausch, Ablehnung von TLS 1.2, Sicherung mit ML-KEM-1024 und Restore-Test; `app/tests/backup-roundtrip.sh`: beide Schichten einzeln | Kein Test mit echten Browsern, keine unabhängige Prüfung der Kryptografie |
| Übernahme von Dependabot | `app/server/test/dependabot-automerge.test.ts` prüft Regeln und Ablauf mit nachgebildeter GitHub-API | Der Ablauf auf GitHub selbst zeigt sich erst beim ersten Pull Request |
| Externe Kopie | `app/tests/backup-target.sh` mit nachgebildeter Freigabe; `app/tests/backup-target-samba.sh` mit echtem Samba-Server, `smbclient` und systemd-Abschottung | Kein echtes NAS, kein Windows-Server |
| Abhängigkeiten | `npm audit`, OSV-Scan, Scan der Container-Images (`app/tests/image-scan.sh`, zusätzlich wöchentlich) | Nur bekannte Schwachstellen; noch nicht behebbare werden nur gemeldet |

## Nicht automatisch geprüft

- **Bedienung im Browser:** Es gibt noch keine automatischen Oberflächentests. Nach einem Update die eigenen
  Abläufe kurz durchgehen.
- **Barrierefreiheit:** keine vollständige Prüfung nach WCAG 2.2 AA.
- **Last:** kein Nachweis für bestimmte Benutzer- oder Ticketzahlen.
- **Externe Dienste:** SMTP, LDAP, Passkey-Geräte, Let’s Encrypt (auch per DNS über Cloudflare), Reverse Proxy, Tunnel,
  NAS-Geräte und Backup-Programme (Veeam, Synology Active Backup) hängen von der eigenen Umgebung ab und müssen dort getestet werden.

## Nach der Installation selbst prüfen

1. Anmelden, Ticket anlegen, Anhang hochladen und die Vorschau öffnen.
2. Test-E-Mail unter Systemeinstellungen › E-Mail senden, falls eingerichtet.
3. Den Restore-Test der automatischen Sicherung ausführen ([Wiederherstellung](OPERATIONS.md#wiederherstellung)).
4. Die externe Kopie einrichten und nachsehen, ob die Datei am Ziel liegt
   ([Externe Kopie](OPERATIONS.md#externe-kopie)).
5. Adresse und Zertifikat von einem Arbeitsplatz aus öffnen
   ([Wenn die Seite nicht erreichbar ist](OPERATIONS.md#wenn-die-seite-nicht-erreichbar-ist)).
