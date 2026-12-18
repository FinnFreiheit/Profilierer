# Betrieb / Deployment

Wie die App gebaut und betrieben wird — aus Sicht der Entwicklung. Für die Stelle, die die Anwendung installiert und betreibt, gibt es das eigenständige [Betriebshandbuch](betriebshandbuch.md). Seit [ADR 0007](adr/0007-datenbank-backend.md) gibt es ein Backend (`server/`), das im Produktivbetrieb zugleich SPA, API und XRepository-Proxy same-origin ausliefert.

## Build

```
nvm use       # liest .nvmrc (24); entfällt, wenn die Shell schon ≥ 22.12 fährt
npm ci        # oder: npm install
npm run build # → dist/xjustiz-profilierer/
```

Ergebnis ist eine statische Single-Page-App (Angular `@angular/build:application`).

**Bundle:** Initial rund 960 kB (Stand 26.11.10, über dem Warn-Budget von 800 kB); SheetJS (Excel) und JSZip (Codelisten-ZIP) sind **Lazy-Chunks** und werden erst beim jeweiligen Export/Import geladen ([ADR 0006](adr/0006-lazy-xlsx-jszip.md)).

## Backend + Produktivbetrieb

Das Backend (`server/`, Node/Express + SQLite) liefert dieselbe Origin: die gebaute SPA (`dist/xjustiz-profilierer/browser`), die Profil-API unter `/api`, den XRepository-Proxy unter `/xrep-api` und den xjustiz.de-Proxy unter `/xjustiz-api` (Schema-Abruf, `RemoteSchemaService`). Damit ist der früher offene Produktions-Proxy-Punkt aus [ADR 0004](adr/0004-dev-proxy-xrepository.md) gelöst.

```
cd server && npm install       # einmalig (better-sqlite3, express, http-proxy-middleware)
cd .. && npm run start:prod     # baut die SPA und startet den Server
# oder getrennt: npm run build  &&  npm run server
```

