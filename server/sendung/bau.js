import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { DOMParser } from '@xmldom/xmldom';
import JSZip from 'jszip';
import forge from 'node-forge';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { HAUPTNAME, dateienPlanen, plaetzeLesen, pruefen } from './pruefung.js';

/**
 * Bau der Testsendung (ADR 0024): aus der XML einer Testnachricht und ihren
 * hochgeladenen Anlagen entsteht das ZIP, das beim Empfaenger ankaeme —
 * `xjustiz_nachricht.xml` plus je Platz eine Datei. Leere Plaetze fuellt der
 * Bau, wo er kann: `.pdf` mit einem Platzhalter, Signaturdateien mit einer
 * abgesetzten CMS-Signatur ueber die tatsaechlich beigelegte Bezugsdatei.
 * Was sich nicht erzeugen laesst, bleibt leer und steht in den Befunden.
 */

/**
 * Eine Nachricht, wie der Bau sie braucht (db.sendungQuelle): XML, Anzeigename,
 * hochgeladene Anlagen samt Bytes und die Einbindungen ihrer Plaetze.
 *
 * @typedef {{ id?: string, xml: string, name: string,
 *   anlagen: Array<{ dateiname: string, daten: Buffer }>,
 *   einbindungen?: Array<{ dateiname: string, zielId: string }> }} SendungQuelle
 */

const befund = (regel, dateiname, text) => ({ regel, schwere: 'fehler', dateiname, text });

/**
 * Darf dieser Name als Eintrag ins ZIP? Der Name eines Platzes kommt aus der
 * XML der Nachricht und ist damit frei waehlbar: Pfadanteile (`../x.pdf`,
 * `/etc/x`) wuerden beim Entpacken auf der Empfaengerseite aus dem Zielordner
 * herausfuehren, und ein Platz namens `xjustiz_nachricht.xml` ersetzte die
 * Hauptnachricht durch eine Anlage.
 */
export function zipNameErlaubt(name) {
  return (
    !!name &&
    !/[\\/]/.test(name) &&
    name !== '.' &&
    name !== '..' &&
    name.toLowerCase() !== HAUPTNAME.toLowerCase()
  );
}

/** XML lesen; null, wenn sie nicht wohlgeformt ist (Negativtests sind erlaubt). */
function lesen(xml) {
  try {
    return new DOMParser({ onError: () => {} }).parseFromString(xml, 'application/xml');
  } catch {
    return null;
  }
}

/**
 * Plan der Sendung ohne Bytes zu erzeugen: Plaetze, Quelle je Datei, Befunde.
 * Eingebundene Testnachrichten werden rekursiv aufgeloest — ihre Plaetze und
 * Dateien kommen flach dazu (im Umschlag gibt es keine Ordner), `herkunft`
 * nennt die Nachricht, aus der sie stammen.
 *
 * @param {SendungQuelle} quelle
 * @param {(id: string) => SendungQuelle | null} [laden] Lader eingebundener Nachrichten
 */
