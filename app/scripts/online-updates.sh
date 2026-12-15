#!/usr/bin/env bash
# Online-Updates ein- und ausschalten. Eingespielt werden sie in der Weboberflaeche
# (Systemeinstellungen > Info & Updates > "Jetzt aktualisieren"). Die erste Wahl trifft die
# Ersteinrichtung im Browser; hier aendert root sie spaeter.
#
#   bash /opt/ticket-system/app/scripts/online-updates.sh enable --always [--key=<schluessel.asc>]
#   bash /opt/ticket-system/app/scripts/online-updates.sh enable [--commit=<40 Hex-Zeichen>] [--key=<schluessel.asc> [--fingerprint=<40 Hex-Zeichen>]]
#   bash /opt/ticket-system/app/scripts/online-updates.sh disable
#   bash /opt/ticket-system/app/scripts/online-updates.sh status
#
# Als root ausfuehren; /opt/ticket-system ist das Standard-Installationsverzeichnis. Wer als normaler
# Benutzer angemeldet ist, stellt sudo voran. Mit absolutem Pfad funktioniert der Befehl aus jedem Verzeichnis.
#
# enable --always  erlaubt Updates dauerhaft: Superadmins spielen neue Versionen ohne weiteren Befehl auf
#         dem Server ein. Geprueft wird jedes Mal (nur origin/main, nur vorwaerts, alle Pruefsummen und die
#         Signatur des Herausgebers). Ohne Signaturschluessel ist das nicht moeglich.
# enable  gibt genau EIN Update frei und beendet eine dauerhafte Erlaubnis. Richtet beim ersten Mal den
#         Update-Dienst (systemd) ein, holt den neuen Stand von GitHub,
#         prueft alle Dateien gegen install-manifest.sha256 (SHA-256) und zeigt Version, Aenderungen
#         und Pruefsumme. Nach der Bestaetigung ist genau DIESER Commit freigegeben: fuer genau ein
#         Update, hoechstens 24 Stunden. Der Updater verbraucht die Freigabe beim Start -- danach ist
#         er wieder gesperrt, auch wenn das Update scheitert.
#         Ohne Terminal (Automatisierung) den Commit mit --commit=<hash> bestaetigen.
# Signaturschluessel: Sind noch keine hinterlegt, werden die aus der installierten Version uebernommen
#         (install/release-signing-key.asc: OpenPGP und ML-DSA-87). Ab dann muss jede Version einen Release-Tag
#         mit beiden Signaturen tragen. Mit --key lassen sich andere hinterlegen, z. B. nach einem Schluesselwechsel.
# disable zieht eine Freigabe zurueck und entfernt Update-Dienst, Konfiguration und Schluessel.
#         Daten und laufende Anwendung bleiben unberuehrt.
set -euo pipefail
umask 022

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
ENV_FILE="$REPO_DIR/app/config/.env"
# Fuer Hinweise: derselbe Befehl mit absolutem Pfad, funktioniert aus jedem Verzeichnis.
SELF="bash $REPO_DIR/app/scripts/online-updates.sh"
# Nur fuer Tests: alle Systempfade unter einem eigenen Wurzelverzeichnis.
ROOT_PREFIX="${ONLINE_UPDATES_ROOT:-}"
BRIDGE_DIR="$ROOT_PREFIX/var/lib/ticket-system-update"
CONF_DIR="$ROOT_PREFIX/etc/ticket-system-updater"
KEY_DIR="$CONF_DIR/keys"
ARM_FILE="$CONF_DIR/armed"
POLICY_FILE="$CONF_DIR/policy"
CONF_FILE="$ROOT_PREFIX/etc/ticket-system-updater.conf"
BIN_FILE="$ROOT_PREFIX/usr/local/libexec/ticket-system-updater"
UNIT_DIR="$ROOT_PREFIX/etc/systemd/system"
UPDATER="$REPO_DIR/app/scripts/updater/ticket-system-updater.sh"
PQ_KEY="$KEY_DIR/release-signing-pq.pem"
BRANCH=main
APP_UID=10001
ARM_HOURS=24

