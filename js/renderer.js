// ============================================================================
// renderer.js - wersja 1.9.9 (renderowanie HTML faktury)
// ============================================================================
// Zakładamy, że core.js i utils.js są załadowane przed renderer.js

// ============================================================================
// HELPERS
// ============================================================================

function nipHtml(nip) {
  if (!isValidNIP(nip)) {
    return `${nip} <span style="color:#e74c3c;font-size:0.9em" title="${t('Nieprawidłowa suma kontrolna NIP — sprawdź czy numer jest poprawny')}">⚠</span>`;
  }
  return nip;
}

// ============================================================================
// FUNKCJE GRUPUJĄCE WIERSZE KOREKT
// ============================================================================

// priceField — nazwa pola z ceną jednostkową w wierszu. FA(3) trzyma ją w cenaNetto,
// FA_RR w cena (tam nie ma pojęcia "netto"). Poza tym algorytm jest identyczny:
// UU_ID, StanPrzed, GTIN i NrWierszaFa nazywają się w obu schematach tak samo.
function groupCorrectionRows(wierszeArray, priceField = 'cenaNetto') {
  const grouped = [];
  const used = new Set();

  // Krok 1: Parowanie po UUID (1:1, identyczne UU_ID + przeciwne stanPrzed)
  for (let i = 0; i < wierszeArray.length; i++) {
    if (used.has(i)) continue;
    const current = wierszeArray[i];
    if (!isValidUUID(current.uuid)) continue;

    for (let j = i + 1; j < wierszeArray.length; j++) {
      if (used.has(j)) continue;
      const next = wierszeArray[j];
      if (!isValidUUID(next.uuid)) continue;

      if (next.uuid === current.uuid && current.stanPrzed !== next.stanPrzed) {
        const beforeRow = current.stanPrzed ? current : next;
        const afterRow = current.stanPrzed ? next : current;
        grouped.push({
          type: 'pair',
          before: beforeRow,
          after: afterRow,
          _firstIdx: Math.min(i, j)
        });
        used.add(i);
        used.add(j);
        break;
      }
    }
  }

  // Krok 2: Parowanie po GTIN/Indeks/nrWiersza
  // UWAGA: w obrębie jednego klucza może istnieć WIELE wierszy "przed" i WIELE "po"
  // (np. ten sam produkt skorygowany kilka razy). Zbieramy je w tablice i parujemy
  // 1:1 w kolejności pojawiania się (FIFO). Nadwyżka po którejś stronie idzie jako 'single'.
  const remainingMap = new Map(); // key -> { befores: [{idx,row}], afters: [{idx,row}] }

  for (let i = 0; i < wierszeArray.length; i++) {
    if (used.has(i)) continue;
    const row = wierszeArray[i];

    let key = null;
    if (row.gtin && row.gtin !== "") {
      key = `gtin:${row.gtin}`;
    } else if (row.indeks && row.indeks !== "") {
      key = `indeks:${row.indeks}`;
    } else if (row.nrWiersza && row.nrWiersza !== "") {
      key = `nr:${row.nrWiersza}`;
    }

    if (!key) {
      grouped.push({ type: 'single', row, isBefore: row.stanPrzed, _firstIdx: i });
      used.add(i);
      continue;
    }

    if (!remainingMap.has(key)) {
      remainingMap.set(key, { befores: [], afters: [] });
    }
    const entry = remainingMap.get(key);
    if (row.stanPrzed) entry.befores.push({ idx: i, row });
    else               entry.afters.push({ idx: i, row });
  }

  // Parowanie 3-stopniowe w obrębie grupy:
  //   (1) identyczna cena netto AND identyczna ilość       — najsilniejszy match
  //   (2) identyczna cena netto                              — korekta ilości
  //   (3) FIFO 1:1                                           — fallback (np. korekta ceny)
  // Pozostałe niesparowane → single
  const sameMoney = (x, y) => Math.abs((parseFloat(x) || 0) - (parseFloat(y) || 0)) < 0.001;
  const sameQty   = (x, y) => Math.abs((parseFloat(x) || 0) - (parseFloat(y) || 0)) < 0.0001;

  const pushPair = (b, a) => {
    grouped.push({
      type: 'pair',
      before: b.row,
      after: a.row,
      _firstIdx: Math.min(b.idx, a.idx)
    });
    used.add(b.idx);
    used.add(a.idx);
  };

  const matchPass = (befores, afters, predicate) => {
    for (let i = 0; i < befores.length; ) {
      const b = befores[i];
      const j = afters.findIndex(a => predicate(b.row, a.row));
      if (j >= 0) {
        pushPair(b, afters[j]);
        befores.splice(i, 1);
        afters.splice(j, 1);
      } else {
        i++;
      }
    }
  };

  for (const entry of remainingMap.values()) {
    const remB = entry.befores.slice();
    const remA = entry.afters.slice();

    // Stage 1: cena + ilość
    matchPass(remB, remA, (b, a) => sameMoney(b[priceField], a[priceField]) && sameQty(b.ilosc, a.ilosc));
    // Stage 2: sama cena
    matchPass(remB, remA, (b, a) => sameMoney(b[priceField], a[priceField]));
    // Stage 3: FIFO 1:1
    const n = Math.min(remB.length, remA.length);
    for (let k = 0; k < n; k++) pushPair(remB[k], remA[k]);

    // Nadwyżka jako single
    for (let k = n; k < remB.length; k++) {
      const b = remB[k];
      grouped.push({ type: 'single', row: b.row, isBefore: true, _firstIdx: b.idx });
      used.add(b.idx);
    }
    for (let k = n; k < remA.length; k++) {
      const a = remA[k];
      grouped.push({ type: 'single', row: a.row, isBefore: false, _firstIdx: a.idx });
      used.add(a.idx);
    }
  }

  // Sortowanie wg oryginalnej kolejności pierwszego wiersza grupy
  return grouped.sort((a, b) => a._firstIdx - b._firstIdx);
}

// ============================================================================
// FUNKCJE RENDERUJĄCE HTML
// ============================================================================

// ============================================================================
// NAGŁÓWEK I „DANE FAKTURY" — treść wspólna dla HTML i PDF, FA(3) i RR
// ============================================================================
// Nagłówek (v1.9.2): rodzaj i numer, pod linią numer KSeF czytelnym krojem (księgowi go
// przepisują), a system i data wytworzenia drobnym drukiem. Numer faktury stoi raz — do
// v1.9.1 także w „Dane faktury" (w PDF trzy razy).
// Od v1.9.5 daty i waluta znów w „Dane faktury", obok „Płatności" (prośba firmy, która
// korzysta z KSeFeusza: „wszystko pod ręką"). W 1.9.2–1.9.4 stały w prawej części
// nagłówka, a „Dane faktury" miały tylko korektę i faktury zaliczkowe. W rogu nagłówka
// została data wystawienia z miejscem (dataWystawieniaPara) — świadomie dwa razy.

// „Dane faktury": pary [etykieta, wartość]. `d` to faData (FA(3)) albo rrData (RR).
// Data wystawienia jest w obu schematach wymagana, więc sekcja jest zawsze — a „Płatność"
// obok niej zawsze w prawej kolumnie (danePlatnoscHTML).
function daneFakturyWiersze(d) {
  const w = [dataWystawieniaPara(d)];
  // P_6 na fakturze zaliczkowej (ZAL, KOR_ZAL) to data otrzymania zapłaty — art. 106b ust. 1
  // pkt 4, dokumentacja P_6 w XSD; tak podpisuje ją generator rządowy (do testów 1.9.3 zawsze
  // „Data sprzedaży")
  const zaliczkowa = d.rodzaj === 'ZAL' || d.rodzaj === 'KOR_ZAL';
  if (d.dataSprzedazy) w.push([t(zaliczkowa ? 'Data otrzymania zapłaty' : 'Data sprzedaży'), d.dataSprzedazy]);
  // „Okres sprzedaży" na wzór „Data sprzedaży" (do testów 1.9.3 samo „Okres")
  if (d.okresSprzedazy) w.push([t('Okres sprzedaży'), `${d.okresSprzedazy.od} – ${d.okresSprzedazy.do}`]);
  if (d.dataNabycia) w.push(['Data nabycia', d.dataNabycia]);   // tylko RR (P_4A) — RR jest po polsku
  if (d.kodWaluty) w.push([t('Waluta'), d.kodWaluty]);
  return w;
}

// Drobny druk pod numerem KSeF: system wystawcy i data wytworzenia pliku.
function naglowekMeta(naglowekData) {
  const m = [];
  if (naglowekData?.systemInfo) m.push(`${t('System')}: ${naglowekData.systemInfo}`);
  if (naglowekData?.dataWytworzenia) m.push(`${t('Wytworzono')}: ${formatDataCzas(naglowekData.dataWytworzenia)}`);
  return m;
}

// „Dane faktury korygowanej" (v1.9.5; nazwa i zakres jak w generatorze rządowym): korygowane
// faktury, typ i przyczyna korekty, poprawny numer. Na całą szerokość pod „Danymi faktury"
// i „Płatnością" — korygowana faktura w jednej linii z numerem KSeF nie mieści się w połowie
// strony. Pary [etykieta, linie[]]; pusta lista = sekcji nie ma.
function daneKorygowanejWiersze(d) {
  const w = [];
  if (d.daneKorygowane && d.daneKorygowane.length > 0) {
    const linie = d.daneKorygowane.map(dk => `${dk.nr} ${t('z dnia')} ${dk.data}`
      + (dk.nrKSeF ? ` · KSeF: ${dk.nrKSeF}` : dk.pozaKSeF ? ` ${t('(poza KSeF)')}` : ''));
    w.push([t('Korygowane faktury'), linie]);
    if (d.typKorekty) w.push([t('Typ korekty'), [d.typKorektyDisplay]]);
  }
  // NrFaKorygowany — POPRAWNY numer faktury korygowanej, gdy powodem korekty jest błędny
  // numer (błędny stoi w NrFaKorygowanej, na liście wyżej). Przy takiej korekcie to pole
  // jest całą jej treścią, więc stoi niezależnie od listy korygowanych faktur.
  if (d.nrFaKorygowany) w.push([t('Poprawny numer faktury korygowanej'), [d.nrFaKorygowany]]);
  if (d.przyczynaKorekty) w.push([t('Przyczyna korekty'), [d.przyczynaKorekty]]);
  return w;
}

// Faktury zaliczkowe (ROZ, ostatnia ZAL i ich korekty) — linia na fakturę, z numerem KSeF,
// więc też na całą szerokość. Do v1.9.4 para w „Danych faktury", do v1.9.1 sekcja pod adnotacjami.
function fakturyZaliczkoweLinie(d) {
  return (d.fakturyZaliczkowe || []).map(fz => fz.nrKSeF ? `KSeF: ${fz.nrKSeF}`
    : fz.nrPoza ? `${t('poza KSeF')}: ${fz.nrPoza}`
    : fz.znacznik ? t('(wystawiona poza KSeF)') : '').filter(Boolean);
}

// Data wystawienia z miejscem — w „Danych faktury" i w prawym górnym rogu nagłówka. Po testach
// 1.9.5 Jakub: w rogu „wyglądało to spoko, a to, że jest drugi raz poniżej, nie ma znaczenia"
// (w 1.9.2–1.9.4 stały tam wszystkie daty i waluta; sprzedaż i waluta zostają w „Danych faktury").
function dataWystawieniaPara(d) {
  return [t('Data wystawienia'), d.dataWystawienia + (d.miejsceWystawienia ? ', ' + d.miejsceWystawienia : '')];
}

function renderNaglowekHTML(faData, fileName, naglowekData) {
  const nrF = faData.nrFaktury;
  const [eWyst, wWyst] = dataWystawieniaPara(faData);
  const nr = numerKSeFZPliku(fileName);   // numer z nazwy pliku albo wpisany — tylko [0-9A-F-]
  const ksef = !nr.numer
    ? nr.tekst
    : `${t('Nr KSeF')}: <strong>${nr.numer}</strong>` + (nr.poprawny ? ''
      : ` <span style="color:#e74c3c" title="${t('Suma kontrolna CRC-8 jest nieprawidłowa — numer może być uszkodzony')}">⚠ ${t('błędna suma kontrolna')}</span>`);
  const meta = naglowekMeta(naglowekData);

  return `
    <header>
      <div class="naglowek-tytul">
        <div class="naglowek-rodzaj">${faData.rodzajDisplay}${nrF ? ` ${t('nr')}` : ''}</div>
        <h1>${nrF || t('(brak numeru)')}</h1>
        <div class="naglowek-podtytul">${t('Wizualizacja faktury ustrukturyzowanej XML')}</div>
      </div>
      <div class="naglowek-daty">${eWyst}: ${wWyst}</div>
    </header>
    <div class="naglowek-meta"><span class="naglowek-ksef">${ksef}</span>${meta.map(m => `<span> · ${m}</span>`).join('')}</div>
  `;
}

// „Dane faktury" po lewej, „Płatność" po prawej — zaraz pod stronami transakcji, kolumny
// w linii ze sprzedawcą i nabywcą (v1.9.5, jak do v1.9.1). „Dane faktury" są zawsze, więc
// „Płatność" stoi zawsze po prawej; bez danych o płatności prawa kolumna zostaje pusta.
// W 1.9.2 „Dane faktury" bywały puste i płatność przeskakiwała z prawej na lewą — stąd
// w 1.9.3 obie sekcje na całą szerokość, jedna pod drugą.
// platnoscHtml — treść „Płatności" (renderPaymentInfoHTML / renderRRPaymentInfoHTML), '' gdy brak.
function danePlatnoscHTML(d, platnoscHtml) {
  return `<div class="section two-cols dane-platnosc">`
    + `<div class="col"><h2>${tUpper('Dane faktury')}</h2>${kvHTML(daneFakturyWiersze(d))}</div>`
    + `<div class="col">${platnoscHtml ? `<h2>${tUpper('Płatność')}</h2>${platnoscHtml}` : ''}</div>`
    + `</div>`;
}

// Korekta i faktury zaliczkowe — sekcje na całą szerokość pod „Danymi faktury" i „Płatnością";
// pusta lista = sekcji nie ma (''), jak w PDF (pdfDaneKorygowanej, pdfFakturyZaliczkowe).
function daneKorygowanejHTML(d) {
  return sekcjaHTML(tUpper('Dane faktury korygowanej'), kvHTML(daneKorygowanejWiersze(d)));
}

function fakturyZaliczkoweHTML(d) {
  const linie = fakturyZaliczkoweLinie(d);
  return sekcjaHTML(tUpper('Faktury zaliczkowe'), linie.map(l => `<div>${l}</div>`).join(''));
}

// ============================================================================
// STRONY TRANSAKCJI (v1.9.2) — bloki podmiotów w dwóch kolumnach według roli
// ============================================================================
// Lewa kolumna: sprzedawca, podmiot upoważniony (organ egzekucyjny, komornik, przedstawiciel
// podatkowy działają za sprzedawcę; do v1.9.1 stał pod nabywcą) i Podmiot3 po stronie
// sprzedawcy. Prawa: nabywca, Podmiot3 po stronie nabywcy i dane nabywców sprzed korekty
// bez pary. Do v1.9.1 Podmiot3 stały parami bez względu na rolę (w próbce zaliczkowej
// „Dodatkowy nabywca" pod kolumną SPRZEDAWCY), a dane sprzedawcy sprzed korekty (Podmiot1K)
// w osobnej sekcji na dole. Kolumny wspólne dla FA(3) i RR, w HTML i w PDF.

// Role Podmiotu3 po stronie sprzedawcy: 1 faktor, 3 podmiot pierwotny, 5 wystawca faktury,
// 7 JST - wystawca, 9 członek grupy VAT - wystawca. Pozostałe (odbiorca, dodatkowy nabywca,
// dokonujący płatności, JST / członek grupy VAT - odbiorca, pracownik, inna rola) — nabywcy.
// W RR fakturę wystawia nabywca, a XSD FA_RR odnosi podmiot pierwotny i wystawcę do nabywcy
// („wystawiającego fakturę w imieniu nabywcy") — po stronie rolnika zostaje tylko faktor.
function podmiot3PoStronieSprzedawcy(p3, rr = false) {
  return (rr ? ['1'] : ['1', '3', '5', '7', '9']).includes(p3.rola);
}

// Nagłówek bloku Podmiotu3: rola zamiast „PODMIOT TRZECI" (do v1.9.1 trzy razy „PODMIOT
// TRZECI", a rola na dole bloku), przy dodatkowym nabywcy z udziałem.
function naglowekPodmiotu3(p3) {
  const rola = roleMap[p3.rola] ? tUpper(roleMap[p3.rola])
    : p3.rolaInna ? tUpper('Inny podmiot') : tUpper('Podmiot trzeci');
  return p3.udzial ? `${rola} · ${t('Udział')}: ${formatProcent(p3.udzial)}%` : rola;
}

function blokPodmiotuHTML(tytul, tresc) {
  return `<div class="podmiot"><h2>${tytul}</h2>${tresc}</div>`;
}

function stronyTransakcjiHTML(lewe, prawe) {
  return `<div class="section two-cols strony"><div class="col">${lewe.join('')}</div><div class="col">${prawe.join('')}</div></div>`;
}

// Blok podmiotu od v1.9.5 — układ jak na fakturach z innych systemów (zgłoszenie Jakuba):
// nazwa, adres w liniach (ulica i numer, kod i miejscowość), identyfikator podatkowy (NIP,
// VAT UE, identyfikator zagraniczny), dane kontaktowe, a pod nimi reszta — adres
// korespondencyjny i dane dodatkowe w siatce. Do v1.9.4 NIP stał nad adresem, adres
// w jednej linii, a kontakt na samym dole. Ta sama kolejność w PDF (pdfRenderPodmiot),
// w Podmiot3 i w podmiocie upoważnionym.

// Nazwa, adres w liniach i identyfikator podatkowy — początek każdego bloku podmiotu.
// Identyfikator pogrubiony, z odstępem pod spodem (.podmiot-nip), żeby nie zlewał się
// z kontaktem i resztą (zgłoszenie Jakuba z testów 1.9.5) — tak samo w PDF (pdfPodmiotGora).
function podmiotGoraHTML(p) {
  let html = '';
  if (p.nazwa) html += `<div><strong>${p.nazwa}</strong></div>`;
  html += adresLinie(p.adres).map(l => `<div>${l}</div>`).join('');
  const ident = identyfikatoryPodmiotu(p, nipHtml);
  if (p.brakID) ident.push(`<em>${t('bez identyfikatora podatkowego')}</em>`);
  if (ident.length) html += `<div class="podmiot-nip">${ident.map(i => `<div>${i}</div>`).join('')}</div>`;
  return html;
}

// Identyfikator podatkowy podmiotu jako linie tekstu: NIP (z prefiksem), VAT UE, identyfikator
// zagraniczny — wspólne dla HTML i PDF. nip — formatowanie numeru NIP (w HTML nipHtml z ⚠).
function identyfikatoryPodmiotu(p, nip = v => v) {
  const w = [];
  if (p.nip) w.push(`NIP: ${p.prefiks ? p.prefiks + ' ' : ''}${nip(p.nip)}`);
  if (p.kodUE && p.nrVatUE) w.push(`${t('VAT UE')}: ${p.kodUE} ${p.nrVatUE}`);
  if (p.kodKrajuId && p.nrID) w.push(`${t('ID zagraniczny')}: ${p.kodKrajuId} ${p.nrID}`);
  return w;
}

// Dane kontaktowe — pod identyfikatorem podatkowym.
function podmiotKontaktHTML(kontakty) {
  let html = '';
  for (const kontakt of (kontakty || [])) {
    const linie = [];
    if (kontakt.emaile.length > 0) linie.push(`<span><i class="fas fa-envelope"></i> ${kontakt.emaile.join(', ')}</span>`);
    if (kontakt.telefony.length > 0) linie.push(`<span><i class="fas fa-phone"></i> ${kontakt.telefony.join(', ')}</span>`);
    if (linie.length > 0) html += `<div class="podmiot-kontakt">${linie.join('')}</div>`;
  }
  return html;
}

function podmiotAdresKorespHTML(adresKoresp) {
  return adresKoresp ? `<div class="podmiot-dalej"><strong>${t('Adres koresp.')}:</strong> ${adresZGln(adresKoresp)}</div>` : '';
}

