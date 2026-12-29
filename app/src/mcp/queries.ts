import { z } from 'zod';
import { parsujDate } from '../sheets/dates.js';
import { McpError } from './config.js';
import type { ReadTable, SheetsReader } from './sheets-reader.js';

const limit = z.number().int().min(1).max(50).default(10);
export const offersInput = z.strictObject({ limit, offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0), recommendation: z.enum(['aplikuj', 'obserwuj', 'pomin']).optional() });
export const detailsInput = z.strictObject({ offer_key: z.string().trim().min(1).max(200) });
export const runsInput = z.strictObject({ limit });
export const BASE_OFFER_FIELDS = ['klucz_oferty', 'zrodlo', 'tytul', 'firma', 'lokalizacja', 'url', 'data_wykrycia', 'rekomendacja'] as const;
export const OFFER_FIELDS = [...BASE_OFFER_FIELDS, 'uzasadnienie_rekomendacji', 'najlepszy_profil', 'data_maila'] as const;
export const DETAIL_FIELDS = [...BASE_OFFER_FIELDS, 'uzasadnienie_rekomendacji', 'najlepszy_profil', 'dopasowanie_krok1', 'dopasowanie_krok2',
  'uzasadnienie_krok2', 'liczba_zer_twardych', 'niespelnione_wymagania_twarde', 'rekomendacja_ai', 'regula_kodu', 'wersja_promptu',
  'tryb_pracy', 'widelki_placowe', 'sygnaly_do_sprawdzenia'] as const;
export const RUN_FIELDS = ['start', 'koniec', 'tryb', 'status', 'ocenione_ai', 'aplikuj', 'obserwuj', 'pomin', 'brak_tresci', 'bledy_ai', 'czas_s'] as const;

function requireHeaders(table: ReadTable, fields: readonly string[]) {
  if (fields.some(f => !table.headers.includes(f))) throw new McpError('MISSING_COLUMNS');
}
const project = (row: Record<string, string>, fields: readonly string[]) => Object.fromEntries(fields.map(f => [f, row[f] ?? '']));
function sorted(rows: Record<string, string>[], dateField: string) {
  return rows.map((row, index) => ({ row, index, time: parsujDate(row[dateField]) ?? -Infinity }))
    .sort((a, b) => (a.time === b.time ? b.index - a.index : a.time > b.time ? -1 : 1)).map(x => x.row);
}

export interface QueryOptions { includeNotes?: boolean }

export function createQueries(reader: SheetsReader, options: QueryOptions = {}) {
  const offerFields = options.includeNotes ? [...OFFER_FIELDS, 'notatki'] : OFFER_FIELDS;
  async function listOffers(input: unknown) {
      const args = offersInput.parse(input);
      const table = await reader.read('Oferty');
      requireHeaders(table, BASE_OFFER_FIELDS);
      const matching = sorted(table.rows, 'data_wykrycia')
        .filter(r => r.klucz_oferty?.trim() && (!args.recommendation || r.rekomendacja === args.recommendation));
      const offers = matching.slice(args.offset, args.offset + args.limit).map(r => project(r, offerFields));
      const has_more = args.offset + offers.length < matching.length;
      return { offers, count: offers.length, total: matching.length, offset: args.offset, has_more,
        next_offset: has_more ? args.offset + offers.length : null };
  }
  return {
    listOffers,
    async getOfferDetails(input: unknown) {
      const args = detailsInput.parse(input);
      const table = await reader.read('Oferty');
      requireHeaders(table, [...BASE_OFFER_FIELDS, 'uzasadnienie_rekomendacji']);
      const matches = table.rows.filter(r => r.klucz_oferty === args.offer_key);
      if (matches.length > 1) throw new McpError('DUPLICATE_OFFER_KEY');
      return { found: matches.length === 1, offer: matches.length ? project(matches[0], DETAIL_FIELDS) : null };
    },
    async getRecentRuns(input: unknown) {
      const args = runsInput.parse(input);
      const table = await reader.read('Przebiegi');
      requireHeaders(table, ['start', 'status']);
      const runs = sorted(table.rows, 'start').filter(r => r.start?.trim() || r.status?.trim())
        .slice(0, args.limit).map(r => project(r, RUN_FIELDS));
      return { runs, count: runs.length };
    },
  };
}
