# Betriebshandbuch

Stand 26.12.18. Für den Dienstleister, der den XJustiz Profilierer auf einem Server mit **Red Hat Enterprise Linux** installiert und betreibt. Vorkenntnisse zum Projekt sind nicht nötig; vorausgesetzt werden RHEL-Administration (dnf, systemd, SELinux, firewalld) und ein Reverse-Proxy.

**Was „erprobt" heißt.** Die Anwendung läuft seit Monaten auf der bisherigen Instanz (Raspberry Pi, Debian arm64, systemd, nginx). Für dieses Handbuch wurde der hier beschriebene Ablauf am 26.12.18 in Containern aus den Red-Hat-Abbildern durchgespielt:

| Umgebung                                                         | Geprüft                                                                                                                                |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| UBI 9 (RHEL 9.9), aarch64, systemd 252, Node 24.22 aus AppStream | Installation aus dem Paket, systemd-Unit mit Härtung, nginx 1.20 und httpd 2.4.62 mit TLS, Sicherung, Wiederherstellung, Update, Proxy |
| UBI 9 (RHEL 9.9), x86_64 (emuliert)                              | Installation aus dem Paket, Start, Schnittstelle                                                                                       |
| UBI 10 (RHEL 10.3), aarch64, Node 22.24 und 24.24                | Installation aus dem Paket, Start, nginx 1.26 mit TLS, Sicherung                                                                       |
| UBI 10 (RHEL 10.3), x86_64 (emuliert), Node 24.24                | Paket „komplett" ohne npm, Start, Schnittstelle                                                                                        |

**Nicht erprobt**, weil ein Container dafür keinen eigenen Kernel mitbringt: SELinux im Modus _enforcing_, firewalld und der FIPS-Modus. Die Angaben dazu folgen dem Standardverhalten von RHEL und sind bei der Inbetriebnahme zu bestätigen. Alles Weitere, das nur als Vorlage gedacht ist, ist als **Muster** gekennzeichnet.

## 1. Das Wichtigste vorab

