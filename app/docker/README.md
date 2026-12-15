# Docker-Betrieb

Zwei Container: `app` (Ticketsystem mit HTTPS, Office-Vorschau und zuschaltbarem Virenscanner) und
`mariadb`. Installation und Bedienung: [README](../../README.md); Update, Sicherung, Wiederherstellung und
Schlüsselrotation: [Betrieb](../docs/OPERATIONS.md).

## Was der Installer macht

```bash
bash install/install.sh
```

1. Erzeugt Passwörter, Cookie-Schlüssel und Installations-ID; vorhandene Werte bleiben erhalten.
2. Erzeugt den KEK (`app/config/secrets/app.kek`), die Schlüssel der Dateiverschlüsselung von MariaDB
   (`app/config/secrets/mariadb-encryption/`) und die Zertifikate von MariaDB (`app/config/tls/mariadb/`, nur für
   Verbindungen innerhalb ihres Containers; die App nutzt einen Unix-Socket), siehe [Kryptografie](../docs/CRYPTOGRAPHY.md).
3. Baut das App-Image.
4. Erzeugt bei der Ersteinrichtung Sicherungsschlüssel und Wiederherstellungs-Kit (Pfad und Passphrase
   werden einmal angezeigt), sonst eine Datensicherung.
5. Startet MariaDB, gleicht das Schema ab (vorhandene Daten bleiben erhalten) und startet die App.
6. Prüft die Webseite und zeigt Adresse, Setup-Token und Fingerabdruck an.

`app/config/` und `app/backups/` sind bewusst nicht versioniert (siehe `.gitignore`).

## Update

Über die Oberfläche: Systemeinstellungen › Info & Updates › **Jetzt aktualisieren** (Prüfsummen, Signaturen, Sicherung,
Build, Schema-Abgleich, Neustart, automatisches Zurücksetzen bei Fehlern). Wurden Updates bei der
Ersteinrichtung nicht aktiviert oder liegt kein Signaturschlüssel bei, vorher auf dem Server als root freigeben
(`bash /opt/ticket-system/app/scripts/online-updates.sh enable`). Manuell:

```bash
bash app/scripts/backup.sh
bash app/scripts/verify-and-pull.sh
bash install/install.sh
```

## Sicherung und Wiederherstellung

```bash
bash app/scripts/backup.sh                                   # Datensicherung (auch täglich per Timer)
bash app/scripts/restore.sh --verify <kit> <datensicherung>  # Restore-Test, verändert nichts
bash app/scripts/restore.sh <kit> <datensicherung>           # Datenbank ersetzen, danach install/install.sh
```

Datensicherungen sind asymmetrisch verschlüsselt, signiert und enthalten weder KEK noch `.env`; beides steckt
im Wiederherstellungs-Kit, das nicht auf dem Server bleibt. Details: [Betrieb](../docs/OPERATIONS.md).

## Logs/Diagnose

```bash
docker compose -f app/docker/docker-compose.yml --env-file app/config/.env logs -f app
docker compose -f app/docker/docker-compose.yml --env-file app/config/.env ps
docker compose -f app/docker/docker-compose.yml --env-file app/config/.env run --rm --no-deps app node dist/cli/schema.js --check
```
