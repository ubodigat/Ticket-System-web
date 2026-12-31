#!/usr/bin/env bash
# Signierte Releases fuer Maintainer (Security-Audit R-14, R-38). Laeuft auf dem eigenen Rechner, nicht auf
# dem Server; die privaten Signaturschluessel verlassen diesen Rechner nie.
#
#   bash app/scripts/create-release.sh init [SCHLUESSEL-ID]
#       Einmalig. Erzeugt zwei Signaturschluessel: OpenPGP (Ed25519) auf den Namen aus der Git-Konfiguration und ML-DSA-87
#       (FIPS 204, quantensicher). Beide liegen mit je einer Passphrase verschluesselt unter ~/.ticket-system-release, getrennt
#       vom uebrigen GnuPG-Schluesselbund. Die oeffentlichen Teile kommen nach install/release-signing-key.asc.
#       Danach: alles committen, Fingerabdruck unabhaengig veroeffentlichen (eigene Website).
#
#   bash app/scripts/create-release.sh manifest
#       Erzeugt die Pruefsummen (install-manifest.sha256, README) neu. Noetig nach Aenderungen an app/ oder install/.
#
#   bash app/scripts/create-release.sh tag [vJJJJ.MM.N]
#       Prueft sauberen Stand, Manifest und Schluessel, legt auf HEAD den Tag mit BEIDEN Signaturen an (ohne Angabe die
#       Version aus app/server/src/version.ts) und erzeugt die Release-Assets unter release-assets/<version>/ (install.sh,
#       install.sh.asc, install-manifest.sha256.txt). Gepusht wird nichts -- die Befehle dafuer werden angezeigt.
#
# TICKET_SYSTEM_RELEASE_HOME  anderer Ordner fuer beide Schluessel, z. B. ein verschluesselter USB-Stick
# GNUPGHOME                   anderer GnuPG-Schluesselbund, um mit SCHLUESSEL-ID einen vorhandenen Schluessel zu verwenden
# RELEASE_PASSPHRASE_FILE     Passphrase des ML-DSA-87-Schluessels aus einer Datei statt per Rueckfrage (Automatisierung, Tests)
set -Eeuo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
KEY_FILE="$REPO_DIR/install/release-signing-key.asc"
RELEASE_HOME="${TICKET_SYSTEM_RELEASE_HOME:-$HOME/.ticket-system-release}"
# Windows-Pfade (E:\schluessel) in die Schreibweise der Git Bash: gpg haelt sie sonst fuer relative Pfade.
if command -v cygpath >/dev/null 2>&1; then
  RELEASE_HOME="$(cygpath -u "$RELEASE_HOME")"; [[ -z "${GNUPGHOME:-}" ]] || GNUPGHOME="$(cygpath -u "$GNUPGHOME")"