// Treść bloku podmiotu (bez nagłówka) — także do bloków „przed / po korekcie".
function podmiotTrescHTML(podmiot) {
  if (!podmiot) return '';
  let html = podmiotGoraHTML(podmiot) + podmiotKontaktHTML(podmiot.kontakty) + podmiotAdresKorespHTML(podmiot.adresKoresp);

  // Grid z dodatkowymi danymi
  let gridItems = [];
  if (podmiot.nrEORI) gridItems.push({html: `<span><strong>EORI:</strong> ${podmiot.nrEORI}</span>`});
  if (podmiot.adres?.gln) gridItems.push({html: `<span><strong>GLN:</strong> ${podmiot.adres.gln}</span>`});
  if (podmiot.nrKlienta) gridItems.push({html: `<span><strong>${t('Nr klienta')}:</strong> ${podmiot.nrKlienta}</span>`});
  if (podmiot.nrKontrahenta) gridItems.push({html: `<span><strong>${t('Nr kontrahenta')}:</strong> ${podmiot.nrKontrahenta}</span>`});
  if (podmiot.idNabywcy) gridItems.push({html: `<span><strong>${t('ID nabywcy')}:</strong> ${podmiot.idNabywcy}</span>`});
  if (podmiot.idWew) gridItems.push({html: `<span><strong>${t('ID wewn.')}:</strong> ${podmiot.idWew}</span>`});
  // JST i GV tylko przy „tak" — wartości oznaczającej brak nie pokazujemy (v1.9.1)
  if (podmiot.jst === "1") gridItems.push({html: `<span>JST: <strong>${t('jednostka podrzędna')}</strong></span>`});
  if (podmiot.gv === "1") gridItems.push({html: `<span>GV: <strong>${t('członek grupy VAT')}</strong></span>`});
  if (podmiot.status) gridItems.push({html: `<span><strong>${t('Status')}:</strong> ${t(taxpayerStatusMap[podmiot.status]) || podmiot.status}</span>`});

  if (gridItems.length > 0) {
    html += '<div class="podmiot-siatka">';
    html += gridItems.map(item => `<div style="white-space: normal;">${item.html}</div>`).join('');
    html += '</div>';
  }

  return html;
}

function renderPodmiotHTML(podmiot, tytul) {
  if (!podmiot) return '';
  return blokPodmiotuHTML(tytul, podmiotTrescHTML(podmiot));
}

// Blok podmiotu z danymi sprzed korekty (Podmiot1K przy sprzedawcy, Podmiot2K przy nabywcy).
function podmiotZKorektaHTML(tytul, przed, po) {
  return przed ? blokPodmiotuHTML(tytul, przedPoKorekcieHTML(podmiotTrescHTML(przed), podmiotTrescHTML(po)))
    : renderPodmiotHTML(po, tytul);
}

// Układ jak w bloku sprzedawcy i nabywcy (v1.9.5; do v1.9.4 każda dana po etykiecie,
// „Nazwa:", „Adres:"). Rola, EORI i GLN pod kontaktem.
function renderPodmiotUpowaznionyHTML(puData) {
  if (!puData) return '';

  let html = podmiotGoraHTML(puData) + podmiotKontaktHTML(puData.kontakty) + podmiotAdresKorespHTML(puData.adresKoresp);
  const dalej = [];
  if (puData.rola) dalej.push(`<strong>${t('Rola')}:</strong> ${t(authorizedRoleMap[puData.rola]) || puData.rola}`);
  if (puData.nrEORI) dalej.push(`<strong>EORI:</strong> ${puData.nrEORI}`);
  if (puData.adres?.gln) dalej.push(`<strong>GLN:</strong> ${puData.adres.gln}`);
  html += dalej.map(d => `<div class="podmiot-dalej">${d}</div>`).join('');

  return blokPodmiotuHTML(tUpper('Podmiot upoważniony'), html);
}

// przed — dane tego podmiotu z faktury korygowanej (Podmiot2K sparowany przez
// sparujPodmiot2K), gdy korekta dotyczy danych dodatkowego nabywcy.
function renderPodmiot3HTML(p3Data, przed) {
  if (!p3Data) return '';

  // Układ jak w bloku sprzedawcy i nabywcy (podmiotTrescHTML); ID wewnętrzne przy NIP
  let html = podmiotGoraHTML(p3Data);
  if (p3Data.idWew) html += `<div><strong>${t('ID wewn.')}:</strong> ${p3Data.idWew}</div>`;
  html += podmiotKontaktHTML(p3Data.kontakty) + podmiotAdresKorespHTML(p3Data.adresKoresp);

  // Rola stoi w nagłówku bloku; przy „innej" roli jej opis z XML (OpisRoli) — tutaj, bez
  // zmiany wielkości liter.
  if (!roleMap[p3Data.rola] && p3Data.opisRoli) html += `<div class="podmiot-dalej"><strong>${t('Rola')}:</strong> ${p3Data.opisRoli}</div>`;

  let gridItems = [];
  if (p3Data.nrEORI) gridItems.push(`<span><strong>EORI:</strong> ${p3Data.nrEORI}</span>`);
  if (p3Data.adres?.gln) gridItems.push(`<span><strong>GLN:</strong> ${p3Data.adres.gln}</span>`);
  if (p3Data.nrKlienta) gridItems.push(`<span><strong>${t('Nr klienta')}:</strong> ${p3Data.nrKlienta}</span>`);
  if (p3Data.idNabywcy) gridItems.push(`<span><strong>${t('ID nabywcy')}:</strong> ${p3Data.idNabywcy}</span>`);

  if (gridItems.length > 0) {
    html += '<div class="podmiot-siatka">';
    html += gridItems.join('');
    html += '</div>';
  }

  const tresc = przed ? przedPoKorekcieHTML(podmiotTrescHTML(przed), html) : html;
  return blokPodmiotuHTML(naglowekPodmiotu3(p3Data), tresc);
}

// Dane nabywcy sprzed korekty (Podmiot2K) przy WŁAŚCIWYM podmiocie — wspólne dla HTML
// i PDF. Schemat: Podmiot2K dotyczy nabywcy z Podmiot2 ALBO dodatkowego nabywcy
// z Podmiot3, a identyfikator ma być ten sam co w części Podmiot2 / Podmiot3 faktury
// korygującej. Do v1.9.0 pierwszy Podmiot2K zawsze stał w kolumnie Nabywca — przy
// korekcie danych dodatkowego nabywcy wyglądało to jak zmiana nabywcy na inny NIP —
// a wszystkie jeszcze raz w sekcji „Dane nabywców przed korektą".
// Para po IDNabywcy, gdy jest po obu stronach, inaczej po identyfikatorze podatkowym.
// Zwraca { dlaPodmiot2, dlaPodmiot3: Map(indeks Podmiot3 → dane), bezPary: [] }.
function sparujPodmiot2K(p2, p3Array, p2kArray) {
  const wynik = { dlaPodmiot2: null, dlaPodmiot3: new Map(), bezPary: [] };
  const identyfikator = p => !p ? ''
    : p.nip ? 'NIP:' + p.nip
    : (p.kodUE && p.nrVatUE) ? 'UE:' + p.kodUE + p.nrVatUE
    : (p.kodKrajuId && p.nrID) ? 'ID:' + p.kodKrajuId + p.nrID
    : '';
  const pasuje = (k, p) => !!p && ((k.idNabywcy && p.idNabywcy)
    ? k.idNabywcy === p.idNabywcy
    : !!identyfikator(k) && identyfikator(k) === identyfikator(p));
  for (const k of (p2kArray || [])) {
    if (!wynik.dlaPodmiot2 && pasuje(k, p2)) { wynik.dlaPodmiot2 = k; continue; }
    const i = (p3Array || []).findIndex((p, idx) => !wynik.dlaPodmiot3.has(idx) && pasuje(k, p));
    if (i >= 0) wynik.dlaPodmiot3.set(i, k);
    else wynik.bezPary.push(k);
  }
  return wynik;
}

function przedPoKorekcieHTML(przedHtml, poHtml) {
  return `<div style="margin-bottom:5px; background:#fef5e7; padding:5px;">`
    + `<small style="color:#7f8c8d;">${tUpper('Przed korektą')}</small><br>${przedHtml}</div>`
    + `<div style="background:#e8f8f5; padding:5px;">`
    + `<small style="color:#27ae60;">${tUpper('Po korekcie')}</small><br>${poHtml}</div>`;
}

// Dane nabywców sprzed korekty bez pary (sparujPodmiot2K) — blok w kolumnie nabywcy
// (v1.9.2; do v1.9.1 osobna sekcja na dole dokumentu).
function renderPodmiot2KFullHTML(p2kFullArray) {
  if (!p2kFullArray || p2kFullArray.length === 0) return "";
  const bloki = p2kFullArray.map(p2k => `<div style="margin-bottom:5px; background:#fef5e7; padding:5px;">`
    + `<small style="color:#7f8c8d;">${tUpper('Przed korektą')}</small><br>${podmiotTrescHTML(p2k)}</div>`);
  return blokPodmiotuHTML(tUpper('Dane nabywców przed korektą'), bloki.join(''));
}

// Strony transakcji FA(3) — kolumny według roli (opis na początku sekcji).
function stronyFaHTML(p1, p1K, p2, p2K, pu, p3Array, p2kPary) {
  const lewe = [podmiotZKorektaHTML(tUpper('Sprzedawca'), p1K, p1)];
  const prawe = [podmiotZKorektaHTML(tUpper('Nabywca'), p2K, p2)];
  if (pu) lewe.push(renderPodmiotUpowaznionyHTML(pu));
  p3Array.forEach((p3, i) => (podmiot3PoStronieSprzedawcy(p3) ? lewe : prawe).push(renderPodmiot3HTML(p3, p2kPary.dlaPodmiot3.get(i))));
  const bezPary = renderPodmiot2KFullHTML(p2kPary.bezPary);
  if (bezPary) prawe.push(bezPary);
  return stronyTransakcjiHTML(lewe, prawe);
}

// ============================================================================
// PŁATNOŚĆ — teksty wspólne dla HTML i PDF
// ============================================================================
// Te same zdania buduje tor HTML (renderPaymentInfoHTML) i tor PDF
// (pdfRenderPaymentInfo w main.js). Jedna funkcja zamiast dwóch kopii, żeby tory
// nie mogły się rozjechać — do v1.8.7 PDF nie pokazywał m.in. znacznika zapłaty
// ani opisu rachunku, które HTML miał.

// Jeden TerminPlatnosci jako tekst: „2026-03-16 (14 dni od wystawienia faktury)".
// Data i opis należą do tego samego terminu, więc stoją w jednym wierszu — przy
// kilku terminach (raty) nie dałoby się ich inaczej sparować.
function terminPlatnosciText(termin) {
  let opis = '';
  if (termin.opis) {
    const { ilosc, jednostka, zdarzenie } = termin.opis;
    const czesci = [ilosc, jednostka].filter(Boolean);
    // Wystawcy wpisują zdarzenie z przyimkiem („od wystawienia faktury" — tak jest
    // w przykładzie z broszury MF) albo bez („wystawienie faktury"). Własne „od"
    // doklejamy tylko w drugim przypadku, inaczej wychodziło „14 dni od od …".
    if (zdarzenie) czesci.push(/^od\s/i.test(zdarzenie) ? zdarzenie : `${t('od')} ${zdarzenie}`);
    opis = czesci.join(' ');
  }
  if (termin.data && opis) return `${termin.data} (${opis})`;
  return termin.data || opis;
}

// ZnacznikZaplatyCzesciowej: "1" — zapłacono w części, "2" — zapłacono w całości
// (w dwóch lub więcej częściach, ostatnia płatność była końcowa).
function znacznikZaplatyText(p) {
  if (p.znacznikZaplatyCzesciowej === "1") return t('zapłacono w części');
  if (p.znacznikZaplatyCzesciowej === "2") return t('zapłacono w całości');
  return p.znacznikZaplatyCzesciowej || '';
}

// Jedna ZaplataCzesciowa jako tekst: „500,00 z 2026-01-20 (Gotówka)".
// Forma to albo kod ze słownika, albo opis „innej formy" (PlatnoscInna + OpisPlatnosci).
function zaplataCzesciowaText(z, forPdf = false) {
  let s = `${formatPrice(z.kwota, forPdf)} ${t('z')} ${z.data}`;
  if (z.forma) s += ` (${t(paymentMap[z.forma]) || z.forma})`;
  if (z.platnoscInna && z.opisPlatnosci) s += ` - ${z.opisPlatnosci}`;
  return s;
}

// Link do płatności z XML (wartość po escDeep). Klikalny tylko zwykły adres http(s);
// wszystko inne — javascript:, data:, adres względny — zostaje tekstem. Tekstem linku
// jest sam adres: widać, dokąd prowadzi, także na wydruku.
function linkDoPlatnosciHTML(url) {
  return isHttpUrl(url)
    ? `<a href="${url}" target="_blank" rel="noopener noreferrer" style="color: #3498db;">${url}</a>`
    : url;
}

// Pusty wynik ('') = sekcji „Płatność" nie ma (v1.9.2). Od v1.9.3 pary wspólne z PDF.
function renderPaymentInfoHTML(p) {
  const pary = platnoscPary(p);
  if (p && p.linkDoPlatnosci) pary.push([t('Link do płatności'), linkDoPlatnosciHTML(p.linkDoPlatnosci)]);
  return kvHTML(pary);
}

// Kwota w tabeli pozycji (HTML i PDF): pusta, gdy nie ma jej w XML i nie da się jej wyliczyć;
// „—" przy marży, gdzie netto i VAT z zasady nie są ujawniane.
function kwotaWiersza(kwota, w, forPdf = false) {
  if (kwota !== null) return formatPrice(kwota, forPdf);
  return w.czyMarza ? '—' : '';
}

// Rabat (dodatni) albo narzut (ujemny) zaszyty w wartości wiersza: cena × ilość minus
// wartość netto. null, gdy go nie ma. Fakturę w cenach brutto porównujemy w cenach brutto:
// cena netto jest tam wyliczona i zaokrąglona, więc razy duża ilość dawała różnicę, której
// w fakturze nie ma (do v1.9.8 „Narzut: 0,81" przy 100 000 szt.).
function rabatWiersza(w) {
  if (w.czyMarza || w.kwotaNetto === null) return null;
  const wCenachBrutto = !niezerowa(w.cenaNettoXml) && w.cenaBrutto && w.kwotaBrutto;
  const pelna = (wCenachBrutto ? w.cenaBrutto : w.cenaNetto) * w.ilosc;
  const roznica = pelna - (wCenachBrutto ? w.kwotaBrutto : w.kwotaNetto);
  if (!(pelna > 0.01) || Math.abs(roznica) <= 0.01) return null;
  const pelnaNetto = wCenachBrutto ? pelna * w.kwotaNetto / w.kwotaBrutto : pelna;
  return { kwota: pelnaNetto - w.kwotaNetto, procent: Math.abs(roznica / pelna * 100) };
}

// Efektywna cena jednostkowa po rabacie = kwotaNetto / ilość; null, gdy wiersz nie ma rabatu.
function rabatEffectivePrice(w) {
  return w.ilosc > 0 && rabatWiersza(w) ? w.kwotaNetto / w.ilosc : null;
}

// Czy któryś wiersz ma rabat? Decyduje, czy w tabeli pojawia się kolumna
// "Cena po rabacie" (gdy żaden wiersz nie ma — kolumna w ogóle nie istnieje).
function hasAnyRabat(wiersze) {
  return wiersze.some(w => rabatEffectivePrice(w) !== null);
}

// Kolumny tabeli pozycji — wspólne dla HTML i PDF. Indeks i EAN/GTIN tylko wtedy, gdy
// któryś wiersz ma wartość (v1.9.2; do v1.9.1 zawsze, zwykle z samymi „—"); „Cena po
// rabacie" — gdy któryś wiersz ma rabat. Nazwa kolumny „EAN/GTIN" w obu torach (do v1.9.1
// PDF miał „GTIN").
function kolumnyPozycji(wiersze) {
  return {
    indeks: wiersze.some(w => w.indeks),
    gtin: wiersze.some(w => w.gtin),
    rabat: hasAnyRabat(wiersze)
  };
}

// Dopiski pod opisem wiersza faktury — jedna lista dla HTML i PDF (pdfRowArray).
// Do v1.9.0 każdy tor miał własną kopię, a zero w opuście, akcyzie i kursie przechodziło
// przez porównanie TEKSTU (`!== "0"`): „0.00" dawało „Opust: 0,00". Teraz niezerowa().
function dodatkiWiersza(w, forPdf = false) {
  const d = [];
  if (w.gtu) d.push(w.gtuDisplay);
  if (w.procedura) d.push(w.proceduraDisplay);
  if (w.pkwiu) d.push(`PKWiU: ${w.pkwiu}`);
  if (w.cn) d.push(`CN: ${w.cn}`);
  if (w.pkob) d.push(`PKOB: ${w.pkob}`);
  if (niezerowa(w.kwotaAkcyzy)) d.push(`${t('Akcyza')}: ${formatPrice(w.kwotaAkcyzy, forPdf)}`);
  // Stawka OSS stoi w kolumnie VAT%, gdy P_12 jest puste (core.js). Gdy wystawca podał obie,
  // kolumna pokazuje P_12, a OSS — tutaj, żeby nie zniknęło (v1.9.3).
  if (w.stawkaOSS && w.stawkaVat) d.push(`OSS: ${formatProcent(w.stawkaOSS)}%`);
  // Rabat — dwa źródła, deduplikujemy:
  //  1) jawne P_10 (w.opusty) — pokazujemy jako "Opust: X" tylko gdy NIE pojawi się
  //     wyliczony "Rabat: X (Y%)" niżej (typowo P_10 jest wliczone w kwotaNetto i te dwa
  //     wpisy by się duplikowały). Pokazuje się tylko w rzadkim przypadku gdy P_10
  //     jest deklarowane bez wpływu na kwotaNetto.
  //  2) Rabat/narzut zaszyty w wartości netto (gdy cena × ilość ≠ kwotaNetto) —
  //     pokazuje wartość i procent, bardziej użyteczne.
  const rabat = rabatWiersza(w);
  if (niezerowa(w.opusty) && !rabat) d.push(`${t('Opust')}: ${formatCena(w.opusty, forPdf)}`);
  if (rabat) d.push(`${rabat.kwota > 0 ? t('Rabat') : t('Narzut')}: ${formatPrice(Math.abs(rabat.kwota), forPdf)} (${formatProcent(rabat.procent)}%)`);
  if (w.dataPozycji) d.push(`${t('Data dostawy/wykonania')}: ${w.dataPozycji}`);   // P_6A (v1.9.3; było „Data:")
  if (niezerowa(w.kursWaluty)) d.push(`${t('Kurs')}: ${formatLiczbaXml(w.kursWaluty)}`);
  if (w.zal15) d.push(t('Zał.15'));
  // UUID (w.uuid) celowo nie pokazujemy — to dane techniczne używane wyłącznie
  // do parowania wierszy w korektach (groupCorrectionRows).
  return d;
}

// Komórka „Cena" wiersza faktury — wspólna dla HTML i PDF. Cena tak jak w XML
// (formatCena). Przy marży netto nie jest ujawniane, więc pokazujemy cenę brutto
// (`brutto: true` — tor dokleja dopisek „(brutto)"). Cena netto wyliczona z ceny brutto
// (faktura w cenach brutto) przychodzi z parseFaWiersz jako liczba z 4 miejscami.
// Gdy wystawca nie podał żadnej ceny, komórka jest pusta — do v1.9.0 stało „0,00".
function cenaWiersza(w, forPdf = false) {
  if (w.cenaBrutto && (w.cenaNetto === 0 || Math.abs(w.cenaNetto) < 0.01)) {
    return { tekst: formatCena(w.cenaBruttoXml || w.cenaBrutto, forPdf), brutto: true };
  }
  if (w.cenaNettoXml) return { tekst: formatCena(w.cenaNettoXml, forPdf), brutto: false };
  if (w.cenaNetto) return { tekst: formatCena(w.cenaNetto, forPdf), brutto: false };
  return { tekst: '', brutto: false };
}

