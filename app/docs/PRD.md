# Produktanforderungen (PRD)

Stand: 15.12.2026. Für alle, die das Ticketsystem weiterentwickeln, prüfen oder seine Einführung entscheiden.

Das Dokument legt fest, **was** das Produkt leisten soll und woran man erkennt, dass es das tut. **Wie** es gebaut ist, steht in
der [Architektur](ARCHITECTURE.md), wovor es schützt im [Bedrohungsmodell](THREAT_MODEL.md). Eine Änderung am Funktionsumfang
beginnt hier; Code und Tests folgen.

## 1. Zusammenfassung

Das Ticketsystem nimmt Anfragen von Personen einer Organisation an, verteilt sie an die zuständigen Teams und hält die
Bearbeitung nachvollziehbar fest. Jede Organisation installiert es selbst auf einem eigenen Server. Es braucht keinen
Cloud-Dienst, und alle Daten bleiben auf diesem Server.

**Problem:** Anfragen per Zuruf, Telefon und Postfach gehen verloren, haben keine klare Zuständigkeit und lassen sich nicht
auswerten. Gehostete Lösungen scheiden aus, wenn Inhalte das Haus nicht verlassen dürfen.

## 2. Ziele und Abgrenzung

| Ziel | Bedeutung |
| --- | --- |
| Z1 Nichts geht verloren | Jede Anfrage hat Nummer, Status, Zuständigkeit und Verlauf |
| Z2 Einfach zu betreiben | Ein Befehl installiert alles, den Rest stellt man im Browser ein |
| Z3 Daten bleiben im Haus | Eigener Server, verschlüsselt gespeichert, ohne Internet nutzbar |
| Z4 Sicher in der Voreinstellung | Wer nichts ändert, hat eine sichere Installation |

**Bewusst nicht vorgesehen:**

- Tickets aus E-Mails anlegen oder per E-Mail beantworten. E-Mails sind nur Benachrichtigungen.
- Betrieb als gehosteter Dienst, mehrere strikt getrennte Mandanten in einer Installation.
- Mehrere App-Instanzen nebeneinander (Cluster).
- Bearbeiten von Office-Dateien im Browser, es gibt nur eine Vorschau.
- Aufruf über HTTP ohne Verschlüsselung.

## 3. Wer das Produkt nutzt

| Rolle | Aufgabe | Sieht |
| --- | --- | --- |
| Benutzer | meldet Anliegen, beantwortet Rückfragen | eigene Tickets |
| Admin | bearbeitet Tickets, je nach Zusatzrechten auch Benutzer oder Auswertungen | nicht zugewiesene, eigene, beteiligte und Tickets der eigenen Gruppen |
| Superadmin | richtet das System ein, vergibt Rollen und Rechte | alles |
| Prüfende Person | genehmigt oder lehnt ab, kann jedes aktive Konto sein | nur Ticketkopf, Zusatzfelder, direkte Anhänge und Begründung |
| Betreiber (root) | installiert, sichert, gibt Updates frei | Server, keine eigene Rolle in der Oberfläche |

## 4. Wichtigste Abläufe

1. **Inbetriebnahme:** Befehl auf einem frischen Server ausführen, Adresse öffnen, Setup-Token und erstes Konto eingeben,
   anmelden. Adresse und Zertifikat lassen sich danach in der Oberfläche ändern.
2. **Anliegen melden:** Kategorie wählen, Tipps dazu lesen, Beschreibung und Anhänge ergänzen, absenden. Die Person sieht
   jederzeit den Stand und kann antworten.
3. **Bearbeiten:** Ticket übernehmen, Rückfrage stellen, Zeit erfassen, intern abstimmen, lösen und schließen.
4. **Genehmigen:** Ein Ticket wartet auf eine Entscheidung. Ist keine vorgesetzte Person eingetragen, entscheidet die Ersatzperson.
5. **Störung:** Viele Meldungen zur selben Ursache hängen an einem Haupt-Ticket und werden mit ihm geschlossen.
6. **Ernstfall:** Sicherung auf einem neuen Server einspielen und weiterarbeiten.

## 5. Funktionale Anforderungen

**M** = muss, **S** = soll. Umgesetzt sind alle Punkte, sofern nichts anderes dabeisteht.

### Tickets

