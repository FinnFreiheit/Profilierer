/**
 * Vorschau einer Datei der Testsendung — was laesst sich im Browser zeigen?
 * Rein und ohne DOM, damit die Entscheidung testbar bleibt; das Laden und die
 * Anzeige liegen bei `AnlagenVorschauService` und dem Vorschau-Dialog.
 */

/**
 * - `pdf`: eingebettet (Objekt-URL im iframe)
 * - `bild`: als `<img>` (PNG/JPEG/GIF; TIFF kann der Browser nicht)
 * - `xml`: als Text mit Hervorhebung
 * - `text`: als schlichter Text
 * - `binaer`: nur Kenndaten (Signaturen, TIFF, Unbekanntes)
 */
export type VorschauArt = 'pdf' | 'bild' | 'xml' | 'text' | 'binaer';

const BILD = new Set(['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp']);
const TEXT = new Set(['txt', 'csv', 'json']);

/** Endung (klein, ohne Punkt) oder ''. */
export function endung(dateiname: string): string {
  const i = dateiname.lastIndexOf('.');
  return i < 0 ? '' : dateiname.slice(i + 1).toLowerCase();
}

/**
 * Die Art der Vorschau. Die Endung des Platzes entscheidet vor dem MIME-Typ —
 * der Platzname ist verbindlich (ADR 0024), der MIME-Typ kommt vom Browser
 * des Hochladenden und ist oft nur `application/octet-stream`.
 */
export function vorschauArt(dateiname: string, mime?: string | null): VorschauArt {
  const e = endung(dateiname);
  if (e === 'pdf') return 'pdf';
  if (e === 'xml') return 'xml';
  if (BILD.has(e)) return 'bild';
  if (TEXT.has(e)) return 'text';
  const m = (mime ?? '').toLowerCase();
  if (m === 'application/pdf') return 'pdf';
  if (m.endsWith('/xml') || m.endsWith('+xml')) return 'xml';
  if (m.startsWith('image/') && m !== 'image/tiff') return 'bild';
  if (m.startsWith('text/')) return 'text';
  return 'binaer';
}

/** Rasterbilder, die der Browser als eigenes Dokument gefahrlos zeigt. */
const RASTER: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};
const RASTER_TYPEN = new Set(Object.values(RASTER));

/**
 * Der Medientyp, unter dem die Vorschau eine Datei als Objekt-URL anbietet.
 *
 * Nie der Typ, den der Hochladende mitgeschickt hat: eine Objekt-URL gehoert
 * zur Herkunft der Anwendung, und ein als `text/html` abgelegtes „Bild" liefe
 * beim Oeffnen in einem eigenen Tab als Seite der Anwendung — mit Zugriff auf
 * den dort gemerkten Schluessel der Abnahme-Rolle. Deshalb eine feste Tabelle;
 * alles Unbekannte wird zu `application/octet-stream`.
 */
export function vorschauTyp(art: VorschauArt, dateiname: string, mime?: string | null): string {
  if (art === 'pdf') return 'application/pdf';
  if (art !== 'bild') return 'application/octet-stream';
  const e = endung(dateiname);
  if (RASTER[e]) return RASTER[e];
  const m = (mime ?? '').toLowerCase();
  if (e === 'svg' || m === 'image/svg+xml') return 'image/svg+xml';
  return RASTER_TYPEN.has(m) ? m : 'application/octet-stream';
}

/**
 * Darf die Objekt-URL als eigenes Dokument geoeffnet werden („Neuer Tab")?
 * PDF und Rasterbilder ja. SVG nicht: im `<img>` ist es ein Bild, als eigenes
 * Dokument fuehrt es eingebettete Skripte aus.
 */
export function eigenesDokumentErlaubt(typ: string): boolean {
  return typ === 'application/pdf' || RASTER_TYPEN.has(typ);
}

/**
 * Bytes als Text lesen — mit der Kodierung, die die XML-Deklaration nennt
 * (XJustiz-Nachrichten sind UTF-8, Altbestand gelegentlich ISO-8859-1).
 * Unbekannte Kodierungen fallen auf UTF-8 zurueck.
 */
export function alsText(bytes: Uint8Array): string {
  const kopf = new TextDecoder('latin1').decode(bytes.subarray(0, 200));
  const kod = /^\s*<\?xml[^>]*encoding\s*=\s*["']([\w.:-]+)["']/i.exec(kopf)?.[1] ?? 'utf-8';
  try {
    return new TextDecoder(kod).decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

/** Byte-Groesse lesbar: 980 B, 12,3 KB, 1,2 MB. */
export function groesseText(n: number): string {
  if (n < 1024) return `${n} B`;
  const kb = n / 1024;
  if (kb < 1024) return `${kb.toFixed(1).replace('.', ',')} KB`;
  return `${(kb / 1024).toFixed(1).replace('.', ',')} MB`;
}