// „Cena po rabacie" = kwotaNetto / ilość — wartość wyliczona; dostaje tyle miejsc po
// przecinku, ile ma cena z XML (co najmniej dwa). Pusta, gdy wiersz nie ma rabatu.
function cenaPoRabacieTekst(w, forPdf = false) {
  const eff = rabatEffectivePrice(w);
  if (eff === null) return '';
  return formatCena(eff.toFixed(Math.max(2, miejscaPoPrzecinku(w.cenaNettoXml))), forPdf);
}

// kol — wynik kolumnyPozycji(): które z kolumn Indeks, EAN/GTIN, „Cena po rabacie" istnieją
function rowHTML(w, isBefore, kol) {
  // Opis z dodatkami
  let pelnyOpis = w.opis || '';
  const dodatki = dodatkiWiersza(w);

  if (dodatki.length > 0) {
    pelnyOpis += ' <small>(' + dodatki.join(' | ') + ')</small>';
  }

  if (isBefore) {
    pelnyOpis += ` <small>${t('(przed korektą)')}</small>`;
  }

  const cena = cenaWiersza(w);
  const cenaKomorka = cena.brutto ? `${cena.tekst} <small>${t('(brutto)')}</small>` : cena.tekst;

  let rowClass = isBefore ? 'before-row' : '';

  // Komórka "Cena po rabacie": efektywna cena jednostkowa (kwotaNetto / ilość)
  // — pokazujemy tylko gdy wiersz rzeczywiście ma rabat (rabatEffectivePrice ≠ null).
  const rabatCell = kol.rabat ? `<td class="right">${cenaPoRabacieTekst(w)}</td>` : '';

  return `
<tr class="${rowClass}">
  <td class="center">${w.nrWiersza || ''}</td>
  <td class="tekst-xml">${pelnyOpis}</td>
  ${kol.indeks ? `<td>${w.indeks || '—'}</td>` : ''}
  ${kol.gtin ? `<td>${w.gtin || '—'}</td>` : ''}
  <td class="right">${fmtQty(w.iloscXml)}</td>
  <td class="center">${w.jednostka || ''}</td>
  <td class="right">${cenaKomorka}</td>
  ${rabatCell}
  <td class="right">${kwotaWiersza(w.kwotaNetto, w)}</td>
  <td class="center">${w.stawkaVatDisplay}</td>
  <td class="right">${kwotaWiersza(w.kwotaVat, w)}</td>
  <td class="right">${kwotaWiersza(w.kwotaBrutto, w)}</td>
</tr>`;
}

// Czy podsumowanie VAT ma jakiekolwiek dane. Faktura potrafi nie mieć żadnego
// pola P_13/P_14 i P_15 = 0.00 (np. korekta samych danych nabywcy) — wtedy tabelka
// byłaby pustym nagłówkiem + wierszem RAZEM z zerami. Nie renderujemy jej wcale.
// Wspólna logika dla HTML (renderer.js) i PDF (main.js) — jedno źródło prawdy.
function hasVatSummaryData(faData) {
  const v = (faData && faData.vatSummary) || {};
  return Object.keys(v).some(k => (parseFloat(v[k]) || 0) !== 0);
}

// Wiersze tabeli podsumowania VAT: n — netto (P_13_x), v — VAT (P_14_x), w — VAT
// przeliczony na złote (P_14_xW, tylko przy fakturze w walucie obcej), l — etykieta.
// Jedna lista dla HTML i PDF. Do v1.8.7 każdy tor miał własną kopię i w kopii PDF
// nie było pola `w` — faktura walutowa w PDF nie pokazywała VAT-u w złotych.
function vatSummaryFields(v) {
  return [
    { n: v.p13_1, v: v.p14_1, w: v.p14_1w, l: "23% / 22%" },
    { n: v.p13_2, v: v.p14_2, w: v.p14_2w, l: "8% / 7%" },
    { n: v.p13_3, v: v.p14_3, w: v.p14_3w, l: "5%" },
    { n: v.p13_4, v: v.p14_4, w: v.p14_4w, l: t("ryczałt taxi") },
    { n: v.p13_5, v: v.p14_5, l: "OSS" },
    { n: v.p13_6_1, l: t("0% (kraj)") },
    { n: v.p13_6_2, l: t("0% (WDT)") },
    { n: v.p13_6_3, l: t("0% (eksport)") },
    { n: v.p13_7, l: t("zwolnione") },
    { n: v.p13_8, l: t("niepodlegające (poza kraj)") },   // jak „np I" w wierszach (v1.9.3)
    { n: v.p13_9, l: t("niepodlegające (art. 100)") },    // jak „np II"
    { n: v.p13_10, l: t("odwrotne obciążenie") },
    { n: v.p13_11, l: t("marża") }
  ].map(f => ({
    l: f.l,
    n: parseFloat(f.n) || 0,
    v: parseFloat(f.v) || 0,
    w: parseFloat(f.w) || 0
  })).filter(f => f.n !== 0 || f.v !== 0 || f.w !== 0);
}

// Czy tabela ma kolumnę „VAT w PLN" — pojawia się tylko wtedy, gdy wystawca
// podał którekolwiek P_14_xW. Wspólne dla HTML i PDF.
function vatSummaryHasPln(faData) {
  return vatSummaryFields((faData && faData.vatSummary) || {}).some(f => f.w !== 0);
}

// Przy walucie obcej kod waluty w nagłówkach kwot tabeli VAT („Netto (EUR)") — do v1.9.2
// walutę widać było tylko w nagłówku dokumentu, obok jawnego „VAT w PLN". HTML i PDF.
function walutaKolumnVat(faData) {
  const k = faData && faData.kodWaluty;
  return k && k !== 'PLN' ? ` (${k})` : '';
}

// Komórka tabeli załącznika: kolumny Typ="dec" / "int" — liczba z przecinkiem, cyfry jak
// w XML, do prawej (do v1.9.2 „400.00" jak w pliku, do lewej; Kol/@Typ był czytany i nieużywany).
function komorkaZalacznika(wartosc, typ) {
  const liczba = (typ === 'dec' || typ === 'int') && /^-?\d+(\.\d+)?$/.test(String(wartosc || '').trim());
  return { tekst: liczba ? formatLiczbaXml(wartosc) : (wartosc || '—'), prawo: typ === 'dec' || typ === 'int' };
}

// Miejsca łamania (<wbr>) w długich ciągach bez spacji w gotowej fakturze (v1.9.8) — odpowiednik
// pdfLamDlugieCiagi w main.js. Na węzłach tekstowych, bo tu encje HTML są już rozwinięte;
// <wbr> nie zmienia tekstu ani tego, co się kopiuje.
function wstawMiejscaLamania(el) {
  const teksty = [];
  const it = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = it.nextNode(); n; n = it.nextNode()) teksty.push(n);
  for (const n of teksty) {
    const kawalki = podzielDlugieCiagi(n.data);
    if (!kawalki) continue;
    const f = document.createDocumentFragment();
    kawalki.forEach((k, i) => {
      if (i) f.appendChild(document.createElement('wbr'));
      f.appendChild(document.createTextNode(k));
    });
    n.replaceWith(f);
  }
}

function vatSummaryHTML(faData) {
  if (!hasVatSummaryData(faData)) return "";

  const v = faData.vatSummary;
  const fields = vatSummaryFields(v);
  const czyKolumnaW = vatSummaryHasPln(faData);

  const w = walutaKolumnVat(faData);
  let html = `<table class="vat-summary no-break"><tr><th>${t('Kategoria')}</th><th class="right">${t('Netto')}${w}</th><th class="right">${t('VAT')}${w}</th>`;
  if (czyKolumnaW) html += `<th class="right">${t('VAT w PLN')}</th>`;
  html += `<th class="right">${t('Brutto')}${w}</th></tr>`;

  let tn = 0, tv = 0, tw = 0;
  fields.forEach(f => {
    html += `<tr><td>${f.l}</td><td class="right">${formatPrice(f.n)}</td><td class="right">${formatPrice(f.v)}</td>`;
    if (czyKolumnaW) html += `<td class="right">${f.w !== 0 ? formatPrice(f.w) : '—'}</td>`;
    html += `<td class="right">${formatPrice(f.n + f.v)}</td></tr>`;
    tn += f.n;
    tv += f.v;
    tw += f.w;
  });

  // RAZEM: netto, VAT i VAT w PLN to sumy pól; brutto to P_15 z XML.
  const p15 = parseFloat(v.p15 || 0);
  html += `<tr><th>${t('RAZEM')}</th><th class="right">${formatPrice(tn)}</th><th class="right">${formatPrice(tv)}</th>`;
  if (czyKolumnaW) html += `<th class="right">${formatPrice(tw)}</th>`;
  html += `<th class="right">${formatPrice(p15)}</th></tr></table>`;

  return html;
}

// Kwota należności przy tabeli VAT (v1.9.2) — do v1.9.1 najważniejsza liczba faktury była
// ostatnią komórką tabeli VAT. Etykieta P_15 według rodzaju faktury (dokumentacja P_15
// w XSD; brzmienie za generatorem rządowym). Gdy wystawca podał Rozliczenie, wyróżniona jest
// kwota „Do zapłaty" (albo „Do rozliczenia"), a nad nią rachunek z XML: należność ogółem,
// suma obciążeń, suma odliczeń — XSD: DoZaplaty = P_15 + SumaObciazen − SumaOdliczen.
// Nic nie liczymy, pokazujemy pola z pliku. Zgłoszenie Jakuba (faktura z kaucją): wyróżnione
// „31,50" z dopiskiem „Do zapłaty: 36,50" nie mówiło, ile zapłacić i skąd różnica.
// Pod spodem stan płatności. Jedna funkcja dla HTML i PDF; null = brak bloku (jak tabela VAT:
// bez żadnej niezerowej kwoty w podsumowaniu).
// Wynik: { wiersze: [{ etykieta, kwota }] — ostatni wyróżniony, stan: [teksty] }.

// Kwota w korekcie to różnica względem faktury korygowanej: dodatnia dostaje „+", tak jak ujemna
// ma „-". Zgłoszenie Jakuba po testach 1.9.3: „Korekta kwoty należności ogółem 369,34 PLN" można
// było przeczytać jak kwotę po korekcie. FA(3) — kwota pod tabelą VAT, RR — podsumowanie korekty.
// Tabela VAT FA(3) zostaje bez znaku (kolumny liczb, różnica wynika z tytułu faktury).
function plusKorekty(v, korekta) {
  return korekta && (parseFloat(v) || 0) > 0 ? '+' : '';
}

function kwotaNaleznosci(faData, platnosc, rozliczenie, forPdf = false) {
  if (!hasVatSummaryData(faData)) return null;
  const etykiety = {
    VAT: t('Kwota należności ogółem'),
    UPR: t('Kwota należności ogółem'),
    ZAL: t('Kwota zapłaty (zaliczki) dokumentowana fakturą'),
    ROZ: t('Kwota pozostała do zapłaty'),
    KOR: t('Korekta kwoty należności ogółem'),
    KOR_ZAL: t('Korekta kwoty zapłaty (zaliczki) dokumentowana fakturą'),
    KOR_ROZ: t('Korekta kwoty pozostałej do zapłaty')
  };
  const waluta = faData.kodWaluty || 'PLN';
  const kwota = (v, znak = '') => `${znak && (parseFloat(v) || 0) > 0 ? znak + ' ' : ''}${formatPrice(parseFloat(v) || 0, forPdf)} ${waluta}`;
  const p15 = faData.vatSummary.p15;
  const wiersze = [{ etykieta: etykiety[faData.rodzaj] || t('Kwota należności ogółem'),
    kwota: plusKorekty(p15, String(faData.rodzaj || '').startsWith('KOR')) + kwota(p15) }];
  const r = rozliczenie;
  if (r && (r.doZaplaty || r.doRozliczenia)) {
    if (r.sumaObciazen) wiersze.push({ etykieta: t('Suma obciążeń'), kwota: kwota(r.sumaObciazen, '+') });
    if (r.sumaOdliczen) wiersze.push({ etykieta: t('Suma odliczeń'), kwota: kwota(r.sumaOdliczen, '−') });
    wiersze.push(r.doZaplaty
      ? { etykieta: t('Do zapłaty'), kwota: kwota(r.doZaplaty) }
      : { etykieta: t('Do rozliczenia'), kwota: kwota(r.doRozliczenia) });
  }
  const stan = [];
  const p = platnosc;
  if (p && p.zaplacono) stan.push(t('Zapłacono {data}', { data: p.dataZaplaty }));
  else if (p && p.znacznikZaplatyCzesciowej === '2') stan.push(t('Zapłacono w całości'));
  else if (p && p.znacznikZaplatyCzesciowej === '1') stan.push(t('Zapłacono w części'));
  else {
    // Kilka terminów (raty): do trzech wypisane, więcej jako zakres z liczbą (v1.9.9)
    const daty = [...new Set((p ? p.terminy : []).map(te => te.data).filter(Boolean))].sort();
    if (daty.length === 1) stan.push(t('Termin płatności {data}', { data: daty[0] }));
    else if (daty.length > 1) stan.push(t('Terminy płatności {data}', { data: daty.length <= 3 ? daty.join(', ') : `${daty[0]} – ${daty[daty.length - 1]} (${daty.length})` }));
  }
  return { wiersze, stan };
}

// Podsumowanie FA(3): tabela VAT, pod nią kwota należności tej samej szerokości, bez ramki,
// kwoty wyrównane do prawej krawędzi tabeli (v1.9.2; po testach Jakuba: „pod tabelą z VAT
// jest bardziej naturalnie i czytelnie" — krótko stała po lewej od tabeli).
function podsumowanieHTML(faData, platnosc, rozliczenie) {
  const tabela = vatSummaryHTML(faData);
  const k = kwotaNaleznosci(faData, platnosc, rozliczenie);
  if (!tabela && !k) return '';
  let kwotaHtml = '';
  if (k) {
    kwotaHtml = '<div class="kwota-naleznosci no-break"><div class="kwota-wiersze">'
      + k.wiersze.map((w, i) => `<div class="kwota-wiersz${i === k.wiersze.length - 1 ? ' kwota-glowna' : ''}"><div>${w.etykieta}</div><div class="right">${w.kwota}</div></div>`).join('')
      + '</div>' + (k.stan.length ? `<div class="kwota-dopiski">${k.stan.join(' · ')}</div>` : '') + '</div>';
  }
  return `<div class="podsumowanie">${tabela}${kwotaHtml}</div>`;
}

// Czy wolno pokazać wiersze RÓŻNICA w korekcie.
// Wiersz RÓŻNICA to nasza nadbudowa nad danymi z XML, nie pole z faktury — pokazujemy go
// tylko wtedy, gdy delta wyliczona z wierszy (po − przed) zgadza się z deklaracją
// w polach P_13_X / P_14_X / P_15. Gdy sumy się rozjeżdżają, nie wiemy które wiersze
// wystawca faktycznie skorygował — wtedy prezentujemy czystą wizualizację XML,
// bez wierszy RÓŻNICA i bez komentarza. Tolerancja 0.02 zł (zaokrąglenia wystawcy).
// Wspólna logika dla HTML (renderer.js) i PDF (main.js) — jedno źródło prawdy.
function correctionDiffRowsAllowed(faData, wierszeArray) {
  if (!faData || !faData.rodzaj || !faData.rodzaj.startsWith("KOR")) return true;
  if (!wierszeArray || wierszeArray.length === 0) return true;

  const grouped = groupCorrectionRows(wierszeArray);
  // Bez par i tak nie ma z czego zbudować wiersza RÓŻNICA — nie ma co blokować.
  if (!grouped.some(g => g.type === 'pair')) return true;

  // Liczymy deltę tylko z par i wierszy-usunięć (StanPrzed bez pary).
  // Wiersze "po" bez pary są pomijane — mogą to być pozycje kontekstowe
  // (niezmienione pozycje z FV pierwotnej wklejone przez wystawcę dla przejrzystości).
  let calcN = 0, calcV = 0, calcG = 0;
  for (const g of grouped) {
    if (g.type === 'pair') {
      calcN += (parseFloat(g.after.kwotaNetto) || 0) - (parseFloat(g.before.kwotaNetto) || 0);
      calcV += (parseFloat(g.after.kwotaVat) || 0) - (parseFloat(g.before.kwotaVat) || 0);
      calcG += (parseFloat(g.after.kwotaBrutto) || 0) - (parseFloat(g.before.kwotaBrutto) || 0);
    } else if (g.isBefore) {
      calcN -= parseFloat(g.row.kwotaNetto) || 0;
      calcV -= parseFloat(g.row.kwotaVat) || 0;
      calcG -= parseFloat(g.row.kwotaBrutto) || 0;
    }
  }

  const TOL = 0.02;
  // Korekta nagłówkowa (np. skonto): wiersze mają wartości zerowe, kwoty siedzą tylko
  // w P_13/P_14/P_15 → brak bazy do porównania. Nie blokujemy — i tak nie powstaną
  // niezerowe wiersze RÓŻNICA (warunek diffNet/diffVat/... !== 0 ich nie przepuści).
  if (Math.abs(calcN) <= TOL && Math.abs(calcV) <= TOL && Math.abs(calcG) <= TOL) return true;

  const v = faData.vatSummary || {};
  const sumKeys = (keys) => keys.reduce((s, k) => s + (parseFloat(v[k]) || 0), 0);
  const declN = sumKeys(['p13_1','p13_2','p13_3','p13_4','p13_5','p13_6_1','p13_6_2','p13_6_3','p13_7','p13_8','p13_9','p13_10','p13_11']);
  const declV = sumKeys(['p14_1','p14_2','p14_3','p14_4','p14_5']);
  const declG = parseFloat(v.p15) || 0;

  return Math.abs(calcN - declN) <= TOL
      && Math.abs(calcV - declV) <= TOL
      && Math.abs(calcG - declG) <= TOL;
}

// Walidacja spójności nagłówka: czy suma netto (ΣP_13_X) + VAT (ΣP_14_X)
// zgadza się z zadeklarowaną kwotą brutto P_15. Niezależna od korekt —
// łapie błędne/oderwane P_15 na dowolnej fakturze. Zwraca obiekt z liczbami
// albo null gdy spójne lub gdy P_15 z definicji ≠ ΣP_13+ΣP_14 (faktura
// rozliczeniowa / z rozliczanymi zaliczkami). Tolerancja 0.02 zł.
// Wspólna logika dla HTML (renderer.js) i PDF (main.js) — jedno źródło prawdy.
function vatHeaderConsistencyCalc(faData) {
  const v = faData.vatSummary || {};

  // Faktura rozliczeniowa (art. 106f ust. 3): P_15 = kwota POZOSTAŁA do zapłaty
  // (pomniejszona o zaliczki) → P_15 ≠ ΣP_13+ΣP_14 zgodnie z prawem. Milczymy.
  if (faData.rodzaj === 'ROZ' || faData.rodzaj === 'KOR_ROZ') return null;
  if (faData.zaliczkiCzesciowe && faData.zaliczkiCzesciowe.zaplaty && faData.zaliczkiCzesciowe.zaplaty.length > 0) return null;

  const present = (k) => v[k] !== undefined && v[k] !== null && String(v[k]).trim() !== "";
  const netKeys = ['p13_1','p13_2','p13_3','p13_4','p13_5','p13_6_1','p13_6_2','p13_6_3','p13_7','p13_8','p13_9','p13_10','p13_11'];
  const vatKeys = ['p14_1','p14_2','p14_3','p14_4','p14_5'];

  // Brak P_15 albo brak jakiegokolwiek pola netto/VAT → nie ma czego porównywać.
  if (!present('p15')) return null;
  if (!netKeys.some(present) && !vatKeys.some(present)) return null;

  const sum = (keys) => keys.reduce((s, k) => s + (parseFloat(v[k]) || 0), 0);
  const net = sum(netKeys);
  const vat = sum(vatKeys);  // bez P_14_XW — VAT przeliczony (PLN) nie wchodzi do P_15
  const expected = net + vat;
  const p15 = parseFloat(v.p15) || 0;
  const diff = expected - p15;

  if (Math.abs(diff) <= 0.02) return null;
  return { net, vat, expected, p15, diff };
}

