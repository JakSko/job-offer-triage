// Transport i hamulec Pracuj.pl. Bez logowania treści, nagłówków i wyjątków.
import * as cheerio from 'cheerio';
import { createHash } from 'node:crypto';
import type { Rekord } from './classify.js';
import { bladUslugi, zbudujOpis } from './description.js';

export const REKOMENDACJA_CZEKA_PRACUJ = 'NIEOCENIONE (PRACUJ - CZEKA NA POBRANIE)';
/** Retry-After: liczba sekund albo data HTTP; inne wartości = null. */
export function bezpiecznyRetryAfter(value: string | null | undefined): string | null {
  const text = value?.trim() ?? '';
  if (/^\d{1,10}$/.test(text)) return text;
  if (/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(text)) {
    const time = Date.parse(text);
    if (Number.isFinite(time)) return new Date(time).toUTCString();
  }
  return null;
}

/** Odstęp między pobraniami przez Jina. */
export const ODSTEP_JINA_MS = 4000;
const ZNACZNIK_PONOWIENIA = 'Pracuj ponow po: ';
export function czasPonowienia(w: Record<string, any>): number | null {
  const iso = String(w.sygnaly_do_sprawdzenia ?? '').match(/Pracuj ponow po: (\S+)/)?.[1];
  const n = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(n) ? n : null;
}
export interface WynikPobraniaPracuj {
  sposob: 'jina' | 'bezposrednio'; status: number | null; ms: number; bajty: number;
  retryAfter: string | null; powod: string | null; tresc: string | null;
}

export async function pobierzPracuj(url: string, sposob: WynikPobraniaPracuj['sposob'], klucz?: string, f: typeof fetch = fetch): Promise<WynikPobraniaPracuj> {
  const start = Date.now();
  const w: WynikPobraniaPracuj = { sposob, status: null, ms: 0, bajty: 0, retryAfter: null, powod: null, tresc: null };
  try {
    const adres = new URL(url);
    if (adres.protocol !== 'https:' || !['www.pracuj.pl', 'pracuj.pl'].includes(adres.hostname) || adres.username || adres.password
      || !/^\/praca\/.+,oferta,\d+$/.test(adres.pathname)) return { ...w, powod: 'nieprawidlowy_url' };
    const odp = await f(sposob === 'jina' ? 'https://r.jina.ai/' + url : url, {
      headers: sposob === 'jina' && klucz ? { Authorization: 'Bearer ' + klucz } : {},
      signal: AbortSignal.timeout(30_000),
    });
    w.status = odp.status;
    w.retryAfter = bezpiecznyRetryAfter(odp.headers?.get('retry-after'));
    const tekst = await odp.text();
    w.bajty = Buffer.byteLength(tekst);
    w.powod = odp.status === 401 ? 'uwierzytelnienie' : odp.status === 429 ? 'limit_dostawcy'
      : odp.status < 200 || odp.status >= 300 ? 'http_' + odp.status : bladUslugi(tekst);
    if (!w.powod && sposob === 'bezposrednio' && odp.url) {
      const koncowy = new URL(odp.url);
      const id = adres.pathname.match(/,oferta,(\d+)$/)?.[1];
      if (!['www.pracuj.pl', 'pracuj.pl'].includes(koncowy.hostname) || koncowy.pathname.match(/,oferta,(\d+)$/)?.[1] !== id) {
        w.powod = 'pusta_strona';
      }
    }
    if (!w.powod) {
      if (sposob === 'bezposrednio') {
        const $ = cheerio.load(tekst);
        // Bez zapasu do body: strona logowania/wyzwania nie jest ofertą.
        const sekcje = $('section[data-test^="section-"]').toArray().map(el => $(el).text().trim()).filter(Boolean);
        w.tresc = sekcje.join('\n\n');
      } else w.tresc = tekst;
    }
  } catch { w.powod = 'blad_pobrania'; }
  w.ms = Date.now() - start;
  return w;
}

export class PobieraniePracuj {
  private wyniki = new Map<string, WynikPobraniaPracuj>();
  private hamulec: string | null = null;
  private terminPonowienia: string | null = null;
  constructor(private tryb: 'jina' | 'jina-then-direct', private klucz?: string,
    private log: (linia: string) => void = () => {}, private f: typeof fetch = fetch) {}

