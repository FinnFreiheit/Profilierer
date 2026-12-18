import { Injectable, effect, inject } from '@angular/core';
import { XsdDoc } from '../../models/xsd-index.model';
import { Hinweis, ProfileDoc } from '../../models/profile.model';
import { StateService } from './state.service';
import { XsdParserService } from './xsd-parser.service';
import { NavService } from './nav.service';
import { ToastService } from './toast.service';
import { LoggerService } from './logger.service';
import { ProfileStoreService } from './profile-store.service';
import { DownloadService } from './download.service';
import { BundledSchemaService } from './bundled-schema.service';
import { UiSettingsService } from './ui-settings.service';
import { BundledVersion } from '../../models/schema-bundle.model';
import { RolleService } from './rolle.service';
import { HinweisStoreService } from './hinweis-store.service';
import { GuidedService } from './guided.service';
import { TestmessageAutosaveService } from './testmessage-autosave.service';
import { hinweiseAusDatei } from '../util/hinweis.util';
import {
  NotfallStand,
  istAbweisung,
  nachtragUrteil,
  notfallSchluessel,
  notfallZusatz,
} from '../util/notfallkopie.util';
import { defaultStatuses, newProfile } from '../profile-defaults';

/**
 * Vorgaben aus dem Wizard „Neue Profilierung": Nachricht und Angaben stehen
 * fest, bevor der Bibliothekseintrag entsteht.
 */
export interface NeuesProfil {
  /** Voller Name der Nachricht im geladenen Schema-Index. */
  nachricht: string;
  /** Titel der Profilierung (Name des Bibliothekseintrags). */
  name: string;
  autor: string;
  beschreibung?: string;
}

/** localStorage-Prefix der Notfallkopien (Backend beim Autosave nicht erreichbar). */
const NOTFALL_PREFIX = 'xjp.notfall.';
/** Abstand der Nachtrag-Versuche, solange Kopien liegen und das Backend fehlt. */
const NACHTRAG_WIEDERHOLUNG_MS = 30_000;

/** Nutzlast einer Notfallkopie im localStorage. */
interface Notfallkopie extends NotfallStand {
  doc: ProfileDoc;
}

/**
 * Laden von XSD-Ordnern, Profil-Persistenz und Autosave. Portiert aus
 * Profilierer.html (Funktionsgruppe G, Z.1471-1502 + 1746-1823).
 *
 * Autosave und manuelles Speichern arbeiten gegen die Profil-Bibliothek
 * (ProfileStoreService): der Autosave schreibt fortlaufend in den aktiven
 * Bibliothekseintrag (state.activeProfileId), nicht mehr in einen anonymen Slot.
 *
 * Datenverlust-Schutz bei Backend-Ausfall: Schlaegt der Autosave fehl, wird der
 * Stand als **Notfallkopie** im localStorage gehalten und der Autosave alle 5 s
 * wiederholt; die Toolbar zeigt einen dauerhaften Warnhinweis. Beim naechsten
 * App-Start (oder sobald das Backend wieder antwortet) werden Notfallkopien
 * automatisch ans Backend nachgetragen. Zusaetzlich warnt der Browser beim
 * Verlassen der Seite, solange Aenderungen nicht gesichert sind.
 *
 * Eine Notfallkopie ueberschreibt nie blind: sie traegt den Server-Stand, auf
 * dem sie aufsetzt (`basis`). Hat sich der Eintrag seither geaendert oder ist
 * er geloescht, wird sie als eigene Profilierung abgelegt (`nachtragUrteil`).
 * Und sie geht nicht unter: vor dem Oeffnen einer Profilierung wird ihre Kopie
 * nachgetragen, und geloescht wird eine Kopie nur von der Sitzung, die sie
 * geschrieben hat — deren naechster Erfolg enthaelt ihren Stand.
 */
@Injectable({ providedIn: 'root' })
export class PersistenceService {
  private readonly state = inject(StateService);
  private readonly parser = inject(XsdParserService);
  private readonly nav = inject(NavService);
  private readonly toast = inject(ToastService);
  private readonly log = inject(LoggerService);
  private readonly store = inject(ProfileStoreService);
  private readonly dl = inject(DownloadService);
  private readonly bundled = inject(BundledSchemaService);
  private readonly rolle = inject(RolleService);
  private readonly hinweise = inject(HinweisStoreService);
  private readonly guided = inject(GuidedService);
  private readonly ui = inject(UiSettingsService);

  /**
   * Zuletzt aktive Datenbasis (`BundledVersion.dir`) — der naechste Start kommt
   * dorthin zurueck (App.ngOnInit). Leerer String: keine Wahl, es gilt die
   * Standardversion des Manifests. Ein eigener XSD-Ordner loescht den Eintrag
   * (App.onXsdFiles), denn den kann der Start nicht wiederholen.
   */
  readonly zuletztAktiveDatenbasis = this.ui.text('datenbasis');
  /**
   * Der Autosave des Nachrichten-Modus (#105) — eigene Naht, hier nur, um
   * beim Wechsel in ein Profil den offenen Nachrichtenstand zu sichern.
   */
  private readonly msgAutosave = inject(TestmessageAutosaveService);

