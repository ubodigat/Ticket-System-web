# Betrieb

Alle Befehle werden als root im Installationsverzeichnis (Standard `/opt/ticket-system`) ausgeführt.

## Update

### Online (empfohlen)

Systemeinstellungen › Info & Updates › **Jetzt aktualisieren**. Voraussetzung: Online-Updates
eingeschaltet -- ein Befehl, danach läuft alles über die Oberfläche:

```bash
sudo bash ops/online-updates.sh enable     # prüft und hinterlegt den Signaturschlüssel, startet den Host-Dienst
sudo bash ops/online-updates.sh disable    # entfernt Host-Dienst, Konfiguration und Schlüssel
sudo bash ops/online-updates.sh status
```

Solange Online-Updates aktiv sind, zeigt Info & Updates einen Warnhinweis. Ablauf eines Updates:

1. **Prüfung**: Signatur des Ziel-Commits bzw. Release-Tags, keine lokalen Änderungen, freier Speicher.
2. **Sicherung**: verschlüsselte Datensicherung der Datenbank.
3. **Herunterladen**: Code auf den geprüften Stand bringen.
4. **Installation**: neues App-Image bauen (die App bleibt bis dahin erreichbar).
5. **Datenbank**: Schema-Abgleich – fehlende Tabellen, Spalten und Indizes werden angelegt, Spalten
   nur verlustfrei erweitert. **Es wird nie etwas gelöscht.**
6. **Neustart**: App starten und auf den Healthcheck warten (ca. eine Minute nicht erreichbar).

Schlägt ein Schritt ab „Herunterladen“ fehl, setzt der Updater automatisch auf die vorherige Version
zurück; die Daten bleiben erhalten. „Erneut ausrollen“ wiederholt den aktuellen Stand nach einem
Abbruch, „Zurücksetzen“ kehrt zur Version vor dem letzten Update zurück.

### Manuell

```bash
bash ops/docker/backup.sh
bash ops/verify-and-pull.sh
bash install.sh
```

## HTTPS und Domainwechsel

Ein Ping bestätigt keine HTTPS-Verbindung. Wenn die Installation für eine IP eingerichtet ist,
kann der Aufruf über eine andere Domain bereits beim TLS-Handshake scheitern (SNI). Das ist
von einer Warnung über eine nicht vertrauenswürdige interne CA zu unterscheiden.

Nach Aktualisierung des Codes kann nur die bestehende Webkonfiguration repariert werden:

```bash
cd /opt/ticket-system
bash install.sh --web-only --domain=support.example.com --tls=internal
```

Dieser Modus installiert keine Pakete, baut keine Images und führt keinen Datenbankabgleich
aus. App und Caddy werden kurz neu erstellt, damit auch WebAuthn und OAuth die neue Basis-URL
verwenden. Vorher wird `.env` als `.env.web-backup.*` mit Modus 0600 gesichert. Diese Sicherung
enthält Geheimnisse und gehört weder in Git noch in Support-Anfragen. Ungültige Eingaben oder
eine fehlgeschlagene Caddy-Konfigurationsprüfung stellen die alte `.env` wieder her, bevor
laufende Container ersetzt werden. Bei späteren Start-/TLS-Fehlern bleiben Sicherung und
Diagnose erhalten; es erfolgt keine automatische Datenrücksicherung.

`--tls=internal` bleibt auch bei späteren Installationsläufen erhalten. Für öffentliches ACME:
`--tls=acme --acme-email=it@example.com` verwenden. Öffentliche Zertifikatsvalidierung muss
funktionieren; DNS-01 braucht eine gesonderte Provider-/Issuer-Konfiguration und ist nicht durch
die bloße Eingabe einer E-Mail-Adresse eingerichtet. Der Standardmodus unterstützt hier DNS-Namen
und IPv4-Adressen. Die eigene Office-Subdomain bleibt bestehen und muss ebenfalls auflösbar sein.

Die öffentliche Caddy-CA liegt nach erfolgreicher Prüfung in `ops/tls/caddy-root.crt`:

```bash
openssl x509 -in ops/tls/caddy-root.crt -noout -fingerprint -sha256
curl --cacert ops/tls/caddy-root.crt --resolve support.example.com:443:127.0.0.1 -I https://support.example.com/index.html
docker compose -f ops/docker/docker-compose.yml --env-file ops/docker/.env logs --tail=80 caddy app
```

