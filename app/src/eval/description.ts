// "Etap4: zbuduj opis + ekstrakcja kodem" (config/etap4_zbuduj_opis.js, W-11): z surowej odpowiedzi
// czytnika Jina robi opis oferty dla modelu, wykrywa blokadę / pustą stronę / błąd pobrania i wyciąga
// kodem tryb pracy, widełki oraz podpowiedź poziomu stanowiska.
import type { Rekord } from './classify.js';

const MAX_ZNAKOW_OPISU = 15000;
const WZORZEC_BLOKADY = /just a moment|attention required|access denied|enable javascript and cookies|cf-chl|challenge-platform|target url returned error/i;

/** Błąd usługi może przyjść także z HTTP 200. Nie szukamy słowa error w opisie pracy. */
export function bladUslugi(surowy: string): string | null {
  try {
    const b = JSON.parse(surowy.trim());
    if (b && typeof b === 'object' && !Array.isArray(b)) {
      const komunikat = [b.name, b.message, b.readableMessage].join(' ');
      if (/AuthenticationFailedError|Invalid API key/i.test(komunikat)) return 'uwierzytelnienie';
      if (Number(b.code) >= 400 || Number(b.status) >= 400 || b.error) return 'blad_uslugi';
    }
  } catch { /* Zwykły opis Markdown/HTML nie jest JSON-em. */ }
  return null;
}

