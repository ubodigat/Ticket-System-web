#!/usr/bin/env bash
# The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
# Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
# The Original Code is Ticket-System-web.
# The Original Developer is the Initial Developer: U:Bodigat.
# The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026 U:Bodigat. All Rights Reserved.
# Contributors: see CONTRIBUTORS.md and CHANGES.md.
#
# Quantensicherer Schluessel fuer Datensicherungen (ML-KEM-1024, FIPS 203). Wird von backup.sh und restore.sh
# eingebunden, nicht direkt ausgefuehrt.
#
# Eine Sicherung ist doppelt verschluesselt: innen AES-256 mit einem Schluessel aus ML-KEM-1024, aussen OpenPGP mit
# dem klassischen Schluesselpaar. Zum Lesen muessten BEIDE Verfahren gebrochen werden -- auch eine heute kopierte
# Datei bleibt so vor spaeteren Quantencomputern geschuetzt (GnuPG selbst kann das erst ab 2.5).
#
# Gerechnet wird mit OpenSSL ab 3.5. Fehlt es auf dem Server, uebernimmt das OpenSSL aus dem Image des
# Ticketsystems: ohne Netz, ohne Rechte, ohne Protokoll. Geheimnisse gehen nur ueber Ein- und Ausgabe, nie ueber die
# Befehlszeile.
PQ_IMAGE="${TICKET_SYSTEM_IMAGE:-ticket-system-app}"
PQ_MAGIC=TICKET-SYSTEM-PQ1
PQ_PRELUDE='set -eu; umask 077; d="$(mktemp -d)"; trap "rm -rf \"\$d\"" EXIT; cd "$d"; '

# Eigener Schluesselbund fuer diesen Aufruf, nie der von root. Er liegt in /run (Arbeitsspeicher, nur fuer root), sonst in
# /tmp: gpg-agent braucht Sockets unter hoechstens 107 Zeichen langen Pfaden, neben den Sicherungen scheitert das bei
# einem langen Installationspfad.
open_gpg_home() {
  local parent="${BACKUP_RUN_DIR:-/run}"
  [[ -d "$parent" && -w "$parent" ]] || parent=/tmp
  GNUPGHOME="$(mktemp -d "$parent/ts-gpg.XXXXXX")" || return 1
  export GNUPGHOME
}
close_gpg_home() { # beendet auch den gpg-agent, der den privaten Schluessel im Speicher haelt
  [[ -n "${GNUPGHOME:-}" && "$GNUPGHOME" == */ts-gpg.* ]] || return 0
  gpgconf --kill all >/dev/null 2>&1 || true
  rm -rf "$GNUPGHOME"
  unset GNUPGHOME
}

pq_openssl() { # Befehle fuer sh; Eingabe und Ausgabe ueber stdin/stdout
  if openssl list -kem-algorithms 2>/dev/null | grep -q 'ML-KEM-1024'; then
    TMPDIR="${WORK_DIR:?}" sh -c "$PQ_PRELUDE$1"
  else
    docker run --rm -i --pull never --network none --read-only --cap-drop ALL --security-opt no-new-privileges --log-driver none \
      --user 10001:10001 --tmpfs /tmp:size=1m,mode=1777 --entrypoint sh "$PQ_IMAGE" -c "$PQ_PRELUDE$1"
  fi
}

pq_generate() { # datei-privat datei-oeffentlich
  local pem
  pem="$(pq_openssl 'openssl genpkey -algorithm ML-KEM-1024 -out k; cat k; openssl pkey -in k -pubout' </dev/null)" || return 1
  sed -n '/BEGIN PRIVATE KEY/,/END PRIVATE KEY/p' <<<"$pem" > "$1"
  sed -n '/BEGIN PUBLIC KEY/,/END PUBLIC KEY/p' <<<"$pem" > "$2"
  [[ -s "$1" && -s "$2" ]]
}

# Neuer Schluessel je Sicherung: setzt PQ_CIPHERTEXT (steht in der Sicherung) und PQ_SECRET (256 Bit, hex).
pq_encapsulate() { # datei-oeffentlich
  local result
  result="$(pq_openssl 'cat > p; openssl pkeyutl -encap -pubin -inkey p -out c -secret s; openssl base64 -A -in c; echo; od -An -v -tx1 s | tr -d " \n"; echo' < "$1")" || return 1
  PQ_CIPHERTEXT="$(sed -n 1p <<<"$result")"; PQ_SECRET="$(sed -n 2p <<<"$result")"
  [[ ${#PQ_CIPHERTEXT} == 2092 && "$PQ_CIPHERTEXT" =~ ^[A-Za-z0-9+/]+=*$ && "$PQ_SECRET" =~ ^[0-9a-f]{64}$ ]]
}

pq_decapsulate() { # datei-privat ciphertext -> setzt PQ_SECRET
  PQ_SECRET="$({ printf '%s\n' "$2"; cat "$1"; } | pq_openssl 'IFS= read -r c; printf "%s" "$c" | openssl base64 -d -A -out c; cat > k; openssl pkeyutl -decap -inkey k -in c -secret s; od -An -v -tx1 s | tr -d " \n"; echo')" || return 1
  [[ "$PQ_SECRET" =~ ^[0-9a-f]{64}$ ]]
}