Bei abweichenden Ports oder Bind-Adressen den Diagnosebefehl entsprechend anpassen. Am Client
denselben Hostnamen verwenden, seine DNS-Auflösung prüfen und nur das verifizierte öffentliche
CA-Zertifikat als vertrauenswürdig importieren. Niemals den privaten CA-Schlüssel weitergeben.
Ein Domainwechsel kann neue Passkey-Registrierungen und angepasste OAuth-Redirect-URIs erfordern.

Der Installer prüft lokal mit passendem SNI und Zertifikatsprüfung; er kann weder Client-DNS
noch Firewalls auf Virtualisierungs-Host oder Router oder Browser-Vertrauen aus der Ferne bestätigen. `/health` ist
öffentlich absichtlich gesperrt. Ein `curl -k` dient höchstens zur Diagnose, nicht als Nachweis
gültiger Zertifikate oder als dauerhafte Lösung.

### Reverse Proxy und Zero-Trust-Tunnel

`--web-mode` legt fest, wer HTTPS beendet: `direct` (Standard, Caddy selbst), `proxy` (ein
vorgeschalteter Reverse Proxy) oder `tunnel` (Cloudflare-Zero-Trust-Tunnel). Die Betriebsart
bleibt bei späteren Installer-Läufen erhalten.

```bash
bash install.sh --web-only --domain=support.example.com --web-mode=proxy --trusted-proxy=192.0.2.10 --http-port=8080
bash install.sh --web-only --domain=support.example.com --web-mode=tunnel --tunnel-token-file=/root/tunnel-token
```

Im Proxy- und Tunnel-Betrieb verwendet Caddy `ops/docker/caddy-modes/proxy.caddy`:

- Es werden nur Verbindungen vom eingetragenen Absender angenommen (`UPSTREAM_PROXY_CIDR`, beim
  Tunnel das interne Netz `tunnel`); alle anderen werden ohne Antwort getrennt. So kann niemand
  den Proxy umgehen und unverschlüsselt mit dem Ticketsystem sprechen.
- Die Client-Adresse wird nur von diesem Absender übernommen und von rechts gelesen
  (`trusted_proxies_strict`); eine vom Client vorangestellte Adresse in `X-Forwarded-For` hat
  keine Wirkung. Die App sieht ausschließlich die geprüfte Adresse.
- Die Verbindung zum Browser gilt immer als HTTPS (`X-Forwarded-Proto: https`); Cookies bleiben
  `Secure`.

`--trusted-proxy` akzeptiert genau eine IPv4-Adresse oder ein Netz von /16 bis /32. `local` steht
für einen Proxy direkt auf dem Server (Verbindungen kommen dann über das Gateway des Docker-Netzes
`edge` an). Läuft der Proxy selbst als Container in einem anderen Docker-Netz, dessen Netz angeben.
Den HTTP-Port in der Firewall nur für den Proxy freigeben.

Im Tunnel-Betrieb startet der Installer den Dienst `cloudflared` (Compose-Profil `tunnel`) ohne
Linux-Capabilities, mit schreibgeschütztem Dateisystem und eigenem Netz für die ausgehende
Verbindung. Der Token liegt in `ops/secrets/cloudflared-token` (Modus 0400) und wird als Datei
eingebunden, nicht als Umgebungsvariable. Caddy ist danach nur an `127.0.0.1` gebunden; eingehende
Ports sind nicht nötig, ausgehend muss Port 7844 (TCP/UDP) zu Cloudflare erlaubt sein. Cloudflare
begrenzt einzelne Anfragen je nach Tarif (Free/Pro: 100 MB): Anhänge laufen in 8-MB-Teilen und
sind nicht betroffen, große Datensicherungen auf dem Server mit `ops/docker/restore.sh` einspielen.

```bash
docker compose -f ops/docker/docker-compose.yml --env-file ops/docker/.env logs --tail=80 caddy app cloudflared
```

Der Ein-Befehl-Installer überschreibt keine lokalen Quellcodeänderungen mehr: Vor dem
Aktualisieren eines vorhandenen Checkouts bricht er bei geänderten oder unversionierten
Quelldateien ab. Änderungen zuerst prüfen und erhalten; ignorierte Konfiguration/Schlüssel
bleiben hiervon ausgenommen.

## Datenbankschema

