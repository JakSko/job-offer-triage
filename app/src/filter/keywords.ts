// Filtr tytułu (Etap 2, W-06): profile i szum jak we wzorcu n8n, dodatkowe dopuszczenia od 23.11.2026.
import type { Oferta, OfertaPoFiltrze } from '../types.js';
import { NOISE_PATTERNS, PROFILES, TITLE_ADMISSIONS } from './profiles.js';

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const PL_DIACRITICS: Record<string, string> = { 'ą': 'a', 'ć': 'c', 'ę': 'e', 'ł': 'l', 'ń': 'n', 'ó': 'o', 'ś': 's', 'ź': 'z', 'ż': 'z' };
function stripDiacritics(s: string): string {
  return String(s).toLowerCase().split('').map(ch => PL_DIACRITICS[ch] || ch).join('');
}

// Pełne słowa/frazy (głównie angielskie): pojedynczy token z granicą słowa, fraza jako podciąg.
function keywordMatches(text: string, keyword: string): boolean {
  const kw = stripDiacritics(keyword.trim());
  const normText = stripDiacritics(text);
  if (!kw.includes(' ')) {
    const re = new RegExp('\\b' + escapeRegex(kw) + '\\b', 'i');
    return re.test(normText);
  }
  return normText.includes(kw);
}

// Polskie rdzenie: granica tylko na początku słowa (łapie odmiany); przy frazie każdy rdzeń
// musi wystąpić gdziekolwiek w tytule.
function stemMatches(text: string, stemPhrase: string): boolean {
  const normText = stripDiacritics(text);
  const stems = stripDiacritics(stemPhrase.trim()).split(' ').filter(Boolean);
  return stems.every(stem => new RegExp('\\b' + escapeRegex(stem)).test(normText));
}

export interface WynikFiltra {
  matchedProfiles: string[];
  noiseReason: string | null;
  passesFilter: boolean;
}

function normalizujTytul(tytul: string): string {
  return stripDiacritics(tytul)
    .replace(/\((?:[kmfwxd]\s*\/\s*){1,2}[kmfwxd]\)/gi, ' ')
    .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
}

export function filtrujTytul(tytul: string, firma: string | null = null): WynikFiltra {
  const title = String(tytul || '');

  let noiseReason: string | null = null;
  for (const np of NOISE_PATTERNS) {
    if (np.pattern.test(title)) { noiseReason = np.reason; break; }
  }

  const matchedProfiles: string[] = [];
  for (const p of PROFILES) {
    let hit = false;
    for (const kw of p.keywords) {
      if (keywordMatches(title, kw)) { hit = true; break; }
    }
    if (!hit) {
      for (const stem of (p.stems || [])) {
        if (stemMatches(title, stem)) { hit = true; break; }
      }
    }
    if (!hit) {
      // Wzorce: tytuł małymi literami, bez polskich znaków (np. /\bit manager\b/).
      for (const re of (p.patterns || [])) {
        if (re.test(stripDiacritics(title))) { hit = true; break; }
      }
    }
    if (hit) matchedProfiles.push(p.id + '. ' + p.name);
  }

  const tytulNorm = normalizujTytul(title);
  const firmaNorm = stripDiacritics(firma ?? '').replace(/[^a-z0-9]+/g, ' ').trim();
  const titleAdmission = TITLE_ADMISSIONS.some(r => r.title.test(tytulNorm)
    && (!r.company || r.company.test(firmaNorm)));
  return { matchedProfiles, noiseReason, passesFilter: !noiseReason && (matchedProfiles.length > 0 || titleAdmission) };
}

export function filtruj(oferty: Oferta[]): OfertaPoFiltrze[] {
  return oferty.map(o => ({ ...o, ...filtrujTytul(o.title, o.company) }));
}