  private autosaveTimer: ReturnType<typeof setTimeout> | null = null;
  /** Verhindert parallele Upserts (Reihenfolge/Lost-Update-Schutz). */
  private autosaveInFlight = false;
  /** Waehrend eines laufenden Upserts eingegangene Aenderung → danach nachziehen. */
  private autosavePending = false;
  /** Fehler-Toast nur einmal pro Ausfall zeigen (nicht bei jedem 800-ms-Tick). */
  private autosaveErrorShown = false;
  /** Letzter Autosave fehlgeschlagen (Backend-Ausfall laeuft). */
  private autosaveFehlgeschlagen = false;
  /**
   * id, fuer die **diese Sitzung** eine Notfallkopie geschrieben hat. Nur die
   * darf der naechste erfolgreiche Autosave wegraeumen: er schreibt die
   * Fortsetzung genau dieses Stands. Eine Kopie aus einer frueheren Sitzung
   * enthaelt dagegen Aenderungen, die der offene Stand nicht kennt.
   */
  private eigeneKopie: string | null = null;
  /** Nachtrag-Laeufe nacheinander, nie nebeneinander (keine doppelten Schreibungen). */
  private nachtragKette: Promise<void> = Promise.resolve();
  private nachtragTimer: ReturnType<typeof setTimeout> | null = null;
  /** "Backend nicht erreichbar"-Toast des Nachtrags nur einmal je Ausfall. */
  private nachtragGemeldet = false;
  /**
   * Laufender Upsert als Promise — flushAutosave wartet auch darauf, damit
   * z. B. "Version anlegen" nicht den Stand von vor ~1 s einfriert.
   */
  private laufenderUpsert: Promise<void> | null = null;
  /**
   * Zuletzt bekannter Punktestand des aktiven Profils — aus dem geladenen
   * Dokument bzw. der letzten eigenen Zaehlung. Rueckfallwert von
   * `punkteStand()`; bewusst ein Feld und kein Signal, damit das Merken den
   * Autosave-Effekt nicht erneut ausloest.
   */
  private letzterPunktestand: { x: number; y: number } | null = null;

  constructor() {
    // Autosave: bei jeder Profil-/Nachrichtenaenderung debounced in den aktiven
    // Bibliothekseintrag sichern (scheduleAutosave, Z.1471). Der Effekt liest
    // nur — geschrieben (async) wird ausserhalb der Effekt-Ausfuehrung in autosaveNow.
    effect(() => {
      this.state.profileDoc();
      const msg = this.state.msgName();
      const id = this.state.activeProfileId();
      // Abnahme-Schreibschutz (Rolle Extern): nichts sichern — der Server
      // wiese den Upsert mit 403 ab; zum Weiterarbeiten dupliziert man.
      if (this.state.abnahmeSchreibschutz()) return;
      if (!msg || !id) return;
      if (this.autosaveTimer) clearTimeout(this.autosaveTimer);
      this.autosaveTimer = setTimeout(() => {
        this.autosaveTimer = null;
        void this.autosaveNow();
      }, 800);
    });
    // Rollenwechsel bei offenem, abgenommenem Profil: Schreibschutz nachziehen —
    // AG-Anmeldung entsperrt den Editor, Abmelden sperrt ihn wieder.
    effect(() => {
      const ag = this.rolle.agAktiv();
      const id = this.state.activeProfileId();
      if (!id) return;
      const entry = this.store.entries().find((e) => e.id === id);
      if (!entry?.abgenommen) return;
      const schutz = !ag;
      if (schutz === this.state.abnahmeSchreibschutz()) return;
      this.state.abnahmeSchreibschutz.set(schutz);
      this.state.readOnly.set(schutz);
      this.state.autosaveInfo.set(schutz ? 'von der BLK-AG freigegeben — schreibgeschützt' : '');
    });
    // Hinweise folgen dem offenen Profil: sie liegen in eigener Ablage (ADR 0014)
    // und laufen nicht ueber den Autosave. Ein Profilwechsel laedt sie nach, das
    // Verlassen des Editors (Nachrichten-Modus, Dashboard) leert sie.
    effect(() => {
      void this.hinweise.lade(this.state.activeProfileId());
    });
    // Notfallkopien frueherer Sitzungen ans Backend nachtragen (best effort).
    void this.flushNotfallkopien();
    // Browser-Warnung, solange Aenderungen noch nicht im Backend gesichert sind.
    window.addEventListener('beforeunload', (e) => {
      if (this.ungesichert()) e.preventDefault();
    });
  }

  /** Stehen Aenderungen aus, die das Backend noch nicht hat? */
  private ungesichert(): boolean {
    return (
      this.autosaveTimer !== null ||
      this.autosaveInFlight ||
      this.autosavePending ||
      this.autosaveFehlgeschlagen
    );
  }

  // ── Notfallkopien (Backend-Ausfall) ─────────────────────────────────

