#!/usr/bin/env bash
# Signierte Releases fuer Maintainer (Security-Audit R-14). Laeuft auf dem eigenen Rechner, nicht auf
# dem Server; der private Signaturschluessel verlaesst diesen Rechner nie.
#
#   bash app/scripts/create-release.sh init [SCHLUESSEL-ID]
#       Einmalig. Ohne ID entsteht ein neuer Signaturschluessel (gpg fragt nach einer Passphrase) auf den
#       Namen aus der Git-Konfiguration. Legt den oeffentlichen Teil in install/release-signing-key.asc ab und
#       stellt dieses Repository so ein, dass ab jetzt jeder Commit signiert wird -- auch mit GitHub Desktop.
#       Danach: Datei committen, Fingerabdruck unabhaengig veroeffentlichen (eigene Website).
#
#   bash app/scripts/create-release.sh tag <vJJJJ.MM.N>
#       Prueft sauberen Stand, Manifest und Schluessel, legt den signierten Tag auf HEAD an und erzeugt
#       die Release-Assets unter release-assets/<version>/ (install.sh, install.sh.asc,
#       install-manifest.sha256.txt). Gepusht wird nichts -- die Befehle dafuer werden angezeigt.
set -Eeuo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
KEY_FILE="$REPO_DIR/install/release-signing-key.asc"
die() { echo "FEHLER: $*" >&2; exit 1; }
git_repo() { git -C "$REPO_DIR" "$@"; }

primary_fingerprint() {
  gpg --batch --with-colons --import-options show-only --import "$1" 2>/dev/null | awk -F: '$1 == "fpr" { print $10; exit }'
}
primary_count() {
  gpg --batch --with-colons --import-options show-only --import "$1" 2>/dev/null | awk -F: '$1 == "pub" { n++ } END { print n + 0 }'
}

cmd_init() {
  local key_id="${1:-}" tmp fpr name email program
  command -v gpg >/dev/null 2>&1 || die "gpg fehlt (Windows: Gpg4win, Debian/Ubuntu: apt install gnupg)."
  if [[ -z "$key_id" ]]; then
    [[ ! -e "$KEY_FILE" ]] || die "install/release-signing-key.asc gibt es schon. Alle Installationen vertrauen diesem Schluessel; ein anderer nur bewusst mit: $0 init <SCHLUESSEL-ID>"
    name="$(git_repo config user.name || true)"; email="$(git_repo config user.email || true)"
    [[ -n "$name" && -n "$email" ]] || die "git config user.name und user.email sind nicht gesetzt."
    echo "==> Neuer Signaturschluessel fuer: $name (Ticket-System-web Release) <$email>"
    echo "    Bitte eine Passphrase vergeben. Name und Adresse stehen danach im oeffentlichen Schluessel."
    gpg --quick-generate-key "$name (Ticket-System-web Release) <$email>" ed25519 sign 5y || die "Der Schluessel wurde nicht erzeugt."
    key_id="$(gpg --batch --with-colons --list-secret-keys "=$name (Ticket-System-web Release) <$email>" | awk -F: '$1 == "fpr" { value=$10; exit } END { print value }')"
  fi
  gpg --batch --list-secret-keys "$key_id" >/dev/null 2>&1 || die "Kein privater Schluessel fuer $key_id in diesem Schluesselbund."
  tmp="$(mktemp)"
  gpg --batch --armor --export-options export-minimal --export "$key_id" >"$tmp"
  [[ "$(primary_count "$tmp")" == 1 ]] || { rm -f "$tmp"; die "Die Schluessel-ID muss genau einen Schluessel bezeichnen."; }
  fpr="$(primary_fingerprint "$tmp")"
  mv -f "$tmp" "$KEY_FILE"
  # Nur fuer dieses Repository. Voller Pfad zu gpg: GitHub Desktop findet es sonst nicht.
  program="$(command -v gpg)"
  if command -v cygpath >/dev/null 2>&1; then program="$(cygpath -m "$program")"; [[ ! -e "$program.exe" ]] || program="$program.exe"; fi
  git_repo config gpg.format openpgp
  git_repo config gpg.program "$program"
  git_repo config user.signingkey "$fpr"
  git_repo config commit.gpgsign true
  cat <<EOF
==> install/release-signing-key.asc geschrieben; Commits in diesem Repository werden ab jetzt signiert.
    Fingerabdruck: $fpr

Naechste Schritte:
  1. node app/scripts/create-install-manifest.mjs, dann alles committen.
  2. Fingerabdruck an einer vom Repository unabhaengigen Stelle veroeffentlichen (eigene Website).
  3. Oeffentlichen Schluessel bei GitHub hinterlegen (Settings > SSH and GPG keys) -- Commits erscheinen als "Verified".
  4. Privaten Schluessel sichern, getrennt von diesem Rechner aufbewahren: gpg --armor --export-secret-keys $fpr

Server spielen nur Versionen ein, die dieser Schluessel signiert hat. Nach einem Merge auf GitHub (z. B. Dependabot)
ist der neueste Commit von GitHub signiert, nicht von dir: danach einen eigenen Commit oder einen Release-Tag anlegen.
EOF
}