fi
PQ_PRIVATE="$RELEASE_HOME/ml-dsa-87.pem.gpg"; PQ_PUBLIC="$RELEASE_HOME/ml-dsa-87.pub.pem"
# Eigener Schluesselbund, den nur dieses Skript benutzt. Ohne Dateisperre: Die haelt gpg unter Windows immer wieder fuer fremd
# und wartet endlos ("waiting for lock"). Das Verzeichnis legt das Skript an, weil gpg sonst den Dienst keyboxd einschaltet.
use_release_keyring() {
  mkdir -p "$RELEASE_HOME"; chmod 0700 "$RELEASE_HOME"
  if [[ -z "${GNUPGHOME:-}" ]]; then
    GNUPGHOME="$RELEASE_HOME/gnupg"; mkdir -p "$GNUPGHOME"; chmod 0700 "$GNUPGHOME"
    grep -qxs lock-never "$GNUPGHOME/gpg.conf" || echo lock-never >>"$GNUPGHOME/gpg.conf"
    trap 'gpgconf --kill all >/dev/null 2>&1 || true' EXIT # merkt sich keine Passphrase ueber das Skript hinaus
  fi
  export GNUPGHOME
  # Git fuer Windows schreibt den Pfad sonst nach C:/... um, das versteht das gpg der Git Bash nicht.
  export MSYS2_ENV_CONV_EXCL="${MSYS2_ENV_CONV_EXCL:+$MSYS2_ENV_CONV_EXCL;}GNUPGHOME"
}
# Dieselbe Pruefung wie auf den Servern.
# shellcheck source=updater/ticket-system-updater.sh
source "$REPO_DIR/app/scripts/updater/ticket-system-updater.sh"
# Auf diesem Rechner ist Node.js vorhanden, ein Container ist dafuer nicht noetig.
release_docker() { node -e "${*: -1}"; }
die() { echo "FEHLER: $*" >&2; exit 1; }
git_repo() { git -C "$REPO_DIR" "$@"; }
# Ausdruecklich OpenPGP mit genau diesem gpg, auch wenn in Git etwas anderes eingestellt ist: nur das prueft der Server.
git_gpg() {
  local program; program="$(command -v gpg)"
  if command -v cygpath >/dev/null 2>&1; then program="$(cygpath -m "$program")"; [[ ! -e "$program.exe" ]] || program="$program.exe"; fi
  git_repo -c gpg.format=openpgp -c gpg.program="$program" "$@"
}

primary_count() {
  gpg --batch --with-colons --import-options show-only --import "$1" 2>/dev/null | awk -F: '$1 == "pub" { n++ } END { print n + 0 }'
}
require_tools() {
  command -v gpg >/dev/null 2>&1 || die "gpg fehlt (Windows: Git Bash verwenden, Debian/Ubuntu: apt install gnupg)."
  require_node; use_release_keyring
  node -e 'require("node:crypto").generateKeyPairSync("ml-dsa-87")' >/dev/null 2>&1 || die "Node.js $(node --version) ist zu alt, noetig ist 24.6 oder neuer (ML-DSA-87)."
}
# Unter Windows steht Node.js oft nicht im Suchpfad der Git Bash.
require_node() {
  local dir
  if ! command -v node >/dev/null 2>&1 && command -v cygpath >/dev/null 2>&1; then
    for dir in "${PROGRAMFILES:-C:/Program Files}/nodejs" "${LOCALAPPDATA:-}/Programs/nodejs"; do
      dir="$(cygpath -u "$dir")"
      if [[ -x "$dir/node.exe" ]]; then PATH="$PATH:$dir"; break; fi
    done
  fi
  command -v node >/dev/null 2>&1 || die "Node.js fehlt oder steht nicht im Suchpfad (noetig ist 24.6 oder neuer, https://nodejs.org)."
}
# Jahresangaben vor den Pruefsummen: Sie aendern Dateiinhalte.
cmd_manifest() { require_node; (cd "$REPO_DIR" && node app/scripts/update-copyright.mjs >/dev/null && node app/scripts/create-install-manifest.mjs); }

