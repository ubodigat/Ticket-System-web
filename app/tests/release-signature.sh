#!/usr/bin/env bash
# Security-Audit R-14, R-38: signierte Releases mit OpenPGP UND ML-DSA-87. Prueft app/scripts/create-release.sh (Tag +
# Assets) und die Tag-Pruefung des Installers (verify_release_tag) gegen Fremdschluessel, gegen einen an
# install/release-signing-key.asc angehaengten Schluessel und gegen Tags mit nur einer der beiden Signaturen.
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d)"
trap 'gpgconf --homedir "$WORK/gnupg" --kill all >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
export GNUPGHOME="$WORK/gnupg"
mkdir "$GNUPGHOME"; chmod 0700 "$GNUPGHOME"; echo lock-never >"$GNUPGHOME/gpg.conf" # siehe create-release.sh
# Ohne OpenSSL 3.5 rechnet die Pruefung mit Node.js in einem Container; hier ohne Docker direkt.
mkdir "$WORK/bin"
printf '#!/usr/bin/env bash\n[[ "$1" == pull ]] || exec node -e "${*: -1}"\n' >"$WORK/bin/docker"; chmod +x "$WORK/bin/docker"
export PATH="$WORK/bin:$PATH"
export TICKET_SYSTEM_RELEASE_HOME="$WORK/release-home" RELEASE_PASSPHRASE_FILE="$WORK/passphrase"
printf 'nur fuer diesen Test\n' >"$RELEASE_PASSPHRASE_FILE"
fail() { echo "FAIL: $*" >&2; exit 1; }
refute() { if "$@"; then fail "erwarteter Fehlschlag: $*"; fi; }

gpg --batch --passphrase '' --quick-gen-key 'Release Maintainer <release@example.org>' ed25519 sign never 2>/dev/null
gpg --batch --passphrase '' --quick-gen-key 'Attacker <attacker@example.org>' ed25519 sign never 2>/dev/null
fpr_of() { gpg --batch --with-colons --fingerprint "$1" | awk -F: '$1 == "fpr" && f == "" { f = $10 } END { print f }'; }
GOOD="$(fpr_of release@example.org)"
EVIL="$(fpr_of attacker@example.org)"

# Minimales Repository mit Installer, Manifest-Werkzeug und Release-Skript.
REPO="$WORK/repo"
mkdir -p "$REPO/app/scripts/updater" "$REPO/app/server/src" "$REPO/install"
cp "$ROOT/app/scripts/updater/ticket-system-updater.sh" "$REPO/app/scripts/updater/"
printf "export const APP_RELEASE = '2026.11.30.1';\n" >"$REPO/app/server/src/version.ts"
cp "$ROOT/install/install.sh" "$REPO/install/install.sh"
cp "$ROOT/app/scripts/create-install-manifest.mjs" "$REPO/app/scripts/create-install-manifest.mjs"
# create-release.sh manifest erneuert zuerst die Jahresangaben im Copyright und danach die Pruefsummen.
cp "$ROOT/app/scripts/update-copyright.mjs" "$REPO/app/scripts/update-copyright.mjs"
cp "$ROOT/app/scripts/create-release.sh" "$REPO/app/scripts/create-release.sh"
grep '^bash -c ' "$ROOT/README.md" >"$REPO/README.md"
cp "$ROOT/.gitignore" "$REPO/.gitignore"
git -C "$REPO" init -q -b main
git -C "$REPO" config user.email release@example.org
git -C "$REPO" config user.name 'Release Maintainer'
# Fremde Voreinstellung (Signaturen mit SSH-Schluesseln) darf den Release-Tag nicht beeinflussen (Security-Audit I-1).
git -C "$REPO" config gpg.format ssh