function vatHeaderConsistencyCheckHTML(faData) {
  const mm = vatHeaderConsistencyCalc(faData);
  if (!mm) return "";

  return `
    <div class="correction-mismatch no-break">
      <strong>⚠ ${t('Niezgodność sum w nagłówku faktury')}</strong>
      <p>${t('Suma wartości netto i VAT z pól P_13 / P_14 nie zgadza się z zadeklarowaną kwotą brutto (P_15)')}:</p>
      <table>
        <tr><td>${t('Suma netto (P_13)')}</td><td class="right">${formatPrice(mm.net)}</td></tr>
        <tr><td>${t('Suma VAT (P_14)')}</td><td class="right">${formatPrice(mm.vat)}</td></tr>
        <tr><td>${t('Netto + VAT').replace(/ /g, '&nbsp;')}</td><td class="right"><strong>${formatPrice(mm.expected)}</strong></td></tr>
        <tr><td>${t('Brutto zadeklarowane (P_15)')}</td><td class="right"><strong>${formatPrice(mm.p15)}</strong></td></tr>
        <tr><td>${t('Rozbieżność')}</td><td class="right"><strong>${formatPrice(mm.diff)}</strong></td></tr>
      </table>
      <small>${t('KSeFeusz.pl prezentuje dane wyłącznie w formie wizualizacji oryginalnego pliku XML. W razie wątpliwości zweryfikuj dane źródłowe w pliku XML lub bezpośrednio w KSeF — wizualizator nie modyfikuje wartości z faktury.')}</small>
    </div>
  `;
}

// ============================================================================
// DOLNE SEKCJE (v1.9.3) — pary etykieta–wartość wspólne dla HTML i PDF
// ============================================================================
// Do v1.9.2 HTML pokazywał każdy fakt w osobnej szarej ramce z etykietą wersalikami (po trzy
// w rzędzie), a PDF — wyrównane pary. Od v1.9.3 oba tory rysują te same pary z jednej funkcji
// (…Pary): HTML przez kvHTML, PDF przez pdfKv — szara etykieta, czarna wartość (decyzja
// Jakuba D2). Wartość pary: tekst, lista linii albo { tekst, dopisek, mocno } — dopisek drobnym
// szarym krojem (np. dane rachunku pod numerem). Etykieta bez dwukropka (dodaje go rysowanie).
// Tekst z XML — bez zmiany wielkości liter (do v1.9.2 klasa .info-label zamieniała na
// wersaliki klucze DodatkowyOpis i nagłówki bloków załącznika) i ze znakami końca linii
// wystawcy (getText, pułapka 63): w HTML `white-space: pre-line` na wartościach.

function kvWartoscHTML(v) {
  if (Array.isArray(v)) return v.join('<br>');
  if (v && typeof v === 'object') {
    const tekst = v.mocno ? `<strong>${v.tekst}</strong>` : (v.tekst || '');
    const dopisek = [].concat(v.dopisek || []).filter(Boolean);
    return tekst + (dopisek.length ? `<div class="kv-dopisek">${dopisek.join('<br>')}</div>` : '');
  }
  return v;
}

// Spacje między komórkami siatki nie są rysowane (odstęp daje column-gap), ale trafiają do
// textContent i do skopiowanego tekstu — bez nich „Forma:Przelew".
function kvHTML(pary) {
  if (!pary || pary.length === 0) return '';
  return '<div class="kv">' + pary.map(([e, v, title]) =>
    `<div class="kv-e"${title ? ` title="${title}"` : ''}>${e}:</div> <div class="kv-w">${kvWartoscHTML(v)}</div>`).join(' ') + '</div>';
}

// Sekcja dolnej części: nagłówek jak w górnej (wersaliki, linia), bez ramek. `tytul` gotowy —
// FA(3) podaje tUpper('…'), RR napis polski (bez i18n).
function sekcjaHTML(tytul, tresc) {
  return tresc ? `<div class="sekcja"><h2>${tytul}</h2>${tresc}</div>` : '';
}

// Płatność FA(3) — bez linku do płatności (każdy tor robi go sam: HTML klikalny tylko
// http(s), PDF z polem link). Do v1.9.2 HTML i PDF miały osobne listy i różne brzmienia
// („Zapłacono: Tak, dnia …" / „Zapłacono: …", „Link do płatności" / „Link").
function platnoscPary(p, forPdf = false) {
  if (!p) return [];
  const pary = [];
  if (p.formaPlatnosci) pary.push([t('Forma'), t(paymentMap[p.formaPlatnosci]) || p.formaPlatnosci]);
  if (p.platnoscInna && p.opisPlatnosci) pary.push([t('Inna forma'), p.opisPlatnosci]);
  for (const termin of p.terminy) {
    const tekst = terminPlatnosciText(termin);
    if (tekst) pary.push([t('Termin'), tekst]);
  }
  const rachunek = (rach, etykieta) => {
    if (!rach.nrRB) return;
    const dopisek = [rach.swift ? `SWIFT: ${rach.swift}` : '', rach.typWlasny ? (t(bankAccountTypeMap[rach.typWlasny]) || t('rachunek własny')) : '',
      rach.nazwaBanku, rach.opis].filter(Boolean).join(' • ');
    pary.push([etykieta, { tekst: formatujRachunek(rach.nrRB), dopisek }]);
  };
  for (const rach of p.rachunki) rachunek(rach, t('Rachunek'));
  for (const rach of p.rachunkiFaktora) rachunek(rach, t('Rachunek faktora'));
  if (p.zaplacono) pary.push([t('Zapłacono'), p.dataZaplaty]);
  if (p.znacznikZaplatyCzesciowej || p.zaplatyCzesciowe.length > 0) {
    pary.push([t('Zapłaty częściowe'), { tekst: znacznikZaplatyText(p) || '', dopisek: p.zaplatyCzesciowe.map(z => zaplataCzesciowaText(z, forPdf)) }]);
  }
  if (p.skonto) pary.push([t('Skonto'), [p.skonto.warunki, p.skonto.wysokosc ? `(${p.skonto.wysokosc})` : ''].filter(Boolean).join(' ')]);
  if (p.ipksef) pary.push(['IPKSeF', p.ipksef]);
  return pary;
}

// Płatność RR — rachunek rolnika i nabywcy rozdzielone wprost (przelew idzie do ROLNIKA).
// Bez i18n, jak cały RR.
function platnoscRRPary(pl) {
  if (!pl) return [];
  const pary = [];
  if (pl.platnoscInna && pl.opisPlatnosci) pary.push(['Forma', pl.opisPlatnosci]);
  else if (pl.formaPlatnosciDisplay) pary.push(['Forma', pl.formaPlatnosciDisplay]);
  const rachunek = (r, etykieta) => pary.push([etykieta, {
    tekst: formatNRB(r.nrRB) + (r.nazwaBanku ? ` (${r.nazwaBanku})` : ''),
    dopisek: [r.swift ? `SWIFT: ${r.swift}` : '', r.opis].filter(Boolean).join(' • ')
  }]);
  for (const r of pl.rachunkiRolnika) rachunek(r, 'Rachunek rolnika');
  for (const r of pl.rachunkiNabywcy) rachunek(r, 'Rachunek nabywcy');
  if (pl.ipksef) pary.push(['IPKSeF', pl.ipksef]);
  return pary;
}

// Rozliczenie: pozycje obciążeń i odliczeń; sumy i „Do zapłaty" / „Do rozliczenia" tylko,
// gdy nie stoją już w bloku kwoty pod tabelą VAT (decyzja Jakuba D1, v1.9.3). W RR bloku
// kwoty nie ma, więc tam zostają.
function rozliczeniePary(r, zSumami = true, forPdf = false) {
  if (!r) return [];
  const pary = [];
  const pozycja = x => `${formatPrice(x.kwota, forPdf)}${x.powod ? ' — ' + x.powod : ''}`;
  for (const obc of r.obciazenia) if (obc.kwota) pary.push([t('Obciążenie'), pozycja(obc)]);
  if (zSumami && r.sumaObciazen) pary.push([t('Suma obciążeń'), formatPrice(r.sumaObciazen, forPdf)]);
  for (const odl of r.odliczenia) if (odl.kwota) pary.push([t('Odliczenie'), pozycja(odl)]);
  if (zSumami && r.sumaOdliczen) pary.push([t('Suma odliczeń'), formatPrice(r.sumaOdliczen, forPdf)]);
  if (zSumami && r.doZaplaty) pary.push([t('Do zapłaty'), { tekst: formatPrice(r.doZaplaty, forPdf), mocno: true }]);
  if (zSumami && r.doRozliczenia) pary.push([t('Do rozliczenia'), { tekst: formatPrice(r.doRozliczenia, forPdf), mocno: true }]);
  return pary;
}

// Czy sumy Rozliczenia stoją w bloku kwoty FA(3) (kwotaNaleznosci) — wtedy nie powtarzamy.
function sumyRozliczeniaWKwocie(faData, r) {
  return !!(r && (r.doZaplaty || r.doRozliczenia) && hasVatSummaryData(faData));
}

function zaliczkiCzesciowePary(z, forPdf = false) {
  if (!z || !z.zaplaty) return [];
  return z.zaplaty.map(p => [t('Zaliczka'), [
    p.dataOtrzymania ? `${t('Data otrzymania')}: ${p.dataOtrzymania}` : '',
    p.kwota ? `${t('Kwota')}: ${formatPrice(p.kwota, forPdf)}` : '',
    p.kursWaluty ? `${t('Kurs waluty')}: ${formatLiczbaXml(p.kursWaluty)}` : ''
  ].filter(Boolean).join(' · ')]);
}

function dodatkoweInformacjePary(d, forPdf = false) {
  const p = [];
  if (d.wz && d.wz.length > 0) p.push(['WZ', d.wz.join(', ')]);
  if (d.fp) p.push([t('Faktura do paragonu'), t('Tak'), t('Faktura, o której mowa w art. 109 ust. 3d ustawy')]);
  if (d.tp) p.push([t('Powiązania'), t('Tak')]);
  if (d.zwrotAkcyzy) p.push([t('Zwrot akcyzy'), t('Tak')]);
  if (d.kursWalutyZ) p.push([t('Kurs waluty'), formatLiczbaXml(d.kursWalutyZ)]);
  if (d.p15zk) p.push([t('Kwota przed korektą'), formatPrice(d.p15zk, forPdf)]);
  if (d.kursWalutyZK) p.push([t('Kurs waluty przed korektą'), formatLiczbaXml(d.kursWalutyZK)]);
  if (d.okresFaKorygowanej) p.push([t('Okres korekty'), d.okresFaKorygowanej]);
  return p;
}

function warunkiTransakcjiPary(w) {
  if (!w) return [];
  const p = [];
  const lista = l => (l || []).map(x => (x.nr && x.data) ? `${x.nr} ${t('z dnia')} ${x.data}` : (x.nr || x.data)).filter(Boolean);
  if (lista(w.umowy).length) p.push([t('Umowy'), lista(w.umowy).join('; ')]);
  if (lista(w.zamowienia).length) p.push([t('Zamówienia'), lista(w.zamowienia).join('; ')]);
  if (w.partie && w.partie.length) p.push([t('Partie towaru'), w.partie.join(', ')]);
  if (w.warunkiDostawy) p.push([t('Incoterms'), w.warunkiDostawy]);
  if (w.kursUmowny && w.walutaUmowna) p.push([t('Kurs umowny'), `1 ${w.walutaUmowna} = ${formatLiczbaXml(w.kursUmowny)} PLN`]);
  // Podmiot pośredniczący (transakcja łańcuchowa) — tylko „tak" (v1.9.1)
  if (w.podmiotPosredniczacy) p.push([t('Transakcja łańcuchowa'), t('Tak (podmiot pośredniczący)')]);
  return p;
}

// Transport (v1.9.3, punkt 3.2): każde pole w osobnej linii — do v1.9.2 pola zlewały się
// w HTML w jeden akapit, a PDF miał niespójne wcięcia; obie listy były osobnymi kopiami.
// Zwraca { tytul, pary }; `forPdf` — NIP przewoźnika w HTML z ostrzeżeniem o sumie kontrolnej.
function transportBlok(tr, nr, ile, forPdf = false) {
  const rodzaj = tr.rodzaj ? (t(transportTypeMap[tr.rodzaj]) || tr.rodzaj)
    : (tr.transportInny && tr.opisInnegoTransportu) ? `${tr.opisInnegoTransportu} ${t('(inny)')}` : '';
  const tytul = `${t('Transport')}${ile > 1 ? ' ' + nr : ''}${rodzaj ? ' — ' + rodzaj : ''}`;
  const p = [];
  const prz = tr.przewoznik;
  if (prz) {
    if (prz.nazwa) p.push([t('Przewoźnik'), prz.nazwa]);
    if (prz.nip) p.push(['NIP', forPdf ? prz.nip : nipHtml(prz.nip)]);
    if (prz.kodUE && prz.nrVatUE) p.push([t('VAT UE'), `${prz.kodUE} ${prz.nrVatUE}`]);
    if (prz.kodKrajuId && prz.nrID) p.push([t('ID zagraniczny'), `${prz.kodKrajuId} ${prz.nrID}`]);
    if (prz.brakID) p.push(['NIP', t('bez identyfikatora podatkowego')]);
    if (prz.adres) p.push([t('Adres'), adresZGln(prz.adres).trim()]);
  }
  if (tr.nrZlecenia) p.push([t('Zlecenie transportu'), tr.nrZlecenia]);
  const opakowanie = tr.jednostkaOpakowania ? ` (${tr.jednostkaOpakowania})` : '';
  if (tr.ladunek) p.push([t('Ładunek'), (t(cargoMap[tr.ladunek]) || tr.ladunek) + opakowanie]);
  else if (tr.ladunekInny && tr.opisInnegoLadunku) p.push([t('Ładunek'), `${tr.opisInnegoLadunku} ${t('(inny)')}${opakowanie}`]);
  if (tr.dataRozp || tr.dataZak) {
    p.push([t('Termin transportu'), [tr.dataRozp ? `${t('od:')} ${formatDataCzas(tr.dataRozp)}` : '', tr.dataZak ? `${t('do:')} ${formatDataCzas(tr.dataZak)}` : ''].filter(Boolean).join(' ')]);
  }
  if (tr.wysylkaZ) p.push([t('Wysyłka z'), adresZGln(tr.wysylkaZ).trim()]);
  if (tr.wysylkaDo) p.push([t('Wysyłka do'), adresZGln(tr.wysylkaDo).trim()]);
  if (tr.wysylkaPrzez && tr.wysylkaPrzez.length > 0) p.push([t('Wysyłka przez'), tr.wysylkaPrzez.map((x, i) => `${i + 1}. ${adresZGln(x).trim()}`)]);
  return { tytul, pary: p };
}

function pojazdPary(pojazd) {
  const p = [];
  if (pojazd.dataDopuszczenia) p.push([t('Data dopuszczenia'), pojazd.dataDopuszczenia]);
  if (pojazd.nrWiersza) p.push([t('Nr wiersza'), pojazd.nrWiersza]);
  const dane = [pojazd.marka, pojazd.model, pojazd.kolor ? `(${pojazd.kolor})` : '', pojazd.nrRej ? `[${pojazd.nrRej}]` : '',
    pojazd.rokProd ? `${t('rocznik')} ${pojazd.rokProd}` : ''].filter(Boolean);
  if (dane.length) p.push([t('Dane'), dane.join(' ')]);
  if (pojazd.przebieg) p.push([t('Przebieg'), `${pojazd.przebieg} km`]);
  const numery = [pojazd.vin ? `VIN: ${pojazd.vin}` : '', pojazd.nadwozie ? `${t('nadwozie')}: ${pojazd.nadwozie}` : '',
    pojazd.podwozie ? `${t('podwozie')}: ${pojazd.podwozie}` : '', pojazd.rama ? `${t('rama')}: ${pojazd.rama}` : ''].filter(Boolean);
  if (numery.length) p.push([t('Numery'), numery.join(' ')]);
  if (pojazd.typ) p.push([t('Typ'), pojazd.typ]);
  if (pojazd.godzinyLodz) p.push([t('Godziny robocze (jednostka pływająca)'), pojazd.godzinyLodz]);
  if (pojazd.kadlub) p.push([t('Nr kadłuba'), pojazd.kadlub]);
  if (pojazd.godzinySamolot) p.push([t('Godziny robocze (statek powietrzny)'), pojazd.godzinySamolot]);
  if (pojazd.fabryczny) p.push([t('Nr fabryczny'), pojazd.fabryczny]);
  return p;
}

function rejestryPary(rej) {
  const p = [];
  if (rej.pelnaNazwa) p.push([t('Pełna nazwa'), rej.pelnaNazwa]);
  if (rej.krs) p.push(['KRS', rej.krs]);
  if (rej.regon) p.push(['REGON', rej.regon]);
  if (rej.bdo) p.push(['BDO', rej.bdo]);
  return p;
}

// RR: dowody zapłaty (art. 116 ust. 6 ustawy) — bez i18n
function dokumentyZaplatyPary(rrData) {
  return (rrData.dokumentyZaplaty || []).map(d => ['Dokument zapłaty', d.nr + (d.data ? ` z dnia ${d.data}` : '')]);
}

function renderRozliczenieHTML(r, zSumami = true) {
  return sekcjaHTML(tUpper('Rozliczenie'), kvHTML(rozliczeniePary(r, zSumami)));
}


function renderZaliczkaCzesciowaHTML(zaliczkiData) {
  return sekcjaHTML(tUpper('Zaliczki częściowe'), kvHTML(zaliczkiCzesciowePary(zaliczkiData)));
}

function renderWarunkiTransakcjiHTML(w) {
  if (!w) return '';
  let tresc = kvHTML(warunkiTransakcjiPary(w));
  const transporty = w.transporty || [];
  transporty.forEach((tr, i) => {
    const b = transportBlok(tr, i + 1, transporty.length);
    tresc += `<h3>${b.tytul}</h3>${kvHTML(b.pary)}`;
  });
  return sekcjaHTML(tUpper('Warunki transakcji'), tresc);
}

// Adnotacje na „tak" — jedna lista dla HTML i PDF; wartości „nie" nie ma od v1.9.1 (zasada
// „brak nie jest informacją"). Brzmienie ustawowe (od v1.9.2) — wyrazy, które faktura ma
// zawierać według dokumentacji XSD (P_16, P_17, P_18, P_18A, PMarzy); P_23 i rodzaj podstawy
// zwolnienia za generatorem rządowym (tam „ustawy o pt" — literówka).
function adnotacjeFaktury(a) {
  if (!a) return [];
  const o = [];
  if (a.p16 === "1") o.push(t('Metoda kasowa'));
  if (a.p17 === "1") o.push(t('Samofakturowanie'));
  if (a.p18 === "1") o.push(t('Odwrotne obciążenie'));
  if (a.p18a === "1") o.push(t('Mechanizm podzielonej płatności'));
  if (a.zwolnienie && a.zwolnienie.p19) {
    const z = a.zwolnienie;
    // Rodzaj podstawy mówi, czym jest tekst: P_19A przepis ustawy, P_19B dyrektywy, P_19C inna
    const podstawa = z.p19a ? `${t('przepis ustawy albo aktu wydanego na podstawie ustawy')}: ${z.p19a}`
      : z.p19b ? `${t('przepis dyrektywy 2006/112/WE')}: ${z.p19b}`
      : z.p19c ? `${t('inna podstawa prawna')}: ${z.p19c}`
      : t('brak podstawy');
    o.push(`${t('Zwolnienie od podatku')} — ${podstawa}`);
  }
  if (a.p23 === "1") o.push(t('VAT: Faktura WE uproszczona na mocy art. 135-138 ustawy o ptu/artykułu 141 dyrektywy 2006/112/WE. Podatek z tytułu dokonanej dostawy zostanie rozliczony przez ostatniego w kolejności podatnika podatku od wartości dodanej'));
  const m = a.proceduraMarzy;
  if (m && m.wystepuje) {
    if (m.biuraPodrozy) o.push(t('Procedura marży dla biur podróży'));
    if (m.towaryUzywane) o.push(t('Procedura marży – towary używane'));
    if (m.dzielaSztuki) o.push(t('Procedura marży – dzieła sztuki'));
    if (m.antyki) o.push(t('Procedura marży – przedmioty kolekcjonerskie i antyki'));
    if (!m.biuraPodrozy && !m.towaryUzywane && !m.dzielaSztuki && !m.antyki) o.push(t('Procedura marży'));
  }
  return o;
}

