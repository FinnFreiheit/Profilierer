import { Injectable, inject } from '@angular/core';
import { TreeNode } from '../../models/node.model';
import { XsdParserService } from './xsd-parser.service';
import { ERW_SPERRE_GRUND, erweiterungsWarnung } from '../util/erweiterung-sperre';
import { Auspraegung, ElementProfile } from '../../models/profile.model';
import { StateService } from './state.service';
import { TreeService } from './tree.service';
import { ValueService } from './value.service';
import { NavService } from './nav.service';
import { GuidedService } from './guided.service';
import { DownloadService } from './download.service';
import { ToastService } from './toast.service';
import { XmlValidationService } from './xml-validation.service';
import { ValidationReportService } from './validation-report.service';
import { ValidationMarkerService } from './validation-marker.service';
import { esc, XJNS, XSI_NS } from '../util/xml.util';
import { pretty } from '../util/pretty.util';
import { auspTeile, letztesVorkommenPfad } from '../util/pfad.util';
import { VorkommenAusp, VorkommenGruppe, vorkommenRegeln } from '../schematron-vorkommen';

interface WalkItem {
  kind: 'el' | 'ausp';
  path: string;
  node: TreeNode;
  ausp?: Auspraegung;
  depth: number;
  segs: string[];
}

export interface BeispielXmlErgebnis {
  xml: string;
  /**
   * Zeilennummer (1-basiert, identisch zur libxml2-Zaehlung des serialisierten
   * XML) → voller Baumpfad (inkl. @auspId) des emittierten Knotens. Grundlage
   * fuer die Fehler-Markierung im Baum (ValidationMarkerService).
   */
  zeilenPfade: ReadonlyMap<number, string>;
}

export interface PrintRow {
  excl: boolean;
  /** Schema-Erweiterung (nachzubeauftragendes Element). */
  erweiterung: boolean;
  indent: number;
  name: string;
  tech: string;
  anmerkung: string;
  refZiel: string;
  werte: string;
  beispiel: string;
  kardText: string;
  statusName: string;
  statusFarbe: string;
}

/**
 * Exporte: Schematron, Beispiel-XML, Druckzeilen. Portiert aus Profilierer.html
 * (Funktionsgruppe H, Z.1824-2161). Der Excel-Export (NGem-Layout) liegt im
 * ExcelExportService.
 */
@Injectable({ providedIn: 'root' })
export class ExportService {
  private readonly state = inject(StateService);
  private readonly tree = inject(TreeService);
  private readonly parser = inject(XsdParserService);
  private readonly values = inject(ValueService);
  private readonly nav = inject(NavService);
  private readonly guided = inject(GuidedService);
  private readonly dl = inject(DownloadService);
  private readonly toast = inject(ToastService);
  private readonly validator = inject(XmlValidationService);
  private readonly report = inject(ValidationReportService);
  private readonly marker = inject(ValidationMarkerService);

  /**
   * Weiche Vollstaendigkeit: vor dem Export warnen, wenn Punkte „zu klären"
   * geparkt sind (#41), aber nicht blockieren. Bei Abbruch zum ersten davon
   * springen. Gibt true zurueck, wenn der Export fortgesetzt werden soll. Auch
   * vom ExcelExportService als Guard genutzt.
   *
   * Nur die geparkten, nicht die offenen (ADR 0023): ohne eigene Antwort gilt
   * die Regel des Standards — das ist eine gueltige Aussage, keine Luecke. Bis
   * dahin warnte der gefuehrte Modus bei jedem offenen Punkt; mit der Fuehrung
   * im Bearbeiten haette das jede gewachsene Profilierung getroffen. Offen ist
   * nach einem „zu klären" dagegen die fachliche Frage selbst.
   */
  bestaetigeZuKlaerende(): boolean {
    const geparkt = this.guided.geparkteSet();
    const n = geparkt.size;
    if (!n) return true;
    if (confirm(`Noch ${n} ${n === 1 ? 'Punkt' : 'Punkte'} „zu klären" — trotzdem exportieren?`))
      return true;
    // Das Set steht in Dokumentreihenfolge (Walk) — der erste ist der oberste.
    const erster = geparkt.values().next().value;
    if (erster !== undefined) this.nav.jumpTo(erster, true);
    this.toast.show('Export abgebrochen — erster Punkt „zu klären" ausgewählt.');
    return false;
  }