  /** Notfallkopie schreiben; localStorage-Fehler (Quota o. ae.) bewusst schlucken. */
  private schreibeNotfallkopie(id: string, doc: ProfileDoc): void {
    try {
      const kopie: Notfallkopie = { doc, ts: Date.now(), basis: this.serverStand(id) ?? null };
      localStorage.setItem(NOTFALL_PREFIX + id, JSON.stringify(kopie));
      this.eigeneKopie = id;
    } catch {
      /* volle/gesperrte Storage: der 5-s-Retry bleibt die einzige Sicherung */
    }
  }

  /** `aktualisiert` des Eintrags laut Index; `undefined`, wenn es ihn nicht gibt. */
  private serverStand(id: string): number | undefined {
    return this.store.entries().find((e) => e.id === id)?.aktualisiert;
  }

  private loescheNotfallkopie(id: string): void {
    if (this.eigeneKopie === id) this.eigeneKopie = null;
    try {
      localStorage.removeItem(NOTFALL_PREFIX + id);
    } catch {
      /* ignorieren */
    }
  }

  /**
   * Vorhandene Notfallkopien ans Backend nachtragen (App-Start, vor dem
   * Oeffnen einer Profilierung, sobald das Backend wieder antwortet). Bleibt
   * das Backend weg, bleiben die Kopien liegen und der Nachtrag wiederholt sich.
   *
   * @param nur Nur die Kopie dieser id — der Weg vor dem Oeffnen. Ohne Angabe
   *   alle ausser der gerade offenen Profilierung: deren Stand schreibt der
   *   Autosave, ein Nachtrag daneben koennte ihn mit dem aelteren ueberholen.
   */
  flushNotfallkopien(nur?: string): Promise<void> {
    const lauf = this.nachtragKette.then(() => this.nachtragLauf(nur));
    this.nachtragKette = lauf.catch((e) =>
      this.log.warn('Persistenz', 'Nachtrag der Notfallkopien fehlgeschlagen', e),
    );
    return this.nachtragKette;
  }

  private async nachtragLauf(nur?: string): Promise<void> {
    const offen = (): string[] => notfallSchluessel(NOTFALL_PREFIX);
    const aktiv = this.state.activeProfileId();
    const keys = offen().filter((k) => {
      const id = k.slice(NOTFALL_PREFIX.length);
      return nur !== undefined ? id === nur : id !== aktiv;
    });
    if (!keys.length) {
      if (!offen().length) this.nachtragGemeldet = false;
      return;
    }
    // Frischer Index: das Urteil haengt am Stand des Servers, nicht an dem,
    // was dieser Browser zuletzt gesehen hat.
    try {
      await this.store.refresh();
    } catch (e) {
      this.log.warn('Persistenz', 'Notfallkopien nicht nachtragbar — Backend nicht erreichbar', e);
      this.nachtragSpaeter();
      return;
    }
    let nachgetragen = 0;
    const abgezweigt: string[] = [];
    let ausfall = false;
    for (const k of keys) {
      const id = k.slice(NOTFALL_PREFIX.length);
      let kopie: Notfallkopie;
      try {
        kopie = JSON.parse(localStorage.getItem(k) ?? '') as Notfallkopie;
        if (!kopie?.doc?.meta) throw new Error('kein Profil-Dokument');
      } catch (e) {
        // Nicht lesbar ist nicht nachtragbar — liegen lassen hiesse, bei jedem
        // Start erneut daran zu scheitern.
        this.log.warn('Persistenz', `Notfallkopie ${k} ist unlesbar und wird verworfen`, e);
        this.loescheNotfallkopie(id);
        continue;
      }
      try {
        let urteil = nachtragUrteil(kopie, this.serverStand(id));
        if (urteil === 'nachtragen') {
          try {
            await this.store.upsert(id, kopie.doc);
            nachgetragen++;
          } catch (e) {
            // Abgewiesen (inzwischen abgenommen): unter der alten id geht es
            // nicht mehr, der Stand soll trotzdem nicht verloren gehen.
            if (!istAbweisung(e)) throw e;
            urteil = 'abzweigen';
          }
        }
        if (urteil === 'abzweigen') {
          const name = `${kopie.doc.meta.name || 'Profilierung'} ${notfallZusatz(kopie.ts)}`;
          await this.store.create({ ...kopie.doc, meta: { ...kopie.doc.meta, name } });
          abgezweigt.push(name);
        }
        this.loescheNotfallkopie(id);
      } catch (e) {
        // Backend (wieder) weg oder Anlegen abgewiesen → Kopie behalten.
        if (!istAbweisung(e)) ausfall = true;
        this.log.warn('Persistenz', `Notfallkopie ${k} konnte nicht nachgetragen werden`, e);
      }
    }
    if (nachgetragen)
      this.toast.show(
        nachgetragen === 1
          ? 'Eine lokal zwischengespeicherte Profilierung wurde ans Backend nachgetragen.'
          : `${nachgetragen} lokal zwischengespeicherte Profilierungen wurden ans Backend nachgetragen.`,
      );
    for (const name of abgezweigt)
      this.toast.show(
        `Eine lokale Notfallkopie passte nicht mehr zum Stand im Backend — sie liegt als „${name}" in der Übersicht.`,
      );
    if (ausfall) this.nachtragSpaeter();
    else if (!offen().length) this.nachtragGemeldet = false;
  }

