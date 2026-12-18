# Backend (Profil-Bibliothek)

Node/Express + SQLite. Liefert same-origin die REST-API (`/api`), im Produktivbetrieb
zusätzlich die gebaute SPA und die beiden Durchreichen (`/xrep-api` → xrepository.de,
`/xjustiz-api` → xjustiz.justiz.de). Keine Auth — Absicherung über Netz/Reverse-Proxy.
Siehe [ADR 0007](../docs/adr/0007-datenbank-backend.md); Installation und Betrieb:
[Betriebshandbuch](../docs/betriebshandbuch.md).

## Start

```
cd server && npm install     # einmalig (better-sqlite3, express, http-proxy-middleware)
node index.js                # oder aus dem Root: npm run server
```

Produktiv (SPA bauen + ausliefern): im Root `npm run start:prod`.
Entwicklung (ng serve + Backend parallel): im Root `npm run dev`.

## Konfiguration (Env)

| Variable      | Default                   | Zweck                                                                                                                      |
| ------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `XJP_PORT`    | `3001`                    | HTTP-Port; ein unlesbarer Wert bricht den Start mit einer Meldung ab                                                       |
| `XJP_HOST`    | _(alle Schnittstellen)_   | Bind-Adresse; hinter einem Reverse-Proxy `127.0.0.1`                                                                       |
| `XJP_DB`      | `server/data/profiles.db` | SQLite-Datei (WAL-Modus)                                                                                                   |
| `XJP_AG_KEY`  | _(leer)_                  | Gemeinsamer Schlüssel der AG-Rolle (Abnahme, [ADR 0012](../docs/adr/0012-abnahme-rollenkonzept.md)); leer = keine AG-Rolle |
| `TZ`          | _(Systemzeitzone)_        | Tagesgrenzen der Nutzungszahlen; erwartet `Europe/Berlin`                                                                  |
| `HTTPS_PROXY` | _(leer)_                  | Ausgehender HTTP-Proxy für beide Durchreichen (eigener `https.Agent` mit `proxyEnv`, braucht Node ≥ 22.21 bzw. ≥ 24.5)     |
| `NO_PROXY`    | _(leer)_                  | Ziele am Proxy vorbei                                                                                                      |

## API

`GET /api/profiles` · `GET /api/profiles/:id` · `POST /api/profiles` ·
`PUT /api/profiles/:id` · `POST /api/profiles/:id/duplicate` ·
`PATCH /api/profiles/:id` · `DELETE /api/profiles/:id` · `POST /api/import` (Migration;
ohne AG-Schlüssel 403, sobald ein eingeliefertes Dokument die id einer abgenommenen
Profilierung trägt — der Import ist kein Weg am Abnahme-Schutz vorbei).

`GET /api/health` → `{ok: true}`, solange die Datenbank antwortet, sonst 503. Für die
Überwachung; zählt nicht in den Nutzungszahlen.

Alle Antworten unter `/api` tragen `X-Content-Type-Options: nosniff` und
`Content-Security-Policy: sandbox; default-src 'none'`: Testnachrichten und Anlagen
stammen von beliebigen Personen und dürfen im Ursprung der Anwendung nie als aktives
Dokument laufen.

