# Vendor-Bibliotheken: Version und Prüfsumme

Selbst gehostet statt CDN (Anforderungsliste "Bibliotheken lokal statt per CDN"). Jede Datei
hier manuell heruntergeladen und geprüft, kein automatischer Build-Schritt. Bei jedem Update
diese Tabelle mitpflegen (Security-Audit vom 10.10.2026, Befund B8).

| Datei | Version | Quelle | SHA-256 |
|---|---|---|---|
| `lucide.min.js` | 1.91.0 | npm `lucide` (UMD-Build) | `ffca8d032db95cd6411ba71524cc72193008d39bfc6bd4f870a1faeb60241e89` |
| `dompurify.min.js` | 3.5.1 | npm `dompurify` (UMD-Build) | `e2b2eb392a362df483ef5e198d55357c566c9e201091e05d84bd60547edd2f35` |

## Integrität prüfen

```bash
sha256sum vendor/*.js
```

Die Ausgabe muss mit der Tabelle oben übereinstimmen.