  /** walkFull (Z.1826-1844): Traversierung fuer Exporte (segs = Instanz-Pfad). */
  private walkFull(cb: (x: WalkItem) => void, maxDepth = 30): void {
    const root = this.state.root();
    if (!root) return;
    const rec = (n: TreeNode, depth: number, segs: string[]): void => {
      const mySegs = n.synthetic ? segs : [...segs, n.name];
      cb({ kind: 'el', path: n.path, node: n, depth, segs: mySegs });
      if (depth >= maxDepth || n.recursive) return;
      // Ersetzungsregel aus dem TreeService; der Walk behaelt seine segs-Logik.
      const vorkommen = this.tree.vorkommenKinder(n);
      if (vorkommen) {
        for (const { node: cn, ausp: a } of vorkommen) {
          cb({ kind: 'ausp', path: cn.path, node: n, ausp: a, depth: depth + 1, segs: mySegs });
          for (const c of this.tree.kinder(cn)) rec(c, depth + 2, mySegs);
        }
        return;
      }
      for (const c of this.tree.kinder(n)) rec(c, depth + 1, mySegs);
    };
    rec(root, 0, []);
  }

  // ── Schematron (Z.1906-1993) ────────────────────────────────────────
  exportSchematron(): void {
    // Sperre bei Schema-Erweiterungen (#98). Der Knopf ist bereits gesperrt —
    // die Regel steht trotzdem hier, damit kein zweiter Aufrufer an ihr vorbei
    // ein Pruefartefakt erzeugt, das Gueltigkeit gegen die offizielle XSD
    // behauptet. Sie ist zugleich die einzige Stelle, die Erweiterungen aus dem
    // Schematron heraushaelt: der frueher nachgelagerte Kommentar-Zweig im Walk
    // war danach unerreichbar und ist entfallen. Wird das Kriterium je
    // gelockert, muss der Walk mit derselben Aenderung neu bedacht werden.
    if (this.state.hatErweiterungen()) {
      this.toast.show(ERW_SPERRE_GRUND);
      return;
    }
    if (!this.bestaetigeZuKlaerende()) return;
    const rules = new Map<string, { test: string; msg: string }[]>();
    const addAssert = (ctx: string, test: string, msg: string): void => {
      if (!rules.has(ctx)) rules.set(ctx, []);
      const arr = rules.get(ctx)!;
      if (!arr.some((a) => a.test === test)) arr.push({ test, msg });
    };
    // Freitext-Festlegungen (anmerkung) als dokumentierende XML-Kommentare je
    // Regel-Kontext — sie verfeinern die Disposition fachlich, sind aber nicht
    // maschinell pruefbar (US "Profilierung gefuehrt erstellen", Kriterium J).
    const comments = new Map<string, string[]>();
    const addComment = (ctx: string, text: string): void => {
      if (!comments.has(ctx)) comments.set(ctx, []);
      const arr = comments.get(ctx)!;
      if (!arr.includes(text)) arr.push(text);
    };
    const xpath = (segs: string[]): string => '/' + segs.map((s) => 'xj:' + s).join('/');
    const auspMin = new Map<string, number>();
    // Vorkommens-Festlegungen (#120): frueher verworfen, jetzt eingesammelt und
    // nach dem Walk zu Regeln mit Kennzeichen-Praedikat verdichtet. `listSegs`
    // merkt sich je Listenpfad die Segmente, damit der relative Pfad einer
    // Festlegung unter dem Vorkommen bestimmbar ist.
    const gruppen = new Map<string, { g: VorkommenGruppe; ausps: Map<string, VorkommenAusp> }>();
    const listSegs = new Map<string, string[]>();
    const tiefeLuecken = new Set<string>();
    this.walkFull((x) => {
      if (x.node === this.state.root()) return;
      if (this.state.inheritedExcluded(x.path)) return;
      const p = this.state.elemente()[x.path];
      if (x.kind === 'ausp') {
        const st = this.state.statusOf(x.path);
        const key = xpath(x.segs);
        if (p && st && st.wirkung === 'pflicht') {
          auspMin.set(key, (auspMin.get(key) || 0) + parseInt(p.min || '1', 10));
        }
        const teile = x.ausp ? auspTeile(x.path) : null;
        if (teile && x.ausp) {
          listSegs.set(teile.listPfad, x.segs);
          const eintrag = gruppen.get(key) ?? {
            g: { listXPath: key, listLabel: x.segs.slice(1).join('/'), auspraegungen: [] },
            ausps: new Map<string, VorkommenAusp>(),
          };
          gruppen.set(key, eintrag);
          eintrag.ausps.set(x.ausp.id, {
            id: x.ausp.id,
            name: x.ausp.name,
            zwingend: st?.wirkung === 'pflicht',
            festlegungen: [],
          });
        }
        return;
      }
      if (x.node.synthetic) return;
      if (!p) return;
      if (x.path.includes('@')) {
        this.sammleVorkommenFestlegung(x, p, gruppen, listSegs, tiefeLuecken);
        return;
      }
      const w = this.state.wirkungOf(x.path);
      const parentCtx = xpath(x.segs.slice(0, -1));
      const selfCtx = xpath(x.segs);
      const nm = 'xj:' + x.node.name;
      const label = x.segs.slice(1).join('/');
      if (p.anmerkung) addComment(parentCtx, `Festlegung zu "${label}": ${p.anmerkung}`);
      if (w === 'ausgeschlossen') {
        addAssert(
          parentCtx,
          `not(${nm})`,
          `Das Element "${label}" wird in diesem Szenario nicht verwendet.`,
        );
        return;
      }
      if (w === 'pflicht')
        addAssert(
          parentCtx,
          `${nm}`,
          `Das Element "${label}" ist in diesem Szenario verpflichtend.`,
        );
      if (p.min && p.min !== '0')
        addAssert(
          parentCtx,
          `count(${nm}) >= ${parseInt(p.min, 10)}`,
          `"${label}": mindestens ${p.min}-mal erforderlich.`,
        );
      if (p.max && p.max !== '*' && p.max !== 'unbounded')
        addAssert(
          parentCtx,
          `count(${nm}) <= ${parseInt(p.max, 10)}`,
          `"${label}": höchstens ${p.max}-mal zulässig.`,
        );
      if (p.werte && p.werte.length) {
        const vals = p.werte
          .map((v) =>
            String(v)
              .split(/\s+[—–-]\s+|\t/)[0]!
              .trim(),
          )
          .filter(Boolean);
        const seq = vals.map((v) => `'${v.replace(/'/g, "''")}'`).join(', ');
        addAssert(
          selfCtx,
          x.node.codelist ? `code = (${seq})` : `. = (${seq})`,
          `"${label}": in diesem Szenario sind nur folgende Werte zulässig: ${vals.join(', ')}.`,
        );
      }
    });
    // Vorkommens-Regeln (#120) — je Liste, und nur wo die Kennzeichen die
    // Auspraegungen vollstaendig trennen. Sonst bleibt es bei der Luecke.
    const luecken: string[] = [...tiefeLuecken];
    for (const { g, ausps } of gruppen.values()) {
      const erg = vorkommenRegeln({ ...g, auspraegungen: [...ausps.values()] });
      for (const r of erg.regeln) addAssert(r.ctx, r.test, r.msg);
      luecken.push(...erg.luecken);
    }
    for (const [selfCtx, minSum] of auspMin) {
      const segs = selfCtx.split('/xj:');
      const name = segs[segs.length - 1];
      const parentCtx = segs.slice(0, -1).join('/xj:') || '/';
      addAssert(
        parentCtx,
        `count(xj:${name}) >= ${minSum}`,
        `"${name}": laut Szenario sind mindestens ${minSum} Vorkommen vorgesehen (zwingende Ausprägungen).`,
      );
    }
    const meta = this.state.meta();
    const msgName = this.state.msgName() || '';
    let sch = `<?xml version="1.0" encoding="UTF-8"?>
<!--
  Schematron-Profilierung für ${msgName}
  Szenario: ${this.escComment(meta.name || '(ohne Namen)')}
  XJustiz-Version: ${this.state.version()}
  Erzeugt: ${new Date().toISOString().slice(0, 10)} mit dem XJustiz Profilierer
  Hinweis: Diese Regeln gelten ZUSÄTZLICH zur Validierung gegen das XJustiz-Schema (XSD).
-->
<sch:schema xmlns:sch="http://purl.oclc.org/dsdl/schematron" queryBinding="xslt2">
  <sch:title>Profilierung ${esc(meta.name || '')} — ${esc(msgName)}</sch:title>
  <sch:ns prefix="xj" uri="${XJNS}"/>
  <sch:pattern id="wurzel">
    <sch:rule context="/">
      <sch:assert test="xj:${msgName}">Erwartet wird eine Nachricht ${esc(msgName)}.</sch:assert>
    </sch:rule>
  </sch:pattern>
  <sch:pattern id="profil">
`;
    // Was der Export nicht ausdruecken kann, steht drin — ein Schematron, das
    // seine Luecken verschweigt, liest sich als vollstaendige Zusage.
    if (luecken.length) {
      sch += `    <!-- Nicht ausgedrueckt (${luecken.length}): -->\n`;
      for (const l of luecken) sch += `    <!-- ${this.escComment(l)} -->\n`;
    }
    for (const [ctx, asserts] of rules) {
      for (const c of comments.get(ctx) ?? []) sch += `    <!-- ${this.escComment(c)} -->\n`;
      comments.delete(ctx);
      sch += `    <sch:rule context="${esc(ctx)}">\n`;
      for (const a of asserts)
        sch += `      <sch:assert test="${esc(a.test)}">${esc(a.msg)}</sch:assert>\n`;
      sch += `    </sch:rule>\n`;
    }
    // Festlegungen zu Kontexten ohne pruefbare Regel (z. B. optional + Anmerkung).
    for (const [ctx, texte] of comments) {
      for (const c of texte)
        sch += `    <!-- ${this.escComment(c)} (Kontext: ${this.escComment(ctx)}) -->\n`;
    }
    sch += `  </sch:pattern>\n</sch:schema>\n`;
    this.dl.download(this.dl.profilFilename('sch'), sch, 'application/xml');
    const cnt = [...rules.values()].reduce((s, a) => s + a.length, 0);
    const nachsatz = luecken.length
      ? ` ${luecken.length} Festlegung${luecken.length === 1 ? '' : 'en'} ließ${luecken.length === 1 ? '' : 'en'} sich nicht ausdrücken — siehe Kommentare.`
      : '';
    this.toast.show(
      (cnt
        ? `Schematron exportiert (${cnt} Regeln).`
        : 'Schematron exportiert (noch keine prüfbaren Festlegungen).') + nachsatz,
    );
  }

