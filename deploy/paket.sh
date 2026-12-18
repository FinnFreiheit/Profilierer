#!/usr/bin/env bash
#
# paket.sh — Baut die Oberflaeche und schnuert ein Auslieferungspaket fuer den
# Betrieb auf einem fremden Server (Betriebshandbuch, Abschnitt 4).
#
# Das Paket enthaelt, was auf dem Zielsystem gebraucht wird, in der dort
# erwarteten Verzeichnisstruktur:
#
#   xjustiz-profilierer/
#   ├── dist/xjustiz-profilierer/browser/   gebaute Oberflaeche
#   ├── server/                             Server ohne node_modules, data/, Tests
#   ├── deploy/rhel/                        systemd-Units, nginx-Vorlage
#   ├── docs/betriebshandbuch.md
#   ├── 3rdpartylicenses.txt                Lizenzen der Abhaengigkeiten der Oberflaeche
#   └── STAND                               Commit, Zeitpunkt, base-href
#
# `server/node_modules` ist nur mit --mit-abhaengigkeiten enthalten. Ohne die
# Option installiert das Zielsystem sie selbst (`npm ci --omit=dev
# --ignore-scripts`, braucht Zugang zu registry.npmjs.org); mit ihr braucht es
# nur Node. Das geht, weil alle Abhaengigkeiten des Servers reines JavaScript
# sind und better-sqlite3 seine Binaermodule fuer Linux (x86_64, aarch64) im
# npm-Paket mitbringt — die Bau-Plattform spielt keine Rolle.
#
# Aufruf (aus dem Repository):
#   ./deploy/paket.sh                             # Betrieb an der Wurzel der Adresse
#   ./deploy/paket.sh --base-href /profilierer/   # Betrieb unter einem Unterpfad
#   ./deploy/paket.sh --mit-abhaengigkeiten       # fuer Server ohne npm-Zugang
#   npm run paket -- --mit-abhaengigkeiten
#
# Ergebnis: dist/paket/xjustiz-profilierer-<JJMMTT>-<commit>[-komplett].tar.gz
#
# Voraussetzung: Node >= 22.12 und `npm ci` im Repository-Wurzelverzeichnis.

set -euo pipefail

