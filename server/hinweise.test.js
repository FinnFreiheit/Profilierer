import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from './db.js';
import { oeffneTestDb } from './testhelfer.js';
import { createApp } from './app.js';

/**
 * HTTP-Naht der Hinweis-Ressource (Issue #39): Hinweise liegen in eigener
 * Ablage neben dem Profil-Dokument und werden ueber eigene Endpunkte unterhalb
 * der Profil-Ressource geschrieben. Geprueft wird ausschliesslich extern
 * beobachtbares Verhalten (Status, JSON-Antworten) — Vorbild abnahme.test.js.
 */

const AG_KEY = 'geheimer-ag-schluessel';

/** Startet App + DB auf einem Ephemeral-Port; raeumt via t.after auf. */
async function start(t, { agKey, db: vorhandene } = {}) {
  const db = vorhandene ?? openDb(':memory:');
  const app = createApp(db, { agKey });
  const srv = app.listen(0, '127.0.0.1');
  await new Promise((res) => srv.once('listening', res));
  const base = `http://127.0.0.1:${srv.address().port}/api`;
  t.after(() => {
    srv.close();
    if (!vorhandene) db.close();
  });
  const api = async (method, path, { body, key, token } = {}) => {
    const r = await fetch(base + path, {
      method,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(key !== undefined ? { 'x-ag-key': key } : {}),
        ...(token !== undefined ? { 'x-hinweis-token': token } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    let parsed = text;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      /* Roh-Text */
    }
    return { status: r.status, body: parsed };
  };
  return { api, db };
}

/** Minimales ProfileDoc fuer die HTTP-Tests. */
const doc = (over = {}) => ({
  meta: { name: 'P', nachricht: 'nachricht.x', xjustizVersion: '3.6.2' },
  statuses: [],
  elemente: { a: { status: 's1' } },
  auspraegungen: {},
  erweiterungen: {},
  ...over,
});

async function neuesProfil(api, over) {
  const r = await api('POST', '/profiles', { body: doc(over) });
  assert.equal(r.status, 201);
  return r.body.id;
}

// ── Grundvertrag: mehrere Hinweise je Element ─────────────────────────

test('Hinweise: anlegen, listen, aendern, abhaken, loeschen', async (t) => {
  const { api } = await start(t);
  const id = await neuesProfil(api);
  assert.deepEqual((await api('GET', `/profiles/${id}/hinweise`)).body, []);

  const a = await api('POST', `/profiles/${id}/hinweise`, {
    body: { pfad: 'm/az', text: 'erste Rueckmeldung' },
  });
  assert.equal(a.status, 201);
  assert.ok(a.body.hinweis.id);
  assert.equal(a.body.hinweis.pfad, 'm/az');
  assert.equal(a.body.hinweis.text, 'erste Rueckmeldung');
  assert.ok(a.body.hinweis.zeit > 0);
  assert.equal(a.body.hinweis.erledigt, undefined);

  // Zweiter Hinweis am SELBEN Element — kein Ueberschreiben.
  const b = await api('POST', `/profiles/${id}/hinweise`, {
    body: { pfad: 'm/az', text: 'zweite Rueckmeldung' },
  });
  assert.equal(b.status, 201);
  const liste = (await api('GET', `/profiles/${id}/hinweise`)).body;
  assert.equal(liste.length, 2);
  assert.deepEqual(
    liste.map((h) => h.text),
    ['erste Rueckmeldung', 'zweite Rueckmeldung'],
  );

  // Einzeln aendern und abhaken.
  const p = await api('PATCH', `/profiles/${id}/hinweise/${a.body.hinweis.id}`, {
    body: { text: 'korrigiert', erledigt: true },
  });
  assert.equal(p.status, 200);
  assert.equal(p.body.hinweis.text, 'korrigiert');
  assert.equal(p.body.hinweis.erledigt, true);
  // Der zweite bleibt unberuehrt.
  const nachPatch = (await api('GET', `/profiles/${id}/hinweise`)).body;
  assert.equal(nachPatch.find((h) => h.id === b.body.hinweis.id).erledigt, undefined);
  // Offene vor erledigten.
  assert.deepEqual(
    nachPatch.map((h) => h.text),
    ['zweite Rueckmeldung', 'korrigiert'],
  );

  // Einzeln loeschen.
  // Loeschen antwortet mit dem frischen Index-Eintrag statt 204 (#43).
  assert.equal((await api('DELETE', `/profiles/${id}/hinweise/${a.body.hinweis.id}`)).status, 200);
  const rest = (await api('GET', `/profiles/${id}/hinweise`)).body;
  assert.deepEqual(
    rest.map((h) => h.id),
    [b.body.hinweis.id],
  );
});

test('Hinweise: Server stempelt Zeitpunkt und Rolle selbst, Name ist Selbstauskunft (#40)', async (t) => {
  const { api } = await start(t, { agKey: AG_KEY });
  const id = await neuesProfil(api);
  const vorher = Date.now();
  // Ohne Schluessel: Rolle "extern" — auch wenn der Client "ag" behauptet.
  const r = await api('POST', `/profiles/${id}/hinweise`, {
    body: { pfad: 'm/az', text: 'x', zeit: 5, autor: ' Müller ', rolle: 'ag', id: 'gewuenscht' },
  });
  assert.equal(r.status, 201);
  assert.notEqual(r.body.hinweis.id, 'gewuenscht');
  assert.ok(r.body.hinweis.zeit >= vorher); // nicht die 5 des Clients
  assert.equal(r.body.hinweis.autor, 'Müller'); // Name uebernommen, getrimmt
  assert.equal(r.body.hinweis.rolle, 'extern');

  // Mit gueltigem Schluessel: Rolle "ag".
  const ag = await api('POST', `/profiles/${id}/hinweise`, {
    body: { pfad: 'm/az', text: 'y', autor: 'Schmidt' },
    key: AG_KEY,
  });
  assert.equal(ag.body.hinweis.rolle, 'ag');
  assert.equal(ag.body.hinweis.autor, 'Schmidt');

  // Ohne Namensangabe bleibt der Eintrag namenlos (wie migrierter Altbestand).
  const ohne = await api('POST', `/profiles/${id}/hinweise`, {
    body: { pfad: 'm/az', text: 'z' },
  });
  assert.equal(ohne.body.hinweis.autor, undefined);
  assert.equal(ohne.body.hinweis.rolle, 'extern');
});

test('Hinweise: unbekanntes Profil bzw. unbekannter Hinweis → 404, leerer Text → 400', async (t) => {
  const { api } = await start(t);
  const id = await neuesProfil(api);
  assert.equal((await api('GET', '/profiles/fehlt/hinweise')).status, 404);
  assert.equal(
    (await api('POST', '/profiles/fehlt/hinweise', { body: { pfad: 'a', text: 't' } })).status,
    404,
  );
  assert.equal(
    (await api('POST', `/profiles/${id}/hinweise`, { body: { pfad: 'a', text: '  ' } })).status,
    400,
  );
  assert.equal(
    (await api('PATCH', `/profiles/${id}/hinweise/fehlt`, { body: { erledigt: true } })).status,
    404,
  );
  assert.equal((await api('DELETE', `/profiles/${id}/hinweise/fehlt`)).status, 404);
  // Fremder Hinweis faellt an der Profil-Zuordnung durch.
  const fremd = await neuesProfil(api);
  const h = await api('POST', `/profiles/${fremd}/hinweise`, { body: { pfad: 'a', text: 't' } });
  assert.equal(
    (await api('PATCH', `/profiles/${id}/hinweise/${h.body.hinweis.id}`, { body: { text: 'y' } }))
      .status,
    404,
  );
});

// ── Trennung vom Profil-Dokument ──────────────────────────────────────

test('Volldokument-Schreiben (Autosave) loescht keine Hinweise', async (t) => {
  const { api } = await start(t);
  const id = await neuesProfil(api);
  await api('POST', `/profiles/${id}/hinweise`, { body: { pfad: 'm/az', text: 'bleibt' } });
  // Ein anderer Bearbeiter schreibt das Volldokument (Autosave aus altem Stand).
  const put = await api('PUT', `/profiles/${id}`, { body: doc({ elemente: { a: {} } }) });
  assert.equal(put.status, 200);
  const liste = (await api('GET', `/profiles/${id}/hinweise`)).body;
  assert.deepEqual(
    liste.map((h) => h.text),
    ['bleibt'],
  );
});

test('Hinweisfelder in eingelieferten Dokumenten werden serverseitig verworfen', async (t) => {
  const { api } = await start(t);
  const eingeschleust = doc({
    elemente: { a: { status: 's1', hinweis: 'geschmuggelt', hinweisErledigt: true } },
  });
  const id = await neuesProfil(api, eingeschleust);
  const geladen = (await api('GET', `/profiles/${id}`)).body;
  assert.equal(geladen.elemente.a.hinweis, undefined);
  assert.equal(geladen.elemente.a.hinweisErledigt, undefined);
  assert.equal(geladen.elemente.a.status, 's1');
  // Sie werden verworfen, nicht in die Ablage uebernommen.
  assert.deepEqual((await api('GET', `/profiles/${id}/hinweise`)).body, []);
  // Auch ueber PUT.
  await api('PUT', `/profiles/${id}`, { body: eingeschleust });
  assert.equal((await api('GET', `/profiles/${id}`)).body.elemente.a.hinweis, undefined);
});

test('Hinweise beruehren "geaendert seit Abnahme" nicht', async (t) => {
  const { api } = await start(t, { agKey: AG_KEY });
  const id = await neuesProfil(api);
  await api('POST', `/profiles/${id}/abnahme`, { body: {}, key: AG_KEY });
  const r = await api('POST', `/profiles/${id}/hinweise`, {
    body: { pfad: 'm/az', text: 'Rueckmeldung' },
    key: AG_KEY,
  });
  assert.equal(r.status, 201);
  const zeile = (await api('GET', '/profiles')).body.find((e) => e.id === id);
  assert.equal(zeile.abgenommen, true);
  assert.equal(zeile.geaendertSeitAbnahme, undefined);
  // Auch das Abhaken aendert nichts am Dokument.
  await api('PATCH', `/profiles/${id}/hinweise/${r.body.hinweis.id}`, {
    body: { erledigt: true },
    key: AG_KEY,
  });
  const danach = (await api('GET', '/profiles')).body.find((e) => e.id === id);
  assert.equal(danach.geaendertSeitAbnahme, undefined);
});

// ── Rechte an abgenommenen Profilierungen (Issue #42) ─────────────────

test('Abgenommen: Externe duerfen anlegen, aber nichts wegraeumen', async (t) => {
  const { api } = await start(t, { agKey: AG_KEY });
  const id = await neuesProfil(api);
  const fremd = await api('POST', `/profiles/${id}/hinweise`, { body: { pfad: 'a', text: 't' } });
  await api('POST', `/profiles/${id}/abnahme`, { body: {}, key: AG_KEY });
  const fid = fremd.body.hinweis.id;

  // Anlegen gelingt ohne Schluessel — genau darum geht es in diesem Ticket.
  const eigen = await api('POST', `/profiles/${id}/hinweise`, {
    body: { pfad: 'a', text: 'Rueckmeldung von aussen', autor: 'Müller' },
  });
  assert.equal(eigen.status, 201);
  assert.equal(eigen.body.hinweis.rolle, 'extern');
  // Das Urheber-Merkmal steht nur in dieser Antwort, nie in der Liste.
  assert.ok(eigen.body.hinweis.token);
  const liste = (await api('GET', `/profiles/${id}/hinweise`)).body;
  assert.ok(liste.every((h) => h.token === undefined));

  // Fremde Eintraege bleiben ohne Schluessel gesperrt.
  assert.equal(
    (await api('PATCH', `/profiles/${id}/hinweise/${fid}`, { body: { erledigt: true } })).status,
    403,
  );
  assert.equal((await api('DELETE', `/profiles/${id}/hinweise/${fid}`)).status, 403);
  // Auch mit dem eigenen Token: es weist genau einen Eintrag aus.
  assert.equal(
    (
      await api('PATCH', `/profiles/${id}/hinweise/${fid}`, {
        body: { erledigt: true },
        token: eigen.body.hinweis.token,
      })
    ).status,
    403,
  );
  // Volltausch bleibt gesperrt (er raeumte alle fremden Hinweise weg).
  assert.equal((await api('PUT', `/profiles/${id}/hinweise`, { body: [] })).status, 403);

  // Der eigene Eintrag bleibt in derselben Sitzung korrigierbar.
  const eid = eigen.body.hinweis.id;
  const token = eigen.body.hinweis.token;
  assert.equal(
    (await api('PATCH', `/profiles/${id}/hinweise/${eid}`, { body: { text: 'korrigiert' }, token }))
      .status,
    200,
  );
  assert.equal((await api('DELETE', `/profiles/${id}/hinweise/${eid}`, { token })).status, 200);

  // Ohne Token faellt auch der eigene Eintrag unter den Schutz.
  const ohne = await api('POST', `/profiles/${id}/hinweise`, { body: { pfad: 'a', text: 'x' } });
  assert.equal(
    (await api('DELETE', `/profiles/${id}/hinweise/${ohne.body.hinweis.id}`)).status,
    403,
  );

  // Mit AG-Schluessel gelingt alles.
  assert.equal(
    (
      await api('PATCH', `/profiles/${id}/hinweise/${fid}`, {
        body: { erledigt: true },
        key: AG_KEY,
      })
    ).status,
    200,
  );
  assert.equal(
    (await api('DELETE', `/profiles/${id}/hinweise/${fid}`, { key: AG_KEY })).status,
    200,
  );
  // Lesen bleibt fuer alle frei.
  assert.equal((await api('GET', `/profiles/${id}/hinweise`)).status, 200);
});

test('Abgenommen: der Hinweis laesst Dokument und Abnahme-Kennzeichen unberuehrt', async (t) => {
  const { api } = await start(t, { agKey: AG_KEY });
  const id = await neuesProfil(api);
  await api('POST', `/profiles/${id}/abnahme`, { body: {}, key: AG_KEY });
  const vorher = (await api('GET', '/profiles')).body.find((p) => p.id === id);

  assert.equal(
    (await api('POST', `/profiles/${id}/hinweise`, { body: { pfad: 'a', text: 'extern' } })).status,
    201,
  );

  const nachher = (await api('GET', '/profiles')).body.find((p) => p.id === id);
  assert.equal(nachher.abgenommen, true);
  assert.ok(!nachher.geaendertSeitAbnahme); // "geändert seit Abnahme" bleibt aus
  assert.equal(nachher.aktualisiert, vorher.aktualisiert); // Dokument unberuehrt
  assert.deepEqual((await api('GET', `/profiles/${id}`)).body.elemente, doc().elemente);
});

test('Nicht abgenommen: jede Hinweis-Operation bleibt fuer alle frei', async (t) => {
  const { api } = await start(t, { agKey: AG_KEY });
  const id = await neuesProfil(api);
  const h = await api('POST', `/profiles/${id}/hinweise`, { body: { pfad: 'a', text: 't' } });
  const hid = h.body.hinweis.id;
  assert.equal(
    (await api('PATCH', `/profiles/${id}/hinweise/${hid}`, { body: { erledigt: true } })).status,
    200,
  );
  assert.equal((await api('DELETE', `/profiles/${id}/hinweise/${hid}`)).status, 200);
});

// ── Dashboard-Zaehler (Issue #43) ─────────────────────────────────────

test('Index: offene Hinweise gesamt und davon extern; erledigte zaehlen nicht', async (t) => {
  const { api } = await start(t, { agKey: AG_KEY });
  const id = await neuesProfil(api);
  const eintrag = async () => (await api('GET', '/profiles')).body.find((p) => p.id === id);

  // Ohne Hinweise bleiben beide Felder weg — die Karte zeigt kein Badge.
  assert.equal((await eintrag()).nHinweiseOffen, undefined);
  assert.equal((await eintrag()).nHinweiseExtern, undefined);

  const extern = await api('POST', `/profiles/${id}/hinweise`, { body: { pfad: 'a', text: '1' } });
  await api('POST', `/profiles/${id}/hinweise`, { body: { pfad: 'a', text: '2' } });
  const ag = await api('POST', `/profiles/${id}/hinweise`, {
    body: { pfad: 'b', text: '3' },
    key: AG_KEY,
  });
  // Die Schreib-Antwort traegt den frischen Eintrag mit (kein Neuladen noetig).
  assert.equal(ag.body.entry.nHinweiseOffen, 3);
  assert.equal(ag.body.entry.nHinweiseExtern, 2);
  assert.equal((await eintrag()).nHinweiseOffen, 3);
  assert.equal((await eintrag()).nHinweiseExtern, 2);

  // Abhaken nimmt den Eintrag aus der Zaehlung.
  const p = await api('PATCH', `/profiles/${id}/hinweise/${extern.body.hinweis.id}`, {
    body: { erledigt: true },
  });
  assert.equal(p.body.entry.nHinweiseOffen, 2);
  assert.equal(p.body.entry.nHinweiseExtern, 1);

  // Loeschen ebenso — und die Antwort traegt den Eintrag statt eines 204.
  const d = await api('DELETE', `/profiles/${id}/hinweise/${ag.body.hinweis.id}`);
  assert.equal(d.body.entry.nHinweiseOffen, 1);
  assert.equal(d.body.entry.nHinweiseExtern, 1);
});

// ── Import (Volltausch) ───────────────────────────────────────────────

test('Import ersetzt die Hinweise eines Profils und erhaelt Zeit/Autor/Rolle', async (t) => {
  const { api } = await start(t);
  const id = await neuesProfil(api);
  await api('POST', `/profiles/${id}/hinweise`, { body: { pfad: 'alt', text: 'vorher' } });
  const r = await api('PUT', `/profiles/${id}/hinweise`, {
    body: [
      { pfad: 'm/az', text: 'aus Datei', zeit: 1700000000000, autor: 'Anna', rolle: 'extern' },
      { pfad: 'm/az', text: 'erledigt', zeit: 1700000000001, erledigt: true },
    ],
  });
  assert.equal(r.status, 200);
  const liste = (await api('GET', `/profiles/${id}/hinweise`)).body;
  assert.equal(liste.length, 2);
  const neu = liste.find((h) => h.text === 'aus Datei');
  assert.equal(neu.zeit, 1700000000000);
  assert.equal(neu.autor, 'Anna');
  assert.equal(neu.rolle, 'extern');
  assert.ok(neu.id);
  assert.equal(liste.find((h) => h.text === 'erledigt').erledigt, true);
  // "vorher" ist ersetzt, nicht zusammengefuehrt.
  assert.equal(
    liste.some((h) => h.text === 'vorher'),
    false,
  );
});

// ── Lebenszyklus ──────────────────────────────────────────────────────

test('Duplizieren uebernimmt die Hinweise; Version und Restore lassen sie unberuehrt', async (t) => {
  const { api } = await start(t);
  const id = await neuesProfil(api);
  await api('POST', `/profiles/${id}/hinweise`, { body: { pfad: 'm/az', text: 'offen' } });

  const dup = await api('POST', `/profiles/${id}/duplicate`);
  assert.equal(dup.status, 201);
  const kopie = (await api('GET', `/profiles/${dup.body.id}/hinweise`)).body;
  assert.deepEqual(
    kopie.map((h) => h.text),
    ['offen'],
  );
  // Eigene Ablage: die Kopie haengt nicht am Original.
  await api('DELETE', `/profiles/${dup.body.id}/hinweise/${kopie[0].id}`);
  assert.equal((await api('GET', `/profiles/${id}/hinweise`)).body.length, 1);

  // Version friert nichts ein, Wiederherstellen holt nichts zurueck.
  const v = await api('POST', `/profiles/${id}/versions`, { body: { kommentar: 'v1' } });
  assert.equal(v.status, 201);
  const h2 = await api('POST', `/profiles/${id}/hinweise`, {
    body: { pfad: 'b', text: 'spaeter' },
  });
  const rest = await api('POST', `/profiles/${id}/versions/${v.body.version.id}/restore`, {
    body: {},
  });
  assert.equal(rest.status, 200);
  const nachRestore = (await api('GET', `/profiles/${id}/hinweise`)).body;
  assert.deepEqual(nachRestore.map((h) => h.text).sort(), ['offen', 'spaeter']);
  assert.ok(nachRestore.some((h) => h.id === h2.body.hinweis.id));
});

test('Profil loeschen raeumt seine Hinweise mit weg', async (t) => {
  const { api, db } = await start(t);
  const id = await neuesProfil(api);
  await api('POST', `/profiles/${id}/hinweise`, { body: { pfad: 'a', text: 't' } });
  assert.equal((await api('DELETE', `/profiles/${id}`)).status, 204);
  assert.equal(db._db.prepare('SELECT COUNT(*) AS n FROM hinweise').get().n, 0);
});

// ── Kaskade: Element weg, Hinweise weg ────────────────────────────────

test('Teilbaum loeschen entfernt Hinweise am Traeger und darunter, sonst nichts', async (t) => {
  const { api } = await start(t);
  const id = await neuesProfil(api);
  const pfade = [
    'n/beteiligung@a1', // Traeger selbst
    'n/beteiligung@a1/rolle', // darunter ueber '/'
    'n/beteiligung@a1/anschrift@b2/ort', // darunter ueber '@' und '/'
    'n/beteiligung@a2', // Nachbar-Auspraegung — bleibt
    'n/beteiligungsart', // gleicher Praefix, andere Grenze — bleibt
    'n/beteiligung', // Elternknoten — bleibt
  ];
  for (const pfad of pfade)
    await api('POST', `/profiles/${id}/hinweise`, { body: { pfad, text: pfad } });

  const weg = await api('DELETE', `/profiles/${id}/hinweise?praefix=n%2Fbeteiligung%40a1`);
  assert.equal(weg.status, 200);
  assert.equal(weg.body.entfernt, 3);

  const rest = (await api('GET', `/profiles/${id}/hinweise`)).body.map((h) => h.pfad).sort();
  assert.deepEqual(rest, ['n/beteiligung', 'n/beteiligung@a2', 'n/beteiligungsart']);
});

test('Teilbaum loeschen: ohne Treffer 200 mit 0, ohne praefix 400, unbekanntes Profil 404', async (t) => {
  const { api } = await start(t);
  const id = await neuesProfil(api);
  const leer = await api('DELETE', `/profiles/${id}/hinweise?praefix=n%2Firgendwas`);
  assert.equal(leer.status, 200);
  assert.equal(leer.body.entfernt, 0);
  assert.equal((await api('DELETE', `/profiles/${id}/hinweise`)).status, 400);
  assert.equal((await api('DELETE', '/profiles/gibtsnicht/hinweise?praefix=n')).status, 404);
});

test('Teilbaum loeschen: Unterstrich im Namen ist kein Platzhalter', async (t) => {
  const { api } = await start(t);
  const id = await neuesProfil(api);
  // NCNames duerfen '_' tragen; ein LIKE-Filter wuerde hier 'nXweis' mittreffen.
  for (const pfad of ['n/a_weis', 'n/aXweis'])
    await api('POST', `/profiles/${id}/hinweise`, { body: { pfad, text: pfad } });
  const weg = await api('DELETE', `/profiles/${id}/hinweise?praefix=n%2Fa_weis`);
  assert.equal(weg.body.entfernt, 1);
  assert.deepEqual(
    (await api('GET', `/profiles/${id}/hinweise`)).body.map((h) => h.pfad),
    ['n/aXweis'],
  );
});

test('Schutz: Teilbaum loeschen ist an abgenommenen Profilen fuer Externe gesperrt', async (t) => {
  const { api } = await start(t, { agKey: AG_KEY });
  const id = await neuesProfil(api);
  await api('POST', `/profiles/${id}/hinweise`, { body: { pfad: 'a', text: 't' } });
  await api('POST', `/profiles/${id}/abnahme`, { body: {}, key: AG_KEY });
  assert.equal((await api('DELETE', `/profiles/${id}/hinweise?praefix=a`)).status, 403);
  assert.equal((await api('GET', `/profiles/${id}/hinweise`)).body.length, 1);
});

// ── Einlieferung von Alt-Staenden (localStorage, Notfallkopien) ────────

test('Einlieferung hebt die Hinweisfelder in die Ablage, statt sie zu verwerfen', async (t) => {
  const { api, db } = await start(t);
  // Genau der Pfad des ersten Starts nach dem Upgrade: die Staende stammen aus
  // dem localStorage bzw. aus Notfallkopien und tragen noch die Altfelder.
  const n = db.importAll([
    {
      id: 'alt-imp',
      aktualisiert: 777,
      doc: doc({
        elemente: {
          a: { status: 's1', hinweis: 'noch klaeren' },
          b: { hinweis: 'erledigt', hinweisErledigt: true },
        },
      }),
    },
  ]);
  assert.equal(n, 1);

  const liste = (await api('GET', '/profiles/alt-imp/hinweise')).body;
  assert.deepEqual(
    liste.map((h) => [h.pfad, h.text, h.erledigt, h.zeit]),
    [
      ['a', 'noch klaeren', undefined, 777],
      ['b', 'erledigt', true, 777],
    ],
  );
  // Im Dokument sind die Altfelder weg — eine Regel, zwei Wege.
  const geladen = (await api('GET', '/profiles/alt-imp')).body;
  assert.equal(geladen.elemente.a.hinweis, undefined);
  assert.equal(geladen.elemente.b, undefined, 'leerer Eintrag wird weggeraeumt');
});

test('Einlieferung verdoppelt nichts und ueberschreibt keine neueren Hinweise', async (t) => {
  const { api, db } = await start(t);
  const alt = () => ({
    id: 'alt-imp2',
    aktualisiert: 777,
    doc: doc({ elemente: { a: { status: 's1', hinweis: 'aus der Kopie' } } }),
  });
  db.importAll([alt()]);
  // Dieselbe Notfallkopie ein zweites Mal (Flush laeuft best effort mehrfach).
  db.importAll([alt()]);
  assert.equal((await api('GET', '/profiles/alt-imp2/hinweise')).body.length, 1);

  // Inzwischen regulaer angelegter Hinweis: die Ablage ist die fuehrende Quelle,
  // ein spaet eingelieferter Alt-Stand darf sie nicht ersetzen.
  await api('POST', '/profiles/alt-imp2/hinweise', { body: { pfad: 'b', text: 'neu' } });
  db.importAll([alt()]);
  assert.deepEqual(
    (await api('GET', '/profiles/alt-imp2/hinweise')).body.map((h) => h.text).sort(),
    ['aus der Kopie', 'neu'],
  );
});

// ── Migration des Altbestands ─────────────────────────────────────────

test('Migration beim Serverstart: Hinweisfeld wird Listeneintrag, Feld verschwindet', async (t) => {
  const db = oeffneTestDb(t);
  t.after(() => db.close());
  // Altbestand direkt in die Tabelle schreiben (an der API vorbei, die strippt).
  const alt = doc({
    elemente: {
      a: { status: 's1', hinweis: 'Mit Registergericht klaeren' },
      b: { hinweis: 'schon abgearbeitet', hinweisErledigt: true },
      c: { status: 's2' },
    },
  });
  db._db
    .prepare(
      `INSERT INTO profiles (id, doc, doc_hash, name, aktualisiert) VALUES ('alt-1', ?, 'h', 'P', 4242)`,
    )
    .run(JSON.stringify(alt));

  // openDb faehrt die Migration beim Oeffnen; eine In-Memory-DB laesst sich
  // nicht neu oeffnen, daher hier direkt auf der offenen Instanz.
  db.migriereHinweise();

  const { api } = await start(t, { db });
  const geladen = (await api('GET', '/profiles/alt-1')).body;
  assert.equal(geladen.elemente.a.hinweis, undefined);
  assert.equal(geladen.elemente.a.hinweisErledigt, undefined);
  assert.equal(geladen.elemente.a.status, 's1');
  assert.equal(geladen.elemente.b, undefined, 'leerer Eintrag wird weggeraeumt');

  const liste = (await api('GET', '/profiles/alt-1/hinweise')).body;
  assert.equal(liste.length, 2);
  const a = liste.find((h) => h.pfad === 'a');
  assert.equal(a.text, 'Mit Registergericht klaeren');
  assert.equal(a.erledigt, undefined);
  assert.equal(a.zeit, 4242, 'Zeitpunkt = letzte Aenderung des Profils');
  assert.equal(a.autor, undefined);
  assert.equal(a.rolle, undefined);
  const b = liste.find((h) => h.pfad === 'b');
  assert.equal(b.text, 'schon abgearbeitet');
  assert.equal(b.erledigt, true);

  // Idempotent: ein zweiter Lauf legt nichts nach.
  db.migriereHinweise();
  assert.equal((await api('GET', '/profiles/alt-1/hinweise')).body.length, 2);
});

test('Migration: eingefrorene Versionen verlieren die Hinweisfelder, Kennzeichen bleiben ruhig', async (t) => {
  const db = oeffneTestDb(t);
  t.after(() => db.close());
  const alt = doc({ elemente: { a: { status: 's1', hinweis: 'klaeren' } } });
  const docStr = JSON.stringify(alt);
  db._db
    .prepare(
      `INSERT INTO profiles (id, doc, doc_hash, name, aktualisiert, abnahme_version_id)
       VALUES ('alt-2', ?, 'gleich', 'P', 100, 'ver-1')`,
    )
    .run(docStr);
  db._db
    .prepare(
      `INSERT INTO profile_versions (id, profile_id, nr, doc, doc_hash, abnahme, erstellt)
       VALUES ('ver-1', 'alt-2', 1, ?, 'gleich', 1, 100)`,
    )
    .run(docStr);

  db.migriereHinweise();
  const { api } = await start(t, { db });
  const zeile = (await api('GET', '/profiles')).body.find((e) => e.id === 'alt-2');
  assert.equal(zeile.abgenommen, true);
  assert.equal(
    zeile.geaendertSeitAbnahme,
    undefined,
    'die Migration selbst ist keine inhaltliche Aenderung',
  );
  const ver = (await api('GET', '/profiles/alt-2/versions/ver-1')).body;
  assert.equal(ver.doc.elemente.a.hinweis, undefined);
  // Der Hinweis haengt am Profil, nicht an der Version.
  assert.equal((await api('GET', '/profiles/alt-2/hinweise')).body.length, 1);
});