  /**
   * Eine Festlegung unterhalb eines benannten Vorkommens einsammeln (#120).
   *
   * Geschachtelte Vorkommen (mehr als ein `@` im Pfad) bleiben aussen vor: ihr
   * Praedikat haengt an der Zuordnung der aeusseren Ebene, die knotenweise
   * nicht feststeht. Statt zu raten wird die Luecke benannt.
   */
  private sammleVorkommenFestlegung(
    x: { path: string; segs: string[]; node: TreeNode },
    p: ElementProfile,
    gruppen: Map<string, { g: VorkommenGruppe; ausps: Map<string, VorkommenAusp> }>,
    listSegs: Map<string, string[]>,
    tiefeLuecken: Set<string>,
  ): void {
    const vk = letztesVorkommenPfad(x.path);
    const teile = vk ? auspTeile(vk) : null;
    if (!teile) return;
    if ((x.path.match(/@/g) ?? []).length > 1) {
      tiefeLuecken.add(
        `${pretty(x.node.name)}: liegt in einem geschachtelten Vorkommen — welches Vorkommen ` +
          'gemeint ist, entscheidet erst die Zuordnung des Prüfberichts; knotenweise Regeln ' +
          'würden hier raten.',
      );
      return;
    }
    const segs = listSegs.get(teile.listPfad);
    const eintrag = segs ? gruppen.get('/' + segs.map((t) => 'xj:' + t).join('/')) : null;
    const ausp = eintrag?.ausps.get(teile.auspId);
    if (!segs || !ausp) return;
    const rel = x.segs.slice(segs.length);
    if (!rel.length) return;
    ausp.festlegungen.push({
      rel,
      label: rel.join('/'),
      wirkung: this.state.wirkungOf(x.path),
      werte: p.werte,
      kennzeichnend: p.kennzeichnend,
      min: p.min,
      max: p.max,
      codelist: !!x.node.codelist,
    });
  }