// Sekcja „Adnotacje" pod kwotami — po rozliczeniu i zaliczkach, przed dodatkowymi informacjami
// (generator rządowy: pod tabelą VAT). Każda adnotacja w osobnej linii, zwykłym pismem na
// niebiesko, bez ramek i tła. W 1.9.2 i 1.9.3 stały pod nagłówkiem, każda w niebieskiej ramce —
// zgłoszenie Jakuba po testach 1.9.3: „mogą być na niebiesko, ale normalnie jak reszta faktury".
// Do v1.9.1 sekcja na dole w ramkach („Metoda kasowa: Tak"). Pusta lista = sekcji nie ma.
function adnotacjeHTML(a) {
  const o = adnotacjeFaktury(a);   // a po escDeep — tekst zwolnienia z XML jest bezpieczny
  // spacja między liniami — jak w kvHTML: bez niej textContent i skopiowany tekst sklejają linie
  return sekcjaHTML(tUpper('Adnotacje'), o.length ? `<div class="adnotacje">${o.map(x => `<div>${x}</div>`).join(' ')}</div>` : '');
}

function renderNoweSrodkiHTML(a) {
  if (!a?.noweSrodkiTransportu) return '';
  const nst = a.noweSrodkiTransportu;
  // P_22N („brak wewnątrzwspólnotowej dostawy nowych środków transportu") — nie pokazujemy
  if (nst.p22n) return '';
  let tresc = nst.p42_5 ? kvHTML([[t('Art. 42 ust. 5'), t('Tak')]]) : '';
  nst.pojazdy.forEach((pojazd, i) => {
    tresc += `<h3>${t('Nowy środek transportu')}${nst.pojazdy.length > 1 ? ' ' + (i + 1) : ''}</h3>${kvHTML(pojazdPary(pojazd))}`;
  });
  return sekcjaHTML(tUpper('Nowe środki transportu'), tresc);
}

// Pary wspólne z PDF (dodatkoweInformacjePary), bez ramek (v1.9.3). Waluta stoi od v1.9.2 tylko
// w nagłówku, status sprzedawcy tylko w jego bloku. Bez żadnej pozycji sekcji nie ma.
function renderDodatkoweInformacjeHTML(faData) {
  let html = kvHTML(dodatkoweInformacjePary(faData));

  // Dodatkowe opisy (klucz-wartość)
  if (faData.dodatkoweOpisy && faData.dodatkoweOpisy.length > 0) {

    // Grupuj opisy według numeru wiersza
    const opisyWedlugWiersza = new Map(); // nrWiersza -> array of {klucz, wartosc}
    const wszystkieKlucze = new Set();

    faData.dodatkoweOpisy.forEach(o => {
      if (o.nrWiersza) {
        if (!opisyWedlugWiersza.has(o.nrWiersza)) {
          opisyWedlugWiersza.set(o.nrWiersza, []);
        }
        opisyWedlugWiersza.get(o.nrWiersza).push({ klucz: o.klucz, wartosc: o.wartosc });
        wszystkieKlucze.add(o.klucz);
      }
    });

    // Opisy bez wiersza — klucz i wartość z XML w oryginalnej pisowni (do v1.9.2 klucz
    // wersalikami przez .info-label)
    const opisyBezWiersza = faData.dodatkoweOpisy.filter(o => !o.nrWiersza);
    if (opisyBezWiersza.length > 0) {
      html += `<h3>${t('Informacje ogólne')}</h3>` + kvHTML(opisyBezWiersza.map(o => [o.klucz, o.wartosc]));
    }

    // Jeśli są opisy związane z wierszami - wyświetl ZBIORCZĄ TABELĘ
    if (opisyWedlugWiersza.size > 0) {
      const rdGroupEl = document.getElementById('rowDetailsToggleGroup');
      if (rdGroupEl) { rdGroupEl.style.display = 'inline-flex'; }
      const sortedWiersze = Array.from(opisyWedlugWiersza.keys()).sort((a, b) => parseInt(a) - parseInt(b));
      const sortedKlucze = Array.from(wszystkieKlucze).sort();
      html += '<div class="row-details-section">';
      html += `<h3>${t('Dodatkowe informacje dla wierszy')}</h3>`;

      // === ROZWIĄZANIE: GRUPOWANIE KOLUMN W WIERSZE ===
      const MAX_COLUMNS_PER_ROW = 5; // najwyżej tyle kluczy w jednym wierszu tabeli

      // Oblicz ile wierszy potrzeba dla każdej pozycji
      const chunks = [];
      for (let i = 0; i < sortedKlucze.length; i += MAX_COLUMNS_PER_ROW) {
        chunks.push(sortedKlucze.slice(i, i + MAX_COLUMNS_PER_ROW));
      }

      html += `<table class="opisy-wierszy">`;

      // Dla każdej grupy kolumn tworzymy osobny fragment tabeli
      for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex++) {
        const chunkKlucze = chunks[chunkIndex];

        // Nagłówek dla tej grupy
        html += '<thead><tr>';
        html += `<th>${t('Nr wiersza')}</th>`;
        for (let klucz of chunkKlucze) {
          html += `<th>${klucz}</th>`;
        }
        html += '</tr></thead>';

        // Dane dla tej grupy
        html += '<tbody>';
        for (let nr of sortedWiersze) {
          // Grupuj wartości dla tego samego klucza
          const opisyMap = new Map();
          for (let o of opisyWedlugWiersza.get(nr)) {
            if (!opisyMap.has(o.klucz)) {
              opisyMap.set(o.klucz, []);
            }
            opisyMap.get(o.klucz).push(o.wartosc);
          }

          html += '<tr>';
          html += `<td class="nr">${nr}</td>`;

          for (let klucz of chunkKlucze) {
            const wartosci = opisyMap.get(klucz);
            // Wartość to wolny tekst wystawcy — pokazujemy go bez zmian, jak PDF.
            // Do v1.9.0 każdą liczbę formatowaliśmy jak kwotę: „2024" → „2 024,00",
            // „00123" → „123,00" (rok, kod, numer, liczba sztuk).
            const wyswietlanaWartosc = wartosci ? wartosci.join(', ') : '—';

            html += `<td>${wyswietlanaWartosc}</td>`;
          }

          html += '</tr>';
        }
        html += '</tbody>';

        // Dodaj odstęp między grupami
        if (chunkIndex < chunks.length - 1) {
          html += '<tr class="odstep"><td colspan="' + (chunkKlucze.length + 1) + '"></td></tr>';
        }
      }

      html += '</table>';

      // Informacja o podziale
      if (chunks.length > 1) {
        html += '<p class="nota-podzialu">';
        html += `↕️ ${t('Tabela została podzielona na {n} części ze względu na dużą liczbę etykiet ({k}).', { n: chunks.length, k: sortedKlucze.length })}`;
        html += '</p>';
      }

      html += '</div>'; // koniec row-details-section
      html += `<div class="row-details-placeholder">${t('Dodatkowe informacje dla wierszy zostały ukryte.')}</div>`;
    }
  }

  return sekcjaHTML(tUpper('Dodatkowe informacje'), html);
}

// Załącznik: nagłówek bloku z XML w oryginalnej pisowni (do v1.9.2 wersalikami przez
// .info-label), metadane parami, akapity ze znakami końca linii, tabele z liczbami
// dec/int z przecinkiem i do prawej (komorkaZalacznika — wspólne z PDF).
// Suma szerokości najdłuższych słów w kolumnach, jako wielokrotność rozmiaru pisma — tyle miejsca
// tabela zajmie co najmniej. wiersze: tablice tekstów. Wspólne z PDF (pdfPismoTabeli,
// pdfTabelaZalacznika).
function szerokoscSlow(wiersze) {
  // szerokość znaku w Roboto: wielkie litery, odstępy i przecinki, reszta
  const szer = x => Array.from(x).reduce((a, z) => a + (/[A-ZĄĆĘŁŃÓŚŹŻ%@]/.test(z) ? 0.68 : /[\u00a0.,:;|]/.test(z) ? 0.26 : 0.57), 0);
  // twarda spacja (separator tysięcy) i łącznik przed cyfrą (data) nie dzielą słowa; długie ciągi idą po KAWALEK_CIAGU
  const slowo = kom => typeof kom !== 'string' ? 0
    : Math.max(...kom.split(/[ \n]|-(?!\d)/).map(x => szer(x.length > DLUGI_CIAG ? x.slice(0, KAWALEK_CIAGU) : x)));
  return wiersze[0].reduce((s, _k, i) => s + wiersze.reduce((m, w) => Math.max(m, slowo(w[i])), 0), 0);
}

function renderZalacznikHTML(zalacznikData) {
  if (!zalacznikData || !zalacznikData.bloki || zalacznikData.bloki.length === 0) return "";

  let html = '';
  for (let blok of zalacznikData.bloki) {
    if (blok.naglowek) html += `<h3>${blok.naglowek}</h3>`;
    html += kvHTML(blok.metaDane.map(m => [m.klucz, m.wartosc]));
    for (let akapit of blok.akapity) html += `<p class="tekst-xml zalacznik-akapit">${akapit}</p>`;

    for (let tabela of blok.tabele) {
      if (tabela.opis) html += `<p class="tekst-xml"><strong>${tabela.opis}</strong></p>`;
      // Metadane tabeli (TMetaDane) — np. „Nr gazomierza", „Typ odczytu" w rozliczeniu
      // paliwa gazowego (przykład z broszury MF). Do v1.8.7 nie były wyświetlane.
      html += kvHTML(tabela.metaDane.map(m => [m.klucz, m.wartosc]));

      if (tabela.kolumny.length > 0 && tabela.wiersze.length > 0) {
        // Tabela szersza od faktury (do 20 kolumn) dostaje ciaśniejszy układ (v1.9.9)
        const teksty = [tabela.kolumny.map(kol => kol.nazwa || '')].concat(tabela.wiersze.map(w => tabela.kolumny.map((_k, i) => w[i])));
        const szeroka = szerokoscSlow(teksty) * 10 + tabela.kolumny.length * 9 > 700;
        html += `<table class="zalacznik-tabela${szeroka ? ' szeroka' : ''}"><thead><tr>`;
        for (let kol of tabela.kolumny) html += `<th>${kol.nazwa || ''}</th>`;
        html += '</tr></thead><tbody>';
        for (let wiersz of tabela.wiersze) {
          html += '<tr>';
          for (let i = 0; i < tabela.kolumny.length; i++) {
            const k = komorkaZalacznika(wiersz[i], (tabela.kolumny[i] || {}).typ);
            html += `<td class="${k.prawo ? 'right' : ''}">${k.tekst}</td>`;
          }
          html += '</tr>';
        }
        html += '</tbody>';
        if (tabela.suma && tabela.suma.length > 0) {
          html += '<tfoot><tr>';
          for (let i = 0; i < tabela.kolumny.length; i++) {
            const k = komorkaZalacznika(tabela.suma[i], (tabela.kolumny[i] || {}).typ);
            html += `<td class="${k.prawo ? 'right' : ''}"><strong>${k.tekst}</strong></td>`;
          }
          html += '</tr></tfoot>';
        }
        html += '</table>';
      }
    }
  }
  return sekcjaHTML(tUpper('Załączniki'), html);
}

// Dodatki pod opisem wiersza zamówienia — wspólne dla HTML i PDF. Do v1.8.7 PDF miał
// własną, krótszą listę (bez PKOB, akcyzy, stawki OSS i „Zał.15").
function zamowienieDodatki(w, forPdf = false) {
  const d = [];
  if (w.gtin) d.push(`GTIN: ${w.gtin}`);
  if (w.pkwiu) d.push(`PKWiU: ${w.pkwiu}`);
  if (w.cn) d.push(`CN: ${w.cn}`);
  if (w.pkob) d.push(`PKOB: ${w.pkob}`);
  if (niezerowa(w.kwotaAkcyzy)) d.push(`${t('Akcyza')}: ${formatPrice(w.kwotaAkcyzy, forPdf)}`);
  // Stawka OSS stoi w kolumnie VAT%, gdy P_12 jest puste (core.js). Gdy wystawca podał obie,
  // kolumna pokazuje P_12, a OSS — tutaj, żeby nie zniknęło (v1.9.3).
  if (w.stawkaOSS && w.stawkaVat) d.push(`OSS: ${formatProcent(w.stawkaOSS)}%`);
  if (w.gtu) d.push(w.gtuDisplay);
  if (w.procedura) d.push(w.proceduraDisplay);
  if (w.zal15) d.push(t('Zał.15'));
  return d;
}

// Kolumna „VAT" w tabeli zamówienia pokazuje wyłącznie P_11VatZ z XML — gdy wystawca
// go nie podał, parser wylicza kwotę ze stawki (kwotaVat), ale tej liczby nie
// pokazujemy jako danej z faktury. Kolumna jest, gdy choć jeden wiersz ma to pole.
function zamowienieMaKwotyVat(zamowienieData) {
  return !!(zamowienieData && zamowienieData.wiersze.some(w => w.kwotaVatXml));
}

// Kolumna „Indeks" w tabeli zamówienia — tylko gdy któryś wiersz go ma (v1.9.2, jak w pozycjach).
function zamowienieMaIndeks(zamowienieData) {
  return !!(zamowienieData && zamowienieData.wiersze.some(w => w.indeks));
}

function renderZamowienieHTML(zamowienieData) {
  if (!zamowienieData || !zamowienieData.wiersze || zamowienieData.wiersze.length === 0) return "";

  let html = zamowienieData.wartoscZamowienia ? kvHTML([[t('Wartość zamówienia'), formatPrice(zamowienieData.wartoscZamowienia)]]) : '';

  if (zamowienieData.wiersze.length > 0) {
    const kolumnaVat = zamowienieMaKwotyVat(zamowienieData);
    const kolumnaIndeks = zamowienieMaIndeks(zamowienieData);

    html += '<table style="width:100%; margin-top:5px;"><tr>';
    html += `<th>${t('Lp.')}</th><th>${t('Opis')}</th>${kolumnaIndeks ? `<th>${t('Indeks')}</th>` : ''}<th>${t('Ilość')}</th><th>${t('JM')}</th><th>${t('Cena')}</th><th>${t('Netto')}</th><th>${t('VAT%')}</th>`;
    if (kolumnaVat) html += `<th>${t('VAT')}</th>`;
    html += `<th>${t('Numer umowy/UUID')}</th>`;  // UU_IDZ — bywa nośnikiem numeru zamówienia/umowy
    html += '</tr>';

    for (let w of zamowienieData.wiersze) {
      let opisPelny = w.opis || '';
      const dodatki = zamowienieDodatki(w);

      if (dodatki.length > 0) {
        opisPelny += '<br><small>' + dodatki.join(' | ') + '</small>';
      }

      if (w.stanPrzed) {
        opisPelny += ` <small>${t('(przed korektą)')}</small>`;
      }

      html += '<tr>';
      html += `<td class="center">${w.nrWiersza || ''}</td>`;
      html += `<td class="tekst-xml">${opisPelny}</td>`;
      if (kolumnaIndeks) html += `<td>${w.indeks || '—'}</td>`;
      html += `<td class="right">${fmtQty(w.ilosc)}</td>`;
      html += `<td class="center">${w.jednostka || ''}</td>`;
      html += `<td class="right">${formatCena(w.cenaNetto)}</td>`;
      html += `<td class="right">${formatPrice(w.kwotaNetto)}</td>`;
      html += `<td class="center">${w.stawkaVatDisplay || ''}</td>`;
      if (kolumnaVat) html += `<td class="right">${w.kwotaVatXml ? formatPrice(w.kwotaVatXml) : '—'}</td>`;
      html += `<td class="center"><small>${w.uuid}</small></td>`;
      html += '</tr>';
    }

    html += '</table>';
  }

  return sekcjaHTML(tUpper('Zamówienie/Umowa'), html);
}

// Stopka: teksty wystawcy akapitami, ze znakami końca linii z XML (jak generator rządowy
// i jak PDF — v1.9.3; do v1.9.2 HTML je zwijał), potem dane rejestrowe parami.
function renderFooterHTML(stopkaData) {
  if (!stopkaData) return "";
  let tresc = (stopkaData.informacje || []).filter(i => i.stopkaFaktury)
    .map(i => `<p class="tekst-xml">${i.stopkaFaktury}</p>`).join('');
  for (const rej of (stopkaData.rejestry || [])) tresc += kvHTML(rejestryPary(rej));
  return sekcjaHTML(tUpper('Stopka faktury'), tresc);
}

// Numer KSeF do nagłówka i do podpisu pod kodem QR — ten sam stan w obu miejscach
// i w obu torach. Numer znamy tylko z nazwy pliku: w XML go nie ma, bo KSeF nadaje go
// po przyjęciu faktury (generator rządowy też dostaje go z zewnątrz, od aplikacji).
// MF: „Pod kodem QR należy zamieścić numer KSeF e-Faktury". Bez numeru w nazwie pliku
// piszemy wprost, dlaczego go nie ma (decyzja Jakuba, 2026-10-13); generator rządowy
// zostawia wtedy puste miejsce.
// Od v1.9.2 pierwszeństwo ma numer wpisany ręcznie w belce wizualizatora (numerKSeFWpisany —
// już sprawdzony: format i suma kontrolna). PDF z „Eksportu PDF" i „Wielu faktur" go nie
// widzi: pdfZPliku czyści go na czas swojego pliku.
function numerKSeFZPliku(fileName) {
  if (numerKSeFWpisany) return { numer: numerKSeFWpisany, poprawny: true, tekst: numerKSeFWpisany };
  const numer = extractKSeFNumberFromFilename(fileName);
  if (!numer) return { numer: null, poprawny: false, tekst: t('brak numeru KSeF w nazwie pliku') };
  const poprawny = isValidKSeFNumber(numer);
  return { numer, poprawny, tekst: poprawny ? numer : `${numer} (${t('błędna suma kontrolna')})` };
}

// Podpis pod kodem QR — numer w dwóch liniach, podzielony po dacie („5265877635-20260115-"
// / „010040741B3E-46"), jak w ulotce MF. W jednej linii był szerszy od kodu: w PDF kod
// uciekał w lewo. Linie rozdziela '\n' (HTML: white-space: pre-line, PDF: tekst wprost).
function podpisKoduQR(fileName) {
  const n = numerKSeFZPliku(fileName);
  if (!n.numer) return n.tekst;
  const dwieLinie = n.numer.slice(0, 20) + '\n' + n.numer.slice(20);
  return n.poprawny ? dwieLinie : `${dwieLinie}\n(${t('błędna suma kontrolna')})`;
}

// Sekcja „Weryfikacja faktury w KSeF" — układ PDF (v1.9.3): nagłówek jak inne sekcje, kod po
// lewej, tekst i link po prawej. Do v1.9.2 wyśrodkowana ramka z własnym tytułem.
// `ostrzezenie` (HTML) zamiast kodu, gdy plik ma elementy spoza schematu.
function sekcjaWeryfikacjiHTML(qrContainerId, ostrzezenie) {
  return `<div class="sekcja weryfikacja"><h2>${tUpper('Weryfikacja faktury w KSeF')}</h2>`
    + (ostrzezenie || `<div id="${qrContainerId}" class="qr-container"></div>`) + '</div>';
}

