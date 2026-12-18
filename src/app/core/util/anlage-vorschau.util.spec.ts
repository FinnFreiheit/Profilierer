import {
  alsText,
  eigenesDokumentErlaubt,
  endung,
  groesseText,
  vorschauArt,
  vorschauTyp,
} from './anlage-vorschau.util';

describe('anlage-vorschau.util', () => {
  it('Endung entscheidet vor dem MIME-Typ', () => {
    expect(vorschauArt('a.pdf', 'application/octet-stream')).toBe('pdf');
    expect(vorschauArt('xjustiz_nachricht_1.xml', null)).toBe('xml');
    expect(vorschauArt('a.pdf.pkcs7', 'application/pkcs7-signature')).toBe('binaer');
    expect(vorschauArt('scan.png')).toBe('bild');
  });

  it('ohne bekannte Endung zaehlt der MIME-Typ; TIFF bleibt binaer', () => {
    expect(vorschauArt('datei', 'application/pdf')).toBe('pdf');
    expect(vorschauArt('datei', 'text/xml')).toBe('xml');
    expect(vorschauArt('datei', 'image/tiff')).toBe('binaer');
    expect(vorschauArt('scan.tif', 'image/tiff')).toBe('binaer');
    expect(vorschauArt('datei')).toBe('binaer');
  });

  it('vorschauTyp kommt aus der festen Tabelle, nie aus dem Upload', () => {
    // Ein als HTML abgelegtes „Bild" darf nicht als Seite der Anwendung laufen.
    expect(vorschauTyp('bild', 'bild.png', 'text/html')).toBe('image/png');
    expect(vorschauTyp('bild', 'foto.JPG', 'application/octet-stream')).toBe('image/jpeg');
    expect(vorschauTyp('pdf', 'a.pdf', 'text/html')).toBe('application/pdf');
    // Ohne Endung zaehlt der MIME-Typ nur, wenn er ein bekanntes Rasterbild ist.
    expect(vorschauTyp('bild', 'datei', 'image/webp')).toBe('image/webp');
    expect(vorschauTyp('bild', 'datei', 'image/x-unbekannt')).toBe('application/octet-stream');
    expect(vorschauTyp('xml', 'n.xml', 'text/html')).toBe('application/octet-stream');
  });

  it('SVG bleibt Bild, aber nie eigenes Dokument (Skripte)', () => {
    expect(vorschauTyp('bild', 'skizze.svg', 'text/html')).toBe('image/svg+xml');
    expect(vorschauTyp('bild', 'datei', 'image/svg+xml')).toBe('image/svg+xml');
    expect(eigenesDokumentErlaubt('image/svg+xml')).toBeFalse();
    expect(eigenesDokumentErlaubt('application/octet-stream')).toBeFalse();
    expect(eigenesDokumentErlaubt('text/html')).toBeFalse();
    expect(eigenesDokumentErlaubt('image/png')).toBeTrue();
    expect(eigenesDokumentErlaubt('application/pdf')).toBeTrue();
  });

  it('endung: klein, ohne Punkt, leer ohne Punkt', () => {
    expect(endung('A.PDF')).toBe('pdf');
    expect(endung('ohne')).toBe('');
  });

  it('alsText folgt der Kodierung der XML-Deklaration', () => {
    const latin1 = new Uint8Array([
      ...new TextEncoder().encode('<?xml version="1.0" encoding="ISO-8859-1"?><a>'),
      0xfc, // ü in ISO-8859-1
      ...new TextEncoder().encode('</a>'),
    ]);
    expect(alsText(latin1)).toContain('<a>ü</a>');
    expect(alsText(new TextEncoder().encode('<a>Straße</a>'))).toBe('<a>Straße</a>');
  });

  it('groesseText', () => {
    expect(groesseText(980)).toBe('980 B');
    expect(groesseText(311306)).toBe('304,0 KB');
    expect(groesseText(2 * 1024 * 1024)).toBe('2,0 MB');
  });
});