die() { printf 'FEHLER: %s\n' "$1" >&2; exit 1; }
info() { printf '==> %s\n' "$1"; }

usage() {
  printf '%s\n' "$SELF enable --always   Online-Updates dauerhaft erlauben" \
    "$SELF enable    Nur das naechste Update pruefen und freigeben (einmalig, hoechstens ${ARM_HOURS} Stunden)" \
    "$SELF disable   Freigabe zurueckziehen und Online-Updates ganz entfernen" \
    "$SELF status    Zustand anzeigen" \
    "Als root ausfuehren; als normaler Benutzer sudo voranstellen."
  exit "${1:-1}"
}

require_root() {
  [[ -n "$ROOT_PREFIX" || "${EUID:-$(id -u)}" -eq 0 ]] || die "Bitte als root ausfuehren: $SELF $1 (als normaler Benutzer: sudo $SELF $1)"
}

git_repo() { git -C "$REPO_DIR" -c safe.directory="$REPO_DIR" "$@"; }

set_env_var() {
  local key="$1" value="$2" tmp
  [[ -f "$ENV_FILE" ]] || die "$ENV_FILE fehlt -- zuerst installieren (bash install/install.sh)."
  tmp="$(mktemp)"
  awk -v key="$key" -v value="$value" 'BEGIN { prefix=key "="; done=0 }
    index($0, prefix) == 1 { if (!done) print key "=" value; done=1; next } { print }
    END { if (!done) print key "=" value }' "$ENV_FILE" > "$tmp"
  cat "$tmp" > "$ENV_FILE"
  rm -f "$tmp"
}

# release_key_fingerprint, release_fingerprint_matches und release_pq_key
# shellcheck source=updater/ticket-system-updater.sh
source "$UPDATER"

stored_pgp() {
  [[ -d "$KEY_DIR" ]] || return 0
  GNUPGHOME="$KEY_DIR" gpg --batch --with-colons --fingerprint 2>/dev/null | awk -F: '$1 == "pub" { want = 1 } $1 == "fpr" && want { print toupper($10); want = 0 }' | paste -sd, - || true
}
# Beide Schluessel wie in --fingerprint; leer, solange einer fehlt.
stored_fingerprints() {
  local pgp
  [[ -s "$PQ_KEY" ]] || return 0
  pgp="$(stored_pgp)"
  [[ -z "$pgp" ]] || printf '%s:%s' "$pgp" "$(sed '/^-----/d' "$PQ_KEY" | base64 -d | sha256sum | cut -c1-64)"
}

systemd_call() {
  [[ -n "${ONLINE_UPDATES_NO_SYSTEMD:-}" ]] && return 0
  systemctl "$@"
}

# Schluessel des Herausgebers hinterlegen (Fingerabdruck per Option oder Rueckfrage).
store_key() { # datei erwarteter_fingerabdruck
  local key="$1" expected="$2" fpr answer
  command -v gpg >/dev/null 2>&1 || die "gpg fehlt (z. B. apt install gnupg)."
  [[ -f "$key" && ! -L "$key" ]] || die "Schluesseldatei $key fehlt oder ist ein Symlink."
  fpr="$(release_key_fingerprint "$key")"
  [[ -n "$fpr" ]] || die "$key muss genau einen OpenPGP- und genau einen ML-DSA-87-Schluessel enthalten."
  if [[ -n "$expected" ]]; then
    [[ "$expected" =~ ^[A-Fa-f0-9]{40}:[A-Fa-f0-9]{64}$ ]] || die "--fingerprint erwartet 40 Hex-Zeichen, Doppelpunkt, 64 Hex-Zeichen."
    release_fingerprint_matches "$fpr" "$expected" || die "Fingerabdruck passt NICHT: Schluessel $fpr, erwartet $expected. Abbruch."
  elif [[ -t 0 ]]; then
    printf '\nSignaturschluessel: %s\nFingerabdruck:      %s\n' "$key" "$fpr"
    printf 'Stimmt der Fingerabdruck mit dem vom Herausgeber veroeffentlichten ueberein? Zum Bestaetigen "ja" eingeben: '
    read -r answer
    [[ "$answer" == "ja" || "$answer" == "yes" ]] || die "Nicht bestaetigt -- nichts geaendert."
  else
    die "Ohne Terminal bitte --fingerprint=<Fingerabdruck beider Schluessel> angeben (Fingerabdruck aus unabhaengiger Quelle)."
  fi
  info "Signaturschluessel $fpr hinterlegen -- ab jetzt muss jede Version damit signiert sein"
  rm -rf "$KEY_DIR"
  install -d -m 0700 "$CONF_DIR" "$KEY_DIR"
  GNUPGHOME="$KEY_DIR" gpg --batch --quiet --import "$key" >/dev/null 2>&1 || true
  release_pq_key "$key" > "$PQ_KEY"
  [[ "${fpr%%:*}" == "$(stored_pgp)" ]] || die "Der OpenPGP-Schluessel liess sich nicht hinterlegen."
}