**Versionen** (Tabelle `profile_versions`, US „Profilierung versionieren"):
`GET /api/profiles/:id/versions` (Liste ohne doc) ·
`POST /api/profiles/:id/versions` (Snapshot des gespeicherten Stands; Body
`{kommentar?, automatisch?}`; Automatik-Versionen serverseitig entprellt →
`{skipped: true}` — und auf die jüngsten 10 gedeckelt) ·
`POST /api/profiles/:id/versions/:vid/restore` (sichert den Arbeitsstand vorher
als Sicherheits-Version; Antwort `{entry, doc, sicherheitsVersion?}`) ·
`DELETE /api/profiles/:id/versions/:vid`.
Profil-Löschen kaskadiert auf die Versionen; `doc_hash` (sha1 über den
doc-String) auf beiden Tabellen speist Entprellung und das
„geändert seit vX"-Kennzeichen im Entry.

**Hinweise** (Tabelle `hinweise`, [ADR 0014](../docs/adr/0014-hinweise-eigene-ressource.md)):
`GET /api/profiles/:id/hinweise` (Liste, offene vor erledigten) ·
`POST /api/profiles/:id/hinweise` (Body `{pfad, text, autor?}`; `zeit` stempelt der
Server, `rolle` leitet er aus dem Schlüssel ab — `ag` oder `extern`) ·
`PATCH /api/profiles/:id/hinweise/:hid` (Body `{text?, erledigt?}`) ·
`DELETE /api/profiles/:id/hinweise/:hid` ·
`PUT /api/profiles/:id/hinweise` (Volltausch für den Datei-Import; erhält
`zeit`/`autor`/`rolle` der Datei — ersetzt, führt nicht zusammen) ·
`DELETE /api/profiles/:id/hinweise?praefix=<pfad>` (Teilbaum: der Träger selbst
und alles darunter, Grenzen `/` und `@`; kein Treffer ist kein Fehler). Den
Teilbaum-Weg nutzt der Client, wenn eine Ausprägung oder Schema-Erweiterung
entfernt wird — das Element ist weg, sein Hinweis darf nicht zurückbleiben.
Gefiltert wird in JS statt per `LIKE`: Pfadsegmente sind NCNames und dürfen `_`
enthalten, das `LIKE` als Platzhalter liest.
Hinweise liegen bewusst **außerhalb** des Profil-Dokuments: sonst löschte der
nächste Autosave eines anderen Bearbeiters (`PUT /profiles/:id` aus einem
älteren Browser-Stand) fremde Hinweise, und „geändert seit Abnahme" reagierte
auf jede Notiz. Hinweisfelder in eingelieferten Dokumenten werden verworfen (wie
Abnahme-Felder). Der Abnahme-Schutz gilt auf den Schreib-Endpunkten wie überall.
Profil-Löschen kaskadiert, Duplizieren übernimmt die Hinweise (neue ids),
Versionen frieren sie nicht ein. `importAll` (localStorage-Migration,
Notfallkopien) löst die Altfelder vor dem `upsert` heraus und schreibt sie in die
Tabelle — aber nur, solange dort zu diesem Profil nichts liegt: die Tabelle ist
die führende Quelle, ein spät eingelieferter Alt-Stand darf neuere Hinweise nicht
ersetzen und ein zweiter Flush sie nicht verdoppeln. Beim Serverstart hebt `migriereHinweise()` den
Altbestand einmalig aus den Dokumenten in die Tabelle (gesteuert über
`PRAGMA user_version`, der Lauf ist auch für sich idempotent; die
eingefrorenen Dokumente und ihre Hashes werden mit umgestellt, damit die
Umstellung selbst kein „geändert seit Abnahme" auslöst).

**Testnachrichten** (Tabelle `testmessages`): `GET /api/testmessages` (schlanker
Index ohne XML; `?profil=<id>` grenzt auf eine Profilierung ein) ·
`GET /api/testmessages/:id/xml` ·
`GET /api/testmessages/:id/entscheidungen` (Stand der geführten Erstellung) ·
`GET /api/testmessages/:id/vorgabe` (eingefrorene Kopie der gebundenen
Profilfassung, 404 ohne Bindung) ·
`GET /api/testmessages/:id/bezeichnungen` (Namen der benannten Vorkommen,
404 ohne Ablage) · `POST /api/testmessages` ·
`PATCH /api/testmessages/:id` · `DELETE /api/testmessages/:id`.
Der **Autor** ist beim Anlegen Pflicht: `POST` ohne `autor` (oder mit leerem)
antwortet `400 Autor erforderlich`, `PATCH` berichtigt ihn, nimmt ihn aber nicht
weg (leerer Wert ebenfalls `400`). Erzwungen wird die Angabe am Endpunkt und
nicht in der Spalte — Altbestände tragen keinen Autor und bleiben les- und
änderbar; die Übersicht zeigt dort „ohne Autor", bis der Metadaten-Dialog ihn
nachträgt.
Die **Bezeichnungen** (`bezeichnungen`, JSON: Listen-Schlüssel → Namen in
Vorkommen-Reihenfolge) liegen neben dem XML, weil ein Vorkommen dort nur ein
weiteres Element ist und keinen Namen tragen kann — ohne sie hieße jedes
Vorkommen nach dem nächsten Öffnen wieder „Vorkommen N". Bewusst eine **eigene**
Spalte und nicht Teil von `entscheidungen`: daraus leitet der Index `gefuehrt`
ab, jede bearbeitete Nachricht trüge sonst Badge und Fortsetzen-Aktion des
geführten Wegs.
Die Profil-Bindung (`profil_id`, `profil_name`, `fassung`, `vorgabe`) entsteht
**nur beim Anlegen**; `PATCH` lässt sie unberührt — die gebundene Fassung ist
unveränderliche Vorgabe. Herkunft (id/Name/Fassung) trägt der Index mit, damit
Kachel und Sprung ins Profil ohne Zusatz-Request rendern; die Kopie steht
bewusst ohne Fremdschlüssel auf `profiles` und bleibt lesbar, wenn die
Profilierung geändert oder gelöscht wird.
Das Kennzeichen `profilWeiterentwickelt` im Index vergleicht den **Fach-Hash**
der eingefrorenen Kopie (`vorgabe_hash`) mit dem der Profilierung
(`profiles.fach_hash`) — sha1 über eine kanonische Serialisierung (Schlüssel
sortiert, `meta.gespeichert` ausgelassen), damit Autosave und Serialisierungs-
Reihenfolge kein Schein-Badge erzeugen. Ohne Bindung und nach dem Löschen der
Profilierung bleibt es aus; ein positives „profilkonform" gibt es bewusst nicht.
Nachgezogen wird nie — das Kennzeichen sagt nur, dass die Bindung veraltet ist.

Weitere Endpunkte der Testnachrichten:
`POST /api/testmessages/:id/duplicate` (Variante anlegen, auch aus einer abgenommenen) ·
`DELETE /api/testmessages/:id/vorgabe` (Profilbindung lösen) ·
`PUT /api/testmessages/:id/profil` (nachträglich einer Profilierung zuordnen) ·
`PATCH /api/testmessages/:id/ablage` (Schlagworte, bei ungebundenen das Projekt; ohne
Abnahme-Schutz, [ADR 0019](../docs/adr/0019-projekt-als-behaelter.md)).

**Anlagen und Testsendung** (Tabellen `testmessage_anlagen`, `testmessage_einbindungen`):
`GET /api/testmessages/:id/anlagen` (Liste) ·
`GET|PUT|DELETE /api/testmessages/:id/anlagen/:dateiname` (Schlüssel ist der
`dateiname` aus der XML, URL-kodiert; der Upload kommt roh, bis 20 MB je Datei und
100 MB je Nachricht, der Autor im Header `x-autor`) ·
`POST /api/testmessages/:id/anlagen/:dateiname/erzeugen` (generische Datei —
Platzhalter-PDF oder Testsignatur — erzeugen und festhalten) ·
`GET /api/testmessages/:id/einbindungen` ·
`PUT|DELETE /api/testmessages/:id/einbindungen/:dateiname` (eine andere Testnachricht
als Datei der Sendung einbinden) · `GET /api/testmessages/:id/vorfahren` ·
`GET /api/testmessages/:id/sendung/pruefung` (Plan und Befunde ohne Bau) ·
`GET /api/testmessages/:id/sendung` (das Paket als ZIP; Befunde sperren nicht) ·
`GET /api/testmessages/:id/abnahme/sendung` (das zur Abnahme eingefrorene Paket).
In das ZIP kommen nur Dateinamen ohne Pfadanteil; unzulässige Namen und nicht
wohlgeformte XML erscheinen als Befund (`dateiname-unzulaessig`, `xml-unlesbar`).

**Projekte** (Tabelle `projekte`): `GET /api/projekte` · `GET /api/projekte/:id` ·
`POST /api/projekte` · `PATCH /api/projekte/:id` · `DELETE /api/projekte/:id`.

**Kennzahlen** ([ADR 0021](../docs/adr/0021-nutzungszahlen-als-aggregat.md)):
`GET /api/kennzahlen` — nur mit AG-Schlüssel.

**Abnahme (BLK-AG, [ADR 0012](../docs/adr/0012-abnahme-rollenkonzept.md)):**
`POST /api/login` (Body `{key}` → `{konfiguriert, ok}`) ·
`POST /api/profiles/:id/abnahme` (friert den Stand als Abnahme-Version ein; Body
`{kommentar?}`) · `DELETE /api/profiles/:id/abnahme` (nur Referenz weg) ·
`POST /api/testmessages/:id/abnahme` / `DELETE …/abnahme` (XML-Fassung
einfrieren/freigeben) · `GET /api/testmessages/:id/abnahme/xml` (eingefrorene
Fassung). Schreiboperationen auf abgenommene Objekte verlangen den Header
`x-ag-key` (konstantzeitiger Vergleich gegen `XJP_AG_KEY`), sonst 403; die
referenzierte Abnahme-Version ist gegen Löschen gesperrt (409). Beim Import
werden Abnahme-Felder aus eingelieferten Dokumenten verworfen.

Datenmodell (Tabelle `profiles`, Index/Doc-Spaltentrennung): [docs/data-model.md](../docs/data-model.md).

**Schemaquellen** (Tabellen `schemas` + `schema_files`, [ADR 0020](../docs/adr/0020-schemaquellen-im-backend.md)):
`GET /api/schemas` (Liste der gespeicherten Versionen samt Dateinamen, ohne
Inhalte) · `GET /api/schemas/:id/files` (die XSD-Dateien als
`[{name, text}]`; 404, wenn die Version nicht gespeichert ist) ·
`PUT /api/schemas/:id` (Body `{label?, hinweis?, zipUrl?, files:[{name,text}]}` —
legt ab oder **ersetzt** vollständig, damit eine geschrumpfte Fassung keine
Karteileichen hinterlässt) · `DELETE /api/schemas/:id`.
Hier landen die von xjustiz.de geholten Versionen, damit sie das Neuladen der
Seite überleben. **Entpackt wird im Client** (er holt das ZIP über denselben
Proxy, mit dem er die Versionsseite liest) — der Server ist reine Ablage und
fällt kein Urteil über den Inhalt. Kein AG-Schlüssel: ein Schema trägt keine
fachliche Aussage und kennt daher keine Abnahme. Je Version fallen ~3 MB an,
das Backup sollte das berücksichtigen.

## Backup

Im laufenden Betrieb mit `sqlite3 <XJP_DB> ".backup <ziel>"` — das schreibt eine in
sich geschlossene Kopie. Ein bloßes Kopieren der Hauptdatei reicht im WAL-Modus nicht;
wer ohne `sqlite3` sichert, stoppt den Dienst und kopiert `profiles.db` samt `-wal`
und `-shm`. Vorlage für einen täglichen systemd-Timer: `deploy/rhel/`, Ablauf samt
Wiederherstellung im [Betriebshandbuch](../docs/betriebshandbuch.md), Abschnitt 9.

## Tests

```
cd server && node --test
```

## Hinweis: SQLite-Treiber

`better-sqlite3` (13.x) bringt seine Binärdateien im npm-Paket mit (`prebuilds/`,
unter anderem `linux-x64` und `linux-arm64`, glibc ≥ 2.34); einen Ersatzweg ohne
dieses Modul gibt es im Code nicht (`db.js` importiert es direkt). Auf einem Server
ohne Compiler mit `npm ci --omit=dev --ignore-scripts` installieren — ohne die Option
stößt npm `node-gyp rebuild` an und scheitert an fehlendem `make`, obwohl nichts zu
übersetzen ist. Das Auslieferungspaket (`deploy/paket.sh --mit-abhaengigkeiten`)
enthält `node_modules` bereits. Nur für eine Plattform ohne Prebuild muss übersetzt
werden (Compiler, `make`, `python3`).