- **Env:** `XJP_PORT` (Default 3001), `XJP_HOST` (Bind-Adresse, Default alle Interfaces — hinter Reverse-Proxy `127.0.0.1` setzen), `XJP_DB` (Default `server/data/profiles.db`, WAL-Modus), `XJP_AG_KEY` (gemeinsamer Schlüssel der BLK-AG-Rolle für Abnahmen, [ADR 0012](adr/0012-abnahme-rollenkonzept.md) — leer lassen = keine AG-Rolle, Verhalten wie zuvor; setzt HTTPS am Reverse-Proxy voraus), `TZ` (Tagesgrenzen der Nutzungszahlen), `HTTPS_PROXY`/`NO_PROXY` (ausgehender HTTP-Proxy für die beiden Durchreichen; braucht Node ≥ 22.21 bzw. ≥ 24.5).
- **Zustandsprüfung:** `GET /api/health` → `{"ok":true}` bzw. 503, wenn die Datenbank nicht antwortet.
- **Entwicklung:** `npm run dev` startet `ng serve` (Port 4200) und das Backend (3001) parallel; `proxy.conf.json` reicht `/api`, `/xrep-api` und `/xjustiz-api` an ihre Ziele weiter.
- **Absicherung:** Einzelnutzer ohne Auth — vor die App gehört ein Reverse-Proxy/internes Netz (TLS, Zugriffsschutz). Alternativ bleiben für Codelisten der CORS-Fallback in `CodelistService.xrepFetch` (mit Nutzer-Zustimmung) und der Datei-Import („Codelisten: Datei…") ohne Netzabruf.

Die frühere Python-Variante liegt als Referenz unter `legacy/xrep-proxy.py`.

## Auslieferung an den Betreiber (Red Hat Enterprise Linux)

Zielplattform des Betriebs ist RHEL 9 oder 10 bei einem Dienstleister. Ausgeliefert wird ein Paket, das auf dem Zielsystem nur entpackt wird:

```
npm run paket -- --mit-abhaengigkeiten   # → dist/paket/xjustiz-profilierer-<JJMMTT>-<commit>-komplett.tar.gz (+ .sha256)
```

`deploy/paket.sh` baut die SPA (`--base-href <pfad>` für einen Unterpfad), legt den Server ohne Tests und Daten dazu, auf Wunsch samt `server/node_modules` (plattformunabhängig: `better-sqlite3` bringt die Linux-Binärdateien für x86_64 und aarch64 im npm-Paket mit), dazu die Vorlagen aus `deploy/rhel/` (systemd-Unit mit Härtung, nginx-Server-Block, Sicherungs-Timer), das Betriebshandbuch und eine Datei `STAND` mit Commit und Bauzeit. Ein Bau aus einem Arbeitsverzeichnis mit uncommitteten Änderungen trägt `+geaendert` im Namen.

Installation, Konfiguration, SELinux/firewalld, Sicherung, Update und Störungen stehen im [Betriebshandbuch](betriebshandbuch.md) und nur dort. Ändert sich etwas Betriebsrelevantes (Umgebungsvariablen, Ports, Grenzwerte, ausgehende Ziele, Datenbankschema), das Handbuch und die Vorlagen im selben Zug nachziehen.

## Bisherige Instanz: Raspberry Pi (xjw.freiheits.de/profilierer)

Bis zur Übergabe läuft der Profilierer auf dem Raspberry Pi neben den XJustiz-Tools (XJW): eigener systemd-Service (`xjustiz-profilierer`, Node auf `127.0.0.1:3001`), eingebunden als Unterpfad `/profilierer` in den bestehenden nginx-vhost `xjw.freiheits.de` (Snippet-Include; TLS vom vorhandenen certbot-Zertifikat). Die SPA wird dafür mit `--base-href /profilierer/` gebaut; nginx strippt den Präfix, der Server läuft intern an der Wurzel. Die API-Aufrufe der Stores sind deshalb **relativ** (`api/…` statt `/api/…`).

Ablauf, Skripte und Rollback: [`deploy/README.md`](../deploy/README.md) (`deploy/deploy.sh` → rsync auf den Pi → `sudo bash pi/02-install-app.sh`). Die DB liegt auf dem Pi unter `/var/lib/xjustiz-profilierer/profiles.db`; Deploys fassen sie nie an. **Achtung:** bewusst ohne Zugriffsschutz — die Profil-API ist öffentlich les- und schreibbar.

## Datenhaltung

Profilierungen liegen in der SQLite-DB des Backends (`XJP_DB`) — **Backup = diese Datei**, im laufenden Betrieb über `sqlite3 .backup` (ein bloßes Kopieren der Hauptdatei verfehlt im WAL-Modus die jüngsten Änderungen). Der Codelisten-Cache und einige UI-Flags bleiben clientseitig im `localStorage` (`xjp.clcache`, `xjp.corsproxy`, Migrations-Marker `xjp.migrated`). Profile lassen sich weiterhin als JSON exportieren/importieren. Datenmodell und Migration: [data-model.md](data-model.md).

### Produktivstand lokal spiegeln

`npm run db:spiegeln [-- pi@host]` (bzw. `deploy/db-spiegeln.sh`) holt die Produktiv-DB vom Pi und macht sie zur lokalen Datenbank — für Fehlersuche an echten Daten. Nur lesend auf dem Pi (kurzzeitige Kopie unter `/tmp`, danach gelöscht), WAL-sicher über `sqlite3 .backup`, mit `integrity_check` vor dem Ersetzen und einer lokalen Sicherung `profiles.db.vor-prod-kopie-JJMMTT-hhmm`. Details und Optionen (`--von-datei`, `--force`, Env `XJP_PI`/`XJP_DB`): [`deploy/README.md`](../deploy/README.md).

### Nutzungszahlen (Kennzahlen-Ansicht)

Die Instanz zählt seit [ADR 0021](adr/0021-nutzungszahlen-als-aggregat.md) ihre eigene Nutzung — **anonym**: eine im Browser erzeugte Zufalls-UUID (`localStorage` `xjp.klientId`) geht als Header `x-klient` an jeden API-Request, gespeichert werden daraus nur Stunden- und Tagessummen (Tabellen `nutzung_*` in derselben DB, vom Backup also mitgesichert). Keine IP-Adressen, keine Namen, keine Inhalte; Rohwerte werden nach 30 Tagen zu Tagessummen verdichtet, die Kennungen dabei zur bloßen Anzahl.

Zu wissen für den Betrieb:

- Den Header schickt **jeder** Client mit, auch externe — sichtbar sind die Zahlen aber nur der AG-Rolle (`GET /api/kennzahlen` und die Ansicht prüfen `XJP_AG_KEY`). Ohne konfigurierten Schlüssel gibt es beides nicht.
- Tagesgrenzen sind die **lokalen** des Servers; die systemd-Unit sollte daher in der erwarteten Zeitzone laufen (die Vorlage setzt `TZ=Europe/Berlin`).
- Beim Herunterfahren über `SIGTERM`/`SIGINT` schreibt der Puffer noch weg; ein `SIGKILL` verliert bis zu fünf Sekunden Zugriffe.
- Abschalten lässt sich die Zählung im Code an einer Stelle (`createApp(db, { nutzung: false })`); ein DB-Restore dreht auch die Nutzungszahlen zurück.