# Ohne hinterlegten Schluessel den der installierten Version festhalten. Er kommt aus demselben, bereits als
# root ausgefuehrten Stand -- spaetere Versionen koennen ihn nicht mehr austauschen.
# Fehlt nur der quantensichere, kommt er dazu, wenn der OpenPGP-Schluessel daneben genau der hinterlegte ist.
pin_release_key() {
  local key="$REPO_DIR/install/release-signing-key.asc" fpr pgp
  [[ -z "$(stored_fingerprints)" && -f "$key" && ! -L "$key" ]] || return 0
  fpr="$(release_key_fingerprint "$key")"; pgp="$(stored_pgp)"
  [[ -n "$fpr" && ( -z "$pgp" || "$pgp" == "${fpr%%:*}" ) ]] || return 0
  store_key "$key" "$fpr"
}

write_policy() { # always | approve
  local tmp
  install -d -m 0700 "$CONF_DIR"
  tmp="$(mktemp "$CONF_DIR/.policy.XXXXXX")"
  printf '%s\n' "$1" > "$tmp"
  chmod 0600 "$tmp"
  mv -f "$tmp" "$POLICY_FILE"
}

# Update-Dienst einrichten bzw. aktualisieren (ohne Erlaubnis oder Freigabe kann er nichts einspielen).
install_service() {
  mkdir -p "$BRIDGE_DIR/requests" "$BRIDGE_DIR/state" "$BRIDGE_DIR/work"
  if [[ -z "$ROOT_PREFIX" ]]; then
    chown root:root "$BRIDGE_DIR" "$BRIDGE_DIR/state" "$BRIDGE_DIR/work"
    chown "$APP_UID:$APP_UID" "$BRIDGE_DIR/requests"
  fi
  chmod 0755 "$BRIDGE_DIR" "$BRIDGE_DIR/state"
  chmod 0700 "$BRIDGE_DIR/work" "$BRIDGE_DIR/requests"
  install -d -m 0700 "$CONF_DIR"
  install -d -m 0755 "$(dirname "$BIN_FILE")" "$UNIT_DIR"
  install -m 0755 "$UPDATER" "$BIN_FILE"
  printf 'REPO_DIR=%q\nBRIDGE_DIR=%q\nUPDATE_BRANCH=%s\nKEY_DIR=%q\nARM_FILE=%q\nPOLICY_FILE=%q\n' \
    "$REPO_DIR" "${BRIDGE_DIR#"$ROOT_PREFIX"}" "$BRANCH" "${KEY_DIR#"$ROOT_PREFIX"}" "${ARM_FILE#"$ROOT_PREFIX"}" "${POLICY_FILE#"$ROOT_PREFIX"}" > "$CONF_FILE"
  chmod 0600 "$CONF_FILE"
  install -m 0644 "$REPO_DIR/app/scripts/updater/ticket-system-updater.service" "$UNIT_DIR/ticket-system-updater.service"
  install -m 0644 "$REPO_DIR/app/scripts/updater/ticket-system-updater.path" "$UNIT_DIR/ticket-system-updater.path"
  systemd_call daemon-reload
  systemd_call enable --now ticket-system-updater.path
  printf 'enabled=1\nsigning=%s\n' "$([[ -n "$(stored_fingerprints)" ]] && echo 1 || echo 0)" > "$BRIDGE_DIR/state/agent.env"
  chmod 0644 "$BRIDGE_DIR/state/agent.env"
  # Damit ein spaeterer Installer-Lauf den Dienst beibehaelt.
  sed -i '/^UPDATE_ALLOW_MAIN_DEPLOY=/d' "$ENV_FILE"
  set_env_var ONLINE_UPDATES true
  set_env_var UPDATE_BRIDGE_HOST_DIR "${BRIDGE_DIR#"$ROOT_PREFIX"}"
  set_env_var HOST_INSTALL_DIR "$REPO_DIR"
}