Es gibt keine Migrationsdateien. `apps/server/src/db/schema.ts` beschreibt das vollständige Schema,
`node dist/cli/schema.js` gleicht eine Datenbank damit ab (Installer und Updater rufen das auf).
`--check` zeigt nur an, was zu tun wäre. Weicht eine Spalte so ab, dass eine Anpassung Daten kosten
könnte, bricht der Abgleich ab, bevor irgendetwas geändert wird.

Die App startet nur, wenn die Datenbank zum Schema des Codes passt.

## Sicherung

| Teil | Inhalt | Wo |
| --- | --- | --- |
| Datensicherung | Datenbank-Dump, asymmetrisch verschlüsselt | `ops/backups/` + externe Kopie |
| Wiederherstellungs-Kit | KEK, `.env`, TLS, Schlüssel der Dateiverschlüsselung, privater Sicherungsschlüssel | **nicht auf dem Server** |

- Einmalig: `bash ops/docker/backup.sh --init-keys` (macht der Installer bei der Ersteinrichtung und
  zeigt Kit-Pfad und Passphrase einmal an).
- Täglich automatisch (systemd-Timer `ticket-system-backup.timer`) und vor jedem Update.
- Nach einer KEK-Rotation: `bash ops/docker/backup.sh --recovery-kit`.

### Externe Kopie

In `ops/docker/.env` eintragen:

```
# restic (z. B. rest-server mit --append-only)
BACKUP_RESTIC_REPOSITORY=rest:https://backup.example.com/ticket-system
BACKUP_RESTIC_PASSWORD_FILE=/root/.restic-ticket-system
# oder S3 mit Object Lock (aws CLI)
BACKUP_S3_URI=s3://firma-backups/ticket-system
```

Solange keine externe Kopie besteht, warnt die Oberfläche. Ebenso, solange ein Wiederherstellungs-Kit
unter `ops/` liegt: Kit herunterladen, getrennt von der Passphrase aufbewahren, dann
`shred -u ops/recovery-kit-*`.

### Löschkonzept für Sicherungen

Sicherungen enthalten personenbezogene Daten und erben die Löschfristen der Anwendung (Protokolle 90
bzw. 365 Tage, IP-Adressen 30 Tage, Sitzungen 30 Tage) erst, wenn sie selbst ablaufen. Die längste
Verweildauer eines gelöschten Datensatzes ist deshalb die Aufbewahrungsdauer der Sicherungen.

| Ort | Aufbewahrung | Festgelegt durch |
| --- | --- | --- |
| `ops/backups/` | die neuesten `BACKUP_KEEP_LOCAL` Sicherungen (Standard 14 = 14 Tage bei täglichem Timer) | `ops/docker/.env` |
| restic | `restic forget --keep-daily 14 --keep-monthly 6 --prune` | Betreiber des Repositories (der Server schreibt nur, `--append-only`) |
| S3 | Object-Lock-Aufbewahrung plus Lifecycle-Regel (z. B. 180 Tage) | Bucket-Konfiguration |
| Sicherung aus der Oberfläche | Datei der herunterladenden Person | eigenes Löschkonzept der Organisation |

- Werte in das Verzeichnis der Verarbeitungstätigkeiten übernehmen und mit Revision bzw.
  Betriebsrat abstimmen.
- Wird eine ältere Sicherung eingespielt, kehren zwischenzeitlich gelöschte Daten zurück. Löschungen
  nach Art. 17 seit dem Sicherungszeitpunkt danach erneut ausführen; das Systemprotokoll
  (`users.delete`, `privacy.*`) zeigt, welche.

## Auskunft und Datenexport (DSGVO Art. 15 und 20)

- Jede Person: Einstellungen › Datenschutz › „Meine Daten exportieren“ (Passwort, ggf. 2FA).
- Superadmin für eine andere Person (z. B. ohne eigenen Zugang): Benutzerverwaltung › Auskunft
  (Passwort und TOTP).
- Der Export ist eine JSON-Datei mit allen Daten der Person, entschlüsselt: Konto, Einstellungen,
  Gruppen, Abwesenheiten, Sitzungen, Benachrichtigungen, eigene Tickets mit Gesprächsverlauf, eigene
  Nachrichten, Zeiten, persönliche Aufgaben und das eigene Aktivitätsprotokoll. Nicht enthalten sind
  Geheimnisse (Passwort-Hash, TOTP-Geheimnis, Tokens), interne Notizen und Tickets anderer Personen.
- Jeder Export steht im Systemprotokoll (`privacy.export_self`, `privacy.export_subject`).