// Kod QR weryfikacji (KOD I) z numerem KSeF pod spodem (`podpis` — tekst z podpisKoduQR).
// Do v1.9.0 zamiast numeru stał hash dokumentu — jest w linku, czytelnikowi nic nie mówi.
function addQRCode(containerId, nip, dataWystawienia, hash, podpis) {
  const container = document.getElementById(containerId);
  if (!container) return;
  container.innerHTML = '';
  const url = generateVerificationUrl(nip, dataWystawienia, hash);
  const canvas = document.createElement('canvas');
  canvas.className = 'qr-code';
  QRCode.toCanvas(canvas, url, { width: 140, margin: 2 }, function(error) {
    if (error) {
      console.error('Błąd generowania QR:', error);
      container.innerHTML = '<span style="color:red;">Błąd generowania kodu QR</span>';
      return;
    }
    container.innerHTML = '';
    const kod = document.createElement('div');
    kod.className = 'qr-kod';
    kod.appendChild(canvas);
    const numer = document.createElement('div');
    numer.className = 'qr-numer';
    numer.textContent = podpis || '';   // numer pochodzi z nazwy pliku — tylko jako tekst
    kod.appendChild(numer);
    container.appendChild(kod);
    const infoDiv = document.createElement('div');
    infoDiv.className = 'qr-info';
    // nip i data przychodzą tu surowe (ten sam adres trafia do kodu QR), więc
    // adres escapujemy dopiero przy wstawianiu do HTML. Treść jak w PDF (v1.9.3) — tytuł
    // stoi w nagłówku sekcji (sekcjaWeryfikacjiHTML).
    infoDiv.innerHTML = `
      <div>${t('Zeskanuj kod QR lub kliknij link, aby zweryfikować fakturę w systemie KSeF Ministerstwa Finansów.')}</div>
      <div class="qr-link-etykieta">${t('Link weryfikacyjny')}:</div>
      <div class="qr-link">
        <a href="${escHtml(url)}" target="_blank" rel="noopener noreferrer">${escHtml(url)}</a>
      </div>
    `;
    container.appendChild(infoDiv);
  });
}

// ============================================================================
// PAYMENT CONTAINER (dane do przelewu)
// ============================================================================

// Boks „Dane do przelewu" dostaje dane SUROWE (te same wartości idą do schowka
// i do kodu QR), więc każde wstawienie do HTML przechodzi tu przez escAttr.
function escAttr(s) {
  return escHtml(s);
}

// Numer rachunku do przelewu: bez odstępów, łączników i prefiksu PL. Ta sama wartość idzie do
// schowka, białej listy i kodu QR (do v1.9.8 kod QR dostawał „PL" i łączniki z XML).
function czystyNRB(nrb) {
  return nrb.replace(/[\s-]/g, '').replace(/^PL/i, '');
}

// Kod QR ZBP przyjmuje tylko polski numer: 26 cyfr. Dla innego rachunku kodu nie ma.
function jestNRB(nrb) {
  return /^\d{26}$/.test(czystyNRB(nrb));
}

function formatNRB(nrb) {
  const d = nrb.replace(/\s/g, '');
  if (d.length === 26) return d.replace(/(\d{2})(\d{4})(\d{4})(\d{4})(\d{4})(\d{4})(\d{4})/, '$1 $2 $3 $4 $5 $6 $7');
  return nrb;
}

// Kwota do przelewu dla boksu „Dane do przelewu". naleznosc to P_15 (w FA_RR: P_12_1).
//  1. DoZaplaty z Rozliczenia, gdy wystawca je podał — uwzględnia obciążenia
//     i odliczenia (np. rozliczoną zaliczkę). To jego własna liczba, ma pierwszeństwo.
//  2. Faktura oznaczona jako zapłacona w części (ZnacznikZaplatyCzesciowej = 1):
//     należność pomniejszona o zadeklarowane zapłaty częściowe. Odejmujemy tylko
//     wtedy, gdy 0 < suma zapłat < należność. W każdym innym układzie zostaje pełna
//     należność, a boks mówi wprost, ile wystawca wykazał jako zapłacone — nie zgadujemy.
//     W obu wariantach rozbicie jest widoczne w boksie (nota).
//  3. Należność ogółem.
// Do v1.8.7 boks pokazywał zawsze pełną należność, także przy fakturze częściowo
// opłaconej — z kodem QR na całą kwotę.
function kwotaDoPrzelewu(naleznosc, platnosc, rozliczenie) {
  if (rozliczenie && rozliczenie.doZaplaty) return { kwota: rozliczenie.doZaplaty, nota: null };

  if (platnosc && platnosc.znacznikZaplatyCzesciowej === "1") {
    const nal = parseFloat(naleznosc) || 0;
    const zapl = (platnosc.zaplatyCzesciowe || []).reduce((s, z) => s + (parseFloat(z.kwota) || 0), 0);
    if (zapl > 0 && zapl < nal) {
      return { kwota: (nal - zapl).toFixed(2), nota: { naleznosc: nal, zaplacono: zapl, odjeto: true } };
    }
    return { kwota: naleznosc, nota: { naleznosc: nal, zaplacono: zapl, odjeto: false } };
  }
  return { kwota: naleznosc, nota: null };
}

// Tytuł przelewu (v1.9.7): numer KSeF, gdy go znamy — z nazwy pliku albo wpisany w belce,
// zawsze z poprawną sumą kontrolną. Od 1 stycznia 2027 r. czynny podatnik VAT podaje go przy
// zapłacie za fakturę innego czynnego podatnika (art. 108g ustawy o VAT). Bez numeru zostaje
// numer faktury, a boks mówi, gdzie wpisać numer KSeF. Ta sama wartość idzie do schowka
// i do kodu QR. FA_RR tej funkcji nie używa: obowiązek nie obejmuje faktur VAT RR.
function tytulPrzelewu(fileName, nrFaktury) {
  const ksef = numerKSeFZPliku(fileName);
  return ksef.poprawny ? { tytul: ksef.numer, ksef: true } : { tytul: nrFaktury || '', ksef: false };
}

// opts pozwala obsłużyć FA_RR, gdzie te same dane leżą gdzie indziej:
//   rachunki      — w RR przelew idzie na RachunekBankowy1 (rachunek rolnika)
//   formaPrzelewu — w RR "1" znaczy przelew, w FA(3) "1" to gotówka (kolizja numeracji)
//   amount        — kwota z kwotaDoPrzelewu()
//   nota          — rozbicie kwoty z kwotaDoPrzelewu(), gdy faktura jest zapłacona w części
//   whiteList     — w RR wyłączona (uzasadnienie przy wywołaniu w renderRR)
//   tytul         — wynik tytulPrzelewu(); w RR brak, tytułem jest numer faktury
// UWAGA: funkcja dostaje dane SUROWE, nie po escDeep() — wartości idą stąd także do
// schowka (data-copy) i do kodu QR. Każde wstawienie do HTML musi przejść przez escAttr.
// Kwota VAT do komunikatu przelewu MPP — VAT w złotych: P_14_1…P_14_4 (bez P_14_5,
// to VAT OSS innego państwa), a przy fakturze w walucie obcej P_14_1W…P_14_4W.
function kwotaVatMpp(faData) {
  const v = (faData && faData.vatSummary) || {};
  const pola = ((faData && faData.kodWaluty) || 'PLN') === 'PLN'
    ? ['p14_1', 'p14_2', 'p14_3', 'p14_4']
    : ['p14_1w', 'p14_2w', 'p14_3w', 'p14_4w'];
  const suma = pola.reduce((s, k) => s + (parseFloat(v[k]) || 0), 0);
  return (Math.round(suma * 100) / 100).toFixed(2);
}

function renderPaymentContainerHTML(p1Data, platnoscData, faData, qrId, opts = {}) {
  const rachunki = opts.rachunki || (platnoscData && platnoscData.rachunki);
  const formaPrzelewu = opts.formaPrzelewu || "6";
  const pokazBialaListe = opts.whiteList !== false;
  // Rachunek faktora (v1.9.9; do v1.9.8 boks go pomijał). Faktor to osobny odbiorca, a z XML
  // nie wynika, na który rachunek zapłacić — pokazujemy oba, bez kodu QR.
  const rachunkiFaktora = ((platnoscData && platnoscData.rachunkiFaktora) || []).filter(r => r.nrRB);
  const jestFaktor = rachunkiFaktora.length > 0;

  if (!platnoscData || !rachunki || (rachunki.length === 0 && !jestFaktor)) return null;
  const forma = platnoscData.formaPlatnosci;
  if (forma && forma !== formaPrzelewu) return null;
  // Faktura opłacona: Zaplacono = 1 albo ZnacznikZaplatyCzesciowej = 2 (zapłacono
  // w całości, w częściach) — nie ma czego przelewać.
  if (platnoscData.zaplacono || platnoscData.znacznikZaplatyCzesciowej === "2") return null;

  const amount = String((opts.amount !== undefined && opts.amount !== null && opts.amount !== ''
                    ? opts.amount : (faData.vatSummary ? faData.vatSummary.p15 : '')) || "0");
  if (!(parseFloat(amount) > 0)) return null;

  const currency = faData.kodWaluty || "PLN";
  const nrFaktury = faData.nrFaktury || "";
  const title = opts.tytul ? opts.tytul.tytul : nrFaktury;
  // Tylko rachunek faktora = odbiorcą jest faktor (Podmiot3 o roli 1), nie sprzedawca
  const odbiorca = rachunki.length > 0 ? p1Data : opts.faktor;
  const recipientName = odbiorca?.nazwa || "";
  const nip = odbiorca?.nip || "";
  const adres = odbiorca?.adres || null;
  const isPLN = currency === "PLN";
  // Mechanizm podzielonej płatności (opts.mpp = { kwotaVat }) — przelew zleca się
  // komunikatem MPP z kwotą VAT, a kod QR ZBP nie ma na nią pola (zeskanowany dałby
  // zwykły przelew). Do v1.9.0 boks pomijał MPP i proponował zwykły przelew z kodem QR.
  const mpp = opts.mpp || null;
  const kodQr = isPLN && !mpp && !jestFaktor && jestNRB(rachunki[0].nrRB);

  function copyRow(label, displayHtml, copyVal) {
    return `<div class="payment-field-row">
      <span class="payment-field-label">${label}</span>
      <span class="payment-field-value">${displayHtml}</span>
      <button class="payment-field-copy" data-copy="${escAttr(copyVal)}" data-action="copy">Kopiuj</button>
    </div>`;
  }

  let accountsHtml = '';
  rachunki.forEach((r, i) => {
    const label = rachunki.length > 1 ? `Nr rachunku ${i + 1}` : 'Nr rachunku';
    const cleanNrb = czystyNRB(r.nrRB);
    // NIP i numer rachunku idą przez atrybuty data-*, a przycisk obsługuje akcja
    // „white-list" z js/ui.js. Nigdy jako argumenty wpisane w kod w atrybucie on*:
    // tam encje HTML są dekodowane PRZED wykonaniem JS, więc apostrof w wartości z XML
    // zamykałby napis i dopisywał własny kod (a CSP bez 'unsafe-inline' i tak tego nie wykona).
    const blRow = (nip && pokazBialaListe) ? `<div class="payment-bl-row">
      <button class="payment-bl-check" data-nip="${escAttr(nip)}" data-nrb="${escAttr(cleanNrb)}" data-action="white-list">Sprawdź białą listę</button>
      <span class="payment-bl-result"></span>
    </div>` : '';
    accountsHtml += `<div class="payment-field-row">
      <span class="payment-field-label">${label}</span>
      <span class="payment-field-value"><span class="payment-nrb">${escAttr(formatNRB(r.nrRB))}</span></span>
      <button class="payment-field-copy" data-copy="${escAttr(cleanNrb)}" data-action="copy">Kopiuj</button>
    </div>
    ${blRow}`;
  });
  if (jestFaktor) {
    if (rachunki.length > 0 && opts.faktor?.nazwa) accountsHtml += copyRow('Faktor', escAttr(opts.faktor.nazwa), opts.faktor.nazwa);
    rachunkiFaktora.forEach((r, i) => {
      const label = rachunkiFaktora.length > 1 ? `Rachunek faktora ${i + 1}` : 'Rachunek faktora';
      accountsHtml += copyRow(label, `<span class="payment-nrb">${escAttr(formatNRB(r.nrRB))}</span>`, czystyNRB(r.nrRB));
    });
    accountsHtml += `<div class="payment-factor-note">${rachunki.length > 0
      ? 'Wystawca podał też rachunek faktora. Przy faktoringu zapłata zwykle idzie właśnie tam. Sprawdź zapis o cesji na fakturze albo zapytaj wystawcę.' + (isPLN && !mpp ? ' Dlatego nie ma tu kodu QR.' : '')
      : 'Wystawca podał tylko rachunek faktora, więc odbiorcą przelewu jest faktor.'}</div>`;
  }

  const formattedAmountHtml = `${formatPrice(amount)}&nbsp;${escAttr(currency)}`;
  const formattedAmountCopy = amount.replace('.', ',');

  // Rozbicie kwoty przy fakturze zapłaconej w części — żeby było widać, skąd liczba.
  let notaHtml = '';
  if (opts.nota) {
    const kw = (x) => `${formatPrice(x)}&nbsp;${escAttr(currency)}`;
    const n = opts.nota;
    let tekst;
    if (n.odjeto) {
      tekst = `Należność ${kw(n.naleznosc)} − zapłacono ${kw(n.zaplacono)}`;
    } else if (n.zaplacono > 0) {
      tekst = `Wystawca oznaczył fakturę jako zapłaconą w części (zapłacono ${kw(n.zaplacono)}). Kwota powyżej to pełna należność.`;
    } else {
      tekst = `Wystawca oznaczył fakturę jako zapłaconą w części, ale nie podał kwot zapłat. Kwota powyżej to pełna należność.`;
    }
    notaHtml = `<div class="payment-amount-note">${tekst}</div>`;
  }

  let adresHtml = '';
  const czesci = podzielAdres(adres);
  if (czesci) {
    adresHtml = copyRow('Ulica i numer', escAttr(czesci.ulica), czesci.ulica)
      + copyRow('Kod pocztowy', escAttr(czesci.kod), czesci.kod)
      + copyRow('Miejscowość', escAttr(czesci.miejscowosc), czesci.miejscowosc);
  } else if (adres && (adres.linia1 || adres.linia2)) {
    const adresDisplay = [adres.linia1, adres.linia2].filter(Boolean).map(l => escAttr(l)).join('<br>');
    const adresCopy = [adres.linia1, adres.linia2].filter(Boolean).join('\n');
    adresHtml = copyRow('Adres', adresDisplay, adresCopy);
  }

  const nipHtml = nip ? copyRow('NIP', escAttr(nip), nip) : '';

  const qrSection = mpp ? `
    <div class="payment-qr-section">
      <div class="payment-qr-label">Kod QR (standard ZBP) nie obsługuje<br>przelewu MPP — dane wpisz<br>w formularzu przelewu VAT w banku</div>
    </div>` : kodQr ? `
    <div class="payment-qr-section">
      <div id="${qrId}"></div>
      <div class="payment-qr-label">Zeskanuj w aplikacji bankowej<br><small>standard ZBP</small></div>
    </div>` : '';

  const mppNotaHtml = mpp
    ? `<div class="payment-mpp-note"><strong>Mechanizm podzielonej płatności</strong> — zapłać przelewem MPP (komunikat VAT) w swoim banku.</div>`
    : '';
  const kwotaVatHtml = mpp
    ? copyRow(isPLN ? 'Kwota VAT' : 'Kwota VAT (PLN)', `${formatPrice(mpp.kwotaVat)}&nbsp;PLN`, String(mpp.kwotaVat).replace('.', ','))
    : '';

  // Pod tytułem: skąd wziąć numer KSeF, gdy go nie ma, a przy MPP — gdzie go wpisać.
  // Numer faktury ma własny wiersz tylko wtedy, gdy nie jest tytułem.
  let tytulNotaHtml = '';
  let nrFakturyHtml = '';
  if (opts.tytul && opts.tytul.ksef) {
    if (mpp) tytulNotaHtml = '<div class="payment-title-note">W formularzu przelewu MPP wpisz ten numer w pole numeru faktury.</div>';
    if (nrFaktury) nrFakturyHtml = copyRow('Numer faktury', escAttr(nrFaktury), nrFaktury);
  } else if (opts.tytul) {
    tytulNotaHtml = `<div class="payment-title-note">Nazwa pliku nie zawiera poprawnego numeru KSeF. Wpisz go w polu „Numer KSeF” nad fakturą, a trafi do tytułu${kodQr ? ' i kodu QR' : ''}. Od 1 stycznia 2027 r. czynni podatnicy VAT podają go przy zapłacie za fakturę.</div>`;
  }

  return `<div class="payment-container">
    <button class="payment-toggle-btn" data-action="payment-box">
      <i class="fa fa-university" aria-hidden="true"></i>
      <span class="payment-toggle-text">Pokaż dane do przelewu</span>
      <span class="payment-toggle-arrow">▾</span>
    </button>
    <div class="payment-box">
      <div class="payment-fields">
        ${mppNotaHtml}
        ${recipientName ? copyRow('Odbiorca', escAttr(recipientName), recipientName) : ''}
        ${adresHtml}
        ${nipHtml}
        ${accountsHtml}
        ${copyRow('Kwota', formattedAmountHtml, formattedAmountCopy)}
        ${notaHtml}
        ${kwotaVatHtml}
        ${copyRow('Tytuł przelewu', escAttr(title), title)}
        ${tytulNotaHtml}
        ${nrFakturyHtml}
      </div>
      ${qrSection}
    </div>
  </div>`;
}

function addPaymentQR(qrId, amount, nrb, nip, recipientName, title) {
  const el = document.getElementById(qrId);
  if (!el) return;
  const digits = czystyNRB(nrb);
  const grosze = String(Math.round(parseFloat(amount) * 100)).padStart(6, '0');
  const name = recipientName.substring(0, 20);
  // Rekomendacja ZBP przewiduje 32 znaki tytułu, a numer KSeF ma 35. Ucięty byłby błędny,
  // więc idzie w całości (tak samo robi Fakturownia). Inne tytuły zostają przy 32 znakach.
  const tit = isValidKSeFNumber(title) ? title : title.substring(0, 32);
  // Format ZBP: NIP|KodKraju|NRB|Kwota|Odbiorca|Tytuł|||
  const qrText = `${nip || ''}|PL|${digits}|${grosze}|${name}|${tit}|||`;
  const canvas = document.createElement('canvas');
  QRCode.toCanvas(canvas, qrText, { width: 160, margin: 2 }, (err) => {
    if (!err) el.appendChild(canvas);
  });
}

// Gwiazdka o zakresie tłumaczenia. Pokazujemy TYLKO w języku obcym — po polsku
// wizualizacja jest w języku oryginału faktury i nota nie ma o czym informować.
function translationNoteHTML() {
  if (currentLang === 'pl') return '';
  return `<div class="nota-tlumaczenia">* ${t('Tłumaczeniu podlegają jedynie statyczne elementy szablonu dokumentu (etykiety). Treść merytoryczna faktury pozostaje w języku oryginalnym.')}</div>`;
}

// ============================================================================
// GŁÓWNA FUNKCJA RENDERUJĄCA (HTML)
// ============================================================================