bash "$REPO/app/scripts/create-release.sh" init release@example.org >/dev/null
[[ "$(git -C "$REPO" config gpg.format)" == ssh && -z "$(git -C "$REPO" config --local commit.gpgsign)" ]] || fail "init aendert die Git-Einstellungen"
[[ "$(gpg --batch --with-colons --import-options show-only --import "$REPO/install/release-signing-key.asc" | awk -F: '$1 == "pub"' | wc -l)" == 1 ]] || fail "init exportiert genau einen OpenPGP-Schluessel"
[[ "$(grep -c 'BEGIN PUBLIC KEY' "$REPO/install/release-signing-key.asc")" == 1 ]] || fail "init exportiert den quantensicheren Schluessel nicht"
if grep -rq 'PRIVATE KEY' "$REPO/install" "$WORK/release-home"; then fail "privater Schluessel unverschluesselt abgelegt"; fi
grep -q 'BEGIN PGP MESSAGE' "$WORK/release-home/ml-dsa-87.pem.gpg" || fail "quantensicherer Schluessel ist nicht verschluesselt"
# Die Pruefsummen gehoeren zu init, ohne Node.js im Suchpfad der Shell zu verlangen.
(cd "$REPO" && node app/scripts/create-install-manifest.mjs --check >/dev/null) || fail "init erneuert die Pruefsummen nicht"
grep -q 'install/release-signing-key.asc' "$REPO/install/install-manifest.sha256" || fail "Pruefsumme der Signaturschluessel fehlt"
git -C "$REPO" add -A && git -C "$REPO" commit -qm 'Release vorbereiten'
git -C "$REPO" config user.signingkey "$EVIL" # auch ein fremder Standardschluessel aendert nichts

expect_error() { local message="$1"; shift; local out; if out="$("$@" 2>&1)"; then fail "erwarteter Fehlschlag: $*"; fi; grep -q "$message" <<<"$out" || fail "erwartet '$message', erhalten: $out"; }
expect_error 'Format vJJJJ.MM.N' bash "$REPO/app/scripts/create-release.sh" tag 2026.11.1
expect_error 'gibt es schon' bash "$REPO/app/scripts/create-release.sh" init
bash "$REPO/app/scripts/create-release.sh" tag v2026.11.1 >"$WORK/tag.log"
git -C "$REPO" config gpg.format openpgp
gpg --batch --verify "$REPO/release-assets/v2026.11.1/install.sh.asc" "$REPO/release-assets/v2026.11.1/install.sh" 2>/dev/null || fail "install.sh.asc ungueltig"
cmp -s "$REPO/release-assets/v2026.11.1/install.sh" "$REPO/install/install.sh" || fail "Asset entspricht nicht install.sh aus dem Tag"
[[ "$(cat "$REPO/release-assets/v2026.11.1/install-manifest.sha256.txt")" =~ ^[0-9a-f]{64}$ ]] || fail "Manifest-Hash fehlt"
[[ -z "$(git -C "$REPO" status --porcelain)" ]] || fail "release-assets/ muss ignoriert werden"
grep -q "echo \"$(sha256sum <"$REPO/release-assets/v2026.11.1/install.sh" | cut -c1-64)  " "$WORK/tag.log" || fail "Installationsbefehl nennt den Hash von install.sh nicht"
# Ohne Angabe gilt die Version der App.
bash "$REPO/app/scripts/create-release.sh" tag >/dev/null
git -C "$REPO" rev-parse -q --verify refs/tags/v2026.11.30.1 >/dev/null || fail "Version der App nicht verwendet"
# Ein anderer quantensicherer Schluessel als der veroeffentlichte: der Tag bleibt nicht stehen.
mv "$WORK/release-home" "$WORK/release-home.good"; cp -r "$WORK/release-home.good" "$WORK/release-home"
node -e 'process.stdout.write(require("node:crypto").generateKeyPairSync("ml-dsa-87").privateKey.export({ format: "pem", type: "pkcs8" }))' >"$WORK/evil.pem"
gpg --batch --yes --pinentry-mode loopback --passphrase-file "$RELEASE_PASSPHRASE_FILE" --symmetric --armor --output "$WORK/release-home/ml-dsa-87.pem.gpg" "$WORK/evil.pem"
expect_error 'wieder entfernt' bash "$REPO/app/scripts/create-release.sh" tag v2026.11.3
refute git -C "$REPO" rev-parse -q --verify refs/tags/v2026.11.3
rm -rf "$WORK/release-home"; mv "$WORK/release-home.good" "$WORK/release-home"
expect_error 'existiert bereits' bash "$REPO/app/scripts/create-release.sh" tag v2026.11.1
echo dirty >>"$REPO/README.md"; expect_error 'nicht sauber' bash "$REPO/app/scripts/create-release.sh" tag v2026.11.2; git -C "$REPO" checkout -q README.md
mkdir "$WORK/empty"; chmod 0700 "$WORK/empty"
expect_error 'Der private Schluessel zu' env GNUPGHOME="$WORK/empty" bash "$REPO/app/scripts/create-release.sh" tag v2026.11.2
git -C "$REPO" config user.signingkey "$GOOD"
git -C "$REPO" config commit.gpgsign false