  zatrzymane = (): string | null => this.hamulec;
  ponowPo = (): string | null => this.terminPonowienia;
  odrocz(iso: string): void {
    if (Number.isFinite(Date.parse(iso)) && Date.parse(iso) > Date.now()) {
      this.terminPonowienia = iso;
      this.hamulec = 'Pracuj.pl: limit_dostawcy';
    }
  }

  pobierzTresc = async (url: string): Promise<string | null> => {
    if (this.hamulec) return null;
    let w = await this.proba(url, 'jina');
    if (w.powod === 'uwierzytelnienie' || w.powod === 'limit_dostawcy') this.hamulec = 'Pracuj.pl: ' + w.powod;
    if (w.powod === 'limit_dostawcy') this.ustawTermin(w);
    // Blokada/awaria Jina: zapas tylko w jawnie wybranym trybie. Nigdy po 401/429.
    if (!this.hamulec && this.tryb === 'jina-then-direct' &&
        (w.powod || /just a moment|attention required|access denied|cf-chl|challenge-platform|target url returned error/i.test((w.tresc ?? '').slice(0, 1500)))) {
      w = await this.proba(url, 'bezposrednio');
      if (w.status === 429) { this.hamulec = 'Pracuj.pl: limit_dostawcy'; this.ustawTermin(w); }
    }
    this.wyniki.set(url, w);
    return w.tresc;
  };

  opis = (oferta: Rekord, tekst: string | null): Rekord => {
    const w = this.wyniki.get(String(oferta.url));
    const opis = zbudujOpis(oferta, tekst);
    const powod = w?.powod ?? opis.powod_braku_tresci;
    const wynik = w?.powod ? { ...opis, powod_braku_tresci: powod,
      rekomendacja: ['uwierzytelnienie', 'limit_dostawcy', 'blad_pobrania'].includes(w.powod) || (w.status ?? 0) >= 500
        ? REKOMENDACJA_CZEKA_PRACUJ : opis.rekomendacja,
      uzasadnienie_rekomendacji: `Nie pobrano tresci oferty: ${powod} (HTTP ${w.status ?? 'brak'}). Bez oceny AI.`,
      ...(this.terminPonowienia ? { sygnaly_do_sprawdzenia: ZNACZNIK_PONOWIENIA + this.terminPonowienia } : {}) } : opis;
    this.log('Pracuj walidacja: ' + JSON.stringify({ id: String(oferta.dedupKey ?? '').split(':')[1],
      klasa: wynik.etap4_klasa, powod: powod ?? null, znaki: String(wynik.opis_oferty ?? '').length,
      sha256: wynik.opis_oferty ? createHash('sha256').update(wynik.opis_oferty).digest('hex') : null }));
    return wynik;
  };

  private async proba(url: string, sposob: WynikPobraniaPracuj['sposob']) {
    const w = await pobierzPracuj(url, sposob, this.klucz, this.f);
    const { tresc: _tresc, ...diag } = w;
    this.log('Pracuj HTTP: ' + JSON.stringify({ id: url.match(/,oferta,(\d+)/)?.[1], ...diag }));
    return w;
  }

  private ustawTermin(w: WynikPobraniaPracuj) {
    const po = w.retryAfter && /^\d+$/.test(w.retryAfter) ? Date.now() + Number(w.retryAfter) * 1000 : Date.parse(w.retryAfter ?? '');
    // Brak/poprawna, lecz przeszła data: krótki odstęp zamiast natychmiastowego ponowienia ręcznego.
    this.terminPonowienia = new Date(Math.max(Number.isFinite(po) ? po : 0, Date.now() + 60_000)).toISOString();
  }
}

export const naCzekaPracuj = (x: Rekord, powod: string, ponowPo?: string | null): Rekord => ({ ...x,
  etap4_klasa: 'pracuj_czeka', rekomendacja: REKOMENDACJA_CZEKA_PRACUJ,
  uzasadnienie_rekomendacji: `Oferta czeka na pobranie w kolejnym przebiegu: ${powod}. Bez oceny AI.`,
  ...(ponowPo ? { sygnaly_do_sprawdzenia: ZNACZNIK_PONOWIENIA + ponowPo } : {}) });