# Privater ML-DSA-87-Schluessel: nur verschluesselt auf der Platte (AES-256, Passphrase mit hoechster Wiederholungszahl),
# im Klartext nur zwischen zwei Programmen.
pq_gpg() {
  local options=(--batch --quiet --yes --no-symkey-cache)
  if [[ -n "${RELEASE_PASSPHRASE_FILE:-}" ]]; then options+=(--pinentry-mode loopback --passphrase-file "$RELEASE_PASSPHRASE_FILE"); fi
  gpg "${options[@]}" "$@"
}
pq_create() { # oeffentlicher Teil daneben, damit init nicht noch einmal nach der Passphrase fragt
  node -e 'const { privateKey, publicKey } = require("node:crypto").generateKeyPairSync("ml-dsa-87");
    require("node:fs").writeFileSync(process.argv[1], publicKey.export({ format: "pem", type: "spki" }));
    process.stdout.write(privateKey.export({ format: "pem", type: "pkcs8" }));' "$PQ_PUBLIC" \
    | (umask 077; pq_gpg --symmetric --armor --cipher-algo AES256 --s2k-mode 3 --s2k-digest-algo SHA512 --s2k-count 65011712 --output "$PQ_PRIVATE.new") \
    || { rm -f "$PQ_PRIVATE.new" "$PQ_PUBLIC"; die "Der quantensichere Schluessel wurde nicht erzeugt. Einfach noch einmal starten."; }
  mv -f "$PQ_PRIVATE.new" "$PQ_PRIVATE"
}
pq_public() {
  if [[ -s "$PQ_PUBLIC" ]]; then cat "$PQ_PUBLIC"; return; fi
  pq_gpg --decrypt "$PQ_PRIVATE" | node -e 'const { createPrivateKey, createPublicKey } = require("node:crypto");
    process.stdout.write(createPublicKey(createPrivateKey(require("node:fs").readFileSync(0))).export({ format: "pem", type: "spki" }));'
}
pq_sign() { # text -> Base64 in Zeilen zu 64 Zeichen
  pq_gpg --decrypt "$PQ_PRIVATE" | node -e 'const { createPrivateKey, sign } = require("node:crypto");
    const key = createPrivateKey(require("node:fs").readFileSync(0)); if (key.asymmetricKeyType !== "ml-dsa-87") process.exit(1);
    process.stdout.write(sign(null, Buffer.from(process.argv[1]), key).toString("base64").replace(/.{64}/g, "$&\n") + "\n");' "$1"
}

# Fingerabdruck des privaten Schluessels mit genau dieser Benutzer-ID. Ein nicht lesbarer Schluesselbund ist ein Fehler,
# kein "nicht vorhanden" -- sonst versucht init, den Schluessel ein zweites Mal zu erzeugen.
secret_key_of() {
  local list
  list="$(gpg --batch --with-colons --list-secret-keys 2>/dev/null)" || die "Der Schluesselbund $GNUPGHOME ist nicht lesbar."
  awk -F: -v uid="$1" '$1 == "sec" { primary = ""; next_fpr = 1 } $1 == "ssb" { next_fpr = 0 }
    $1 == "fpr" && next_fpr { primary = $10; next_fpr = 0 } $1 == "uid" && $10 == uid && primary != "" && found == "" { found = primary }
    END { print found }' <<<"$list"
}

