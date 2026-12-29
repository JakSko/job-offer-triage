// Pushe bez utraty (DJ-34): opis błędu ntfy bez tematu, ponowienie po 429, hamulec ntfy, kolejka zaległych
// w zakładce "Pushe_zalegle" i pełny przebieg (odrzucenie, potem dosłanie). Bez prawdziwych wywołań sieciowych.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { wczytajKonfiguracje } from '../../src/config.js';
import { BladPusha, opisBleduNtfy, sekundyRetryAfter, wyslijPush } from '../../src/notify/ntfy.js';
import {
  KOLUMNY_PUSHE_ZALEGLE, LIMIT_ZALEGLYCH_NA_PRZEBIEG, ODSTEP_PUSHY_S, POWOD_HAMULCA, PREFIKS_OPOZNIONE, ZAKLADKA_PUSHE_ZALEGLE,
  wyslijPusheZKolejka, wyslijZHamulcem, zaplanujZalegle, type PushDoWyslania,
} from '../../src/notify/zalegle.js';
import { wykonajPrzebieg } from '../../src/pipeline.js';
import { KOLUMNY_PRZEBIEGI } from '../../src/runlog.js';
import type { Arkusz, Wiersz } from '../../src/sheets/client.js';
import { isoWarszawa } from '../../src/sheets/dates.js';
import { KOLUMNY_WYMAGANE_OFERTY } from '../../src/sheets/oferty.js';

const TEMAT = 'jakis-temat-testowy-9f8e7d';
const URL_NTFY = `https://ntfy.sh/${TEMAT}`;
const ODP_429 = JSON.stringify({ code: 42908, http: 429, error: 'limit reached: daily message quota reached', link: 'https://ntfy.sh/docs/publish/#limitations' });

// arkusz w pamięci: ta sama semantyka co prawdziwy klient (nieznana kolumna = błąd)
type Tab = { naglowki: string[]; wiersze: Record<string, string>[] };
const { stan, ArkuszPamiec } = vi.hoisted(() => {
const stan = { tabele: {} as Record<string, { naglowki: string[]; wiersze: Record<string, string>[] }>, bledy: {} as Record<string, string> };
class ArkuszPamiec {
  async zakladki() { if (stan.bledy.zakladki) throw new Error(stan.bledy.zakladki); return Object.keys(stan.tabele); }
  async utworzZakladke(nazwa: string, naglowki: string[]) { stan.tabele[nazwa] = { naglowki, wiersze: [] }; }
  async czytaj(zakladka: string) {
    const t = stan.tabele[zakladka];
    if (!t) throw new Error(`brak zakladki ${zakladka}`);
    return { zakladka, naglowki: t.naglowki, kolumny: new Map(t.naglowki.map((n, i) => [n, i] as const)),
      wiersze: t.wiersze.map((w, i) => ({ ...Object.fromEntries(t.naglowki.map(n => [n, w[n] ?? ''])), _nr: i + 2 }) as Wiersz) };
  }
  async dopisz(tabela: { zakladka: string }, rekordy: Record<string, string | number>[]) {
    if (stan.bledy.dopisz) throw new Error(stan.bledy.dopisz);
    const t = stan.tabele[tabela.zakladka];
    return rekordy.map(r => {
      for (const k of Object.keys(r)) if (!t.naglowki.includes(k)) throw new Error(`brak kolumny "${k}"`);
      t.wiersze.push(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, String(v)])));
      return t.wiersze.length + 1;
    });
  }
  async zmien(tabela: { zakladka: string }, zmiany: { nrWiersza: number; wartosci: Record<string, string | number> }[]) {
    if (stan.bledy.zmien) throw new Error(stan.bledy.zmien);
    const t = stan.tabele[tabela.zakladka];
    for (const z of zmiany) {
      for (const k of Object.keys(z.wartosci)) if (!t.naglowki.includes(k)) throw new Error(`brak kolumny "${k}"`);
      Object.assign(t.wiersze[z.nrWiersza - 2], Object.fromEntries(Object.entries(z.wartosci).map(([k, v]) => [k, String(v)])));
    }
  }
}
return { stan, ArkuszPamiec };
});

vi.mock('../../src/sheets/client.js', async importOriginal => {
  const oryginal = await importOriginal<typeof import('../../src/sheets/client.js')>();
  return { ...oryginal, Arkusz: class { constructor() { return new ArkuszPamiec(); } } };
});

