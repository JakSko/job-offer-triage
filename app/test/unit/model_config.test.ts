import { describe, expect, it } from 'vitest';
import { wczytajKonfiguracje } from '../../src/config.js';
import { ocenOferty } from '../../src/eval/evaluate.js';
import { zbudujZapytanie } from '../../src/eval/openai.js';

const env = { TRYB: 'railway', SHEET_ID: 'test-sheet-12345', GOOGLE_SA_JSON_BASE64: 'e30=' };
describe('model i reasoning dla ocen ofert', () => {
  it('domyslnie GPT-6 Luna / medium, jawne ustawienia maja pierwszenstwo', () => {
    expect(wczytajKonfiguracje(env)).toMatchObject({ OPENAI_MODEL: 'gpt-6-luna', OPENAI_REASONING_EFFORT: 'medium' });
    expect(wczytajKonfiguracje({ ...env, OPENAI_MODEL: 'gpt-5.6-luna', OPENAI_REASONING_EFFORT: 'high' }))
      .toMatchObject({ OPENAI_MODEL: 'gpt-5.6-luna', OPENAI_REASONING_EFFORT: 'high' });
    expect(() => wczytajKonfiguracje({ ...env, OPENAI_REASONING_EFFORT: 'bledny' })).toThrow();
  });
  it('Responses API dostaje reasoning.effort, historyczne wywolania bez parametru bez zmian', () => {
    expect(zbudujZapytanie({}, 'gpt-6-luna', 'instrukcja', 'medium').openai_request)
      .toMatchObject({ model: 'gpt-6-luna', reasoning: { effort: 'medium' } });
    expect(zbudujZapytanie({}, 'gpt-5.6-luna', 'instrukcja').openai_request).not.toHaveProperty('reasoning');
  });
  it('konfiguracja przechodzi przez ocene oferty do faktycznego zadania API', async () => {
    const requests: any[] = [];
    await ocenOferty([{ dedupKey: 'test:1', url: 'https://example.com' }], [], {
      model: 'gpt-6-luna', reasoningEffort: 'medium', instrukcja: 'instrukcja', wersja: 'test', termin: Infinity, log: () => {},
    }, {
      pobierzTresc: async () => 'tresc',
      zbudujOpis: oferta => ({ ...oferta, etap4_klasa: 'do_oceny_ai', opis_oferty: 'tresc' }),
      wywolajModel: async request => { requests.push(request); return { error: { message: 'kontrolowana atrapa' } }; },
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ model: 'gpt-6-luna', reasoning: { effort: 'medium' } });
  });
});