  /** Text fuer XML-Kommentare entschaerfen: `--` ist dort verboten, `-` am Ende ebenso. */
  private escComment(s: string): string {
    const t = s.replace(/-{2,}/g, '–');
    return t.endsWith('-') ? t + ' ' : t;
  }

  // ── Beispiel-XML (Z.2041-2161) ──────────────────────────────────────

  /**
   * Toolbar-Fluss: Guard („zu klären"), Schemavalidierung, Download, Toast.
   * Anforderung: nur schema-valide Nachrichten werden exportiert — ein
   * invalides Beispiel (z. B. offene Auswahlen) wird mit Bericht blockiert.
   */
  async genBeispielXml(): Promise<void> {
    if (!this.bestaetigeZuKlaerende()) return;
    const res = this.buildBeispielXmlMitPfaden();
    if (res == null) return;
    const pruefung = await this.validator.validiere(res.xml);
    if (pruefung.status !== 'valide') {
      const eintraege = this.marker.markiere(pruefung.fehlerDetails, res.zeilenPfade);
      // Bekannte Schema-Erweiterungen sind eine bewusste XSD-Abweichung und
      // blockieren den Export nicht; echte Fehler (und unpruefbar) weiterhin.
      if (pruefung.status === 'invalide' && this.marker.nurErweiterungsFehler(eintraege)) {
        this.dl.download(this.dl.profilFilename('beispiel.xml'), res.xml, 'application/xml');
        this.toast.show(
          'Beispiel-XML erzeugt — enthält Schema-Erweiterungen (bewusste XSD-Abweichung). Platzhalter fachlich prüfen.',
        );
        return;
      }
      this.report.zeigeMitPfaden('Beispiel-XML nicht exportiert — nicht schema-valide', eintraege);
      return;
    }
    this.marker.loesche();
    this.dl.download(this.dl.profilFilename('beispiel.xml'), res.xml, 'application/xml');
    this.toast.show('Beispiel-XML erzeugt — Platzhalter fachlich prüfen.');
  }

