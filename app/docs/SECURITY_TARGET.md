# Sicherheitsvorgaben (Entwurf)

Stand: 14.12.2026. Für Prüfstellen und Sicherheitsverantwortliche, die das Ticketsystem bewerten.

**Einordnung:** Der Aufbau folgt der Gliederung von Sicherheitsvorgaben (Security Target) nach ISO/IEC 15408 (Common
Criteria). Das Dokument ist ein Entwurf und Ausgangspunkt für eine Prüfung. Es gab keine Evaluierung, es gibt kein Zertifikat
und keine Vertrauenswürdigkeitsstufe (EAL). Die funktionalen Anforderungen sind in eigenen Worten beschrieben; die formale
Zuordnung zu den Komponenten aus Teil 2 der Norm muss mit der Prüfstelle erfolgen.

## 1. Evaluierungsgegenstand

**Bezeichnung:** Ticket-System-web, Version laut `APP_RELEASE` in `app/server/src/version.ts`.

**Zweck:** Anfragen von Personen einer Organisation annehmen, bearbeiten und dokumentieren.

| Gehört dazu | Gehört nicht dazu |
| --- | --- |
| Anwendung (Server und Oberfläche), Startprogramm und Abschottung im Container `app` | Betriebssystem, Kernel, Docker, Hardware |
| Einstellungen von Caddy, MariaDB, LibreOffice und ClamAV, soweit mitgeliefert | Der Code dieser Programme selbst |
| Installer, Updater, Sicherung, Wiederherstellung, Schlüsselwechsel | Browser, Passkey-Geräte, Authenticator-Apps |
| Prüfung der Prüfsummen von Versionen | Mail-, LDAP-, DNS-, NAS- und Protokollserver |

Aufbau und Datenflüsse: [Architektur](ARCHITECTURE.md).

**Bewertete Konfiguration** – Grundlage jeder Aussage in diesem Dokument:

- Installation mit dem Befehl aus dem README auf einem eigenen, aktuellen Debian- oder Ubuntu-Server
- verschlüsselter Datenträger des Servers
- Zwei-Faktor-Pflicht für alle Konten oder mindestens für Admins
- tägliche Aktualisierung der Systempakete (Voreinstellung)
- eingeschalteter Virenscanner, eingerichtete externe Kopie, erfolgreicher Restore-Test

Die Zwei-Faktor-Pflicht lässt sich im Produkt auch abschalten. Eine Installation ohne sie ist zulässig, entspricht dann aber
nicht der bewerteten Konfiguration.

## 2. Sicherheitsproblem

Schutzgüter und Angreifer stehen im [Bedrohungsmodell](THREAT_MODEL.md). Daraus abgeleitet:

| Kennung | Bedrohung |
| --- | --- |
| T.ZUGANG | Jemand ohne Konto verschafft sich Zugang, zum Beispiel durch Raten oder gestohlene Passwörter |
| T.RECHTE | Ein Konto liest oder ändert Daten, für die es keine Berechtigung hat, oder erweitert seine Rechte |
| T.SITZUNG | Eine Sitzung wird übernommen oder eine Anfrage untergeschoben |
| T.EINGABE | Präparierte Eingaben oder Dateien führen fremden Code aus |
| T.MITSCHNITT | Übertragene Daten werden mitgelesen, auch auf Vorrat für spätere Quantencomputer |
| T.DATENTRAEGER | Datenbankdateien oder Sicherungen werden kopiert, gelesen oder ausgetauscht |
| T.UPDATE | Eine verfälschte Version wird installiert |
| T.SPUREN | Handlungen bleiben unbemerkt oder werden nachträglich verwischt |

