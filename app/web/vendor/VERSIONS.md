# Vendor-Bibliotheken: Version und Prüfsumme

Selbst gehostet statt CDN (Anforderungsliste "Bibliotheken lokal statt per CDN"). Jede Datei
hier manuell heruntergeladen und geprüft, kein automatischer Build-Schritt. Bei jedem Update
diese Tabelle mitpflegen (Security-Audit vom 10.10.2026, Befund B8).

| Datei | Version | Quelle | SHA-256 |
|---|---|---|---|
| `lucide.min.js` | 1.53.0 | npm `lucide` (UMD-Build) | `b7e205738fa535ceda36f106852f29248e03b462d44656e74974622502caaa1d` |
| `dompurify.min.js` | 3.4.17 | npm `dompurify` (UMD-Build) | `cd37898f9782adf54820c413191b5691803f0f137c799d6edcfd38523b4c2c31` |

## Integrität prüfen

```bash
sha256sum vendor/*.js
```

Die Ausgabe muss mit der Tabelle oben übereinstimmen.
