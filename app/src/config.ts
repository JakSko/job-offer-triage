// Konfiguracja ze zmiennych środowiskowych (docs/migracja/03_architektura_i_konfiguracja.md).
// Na laptopie zmienne ładuje plik app/.env; na GCP i Railway ustawia je platforma.
import 'dotenv/config';
import { z } from 'zod';

const liczba = (domyslna: number) =>
  z.preprocess(v => (v === undefined || v === '' ? domyslna : Number(v)), z.number().int().nonnegative());
const opcjonalny = z.preprocess(v => (v === '' ? undefined : v), z.string().optional());

const Schemat = z.object({
  TRYB: z.enum(['laptop', 'railway', 'gcp']),
  GOOGLE_AUTH_MODE: z.preprocess(v => v || 'key', z.enum(['key', 'adc'])),
  IMAP_HOST: opcjonalny,
  IMAP_PORT: liczba(993),
  IMAP_USER: opcjonalny,
  IMAP_PASSWORD: opcjonalny,
  IMAP_MAILBOX: z.preprocess(v => v || 'INBOX', z.string()),
  MAX_MAILI: liczba(20),
  GOOGLE_SA_FILE: opcjonalny,
  GOOGLE_SA_JSON_BASE64: opcjonalny,
  SHEET_ID: z.string().min(10, 'brak SHEET_ID'),
  OPENAI_API_KEY: opcjonalny,
  OPENAI_MODEL: z.preprocess(v => v || 'gpt-6-luna', z.string()),
  OPENAI_REASONING_EFFORT: z.preprocess(v => v || 'medium', z.enum(['none', 'low', 'medium', 'high', 'xhigh', 'max'])),
  NTFY_URL: opcjonalny,
  JINA_API_KEY: opcjonalny,
  CV_MASTER_FILE: opcjonalny,
  FETCH_MODE: z.preprocess(v => v || 'jina', z.enum(['jina', 'jina-then-direct'])),
  LIMIT_AI: liczba(30),
  LIMIT_CZASU_MIN: liczba(20),
  ZALEGLE_DNI: liczba(7),
  HEARTBEAT_GODZINA: liczba(20),
}).superRefine((c, ctx) => {
  const klucz = Boolean(c.GOOGLE_SA_FILE || c.GOOGLE_SA_JSON_BASE64);
  if (c.TRYB === 'gcp') {
    if (c.GOOGLE_AUTH_MODE !== 'adc' || klucz) {
      ctx.addIssue({ code: 'custom', message: 'TRYB=gcp wymaga GOOGLE_AUTH_MODE=adc i braku GOOGLE_SA_FILE/GOOGLE_SA_JSON_BASE64' });
    }
  } else if (c.GOOGLE_AUTH_MODE === 'adc' || !klucz) {
    ctx.addIssue({ code: 'custom', message: 'laptop/Railway wymaga GOOGLE_AUTH_MODE=key oraz GOOGLE_SA_FILE albo GOOGLE_SA_JSON_BASE64' });
  }
});

export type Konfiguracja = z.infer<typeof Schemat>;

export function wczytajKonfiguracje(env: NodeJS.ProcessEnv = process.env): Konfiguracja {
  const wynik = Schemat.safeParse(env);
  if (!wynik.success) {
    const bledy = wynik.error.issues.map(i => `${i.path.join('.') || 'konfiguracja'}: ${i.message}`).join('; ');
    throw new Error('Bledna konfiguracja (app/.env lub zmienne srodowiskowe): ' + bledy);
  }
  return wynik.data;
}
