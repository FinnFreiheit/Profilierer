# CLAUDE.md — XJustiz Profilierer

Projekt-Handbuch für die Arbeit mit Claude Code im Terminal. Wird bei jeder Session automatisch geladen.

## Was ist das

Der **XJustiz Profilierer** ist ein Werkzeug zur Visualisierung von XJustiz-Nachrichten und zur Erstellung von Profilierungen (Kommunikationsszenarien) — auch für die gemeinsame Arbeit mit Nicht-Technikern. Fachliche Details zur Bedienung stehen im [README](README.md).

Das Tool war ursprünglich eine einzelne HTML-Datei; es wurde zu einem **Angular-20-Projekt** migriert (standalone Components, Signals, OnPush). Die alte Single-File-Version liegt unter `legacy/Profilierer.html` als Referenz.

## Sprache und Stil

- Antworte immer auf **Deutsch**, außer explizit anders gewünscht.
- Keine Emojis in Dateien oder Antworten, außer verlangt.
- Knapp und direkt. Keine Zusammenfassungen am Ende jeder Antwort.
- Fachterminologie des ERV/XJustiz-Umfelds ist erwünscht und muss nicht erklärt werden.
- Datumsangaben im Format `YY.MM.DD`.

## Struktur

```
xjustiz-profilierer/
├── src/app/
│   ├── models/                Interfaces (node, profile, codelist, diff, xsd-index)
│   ├── core/
│   │   ├── services/          StateService (Signals-Store), XsdParserService, TreeService,
│   │   │                      NavService, DispositionService, ValueService, CodelistService, ExportService,
│   │   │                      ExcelExportService, DiffService, PersistenceService, ProfileStoreService,
│   │   │                      MigrationService, InstanceImportService, InstanceExportService,
│   │   │                      TestmessageStoreService, TestmessageCreateService, GuidedService, BundledSchemaService,
│   │                      SchemaStoreService (von xjustiz.de geholte Versionen, DB-Ablage),
│   │   │                      UeberlagerungService (alle Testnachrichten eines Szenarios im Baum),
│   │   │                      XmlValidationService, ValidationReportService,
│   │   │                      DownloadService, ToastService, SearchService, TeilenService,
│   │                      BarrierefreiService (Wahlschalter der barrierefreien Darstellung, ADR 0025),
│   │   │                      BackendClient (der eine Weg ans Backend)
│   │   ├── ansicht/           Anzeige-Ableitungen (BaumkastenAnsicht, DetailAnsicht, StandAnsicht, sperrgrund)
│   │   ├── util/              xml.util, pretty.util, testmessage.util, pattern-sample.util,
│   │   │                      eintragsliste.util, positions-pfad.util, profil-zustand.util
│   │   ├── refs.ts            Referenz-Metadaten (Type.GDS.Ref.*)
│   │   └── profile-defaults.ts
│   ├── features/              Kopfzone in drei Zeilen: Objektleiste (Kopfzeile mit ⋯-Menue), Ortzeile
│   │                          (MessagePicker + Search + Baum|XML), Werkzeugleiste (Arbeitszeile);
│   │                          Fusszeile (Pfad/Zustand/Hilfe, ersetzt Legend), Crumbs, Ueberlagerung,
│   │                          Tree (TreeCanvas + rekursive TreeNode), XmlAnsicht, Detail,
│   │                          Dialoge (Status/Meta/Diff/Grundlage), Print, Styleguide,
│   │                          Dashboard, Testdaten, Projekte, Kennzahlen,
│   │                          Howto (bebilderte Anleitung, Bilder in public/howto/)
│   ├── shared/                Bibliothek (gemeinsamer Rahmen der fuenf Uebersichten, dazu FilterSpalte,
│   │                          AktivChips, SammlungWerkzeuge), SchemaSuche, BarrierefreiSchalter,
│   │                          Menu (richtung/breite/ausrichtung), Toast, FileDropDirective
│   ├── app.ts / app.html      Shell (Komposition + Tastatur-Nav + Drop-Routing)
│   └── styles.scss            globale Styles (aus der Single-File-Version portiert)
├── public/schemas/           Hinterlegte XJustiz-Schemata (3.6.2, 4.0.0) + index.json (Manifest)
├── design-system/            Generierter Design-System-Spiegel (Karten + CSS) für Claude Design (ADR 0022)
├── design/                    Canvas-Artboards aus Claude Design (Uebersicht v4, Editor v4 — Belege, kein Quellcode)
├── server/                    Backend (Node/Express + SQLite): Profil-API /api, liefert prod. SPA + /xrep-api
├── deploy/                    paket.sh (Auslieferungspaket), rhel/ (Vorlagen für den Betrieb auf RHEL: systemd, nginx,
│                              Sicherung), pi/ + deploy.sh (bisherige Instanz), db-spiegeln.sh
├── proxy.conf.json            Dev-Proxy /xrep-api → xrepository.de, /api → localhost:3001 (Backend)
├── scripts/test-headless.mjs  Headless-Testlauf (setzt CHROME_BIN via puppeteer)
├── scripts/gen-schema-manifest.mjs  Erzeugt public/schemas/index.json aus den Versionsordnern
├── scripts/design-system-bundle.mjs Exportiert den Styleguide (?ansicht=styleguide) als Karten nach design-system/
├── legacy/                    Profilierer.html + xrep-proxy.py (Referenz)
├── README.md, CLAUDE.md
```

