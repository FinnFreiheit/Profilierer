import { test } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { openDb } from './db.js';
import { createApp } from './app.js';
import { normalisiereRoute } from './nutzung.js';
import { bauen, planen, zipNameErlaubt } from './sendung/bau.js';
import { oeffneTestDb } from './testhelfer.js';

/**
 * Haertung vor der Uebergabe an den Betrieb (Codereview 26.12.18): jede Pruefung
 * hier haelt einen Fehler fest, der sich vorher nachstellen liess — ein
 * umgehbarer Abnahme-Schutz, ausfuehrbare Inhalte, Eingaben, die den Prozess
 * beendeten oder minutenlang blockierten.
 */

const AG = 'ag-schluessel';

async function start(t, opts = {}) {
  const db = openDb(':memory:');
  const srv = createApp(db, { nutzung: false, agKey: AG, ...opts }).listen(0, '127.0.0.1');
  await new Promise((res) => srv.once('listening', res));
  t.after(() => {
    srv.close();
    db.close();
  });
  return { db, base: `http://127.0.0.1:${srv.address().port}/api` };
}

const tm = (db, name, xml) =>
  db.tmCreate({ name, autor: 'F', xml, nachricht: 'nachricht.x', fachmodul: 'x', groesse: 1 }).id;

const json = (body, kopf = {}) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', ...kopf },
  body: JSON.stringify(body),
});

/** Eine Nachricht mit je einem Dokument-Platz pro Dateiname. */
const mitPlaetzen = (namen) => `<?xml version="1.0" encoding="UTF-8"?>
<tns:nachricht.x xmlns:tns="http://www.xjustiz.de"><tns:schriftgutobjekte>${namen
  .map(
    (n, i) => `<tns:dokument>
  <tns:identifikation><tns:id>d${i}</tns:id></tns:identifikation>
  <tns:xjustiz.fachspezifischeDaten>
    <tns:datei><tns:dateiname>${n}</tns:dateiname><tns:bestandteil listVersionID="2.5"><code>001</code></tns:bestandteil></tns:datei>
  </tns:xjustiz.fachspezifischeDaten>
</tns:dokument>`,
  )
  .join('')}</tns:schriftgutobjekte></tns:nachricht.x>`;

// ── Ausfuehrbare Inhalte ──────────────────────────────────────────────

test('XML einer Testnachricht wird nie als Seite der Anwendung ausgefuehrt', async (t) => {
  const { db, base } = await start(t);
  const id = tm(
    db,
    'boese.xml',
    '<a><h:script xmlns:h="http://www.w3.org/1999/xhtml">alert(1)</h:script></a>',
  );
  for (const pfad of [`/testmessages/${id}/xml`, '/profiles', '/health']) {
    const r = await fetch(base + pfad);
    assert.equal(r.status, 200, pfad);
    assert.match(r.headers.get('content-security-policy'), /^sandbox;/, pfad);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff', pfad);
    assert.equal(r.headers.get('x-powered-by'), null, pfad);
  }
});

// ── Abnahme-Schutz ────────────────────────────────────────────────────

test('Import ersetzt kein abgenommenes Profil ohne AG-Schluessel', async (t) => {
  const { db, base } = await start(t);
  const doc = { meta: { name: 'P' }, statuses: [], elemente: { a: { status: 's1' } } };
  const { id } = db.create({ ...doc, auspraegungen: {} });
  db.abnahmeSetzen(id, { kommentar: 'ok' });
  const fremd = [{ id, doc: { ...doc, elemente: {}, auspraegungen: {} } }];

  const ohne = await fetch(`${base}/import`, json(fremd));
  assert.equal(ohne.status, 403);
  assert.deepEqual(db.load(id).elemente, { a: { status: 's1' } }, 'Dokument unveraendert');

  const mit = await fetch(`${base}/import`, json(fremd, { 'x-ag-key': AG }));
  assert.equal(mit.status, 200);
  // Nicht abgenommene Profile bleiben fuer alle importierbar (Migration).
  const frei = await fetch(`${base}/import`, json([{ id: 'neu-1', doc }]));
  assert.equal(frei.status, 200);
});

test('Abnahme einer Testnachricht: unlesbarer Kommentar beendet den Prozess nicht', async (t) => {
  const { db, base } = await start(t);
  const id = tm(db, 'n.xml', mitPlaetzen(['a.pdf']));
  const r = await fetch(
    `${base}/testmessages/${id}/abnahme`,
    json({ kommentar: { a: 1 } }, { 'x-ag-key': AG }),
  );
  assert.equal(r.status, 201);
  assert.equal((await r.json()).entry.abnahmeKommentar, undefined);
});

// ── Eingaben, die frueher mit 500 endeten ─────────────────────────────