# Pruefsummen (und ggf. Signatur) und die Wahl der neuen Version mit genau der Logik des Updaters.
updater() { # verify <commit> | target
  local conf rc=0
  conf="$(mktemp)"
  printf 'REPO_DIR=%q\nBRIDGE_DIR=%q\nKEY_DIR=%q\nARM_FILE=%q\n' "$REPO_DIR" "$BRIDGE_DIR" "$KEY_DIR" "$ARM_FILE" > "$conf"
  TICKET_SYSTEM_UPDATER_CONF="$conf" bash "$UPDATER" "$@" || rc=$?
  rm -f "$conf"
  return "$rc"
}

write_arm() { # commit
  local tmp expires
  expires=$(( $(date +%s) + ARM_HOURS * 3600 ))
  install -d -m 0700 "$CONF_DIR"
  tmp="$(mktemp "$CONF_DIR/.armed.XXXXXX")"
  printf 'commit=%s\nexpires=%s\n' "$1" "$expires" > "$tmp"
  chmod 0600 "$tmp"
  mv -f "$tmp" "$ARM_FILE"
  ARM_UNTIL="$(date -d "@$expires" '+%d.%m.%Y %H:%M')"
}

enable_updates() {
  local key="" expected_fpr="" confirm="" always=false arg current target changes answer
  for arg in "$@"; do
    case "$arg" in
      --always) always=true ;;
      --commit=*) confirm="${arg#--commit=}" ;;
      --key=*) key="${arg#--key=}" ;;
      --fingerprint=*) expected_fpr="${arg#--fingerprint=}" ;;
      *) die "Unbekannte Option: $arg" ;;
    esac
  done
  [[ -z "$confirm" || "$confirm" =~ ^[0-9a-f]{40}$ ]] || die "--commit erwartet den vollstaendigen Commit-Hash (40 Hex-Zeichen, Kleinbuchstaben)."
  [[ -z "$expected_fpr" || -n "$key" ]] || die "--fingerprint nur zusammen mit --key=<schluessel.asc>."
  [[ "$always" == false || -z "$confirm" ]] || die "--always und --commit schliessen sich aus."
  require_root enable
  [[ -n "${ONLINE_UPDATES_NO_SYSTEMD:-}" ]] || command -v systemctl >/dev/null 2>&1 || die "Online-Updates brauchen systemd auf dem Host."
  command -v git >/dev/null 2>&1 || die "git fehlt."
  [[ -f "$ENV_FILE" ]] || die "$ENV_FILE fehlt -- zuerst installieren (bash install/install.sh)."
  [[ -z "$(git_repo status --porcelain)" ]] || die "Im Installationsverzeichnis gibt es lokale Aenderungen am Code (git status). Bitte zuerst bereinigen."

  if [[ -n "$key" ]]; then store_key "$key" "$expected_fpr"; else pin_release_key; fi

  if [[ "$always" == true ]]; then
    [[ -n "$(stored_fingerprints)" ]] || die "Dauerhafte Updates gibt es nur fuer signierte Versionen, und dieser Version liegt kein Signaturschluessel bei. Entweder jedes Update einzeln freigeben ($SELF enable) oder den Schluessel des Herausgebers angeben (--key=<schluessel.asc>)."
    info "Update-Dienst einrichten"
    install_service
    rm -f "$ARM_FILE"
    write_policy always
    cat <<EOF

