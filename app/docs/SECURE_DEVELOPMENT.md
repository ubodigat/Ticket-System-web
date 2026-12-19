# Sicherer Entwicklungsprozess und Nachweise

Stand: 15.12.2026. Für Mitwirkende, Auditoren und Organisationen, die den Entwicklungsprozess bewerten.

**Einordnung:** Das Dokument beschreibt, was im Repository tatsächlich umgesetzt ist, und ordnet es Themen zu, die in
Qualitäts- und Sicherheitsnormen verlangt werden: Entwicklungs-, Qualitäts- und Konfigurationsmanagement für Software (wie in
AQAP 2210), Anwendungssicherheit (ISO/IEC 27034) und OWASP ASVS 5.0. Es ist **keine Erklärung der Konformität**. Diese
Normen richten sich an Organisationen; die mit „Organisation“ gekennzeichneten Punkte muss der Herausgeber oder Auftragnehmer
selbst regeln und belegen.

## 1. Entwicklungsplan

| Schritt | Regelung | Nachweis |
| --- | --- | --- |
| Anforderung | [Produktanforderungen](PRD.md), Issue oder Auftrag; sicherheitsrelevante Änderungen mit Bezug zum [Bedrohungsmodell](THREAT_MODEL.md) | Änderungsverlauf |
| Entwurf | Vorgaben aus [Architektur](ARCHITECTURE.md), [Kryptografie](CRYPTOGRAPHY.md) und [Design](DESIGN.md); Abweichungen ändern zuerst das Dokument | Dokumente im Repository |
| Umsetzung | TypeScript im strikten Modus, Eingaben nur über zod-Schemas, SQL nur über den Query-Builder mit gebundenen Werten, Rechteprüfung auf dem Server | Typprüfung, Tests |
| Prüfung | Alle Prüfungen aus Abschnitt 2 ohne Fehler | CI-Lauf |
| Freigabe | Neue Versionsnummer, Änderungsverlauf und Manifest, Übernahme nach `main` erst nach erfolgreicher CI | [Veröffentlichen](OPERATIONS.md#neue-version-veröffentlichen-maintainer) |
| Auslieferung | Installation und Update prüfen die SHA-256-Prüfsummen aller Dateien | [Betrieb](OPERATIONS.md#update) |
| Pflege | Wöchentlicher Schwachstellenscan, Dependabot, tägliche Aktualisierung der Systempakete auf jedem Server, [Meldeweg mit Fristen](../../.github/SECURITY.md) | CI, Advisories |

Organisation: Rollen namentlich besetzen (Entwicklung, Prüfung, Freigabe), Schulung in sicherer Entwicklung, Terminplan und
Risikoliste je Auftrag. Entwickelt und freigibt dieselbe Person, fehlt das Vier-Augen-Prinzip; für höhere Anforderungen muss
eine zweite Person prüfen und das im Pull Request dokumentieren.

## 2. Qualitätssicherung

Eine Version gilt als fertig, wenn:

1. Typprüfung, alle Tests und der Build bestehen,
2. die Integrationstests mit echter MariaDB und echten Containern bestehen,
3. `npm audit`, OSV-Scan, Image-Scan und ZAP keine Befunde oberhalb der festgelegten Schwelle haben,
4. CodeQL keine offenen Befunde meldet,
5. für jeden behobenen Fehler ein Test vorhanden ist, der ohne die Korrektur fehlschlägt,
6. Dokumentation, Änderungsverlauf und Manifest zum Code passen.

Umfang und Grenzen jeder Prüfung: [Prüfstand](VERIFICATION.md). Punkt 1 bis 3 und das Manifest erzwingt die CI. Damit niemand
daran vorbei nach `main` gelangt, sind die Jobs der CI und CodeQL im Repository als Pflichtprüfungen einzustellen.

**Fehler und Abweichungen:** Sicherheitslücken werden vertraulich gemeldet und nach den Fristen im Meldeweg behandelt, andere
Fehler als Issue. Nicht behobene Punkte stehen unter [Bekannte Grenzen](THREAT_MODEL.md#5-bekannte-grenzen).

Organisation: unabhängige Qualitätsprüfung, interne Audits, Abnahme mit dem Auftraggeber, Aufbewahrung der Nachweise über die
Vertragslaufzeit (Artefakte der CI löscht GitHub nach einer Frist).

## 3. Konfigurationsmanagement

| Gegenstand | Wie er festgehalten wird |
| --- | --- |
| Quellcode, Skripte, Dokumente | Git, eine Hauptlinie (`main`) |
| Version | `APP_RELEASE` in `app/server/src/version.ts`, gleich im Änderungsverlauf |
| Ausgelieferte Dateien | `install/install-manifest.sha256` mit SHA-256 je Datei; die CI weist ein veraltetes Manifest ab |
| npm-Pakete | `app/package-lock.json` mit Prüfsummen, Installation ohne Installationsskripte |
| Basis-Images, Werkzeuge der CI, Actions | fest auf Digest beziehungsweise Commit |
| Datenbankschema | `app/server/src/db/schema.ts`, Abgleich mit Prüfung auf Datenverlust |
| Stückliste | CycloneDX-Dateien je CI-Lauf |
| Änderungen | [Änderungsverlauf](CHANGES.md), Git-Historie |

Stände, die ein Server erhält, sind damit eindeutig und aus dem Repository wieder herstellbar. Bitgenau reproduzierbare Images
gibt es nicht: Beim Bauen kommen Sicherheitsupdates der Distribution hinzu.

## 4. Anwendungssicherheit nach ISO/IEC 27034

Die Norm verlangt von der Organisation einen verbindlichen Rahmen (ONF) und eine Bibliothek von Sicherheitsmaßnahmen (ASC),
aus der je Anwendung nach angestrebtem Vertrauensniveau ausgewählt wird. Für das Ticketsystem lässt sich übernehmen:

| Element | Vorhanden | Organisation |
| --- | --- | --- |
| Geschäftlicher und rechtlicher Kontext | [Datenschutz](DATENSCHUTZ.md) mit offenen Entscheidungen | Schutzbedarf und Rechtsgrundlagen festlegen |
| Technischer Kontext | [Architektur](ARCHITECTURE.md), [Betrieb](OPERATIONS.md) | Eigene Umgebung ergänzen |
| Rollen und Verantwortlichkeiten | – | Vollständig festlegen |
| Bibliothek der Maßnahmen | Matrix in Abschnitt 5 mit Umsetzung und Prüfung | In die eigene Bibliothek übernehmen, Vertrauensniveau zuordnen |
| Prüfung je Maßnahme | Automatische Tests, siehe Matrix | Regelmäßig unabhängig prüfen |

## 5. Nachweismatrix nach OWASP ASVS 5.0

Ziel ist Stufe 2. Die Matrix zeigt je Kapitel, wo Umsetzung und Prüfung liegen. Sie ersetzt keine Prüfung der einzelnen
Anforderungen; die steht noch aus.

| Kapitel | Umsetzung | Prüfung |
| --- | --- | --- |
| V1 Kodierung und Bereinigung | `domain/sanitizer.ts`, DOMPurify und maskierte Werte in der Oberfläche, gebundene SQL-Werte | `html-templates`, `sanitizer`, `request-hardening` |
| V2 Validierung und Geschäftslogik | zod-Schemas je Route, Drosselung, Sperren bei Ticketnummern | `request-hardening`, `ticket-counter`, `loginThrottle`, `recurrence` |
| V3 Sicherheit der Oberfläche | strikte CSP, `__Host-`-Cookies, CSRF-Schutz, HSTS | `request-hardening`, `security-hardening`, `dast.sh` |
| V4 API | Rechteprüfung je Route, 404 ohne Zugriff, Größenbegrenzungen | `route-authorization`, `ticket-route-guard` |
| V5 Dateien | Typprüfung am Inhalt, Virenscanner, verschlüsselte Ablage, abgeschottete Vorschau | `uploads`, `office-preview`, `attachment-rights` |
| V6 Anmeldung | Argon2id, Sperrliste, TOTP, Passkeys, wählbare Pflicht, Hinweis bei neuem Browser | `password-policy`, `mfa`, `security-audit-2026-12` |
| V7 Sitzungen | Sitzungen auf dem Server, Leerlauf- und Gesamtablauf, Widerruf | `session` |
| V8 Berechtigungen | `domain/ticketAccess.ts`, `domain/adminPermissions.ts` | `ticket-access`, `admin-rights-profiles` |
| V9 Eigenständige Tokens | kurzlebige Zwischentokens mit je Zweck abgeleitetem Schlüssel | `crypto`, `mfa` |
| V10 OAuth und OIDC | nicht verwendet | – |
| V11 Kryptografie | [Kryptografie](CRYPTOGRAPHY.md) | `crypto`, `backup-roundtrip.sh` |
| V12 Sichere Verbindungen | nur TLS 1.3, Zertifikatsprüfung zu allen Diensten | `container.sh`, `server-config` |
| V13 Konfiguration | `config/env.ts`, Geheimnisse als Dateien, gehärtete Container | `env`, `installer-security.sh`, `mariadb-encryption-at-rest.sh` |
| V14 Datenschutz | Feldverschlüsselung, Löschregeln, Auskunft | `retention`, `security-audit-2026-11-04`, `mariadb-security.mjs` |
| V15 Sichere Entwicklung und Architektur | dieses Dokument, [Bedrohungsmodell](THREAT_MODEL.md), Stücklisten | `image-scan.sh`, `npm audit`, OSV-Scan |
| V16 Protokollierung und Fehler | Systemprotokoll, bereinigte Fehlermeldungen, SIEM | `activity-log`, `audit-forward` |
| V17 WebRTC | nicht verwendet | – |

## 6. Was noch fehlt

- Penetrationstest durch Dritte, einschließlich angemeldeter Rollen
- Prüfung jeder einzelnen Anforderung der ASVS-Stufe 2 mit Ergebnis und Begründung
- Vier-Augen-Prinzip bei Änderungen und Freigaben
- Organisatorische Nachweise aus den Abschnitten 1, 2 und 4
