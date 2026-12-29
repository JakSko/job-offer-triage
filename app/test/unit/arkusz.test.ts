// Testy jednostkowe warstwy arkusza: daty (W-23), kontrakt zapisu (W-16, W-22), kolejka zaległych (W-24),
// blokada (W-28). Bez połączenia z Google.
import { describe, expect, it } from 'vitest';
import { czyZalegla, wybierzZalegle } from '../../src/eval/queue.js';
import { KOLUMNY_PRZEBIEGI, ocenBlokade } from '../../src/runlog.js';
import { Arkusz, literaKolumny, type Tabela, type Wiersz } from '../../src/sheets/client.js';
import { czasWarszawa, isoWarszawa, parsujDate } from '../../src/sheets/dates.js';
import { parsujMaile } from '../../src/pipeline.js';
import { KOLUMNY_WYNIKU, oznaczNowe, wierszNowejOferty, zmianyWynikow } from '../../src/sheets/oferty.js';

describe('daty', () => {
  it('zapis: ISO ze strefą Europe/Warsaw, format jak w arkuszu', () => {
    expect(isoWarszawa(new Date('2026-09-18T16:41:07.538Z'))).toBe('2026-09-18T18:41:07.538+02:00'); // czas letni
    expect(isoWarszawa(new Date('2026-12-01T08:00:00.000Z'))).toBe('2026-12-01T09:00:00.000+01:00'); // czas zimowy
    expect(isoWarszawa(new Date('2026-10-25T00:30:00.000Z'))).toBe('2026-10-25T02:30:00.000+02:00'); // tuż przed zmianą czasu
    expect(isoWarszawa(new Date('2026-10-25T01:30:00.000Z'))).toBe('2026-10-25T02:30:00.000+01:00'); // tuż po zmianie
    expect(isoWarszawa()).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}\+0[12]:00$/);
  });

  it('odczyt: zapis i odczyt są zgodne, obsługa innych formatów', () => {
    const t = Date.parse('2026-09-18T16:41:07.538Z');
    expect(parsujDate(isoWarszawa(new Date(t)))).toBe(t);
    expect(parsujDate('2026-09-18 18:41:07')).toBe(Date.parse('2026-09-18T16:41:07Z'));
    expect(parsujDate('18.09.2026 18:41:07')).toBe(Date.parse('2026-09-18T16:41:07Z'));
    expect(parsujDate('01.12.2026')).toBe(Date.parse('2026-11-30T23:00:00Z'));
    expect(parsujDate('')).toBeNull();
    expect(parsujDate('wczoraj')).toBeNull();
  });

  it('czas polski do heartbeatu', () => {
    expect(czasWarszawa(new Date('2026-10-02T19:30:00Z'))).toEqual({ godzina: 21, dzien: '2026-10-02' });
    expect(czasWarszawa(new Date('2026-12-31T23:30:00Z'))).toEqual({ godzina: 0, dzien: '2027-01-01' });
  });
});