| Kennung | Annahme an die Umgebung |
| --- | --- |
| A.SERVER | root-Zugang haben nur vertrauenswürdige Personen; Betriebssystem und Kernel werden aktuell gehalten |
| A.SCHLUESSEL | Wiederherstellungs-Kit und Passphrase liegen getrennt und außerhalb des Servers |
| A.QUELLE | Das GitHub-Konto des Herausgebers ist geschützt (Zwei-Faktor-Anmeldung, Branch-Schutz für `main`); nach `main` gelangen nur geprüfte Stände; die privaten Signaturschlüssel liegen nur beim Herausgeber |
| A.ZEIT | Die Uhr des Servers wird synchronisiert |
| A.ADMIN | Superadmins handeln sorgfältig und prüfen Rechte regelmäßig |

## 3. Sicherheitsziele und Umsetzung

| Ziel | Gegen | Umsetzung | Nachweis |
| --- | --- | --- | --- |
| O.ANMELDUNG | T.ZUGANG | Argon2id, Passwortregeln mit Sperrliste, TOTP und Passkeys, Drosselung, Hinweis bei neuem Browser | `mfa`, `password-policy`, `loginThrottle`, `security-audit-2026-12` |
| O.BERECHTIGUNG | T.RECHTE | Prüfung jeder Route auf dem Server, abgeschottete Gruppen, Passwort und zweiter Faktor vor folgenreichen Aktionen | `route-authorization`, `ticket-route-guard`, `ticket-access`, `admin-rights-profiles` |
| O.SITZUNG | T.SITZUNG | Widerrufbare Sitzungen auf dem Server, `__Host-`-Cookies, CSRF-Schutz, strikte CSP | `session`, `security-hardening`, `app/tests/dast.sh` |
| O.EINGABE | T.EINGABE | Schemaprüfung, Bereinigung, Typprüfung von Dateien, Virenscanner, abgeschottete Umwandlung | `sanitizer`, `uploads`, `office-preview`, `supervisor` |
| O.UEBERTRAGUNG | T.MITSCHNITT | Nur TLS 1.3 mit X25519MLKEM768 (erzwingbar), Datenbank ohne Netz | `app/tests/container.sh` |
| O.SPEICHERUNG | T.DATENTRAEGER | Feld- und Dateiverschlüsselung mit AES-256, Sicherungen mit ML-KEM-1024 verschlüsselt und mit ML-DSA-87 signiert | `crypto`, `mariadb-encryption-at-rest.sh`, `backup-roundtrip.sh` |
| O.UPDATE | T.UPDATE | Manifest mit SHA-256 aller Dateien, nur `origin/main` als Fortsetzung, Freigabe durch root oder Superadmin, automatisches Zurücksetzen. Die Herkunft stützt sich auf A.QUELLE | `online-updates.sh` |
| O.PROTOKOLL | T.SPUREN | Systemprotokoll mit Mindestfristen, Übertragung an ein SIEM | `activity-log`, `retention`, `audit-forward` |

Nachweise ohne Pfad sind Tests unter `app/server/test/` (`<Name>.test.ts`) beziehungsweise `app/tests/`.

## 4. Kryptografische Verfahren

Verfahren, Schlüssellängen, Formate und Schlüsselverwaltung: [Kryptografie](CRYPTOGRAPHY.md). Verwendet werden OpenSSL (über
Node.js und direkt), GnuPG, Caddy und MariaDB. **Keine dieser Bibliotheken wird in einem nach FIPS 140-3 validierten Modul
betrieben.** Wo das vorgeschrieben ist, eignet sich das Produkt nicht ohne Anpassung.

## 5. Offene Punkte für eine Evaluierung

- Prüfstelle und Zertifizierungsstelle auswählen, Schutzprofil und Prüftiefe festlegen.
- Anforderungen formal auf ISO/IEC 15408-2 und -3 abbilden.
- Unabhängige Schwachstellenanalyse und Penetrationstest beauftragen; beides hat nicht stattgefunden.
- Restrisiken aus [Bekannte Grenzen](THREAT_MODEL.md#5-bekannte-grenzen) bewerten und akzeptieren oder behandeln.