// Tabela pozycji FA(3). Kolumny Indeks, EAN/GTIN i „Cena po rabacie" tylko wtedy, gdy
// mają treść (kolumnyPozycji — wspólne z PDF). Faktura bez FaWiersz (np. korekta samych
// danych nabywcy) nie ma tabeli: same nagłówki kolumn to szum, nie informacja.
function tabelaPozycjiHTML(faData, wierszeArray) {
  if (wierszeArray.length === 0) return '';
  const kol = kolumnyPozycji(wierszeArray);
  let tableRows = "";
  if (faData.rodzaj.startsWith("KOR")) {
    const groupedRows = groupCorrectionRows(wierszeArray);
    // Wiersze RÓŻNICA tylko gdy suma delt zgadza się z deklaracją P_13/P_14/P_15.
    const showDiffRows = correctionDiffRowsAllowed(faData, wierszeArray);
    for (const item of groupedRows) {
      if (item.type === 'pair') {
        tableRows += rowHTML(item.before, true, kol);
        tableRows += rowHTML(item.after, false, kol);

        const diffNet = item.after.kwotaNetto - item.before.kwotaNetto;
        const diffVat = item.after.kwotaVat - item.before.kwotaVat;
        const diffGross = item.after.kwotaBrutto - item.before.kwotaBrutto;
        const diffQty = (parseFloat(item.after.ilosc) || 0) - (parseFloat(item.before.ilosc) || 0);
        const diffPrice = (parseFloat(item.after.cenaNetto) || 0) - (parseFloat(item.before.cenaNetto) || 0);

        if (showDiffRows && (diffNet !== 0 || diffQty !== 0 || diffPrice !== 0 || diffVat !== 0 || diffGross !== 0)) {
          // Gdy stawka VAT się zmieniła (np. 8% → 23%), w wierszu RÓŻNICY pokazujemy
          // tylko deltę kwot (VAT, brutto). Stawka jako "—" — różnica stawek nie ma sensu liczbowego.
          const stawkaRoznicowa = (item.before.stawkaVat === item.after.stawkaVat)
            ? item.before.stawkaVatDisplay
            : '—';
          // Pusta komórka w kolumnie "Cena po rabacie" — delta efektywnej ceny
          // jednostkowej dla wiersza RÓŻNICA nie ma czytelnego sensu dla użytkownika.
          const rabatEmpty = kol.rabat ? '<td></td>' : '';
          // „RÓŻNICA" zajmuje opis i istniejące kolumny Indeks / EAN/GTIN
          const span = 1 + (kol.indeks ? 1 : 0) + (kol.gtin ? 1 : 0);
          tableRows += `
<tr class="diff-row">
  <td></td>
  <td colspan="${span}"><b>${t('RÓŻNICA')}</b></td>
  <td class="right">${diffQty !== 0 ? fmtQty(diffQty) : ''}</td>
  <td class="center">—</td>
  <td class="right">${diffPrice !== 0 ? formatCena(diffPrice) : ''}</td>
  ${rabatEmpty}
  <td class="right">${diffNet !== 0 ? formatPrice(diffNet) : ''}</td>
  <td class="center">${stawkaRoznicowa}</td>
  <td class="right">${diffVat !== 0 ? formatPrice(diffVat) : ''}</td>
  <td class="right">${diffGross !== 0 ? formatPrice(diffGross) : ''}</td>
</tr>`;
        }
      } else {
        tableRows += rowHTML(item.row, item.isBefore, kol);
      }
    }
  } else {
    for (let w of wierszeArray) {
      tableRows += rowHTML(w, false, kol);
    }
  }

  // Twardy <br> w nagłówkach — z auto-layout przeglądarka mierzy szerokość po
  // najszerszej nieprzerywalnej sekwencji (analogicznie do \n w pdfmake).
  // Bez tego "Cena po rabacie" rezerwuje znacznie więcej miejsca niż realna zawartość.
  return `
    <table>
      <tr>
        <th>#</th>
        <th>${t('Opis / GTU')}</th>
        ${kol.indeks ? `<th>${t('Indeks')}</th>` : ''}
        ${kol.gtin ? '<th>EAN/GTIN</th>' : ''}
        <th class="right">${t('Ilość')}</th>
        <th class="center">${t('JM')}</th>
        <th class="right">${tWrap('Cena netto', '<br>')}</th>
        ${kol.rabat ? `<th class="right">${tWrap('Cena po rabacie', '<br>')}</th>` : ''}
        <th class="right">${tWrap('Wart. netto', '<br>')}</th>
        <th class="center">${t('VAT%')}</th>
        <th class="right">${t('VAT')}</th>
        <th class="right">${tWrap('Wart. brutto', '<br>')}</th>
      </tr>
      ${tableRows}
    </table>
  `;
}

function render(xml, fileName, xmlContent) {
  const root = xml.documentElement;
  if (root.namespaceURI !== ns) throw new Error("Plik XML ma nieprawidłową przestrzeń nazw");

  document.getElementById("pages").innerHTML = "";
  document.getElementById("currentFile").textContent = fileName;
  document.getElementById("fileInfo").style.display = "flex";
  const rdToggle = document.getElementById('rowDetailsToggle');
  if (rdToggle) { rdToggle.checked = false; }
  document.getElementById("pages").classList.remove('hide-row-details');
  const rdGroup = document.getElementById('rowDetailsToggleGroup');
  if (rdGroup) { rdGroup.style.display = 'none'; }
  odswiezPoleNumeruKSeF(fileName);   // pole „Numer KSeF", gdy nie ma go w nazwie pliku (v1.9.2)

  const fakturaNode = xml.getElementsByTagNameNS(ns, "Faktura")[0];
  if (!fakturaNode) throw new Error("Nieprawidłowa struktura XML - brak elementu Faktura");

  const faNode = fakturaNode.getElementsByTagNameNS(ns, "Fa")[0];
  if (!faNode) throw new Error("Brak elementu Fa w fakturze");

  // ===== PARSOWANIE DANYCH =====
  // KAŻDY wynik parsowania, który trafia do HTML, przechodzi przez escDeep() — tekst
  // z XML nie może stać się kodem strony (opis przy escHtml w core.js). Dodając tu
  // kolejne wywołanie parsera, owiń je tak samo.
  // Wersje *Raw zostają tylko dla miejsc, w których HTML nie powstaje albo które
  // escapują same: boks „Dane do przelewu", jego kod QR i link weryfikacyjny KSeF.
  const naglowekNode = fakturaNode.getElementsByTagNameNS(ns, "Naglowek")[0];
  const naglowekData = naglowekNode ? escDeep({
    dataWytworzenia: getText(naglowekNode, "DataWytworzeniaFa"),
    systemInfo: getText(naglowekNode, "SystemInfo")
  }) : null;

  const p1Node = fakturaNode.getElementsByTagNameNS(ns, "Podmiot1")[0];
  const p2Node = fakturaNode.getElementsByTagNameNS(ns, "Podmiot2")[0];
  const p3Nodes = fakturaNode.getElementsByTagNameNS(ns, "Podmiot3");
  const puNode = fakturaNode.getElementsByTagNameNS(ns, "PodmiotUpowazniony")[0];

  const p1Raw = parsePodmiot(p1Node, 'podmiot1');
  const p1Data = escDeep(p1Raw);
  const p2Data = escDeep(parsePodmiot(p2Node, 'podmiot2'));
  const p3DataArray = escDeep(Array.from(p3Nodes).map(node => parsePodmiot(node, 'podmiot3')));
  const puData = escDeep(parsePodmiotUpowazniony(puNode));
  // Dane nabywców sprzed korekty — każdy Podmiot2K przy swoim podmiocie (sparujPodmiot2K)
  const p2kPary = sparujPodmiot2K(p2Data, p3DataArray,
    escDeep(Array.from(faNode.getElementsByTagNameNS(ns, "Podmiot2K")).map(node => parsePodmiot(node, 'podmiot2'))));
  const p2kData = p2kPary.dlaPodmiot2;

  const faRaw = parseFa(faNode);
  const faData = escDeep(faRaw);
  const platnoscRaw = parsePlatnosc(faNode.getElementsByTagNameNS(ns, "Platnosc")[0]);
  const platnoscData = escDeep(platnoscRaw);
  const rozliczenieRaw = parseRozliczenie(faNode.getElementsByTagNameNS(ns, "Rozliczenie")[0]);
  const rozliczenieData = escDeep(rozliczenieRaw);
  const adnotacjeData = escDeep(parseAdnotacje(faNode.getElementsByTagNameNS(ns, "Adnotacje")[0]));
  const warunkiNode = faNode.getElementsByTagNameNS(ns, "WarunkiTransakcji")[0] || fakturaNode.getElementsByTagNameNS(ns, "WarunkiTransakcji")[0];
  const warunkiData = escDeep(parseWarunkiTransakcji(warunkiNode));
  const stopkaData = escDeep(parseStopka(fakturaNode.getElementsByTagNameNS(ns, "Stopka")[0]));
  const zalacznikData = escDeep(parseZalacznik(fakturaNode.getElementsByTagNameNS(ns, "Zalacznik")[0]));

  const wierszeNodes = faNode.getElementsByTagNameNS(ns, "FaWiersz");
  if (wierszeNodes.length > 5000) throw new Error("Faktura zawiera zbyt wiele wierszy (max 5000)");
  const wierszeArray = escDeep(Array.from(wierszeNodes).map(node => parseFaWiersz(node)));

  const xmlHash = calculateXmlHash(xmlContent);
  const unknownElements = findUnknownFakturaElements(xml);
  const nipSprzedawcy = p1Raw?.nip;

  // ===== BUDOWANIE HTML =====
  // Kolejność sekcji (v1.9.2, po testach 1.9.3 i w 1.9.5) — ta sama w PDF (generatePdfWithPdfMake):
  // nagłówek, strony transakcji, dane faktury i płatność obok siebie, dane faktury korygowanej,
  // faktury zaliczkowe, pozycje, zamówienie, tabela VAT, kwota należności, walidator nagłówka,
  // rozliczenie, zaliczki częściowe, adnotacje, dodatkowe informacje, warunki transakcji, nowe
  // środki transportu, załączniki, stopka, weryfikacja. Do v1.9.1 kolejność w HTML i PDF była
  // różna (np. adnotacje, zamówienie).
  let containerContent = renderNaglowekHTML(faData, fileName, naglowekData);
  containerContent += stronyFaHTML(p1Data, faData.podmiot1K, p2Data, p2kData, puData, p3DataArray, p2kPary);

  // Dane faktury po lewej, płatność zawsze po prawej; korekta i faktury zaliczkowe pod nimi,
  // na całą szerokość (numery KSeF)
  containerContent += danePlatnoscHTML(faData, renderPaymentInfoHTML(platnoscData));
  containerContent += daneKorygowanejHTML(faData);
  containerContent += fakturyZaliczkoweHTML(faData);

  // Pozycje (pusta = brak tabeli) i zamówienie — treść faktury zaliczkowej (ZAL, KOR_ZAL)
  containerContent += tabelaPozycjiHTML(faData, wierszeArray);
  const zamowienieData = escDeep(parseZamowienie(faNode.getElementsByTagNameNS(ns, "Zamowienie")[0]));
  containerContent += renderZamowienieHTML(zamowienieData);

  // Podsumowanie i kwota
  containerContent += podsumowanieHTML(faData, platnoscData, rozliczenieData);   // kwota + tabela VAT
  containerContent += vatHeaderConsistencyCheckHTML(faData);
  containerContent += renderRozliczenieHTML(rozliczenieData, !sumyRozliczeniaWKwocie(faData, rozliczenieData));
  containerContent += renderZaliczkaCzesciowaHTML(faData.zaliczkiCzesciowe);
  containerContent += adnotacjeHTML(adnotacjeData);

  // Pozostałe sekcje
  containerContent += renderDodatkoweInformacjeHTML(faData);
  containerContent += renderWarunkiTransakcjiHTML(warunkiData);
  containerContent += renderNoweSrodkiHTML(adnotacjeData);
  containerContent += renderZalacznikHTML(zalacznikData);
  containerContent += renderFooterHTML(stopkaData);

  // Kod QR
  const qrContainerId = "qr-container-main";
  if (unknownElements.length > 0) {
    const serializer = new XMLSerializer();
    const elementsHtml = unknownElements.map(el => {
      const raw = serializer.serializeToString(el);
      const escaped = raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      return `<pre class="unknown-element-xml">${escaped}</pre>`;
    }).join('');
    containerContent += `
      ${sekcjaWeryfikacjiHTML(qrContainerId, `
        <div class="schema-warning">
          <strong>${t('Weryfikacja w KSeF niemożliwa')}</strong>
          ${t('Plik zawiera elementy spoza schematu FA(3). Hash dokumentu może nie odpowiadać oryginałowi z KSeF.')}
          <div class="unknown-elements-list">${elementsHtml}</div>
        </div>`)}
      ${translationNoteHTML()}
      <div class="podpis-aplikacji">
        ${t('KSeFeusz.pl - darmowy wizualizator faktur ustrukturyzowanych KSeF wersja {v}', { v: APP_VERSION })}
      </div>
    `;
  } else {
    containerContent += `
      ${sekcjaWeryfikacjiHTML(qrContainerId)}
      ${translationNoteHTML()}
      <div class="podpis-aplikacji">
        ${t('KSeFeusz.pl - darmowy wizualizator faktur ustrukturyzowanych KSeF wersja {v}', { v: APP_VERSION })}
      </div>
    `;
  }

  // Wstawienie do strony
  const container = document.createElement("div");
  container.className = "invoice-container";
  container.innerHTML = containerContent;
  wstawMiejscaLamania(container);
  document.getElementById("pages").appendChild(container);

  if (unknownElements.length === 0 && nipSprzedawcy && faRaw.dataWystawienia) {
    addQRCode(qrContainerId, nipSprzedawcy, faRaw.dataWystawienia, xmlHash, podpisKoduQR(fileName));
  }

  // Payment container — dostaje dane SUROWE (*Raw): te same wartości idą do schowka
  // i do kodu QR, a wstawiając je do HTML funkcja escapuje je sama.
  // Kwota: DoZaplaty z Rozliczenia, potem P_15 pomniejszone o zapłaty częściowe,
  // na końcu samo P_15 — reguły opisane przy kwotaDoPrzelewu().
  const przelew = kwotaDoPrzelewu(faRaw.vatSummary.p15, platnoscRaw, rozliczenieRaw);

  // MPP (adnotacja P_18A = 1): boks prowadzi do przelewu MPP, bez kodu QR ZBP.
  const mpp = adnotacjeData && adnotacjeData.p18a === "1" ? { kwotaVat: kwotaVatMpp(faRaw) } : null;

  const tytul = tytulPrzelewu(fileName, faRaw.nrFaktury);

  const paymentQrId = 'pqr-' + Date.now();
  // Faktor nazwany w fakturze (Podmiot3 o roli 1); przy kilku nie zgadujemy, czyj jest rachunek
  const faktorzy = Array.from(p3Nodes).map(node => parsePodmiot(node, 'podmiot3')).filter(p => p.rola === '1');
  const faktor = faktorzy.length === 1 ? faktorzy[0] : null;
  const paymentHtml = renderPaymentContainerHTML(p1Raw, platnoscRaw, faRaw, paymentQrId, { amount: przelew.kwota, nota: przelew.nota, mpp, tytul, faktor });
  if (paymentHtml) {
    const paymentEl = document.createElement('div');
    paymentEl.innerHTML = paymentHtml;
    document.getElementById("pages").appendChild(paymentEl.firstElementChild);
    if (document.getElementById(paymentQrId)) {   // miejsce na kod jest tylko, gdy kod ma powstać
      addPaymentQR(paymentQrId, przelew.kwota || '0', platnoscRaw.rachunki[0].nrRB, p1Raw?.nip || '', p1Raw?.nazwa || '', tytul.tytul);
    }
  }

  // UI
  switchTab('faktura');
  const uploadArea = document.querySelector('#panel-faktura .upload-area');
  const newInvoiceBtn = document.getElementById('newInvoiceBtn');
  if (uploadArea) uploadArea.style.display = 'none';
  if (newInvoiceBtn) newInvoiceBtn.style.display = 'inline-flex';
  hideLoading();
}

// ============================================================================
// FA_RR — RENDEROWANIE HTML
// ----------------------------------------------------------------------------
// Osobne wejście renderRR() zamiast gałęzi w render(). Dokument różni się na tyle
// (odwrócone role podmiotów, brak VAT-u, inne kolumny tabeli), że rozgałęzianie
// w środku 300-linijkowej funkcji byłoby gorsze niż drugie wejście.
// Współdzielone z FA(3) zostają: renderNaglowekHTML, renderPodmiotHTML,
// renderPodmiot3HTML, renderRozliczenieHTML, renderDodatkoweInformacjeHTML,
// renderFooterHTML, groupCorrectionRows, addQRCode, renderPaymentContainerHTML.
//
// BEZ i18n: faktura VAT RR to konstrukcja art. 116 polskiej ustawy o VAT —
// wystawia ją polski podatnik nabywający produkty rolne od polskiego rolnika
// ryczałtowego. Etykiety nie przechodzą przez t(); renderRR wymusza język polski.
// ============================================================================

// Czy jest co pokazać w podsumowaniu (odpowiednik hasVatSummaryData dla FA(3)).
function hasRRSummaryData(rrData) {
  return ['wartoscNabycia', 'zwrotZryczaltowany', 'naleznoscOgolem']
    .some(k => (parseFloat(rrData[k]) || 0) !== 0);
}

// Podsumowanie RR: trzy kwoty zamiast tabelki VAT wg stawek.
// Kolumna "w PLN" pojawia się tylko dla faktur w walucie obcej (pola ...W).
function rrSummaryHTML(rrData) {
  if (!hasRRSummaryData(rrData)) return "";

  const waluta = rrData.kodWaluty || 'PLN';
  const czyKolumnaW = ['wartoscNabyciaW', 'zwrotZryczaltowanyW', 'naleznoscOgolemW']
    .some(k => (parseFloat(rrData[k]) || 0) !== 0);

  const wiersze = [
    { l: 'Wartość nabytych produktów rolnych lub wykonanych usług rolniczych', v: rrData.wartoscNabycia, w: rrData.wartoscNabyciaW },
    { l: 'Kwota zryczałtowanego zwrotu podatku', v: rrData.zwrotZryczaltowany, w: rrData.zwrotZryczaltowanyW },
    { l: 'Kwota należności ogółem', v: rrData.naleznoscOgolem, w: rrData.naleznoscOgolemW, sum: true }
  ];

  let html = `<table class="vat-summary no-break"><tr><th>Pozycja</th><th class="right">Kwota (${waluta})</th>`;
  if (czyKolumnaW) html += `<th class="right">w PLN</th>`;
  html += `</tr>`;

  // „Kwota należności ogółem" wyróżniona (v1.9.2) — odpowiednik bloku kwoty w FA(3).
  // W korekcie wszystkie trzy kwoty to różnice — dodatnie z „+" (plusKorekty).
  const kor = rrData.rodzaj === 'KOR_VAT_RR';
  for (const r of wiersze) {
    const tag = r.sum ? 'th' : 'td';
    html += `<tr${r.sum ? ' class="rr-naleznosc"' : ''}><${tag}>${r.l}</${tag}><${tag} class="right">${plusKorekty(r.v, kor)}${formatPrice(r.v)}</${tag}>`;
    if (czyKolumnaW) html += `<${tag} class="right">${(parseFloat(r.w) || 0) !== 0 ? plusKorekty(r.w, kor) + formatPrice(r.w) : '—'}</${tag}>`;
    html += `</tr>`;
  }
  html += `</table>`;

  // P_12_2 — kwota słownie. Pole wymagane w schemacie, w FA(3) nie istnieje.
  if (rrData.naleznoscSlownie) {
    html += `<div class="rr-slownie no-break">Słownie: ${rrData.naleznoscSlownie}</div>`;
  }
  return html;
}

// Walidator spójności nagłówka: P_11_1 + P_11_2 = P_12_1.
// Prostszy niż odpowiednik FA(3) — w RR nie ma faktur rozliczeniowych ani zaliczek,
// więc nie ma wyjątków, w których P_12_1 z definicji różni się od sumy.
// Przy korekcie wszystkie trzy pola to kwoty różnicy (mogą być ujemne) — porównanie
// działa tak samo, bo liczymy sumę, nie wartość bezwzględną. Tolerancja 0,02 zł.
function rrHeaderConsistencyCalc(rrData) {
  const present = (k) => rrData[k] !== undefined && rrData[k] !== null && String(rrData[k]).trim() !== "";
  if (!present('naleznoscOgolem')) return null;
  if (!present('wartoscNabycia') && !present('zwrotZryczaltowany')) return null;

  const wartosc = parseFloat(rrData.wartoscNabycia) || 0;
  const zwrot = parseFloat(rrData.zwrotZryczaltowany) || 0;
  const expected = wartosc + zwrot;
  const ogolem = parseFloat(rrData.naleznoscOgolem) || 0;
  const diff = expected - ogolem;

  if (Math.abs(diff) <= 0.02) return null;
  return { wartosc, zwrot, expected, ogolem, diff };
}