Online-Updates sind dauerhaft EINGESCHALTET.
  - Neue Versionen: Systemeinstellungen > Info & Updates > "Jetzt aktualisieren" (Superadmin mit Passwort und 2FA).
  - Wieder eine Freigabe je Update verlangen: in der Oberflaeche oder mit $SELF enable
  - Update-Dienst ganz entfernen: $SELF disable
EOF
    return 0
  fi

  info "Neuen Stand von GitHub holen"
  git_repo fetch --quiet --tags origin "$BRANCH" || die "GitHub nicht erreichbar -- bitte Netzwerk pruefen und erneut versuchen."
  current="$(git_repo rev-parse HEAD)"
  target="$(updater target)"
  [[ "$target" =~ ^[0-9a-f]{40}$ ]] || die "origin/$BRANCH nicht gefunden."
  [[ "$(git_repo rev-parse "origin/$BRANCH")" == "$target" ]] || echo "Hinweis: Auf GitHub gibt es neuere Commits ohne gueltige Signatur des Herausgebers. Sie werden uebergangen."
  git_repo merge-base --is-ancestor "$current" "$target" || die "Der installierte Stand ist kein Vorgaenger von origin/$BRANCH -- bitte manuell pruefen."

  printf '\nInstalliert:   %s\n' "$(git_repo log -1 --date=short --pretty='%h  %ad  %s' "$current")"
  if [[ "$target" == "$current" ]]; then
    printf 'Neue Version:  keine -- der Server ist aktuell.\n\n'
    info "Pruefsummen des installierten Stands"
    updater verify "$current" || die "Pruefung fehlgeschlagen -- nichts freigegeben."
  else
    printf 'Neue Version:  %s\n' "$(git_repo log -1 --date=short --pretty='%h  %ad  %s' "$target")"
    printf 'Commit:        %s\n\nAenderungen:\n' "$target"
    changes="$(git_repo log --no-merges --max-count=30 --date=short --pretty='  %ad %h %s' "$current..$target")"
    printf '%s\n' "${changes:-  (nur Merge-Commits)}"
    printf '\n'
    info "Pruefsummen der neuen Version"
    updater verify "$target" || die "Pruefung fehlgeschlagen -- nichts freigegeben."
  fi
  printf '\n'

  if [[ -n "$confirm" ]]; then
    [[ "$confirm" == "$target" ]] || die "--commit passt NICHT zur neuen Version ($target). Nichts freigegeben."
  elif [[ -t 0 ]]; then
    if [[ "$target" == "$current" ]]; then
      printf 'Freigabe fuer "Erneut ausrollen" oder "Zuruecksetzen" erteilen? Zum Bestaetigen "ja" eingeben: '
    else
      printf 'Dieses Update freigeben? Zum Bestaetigen "ja" eingeben: '
    fi
    read -r answer
    [[ "$answer" == "ja" || "$answer" == "yes" ]] || die "Nicht bestaetigt -- nichts freigegeben."
  else
    die "Ohne Terminal bitte den angezeigten Commit bestaetigen: $SELF enable --commit=$target"
  fi

  info "Update-Dienst einrichten"
  install_service
  write_policy approve
  write_arm "$target"
  cat <<EOF

FREIGEGEBEN bis $ARM_UNTIL: Version ${target:0:7}.
  - Jetzt in der Weboberflaeche: Systemeinstellungen > Info & Updates > "Jetzt aktualisieren".
  - Die Freigabe gilt fuer genau einen Lauf. Danach ist der Updater automatisch wieder gesperrt.
  - Vor dem Update entsteht automatisch eine verschluesselte Datensicherung; bei einem Fehler wird
    die bisherige Version wiederhergestellt.
  - Freigabe zurueckziehen und Online-Updates ganz entfernen (als root): $SELF disable
