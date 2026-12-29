// Dostęp do Google Sheets API przez konto serwisowe (W-22): zapis RAW, kolumny po nazwie nagłówka,
// zmiany tylko we wskazanych komórkach, wiele zmian w jednym żądaniu.
import { Compute, GoogleAuth } from 'google-auth-library';
import type { Konfiguracja } from '../config.js';

const API = 'https://sheets.googleapis.com/v4/spreadsheets';

export type Wiersz = Record<string, string> & { _nr: number };

export interface Tabela {
  zakladka: string;
  naglowki: string[];
  /** nazwa kolumny -> indeks (0 = A); tylko niepuste nagłówki */
  kolumny: Map<string, number>;
  wiersze: Wiersz[];
}

export interface ZmianaKomorek {
  nrWiersza: number;
  wartosci: Record<string, string | number>;
}

export function literaKolumny(indeks: number): string {
  let s = '';
  for (let n = indeks + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

// Komórka dla updateCells z semantyką RAW: tekst zostaje tekstem (także "=..." i "0012"), liczba liczbą.
const komorka = (v: string | number) =>
  v === '' ? {} : { userEnteredValue: typeof v === 'number' ? { numberValue: v } : { stringValue: v } };

const zakres = (zakladka: string, a1 = '') => encodeURIComponent(`'${zakladka.replace(/'/g, "''")}'` + (a1 ? '!' + a1 : ''));

export class Arkusz {
  private auth: { getClient(): Promise<{ request: Compute['request'] }> };

  constructor(private sheetId: string, konfiguracja: Pick<Konfiguracja, 'GOOGLE_SA_FILE' | 'GOOGLE_SA_JSON_BASE64'> & Partial<Pick<Konfiguracja, 'TRYB' | 'GOOGLE_AUTH_MODE'>>) {
    const scopes = ['https://www.googleapis.com/auth/spreadsheets'];
    if (konfiguracja.TRYB === 'gcp' || konfiguracja.GOOGLE_AUTH_MODE === 'adc') {
      if (konfiguracja.TRYB !== 'gcp' || konfiguracja.GOOGLE_AUTH_MODE !== 'adc' || konfiguracja.GOOGLE_SA_FILE || konfiguracja.GOOGLE_SA_JSON_BASE64) {
        throw new Error('GCP wymaga adc bez prywatnego klucza Google');
      }
      // Provider ADC z metadanych Cloud Run. Bez fallbacku na plik ADC dewelopera.
      const klient = new Compute({ scopes });
      this.auth = { getClient: async () => klient };
      return;
    }
    this.auth = konfiguracja.GOOGLE_SA_JSON_BASE64
      ? new GoogleAuth({ credentials: JSON.parse(Buffer.from(konfiguracja.GOOGLE_SA_JSON_BASE64, 'base64').toString('utf8')), scopes })
      : new GoogleAuth({ keyFile: konfiguracja.GOOGLE_SA_FILE, scopes });
  }

  private async zadanie<T = any>(metoda: 'GET' | 'POST', sciezka: string, tresc?: unknown): Promise<T> {
    const klient = await this.auth.getClient();
    for (let proba = 1; ; proba++) {
      try {
        const odp = await klient.request<T>({ url: `${API}/${this.sheetId}${sciezka}`, method: metoda, data: tresc });
        return odp.data;
      } catch (e: any) {
        const status = e?.response?.status;
        if ((status === 429 || status >= 500) && proba < 4) {
          await new Promise(r => setTimeout(r, proba * 5000));
          continue;
        }
        const opis = e?.response?.data?.error?.message || e?.message || String(e);
        throw new Error(`Google Sheets (${status ?? 'brak odpowiedzi'}): ${opis}`);
      }
    }
  }

  async zakladki(): Promise<string[]> {
    const meta = await this.zadanie<{ sheets: { properties: { title: string } }[] }>('GET', '?fields=sheets.properties.title');
    return meta.sheets.map(s => s.properties.title);
  }

  async utworzZakladke(nazwa: string, naglowki: string[]): Promise<void> {
    await this.zadanie('POST', ':batchUpdate', { requests: [{ addSheet: { properties: { title: nazwa, gridProperties: { frozenRowCount: 1 } } } }] });
    await this.zadanie('POST', `/values/${zakres(nazwa, 'A1')}:append?valueInputOption=RAW`, { values: [naglowki] });
  }

  async czytaj(zakladka: string): Promise<Tabela> {
    const dane = await this.zadanie<{ values?: string[][] }>('GET', `/values/${zakres(zakladka)}?valueRenderOption=FORMATTED_VALUE`);
    const [naglowkiSurowe = [], ...reszta] = dane.values ?? [];
    const naglowki = naglowkiSurowe.map(n => String(n ?? '').trim());
    const kolumny = new Map<string, number>();
    naglowki.forEach((n, i) => {
      if (!n) return;
      if (kolumny.has(n)) throw new Error(`Zakladka "${zakladka}": zdublowany naglowek "${n}"`);
      kolumny.set(n, i);
    });
    const wiersze = reszta.map((w, i) => {
      const wiersz = { _nr: i + 2 } as Wiersz;
      for (const [n, idx] of kolumny) wiersz[n] = String(w[idx] ?? '');
      return wiersz;
    });
    return { zakladka, naglowki, kolumny, wiersze };
  }

  /** Dopisuje wiersze na końcu tabeli; zwraca numery nowych wierszy (w kolejności podanych rekordów). */
  async dopisz(tabela: Tabela, rekordy: Record<string, string | number>[]): Promise<number[]> {
    if (rekordy.length === 0) return [];
    const values = rekordy.map(r => {
      const w: (string | number)[] = new Array(tabela.naglowki.length).fill('');
      for (const [k, v] of Object.entries(r)) {
        const idx = tabela.kolumny.get(k);
        if (idx === undefined) throw new Error(`Zakladka "${tabela.zakladka}": brak kolumny "${k}"`);
        w[idx] = v;
      }
      return w;
    });
    // Bez `values:append`: Google sam zgaduje tam koniec "tabeli" i mylił się dwa razy - przy pustym wierszu
    // w środku (zgłoszenie 12.10.2026) i od 27.11 wstawiał nowe wiersze nad ostatnim wierszem, mimo kotwicy
    // w tym wierszu (zgłoszenie 07.12.2026, przyczyna po stronie Google nieustalona). Tu miejsce wskazuje
    // aplikacja: jedno niepodzielne żądanie wstawia nowe wiersze tuż pod ostatnim zapełnionym (wiersze
    // poniżej przesuwają się w dół, nic nie jest nadpisywane) i wpisuje wartości jak RAW.
    const ostatniWiersz = tabela.wiersze.length + 1; // 1 = sam nagłówek
    const { sheetId, rowCount } = await this.wlasciwosciZakladki(tabela.zakladka);
    await this.zadanie('POST', ':batchUpdate', { requests: [
      { insertDimension: {
        range: { sheetId, dimension: 'ROWS', startIndex: ostatniWiersz, endIndex: ostatniWiersz + values.length },
        // format jak pusty wiersz poniżej; gdy pod danymi nie ma już wierszy, jak wiersz powyżej
        inheritFromBefore: ostatniWiersz >= rowCount,
      } },
      { updateCells: {
        start: { sheetId, rowIndex: ostatniWiersz, columnIndex: 0 },
        rows: values.map(w => ({ values: w.map(komorka) })),
        fields: 'userEnteredValue',
      } },
    ] });
    // `tabela` zostaje bez zmian (przebieg dalej liczy kolejki na stanie sprzed dopisania). Drugie dopisanie
    // z tej samej tabeli wstawiłoby wiersze nad pierwszymi (bez nadpisania); przed nim trzeba `czytaj`.
    return rekordy.map((_, i) => ostatniWiersz + 1 + i);
  }

  private async wlasciwosciZakladki(nazwa: string): Promise<{ sheetId: number; rowCount: number }> {
    const meta = await this.zadanie<{ sheets: { properties: { sheetId: number; title: string; gridProperties: { rowCount: number } } }[] }>(
      'GET', '?fields=sheets.properties(sheetId,title,gridProperties.rowCount)');
    const p = meta.sheets.find(s => s.properties.title === nazwa)?.properties;
    if (!p) throw new Error(`Google Sheets: brak zakladki "${nazwa}"`);
    return { sheetId: p.sheetId, rowCount: p.gridProperties.rowCount };
  }

  /** Zmienia tylko wskazane komórki (po nazwie kolumny); sąsiadujące kolumny łączy w jeden zakres. */
  async zmien(tabela: Tabela, zmiany: ZmianaKomorek[]): Promise<void> {
    const data: { range: string; values: (string | number)[][] }[] = [];
    for (const z of zmiany) {
      const pola = Object.entries(z.wartosci).map(([k, v]) => {
        const idx = tabela.kolumny.get(k);
        if (idx === undefined) throw new Error(`Zakladka "${tabela.zakladka}": brak kolumny "${k}"`);
        return { idx, v };
      }).sort((a, b) => a.idx - b.idx);
      for (let i = 0; i < pola.length;) {
        let j = i;
        while (j + 1 < pola.length && pola[j + 1].idx === pola[j].idx + 1) j++;
        data.push({
          range: `'${tabela.zakladka}'!${literaKolumny(pola[i].idx)}${z.nrWiersza}:${literaKolumny(pola[j].idx)}${z.nrWiersza}`,
          values: [pola.slice(i, j + 1).map(p => p.v)],
        });
        i = j + 1;
      }
    }
    if (data.length === 0) return;
    await this.zadanie('POST', '/values:batchUpdate', { valueInputOption: 'RAW', data });
  }
}
