# Betrieb

Alle Befehle werden als root im Installationsverzeichnis (Standard `/opt/ticket-system`) ausgeführt.
Wer als normaler Benutzer angemeldet ist, stellt `sudo` voran.

## Update

### Online (empfohlen)

Updates sind gesperrt, bis root ein Update auf dem Server freigibt. Die Freigabe gilt für genau einen
Commit, einen Lauf und höchstens 24 Stunden:

```bash
cd /opt/ticket-system
bash ops/online-updates.sh enable     # beim ersten Mal: Dienst einrichten; zeigt Version, Änderungen, Prüfsummen
bash ops/online-updates.sh status     # Dienst, Freigabe, Signaturprüfung
bash ops/online-updates.sh disable    # Freigabe zurückziehen, Dienst, Konfiguration und Schlüssel entfernen
```

Danach Systemeinstellungen › Info & Updates › **Jetzt aktualisieren**. Der Updater verbraucht die
Freigabe beim Start und ist danach wieder gesperrt. Ablauf eines Updates:

1. **Prüfung**: freigegebener Commit auf `origin/main` als Fast-Forward, alle Dateien per SHA-256
   gegen `install-manifest.sha256` (bei hinterlegtem GPG-Schlüssel auch die Signatur), keine lokalen
   Änderungen, freier Speicher.
2. **Sicherung**: verschlüsselte Datensicherung der Datenbank.
3. **Herunterladen**: Code auf den geprüften Stand bringen.
4. **Installation**: neues App-Image bauen (die App bleibt bis dahin erreichbar).
5. **Datenbank**: Schema-Abgleich – fehlende Tabellen, Spalten und Indizes werden angelegt, Spalten
   nur verlustfrei erweitert. **Es wird nie etwas gelöscht.**
6. **Neustart**: App starten und auf den Healthcheck warten (ca. eine Minute nicht erreichbar).

Schlägt ein Schritt ab „Herunterladen“ fehl, setzt der Updater automatisch auf die vorherige Version
zurück; die Daten bleiben erhalten. „Erneut ausrollen“ wiederholt den aktuellen Stand nach einem
Abbruch, „Zurücksetzen“ kehrt zur Version vor dem letzten Update zurück. Beides braucht ebenfalls
eine Freigabe (`enable` ohne neue Version gibt dafür frei).

### Manuell

```bash
bash ops/docker/backup.sh
bash ops/verify-and-pull.sh     # zeigt Änderungen, prüft Prüfsummen, übernimmt nach Bestätigung
bash install.sh
```

## Signiertes Release installieren

Der Installationsbefehl im README prüft gegen Hashes aus dem README – das schützt vor
Übertragungsfehlern, nicht vor einem kompromittierten Repository. Für den Produktivbetrieb daher ein
signiertes Release verwenden. `TAG` ist die aktuelle Version von der Releases-Seite, `FPR` der
Fingerabdruck des Signaturschlüssels von einer **zweiten, unabhängigen Stelle** (Website des
Herausgebers):

```bash
TAG=vJJJJ.MM.N FPR=<40-stelliger-Fingerabdruck> bash -c 'set -euo pipefail; apt-get update -qq && apt-get install -y -qq curl gnupg ca-certificates >/dev/null; d=$(mktemp -d); trap "rm -rf \"$d\"" EXIT; export GNUPGHOME="$d/gpg"; mkdir -m 700 "$GNUPGHOME"; gpg --batch --keyserver hkps://keys.openpgp.org --recv-keys "$FPR"; u=https://github.com/ubodigat/Ticket-System-web/releases/download/$TAG; curl -fsSL "$u/install.sh" -o "$d/install.sh"; curl -fsSL "$u/install.sh.asc" -o "$d/install.sh.asc"; curl -fsSL "$u/install-manifest.sha256.txt" -o "$d/manifest-hash"; gpg --batch --status-fd 1 --verify "$d/install.sh.asc" "$d/install.sh" | grep -q "VALIDSIG $FPR"; INSTALL_REF=$TAG INSTALL_SIGNER_FINGERPRINT=$FPR INSTALL_MANIFEST_SHA256=$(cat "$d/manifest-hash") bash "$d/install.sh"'
```

Geprüft wird in dieser Reihenfolge: Schlüssel über den vollständigen Fingerabdruck, Signatur von
`install.sh` vor der Ausführung, danach im Installer die Signatur des Release-Tags und das
Installationsmanifest. Danach geht es wie gewohnt im Setup im Browser weiter.

## Installer-Optionen (Automatisierung)