EOF
}

disable_updates() {
  [[ $# -eq 0 ]] || die "disable erwartet keine Optionen."
  require_root disable
  info "Freigabe zurueckziehen und Update-Dienst entfernen"
  rm -f "$ARM_FILE" "$POLICY_FILE"
  if [[ -n "${ONLINE_UPDATES_NO_SYSTEMD:-}" ]] || command -v systemctl >/dev/null 2>&1; then
    systemd_call disable --now ticket-system-updater.path >/dev/null 2>&1 || true
  fi
  rm -f "$UNIT_DIR/ticket-system-updater.path" "$UNIT_DIR/ticket-system-updater.service"
  if [[ -n "${ONLINE_UPDATES_NO_SYSTEMD:-}" ]] || command -v systemctl >/dev/null 2>&1; then
    systemd_call daemon-reload >/dev/null 2>&1 || true
  fi
  rm -f "$BIN_FILE" "$CONF_FILE" "$BRIDGE_DIR/state/agent.env"
  rm -rf "$KEY_DIR"
  if [[ -d "$BRIDGE_DIR/requests" ]]; then find "$BRIDGE_DIR/requests" -mindepth 1 -delete 2>/dev/null || true; fi
  if [[ -f "$ENV_FILE" ]]; then sed -i '/^UPDATE_ALLOW_MAIN_DEPLOY=/d' "$ENV_FILE"; set_env_var ONLINE_UPDATES false; fi
  cat <<EOF

Online-Updates sind AUS. Updates nur noch manuell (README: "Manuelles Update").
  - Wieder dauerhaft erlauben (als root): $SELF enable --always
EOF
}

show_status() {
  local commit="" expires="" policy="" fpr
  if [[ -f "$BRIDGE_DIR/state/agent.env" ]] && grep -qx 'enabled=1' "$BRIDGE_DIR/state/agent.env"; then
    echo "Update-Dienst: eingerichtet"
  else
    echo "Online-Updates: AUS (einschalten: $SELF enable --always)"
    return 0
  fi
  if [[ -f "$ARM_FILE" && ! -L "$ARM_FILE" ]]; then
    commit="$(sed -n 's/^commit=\([0-9a-f]\{40\}\)$/\1/p' "$ARM_FILE" | head -n 1)"
    expires="$(sed -n 's/^expires=\([0-9]\{1,12\}\)$/\1/p' "$ARM_FILE" | head -n 1)"
  fi
  if [[ -f "$POLICY_FILE" && ! -L "$POLICY_FILE" ]]; then policy="$(head -n 1 "$POLICY_FILE")"; fi
  if [[ "$policy" == always && -n "$(stored_fingerprints)" ]]; then
    echo "Updates: dauerhaft erlaubt (nur signierte Versionen)"
  elif [[ "$policy" == setup ]]; then
    echo "Updates: noch nicht entschieden (Ersteinrichtung im Browser)"
  elif [[ -n "$commit" && -n "$expires" ]] && (( expires > $(date +%s) )); then
    echo "Freigabe: Version ${commit:0:7} bis $(date -d "@$expires" '+%d.%m.%Y %H:%M') (einmalig)"
  else
    echo "Freigabe: keine -- Updates sind gesperrt (freigeben: $SELF enable)"
  fi
  fpr="$(stored_fingerprints)"
  echo "Signaturpruefung: ${fpr:-nicht moeglich (kein Schluessel hinterlegt) -- jedes Update braucht eine Einzelfreigabe}"
}

case "${1:-}" in
  enable) shift; enable_updates "$@" ;;
  disable) shift; disable_updates "$@" ;;
  status) shift; show_status ;;
  -h|--help) usage 0 ;;
  *) usage 1 ;;
esac