  /** Backend fehlt: einmal melden und den Nachtrag wiederholen, bis er gelingt. */
  private nachtragSpaeter(): void {
    if (!this.nachtragGemeldet) {
      this.nachtragGemeldet = true;
      this.toast.show(
        'Lokale Notfallkopie vorhanden — Backend nicht erreichbar, Nachtrag folgt automatisch.',
      );
    }
    if (this.nachtragTimer) return;
    this.nachtragTimer = setTimeout(() => {
      this.nachtragTimer = null;
      void this.flushNotfallkopien();
    }, NACHTRAG_WIEDERHOLUNG_MS);
  }

  /** loadXsdFiles (Z.1746-1768). */
  async loadXsdFiles(files: FileList | File[]): Promise<number> {
    const xsds = Array.from(files).filter((f) => f.name.toLowerCase().endsWith('.xsd'));
    if (!xsds.length) throw new Error('Keine .xsd-Dateien im gewählten Ordner gefunden.');
    const docs: XsdDoc[] = [];
    const parser = new DOMParser();
    for (const f of xsds) {
      const text = await f.text();
      const dom = parser.parseFromString(text, 'application/xml');
      const parseFehler = dom.getElementsByTagName('parsererror');
      if (parseFehler.length) {
        this.log.warn(
          'Schema',
          `Parse-Fehler in ${f.name}`,
          parseFehler[0]?.textContent ?? undefined,
        );
        continue;
      }
      docs.push({ file: f.name, dom });
    }
    const { idx, version, kennung } = this.parser.buildIndexFrom(docs);
    this.state.docs.set(docs);
    this.state.idx.set(idx);
    this.state.version.set(version);
    if (kennung) this.state.standardKennung.set(kennung);

    // Profil-first-Fall: ein vor dem Schema geoeffnetes Profil jetzt anwenden
    // (Z.1763-1768). Die Wiederherstellung eines Arbeitsstands laeuft nun ueber
    // das Dashboard (Bibliothek), nicht mehr ueber offerAutosaveRestore.
    const pending = this.state.pendingMsg();
    if (pending) {
      this.state.pendingMsg.set(null);
      const nachricht = pending.meta.nachricht;
      if (nachricht && idx.el[nachricht]) {
        this.state.loadProfile(pending);
        this.nav.loadMessage(nachricht, true);
      } else {
        this.toast.show('Nachricht aus dem Profil nicht in diesen Schemata gefunden: ' + nachricht);
      }
    }
    return docs.length;
  }

  /**
   * Ein Schema-Paket (hinterlegt oder von xjustiz.de) als Datenbasis setzen —
   * der gemeinsame Weg fuer Versions-Umschalter, Versions-Angleich beim
   * Profil-Oeffnen und Testnachrichten.
   *
   * Die **Paketversion ist fuehrend** gegenueber der aus dem Grunddatensatz
   * gelesenen: seit 4.1.0 liefert xjustiz.de Pakete, in denen
   * `xjustiz_0000_grunddatensatz_4_0.xsd` unveraendert `version="4.0.0"`
   * traegt (gestiegen sind nur Fachmodule, z. B. straf_4_1). Ohne diese
   * Korrektur hiesse die aktive Datenbasis ueberall 4.0.0 — im Umschalter, im
   * Profil-Meta (`xjustizVersion`) und damit beim spaeteren Oeffnen.
   */
  async loadBundle(v: BundledVersion, opts: { erneuern?: boolean } = {}): Promise<number> {
    const n = await this.loadXsdFiles(await this.bundled.files(v, opts));
    if (v.id) this.state.version.set(v.id);
    this.state.activeBundle.set(v.dir);
    this.zuletztAktiveDatenbasis.set(v.dir);
    return n;
  }

  /**
   * Die zu einer Testnachricht bzw. Profilierung passende hinterlegte
   * XJustiz-Version aktivieren, falls eine andere geladen ist.
   *
   * Best effort: ohne Angabe bzw. ohne hinterlegte Version bleibt das aktuelle
   * Schema — der `idx.el`-Check des Aufrufers faengt den Fehlerfall ab.
   * Genutzt von jedem Weg in eine Testnachricht (anlegen, fortsetzen,
   * betrachten, im Baum oeffnen).
   */
  async ensureSchema(version?: string): Promise<void> {
    if (!version || this.state.version() === version) return;
    const v = this.state.bundledVersions().find((x) => x.id === version);
    if (!v) return;
    await this.loadBundle(v);
  }

  /**
   * Haengenden Autosave sofort ausfuehren und laufende Upserts abwarten.
   * Noetig vor einem temporaeren State-Swap (Testnachricht-Generierung) und
   * vor Versions-Operationen: wird `activeProfileId` genullt, waehrend der
   * 800-ms-Timer laeuft, ginge die letzte Aenderung verloren; ein Snapshot
   * waehrend eines laufenden Upserts fröre einen veralteten Stand ein.
   */
  async flushAutosave(): Promise<void> {
    if (this.autosaveTimer !== null) {
      clearTimeout(this.autosaveTimer);
      this.autosaveTimer = null;
      await this.autosaveNow();
    }
    // Einen bereits laufenden Upsert (inkl. Nachzieher) zusaetzlich abwarten.
    while (this.laufenderUpsert) await this.laufenderUpsert;
  }

