import { Injectable, inject } from '@angular/core';
import { TreeItem, itemPath } from '../../models/node.model';
import { segmentKette, unterPfad } from '../util/pfad.util';
import { StateService } from './state.service';
import { TreeService } from './tree.service';
import { DiffService } from './diff.service';

/**
 * Nachrichtenauswahl und Baum-Navigation. Portiert aus Profilierer.html
 * (loadMessage Z.1732-1743, expandAllTree/collapseTree Z.1437-1451,
 * findChainByPath/findItemByPath/openAncestors/selectItem Z.744-793).
 * Scroll-Effekte (scrollToPath/jumpTo) liegen im TreeCanvas (View-nah).
 */
@Injectable({ providedIn: 'root' })
export class NavService {
  private readonly state = inject(StateService);
  private readonly tree = inject(TreeService);
  private readonly diff = inject(DiffService);

  /**
   * Rueckfrage vor der Nachrichtenwahl im Editor (Nachrichtenwaehler, Suche).
   *
   * `loadMessage` leert die Profilierung. Ist dabei eine aus der Bibliothek
   * geoeffnet, schreibt der Autosave den leeren Stand ueber ihren Eintrag —
   * Name, Angaben und alle Antworten waeren ohne Rueckweg verloren. Ebenso
   * endet eine offene Testnachricht. Gibt false zurueck, wenn nichts geschehen
   * soll: bei „Abbrechen" und wenn die offene Profilierung diese Nachricht
   * bereits traegt (die erneute Wahl haette sie ebenfalls geleert).
   */
  darfNachrichtWechseln(name: string): boolean {
    if (this.state.schemaView()) return true;
    if (this.state.activeProfileId()) {
      if (name === this.state.msgName()) return false;
      const titel = this.state.meta().name
        ? `„${this.state.meta().name}“`
        : 'Die offene Profilierung';
      return confirm(
        `Nachrichtentyp auf ${name} wechseln?\n\n` +
          `${titel} wird dabei geleert: Name, Angaben, Antworten und Ausprägungen ` +
          `gehen verloren und lassen sich nur aus einer früheren Fassung zurückholen.\n\n` +
          `Für ein weiteres Szenario stattdessen in der Übersicht „+ Neues Profil“ wählen.`,
      );
    }
    if (this.state.messageEdit() || this.state.messageCreate()) {
      return confirm(
        `Nachrichtentyp auf ${name} wechseln?\n\n` +
          `Die geöffnete Testnachricht wird dabei geschlossen; ` +
          `was noch nicht im Testdaten-Speicher liegt, geht verloren.`,
      );
    }
    return true;
  }

  /** loadMessage (Z.1732-1743): Nachricht laden und Baum aufbauen. */
  loadMessage(name: string, keepProfile = false): void {
    const idx = this.state.idx();
    if (!idx) return;
    const schemaView = this.state.schemaView();
    this.state.msgName.set(name);
    // Eine Nachricht loest die Typ-Wurzel ab — auch bei keepProfile, wo
    // loadProfile nicht laeuft.
    this.state.typName.set(null);
    this.state.root.set(this.tree.buildRoot(name, idx));
    if (!keepProfile) {
      this.state.resetProfile();
      // resetProfile beendet die Schema-Ansicht (loadProfile); bei der
      // Nachrichtenwahl innerhalb der Schema-Ansicht bleibt sie bestehen.
      if (schemaView) {
        this.state.schemaView.set(true);
        this.state.readOnly.set(true);
      }
    }
    const root = this.state.root()!;
    this.state.selItem.set({ kind: 'el', node: root });
    this.state.open.set(new Set([root.path]));
    // Diff-Karte auf die neue Nachricht beziehen (sonst blieben die Marker
    // der zuvor geladenen Nachricht stehen).
    if (this.state.idxB()) this.diff.computeDiffMap();
    // Validierungsmarker gehoeren zur zuvor geprueften Nachricht (bei
    // keepProfile laeuft loadProfile nicht — daher auch hier raeumen).
    this.state.clearValidierungsMarker();
  }

  /**
   * US "Schema ansehen": Editor als reine Schema-Ansicht oeffnen — Nachricht
   * waehlen, Baum betrachten, suchen. Es wird keine Profilierung angelegt und
   * nichts gespeichert (activeProfileId bleibt null → kein Autosave); alle
   * Profilier-Bedienelemente sind gesperrt (readOnly).
   */
  openSchemaView(): void {
    this.state.activeProfileId.set(null);
    this.state.msgName.set(null);
    this.state.root.set(null);
    this.state.resetProfile();
    this.state.schemaView.set(true);
    this.state.readOnly.set(true);
    this.state.view.set('editor');
  }