Ohne Optionen richtet der Installer das Ticketsystem lokal über die IP-Adresse ein; alles Weitere
passiert im Setup. Für unbeaufsichtigte Installationen oder ohne Browser lassen sich dieselben
Einstellungen auch als Optionen übergeben – bei der Erstinstallation an den Befehl aus dem README
angehängt oder später im Installationsverzeichnis mit `--web-only` (ändert nur Webzugang, Office
und Virenscan, ohne Neubau und ohne Datenbankabgleich):

| Option | Wirkung |
|---|---|
| `--domain=NAME` | DNS-Name bzw. IPv4-Adresse; `name.local` wird per mDNS angekündigt |
| `--tls=internal\|acme\|custom` | interne CA, Let’s Encrypt (`--acme-email=…`) oder eigenes Zertifikat |
| `--tls-cert-file=… --tls-key-file=…` | Zertifikat (mit Kette) und unverschlüsselter Schlüssel für `--tls=custom` |
| `--https-port=N` | HTTPS-Port (Standard 443; mit Let’s Encrypt nur 443). Einen HTTP-Port gibt es nicht |
| `--web-mode=direct\|proxy\|tunnel` | Caddy selbst, hinter Reverse Proxy (`--trusted-proxy=IP\|local`) oder Zero-Trust-Tunnel (`--tunnel-token-file=…`) |
| `--enable-office-viewer` / `--disable-office-viewer` | Office-Ansicht; `--office-mode=port\|subdomain`, `--office-port=N`, `--office-domain=…` |
| `--enable-antivirus` / `--disable-antivirus` | Virenscan (ClamAV) |
| `--enable-updates` / `--disable-updates` | Update-Dienst einrichten bzw. entfernen (Freigabe je Update bleibt nötig) |
| `--backup-public-key=…` | eigener öffentlicher Sicherungsschlüssel statt Wiederherstellungs-Kit |
| `--no-assume-yes`, `--dev` | Paketinstallation bestätigen; lokale Testkonfiguration |

```bash
cd /opt/ticket-system
bash install.sh --web-only --domain=helpdesk.example.com --tls=internal --https-port=8443
bash install.sh --web-only --domain=helpdesk.example.com --tls=custom --tls-cert-file=/root/cert.pem --tls-key-file=/root/key.pem
bash install.sh --web-only --enable-office-viewer --office-mode=port --office-port=9443
```

`--web-only` sichert vorher `.env`, ein eigenes Zertifikat und den Tunnel-Token. Schlägt die
Prüfung fehl, wird der vorherige Stand wiederhergestellt und erneut angewendet.

## Umstellung aus der Oberfläche (Host-Dienst)

Setup und **Systemeinstellungen › Domain & HTTPS** stellen über den Host-Dienst
`ops/host-web` (systemd, `/usr/local/libexec/ticket-system-web`) um. Die App legt nur Anfragen in
`/var/lib/ticket-system-web/requests` ab; der Dienst prüft jeden Wert erneut (keine Pfade, Befehle
oder freier Text) und ruft `install.sh --web-only` mit genau diesen Optionen auf.

- Nur Superadmins mit Passwort und 2FA-Code; im Setup nur mit dem Setup-Token.
- Vorher wird der Stand gesichert (`/var/lib/ticket-system-web/backup`, nur root). Schlägt die
  Prüfung der Webseite fehl, wird sofort zurückgestellt.
- Danach ist die Umstellung **offen**: Sie muss innerhalb von 10 Minuten über die **neue Adresse**
  bestätigt werden (Link mit einmaligem Code). Sonst stellt ein Zeitgeber automatisch zurück.
- Neue Ports werden in ufw bzw. firewalld freigegeben, wenn diese aktiv sind.
- Zertifikat, Schlüssel und Tunnel-Token landen nur als Dateien mit Modus 0600 bzw. 0400 auf dem
  Server, nie in Zustand oder Protokoll.

```bash
systemctl status ticket-system-web.path
cat /var/lib/ticket-system-web/state/apply.env /var/lib/ticket-system-web/state/apply.log
```

Das öffentliche CA-Zertifikat steht unter `https://<adresse>/ticket-system-ca.crt` zum Download
bereit; der Fingerabdruck steht in den Systemeinstellungen und in der Installer-Ausgabe.

## HTTPS und Domainwechsel

### Nur HTTPS

Das Ticketsystem spricht ausschließlich HTTPS. Caddy öffnet keinen Port 80, leitet nichts von
`http://` weiter (`auto_https disable_redirects`) und Compose veröffentlicht nur den HTTPS-Port.
Let’s Encrypt prüft per TLS-ALPN-01 über Port 443 (`disable_http_challenge`), deshalb ist mit
Let’s Encrypt nur Port 443 möglich. Auch Reverse Proxy und Tunnel sprechen den Server per HTTPS an
und prüfen dabei das Zertifikat (siehe unten). Firewall-Regeln öffnet der Installer nur für den
HTTPS-Port und ggf. den Office-Port.