const arkusz = () => new ArkuszPamiec() as unknown as Arkusz;
const push = (nazwa: string, n = 1): PushDoWyslania => ({ nazwa, tytul: `Oferty pracy - ${nazwa} ${n}`, tresc: `tresc ${nazwa} ${n}` });
const blad429 = (s: number | null = null) => new BladPusha('ntfy: push "x" odrzucony, status 429', 429, s);
const zalegla = (godzinTemu: number, n: number, teraz: number, status = 'czeka') => ({
  utworzono: isoWarszawa(new Date(teraz - godzinTemu * 3600_000)), nazwa: 'oceny', tytul: `Stary ${n}`, tresc: `stara tresc ${n}`,
  proby: '1', ostatni_blad: 'ntfy: push odrzucony, status 429', status, wyslano: '' });

beforeEach(() => { stan.tabele = {}; stan.bledy = {}; });
afterEach(() => { vi.unstubAllGlobals(); });

describe('opis bledu ntfy i Retry-After', () => {
  it('bierze tylko kod i opis, bez linku i tematu', () => {
    expect(opisBleduNtfy(ODP_429, URL_NTFY)).toBe('42908 limit reached: daily message quota reached');
    const zTematem = JSON.stringify({ code: 40301, error: `forbidden for topic ${TEMAT} see https://x.y/z?a=1` });
    const opis = opisBleduNtfy(zTematem, URL_NTFY);
    expect(opis).not.toContain(TEMAT);
    expect(opis).not.toContain('https');
    expect(opis).toContain('[temat]');
    expect(opisBleduNtfy('<html>Too many</html>', URL_NTFY)).toBe('');
    expect(opisBleduNtfy('', URL_NTFY)).toBe('');
  });

  it('Retry-After: sekundy, data HTTP, inne = null', () => {
    expect(sekundyRetryAfter('30')).toBe(30);
    const teraz = Date.parse('2026-11-11T10:00:00Z');
    expect(sekundyRetryAfter('Wed, 11 Nov 2026 10:01:00 GMT', teraz)).toBe(60);
    expect(sekundyRetryAfter('za chwile')).toBeNull();
    expect(sekundyRetryAfter(null)).toBeNull();
  });

  it('wyslijPush przy 429: BladPusha z kodem ntfy i Retry-After, bez tematu w komunikacie', async () => {
    vi.stubGlobal('fetch', async () => new Response(ODP_429, { status: 429, headers: { 'Retry-After': '20' } }));
    const e = await wyslijPush(URL_NTFY, 'Oferty pracy - nowe oceny (LinkedIn)', 'tresc').catch(x => x);
    expect(e).toBeInstanceOf(BladPusha);
    expect(e.status).toBe(429);
    expect(e.retryAfterS).toBe(20);
    expect(e.message).toBe('ntfy: push "Oferty pracy - nowe oceny (LinkedIn)" odrzucony, status 429 (42908 limit reached: daily message quota reached), Retry-After 20 s');
    expect(e.message).not.toContain(TEMAT);
  });

  it('wyslijPush przy bledzie sieci: BladPusha bez statusu', async () => {
    vi.stubGlobal('fetch', async () => { throw new TypeError('fetch failed'); });
    const e = await wyslijPush(URL_NTFY, 'T', 'tresc').catch(x => x);
    expect(e).toBeInstanceOf(BladPusha);
    expect(e.status).toBeNull();
  });
});

