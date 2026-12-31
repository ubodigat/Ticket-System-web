# Mobile API – Vertrag für die Android- und iOS-App

Stand: 31.12.2026 · API-Level 2 · Mindest-App-Version 1.2.0

Dieses Dokument ist der verbindliche Vertrag zwischen dem Server (`app/server`) und der gemeinsamen
Kotlin-Multiplatform-App (Android und iOS). Alle Erweiterungen sind **rückwärtskompatibel**: Browser und ältere Apps,
die die neuen Header und Routen nicht nutzen, verhalten sich wie bisher. Rollen, Module, MFA, Verschlüsselung und
Ticketzugriff werden serverseitig unverändert geprüft. Die App blendet nur aus, entscheidet aber nichts.

## 1. Grundlagen

| Thema | Regel |
| --- | --- |
| Transport | Nur HTTPS. Die App lehnt Klartext und ungültige Ketten ab, ein Pin ist zusätzlich möglich. |
| Kennung der App | `User-Agent: ubodigat-Ticket-App/<version> (Android)` bzw. `(iOS)`. Sitzungen mit dieser Kennung gelten als `client = mobile`. |
| Sitzung | Signiertes Cookie `ticket_session` (wie im Web), Anmeldung mit Passwort und je nach Richtlinie TOTP oder Passkey. |
| CSRF | Bei jeder schreibenden Anfrage mit Sitzung den Header `X-CSRF-Token` mit dem Wert des Cookies `csrf_token` mitsenden. |
| Fehler | JSON `{ "error": "<code>" }`, Statuscodes nach HTTP-Semantik. Unbekannte Felder im Body führen zu 400. |
| Zeiten | ISO 8601 in UTC. Für Zeitberechnungen gilt `server_time` aus der Antwort, nicht die Geräteuhr. |

### Fähigkeiten: `GET /api/app-info` (ohne Anmeldung)

```json
{ "apiLevel": 2, "minAppVersion": "1.2.0",
  "features": ["ticket_scope","ticket_filters","ticket_overview","timer_pause","timer_revision","idempotency",
               "device_rights","mobile_notification_feed","mobile_sessions","push_webpush","sync_policy",
               "ticket_preconditions"] }
```

Je nach Konfiguration kommen `passkeys_android` und `passkeys_ios` hinzu (siehe Abschnitt 4).

- Die App schaltet eine Funktion nur ein, wenn die Kennung gemeldet wird.
- Fehlt die Route (404, älterer Server), nutzt die App den alten Funktionsumfang.
- 401, 403, Netz- oder TLS-Fehler sind **kein** Nachweis einer Fähigkeit.
- `apiLevel` steigt nur bei inkompatiblen Änderungen.
- Serverversion und Infrastruktur werden vor der Anmeldung nicht preisgegeben.

## 2. Gerätegebundene Sitzungen (`mobile_sessions`)

Ziel: Ein kopiertes Cookie allein reicht nicht, um eine Sitzung zu verlängern. Die App erzeugt nach der vollständigen
Anmeldung (Passwort und MFA) ein **nicht exportierbares P-256-Schlüsselpaar**: auf Android im Android Keystore,
möglichst StrongBox; auf iOS in der Secure Enclave. Den öffentlichen Teil meldet sie an.

### Ablauf

1. **Anmelden** wie bisher (`POST /api/v1/auth/login`, danach die MFA-Schritte unter `/api/v2/mfa/login/*`).
2. **Gerät binden** innerhalb von 10 Minuten nach der Anmeldung: `POST /api/v2/mobile/devices` mit CSRF.
3. **Sitzung läuft ab** (Timeout der Sicherheitsrichtlinie). Die App holt eine Challenge und signiert sie, siehe unten.
4. Bei 401 `device_session_invalid` folgt eine **vollständige Anmeldung** mit MFA. Den lokalen Schlüssel dann löschen
   und neu erzeugen.

### Endpunkte

