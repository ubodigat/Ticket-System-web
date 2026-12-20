# Prüfstand und Grenzen

Installer-Diagnose vom 21.12.2026: Die lokalen Installer-Regressionen einschließlich sicherer
Fehlerannotation bestehen. Der ergänzte Ersteinrichtungs-Vorlauf ist Linux-spezifisch und wurde
unter Windows übersprungen. Die konkrete Ursache des gemeldeten frühen Container-Job-Abbruchs
ist mangels vollständiger Ausgabe weiterhin unbestätigt; es liegt noch kein erfolgreicher echter
Container-Lauf dieser Änderung vor.

SVG-Sicherheitskorrektur vom 21.12.2026 (CodeQL #30): Typecheck, Build und der vollständige lokale
Testlauf bestehen (87 Dateien, 1.261 bestandene und vier übersprungene Tests). Sieben neue
SVG-Regressionstests prüfen die Bild-/Canvas-Verarbeitung mit Test-Doubles, ohne DOM-Parsing.
Der echte Browserrenderer und CodeQL wurden lokal nicht ausgeführt; die Alert-Schließung muss
der nächste CodeQL-Lauf bestätigen. Es wurden keine Programme installiert oder heruntergeladen.

Stand: 20.12.2026. Diese Seite nennt, was automatisch geprüft wird und was jede Installation selbst prüfen
muss. Erfolgreiche Tests und ein leerer Schwachstellenscan garantieren weder Fehlerfreiheit noch das Fehlen
aller Sicherheitslücken.

CI-Korrektur vom 20.12.2026: Typecheck und Produktions-Build bestehen lokal. Der vollständige
Server-Testlauf besteht in `Europe/Berlin` und UTC: jeweils 83 Dateien, 1.218 bestandene und vier
übersprungene Tests. Verwendet wurden die vorhandenen lokalen Werkzeuge; es wurde nichts installiert.
Echte MariaDB-/Container-Integration und Image-Scan wurden lokal nicht ausgeführt und müssen
nach Veröffentlichung in GitHub Actions bestätigt werden.

## Automatisch in der CI bei jeder Änderung

| Bereich | Prüfung | Grenze |
| --- | --- | --- |
| Server | Typprüfung, Build und Tests unter `app/server/test/` | Die Datenbank ist hier ein Testersatz |
| Oberfläche | `app/server/test/web-structure.test.ts`: Syntax aller Module, Importe, unbekannte Namen, Sprachschlüssel und ob jeder API-Aufruf zu einer vorhandenen Server-Route passt | Keine echte Bedienung, Datenfelder werden nicht verglichen |
| Schutz vor XSS | `app/server/test/html-templates.test.ts` verfolgt jeden in HTML eingesetzten Wert bis zur Quelle | Statische Analyse; wenige von Hand geprüfte Stellen stehen mit Begründung im Test |
| Schutz jeder Anfrage | `app/server/test/request-hardening.test.ts`: Herkunft, CSRF-Token, Cookies, Kennungen, Begrenzung jeder verändernden Route, Header | Ohne echten Browser und ohne Webserver davor |
| Datenbank | `app/tests/mariadb-*.mjs` gegen eine echte MariaDB: Schema-Abgleich, Sicherung und Wiederherstellung, gleichzeitige Ticketnummern, Blättern, Auswertung, Löschregeln (UTC und Europe/Berlin) | Kleine Datenmengen, kein Lasttest |
| Dateiverschlüsselung | `app/tests/mariadb-encryption-at-rest.sh` sucht Klartext in den Datenbankdateien | Host-Datenträger nicht enthalten |
| Caddy | Der Build prüft die ersetzten Module im fertigen Programm und startet es als Web-Benutzer ohne Linux-Rechte | – |
| Container | `app/tests/container.sh` baut das Image, installiert beide Container und prüft Adresse, Zertifikate (auch den Wechsel im laufenden Betrieb), Vorschau, Virenscanner, Node.js-Version und die Abschottung der Office-Vorschau | Kein echtes Let’s-Encrypt-Zertifikat |
| Installer und Betrieb | Shell-Tests unter `app/tests/` für Installer, Sicherung und Updater | Docker ist teilweise simuliert |
| Zertifikat vom Server | `app/tests/import-certificate.sh` mit nachgebildetem Docker; `app/tests/container.sh` mit echten Containern | certbot selbst wird nicht ausgeführt |
| Verschlüsselung | `app/tests/container.sh`: quantensicherer Schlüsselaustausch, auch erzwungen, Ablehnung von TLS 1.2, Datenbank ohne Netz, Sicherung mit ML-KEM-1024 und Restore-Test; `app/tests/backup-roundtrip.sh`: beide Schichten einzeln, Signatur, veränderte und fremd signierte Sicherungen | Kein Test mit echten Browsern, keine unabhängige Prüfung der Kryptografie |
| Sprachen | `app/server/test/web-structure.test.ts`: jeder verwendete Schlüssel in beiden Sprachdateien; `user-language.test.ts`: Benachrichtigungen in der Sprache der Person, englische Namen für Status und Prioritäten; `setup-page-language.test.ts`: Einrichtungsseite vollständig in beiden Sprachen, Fehlercodes; `default-theme.test.ts`: Browsersprache wird einmal gespeichert | Fest im Code stehende Texte ohne Sprachschlüssel findet nur eine Durchsicht; die Wirkung im Browser ist nicht automatisch geprüft |
| Notfallzugang | `app/server/test/account-rescue.test.ts`: Entsperren, Zurücksetzen des zweiten Faktors nur für das genannte Konto, Einrichtungscode nur als HMAC gespeichert | Ohne echte Datenbank |
| Updates | `app/tests/online-updates.sh`: Freigabe je Update, dauerhafte Erlaubnis, veränderte und zusätzliche Dateien werden abgelehnt | Ohne systemd und ohne GitHub (lokales Repository) |
| Systempakete | `app/tests/refresh-packages.sh` mit nachgebildetem Docker: keine Updates, Neubau, jeder Fehlerfall mit Rückkehr, veränderter Code; `app/tests/container.sh` mit echten Containern | Der nächtliche Lauf selbst zeigt sich erst auf dem Server |
| Protokollübertragung (SIEM) | `app/server/test/audit-forward.test.ts` mit einer TLS-Gegenstelle: Format, Reihenfolge, Ausfall, nicht vertrauenswürdiges Zertifikat; `app/tests/mariadb-security.mjs` mit echter Datenbank | Kein bestimmtes SIEM-Produkt |
| Übernahme von Dependabot | `app/server/test/dependabot-automerge.test.ts` prüft Regeln und Ablauf mit nachgebildeter GitHub-API | Der Ablauf auf GitHub selbst zeigt sich erst beim ersten Pull Request |
| Externe Kopie | `app/tests/backup-target.sh` mit nachgebildeter Freigabe; `app/tests/backup-target-samba.sh` mit echtem Samba-Server, `smbclient`, systemd-Abschottung und Ablehnung von AES-128 | Kein echtes NAS, kein Windows-Server |
| Abhängigkeiten | `npm audit`, OSV-Scan, Scan der Container-Images (`app/tests/image-scan.sh`, zusätzlich wöchentlich) | Nur bekannte Schwachstellen; noch nicht behebbare werden nur gemeldet |
| Laufende Oberfläche | `app/tests/dast.sh`: OWASP ZAP gegen die frisch installierten Container | Nur passiv und ohne Anmeldung, kein Penetrationstest |
| Statische Codeanalyse | CodeQL in der Standardeinrichtung von GitHub | Steht nicht im Workflow, sondern in den Einstellungen des Repositorys |

### Nachweise herunterladen

An jedem Lauf der CI auf GitHub hängen unter **Artifacts** die Stückliste der npm-Pakete (`sbom-npm`) sowie die Stücklisten
beider Images mit allen bekannten Schwachstellen, auch ohne verfügbare Korrektur, und der ZAP-Bericht
(`sbom-and-security-reports`). Für Läufe auf `main` gibt es zusätzlich einen Herkunftsnachweis für Installationsskript und
Manifest:

```bash
gh attestation verify install/install.sh --repo ubodigat/Ticket-System-web
```

Er belegt, dass die Dateien aus diesem Repository stammen und die CI bestanden haben. Installer und Updater werten ihn nicht aus.

## Nicht automatisch geprüft

- **Unabhängige Prüfung:** Ein Penetrationstest oder Audit durch Dritte hat bisher nicht stattgefunden.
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