describe('wysylka z ponowieniem i hamulcem ntfy', () => {
  it('pierwsze 429: czekanie wg Retry-After i jedno ponowienie; kolejne 429 = hamulec, reszta bez zadan', async () => {
    const odpowiedzi: (Error | null)[] = [blad429(7), null, null, blad429()];
    const wyslij = vi.fn(async () => { const o = odpowiedzi.shift(); if (o) throw o; });
    const czekaj = vi.fn(async (_ms: number) => {});
    const pushe = [push('a'), push('b'), push('c'), push('d')];
    const hamulec = await wyslijZHamulcem(URL_NTFY, pushe, { wyslij, czekaj });
    // 7000 = Retry-After 7 s przed ponowieniem; potem odstep przed "b" i "c"; po hamulcu bez czekania
    expect(czekaj.mock.calls.map(c => c[0])).toEqual([7000, ODSTEP_PUSHY_S * 1000, ODSTEP_PUSHY_S * 1000]);
    expect(pushe.map(p => [p.wyslany ?? false, p.proba])).toEqual([[true, true], [true, true], [false, true], [false, false]]);
    expect(wyslij).toHaveBeenCalledTimes(4);
    expect(hamulec).toContain('status 429');
    expect(pushe[3].blad).toBe(POWOD_HAMULCA);
  });

  it('429 takze po ponowieniu: hamulec od razu; czekanie maks. 60 s, bez naglowka 15 s', async () => {
    const czekaj = vi.fn(async () => {});
    const pushe = [push('a'), push('b')];
    expect(await wyslijZHamulcem(URL_NTFY, pushe, { wyslij: async () => { throw blad429(3600); }, czekaj })).toContain('po ponowieniu');
    expect(czekaj).toHaveBeenCalledWith(60_000);
    expect(pushe[1].proba).toBe(false);
    const czekaj2 = vi.fn(async () => {});
    await wyslijZHamulcem(URL_NTFY, [push('a')], { wyslij: async () => { throw blad429(); }, czekaj: czekaj2 });
    expect(czekaj2).toHaveBeenCalledWith(15_000);
  });

  it('inne bledy (siec, 500) nie wlaczaja hamulca i nie sa ponawiane', async () => {
    const wyslij = vi.fn(async (_u: string, tytul: string) => { if (tytul.includes(' a ')) throw new BladPusha('500', 500, null); });
    const czekaj = vi.fn(async (_ms: number) => {});
    const pushe = [push('a'), push('b')];
    expect(await wyslijZHamulcem(URL_NTFY, pushe, { wyslij, czekaj })).toBeNull();
    expect(pushe.map(p => p.wyslany ?? false)).toEqual([false, true]);
    // tylko odstep miedzy pushami, bez czekania na ponowienie
    expect(czekaj.mock.calls.map(c => c[0])).toEqual([ODSTEP_PUSHY_S * 1000]);
    expect(wyslij).toHaveBeenCalledTimes(2);
  });

  it('odstep miedzy kolejnymi pushami: przed kazdym poza pierwszym; jeden push bez czekania', async () => {
    const zdarzenia: string[] = [];
    const wyslij = async (_u: string, tytul: string) => { zdarzenia.push(tytul); };
    const czekaj = async (ms: number) => { zdarzenia.push('czekaj ' + ms); };
    const pushe = [push('a'), push('b'), push('c'), push('d')];
    expect(await wyslijZHamulcem(URL_NTFY, pushe, { wyslij, czekaj })).toBeNull();
    const odstep = 'czekaj ' + ODSTEP_PUSHY_S * 1000;
    expect(zdarzenia).toEqual([pushe[0].tytul, odstep, pushe[1].tytul, odstep, pushe[2].tytul, odstep, pushe[3].tytul]);
    const czekaj1 = vi.fn(async () => {});
    await wyslijZHamulcem(URL_NTFY, [push('a')], { wyslij: async () => {}, czekaj: czekaj1 });
    expect(czekaj1).not.toHaveBeenCalled();
  });
});

describe('plan zaleglych', () => {
  const teraz = Date.parse('2026-11-11T10:00:00Z');
  const w = (r: Record<string, string>, nr: number) => ({ ...r, _nr: nr }) as Wiersz;

  it('najstarsze pierwsze, limit na przebieg, wygasanie po 72 h, nieczytelna data = wygasla, inne statusy pomijane', () => {
    const wiersze = [
      w(zalegla(10, 1, teraz), 2), w(zalegla(80, 2, teraz), 3), w(zalegla(30, 3, teraz), 4),
      w(zalegla(5, 4, teraz, 'wyslany'), 5), w({ ...zalegla(1, 5, teraz), utworzono: 'wczoraj' }, 6),
      ...Array.from({ length: LIMIT_ZALEGLYCH_NA_PRZEBIEG }, (_, i) => w(zalegla(2, 10 + i, teraz), 7 + i)),
    ];
    const plan = zaplanujZalegle(wiersze, teraz);
    expect(plan.wygasle.map(x => x.tytul).sort()).toEqual(['Stary 2', 'Stary 5']);
    expect(plan.doWyslania).toHaveLength(LIMIT_ZALEGLYCH_NA_PRZEBIEG);
    expect(plan.doWyslania.slice(0, 2).map(x => x.tytul)).toEqual(['Stary 3', 'Stary 1']);
    expect(plan.zostaja).toHaveLength(2);
  });
});