  /**
   * Beispiel-XML aus dem aktuellen Zustand bauen (ohne Download/Toast/Guard) —
   * auch von der Testnachricht-Generierung im Testdatenspeicher genutzt.
   *
   * `instanz` (US "Testnachricht gefuehrt erstellen"): erzeugt die Nachricht
   * als *Instanz-Zwischenstand* statt als Beispiel — Blaetter tragen nur den
   * tatsaechlich erfassten Wert (leer statt Platzhalter), Auswahlen nur den
   * explizit gewaehlten Zweig (offene Auswahl = Kommentar), nicht aufgenommene
   * optionale Gruppen entfallen, keine Beispiel-Kommentare.
   */
  buildBeispielXml(opts?: { instanz?: boolean }): string | null {
    return this.buildBeispielXmlMitPfaden(opts)?.xml ?? null;
  }

  /** Wie buildBeispielXml, liefert zusaetzlich die Zeile→Pfad-Karte. */
  buildBeispielXmlMitPfaden(opts?: { instanz?: boolean }): BeispielXmlErgebnis | null {
    const instanz = !!opts?.instanz;
    const root = this.state.root();
    const msgName = this.state.msgName();
    if (!root || !msgName) return null;
    const IND = '  ';
    const lines: string[] = ['<?xml version="1.0" encoding="UTF-8"?>'];
    // Zeile→Pfad wird beim Emittieren mitgefuehrt; Kommentar-/Praeambelzeilen
    // bleiben ohne Eintrag (lines.length ist die Wahrheit, daher stimmt die
    // Zaehlung in beiden Modi).
    const zeilenPfade = new Map<number, string>();
    const push = (zeile: string, pfad?: string): void => {
      if (pfad) zeilenPfade.set(lines.length + 1, pfad);
      lines.push(zeile);
    };
    if (!instanz) {
      lines.push(
        `<!-- Beispielnachricht (Entwurf) für Szenario "${this.escComment(this.state.meta().name || '')}" — generiert mit dem XJustiz Profilierer.`,
        `     Platzhalterwerte und Codelisten-Angaben (listURI/listVersionID) sind fachlich zu prüfen. -->`,
      );
      // Warnkommentar bei Schema-Erweiterungen (#98): das Beispiel-XML bleibt
      // frei — es zeigt der AG den Zielzustand —, darf aber nicht irrtuemlich
      // als Testnachricht weitergereicht werden.
      if (this.state.hatErweiterungen()) lines.push(erweiterungsWarnung(this.state.version()));
    }
    const emitLeaf = (n: TreeNode, depth: number): void => {
      const pad = IND.repeat(depth);
      const v = instanz
        ? esc(this.state.elemente()[n.path]?.beispiel ?? '')
        : esc(
            this.values.placeholderFor({
              name: n.name,
              path: n.path,
              typeName: n.typeName,
              codelist: n.codelist,
            }),
          );
      if (n.codelist) {
        const ver = this.values.clVersion(n.codelist) || '~';
        const attrs = n.codelist.kennung
          ? ` listURI="${esc(n.codelist.kennung)}" listVersionID="${esc(ver)}"`
          : '';
        push(`${pad}<${n.name}${attrs}>`, n.path);
        // XOEV-Code: das code-Element ist unqualifiziert (form="unqualified") —
        // xmlns="" nimmt es aus dem Default-Namespace der Nachricht heraus.
        push(`${pad}${IND}<code xmlns="">${v}</code>`, n.path);
        push(`${pad}</${n.name}>`, n.path);
      } else {
        push(`${pad}<${n.name}${this.fixedRequiredAttrs(n)}>${v}</${n.name}>`, n.path);
      }
    };
    const forced = new Set<string>();
    {
      const refZiele = new Set(
        Object.values(this.state.elemente())
          .filter((p) => p.refZiel)
          .map((p) => p.refZiel!),
      );
      for (const rz of refZiele) {
        const it = this.nav.findItemByPath(rz);
        if (!it || it.kind !== 'ausp') continue;
        const cn = this.tree.ctxNode(it.parentNode, it.ausp.id);
        const q: [TreeNode, TreeNode[]][] = [[cn, []]];
        let found: TreeNode[] | null = null;
        let steps = 0;
        while (q.length && steps++ < 400) {
          const [node, chain] = q.shift()!;
          if (this.tree.isLeaf(node)) continue;
          this.tree.expandNode(node);
          for (const c of node.children ?? []) {
            if (
              (c.name === 'rollennummer' || c.name === 'beteiligtennummer') &&
              this.tree.isLeaf(c)
            ) {
              found = [...chain, c];
              break;
            }
            if (!c.recursive && chain.length < 4) q.push([c, [...chain, c]]);
          }
          if (found) break;
        }
        if (found) for (const nn of found) forced.add(nn.path);
      }
    }
    const include = (n: TreeNode): boolean => {
      // Schema-Erweiterungen werden immer emittiert (bewusste XSD-Abweichung),
      // erzwungene Verweis-Kennungen ebenso — beides sind Gruende des
      // Serialisierers, keine Aussage der Profilierung ueber das Element.
      if (n.erweiterung) return true;
      if (forced.has(n.path)) return true;
      // Alles Weitere ist die eine Regel (core/enthalten.ts) — dieselbe, aus
      // der der Konformitaets-Abgleich seine Vorkommenszahl zieht.
      return this.state.enthaelt(n);
    };
    const chooseBranch = (auswahlPfad: string, children: TreeNode[]): TreeNode | null => {
      // Instanz: kein Raten — es gilt die Leseregel der Fuehrung
      // (`gewaehlterZweig`): ausdruecklich gewaehlt, sonst der einzig befuellte
      // Zweig. Bleibt sie ohne Ergebnis, ist die Auswahl offen (Kommentar),
      // statt einen Zweig zu erfinden.
      if (instanz) {
        const gewaehlt = this.guided.gewaehlterZweig(
          auswahlPfad,
          children.map((c) => c.path),
        );
        return children.find((c) => c.path === gewaehlt) ?? null;
      }
      const decided = children.find((c) => {
        const w = this.state.wirkungOf(c.path);
        return w && w !== 'ausgeschlossen';
      });
      if (decided) return decided;
      return children.find((c) => this.state.wirkungOf(c.path) !== 'ausgeschlossen') || null;
    };
    /**
     * Instanz: optionale Gruppe nur, wenn aufgenommen oder mit Inhalt darunter.
     * Bewusst **nicht** die Regel aus `core/enthalten.ts`: eine synthetische
     * Gruppe ist kein Element der Nachricht (ihre Kinder liegen direkt unter dem
     * Elternelement), hier wird nur ueber den Abstieg entschieden.
     */
    const gruppeAktiv = (n: TreeNode): boolean => {
      if (!instanz || n.min !== '0') return true;
      return this.state.wirkungOf(n.path) === 'pflicht' || this.state.inhaltDarunter(n.path);
    };
    const offeneAuswahl = (n: TreeNode, depth: number): void => {
      if (instanz) lines.push(IND.repeat(depth) + `<!-- Auswahl noch offen: ${esc(n.name)} -->`);
    };
    const emit = (n: TreeNode, depth: number, asName?: string): void => {
      if (depth > 28) return;
      if (n.recursive) {
        lines.push(IND.repeat(depth) + `<!-- ${n.name}: rekursive Struktur, hier gekürzt -->`);
        return;
      }
      if (n.synthetic) {
        if (!gruppeAktiv(n)) return;
        this.tree.expandNode(n);
        if (n.model === 'choice') {
          const b = chooseBranch(n.path, n.children ?? []);
          if (b) emit(b, depth);
          else offeneAuswahl(n, depth);
        } else {
          for (const c of n.children ?? []) if (include(c)) emit(c, depth);
        }
        return;
      }
      const name = asName || n.name;
      const vorkommen = this.tree.vorkommenKinder(n);
      if (vorkommen) {
        for (const { node: cn, ausp: a } of vorkommen) {
          if (this.state.wirkungOf(cn.path) === 'ausgeschlossen') continue;
          if (!instanz)
            lines.push(IND.repeat(depth) + `<!-- Ausprägung: ${this.escComment(a.name)} -->`);
          emitInstance(cn, depth, name);
        }
        return;
      }
      emitInstance(n, depth, name);
    };
    const emitInstance = (n: TreeNode, depth: number, name: string): void => {
      if (this.tree.isLeaf(n)) {
        emitLeaf({ ...n, name }, depth);
        return;
      }
      // model steht erst nach der Expansion fest (choice-Erkennung).
      this.tree.expandNode(n);
      const pad = IND.repeat(depth);
      push(`${pad}<${name}${this.fixedRequiredAttrs(n)}>`, n.path);
      if (n.model === 'choice') {
        const b = chooseBranch(n.path, n.children ?? []);
        if (b) emit(b, depth + 1);
        else offeneAuswahl(n, depth + 1);
        // Erweiterungen liegen ausserhalb der Auswahl-Logik und kommen zusaetzlich.
        for (const c of this.tree.erweiterungsKinder(n)) emit(c, depth + 1);
      } else {
        for (const c of this.tree.kinder(n)) {
          if (c.synthetic) {
            emit(c, depth + 1);
            continue;
          }
          if (include(c)) emit(c, depth + 1);
        }
      }
      push(`${pad}</${name}>`, n.path);
    };
    push(
      `<${msgName} xmlns="${XJNS}"${this.schemaLocationAttrs(msgName)}` +
        `${this.fixedRequiredAttrs(root)}>`,
      root.path,
    );
    for (const c of this.tree.kinder(root)) {
      if (c.synthetic) {
        emit(c, 1);
        continue;
      }
      if (include(c)) emit(c, 1);
    }
    push(`</${msgName}>`, root.path);
    return { xml: lines.join('\n'), zeilenPfade };
  }