BASE_HREF='/'
MIT_ABH=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --base-href)
      BASE_HREF="${2:-}"
      [[ "${BASE_HREF}" == /*/ || "${BASE_HREF}" == / ]] || {
        echo "--base-href muss mit / beginnen und enden, z. B. /profilierer/" >&2
        exit 1
      }
      shift 2
      ;;
    --mit-abhaengigkeiten) MIT_ABH=1; shift ;;
    -h|--help) sed -n '3,32p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unbekannte Option: $1" >&2; exit 1 ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${REPO_DIR}"

# --- Stand bestimmen ------------------------------------------------------
COMMIT="$(git rev-parse --short=10 HEAD)"
ZWEIG="$(git rev-parse --abbrev-ref HEAD)"
UNSAUBER=''
if [[ -n "$(git status --porcelain)" ]]; then
  UNSAUBER='+geaendert'
  echo "WARNUNG: Das Arbeitsverzeichnis enthaelt Aenderungen, die in keinem Commit stehen." >&2
  echo "         Das Paket wird als ${COMMIT}${UNSAUBER} gekennzeichnet." >&2
fi
DATUM="$(date +%y%m%d)"
NAME="xjustiz-profilierer-${DATUM}-${COMMIT}${UNSAUBER}"
[[ "${MIT_ABH}" -eq 1 ]] && NAME="${NAME}-komplett"

# --- Bauen ----------------------------------------------------------------
echo "==> Node: $(node -v)"
echo "==> Oberflaeche bauen (base-href ${BASE_HREF})"
npx ng build --base-href "${BASE_HREF}"

# --- Zusammenstellen ------------------------------------------------------
AUSGABE="${REPO_DIR}/dist/paket"
STUFE="$(mktemp -d)"
trap 'rm -rf "${STUFE}"' EXIT
WURZEL="${STUFE}/xjustiz-profilierer"

echo "==> Paket zusammenstellen"
mkdir -p "${WURZEL}/dist/xjustiz-profilierer" "${WURZEL}/server" "${WURZEL}/deploy" "${WURZEL}/docs"
rsync -a --exclude='.DS_Store' \
  "${REPO_DIR}/dist/xjustiz-profilierer/browser" "${WURZEL}/dist/xjustiz-profilierer/"
rsync -a --exclude='.DS_Store' --exclude='node_modules/' --exclude='data/' \
  --exclude='*.log' --exclude='*.test.js' \
  "${REPO_DIR}/server/" "${WURZEL}/server/"
rsync -a --exclude='.DS_Store' "${REPO_DIR}/deploy/rhel" "${WURZEL}/deploy/"
cp "${REPO_DIR}/docs/betriebshandbuch.md" "${WURZEL}/docs/"
cp "${REPO_DIR}/dist/xjustiz-profilierer/3rdpartylicenses.txt" "${WURZEL}/"

ABH='nicht enthalten — auf dem Zielsystem: npm ci --omit=dev --ignore-scripts'
if [[ "${MIT_ABH}" -eq 1 ]]; then
  echo "==> Abhaengigkeiten des Servers einspielen"
  # --ignore-scripts: die Binaermodule liegen im Paket, zu bauen ist nichts.
  (cd "${WURZEL}/server" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund >/dev/null)
  for ziel in linux-x64 linux-arm64; do
    [[ -f "${WURZEL}/server/node_modules/better-sqlite3/prebuilds/${ziel}.node" ]] || {
      echo "better-sqlite3 bringt kein Binaermodul fuer ${ziel} mit — Paket waere dort nicht lauffaehig." >&2
      exit 1
    }
  done
  ABH='enthalten (server/node_modules)'
fi

cat > "${WURZEL}/STAND" <<EOF
Commit:    ${COMMIT}${UNSAUBER}
Zweig:     ${ZWEIG}
Gebaut:    $(date '+%Y-%m-%d %H:%M %Z')
base-href: ${BASE_HREF}
Node:      $(node -v) (Bau-Rechner)
Abhaengigkeiten des Servers: ${ABH}
EOF

# --- Packen ---------------------------------------------------------------
# Das Archiv soll auf dem Zielsystem ohne Rueckstaende des Bau-Rechners
# ankommen: Besitzer root statt der hiesigen Benutzernummer, und unter macOS
# weder ._-Begleitdateien (COPYFILE_DISABLE) noch erweiterte Attribute, ueber
# die GNU tar beim Entpacken je Datei eine Warnung ausgibt.
mkdir -p "${AUSGABE}"
ARCHIV="${AUSGABE}/${NAME}.tar.gz"
if tar --version 2>/dev/null | grep -q bsdtar; then
  TAR_OPTS=(--no-xattrs --no-mac-metadata --uid 0 --gid 0 --uname root --gname root)
else
  TAR_OPTS=(--no-xattrs --owner=0 --group=0)
fi
chmod -R u=rwX,go=rX "${STUFE}"
COPYFILE_DISABLE=1 tar "${TAR_OPTS[@]}" -C "${STUFE}" -czf "${ARCHIV}" xjustiz-profilierer
if command -v sha256sum >/dev/null 2>&1; then
  (cd "${AUSGABE}" && sha256sum "${NAME}.tar.gz" > "${NAME}.tar.gz.sha256")
else
  (cd "${AUSGABE}" && shasum -a 256 "${NAME}.tar.gz" > "${NAME}.tar.gz.sha256")
fi

echo
echo "Fertig: ${ARCHIV}"
echo "        $(du -h "${ARCHIV}" | cut -f1), Pruefsumme in ${NAME}.tar.gz.sha256"
echo "Installation: docs/betriebshandbuch.md, Abschnitt 4."
