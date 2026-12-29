import { describe, expect, it } from 'vitest';
import { extractTrybPracy, extractWidelki, zbudujOpis } from '../../src/eval/description.js';

const src = { title: 'Senior AI-Native Full-Stack Engineer', url: 'https://www.pracuj.pl/praca/rola,oferta,1' };
const core = '## Our requirements\n' + 'Extensive backend engineering experience and SQL data modelling. '.repeat(5).trim();
const jina = (s: string) => 'Title: Oferta pracy AI Engineer\nURL Source: ' + src.url + '\nMarkdown Content:\n' + s;

describe('Pracuj: metadane wlasciwej oferty', () => {
  it('czyta stawke 150,00-190,00 i pomija 150-180 z podobnego ogloszenia', () => {
    const r = zbudujOpis(src, jina('150,00 – 190,00 zł\nRemote work.\n' + core
      + '\n## Sprawdź podobne oferty:\nSenior Java Developer\n150–180 zł\nHybrid working model.'));
    expect(r).toMatchObject({ etap4_klasa: 'do_oceny_ai', widelki_placowe: '150-190 ZŁ', tryb_pracy: 'zdalnie' });
    expect(r.opis_oferty).toContain(core);
    expect(r.opis_oferty).not.toContain('Senior Java Developer');
  });
  it.each(['## Podobne oferty', '## Similar jobs', 'Recommended jobs'])('brak wlasnej stawki pozostaje pusty przy stopce %s', heading => {
    const r = zbudujOpis(src, jina(core + '\n' + heading + '\n30 000–40 000 PLN\nRemote work.'));
    expect(r).toMatchObject({ widelki_placowe: '', tryb_pracy: '' });
  });
  it('wymagania wylacznie w polecanej ofercie nie zaliczaja pobrania glownej oferty', () => {
    expect(zbudujOpis(src, jina('Tytul i firma. '.repeat(30) + '\n## Sprawdź podobne oferty:\n' + core)))
      .toMatchObject({ etap4_klasa: 'brak_tresci', powod_braku_tresci: 'pusta_strona' });
  });
  it('nie odrzuca pelnej oferty tylko przez ogromna stopke i nie tnie jej wymagan', () => {
    const r = zbudujOpis(src, jina(core + '\n## Sprawdź podobne oferty:\n' + 'Inna oferta. '.repeat(2000)));
    expect(r.etap4_klasa).toBe('do_oceny_ai');
    expect(r.opis_oferty).toBe(core);
  });
  it('zachowuje wzmianke o podobnych ofertach wewnatrz akapitu wymagan', () => {
    const body = core + '\nAnalizuj podobne oferty i przedstawiaj raporty.';
    expect(zbudujOpis(src, jina(body)).opis_oferty).toBe(body);
  });
  it('jawny model hybrydowy nie staje sie zdalny przez liste benefitow', () => {
    expect(extractTrybPracy('Enjoy hybrid working model that fits your life.\nBenefits: remote work opportunities.')).toBe('hybrydowo');
    expect(extractTrybPracy('Remote work. Develop hybrid cloud infrastructure.')).toBe('zdalnie');
    expect(extractTrybPracy('Warsaw (Hybrid)')).toBe('hybrydowo');
  });
  it('rozpoznaje kwoty godzinowe, tysiace i dziesietne bez zmiany dawnych widelek', () => {
    expect(extractWidelki('80–100 EUR')).toBe('80-100 EUR');
    expect(extractWidelki('18 000,00–25 500,00 PLN')).toBe('18 000-25 500 PLN');
    expect(extractWidelki('150,50–190,75 zł')).toBe('150,50-190,75 ZŁ');
    expect(extractWidelki('20 000–30 000 PLN')).toBe('20 000-30 000 PLN');
  });
});