  /**
   * autosaveNow (Z.1472-1483): den aktuellen Stand in den aktiven
   * Bibliothekseintrag schreiben. Nachricht und Version werden in die
   * gespeicherte Meta gemischt (ohne den Store zu mutieren — das wuerde den
   * Autosave-Effekt erneut ausloesen), damit der Bibliothekseintrag den
   * Nachrichtentyp anzeigt und ein Export vollstaendig bleibt.
   */
  /**
   * Stand der Entscheidungspunkte fuer den Fortschrittsbalken der Uebersicht
   * (#93). Nur der Client kennt ihn — der Server hat kein Schema.
   *
   * Bewusst zurueckhaltend: ohne geladenen Baum bliebe der Nenner geraten, und
   * im Instanz-Modus zaehlt `guided.fortschritt` die Pflichtangaben einer
   * Nachricht statt der Entscheidungen einer Profilierung. In beiden Faellen
   * wird der zuvor gespeicherte Stand **mitgeschrieben** statt weggelassen:
   * `profileDoc` fuehrt das Feld nicht, ein blosses Auslassen loeschte es also
   * aus dem Dokument — die Kachel verloere ihren Balken, und im Vergleich mit
   * einer eingefrorenen Fassung zaehlte das als Unterschied.
   */
  private punkteStand(): Pick<ProfileDoc, 'fortschritt'> {
    const bisher = this.letzterPunktestand;
    if (!this.state.hasRoot() || this.guided.instanzModus())
      return bisher ? { fortschritt: bisher } : {};
    const { x, y } = this.guided.fortschritt();
    if (y <= 0) return bisher ? { fortschritt: bisher } : {};
    this.letzterPunktestand = { x, y };
    return { fortschritt: { x, y } };
  }

  private autosaveNow(): Promise<void> {
    // Laeuft noch ein Upsert, den naechsten nach dessen Abschluss nachziehen.
    if (this.autosaveInFlight) {
      this.autosavePending = true;
      return this.laufenderUpsert ?? Promise.resolve();
    }
    const p = this.autosaveLauf().finally(() => {
      // Nur zuruecksetzen, wenn nicht schon ein Nachzieher uebernommen hat.
      if (this.laufenderUpsert === p) this.laufenderUpsert = null;
    });
    this.laufenderUpsert = p;
    return p;
  }

  private async autosaveLauf(): Promise<void> {
    const msg = this.state.msgName();
    const id = this.state.activeProfileId();
    if (!msg || !id) {
      // Die Profilierung ist nicht mehr offen (Schema-Ansicht, Testnachricht):
      // die Wiederholung hat kein Ziel mehr. Ihre Notfallkopie darf deshalb
      // nicht liegen bleiben, bis irgendwann wieder ein Autosave gelingt.
      if (this.autosaveFehlgeschlagen) {
        this.autosaveFehlgeschlagen = false;
        this.autosaveErrorShown = false;
        void this.flushNotfallkopien();
      }
      return;
    }
    this.autosaveInFlight = true;
    // Vor dem Schreiben festhalten: scheitert es, gehoert genau dieser Stand in
    // die Notfallkopie — nicht der, der bis dahin im Editor steht (das kann
    // nach einem Wechsel schon ein anderes Profil sein).
    const doc = this.state.profileDoc();
    const merged: ProfileDoc = {
      ...doc,
      meta: { ...doc.meta, nachricht: msg, xjustizVersion: this.state.version() },
      ...this.punkteStand(),
    };
    try {
      await this.store.upsert(id, merged);
      this.autosaveErrorShown = false;
      const zeit = new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
      // Die eigene Kopie ist von dem gerade geschriebenen Stand ueberholt. Eine
      // fremde (aus einer frueheren Sitzung) bleibt liegen — siehe `eigeneKopie`.
      if (this.eigeneKopie === id) this.loescheNotfallkopie(id);
      if (this.autosaveFehlgeschlagen) {
        // Backend wieder da: evtl. weitere Kopien nachtragen.
        this.autosaveFehlgeschlagen = false;
        this.toast.show('Backend wieder erreichbar — Stand gesichert.');
        void this.flushNotfallkopien();
      }
      this.state.autosaveInfo.set('automatisch gesichert ' + zeit);
    } catch (e) {
      // Kein Datenverlust bei Backend-Ausfall: Stand lokal sichern, dauerhaft
      // warnen und den Autosave automatisch wiederholen.
      this.log.error('Persistenz', 'Autosave fehlgeschlagen — Notfallkopie lokal', e);
      this.autosaveFehlgeschlagen = true;
      this.schreibeNotfallkopie(id, merged);
      const zeit = new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
      this.state.autosaveInfo.set(`⚠ NICHT im Backend gesichert — Notfallkopie lokal ${zeit}`);
      if (!this.autosaveErrorShown) {
        this.autosaveErrorShown = true;
        this.toast.show(
          'Backend nicht erreichbar — Änderungen werden lokal zwischengespeichert und automatisch nachgetragen.',
        );
      }
      if (!this.autosaveTimer) {
        this.autosaveTimer = setTimeout(() => {
          this.autosaveTimer = null;
          void this.autosaveNow();
        }, 5000);
      }
    } finally {
      this.autosaveInFlight = false;
      // Zwischenzeitliche Aenderung mit dem jeweils aktuellen Stand nachspeichern.
      if (this.autosavePending) {
        this.autosavePending = false;
        void this.autosaveNow();
      }
    }
  }