| Methode und Pfad | Anmeldung | Zweck |
| --- | --- | --- |
| `POST /api/v2/mobile/devices` | App-Sitzung, höchstens 10 Minuten alt | Gerät an die aktuelle Sitzung binden |
| `GET /api/v2/mobile/devices` | Sitzung | Eigene aktive Geräte, `current` markiert das eigene |
| `DELETE /api/v2/mobile/devices/:id` | Sitzung | Eigenes Gerät widerrufen; meldet ab, falls es das aktuelle ist |
| `POST /api/mobile/session/challenge` | keine | Einmal-Challenge (2 Minuten gültig) |
| `POST /api/mobile/session/renew` | keine, App-User-Agent | Neue Sitzung gegen Signatur |
| `GET /api/v2/users/:id/mobile-devices` | Admin, siehe Rechte | Geräte einer Person einsehen |
| `DELETE /api/v2/users/:id/mobile-devices/:deviceId` | Admin, siehe Rechte | Gerät einer Person widerrufen, z. B. bei Verlust |

**Registrierung**

```http
POST /api/v2/mobile/devices
{ "public_key": "<SPKI-DER, base64url>", "platform": "android" | "ios", "label": "Pixel 10 Pro" }
→ 201 { "device": { "id", "platform", "label", "created_at", "last_renewed_at", "expires_at", "revoked_at": null,
         "current": true }, "idle_days": 30, "max_days": 180,
         "signing_context": "<32 Hex-Zeichen>",
         "signature": { "algorithm": "ES256", "encoding": "der", "prefix": "ubodigat-ticket-mobile-session-v1" } }
```

Die App speichert `device.id` und `signing_context` zusammen mit dem Schlüssel im Profil, also im Keystore- bzw.
Keychain-geschützten Bereich. Wird das Gerät widerrufen oder schlägt eine Verlängerung fehl, löscht sie alle drei.

Fehler bei der Registrierung:

| Status | Code | Bedeutung |
| --- | --- | --- |
| 400 | `invalid_public_key` | Kein gültiger öffentlicher Schlüssel |
| 400 | `unsupported_key_type` | Nur P-256 (prime256v1) wird akzeptiert |
| 403 | `mobile_client_required` | Anfrage kommt nicht von der App |
| 403 | `fresh_login_required` | Die Sitzung ist älter als 10 Minuten |
| 409 | `session_already_bound` | Diese Sitzung ist bereits an ein Gerät gebunden |
| 409 | `key_already_registered` | Der Schlüssel ist schon registriert |
| 409 | `device_limit_reached` | Höchstens 10 aktive Geräte je Person |

**Verlängerung**

```http
POST /api/mobile/session/challenge   { "device_id": "<uuid>" }
→ 200 { "challenge": "<43 Zeichen base64url>", "expires_in": 120 }

POST /api/mobile/session/renew       { "device_id": "<uuid>", "challenge": "...", "signature": "<base64url>" }
→ 200 { "success": true, "session_expires_at": "...", "device": { ... } }  + Set-Cookie (Sitzung, CSRF)
```

Signiert wird die UTF-8-Nachricht (Zeilentrenner `\n`, ohne abschließenden Zeilenumbruch):

```
ubodigat-ticket-mobile-session-v1\n<signing_context>\n<device_id>\n<challenge>
```

- **Verfahren:** ECDSA P-256 mit SHA-256, Signatur **DER-kodiert**.
  - Android: `Signature.getInstance("SHA256withECDSA")`
  - iOS: `SecKeyCreateSignature(.ecdsaSignatureMessageX962SHA256)`
- **`signing_context`:** Ein aus der Serverinstallation abgeleiteter Wert. Er bindet die Signatur an diesen Server.
  Die interne Installationskennung selbst wird nicht herausgegeben.

Sicherheitseigenschaften:

- **Einmalige Challenge:** Sie wird auch bei falscher Signatur verbraucht (kein Durchprobieren, kein Replay).
- **Gleiche Antwort:** Unbekannte, widerrufene und gültige Geräte erhalten bei `challenge` dieselbe Antwort. Bei
  `renew` kommt in jedem Fehlerfall `401 device_session_invalid`.