export function planen(quelle, laden = () => null) {
  const plaetze = [];
  const dateien = [];
  const ohnePlatz = [];
  const extra = [];
  // Jede eingebundene Nachricht wird nur einmal aufgeloest: liegt sie auf
  // mehreren Plaetzen, braechten ihre Anlagen sonst je Platz dieselben Dateien
  // noch einmal — und ueber mehrere Ebenen waechst der Aufwand exponentiell.
  const aufgeloest = new Set();

  const ebene = (q, besucht, herkunft) => {
    const doc = lesen(q.xml);
    if (!doc)
      extra.push(
        befund(
          'xml-unlesbar',
          herkunft ? q.name : HAUPTNAME,
          'Die XML ist nicht wohlgeformt — ihre Plätze für Anlagen lassen sich nicht lesen.',
        ),
      );
    const eigene = (doc ? plaetzeLesen(doc) : []).map((p) => (herkunft ? { ...p, herkunft } : p));
    for (const p of eigene)
      if (!zipNameErlaubt(p.dateiname))
        extra.push(
          befund(
            'dateiname-unzulaessig',
            p.dateiname,
            'Der Dateiname enthält einen Pfad oder heißt wie die Hauptnachricht — die Datei kommt nicht ins Paket.',
          ),
        );
    const uploads = new Map(q.anlagen.map((a) => [a.dateiname, a.daten]));
    const ziele = new Map();
    for (const e of q.einbindungen ?? []) {
      if (besucht.has(e.zielId)) {
        extra.push(
          befund('zyklus', e.dateiname, 'Die eingebundene Nachricht bindet diese wieder ein.'),
        );
        continue;
      }
      const ziel = laden(e.zielId);
      if (ziel) ziele.set(e.dateiname, ziel);
      else
        extra.push(
          befund(
            'einbindung-fehlt',
            e.dateiname,
            'Die eingebundene Testnachricht gibt es nicht mehr.',
          ),
        );
    }
    plaetze.push(...eigene);
    const geplant = dateienPlanen(eigene, new Set(uploads.keys()), new Set(ziele.keys()));
    for (const d of geplant) {
      const ziel = ziele.get(d.dateiname);
      const daten =
        d.quelle === 'upload'
          ? uploads.get(d.dateiname)
          : d.quelle === 'testnachricht'
            ? Buffer.from(ziel.xml)
            : undefined;
      dateien.push({
        ...d,
        herkunft,
        nachricht: q.name,
        daten,
        kopf: daten?.subarray(0, 16),
        zielId: ziel?.id,
      });
    }
    const namen = new Set(eigene.map((p) => p.dateiname));
    for (const a of q.anlagen)
      if (!namen.has(a.dateiname))
        ohnePlatz.push({ dateiname: a.dateiname, quelle: 'upload', kopf: a.daten.subarray(0, 16) });
    for (const n of ziele.keys())
      if (!namen.has(n)) ohnePlatz.push({ dateiname: n, quelle: 'testnachricht' });
    for (const d of geplant)
      if (d.quelle === 'testnachricht') {
        const ziel = ziele.get(d.dateiname);
        if (ziel.id && aufgeloest.has(ziel.id)) continue;
        if (ziel.id) aufgeloest.add(ziel.id);
        ebene(ziel, new Set([...besucht, ziel.id]), ziel.name);
      }
  };

  ebene(quelle, new Set(quelle.id ? [quelle.id] : []), undefined);
  const befunde = [...extra, ...pruefen({ plaetze, dateien: [...dateien, ...ohnePlatz] })];
  return { plaetze, dateien, befunde };
}

/**
 * Baut das ZIP.
 *
 * @param {SendungQuelle} quelle
 * @param {(id: string) => SendungQuelle | null} [laden]
 * @returns {Promise<{ zip: Buffer, plan: ReturnType<typeof planen> }>}
 */
export async function bauen(quelle, laden) {
  const plan = planen(quelle, laden);
  const bytes = new Map();
  let signierer = null;
  for (const d of plan.dateien) {
    if (bytes.has(d.dateiname)) continue; // doppelter Name: Befund, erste gewinnt
    if (d.daten) bytes.set(d.dateiname, d.daten);
    else if (d.quelle === 'platzhalter')
      bytes.set(d.dateiname, await platzhalterPdf(d.platz, d.nachricht));
    else {
      signierer ??= neuerSignierer();
      bytes.set(d.dateiname, signierer(bytes.get(d.platz.bezugsdateien[0])));
    }
  }
  const zip = new JSZip();
  zip.file(HAUPTNAME, quelle.xml);
  for (const [name, b] of bytes) if (zipNameErlaubt(name)) zip.file(name, b);
  return {
    zip: await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }),
    plan,
  };
}

/**
 * Eine erzeugbare Datei der Hauptnachricht festhalten: das Platzhalter-PDF
 * bzw. die Testsignatur, so wie der Export sie bauen wuerde. Fuer eine
 * Signatur, deren Bezugsdatei selbst nur ein Platzhalter ist, kommt das PDF mit
 * — sonst passte die gespeicherte Signatur nicht zum PDF, das der naechste
 * Export neu erzeugt. Ergebnis: die zu speichernden Dateien, null = auf diesem
 * Platz ist nichts zu erzeugen.
 *
 * @param {SendungQuelle} quelle
 * @param {(id: string) => SendungQuelle | null} laden
 * @param {string} dateiname
 * @returns {Promise<Array<{ dateiname: string, mime: string, daten: Buffer }> | null>}
 */
export async function erzeugen(quelle, laden, dateiname) {
  const plan = planen(quelle, laden);
  const oben = (n) => plan.dateien.find((d) => d.dateiname === n && !d.herkunft);
  const d = oben(dateiname);
  if (d?.quelle === 'platzhalter')
    return [
      { dateiname, mime: 'application/pdf', daten: await platzhalterPdf(d.platz, quelle.name) },
    ];
  if (d?.quelle !== 'signatur') return null;
  const bezug = oben(d.platz.bezugsdateien[0]);
  if (!bezug) return null;
  const out = [];
  let inhalt = bezug.daten;
  if (!inhalt && bezug.quelle === 'platzhalter') {
    inhalt = await platzhalterPdf(bezug.platz, quelle.name);
    out.push({ dateiname: bezug.dateiname, mime: 'application/pdf', daten: inhalt });
  }
  if (!inhalt) return null;
  out.push({
    dateiname,
    mime: 'application/pkcs7-signature',
    daten: neuerSignierer()(inhalt),
  });
  return out;
}