Browser, die nur den Namen ohne `https://` bekommen, versuchen teils zuerst HTTP und erreichen dann
nichts. Die Adresse deshalb immer vollständig weitergeben bzw. als Lesezeichen verteilen; nach dem
ersten Besuch erzwingt HSTS ohnehin HTTPS.

Ein Ping bestätigt keine HTTPS-Verbindung. Wenn die Installation für eine IP eingerichtet ist,
kann der Aufruf über eine andere Domain bereits beim TLS-Handshake scheitern (SNI). Das ist
von einer Warnung über eine nicht vertrauenswürdige interne CA zu unterscheiden.

Am einfachsten über **Systemeinstellungen › Domain & HTTPS**. Ohne Oberfläche lässt sich die
bestehende Webkonfiguration auf dem Server reparieren bzw. ändern:

```bash
cd /opt/ticket-system
bash install.sh --web-only --domain=support.example.com --tls=internal
```

Dieser Modus installiert keine Pakete, baut keine Images und führt keinen Datenbankabgleich
aus. App und Caddy werden kurz neu erstellt, damit auch WebAuthn und OAuth die neue Basis-URL
verwenden. Vorher werden `.env`, ein eigenes Zertifikat und der Tunnel-Token gesichert
(`ops/docker/.web-backup.*`, nur für den Lauf). Ungültige Eingaben oder eine fehlgeschlagene
Caddy-Konfigurationsprüfung stellen den alten Stand wieder her, bevor laufende Container ersetzt
werden; schlägt die abschließende Prüfung der Webseite fehl, wird der alte Stand wiederhergestellt
und erneut angewendet.

`--tls=internal` bleibt auch bei späteren Installationsläufen erhalten. Für öffentliches ACME:
`--tls=acme --acme-email=it@example.com` verwenden. Let’s Encrypt muss den Server aus dem
Internet auf Port 443 erreichen (TLS-ALPN-01; Port 80 wird nicht gebraucht). DNS-01 braucht eine
gesonderte Provider-/Issuer-Konfiguration und ist nicht durch die bloße Eingabe einer
E-Mail-Adresse eingerichtet. Der Standardmodus unterstützt hier DNS-Namen
und IPv4-Adressen. Eine Office-Subdomain bleibt bestehen und muss ebenfalls auflösbar sein; beim
Office-Port wandert die Office-Adresse mit der Hauptadresse mit.

Die öffentliche Caddy-CA liegt nach erfolgreicher Prüfung in `ops/tls/ca/ca.crt`:

```bash
openssl x509 -in ops/tls/ca/ca.crt -noout -fingerprint -sha256
curl --cacert ops/tls/ca/ca.crt --resolve support.example.com:443:127.0.0.1 -I https://support.example.com/index.html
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

`--web-mode` legt fest, wer die Verbindungen der Browser annimmt: `direct` (Standard, Caddy
selbst), `proxy` (ein vorgeschalteter Reverse Proxy) oder `tunnel` (Cloudflare-Zero-Trust-Tunnel).
Auch der Abschnitt vom Proxy bzw. Tunnel zum Ticketsystem ist HTTPS: Caddy weist sich mit einem
Zertifikat der internen CA für den öffentlichen Namen aus, Proxy bzw. Tunnel prüfen es. Die
Betriebsart bleibt bei späteren Installer-Läufen erhalten.

```bash
bash install.sh --web-only --domain=support.example.com --web-mode=proxy --trusted-proxy=192.0.2.10 --https-port=8443
bash install.sh --web-only --domain=support.example.com --web-mode=tunnel --tunnel-token-file=/root/tunnel-token
```

Im Proxy- und Tunnel-Betrieb verwendet Caddy `ops/docker/caddy-modes/proxy.caddy`:

- Es werden nur Verbindungen vom eingetragenen Absender angenommen (`UPSTREAM_PROXY_CIDR`, beim
  Tunnel das interne Netz `tunnel`); alle anderen werden ohne Antwort getrennt. So kann niemand
  den Proxy umgehen.
- Die Client-Adresse wird nur von diesem Absender übernommen und von rechts gelesen
  (`trusted_proxies_strict`); eine vom Client vorangestellte Adresse in `X-Forwarded-For` hat
  keine Wirkung. Die App sieht ausschließlich die geprüfte Adresse.
- Die Verbindung zum Browser gilt immer als HTTPS (`X-Forwarded-Proto: https`); Cookies bleiben
  `Secure`.

Hinter Proxy oder Tunnel läuft die Office-Ansicht nur über eine eigene Subdomain (der Proxy bzw.
Tunnel braucht dafür eine zweite Route).

`--trusted-proxy` akzeptiert genau eine IPv4-Adresse oder ein Netz von /16 bis /32. `local` steht
für einen Proxy direkt auf dem Server (Verbindungen kommen dann über das Gateway des Docker-Netzes
`edge` an). Läuft der Proxy selbst als Container in einem anderen Docker-Netz, dessen Netz angeben.
Den HTTPS-Port in der Firewall nur für den Proxy freigeben.

Der Proxy leitet per HTTPS weiter und prüft das Zertifikat gegen die CA des Ticketsystems
(`ops/tls/ca/ca.crt`, auch unter `https://<domain>/ticket-system-ca.crt`) mit dem öffentlichen Namen.
Beispiel für nginx:

