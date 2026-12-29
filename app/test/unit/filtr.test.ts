// Filtr tytułów na danych przykładowych: profile, wzorce z granicą słowa, dopuszczenia tytułów,
// reguły szumu i firmy wykluczone przed oceną AI.
import { describe, expect, it } from 'vitest';
import { PROMPT_PRZED_CV } from '../../src/eval/prompt.js';
import { wpisWykluczonejFirmy, wykluczonaFirma } from '../../src/eval/excluded_companies.js';
import { filtrujTytul } from '../../src/filter/keywords.js';
import { PROFILES } from '../../src/filter/profiles.js';

describe('filtr tytułów', () => {
  it('profile filtra mają te same numery i nazwy co profile w prompcie', () => {
    for (const p of PROFILES) expect(PROMPT_PRZED_CV).toContain(`### ${p.id}. ${p.name.replace(' (sygnal dodatkowy)', '')}`);
  });

  it('wzorzec z granicą słowa: IT Manager tak, Audit Manager nie', () => {
    expect(filtrujTytul('IT Manager').matchedProfiles).toEqual(['4. Product Owner (narzedzia wewnetrzne)']);
    expect(filtrujTytul('Audit Manager').passesFilter).toBe(false);
  });

  it('dopuszczenie tytułu bez przypisywania profilu, z opcjonalnym zawężeniem do firmy', () => {
    expect(filtrujTytul('Transformation Lead')).toEqual({ matchedProfiles: [], noiseReason: null, passesFilter: true });
    expect(filtrujTytul('Team Leader (K/M/X)', 'Example Logistics Sp. z o.o.').passesFilter).toBe(true);
    expect(filtrujTytul('Team Leader', 'Inna firma').passesFilter).toBe(false);
    expect(filtrujTytul('Team Leader').passesFilter).toBe(false);
  });

  it('reguła szumu wygrywa z profilem i z dopuszczeniem', () => {
    expect(filtrujTytul('SAP Transformation Lead').passesFilter).toBe(false);
    expect(filtrujTytul('Junior Product Owner')).toMatchObject({ passesFilter: false, matchedProfiles: ['4. Product Owner (narzedzia wewnetrzne)'] });
  });
});

describe('firmy wykluczone', () => {
  it('dopasowanie po początku nazwy firmy, bez wielkości liter i polskich znaków', () => {
    expect(wykluczonaFirma('EXAMPLE Tobacco Polska S.A.')).toBe('Example Tobacco');
    expect(wykluczonaFirma('Przykładowe Kasyno')).toBe('Przykladowe Kasyno');
    for (const f of ['Example Tobaccos', 'Not Example Tobacco', '', null]) expect(wykluczonaFirma(f)).toBeNull();
  });

  it('liczy się tylko firma publikująca, nie tytuł ani opis', () => {
    expect(wpisWykluczonejFirmy({ company: 'Firma', title: 'Example Tobacco Lead', description: 'Example Tobacco' })).toBeNull();
    expect(wpisWykluczonejFirmy({ company: 'Example Tobacco', dedupKey: 'linkedin:1' })).toMatchObject({ dedupKey: 'linkedin:1', rekomendacja: 'NIEOCENIONE (WYKLUCZONA FIRMA)' });
  });
});