  /**
   * Pflicht-Attribute (use="required") aus dem complexType des Knotens als
   * Attribut-String (z. B. ` xjustizVersion="4.1.0"` am nachrichtenkopf).
   * Den Wert liefert `ValueService.attributWert` — dieselbe Quelle, aus der die
   * Baumansicht ihre Attributzeile speist.
   */
  private fixedRequiredAttrs(n: TreeNode): string {
    const idx = this.state.idx();
    if (!idx) return '';
    let out = '';
    for (const a of this.parser.attributeOf(n, idx)) {
      if (!a.pflicht) continue;
      const wert = this.values.attributWert(a, n);
      if (wert != null) out += ` ${a.name}="${esc(wert)}"`;
    }
    return out;
  }

  /**
   * Schema-Zuordnung des Wurzelelements: `xsi:schemaLocation` auf die
   * Schemadatei, die den Nachrichtentyp deklariert (`xjustiz_0005_nachrichten_4_0.xsd`
   * fuer GDS-Nachrichten, `xjustiz_2900_dabag_3_2.xsd` fuer DABAG …) — genau die
   * Angabe, die veroeffentlichte XJustiz-Nachrichten tragen.
   *
   * Ohne sie ist die Nachricht zwar schema-valide (die Zuordnung ist ein
   * Hinweis, keine Pflicht), aber kein fremdes Pruefwerkzeug findet das Schema
   * von selbst — die eigene Pruefung bekommt es uebergeben und merkte den
   * Mangel darum nie. Fuer eine Testnachricht, die den Profilierer verlaesst,
   * ist das der Unterschied zwischen „pruefbar" und „erst konfigurieren".
   */
  private schemaLocationAttrs(msgName: string): string {
    const datei = this.state.idx()?.messages.find((m) => m.name === msgName)?.file;
    if (!datei) return '';
    return ` xmlns:xsi="${XSI_NS}" xsi:schemaLocation="${XJNS} ${esc(datei)}"`;
  }