| Nr. | Anforderung | | Abnahme |
| --- | --- | --- | --- |
| F-01 | Tickets mit Kategorie, Priorität, Status, Anhängen und Zusatzfeldern je Kategorie | M | Pflichtfelder und Auswahlwerte prüft der Server; ein fehlender Wert wird mit Feldnamen gemeldet |
| F-02 | Eindeutige, fortlaufende Ticketnummern | M | Gleichzeitig angelegte Tickets bekommen verschiedene Nummern |
| F-03 | Board und Liste mit Suche, Filtern und gespeicherten Ansichten | M | Listen laden seitenweise, höchstens 500 Einträge je Anfrage |
| F-04 | Nachrichten an die meldende Person, getrennt davon interne Notizen | M | Interne Notizen erscheinen für Benutzer an keiner Stelle |
| F-05 | Teilaufgaben, eigene, geteilte und wiederkehrende Aufgaben | S | Wiederholungen rechnen in Ortszeit, auch bei der Zeitumstellung |
| F-06 | Zeiterfassung mit Start und Stopp | S | Laufende Erfassung bleibt nach dem Neuladen erhalten |
| F-07 | Lösungsfristen nach Geschäftszeiten, Pausen und Feiertagen | M | Fristen berechnet nur der Server, in der Zeitzone des Standorts |
| F-08 | Genehmigungen mit Ersatzpersonen | M | Anfrage und Entscheidung bleiben am Ticket sichtbar |
| F-09 | Störungen mit verknüpften Tickets | S | Schließt das Haupt-Ticket, schließen die verknüpften mit |
| F-10 | Wissensdatenbank und Tipps je Kategorie | S | Artikel sind durchsuchbar und lassen sich mit Tickets verknüpfen |
| F-11 | Vorschau für PDF- und Office-Dateien | S | Funktioniert ohne fremden Dienst; Makroformate bleiben gesperrt |

### Personen und Verwaltung

| Nr. | Anforderung | | Abnahme |
| --- | --- | --- | --- |
| F-20 | Konten mit Rolle, Gruppen, Zusatzrechten und optionalem Ablaufdatum | M | Nach dem Ablauf endet auch eine offene Sitzung |
| F-21 | Kontoanfrage ohne Anmeldung, Freigabe durch Admins | S | Die Antwort verrät nicht, ob ein Konto schon besteht |
| F-22 | Anmeldung mit lokalem Konto oder LDAP | M | LDAP ist erst nach der Einrichtung aktiv |
| F-23 | Zweiter Faktor mit TOTP und Passkeys | M | Pflicht wählbar für alle, nur für Admins oder für niemanden |
| F-24 | Vertretung bei Abwesenheit | S | Vor Beginn des Zeitraums wird kein Ticket übertragen |
| F-25 | Benachrichtigung in der Oberfläche, im Browser und per E-Mail | M | Nur an Konten, die das Ticket sehen dürfen |
| F-26 | Auswertungen nach Zeitraum, Status, Kategorie und Priorität | S | Zahlen je Person erst nach Freigabe durch einen Superadmin |
| F-27 | Deutsch und Englisch für Oberfläche, Einrichtung, Benachrichtigungen und E-Mails | M | Beide Sprachen haben dieselben Texte; ohne eigene Wahl gilt die Browsersprache |

### Betrieb

| Nr. | Anforderung | | Abnahme |
| --- | --- | --- | --- |
| F-40 | Installation mit einem Befehl auf frischem Debian oder Ubuntu | M | Danach laufen genau zwei Container: Ticketsystem und Datenbank |
| F-41 | Adresse und Zertifikat in der Oberfläche: selbst signiert, Let’s Encrypt oder eigenes | M | Über die IP-Adresse bleibt das System immer erreichbar; es ist keine Adresse vorbelegt |
| F-42 | Tägliche verschlüsselte und signierte Sicherung, optional mit externer Kopie | M | Der Restore-Test läuft durch; eine veränderte Sicherung wird abgelehnt |
| F-43 | Updates mit Prüfung und automatischer Rückkehr zur alten Version bei Fehlern | M | Daten bleiben erhalten; ohne Freigabe wird nichts eingespielt |
| F-44 | Löschregeln je Kategorie mit Vorschau und Bedenkzeit | M | Vorschau und Ausführung treffen dieselben Tickets |
| F-45 | Auskunft über gespeicherte Daten einer Person | M | Export als Datei, für die Person selbst und für Berechtigte |
| F-46 | Systemprotokoll, optional an ein SIEM | M | Jede verändernde Aktion steht darin, auch abgelehnte |

## 6. Sicherheitsanforderungen

Gelten für jede bestehende und jede neue Funktion. Die Spalte rechts nennt den Test, der eine Verletzung meldet
(`app/server/test/`).