describe('kolejka w arkuszu', () => {
  const start = new Date('2026-11-11T20:00:20Z');
  const teraz = () => start.getTime();

  it('wszystko wyslane i brak zakladki: zakladka nie powstaje', async () => {
    const pushe = [push('oceny'), push('heartbeat')];
    const w = await wyslijPusheZKolejka(arkusz(), URL_NTFY, pushe, start, { wyslij: async () => {}, czekaj: async () => {}, teraz });
    expect(w).toMatchObject({ wyslaneZalegle: 0, czekajace: 0, hamulec: null, ostrzezenia: [] });
    expect(stan.tabele[ZAKLADKA_PUSHE_ZALEGLE]).toBeUndefined();
  });

  it('hamulec: niewyslane trafiaja do nowej zakladki ze statusem czeka', async () => {
    const pushe = [push('oceny'), push('problemy-linkedin'), push('heartbeat')];
    const w = await wyslijPusheZKolejka(arkusz(), URL_NTFY, pushe, start, { wyslij: async () => { throw blad429(); }, czekaj: async () => {}, teraz });
    const t = stan.tabele[ZAKLADKA_PUSHE_ZALEGLE];
    expect(t.naglowki).toEqual([...KOLUMNY_PUSHE_ZALEGLE]);
    expect(t.wiersze.map(r => [r.nazwa, r.status, r.proby])).toEqual([['oceny', 'czeka', '1'], ['problemy-linkedin', 'czeka', '0'], ['heartbeat', 'czeka', '0']]);
    expect(t.wiersze[0].utworzono).toBe(isoWarszawa(start));
    expect(t.wiersze[0].tresc).toBe('tresc oceny 1');
    expect(t.wiersze[1].ostatni_blad).toBe(POWOD_HAMULCA);
    expect(w.czekajace).toBe(3);
    expect(w.hamulec).toContain('429');
  });

  it('zalegle idą przed biezacymi, z dopiskiem w tytule; statusy wyslany i wygasl', async () => {
    stan.tabele[ZAKLADKA_PUSHE_ZALEGLE] = { naglowki: [...KOLUMNY_PUSHE_ZALEGLE], wiersze: [
      zalegla(14, 1, teraz()), zalegla(100, 2, teraz()), zalegla(9, 3, teraz(), 'wyslany')] };
    const tytuly: string[] = [];
    const w = await wyslijPusheZKolejka(arkusz(), URL_NTFY, [push('oceny')], start, { wyslij: async (_u, tytul) => { tytuly.push(tytul); }, czekaj: async () => {}, teraz });
    expect(tytuly).toEqual([PREFIKS_OPOZNIONE + 'Stary 1', 'Oferty pracy - oceny 1']);
    const t = stan.tabele[ZAKLADKA_PUSHE_ZALEGLE].wiersze;
    expect(t.map(r => r.status)).toEqual(['wyslany', 'wygasl', 'wyslany']);
    expect(t[0]).toMatchObject({ proby: '2', ostatni_blad: '', wyslano: isoWarszawa(start) });
    expect(w).toMatchObject({ wyslaneZalegle: 1, czekajace: 0, wygasle: 1 });
  });

  it('zalegla nadal odrzucona: zostaje w kolejce z kolejna proba', async () => {
    stan.tabele[ZAKLADKA_PUSHE_ZALEGLE] = { naglowki: [...KOLUMNY_PUSHE_ZALEGLE], wiersze: [zalegla(14, 1, teraz())] };
    const w = await wyslijPusheZKolejka(arkusz(), URL_NTFY, [], start, { wyslij: async () => { throw new BladPusha('500', 500, null); }, teraz });
    expect(stan.tabele[ZAKLADKA_PUSHE_ZALEGLE].wiersze[0]).toMatchObject({ status: 'czeka', proby: '2', ostatni_blad: '500' });
    expect(w.czekajace).toBe(1);
    expect(w.ostrzezenia).toContain('ntfy: 1 zaleglych pushy nadal niewyslanych');
  });

  it('kolejka nieczytelna: biezace i tak wysylane, niewyslane zgloszone jako utracone, bez wyjatku', async () => {
    stan.bledy.zakladki = 'Google Sheets (503)';
    const ok = await wyslijPusheZKolejka(arkusz(), URL_NTFY, [push('oceny')], start, { wyslij: async () => {}, teraz });
    expect(ok.ostrzezenia[0]).toContain('nieczytelna');
    const zle = await wyslijPusheZKolejka(arkusz(), URL_NTFY, [push('oceny')], start, { wyslij: async () => { throw new BladPusha('500', 500, null); }, teraz });
    expect(zle.ostrzezenia.join(' ')).toContain('1 pushy utraconych');
  });

  it('blad aktualizacji statusow nie blokuje dopisania nowych', async () => {
    stan.tabele[ZAKLADKA_PUSHE_ZALEGLE] = { naglowki: [...KOLUMNY_PUSHE_ZALEGLE], wiersze: [zalegla(14, 1, teraz())] };
    stan.bledy.zmien = 'Google Sheets (500)';
    const w = await wyslijPusheZKolejka(arkusz(), URL_NTFY, [push('oceny')], start,
      { wyslij: async (_u, tytul) => { if (!tytul.startsWith(PREFIKS_OPOZNIONE)) throw new BladPusha('500', 500, null); }, czekaj: async () => {}, teraz });
    expect(stan.tabele[ZAKLADKA_PUSHE_ZALEGLE].wiersze).toHaveLength(2);
    expect(w.ostrzezenia.join(' ')).toContain('aktualizacja statusow nieudana');
  });
});

