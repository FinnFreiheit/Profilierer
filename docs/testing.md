# Tests

Wie Unit-Tests und End-to-End-Prüfungen laufen. Voraussetzung: Node ≥ 22.12 (Angular 20) — festgelegt in `.nvmrc` und `engines`, notfalls `nvm use` im Projektordner (siehe [ADR 0005](adr/0005-node24-headless-tests.md)).

## Unit-Tests (headless)

```
npm run test:ci
```

- Ruft `scripts/test-headless.mjs`, das das per **puppeteer** installierte „Chrome for Testing" als `CHROME_BIN` setzt und `ng test --watch=false --browsers=ChromeHeadless` startet. So ist keine System-Chrome-Installation nötig.
- Einmalige Vorbereitung, falls der Browser fehlt: `npx puppeteer browsers install chrome`.
- Direkt (mit gesetztem `CHROME_BIN`): `npx ng test --watch=false --browsers=ChromeHeadless`.

## Server-Tests (Backend)

```
npm run test:server
```

- Delegiert an `server/package.json` (`node --test`): `server/profiles.test.js` und `server/testmessages.test.js` laufen gegen eine **In-Memory-SQLite** (`openDb(':memory:')`) — kein laufender Server, kein Netz, keine Datei-DB nötig.
- **HTTP-Naht:** `server/abnahme.test.js` und `server/hinweise.test.js` montieren die echten Router samt Auth per `createApp(db)` in eine In-Process-Express-App auf einem Ephemeral-Port und sprechen sie per `fetch` an — geprüft wird ausschließlich extern beobachtbares Verhalten (Status, JSON). `hinweise.test.js` deckt den Hinweis-Endpunktsatz, den Schutz gegen Löschen durch ein Volldokument-Schreiben, das Verwerfen eingeschleuster Hinweisfelder, Import/Duplizieren/Versionen und die Start-Migration ab ([ADR 0014](adr/0014-hinweise-eigene-ressource.md)).
- **Härtung:** `server/haertung.test.js` hält die Befunde des Übergabe-Reviews (26.12.18) fest: Kopffelder unter `/api`, kein Import an der Abnahme vorbei, Dateinamen im ZIP, nicht wohlgeformte XML als Befund, gefächerte Einbindungen ohne exponentiellen Aufwand.
- Die HTTP-Tests lauschen auf `127.0.0.1` (`listen(0, '127.0.0.1')`), nicht auf allen Schnittstellen — sonst kann ein fremder Prozess, der denselben Zufallsport nur auf der Schleife hält, die Anfragen abfangen (sporadisches `404`).
- Einmalige Vorbereitung: `cd server && npm install` (better-sqlite3 ist nativ).
- **macOS:** meldet Karma `ChromeHeadless has not captured in 60000 ms`, wartet Chrome for Testing meist auf eine Schlüsselbund-Abfrage des Systems. Die Abfrage beantworten oder Chrome über `CHROME_BIN` mit `--use-mock-keychain` starten (kleines Wrapper-Skript). Die CI (Ubuntu) ist nicht betroffen.
- Die Frontend-Unit-Tests (`test:ci`, Karma) und die Server-Tests (node:test) sind bewusst getrennt; die vollständige Prüfkette ist `npm run test:ci && npm run test:server`.

**Abgedeckt** (Spec-Dateien neben den Quellen):

- `StateService` — `setElementProfile`/`pruneP`, Status-Zugriff, `effKard`, `addAusp`, **`removeAusp`-Kaskade**, `toggleOpen`, `fortschritt`.
- `XsdParserService` — `buildIndexFrom`, `particlesOfCT` (inkl. Vererbung), `enumsOfST`, `codelistOf`, `valueKind` gegen ein Inline-XSD-Fixture.
- `TreeService` — Aufbau/Expansion, `isLeaf`/`isRepeatable`, Ausprägungs-Kontext.
- `PersistenceService.loadXsdFiles` — End-to-End mit echten `File`-Objekten.
- `HinweisStoreService` — Laden/Anlegen/Ändern/Löschen/Volltausch gegen ein gestubbtes `fetch`, dazu die abgeleiteten Sichten (Reihenfolge, Zähler, je Pfad, Vorfahren-Aggregat).
- `PersistenceService` (Profildatei) — Export/Import-Roundtrip inklusive Hinweisen unter eigenem Top-Level-Schlüssel und der Umformung des Altformats (`hinweis`-Feld → Listeneintrag).
- `CodelistService` — `parseGenericode`, `mergeCodelist` (Versionsvergleich).
- `pretty.util` — `pretty`/`kardText`/`fmtKard`.
- `fachmodul.util` — Ableitung des Fachmodul-Kürzels und Gruppierung danach (auch: Muster verfehlt, Sammelgruppe zuletzt, nichts geht verloren).

## End-to-End (Browser)

Für Integrationsprüfungen dienen kurze Puppeteer-Skripte gegen den laufenden Dev-Server (`npm start`, z. B. Port 4288). Zwei Besonderheiten:

- **Laden per Drag&Drop-Event:** Puppeteers `uploadFile` befüllt `webkitdirectory`-Inputs **nicht**. Stattdessen im Browser echte `File`-Objekte bauen und ein `drop`-Event auf `#main` auslösen — das trifft die `FileDropDirective` und den Lade-Pfad zugleich.

  ```js
  await page.evaluate((files) => {
    const dt = new DataTransfer();
    for (const f of files) dt.items.add(new File([f.text], f.name, { type: 'application/xml' }));
    document
      .querySelector('#main')
      .dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
  }, files);
  ```

- **Vergleichsordner (Diff):** Der versteckte `webkitdirectory`-Input lässt sich per `input.files = dt.files` + `dispatchEvent(new Event('change'))` befüllen.

Geprüfte Abläufe (Beispiele): Laden → Baum (943 Kästen), Profilieren + Autosave, SVG-Linien (Anzahl/Highlight), Export-Downloads (Schematron/XML/Excel), Diff 3.6.2 ↔ 4.0.0 (Dialog + Baum-Markierungen + Phantom-Kästen), Pfeiltasten-Navigation.

## Testdaten

- Version A: `/Users/finnfreiheit/code/XJustiz_3_6_2_XSD` (3.6.2, 74 Schemata, 151 Nachrichten).
- Vergleichsversion: `/Users/finnfreiheit/code/XJustiz_4.0.0_Schemata` (4.0.0).

## Nicht automatisiert geprüft

Der **reale XRepository-Netzabruf** (externer Dienst) ist treu portiert, aber nicht E2E-getestet; der Datei-/ZIP-Import und der Dev-Proxy-Pfad sind abgedeckt.
