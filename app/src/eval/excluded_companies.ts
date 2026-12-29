// Firmy wykluczone przed oceną AI (dane przykładowe). Oferta zostaje w arkuszu, ale bez pobierania
// opisu, wywołania AI i kopiowania ocen. Dopasowanie wyłącznie po nazwie firmy publikującej ofertę,
// nigdy po tytule ani opisie. Wzorce: nazwa małymi literami, bez polskich znaków i interpunkcji.
import type { Rekord } from './classify.js';

const FIRMY: [string, RegExp][] = [
  ['Example Tobacco', /^example tobacco\b/],
  ['Przykladowe Kasyno', /^przykladowe kasyno\b/],
];

export function wykluczonaFirma(nazwa: unknown): string | null {
  const tekst = String(nazwa ?? '').replace(/ł/gi, 'l').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return FIRMY.find(([, wzorzec]) => wzorzec.test(tekst))?.[0] ?? null;
}

export function wpisWykluczonejFirmy(oferta: Rekord): Rekord | null {
  const firma = wykluczonaFirma(oferta.company || oferta.firma);
  return firma ? { ...oferta, etap4_klasa: 'wykluczona_firma',
    rekomendacja: 'NIEOCENIONE (WYKLUCZONA FIRMA)',
    uzasadnienie_rekomendacji: `Firma ${firma} jest na liscie wykluczen - bez pobierania opisu, oceny AI i kopiowania ocen.`,
  } : null;
}