  // ── Bibliothek: Oeffnen / Neu / Import / Export ─────────────────────

  /** Ein Bibliotheksprofil oeffnen und in den Editor wechseln. */
  async openFromLibrary(id: string): Promise<void> {
    // Haengende Aenderungen des zuvor aktiven Profils bzw. der zuvor offenen
    // Testnachricht erst sichern.
    await this.msgAutosave.flush();
    await this.flushAutosave();
    // Liegt zu dieser Profilierung eine Notfallkopie (Ausfall in einer
    // frueheren Sitzung oder vor einem Wechsel der Ansicht), gehoert sie
    // nachgetragen, **bevor** der Serverstand geladen wird — sonst arbeitete
    // man am alten Stand weiter und die Aenderungen aus dem Ausfall waeren weg.
    await this.flushNotfallkopien(id);
    let doc: ProfileDoc | null;
    try {
      doc = await this.store.load(id);
    } catch (e) {
      this.log.error('Persistenz', `Profil ${id} konnte nicht geladen werden`, e);
      this.toast.show('Profil konnte nicht geladen werden — Backend nicht erreichbar.');
      return;
    }
    if (!doc) {
      this.toast.show('Profil nicht gefunden.');
      return;
    }
    this.state.activeProfileId.set(id);
    // Abnahme-Schreibschutz: abgenommene Profile sind fuer die Rolle Extern
    // nur lesbar — Autosave und Oeffnen-Snapshot wuerden am Server scheitern.
    const entry = this.store.entries().find((e) => e.id === id);
    const schreibschutz = !!entry?.abgenommen && !this.rolle.agAktiv();
    this.state.abnahmeSchreibschutz.set(schreibschutz);
    if (!schreibschutz) {
      // Oeffnen-Snapshot (serverseitig entprellt): Sicherheitsnetz fuers vergessene
      // "Version anlegen". Fire-and-forget — darf das Oeffnen weder verzoegern
      // noch scheitern lassen.
      void this.store
        .createVersion(id, { automatisch: true, kommentar: 'Stand beim Öffnen' })
        .catch((e) => this.log.warn('Persistenz', 'Öffnen-Snapshot fehlgeschlagen', e));
    }
    await this.uebernehmeDoc(doc);
    if (schreibschutz) {
      // Editor wirklich sperren (nicht nur den Autosave): Externe betrachten
      // abgenommene Profile read-only — nach uebernehmeDoc setzen, da
      // loadProfile readOnly zuruecksetzt.
      this.state.readOnly.set(true);
      this.state.autosaveInfo.set('von der BLK-AG freigegeben — schreibgeschützt');
      this.toast.show(
        'Von der BLK-AG freigegeben — nur betrachten. Zum Bearbeiten als BLK-AG anmelden oder eine Kopie anlegen.',
      );
    }
  }

  /**
   * Version des aktiven Profils wiederherstellen (in-place). Der Server sichert
   * den Arbeitsstand unmittelbar davor als Sicherheits-Version. Bewusst NICHT
   * ueber openFromLibrary: der Oeffnen-Snapshot wuerde nach dem Restore sofort
   * eine weitere Automatik-Version erzeugen. Gibt false bei Fehler.
   */
  async restoreVersion(versionId: string): Promise<boolean> {
    const id = this.state.activeProfileId();
    if (!id) return false;
    await this.flushAutosave();
    let doc: ProfileDoc;
    try {
      doc = await this.store.restoreVersion(id, versionId);
    } catch (e) {
      this.log.error('Persistenz', `Version ${versionId} nicht wiederherstellbar`, e);
      this.toast.show('Version konnte nicht wiederhergestellt werden — Backend nicht erreichbar.');
      return false;
    }
    await this.uebernehmeDoc(doc);
    this.toast.show(
      'Version wiederhergestellt — der vorherige Arbeitsstand ist als Sicherheits-Version gesichert.',
    );
    return true;
  }