Zentrale Idee der Architektur: `StateService` ist ein **Signals-Store** (ersetzt das alte globale `S`/`S.profile`). Die imperativen Render-Funktionen (`renderBox`/`renderDetail`/`redrawLines`) sind deklarative Komponenten; die SVG-Verbindungslinien werden im `TreeCanvas` aus DOM-Messungen berechnet.

## Dokumentation

Das Designsystem (Farben, Typografie, Radien, Abstände, Komponenten als Tokens) steht in [`design.md`](design.md) — Spiegel von `src/styles.scss`, nicht dessen Quelle. Ausführliche Entwickler-/Architekturdokumentation liegt unter [`docs/`](docs/README.md) — Einstieg ist die **Map of Content** ([docs/README.md](docs/README.md)). Von dort zu Architektur (inkl. Mermaid-Diagrammen), Service-/Modell-/Komponenten-Referenz, Glossar, Tests, Deployment und den [Architektur-Entscheidungen (ADRs)](docs/adr/README.md). Bei Fragen zum „Warum" zuerst dort nachsehen.

## Starten / Entwickeln

Node ≥ 22.12 nötig (Angular 20). Die Anforderung steht in `.nvmrc` (24) und im `engines`-Feld der `package.json` — der nvm-Standard ist auf 24 gesetzt, jede neue Shell bekommt die richtige Version ohne Zutun. Falls eine Shell doch auf einer älteren Version steht: `nvm use` im Projektordner (liest `.nvmrc`, kein Versionsargument nötig).

- **Dev-Server:** `npm start` (`ng serve`, Port 4200) — inkl. Dev-Proxy für XRepository (`/xrep-api/…`) und Profil-API (`/api` → Backend). Backend separat: `npm run server` (Port 3001) oder beides parallel: `npm run dev`. Einmalig `cd server && npm install`.
- **Backend/DB:** Profilierungen liegen in SQLite (`server/`, Node/Express); der Store spricht `/api` per fetch an. Produktiv `npm run start:prod` (Server liefert SPA + `/api` + `/xrep-api` same-origin). Env `XJP_PORT`/`XJP_DB`. Siehe [ADR 0007](docs/adr/0007-datenbank-backend.md).
- **Build:** `npm run build` (Ausgabe nach `dist/`).
- **Auslieferung:** Betrieben wird die Anwendung von einem Dienstleister auf Red Hat Enterprise Linux. `npm run paket -- --mit-abhaengigkeiten` (`deploy/paket.sh`) schnürt das Paket nach `dist/paket/`; Vorlagen unter `deploy/rhel/`, Ablauf im [Betriebshandbuch](docs/betriebshandbuch.md). Betriebsrelevante Änderungen (Env, Ports, Grenzwerte, ausgehende Ziele, DB-Schema) dort und in den Vorlagen nachziehen.
- **Produktivdaten lokal:** `npm run db:spiegeln` holt die DB vom Pi (`pi@pi.local`, Env `XJP_PI`) und ersetzt die lokale — mit Sicherung `profiles.db.vor-prod-kopie-JJMMTT-hhmm`, nur lesend auf dem Server. Vorher das lokale Backend stoppen. Siehe [deploy/README.md](deploy/README.md).
- **Unit-Tests (headless):** `npm run test:ci` — nutzt das per puppeteer installierte Chrome-for-Testing (kein System-Chrome nötig). Einmalig: `npx puppeteer browsers install chrome`. Backend-Tests separat: `npm run test:server` (node --test, In-Memory-SQLite).
- **Prüfkette vor dem Commit:** `npm run check` — Lint, Formatprüfung, Frontend-Tests, Backend-Tests, Build. Genau das fährt auch CI (`.github/workflows/ci.yml`, bei Push auf `main` und bei jedem PR). Einzeln: `npm run lint`, `npm run lint:fix`, `npm run format`, `npm run format:check`.
- **Lint/Format:** ESLint 9 Flat Config (`eslint.config.mjs`, angular-eslint 20), Formatierung ausschließlich Prettier. Die drei Barrierefreiheits-Regeln für Templates stehen bewusst auf `warn` — von der Altlast stehen noch vier Treffer am Baumkasten, siehe [ADR 0011](docs/adr/0011-lint-format-ci.md) und [ADR 0025](docs/adr/0025-barrierefreie-darstellung-als-wahlschalter.md). Neue Warnungen dort nicht vermehren.
- **E2E-Prüfung:** Puppeteer-Skript, das XSDs per Drag&Drop-Event lädt (`uploadFile` befüllt `webkitdirectory`-Inputs nicht).
- **Hinterlegte Schemata:** 3.6.2 und 4.0.0 liegen unter `public/schemas/<version>/`; die App lädt 3.6.2 automatisch beim Start (`BundledSchemaService`, Umschalter im Grundlage-Dialog (⋯-Menü der Kopfzeile), Diff-Vergleich per Klick) — Ordner-Upload nur noch für Fremdschemata. Nach dem Ändern der XSDs `npm run schemas:manifest` ausführen. **Aktualisieren aus der Quelle:** `npm run schemas:fetch` holt die veröffentlichten ZIPs von xjustiz.de, entpackt sie nach `public/schemas/` und baut das Manifest neu (`-- --dry` zeigt nur den Abgleich). Zur Laufzeit macht „Grundlage… → Von xjustiz.de aktualisieren" dasselbe im Browser (`RemoteSchemaService`, Proxy `/xjustiz-api`) — die abgerufenen Versionen ersetzen die hinterlegten Einträge.
- **Styleguide / Design-System:** `http://localhost:4200/?ansicht=styleguide` zeigt die UI-Bausteine mit dem echten Stylesheet (kein Reiter, Entwicklerwerkzeug). `npm run build && npm run design:bundle` exportiert sie als Karten nach `design-system/`; der Sync ins Claude-Design-Projekt „XJustiz Pfadfinder" läuft über das DesignSync-Tool in Claude Code (`design-system/README.md`). Fluss ist Code → Claude Design; Änderungen aus Claude Design werden per Diff nach `styles.scss` portiert. Siehe [ADR 0022](docs/adr/0022-design-system-spiegel.md).
- Testdaten (Quellen der hinterlegten Kopien): `/Users/finnfreiheit/code/XJustiz_3_6_2_XSD` (3.6.2) und `/Users/finnfreiheit/code/XJustiz_4.0.0_Schemata` (4.0.0, Vergleichsversion für den Diff).

