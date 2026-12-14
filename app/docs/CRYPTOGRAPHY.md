# Kryptografie und Schlüsselverwaltung

## Überblick

```
KEK-Schlüsselbund (app/config/secrets/app.kek, "<version>:<base64>" je Zeile)
  └─ umhüllt (AES-256-GCM, AAD = Zweck + DEK-Version) ─▶ DEKs je Zweck (data_encryption_keys)
        └─ verschlüsseln (AES-256-GCM, AAD = Installation, Tabelle, Datensatz, Feld, Format, Version) ─▶ Felder
```

- **KEK** (Key Encryption Key): liegt nur als Datei auf dem Server (Rechte 0400/0600) und im
  Wiederherstellungs-Kit. Mehrere Versionen gleichzeitig möglich; die höchste ist die aktuelle.
- **DEK** (Data Encryption Key): je Zweck (z. B. `users.email`, `tickets.description`) mehrere
  Versionen, genau eine aktiv. Ältere Versionen bleiben gespeichert, bis die Neuverschlüsselung
  abgeschlossen ist.
- **Blind-Index** für die E-Mail-Suche: HMAC-SHA256 mit einem eigenen Schlüssel
  (`blind-index.users.email`). Suchen prüfen alle Schlüsselversionen.

## Feldformat (Version 1)

```
format (1 Byte = 0x01) | key_version (4 Byte, big endian) | iv (12 Byte) | ciphertext | tag (16 Byte)
```

AAD: `installation_id ␟ tabelle ␟ datensatz ␟ feld ␟ f<format> ␟ key_version`. Kopfdaten sind damit
authentifiziert; ein Wert ist nur an genau seiner Stelle gültig. Werte im früheren Format ohne Kopf
werden weiterhin gelesen und vom Wartungsjob schrittweise ins aktuelle Format gebracht.

## DEK-Umhüllung

`iv | tag | ciphertext`, AES-256-GCM mit der aktuellen KEK. AAD: `dek ␟ zweck ␟ version`
(`wrap_format = 1`). Eine umkopierte Zeile lässt sich nicht als DEK eines anderen Zwecks verwenden.

## Abgeleitete Schlüssel

Kurzlebige Tokens (MFA-Zwischentoken, Pseudo-Konten der Anmeldedrosselung)
nutzen je Zweck einen per HKDF-SHA256 aus `COOKIE_SECRET` abgeleiteten Schlüssel
(`crypto/derivedKeys.ts`).

## Cloudflare-Token

Das Token für die DNS-Bestätigung von Let’s Encrypt gehört zum Server und steht deshalb nicht in der Datenbank. Es
wird direkt mit der KEK verschlüsselt (AES-256-GCM, eigener AAD-Zweck) in `dns-token.json` gespeichert
(`domain/dnsToken.ts`). `rotate-keys.sh kek` verschlüsselt es mit der neuen KEK, bevor die alte entfernt wird.

## Rotation

| Anlass | Befehl (im App-Container, siehe [Betrieb](OPERATIONS.md)) |
| --- | --- |
| KEK möglicherweise offengelegt | `bash app/scripts/rotate-keys.sh kek` – neue KEK, alle DEKs neu umhüllt, alte KEK danach entfernt |
| DEKs möglicherweise offengelegt | `bash app/scripts/rotate-keys.sh dek` – neue DEK-Versionen, Neuverschlüsselung aller Werte, alte Versionen danach entfernt |
| Status | `node dist/cli/keys.js status` |

Die Neuverschlüsselung ist fortsetzbar (`crypto_jobs`). Werte, die sich nicht entschlüsseln lassen,
werden gemeldet und nie überschrieben; alte Schlüsselversionen bleiben dann erhalten.

## Daten auf der Festplatte

MariaDB verschlüsselt Tabellen, Redo-/Undo-Logs, temporäre Dateien, Aria-Tabellen und das Binlog
(`file_key_management`, Schlüssel in `app/config/secrets/mariadb-encryption`). Nachweis:
`app/tests/mariadb-encryption-at-rest.sh`.

## Sicherungen

Datensicherungen auf dem Server (`app/scripts/backup.sh`) sind asymmetrisch (OpenPGP)
verschlüsselt; der private Schlüssel liegt nur im Wiederherstellungs-Kit. Sie enthalten weder KEK
noch `.env`. Auf ein NAS werden genau diese Dateien kopiert, zusätzlich über SMB 3 mit erzwungener Verschlüsselung.

Sicherungen aus der Oberfläche (`domain/backup.ts`, Format 2) sind mit AES-256-GCM verschlüsselt;
der Schlüssel entsteht per scrypt (N = 2^18, r = 8, p = 1) aus der Sicherungs-Passphrase. Der
unverschlüsselte Kopf ist als AAD authentifiziert. Damit die Sicherung in jede Installation passt,
enthält der verschlüsselte Inhalt die Datenschlüssel (DEKs) ohne KEK-Umhüllung; beim Einspielen
werden sie mit der KEK der Zielinstallation umhüllt und die an die Installation gebundenen Felder
(AAD mit Installationskennung) umgeschlüsselt (`domain/backupRestore.ts`). Die Passphrase ist damit
der einzige Schutz der Datei. Deshalb erzeugt sie der Server zufällig und zeigt sie einmal an; eine selbst
gewählte gibt es nicht. Format 1 (bis 2026.11.29)
enthielt die DEKs KEK-umhüllt und ist nur in derselben Installation einspielbar.

2FA-Wiederherstellungscodes (128 Bit Zufall) werden ab 2026.11.30 als SHA-256 ohne geheimen
Schlüssel gespeichert und bleiben so beim Einspielen in eine andere Installation gültig; ältere,
mit `COOKIE_SECRET` verknüpfte Codes werden weiterhin angenommen.

## Transport

Nur HTTPS über Caddy (HSTS ohne `preload`, kein Port 80, keine Weiterleitung von HTTP, ACME nur
per TLS-ALPN-01); hinter Reverse Proxy oder Tunnel ebenfalls HTTPS bis Caddy. Zwischen Caddy und App
liegt ein Unix-Socket im selben Container, auf den nur diese beiden Dienste Zugriff haben. TLS zwischen App und MariaDB mit Zertifikatsprüfung.

Die Zertifikate für „Selbst signiert“ stellt die App selbst aus (`domain/localCertificates.ts`, ECDSA P-256):

- Das Stammzertifikat gilt laut kritischer Name Constraints nur für die Adressen dieses Ticketsystems. Sein
  Schlüssel unterschreibt einmal die Ausstellerstelle und wird nie gespeichert.
- Die Ausstellerstelle ist ebenso beschränkt. Ihr Schlüssel liegt nur für die App lesbar im Datenvolume.
- Das Serverzertifikat gilt 397 Tage und wird rechtzeitig ersetzt.
- Eine nicht abgedeckte Adresse führt zu einem neuen Stammzertifikat; nachträglich erweitern lässt es sich
  absichtlich nicht.