  /**
   * Geladenes bzw. wiederhergestelltes Dokument in den Editor uebernehmen:
   * Profil-State setzen, bei Bedarf die XJustiz-Version des Profils laden und
   * die Nachricht aufbauen. Gemeinsamer Schwanz von openFromLibrary und
   * restoreVersion.
   */
  private async uebernehmeDoc(doc: ProfileDoc): Promise<void> {
    // Punktestand des geladenen Dokuments merken: bis der Baum steht, ist er
    // der einzige, den wir haben (siehe punkteStand).
    this.letzterPunktestand = doc.fortschritt ?? null;
    // Die Fusszeile zeigt den Autosave-Stand seit #105 in jedem Modus — die
    // Meldung der zuvor offenen Testnachricht gilt hier nicht mehr.
    this.state.autosaveInfo.set('');
    this.state.loadProfile(doc);
    // Bestehende Profilierungen oeffnen ohne die Hervorhebung "offen": bei
    // ihnen ist "ohne eigene Antwort" meist gewollt (es gilt der Standard), und
    // hunderte Kennzeichen verdeckten den Baum. Zuschaltbar im Ansicht-Menue
    // (ADR 0023) — dasselbe Umschalten, das frueher der gefuehrte Modus war.
    this.state.hervorhebung.update((h) => ({ ...h, offen: false }));
    const nachricht = doc.meta.nachricht;

    // Versions-Angleich: Wurde das Profil mit einer anderen hinterlegten
    // XJustiz-Version erstellt, zuerst deren Schemata laden — sonst endet das
    // Oeffnen bei versions-exklusiven Nachrichten (z. B. nur in 4.0.0) im
    // leeren Editor ("Nachricht aus dem Profil nicht gefunden").
    const ver = doc.meta.xjustizVersion;
    if (ver && ver !== this.state.version()) {
      let versions = this.state.bundledVersions();
      if (!versions.length) {
        try {
          versions = await this.bundled.manifest();
          this.state.bundledVersions.set(versions);
        } catch {
          versions = [];
        }
      }
      const bundle = versions.find((v) => v.id === ver);
      if (bundle) {
        try {
          await this.loadBundle(bundle);
          this.toast.show(`XJustiz ${bundle.label} geladen (Version des Profils).`);
        } catch {
          // Bundle nicht ladbar: mit dem aktuellen Index fortfahren (Hinweis unten).
        }
      }
    }

    if (!this.state.idx()) {
      // Schema noch nicht geladen (selten dank Auto-Load): nach XSD anwenden.
      this.state.pendingMsg.set(doc);
      this.state.view.set('editor');
      this.toast.show('Profil geladen — bitte den XSD-Ordner laden.');
      return;
    }
    if (nachricht && this.state.idx()!.el[nachricht]) {
      this.nav.loadMessage(nachricht, true);
      if (doc.meta.xjustizVersion && doc.meta.xjustizVersion !== this.state.version())
        this.toast.show(
          `Hinweis: Profil mit XJustiz ${doc.meta.xjustizVersion} erstellt, geladen ist ${this.state.version()}.`,
        );
    } else {
      // Kein/unbekannter Nachrichtentyp: leerer Editor, Nachricht dort waehlen.
      this.state.msgName.set(null);
      this.state.root.set(null);
      if (nachricht) this.toast.show('Nachricht aus dem Profil nicht gefunden: ' + nachricht);
    }
    this.state.view.set('editor');
  }

  /**
   * Neues, leeres Profil anlegen und in den Editor wechseln.
   *
   * Mit `vorgaben` (Wizard „Neue Profilierung"): Nachricht und Angaben stehen
   * schon fest — der Bibliothekseintrag traegt Titel, Autor und Nachrichtentyp
   * ab dem ersten Moment, und der Editor startet auf der gewaehlten Nachricht
   * mit vorbelegten Pflichtelementen. Ohne Vorgaben bleibt es beim leeren
   * Einstieg (Nachrichtenwahl in der Werkzeugleiste).
   */
  async createNew(vorgaben?: NeuesProfil): Promise<void> {
    await this.msgAutosave.flush();
    this.state.autosaveInfo.set('');
    const doc = newProfile();
    if (vorgaben)
      doc.meta = {
        name: vorgaben.name,
        autor: vorgaben.autor,
        beschreibung: vorgaben.beschreibung,
        datum: new Date().toLocaleDateString('de-DE'),
        nachricht: vorgaben.nachricht,
        xjustizVersion: this.state.version(),
      };
    let id: string;
    try {
      id = await this.store.create(doc);
    } catch {
      this.toast.show('Neues Profil konnte nicht angelegt werden — Backend nicht erreichbar.');
      return;
    }
    this.state.activeProfileId.set(id);
    this.state.abnahmeSchreibschutz.set(false);
    // Frischer Einstieg: kein geerbter Punktestand des zuvor offenen Profils.
    this.letzterPunktestand = null;
    this.state.resetProfile();
    this.state.msgName.set(null);
    this.state.root.set(null);
    if (vorgaben) {
      if (this.state.idx()?.el[vorgaben.nachricht]) {
        this.nav.loadMessage(vorgaben.nachricht);
        this.nav.prefillMandatoryStatus();
      } else {
        this.toast.show('Nachricht im geladenen Schema nicht gefunden: ' + vorgaben.nachricht);
      }
      // Nach loadMessage: die Nachrichtenwahl setzt das Profil zurueck (und
      // damit die Meta), die Angaben des Wizards sollen aber stehen bleiben.
      this.state.patchMeta(doc.meta);
    }
    // Eine neue Profilierung zeigt, was noch offen ist (US "Profilierung
    // gefuehrt erstellen"): Hervorhebung und Kennzeichen "offen" an, damit der
    // Durchlauf von Luecke zu Luecke sichtbar bleibt (ADR 0023).
    this.state.hervorhebung.update((h) => ({ ...h, offen: true }));
    this.state.view.set('editor');
  }

