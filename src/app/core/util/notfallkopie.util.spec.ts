import { istAbweisung, nachtragUrteil, notfallZusatz } from './notfallkopie.util';

describe('notfallkopie.util', () => {
  describe('nachtragUrteil', () => {
    it('traegt nach, wenn der Eintrag seit der Kopie unveraendert ist', () => {
      expect(nachtragUrteil({ ts: 100, basis: 50 }, 50)).toBe('nachtragen');
    });

    it('zweigt ab, wenn der Eintrag seither geschrieben wurde', () => {
      expect(nachtragUrteil({ ts: 100, basis: 50 }, 70)).toBe('abzweigen');
    });

    // Die Uhr des Browsers spielt mit `basis` keine Rolle: auch eine Kopie mit
    // (falsch) spaeterer Zeit ueberschreibt keinen geaenderten Eintrag.
    it('vergleicht den Server-Stand mit sich selbst, nicht mit der Browser-Uhr', () => {
      expect(nachtragUrteil({ ts: 9_999, basis: 50 }, 70)).toBe('abzweigen');
      expect(nachtragUrteil({ ts: 1, basis: 50 }, 50)).toBe('nachtragen');
    });

    it('zweigt ab, wenn es den Eintrag nicht mehr gibt', () => {
      expect(nachtragUrteil({ ts: 100, basis: 50 }, undefined)).toBe('abzweigen');
      expect(nachtragUrteil({ ts: 100 }, undefined)).toBe('abzweigen');
    });

    it('zweigt ab, wenn der Eintrag beim Schreiben der Kopie unbekannt war', () => {
      expect(nachtragUrteil({ ts: 100, basis: null }, 50)).toBe('abzweigen');
    });

    it('Altkopie ohne basis: es entscheidet der Zeitvergleich', () => {
      expect(nachtragUrteil({ ts: 100 }, 100)).toBe('nachtragen');
      expect(nachtragUrteil({ ts: 100 }, 99)).toBe('nachtragen');
      expect(nachtragUrteil({ ts: 100 }, 101)).toBe('abzweigen');
    });
  });

  describe('istAbweisung', () => {
    it('erkennt 4xx als Abweisung, alles andere als Ausfall', () => {
      expect(istAbweisung(Object.assign(new Error('x'), { status: 403 }))).toBeTrue();
      expect(istAbweisung(Object.assign(new Error('x'), { status: 404 }))).toBeTrue();
      expect(istAbweisung(Object.assign(new Error('x'), { status: 500 }))).toBeFalse();
      expect(istAbweisung(new TypeError('Failed to fetch'))).toBeFalse();
      expect(istAbweisung(null)).toBeFalse();
    });
  });

  it('notfallZusatz nennt Tag und Uhrzeit der Kopie', () => {
    expect(notfallZusatz(new Date(2026, 11, 8, 9, 5).getTime())).toBe(
      '(Notfallkopie 08.12. 09:05)',
    );
  });
});