describe('kontrakt zapisu', () => {
  it('litery kolumn', () => {
    expect([0, 25, 26, 33, 36, 701, 702].map(literaKolumny)).toEqual(['A', 'Z', 'AA', 'AH', 'AK', 'ZZ', 'AAA']);
  });

  it('nowa oferta: 9 kolumn jak w n8n + data maila (W-36)', () => {
    const oferta = { source: 'pracuj.pl' as const, title: 'AI Lead', company: 'X', location: null, url: 'u', offerId: '1',
      dedupKey: 'pracuj.pl:1', matchedProfiles: ['6. A', '7. B'], noiseReason: null, passesFilter: true };
    const w = wierszNowejOferty({ ...oferta, dataMaila: '2026-09-18T01:12:45.000Z' }, new Date('2026-09-18T16:41:07.538Z'));
    expect(w).toEqual({ klucz_oferty: 'pracuj.pl:1', zrodlo: 'pracuj.pl', tytul: 'AI Lead', firma: 'X', lokalizacja: '', url: 'u',
      data_wykrycia: '2026-09-18T18:41:07.538+02:00', przeszlo_filtr_slow_kluczowych: 'tak', dopasowane_profile: '6. A, 7. B',
      data_maila: '2026-09-18T03:12:45.000+02:00' });
    // brak albo nieczytelna data maila: pusta komórka, bez błędu
    expect(wierszNowejOferty(oferta, new Date()).data_maila).toBe('');
    expect(wierszNowejOferty({ ...oferta, dataMaila: 'bzdura' }, new Date()).data_maila).toBe('');
  });

  it('data maila: oferta z kilku maili w przebiegu dostaje datę najstarszego (pierwszego) maila', () => {
    const mail = (id: string, data: string) => ({ id, from: '"Wyszukiwane w Pracuj.pl" <jobalert@wysylka.pracuj.pl>', subject: 's', receivedAt: data,
      html: '<a class="anchor" href="https://www.pracuj.pl/praca/x,oferta,77">AI Lead</a><a class="anchor employer_color" href="https://www.pracuj.pl/praca/x,oferta,77">Firma</a><span class="city_text">Poznań</span>' });
    const { oferty } = parsujMaile([mail('1', '2026-10-01T05:00:00.000Z'), mail('2', '2026-10-02T05:00:00.000Z')]);
    const nowe = oznaczNowe(oferty, []);
    expect(nowe).toHaveLength(1);
    expect(nowe[0].dataMaila).toBe('2026-10-01T05:00:00.000Z');
  });

  it('wynik: zawsze 25 kolumn, braki jako pusty tekst, nigdy kolumny ręczne', () => {
    expect(KOLUMNY_WYNIKU.length).toBe(25);
    const { zmiany, bezWiersza } = zmianyWynikow(
      [{ dedupKey: 'a', rekomendacja: 'pomin', liczba_zer_twardych: 3, status_aplikacji: 'NIE', notatki: 'NIE', title: 'x' },
       { dedupKey: 'nie-ma', rekomendacja: 'aplikuj' }],
      new Map([['a', 7]]));
    expect(bezWiersza).toEqual(['nie-ma']);
    expect(zmiany).toHaveLength(1);
    expect(zmiany[0].nrWiersza).toBe(7);
    expect(Object.keys(zmiany[0].wartosci).sort()).toEqual([...KOLUMNY_WYNIKU].sort());
    expect(zmiany[0].wartosci.rekomendacja).toBe('pomin');
    expect(zmiany[0].wartosci.liczba_zer_twardych).toBe('3');
    expect(zmiany[0].wartosci.uzasadnienie_krok2).toBe('');
  });
});

