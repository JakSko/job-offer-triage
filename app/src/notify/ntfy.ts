// Push przez ntfy: POST zwykłego tekstu na adres tematu, tytuł w nagłówku Title (jak węzły ntfy w n8n).
// Temat działa jak hasło, więc nigdy nie trafia do logów (W-32).

/**
 * Maksymalna treść pusha w bajtach, przy której iPhone użytkownika pokazuje powiadomienie (testy 07 i 09.10.2026 na
 * temacie TEST i produkcji: zwykły priorytet do 3000 B - tak, ok. 3700 B - nie; priorytet high już przy 2675 B - nie).
 * Dlatego pushe idą ze zwykłym priorytetem i treścią do 2800 B.
 */
export const MAX_BAJTOW_POWIADOMIENIA = 2800;

/** Pierwsza linia + " - " + czas, całość przycięta do MAX_BAJTOW_POWIADOMIENIA (pushe o problemach). */
export function dopasujDoPowiadomienia(tresc: string, czas?: string): string {
  const pierwsza = tresc.split('\n')[0];
  const zCzasem = pierwsza.endsWith(':') ? `${pierwsza.slice(0, -1)} - ${czas}:` : `${pierwsza} - ${czas}`;
  let t = czas ? zCzasem + tresc.slice(pierwsza.length) : tresc;
  if (Buffer.byteLength(t, 'utf8') <= MAX_BAJTOW_POWIADOMIENIA) return t;
  while (Buffer.byteLength(t + '...', 'utf8') > MAX_BAJTOW_POWIADOMIENIA) t = t.slice(0, -20);
  return t + '...';
}

/** Odrzucony albo niewysłany push; `status` null = błąd sieci, `retryAfterS` z nagłówka Retry-After (sekundy). */
export class BladPusha extends Error {
  constructor(message: string, readonly status: number | null, readonly retryAfterS: number | null) {
    super(message);
    this.name = 'BladPusha';
  }
}

/** Retry-After w sekundach: liczba albo data HTTP; inne wartości = null. */
export function sekundyRetryAfter(wartosc: string | null | undefined, teraz = Date.now()): number | null {
  const t = wartosc?.trim() ?? '';
  if (/^\d{1,7}$/.test(t)) return Number(t);
  if (/^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(t)) {
    const czas = Date.parse(t);
    if (Number.isFinite(czas)) return Math.max(0, Math.ceil((czas - teraz) / 1000));
  }
  return null;
}

/**
 * Bezpieczny opis błędu z odpowiedzi ntfy (JSON {code, error, ...}): tylko kod i opis, bez linków i bez tematu
 * (temat działa jak hasło, W-32). Nieczytelna odpowiedź = pusty tekst.
 */
export function opisBleduNtfy(tresc: string, ntfyUrl: string): string {
  let j: unknown;
  try { j = JSON.parse(tresc); } catch { return ''; }
  if (!j || typeof j !== 'object') return '';
  const { code, error } = j as { code?: unknown; error?: unknown };
  const kod = Number.isInteger(code) ? String(code) : '';
  let opis = typeof error === 'string' ? error.replace(/https?:\/\/\S+/g, '').replace(/[^\w .,:;()/-]/g, '').replace(/\s+/g, ' ').trim() : '';
  const temat = ntfyUrl.replace(/[?#].*$/, '').split('/').filter(Boolean).pop() ?? '';
  if (temat.length >= 4) opis = opis.split(temat).join('[temat]');
  return [kod, opis.slice(0, 100)].filter(Boolean).join(' ');
}

/** `priorytet` "high" = nagłówek ntfy Priority (np. oceny "aplikuj", DJ-32); brak = priorytet domyślny jak dotąd. */
export async function wyslijPush(ntfyUrl: string, tytul: string, tresc: string, priorytet?: 'high' | 'default'): Promise<void> {
  let odp: Response;
  try {
    odp = await fetch(ntfyUrl, {
      method: 'POST',
      headers: { Title: tytul, 'Content-Type': 'text/plain; charset=utf-8', ...(priorytet === 'high' ? { Priority: 'high' } : {}) },
      body: tresc,
      signal: AbortSignal.timeout(30_000),
    });
  } catch (e) {
    throw new BladPusha(`ntfy: wyslanie pusha "${tytul}" nie powiodlo sie (${e instanceof Error ? e.name : 'blad'})`, null, null);
  }
  if (!odp.ok) {
    // początek komunikatu bez zmian ("odrzucony, status N"): po nim szukają go audyty kolumny komunikat
    const opis = opisBleduNtfy(await odp.text().catch(() => ''), ntfyUrl);
    const retryAfterS = sekundyRetryAfter(odp.headers?.get('retry-after'));
    throw new BladPusha(`ntfy: push "${tytul}" odrzucony, status ${odp.status}${opis ? ` (${opis})` : ''}`
      + (retryAfterS !== null ? `, Retry-After ${retryAfterS} s` : ''), odp.status, retryAfterS);
  }
}

export const TYTUL_AWARIA = 'Oferty pracy - awaria przebiegu';

/** Push o awarii całego przebiegu (W-19). Sam nigdy nie rzuca: awaria pusha nie może przykryć pierwotnej. */
export async function wyslijPushAwarii(ntfyUrl: string | undefined, tryb: string, etap: string, blad: unknown): Promise<boolean> {
  if (!ntfyUrl) return false;
  const komunikat = blad instanceof Error ? blad.message : String(blad);
  try {
    await wyslijPush(ntfyUrl, TYTUL_AWARIA, `Tryb: ${tryb}\nEtap: ${etap}\nBlad: ${komunikat.slice(0, 1500)}`);
    return true;
  } catch {
    return false;
  }
}