cmd_init() {
  local key_id="${1:-}" tmp fpr name email uid folder
  require_tools
  if [[ -z "$key_id" ]]; then
    [[ ! -e "$KEY_FILE" ]] || die "install/release-signing-key.asc gibt es schon. Alle Installationen vertrauen diesen Schluesseln; andere nur bewusst mit: $0 init <SCHLUESSEL-ID>"
    name="$(git_repo config user.name || true)"; email="$(git_repo config user.email || true)"
    [[ -n "$name" && -n "$email" ]] || die "git config user.name und user.email sind nicht gesetzt."
    uid="$name (Ticket-System-web Release) <$email>"
    # Nach einem abgebrochenen init gibt es den ersten Schluessel schon: weiterverwenden.
    key_id="$(secret_key_of "$uid")"
    if [[ -n "$key_id" ]]; then echo "==> Vorhandener Signaturschluessel: $uid"
    else
      echo "==> Neuer Signaturschluessel fuer: $uid"
      echo "    Passphrase 1 von 2 vergeben (Fenster oeffnet sich, evtl. im Hintergrund). Name und Adresse stehen danach im oeffentlichen Schluessel."
      gpg --batch --quick-generate-key "$uid" ed25519 sign 5y || die "Der Schluessel wurde nicht erzeugt. Einfach noch einmal starten."
      key_id="$(secret_key_of "$uid")"
      [[ -n "$key_id" ]] || die "Der neue Schluessel ist im Schluesselbund nicht zu finden."
    fi
  fi
  gpg --batch --list-secret-keys "$key_id" >/dev/null 2>&1 || die "Kein privater Schluessel fuer $key_id in diesem Schluesselbund."
  if [[ -e "$PQ_PRIVATE" ]]; then echo "==> Vorhandener quantensicherer Schluessel: $PQ_PRIVATE"
  else echo "==> Neuer quantensicherer Schluessel (ML-DSA-87). Passphrase 2 von 2 vergeben."; pq_create; fi
  tmp="$(mktemp)"
  gpg --batch --armor --export-options export-minimal --export "$key_id" >"$tmp"
  [[ "$(primary_count "$tmp")" == 1 ]] || { rm -f "$tmp"; die "Die Schluessel-ID muss genau einen Schluessel bezeichnen."; }
  pq_public >>"$tmp" || { rm -f "$tmp"; die "Der quantensichere Schluessel laesst sich nicht lesen (Passphrase?)."; }
  fpr="$(release_key_fingerprint "$tmp")"
  [[ -n "$fpr" ]] || { rm -f "$tmp"; die "Die beiden oeffentlichen Schluessel liessen sich nicht zusammenfuehren."; }
  cat "$tmp" >"$KEY_FILE"; rm -f "$tmp"
  cmd_manifest >/dev/null || die "Die Pruefsummen wurden nicht erzeugt: $0 manifest"
  folder="$RELEASE_HOME"; if command -v cygpath >/dev/null 2>&1; then folder="$(cygpath -w "$folder")"; fi
  cat <<EOF
==> Fertig. install/release-signing-key.asc geschrieben, Pruefsummen erneuert.
    Fingerabdruck beider Schluessel (OpenPGP:ML-DSA-87):
    $fpr

Naechste Schritte:
  1. Diesen Ordner sichern, z. B. auf einen USB-Stick, und die Passphrasen getrennt davon aufbewahren:
       $folder
     Geht er verloren, muss jeder Server neue Schluessel von Hand hinterlegen. Nie ins Repository legen.
  2. Alles committen und pushen, CI abwarten.
  3. Version signieren: bash app/scripts/create-release.sh tag
  4. Fingerabdruck an einer vom Repository unabhaengigen Stelle veroeffentlichen (eigene Website).

Server spielen ab dann nur Versionen ein, deren Release-Tag beide Signaturen traegt. Commits ohne Tag, auch von Dependabot,
bekommen sie mit dem naechsten Tag.
EOF
}