describe('kolejka zaległych (W-24)', () => {
  const teraz = Date.parse('2026-10-02T12:00:00Z');
  const w = (nr: number, pola: Record<string, string>): Wiersz => ({ _nr: nr, klucz_oferty: `pracuj.pl:${nr}`, zrodlo: 'pracuj.pl', tytul: 'AI Lead',
    firma: 'F', lokalizacja: 'L', url: 'u', przeszlo_filtr_slow_kluczowych: 'tak', rekomendacja: '', data_wykrycia: '2026-10-01T10:00:00.000+02:00', ...pola } as Wiersz);

  it('warunki wejścia', () => {
    expect(czyZalegla(w(1, {}), 7, teraz)).toBe(true);
    expect(czyZalegla(w(2, { rekomendacja: 'NIEOCENIONE (LIMIT PRZEBIEGU)' }), 7, teraz)).toBe(true);
    expect(czyZalegla(w(3, { rekomendacja: 'NIEOCENIONE (BRAK PELNEJ TRESCI)' }), 7, teraz)).toBe(false);
    expect(czyZalegla(w(4, { rekomendacja: 'NIEOCENIONE (BLAD ODPOWIEDZI AI)' }), 7, teraz)).toBe(false);
    expect(czyZalegla(w(5, { rekomendacja: 'pomin' }), 7, teraz)).toBe(false);
    expect(czyZalegla(w(6, { zrodlo: 'linkedin' }), 7, teraz)).toBe(false);
    expect(czyZalegla(w(7, { przeszlo_filtr_slow_kluczowych: 'nie' }), 7, teraz)).toBe(false);
    expect(czyZalegla(w(8, { data_wykrycia: '2026-09-20T10:00:00.000+02:00' }), 7, teraz)).toBe(false);
    expect(czyZalegla(w(9, { data_wykrycia: '' }), 7, teraz)).toBe(false);
  });

  it('najstarsze pierwsze, profile zachowane z arkusza bez ponownego filtrowania', () => {
    const z = wybierzZalegle([
      w(10, { data_wykrycia: '2026-10-01T12:00:00.000+02:00' }),
      w(11, { data_wykrycia: '2026-09-30T12:00:00.000+02:00', tytul: 'Operations Excellence Manager', dopasowane_profile: '1. Operations Excellence Manager' }),
      w(12, { rekomendacja: 'aplikuj' }),
    ], 7, teraz);
    expect(z.map(x => x.dedupKey)).toEqual(['pracuj.pl:11', 'pracuj.pl:10']);
    expect(z[0].matchedProfiles).toEqual(['1. Operations Excellence Manager']);
    expect(z[0]).toMatchObject({ source: 'pracuj.pl', title: 'Operations Excellence Manager', company: 'F', url: 'u', offerId: '11', passesFilter: true });
  });
});

describe('blokada (W-28)', () => {
  const teraz = Date.parse('2026-10-02T12:00:00Z');
  const tabela = (wiersze: Partial<Wiersz>[]): Tabela => ({ zakladka: 'Przebiegi', naglowki: [...KOLUMNY_PRZEBIEGI], kolumny: new Map(),
    wiersze: wiersze.map((x, i) => ({ _nr: i + 2, ...x }) as Wiersz) });

  it('świeży "w toku" blokuje, stary jest przerwany, zakończone nie mają znaczenia', () => {
    expect(ocenBlokade(tabela([{ status: 'ok', start: isoWarszawa(new Date(teraz - 60_000)) }]), teraz)).toEqual({ blokuje: false, przerwane: [] });
    expect(ocenBlokade(tabela([{ status: 'w toku', start: isoWarszawa(new Date(teraz - 10 * 60_000)) }]), teraz)).toEqual({ blokuje: true, przerwane: [] });
    expect(ocenBlokade(tabela([
      { status: 'w toku', start: isoWarszawa(new Date(teraz - 50 * 60_000)) },
      { status: 'w toku', start: '' },
    ]), teraz)).toEqual({ blokuje: false, przerwane: [2, 3] });
  });
});