describe('caly przebieg: podsumowanie dnia odrzucone, potem doslane', () => {
  let ntfy: { status: number; body: string; headers?: Record<string, string> };
  let wyslane: { url: string; tytul: string; tresc: string }[];

  beforeEach(() => {
    stan.tabele = {
      Oferty: { naglowki: [...KOLUMNY_WYMAGANE_OFERTY], wiersze: [] } as Tab,
      Przebiegi: { naglowki: [...KOLUMNY_PRZEBIEGI], wiersze: [] } as Tab,
    };
    wyslane = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (String(url) !== URL_NTFY) throw new Error('nieoczekiwane zadanie sieciowe: ' + url);
      wyslane.push({ url: String(url), tytul: (init?.headers as Record<string, string>).Title, tresc: String(init?.body) });
      return new Response(ntfy.body, { status: ntfy.status, headers: ntfy.headers });
    });
  });

  const przebieg = () => wykonajPrzebieg({
    konfiguracja: wczytajKonfiguracje({ TRYB: 'laptop', SHEET_ID: 'arkusz-testowy-123', GOOGLE_SA_FILE: 'x.json', NTFY_URL: URL_NTFY,
      HEARTBEAT_GODZINA: '0', CV_MASTER_FILE: 'nie-ma-takiego-pliku.docx' } as NodeJS.ProcessEnv),
    maile: [], dryRun: false, limitAi: 30, czekajPush: async () => {}, log: () => {} });

  it('przebieg 1: 429 dwa razy, push w kolejce; przebieg 2: zalegly przed biezacym, oba doszly', async () => {
    ntfy = { status: 429, body: ODP_429, headers: { 'Retry-After': '0' } };
    await przebieg();
    expect(wyslane.map(x => x.tytul)).toEqual(['Oferty pracy - podsumowanie dnia', 'Oferty pracy - podsumowanie dnia']);
    const p1 = stan.tabele.Przebiegi.wiersze[0];
    expect(p1).toMatchObject({ status: 'ok', pushe: '' });
    expect(p1.heartbeat_wyslany ?? '').toBe('');
    expect(p1.komunikat).toContain('odrzucony, status 429 (42908 limit reached: daily message quota reached), Retry-After 0 s (po ponowieniu)');
    expect(p1.komunikat).toContain('ntfy: w kolejce zaleglych 1');
    expect(p1.komunikat).not.toContain(TEMAT);
    expect(stan.tabele[ZAKLADKA_PUSHE_ZALEGLE].wiersze.map(r => [r.nazwa, r.status])).toEqual([['heartbeat', 'czeka']]);

    ntfy = { status: 200, body: '{}' };
    wyslane = [];
    await przebieg();
    expect(wyslane.map(x => x.tytul)).toEqual([PREFIKS_OPOZNIONE + 'Oferty pracy - podsumowanie dnia', 'Oferty pracy - podsumowanie dnia']);
    expect(wyslane[0].tresc).toBe(stan.tabele[ZAKLADKA_PUSHE_ZALEGLE].wiersze[0].tresc);
    expect(stan.tabele.Przebiegi.wiersze[1]).toMatchObject({ status: 'ok', pushe: 'zalegle x1, heartbeat', heartbeat_wyslany: 'tak' });
    expect(stan.tabele[ZAKLADKA_PUSHE_ZALEGLE].wiersze[0].status).toBe('wyslany');
    expect(stan.tabele.Oferty.wiersze).toHaveLength(0);
  });

  it('na sucho: kolejka nie jest czytana ani zapisywana, nic nie idzie do ntfy', async () => {
    ntfy = { status: 429, body: ODP_429 };
    await wykonajPrzebieg({
      konfiguracja: wczytajKonfiguracje({ TRYB: 'laptop', SHEET_ID: 'arkusz-testowy-123', GOOGLE_SA_FILE: 'x.json', NTFY_URL: URL_NTFY,
        HEARTBEAT_GODZINA: '0', CV_MASTER_FILE: 'nie-ma-takiego-pliku.docx' } as NodeJS.ProcessEnv),
      maile: [], dryRun: true, limitAi: 30, log: () => {} });
    expect(wyslane).toHaveLength(0);
    expect(stan.tabele[ZAKLADKA_PUSHE_ZALEGLE]).toBeUndefined();
  });
});