export function maSekcjeOferty(tekst: string): boolean {
  return /two[jó]j zakres obowi[aą]zk[oó]w|nasze wymagania|wymagania|obowi[aą]zki|opis stanowiska|your responsibilities|what you(?:['’]ll| will) do|requirements|qualifications|job description|about the role/i.test(tekst);
}

export function extractTrybPracy(text: string): string {
  const t = text.toLowerCase();
  // Jawny model hybrydowy ma pierwszenstwo przed benefitem "remote work opportunities".
  if (/(?:praca|tryb(?: pracy)?|model(?: pracy)?|system(?: pracy)?)\s*:?\s*(?:w\s+)?hybryd|hybryd\w*\s+(?:prac|tryb|model|system)|hybrid\s+(?:work(?:ing)?|model|mode)|work(?:ing)?\s+(?:in\s+)?(?:a\s+)?hybrid/.test(t)) return 'hybrydowo';
  if (/zdaln|remote/.test(t)) return 'zdalnie';
  if (/hybryd|hybrid/.test(t)) return 'hybrydowo';
  if (/stacjonarn|on-site|onsite|w biurze|office based/.test(t)) return 'stacjonarnie';
  return '';
}
export function extractWidelki(text: string): string {
  const m = text.match(/(\d+(?:[ \u00a0]\d{3})*(?:[,.]\d{1,2})?)\s*[-–—]\s*(\d+(?:[ \u00a0]\d{3})*(?:[,.]\d{1,2})?)\s*(PLN|zł|EUR|USD)/i);
  const kwota = (s: string) => s.trim().replace(/\u00a0/g, ' ').replace(/[,.]00$/, '');
  return m ? (kwota(m[1]) + '-' + kwota(m[2]) + ' ' + m[3].toUpperCase()) : '';
}
export function poziomStanowiskaPodpowiedz(tytul: unknown): string {
  const t = String(tytul || '').toLowerCase();
  if (/\b(head of|director|dyrektor|\bvp\b|chief)\b/.test(t)) return 'wysoki (podpowiedz z tytulu, nie ostateczna ocena)';
  if (/\bjunior\b/.test(t)) return 'podstawowy (podpowiedz z tytulu, nie ostateczna ocena)';
  return '';
}

// Markdown z Jina: bez nagłówka "Title/URL Source", bez obrazków i adresów linków, bez klauzuli RODO
// na końcu strony, z limitem długości (kontrola kosztu tokenów OpenAI).
function oczyscTekst(surowy: string): string {
  let t = String(surowy || '');
  const znacznik = 'Markdown Content:';
  const start = t.indexOf(znacznik);
  if (start !== -1) t = t.slice(start + znacznik.length);
  t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
  // Polecane ogloszenia maja inne wymagania, tryby pracy i stawki. To koniec oferty,
  // nie obciecie jej sekcji merytorycznych. Wymagamy osobnego, jednoznacznego naglowka.
  const podobne = t.search(/^(?:#{1,6}\s*)?(?:sprawd[zź] podobne oferty|podobne oferty|similar jobs|similar offers|recommended jobs|polecane oferty)\s*:?\s*$/im);
  if (podobne !== -1) t = t.slice(0, podobne);
  const rodo = t.search(/Informujemy, że administratorem danych|Pursuant to Article 13/i);
  if (rodo > 500) t = t.slice(0, rodo);
  t = t.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return t;
}

// Nowe względem n8n (03.10.2026): oferta wygasła albo nieistniejąca przekierowuje na listę ofert
// ("Title: Oferty pracy – Pracuj.pl", dziesiątki tysięcy znaków), a dotąd szła do oceny AI jako
// "pełna treść". Strona oferty ma w nagłówku Jina zawsze "Title: Oferta pracy <stanowisko>, <firma>".
// Bez nagłówka Title (np. pobranie bezpośrednie) nic nie rozstrzygamy.
export function czyStronaOferty(surowy: string): boolean {
  const tytul = surowy.slice(0, 1000).match(/^Title:\s*(.*)$/m);
  return !tytul || /^Oferta pracy\b/i.test(tytul[1].trim());
}

const UZASADNIENIA_BRAKU: Record<string, string> = {
  blokada: 'Strona oferty zablokowala pobranie tresci (Cloudflare / blokada botow) - ocen recznie pod linkiem z arkusza.',
  blad_pobrania: 'Pobranie tresci oferty nie powiodlo sie (blad lub przekroczony czas) - ocen recznie pod linkiem z arkusza.',
  pusta_strona: 'Pobrana strona nie zawiera pelnej tresci oferty (oferta wygasla lub zmienil sie uklad strony) - ocen recznie pod linkiem z arkusza.',
  uwierzytelnienie: 'Jina odrzucila uwierzytelnienie - tresc oferty nie zostala pobrana. Sprawdz konfiguracje dostawcy.',
  blad_uslugi: 'Dostawca zwrocil komunikat bledu zamiast oferty - bez oceny AI.',
  niepelna_tresc: 'Opis przekracza limit 15000 znakow; nie oceniam obcietej tresci. Wymagana poprawa ekstrakcji lub reczna weryfikacja.',
};

/** `surowy` = treść odpowiedzi pobrania albo null, gdy pobranie się nie powiodło. */
export function zbudujOpis(src: Rekord, surowy: string | null): Rekord {
  let powod = '';
  let opis = '';
  if (surowy === null) {
    powod = 'blad_pobrania';
  } else if (bladUslugi(surowy)) {
    powod = bladUslugi(surowy)!;
  } else if (WZORZEC_BLOKADY.test(surowy.slice(0, 1500))) {
    powod = 'blokada';
  } else if (!czyStronaOferty(surowy)) {
    powod = 'pusta_strona';
  } else {
    opis = oczyscTekst(surowy);
    if (opis.length < 200 || !maSekcjeOferty(opis)) powod = 'pusta_strona';
    else if (opis.length > MAX_ZNAKOW_OPISU) powod = 'niepelna_tresc';
    const adres = surowy.match(/^URL Source:\s*(\S+)/m)?.[1];
    const id = String(src.url ?? '').match(/,oferta,(\d+)/)?.[1];
    if (id && adres && adres.match(/,oferta,(\d+)/)?.[1] !== id) powod = 'pusta_strona';
  }

  const bazowy = { ...src, opis_oferty: opis,
    tryb_pracy: opis ? extractTrybPracy(opis) : '',
    widelki_placowe: opis ? extractWidelki(opis) : '',
    poziom_stanowiska_podpowiedz: poziomStanowiskaPodpowiedz(src.title) };

  if (powod) {
    return { ...bazowy, opis_oferty: '', tryb_pracy: '', widelki_placowe: '', etap4_klasa: 'brak_tresci', powod_braku_tresci: powod,
      rekomendacja: 'NIEOCENIONE (BRAK PELNEJ TRESCI)',
      uzasadnienie_rekomendacji: UZASADNIENIA_BRAKU[powod],
    };
  }
  return { ...bazowy, etap4_klasa: 'do_oceny_ai' };
}