- **Rotation:** Mit der neuen Sitzung enden alle früheren Sitzungen dieses Geräts.
- **Lebensdauer:** 30 Tage ohne Verlängerung (Leerlauf), höchstens 180 Tage ab Registrierung. Danach ist eine
  vollständige Anmeldung mit MFA nötig.
- **Automatischer Widerruf** in diesen Fällen:
  - Abmelden (`POST /api/v1/auth/logout`)
  - eigener Widerruf
  - Admin-Widerruf
  - Passwortwechsel, auch durch Admins (Kennwortversion passt nicht mehr)
  - MFA-Reset
  - Passkey-Entfernung oder MFA-Wiederherstellung
  - Kontorettung
  - Kontosperre, Archivierung oder Kontoablauf
- **Protokoll:** Das globale Audit-Log erhält `mobile_device.registered`, `mobile_device.revoked`,
  `mobile_device.renewal_failed`, `mobile_device.push_registered` und `login.device_renewal`.
- **Kein neuer Hinweis:** Eine Verlängerung löst keinen „neue Anmeldung“-Hinweis aus. Das Gerät wurde nach einer
  vollständigen Anmeldung registriert.
- **DSGVO-Export:** enthält die Geräteliste (ohne Schlüssel).

**Rechte für fremde Geräte.**

- Superadmins: alle Personen.
- Admins mit dem Recht „2FA verwalten“ (`canManage2FA`): nur Konten ohne Adminrolle.
- Das eigene Konto ist immer erlaubt.
- Sonst 403.

## 3. Push (`push_webpush`)

Der Server versendet ausschließlich ein **inhaltsleeres Wecksignal** nach Web Push:

- Zustellung nach RFC 8030
- Verschlüsselung nach RFC 8291 (`aes128gcm`)
- Absenderkennung VAPID nach RFC 8292

Android empfängt über **UnifiedPush** (z. B. ntfy oder ein eigener Verteiler); weder Google- noch Apple-Konto ist
nötig. Danach lädt die App angemeldet nach:

- Benachrichtigungen über `GET /api/v2/notifications`
- den Timerstand über `GET /api/v2/work-timer`

| Methode und Pfad | Zweck |
| --- | --- |
| `GET /api/v2/mobile/push/config` | `{ protocol: "webpush", encoding: "aes128gcm", vapid_public_key, payload: "wake-only", reasons: ["notifications","timer","sync"] }` |
| `PUT /api/v2/mobile/devices/current/push` | `{ endpoint, p256dh, auth }` speichern oder ersetzen. Nur über eine **an ein Gerät gebundene** App-Sitzung. |
| `DELETE /api/v2/mobile/devices/current/push` | Abonnement löschen |

- **Nutzlast:** Klartext vor der Verschlüsselung ist `{"v":1,"reason":"notifications"|"timer"|"sync"}`. Sie enthält
  keine Ticketnummer, keinen Namen und keinen Text.
- **Header beim Versand:**
  - `TTL: 14400`
  - `Urgency: high` (Timer) bzw. `normal`
  - `Topic: ticket-<reason>`, ersetzt ältere, noch nicht zugestellte Signale
- **Auslöser:**
  - jede Benachrichtigung, bei der der Kanal „Handy-App“ für die Person aktiv ist
  - jede Timeränderung; das auslösende Gerät wird nicht geweckt
- **Bündelung:** Mehrere Ereignisse innerhalb von 5 Sekunden ergeben ein Signal je Gerät.
- **Schutz vor Zugriffen auf interne Ziele (SSRF):**
  - Nur `https://` ohne Zugangsdaten, höchstens 1024 Zeichen, nur öffentliche Ziele.
  - Interne, Loopback- und Link-Local-Adressen werden abgelehnt (`400 internal_target`).
  - Die Adresse wird bei jedem Versand neu aufgelöst und geprüft und dann fest an diese IP verbunden.