  // ── Druckzeilen (doPrint, Z.2334-2362) ──────────────────────────────
  buildPrintRows(): PrintRow[] {
    const rows: PrintRow[] = [];
    const onlyProfile = this.state.onlyProfile();
    this.walkFull((x) => {
      const p = this.state.elemente()[x.path] ?? {};
      const st = this.state.statusOf(x.path);
      const inh = this.state.inheritedExcluded(x.path);
      const excl = this.state.entfaellt(x.path);
      if (onlyProfile && excl) return;
      const name = x.kind === 'ausp' ? '» ' + x.ausp!.name : pretty(x.node.name);
      const kt = this.state.kardAnzeige(x).text;
      rows.push({
        excl,
        erweiterung: x.kind === 'el' && !!x.node.erweiterung,
        indent: x.depth * 14,
        name,
        tech: x.kind === 'el' ? x.node.name : '',
        anmerkung: p.anmerkung || '',
        refZiel: p.refZiel ? this.state.auspLabel(p.refZiel) : '',
        werte:
          p.werte && p.werte.length
            ? p.werte.map((v) => String(v).split(/\s+[—–-]\s+/)[0]).join(', ')
            : '',
        beispiel: p.beispiel || '',
        kardText: kt,
        statusName: st ? st.name : inh ? 'entfällt' : '',
        statusFarbe: st ? st.farbe : '#999',
      });
    });
    return rows;
  }
}
