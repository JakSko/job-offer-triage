import { GoogleAuth } from 'google-auth-library';
import { McpError, type McpConfig } from './config.js';

export type SheetName = 'Oferty' | 'Przebiegi';
export interface ReadTable { headers: string[]; rows: Record<string, string>[] }
export interface SheetsReader { read(sheet: SheetName): Promise<ReadTable> }
export const READONLY_SCOPE = 'https://www.googleapis.com/auth/spreadsheets.readonly';

export interface ReadRequest { url: string; method: 'GET'; timeout: number; retry: false }
export type RequestValues = (options: ReadRequest) => Promise<{ data: { values?: unknown[][] } }>;

/** Nie posiada metod zapisu; przyjmuje tylko dwie stałe nazwy zakładek. */
export class ReadonlySheets implements SheetsReader {
  constructor(private sheetId: string, private request: RequestValues,
    private pause: (ms: number) => Promise<void> = ms => new Promise(r => setTimeout(r, ms))) {}

  async read(sheet: SheetName): Promise<ReadTable> {
    if (sheet !== 'Oferty' && sheet !== 'Przebiegi') throw new McpError('INVALID_SHEET');
    const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(this.sheetId)}/values/${encodeURIComponent(`'${sheet}'`)}?valueRenderOption=FORMATTED_VALUE`;
    for (let attempt = 0; ; attempt++) {
      try {
        const { data } = await this.request({ url, method: 'GET', timeout: 10000, retry: false });
        const [rawHeaders = [], ...values] = data.values ?? [];
        const headers = rawHeaders.map(v => String(v ?? '').trim());
        const names = headers.filter(Boolean);
        if (new Set(names).size !== names.length) throw new McpError('DUPLICATE_HEADERS');
        return { headers, rows: values.map(row => Object.fromEntries(headers
          .map((key, index) => [key, String(row[index] ?? '')]).filter(([key]) => key))) };
      } catch (error: unknown) {
        if (error instanceof McpError) throw error;
        const status = (error as { response?: { status?: number } })?.response?.status;
        if ((status === 429 || (status !== undefined && status >= 500)) && attempt < 2) {
          await this.pause(500 * (attempt + 1));
          continue;
        }
        throw new McpError('SHEETS_READ_FAILED');
      }
    }
  }
}

export function googleAuthOptions(config: McpConfig) {
  try {
    return { scopes: [READONLY_SCOPE], ...(config.GOOGLE_SA_JSON_BASE64
      ? { credentials: JSON.parse(Buffer.from(config.GOOGLE_SA_JSON_BASE64, 'base64').toString('utf8')) }
      : { keyFile: config.GOOGLE_SA_FILE }) };
  } catch { throw new McpError('INVALID_CONFIG'); }
}

export function createSheetsReader(config: McpConfig): SheetsReader {
  const auth = new GoogleAuth(googleAuthOptions(config));
  return new ReadonlySheets(config.SHEET_ID, async options => {
    const client = await auth.getClient();
    return client.request<{ values?: unknown[][] }>(options);
  });
}