# Der uebliche Weg: eigener Schluesselbund im Release-Ordner, Passphrasen ueber das Eingabefenster (hier ersetzt). Nach einem
# Abbruch bei der zweiten Passphrase geht es mit dem ersten Schluessel weiter; ~/.gnupg bleibt unberuehrt.
FRESH="$WORK/fresh"; NEW="$WORK/new"
mkdir -p "$FRESH/home" "$FRESH/keys/gnupg"; chmod 0700 "$FRESH/keys/gnupg"
cat >"$WORK/bin/fake-pinentry" <<'EOF'
#!/usr/bin/env bash
echo "OK"
while read -r command _; do
  case "$command" in
    GETPIN) echo "D Nur-fuer-diesen-Test-2026" ;;
    BYE) echo "OK"; exit 0 ;;
  esac
  echo "OK"
done
EOF
chmod +x "$WORK/bin/fake-pinentry"
printf 'pinentry-program %s\n' "$WORK/bin/fake-pinentry" >"$FRESH/keys/gnupg/gpg-agent.conf"
git clone -q "$REPO" "$NEW" 2>/dev/null
git -C "$NEW" config user.email new@example.org; git -C "$NEW" config user.name 'New Maintainer'
git -C "$NEW" rm -q install/release-signing-key.asc
fresh() { env -u GNUPGHOME HOME="$FRESH/home" TICKET_SYSTEM_RELEASE_HOME="$FRESH/keys" RELEASE_PASSPHRASE_FILE="$1" bash "$NEW/app/scripts/create-release.sh" "${@:2}"; }
expect_error 'noch einmal starten' fresh /nonexistent init
fresh '' init >"$WORK/init.log" 2>&1 || { cat "$WORK/init.log" >&2; fail "init im eigenen Schluesselbund"; }
grep -q 'Vorhandener Signaturschluessel' "$WORK/init.log" || fail "init nach Abbruch verwendet den ersten Schluessel nicht weiter"
[[ ! -e "$FRESH/home/.gnupg" && ! -e "$FRESH/keys/gnupg/common.conf" ]] || fail "init verwendet den allgemeinen Schluesselbund oder keyboxd"
git -C "$NEW" add -A && git -C "$NEW" commit -qm 'Schluessel hinterlegt'
fresh '' tag v2026.12.1 >"$WORK/tag.log" 2>&1 || { cat "$WORK/tag.log" >&2; fail "tag im eigenen Schluesselbund"; }

# Funktionen des Installers laden (ohne ihn auszufuehren).
# Die Pruefung steht zweimal im Repository, weil beide Programme einzeln laufen: sie muss gleich bleiben.
shared() { sed -n '/^# >>> Signatur einer Version/,/^# <<< Signatur einer Version/p' "$1"; }
[[ -n "$(shared "$ROOT/install/install.sh")" ]] || fail "gemeinsame Signaturpruefung nicht gefunden"
diff <(shared "$ROOT/install/install.sh") <(shared "$ROOT/app/scripts/updater/ticket-system-updater.sh") || fail "Signaturpruefung in Installer und Updater unterscheidet sich"
eval "$(shared "$ROOT/install/install.sh")"
release_docker() { docker "$@"; }
RELEASE_VERIFY_IMAGE=test
eval "$(awk '/^verify_release_tag\(\) \{/,/^\}/' "$ROOT/install/install.sh")"
declare -F verify_release_tag >/dev/null && declare -F pq_verify_release >/dev/null || fail "Installer-Funktionen nicht gefunden"
check() { INSTALL_REF="$1" INSTALL_SIGNER_FINGERPRINT="$2" verify_release_tag "$REPO" 2>/dev/null; }

PGP="$GOOD"; GOOD="$(release_key_fingerprint "$REPO/install/release-signing-key.asc")"; PQ="${GOOD#*:}"
[[ "$GOOD" =~ ^$PGP:[0-9a-f]{64}$ ]] || fail "Fingerabdruck beider Schluessel: $GOOD"
check v2026.11.1 "$GOOD" || fail "gueltiger Release-Tag abgelehnt"
(REPO="$NEW"; check v2026.12.1 "$(release_key_fingerprint "$NEW/install/release-signing-key.asc")") || fail "Server lehnt den Tag aus dem eigenen Schluesselbund ab"
check v2026.11.1 "${GOOD,,}" || fail "Fingerabdruck in Kleinbuchstaben abgelehnt"
# Auch ohne OpenSSL 3.5 (Container-Weg) gilt dieselbe Pruefung.
printf '#!/bin/sh\nexit 1\n' >"$WORK/bin/openssl"; chmod +x "$WORK/bin/openssl"
check v2026.11.1 "$GOOD" || fail "Pruefung mit Node.js lehnt den gueltigen Tag ab"
rm "$WORK/bin/openssl"
refute check v2026.11.1 "$EVIL:$PQ"
refute check v2026.11.1 "$PGP"
refute check v2026.11.1 "$PGP:${PQ//[0-9]/0}"
refute check main "$GOOD"

