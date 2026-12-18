# Deployment

| Datei | Wofür |
| --- | --- |
| `paket.sh` | baut das Auslieferungspaket (`npm run paket`), siehe [Betriebshandbuch](../docs/betriebshandbuch.md), Abschnitt 4.1 |
| `rhel/` | Vorlagen für Red Hat Enterprise Linux 9/10: systemd-Unit, nginx-Server-Block, Sicherungs-Dienst und -Timer |
| `deploy.sh`, `pi/` | Ablauf der bisherigen Instanz auf dem Raspberry Pi (unten) |
| `db-spiegeln.sh` | holt eine Kopie der Produktiv-Datenbank auf den Entwicklungsrechner (unten) |

**Zielplattform des Betriebs ist RHEL** bei einem Dienstleister. Was dort zu tun ist, steht
vollständig im [Betriebshandbuch](../docs/betriebshandbuch.md); die Dateien unter `rhel/`
sind dessen Vorlagen und reisen im Paket mit. Der Rest dieser Seite beschreibt die
bisherige Instanz und bleibt als Beleg erhalten — für RHEL ist er nicht zu verwenden.

## Bisherige Instanz: Raspberry Pi, https://xjw.freiheits.de/profilierer

Der Profilierer läuft auf demselben Pi wie die XJustiz-Tools (XJW), als
eigener Node-Service (`127.0.0.1:3001`) hinter dem vorhandenen nginx-vhost
`xjw.freiheits.de` — unter dem Unterpfad `/profilierer`, **ohne Login**
(XJWs Cookie-Login gilt für `/profilierer` bewusst nicht).

## Architektur

```
Browser ── https://xjw.freiheits.de ──► nginx (Pi)
   ├── /profilierer/…  ─► 127.0.0.1:3001  Node (SPA + /api + /xrep-api, SQLite)
   └── alles andere    ─► Cookie-Login ─► 127.0.0.1:8888  XJW (Spring Boot)
```

- nginx strippt den Präfix (`proxy_pass …:3001/` mit Slash); der Node-Server
  läuft intern an der Wurzel. Die SPA ist mit `--base-href /profilierer/`
  gebaut, die API-Aufrufe sind relativ (`api/…`).
- Einbindung in die XJW-Site über einen Include-Glob im 443-Block
  (`XJW/deploy/pi/nginx-xjustiz.conf`):
  `include /etc/nginx/snippets/xjp-profilierer*.conf;` — Glob, damit die
  XJW-Config auch ohne installierten Profilierer gültig bleibt.
- TLS kommt vom bestehenden certbot-Zertifikat des vhosts; kein eigenes nötig.

## Erstinstallation / Update

```bash
# Laptop (in diesem Ordner):
./deploy.sh pi@pi.local

# Pi:
ssh pi@pi.local
cd ~/profilierer-staging
sudo bash pi/02-install-app.sh
```

Das Install-Skript ist idempotent: installiert bei Bedarf Node 24
(nodesource) und Build-Werkzeuge, legt den Systemnutzer `xjp` an, kopiert
App nach `/opt/xjustiz-profilierer/`, baut `better-sqlite3` für arm64
(`npm ci --omit=dev`), installiert systemd-Unit und nginx-Snippet.

**Einmalig** muss die Include-Zeile in der XJW-Site stehen — sie liegt in
`XJW/deploy/pi/nginx-xjustiz.conf` und wird über den XJW-eigenen Ablauf
ausgerollt (`XJW/deploy/deploy.sh` + `sudo bash pi/02-install-app.sh`).

## Betrieb

- Status/Logs: `systemctl status xjustiz-profilierer`,
  `journalctl -u xjustiz-profilierer -f`
- Daten: `/var/lib/xjustiz-profilierer/profiles.db` (WAL — **Backup im Betrieb über
  `sqlite3 .backup`**, bei gestopptem Dienst `profiles.db` samt `-wal`/`-shm`).
  Deploys fassen die DB nie an.
- Ports: 3001 nur auf `127.0.0.1` (`XJP_HOST`), XJW bleibt auf 8888.

## Produktivstand lokal spiegeln

Zum Nachstellen eines Befunds mit den echten Daten holt `db-spiegeln.sh` die
Produktiv-Datenbank auf den Laptop:

```bash
npm run db:spiegeln                 # Ziel pi@pi.local (Env XJP_PI setzt es um)
npm run db:spiegeln -- pi@raspi     # anderes Ziel
./deploy/db-spiegeln.sh --von-datei ~/prod.db   # aus einer vorhandenen Kopie
```

Eine **Einbahnstraße**: auf dem Pi wird nur gelesen — dort entsteht kurzzeitig
eine Sicherungskopie unter `/tmp`, die danach wieder gelöscht wird. Zurück
geschrieben wird nie.

Der Ablauf im Einzelnen:

1. `sqlite3 .backup` auf dem Pi (Ersatz: das `better-sqlite3` der Installation)
   schreibt eine in sich geschlossene Kopie, während der Dienst weiterläuft.
   Ein bloßes `scp` der `profiles.db` gäbe im WAL-Modus den Stand **vor** dem
   letzten Checkpoint — die jüngsten Änderungen fehlten.
2. Die Kopie wird geholt und geprüft (`integrity_check`, Zeilenzahlen als
   Quittung). Schlägt das fehl, bricht das Skript ab, **bevor** es lokal etwas
   anfasst.
3. Die lokale DB wird als `profiles.db.vor-prod-kopie-JJMMTT-hhmm` gesichert
   (mit `-wal`/`-shm`) und dann ersetzt; die alten Journaldateien werden
   entfernt, sonst legte SQLite deren Inhalt über den frischen Spiegel.

Ein lokales Backend, das genau diese Datei offen hält, lässt das Skript
abbrechen (`--force` übergeht das): ein Prozess mit offenem Handle schriebe
sonst weiter in die ersetzte Datei.

## Rollback / Deinstallation

```bash
sudo systemctl disable --now xjustiz-profilierer
sudo rm /etc/nginx/snippets/xjp-profilierer.conf   # Glob-Include toleriert das
sudo nginx -t && sudo systemctl reload nginx
# optional: sudo rm -r /opt/xjustiz-profilierer    (DB unter /var/lib bleibt)
```

XJW ist von alldem unberührt (eigener Service, eigener Port, eigene Site —
nur der Include-Glob steht zusätzlich in dessen 443-Block).
