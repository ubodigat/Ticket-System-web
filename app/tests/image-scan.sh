#!/usr/bin/env bash
# The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
# Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
# The Original Code is Ticket-System-web.
# The Original Developer is the Initial Developer: U:Bodigat.
# The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026 U:Bodigat. All Rights Reserved.
# Contributors: see CONTRIBUTORS.md and CHANGES.md.
# Sucht in den Images der laufenden Installation nach bekannten Schwachstellen (Security-Audit I-4).
# Nach app/tests/container.sh ausfuehren:   sudo bash app/tests/image-scan.sh
#
# Der Scanner laeuft als Container mit festgelegtem Digest und bekommt nur das exportierte Image, keinen
# Zugriff auf Docker. Es zaehlt, was man beheben kann: Schwachstellen ab "hoch" MIT verfuegbarer Korrektur
# lassen die Pruefung scheitern, einschliesslich Caddy und MariaDB. Beide Images werden auch nach
# einem Fund geprueft; Fehlercodes werden gesammelt und niemals als erfolgreicher Scan gewertet.
set -euo pipefail
SCANNER="anchore/grype:v0.122.1@sha256:661583704a253c0448ed63998b5ea2cd9d5a76ee71eedc4aed439b8ce3e93a1c"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

export_image() { # Dienst -> $WORK/<Dienst>.tar
  local container
  container="$(docker ps --quiet --filter "label=com.docker.compose.service=$1" | head -n 1)"
  [[ -n "$container" ]] || { echo "FEHLER: Dienst $1 laeuft nicht" >&2; exit 1; }
  docker save --output "$WORK/$1.tar" "$(docker inspect --format '{{.Image}}' "$container")"
}
scan() { # Dienst [weitere Optionen]
  local name="$1"; shift
  docker run --rm --volume "$WORK:/images:ro" "$SCANNER" "docker-archive:/images/$name.tar" --only-fixed --fail-on high "$@"
}

export_image app
export_image mariadb
result=0
printf '\n### MariaDB (Betriebssystem und Datenbank)\n'
scan mariadb || result=$?
printf '\n### Vollstaendiges App-Image (Debian, npm und Caddy)\n'
scan app || { code=$?; [[ "$result" != 0 && "$code" == 2 ]] || result=$code; }
if [[ "$result" != 0 ]]; then
  echo "::error::Image-Pruefung fehlgeschlagen (Exitcode $result); siehe Befunde beider Images oben." >&2
  exit "$result"
fi
printf '\nKeine behebbaren Schwachstellen ab "hoch".\n'