  /**
   * US "Datentyp nachschlagen": einen `Type.*`/`Code.*` als Baumwurzel in der
   * reinen Schema-Ansicht oeffnen — dieselbe Visualisierung wie bei einer
   * Nachricht, nur zum Betrachten. Semantik von `openSchemaView` plus Wurzel;
   * `msgName` bleibt null, damit Autosave, Diff und die Exportwege stumm
   * bleiben. Die Ansicht wird nirgends gesichert: nach einem Reload steht man
   * wieder auf dem Dashboard.
   *
   * Eine offene Profilierung wird dabei geschlossen — der Aufrufer muss ihren
   * Stand vorher sichern (`PersistenceService.flushAutosave`), weil
   * `activeProfileId` hier entfaellt.
   */
  oeffneTypAnsicht(typName: string): void {
    const idx = this.state.idx();
    if (!idx || !(idx.ct[typName] || idx.st[typName])) return;
    this.state.activeProfileId.set(null);
    this.state.msgName.set(null);
    this.state.resetProfile();
    this.state.schemaView.set(true);
    this.state.readOnly.set(true);
    this.state.typName.set(typName);
    const root = this.tree.buildTypRoot(typName, idx);
    this.state.root.set(root);
    this.state.selItem.set({ kind: 'el', node: root });
    this.state.open.set(new Set([root.path]));
    // Der Diff bezieht sich auf eine Nachricht (computeDiffMap ist ueber
    // msgName geguardet) — ohne Nullen blieben die Marker der zuvor geladenen
    // Nachricht auf den Pfaden des Typ-Baums stehen.
    this.state.diffMap.set(null);
    this.state.diffAnc.set(null);
    this.state.clearValidierungsMarker();
    this.state.view.set('editor');
  }

  /**
   * Belegt alle unbedingten Pflichtelemente der aktuellen Nachricht mit dem
   * "zwingend"-Status (Wirkung `pflicht`) vor — nicht-destruktiv (bestehende
   * Status bleiben). Gibt die Anzahl neu gesetzter Elemente zurueck.
   */
  prefillMandatoryStatus(): number {
    const root = this.state.root();
    const pflicht = this.state.pflichtStatus();
    if (!root || !pflicht) return 0;
    return this.state.prefillStatus(this.tree.collectMandatoryPaths(root), pflicht.id);
  }

  /** expandAllTree (Z.1437-1447): alle Aeste aufklappen (mit Schutzgrenzen). */
  expandAllTree(): void {
    const next = new Set(this.state.open());
    let count = 0;
    const rec = (it: TreeItem, depth: number): void => {
      if (depth > 25 || count > 5000) return;
      if (!this.tree.itemHasKids(it)) return;
      next.add(itemPath(it));
      count++;
      for (const c of this.tree.childItems(it)) rec(c, depth + 1);
    };
    const root = this.tree.rootItem();
    if (root) rec(root, 0);
    this.state.open.set(next);
  }

  /**
   * Klappt den kompletten Teilbaum ab einem Item auf (Knoten selbst inklusive)
   * — Kontextmenue "Alle Kinder ausklappen". Walk wie expandAllTree (Kinder
   * entstehen lazy, daher kein Prefix-Ansatz), Schutzgrenzen wie im Bestand.
   * Ein Signal-Set (ein Redraw). Gibt false zurueck, wenn wegen der Grenzen
   * (Tiefe > 25 oder > 5000 Knoten) nur teilweise ausgeklappt wurde.
   */
  expandSubtree(start: TreeItem): boolean {
    const next = new Set(this.state.open());
    let count = 0;
    let vollstaendig = true;
    const rec = (it: TreeItem, depth: number): void => {
      if (!this.tree.itemHasKids(it)) return;
      if (depth > 25 || count > 5000) {
        vollstaendig = false;
        return;
      }
      next.add(itemPath(it));
      count++;
      for (const c of this.tree.childItems(it)) rec(c, depth + 1);
    };
    rec(start, 0);
    this.state.open.set(next);
    return vollstaendig;
  }

  /** collapseTree (Z.1448-1451): nur die Wurzel offen lassen. */
  collapseTree(): void {
    const root = this.state.root();
    this.state.open.set(new Set(root ? [root.path] : []));
  }