- **Speicherung:**
  - Das Abonnement liegt mit Feldverschlüsselung in `mobile_push_endpoints`.
  - Der private VAPID-Schlüssel liegt verschlüsselt in `push_vapid_keys` und wird beim ersten Bedarf erzeugt.
  - Antwortet der Dienst mit 404 oder 410, wird das Abonnement gelöscht.
  - Beim Widerruf des Geräts wird das Abonnement mitgelöscht.
- Fehler beim Versand blockieren nie den auslösenden Vorgang.
- Fehlercodes beim Speichern:
  - `409 device_binding_required`
  - `400 invalid_keys`
  - `400 invalid_endpoint`
  - `400 internal_target`
  - `403 mobile_client_required`

**iOS/APNs** ist nicht angebunden, weil es eine kostenpflichtige Apple-Mitgliedschaft voraussetzt. Ohne Push fragt die
App im Vordergrund und periodisch ab. Dafür ist `If-None-Match` mit der Antwort 304 billig, siehe Abschnitt 5.

## 4. Passkeys in den Apps

Die Relying-Party-ID bleibt die Web-Domain aus `WEBAUTHN_ORIGIN`. Ein Passkey gilt damit in Browser und App. Am Ablauf
von Passkeys als Faktor (MFA-Richtlinie, Zähler, Nutzerbestätigung) ändert sich nichts.

| Umgebungsvariable | Wirkung |
| --- | --- |
| `MOBILE_ANDROID_PACKAGE` | Paketname, z. B. `com.ubodigat.ticketsystem` |
| `MOBILE_ANDROID_CERT_SHA256` | SHA-256-Fingerabdruck(e) des **Release-Signaturzertifikats** `AA:BB:…` (kommagetrennt, je 32 Byte) |
| `MOBILE_IOS_APP_IDS` | `TEAMID.bundle.id` (kommagetrennt). Setzt eine **kostenpflichtige** Apple-Mitgliedschaft voraus. |

Sind Paketname und Fingerabdruck gesetzt:

- Zusätzlich zur Web-Herkunft wird **genau** `android:apk-key-hash:<base64url(sha256(cert))>` akzeptiert.
- `GET /.well-known/assetlinks.json` liefert die Relation `delegate_permission/common.get_login_creds`, bewusst ohne
  `handle_all_urls`.
- `app-info` meldet `passkeys_android`.

`GET /.well-known/apple-app-site-association` (`webcredentials`) und `passkeys_ios` erscheinen nur mit
`MOBILE_IOS_APP_IDS`. Ohne Konfiguration liefern beide Dateien 404.

Einschränkung: Asset Links und Associated Domains gelten **pro Domain**. Selbst gehostete Installationen müssen die
Variablen selbst setzen. Fehlen sie, bleibt es in der App bei Passwort und TOTP.

## 5. Synchronisation und Offline-Abgleich

### Richtlinie (`sync_policy`)

`GET /api/v2/mobile/sync-policy` liefert:

```json
{ "policy": { "offline_writes": false, "max_queue_age_hours": 12, "offline_read_cache_hours": 24,
  "idempotency_ttl_hours": 24, "idempotent_routes": ["POST /api/v2/tickets", "..."],
  "conditional_routes": ["PATCH /api/v2/tickets/:id", "POST /api/v2/work-timer/:id/stop", "..."],
  "conflict_status": 412 } }
```

- **Standard:** Offline-Schreiben ist **aus**. Einschalten kann es nur ein Superadmin, über `PATCH /api/v2/settings`
  mit `config.mobileSyncConfig = { offlineWrites, maxQueueAgeHours (1–24), offlineReadCacheHours (0–168) }`.
  Der Wert ist in keinem delegierbaren Einstellungsbereich enthalten.
- **Alter der Warteschlange:** Es ist nie größer als die Gültigkeit der Idempotenzschlüssel (24 Stunden). Ältere
  Einträge verwirft die App und zeigt sie zur Kontrolle an.
