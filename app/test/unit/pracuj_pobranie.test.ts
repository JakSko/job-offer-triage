import { describe, expect, it, vi } from 'vitest';
import { zbudujOpis } from '../../src/eval/description.js';
import { ocenOferty } from '../../src/eval/evaluate.js';
import { PobieraniePracuj, pobierzPracuj, naCzekaPracuj, REKOMENDACJA_CZEKA_PRACUJ } from '../../src/eval/pracuj_pobranie.js';
import { czyZalegla } from '../../src/eval/queue.js';
import { wierszeNowychFirm } from '../../src/eval/companies.js';

const blad = JSON.stringify({ data: null, code: 401, name: 'AuthenticationFailedError', status: 40102,
  message: 'Invalid API key, please get a new one from https://jina.ai',
  readableMessage: 'AuthenticationFailedError: Invalid API key, please get a new one from https://jina.ai' });
const oferta = { dedupKey: 'pracuj.pl:1000000001', title: 'AI Engineer', company: 'Firma',
  url: 'https://www.pracuj.pl/praca/ai-engineer,oferta,1000000001' };
const pelna = `Title: Oferta pracy AI Engineer, Firma\nURL Source: ${oferta.url}\nMarkdown Content:\nYour responsibilities\n` +
  'Build AI applications and monitor production systems. '.repeat(8) + '\nRequirements\nExperience with handling error responses and TypeScript.';
const http = (status: number, body: string, headers?: Record<string, string>) =>
  vi.fn(async () => new Response(status === 204 ? null : body, { status, headers })) as unknown as typeof fetch;

describe('Pracuj: transport i walidacja', () => {
  it.each([401, 403, 404, 429, 500, 204])('HTTP %i nigdy nie trafia do modelu ani cache firm', async status => {
    const f = http(status, blad);
    const p = new PobieraniePracuj('jina', 'wartosc-testowa', () => {}, f);
    const model = vi.fn();
    const { wyniki } = await ocenOferty([oferta], [], { model: 'test', instrukcja: '', wersja: 'test', termin: Infinity, log: () => {} }, {
      pobierzTresc: p.pobierzTresc, zbudujOpis: p.opis, wywolajModel: model, czekaj: async () => {},
    });
    expect(model).not.toHaveBeenCalled();
    expect(wyniki[0].etap4_klasa).toBe('brak_tresci');
    expect(wyniki[0].opis_oferty).toBe('');
    expect(wyniki[0].liczba_zer_twardych).toBeUndefined();
    expect(wierszeNowychFirm(wyniki, new Date())).toEqual([]);
  });

  it.each([200, 401, 429])('blad uslugi lub limit (%i) zatrzymuje dalsze pobrania bez fallbacku', async status => {
    const f = http(status, blad, { 'Retry-After': '900' });
    const logi: string[] = [];
    const p = new PobieraniePracuj('jina-then-direct', 'wartosc-testowa', l => logi.push(l), f);
    const model = vi.fn();
    const oferty = Array.from({ length: 6 }, (_, i) => ({ ...oferta, dedupKey: `pracuj.pl:${i}` }));
    const wynik = await ocenOferty(oferty, [], { model: 'test', instrukcja: '', wersja: 'test', termin: Infinity, log: () => {} }, {
      pobierzTresc: p.pobierzTresc, zbudujOpis: p.opis, czyPrzerwac: p.zatrzymane,
      wywolajModel: model, czekaj: async () => {},
    });
    expect(f).toHaveBeenCalledTimes(1);
    expect(model).not.toHaveBeenCalled();
    expect(wynik.wyniki).toHaveLength(1);
    expect(wynik.wyniki[0].rekomendacja).toBe(REKOMENDACJA_CZEKA_PRACUJ);
    expect(wynik.nieZdazyly).toHaveLength(5);
    expect(logi.join()).not.toContain('wartosc-testowa');
    expect(logi.join()).not.toContain('Invalid API key');
    for (const w of [wynik.wyniki[0], ...wynik.nieZdazyly.map(x => naCzekaPracuj(x, 'hamulec'))]) {
      expect(czyZalegla({ ...w, zrodlo: 'pracuj.pl', przeszlo_filtr_slow_kluczowych: 'tak', data_wykrycia: new Date().toISOString() }, 7, Date.now())).toBe(true);
    }
  });

  it('kontrprzyklad 251 znakow jest odrzucany także bez warstwy HTTP', () => {
    expect(blad).toHaveLength(251);
    expect(zbudujOpis(oferta, ' \n' + blad)).toMatchObject({ etap4_klasa: 'brak_tresci', powod_braku_tresci: 'uwierzytelnienie' });
  });

  it('poprawna oferta z wyrazem error przechodzi, strona innej oferty i sam tytul nie', () => {
    expect(zbudujOpis(oferta, pelna).etap4_klasa).toBe('do_oceny_ai');
    expect(zbudujOpis(oferta, pelna.replace(',oferta,1000000001', ',oferta,10000000010')).etap4_klasa).toBe('brak_tresci');
    expect(zbudujOpis(oferta, 'AI Engineer Firma '.repeat(40)).etap4_klasa).toBe('brak_tresci');
    expect(zbudujOpis(oferta, JSON.stringify({ code: 500, message: 'problem' })).etap4_klasa).toBe('brak_tresci');
  });

  it('timeout jest bezpieczny, a fallback nie akceptuje dowolnego body', async () => {
    const f = vi.fn(async () => { throw new Error('nie loguj tresci wyjatku'); }) as unknown as typeof fetch;
    expect(await pobierzPracuj(oferta.url, 'jina', undefined, f)).toMatchObject({ powod: 'blad_pobrania', tresc: null });
    const w = await pobierzPracuj(oferta.url, 'bezposrednio', undefined, http(200, '<body>Requirements' + 'x'.repeat(400) + '</body>'));
    expect(w.tresc).toBe('');
  });

  it.each(['https://www.pracuj.pl/oferty-pracy', 'https://www.pracuj.pl/praca/inny,oferta,9999999999', 'https://example.com/praca/inny,oferta,1000000001'])
    ('bezposredni redirect na %s nie staje sie opisem', async url => {
      const f = async () => {
        const r = new Response('<section data-test="section-requirements">Nasze wymagania ' + 'AI '.repeat(100) + '</section>');
        Object.defineProperty(r, 'url', { value: url });
        return r;
      };
      expect(await pobierzPracuj(oferta.url, 'bezposrednio', undefined, f as typeof fetch)).toMatchObject({ powod: 'pusta_strona', tresc: null });
    });

  it('bezposredni redirect do kanonicznego adresu tej samej oferty zachowuje sekcje', async () => {
    const f = async () => {
      const r = new Response('<section data-test="section-requirements">Nasze wymagania ' + 'AI '.repeat(100) + '</section>');
      Object.defineProperty(r, 'url', { value: oferta.url });
      return r;
    };
    expect(await pobierzPracuj(oferta.url, 'bezposrednio', undefined, f as typeof fetch)).toMatchObject({ powod: null });
    expect(zbudujOpis(oferta, (await pobierzPracuj(oferta.url, 'bezposrednio', undefined, f as typeof fetch)).tresc).etap4_klasa).toBe('do_oceny_ai');
  });
});