describe('dopisywanie wierszy', () => {
  // atrapa Google: zapamiętuje żądania; metadane: zakładka "Oferty" (sheetId 7) z podaną liczbą wierszy siatki
  const arkuszZAtrapa = (rowCount = 1000) => {
    const zadania: { metoda: string; sciezka: string; tresc: any }[] = [];
    const a = new Arkusz('arkusz-testowy', { GOOGLE_SA_JSON_BASE64: Buffer.from('{}').toString('base64') });
    (a as any).zadanie = async (metoda: string, sciezka: string, tresc?: unknown) => {
      zadania.push({ metoda, sciezka: decodeURIComponent(sciezka), tresc });
      if (metoda === 'GET') return { sheets: [
        { properties: { sheetId: 0, title: 'Firmy', gridProperties: { rowCount: 50 } } },
        { properties: { sheetId: 7, title: 'Oferty', gridProperties: { rowCount } } },
      ] };
      return {};
    };
    return { a, zadania };
  };
  const tabela = (wiersze: Record<string, string>[]): Tabela => ({ zakladka: 'Oferty', naglowki: ['klucz_oferty', 'tytul', '', 'notatki'],
    kolumny: new Map([['klucz_oferty', 0], ['tytul', 1], ['notatki', 3]]), wiersze: wiersze.map((w, i) => ({ ...w, _nr: i + 2 }) as Wiersz) });

  it('wstawia wiersze tuż pod ostatnim zapełnionym, jednym żądaniem, bez values:append', async () => {
    const { a, zadania } = arkuszZAtrapa();
    // pusty wiersz w środku (zgłoszenie 12.10) i notatka w ostatnim wierszu za pustą kolumną (zgłoszenie 07.12)
    const t = tabela([{ klucz_oferty: 'a:1', tytul: 'A' }, { klucz_oferty: '', tytul: '' }, { klucz_oferty: 'a:3', tytul: 'C' },
      { klucz_oferty: 'a:4', tytul: 'D' }, { klucz_oferty: 'a:5', tytul: 'E', notatki: 'notatka' }]);
    const numery = await a.dopisz(t, [{ klucz_oferty: 'a:6', tytul: 'F' }, { klucz_oferty: 'a:7', tytul: '=1+1', notatki: 5 } as any]);
    expect(numery).toEqual([7, 8]);
    expect(zadania.map(z => `${z.metoda} ${z.sciezka}`)).toEqual(['GET ?fields=sheets.properties(sheetId,title,gridProperties.rowCount)', 'POST :batchUpdate']);
    const [wstaw, wpisz] = zadania[1].tresc.requests;
    // wiersze 1-6 zajęte (nagłówek + 5), nowe to wiersze 7-8 = indeksy 6-7
    expect(wstaw).toEqual({ insertDimension: { range: { sheetId: 7, dimension: 'ROWS', startIndex: 6, endIndex: 8 }, inheritFromBefore: false } });
    expect(wpisz.updateCells.start).toEqual({ sheetId: 7, rowIndex: 6, columnIndex: 0 });
    expect(wpisz.updateCells.fields).toBe('userEnteredValue');
    expect(wpisz.updateCells.rows).toEqual([
      { values: [{ userEnteredValue: { stringValue: 'a:6' } }, { userEnteredValue: { stringValue: 'F' } }, {}, {}] },
      // RAW: tekst zaczynający się od "=" zostaje tekstem, liczba liczbą
      { values: [{ userEnteredValue: { stringValue: 'a:7' } }, { userEnteredValue: { stringValue: '=1+1' } }, {}, { userEnteredValue: { numberValue: 5 } }] },
    ]);
    expect(t.wiersze).toHaveLength(5); // tabela bez zmian
  });

  it('pusta tabela (sam nagłówek): pod nagłówkiem; brak wolnych wierszy siatki: format z wiersza powyżej', async () => {
    const { a, zadania } = arkuszZAtrapa();
    expect(await a.dopisz(tabela([]), [{ klucz_oferty: 'a:1' }])).toEqual([2]);
    expect(zadania[1].tresc.requests[0].insertDimension.range).toMatchObject({ startIndex: 1, endIndex: 2 });

    const pelna = arkuszZAtrapa(3);
    await pelna.a.dopisz(tabela([{ klucz_oferty: 'a:1' }, { klucz_oferty: 'a:2' }]), [{ klucz_oferty: 'a:3' }]);
    expect(pelna.zadania[1].tresc.requests[0].insertDimension).toMatchObject({ range: { startIndex: 3, endIndex: 4 }, inheritFromBefore: true });
  });

  it('nieznana kolumna albo brak zakładki: błąd bez zapisu', async () => {
    const { a, zadania } = arkuszZAtrapa();
    await expect(a.dopisz(tabela([]), [{ nie_ma: 'x' }])).rejects.toThrow('brak kolumny "nie_ma"');
    await expect(a.dopisz({ ...tabela([]), zakladka: 'Inna' }, [{ klucz_oferty: 'x' }])).rejects.toThrow('brak zakladki "Inna"');
    expect(zadania.filter(z => z.metoda === 'POST')).toHaveLength(0);
  });
});