- **Prüfung beim Abgleich:** Jede nachgereichte Anfrage durchläuft beim Abgleich die normale Prüfung von Rolle, Modul
  und Ticketzugriff. 401 oder 403 sind endgültig und werden nicht wiederholt.

### Idempotenz (`idempotency`)

Header `Idempotency-Key: <8–64 Zeichen [A-Za-z0-9_-]>`, gebunden an Person, Methode, Pfad und Body. Gilt für:

- `POST /api/v2/tickets`, `/tickets/:id/messages`, `/tickets/:id/notes`, `/tickets/:id/time-entries`,
  `/tickets/:id/todos`, `/todos`, `/devices`
- `POST /api/v2/work-timer` (Start)
- `POST /api/v2/work-timer/:id/stop`, `/pause`, `/resume` und `/complete`

Verhalten:

- **Wiederholung:** Eine wiederholte Anfrage liefert die gespeicherte Erfolgsantwort mit Header
  `Idempotent-Replayed: true`. Die Antwort liegt verschlüsselt vor und gilt 24 Stunden.
- `409 idempotency_in_progress` mit `Retry-After: 2`: Die erste Anfrage läuft noch.
- `422 idempotency_key_reused`: Derselbe Schlüssel wurde mit anderem Inhalt gesendet.
- Fehlerantworten werden nicht gespeichert. Derselbe Schlüssel darf danach erneut versucht werden.

### Vorbedingungen (`ticket_preconditions`, `timer_revision`)

- **Ticket:**
  - `GET /api/v2/tickets/:id` und `PATCH /api/v2/tickets/:id` liefern `ETag: "ticket-<hash>"`. Der Hash geht über die
    gespeicherte Zeile, Chiffrate eingeschlossen; er gibt keinen Inhalt preis.
  - `PATCH` mit `If-Match: <ETag>` → bei Abweichung `412 { "error": "ticket_changed" }` mit aktuellem `ETag`. Es wird
    nichts geschrieben.
  - Zwischen Lesen und Schreiben sichert zusätzlich eine Bedingung auf `updated_at`.
  - Die Version wird erst nach der Berechtigungsprüfung ausgewertet oder geliefert.
- **Timer:**
  - Jede Änderung erhöht `revision`.
  - Jede Timer-Antwort enthält `timer` (mit `revision`), `server_time` und `ETag: "timer-<id>-<revision>"`.
  - `If-Match` akzeptiert den ETag, `"<revision>"` oder `*`, bei Stop, Pause, Fortsetzen und Abschluss.
  - Bei veraltetem Stand: `412 { "error": "timer_changed", "timer": {aktuell}, "server_time" }`.
- **Ohne `If-Match`** verhält sich alles wie bisher (Web, ältere Apps).

### Zeiterfassung über mehrere Geräte

| Situation | Antwort |
| --- | --- |
| Abfrage, unverändert | `GET /api/v2/work-timer` mit `If-None-Match` → `304` ohne Body |
| Start, obwohl schon ein Timer läuft (z. B. im Browser gestartet) | `409 { conflict: true, timer }` (unverändert, jetzt mit `server_time`) |
| Pause oder Fortsetzen eines gestoppten Timers | `409 { error: "timer_stopped", timer }` |
| Abschluss, Timer anderswo schon abgeschlossen oder verworfen | `409 { error: "timer_not_found", timer: null }`. Status wie bisher 409, Code jetzt eindeutig. |
| Abschluss eines noch laufenden Timers | `409 { error: "timer_not_stopped" }` (unverändert) |
| Wiederholung nach Verbindungsabbruch mit demselben `Idempotency-Key` | ursprüngliche Antwort (keine 412 an der eigenen, bereits erhöhten Revision) |

Empfohlener Ablauf in der App:

1. Den Timerstand immer vom Server übernehmen, nie lokal fortschreiben.
2. Die Dauer aus `started_at`, `paused_ms` und `paused_at` relativ zu `server_time` berechnen.
3. Bei Push `reason=timer`, beim Wechsel in den Vordergrund und periodisch `GET /work-timer` mit `If-None-Match`
   abfragen.