- **Ein Prozess, eine Datei.** Die Anwendung ist ein einzelner Node.js-Prozess, der die Weboberfläche, die Programmierschnittstelle und zwei Durchreichen zu externen Diensten ausliefert. Alle Daten liegen in einer SQLite-Datei.
- **Kein Zugriffsschutz in der Anwendung.** Wer die Adresse erreicht, kann sämtliche Inhalte lesen, ändern und löschen. Der Schutz muss davor liegen (Netz, Reverse-Proxy). Einzelheiten in [Abschnitt 7](#7-zugriffsschutz-und-sicherheit).
- **Genau eine Instanz.** Kein Lastverbund, keine zweite Instanz auf derselben Datenbank.
- **Sicherung = die Datenbankdatei.** Eine Vorlage für die tägliche Sicherung liegt bei, siehe [Abschnitt 9](#9-sicherung-und-wiederherstellung).
- **Ausgehend braucht der Server zwei Ziele:** `www.xrepository.de` und `xjustiz.justiz.de`, jeweils Port 443 — direkt oder über einen HTTP-Proxy.
- **Ausgeliefert wird ein Paket** (`tar.gz`), das der Bau-Rechner erzeugt. Auf dem Server wird nichts übersetzt; mit der Paket-Variante „komplett" braucht er nicht einmal Zugang zu einem npm-Verzeichnis.

## 2. Aufbau

```
Browser ── HTTPS ──► Reverse-Proxy (TLS, Zugriffsschutz, Kompression)
                         │
                         ▼
                  Node-Prozess (127.0.0.1:3001, Benutzer xjp)
                    ├── /            Weboberfläche (statische Dateien)
                    ├── /api         Programmierschnittstelle ──► SQLite-Datei
                    ├── /xrep-api    Durchreiche ──► https://www.xrepository.de/api
                    └── /xjustiz-api Durchreiche ──► https://xjustiz.justiz.de
```

| Teil             | Ort im Repository                 | Technik                                                |
| ---------------- | --------------------------------- | ------------------------------------------------------ |
| Weboberfläche    | `src/`, gebaut nach `dist/`       | Angular 20, reine Browser-Anwendung                    |
| Server           | `server/`                         | Node.js, Express 4, `better-sqlite3`                   |
| Datenbank        | Pfad aus `XJP_DB`                 | SQLite im WAL-Modus                                    |
| XJustiz-Schemata | `public/schemas/` (Teil des Baus) | XSD-Dateien der Versionen 3.6.2 und 4.0.0              |
| Einstieg Server  | `server/index.js`                 | liest die Umgebungsvariablen, startet den Dienst       |
| Vorlagen Betrieb | `deploy/rhel/`                    | systemd-Units (Dienst, Sicherung), nginx-Konfiguration |
| Paket-Skript     | `deploy/paket.sh`                 | baut und schnürt das Auslieferungspaket                |

Die Durchreichen gibt es, weil beide Dienste Browser-Abrufe von fremden Seiten nicht zulassen (keine CORS-Freigabe). Die Oberfläche ruft deshalb den eigenen Server, der Server ruft den Dienst.

Auf dem Zielsystem entsteht:

| Pfad                                              | Inhalt                                        | Besitzer    |
| ------------------------------------------------- | --------------------------------------------- | ----------- |
| `/opt/xjustiz-profilierer/`                       | Anwendung aus dem Paket, nur lesend gebraucht | `root:root` |
| `/var/lib/xjustiz-profilierer/`                   | Datenbank                                     | `xjp:xjp`   |
| `/var/backups/xjustiz-profilierer/`               | Sicherungen (bei Nutzung der Vorlage)         | `root:root` |
| `/etc/sysconfig/xjustiz-profilierer`              | Schlüssel, ausgehender Proxy (optional)       | `root`, 600 |
| `/etc/systemd/system/xjustiz-profilierer.service` | Dienst                                        | `root`      |
| `/etc/nginx/conf.d/xjustiz-profilierer.conf`      | Reverse-Proxy (bei nginx)                     | `root`      |

## 3. Voraussetzungen

### Zielsystem

- **RHEL 9 oder RHEL 10**, x86_64 oder aarch64. Binärkompatible Ableger (AlmaLinux, Rocky Linux) sollten sich gleich verhalten, erprobt sind sie nicht. **RHEL 8 eignet sich nicht:** das mitgelieferte Binärmodul der Datenbank verlangt glibc 2.34, RHEL 8 hat 2.28.
- **Node.js 24** (empfohlen, damit wird entwickelt und geprüft) oder **Node.js 22** ab 22.21. Beide kommen aus den Paketquellen von Red Hat, siehe [4.2](#42-installieren-auf-rhel); eine Fremdquelle (NodeSource, nvm) ist nicht nötig und unter SELinux nicht ratsam.
- **Kein Compiler.** Das native Modul `better-sqlite3` bringt seine Binärdateien für Linux im npm-Paket mit. Nachgeladen oder übersetzt wird nichts.
- **Arbeitsspeicher:** der Prozess belegt im Leerlauf rund 100 MB. Der Bau eines Testsendungs-Pakets mit 100 MB Anlagen braucht kurzzeitig rund 160 MB zusätzlich.
- **Plattenplatz:** Anwendung rund 75 MB einschließlich `server/node_modules`; Datenbank siehe [Abschnitt 8](#8-daten).
- **Lokales Dateisystem für die Datenbank.** SQLite im WAL-Modus gehört nicht auf eine Netzfreigabe (NFS, SMB).

### Bau-Rechner

Gebaut wird nicht auf dem Zielsystem. Nötig sind Node.js ≥ 22.12, npm, git und Zugriff auf `registry.npmjs.org`; das Betriebssystem ist gleichgültig (erprobt: macOS und Ubuntu in der CI). Für die Tests zusätzlich ein einmaliger Download von Chrome for Testing (`npx puppeteer browsers install chrome`).

### Netz

| Richtung               | Ziel                     | Wofür                      | Ohne dieses Ziel                                        |
| ---------------------- | ------------------------ | -------------------------- | ------------------------------------------------------- |
| Server → Internet      | `www.xrepository.de:443` | Codelisten nachschlagen    | Codelisten nur per Datei-Import in der Oberfläche       |
| Server → Internet      | `xjustiz.justiz.de:443`  | neue Schemaversionen holen | es bleiben die mitgelieferten Versionen 3.6.2 und 4.0.0 |
| Browser → Server       | die eigene Adresse       | alles                      | —                                                       |
| Bau-Rechner → Internet | `registry.npmjs.org`     | Abhängigkeiten             | kein Bau möglich                                        |

**Ausgehender HTTP-Proxy:** erreicht der Server das Internet nur über einen Proxy, wird er über `HTTPS_PROXY` eingetragen ([Abschnitt 5](#5-konfiguration)). Erprobt mit einem CONNECT-Proxy, auch mit Zugangsdaten in der Adresse.

Scheitert die Durchreiche zum XRepository, versucht die Oberfläche den Abruf direkt vom Browser aus und bietet danach — nur nach ausdrücklicher Zustimmung der Person am Bildschirm — öffentliche Weiterleitungsdienste an (`codetabs.com`, `corsproxy.io`, `allorigins.win`). Übertragen werden dabei nur Adressen öffentlicher Codelisten und Schemapakete. In einem abgeschotteten Netz laufen diese Versuche ins Leere.

## 4. Bauen und installieren

### 4.1 Paket bauen

Auf dem Bau-Rechner:

```bash
git clone https://github.com/FinnFreiheit/Profilierer.git
cd Profilierer
npm ci
npm ci --prefix server
./deploy/paket.sh --mit-abhaengigkeiten
```

Ergebnis: `dist/paket/xjustiz-profilierer-<JJMMTT>-<commit>-komplett.tar.gz` und daneben die Prüfsumme (`.sha256`). Das Paket enthält die gebaute Oberfläche, den Server samt `node_modules`, die Vorlagen aus `deploy/rhel/`, dieses Handbuch und die Datei `STAND` mit Commit und Bauzeitpunkt. Dasselbe Paket läuft auf x86_64 und aarch64.

| Aufruf                                        | Wann                                                                                                   |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `./deploy/paket.sh --mit-abhaengigkeiten`     | Regelfall. Der Server braucht nur Node, kein npm-Verzeichnis.                                          |
| `./deploy/paket.sh`                           | Ohne `server/node_modules` (rund 2,5 MB). Der Server installiert sie selbst, siehe Schritt 4 in 4.2.   |
| `./deploy/paket.sh --base-href /profilierer/` | Betrieb unter einem Unterpfad statt an der Wurzel einer Adresse; mit den anderen Optionen kombinierbar |

Maßgeblich ist der Zweig `main`; er ändert sich nur über Pull Requests mit bestandener Prüfkette. Versionsnummern oder Tags gibt es nicht — ein Stand wird über seinen Commit benannt, und genau den trägt das Paket im Namen. Enthält das Arbeitsverzeichnis beim Bau Änderungen, die in keinem Commit stehen, warnt das Skript und kennzeichnet das Paket mit `+geaendert`; ein solches Paket gehört nicht in den Betrieb.

Wer vor dem Ausrollen selbst prüfen will: `npm run check` fährt Lint, Formatprüfung, Tests der Oberfläche, Tests des Servers und den Bau. Dieselbe Kette läuft bei jedem Push in GitHub Actions (`.github/workflows/ci.yml`).

**Unterpfad:** die Oberfläche muss mit dem Pfad gebaut sein, unter dem sie später erreichbar ist, sonst findet sie ihre Dateien nicht. Die Aufrufe der Oberfläche an den Server sind relativ; am Server selbst ist für den Unterpfad nichts einzustellen. Der Reverse-Proxy muss den Pfad entfernen, siehe [Abschnitt 6](#6-reverse-proxy).

### 4.2 Installieren auf RHEL

Alle Befehle als `root`. Erprobt in dieser Reihenfolge.

**1. Node.js**

RHEL 9 (Modul-Strom; `nodejs:24` gibt es ab RHEL 9.7, ersatzweise `nodejs:22`):

```bash
dnf module install -y nodejs:24
```

RHEL 10 (keine Module mehr; Node 24 als eigenes Paket, das Programm heißt dort `node-24`):

```bash
dnf install -y nodejs24
```

Auf RHEL 10 ist danach in der Unit `ExecStart=/usr/bin/node-24 …` einzutragen (Schritt 5). Wer stattdessen das Standardpaket `nodejs` (Node 22, Programm `/usr/bin/node`) nimmt, lässt die Unit unverändert.

**2. Dienstbenutzer und Verzeichnisse**

```bash
useradd --system --home-dir /var/lib/xjustiz-profilierer --shell /usr/sbin/nologin xjp
```

```bash
install -d -o xjp -g xjp -m 0750 /var/lib/xjustiz-profilierer
```

**3. Paket entpacken**

```bash
sha256sum -c xjustiz-profilierer-<JJMMTT>-<commit>-komplett.tar.gz.sha256
```

```bash
tar -C /opt -xzf xjustiz-profilierer-<JJMMTT>-<commit>-komplett.tar.gz
```

Es entsteht `/opt/xjustiz-profilierer/` mit `dist/`, `server/`, `deploy/`, `docs/` und `STAND`. Die Dateien gehören `root` und sind für alle lesbar; der Dienst schreibt dort nichts.

**4. Nur beim Paket ohne Abhängigkeiten:** `server/node_modules` einspielen. Das braucht npm (RHEL 9: im Modul enthalten; RHEL 10: Paket `nodejs24-npm`, Programm `npm-24`) und Zugang zu `registry.npmjs.org` oder einem internen Spiegel.

```bash
cd /opt/xjustiz-profilierer/server && npm ci --omit=dev --ignore-scripts --no-audit --no-fund
```

`--ignore-scripts` ist nötig: ohne die Option stößt npm einen Übersetzungslauf an, der ohne `make` scheitert — obwohl nichts zu übersetzen ist.

**5. Dienst einrichten**

```bash
install -o root -g root -m 0644 /opt/xjustiz-profilierer/deploy/rhel/xjustiz-profilierer.service /etc/systemd/system/
```

```bash
restorecon -R /opt/xjustiz-profilierer /var/lib/xjustiz-profilierer /etc/systemd/system/xjustiz-profilierer.service
```

```bash
systemctl daemon-reload && systemctl enable --now xjustiz-profilierer
```

Die Unit setzt Port 3001, Bindeadresse `127.0.0.1`, den Datenbankpfad und die Zeitzone `Europe/Berlin`. Sie enthält die Härtung (unprivilegierter Benutzer, Dateisystem nur lesend bis auf das Datenverzeichnis, eigenes `/tmp`, keine Geräte) und ist ohne Änderung übernehmbar, solange die Pfade aus [Abschnitt 2](#2-aufbau) gelten.

**6. Prüfen**

```bash
curl -s http://127.0.0.1:3001/api/health
```

Erwartet `{"ok":true}`. Die vollständige Kurzprüfung steht in [Abschnitt 11](#11-überwachung-und-protokolle). Danach den Reverse-Proxy einrichten ([Abschnitt 6](#6-reverse-proxy)).

Fehlt die Oberfläche am erwarteten Ort, startet der Server trotzdem und meldet `SPA-Build nicht gefunden unter …` — dann antworten nur `/api` und die Durchreichen.

### 4.3 SELinux und firewalld

Nicht erprobt (siehe oben); zu erwarten ist:

- **Der Node-Prozess** läuft als `unconfined_service_t`, weil `/usr/bin/node` aus dem Red-Hat-Paket kommt. Eine eigene Richtlinie ist nicht nötig. Liegt Node dagegen in einem Benutzerverzeichnis (nvm), verweigert SELinux den Start.
- **Der Reverse-Proxy** darf den Node-Prozess erst nach Freigabe erreichen — ohne sie antwortet nginx oder httpd mit 502 bzw. 503, und in `/var/log/audit/audit.log` steht eine `avc: denied … name_connect`-Zeile:

```bash
setsebool -P httpd_can_network_connect 1
```

- **Dateien, die aus einem Benutzerverzeichnis verschoben wurden**, tragen dessen Kennzeichnung weiter. `restorecon` aus Schritt 5 stellt die richtige her; nach jedem Update und jeder Wiederherstellung wiederholen.
- **firewalld:** von außen sind nur die Ports des Reverse-Proxys zu öffnen. Port 3001 bleibt geschlossen; der Prozess lauscht ohnehin nur auf `127.0.0.1`.

```bash
firewall-cmd --permanent --add-service=https --add-service=http && firewall-cmd --reload
```

- **FIPS-Modus:** die Anwendung nutzt aus der Kryptografie von Node nur SHA-1 und SHA-256 als Prüfsummen, Zufallszahlen und die Erzeugung eines RSA-Schlüssels für Test-Signaturen. Einwände sind nicht zu erwarten.

### 4.4 Die bisherige Instanz

Unter `deploy/pi/` und in `deploy/deploy.sh` liegt der Ablauf der bisherigen Instanz auf dem Raspberry Pi (Debian, Unterpfad `/profilierer` in einem bestehenden nginx). Er bleibt als Beleg erhalten und ist für RHEL nicht zu verwenden; `deploy/README.md` beschreibt ihn. `deploy/db-spiegeln.sh` holt eine Kopie der Datenbank auf einen Entwicklungsrechner und arbeitet auf jedem Zielsystem mit SSH-Zugang.

Einen **Container** (Containerfile, Compose) bringt das Projekt nicht mit. Wer einen baut, kann auf `registry.access.redhat.com/ubi9/nodejs-24` oder `ubi9/ubi` aufsetzen und das Paket „komplett" hineinlegen: Verzeichnisstruktur wie oben, die Datenbank auf einem dauerhaften Datenträger, die Variablen aus Abschnitt 5.

## 5. Konfiguration

Ausschließlich über Umgebungsvariablen; eine Konfigurationsdatei der Anwendung gibt es nicht.

| Variable      | Vorgabe                    | Bedeutung                                                                                                                 |
| ------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `XJP_PORT`    | `3001`                     | Port des Dienstes. Ein unlesbarer Wert beendet den Start mit einer Meldung.                                               |
| `XJP_HOST`    | leer = alle Schnittstellen | Bindeadresse. Hinter einem Reverse-Proxy `127.0.0.1`, sonst ist der Dienst direkt erreichbar.                             |
| `XJP_DB`      | `server/data/profiles.db`  | Pfad der SQLite-Datei. Das Verzeichnis wird angelegt, die Datei beim ersten Start erzeugt.                                |
| `XJP_AG_KEY`  | leer                       | gemeinsamer Schlüssel der Abnahme-Rolle, siehe [Abschnitt 12](#12-abnahme-rolle-und-ihr-schlüssel). Geheim.               |
| `TZ`          | Systemzeitzone             | bestimmt die Tagesgrenzen der Nutzungszahlen; erwartet wird `Europe/Berlin`.                                              |
| `HTTPS_PROXY` | leer                       | ausgehender HTTP-Proxy für beide Durchreichen, etwa `http://proxy.example.org:3128`. Braucht Node ≥ 22.21 bzw. ≥ 24.5.    |
| `NO_PROXY`    | leer                       | Ziele, die am Proxy vorbeigehen sollen (kommagetrennt). Im Regelfall leer — beide Ziele der Anwendung liegen im Internet. |

Die Unit setzt Port, Bindeadresse, Datenbankpfad und Zeitzone fest. Schlüssel und Proxy gehören nicht in die Unit und nicht ins Repository, sondern in eine eigene Datei, die die Unit optional einliest:

```bash
install -o root -g root -m 0600 /dev/null /etc/sysconfig/xjustiz-profilierer
```

Inhalt der Datei — systemd-Format: ohne `export`, ohne Anführungszeichen, **ohne Kommentar hinter einem Wert**:

```
XJP_AG_KEY=<langer Zufallswert>
HTTPS_PROXY=http://proxy.example.org:3128
```

Nach jeder Änderung `systemctl restart xjustiz-profilierer`. Ist ein Proxy eingetragen, steht beim Start im Journal `Durchreichen laufen ueber den ausgehenden Proxy <Rechner:Port>` — Zugangsdaten aus der Adresse werden dabei nicht mitgeschrieben.

Die Datei `.env.local` im Repository-Wurzelverzeichnis gilt nur für den Start auf einem Entwicklungsrechner (`npm run server`) und hat für den Betrieb keine Bedeutung.

## 6. Reverse-Proxy

Der Node-Prozess spricht nur HTTP. TLS, Zugriffsschutz und Kompression gehören in den Reverse-Proxy. Vorher die SELinux-Freigabe aus [4.3](#43-selinux-und-firewalld) setzen.

### nginx (erprobt mit 1.20 auf RHEL 9 und 1.26 auf RHEL 10)

```bash
dnf install -y nginx
```

```bash
install -o root -g root -m 0644 /opt/xjustiz-profilierer/deploy/rhel/nginx-xjustiz-profilierer.conf /etc/nginx/conf.d/xjustiz-profilierer.conf
```

In der Datei `server_name` und die beiden Zertifikatspfade anpassen (Vorgabe: `/etc/pki/tls/certs/…crt` und `/etc/pki/tls/private/…key`), dann:

```bash
nginx -t && systemctl enable --now nginx
```

Die Vorlage leitet Port 80 auf 443 um, lässt Anfragen bis 30 MB durch, komprimiert, setzt HSTS, `X-Content-Type-Options` und `Referrer-Policy` und wartet bis zu 120 Sekunden auf Antworten der Durchreichen. Die TLS-Einstellungen folgen der systemweiten Krypto-Richtlinie (`update-crypto-policies`). Das Verzeichnis `/etc/nginx/conf.d/` liest die `nginx.conf` des RHEL-Pakets von sich aus ein; `sites-enabled` gibt es dort nicht.

**Unter einem Unterpfad** (auf der bisherigen Instanz erprobt): den `location /`-Block ersetzen; der Schrägstrich am Ende von `proxy_pass` entfernt den Pfad, beim Node-Prozess kommt `/profilierer/api/…` als `/api/…` an. Die Vorlage enthält den Abschnitt auskommentiert.

```nginx
location = /profilierer { return 301 /profilierer/; }
location /profilierer/ {
    proxy_pass http://127.0.0.1:3001/;
    # übrige Zeilen wie in der Vorlage
}
```

### Apache httpd (Muster, erprobt mit 2.4.62 auf RHEL 9)

```bash
dnf install -y httpd mod_ssl
```

`/etc/httpd/conf.d/xjustiz-profilierer.conf`:

```apache
<VirtualHost *:443>
    ServerName profilierer.example.org
    SSLEngine on
    SSLCertificateFile    /etc/pki/tls/certs/profilierer.example.org.crt
    SSLCertificateKeyFile /etc/pki/tls/private/profilierer.example.org.key

    LimitRequestBody 31457280
    ProxyPreserveHost On
    ProxyTimeout 120
    RequestHeader set X-Forwarded-Proto "https"
    ProxyPass        / http://127.0.0.1:3001/
    ProxyPassReverse / http://127.0.0.1:3001/

    AddOutputFilterByType DEFLATE text/html text/css application/javascript text/javascript application/json application/xml text/xml application/wasm image/svg+xml
    Header always set Strict-Transport-Security "max-age=31536000"
    Header always set X-Content-Type-Options "nosniff"
</VirtualHost>
```

Der mitgelieferte Standard-VirtualHost in `/etc/httpd/conf.d/ssl.conf` ist zu entfernen oder anzupassen, sonst beantwortet er die Anfragen.

### Zu beachten, gleich welcher Proxy

- **Größe der Anfragen:** die Schnittstelle nimmt JSON bis 25 MB an, eine einzelne Anlage bis 20 MB. Der Proxy muss mindestens das durchlassen (30 MB).
- **Zeitgrenzen:** die Durchreichen brechen nach 60 Sekunden ohne Antwort des Ziels mit 504 ab; der Proxy sollte länger warten (120 Sekunden).
- **Kompression:** der Node-Prozess komprimiert nicht. Die Oberfläche lädt beim ersten Aufruf rund 1 MB JavaScript.
- **Zwischenspeicherung:** der Node-Prozess liefert alle Dateien mit `Cache-Control: public, max-age=0` und ETag. Die JavaScript- und CSS-Dateien tragen einen Inhalts-Hash im Namen und dürfen am Proxy lange zwischengespeichert werden; `index.html` nicht.
- **Sicherheits-Header:** für die Antworten unter `/api` setzt die Anwendung `X-Content-Type-Options: nosniff` und `Content-Security-Policy: sandbox; default-src 'none'` selbst — diese beiden am Proxy nicht entfernen oder überschreiben. Für die Oberfläche setzt sie keine; HSTS und Ähnliches kommen vom Proxy. Eine Content-Security-Policy für die Oberfläche ist nicht erprobt. Zu erwarten ist, dass sie WebAssembly zulassen muss (die XML-Prüfung im Browser läuft darüber), eingebettete Styles und `blob:`-Adressen für die Vorschau von Anlagen.
- **Unbekannte Pfade** beantwortet der Server mit `index.html` und Status 200. Für eine Überwachung taugt deshalb nur `/api/health`.

## 7. Zugriffsschutz und Sicherheit

Die Anwendung kennt **keine Anmeldung und keine Benutzer**. Wer die Adresse erreicht, kann ohne weitere Hürde:

- alle Profilierungen, Testnachrichten, Anlagen, Projekte und Hinweise lesen,
- sie ändern und löschen,
- Dateien hochladen (je Testnachricht bis 100 MB eigene Anlagen),
- gespeicherte Schemaversionen ersetzen oder löschen,
- über die Durchreichen beliebige Pfade bei `www.xrepository.de` und `xjustiz.justiz.de` abrufen (der Zielrechner steht fest).

Geschützt sind nur zwei Dinge, und nur wenn `XJP_AG_KEY` gesetzt ist: Änderungen an **abgenommenen** Profilierungen und Testnachrichten sowie die Ansicht **Kennzahlen**. Auch an abgenommenen Objekten bleibt ohne Schlüssel möglich, was die fachliche Aussage nicht berührt: einsortieren (Projekt, Schlagworte), Hinweise anlegen, eine Variante ableiten.

Die bisherige Instanz ist bewusst ohne Schutz öffentlich erreichbar. Ob das so bleiben soll, ist vor der Inbetriebnahme zu entscheiden. Möglich sind ein internes Netz oder VPN, oder eine Anmeldung am Reverse-Proxy (Basic Auth, SSO-Vorschaltung). Eine Anmeldung am Proxy ist mit dieser Anwendung nicht erprobt.

Weitere Punkte:

- **HTTPS ist Pflicht, sobald der Schlüssel gesetzt ist.** Die Oberfläche legt den eingegebenen Schlüssel im Browser ab (`localStorage`, Eintrag `xjp.agKey`) und schickt ihn bei jeder Anfrage im Kopffeld `x-ag-key` mit.
- **Hochgeladene Inhalte werden nicht ausgeführt.** Testnachrichten und Anlagen kommen von beliebigen Personen. Die Schnittstelle liefert sie deshalb mit den oben genannten Kopffeldern bzw. als Download aus, und die Vorschau der Oberfläche öffnet nur PDF und Rasterbilder als eigenes Dokument. Ein Virenscan findet nicht statt.
- **Kein Schutz gegen Durchprobieren.** `POST /api/login` prüft den Schlüssel ohne Verzögerung oder Sperre. Deshalb einen langen Zufallswert wählen (`openssl rand -base64 32`) und am Proxy eine Ratenbegrenzung setzen.
- **Ratenbegrenzung** gibt es in der Anwendung an keiner Stelle, auch nicht für Uploads und Durchreichen.
- **Bindeadresse:** `XJP_HOST=127.0.0.1` (Vorgabe der Unit), damit der Prozess nicht am Proxy vorbei erreichbar ist.
- **Abhängigkeiten** werden nicht automatisch aktualisiert. Stand prüfen mit `npm audit --omit=dev` im Wurzelverzeichnis und in `server/`. Am 26.12.18: Server ohne Meldung; in der Oberfläche bleiben Meldungen zu `exceljs` und dessen Unterbau (`unzipper`, `glob`, `uuid`, `brace-expansion`), für die es keine verträgliche Korrektur gibt. Der betroffene Code läuft nur im Browser und nur beim Excel-Export.

## 8. Daten

### Datenbank

Eine SQLite-Datei am Pfad `XJP_DB`, im WAL-Modus. Im Betrieb liegen daneben zeitweise `profiles.db-wal` und `profiles.db-shm`; nach einem sauberen Beenden bleibt nur die Hauptdatei.

| Tabellen                                                          | Inhalt                                                                |
| ----------------------------------------------------------------- | --------------------------------------------------------------------- |
| `profiles`, `profile_versions`                                    | Profilierungen und ihre eingefrorenen Fassungen                       |
| `hinweise`                                                        | Rückmeldungen an einzelnen Elementen einer Profilierung               |
| `testmessages`, `testmessage_anlagen`, `testmessage_einbindungen` | Testnachrichten (XML), hochgeladene Anlagen (als BLOB), Verknüpfungen |
| `projekte`                                                        | Projekte als Klammer über Profilierungen                              |
| `schemas`, `schema_files`                                         | von xjustiz.de geholte Schemaversionen                                |
| `nutzung_*` (vier Tabellen, zwei Sichten)                         | anonyme Nutzungszahlen, siehe [Abschnitt 13](#13-datenschutz)         |

**Wachstum.** Eine Kopie der bisherigen Instanz vom 26.08.22 war 2,5 MB groß. Treiber sind: Anlagen (bis 20 MB je Datei, 100 MB eigene Anlagen je Testnachricht; „Variante anlegen" kopiert sie, und die Abnahme friert das ganze Paket samt der Anlagen eingebundener Nachrichten zusätzlich ein), gespeicherte Schemaversionen (rund 3 MB je Version) und von Hand angelegte Fassungen (ohne Obergrenze; automatische sind auf zehn je Profilierung begrenzt). Aufgeräumt oder verkleinert wird nichts von selbst.

**Schemaänderungen** führt der Server beim Start selbst aus: fehlende Tabellen und Spalten werden ergänzt, eine einmalige Datenumstellung ist über `PRAGMA user_version` gesteuert. Einen Rückweg gibt es nicht. Ein älterer Programmstand auf einer bereits umgestellten Datenbank ist nicht erprobt — vor jedem Update sichern.

**Mehrere Personen gleichzeitig.** Es gibt kein Sperrkonzept: speichern zwei Personen dieselbe Profilierung, gilt der zuletzt gespeicherte Stand. Hinweise liegen deshalb in einer eigenen Tabelle und gehen dabei nicht verloren.

### Daten im Browser

Einiges liegt nur im Browser der jeweiligen Person (`localStorage`, alle Einträge beginnen mit `xjp.`):

| Eintrag                                    | Inhalt                                                                 |
| ------------------------------------------ | ---------------------------------------------------------------------- |
| `xjp.ui.*`                                 | Anzeige-Einstellungen                                                  |
| `xjp.autor`, `xjp.hinweisAutor`            | zuletzt verwendeter Name                                               |
| `xjp.agKey`                                | eingegebener Schlüssel der Abnahme-Rolle                               |
| `xjp.klientId`                             | Zufallskennung für die Nutzungszahlen                                  |
| `xjp.clcache`, `xjp.corsproxy`             | Zwischenspeicher der Codelisten, Zustimmung zu Weiterleitungsdiensten  |
| `xjp.notfall.*`, `xjp.notfall-nachricht.*` | Notfallkopien von Arbeitsständen, die der Server nicht annehmen konnte |

Diese Einträge hängen an der **Adresse** (Protokoll, Rechnername, Port). Zieht die Anwendung auf eine andere Adresse um, beginnen alle mit leeren Einstellungen; noch nicht übertragene Notfallkopien bleiben unter der alten Adresse zurück.

**Notfallkopien und Ausfälle.** Erreicht die Oberfläche den Server nicht, hält sie den Arbeitsstand im Browser fest und trägt ihn nach, sobald der Server wieder antwortet — auch dann, wenn die Person inzwischen die Ansicht gewechselt oder den Browser neu gestartet hat, und spätestens, bevor sie dieselbe Profilierung oder Testnachricht wieder öffnet. Eine Notfallkopie überschreibt dabei nie blind: hat sich der Eintrag auf dem Server seither geändert, ist er gelöscht oder inzwischen abgenommen, legt die Oberfläche die Kopie als eigenen Eintrag mit dem Namenszusatz „(Notfallkopie TT.MM. hh:mm)“ ab und meldet das. Die Kopien liegen nur in dem Browser, in dem gearbeitet wurde; wer dessen Daten löscht oder an einem anderen Gerät weiterarbeitet, hat sie nicht. Wartungsfenster deshalb weiterhin ankündigen.

## 9. Sicherung und Wiederherstellung

**Sichern im laufenden Betrieb** (erprobt): `sqlite3 .backup` schreibt eine in sich geschlossene Kopie, während der Dienst weiterläuft. Das Kommandozeilenwerkzeug kommt aus dem Paket `sqlite`; die Anwendung selbst braucht es nicht.

```bash
dnf install -y sqlite
```

```bash
install -d -o root -g root -m 0700 /var/backups/xjustiz-profilierer
```

```bash
sqlite3 /var/lib/xjustiz-profilierer/profiles.db ".backup /var/backups/xjustiz-profilierer/profiles-$(date +%y%m%d-%H%M).db"
```

Ein bloßes Kopieren der Hauptdatei im Betrieb reicht **nicht**: im WAL-Modus stehen die jüngsten Änderungen noch in `profiles.db-wal`. Wer ohne `sqlite3` sichert, stoppt den Dienst und kopiert dann `profiles.db` samt vorhandener `-wal`- und `-shm`-Datei.

**Tägliche Sicherung** (Vorlage, erprobt): ein systemd-Timer, der um 02:15 Uhr sichert und Kopien nach 14 Tagen löscht. Die Auslagerung auf ein zweites System ist getrennt einzurichten — eine Sicherung auf demselben Datenträger schützt nicht vor dessen Ausfall.

```bash
install -o root -g root -m 0644 /opt/xjustiz-profilierer/deploy/rhel/xjustiz-profilierer-sicherung.service /opt/xjustiz-profilierer/deploy/rhel/xjustiz-profilierer-sicherung.timer /etc/systemd/system/
```

```bash
systemctl daemon-reload && systemctl enable --now xjustiz-profilierer-sicherung.timer
```

Einmal von Hand auslösen und das Ergebnis ansehen:

```bash
systemctl start xjustiz-profilierer-sicherung.service && ls -l /var/backups/xjustiz-profilierer/
```

**Sicherung prüfen:**

```bash
sqlite3 /var/backups/xjustiz-profilierer/profiles-261218-0215.db "PRAGMA integrity_check; SELECT count(*) FROM profiles;"
```

**Wiederherstellen:**

```bash
systemctl stop xjustiz-profilierer
```

```bash
rm -f /var/lib/xjustiz-profilierer/profiles.db-wal /var/lib/xjustiz-profilierer/profiles.db-shm
```

```bash
install -o xjp -g xjp -m 0640 /var/backups/xjustiz-profilierer/profiles-261218-0215.db /var/lib/xjustiz-profilierer/profiles.db
```

```bash
restorecon -R /var/lib/xjustiz-profilierer && systemctl start xjustiz-profilierer
```

Das Entfernen der alten `-wal`- und `-shm`-Datei ist nötig: SQLite würde deren Inhalt sonst über die eingespielte Datei legen. `install` setzt den Besitzer; ein mit `cp` als `root` zurückgespielte Datei kann der Dienst nicht beschreiben und startet nicht (`SQLITE_READONLY`). Eine Wiederherstellung dreht auch die Nutzungszahlen auf den Stand der Sicherung zurück.

**Umzug von der bisherigen Instanz:** dort wie oben sichern, die Datei auf das neue System legen und wie bei einer Wiederherstellung einspielen. Der neue Server stellt das Schema beim ersten Start selbst nach.

## 10. Update und Rollback

1. Auf dem Bau-Rechner den gewünschten Stand holen und das Paket bauen (4.1).
2. Auf dem Server die Datenbank sichern (9).
3. Dienst stoppen, die Anwendung ersetzen, Dienst starten:

```bash
systemctl stop xjustiz-profilierer
```

```bash
mv /opt/xjustiz-profilierer /opt/xjustiz-profilierer.alt && tar -C /opt -xzf xjustiz-profilierer-<JJMMTT>-<commit>-komplett.tar.gz
```

```bash
restorecon -R /opt/xjustiz-profilierer && systemctl start xjustiz-profilierer
```

4. Kurzprüfung (11); der ausgerollte Stand steht in `/opt/xjustiz-profilierer/STAND`. Danach `/opt/xjustiz-profilierer.alt` löschen.

Beim Paket ohne Abhängigkeiten kommt vor dem Start Schritt 4 aus 4.2 hinzu. Hat sich `deploy/rhel/xjustiz-profilierer.service` geändert, die Unit neu einspielen (Schritt 5 aus 4.2). Der Dienst steht für wenige Sekunden. Die Datenbank und `/etc/sysconfig/xjustiz-profilierer` bleiben unberührt.

**Rollback:** Dienst stoppen, `/opt/xjustiz-profilierer.alt` zurückbenennen (oder das vorherige Paket entpacken), Dienst starten. Hat der neue Stand das Datenbankschema erweitert und macht der alte Stand damit Schwierigkeiten, die Sicherung aus Schritt 2 einspielen — Änderungen seit dem Update gehen dann verloren.

Angemeldete Sitzungen gibt es nicht; ein Neustart wirft niemanden heraus. Offene Browserfenster arbeiten nach dem Update mit der alten Oberfläche weiter, bis sie neu geladen werden; Teile, die die alte Oberfläche erst später nachlädt, findet sie dann unter Umständen nicht mehr. Neu laden behebt das.

**Betriebssystem-Updates:** Aktualisierungen von Node innerhalb derselben Hauptversion (`dnf update`) brauchen nur einen Neustart des Dienstes. Ein Wechsel der Hauptversion (22 → 24 → 26) ist vorher mit dem Projekt abzustimmen: das Binärmodul der Datenbank ist an die Schnittstelle Node-API gebunden und läuft in der Regel weiter, geprüft wird aber nur mit Node 24.

## 11. Überwachung und Protokolle

### Kurzprüfung nach Start oder Update

Alle fünf Aufrufe wurden am 26.12.18 auf RHEL 9 so nachgeprüft.

```bash
curl -s http://127.0.0.1:3001/api/health
```

Erwartet `{"ok":true}`: Server läuft, Datenbank antwortet.

```bash
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3001/api/schemas
```

Erwartet `200`: die Tabellen sind lesbar.

```bash
curl -s -X POST -H 'content-type: application/json' -d '{"key":""}' http://127.0.0.1:3001/api/login
```

Erwartet `{"konfiguriert":true,"ok":false}`. Steht dort `"konfiguriert":false`, ist `XJP_AG_KEY` beim Prozess nicht angekommen.

```bash
curl -s -o /dev/null -w '%{http_code}\n' "http://127.0.0.1:3001/xrep-api/codeliste/urn%3Axoev-de%3Axjustiz%3Acodeliste%3Agds.rollenbezeichnung/gueltigeVersion"
```

Erwartet `200`: der Weg zum XRepository steht. `504` heißt: Ziel oder Proxy nicht erreichbar.

```bash
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3001/xjustiz-api/XJustiz-Versionen/index.php
```

Erwartet `200`: der Weg zu xjustiz.de steht.

Zuletzt die Adresse im Browser öffnen: die Übersicht „Profile" erscheint, und „+ Neues Profil" bietet im ersten Schritt eine XJustiz-Version zur Auswahl an.

### Laufende Überwachung

`GET /api/health` antwortet mit `200` und `{"ok":true}`, solange der Prozess läuft und die Datenbank antwortet, sonst mit `503`. Der Aufruf ist billig und zählt nicht in den Nutzungszahlen. Die Startseite eignet sich nicht, weil der Server jeden unbekannten Pfad mit 200 beantwortet. Die Erreichbarkeit der beiden externen Dienste prüft der Endpunkt bewusst nicht — deren Ausfall legt die Anwendung nicht lahm; wer sie überwachen will, nimmt die beiden Durchreiche-Aufrufe der Kurzprüfung.

Unter systemd startet der Dienst nach einem Absturz von selbst neu (`Restart=always`, nach 10 Sekunden).

### Protokolle

Der Prozess schreibt nur auf die Standardausgabe; unter systemd landet das im Journal.

```bash
journalctl -u xjustiz-profilierer -f
```

| Zeile                                                          | Bedeutung                                                                                 |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `[xjp] Server auf http://127.0.0.1:3001  (DB: …)`              | Start; nennt Bindeadresse (`*` = alle Schnittstellen), Port und verwendete Datenbank      |
| `[xjp] Durchreichen laufen ueber den ausgehenden Proxy …`      | `HTTPS_PROXY` ist gesetzt und wird benutzt                                                |
| `[xjp] HTTPS_PROXY ist gesetzt, aber Node … kann ihn nicht …`  | Node zu alt für den Proxy (nötig 22.21 bzw. 24.5); die Durchreichen gehen direkt          |
| `[xjp] XJP_PORT="…" ist kein Port`                             | unlesbarer Wert in der Konfiguration; der Start bricht ab                                 |
| `[xjp] 403 PUT /api/profiles/…`                                | jede Antwort mit Status ab 400, eine Zeile                                                |
| `[xjp] FEHLER <Methode> <Pfad>:` mit Stacktrace                | Fehler in der Verarbeitung — bei 500 unerwartet, bei 400/413 eine abgewiesene Anfrage     |
| `[xjp] Zustandspruefung: Datenbank antwortet nicht`            | `/api/health` hat 503 geliefert                                                           |
| `[xjp] Nutzungszaehlung: Schreiben/Verdichtung fehlgeschlagen` | die Nutzungszahlen konnten nicht geschrieben werden; fachliche Daten sind nicht betroffen |
| `[xjp] Paket zur Abnahme nicht gebaut:`                        | eine Testnachricht wurde ohne eingefrorenes Paket abgenommen                              |
| `[xjp] SPA-Build nicht gefunden unter …`                       | die Oberfläche liegt nicht am erwarteten Ort                                              |
| `DeprecationWarning: The util._extend API …`                   | einmalig beim ersten Durchreichen; kommt aus einer Abhängigkeit, unschädlich              |

Erfolgreiche Zugriffe werden nicht protokolliert. Wer ein Zugriffsprotokoll braucht, führt es am Reverse-Proxy. Bei einer Anfrage mit unlesbarem JSON hängt am `FEHLER`-Eintrag ein Auszug des gesendeten Inhalts — das Journal kann also Bruchstücke fachlicher Daten enthalten und ist entsprechend zu schützen.

### Beenden

Auf `SIGTERM` und `SIGINT` schreibt der Prozess die gepufferten Nutzungszahlen weg, schließt die Datenbank und endet sofort; offene Verbindungen werden getrennt. Ein `SIGKILL` verliert höchstens fünf Sekunden Nutzungszählung; fachliche Daten sind nicht betroffen, sie werden bei jeder Anfrage sofort geschrieben.

## 12. Abnahme-Rolle und ihr Schlüssel

Fachlich gibt es zwei Rollen: die abnehmende Arbeitsgruppe und alle anderen. Die Arbeitsgruppe weist sich über einen gemeinsamen Schlüssel aus, den sie in der Oberfläche eingibt („AG-Anmeldung…" in der Kopfzeile). Hintergrund: [ADR 0012](adr/0012-abnahme-rollenkonzept.md).

- **Ohne Schlüssel** gibt es die Rolle nicht: keine Abnahmen, keine Kennzahlen.
- **Schlüssel setzen oder wechseln:** Datei `/etc/sysconfig/xjustiz-profilierer` ändern, Dienst neu starten. Wer angemeldet war, muss den neuen Schlüssel einmal eingeben.
- **Schlüssel entfernen, obwohl es abgenommene Objekte gibt:** diese Objekte lassen sich dann von niemandem mehr ändern, bis wieder ein Schlüssel gesetzt ist.
- **Weitergabe:** der Schlüssel ist der einzige Schutz der Abnahmen. Er gehört nicht ins Repository, nicht in ein Ticket und nicht in eine unverschlüsselte Mail. Ob die neue Instanz den bisherigen Schlüssel übernimmt oder einen neuen bekommt, ist bei der Übergabe zu klären.

## 13. Datenschutz

Was die Anwendung speichert:

- **Namen als Freitext:** der Autor an Profilierungen, Testnachrichten, Anlagen und Hinweisen. Konten, Mailadressen oder Kennwörter gibt es nicht.
- **Nutzungszahlen:** je Browser eine Zufallskennung, die im Kopffeld `x-klient` mitgeschickt wird. Gespeichert werden Stunden- und Tagessummen je Schnittstellen-Pfad; die Kennungen selbst bleiben höchstens 30 Tage und werden dann zur bloßen Anzahl verdichtet. Keine IP-Adressen, keine Inhalte. Einsehbar nur mit dem Schlüssel der Abnahme-Rolle. Hintergrund: [ADR 0021](adr/0021-nutzungszahlen-als-aggregat.md).
- **IP-Adressen** verarbeitet nur der Reverse-Proxy, soweit er protokolliert.

Die Anwendung enthält weder Impressum noch Datenschutzerklärung.

Zu regeln ist der **Inhalt der Testnachrichten und Anlagen**. Das Werkzeug ist für erfundene Testdaten gedacht, prüft das aber nicht: XJustiz-Nachrichten aus echten Verfahren enthalten personenbezogene Daten und ließen sich genauso hochladen. Solange die Instanz ohne Zugriffsschutz erreichbar ist, wären sie für jeden lesbar. Das ist organisatorisch auszuschließen oder über den Zugriffsschutz aus Abschnitt 7 abzufangen.

## 14. Schemata aktualisieren

Die Versionen 3.6.2 und 4.0.0 sind Teil des Baus. Neue Versionen und Nachlieferungen kommen auf zwei Wegen hinzu:

- **In der Oberfläche:** „Grundlage… → Von xjustiz.de aktualisieren". Die geholten Dateien liegen danach in der Datenbank (rund 3 MB je Version) und stehen allen zur Verfügung. Dafür muss der Server `xjustiz.justiz.de` erreichen. Einen Schlüssel braucht es nicht.
- **Im Repository:** `npm run schemas:fetch` holt die veröffentlichten Pakete nach `public/schemas/` und baut das Verzeichnis `index.json` neu. Wirksam nach Commit, Bau und Ausrollen.

Das ist eine fachliche Aufgabe und liegt in der Regel nicht beim Betrieb. Wissen muss der Betrieb nur, dass die Datenbank dadurch wächst.

## 15. Störungen

| Erscheinung                                                             | Wahrscheinliche Ursache                                                      | Abhilfe                                                                                   |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Proxy antwortet 502/503, der Dienst selbst antwortet auf `curl`         | SELinux lässt den Proxy nicht zum Node-Prozess                               | `setsebool -P httpd_can_network_connect 1`; `audit.log` auf `avc: denied` prüfen          |
| Dienst startet nicht, `status=203/EXEC`                                 | `/usr/bin/node` fehlt (RHEL 10 mit `nodejs24`: das Programm heißt `node-24`) | `ExecStart` der Unit anpassen                                                             |
| Dienst startet nicht, `GLIBC_2.34 not found`                            | RHEL 8 oder älter                                                            | RHEL 9 oder 10 verwenden                                                                  |
| `npm ci` scheitert mit `gyp ERR! … not found: make`                     | ohne `--ignore-scripts` aufgerufen                                           | Option ergänzen (4.2, Schritt 4) oder das Paket „komplett" nehmen                         |
| Dienst startet nicht, Fehler zu `better_sqlite3` / `Cannot find module` | `server/node_modules` fehlt oder ist unvollständig                           | Paket „komplett" entpacken oder Schritt 4 aus 4.2                                         |
| Dienst startet nicht, `SQLITE_CANTOPEN` oder `EACCES`                   | Dienstbenutzer darf das Datenverzeichnis nicht beschreiben                   | Besitzer `xjp`, `ReadWritePaths` der Unit und SELinux-Kennzeichnung (`restorecon`) prüfen |
| Dienst startet nicht, `SQLITE_READONLY`                                 | Datenbankdatei gehört nach dem Zurückspielen `root`                          | `chown xjp:xjp /var/lib/xjustiz-profilierer/profiles.db*`                                 |
| Dienst startet nicht, `EADDRINUSE`                                      | Port belegt                                                                  | `XJP_PORT` ändern (auch im Proxy) oder den anderen Prozess beenden                        |
| Dienst startet nicht, `XJP_PORT="…" ist kein Port`                      | Tippfehler oder Kommentar hinter dem Wert in der Umgebungsdatei              | Zeile berichtigen                                                                         |
| Weiße Seite, im Browser 404 für `.js`-Dateien                           | Unterpfad, aber ohne `--base-href` gebaut (oder umgekehrt)                   | Paket passend neu bauen; `STAND` nennt den verwendeten Wert                               |
| Oberfläche lädt, zeigt aber keine Einträge                              | `/api` kommt nicht beim Node-Prozess an                                      | Proxy-Regel prüfen; beim Unterpfad den Schrägstrich am Ende von `proxy_pass`              |
| Speichern großer Profilierungen oder Anlagen scheitert mit 413          | Grenze am Proxy kleiner als die der Anwendung                                | `client_max_body_size 30m` bzw. `LimitRequestBody 31457280`                               |
| Codelisten lassen sich nicht nachladen, Durchreiche antwortet 504       | Server erreicht `www.xrepository.de` nicht                                   | Firewall-Freigabe oder `HTTPS_PROXY` setzen; ersatzweise Datei-Import in der Oberfläche   |
| „Von xjustiz.de aktualisieren" scheitert                                | Server erreicht `xjustiz.justiz.de` nicht                                    | wie zuvor                                                                                 |
| `HTTPS_PROXY` gesetzt, Abrufe gehen trotzdem direkt                     | Node älter als 22.21 bzw. 24.5 (Meldung im Journal)                          | Node aktualisieren (`dnf update`)                                                         |
| „AG-Anmeldung…" meldet, die Rolle sei nicht eingerichtet                | `XJP_AG_KEY` kommt beim Prozess nicht an                                     | Datei, Rechte und `EnvironmentFile` der Unit prüfen, Dienst neu starten                   |
| Kennzahlen zeigen Tage versetzt                                         | Prozess läuft in anderer Zeitzone                                            | `TZ=Europe/Berlin` in der Unit (Vorgabe der Vorlage)                                      |
| Nach Wiederherstellung fehlen oder erscheinen Daten unerwartet          | alte `-wal`-Datei lag noch neben der eingespielten Datenbank                 | Ablauf aus Abschnitt 9 einhalten                                                          |

## 16. Was es nicht gibt

Damit niemand danach sucht:

- keine Anmeldung, keine Benutzerverwaltung, keine Berechtigungen außer der Abnahme-Rolle,
- kein Container-Abbild, kein RPM, keine Orchestrierung,
- keine Metriken-Schnittstelle (nur `/api/health`),
- kein Aufräumen alter Daten, keine Auslagerung der Sicherungen,
- keine Versionsnummer und keine Anzeige des Programmstands in der Oberfläche — der Stand steht in `/opt/xjustiz-profilierer/STAND`,
- kein automatisches Ausrollen aus GitHub; die CI prüft nur,
- keine Lizenzdatei im Repository (das Paket enthält `3rdpartylicenses.txt` mit den Lizenzen der Abhängigkeiten der Oberfläche).

## 17. Übergabe-Checkliste

Was der Dienstleister vom bisherigen Verantwortlichen braucht oder mit ihm klären muss:

- [ ] RHEL-Version (9 oder 10) und Architektur des Zielsystems; SELinux-Modus; ob der FIPS-Modus aktiv ist
- [ ] Wer das Paket baut (Auftraggeber oder Dienstleister) und auf welchem Weg es übergeben wird; welcher Commit auszurollen ist
- [ ] Zugang zum Repository `github.com/FinnFreiheit/Profilierer` (öffentlich lesbar)
- [ ] Zieladresse und Zertifikat, und ob an der Wurzel oder unter einem Unterpfad
- [ ] Weg des Servers ins Internet: direkt (Firewall-Freigabe für die zwei Ziele) oder über einen HTTP-Proxy (Adresse, gegebenenfalls Zugangsdaten)
- [ ] Entscheidung zum Zugriffsschutz (Abschnitt 7)
- [ ] Schlüssel der Abnahme-Rolle: übernehmen oder neu vergeben, Weitergabe auf sicherem Weg
- [ ] aktuelle Sicherung der Datenbank der bisherigen Instanz, falls die Daten umziehen
- [ ] Zeitpunkt der Umstellung und Umgang mit der alten Adresse (Abschalten, Weiterleitung); Hinweis an die Nutzenden, dass Einstellungen und Notfallkopien im Browser nicht mitziehen
- [ ] Sicherungskonzept: Häufigkeit, Aufbewahrung, Auslagerung auf ein zweites System
- [ ] Überwachung: `/api/health` einbinden, Empfänger der Alarme
- [ ] Regelung zum Inhalt von Testnachrichten (Abschnitt 13), Impressum und Datenschutzerklärung der neuen Instanz
- [ ] Nutzungsrechte am Quelltext (es liegt keine Lizenzdatei bei)
- [ ] Zuständigkeit für Updates der Anwendung und ihrer Abhängigkeiten (`npm audit`), Ansprechperson für fachliche Fragen und für Fehler; Meldeweg sind bisher die GitHub Issues des Repositorys

Bei der Inbetriebnahme zu bestätigen, weil hier nicht erprobt: Betrieb unter SELinux _enforcing_, die firewalld-Regeln und — falls aktiv — der FIPS-Modus.

## 18. Weiterführend im Repository

| Datei                                     | Inhalt                                                                           |
| ----------------------------------------- | -------------------------------------------------------------------------------- |
| [`deploy/rhel/`](../deploy/rhel/)         | systemd-Units und nginx-Vorlage für RHEL                                         |
| [`deploy/paket.sh`](../deploy/paket.sh)   | Bau des Auslieferungspakets                                                      |
| [`deploy/README.md`](../deploy/README.md) | Übersicht der Deploy-Dateien; Ablauf der bisherigen Instanz auf dem Raspberry Pi |
| [`server/README.md`](../server/README.md) | Schnittstellen des Servers im Einzelnen                                          |
| [`docs/deployment.md`](deployment.md)     | Bau und Betrieb aus Sicht der Entwicklung                                        |
| [`docs/data-model.md`](data-model.md)     | Datenmodell                                                                      |
| [`docs/adr/`](adr/README.md)              | Begründungen der Architektur-Entscheidungen                                      |
| [`README.md`](../README.md)               | fachliche Bedienung                                                              |

Nicht betriebsrelevant sind `scripts/afk-*.sh`, `.claude/`, `design/`, `design-system/`, `legacy/` und `deploy/pi/` — Werkzeuge und Belege der Entwicklung.
