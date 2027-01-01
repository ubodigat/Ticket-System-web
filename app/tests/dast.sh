#!/usr/bin/env bash
# The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
# Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
# The Original Code is Ticket-System-web.
# The Original Developer is the Initial Developer: U:Bodigat.
# The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
# Contributors: see CONTRIBUTORS.md and CHANGES.md.
# Dynamischer Sicherheitstest (DAST) der laufenden Installation mit OWASP ZAP. Nach app/tests/container.sh ausfuehren:
#   sudo bash app/tests/dast.sh
#
# Der Scanner ruft die Oberflaeche auf wie ein Browser und wertet die Antworten aus (passiv, keine Angriffe). Fehlende
# Schutz-Kopfzeilen, Cookies ohne Secure, gemischte Inhalte und Fehlermeldungen mit Interna lassen die Pruefung scheitern,
# alles andere steht im Bericht. Er sieht nur, was ohne Anmeldung erreichbar ist, und ersetzt keinen Penetrationstest.
set -euo pipefail
[[ "${CI:-}" == true ]] || { echo "Nur fuer die CI (oder mit CI=true auf einem Wegwerf-System)." >&2; exit 1; }
SCANNER="ghcr.io/zaproxy/zaproxy:2.16.1@sha256:7840969c7c9fead565bf9734b12f49f6886db90b1d35b1f74d79710bbd081dab"
APP="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="$(sed -n 's/^HTTPS_PORT=//p' "$APP/config/.env")"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
chmod 0777 "$WORK" # der Scanner laeuft im Container als eigener Benutzer

printf '%s\tFAIL\t(%s)\n' 10011 'Cookie ohne Secure' 10020 'Einbetten in fremde Seiten' 10021 'X-Content-Type-Options fehlt' \
  10023 'Fehlermeldung mit Interna' 10038 'Content-Security-Policy fehlt' 10040 'Gemischte Inhalte' > "$WORK/rules.conf"
result=0
docker run --rm --network host --volume "$WORK:/zap/wrk:rw" "$SCANNER" \
  zap-baseline.py -t "https://localhost:${PORT:-443}/" -c rules.conf -I -m 2 -r zap.html -J zap.json || result=$?
if [[ -n "${REPORT_DIR:-}" ]]; then mkdir -p "$REPORT_DIR"; cp "$WORK"/zap.* "$REPORT_DIR/" 2>/dev/null || true; fi
[[ -s "$WORK/zap.json" ]] || { echo "FEHLER: ZAP hat keinen Bericht erzeugt (Exitcode $result)" >&2; exit 1; }
exit "$result"