4. Aktionen mit `If-Match` und `Idempotency-Key` senden.
5. Bei 412 den mitgelieferten Timer übernehmen und die Person entscheiden lassen. Nie automatisch erneut senden.

### Nicht enthalten (bewusst)

- **Kein Delta-Feed mit Tombstones für alle Entitäten.** Die App lädt Listen seitenweise neu. Offline-Lesecache und
  Offline-Schreiben bleiben bis zu einem eigenen Vertrag auf die oben genannten Routen begrenzt.
- **Keine Hardware-Attestierung** (Play Integrity, App Attest). Dafür wären Google-Dienste bzw. eine kostenpflichtige
  Apple-Mitgliedschaft nötig. Die Bindung an Hardware ist eine Zusage der App; der Server stellt sicher, dass nur der
  registrierte Schlüssel verlängern kann.

## 6. Datenbank (automatischer Schema-Abgleich, nichts wird gelöscht)

- `sessions.mobile_device_id` (neu, mit Index)
- `mobile_devices`: öffentlicher Schlüssel, Fingerabdruck (eindeutig), Plattform, Bezeichnung, Kennwortversion,
  Challenge-Hash und -Ablauf, Zeitstempel, Widerruf
- `mobile_push_endpoints`: Abonnement verschlüsselt (`subscription_enc`), Erfolgs- und Fehlerzähler
- `push_vapid_keys`: öffentlicher Schlüssel, privater Schlüssel verschlüsselt (`private_key_enc`)
- `ticket_work_timers.revision` (Standard 1)
- Beide verschlüsselten Spalten sind in der Schlüsselrotation (`crypto/rotation.ts`) eingetragen.

## 7. Tests

| Datei | Inhalt |
| --- | --- |
| `test/mobile-devices.test.ts` | Registrierung, Frische-Fenster, Schlüsseltypen, Gerätegrenze, Challenge/Replay, fremde Signaturen und Installationen, Browser-Abweisung, Ablauf, Widerruf bei Passwortwechsel, Sperre, Archivierung und Alter, Admin-Rechte, Push-Speicherung (verschlüsselt, SSRF), RFC-8291-Testvektor (Anhang A), unabhängige Entschlüsselung, VAPID-Signatur, 410-Bereinigung, Bündelung, Asset Links, Sync-Richtlinie |
| `test/mobile-sync.test.ts` | Timer-Revisionen, ETag/304, 412 bei veraltetem Stand über zwei Geräte, eindeutiger Abschlusscode, Isolation fremder Personen, Idempotenz-Wiederholung von Start und Stopp, Ticket-ETag/412 ohne Schreiben, Berechtigung vor Version |
| `test/mobile-contract.test.ts` | Fähigkeitsliste und Idempotenz-Fingerprint |
| `test/account-validity.test.ts` | Kontoablauf widerruft zusätzlich Geräte und Push-Abonnements |

Die Routentests laufen gegen ein In-Memory-Doppel der Datenbank. **Ein Lauf gegen echtes MariaDB**, etwa für die
Bedingung auf `updated_at`, die Keyset-Historie und die Fremdschlüssel, sowie **echte Push-Zustellung** über einen
UnifiedPush-Verteiler stehen aus.

## 8. Offene Punkte

- **App-Seite noch umzusetzen:**
  - Schlüsselerzeugung (Keystore bzw. Secure Enclave), Registrierung und Verlängerung
  - UnifiedPush-Empfänger
  - Senden von `If-Match` und `If-None-Match`
  - Auswertung von `sync-policy`
- **MariaDB-Integrationslauf und echte Push-Zustellung** (siehe Abschnitt 7).
- **OpenAPI aus den zod-Schemas:** noch nicht erzeugt. Dieser Vertrag ist bis dahin die Referenz.
- **iOS:**
  - Passkeys (Associated Domains) setzen eine kostenpflichtige Apple-Mitgliedschaft voraus.
  - APNs ebenso.
  - Beides ist vorbereitet bzw. bewusst ausgelassen.
