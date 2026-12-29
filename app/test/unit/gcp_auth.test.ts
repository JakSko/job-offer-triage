import { beforeEach, describe, expect, it, vi } from 'vitest';
import { wczytajKonfiguracje } from '../../src/config.js';

const mocks = vi.hoisted(() => ({ request: vi.fn(), compute: vi.fn(), key: vi.fn() }));
vi.mock('google-auth-library', () => ({
  Compute: class {
    request = mocks.request;
    constructor(options: unknown) { mocks.compute(options); }
  },
  GoogleAuth: class {
    constructor(options: unknown) { mocks.key(options); }
    async getClient() { return { request: mocks.request }; }
  },
}));
import { Arkusz } from '../../src/sheets/client.js';

describe('uwierzytelnianie GCP i zgodnosc dotychczasowych trybow', () => {
  beforeEach(() => { vi.clearAllMocks(); });
  const baza = { SHEET_ID: 'test-sheet-id' };

  it('akceptuje jawne gcp/adc bez klucza', () => {
    expect(wczytajKonfiguracje({ ...baza, TRYB: 'gcp', GOOGLE_AUTH_MODE: 'adc' }).GOOGLE_AUTH_MODE).toBe('adc');
  });
  it.each([
    { TRYB: 'gcp' },
    { TRYB: 'gcp', GOOGLE_AUTH_MODE: 'adc', GOOGLE_SA_FILE: 'fake.json' },
    { TRYB: 'gcp', GOOGLE_AUTH_MODE: 'adc', GOOGLE_SA_JSON_BASE64: 'e30=' },
    { TRYB: 'laptop', GOOGLE_AUTH_MODE: 'adc' },
    { TRYB: 'railway', GOOGLE_AUTH_MODE: 'adc' },
    { TRYB: 'laptop' },
  ])('odrzuca niejednoznaczne lub brakujace dane: %j', env => {
    expect(() => wczytajKonfiguracje({ ...baza, ...env })).toThrow('Bledna konfiguracja');
  });
  it.each([
    { TRYB: 'laptop', GOOGLE_SA_FILE: 'fake.json' },
    { TRYB: 'railway', GOOGLE_SA_JSON_BASE64: 'e30=' },
  ])('zachowuje konfiguracje bez nowej zmiennej: %j', env => {
    expect(wczytajKonfiguracje({ ...baza, ...env }).GOOGLE_AUTH_MODE).toBe('key');
  });
  it('GCP wysyla zapytanie przez metadane z zakresem Sheets, bez GoogleAuth i klucza', async () => {
    mocks.request.mockResolvedValue({ data: { sheets: [{ properties: { title: 'Oferty' } }] } });
    const arkusz = new Arkusz('test-sheet-id', { TRYB: 'gcp', GOOGLE_AUTH_MODE: 'adc' });
    expect(await arkusz.zakladki()).toEqual(['Oferty']);
    expect(mocks.compute).toHaveBeenCalledWith({ scopes: ['https://www.googleapis.com/auth/spreadsheets'] });
    expect(mocks.key).not.toHaveBeenCalled();
    expect(mocks.request).toHaveBeenCalledWith(expect.objectContaining({ method: 'GET', url: expect.stringContaining('test-sheet-id') }));
  });
  it('bezposredni konstruktor tez odrzuca mieszanie ADC i klucza', () => {
    expect(() => new Arkusz('test-sheet-id', { TRYB: 'gcp', GOOGLE_AUTH_MODE: 'adc', GOOGLE_SA_FILE: 'fake.json' })).toThrow('GCP wymaga');
    expect(mocks.compute).not.toHaveBeenCalled();
    expect(mocks.key).not.toHaveBeenCalled();
  });
  it('Railway dalej uzywa klucza base64', () => {
    new Arkusz('test-sheet-id', { GOOGLE_SA_JSON_BASE64: 'e30=' });
    expect(mocks.key).toHaveBeenCalledWith({ credentials: {}, scopes: ['https://www.googleapis.com/auth/spreadsheets'] });
    expect(mocks.compute).not.toHaveBeenCalled();
  });
});