| Nr. | Anforderung | Prüfung |
| --- | --- | --- |
| S-01 | **Der Server entscheidet.** Rechte, Pflichtfelder, Grenzen und Werte prüft immer der Server. Prüfungen im Browser dienen nur der Bequemlichkeit | `route-authorization`, `ticket-route-guard`, `request-hardening` |
| S-02 | **Jede Eingabe hat ein Schema** mit Typ, Form und Obergrenze. Kennungen in der Adresse bestehen nur aus Buchstaben, Ziffern, `_` und `-` | `request-hardening`, `security-regressions` |
| S-03 | **Kein Wert gelangt ungeschützt in HTML.** Die Oberfläche maskiert jeden eingesetzten Wert; formatierter Text wird zusätzlich auf dem Server bereinigt | `html-templates`, `sanitizer` |
| S-04 | **Kein Text wird zu Code.** Weder im Browser noch auf dem Server entsteht Code oder ein Shell-Befehl aus Eingaben | `html-templates`, `request-hardening` |
| S-05 | **Datenbankabfragen nur mit gebundenen Werten** | `request-hardening` |
| S-06 | **Jede verändernde Anfrage ist begrenzt**, aufwendige und sicherheitsrelevante enger | `request-hardening` |
| S-07 | **Keine Anfragen fremder Seiten:** Herkunftsprüfung auch ohne Anmeldung, dazu ein Token, das zur Sitzung gehört | `request-hardening` |
| S-08 | **Sitzungs-Cookies** mit `__Host-`, `Secure`, `HttpOnly` und `SameSite=Strict`; die Sitzung liegt auf dem Server und ist widerrufbar | `request-hardening`, `session` |
| S-09 | **Schutz-Header auf jeder Antwort**, auch bei Fehlern; Antworten der Schnittstelle werden nicht zwischengespeichert | `request-hardening`, `security-hardening` |
| S-10 | **Nur HTTPS mit TLS 1.3**, zur Datenbank keine Netzverbindung | `server-config`, `app/tests/container.sh` |
| S-11 | **Kein Start mit unsicherer Konfiguration:** Fehlende, ungültige oder erratbare Werte brechen den Start ab | `env` |
| S-12 | **Vertrauliche Inhalte liegen verschlüsselt** in Datenbank und Sicherung | `crypto`, `app/tests/mariadb-encryption-at-rest.sh` |
| S-13 | **Folgenreiche Aktionen** brauchen erneut Passwort und, falls eingerichtet, den zweiten Faktor | `backup`, `update`, `audit-forward` |
| S-14 | **Dateien** werden am Inhalt erkannt, nicht an der Endung, und auf Wunsch auf Viren geprüft | `uploads`, `attachment-rights` |
| S-15 | **Nur benötigte Pakete**, ohne bekannte Schwachstelle ab „hoch“ | `npm audit`, OSV-Scan |

Umsetzung: [Weg einer Anfrage](ARCHITECTURE.md#weg-einer-anfrage). Restrisiken:
[Bekannte Grenzen](THREAT_MODEL.md#5-bekannte-grenzen).

## 7. Weitere Qualitätsanforderungen

| Nr. | Anforderung | Stand |
| --- | --- | --- |
| Q-01 | Lauffähig mit 4 GB Arbeitsspeicher, mit Virenscanner 6 GB | Empfehlung, kein Lasttest |
| Q-02 | Nutzbar ohne Internet, außer Let’s Encrypt und Virensignaturen | umgesetzt |
| Q-03 | Aktuelle Browser auf Computer und Handy, TLS 1.3 nötig | keine automatischen Tests mit echten Browsern |
| Q-04 | Bedienbar mit Tastatur und Hilfstechnik (Ziel: WCAG 2.2 AA) | noch nicht vollständig geprüft |
| Q-05 | Neuinstallation und Update führen zum selben Datenbankschema | umgesetzt, in der CI geprüft |
| Q-06 | Dokumentation beschreibt immer den Weg ab einem leeren Server und nennt keine echte Installation | Regel für jede Änderung |

## 8. Voraussetzungen

- Eigener Debian- oder Ubuntu-Server (auch als virtuelle Maschine) mit root-Zugang
- Für E-Mails ein SMTP-Server mit TLS, für LDAP ein Verzeichnisdienst mit TLS
- Für Passkeys ein Name statt einer IP-Adresse und ein vertrauenswürdiges Zertifikat
- Regelungen der Organisation zu Datenschutz, Aufbewahrung und Zuständigkeiten ([Datenschutz](DATENSCHUTZ.md))

## 9. Woran sich der Erfolg messen lässt

Das System selbst überträgt keine Nutzungsdaten. Jede Organisation kann diese Werte in ihrer Auswertung ablesen; Zielwerte legt
sie selbst fest:

- Zeit bis zur ersten Antwort und bis zur Lösung
- Anteil der Tickets innerhalb der Lösungsfrist
- Zahl offener Tickets ohne Zuständigkeit
- Zeitpunkt der letzten erfolgreichen Sicherung und des letzten Restore-Tests

## 10. Offene Punkte

| Punkt | Warum wichtig |
| --- | --- |
| Unabhängiger Penetrationstest | Eigene Tests finden nicht, woran niemand gedacht hat |
| Automatische Tests der Bedienung im Browser | Bisher prüfen Tests Aufbau und Schnittstelle, nicht die Klickwege |
| Lasttest mit vielen tausend Tickets und gleichzeitigen Personen | Für Aussagen zur Größe fehlt der Nachweis |
| Prüfung auf Barrierefreiheit | Voraussetzung für viele öffentliche Auftraggeber |
| Zielwerte für Antwortzeiten der Oberfläche | Erst nach einem Lasttest sinnvoll festzulegen |

## 11. Eine Anforderung ändern

1. Anforderung hier ergänzen oder ändern, mit Nummer und prüfbarer Abnahme. Nummern werden nicht neu vergeben.
2. Berührt sie Schutzgüter oder Angreifer, zuerst das [Bedrohungsmodell](THREAT_MODEL.md) anpassen.
3. Umsetzen, mit einem Test, der ohne die Änderung fehlschlägt ([Entwicklungsprozess](SECURE_DEVELOPMENT.md)).
4. Eintrag in den [Änderungen](CHANGES.md).