test('Anlage: .json-Datei und Autor mit Prozentzeichen lassen sich hochladen', async (t) => {
  const { db, base } = await start(t);
  const id = tm(db, 'n.xml', mitPlaetzen(['daten.json']));
  const r = await fetch(`${base}/testmessages/${id}/anlagen/daten.json`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'x-autor': '100%' },
    body: '{"a":1}',
  });
  assert.equal(r.status, 201);
  const a = db.anlLaden(id, 'daten.json');
  assert.equal(a.daten.toString(), '{"a":1}');
  assert.equal(a.autor, '100%');
});

test('nicht wohlgeformte XML: Pruefung und Paket antworten mit Befund statt 500', async (t) => {
  const { db, base } = await start(t);
  const id = tm(db, 'kaputt.xml', '<a><b></a>');
  const p = await fetch(`${base}/testmessages/${id}/sendung/pruefung`);
  assert.equal(p.status, 200);
  assert.ok((await p.json()).befunde.some((b) => b.regel === 'xml-unlesbar'));
  const z = await fetch(`${base}/testmessages/${id}/sendung`);
  assert.equal(z.status, 200);
  assert.equal(z.headers.get('x-sendung-fehler'), '1');
});

// ── Paket ─────────────────────────────────────────────────────────────

test('zipNameErlaubt: keine Pfade, nicht die Hauptnachricht', () => {
  for (const n of ['a.pdf', 'Kauf vertrag.pdf', 'xjustiz_nachricht_1.xml'])
    assert.equal(zipNameErlaubt(n), true, n);
  for (const n of [
    '../a.pdf',
    '/etc/a.pdf',
    '..\\a.pdf',
    'x/y.pdf',
    '..',
    '',
    'xjustiz_nachricht.xml',
  ])
    assert.equal(zipNameErlaubt(n), false, n);
});

test('bauen: Platznamen mit Pfad kommen nicht ins ZIP, die Hauptnachricht bleibt', async (t) => {
  const db = oeffneTestDb(t);
  const xml = mitPlaetzen(['../../raus.pdf', 'xjustiz_nachricht.xml', 'gut.pdf']);
  const id = tm(db, 'n.xml', xml);
  db.anlAblegen(id, { dateiname: 'xjustiz_nachricht.xml', daten: Buffer.from('<fremd/>') });
  const laden = (x) => db.sendungQuelle(x);
  const { zip, plan } = await bauen(laden(id), laden);
  const z = await JSZip.loadAsync(zip);
  assert.deepEqual(Object.keys(z.files).sort(), ['gut.pdf', 'xjustiz_nachricht.xml']);
  assert.equal(await z.file('xjustiz_nachricht.xml').async('string'), xml);
  assert.equal(plan.befunde.filter((b) => b.regel === 'dateiname-unzulaessig').length, 2);
});

test('gefaecherte Einbindungen: jede Nachricht wird nur einmal aufgeloest', (t) => {
  const db = oeffneTestDb(t);
  // Sechs Ebenen, jede bindet die naechste auf zehn Plaetzen ein. Je Pfad
  // aufgeloest waeren das eine Million Besuche der untersten Nachricht.
  const plaetze = Array.from({ length: 10 }, (_, i) => `einb_${i}.xml`);
  const ids = Array.from({ length: 7 }, (_, e) => tm(db, `Ebene ${e}`, mitPlaetzen(plaetze)));
  for (let e = 0; e < 6; e++)
    for (const p of plaetze) db.einbSetzen(ids[e], { dateiname: p, zielId: ids[e + 1] });
  let geladen = 0;
  const laden = (x) => (geladen++, db.sendungQuelle(x));
  const beginn = Date.now();
  const plan = planen(db.sendungQuelle(ids[0]), laden);
  assert.ok(geladen <= 60, `${geladen} Ladevorgaenge`);
  assert.equal(plan.plaetze.length, 70);
  // Der Index rechnet fuer abgenommene Nachrichten den Fingerabdruck — auch er
  // darf nicht je Pfad neu rechnen.
  db.tmAbnahmeSetzen(ids[0], {});
  assert.equal(db.tmList().length, 7);
  assert.ok(Date.now() - beginn < 2000, 'bleibt schnell');
});

// ── Nutzungszahlen ────────────────────────────────────────────────────

test('normalisiereRoute: Zustandspruefung zaehlt nicht, Testsendung hat eigene Routen', () => {
  const id = '0a7c4217-ef6f-4303-82d7-60ca84fdf3f5';
  assert.equal(normalisiereRoute('GET', '/api/health'), null);
  assert.equal(
    normalisiereRoute('PUT', `/api/testmessages/${id}/anlagen/Kaufvertrag.pdf`),
    'PUT /api/testmessages/:id/anlagen/:dateiname',
  );
  assert.equal(
    normalisiereRoute('POST', `/api/testmessages/${id}/anlagen/a.pdf/erzeugen`),
    'POST /api/testmessages/:id/anlagen/:dateiname/erzeugen',
  );
  assert.equal(
    normalisiereRoute('GET', `/api/testmessages/${id}/sendung/pruefung`),
    'GET /api/testmessages/:id/sendung/pruefung',
  );
});