## Konventionen

- **Idiomatisches Angular 20:** standalone Components, `input()`/`output()`/`signal()`/`computed()`, `@if`/`@for`, `ChangeDetectionStrategy.OnPush`. Kein NgModule.
- **Deutschsprachige Bezeichner und Kommentare** beibehalten. Zeilenverweise in Kommentaren beziehen sich auf `legacy/Profilierer.html`.
- Store-Mutationen der pfad-indizierten Maps (`elemente`/`auspraegungen`) müssen neue Referenzen erzeugen; kaskadierende Operationen (`removeAusp`) sind im `StateService` gebündelt und unit-getestet.
- **Keine ungefragten Refactors** über den Auftrag hinaus.
- Bei Änderungen an der XRepository-Logik `proxy.conf.json` und den Pfad `/xrep-api/` beachten (`CodelistService`).
- Hinterlegte Schemata in `public/schemas/` nicht von Hand im Manifest pflegen — nach XSD-Änderungen `npm run schemas:manifest` laufen lassen (`scripts/gen-schema-manifest.mjs`).
- `design-system/` nicht von Hand pflegen — nach Änderungen an Styles oder Styleguide `npm run design:bundle` laufen lassen. Neue Bausteine bekommen eine Karte im Styleguide (`<section data-ds-card>`), keine handgeschriebene HTML-Datei.

## Agent skills

### Issue-Tracker

Issues und Specs leben in den GitHub Issues des Repos (gh-CLI). Siehe `docs/agents/issue-tracker.md`.

### Domain-Docs

Single-Context: `CONTEXT.md` an der Wurzel (entsteht lazy), ADRs unter `docs/adr/`. Siehe `docs/agents/domain.md`.

### AFK-Queue

`ready-for-agent`-Tickets werden unbeaufsichtigt abgearbeitet: `./scripts/afk-once.sh` (ein Ticket) bzw. `./scripts/afk-loop.sh <n>`; Checkpoint ist der Pull Request. Leitplanken: Git-Hook + Branch-Protection — `main` ändert sich nur über grüne PRs, Commits landen auf `ticket/<n>`-Branches. Siehe `docs/agents/afk.md`.

## Git

Repository mit `git init` angelegt. Commits knapp und auf Deutsch. Remote `origin` zeigt auf `github.com:FinnFreiheit/Profilierer` (push nach Absprache).
