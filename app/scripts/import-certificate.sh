#!/usr/bin/env bash
# The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
# Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
# The Original Code is Ticket-System-web.
# The Original Developer is the Initial Developer: U:Bodigat.
# The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
# Contributors: see CONTRIBUTORS.md and CHANGES.md.
#
# Uebernimmt ein Zertifikat, das auf diesem Server liegt, direkt in das Ticketsystem -- ohne Herunterladen und ohne
# SSH. Als root ausfuehren:
#   import-certificate.sh NAME            Zertifikat von certbot aus /etc/letsencrypt/live/NAME
#   import-certificate.sh NAME ORDNER     fullchain.pem und privkey.pem aus einem anderen Ordner
# NAME ist die Adresse, unter der das Ticketsystem erreichbar sein soll; sie wird mit eingestellt.
#
# Auch als Hook fuer die automatische Erneuerung (certbot --deploy-hook "bash .../import-certificate.sh"): certbot
# uebergibt den Ordner in RENEWED_LINEAGE. Dann wird nur ein bereits benutztes Zertifikat ausgetauscht; Zertifikate
# fuer andere Namen und eine andere Auswahl in der Oberflaeche bleiben unberuehrt.
#
# Der Schluessel geht ueber die Standardeingabe in den Container: nicht auf die Befehlszeile und in keine Kopie.
# Geprueft wird wie beim Hochladen; kommt das Zertifikat nicht an, gelten wieder die bisherigen Einstellungen.
set -euo pipefail
die() { echo "$*" >&2; exit 1; }
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LIVE_DIR="${CERTBOT_LIVE_DIR:-/etc/letsencrypt/live}"
usage="Verwendung: $0 NAME [ORDNER]"

if [[ $# -eq 0 && -n "${RENEWED_LINEAGE:-}" ]]; then
  name=""; folder="$RENEWED_LINEAGE"
else
  [[ $# -ge 1 && $# -le 2 ]] || die "$usage"
  name="${1,,}"
  # Der Name wird Teil eines Pfades.
  [[ "$name" =~ ^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$ && "$name" != *..* ]] || die "Ungueltiger Name: $1"
  folder="${2:-$LIVE_DIR/$name}"
fi
for file in fullchain.pem privkey.pem; do
  [[ -f "$folder/$file" && -r "$folder/$file" ]] || die "Nicht gefunden oder nicht lesbar: $folder/$file (als root ausfuehren)"
done

# Eine Leerzeile dazwischen, falls die erste Datei nicht mit einem Zeilenende aufhoert.
{ cat "$folder/fullchain.pem"; echo; cat "$folder/privkey.pem"; } \
  | docker compose -f "$APP_DIR/docker/docker-compose.yml" --env-file "$APP_DIR/config/.env" \
      exec -T --user 10001:10001 app node dist/cli/server.js certificate ${name:+"$name"}
