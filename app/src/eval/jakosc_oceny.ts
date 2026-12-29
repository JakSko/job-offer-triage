/** Konkretny sygnał z uzasadnienia: model nie dostał opisu oferty. Nie mylić z brakami w CV. */
export function ocenaBezTresci(w: Record<string, any>): boolean {
  const tekst = [w.uzasadnienie_rekomendacji, w.uzasadnienie_krok2].join(' ')
    .normalize('NFD').replace(/\p{M}/gu, '').replace(/ł/g, 'l').toLowerCase().replace(/\s+/g, ' ');
  return /(?:tresc|opis|ogloszeni\w*).{0,80}(?:niedostepn|nie (?:jest|byl[ao]?) dostepn|blad (?:401|pobierania|uwierzytelnienia|autoryzacji))/.test(tekst)
    || /niedostepn\w* (?:peln\w* )?(?:tresc|opis)/.test(tekst)
    || /(?:bez|brak) (?:peln\w* |dostepn\w* )?(?:opisu|tresci)/.test(tekst)
    || /(?:dostepn\w* |pobran\w* )?tresc.{0,40}(?:wylacznie (?:komunikat )?blad|blad uwierzytelnienia)/.test(tekst)
    || /bez dostepnych obowiazkow i wymagan|oferta jest niedostepna do weryfikacji|oferta nie udostepnia wymagan/.test(tekst);
}