```nginx
location / {
    proxy_pass https://192.0.2.20:8443;
    proxy_ssl_server_name on;
    proxy_ssl_name support.example.com;
    proxy_ssl_verify on;
    proxy_ssl_trusted_certificate /etc/nginx/ticket-system-ca.crt;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
}
```

Im Tunnel-Betrieb startet der Installer den Dienst `cloudflared` (Compose-Profil `tunnel`) ohne
Linux-Capabilities, mit schreibgeschütztem Dateisystem und eigenem Netz für die ausgehende
Verbindung. Der Token liegt in `ops/secrets/cloudflared-token` (Modus 0400) und wird als Datei
eingebunden, nicht als Umgebungsvariable. Je öffentlichem Hostnamen eine Route vom Typ **HTTPS**
mit der URL `caddy:443` anlegen und unter *Additional application settings › TLS* „Origin Server
Name“ auf den Hostnamen sowie „CA Pool“ auf `/etc/ticket-system/ca.crt` setzen (die CA wird
schreibgeschützt in den Container eingebunden); „No TLS Verify“ bleibt aus. Caddy ist danach nur
an `127.0.0.1` gebunden; eingehende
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

## Sicherung in der Oberfläche

Unter **Systemeinstellungen › Info & Updates** erstellen und spielen Superadmins mit Passwort und
2FA-Code eine Sicherung der Datenbank ein (Tickets, Personen, Einstellungen, Anhänge; höchstens
512 MB).

- **Verschlüsselt:** AES-256-GCM, der Schlüssel entsteht per scrypt aus der Sicherungs-Passphrase
  (mindestens 16 Zeichen, nicht trivial; die Oberfläche kann eine sichere erzeugen). Lesbar ohne
  Passphrase sind nur Formatversion, Installationskennung, Version, Schema-Stand und Zeitpunkt –
  auch diese sind gegen Veränderung geschützt. Zum Einspielen wird zusätzlich der SHA-256-Hash
  verlangt, der beim Erstellen angezeigt wurde.
- **In jede Installation einspielbar:** Die Datenschlüssel liegen im verschlüsselten Inhalt bei und
  werden beim Einspielen mit dem Hauptschlüssel der Zielinstallation neu umhüllt; alle
  verschlüsselten Felder werden für die Zielinstallation umgeschlüsselt. **Wer Datei und Passphrase
  hat, kann deshalb alle Daten lesen** – die Passphrase getrennt von der Datei aufbewahren.
- **Versionen:** Eine Sicherung aus einer älteren Version wird wie bei einem Update angepasst
  (nicht mehr verwendete Felder entfallen, neue Pflichtfelder erhalten Standardwerte). Eine
  Sicherung aus einer neueren Version wird abgelehnt – zuerst die Zielinstallation aktualisieren.
- **Warnhinweise:** Weichen Installation oder Version ab, zeigt die Oberfläche das nach dem
  Hochladen an; eingespielt wird erst nach ausdrücklicher Bestätigung (auch serverseitig geprüft).
- **Danach:** Alle Sitzungen, gemerkten Geräte und offenen Aufträge sind verworfen; die
  Neuverschlüsselung läuft im Hintergrund neu an. Passkeys funktionieren nur unter derselben
  Adresse wie in der Quelle. 2FA-Wiederherstellungscodes, die vor dem 30.11.2026 erstellt wurden,
  gelten nur in ihrer ursprünglichen Installation und müssen dort neu erstellt werden.
- Sicherungen, die vor dem 30.11.2026 erstellt wurden (Format 1), lassen sich weiterhin
  einspielen, aber nur in derselben Installation.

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
automatisch für Online-Updates hinterlegt. Ab dann muss jede freigegebene Version mit diesem Schlüssel
signiert sein.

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
