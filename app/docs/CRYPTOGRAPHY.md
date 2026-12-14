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

## Schutz vor Quantencomputern

Gefährdet sind Verfahren mit öffentlichem Schlüssel (RSA, elliptische Kurven). Wer heute verschlüsselte Daten
mitschneidet oder kopiert, könnte sie später entschlüsseln. Deshalb ist überall umgestellt, wo Daten dauerhaft oder im
Netz so geschützt sind:

| Bereich | Verfahren | Quantensicher |
| --- | --- | --- |
| Felder, Schlüssel, Sicherung aus der Oberfläche | AES-256-GCM, scrypt, HMAC-SHA256 | ja, wirksame Schlüssellänge bleibt mindestens 128 Bit |
| Passwörter | Argon2id | ja |
| Datensicherung auf dem Server und jede externe Kopie | ML-KEM-1024 (FIPS 203) und zusätzlich RSA-4096, Inhalt AES-256 | ja |
| Browser ↔ Ticketsystem | TLS 1.3 mit X25519MLKEM768 | ja, wenn der Browser es anbietet; sonst X25519 |
| Ticketsystem ↔ Datenbank | TLS 1.3 mit X25519 | nein; die Verbindung verlässt den Server nicht |
| Mailserver, LDAP, NAS | TLS bzw. SMB 3 | hängt von der Gegenstelle ab |
| Zertifikate, Passkeys, Signaturen von Versionen | ECDSA, RSA, EdDSA | nein, noch nicht möglich |

Zur letzten Zeile: Browser und Zertifizierungsstellen unterstützen noch keine quantensicheren Zertifikate, bei Passkeys
bestimmt das Gerät das Verfahren, und GnuPG kann nicht quantensicher signieren. Nachträglich lässt sich damit nichts
entschlüsseln: Eine Signatur müsste gefälscht werden, solange sie gilt. Umgestellt wird, sobald es Unterstützung gibt.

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

Datensicherungen auf dem Server (`app/scripts/backup.sh`) sind doppelt und asymmetrisch verschlüsselt. Beide privaten
Schlüssel liegen nur im Wiederherstellungs-Kit; zum Lesen müssten beide Verfahren gebrochen werden:

```
OpenPGP (RSA-4096, AES-256)
  ├─ Zeile "TICKET-SYSTEM-PQ1 <ML-KEM-1024-Ciphertext, Base64>"
  └─ OpenPGP symmetrisch (AES-256, Passphrase = gemeinsames Geheimnis aus ML-KEM, 256 Bit)
       └─ gzip(SQL-Dump)
```

Jede Sicherung hat ein eigenes Geheimnis. Gerechnet wird mit OpenSSL ab 3.5; fehlt es auf dem Server, mit dem OpenSSL im
Image des Ticketsystems in einem Container ohne Netz und Rechte (`app/scripts/post-quantum.sh`). Schlägt der
quantensichere Teil fehl, entsteht keine Sicherung statt einer schwächeren. Sicherungen ohne diese Schicht bleiben lesbar.

Die Sicherungen enthalten weder KEK noch `.env`. Das Kit selbst ist symmetrisch mit AES-256 verschlüsselt. Auf ein NAS werden genau diese Dateien kopiert, zusätzlich über SMB 3 mit erzwungener Verschlüsselung.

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

Nur HTTPS über Caddy, ausschließlich TLS 1.3 (HSTS ohne `preload`, kein Port 80, keine Weiterleitung von HTTP, ACME nur
per TLS-ALPN-01); hinter Reverse Proxy oder Tunnel ebenfalls HTTPS bis Caddy. Zwischen Caddy und App
liegt ein Unix-Socket im selben Container, auf den nur diese beiden Dienste Zugriff haben. Zwischen App und
MariaDB TLS 1.3 mit Zertifikatsprüfung.

Die Zertifikate für „Selbst signiert“ stellt die App selbst aus (`domain/localCertificates.ts`, ECDSA P-256):

- Das Stammzertifikat gilt laut kritischer Name Constraints nur für die Adressen dieses Ticketsystems. Sein
  Schlüssel unterschreibt einmal die Ausstellerstelle und wird nie gespeichert.
- Die Ausstellerstelle ist ebenso beschränkt. Ihr Schlüssel liegt nur für die App lesbar im Datenvolume.
- Das Serverzertifikat gilt 397 Tage und wird rechtzeitig ersetzt.
- Eine nicht abgedeckte Adresse führt zu einem neuen Stammzertifikat; nachträglich erweitern lässt es sich
  absichtlich nicht.
