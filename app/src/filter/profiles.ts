// Profile i reguły szumu filtra słów kluczowych (W-06). JEDNA kopia dla obu źródeł.
// Dane przykładowe: dostosuj profile, dopuszczenia tytułów i szum do własnych celów.
// Nowa reguła szumu: { pattern: /\bslowo\b/i, reason: '...' }.
// Nowe słowo: keywords (frazy angielskie) albo stems (polskie rdzenie bez końcówki).

export interface Profil {
  id: string;
  name: string;
  keywords: string[];
  stems?: string[];
  // Frazy wymagające granicy słowa z obu stron (fraza w keywords jest podciągiem, więc
  // "IT Manager" złapałby też "Audit Manager"). Tytuł małymi literami, bez polskich znaków.
  patterns?: RegExp[];
}

export interface RegulaSzumu {
  pattern: RegExp;
  reason: string;
}

export const WERSJA_FILTRA = 'przyklad-2026-12';

// Tytuły dopuszczone do oceny treści bez przypisywania profilu; `company` zawęża regułę do firmy.
// Porównanie po normalizacji: małe litery, bez polskich znaków, interpunkcji i oznaczeń płci.
export const TITLE_ADMISSIONS: { title: RegExp; company?: RegExp }[] = [
  { title: /\btransformation\b/ },
  { title: /^team leader$/, company: /^example logistics\b/ },
];

// Profile fikcyjnej kandydatki; numery i nazwy zgodne z sekcją PROFILE w eval/prompt.ts.
export const PROFILES: Profil[] = [
  { id: '1', name: 'Operations Excellence Manager',
    keywords: ['Operations Excellence', 'Continuous Improvement', 'Lean', 'process standardization', 'KPI', 'Operations Manager', 'Process Improvement'],
    stems: ['operacyjn', 'doskonaleni proces', 'standaryzacj proces'] },
  { id: '2', name: 'Business Transformation Lead',
    keywords: ['Business Transformation', 'change management', 'transformation program', 'operating model', 'stakeholder management'],
    stems: ['transformacj biznesow', 'zarzadzani zmian'] },
  { id: '3', name: 'AI Adoption Program Manager',
    keywords: ['AI', 'AI Adoption', 'AI Transformation', 'generative AI', 'AI governance', 'automation'],
    stems: ['wdrozeni AI', 'adopcj AI', 'automatyzacj proces'] },
  { id: '4', name: 'Product Owner (narzedzia wewnetrzne)',
    keywords: ['Product Owner', 'backlog', 'roadmap', 'Scrum', 'Agile', 'internal tools'],
    stems: ['wlasciciel produkt'],
    patterns: [/\bit manager\b/] },
  { id: 'A', name: 'Learning & Development (sygnal dodatkowy)',
    keywords: ['Learning & Development', 'Learning and Development', 'training', 'upskilling'],
    stems: ['szkole'] },
];

export const NOISE_PATTERNS: RegulaSzumu[] = [
  { pattern: /\bsap\b/i, reason: 'SAP/ERP - rola stricte techniczna/konsultingowa' },
  { pattern: /\bsenior data\b/i, reason: 'Senior Data ... - rola stricte techniczna/IC (Data Engineer/Scientist/Analyst), poza profilami liderskimi/transformacyjnymi' },
  { pattern: /\bsenior backend\b/i, reason: 'Senior Backend ... - rola stricte techniczna/IC, poza profilami liderskimi/transformacyjnymi' },
  { pattern: /\bplatform engineer\b/i, reason: 'Platform Engineer - rola stricte techniczna/IC infrastrukturalna, poza profilami liderskimi/transformacyjnymi' },
  { pattern: /\bprogramista\b/i, reason: 'Programista - rola stricte techniczna/deweloperska, poza profilami liderskimi/transformacyjnymi' },
  { pattern: /\bchief technology officer\b/i, reason: 'Chief Technology Officer - rola stricte techniczna wykonawcza (CTO), poza profilami transformacyjnymi/doradczymi' },
  { pattern: /\bdata scientist\b/i, reason: 'Data Scientist - rola stricte techniczna/IC, poza profilami liderskimi/transformacyjnymi' },
  { pattern: /\bmachine learning\b/i, reason: 'Machine Learning (Engineer/...) - rola stricte techniczna/IC, poza profilami liderskimi/transformacyjnymi' },
  { pattern: /\bdata engineer\b/i, reason: 'Data Engineer - rola stricte techniczna/IC, poza profilami liderskimi/transformacyjnymi' },
  { pattern: /\bjunior\b/i, reason: 'Junior - poziom stanowiska ponizej celu kandydatki' },
  { pattern: /\bpython\b/i, reason: 'Python - rola stricte techniczna/IC.' },
  { pattern: /\bai\s*\/\s*ml\b/i, reason: 'AI/ML (Engineer/...) - rola stricte techniczna/IC, poza profilami liderskimi/transformacyjnymi' },
  { pattern: /\bwith german\b/i, reason: 'Wymagany niemiecki w ogloszeniu - poza zakresem jezykowym kandydatki' },
  { pattern: /\btest engineer\b/i, reason: 'Test Engineer - rola stricte techniczna/IC testerska, poza profilami liderskimi/transformacyjnymi' },
  { pattern: /\bpower bi\b/i, reason: 'Power BI - rola stricte techniczna/analityczna narzedziowa, poza profilami liderskimi/transformacyjnymi' },
  { pattern: /\barchitect\b/i, reason: 'Architect (Solution/Software/Enterprise/... Architect) - rola stricte techniczna/projektowa, poza profilami liderskimi/transformacyjnymi. UWAGA: regula szumu wygrywa z profilami, wiec odrzuci tez np. "AI Architect"' },
  { pattern: /\barchitek(t(a|em|owi|u|ów|ka|ki)?|ci|cie)\b/i, reason: 'Architekt (rowniez odmiany: architekta, architektem, architekci, architektka...) - rola stricte techniczna/projektowa, poza profilami liderskimi/transformacyjnymi' },
];