## Rechte für Admin-Konten

Superadmins vergeben im Benutzer-Assistenten (Schritt „Rechte“) Rechte in vier Gruppen; je Gruppe
gibt es ein Sammel-Häkchen:

| Gruppe | Rechte |
| --- | --- |
| Verwaltung | Konto-Anfragen, Benutzerverwaltung (nur Benutzer), 2FA zurücksetzen, System-Logs |
| Funktionen | Textbausteine, Auswertung, wiederkehrende Tickets, Tipps (F&A) pflegen, Wissensdatenbank (keine/lesen/bearbeiten) |
| Module | Genehmigungen entscheiden, Genehmigungsworkflow einstellen, Lösungsfristen einstellen |
| Systemeinstellungen | Allgemein, Ticketformular, Kategorien, Unternehmen & Branding, Ticketnummern, Benachrichtigungen |

Ein Admin mit einem Einstellungsrecht sieht in den Systemeinstellungen nur diese Bereiche. Der Server
prüft jeden geänderten Schlüssel (`domain/adminPermissions.ts`); Sicherheit, E-Mail, LDAP, Outlook,
Module, Update/Sicherung, Konto-Selbstverwaltung und die Sichtbarkeit von Kontaktdaten bleiben
Superadmins vorbehalten. Jede Änderung steht mit den geänderten Schlüsseln im Systemprotokoll
(`settings.updated`).

## Kontaktdaten und Konto-Selbstverwaltung

Systemeinstellungen › Kontaktdaten & Profile (nur Superadmins):

- **Konto-Selbstverwaltung**: welche Angaben Personen unter Einstellungen › Konto selbst ändern
  (Name, E-Mail, Abteilung, Funktion, Standort, Gebäude, Raum, Personalnummer, Kostenstelle,
  Eintrittsdatum, Telefon, Mobil, Arbeitszeiten, Erreichbarkeit). Rolle, Gruppen und vorgesetzte
  Person sind nie selbst änderbar. Der Server übernimmt nur freigegebene Teile.
- **Kontaktdaten für Admins**: welche Angaben Admins im Ticket (Name › „Kontaktdaten anzeigen“) und
  im Personenverzeichnis sehen -- Standard, abweichend je Gruppe oder je Admin-Konto (die genaueste
  Regel gilt). Superadmins und Admins mit Benutzerverwaltung sehen immer alles.

## Ticket-Sichtbarkeit

Admins sehen eigene, ihnen zugewiesene und beteiligte Tickets sowie Tickets ihrer Gruppe (mit Ober- und
Untergruppen). Tickets ohne Gruppe sehen sie zusätzlich, wenn niemand zugewiesen ist oder die
Kategorie „Allgemein“ lautet. Gruppen sind abgeschottet: ein Ticket der Gruppe „Personal“ sieht
außerhalb dieser Gruppe nur, wer zugewiesen oder beteiligt ist, und Superadmins. Die Prüfung gilt für
jede Route unter `/api/v2/tickets/:id` (Antwort 404), für Benachrichtigungen, Aufgabenlisten und
Berichte.

Zugriffe außerhalb der eigenen Gruppe vor dieser Änderung finden (MariaDB):

```sql
SELECT g.created_at, g.actor_username, g.action, g.target_id
FROM global_audit_log g
JOIN tickets t ON t.id = g.target_id
JOIN users u ON u.id = g.actor_user_id AND u.role = 'admin'
WHERE g.action LIKE 'request:% /api/v2/tickets/:id%'
  AND t.assigned_group_id IS NOT NULL
  AND (t.assigned_to_user_id IS NULL OR t.assigned_to_user_id <> g.actor_user_id)
  AND (t.created_by_user_id IS NULL OR t.created_by_user_id <> g.actor_user_id)
  AND NOT EXISTS (SELECT 1 FROM ticket_participants p WHERE p.ticket_id = t.id AND p.user_id = u.id)
  AND NOT EXISTS (SELECT 1 FROM user_groups ug WHERE ug.user_id = u.id AND ug.group_id = t.assigned_group_id)
ORDER BY g.created_at DESC;
```

(Ober- und Untergruppen berücksichtigt die Abfrage nicht; Treffer einzeln prüfen.)

## Wiederherstellung