  /**
   * Ein beliebiges Profil-Dokument als Datei exportieren (auch nicht-aktiv).
   * Die Hinweise stehen unter einem eigenen Top-Level-Schluessel neben
   * `elemente`/`auspraegungen` — sie sind kein Teil des Dokuments (ADR 0014),
   * sollen den Dateiaustausch aber ueberleben.
   */
  exportDoc(doc: ProfileDoc, hinweise: Hinweis[] = []): void {
    const json = JSON.stringify(
      {
        app: 'xjustiz-profilierer',
        formatVersion: 4,
        meta: doc.meta,
        statuses: doc.statuses,
        elemente: doc.elemente,
        auspraegungen: doc.auspraegungen,
        erweiterungen: doc.erweiterungen,
        hinweise: hinweise.map(({ pfad, text, autor, rolle, zeit, erledigt }) => ({
          pfad,
          text,
          autor,
          rolle,
          zeit,
          erledigt,
        })),
      },
      null,
      2,
    );
    const n = (doc.meta.name || 'Profil').replace(/[^\wäöüÄÖÜß-]+/g, '_');
    const msg = (doc.meta.nachricht || '').split('.').slice(1, -1).join('.') || 'xjustiz';
    this.dl.download(`${n}_${msg}.profil.json`, json, 'application/json');
  }

  // ── Profil speichern / laden (Z.1772-1823) ──────────────────────────

  /** saveProfile (Z.1782-1792): Meta finalisieren und als Datei exportieren. */
  saveProfile(): void {
    this.state.patchMeta({
      name: (this.state.meta().name || '').trim(),
      nachricht: this.state.msgName(),
      xjustizVersion: this.state.version(),
      gespeichert: new Date().toISOString().slice(0, 10),
    });
    this.exportDoc(this.state.profileDoc(), this.hinweise.hinweise());
    this.toast.show('Profil gespeichert.');
  }

  /**
   * Ein Profil aus der Bibliothek als Datei exportieren (Dashboard, ohne es zu
   * oeffnen): Dokument und Hinweise liegen getrennt und werden hier wieder
   * zusammengefuehrt. Gibt false, wenn nichts geschrieben wurde.
   */
  async exportProfil(id: string): Promise<boolean> {
    const doc = await this.store.load(id);
    if (!doc) return false;
    let hinweise: Hinweis[] = [];
    try {
      hinweise = await this.hinweise.hole(id);
    } catch (e) {
      // Ohne Hinweise exportieren ist besser als gar nicht.
      this.log.warn('Persistenz', `Hinweise zu ${id} nicht ladbar — Export ohne sie`, e);
    }
    this.exportDoc(doc, hinweise);
    return true;
  }

  /**
   * migrateV1 (Z.1794-1804): altes Format auf v2 heben.
   * `any` ist hier gewollt — die Eingabe ist eine ungetypte v1-JSON-Struktur,
   * die es als Interface nie gab. Typisierung waere Fiktion.
   */
  /* eslint-disable @typescript-eslint/no-explicit-any */
  private migrateV1(data: any): ProfileDoc {
    const st = defaultStatuses();
    const map: Record<string, string> = { pflicht: 's1', ausgeschlossen: 's3' };
    const elemente: Record<string, any> = {};
    for (const [k, v] of Object.entries<any>(data.elemente || {})) {
      const e = { ...v };
      if (e.status) e.status = map[e.status] || undefined;
      elemente[k] = e;
    }
    return { meta: data.meta || {}, statuses: st, elemente, auspraegungen: {}, erweiterungen: {} };
  }
  /* eslint-enable @typescript-eslint/no-explicit-any */

  /**
   * loadProfileFile (Z.1806-1822): eine Profildatei importieren. Das Profil
   * wird als neuer Bibliothekseintrag angelegt und direkt geoeffnet, sodass es
   * dauerhaft im Dashboard erscheint.
   */
  async loadProfileFile(file: File): Promise<void> {
    try {
      const data = JSON.parse(await file.text());
      if (!data.elemente || !data.meta) throw new Error('kein Profilierer-Profil');
      const prof: ProfileDoc =
        data.formatVersion >= 2
          ? {
              meta: data.meta,
              statuses: data.statuses || defaultStatuses(),
              elemente: data.elemente,
              auspraegungen: data.auspraegungen || {},
              // v2-Dateien tragen noch keine Schema-Erweiterungen.
              erweiterungen: data.erweiterungen || {},
            }
          : this.migrateV1(data);
      // Hinweise aus dem eigenen Schluessel bzw. — bei Dateien vor v4 — aus den
      // Altfeldern im Dokument; sie werden getrennt geschrieben, nicht mit dem
      // Dokument. Ein Import ersetzt die Hinweise, er fuehrt sie nicht zusammen.
      const hinweise = hinweiseAusDatei(data, prof, Date.now());
      const id = await this.store.create(prof);
      if (hinweise.length) await this.hinweise.ersetzeAlle(id, hinweise);
      await this.openFromLibrary(id);
    } catch (e) {
      this.toast.show(
        'Profil konnte nicht gelesen werden: ' + (e instanceof Error ? e.message : e),
      );
    }
  }
}
