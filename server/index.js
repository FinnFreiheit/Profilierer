import express from 'express';
import { createProxyMiddleware } from 'http-proxy-middleware';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { existsSync } from 'node:fs';
import { Agent as HttpsAgent } from 'node:https';
import { openDb } from './db.js';
import { createApp } from './app.js';
import { errorMiddleware, requestFehlerLog } from './log.js';

/**
 * Same-origin-Vollstack-Server: liefert die gebaute SPA, die REST-API unter
 * `/api` und proxied `/xrep-api` an XRepository (ersetzt den ng-serve-Dev-Proxy
 * im Produktivbetrieb). Offener Einzelnutzer-Charakter; einzig abgenommene
 * Objekte sind serverseitig geschuetzt (AG-Schluessel via XJP_AG_KEY, siehe
 * app.js/auth.js) — Grundabsicherung weiterhin ueber Netz/Reverse-Proxy.
 */
const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = portAus(process.env.XJP_PORT);
// Bind-Adresse: hinter einem Reverse-Proxy auf 127.0.0.1 einschraenken,
// damit der Node-Prozess nicht direkt aus dem Netz erreichbar ist.
const HOST = process.env.XJP_HOST || '';
const DB_PATH = process.env.XJP_DB || join(__dirname, 'data', 'profiles.db');
const DIST = join(__dirname, '..', 'dist', 'xjustiz-profilierer', 'browser');

/**
 * Port aus der Umgebung. Ein unlesbarer Wert beendet den Start mit einer klaren
 * Meldung, statt stumm auf 3001 zu fallen — etwa `XJP_PORT=8080 # Kommentar` in
 * einer systemd-Umgebungsdatei, die Kommentare am Zeilenende nicht entfernt.
 */
function portAus(wert) {
  if (wert === undefined || wert === '') return 3001;
  const n = Number(wert);
  if (Number.isInteger(n) && n >= 1 && n <= 65535) return n;
  console.error(`[xjp] XJP_PORT="${wert}" ist kein Port (1 bis 65535) — Start abgebrochen.`);
  process.exit(1);
}

const db = openDb(DB_PATH);
const app = express();
app.disable('x-powered-by');

// Fehler-Antworten (Status >= 400) knapp auf der Konsole mitloggen — vor
// express.json, damit auch Body-Parse-Fehler erfasst werden.
app.use(requestFehlerLog);

// REST-API (Profil-Bibliothek, Testdaten, Kennzahlen, Login) — gemeinsame Fabrik mit den Tests.
const api = createApp(db, { agKey: process.env.XJP_AG_KEY });
app.use(api);

// Nutzungszahlen: einmal beim Start verdichten (faengt Instanzen ab, die
// tagelang standen; danach uebernimmt der Tageswechsel im Zaehler-Timer) und
// beim Herunterfahren den Puffer noch wegschreiben.
api.locals.nutzung?.verdichteBeiTageswechsel();
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    api.locals.nutzung?.flush();
    db.close();
    process.exit(0);
  });
}

// Ausgehender HTTP-Proxy (Rechenzentrum ohne direkten Weg ins Internet): ist
// HTTPS_PROXY gesetzt, laufen beide Durchreichen darueber; NO_PROXY nimmt Ziele
// aus. Ohne eigenen Agenten oeffnet http-proxy je Anfrage eine Direktverbindung
// und uebergeht die Variablen — auch mit NODE_USE_ENV_PROXY. Die Agent-Option
// `proxyEnv` kennt Node erst ab 22.21 bzw. 24.5; aeltere Staende ignorieren sie.
const AUSGEHEND = ausgehenderAgent();

// Antwortet das Ziel nicht (Firewall verwirft die Pakete), endet der Abruf
// nach dieser Zeit mit 504, statt bis zum TCP-Timeout des Systems zu haengen.
const DURCHREICHE_ZEITGRENZE = 60_000;

function ausgehenderAgent() {
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy;
  if (!proxy) return {};
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (!(major > 24 || (major === 24 && minor >= 5) || (major === 22 && minor >= 21))) {
    console.warn(
      `[xjp] HTTPS_PROXY ist gesetzt, aber Node ${process.versions.node} kann ihn nicht nutzen ` +
        '(noetig: 22.21 oder 24.5) — die Durchreichen gehen direkt.',
    );
    return {};
  }
  let ziel = 'Proxy';
  try {
    // Nur Rechner und Port: die Adresse kann Zugangsdaten enthalten.
    ziel = new URL(proxy).host;
  } catch {
    /* unlesbare Adresse: Node meldet sie beim ersten Abruf selbst */
  }
  console.log(`[xjp] Durchreichen laufen ueber den ausgehenden Proxy ${ziel}`);
  return { agent: new HttpsAgent({ keepAlive: true, proxyEnv: process.env }) };
}

// XRepository-Proxy (same-origin, loest den Produktions-Proxy-Bedarf).
app.use(
  '/xrep-api',
  createProxyMiddleware({
    target: 'https://www.xrepository.de/api',
    changeOrigin: true,
    pathRewrite: { '^/xrep-api': '' },
    headers: { 'User-Agent': 'XJustiz-Profilierer (Server-Proxy)' },
    proxyTimeout: DURCHREICHE_ZEITGRENZE,
    ...AUSGEHEND,
  }),
);

// xjustiz.de-Proxy: Versionsseite und Schema-ZIPs (xjustiz.de sendet keine
// CORS-Header, siehe RemoteSchemaService).
app.use(
  '/xjustiz-api',
  createProxyMiddleware({
    target: 'https://xjustiz.justiz.de',
    changeOrigin: true,
    pathRewrite: { '^/xjustiz-api': '' },
    headers: { 'User-Agent': 'XJustiz-Profilierer (Server-Proxy)' },
    proxyTimeout: DURCHREICHE_ZEITGRENZE,
    ...AUSGEHEND,
  }),
);

// Statische SPA + SPA-Catch-all (nur wenn gebaut vorhanden).
if (existsSync(DIST)) {
  app.use(express.static(DIST));
  app.get('*', (req, res, next) => {
    if (
      req.path.startsWith('/api') ||
      req.path.startsWith('/xrep-api') ||
      req.path.startsWith('/xjustiz-api')
    )
      return next();
    res.sendFile(join(DIST, 'index.html'));
  });
} else {
  console.warn(`[xjp] SPA-Build nicht gefunden unter ${DIST} — nur API/Proxy aktiv (dev).`);
}

// Zentrale Error-Middleware (Stack auf die Konsole, JSON-Antwort) — als letzte.
app.use(errorMiddleware);

const onListen = () => {
  // Ohne XJP_HOST lauscht der Prozess auf allen Schnittstellen — das soll die
  // Startzeile auch sagen.
  console.log(`[xjp] Server auf http://${HOST || '*'}:${PORT}  (DB: ${DB_PATH})`);
};
if (HOST) app.listen(PORT, HOST, onListen);
else app.listen(PORT, onListen);