cmd_tag() {
  local version="${1:-}" fpr pgp out hash commit statement signature script_hash url
  require_tools
  if [[ -z "$version" ]]; then version="v$(sed -n "s/.*APP_RELEASE = '\([0-9.]*\)'.*/\1/p" "$REPO_DIR/app/server/src/version.ts" 2>/dev/null || true)"; fi
  [[ "$version" =~ ^v[0-9]{4}\.[0-9]{2}(\.[0-9]+){1,2}$ ]] || die "Version im Format vJJJJ.MM.N oder vJJJJ.MM.TT.N angeben, z. B. v2026.11.1."
  [[ -f "$KEY_FILE" ]] || die "install/release-signing-key.asc fehlt -- zuerst: $0 init"
  [[ -z "$(git_repo status --porcelain)" ]] || die "Arbeitsverzeichnis ist nicht sauber."
  git_repo ls-files --error-unmatch install/release-signing-key.asc >/dev/null 2>&1 || die "install/release-signing-key.asc ist nicht committet."
  fpr="$(release_key_fingerprint "$KEY_FILE")"; pgp="${fpr%%:*}"
  [[ -n "$fpr" ]] || die "install/release-signing-key.asc muss genau einen OpenPGP- und genau einen ML-DSA-87-Schluessel enthalten."
  gpg --batch --list-secret-keys "$pgp" >/dev/null 2>&1 || die "Der private Schluessel zu install/release-signing-key.asc ($pgp) fehlt in $GNUPGHOME."
  [[ -f "$PQ_PRIVATE" ]] || die "Der quantensichere Schluessel fehlt: $PQ_PRIVATE (anderer Ort: TICKET_SYSTEM_RELEASE_HOME)."
  git_repo rev-parse -q --verify "refs/tags/$version" >/dev/null && die "Tag $version existiert bereits."
  hash="$(cd "$REPO_DIR" && node app/scripts/create-install-manifest.mjs --check | sed -n 's/^INSTALL_MANIFEST_SHA256=//p')" \
    || die "install-manifest.sha256 ist veraltet: $0 manifest, dann committen."
  (cd "$REPO_DIR" && node app/scripts/update-copyright.mjs --check >/dev/null)     || die "Die Jahresangabe im Copyright ist veraltet: $0 manifest, dann committen."
  [[ "$hash" =~ ^[0-9a-f]{64}$ ]] || die "Manifest-Hash konnte nicht ermittelt werden."
  commit="$(git_repo rev-parse HEAD)"
  statement="$(release_statement "$REPO_DIR" "$version" "$commit")"
  [[ "$statement" == *" manifest=$hash" ]] || die "Das Manifest im Commit weicht vom Arbeitsverzeichnis ab."

  echo "==> Quantensichere Signatur (ML-DSA-87)"
  signature="$(pq_sign "$statement")" || die "Signieren mit ML-DSA-87 fehlgeschlagen (Passphrase?)."
  echo "==> OpenPGP-Signatur des Tags"
  printf 'Release %s\n\n-----BEGIN TICKET-SYSTEM ML-DSA-87 SIGNATURE-----\n%s\n-----END TICKET-SYSTEM ML-DSA-87 SIGNATURE-----\n' "$version" "$signature" \
    | git_gpg tag -s -u "$pgp" "$version" -F -
  if ! git_gpg verify-tag --raw "$version" 2>&1 | grep "VALIDSIG .* $pgp\$" >/dev/null || ! pq_verify_release "$REPO_DIR" "$version" "$commit" "$KEY_FILE"; then
    git_repo tag -d "$version" >/dev/null
    die "Die Signaturen des Tags passen nicht zu install/release-signing-key.asc. Der Tag wurde wieder entfernt."
  fi

  out="$REPO_DIR/release-assets/$version"
  mkdir -p "$out"
  # Genau der Inhalt aus dem Tag (Zeilenenden wie im Repository), nicht die lokale Arbeitskopie.
  git_repo show "$version:install/install.sh" >"$out/install.sh"
  gpg --batch --yes --armor --local-user "$pgp" --detach-sign --output "$out/install.sh.asc" "$out/install.sh"
  printf '%s\n' "$hash" >"$out/install-manifest.sha256.txt"
  script_hash="$(sha256sum <"$out/install.sh" | cut -c1-64)"
  url="https://github.com/ubodigat/Ticket-System-web/releases/download/$version/install.sh"
  cat <<EOF
==> Tag $version auf ${commit:0:7} angelegt, signiert mit OpenPGP und ML-DSA-87.
    Release-Assets: $out

Veroeffentlichen (mehr brauchen Updates nicht):
  git push origin main $version

Optional, damit schon die Erstinstallation die Signatur prueft: GitHub-Release zu $version anlegen, die drei Dateien aus
$out anhaengen und diesen Befehl auf der eigenen Website veroeffentlichen, nicht nur auf GitHub:
  bash -c 'set -euo pipefail; d=\$(mktemp -d); trap "rm -rf \\"\$d\\"" EXIT; curl -fsSL $url -o "\$d/install.sh"; echo "$script_hash  \$d/install.sh" | sha256sum -c -; INSTALL_REF=$version INSTALL_SIGNER_FINGERPRINT=$fpr bash "\$d/install.sh"'
EOF
}

case "${1:-}" in
  init) shift; cmd_init "$@" ;;
  manifest) cmd_manifest ;;
  tag) shift; cmd_tag "$@" ;;
  *) die "Verwendung: $0 init [SCHLUESSEL-ID] | manifest | tag [vJJJJ.MM.N]" ;;
esac
