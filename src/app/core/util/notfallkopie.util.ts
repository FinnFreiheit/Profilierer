/**
 * Was die beiden Autosave-Naehte (Profilierung, Testnachricht) ueber eine
 * Notfallkopie wissen muessen, um sie spaeter gefahrlos nachzutragen.
 */
export interface NotfallStand {
  /** Zeitpunkt der Kopie (Uhr des Browsers). */
  ts: number;
  /**
   * `aktualisiert` des Eintrags, auf dem die Kopie aufsetzt — der letzte Stand,
   * den dieser Browser vom Server kannte. `null`: der Eintrag war unbekannt.
   * Fehlt bei Kopien aus der Zeit vor dieser Angabe.
   */
  basis?: number | null;
}

/**
 * `nachtragen`: die Kopie darf den Eintrag ueberschreiben.
 * `abzweigen`: der Eintrag hat sich seither geaendert oder ist weg — die Kopie
 * wird als eigener Eintrag abgelegt, damit keiner der beiden Staende verloren
 * geht.
 */
export type NachtragUrteil = 'nachtragen' | 'abzweigen';

/**
 * Entscheidet, wie eine Notfallkopie nachgetragen wird.
 *
 * Verglichen wird, wo es geht, der Server-Zeitstempel mit sich selbst (`basis`
 * gegen den aktuellen): das haengt an keiner Uhr. Nur fuer Altkopien ohne
 * `basis` bleibt der Vergleich der Browser-Uhr mit der des Servers.
 *
 * @param serverAktualisiert `aktualisiert` des Eintrags laut frischem Index;
 *   `undefined`, wenn es den Eintrag nicht mehr gibt.
 */
export function nachtragUrteil(
  kopie: NotfallStand,
  serverAktualisiert: number | undefined,
): NachtragUrteil {
  // Geloescht heisst geloescht: ein Nachtrag unter der alten id legte den
  // Eintrag ungefragt wieder an.
  if (serverAktualisiert === undefined) return 'abzweigen';
  if (kopie.basis !== undefined)
    return kopie.basis === serverAktualisiert ? 'nachtragen' : 'abzweigen';
  return serverAktualisiert <= kopie.ts ? 'nachtragen' : 'abzweigen';
}

/**
 * Hat der Server die Anfrage **abgewiesen** (4xx) — im Unterschied zu einem
 * Ausfall? Eine Abweisung aendert sich durch Wiederholen nicht: der Eintrag
 * ist inzwischen abgenommen (403) oder geloescht (404).
 */
export function istAbweisung(e: unknown): boolean {
  // Duck-Typing auf `BackendFehler.status` — die Utils kennen die Dienste nicht.
  const status = (e as { status?: unknown } | null)?.status;
  return typeof status === 'number' && status >= 400 && status < 500;
}

/** Namenszusatz eines abgezweigten Eintrags: "(Notfallkopie 18.12. 14:05)". */
export function notfallZusatz(ts: number): string {
  const d = new Date(ts);
  const zwei = (n: number): string => String(n).padStart(2, '0');
  return `(Notfallkopie ${zwei(d.getDate())}.${zwei(d.getMonth() + 1)}. ${zwei(d.getHours())}:${zwei(d.getMinutes())})`;
}

/** Alle localStorage-Schluessel unter einem Prefix; gesperrter Speicher → leer. */
export function notfallSchluessel(prefix: string): string[] {
  const keys: string[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(prefix)) keys.push(k);
    }
  } catch {
    return [];
  }
  return keys;
}