# Angriff 0: Der klassische Schluessel ist gebrochen. Ein damit gueltig signierter Tag ohne, mit fremder oder mit einer von
# einem anderen Tag uebernommenen quantensicheren Signatur reicht nicht.
refuse_tag() { refute check "$1" "$GOOD"; printf '#!/bin/sh\nexit 1\n' >"$WORK/bin/openssl"; chmod +x "$WORK/bin/openssl"; refute check "$1" "$GOOD"; rm "$WORK/bin/openssl"; }
git -C "$REPO" tag -s -u "$PGP" -m 'nur OpenPGP' v2026.11.61
refuse_tag v2026.11.61
git -C "$REPO" cat-file tag v2026.11.1 | sed '1,/^$/d; /^-----BEGIN PGP SIGNATURE/,$d' | git -C "$REPO" tag -s -u "$PGP" -F - v2026.11.62
git -C "$REPO" cat-file tag v2026.11.62 | grep 'ML-DSA-87 SIGNATURE' >/dev/null || fail "Testtag ohne uebernommene Signatur"
refuse_tag v2026.11.62
evil_signature="$(node -e 'const c = require("node:crypto"); process.stdout.write(c.sign(null, Buffer.from(process.argv[1]), c.createPrivateKey(require("node:fs").readFileSync(0))).toString("base64"))' "$(release_statement "$REPO" v2026.11.63 "$(git -C "$REPO" rev-parse HEAD)")" <"$WORK/evil.pem")"
printf 'x\n\n-----BEGIN TICKET-SYSTEM ML-DSA-87 SIGNATURE-----\n%s\n-----END TICKET-SYSTEM ML-DSA-87 SIGNATURE-----\n' "$evil_signature" | git -C "$REPO" tag -s -u "$PGP" -F - v2026.11.63
refuse_tag v2026.11.63
# Umgekehrt: quantensichere Signatur gueltig, OpenPGP fehlt.
git -C "$REPO" cat-file tag v2026.11.1 | sed '1,/^$/d; /^-----BEGIN PGP SIGNATURE/,$d' >"$WORK/message"
git -C "$REPO" tag -d v2026.11.1 >/dev/null
git -C "$REPO" tag -a -F "$WORK/message" v2026.11.1
refuse_tag v2026.11.1
git -C "$REPO" tag -d v2026.11.1 >/dev/null; git -C "$REPO" tag -s -u "$PGP" -F "$WORK/message" v2026.11.1
check v2026.11.1 "$GOOD" || fail "wiederhergestellter Tag abgelehnt"
refute check v2026.11.1 "kein-fingerabdruck"

# Angriff 1: Fremdschluessel an die Schluesseldatei anhaengen und den Tag damit signieren.
git -C "$REPO" checkout -q main
gpg --batch --armor --export "$EVIL" >>"$REPO/install/release-signing-key.asc"
git -C "$REPO" commit -qam 'Schluessel ergaenzt'
git -C "$REPO" tag -s -u "$EVIL" -m 'evil' v2026.11.66
git -C "$REPO" checkout -q v2026.11.66
refute check v2026.11.66 "$GOOD"

# Angriff 2: richtige Schluesseldatei, aber Tag vom Fremdschluessel.
git -C "$REPO" checkout -q main
git -C "$REPO" checkout -q HEAD~1 -- install/release-signing-key.asc
git -C "$REPO" commit -qam 'Schluessel wiederhergestellt'
git -C "$REPO" tag -s -u "$EVIL" -m 'evil' v2026.11.67
git -C "$REPO" checkout -q v2026.11.67
refute check v2026.11.67 "$GOOD"

# Angriff 3: Schluesseldatei ausgetauscht.
git -C "$REPO" checkout -q main
gpg --batch --armor --export "$EVIL" >"$REPO/install/release-signing-key.asc"
git -C "$REPO" commit -qam 'Schluessel ausgetauscht'
git -C "$REPO" tag -s -u "$EVIL" -m 'evil' v2026.11.68
git -C "$REPO" checkout -q v2026.11.68
refute check v2026.11.68 "$GOOD"

# Gueltiger Tag, aber ausgecheckt ist ein anderer Stand.
git -C "$REPO" checkout -q main
refute check v2026.11.1 "$GOOD"

echo "release signature regressions passed"