cmd_tag() {
  local version="${1:-}" signing fpr out hash
  [[ "$version" =~ ^v[0-9]{4}\.[0-9]{2}\.[0-9]+$ ]] || die "Version im Format vJJJJ.MM.N angeben, z. B. v2026.11.1."
  [[ -f "$KEY_FILE" ]] || die "install/release-signing-key.asc fehlt -- zuerst: $0 init"
  [[ -z "$(git_repo status --porcelain)" ]] || die "Arbeitsverzeichnis ist nicht sauber."
  git_repo ls-files --error-unmatch install/release-signing-key.asc >/dev/null 2>&1 || die "install/release-signing-key.asc ist nicht committet."
  [[ "$(primary_count "$KEY_FILE")" == 1 ]] || die "install/release-signing-key.asc muss genau einen Schluessel enthalten."
  fpr="$(primary_fingerprint "$KEY_FILE")"
  signing="$(git_repo config user.signingkey || true)"
  [[ -n "$signing" ]] || die "git config user.signingkey ist nicht gesetzt (Fingerabdruck $fpr)."
  [[ "$(gpg --batch --with-colons --fingerprint "$signing" 2>/dev/null | awk -F: '$1 == "fpr" { print $10; exit }')" == "$fpr" ]] \
    || die "user.signingkey ist nicht der Schluessel aus install/release-signing-key.asc ($fpr)."
  git_repo rev-parse -q --verify "refs/tags/$version" >/dev/null && die "Tag $version existiert bereits."
  hash="$(cd "$REPO_DIR" && node app/scripts/create-install-manifest.mjs --check | sed -n 's/^INSTALL_MANIFEST_SHA256=//p')" \
    || die "install-manifest.sha256 ist veraltet: node app/scripts/create-install-manifest.mjs, dann committen."
  [[ "$hash" =~ ^[0-9a-f]{64}$ ]] || die "Manifest-Hash konnte nicht ermittelt werden."

  # Ausdruecklich OpenPGP, auch wenn global z. B. SSH-Signaturen eingestellt sind: nur die prueft der Server.
  git_repo -c gpg.format=openpgp tag -s -u "$fpr" "$version" -m "Release $version"
  git_repo -c gpg.format=openpgp verify-tag --raw "$version" 2>&1 | grep -q "VALIDSIG .* $fpr\$" || die "Signatur des Tags konnte nicht mit $fpr bestaetigt werden."

  out="$REPO_DIR/release-assets/$version"
  mkdir -p "$out"
  # Genau der Inhalt aus dem Tag (Zeilenenden wie im Repository), nicht die lokale Arbeitskopie.
  git_repo show "$version:install/install.sh" >"$out/install.sh"
  gpg --batch --yes --armor --local-user "$fpr" --detach-sign --output "$out/install.sh.asc" "$out/install.sh"
  printf '%s\n' "$hash" >"$out/install-manifest.sha256.txt"
  cat <<EOF
==> Signierter Tag $version auf $(git_repo rev-parse --short HEAD) angelegt.
    Release-Assets: $out

Veroeffentlichen:
  git push origin main $version
  GitHub-Release zu $version anlegen und die drei Dateien aus $out anhaengen.

Installation dieses Releases:
  INSTALL_REF=$version INSTALL_SIGNER_FINGERPRINT=$fpr bash install.sh
EOF
}

case "${1:-}" in
  init) shift; cmd_init "$@" ;;
  tag) shift; cmd_tag "$@" ;;
  *) die "Verwendung: $0 init [SCHLUESSEL-ID] | tag <vJJJJ.MM.N>" ;;
esac
