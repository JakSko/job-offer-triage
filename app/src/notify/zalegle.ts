// Pushe bez utraty (DJ-34, 11.11.2026): na GCP ntfy.sh odrzucał wieczorne pushe (HTTP 429, limit liczony na
// współdzielony adres IP), a odrzucony push przepadał. Teraz:
// - jedna ponowna próba po pierwszym 429 w przebiegu, po niej hamulec ntfy (reszta pushy od razu do kolejki),
// - niewysłane pushe trafiają do zakładki "Pushe_zalegle" i idą w kolejnych przebiegach przed bieżącymi,
//   najstarsze pierwsze, z dopiskiem "(opoznione)" w tytule; treść bez zmian (ma datę pierwotnego przebiegu),
// - wpisy starsze niż WAZNOSC_ZALEGLYCH_H wygasają (status "wygasl"), wiersze zostają jako historia.
// Błąd odczytu lub zapisu kolejki nie przerywa przebiegu (ostrzeżenie w kolumnie komunikat).
import type { Arkusz, Tabela, Wiersz, ZmianaKomorek } from '../sheets/client.js';
import { isoWarszawa, parsujDate } from '../sheets/dates.js';
import { BladPusha, wyslijPush } from './ntfy.js';

export const ZAKLADKA_PUSHE_ZALEGLE = 'Pushe_zalegle';
export const KOLUMNY_PUSHE_ZALEGLE = ['utworzono', 'nazwa', 'tytul', 'tresc', 'proby', 'ostatni_blad', 'status', 'wyslano'] as const;
export const WAZNOSC_ZALEGLYCH_H = 72;
export const LIMIT_ZALEGLYCH_NA_PRZEBIEG = 10;
/** Tylko ASCII: tytuł idzie w nagłówku HTTP. */
export const PREFIKS_OPOZNIONE = '(opoznione) ';
const MAKS_CZEKANIA_S = 60;
const CZEKANIE_BEZ_NAGLOWKA_S = 15;
/**
 * Odstęp między kolejnymi pushami w jednym przebiegu. 12.11.2026 07:01 ntfy przyjął 4 pushe w ok. 1 s,
 * a iPhone pokazał powiadomienie tylko dla jednego; seria bez odstępu jest prawdopodobną przyczyną.
 */
export const ODSTEP_PUSHY_S = 5;
export const POWOD_HAMULCA = 'nie wyslano: hamulec ntfy po odrzuceniu 429';

export interface PushDoWyslania {
  nazwa: string;
  tytul: string;
  tresc: string;
  wyslany?: boolean;
  /** Czy w tym przebiegu było żądanie do ntfy (false = pominięty przez hamulec). */
  proba?: boolean;
  blad?: string;
}

export interface ZaleznosciWysylki {
  wyslij?: (url: string, tytul: string, tresc: string) => Promise<void>;
  czekaj?: (ms: number) => Promise<void>;
}

const czekajDomyslnie = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const komunikat = (e: unknown) => (e instanceof Error ? e.message : String(e));
const czy429 = (e: unknown) => e instanceof BladPusha && e.status === 429;

/**
 * Wysyła pushe po kolei, z odstępem ODSTEP_PUSHY_S między kolejnymi żądaniami. Pierwsze 429 w przebiegu: czekanie wg Retry-After (maks. 60 s, bez nagłówka 15 s)
 * i jedna ponowna próba. Kolejne 429 = hamulec: pozostałe pushe nie są wysyłane. Inne błędy nie hamują.
 * Ustawia na pushach `wyslany`, `proba` i `blad`; zwraca opis hamulca albo null.
 */
export async function wyslijZHamulcem(url: string, pushe: PushDoWyslania[], z: ZaleznosciWysylki = {}): Promise<string | null> {
  const wyslij = z.wyslij ?? wyslijPush;
  const czekaj = z.czekaj ?? czekajDomyslnie;
  let hamulec: string | null = null;
  let ponowiono = false;
  let bylaProba = false;
  for (const p of pushe) {
    if (hamulec) { p.proba = false; p.blad = POWOD_HAMULCA; continue; }
    if (bylaProba) await czekaj(ODSTEP_PUSHY_S * 1000);
    bylaProba = true;
    p.proba = true;
    try {
      await wyslij(url, p.tytul, p.tresc);
      p.wyslany = true;
      continue;
    } catch (e) {
      p.blad = komunikat(e);
      if (!czy429(e)) continue;
      if (ponowiono) { hamulec = p.blad; continue; }
      ponowiono = true;
      const s = (e as BladPusha).retryAfterS;
      await czekaj(Math.min(s ?? CZEKANIE_BEZ_NAGLOWKA_S, MAKS_CZEKANIA_S) * 1000);
    }
    try {
      await wyslij(url, p.tytul, p.tresc);
      p.wyslany = true;
      p.blad = undefined;
    } catch (e) {
      p.blad = komunikat(e) + ' (po ponowieniu)';
      if (czy429(e)) hamulec = p.blad;
    }
  }
  return hamulec;
}

/** Podział oczekujących wpisów: do wysłania teraz (najstarsze, maks. limit), wygasłe, pozostałe. */
export function zaplanujZalegle(wiersze: Wiersz[], teraz: number, limit = LIMIT_ZALEGLYCH_NA_PRZEBIEG): { doWyslania: Wiersz[]; wygasle: Wiersz[]; zostaja: Wiersz[] } {
  const czekajace = wiersze.filter(w => w.status === 'czeka');
  const wiek = (w: Wiersz) => parsujDate(w.utworzono);
  // nieczytelna data: traktujemy jak wygasłą, żeby wpis nie krążył bez końca
  const wygasle = czekajace.filter(w => { const t = wiek(w); return t === null || teraz - t > WAZNOSC_ZALEGLYCH_H * 3600_000; });
  const aktywne = czekajace.filter(w => !wygasle.includes(w))
    .sort((a, b) => (wiek(a)! - wiek(b)!) || a._nr - b._nr);
  return { doWyslania: aktywne.slice(0, limit), wygasle, zostaja: aktywne.slice(limit) };
}