// ── Platzhalter-PDF ───────────────────────────────────────────────────

/** WinAnsi-taugliche Zeichen (Standardschrift); der Rest wird zu „?". */
const latin = (s) =>
  String(s ?? '').replace(
    /[^ -~\u00A0-\u00FF\u201E\u201C\u201D\u201A\u2018\u2019\u2013\u2014\u2026\u20AC]/g,
    '?',
  );

const BESTANDTEIL_TEXT = { '001': 'Original', '002': 'Repräsentat', '003': 'Signaturdatei' };

/** Eine Seite A4 mit dem, was die XML ueber die Datei sagt. */
export async function platzhalterPdf(platz, nachrichtName) {
  const pdf = await PDFDocument.create();
  pdf.setTitle(latin(platz.dokument?.anzeigename ?? platz.dateiname));
  pdf.setProducer('XJustiz Pfadfinder');
  const page = pdf.addPage([595.28, 841.89]);
  const fett = await pdf.embedFont(StandardFonts.HelveticaBold);
  const normal = await pdf.embedFont(StandardFonts.Helvetica);
  const grau = rgb(0.4, 0.4, 0.4);
  let y = 770;
  const zeile = (txt, font = normal, size = 11, color = rgb(0, 0, 0)) => {
    page.drawText(latin(txt), { x: 60, y, size, font, color, maxWidth: 475 });
    y -= size * 1.8;
  };
  zeile('TESTDOKUMENT – nicht für den Rechtsverkehr', fett, 10, rgb(0.7, 0.1, 0.1));
  y -= 10;
  const dok = platz.dokument ?? {};
  zeile(dok.anzeigename || (dok.nummer ? `Dokument ${dok.nummer}` : 'Dokument'), fett, 20);
  y -= 6;
  const angaben = [
    ['Dateiname', platz.dateiname],
    [
      'Bestandteil',
      platz.bestandteil && `${platz.bestandteil} ${BESTANDTEIL_TEXT[platz.bestandteil] ?? ''}`,
    ],
    ['Dokumententyp (Code)', dok.dokumententyp],
    ['Nummer im Container', dok.nummer],
    ['Dokument-ID', dok.id],
    ['Testnachricht', nachrichtName],
  ];
  for (const [k, v] of angaben) if (v) zeile(`${k}: ${v}`);
  y -= 10;
  zeile(
    'Platzhalter, erzeugt vom XJustiz Pfadfinder beim Export der Testsendung.',
    normal,
    9,
    grau,
  );
  return Buffer.from(await pdf.save());
}

// ── Signatur ──────────────────────────────────────────────────────────

/**
 * Ein Signierer mit frischem, selbst signiertem Schluessel (ein Schluessel je
 * Export). Das RSA-Paar erzeugt node:crypto — forge in reinem JS braucht auf
 * dem Pi dafuer Sekunden. Ergebnis je Aufruf: abgesetzte CMS-SignedData (DER)
 * mit contentType, messageDigest und signingTime. Mathematisch gueltig,
 * Zertifikat ohne Vertrauenskette.
 */
export function neuerSignierer() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const key = forge.pki.privateKeyFromPem(privateKey.export({ type: 'pkcs1', format: 'pem' }));
  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.publicKeyFromPem(publicKey.export({ type: 'spki', format: 'pem' }));
  cert.serialNumber = '01' + randomBytes(15).toString('hex');
  cert.validity.notBefore = new Date();
  cert.validity.notAfter = new Date(Date.now() + 365 * 24 * 3600 * 1000);
  const name = [
    { name: 'commonName', value: 'TEST - nicht fuer den Rechtsverkehr' },
    { name: 'organizationName', value: 'XJustiz Pfadfinder (Testsignatur)' },
  ];
  cert.setSubject(name);
  cert.setIssuer(name);
  cert.sign(key, forge.md.sha256.create());

  return (inhalt) => {
    const p7 = forge.pkcs7.createSignedData();
    p7.content = forge.util.createBuffer(Buffer.from(inhalt).toString('binary'));
    p7.addCertificate(cert);
    p7.addSigner({
      key,
      certificate: cert,
      digestAlgorithm: forge.pki.oids.sha256,
      authenticatedAttributes: [
        { type: forge.pki.oids.contentType, value: forge.pki.oids.data },
        { type: forge.pki.oids.messageDigest },
        { type: forge.pki.oids.signingTime, value: new Date() },
      ],
    });
    p7.sign({ detached: true });
    return Buffer.from(forge.asn1.toDer(p7.toAsn1()).getBytes(), 'binary');
  };
}