function rrHeaderConsistencyCheckHTML(rrData) {
  const mm = rrHeaderConsistencyCalc(rrData);
  if (!mm) return "";

  return `
    <div class="correction-mismatch no-break">
      <strong>⚠ Niezgodność sum w nagłówku faktury</strong>
      <p>Wartość nabycia powiększona o zryczałtowany zwrot podatku nie zgadza się z zadeklarowaną należnością ogółem:</p>
      <table>
        <tr><td>Wartość nabycia (P_11_1)</td><td class="right">${formatPrice(mm.wartosc)}</td></tr>
        <tr><td>Zryczałtowany zwrot (P_11_2)</td><td class="right">${formatPrice(mm.zwrot)}</td></tr>
        <tr><td>Suma</td><td class="right"><strong>${formatPrice(mm.expected)}</strong></td></tr>
        <tr><td>Należność ogółem (P_12_1)</td><td class="right"><strong>${formatPrice(mm.ogolem)}</strong></td></tr>
        <tr><td>Rozbieżność</td><td class="right"><strong>${formatPrice(mm.diff)}</strong></td></tr>
      </table>
      <small>KSeFeusz.pl prezentuje dane wyłącznie w formie wizualizacji oryginalnego pliku XML. W razie wątpliwości zweryfikuj dane źródłowe w pliku XML lub bezpośrednio w KSeF — wizualizator nie modyfikuje wartości z faktury.</small>
    </div>
  `;
}

// Bramka wierszy RÓŻNICA — odpowiednik correctionDiffRowsAllowed dla FA(3).
// Cała logika (pomijanie "po" bez pary, wyjście przy braku par, tolerancja 0,02)
// jest identyczna; zmienia się tylko deklaracja, z którą porównujemy deltę:
// P_11_1 / P_11_2 / P_12_1 zamiast ΣP_13 / ΣP_14 / P_15.
function rrCorrectionDiffRowsAllowed(rrData, wierszeArray) {
  if (!rrData || rrData.rodzaj !== 'KOR_VAT_RR') return true;
  if (!wierszeArray || wierszeArray.length === 0) return true;

  const grouped = groupCorrectionRows(wierszeArray, 'cena');
  if (!grouped.some(g => g.type === 'pair')) return true;

  let calcW = 0, calcZ = 0, calcO = 0;
  for (const g of grouped) {
    if (g.type === 'pair') {
      calcW += (parseFloat(g.after.wartoscBez) || 0) - (parseFloat(g.before.wartoscBez) || 0);
      calcZ += (parseFloat(g.after.kwotaZwrotu) || 0) - (parseFloat(g.before.kwotaZwrotu) || 0);
      calcO += (parseFloat(g.after.wartoscZ) || 0) - (parseFloat(g.before.wartoscZ) || 0);
    } else if (g.isBefore) {
      calcW -= parseFloat(g.row.wartoscBez) || 0;
      calcZ -= parseFloat(g.row.kwotaZwrotu) || 0;
      calcO -= parseFloat(g.row.wartoscZ) || 0;
    }
  }

  const TOL = 0.02;
  if (Math.abs(calcW) <= TOL && Math.abs(calcZ) <= TOL && Math.abs(calcO) <= TOL) return true;

  return Math.abs(calcW - (parseFloat(rrData.wartoscNabycia) || 0)) <= TOL
      && Math.abs(calcZ - (parseFloat(rrData.zwrotZryczaltowany) || 0)) <= TOL
      && Math.abs(calcO - (parseFloat(rrData.naleznoscOgolem) || 0)) <= TOL;
}

// Wiersz tabeli pozycji RR. Kolumna "Klasa/jakość" (P_6C) jest w schemacie
// wymagana, więc zawsze widoczna — to element odróżniający fakturę RR.
// Dopiski pod nazwą wiersza RR — jedna lista dla HTML i PDF (pdfRRRowArray).
function dodatkiWierszaRR(w) {
  const d = [];
  if (w.gtin) d.push(`EAN/GTIN: ${w.gtin}`);
  if (w.pkwiu) d.push(`PKWiU: ${w.pkwiu}`);
  if (w.cn) d.push(`CN: ${w.cn}`);
  if (w.dataNabycia) d.push(`Data nabycia: ${w.dataNabycia}`);
  if (niezerowa(w.kursWaluty)) d.push(`Kurs: ${formatLiczbaXml(w.kursWaluty)}`);
  return d;
}

function rrRowHTML(w, isBefore = false) {
  let opis = w.nazwa || '';
  const dodatki = dodatkiWierszaRR(w);
  if (dodatki.length > 0) opis += ' <small>(' + dodatki.join(' | ') + ')</small>';
  if (isBefore) opis += ' <small>(przed korektą)</small>';

  return `
<tr class="${isBefore ? 'before-row' : ''}">
  <td class="center">${w.nrWiersza || ''}</td>
  <td class="tekst-xml">${opis}</td>
  <td>${w.klasa || '—'}</td>
  <td class="right">${fmtQty(w.iloscXml)}</td>
  <td class="center">${w.jednostka || ''}</td>
  <td class="right">${formatCena(w.cenaXml)}</td>
  <td class="right">${formatPrice(w.wartoscBez)}</td>
  <td class="center">${w.stawkaZwrotuDisplay}</td>
  <td class="right">${formatPrice(w.kwotaZwrotu)}</td>
  <td class="right">${formatPrice(w.wartoscZ)}</td>
</tr>`;
}

// Płatność RR — pary wspólne z PDF (platnoscRRPary), pusty wynik = sekcji nie ma.
// Rachunek rolnika i nabywcy z pełnym kompletem pól (do v1.8.7 rachunek nabywcy nie miał
// SWIFT-u ani opisu; od v1.9.1 stoi zawsze — przełącznik „Wszystkie sekcje" usunięty).
function renderRRPaymentInfoHTML(pl) {
  const pary = platnoscRRPary(pl);
  if (pl && pl.linkDoPlatnosci) pary.push(['Link do płatności', linkDoPlatnosciHTML(pl.linkDoPlatnosci)]);
  return kvHTML(pary);
}

// Dowód zapłaty nie jest w VAT RR ozdobnikiem: bez niego nabywca nie zwiększa
// podatku naliczonego o zryczałtowany zwrot (art. 116 ust. 6 ustawy o VAT).
function renderRRDokumentyZaplatyHTML(rrData) {
  return sekcjaHTML('DOKUMENTY ZAPŁATY', kvHTML(dokumentyZaplatyPary(rrData)));
}

// Podmiot1K / Podmiot2K w RR zawierają tylko dane identyfikacyjne i adres,
// więc renderujemy je skrótowo — w kolejności bloku podmiotu (podmiotGoraHTML).
function rrPodmiotKorektaHTML(pkData) {
  if (!pkData) return '';
  return podmiotGoraHTML(pkData)
    + (pkData.adres?.gln ? `<div class="podmiot-dalej"><strong>GLN:</strong> ${pkData.adres.gln}</div>` : '');
}

// Sekcja podmiotu z ewentualnym stanem przed korektą (Podmiot1K / Podmiot2K).
function rrPodmiotSekcjaHTML(podmiot, podmiotK, tytul) {
  if (!podmiotK) return renderPodmiotHTML(podmiot, tytul);
  return blokPodmiotuHTML(tytul, przedPoKorekcieHTML(rrPodmiotKorektaHTML(podmiotK), podmiotTrescHTML(podmiot)));
}

// ============================================================================
// GŁÓWNA FUNKCJA RENDERUJĄCA FA_RR (HTML)
// ============================================================================
// Faktura VAT RR jest dokumentem wyłącznie krajowym, więc renderujemy ją zawsze
// po polsku — inaczej przy wybranym języku obcym powstałby dokument-hybryda
// (współdzielone helpery wołają t()). Wymuszenie MUSI być lokalne dla tego jednego
// dokumentu: currentLang jest globalny, a trwałe przestawienie go na 'pl' zabierało
// użytkownikowi wybrany język przy kolejnych fakturach — najboleśniej w batchu,
// gdzie jedna faktura RR w kolejce wywracała na polski wszystkie następne FA(3).
function renderRR(xml, fileName, xmlContent) {
  const poprzedniJezyk = currentLang;
  setInvoiceLang('pl');
  try {
    renderRRDokument(xml, fileName, xmlContent);
  } finally {
    setInvoiceLang(poprzedniJezyk);
  }
}

function renderRRDokument(xml, fileName, xmlContent) {
  const root = xml.documentElement;
  if (root.namespaceURI !== NS_FA_RR) throw new Error("Plik XML ma nieprawidłową przestrzeń nazw");
  setDocNs(NS_FA_RR);

  document.getElementById("pages").innerHTML = "";
  document.getElementById("currentFile").textContent = fileName;
  document.getElementById("fileInfo").style.display = "flex";
  const rdToggle = document.getElementById('rowDetailsToggle');
  if (rdToggle) { rdToggle.checked = false; }
  document.getElementById("pages").classList.remove('hide-row-details');
  const rdGroup = document.getElementById('rowDetailsToggleGroup');
  if (rdGroup) { rdGroup.style.display = 'none'; }
  odswiezPoleNumeruKSeF(fileName);   // pole „Numer KSeF", gdy nie ma go w nazwie pliku (v1.9.2)

  const fakturaNode = xml.getElementsByTagNameNS(ns, "Faktura")[0];
  if (!fakturaNode) throw new Error("Nieprawidłowa struktura XML - brak elementu Faktura");
  const frrNode = fakturaNode.getElementsByTagNameNS(ns, "FakturaRR")[0];
  if (!frrNode) throw new Error("Brak elementu FakturaRR w dokumencie");

  // ===== PARSOWANIE =====
  // Jak w render(): wszystko, co trafia do HTML, przechodzi przez escDeep();
  // wersje *Raw służą tylko boksowi „Dane do przelewu", jego kodowi QR i linkowi
  // weryfikacyjnemu, które escapują same w miejscu wstawienia.
  const naglowekNode = fakturaNode.getElementsByTagNameNS(ns, "Naglowek")[0];
  const naglowekData = naglowekNode ? escDeep({
    dataWytworzenia: getText(naglowekNode, "DataWytworzeniaFa"),
    systemInfo: getText(naglowekNode, "SystemInfo")
  }) : null;

  // UWAGA na kierunek: Podmiot1 = rolnik (dostawca), Podmiot2 = nabywca (wystawca)
  const p1Raw = parsePodmiot(fakturaNode.getElementsByTagNameNS(ns, "Podmiot1")[0], 'podmiot1');
  const p1Data = escDeep(p1Raw);
  const p2Raw = parsePodmiot(fakturaNode.getElementsByTagNameNS(ns, "Podmiot2")[0], 'podmiot2');
  const p2Data = escDeep(p2Raw);
  const p3DataArray = escDeep(Array.from(fakturaNode.getElementsByTagNameNS(ns, "Podmiot3")).map(n => parsePodmiot(n, 'podmiot3')));

  if (frrNode.getElementsByTagNameNS(ns, "FakturaRRWiersz").length > 5000) throw new Error("Faktura zawiera zbyt wiele wierszy (max 5000)");
  const rrRaw = parseFakturaRR(frrNode);
  const rrData = escDeep(rrRaw);
  const platnoscRaw = parsePlatnoscRR(frrNode.getElementsByTagNameNS(ns, "Platnosc")[0]);
  const platnoscData = escDeep(platnoscRaw);
  const rozliczenieRaw = parseRozliczenie(frrNode.getElementsByTagNameNS(ns, "Rozliczenie")[0]);
  const rozliczenieData = escDeep(rozliczenieRaw);
  const stopkaData = escDeep(parseStopka(fakturaNode.getElementsByTagNameNS(ns, "Stopka")[0]));

  const wierszeArray = rrData.wiersze;

  const xmlHash = calculateXmlHash(xmlContent);
  const unknownElements = findUnknownFakturaElements(xml);
  // Numer KSeF i link weryfikacyjny odnoszą się do WYSTAWCY, a w VAT RR
  // wystawcą jest nabywca (Podmiot2) — nie rolnik.
  const nipWystawcy = p2Raw && p2Raw.nip;

  const jestKorekta = rrData.rodzaj === 'KOR_VAT_RR';

  // ===== BUDOWANIE HTML =====
  let c = renderNaglowekHTML(rrData, fileName, naglowekData);

  // Podmioty — nagłówki z kwalifikatorem roli; Podmiot3 w kolumnie swojej strony (jak w FA(3))
  const lewe = [rrPodmiotSekcjaHTML(p1Data, rrData.podmiot1K, 'SPRZEDAWCA (ROLNIK RYCZAŁTOWY)')];
  const prawe = [rrPodmiotSekcjaHTML(p2Data, rrData.podmiot2K, 'NABYWCA (WYSTAWCA FAKTURY)')];
  p3DataArray.forEach(p3 => (podmiot3PoStronieSprzedawcy(p3, true) ? lewe : prawe).push(renderPodmiot3HTML(p3)));
  c += stronyTransakcjiHTML(lewe, prawe);

  // Dane faktury i płatność obok siebie, pod nimi dane faktury korygowanej — jak w FA(3).
  // NrFaKorygowany to POPRAWNY numer przy korekcie błędnego numeru (daneKorygowanejWiersze).
  c += danePlatnoscHTML(rrData, renderRRPaymentInfoHTML(platnoscData));
  c += daneKorygowanejHTML(rrData);

  // Tabela pozycji
  let tableRows = '';
  if (jestKorekta) {
    const grouped = groupCorrectionRows(wierszeArray, 'cena');
    const showDiffRows = rrCorrectionDiffRowsAllowed(rrData, wierszeArray);
    for (const item of grouped) {
      if (item.type === 'pair') {
        tableRows += rrRowHTML(item.before, true);
        tableRows += rrRowHTML(item.after, false);

        const dQty = (parseFloat(item.after.ilosc) || 0) - (parseFloat(item.before.ilosc) || 0);
        const dPrice = (parseFloat(item.after.cena) || 0) - (parseFloat(item.before.cena) || 0);
        const dWartosc = (parseFloat(item.after.wartoscBez) || 0) - (parseFloat(item.before.wartoscBez) || 0);
        const dZwrot = (parseFloat(item.after.kwotaZwrotu) || 0) - (parseFloat(item.before.kwotaZwrotu) || 0);
        const dOgolem = (parseFloat(item.after.wartoscZ) || 0) - (parseFloat(item.before.wartoscZ) || 0);

        if (showDiffRows && (dQty !== 0 || dPrice !== 0 || dWartosc !== 0 || dZwrot !== 0 || dOgolem !== 0)) {
          // Gdy stawka zwrotu się zmieniła (6,5% ↔ 7%), pokazujemy "—" — różnica
          // stawek nie ma sensu liczbowego (analogicznie do korekt stawki VAT w FA(3)).
          const stawka = (item.before.stawkaZwrotu === item.after.stawkaZwrotu)
            ? item.before.stawkaZwrotuDisplay
            : '—';
          tableRows += `
<tr class="diff-row">
  <td></td>
  <td colspan="2"><b>RÓŻNICA</b></td>
  <td class="right">${dQty !== 0 ? fmtQty(dQty) : ''}</td>
  <td class="center">—</td>
  <td class="right">${dPrice !== 0 ? formatCena(dPrice) : ''}</td>
  <td class="right">${dWartosc !== 0 ? formatPrice(dWartosc) : ''}</td>
  <td class="center">${stawka}</td>
  <td class="right">${dZwrot !== 0 ? formatPrice(dZwrot) : ''}</td>
  <td class="right">${dOgolem !== 0 ? formatPrice(dOgolem) : ''}</td>
</tr>`;
        }
      } else {
        tableRows += rrRowHTML(item.row, item.isBefore);
      }
    }
  } else {
    for (const w of wierszeArray) tableRows += rrRowHTML(w, false);
  }

  // Korekta samych danych podmiotu bywa bez wierszy — same nagłówki kolumn
  // to szum, nie informacja (guard jak w FA(3) od v1.6.19).
  if (wierszeArray.length > 0) c += `
    <table>
      <tr>
        <th>#</th>
        <th>Nazwa produktu / usługi</th>
        <th>Klasa /<br>jakość</th>
        <th class="right">Ilość</th>
        <th class="center">JM</th>
        <th class="right">Cena<br>jedn.</th>
        <th class="right">Wartość<br>bez ZZP*</th>
        <th class="center">Stawka<br>ZZP</th>
        <th class="right">Kwota<br>ZZP</th>
        <th class="right">Wartość<br>z ZZP</th>
      </tr>
      ${tableRows}
    </table>
    <div class="rr-zzp-legend">* ZZP — zryczałtowany zwrot podatku</div>
  `;

  c += rrSummaryHTML(rrData);
  c += rrHeaderConsistencyCheckHTML(rrData);
  c += renderRozliczenieHTML(rozliczenieData);
  c += renderRRDokumentyZaplatyHTML(rrData);
  c += renderDodatkoweInformacjeHTML(rrData);
  c += renderFooterHTML(stopkaData);

  // QR weryfikacyjny KSeF
  const qrContainerId = "qr-container-main";
  if (unknownElements.length > 0) {
    const serializer = new XMLSerializer();
    const elementsHtml = unknownElements.map(el => {
      const raw = serializer.serializeToString(el);
      return `<pre class="unknown-element-xml">${raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</pre>`;
    }).join('');
    c += sekcjaWeryfikacjiHTML(qrContainerId, `
        <div class="schema-warning">
          <strong>Weryfikacja w KSeF niemożliwa</strong>
          Plik zawiera elementy spoza schematu FA_RR(1). Hash dokumentu może nie odpowiadać oryginałowi z KSeF.
          <div class="unknown-elements-list">${elementsHtml}</div>
        </div>`);
  } else {
    c += sekcjaWeryfikacjiHTML(qrContainerId);
  }
  c += `<div class="podpis-aplikacji">
    KSeFeusz.pl - darmowy wizualizator faktur ustrukturyzowanych KSeF wersja ${APP_VERSION}
  </div>`;

  // ===== WSTAWIENIE DO STRONY =====
  const container = document.createElement("div");
  container.className = "invoice-container";
  container.innerHTML = c;
  wstawMiejscaLamania(container);
  document.getElementById("pages").appendChild(container);

  if (unknownElements.length === 0 && nipWystawcy && rrRaw.dataWystawienia) {
    addQRCode(qrContainerId, nipWystawcy, rrRaw.dataWystawienia, xmlHash, podpisKoduQR(fileName));
  }

  // ===== PAYMENT CONTAINER =====
  // Przelew idzie do ROLNIKA, więc odbiorcą jest Podmiot1 i jego rachunek (RachunekBankowy1).
  // Kwota: DoZaplaty z Rozliczenia gdy wystawca je podał (uwzględnia potrącenia),
  // w przeciwnym razie P_12_1.
  // Biała lista jest WYŁĄCZONA: rolnik ryczałtowy jest zwolniony z VAT na podstawie
  // art. 43 ust. 1 pkt 3 i z reguły nie figuruje w wykazie podatników VAT. Odpowiedź
  // "rachunek nieprzypisany" byłaby regułą, nie ostrzeżeniem — czerwony krzyżyk przy
  // poprawnej fakturze wprowadzałby w błąd.
  // Dane SUROWE (*Raw) — boks escapuje je sam, a do schowka i kodu QR idą bez encji.
  // W RR nie ma zapłat częściowych, więc kwotaDoPrzelewu() zwraca DoZaplaty albo P_12_1.
  const przelew = kwotaDoPrzelewu(rrRaw.naleznoscOgolem, platnoscRaw, rozliczenieRaw);

  const paymentQrId = 'pqr-' + Date.now();
  const paymentHtml = renderPaymentContainerHTML(p1Raw, platnoscRaw, rrRaw, paymentQrId, {
    rachunki: platnoscRaw ? platnoscRaw.rachunkiRolnika : null,
    formaPrzelewu: "1",
    amount: przelew.kwota,
    whiteList: false
  });
  if (paymentHtml) {
    const el = document.createElement('div');
    el.innerHTML = paymentHtml;
    document.getElementById("pages").appendChild(el.firstElementChild);
    if ((rrRaw.kodWaluty || 'PLN') === 'PLN') {
      addPaymentQR(paymentQrId, przelew.kwota || '0', platnoscRaw.rachunkiRolnika[0].nrRB,
                   (p1Raw && p1Raw.nip) || '', (p1Raw && p1Raw.nazwa) || '', rrRaw.nrFaktury || '');
    }
  }

  // ===== UI =====
  switchTab('faktura');
  const uploadArea = document.querySelector('#panel-faktura .upload-area');
  const newInvoiceBtn = document.getElementById('newInvoiceBtn');
  if (uploadArea) uploadArea.style.display = 'none';
  if (newInvoiceBtn) newInvoiceBtn.style.display = 'inline-flex';
  hideLoading();
}