```bash
# Restore-Test (verändert nichts):
bash ops/docker/restore.sh --verify recovery-kit-*.tar.gz.gpg ops/backups/ticket-system-data-*.sql.gz.gpg
# Wiederherstellen auf diesem Server:
bash ops/docker/restore.sh recovery-kit-*.tar.gz.gpg ops/backups/ticket-system-data-*.sql.gz.gpg
bash install.sh
# Neuer, leerer Server: Installer ausführen, dann
bash ops/docker/restore.sh --with-secrets recovery-kit-*.tar.gz.gpg ticket-system-data-*.sql.gz.gpg
bash install.sh
```

Eine ältere Sicherung lässt sich nach einem Update einspielen; der anschließende Installer-Lauf bringt
das Schema auf den aktuellen Stand, ohne Daten zu verlieren. Restore-Test mindestens vierteljährlich
durchführen und dokumentieren.

## Schlüsselrotation

```bash
bash ops/docker/rotate-keys.sh status
bash ops/docker/rotate-keys.sh kek   # KEK möglicherweise offengelegt
bash ops/docker/rotate-keys.sh dek   # DEKs möglicherweise offengelegt
bash ops/docker/backup.sh --recovery-kit
```

Details: [Kryptografie](CRYPTOGRAPHY.md).

## Release erstellen (Maintainer)

Vertrauensanker der Installation ist ein Signaturschlüssel, dessen Fingerabdruck an einer vom
Repository unabhängigen Stelle veröffentlicht ist (z. B. eigene Website).

1. Einmalig: Signaturschlüssel erzeugen (`gpg --quick-gen-key "Name <mail>" ed25519 sign 2y`), dann
   `bash ops/release/create-release.sh init <SCHLÜSSEL-ID>` -- schreibt `ops/release-signing-key.asc`
   (genau ein Schlüssel) und zeigt den Fingerabdruck. Datei committen, Fingerabdruck auf der eigenen
   Website veröffentlichen, Schlüssel auf keys.openpgp.org hochladen, `git config user.signingkey <FPR>`.
2. Je Release: `node ops/create-install-manifest.mjs`, Commit, dann
   `bash ops/release/create-release.sh tag vJJJJ.MM.N`. Das Skript prüft sauberen Stand, Manifest und
   Schlüssel, legt den signierten Tag an und erzeugt unter `release-assets/<version>/` die Assets
   `install.sh`, `install.sh.asc` und `install-manifest.sha256.txt`. Gepusht wird nichts.
3. `git push origin main vJJJJ.MM.N`, GitHub-Release anlegen, die drei Dateien anhängen.

Installation eines Releases: `INSTALL_REF=vJJJJ.MM.N INSTALL_SIGNER_FINGERPRINT=<FPR> bash install.sh`.
Der Installer akzeptiert nur einen Tag, dessen Signatur vom veröffentlichten Hauptschlüssel stammt
(VALIDSIG), und nur eine Schlüsseldatei mit genau diesem einen Schlüssel. Derselbe Schlüssel wird
automatisch für Online-Updates hinterlegt; Updates über die Oberfläche funktionieren damit, sobald
Releases signiert sind.

## Container-Härtung

`app`, `mariadb` und `caddy` laufen ohne Linux-Capabilities (nur die nötigsten werden ergänzt), mit
`no-new-privileges`, Speicher- und CPU-Grenzen; `app` und `caddy` mit nur lesbarem Dateisystem.

Das App-Image enthält nur Laufzeit-Abhängigkeiten (`npm ci --omit=dev`). Der Build-Kontext ist per
`.dockerignore` auf eine Positivliste beschränkt -- Schlüssel, Sicherungen, Kits und `.env`-Dateien
erreichen den Docker-Daemon nie.

### Speicherbedarf

Upload-Abschluss, Typprüfung und Virenscan arbeiten Teilstück für Teilstück (höchstens 8 MB je
Abschluss, zwei gleichzeitig); Sicherung und Wiederherstellung in der Oberfläche halten höchstens die
verschlüsselte Datei (bis 512 MB). Das Speicherlimit von 2 GB der App reicht damit auch bei einem
Upload-Limit von 2000 MB. Für Images einmal `trivy image <image>` oder `grype <image>` auf dem Host
laufen lassen.

## Rate-Limits

Enge Limits (Anmeldung, MFA, Setup, Passwort, Update, Sicherung) zählen in der Datenbank und gelten
über Neustarts hinweg. Das grobe globale Limit gegen Überlastung liegt im Speicher.
