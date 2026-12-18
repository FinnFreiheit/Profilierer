import express from 'express';
import { agAuth } from './auth.js';
import { profilesRouter } from './routes/profiles.js';
import { testmessagesRouter } from './routes/testmessages.js';
import { projekteRouter } from './routes/projekte.js';
import { schemasRouter } from './routes/schemas.js';
import { kennzahlenRouter } from './routes/kennzahlen.js';
import { errorMiddleware } from './log.js';
import { nutzungZaehler } from './nutzung.js';

/**
 * Montiert die komplette REST-API (Profil-Bibliothek, Testdaten-Speicher,
 * Projekte, Schemaquellen, Kennzahlen, Login-Pruefung) unter /api in eine Express-App — von index.js
 * (Produktionsserver mit SPA/Proxy) und den HTTP-Tests gemeinsam genutzt.
 *
 * `nutzung: false` schaltet die Zaehlung ab (Tests, die keine Zeilen erzeugen
 * sollen). Sie haengt hier und nicht in index.js, damit die HTTP-Tests sie
 * ueberhaupt erreichen; der Zaehler liegt danach als app.locals.nutzung bereit
 * (flush() macht Tests deterministisch, ohne auf den Timer zu warten).
 */
/** Pfad eines Anlagen-Uploads (PUT), siehe routes/testmessages.js. */
const ANLAGEN_UPLOAD = /^\/api\/testmessages\/[^/]+\/anlagen\/[^/]+$/;

export function createApp(db, { agKey, nutzung = true } = {}) {
  const auth = agAuth(agKey);
  const app = express();
  app.disable('x-powered-by');

  // Vor express.json: so zaehlen Parse-Fehler (400) mit, und die gemessene
  // Dauer enthaelt das Einlesen des Bodys.
  const zaehler = nutzung ? nutzungZaehler(db) : null;
  if (zaehler) app.use(zaehler.middleware);
  app.locals.nutzung = zaehler;

  // Antworten der API sind Daten, keine Seiten. Ohne diese Koepfe fuehrte der
  // Browser ein in eine Testnachricht eingebettetes Skript aus, sobald jemand
  // deren XML-Adresse direkt oeffnet — in der Herkunft der Anwendung und damit
  // mit Zugriff auf den dort gemerkten Schluessel der Abnahme-Rolle.
  app.use('/api', (_req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Security-Policy', "sandbox; default-src 'none'");
    next();
  });

  // Zustand fuer die Ueberwachung: Prozess laeuft, Datenbank antwortet. Zaehlt
  // nicht in den Nutzungszahlen (nutzung.js).
  app.get('/api/health', (_req, res) => {
    try {
      db.bereit();
      res.json({ ok: true });
    } catch (e) {
      console.error('[xjp] Zustandspruefung: Datenbank antwortet nicht:', e);
      res.status(503).json({ ok: false });
    }
  });

  // Grosse Profil-Dokumente: elemente/auspraegungen-Maps sprengen das 100-kB-Default.
  // Anlagen gehen am JSON-Parser vorbei: ihre Route liest die Bytes selbst
  // (express.raw), und eine hochgeladene .json-Datei kaeme sonst als Objekt an.
  const json = express.json({ limit: '25mb' });
  app.use((req, res, next) => (ANLAGEN_UPLOAD.test(req.path) ? next() : json(req, res, next)));

  // Login-Pruefung: validiert den Schluessel und meldet, ob die AG-Rolle auf
  // dieser Instanz ueberhaupt konfiguriert ist (Tippfehler vs. Konfiguration).
  app.post('/api/login', (req, res) => {
    res.json({ konfiguriert: auth.konfiguriert, ok: auth.pruefe(req.body?.key ?? '') });
  });

  app.use('/api', profilesRouter(db, auth));
  app.use('/api', testmessagesRouter(db, auth));
  app.use('/api', projekteRouter(db));
  app.use('/api', schemasRouter(db));
  app.use('/api', kennzahlenRouter(db, auth));

  // Zentrale Error-Middleware (Stack auf die Konsole, JSON-Antwort).
  app.use(errorMiddleware);
  return app;
}
