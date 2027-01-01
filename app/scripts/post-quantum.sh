#!/usr/bin/env bash
# The contents of this file are subject to the Common Public Attribution License Version 1.0 (the “License”); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
# Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
# The Original Code is Ticket-System-web.
# The Original Developer is the Initial Developer: U:Bodigat.
# The Initial Developer of the Original Code is U:Bodigat. All portions of the code written by U:Bodigat are Copyright (c) 2026-2027 U:Bodigat. All Rights Reserved.
# Contributors: see CONTRIBUTORS.md and CHANGES.md.
#
# Quantensichere Schluessel fuer Datensicherungen (ML-KEM-1024, FIPS 203, und ML-DSA-87, FIPS 204). Wird von backup.sh und restore.sh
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
  if [[ "$(openssl list -kem-algorithms 2>/dev/null)" == *ML-KEM-1024* ]]; then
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

# Signatur der Sicherungen (ML-DSA-87, FIPS 204): Verschluesseln kann jeder mit dem oeffentlichen Schluessel. Erst die Signatur
# zeigt, dass eine Datei wirklich von diesem Server stammt und niemand sie auf dem NAS ausgetauscht hat.
# Sie steht als letzte Zeile fester Laenge in der Sicherung: Kennung, Zeitpunkt, Signatur.
PQ_SIGNATURE_MAGIC=TICKET-SYSTEM-SIG1
PQ_SIGNATURE_LENGTH=6208

pq_generate_signing() { # datei-privat datei-oeffentlich
  local pem
  pem="$(pq_openssl 'openssl genpkey -algorithm ML-DSA-87 -out k; cat k; openssl pkey -in k -pubout' </dev/null)" || return 1
  sed -n '/BEGIN PRIVATE KEY/,/END PRIVATE KEY/p' <<<"$pem" > "$1"
  sed -n '/BEGIN PUBLIC KEY/,/END PUBLIC KEY/p' <<<"$pem" > "$2"
  [[ -s "$1" && -s "$2" ]]
}

# Unterschrieben werden Zeitpunkt und Pruefsumme, nicht die Datei selbst: So muss sie nicht in den Arbeitsspeicher.
pq_backup_statement() { # datei zeitpunkt
  local digest
  digest="$(sha512sum < "$1")" || return 1
  printf 'ticket-system-backup-v1 %s %s' "$2" "${digest%% *}"
}

pq_sign_backup() { # datei-privat datei zeitpunkt -> haengt die Signatur an
  local statement signature
  statement="$(pq_backup_statement "$2" "$3")" || return 1
  signature="$({ printf '%s\n' "$statement"; cat "$1"; } | pq_openssl 'IFS= read -r m; printf "%s" "$m" > m; cat > k; openssl pkeyutl -sign -rawin -inkey k -in m -out s; openssl base64 -A -in s; echo')" || return 1
  [[ ${#signature} == 6172 && "$signature" =~ ^[A-Za-z0-9+/]+=*$ ]] || return 1
  printf '%s %s %s\n' "$PQ_SIGNATURE_MAGIC" "$3" "$signature" >> "$2"
}

# Trennt die Signatur von der (privaten Kopie der) Sicherung ab: setzt PQ_SIGNED_AT und PQ_SIGNATURE, beide leer ohne Signatur.
pq_detach_signature() { # datei
  local line size
  PQ_SIGNED_AT=""; PQ_SIGNATURE=""
  size="$(wc -c < "$1")"
  [[ "$size" -gt "$PQ_SIGNATURE_LENGTH" ]] || return 0
  line="$(tail -c "$PQ_SIGNATURE_LENGTH" "$1" | tr -d '\000')"
  [[ "$line" =~ ^$PQ_SIGNATURE_MAGIC\ ([0-9]{8}-[0-9]{6})\ ([A-Za-z0-9+/]+=*)$ ]] || return 0
  PQ_SIGNED_AT="${BASH_REMATCH[1]}"; PQ_SIGNATURE="${BASH_REMATCH[2]}"
  truncate -s "-$PQ_SIGNATURE_LENGTH" "$1"
}

pq_verify_backup() { # datei-oeffentlich datei (ohne Signatur)
  local statement
  statement="$(pq_backup_statement "$2" "$PQ_SIGNED_AT")" || return 1
  { printf '%s\n%s\n' "$statement" "$PQ_SIGNATURE"; cat "$1"; } | pq_openssl 'IFS= read -r m; printf "%s" "$m" > m; IFS= read -r s; printf "%s" "$s" | openssl base64 -d -A -out s; cat > p; openssl pkeyutl -verify -rawin -pubin -inkey p -in m -sigfile s' >/dev/null 2>&1
}
