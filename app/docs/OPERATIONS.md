# Betrieb

Alle Befehle werden als root im Installationsverzeichnis (Standard `/opt/ticket-system`) ausgeführt.
Wer als normaler Benutzer angemeldet ist, stellt `sudo` voran.

## Update

### Online (empfohlen)

Bei der Ersteinrichtung wird gewählt, ob Updates aktiviert sind:

- **Aktiviert:** Superadmins spielen Updates direkt in der Oberfläche ein. Das gibt es nur für signierte
  Versionen, also wenn die Signaturschlüssel des Herausgebers hinterlegt sind ([Signaturprüfung](#signaturprüfung)).
- **Deaktiviert** (Voreinstellung): root gibt jedes Update auf dem Server frei. Die Freigabe gilt für genau
  einen Commit, einen Lauf und höchstens 24 Stunden.

```bash
cd /opt/ticket-system
bash app/scripts/online-updates.sh enable --always   # Updates dauerhaft aktivieren
bash app/scripts/online-updates.sh enable            # nur das nächste Update freigeben; zeigt Version, Änderungen, Prüfsummen
bash app/scripts/online-updates.sh status            # Dienst, Einstellung, Freigabe, Signaturprüfung
bash app/scripts/online-updates.sh disable           # Updates abschalten; Dienst, Konfiguration und Schlüssel entfernen
```

Danach Systemeinstellungen › Info & Updates › **Jetzt aktualisieren**. Eine einzelne Freigabe verbraucht der
Updater beim Start und ist danach wieder gesperrt. In der Oberfläche lassen sich aktivierte Updates
ausschalten, aber nicht wieder einschalten; das geht nur auf dem Server. Ablauf eines Updates:

1. **Prüfung**: Commit auf `origin/main` als Fast-Forward, alle Dateien per SHA-256
   gegen `install/install-manifest.sha256`, bei hinterlegten Schlüsseln beide Signaturen, dieselbe MariaDB-Reihe
   ([MariaDB-Version](#mariadb-version)), keine lokalen Änderungen, freier Speicher.
2. **Sicherung**: verschlüsselte Datensicherung der Datenbank.
3. **Herunterladen**: Code auf den geprüften Stand bringen.
4. **Installation**: neues App-Image bauen (die App bleibt bis dahin erreichbar).
5. **Datenbank**: Schema-Abgleich – fehlende Tabellen, Spalten und Indizes werden angelegt, Spalten
   nur verlustfrei erweitert. **Eure Daten bleiben erhalten**; gelöscht werden nur Reste ausdrücklich entfernter Funktionen.
6. **Neustart**: App starten und auf den Healthcheck warten (ca. eine Minute nicht erreichbar).

Schlägt ein Schritt ab „Herunterladen“ fehl, setzt der Updater automatisch auf die vorherige Version
zurück; die Daten bleiben erhalten. „Erneut ausrollen“ wiederholt den aktuellen Stand nach einem
Abbruch, „Zurücksetzen“ kehrt zur Version vor dem letzten Update zurück. Sind Updates deaktiviert,
braucht beides ebenfalls eine Freigabe (`enable` ohne neue Version gibt dafür frei).

### Signaturprüfung

Prüfsummen zeigen nur, dass nichts beschädigt wurde. Von wem eine Version stammt, zeigt erst die Signatur. Jede signierte
Version trägt zwei, eine klassische (OpenPGP) und eine quantensichere (ML-DSA-87), beide am Release-Tag.

- Liegt der installierten Version `install/release-signing-key.asc` bei, hinterlegen Installer und `online-updates.sh` beide
  Schlüssel unter `/etc/ticket-system-updater/keys` (nur root). Ab dann nimmt der Server nur Versionen mit einem
  Release-Tag an, der beide Signaturen trägt; ein Update kann die hinterlegten Schlüssel nicht austauschen.
- Angeboten wird die neueste signierte Version. Spätere Änderungen ohne Tag, zum Beispiel von Dependabot, übergeht der
  Updater, bis der Herausgeber sie als Version signiert.
- Liegt auf dem Server nur einer der beiden Schlüssel, wird jede Version abgelehnt. `bash install/install.sh` ergänzt den
  fehlenden, sofern der vorhandene zur installierten Version passt.
- Den Fingerabdruck mit der Angabe auf der Website des Herausgebers vergleichen: `bash app/scripts/online-updates.sh status`.
- **Ohne hinterlegte Schlüssel** gibt es keine dauerhaft aktivierten Updates: Jedes Update braucht eine Freigabe durch root
  (`enable`), und die Oberfläche weist darauf hin. Eine früher ohne Schlüssel gewählte dauerhafte Erlaubnis gilt dann als
  „Freigabe je Update“. Auch der Update-Dienst selbst ersetzt sich nur durch eine signierte Version; sonst meldet der Lauf,
  dass `bash install/install.sh` nötig ist.
- Von Hand hinterlegen, etwa nach einem Schlüsselwechsel des Herausgebers:
  `bash app/scripts/online-updates.sh enable --key=<schluessel.asc> --fingerprint=<FPR>`. Der Fingerabdruck umfasst beide
  Schlüssel: `<OpenPGP, 40 Zeichen>:<ML-DSA-87, 64 Zeichen>`.

### MariaDB-Version

Das Ticketsystem nutzt MariaDB 12.3 mit Langzeitpflege bis 06/2029. Ein Wechsel auf eine neue Reihe (zum Beispiel 12.3 auf
13.1) baut die Datenbankdateien um und lässt sich nicht zurücknehmen: Die bisherige Version startet danach nicht mehr auf
diesen Dateien, und auch „Zurücksetzen“ führt nicht zurück. Online-Updater, `verify-and-pull.sh` und der
Installationsbefehl brechen deshalb vor jeder Änderung ab, wenn eine neue Version die Reihe wechselt. Freigeben kann nur
root, für genau die Zielreihe:

```bash
bash app/scripts/backup.sh                                  # vorher sichern
install -d -m 0700 /etc/ticket-system-updater
touch /etc/ticket-system-updater/allow-dbseries-13.1        # Beispiel: Wechsel auf 13.1 erlauben
```

Die Datei darf danach liegen bleiben; sie gilt nur für diese eine Reihe. Ein Zurücksetzen über eine Reihe hinweg geht nur
über eine Datensicherung (`app/scripts/restore.sh`).

### Systempakete

Unabhängig von neuen Versionen holt der Server jede Nacht zwischen 4:00 und 4:45 Uhr Sicherheitsupdates für die Programme in
den beiden Containern, zum Beispiel LibreOffice, ClamAV, OpenSSL und MariaDB (systemd-Timer `ticket-system-refresh.timer`).
Der Code des Ticketsystems ändert sich dabei nie.

1. Prüfen, ob es Updates gibt. Wenn nicht, passiert nichts: kein Neubau, kein Neustart.
2. Images neu bauen; das Ticketsystem läuft weiter.
3. Verschlüsselte Datensicherung.
4. Betroffene Container neu starten (meist unter einer Minute nicht erreichbar).

Scheitert ein Schritt, laufen die bisherigen Images weiter. Ergebnis und nötiger Befehl stehen unter
**Systemeinstellungen › Info & Updates**. Von Hand:

```bash
bash app/scripts/refresh-packages.sh                 # jetzt prüfen und bei Bedarf aktualisieren
bash app/scripts/refresh-packages.sh --force         # beide Images in jedem Fall neu bauen
journalctl -u ticket-system-refresh.service -n 100   # Ausgabe des letzten Laufs
systemctl list-timers ticket-system-refresh.timer    # nächster Lauf
```

- Nötig sind 4 GB freier Speicher und Zugang zu den Paketquellen von Debian, Ubuntu und MariaDB, beim Neubau auch zu
  Docker Hub, npm und Go.
- Eigene Änderungen am Code verhindern den Lauf: Neu gebaut wird nur genau der Stand, der schon läuft.
- **Abschalten:** `PACKAGE_REFRESH=false` in `app/config/.env` eintragen und `bash install/install.sh` ausführen. Dann kommen
  Sicherheitsupdates der Systempakete nur noch mit einer neuen Version oder einem erneuten Lauf des Installers.
- Das Betriebssystem des Servers selbst gehört nicht dazu. Dafür `unattended-upgrades` einrichten.

### Manuell

```bash
bash app/scripts/backup.sh
bash app/scripts/verify-and-pull.sh     # zeigt Änderungen, prüft die Prüfsummen, übernimmt nach Bestätigung
bash install/install.sh
```

## Installer-Optionen

Ohne Optionen richtet der Installer alles Nötige ein. Adresse, Zertifikat, Proxy und Virenscanner stellt
man danach in der Oberfläche ein.

| Option | Wirkung |
|---|---|
| `--https-port=N` | anderer HTTPS-Port (Standard 443). Let’s Encrypt braucht 443 |
| `--reset-address` | Adresse, Zertifikat und Proxy auf den Auslieferungszustand setzen (Notfall) |
| `--enable-updates` / `--disable-updates` | Online-Updates dauerhaft aktivieren bzw. abschalten und den Dienst entfernen |
| `--backup-public-key=DATEI` | eigene öffentliche Sicherungsschlüssel statt neu erzeugter ([Eigene Schlüssel](#eigene-sicherungsschlüssel)) |

```bash
cd /opt/ticket-system
bash install/install.sh --https-port=8443
```

Ein weiterer Lauf behält Schlüssel, Daten und Einstellungen. Geänderte oder zusätzliche Quelldateien
überschreibt der Installer nicht: Er bricht ab und nennt sie.

## Adresse und HTTPS

Eingestellt wird alles unter **Systemeinstellungen › Adresse & HTTPS** (nur Superadmins, mit Passwort und
2FA-Code). Die Änderung gilt sofort; kein Container wird neu gestartet. Lehnt der eingebaute Webserver
(Caddy) die Einstellungen ab, bleibt der bisherige Stand bestehen.

| Feld | Bedeutung |
|---|---|
| Adresse | Name oder IPv4-Adresse, unter der alle das Ticketsystem öffnen. Leer = IP-Adresse des Servers |
| Zertifikat | selbst signiert, Let’s Encrypt (Prüfung per DNS oder über Port 443, mit E-Mail-Adresse) oder eigenes Zertifikat als PEM |
| Proxy | IP-Adresse eines vorgeschalteten Reverse Proxys oder Tunnels |

- **Immer erreichbar:** Über die IP-Adresse des Servers antwortet das Ticketsystem zusätzlich mit dem selbst
  signierten Zertifikat. Andere Namen weist es ab (Antwort 421).
- **Nur TLS 1.3:** Alle aktuellen Browser können das. Geräte und Programme ohne TLS 1.3 (z. B. Windows 10 mit alten
  Programmen, Java 8 ohne Updates) erreichen das Ticketsystem nicht.
- **Nur quantensichere Verbindungen** (voreingestellt aus): lehnt Geräte ohne X25519MLKEM768 ab. Nötig sind Chrome oder Edge
  ab 131, Firefox ab 132, Safari ab 26, bei einem Proxy davor auch dieser. Sperrt man sich aus:
  `bash install/install.sh --reset-address`. Hintergrund:
  [Kryptografie](CRYPTOGRAPHY.md#nur-quantensichere-verbindungen).
- **Nur HTTPS:** Port 80 wird nicht geöffnet. Let’s Encrypt prüft über Port 443 (TLS-ALPN-01). Der Name
  muss im öffentlichen DNS auf den Anschluss zeigen; Status und Fehlermeldung stehen in der Oberfläche.
- **Let’s Encrypt nur intern:** siehe [Gültiges Zertifikat ohne Zugriff aus dem Internet](#gültiges-zertifikat-ohne-zugriff-aus-dem-internet).
- **Eigenes Zertifikat:** Zertifikat mit Zwischenzertifikaten und unverschlüsselter Schlüssel. Geprüft
  werden Format, Ablauf, Name und ob der Schlüssel passt. Danach ruft das Ticketsystem die Adresse selbst ab: Kommt
  das Zertifikat nicht an, gelten wieder die bisherigen Einstellungen. „Auslieferung“ zeigt den aktuellen Stand. Vor
  dem Ablauf ein neues hochladen; drei Wochen vorher erscheint dort ein Hinweis.
- **Stammzertifikat** für die Arbeitsplätze: `https://<Adresse>/ticket-system-ca.crt`. Der Fingerabdruck
  steht in der Oberfläche und in der Ausgabe des Installers. Es ist auf die Adressen dieses Ticketsystems
  beschränkt (Name Constraints) und sein Schlüssel wird nach dem Ausstellen verworfen: Selbst wer den Server
  übernimmt, kann damit keine Zertifikate für andere Webseiten erzeugen. Das Serverzertifikat erneuert sich
  von selbst.
- **Neue Adresse = neues Stammzertifikat:** Kommt ein Name oder eine IP-Adresse dazu, die das bisherige nicht
  abdeckt, entsteht ein neues. Die Oberfläche sagt das nach dem Speichern an; das neue verteilen und das alte
  von den Arbeitsplätzen entfernen.
- **Passkeys** funktionieren nur unter der eingestellten Adresse, nicht über die IP-Adresse des Servers.
- **Nach einem Wechsel der Adresse** Passkeys neu registrieren (auch bei der Anmeldung mit Authenticator-Code
  möglich).

### Gültiges Zertifikat ohne Zugriff aus dem Internet

Let’s Encrypt kann die Domain über einen DNS-Eintrag prüfen (DNS-01). Der Server muss dann nicht aus dem
Internet erreichbar sein, und auf den Geräten ist nichts einzurichten. Nötig ist eine öffentliche Domain.
Die Knöpfe zu beiden Anleitungen stehen unter **Systemeinstellungen › Adresse & HTTPS** immer da.

**Automatisch, wenn Cloudflare das DNS der Domain verwaltet:**

1. Bei Cloudflare ein API-Token mit „Zone – Zone – Lesen“ und „Zone – DNS – Bearbeiten“ anlegen, beschränkt auf
   die eigene Domain und ohne Ablaufdatum. Der Knopf „Anleitung: Cloudflare-Token“ zeigt die Schritte.
2. Unter **Systemeinstellungen › Adresse & HTTPS** die Adresse eintragen, „Automatisch von Let’s Encrypt, nur
   intern erreichbar“ wählen, Token und E-Mail-Adresse eintragen und übernehmen.
3. Im internen DNS einen A-Eintrag für den Namen auf den Server anlegen. Alle Geräte müssen diesen DNS-Server
   benutzen, auch über IPv6 (DHCPv6, Router Advertisement) und im Browser (DNS über HTTPS).

Der Server braucht ausgehend HTTPS zu `api.cloudflare.com` und Let’s Encrypt sowie DNS (Port 53, UDP und TCP) zu
`1.1.1.1` und `1.0.0.1`. Den Eintrag `_acme-challenge` legt das Ticketsystem selbst an und löscht ihn wieder. Das
Zertifikat erneuert sich von selbst, der HTTPS-Port ist frei wählbar.

Das Token liegt mit der KEK verschlüsselt im Datenverzeichnis des Containers und ist nicht Teil der Datensicherung:
Nach einer Wiederherstellung auf einem neuen Server neu eintragen. Bei Verdacht auf Missbrauch bei Cloudflare
widerrufen und ein neues eintragen.

**Bei jedem anderen DNS-Anbieter** das Zertifikat mit certbot holen, am besten direkt auf dem Server des Ticketsystems.
Der Knopf „Anleitung: certbot“ zeigt alle Befehle; sie enthalten die Domain, die man dort eintippt. Danach als root:

```bash
bash /opt/ticket-system/app/scripts/import-certificate.sh helpdesk.example.com
```

- Der Befehl liest `/etc/letsencrypt/live/<Name>`, prüft das Zertifikat und stellt Adresse und Zertifikat ein, sofort und
  ohne Neustart. SSH und ein Download sind nicht nötig. Liegen `fullchain.pem` und `privkey.pem` woanders, den Ordner
  als zweite Angabe anhängen.
- Lief certbot auf einem anderen Rechner, beide Dateien in der Oberfläche hochladen.

**Erneuern von Hand:** Mit `--manual` erneuert certbot nicht von selbst, weil jedes Mal ein neuer TXT-Eintrag nötig ist.
Dieser Befehl fordert neu an und übernimmt das Zertifikat danach gleich ins Ticketsystem:

```bash
certbot certonly --manual --preferred-challenges dns --cert-name helpdesk.example.com -d helpdesk.example.com --force-renewal && bash /opt/ticket-system/app/scripts/import-certificate.sh helpdesk.example.com
```

- Den TXT-Eintrag durch den neu angezeigten Wert ersetzen und erst Enter drücken, wenn er öffentlich sichtbar ist.
- Ohne `--force-renewal` fragt certbot bei mehr als 30 Tagen Restlaufzeit nach und behält mit Enter das alte Zertifikat.
- Let’s Encrypt stellt derzeit für 90 Tage aus, ab dem 10.02.2027 für 64 und ab dem 16.02.2028 für 45 Tage. Ab drei
  Wochen vor dem Ablauf warnt die Seite Adresse & HTTPS.
- Der Zeitplan von certbot (`certbot.timer`) kann ein solches Zertifikat nicht erneuern und meldet kurz vor dem Ablauf
  Fehler. Sie ändern nichts am Zertifikat.

**Erneuern von selbst** geht ohne Cloudflare nur mit einem certbot-Plugin für den eigenen DNS-Anbieter. Debian 13 liefert
Plugins für deSEC, Infomaniak, Google Cloud DNS, Route 53 und eigene DNS-Server nach RFC 2136
(`apt-cache search certbot-dns`). Vollständiges Beispiel für eine Domain, deren DNS bei deSEC liegt:

1. Das Zertifikat einmal wie oben übernehmen.
2. Plugin installieren und eine nur für root lesbare Datei für das Token anlegen:

   ```bash
   apt-get install -y python3-certbot-dns-desec
   install -d -m 700 /etc/letsencrypt/secrets
   install -m 600 /dev/null /etc/letsencrypt/secrets/desec.ini
   nano /etc/letsencrypt/secrets/desec.ini
   ```

   Inhalt der Datei ist eine Zeile mit dem Token aus dem deSEC-Konto: `dns_desec_token = DEIN-TOKEN`
3. Mit dem Plugin anfordern. Ab jetzt erneuert `certbot.timer` das Zertifikat und übergibt es dem Ticketsystem:

   ```bash
   certbot certonly --authenticator dns-desec --dns-desec-credentials /etc/letsencrypt/secrets/desec.ini --cert-name helpdesk.example.com -d helpdesk.example.com --force-renewal --deploy-hook "bash /opt/ticket-system/app/scripts/import-certificate.sh"
   ```

4. Die Erneuerung einmal proben; am Zertifikat ändert das nichts:

   ```bash
   certbot renew --cert-name helpdesk.example.com --dry-run
   ```

`--deploy-hook` ist kein eigener Befehl, sondern eine Angabe für certbot. Der Hook tauscht nur das gerade benutzte
Zertifikat aus; eine andere Auswahl in der Oberfläche bleibt bestehen. Laufen die Container in diesem Moment nicht, den
Befehl `import-certificate.sh` mit dem Namen von Hand nachholen. Bei anderen Plugins heißen Paket, Zugangsdatei und die
beiden Angaben für das Plugin anders; sie stehen in der Anleitung des jeweiligen Plugins.

### Reverse Proxy und Tunnel

Adresse = öffentlicher Name, Zertifikat = „Selbst signiert“, dazu die IP-Adresse des Proxys
(`127.0.0.1`, wenn er auf demselben Server läuft). Der Proxy spricht das Ticketsystem per HTTPS an und
prüft dessen Zertifikat gegen das Stammzertifikat. Beispiel für nginx mit dem Ticketsystem unter
`192.0.2.20`:

```nginx
location / {
    proxy_pass https://192.0.2.20:443;
    proxy_ssl_protocols TLSv1.3;
    proxy_ssl_server_name on;
    proxy_ssl_name support.example.com;
    proxy_ssl_verify on;
    proxy_ssl_trusted_certificate /etc/nginx/ticket-system-ca.crt;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_http_version 1.1;
    client_max_body_size 20m;
}
```

- Nur dem eingetragenen Proxy wird die Adresse der Besucher geglaubt; eine vom Besucher selbst
  mitgeschickte Adresse hat keine Wirkung.
- Verbindungen aus dem Internet am Proxy vorbei werden ohne Antwort getrennt. Aus dem privaten Netz bleibt
  der direkte Zugriff möglich, damit sich eine falsche Proxy-Adresse korrigieren lässt.
- Läuft der Proxy auf demselben Server und belegt Port 443, das Ticketsystem auf einen anderen Port legen
  (`--https-port=8443`) und in der Firewall geschlossen halten.
- **Zero-Trust-Tunnel** (z. B. cloudflared) laufen als eigener Dienst neben dem Ticketsystem. Als Ziel
  `https://127.0.0.1:443` eintragen, als „Origin Server Name“ den öffentlichen Namen und als „CA Pool“ das
  Stammzertifikat. „No TLS Verify“ bleibt aus.
- Große Datensicherungen können an der Größenbegrenzung eines Proxys oder Tunnels scheitern; dann über die
  IP-Adresse hochladen oder `app/scripts/restore.sh` verwenden. Anhänge werden in Teilen von 8 MB
  übertragen.

### Wenn die Seite nicht erreichbar ist

1. Über die IP-Adresse öffnen: `https://<IP-des-Servers>`.
2. Container und Protokoll ansehen:

   ```bash
   docker compose -f app/docker/docker-compose.yml --env-file app/config/.env ps
   docker compose -f app/docker/docker-compose.yml --env-file app/config/.env logs --tail=100 app
   ```
3. Firewall von Server, Virtualisierung und Router prüfen: nur der HTTPS-Port ist nötig.
4. Falsches Zertifikat: nachsehen, was der Server für den Namen ausliefert. Ohne `-servername` erscheint immer das
   selbst signierte Zertifikat der IP-Adresse.

   ```bash
   openssl s_client -connect <IP-des-Servers>:443 -servername helpdesk.example.com </dev/null 2>/dev/null | openssl x509 -noout -subject -issuer -dates
   ```
5. Falsches Ziel: `nslookup helpdesk.example.com` am Arbeitsplatz muss die Adresse des Servers nennen.
6. Adresse, Zertifikat und Proxy zurücksetzen: `bash install/install.sh --reset-address`.

Ein Ping sagt nichts über HTTPS aus. `/health` ist von außen absichtlich gesperrt.

## Virenscanner

Im Setup vorausgewählt, sofern der Server genug Arbeitsspeicher hat. Später unter
**Systemeinstellungen › Adresse & HTTPS** ein- und ausschalten. Voraussetzung sind 2 GB freier
Arbeitsspeicher und Internet für die Signaturen. Einrichtung und Aktualisierung laufen im Hintergrund, das
Ticketsystem bleibt erreichbar. Ab der ersten erfolgreichen Einrichtung werden Dateien nur noch geprüft
angenommen; fällt der Scanner aus, werden Uploads abgelehnt, bis er wieder läuft oder ausgeschaltet wird.

Ist der Scanner bereit, zeigt die Seite eine Auswertung: Scanner- und Signaturstand (mit Warnung, wenn die Signaturen
älter als zwei Tage sind), geprüfte, saubere und blockierte Dateien sowie Prüffehler seit dem letzten Start und die
letzten zehn Funde mit Signaturname und Zeitpunkt. Dateinamen, Inhalte oder Personen werden dabei nicht erfasst.
**Selbsttest** prüft die harmlose EICAR-Testdatei und zeigt, ob der Scanner sie erkennt; der Test steht im
Systemprotokoll (`server.antivirus_self_test`).

## Datenbankschema

Es gibt keine Migrationsdateien. `app/server/src/db/schema.ts` beschreibt das vollständige Schema,
`node dist/cli/schema.js` gleicht eine Datenbank damit ab (Installer und Updater rufen das auf).
`--check` zeigt nur an, was zu tun wäre. Weicht eine Spalte so ab, dass eine Anpassung Daten kosten
könnte, bricht der Abgleich ab, bevor irgendetwas geändert wird.

Die App startet nur, wenn die Datenbank zum Schema des Codes passt.

## Sicherung in der Oberfläche

Unter **Systemeinstellungen › Datensicherung** erstellen und spielen Superadmins mit Passwort und
2FA-Code eine Sicherung der Datenbank ein (Tickets, Personen, Einstellungen, Anhänge; höchstens
512 MB).

- **Verschlüsselt:** AES-256-GCM, der Schlüssel entsteht per scrypt aus der Sicherungs-Passphrase. Sie wird
  vom Server zufällig erzeugt und **nur einmal angezeigt**; ohne sie ist die Datei wertlos. Lesbar ohne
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

- **Speicherplatz:** Erstellen und Einspielen arbeiten mit verschlüsselten Dateien im Volume `app-data`, nicht
  im Arbeitsspeicher. Sie werden danach und bei jedem Start gelöscht. Reicht der Platz nicht, bricht der
  Vorgang ab, ohne etwas zu ändern.

## Sicherung

| Teil | Inhalt | Wo |
| --- | --- | --- |
| Datensicherung | Datenbank-Dump, asymmetrisch und quantensicher verschlüsselt, quantensicher signiert | `app/backups/` + externe Kopie |
| Wiederherstellungs-Kit | KEK, `.env`, TLS, Schlüssel der Dateiverschlüsselung, private Sicherungsschlüssel, Schlüssel zum Prüfen der Signatur | **nicht auf dem Server** |

- Einmalig: `bash app/scripts/backup.sh --init-keys` (macht der Installer bei der Ersteinrichtung und
  zeigt Kit-Pfad und Passphrase einmal an).
- Täglich automatisch (systemd-Timer `ticket-system-backup.timer`) und vor jedem Update.
- Nach einer KEK-Rotation: `bash app/scripts/backup.sh --recovery-kit`.
- Neue Sicherungsschlüssel: `bash app/scripts/backup.sh --renew-keys` fragt nach einer neuen Passphrase und schreibt ein
  neues Kit. **Das bisherige Kit aufbewahren**, solange es ältere Sicherungen gibt: Nur damit lassen sie sich lesen.
- Fehlt noch der quantensichere Schlüssel oder der Signaturschlüssel, ergänzt ihn `bash install/install.sh` und zeigt das
  neue Kit und seine Passphrase einmal an. **Dieses Kit herunterladen:** Nur mit dem passenden Kit lässt sich die Signatur
  neuer Sicherungen prüfen.

#### Eigene Sicherungsschlüssel

Wer die privaten Schlüssel nie auf dem Server haben möchte, erzeugt beide auf einem eigenen Rechner mit OpenSSL ab 3.5 und
GnuPG und überträgt nur die Datei mit den öffentlichen:

```bash
openssl genpkey -algorithm ML-KEM-1024 -out backup-private-pq.pem
gpg --armor --export <SCHLÜSSEL-ID> > backup-public.asc
openssl pkey -in backup-private-pq.pem -pubout >> backup-public.asc
bash install/install.sh --backup-public-key=backup-public.asc   # auf dem Server
```

Das Wiederherstellungs-Kit enthält dann keine privaten Schlüssel. Für eine Wiederherstellung gehören sie als
`backup-private.asc` und `backup-private-pq.pem` in das Kit. Ohne den ML-KEM-Teil warnt der Installer, und Sicherungen
sind nur klassisch verschlüsselt. Signiert wird trotzdem auf dem Server; einen fehlenden Signaturschlüssel ergänzt
`bash app/scripts/backup.sh --signing-key`.

### Externe Kopie

Eine Sicherung nur auf dem Server schützt weder vor einem Ausfall noch vor einem Angriff. Deshalb warnt die
Oberfläche, bis eine externe Kopie eingerichtet ist: **Systemeinstellungen › Datensicherung › Externe Kopie
einrichten** (nur Superadmins). Die Anleitungen dazu öffnen sich im Dialog.

#### NAS oder Windows-Freigabe

Das Ticketsystem kopiert jede neue Sicherung selbst auf die Freigabe.

1. Auf dem NAS einen gemeinsamen Ordner anlegen, zum Beispiel `ticket-backup`. Den Papierkorb ausschalten, sonst
   bleiben gelöschte Sicherungen liegen.
2. Ein eigenes Konto mit langem, zufälligem Passwort anlegen. Es darf nur diesen Ordner lesen und beschreiben
   und sich nicht an der Weboberfläche des NAS anmelden. SMB kennt keine Zwei-Faktor-Anmeldung: Auch bei einem Konto
   mit 2FA genügt dort das Passwort. Deshalb nie das eigene Konto oder ein Administratorkonto verwenden.
3. SMB 3.1.1 mit Verschlüsselung erlauben. Das Ticketsystem überträgt nur mit AES-256; das können Windows Server ab 2022 und
   NAS-Geräte mit Samba ab 4.15. Port 445 muss vom Ticketserver zum NAS offen sein, nie aus dem Internet.
4. Im Ticketsystem Adresse, Freigabe, Benutzer und Passwort eintragen und **Verbindung testen und speichern**.

Oder auf dem Server als root (das Passwort wird abgefragt):

```bash
bash app/scripts/backup-target.sh smb //nas.example.com/ticket-backup --user=ticket-backup --keep=30
bash app/scripts/backup-target.sh status   # Stand anzeigen
bash app/scripts/backup-target.sh copy     # neueste Sicherung erneut kopieren
bash app/scripts/backup-target.sh none     # abschalten
```

- Auf der Freigabe entsteht der Ordner `ticket-system-<Kennung>`. Aufgeräumt wird nur dort und nur bei eigenen
  Sicherungen: die neuesten 30, einstellbar ab 7; `0` löscht nie.
- Voraussetzung ist Debian 12 oder Ubuntu 22.04 oder neuer. `smbclient` wird beim Einrichten installiert.
- Das Passwort liegt in `app/config/secrets/backup-target.env`, lesbar nur für root.
- **Schutz vor Angriffen:** Wer den Server übernimmt, kann mit diesem Konto auch die Kopien löschen. Deshalb auf dem
  NAS regelmäßige, möglichst unveränderliche Schnappschüsse des Ordners einrichten.

#### Eigenes Backup-Programm

Veeam, Synology Active Backup und ähnliche Programme holen die Sicherungen selbst ab. Dafür den Ordner
`app/backups/` der Installation sichern und im Dialog **Eigenes Backup-Programm** wählen. Die Dateien darin sind fertig
verschlüsselt und vollständig; den Job nach der nächtlichen Sicherung einplanen (Zeitpunkt:
`systemctl list-timers ticket-system-backup.timer`).

Das Ticketsystem kann nicht prüfen, ob das Programm läuft. Kann es nach einem erfolgreichen Lauf einen Befehl
ausführen, erscheint damit das Datum in der Oberfläche:

```bash
bash app/scripts/backup-target.sh external-done
```

Wer den ganzen Server sichert, sichert auch die KEK und alle Schlüssel mit. Ein solches Backup deshalb immer mit
eigener Verschlüsselung anlegen und den Zugriff darauf einschränken.

#### restic oder S3

In `app/config/.env` eintragen. Gilt nur, solange im Dialog nichts eingerichtet ist:

```
# restic (z. B. rest-server mit --append-only)
BACKUP_RESTIC_REPOSITORY=rest:https://backup.example.com/ticket-system
BACKUP_RESTIC_PASSWORD_FILE=/root/.restic-ticket-system
# oder S3 mit Object Lock (aws CLI)
BACKUP_S3_URI=s3://firma-backups/ticket-system
```

#### Wenn die Kopie fehlschlägt

Die lokale Sicherung bleibt erhalten, Updates laufen weiter, und die Oberfläche nennt den Grund. `backup.sh` endet mit
Rückgabewert 3. Die nächste Sicherung versucht es erneut; dabei wird nur diese neue Datei kopiert.

#### Wiederherstellungs-Kit

Die Oberfläche warnt auch, solange ein Wiederherstellungs-Kit unter `app/` liegt: Kit herunterladen, getrennt von
der Passphrase und nicht am Ort der externen Kopie aufbewahren, dann `shred -u app/recovery-kit-*`.

### Löschkonzept für Sicherungen

Sicherungen enthalten personenbezogene Daten. Die Löschregeln der Anwendung
([Datenschutz](DATENSCHUTZ.md#löschregeln)) wirken darin erst, wenn die Sicherung selbst abläuft. Die längste
Verweildauer eines gelöschten Datensatzes ist deshalb die Aufbewahrungsdauer der Sicherungen.

| Ort | Aufbewahrung | Festgelegt durch |
| --- | --- | --- |
| `app/backups/` | die neuesten `BACKUP_KEEP_LOCAL` Sicherungen (Standard 14 = 14 Tage bei täglichem Timer) | `app/config/.env` |
| NAS oder Windows-Freigabe | die neuesten 30 Kopien, einstellbar; Papierkorb und Schnappschüsse des NAS verlängern das | Dialog „Externe Kopie“ und Einstellungen des NAS |
| Eigenes Backup-Programm | Aufbewahrung des Backup-Jobs | Einstellungen des Programms |
| restic | `restic forget --keep-daily 14 --keep-monthly 6 --prune` | Betreiber des Repositories (der Server schreibt nur, `--append-only`) |
| S3 | Object-Lock-Aufbewahrung plus Lifecycle-Regel (z. B. 180 Tage) | Bucket-Konfiguration |
| Sicherung aus der Oberfläche | Datei der herunterladenden Person | eigenes Löschkonzept der Organisation |

- Werte in das Verzeichnis der Verarbeitungstätigkeiten übernehmen und mit Revision bzw.
  Betriebsrat abstimmen.
- Wird eine ältere Sicherung eingespielt, kehren zwischenzeitlich gelöschte Daten zurück. Löschungen
  nach Art. 17 seit dem Sicherungszeitpunkt danach erneut ausführen; das Systemprotokoll
  (`users.delete`, `privacy.*`, `retention.*`) zeigt, welche. Nach dem Einspielen über die Oberfläche ruhen
  die Löschregeln 24 Stunden, damit zurückgeholte Tickets nicht sofort wieder verschwinden.

## Fristen, Zeitzonen und Standorte

Gespeichert wird immer in UTC, gerechnet in Ortszeit einschließlich Sommer- und Winterzeit:

- **Zeitzone des Unternehmens:** Systemeinstellungen › Unternehmen (Standard Europe/Berlin).
  Sie gilt für Geschäftszeiten, Tagesgrenzen der Auswertung und wiederkehrende Tickets und Aufgaben.
- **Standorte:** Unter Systemeinstellungen › Lösungsfristen bekommen Gruppen eigene Geschäftszeiten,
  Pausen, Feiertage und eine eigene Zeitzone. Untergruppen übernehmen sie. Maßgeblich ist die Gruppe, der
  das Ticket zugewiesen ist.
- Wartezeiten auf Rückmeldung verlängern die Frist. Geänderte Einstellungen berechnen alle offenen Tickets
  neu.

## Große Datenbestände

Listen, Archiv und Suche laden seitenweise, Auswertungen rechnet die Datenbank. Titel und Beschreibungen
sind verschlüsselt; die Suche entschlüsselt sie deshalb auf dem Server und prüft je Anfrage höchstens
5.000 Tickets, die Oberfläche fragt danach weiter. Bei sehr großen Archiven dauert eine Suche entsprechend
länger. Löschregeln halten das Archiv klein.

## Auskunft und Datenexport (DSGVO Art. 15 und 20)

- Jede Person: Einstellungen › Datenschutz › „Meine Daten exportieren“ (Passwort, ggf. 2FA).
- Superadmin für eine andere Person (z. B. ohne eigenen Zugang): Benutzerverwaltung › Auskunft
  (Passwort und TOTP).
- Der Export ist eine JSON-Datei mit allen Daten der Person, entschlüsselt: Konto, Einstellungen,
  Gruppen, Abwesenheiten, Sitzungen, Benachrichtigungen, eigene Tickets mit Gesprächsverlauf, eigene
  Nachrichten, Zeiten, persönliche Aufgaben, Standorte, zugeordnete Geräte, eigene Ticketbewertungen
  und das eigene Aktivitätsprotokoll. Nicht enthalten sind
  Geheimnisse (Passwort-Hash, TOTP-Geheimnis, Tokens), interne Notizen und Tickets anderer Personen.
- Jeder Export steht im Systemprotokoll (`privacy.export_self`, `privacy.export_subject`).

## Rechte für Admin-Konten

Superadmins vergeben im Benutzer-Assistenten (Schritt „Rechte“) Rechte in vier Gruppen; je Gruppe
gibt es ein Sammel-Häkchen:

| Gruppe | Rechte |
| --- | --- |
| Verwaltung | Konto-Anfragen, Benutzerverwaltung (nur Benutzer), 2FA zurücksetzen, System-Logs |
| Funktionen | Textbausteine, Auswertung, wiederkehrende Tickets, Tipps (F&A) pflegen, Wissensdatenbank (keine/lesen/bearbeiten) |
| Module | Genehmigungen entscheiden, Genehmigungsworkflow einstellen, Lösungsfristen einstellen, Geräte verwalten, Geräte: Lebenszyklus, Etiketten, Inventuren, Wartung, Verträge, Geräte-Grundeinstellungen, Ankündigungen, PassLink, Zufriedenheit (Umfrage einstellen, Auswertung sehen) |
| Systemeinstellungen | Allgemein, Ticketformular, Kategorien, Unternehmen & Branding, Ticketnummern, Benachrichtigungen |

Ein Admin mit einem Einstellungsrecht sieht in den Systemeinstellungen nur diese Bereiche. Der Server
prüft jeden geänderten Schlüssel (`domain/adminPermissions.ts`); Sicherheit, E-Mail, LDAP, Module,
Update/Sicherung, Konto-Selbstverwaltung und die Sichtbarkeit von Kontaktdaten bleiben
Superadmins vorbehalten. Jede Änderung steht mit den geänderten Schlüsseln im Systemprotokoll
(`settings.updated`).

Standorte pflegt, wer das Recht Benutzerverwaltung oder Geräte-Grundeinstellungen hat (Systemeinstellungen ›
Standorte oder Inventar › Administration). Ein abgeschaltetes Modul ist auch auf dem Server gesperrt
(`module_disabled`).

### Geräteverwaltung

Das Inventar (`inventar.html`) sehen alle Admins, sobald das Modul Geräteverwaltung an ist. Was sie dort tun
dürfen, regeln die Rechte der Gruppe Module:

| Recht | Erlaubt |
| --- | --- |
| Geräte verwalten | Geräte anlegen, ändern, archivieren, importieren, Dateien hochladen |
| Geräte: Lebenszyklus | gesperrte Status (z. B. „Ausgemustert“) verlassen, erlaubte Übergänge übergehen, Geräte endgültig löschen |
| Geräte: Etiketten | Etikettenvorlagen gestalten, Etiketten drucken |
| Geräte: Inventuren | Inventuren anlegen, buchen und abschließen |
| Geräte: Wartung | Wartungspläne anlegen, Wartungen und Prüfungen erfassen |
| Geräte: Verträge | Verträge und Lizenzen verwalten |
| Geräte-Grundeinstellungen | Systemeinstellungen › Geräteverwaltung, Kategorien und Felder, Status, Standorte, Organisationseinheiten, Gebäudepläne und Grundrisse |

Superadmins haben alle Rechte. Der Server prüft jedes Recht selbst, die Oberfläche blendet nur aus.

- **Etikettendruck:** Der Druck läuft über den Druckdialog des Browsers. Für eine PDF in exakter Größe dort
  „Als PDF speichern“ wählen und die Skalierung auf 100 % lassen. Die Seitengröße liefert der Server als
  Stylesheet (`/api/v2/labels/page.css`), weil die Sicherheitsrichtlinie keine Inline-Styles erlaubt. Bögen gibt es
  in A4, A5, A3, Letter, Legal oder in eigener Größe; einzelne Etiketten lassen sich um 90° drehen.
- **Etikettendrucker:** Ausgabe als ZPL (Text und Codes als Druckerbefehle oder als Grafik genau wie die Vorschau),
  EPL2 oder TSPL bei 152, 203, 300 oder 600 dpi, mit einstellbarem Abstand zwischen den Etiketten. Die Datei wird
  heruntergeladen oder direkt an einen Netzwerkdrucker gesendet. Netzwerkdrucker legen Superadmins im Druckdialog
  über das Zahnrad an: Name, Sprache, Auflösung, Adresse und Port. Erlaubt sind nur die RAW-Druckports 9100–9109
  (JetDirect). Drucken erfordert das Recht „Etiketten“. Der Server löst den Druckernamen einmal auf und verbindet sich
  genau mit der geprüften Adresse; der eigene Rechner, Link-Local- und Multicast-Adressen sind als Ziel gesperrt, auch
  über Hostnamen oder IPv6-Schreibweisen wie `::ffff:7f00:1`. Weitergereicht werden nur Druckdaten, wie sie die
  Oberfläche erzeugt (Positivliste je Druckersprache); Befehle, die Netzwerk-, Speicher- oder Werkseinstellungen des
  Druckers ändern, lehnt der Server ab. USB-Drucker druckt man über den Druckdialog des Browsers oder per heruntergeladener Datei.
  Im Designer gibt es Vorlagen für gängige Rollen und Bögen (DYMO, Brother DK, Zebra, Avery Zweckform).
- **QR-Codes** enthalten nur die dauerhafte Adresse `https://<Ihre Adresse>/a/<Geräte-ID>`. Die Adresse kommt
  aus `PUBLIC_BASE_URL` (sonst `WEBAUTHN_ORIGIN`), nicht aus der Adresse, über die gerade gedruckt wird. Wer den
  Code aufruft, muss angemeldet sein und landet beim Gerät. Um jeden Code bleibt die vorgeschriebene Ruhezone von
  vier Modulen frei. Kann ein Code nicht erzeugt werden, wird nicht gedruckt.
- **Kamera-Scan** braucht HTTPS und die Kamerafreigabe im Browser. Wo der Browser `BarcodeDetector` kennt, wird
  dieser genutzt, sonst die mitgelieferte Bibliothek jsQR (`/vendor/jsqr.js`), damit es in allen aktuellen
  Browsern funktioniert. Die Permissions-Policy erlaubt die Kamera nur der eigenen Seite (`camera=(self)`).
- **Handscanner** (USB oder Bluetooth, Tastaturmodus) funktionieren überall in der Inventarseite: Ein Scan außerhalb
  von Eingabefeldern öffnet das Gerät, in einer laufenden Inventur wird es gebucht. Scanner mit US-Tastaturbelegung
  an einem Rechner mit deutscher Belegung (`ß` statt `-`, vertauschte Y/Z) und Präfixe wie `]Q1` werden erkannt.
- **Erinnerungen** an ablaufende Garantien, fällige Wartungen und Prüfungen sowie auslaufende Verträge
  verschickt der Wartungsjob stündlich (`system.asset_reminders`), je Termin genau einmal.
- **Import:** CSV oder Excel (.xlsx), bis 5 000 Zeilen je Datei. Der Probelauf prüft alle Zeilen, ohne zu
  speichern.
- **Person oder Büro:** „Zuweisen“ am Gerät fragt, ob es einer Person (Notebook, Diensthandy) oder einem Raum
  (Drucker, Besprechungsbildschirm) gehört. Bei einer Person wird der Raum vorgeschlagen, dem sie unter Standorte
  zugeordnet ist; Platz oder Raumdetail sind optional. Im Ticket zeigt das Personenmenü der meldenden Person unter
  **Geräte** ihre Geräte und die ihres Büros; von dort lässt sich ein Gerät mit dem Ticket verknüpfen.
- **Gebäudeplan** (Inventar › Gebäudeplan): Für jedes Gebäude, jede Etage oder jeden Raum lässt sich ein Plan anlegen.
  Räume werden als Flächen eingezeichnet, verschoben und in der Größe geändert; Geräte erscheinen mit ihrem Symbol
  und der Farbe ihres Status. Ein Gerät auf einen anderen Raum zu ziehen ändert seinen Standort und steht im
  Geräteverlauf. Pläne anlegen, Räume einzeichnen und Grundrisse hochladen dürfen Konten mit
  **Geräte-Grundeinstellungen**, Geräte verschieben Konten mit **Geräte verwalten**. Ansehen können alle Admins mit
  Zugang zum Inventar.
- **Grundriss:** PNG, JPEG, WebP, GIF, BMP, SVG, PDF (eine Seite wählbar) und DXF (ASCII; Linien, Polylinien mit
  Bögen, Kreise, Bögen, Ellipsen, Splines, Texte, Blöcke und Bemaßungen; ausgeblendete und gefrorene Layer bleiben
  weg). Der Browser wandelt die Datei in ein Bild um, der Server nimmt nur signaturgeprüfte PNG-, JPEG- und
  WebP-Bilder bis 4 MB an. DWG ist ein geschlossenes Format und muss im CAD-Programm als DXF oder PDF gespeichert
  werden; binäres DXF ebenso als ASCII-DXF.
- **Möbel und Ausstattung:** Im Bearbeitungsmodus stehen Möbel (Schreibtisch, Stuhl, Schrank, Regal …), Gebäudeteile
  (Wand, Tür, Fenster, Treppe, Aufzug, Säule) und Ausstattung (Drucker, Serverschrank, Access Point, Beamer,
  Netzwerkdose, Feuerlöscher …) bereit. Sie werden angeklickt oder in den Plan gezogen, verschoben, in der Größe
  geändert, gedreht und beschriftet; höchstens 1 000 je Plan.
- **Eigene Symbole:** Jedes Gerät und jedes Plan-Objekt kann ein eigenes Symbol bekommen, aus der Symbolbibliothek
  oder als hochgeladenes Bild. Ohne eigenes Symbol gilt das der Kategorie. Bilder werden im Browser auf
  128 × 128 Pixel als PNG umgerechnet; der Server prüft die Signatur und nimmt höchstens 256 KB und 300 Symbole an.
  Hochladen und Löschen dürfen Konten mit **Geräte-Grundeinstellungen**; ein gelöschtes Symbol verschwindet auch bei
  allen Geräten und Plan-Objekten.

## LDAP und LDAPS

Unter **Systemeinstellungen › LDAP / LDAPS** (nur Superadmins). Die Anmeldung per LDAP ergänzt das lokale Passwort; das
Konto muss im Ticketsystem bestehen und dafür freigeschaltet sein.

| Verbindung | Adresse | Verschlüsselung |
| --- | --- | --- |
| LDAPS | `ldaps://dc.example.com:636` | TLS von Anfang an |
| LDAP mit StartTLS | `ldap://dc.example.com:389` | wechselt vor der Anmeldung auf TLS; lehnt der Server das ab, wird abgebrochen |

- Unverschlüsseltes LDAP gibt es nicht: Sonst gingen das Passwort des Service-Accounts und die Passwörter der Benutzer
  im Klartext durchs Netz.
- Das Zertifikat des Servers wird immer geprüft. Stammt es von einer eigenen Zertifizierungsstelle (üblich bei Active
  Directory), deren Stammzertifikat als PEM eintragen. Der Name in der Adresse muss im Zertifikat stehen.
- Benutzer-Filter für Active Directory: `(sAMAccountName={username})`.
- Wer die Adresse ändert, muss das Bind-Passwort neu eingeben.

## Webhooks und Monitoring

### Monitoring-Seite

Einstellungen unter **Systemeinstellungen › Monitoring** in der Gruppe „Module“ (nur Superadmins).

Das Monitoring ist ein Modul (**Systemeinstellungen › Module**, voreingestellt an). Ausgeschaltet sind Seite,
Menüeintrag und Freigabelink gesperrt.

`monitoring.html` zeigt offene Tickets nach Status, Priorität, Kategorie, Gruppe und Alter, die Kennzahlen „ohne
Bearbeitung“, „Frist überschritten“, „heute neu“ und „heute geschlossen“, durchschnittliche erste Antwort und
Bearbeitungszeit sowie den Anteil eingehaltener Fristen der letzten 30 Tage, den Verlauf der letzten 14 Tage und, bei
eingeschalteten Modulen, Geräte in Wartung oder defekt, überfällige Prüfungen und die Zufriedenheit. Die Seite
aktualisiert sich von selbst, voreingestellt jede Minute; der Abstand ist von 15 Sekunden bis 60 Minuten einstellbar und
gilt auch für den Freigabelink. Offene Seiten übernehmen eine Änderung bei ihrer nächsten Aktualisierung.

- Sehen darf sie, wer das Recht **Auswertung** hat; gezählt werden nur Tickets, die das Konto sehen darf.
  Zahlen je Bearbeiter erscheinen nur, wenn Zahlen je Person für Auswertungen freigegeben sind. Den Zustand des
  Systems (Laufzeit, Mailwarteschlange, Fehler in Hintergrundaufgaben, Webhooks) sehen nur Superadmins.
- **Freigabelink für einen Bildschirm:** Ein Superadmin erzeugt einen Link der Form
  `https://<Adresse>/monitoring.html#key=…`. Er zeigt das Monitoring ohne Anmeldung, aber nur mit Zahlen über alle
  Tickets, mit den Namen von Kategorien und Gruppen, aber ohne Personen, Tickettexte und Systemzustand. Der Schlüssel steht im Fragment und wird deshalb nicht
  in Server- oder Proxyprotokollen gespeichert; die Datenbank enthält nur seinen SHA-256-Hash. Ein neuer Link macht den
  alten ungültig, „Link zurückziehen“ sperrt ihn sofort. Abrufe sind auf 30 je Minute begrenzt. Erzeugen und
  Zurückziehen stehen im Systemprotokoll (`monitoring.share_created`, `monitoring.share_removed`).
- **Darstellung:** Auf Bildschirmen ab 1000 × 700 Pixeln passt die Seite ohne Scrollen auf eine Seite; lange Listen
  zeigen die größten Einträge und „+ N weitere“. Der Hintergrund wird unter „Hintergrund der Monitoring-Seite“ eigens
  festgelegt (wie das Portal, Sternenhimmel, schlicht, eine Vorlage oder ein eigenes PNG-/JPEG-Bild bis 10 MB). Das
  Bild wird wie jeder Upload geprüft und verschlüsselt gespeichert; der Freigabelink lädt es mit seinem Schlüssel.

### Webhooks

Unter **Systemeinstellungen › Webhooks**. Webhooks richten nur Superadmins ein. Ziele: Discord, Slack (auch Mattermost mit Slack-kompatiblem Webhook), Microsoft
Teams (Workflows bzw. Power Automate) oder ein eigenes System, das JSON erhält.

| Ereignis | Wann |
| --- | --- |
| Neues Ticket, Status geändert, Ticket zugewiesen, Ticket geschlossen | sofort; ein Ticket, das beim Anlegen eine Genehmigung anfordert, meldet kein „Neues Ticket“ |
| Frist überschritten | einmal je Frist, sobald sie abgelaufen ist (Prüfung jede Minute); eine neue Frist wird wieder gemeldet |
| Erinnerungen der Geräteverwaltung | mit dem stündlichen Erinnerungslauf |
| Fehler im System | fehlgeschlagene Hintergrundaufgaben und Protokollübertragung |
| Tägliche Zusammenfassung | einmal täglich zur eingestellten Stunde (Zeitzone des Unternehmens) |

- **Filter:** Ticketereignisse lassen sich auf eine Mindestpriorität beschränken. Sprache der Meldungen je Ziel.
- **Inhalt:** Ohne **Details senden** nur Ticketnummer, Status, Priorität, Kategorie, Gruppe und ein Link ins
  Ticketsystem. Mit Details zusätzlich Titel, Standort und Benutzername der bearbeitenden Person. Details nur für
  Kanäle einschalten, in denen ausschließlich berechtigte Personen mitlesen.
- **Signatur:** Eigene Systeme erhalten die Kopfzeilen `X-Ticket-Event`, `X-Ticket-Delivery`, `X-Ticket-Timestamp` und
  `X-Ticket-Signature: sha256=<HMAC-SHA256>` über `<Zeitstempel>.<Body>` mit dem Signaturschlüssel. Der Schlüssel wird
  beim Anlegen einmal angezeigt. Empfänger sollten Zeitstempel älter als fünf Minuten ablehnen.
- **Schutz:** Zieladressen müssen `https` nutzen und öffentlich erreichbar sein. Private Adressen, `localhost` und
  `http` sind nur mit **Ziel im eigenen Netz erlauben** zulässig. Die Adresse wird vor jedem Versand neu aufgelöst
  und geprüft; Weiterleitungen werden nicht verfolgt. Neue Ziele, eine geänderte Adresse, ein neuer Schlüssel sowie das
  Einschalten von Details oder internen Zielen verlangen erneut das Passwort.
- **Zustellung:** Meldungen gehen zuerst in einen Ausgang und werden nach 30 Sekunden, 2 Minuten, 10 Minuten,
  1 Stunde und 6 Stunden erneut versucht (insgesamt bis zu sechs Versuche, `Retry-After` wird beachtet). Antworten mit
  4xx außer 408 und 429 gelten sofort als endgültig. Das Zustellprotokoll zeigt die letzten Meldungen je Ziel mit
  Ergebnis und erlaubt erneutes Senden; Einträge werden nach 14 Tagen gelöscht.
- **Test senden** schickt sofort eine Testmeldung. Anlegen, Ändern und Löschen stehen im Systemprotokoll
  (`webhook.created`, `webhook.updated`, `webhook.deleted`).

Zieladresse und Signaturschlüssel liegen feldverschlüsselt in der Datenbank und werden bei der Schlüsselrotation
mitgeführt. Hinweise zu Anbietern außerhalb der EU: [Datenschutz](DATENSCHUTZ.md#verbindungen-nach-außen).

## Kontaktdaten und Konto-Selbstverwaltung

Systemeinstellungen › Kontaktdaten & Profile (nur Superadmins):

- **Konto-Selbstverwaltung**: welche Angaben Personen unter Einstellungen › Konto selbst ändern
  (Name, E-Mail, Abteilung, Funktion, Standort, Gebäude, Raum, Personalnummer, Kostenstelle,
  Eintrittsdatum, Telefon, Mobil, Arbeitszeiten, Erreichbarkeit). Rolle, Gruppen und vorgesetzte
  Person sind nie selbst änderbar. Der Server übernimmt nur freigegebene Teile.
- **Kontaktdaten für Admins**: welche Angaben Admins im Ticket (Name › „Kontaktdaten anzeigen“) und
  im Personenverzeichnis sehen -- Standard (anfangs E-Mail, Telefon und Abteilung), abweichend je Gruppe oder je Admin-Konto (die genaueste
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
bash app/scripts/restore.sh --verify recovery-kit-*.tar.gz.gpg app/backups/ticket-system-data-*.sql.gz.gpg
# Wiederherstellen auf diesem Server:
bash app/scripts/restore.sh recovery-kit-*.tar.gz.gpg app/backups/ticket-system-data-*.sql.gz.gpg
bash install/install.sh
# Neuer, leerer Server: Installer ausführen, dann
bash app/scripts/restore.sh --with-secrets recovery-kit-*.tar.gz.gpg ticket-system-data-*.sql.gz.gpg
bash install/install.sh
```

Liegt die Sicherung auf einem NAS oder im Backup-Programm, die Datei `ticket-system-data-*.sql.gz.gpg` zuerst auf den
Server kopieren, zum Beispiel nach `app/backups/`. Zusätzlich braucht man immer das Wiederherstellungs-Kit und
dessen Passphrase. Ohne gebautes Image des Ticketsystems ist dafür OpenSSL ab 3.5 nötig.

Vor allem anderen prüft `restore.sh` die Signatur der Sicherung und zeigt, wann sie entstanden ist. Den Zeitpunkt kurz
gegenprüfen: Auch eine echte, aber alte Sicherung könnte jemand untergeschoben haben. Ist die Datei verändert, bricht das
Skript ab. Eine Sicherung aus der Zeit vor den Signaturen nimmt es nur mit `--allow-unsigned` als erster Option an; das nur
verwenden, wenn die Herkunft der Datei sicher ist.

Eine ältere Sicherung lässt sich nach einem Update einspielen; der anschließende Installer-Lauf bringt
das Schema auf den aktuellen Stand, ohne Daten zu verlieren. Restore-Test mindestens vierteljährlich
durchführen und dokumentieren.

### Anmeldung nach dem Einspielen

Nach dem Einspielen gelten Konten, Passwörter und zweite Faktoren **aus der Sicherung**. Was bei der Neuinstallation
angelegt wurde, gibt es nicht mehr, auch nicht den Authenticator-Eintrag des neuen ersten Kontos.

1. **Authenticator-Eintrag der alten Installation** verwenden. Er funktioniert weiter, auch unter neuer Adresse.
2. **Wiederherstellungscode** der alten Installation (erzeugt ab dem 30.11.2026): Bei der Anmeldung statt des Codes eingeben.
3. **Ein anderer Superadmin** setzt den zweiten Faktor unter Benutzerverwaltung zurück.
4. **Ohne alles davon**, als root auf dem Server:

   ```bash
   cd /opt/ticket-system
   docker compose -f app/docker/docker-compose.yml --env-file app/config/.env exec --user 10001:10001 app \
     node dist/cli/unlock.js <benutzername> --reset-mfa
   ```

   Der Befehl entfernt Authenticator, Passkeys, Wiederherstellungscodes und Sitzungen dieses Kontos und zeigt einmal einen
   **Einrichtungscode** (24 Stunden gültig). Mit Benutzername und Passwort anmelden, den Code eingeben, wenn das
   Ticketsystem danach fragt, und den Authenticator neu einrichten. Danach neue Wiederherstellungscodes erzeugen. Der
   Vorgang steht im Systemprotokoll (`account.mfa_reset_via_cli`).

   Der Code erscheint im Klartext auf der Konsole. Den Befehl deshalb nur in einer eigenen SSH-Sitzung ausführen, nicht
   in einer aufgezeichneten Fernwartung oder mit Terminal-Mitschnitt (`script`, `tmux`-Log). Wer den Code sieht, kann
   zusammen mit dem Passwort den zweiten Faktor neu einrichten. Er gilt nur einmal und höchstens 24 Stunden; ist er in
   fremde Hände geraten, den Befehl einfach erneut ausführen, das macht den alten Code ungültig.

Passkeys gelten nur unter derselben Adresse wie in der alten Installation. Ein vergessenes Passwort setzt ein anderer
Superadmin zurück.

## Schlüsselrotation

```bash
bash app/scripts/rotate-keys.sh status
bash app/scripts/rotate-keys.sh kek   # KEK möglicherweise offengelegt
bash app/scripts/rotate-keys.sh dek   # DEKs möglicherweise offengelegt
bash app/scripts/backup.sh --recovery-kit
```

Details: [Kryptografie](CRYPTOGRAPHY.md).

## Release erstellen (Maintainer)

Vertrauensanker der Installation ist ein Signaturschlüssel, dessen Fingerabdruck an einer vom Repository unabhängigen Stelle
veröffentlicht ist (z. B. eigene Website). Ohne ihn sehen Server zwar jeden neuen Stand von `main`, spielen ihn aber nur mit
einer Freigabe durch root ein.

1. Einmalig: `bash app/scripts/create-release.sh init`. Unter Windows in der Git Bash ausführen, nicht in PowerShell; GnuPG
   ist dort enthalten, dazu kommt nur Node.js ab 24.6. Das Skript erzeugt zwei Schlüssel, OpenPGP und ML-DSA-87, jeder mit
   eigener Passphrase. Beide liegen unter `~/.ticket-system-release`, getrennt vom übrigen GnuPG-Schlüsselbund. Die
   öffentlichen Teile schreibt es nach `install/release-signing-key.asc` und zeigt den gemeinsamen Fingerabdruck. Nach einem
   Abbruch einfach neu starten. Einen vorhandenen OpenPGP-Schlüssel verwendet `GNUPGHOME=~/.gnupg … init <SCHLÜSSEL-ID>`
   (dann auch bei `tag`). Danach:
   - Alles committen. Die Prüfsummen hat das Skript schon erneuert.
   - Fingerabdruck auf der eigenen Website veröffentlichen.
   - **Den ganzen Ordner** sichern, getrennt von diesem Rechner und von den Passphrasen. Geht er verloren, muss jeder Server
     neue Schlüssel von Hand hinterlegen. Er kann auch auf einem eigenen Datenträger liegen: `TICKET_SYSTEM_RELEASE_HOME`
     nennt das Verzeichnis.
2. Je Release: `APP_RELEASE` in `app/server/src/version.ts` und den Änderungsverlauf anpassen,
   `bash app/scripts/create-release.sh manifest` (erneuert erst die Jahresangaben im Copyright, dann die Prüfsummen), Commit, CI abwarten, dann `bash app/scripts/create-release.sh tag`. Das
   Skript prüft sauberen Stand, Manifest und Schlüssel, legt den Tag zu `APP_RELEASE` mit beiden Signaturen an, prüft ihn wie
   ein Server und erzeugt unter `release-assets/<version>/` die Dateien `install.sh`, `install.sh.asc` und
   `install-manifest.sha256.txt`. Gepusht wird nichts.
3. `git push origin main <version>`. Für Updates genügt das. Damit schon die Erstinstallation die Signatur prüft, zusätzlich
   ein GitHub-Release anlegen, die drei Dateien anhängen und den ausgegebenen Installationsbefehl auf der eigenen Website
   veröffentlichen.

**Server mit hinterlegten Schlüsseln bekommen nur getaggte Versionen.** Commits allein genügen nicht, auch keine signierten.
Deshalb auch nach übernommenen Dependabot-Updates ein Release anlegen, bei Sicherheitslücken sofort, sonst zum Beispiel
einmal im Monat. Vor dem Tag die Änderungen seit dem letzten Release durchsehen (`git log --oneline <letzter-tag>..main`):
Der Tag ist die Stelle, an der ein Mensch bestätigt, was auf die Server kommt.

### Schutz von `main` (GitHub)

Wer nach `main` schreiben darf, bestimmt, was die Server angeboten bekommen. Einmalig im Repository einstellen
(Security-Audit I-23):

- Zwei-Faktor-Anmeldung für alle Konten mit Schreibrecht.
- **Settings › Rules › Rulesets** (oder Branches › Branch protection) für `main`: Änderungen nur per Pull Request, die Jobs
  der CI und CodeQL als Pflichtprüfungen, kein Force-Push, kein Löschen. Bei mehreren Maintainern zusätzlich eine
  Freigabe durch eine zweite Person verlangen.
- Dependabot-Vorschläge einzeln durchsehen. Veraltete Vorschläge schließen statt übernehmen: Dependabot erzeugt danach
  einen neuen auf dem aktuellen Stand. Mehrere Pull Requests nicht in wenigen Minuten nacheinander übernehmen, ohne die
  Änderungen anzusehen; eine neue Haupt- oder Nebenversion von MariaDB, Node oder Caddy nie ungeprüft.

## Automatische Updates der Abhängigkeiten (Maintainer)

Dependabot schlägt neue Versionen als Pull Request vor. Auf Wunsch übernimmt GitHub die kleinen davon selbst nach `main`.
Server mit hinterlegten Signaturschlüsseln bekommen sie mit dem nächsten [Release](#release-erstellen-maintainer). Server
ohne Schlüssel erkennen jeden neuen Stand von `main` als Update, brauchen aber je Update eine Freigabe durch root.

| Vorschlag | Was passiert |
| --- | --- |
| npm, kleine Versionssprünge (minor, patch) | automatisch, sobald die komplette CI erfolgreich war |
| Images, gleiche Version mit neuen Korrekturen (nur neuer Digest) | automatisch, sobald die komplette CI erfolgreich war |
| npm, große Versionssprünge; neue Pakete mit Installationsskript | bleibt offen |
| Neue Version von Node, MariaDB oder Caddy | bleibt offen |
| GitHub Actions | bleibt offen; Workflows ändert nur ein Mensch |

Warum ein Vorschlag offen bleibt, steht in der Zusammenfassung des Workflows „Dependabot-Updates uebernehmen“. npm-Updates
kommen erst 7 Tage nach ihrem Erscheinen, außer sie schließen eine bekannte Sicherheitslücke.

Einmalig einrichten, im Repository auf GitHub:

1. **Settings › Secrets and variables › Actions › Variables:** `DEPENDABOT_AUTOMERGE` mit dem Wert `true` anlegen. Ohne
   diese Variable bleibt alles von Hand; mit einem anderen Wert schaltet man es wieder ab.
2. **Settings › Advanced Security:** Dependabot alerts und Dependabot security updates einschalten.
3. Branch-Schutz für `main` ([Schutz von `main`](#schutz-von-main-github)): Verlangt er eine Freigabe durch eine Person,
   kann die Automatik nichts übernehmen; dann `DEPENDABOT_AUTOMERGE` weglassen. Die Jobs der CI als Pflichtprüfung sind in
   jedem Fall sinnvoll.

**Auf den Servern installiert sich dadurch nichts von selbst.** Dort startet ein Superadmin jedes
Update; ist die dauerhafte Erlaubnis aus, gibt root es vorher frei ([Update](#update)). Die App darf ihre eigenen Pakete
nicht austauschen, sonst könnte jede Lücke in der App dauerhaft fremden Code einschleusen.

## Container-Härtung

Es gibt zwei Container, beide mit `no-new-privileges`, Speichergrenze und nur den nötigsten
Linux-Rechten. Nach außen ist nur der HTTPS-Port von `app` offen. `mariadb` hat gar keine Netzverbindung
(`network_mode: none`); die App erreicht sie über einen Unix-Socket im Volume `db-socket`.

Im Container `app` startet ein kleines Startprogramm jeden Dienst unter einem eigenen Benutzer ohne
Sonderrechte. Sie sprechen nur über Sockets miteinander, auf die genau ein anderer Dienst Zugriff hat:

| Dienst | Benutzer | Geheimnisse |
| --- | --- | --- |
| Anwendung | 10001 | Datenbankzugang, KEK, Cookie-Schlüssel |
| Webserver (Caddy) | 10002 | Zertifikate |
| Office-Vorschau (LibreOffice) | 10003 | keine |
| Virenscanner (ClamAV) | 10004 | keine |

Die Office-Vorschau verarbeitet fremde Dateien und ist deshalb zusätzlich abgeschottet
(`supervisor/sandbox.ts`): Ein Seccomp-Filter sperrt das Netzwerk, Landlock erlaubt Lesen nur bei
Programm- und Systemdateien und Schreiben nur im eigenen Arbeitsverzeichnis, und jede Umwandlung hat Grenzen für
Rechenzeit, Speicher und Dateigröße. Bei Speichermangel wird sie zuerst beendet, nicht die Anwendung.

Das Dateisystem ist schreibgeschützt. Einstellungen, Zertifikate und Virensignaturen liegen im Volume
`app-data`, die Datenbank in `mariadb-data`.

Das App-Image enthält nur Laufzeit-Abhängigkeiten (`npm ci --omit=dev --ignore-scripts`). Der Build-Kontext ist per
`app/.dockerignore` auf eine Positivliste beschränkt; Schlüssel, Sicherungen, Kits und `.env`-Dateien
erreichen den Docker-Daemon nie.

### Speicherbedarf

Grenzen: `app` 4 GB, `mariadb` 2 GB. Ohne Virenscanner genügen 4 GB RAM auf dem Server, mit
Virenscanner 6 GB. Upload-Abschluss, Typprüfung und Virenscan arbeiten in Teilstücken von höchstens 8 MB;
Sicherung, Wiederherstellung und persönlicher Datenexport arbeiten ebenfalls stückweise.

## Protokoll an ein SIEM übertragen

Unter **Systemeinstellungen › Aufbewahrung & Löschung** überträgt ein Superadmin (Passwort und 2FA-Code) jeden neuen Eintrag
des Systemprotokolls an ein zentrales Protokollsystem. Dort bleiben die Einträge erhalten, auch wenn dieser Server
angegriffen wird.

| Eigenschaft | Wert |
| --- | --- |
| Protokoll | Syslog nach RFC 5424 über TLS nach RFC 5425, Standardport 6514, Nachrichten mit vorangestellter Länge |
| Inhalt | JSON mit `id`, `time`, `action`, `actor`, `actorId`, `targetType`, `targetId`, `detail`; Anwendung `ticket-system`, Facility 13, Severity 5 |
| Zertifikat | Pflicht und immer geprüft. Stammt es von einer eigenen Zertifizierungsstelle, deren Stammzertifikat eintragen |
| Takt | alle 30 Sekunden, ab dem Einschalten; ältere Einträge werden nicht nachgereicht |

- Vor dem Speichern geht eine Testnachricht an den Server. Kommt sie nicht durch, wird nichts gespeichert.
- Ob der Port geschlossen ist oder das Zertifikat nicht passt, unterscheidet die Oberfläche absichtlich nicht: Sonst ließen
  sich darüber andere Server im Netz ausforschen. Die Ursache zeigt `docker logs --since 10m ticket-system-app-1 2>&1 | grep SIEM`
  (Containername: `docker ps`).
- Ausgehandelt wird TLS 1.3, sofern der Protokollserver es kann, sonst TLS 1.2. Ältere Versionen werden abgelehnt.
- Fällt der Protokollserver aus, holt das Ticketsystem die Einträge nach, solange sie hier noch nicht gelöscht sind. Einzelne
  können dabei doppelt ankommen; `id` ist eindeutig. Beginn und Ende eines Ausfalls stehen im Systemprotokoll
  (`audit.forward_failed`, `audit.forward_restored`).
- Wird die Übertragung abgeschaltet oder das Ziel geändert, erfährt das bisherige Ziel davon (`audit.forward_changed`). Im
  SIEM darauf einen Alarm legen, ebenso auf das Ausbleiben von Nachrichten.
- Vom Ticketverlauf wird nichts übertragen. Die Einträge enthalten Benutzernamen und IP-Adressen: Empfänger und
  Aufbewahrung ins Verzeichnis der Verarbeitungstätigkeiten aufnehmen.

## Rate-Limits

Wer angemeldet ist, wird als Person gezählt, sonst zählt das Quellnetz (bei IPv6 das ganze /64-Netz). Ist ein Limit erreicht,
antwortet der Server mit 429 und nennt in `Retry-After` die Wartezeit.

| Was | Grenze | Zähler |
| --- | --- | --- |
| Anmeldung | 10 je Minute, dazu Sperre nach Fehlversuchen | Datenbank |
| Zweiter Faktor | 15 je 5 Minuten | Datenbank |
| Einrichtung, Kontoanfrage | 5 je Minute | Datenbank |
| Passwort ändern | 5 je 15 Minuten | Datenbank |
| Update, Sicherung, Wiederherstellung | 5 je 10 Minuten bis 5 je Stunde | Datenbank |
| Verbindungstest für E-Mail und LDAP | 10 je 10 Minuten | Datenbank |
| Benutzer als CSV | Export 10, Import 5 je 10 Minuten, höchstens 1000 Zeilen | Datenbank |
| Ticket anlegen | 30 je Minute | Datenbank |
| Alle übrigen Änderungen zusammen | 300 je Minute | Arbeitsspeicher |
| Unbekannte Adressen | 120 je Minute | Arbeitsspeicher |
| Alles andere | 1000 je Minute | Arbeitsspeicher |

Zähler in der Datenbank gelten über Neustarts hinweg. Alle Werte stehen in `app/server/src/http/rateLimits.ts` und an der
jeweiligen Route; einstellbar sind sie nicht.

## Umgebungsvariablen

Der Installer erzeugt alle Werte in `app/config/.env`, von Hand ist dort nichts auszufüllen. Beim Start prüft die App jeden
Wert. Fehlt einer, ist er ungültig oder in Produktion erratbar (`COOKIE_SECRET`, `SETUP_TOKEN`), startet sie nicht und nennt
im Protokoll den Namen der Variable, nie ihren Wert:

```bash
docker compose -f app/docker/docker-compose.yml --env-file app/config/.env logs --tail=50 app
```
