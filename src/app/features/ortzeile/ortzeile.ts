import { ChangeDetectionStrategy, Component, computed, effect, inject } from '@angular/core';
import { MessagePicker } from '../message-picker/message-picker';
import { Search } from '../search/search';
import { StateService } from '../../core/services/state.service';
import { UeberlagerungService } from '../../core/services/ueberlagerung.service';
import { SendungService } from '../../core/services/sendung.service';

/**
 * **Ort-Zeile** (Editor v4, Zeile 2 der Kopfzone): wo bin ich, wie finde ich
 * etwas und in welcher Form sehe ich es — Nachrichtentyp links, Suche und das
 * Segment Baum|XML rechts. Bewusst getrennt von der Arbeits-Zeile darunter:
 * die beantwortet "wie arbeite ich" und "wie weit bin ich", das ist eine
 * andere Frage.
 *
 * Der Pfad (`app-crumbs`) steht in der Fusszeile.
 */
@Component({
  selector: 'app-ortzeile',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessagePicker, Search],
  templateUrl: './ortzeile.html',
})
export class Ortzeile {
  private readonly state = inject(StateService);
  private readonly ueberlagerung = inject(UeberlagerungService);
  private readonly sendung = inject(SendungService);

  protected readonly darstellung = this.state.darstellung;
  protected readonly version = this.state.version;

  /**
   * Drei Faelle, in denen es kein einzelnes XML zu zeigen gibt. Der Grund
   * steht als Titel an der Gruppe, nicht an den Knoepfen: ueber einen
   * `disabled`-Knopf kommt kein Tooltip.
   */
  protected readonly sperrGrund = computed(() => {
    if (!this.state.hasRoot()) return 'Erst einen Nachrichtentyp wählen';
    if (this.ueberlagerung.aktiv()) return 'Mehrere Nachrichten überlagert — kein einzelnes XML';
    if (this.state.istTypAnsicht()) return 'Für einen Datentyp gibt es keine Nachricht';
    return '';
  });

  protected readonly gesperrt = computed(() => !!this.sperrGrund());

  /**
   * Dritte Form, nur fuer eine gespeicherte Testnachricht (ADR 0024): im Profil
   * gibt es keine Dateien, und Anlagen haengen am Testspeicher-Eintrag.
   */
  protected readonly sendungSichtbar = computed(() => this.sendung.moeglich());

  constructor() {
    // Solange gesperrt ist, gilt der Baum — sonst zeigte das Segment "XML"
    // als aktiv an, waehrend die Flaeche etwas anderes zeigt. Zurueckgesetzt
    // wird nur hier: ein blosser Wechsel des Nachrichtentyps laesst die
    // gewaehlte Darstellung ausdruecklich stehen.
    effect(() => {
      const d = this.state.darstellung();
      if (d === 'baum') return;
      if (this.gesperrt() || (d === 'sendung' && !this.sendungSichtbar()))
        this.state.darstellung.set('baum');
    });
  }

  protected setzeDarstellung(d: 'baum' | 'xml' | 'sendung'): void {
    if (this.gesperrt()) return;
    this.state.darstellung.set(d);
  }
}