export interface WynikWysylki {
  /** Liczba wysłanych zaległych pushy. */
  wyslaneZalegle: number;
  /** Pushe czekające w kolejce po tym przebiegu (wpisy "czeka"). */
  czekajace: number;
  wygasle: number;
  hamulec: string | null;
  /** Problemy z kolejką i niewysłane zaległe (do kolumny komunikat). */
  ostrzezenia: string[];
}

/**
 * Wysyłka pushy przebiegu z kolejką: najpierw zaległe z zakładki, potem bieżące (`biezace` dostają `wyslany`,
 * `proba`, `blad`). Niewysłane bieżące są dopisywane do kolejki. `start` = czas przebiegu (pole utworzono).
 */
export async function wyslijPusheZKolejka(arkusz: Arkusz, url: string, biezace: PushDoWyslania[], start: Date, z: ZaleznosciWysylki & { teraz?: () => number } = {}): Promise<WynikWysylki> {
  const ostrzezenia: string[] = [];
  let tabela: Tabela | null = null;
  let odczytOk = true;
  try {
    if ((await arkusz.zakladki()).includes(ZAKLADKA_PUSHE_ZALEGLE)) {
      tabela = await arkusz.czytaj(ZAKLADKA_PUSHE_ZALEGLE);
      const brak = KOLUMNY_PUSHE_ZALEGLE.filter(k => !tabela!.kolumny.has(k));
      if (brak.length) throw new Error(`brak kolumn: ${brak.join(', ')}`);
    }
  } catch (e) {
    tabela = null;
    odczytOk = false;
    ostrzezenia.push(`Kolejka pushy ("${ZAKLADKA_PUSHE_ZALEGLE}") nieczytelna - zalegle pominiete: ${komunikat(e)}`.slice(0, 200));
  }

  const teraz = (z.teraz ?? Date.now)();
  const plan = zaplanujZalegle(tabela?.wiersze ?? [], teraz);
  const zalegle = plan.doWyslania.map(w => ({ wiersz: w, push: { nazwa: 'zalegle', tytul: PREFIKS_OPOZNIONE + w.tytul, tresc: w.tresc } as PushDoWyslania }));
  const hamulec = await wyslijZHamulcem(url, [...zalegle.map(x => x.push), ...biezace], z);

  const kiedy = isoWarszawa(new Date(teraz));
  const zmiany: ZmianaKomorek[] = plan.wygasle.map(w => ({ nrWiersza: w._nr, wartosci: { status: 'wygasl' } }));
  for (const { wiersz, push } of zalegle) {
    const proby = (Number(wiersz.proby) || 0) + (push.proba ? 1 : 0);
    zmiany.push({ nrWiersza: wiersz._nr, wartosci: push.wyslany
      ? { status: 'wyslany', wyslano: kiedy, proby, ostatni_blad: '' }
      : { proby, ostatni_blad: String(push.blad ?? '').slice(0, 300) } });
  }
  const niewyslane = biezace.filter(p => !p.wyslany);
  const nowe = niewyslane.map(p => ({ utworzono: isoWarszawa(start), nazwa: p.nazwa, tytul: p.tytul, tresc: p.tresc,
    proby: p.proba ? 1 : 0, ostatni_blad: String(p.blad ?? '').slice(0, 300), status: 'czeka', wyslano: '' }));

  const wyslaneZalegle = zalegle.filter(x => x.push.wyslany).length;
  const nieudaneZalegle = zalegle.filter(x => !x.push.wyslany && x.push.proba).length;
  if (nieudaneZalegle) ostrzezenia.push(`ntfy: ${nieudaneZalegle} zaleglych pushy nadal niewyslanych`);

  // dwa niezależne zapisy: błąd aktualizacji starych wpisów nie może zgubić nowych (i odwrotnie)
  let zapisaneNowe = 0;
  if (nowe.length) {
    try {
      if (!odczytOk) throw new Error('kolejka nieczytelna');
      if (!tabela) {
        await arkusz.utworzZakladke(ZAKLADKA_PUSHE_ZALEGLE, [...KOLUMNY_PUSHE_ZALEGLE]);
        tabela = await arkusz.czytaj(ZAKLADKA_PUSHE_ZALEGLE);
      }
      await arkusz.dopisz(tabela, nowe);
      zapisaneNowe = nowe.length;
    } catch (e) {
      ostrzezenia.push(`Kolejka pushy: zapis nieudany - ${nowe.length} pushy utraconych (${komunikat(e)})`.slice(0, 200));
    }
  }
  if (tabela && zmiany.length) {
    try {
      await arkusz.zmien(tabela, zmiany);
    } catch (e) {
      // wysłane zaległe mogą wtedy przyjść drugi raz w kolejnym przebiegu - lepsze niż utrata
      ostrzezenia.push(`Kolejka pushy: aktualizacja statusow nieudana (${komunikat(e)})`.slice(0, 200));
    }
  }

  const pozostaleZalegle = plan.zostaja.length + zalegle.filter(x => !x.push.wyslany).length;
  return { wyslaneZalegle, czekajace: pozostaleZalegle + zapisaneNowe, wygasle: plan.wygasle.length, hamulec, ostrzezenia };
}