  /** findItemByPath (Z.651-663): der Abstieg liegt im Baum, hier nur die Wurzel. */
  findItemByPath(path: string): TreeItem | null {
    const root = this.tree.rootItem();
    return root ? this.tree.itemByPath(root, path) : null;
  }

  /** findChainByPath (Z.752-766): Kette Wurzel -> Ziel. */
  findChainByPath(path: string): TreeItem[] {
    const root = this.tree.rootItem();
    if (!root) return [];
    const chain: TreeItem[] = [root];
    if (itemPath(root) === path) return chain;
    let it = root;
    let guard = 0;
    while (guard++ < 100) {
      const kids = this.tree.childItems(it);
      const next = kids.find((k) => unterPfad(path, itemPath(k)));
      if (!next) return chain;
      chain.push(next);
      if (itemPath(next) === path) return chain;
      it = next;
    }
    return chain;
  }

  /** openAncestors (Z.767-770). */
  openAncestors(path: string): void {
    const chain = this.findChainByPath(path);
    const next = new Set(this.state.open());
    for (let i = 0; i < chain.length - 1; i++) next.add(itemPath(chain[i]!));
    this.state.open.set(next);
  }

  /** selectItem (Z.771-776): Item auswaehlen, Vorfahren oeffnen, hinscrollen. */
  selectItem(it: TreeItem): void {
    this.state.selItem.set(it);
    this.openAncestors(itemPath(it));
    this.state.requestScroll(itemPath(it));
  }

  /** Pfeiltasten-Navigation im Baum (Z.2443-2462). Gibt true zurueck, wenn navigiert wurde. */
  arrowNavigate(key: string): boolean {
    const sel = this.state.selItem();
    if (!this.state.root() || !sel) return false;
    const path = itemPath(sel);
    const chain = this.findChainByPath(path);
    if (key === 'ArrowLeft') {
      if (chain.length > 1) {
        this.selectItem(chain[chain.length - 2]!);
        return true;
      }
    } else if (key === 'ArrowRight') {
      const kids = this.tree.childItems(sel);
      if (kids.length) {
        this.state.setOpen(path, true);
        this.selectItem(kids[0]!);
        return true;
      }
    } else if (key === 'ArrowUp' || key === 'ArrowDown') {
      if (chain.length > 1) {
        const sibs = this.tree.childItems(chain[chain.length - 2]!);
        const idx = sibs.findIndex((k) => itemPath(k) === path);
        const ni = idx + (key === 'ArrowDown' ? 1 : -1);
        if (idx >= 0 && ni >= 0 && ni < sibs.length) {
          this.selectItem(sibs[ni]!);
          return true;
        }
      }
    }
    return false;
  }

  /** openPathTo (Z.641-649): alle Vorfahren entlang eines Pfades oeffnen. */
  openPathTo(path: string): void {
    const next = new Set(this.state.open());
    for (const p of segmentKette(path)) next.add(p);
    this.state.open.set(next);
  }

  /**
   * jumpTo (Z.744-750): zum Ziel oeffnen, auswaehlen, hinscrollen.
   *
   * `sichtbarMachen` nimmt Ansichtsfilter zurueck, die das Ziel verbergen
   * wuerden — gedacht fuer Spruenge aus einer **Meldung** (Widersprueche der
   * gebundenen Fassung, Validierungsbericht, Hinweis-Uebersicht), die sonst auf
   * einem unsichtbaren Kasten landen. Bewusst **nicht** der Normalfall
   * (Nachlese zu #27, Issue #49): bis dahin schaltete jeder Sprung auf einen
   * gesperrten Pfad — auch aus Suche und Krumen — global "nur Profil" ein und
   * nahm es nie zurueck. Zurueckgenommen wird beides, was verbergen kann:
   * "nur Werte" prueft `boxHidden` vor dem Vorgabe-Zweig.
   */
  jumpTo(path: string, sichtbarMachen = false): void {
    if (sichtbarMachen && this.state.boxHidden(path)) {
      if (this.state.onlyValues()) this.state.onlyValues.set(false);
      if (this.state.vorgabeGesperrt(path) && !this.state.onlyProfile())
        this.state.onlyProfile.set(true);
    }
    this.openPathTo(path);
    const t = this.findItemByPath(path);
    if (t) this.state.selItem.set(t);
    this.state.requestScroll(path);
  }
}
