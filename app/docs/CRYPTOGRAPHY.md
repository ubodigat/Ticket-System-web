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
| Herkunft von Datensicherungen | ML-DSA-87 (FIPS 204) | ja |
| Signaturen von Versionen | ML-DSA-87 und zusätzlich OpenPGP (Ed25519), beide müssen stimmen | ja |
| Browser ↔ Ticketsystem | TLS 1.3 mit X25519MLKEM768 | ja, wenn der Browser es anbietet; sonst X25519. [Erzwingbar](#nur-quantensichere-verbindungen) |
| Ticketsystem ↔ Datenbank | Unix-Socket im Arbeitsspeicher des Servers | entfällt: keine Übertragung über ein Netz |
| Externe Kopie auf ein NAS | SMB 3.1.1 mit AES-256, Inhalt bereits wie oben verschlüsselt | ja, für den Inhalt |
| Mailserver, LDAP, Protokollserver | TLS | hängt von der Gegenstelle ab |
| Zertifikate, Passkeys | ECDSA, RSA, EdDSA | nein, noch nicht möglich |

Zur letzten Zeile: Browser und Zertifizierungsstellen unterstützen noch keine quantensicheren Zertifikate, und bei Passkeys
bestimmt das Gerät das Verfahren. Nachträglich lässt sich damit nichts entschlüsseln: Eine Signatur müsste gefälscht
werden, solange sie gilt. Umgestellt wird, sobald es Unterstützung gibt.

### Nur quantensichere Verbindungen

Unter **Systemeinstellungen › Adresse & HTTPS** lässt sich einschalten, dass der Server nur noch X25519MLKEM768 annimmt.
Nötig sind Chrome oder Edge ab 131, Firefox ab 132, Safari ab 26. Ein vorgeschalteter Proxy muss das Verfahren ebenfalls
beherrschen. Wählt man zusätzlich Let’s Encrypt über Port 443, muss dessen Prüfserver es auch anbieten; zugesichert ist das
nicht. Sicherer ist dann die Prüfung per DNS. Voreingestellt ist die Option aus.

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

## Passwörter

Argon2id mit 64 MiB Arbeitsspeicher, 3 Durchläufen, 4 parallelen Bahnen und 32 Byte Ausgabe (`domain/passwordHash.ts`).
Die Werte entsprechen der zweiten Empfehlung aus RFC 9106 und stehen fest im Code, damit ein Update der Bibliothek sie nicht
unbemerkt ändert. Neue Passwörter werden außerdem gegen eine mitgelieferte Liste häufiger Passwörter geprüft
(`domain/passwordBlocklist.ts`), ohne Anfrage nach außen.

## Einmalcodes (TOTP)

Authenticator-Apps rechnen nach RFC 6238 mit HMAC-SHA-1, 6 Stellen und 30 Sekunden. Das ist Absicht: Viele Apps
ignorieren andere Angaben und zeigen dann falsche Codes. Die bekannten Schwächen von SHA-1 betreffen Kollisionen. HMAC ist
davon nicht betroffen, NIST lässt HMAC-SHA-1 dafür weiterhin zu. Gegen Phishing hilft TOTP unabhängig vom Verfahren nicht;
dafür sind Passkeys da.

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

Die Schlüssel dafür und die KEK liegen als Dateien auf demselben Server, nur für root lesbar. Das schützt kopierte
Datenbankdateien, nicht eine gestohlene Festplatte: Auf ihr liegen Schlüssel und Daten zusammen. Dagegen hilft die
Verschlüsselung des ganzen Datenträgers (LUKS), am besten mit Freischaltung über TPM und PIN oder von Hand beim Start. Eine
Anbindung an einen externen Schlüsseldienst (KMS, HSM) gibt es nicht.

## Signaturen von Versionen

Als signiert gilt eine Version nur mit einem Release-Tag, der auf genau diesen Commit zeigt und beide Signaturen trägt:

- **OpenPGP** (Ed25519) über den Tag, geprüft mit GnuPG.
- **ML-DSA-87** über die Zeile `ticket-system-release-v1 tag=<Tag> commit=<Commit> manifest=<SHA-256 des Manifests>`. Sie
  steht in der Beschreibung des Tags und ist damit zugleich von OpenPGP erfasst.

Eine gefälschte Version müsste beide Verfahren brechen. Da auch der Hash des Manifests signiert ist, hängt die Echtheit der
Dateien nicht an SHA-1 (Git). Beide öffentlichen Schlüssel stehen in `install/release-signing-key.asc`, der gemeinsame
Fingerabdruck hat die Form `<OpenPGP-Fingerabdruck>:<SHA-256 des ML-DSA-87-Schlüssels>`. Auf dem Server liegen sie unter
`/etc/ticket-system-updater/keys`; fehlt dort einer von beiden, wird jede Version abgelehnt. Erzeugt und signiert wird mit
`app/scripts/create-release.sh` ([Release erstellen](OPERATIONS.md#release-erstellen-maintainer)).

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

**Herkunft:** Verschlüsseln kann jeder, der den öffentlichen Schlüssel hat. Deshalb ist jede Sicherung zusätzlich mit
ML-DSA-87 signiert. Die Signatur steht am Ende der Datei (`TICKET-SYSTEM-SIG1`, 6208 Byte). Geprüft wird beim
Wiederherstellen mit dem öffentlichen Schlüssel aus dem Wiederherstellungs-Kit, bevor etwas entschlüsselt oder geändert
wird; eine falsche oder fehlende Signatur bricht ab. Sicherungen aus der Zeit vor den Signaturen nimmt `restore.sh` nur
mit `--allow-unsigned` an, eine falsche Signatur nie. Der private Signaturschlüssel liegt auf dem Server (nur root): Wer
dort root ist, kann auch gültige Sicherungen erzeugen. Die Signatur schützt vor dem Austausch auf dem NAS oder unterwegs.
Als zweiter Vergleich stehen die Prüfsummen der letzten 1000 Sicherungen in `app/config/backup-checksums.log`.

Wer eine Datei ohne `restore.sh` entschlüsselt, schneidet die Signatur vorher ab: `head -c -6208 DATEI | gpg --decrypt`.

Die Sicherungen enthalten weder KEK noch `.env`. Das Kit selbst ist symmetrisch mit AES-256 verschlüsselt. Auf ein NAS werden genau diese Dateien kopiert, zusätzlich über SMB 3 mit erzwungener Verschlüsselung (nur AES-256-GCM
oder AES-256-CCM).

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

## PassLink (vertrauliche Nachrichten per Link)

Das Modul „PassLink“ (standardmäßig aus, Recht „PassLink“) gibt vertrauliche Texte per Link
weiter. Verschlüsselt wird ausschließlich im Browser mit WebCrypto (`web/js/secret-crypto.js`), ohne
Fremdbibliothek. Der Server speichert nur Chiffretext und sieht nie Klartext, Link-Schlüssel oder Passwort.

| Bestandteil | Verfahren |
| --- | --- |
| Kennung | 16 Zufallsbytes, im Pfad `/s/<kennung>` |
| Link-Schlüssel `K` | 32 Zufallsbytes, nur im Teil des Links nach `#`. Browser schicken ihn nie an den Server; die Leseseite entfernt ihn sofort aus der Adresszeile. |
| Zusatzpasswort `P` | PBKDF2-SHA-256, 1 000 000 Runden, 16 Byte Salt |
| Zugriffsnachweis | `Z` = HKDF-SHA-256(`K`, Salt = Kennung, Info `secret-v1-access`); der Server speichert nur SHA-256(`Z`). Ohne vollständigen Link (Kennung allein) gibt er nichts heraus, zählt keinen Fehlversuch und löscht keine Einmal-Nachricht. |
| Passwortnachweis | `A` = HKDF-SHA-256(`P`, Salt = Kennung, Info `secret-v1-auth`); der Server speichert nur SHA-256(`A`) |
| Inhalt | AES-256-GCM, Schlüssel = HKDF-SHA-256(`K` ‖ `P`, Salt, Info `secret-v1-enc`), 12 Byte Zufalls-IV |
| Zusatzdaten (AAD) | `v2\|<kennung>\|<ablauf>\|<mit passwort>\|<einmalig>`: Chiffretext und Angaben lassen sich nicht austauschen |

Schutzmaßnahmen auf dem Server:

- Der Server gibt den Chiffretext nur mit dem richtigen Zugriffsnachweis heraus (zeitkonstanter Vergleich); erst danach
  folgt eine eventuelle Passwortprüfung.
- **Einmal lesbar** (Voreinstellung): Die Nachricht wird beim ersten erfolgreichen Abruf in derselben Abfrage gelöscht,
  in der sie herausgegeben wird. Auch bei parallelen Abrufen erhält nur einer den Inhalt.
- Mit Zusatzpasswort gibt der Server den Chiffretext erst nach dem richtigen Nachweis heraus (zeitkonstanter
  Vergleich). Jeder Versuch belegt vor der Prüfung atomar einen von fünf Plätzen; nach fünf Fehlversuchen wird die
  Nachricht gelöscht, auch bei vielen parallelen Anfragen. Das Passwort lässt sich so nicht offline durchprobieren.
- Unbekannte, abgelaufene, gelöschte und ungültige Kennungen sowie ein ausgeschaltetes Modul ergeben dieselbe
  404-Antwort.
- Höchstlaufzeit 7 Tage (10 Minuten, 1 Stunde, 1 Tag, 7 Tage; voreingestellt ist 1 Tag). Abgelaufene Nachrichten löscht der Wartungsjob
  alle 5 Minuten; jeder Abruf prüft den Ablauf zusätzlich.
- Höchstens 64 KB Text, 50 aktive Nachrichten je Person und 30 neue je Stunde; Abrufe sind je Adresse begrenzt.
- Der Abruf läuft ohne Cookies. Antworten und Leseseite werden nicht zwischengespeichert (`Cache-Control: no-store`),
  senden keinen Referrer und sind für Suchmaschinen gesperrt. Erst ein Klick holt die Daten, damit Link-Vorschauen
  in Chats nichts entschlüsseln.
- Die Tabelle `secrets` gehört weder zu Sicherungen noch zum Datenexport. Das Protokoll vermerkt nur Erstellen und
  Löschen, nie Inhalte.

Grenzen, die kein Verfahren im Browser aufheben kann:

- Wer den Server selbst übernimmt, könnte veränderten Code an die Browser ausliefern. Das gilt für jede
  Verschlüsselung im Browser. Die geprüften Updates und die strenge CSP verringern das Risiko.
- Wer Link und Passwort hat, kann lesen. Das Passwort deshalb immer auf einem anderen Weg weitergeben, z. B.
  telefonisch.
- Ein kompromittiertes Gerät beim Empfänger (Schadsoftware, Bildschirmaufnahme) kann kein Server verhindern.

## Transport

Nur HTTPS über Caddy, ausschließlich TLS 1.3 (HSTS ohne `preload`, kein Port 80, keine Weiterleitung von HTTP, ACME nur
per TLS-ALPN-01); hinter Reverse Proxy oder Tunnel ebenfalls HTTPS bis Caddy. Zwischen Caddy und App
liegt ein Unix-Socket im selben Container, auf den nur diese beiden Dienste Zugriff haben. Auch MariaDB wird über einen
Unix-Socket angesprochen, ihr Container hat kein Netz (`network_mode: none`). Über TCP antwortet sie nur innerhalb ihres
eigenen Containers und auch dort nur mit TLS 1.3. Wer die App für die Entwicklung mit einer Datenbank im Netz verbindet,
braucht in der Betriebsart `production` TLS mit Zertifikatsprüfung.

Die Zertifikate für „Selbst signiert“ stellt die App selbst aus (`domain/localCertificates.ts`, ECDSA P-256):

- Das Stammzertifikat gilt laut kritischer Name Constraints nur für die Adressen dieses Ticketsystems. Sein
  Schlüssel unterschreibt einmal die Ausstellerstelle und wird nie gespeichert.
- Die Ausstellerstelle ist ebenso beschränkt. Ihr Schlüssel liegt nur für die App lesbar im Datenvolume.
- Das Serverzertifikat gilt 397 Tage und wird rechtzeitig ersetzt.
- Eine nicht abgedeckte Adresse führt zu einem neuen Stammzertifikat; nachträglich erweitern lässt es sich
  absichtlich nicht.
