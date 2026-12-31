// ============================================================================
// main.js - wersja 1.9.9 (generowanie PDF i obsługa zdarzeń)
// ============================================================================
// Zakładamy, że core.js, utils.js i renderer.js są załadowane przed main.js

// ============================================================================
// FUNKCJE GENERUJĄCE PDF
// ============================================================================

// Blok podmiotu od v1.9.5 — kolejność jak w HTML (podmiotTrescHTML w renderer.js): nazwa,
// adres w liniach (adresLinie), identyfikator podatkowy, dane kontaktowe, a pod nimi adres
// korespondencyjny i dane dodatkowe. Do v1.9.4 NIP nad adresem, adres w jednej linii,
// kontakt na samym dole.
// Identyfikator podatkowy pogrubiony, nad nim i pod nim 3 pt odstępu — jak .podmiot-nip w HTML.
function pdfPodmiotGora(p) {
  const c = [];
  if (p.nazwa) c.push({ text: p.nazwa, bold: true, margin: [0, 0, 0, 1] });
  for (const linia of adresLinie(p.adres)) c.push({ text: linia, margin: [0, 0, 0, 1] });
  const ident = identyfikatoryPodmiotu(p).map(x => ({ text: x, bold: true, margin: [0, 0, 0, 1] }));
  if (p.brakID) ident.push({ text: t('bez identyfikatora podatkowego'), italics: true, margin: [0, 0, 0, 1] });
  if (ident.length) {
    ident[0].margin = [0, 2, 0, ident[0].margin[3]];   // + 1 pt pod adresem = 3 pt
    ident[ident.length - 1].margin = [0, ident[ident.length - 1].margin[1], 0, 3];
  }
  return c.concat(ident);
}

// Dane kontaktowe — jak w HTML: e-mail i telefon w jednej linii, a gdy się nie mieszczą, dalsze
// w następnej. Każdy adres i numer to niełamliwa całość (noWrap): pdfmake łamie linię po każdym
// łączniku, więc „…@firma-handlowa.pl" rozpadał się na „firma-" i „handlowa.pl" (zgłoszenie
// Jakuba z testów 1.9.5). Gdy „e-mail: adres" jest dłuższe niż PDF_KONTAKT_ZNAKI, etykieta
// i adres są osobnymi całościami — adres przechodzi w całości do następnej linii. Łamie się
// tylko adres dłuższy niż PDF_KONTAKT_ZNAKI: niełamliwy wyszedłby poza kolumnę (linia bloku
// mieści ok. 77 zwykłych znaków przy 7 pt; wielkie litery, m, w i @ liczone jak 1,4 znaku).
// [] gdy brak.
const PDF_KONTAKT_ZNAKI = 70;
const pdfDlugoscKontaktu = s => [...s].reduce((a, z) => a + (/[A-Z@mw]/.test(z) ? 1.4 : 1), 0);
function pdfPodmiotKontakt(kontakty) {
  const grupy = [];
  for (const kontakt of (kontakty || [])) {
    if (kontakt.emaile.length > 0) grupy.push([t('e-mail'), kontakt.emaile]);
    if (kontakt.telefony.length > 0) grupy.push([t('tel.'), kontakt.telefony]);
  }
  const czesci = [];   // napisy do złożenia w linię; między nimi miejsce łamania
  grupy.forEach(([etykieta, wartosci], gi) => wartosci.forEach((w, i) => {
    // przecinek po wartości w grupie, „ •" po ostatniej (poza ostatnią grupą) — znak zostaje na końcu linii
    const tekst = w + (i < wartosci.length - 1 ? ',' : gi < grupy.length - 1 ? ' •' : '');
    if (i) czesci.push(tekst);
    else if (pdfDlugoscKontaktu(`${etykieta}: ${tekst}`) <= PDF_KONTAKT_ZNAKI) czesci.push(`${etykieta}: ${tekst}`);
    else czesci.push(`${etykieta}:`, tekst);
  }));
  if (!czesci.length) return [];
  const text = czesci.flatMap((c, i) => {
    const czesc = pdfDlugoscKontaktu(c) <= PDF_KONTAKT_ZNAKI ? { text: c, noWrap: true } : { text: c };
    return i ? [{ text: ' ' }, czesc] : [czesc];
  });
  return [{ text, margin: [0, 1, 0, 0], fontSize: 7 }];
}

function pdfPodmiotAdresKoresp(adresKoresp) {
  return adresKoresp ? [{ text: `${t('Adres koresp.')}: ${adresZGln(adresKoresp)}`, margin: [0, 2, 0, 1], fontSize: 7 }] : [];
}

function pdfRenderPodmiot(data, tytul) {
  if (!data) return [];
  let content = [pdfSectionHeader(tytul, 0), ...pdfPodmiotGora(data), ...pdfPodmiotKontakt(data.kontakty), ...pdfPodmiotAdresKoresp(data.adresKoresp)];

  let gridItems = [];
  if (data.nrEORI) gridItems.push({ text: `EORI: ${data.nrEORI}`, fontSize: 7 });
  if (data.adres?.gln) gridItems.push({ text: `GLN: ${data.adres.gln}`, fontSize: 7 });
  if (data.nrKlienta) gridItems.push({ text: `${t('Nr klienta')}: ${data.nrKlienta}`, fontSize: 7 });
  if (data.idNabywcy) gridItems.push({ text: `${t('ID nabywcy')}: ${data.idNabywcy}`, fontSize: 7 });
  if (data.idWew) gridItems.push({ text: `${t('ID wewn.')}: ${data.idWew}`, fontSize: 7 });
  // JST i GV tylko przy „tak" — jak w HTML (wartości oznaczającej brak nie pokazujemy)
  if (data.jst === "1") gridItems.push({ text: `JST: ${t('jednostka podrzędna')}`, fontSize: 7 });
  if (data.gv === "1") gridItems.push({ text: `GV: ${t('członek grupy VAT')}`, fontSize: 7 });
  if (data.status) gridItems.push({ text: `${t('Status')}: ${t(taxpayerStatusMap[data.status]) || data.status}`, fontSize: 7 });

  if (gridItems.length > 0) {
    content.push(pdfCreateGrid(gridItems, 3));
  }

  return content;
}

// Blok podmiotu z danymi sprzed korekty — Podmiot1K przy sprzedawcy, Podmiot2K przy nabywcy
function pdfRenderPodmiotZKorekta(przed, po, tytul) {
  let content = [pdfSectionHeader(tytul, 0)];
  content.push({ text: tUpper('Przed korektą'), fontSize: 8, color: '#7f8c8d', margin: [0, 0, 0, 1] });
  content.push(...pdfRenderPodmiot(przed, '').slice(1));
  content.push({ text: tUpper('Po korekcie'), fontSize: 8, color: '#27ae60', margin: [0, 3, 0, 1] });
  content.push(...pdfRenderPodmiot(po, '').slice(1));
  return content;
}

// Układ jak w bloku sprzedawcy i nabywcy — jak w HTML (renderPodmiotUpowaznionyHTML)
function pdfRenderPodmiotUpowazniony(puData) {
  if (!puData) return null;

  let content = [pdfSectionHeader(tUpper('Podmiot upoważniony')), ...pdfPodmiotGora(puData),
    ...pdfPodmiotKontakt(puData.kontakty), ...pdfPodmiotAdresKoresp(puData.adresKoresp)];
  const dalej = [];
  if (puData.rola) dalej.push(`${t('Rola')}: ${t(authorizedRoleMap[puData.rola]) || puData.rola}`);
  if (puData.nrEORI) dalej.push(`EORI: ${puData.nrEORI}`);
  if (puData.adres?.gln) dalej.push(`GLN: ${puData.adres.gln}`);
  dalej.forEach((d, i) => content.push({ text: d, margin: [0, i ? 0 : 2, 0, 1], fontSize: 7 }));

  return { stack: content, margin: [0, 0, 0, 1] };
}

// przed — dane tego podmiotu z faktury korygowanej (sparujPodmiot2K w renderer.js)
function pdfRenderPodmiot3(p3Data, przed) {
  if (!p3Data) return null;

  // Rola w nagłówku bloku (naglowekPodmiotu3 — wspólne z HTML), nie na dole
  let content = [pdfSectionHeader(naglowekPodmiotu3(p3Data), 0)];
  if (przed) {
    content.push({ text: tUpper('Przed korektą'), fontSize: 8, color: '#7f8c8d', margin: [0, 0, 0, 1] });
    content.push(...pdfRenderPodmiot(przed, '').slice(1));
    content.push({ text: tUpper('Po korekcie'), fontSize: 8, color: '#27ae60', margin: [0, 3, 0, 1] });
  }

  // Układ jak w bloku sprzedawcy i nabywcy (pdfRenderPodmiot); ID wewnętrzne przy NIP
  content.push(...pdfPodmiotGora(p3Data));
  if (p3Data.idWew) content.push({ text: `${t('ID wewn.')}: ${p3Data.idWew}`, margin: [0, 0, 0, 1] });
  content.push(...pdfPodmiotKontakt(p3Data.kontakty), ...pdfPodmiotAdresKoresp(p3Data.adresKoresp));

  // Przy „innej" roli jej opis z XML (OpisRoli) — reszta ról stoi w nagłówku
  if (!roleMap[p3Data.rola] && p3Data.opisRoli) content.push({ text: `${t('Rola')}: ${p3Data.opisRoli}`, margin: [0, 2, 0, 1] });

  let gridItems = [];
  if (p3Data.nrEORI) gridItems.push({ text: `EORI: ${p3Data.nrEORI}`, fontSize: 7 });
  if (p3Data.adres?.gln) gridItems.push({ text: `GLN: ${p3Data.adres.gln}`, fontSize: 7 });
  if (p3Data.nrKlienta) gridItems.push({ text: `${t('Nr klienta')}: ${p3Data.nrKlienta}`, fontSize: 7 });
  if (p3Data.idNabywcy) gridItems.push({ text: `${t('ID nabywcy')}: ${p3Data.idNabywcy}`, fontSize: 7 });

  if (gridItems.length > 0) {
    content.push(pdfCreateGrid(gridItems, 3));
  }

  return { stack: content, margin: [0, 0, 0, 3] };
}

// Dane nabywców sprzed korekty bez pary (sparujPodmiot2K) — blok w kolumnie nabywcy, jak
// w HTML (v1.9.2; do v1.9.1 osobna sekcja na dole). Dane sprzedawcy sprzed korekty
// (Podmiot1K) stoją od v1.9.2 w bloku sprzedawcy (pdfRenderPodmiotZKorekta).
function pdfRenderPodmiot2KFull(p2kFullArray) {
  if (!p2kFullArray || p2kFullArray.length === 0) return null;
  const content = [pdfSectionHeader(tUpper('Dane nabywców przed korektą'), 0)];
  for (const p2k of p2kFullArray) {
    content.push({ text: tUpper('Przed korektą'), fontSize: 8, color: '#7f8c8d', margin: [0, 2, 0, 1] });
    content.push(...pdfRenderPodmiot(p2k, '').slice(1));
  }
  return content;
}

// Strony transakcji — bloki w dwóch kolumnach według roli, jak w HTML (stronyFaHTML).
// Przy więcej niż dwóch blokach ramka może przejść na następną stronę (Podmiot3 bywa do 100).
function pdfStrony(lewe, prawe) {
  const kolumna = bloki => bloki.map((b, i) => ({ stack: Array.isArray(b) ? b : [b], margin: [0, i ? 6 : 0, 0, 0] }));   // do v1.9.4 8 pt
  return pdfTwoBox(kolumna(lewe), kolumna(prawe), lewe.length + prawe.length > 2);
}

// Sekcja „Adnotacje" — jak w HTML (adnotacjeHTML, lista adnotacjeFaktury): każda adnotacja
// w osobnej linii, na niebiesko, bez ramki i tła (w 1.9.2 i 1.9.3 pasek pod nagłówkiem
// w niebieskiej ramce). null = sekcji nie ma.
function pdfAdnotacje(a) {
  const o = adnotacjeFaktury(a);
  if (!o.length) return null;
  return [pdfSectionHeader(tUpper('Adnotacje')), { stack: o.map(x => ({ text: x, color: '#1a5276', margin: [0, 0, 0, 1] })) }];
}

// Podsumowanie — tabela VAT, pod nią kwota należności tej samej szerokości, bez ramki, jak
// w HTML (podsumowanieHTML; treść kwoty wspólna — kwotaNaleznosci). Ostatni wiersz wyróżniony.
function pdfPodsumowanie(faData, platnosc, rozliczenie) {
  const maTabele = hasVatSummaryData(faData);
  const k = kwotaNaleznosci(faData, platnosc, rozliczenie, true);
  if (!maTabele && !k) return null;
  const kolumna = maTabele ? [pdfVatSummary(faData)] : [];
  if (k) {
    kolumna.push({
      table: {
        widths: ['*', 'auto'],
        body: k.wiersze.map((w, i) => {
          // wyróżniony wiersz: etykieta mniejsza (bywa długa — „Korekta kwoty zapłaty (zaliczki)…"),
          // kwota dużym krojem i zawsze w jednej linii
          const glowny = i === k.wiersze.length - 1;
          const etykieta = glowny ? { fontSize: 9, bold: true, color: '#1a5276' } : { fontSize: 8, color: '#2c3e50' };
          const kwota = glowny ? { fontSize: 12, bold: true, color: '#1a5276', noWrap: true } : { fontSize: 8, color: '#2c3e50', noWrap: true };
          return [Object.assign({ text: w.etykieta }, etykieta), Object.assign({ text: w.kwota, alignment: 'right', preserveWhiteSpace: true }, kwota)];
        })
      },
      layout: { hLineWidth: () => 0, vLineWidth: () => 0, paddingLeft: () => 5, paddingRight: () => 5, paddingTop: () => 1, paddingBottom: () => 1 },
      margin: [0, 4, 0, 0]
    });
    if (k.stan.length) kolumna.push({ text: k.stan.join('  ·  '), fontSize: 7.5, color: '#555555', alignment: 'right', margin: [0, 2, 5, 0] });
  }
  const zPln = vatSummaryHasPln(faData);
  const zapas = pdfZapasNaKwoty(Object.values(faData.vatSummary), zPln ? 4 : 3);
  // Z kolumną "VAT w PLN" tabela ma pięć kolumn — przy 45% szerokości kolumna z nazwą
  // kategorii zostałaby ściśnięta do kilku znaków.
  return {
    columns: [
      { width: '*', text: '' },
      { width: Math.min(545, 545 * (zPln ? 0.58 : 0.45) + zapas), stack: kolumna }
    ],
    unbreakable: true,
    margin: [0, 0, 0, 10]   // do v1.9.4 12 pt
  };
}

// null = sekcji „Płatność" nie ma (v1.9.2). Od v1.9.3 pary wspólne z HTML (platnoscPary).
function pdfRenderPaymentInfo(p) {
  const pary = platnoscPary(p, true);
  // Klikalny tylko zwykły adres http(s) — jak w HTML
  if (p && p.linkDoPlatnosci) {
    const link = { text: p.linkDoPlatnosci, fontSize: 7 };
    if (isHttpUrl(p.linkDoPlatnosci)) Object.assign(link, { link: p.linkDoPlatnosci, color: '#3498db', decoration: 'underline' });
    pary.push([t('Link do płatności'), { pdf: link }]);
  }
  return pdfKv(pary);
}

// Sumy i „Do zapłaty" tylko, gdy nie ma ich w bloku kwoty (rozliczeniePary, decyzja D1).
function pdfRenderRozliczenie(r, zSumami = true) {
  const kv = pdfKv(rozliczeniePary(r, zSumami, true));
  return kv ? { stack: [pdfSectionHeader(tUpper('Rozliczenie')), kv], margin: [0, 0, 0, 1] } : null;
}

function pdfRenderZaliczkaCzesciowa(zaliczkiData) {
  const kv = pdfKv(zaliczkiCzesciowePary(zaliczkiData, true));
  return kv ? { stack: [pdfSectionHeader(tUpper('Zaliczki częściowe')), kv], margin: [0, 0, 0, 4] } : null;
}

// Pary etykieta–wartość: szara etykieta (bez łamania), wartość w drugiej kolumnie — wyrównane
// jak tabulator. Od v1.9.3 jeden styl we wszystkich sekcjach (decyzja Jakuba D2; do v1.9.2
// etykiety tu były pogrubione, a w „Dane faktury" / „Płatność" — szare).
function pdfKvTable(rows) {
  return {
    table: {
      widths: ['auto', '*'],
      body: rows.map(([label, value]) => [
        // bardzo długa etykieta (klucz z XML ma do 256 znaków) może się złamać (v1.9.8)
        { text: label, color: '#555555', noWrap: String(label).length <= 45 },
        typeof value === 'string' ? { text: value } : value
      ])
    },
    layout: {
      hLineWidth: () => 0,
      vLineWidth: () => 0,
      paddingLeft: () => 0,
      paddingRight: (i) => i === 0 ? 10 : 0,
      paddingTop: () => 1,
      paddingBottom: () => 1
    }
  };
}

// Wartość pary z renderer.js (kvWartoscHTML): tekst, lista linii, { tekst, dopisek, mocno }
// albo { pdf } — gotowy węzeł pdfmake (np. link do płatności).
function pdfKvWartosc(v) {
  if (Array.isArray(v)) return { text: v.join('\n') };
  if (v && typeof v === 'object') {
    if (v.pdf) return v.pdf;
    const dopisek = [].concat(v.dopisek || []).filter(Boolean);
    const tekst = { text: v.tekst || '', bold: !!v.mocno };
    return dopisek.length ? { stack: [tekst, { text: dopisek.join('\n'), fontSize: 7, color: '#555555' }] } : tekst;
  }
  return { text: v == null ? '' : String(v) };
}

// Pary wspólne z HTML (…Pary w renderer.js); null, gdy pusto.
function pdfKv(pary) {
  if (!pary || pary.length === 0) return null;
  return pdfKvTable(pary.map(([e, v]) => [e + ':', pdfKvWartosc(v)]));
}

// Podtytuł w sekcji (transport, pojazd, informacje ogólne) — odpowiednik <h3> w HTML.
function pdfPodtytul(tekst) {
  return { text: tekst, bold: true, fontSize: 8.5, color: '#2c3e50', margin: [0, 4, 0, 2] };
}

function pdfRenderWarunkiTransakcji(w) {
  if (!w) return null;
  const content = [pdfSectionHeader(tUpper('Warunki transakcji'))];
  const kv = pdfKv(warunkiTransakcjiPary(w));
  if (kv) content.push(kv);
  // Transport — pary wspólne z HTML (transportBlok), każde pole w osobnej linii (v1.9.3)
  const transporty = w.transporty || [];
  transporty.forEach((tr, i) => {
    const b = transportBlok(tr, i + 1, transporty.length, true);
    content.push(pdfPodtytul(b.tytul));
    const kvT = pdfKv(b.pary);
    if (kvT) content.push(kvT);
  });
  return content.length > 1 ? { stack: content, margin: [0, 0, 0, 4] } : null;
}

function pdfRenderNoweSrodki(a) {
  if (!a?.noweSrodkiTransportu) return null;
  const nst = a.noweSrodkiTransportu;
  // P_22N („brak wewnątrzwspólnotowej dostawy nowych środków transportu") — nie pokazujemy
  if (nst.p22n) return null;
  const content = [pdfSectionHeader(tUpper('Nowe środki transportu'))];
  if (nst.p42_5) content.push(pdfKv([[t('Art. 42 ust. 5'), t('Tak')]]));
  nst.pojazdy.forEach((pojazd, i) => {
    content.push(pdfPodtytul(t('Nowy środek transportu') + (nst.pojazdy.length > 1 ? ' ' + (i + 1) : '')));
    const kv = pdfKv(pojazdPary(pojazd));
    if (kv) content.push(kv);
  });
  return { stack: content, margin: [0, 0, 0, 4] };
}

// Nagłówek PDF — rodzaj i numer po lewej, data wystawienia z miejscem po prawej, pod linią
// numer KSeF; treść wspólna z HTML (dataWystawieniaPara, naglowekMeta, numerKSeFZPliku
// w renderer.js), FA(3) i RR. Data sprzedaży i waluta od v1.9.5 w „Dane faktury"
// (pdfDanePlatnosc); w 1.9.2–1.9.4 stały w prawej kolumnie nagłówka.
function pdfNaglowekTytul(d) {
  const [eWyst, wWyst] = dataWystawieniaPara(d);
  return {
    columns: [
      { width: '*', stack: [
        { text: d.rodzajDisplay.toUpperCase() + (d.nrFaktury ? ' ' + t('nr') : ''), fontSize: 12, color: '#1a5276', bold: true, margin: [0, 0, 0, 1] },
        { text: d.nrFaktury || t('(brak numeru)'), fontSize: 14, bold: true, color: '#1a5276' },
        { text: t('Wizualizacja faktury ustrukturyzowanej XML'), fontSize: 7, color: '#95a5a6', margin: [0, 2, 0, 0] }
      ] },
      { width: 'auto', text: `${eWyst}: ${wWyst}`, fontSize: 8, color: '#2c3e50', alignment: 'right' }
    ],
    columnGap: 12,
    margin: [0, 0, 0, 3]
  };
}

function pdfNaglowekMeta(fileName, naglowekData) {
  const nr = numerKSeFZPliku(fileName);
  const ksef = !nr.numer
    ? [{ text: nr.tekst, fontSize: 8.5, color: '#2c3e50' }]
    : [{ text: `${t('Nr KSeF')}: `, fontSize: 8.5, color: '#2c3e50' }, { text: nr.numer, fontSize: 8.5, bold: true, color: '#2c3e50' }]
        .concat(nr.poprawny ? [] : [{ text: ` (${t('błędna suma kontrolna')})`, fontSize: 8.5, color: '#c0392b' }]);
  const meta = naglowekMeta(naglowekData).map(m => ({ text: '  ·  ' + m, fontSize: 7, color: '#95a5a6' }));
  return { text: ksef.concat(meta), margin: [0, 0, 0, 10] };   // do v1.9.4 12 pt
}

// „Dane faktury" po lewej, „Płatność" po prawej — w kolumnach stron transakcji, jak w HTML
// (danePlatnoscHTML w renderer.js — dlaczego). platnoscPdf — pdfRenderPaymentInfo /
// pdfRenderRRPaymentInfo; bez niego prawa kolumna zostaje pusta (bez linii działowej).
function pdfDanePlatnosc(d, platnoscPdf) {
  const box = pdfTwoBox([pdfSectionHeader(tUpper('Dane faktury')), pdfKv(daneFakturyWiersze(d))],
    platnoscPdf ? [pdfSectionHeader(tUpper('Płatność')), platnoscPdf] : [{ text: '' }]);
  if (!platnoscPdf) box.layout.vLineWidth = () => 0;
  return box;
}

// Korekta i faktury zaliczkowe — listy wspólne z HTML (daneKorygowanejWiersze,
// fakturyZaliczkoweLinie), na całą szerokość; null = sekcji nie ma.
function pdfDaneKorygowanej(d) {
  const kv = pdfKv(daneKorygowanejWiersze(d));
  return kv ? [pdfSectionHeader(tUpper('Dane faktury korygowanej')), kv] : null;
}

function pdfFakturyZaliczkowe(d) {
  const linie = fakturyZaliczkoweLinie(d);
  return linie.length ? [pdfSectionHeader(tUpper('Faktury zaliczkowe')), { stack: linie.map(l => ({ text: l, margin: [0, 0, 0, 1] })) }] : null;
}

// Waluta stoi od v1.9.2 tylko w nagłówku, status sprzedawcy tylko w jego bloku — jak w HTML.
// null = sekcji nie ma.
function pdfRenderDodatkoweInformacje(faData) {
  let content = [pdfSectionHeader(tUpper('Dodatkowe informacje'))];
  const kv = pdfKv(dodatkoweInformacjePary(faData, true));   // pary wspólne z HTML (v1.9.3)
  if (kv) content.push(kv);

  // === NOWA WERSJA: Dodatkowe opisy (klucz-wartość) dla PDF ===
  if (faData.dodatkoweOpisy && faData.dodatkoweOpisy.length > 0) {

    // Opisy bez wiersza - grid jak dotychczas
    const opisyBezWiersza = faData.dodatkoweOpisy.filter(o => !o.nrWiersza);
    if (opisyBezWiersza.length > 0) {
      content.push(pdfPodtytul(t('Informacje ogólne')));
      content.push(pdfKv(opisyBezWiersza.map(o => [o.klucz, o.wartosc])));
    }

    // Opisy związane z wierszami - ZBIORCZA TABELA
    const opisyWedlugWiersza = new Map();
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

	if (opisyWedlugWiersza.size > 0) {
	  content.push(pdfPodtytul(t('Dodatkowe informacje dla wierszy')));   // jak <h3> w HTML

	  const sortedWiersze = Array.from(opisyWedlugWiersza.keys()).sort((a, b) => parseInt(a) - parseInt(b));
	  const sortedKlucze = Array.from(wszystkieKlucze).sort();

	  // Dostosuj rozmiar czcionki do liczby kolumn
	  const fontSize = sortedKlucze.length > 8 ? 6 : (sortedKlucze.length > 5 ? 7 : 8);

	  // Przygotuj dane dla tabeli
	  const tableBody = [];

	  // Nagłówek
	  const headerRow = [{ text: t('Nr wiersza'), style: 'tableHeader' }];
	  for (let klucz of sortedKlucze) {
		headerRow.push({ text: klucz, style: 'tableHeader' });
	  }
	  tableBody.push(headerRow);

	  // Wiersze danych
	  for (let nr of sortedWiersze) {
		// Grupuj wartości dla tego samego klucza
		const opisyMap = new Map();
		for (let o of opisyWedlugWiersza.get(nr)) {
		  if (!opisyMap.has(o.klucz)) {
			opisyMap.set(o.klucz, []);
		  }
		  opisyMap.get(o.klucz).push(o.wartosc);
		}

		const row = [{ text: nr.toString(), alignment: 'center' }];

		for (let klucz of sortedKlucze) {
		  const wartosci = opisyMap.get(klucz);
		  let wyswietlanaWartosc = '—';

		  if (wartosci) {
			if (wartosci.length === 1) {
			  wyswietlanaWartosc = wartosci[0];
			} else {
			  // Dla PDF używamy zwykłego tekstu, nie HTML
			  wyswietlanaWartosc = wartosci.join(', ');
			}
		  }

		  row.push({ text: wyswietlanaWartosc, fontSize: fontSize });
		}

		tableBody.push(row);
	  }

	  // Określ szerokości kolumn
	  const widths = ['auto', ...Array(sortedKlucze.length).fill('*')];

	  content.push({
		table: {
		  widths: widths,
		  body: tableBody
		},
		layout: 'lightHorizontalLines',
		margin: [0, 0, 0, 4],
		fontSize: fontSize
	  });

	  // Dodaj notkę jeśli dużo kolumn
	  if (sortedKlucze.length > 8) {
		content.push({ text: t('Tabela może być szeroka - w razie potrzeby przewiń w PDF.'), fontSize: 6, color: '#666666', margin: [0, 0, 0, 1] });
	  }
	}
  }

  if (content.length === 1) return null;   // sam nagłówek sekcji
  return { stack: content, margin: [0, 0, 0, 3] };
}

// Tabela załącznika ma do 20 kolumn, a pdfmake kolumn nie zwęża poniżej najdłuższego słowa: do
// v1.9.8 kolumny za prawą krawędzią strony przepadały. Szeroka dostaje mniejsze pismo i odstępy,
// a gdy to nie wystarczy — słowa dzielone co 6 znaków.
function pdfTabelaZalacznika(body) {
  const n = body[0].length;
  const slowa = szerokoscSlow(body.map(w => w.map(k => k.text)));
  let pismo = 8, odstep = 4;
  const miesciSie = () => slowa * pismo + n * (2 * odstep + 1) <= 545;
  while (!miesciSie() && pismo > 4.5) { pismo -= 0.5; if (pismo <= 7) odstep = 2; if (pismo <= 5.5) odstep = 1; }
  if (!miesciSie()) body.forEach(w => w.forEach(k => { k.text = k.text.split(/([^\s-]{6})/).filter(Boolean); }));
  if (pismo < 8) body.forEach(w => w.forEach(k => { k.fontSize = pismo; }));   // także nagłówek (styl tableHeader)
  const tabela = {
    // nagłówek powtarza się na kolejnych stronach długiej tabeli (v1.9.9)
    table: { headerRows: 1, widths: Array(n).fill('auto'), body },
    margin: [0, 2, 0, 5]
  };
  if (odstep < 4) tabela.layout = { paddingLeft: () => odstep, paddingRight: () => odstep };
  return tabela;
}

function pdfRenderZalacznik(zalacznikData) {
  if (!zalacznikData || !zalacznikData.bloki || zalacznikData.bloki.length === 0) return null;

  let content = [pdfSectionHeader(tUpper('Załączniki'))];

  for (let blok of zalacznikData.bloki) {
    // Układ jak w HTML: nagłówek bloku jako podtytuł (<h3>), bez wcięć (v1.9.3)
    if (blok.naglowek) content.push(pdfPodtytul(blok.naglowek));

    const kvMeta = pdfKv(blok.metaDane.map(m => [m.klucz, m.wartosc]));   // jak w HTML (v1.9.3)
    if (kvMeta) content.push(kvMeta);

    for (let akapit of blok.akapity) {
      content.push({ text: akapit, margin: [0, 0, 0, 2] });
    }

    for (let tabela of blok.tabele) {
      if (tabela.opis) content.push({ text: tabela.opis, bold: true, margin: [0, 3, 0, 2] });

      // Metadane tabeli (TMetaDane) — jak w HTML
      const kvTab = pdfKv(tabela.metaDane.map(m => [m.klucz, m.wartosc]));
      if (kvTab) content.push(kvTab);

      if (tabela.kolumny.length > 0 && tabela.wiersze.length > 0) {
        const tableBody = [];

        // Nagłówek
        const naglowekRow = tabela.kolumny.map(kol => ({ text: kol.nazwa || '', style: 'tableHeader' }));
        tableBody.push(naglowekRow);

        // Dane
        for (let wiersz of tabela.wiersze) {
          const row = [];
          for (let i = 0; i < tabela.kolumny.length; i++) {
            const k = komorkaZalacznika(wiersz[i], (tabela.kolumny[i] || {}).typ);   // jak w HTML
            row.push({ text: k.tekst, alignment: k.prawo ? 'right' : 'left' });
          }
          tableBody.push(row);
        }

        // Suma
        if (tabela.suma && tabela.suma.length > 0) {
          tableBody.push(tabela.kolumny.map((kol, i) => { const k = komorkaZalacznika(tabela.suma[i], kol.typ); return { text: k.tekst, bold: true, alignment: k.prawo ? 'right' : 'left' }; }));
        }

        content.push(pdfTabelaZalacznika(tableBody));
      }
    }
  }

  return { stack: content, margin: [0, 0, 0, 4] };
}

// Stopka: teksty wystawcy ze znakami końca linii z XML — jak generator rządowy (v1.9.3;
// w v1.9.1 zwijaliśmy je do jednej linii, decyzja Jakuba: pokazujemy oryginał), potem dane
// rejestrowe parami (rejestryPary — wspólne z HTML).
function pdfRenderFooter(stopkaData) {
  if (!stopkaData) return null;

  let content = [pdfSectionHeader(tUpper('Stopka faktury'))];

  for (const info of (stopkaData.informacje || [])) {
    if (info.stopkaFaktury) content.push({ text: info.stopkaFaktury, margin: [0, 0, 0, 2] });
  }
  for (const rej of (stopkaData.rejestry || [])) {
    const kv = pdfKv(rejestryPary(rej));
    if (kv) content.push(kv);
  }

  return { stack: content, margin: [0, 0, 0, 4] };
}

function pdfCreateGrid(items, columns = 3) {
  if (!items || items.length === 0) return null;

  const rows = [];
  for (let i = 0; i < items.length; i += columns) {
    const row = items.slice(i, i + columns);
    while (row.length < columns) row.push({ text: '' });
    rows.push(row);
  }

  // Pierwsza kolumna bez wewnętrznego marginesu — dane zaczynają się równo z NIP-em i adresem
  // nad nimi (do v1.9.5 2 pt w prawo: zgłoszenie Jakuba, „jakby niewidzialne obramowanie")
  return {
    table: { widths: Array(columns).fill('*'), body: rows },
    layout: { hLineWidth: () => 0, vLineWidth: () => 0, paddingLeft: i => i ? 4 : 0, paddingRight: () => 0, paddingTop: () => 1, paddingBottom: () => 1 }
  };
}

// Kolumna z kodem QR weryfikacji i numerem KSeF pod spodem — FA(3) i RR (wymóg MF).
// pdfmake rysuje kod w całych punktach na moduł (floor(fit / liczba modułów)), więc kod
// bywa mniejszy niż `fit`; kolumna ma stałą szerokość, a kod i podpis są w niej
// wyśrodkowane. Numer w dwóch liniach (podpisKoduQR) — w jednej był szerszy od kodu
// i kod uciekał w lewo (zgłoszenie Jakuba z testów 1.9.1).
function pdfKodQR(qrUrl) {
  return {
    width: 110,
    stack: [
      { qr: qrUrl, fit: 110, alignment: 'center' },
      { text: podpisKoduQR(currentFileName), fontSize: 6.5, alignment: 'center', margin: [0, 3, 0, 0] }
    ]
  };
}

function pdfSectionHeader(title, topMargin) {
  if (topMargin === undefined) topMargin = 0;
  if (!title) return { text: '', margin: [0, topMargin, 0, 0] };
  return {
    stack: [
      { text: title, bold: true, fontSize: 9, color: '#1a5276', margin: [0, topMargin, 0, 2] },
      { canvas: [{ type: 'line', x1: 0, y1: 0, x2: 150, y2: 0, lineWidth: 0.5, lineColor: '#1a5276' }], margin: [0, 0, 0, 3] }
    ]
  };
}

// Odstęp pod każdym blokiem PDF (podmioty, dane faktury, tabele, sekcje). Do v1.9.1
// 4 pt — po zniknięciu wartości „nie" (adnotacje) faktura zrobiła się krótsza i za
// ciasna (zgłoszenie Jakuba z testów 1.9.1: „ma być skompresowane, ale mniej"), w 1.9.1–1.9.4
// 6 pt. Od v1.9.5 5 pt — po testach 1.9.5 Jakub: „można lekko skompresować faktury"; razem
// z nim mniejsze odstępy pod nagłówkiem sekcji, między blokami podmiotów i pod kwotą.
const PDF_ODSTEP = 5;

// Długie ciągi bez spacji w treści PDF (v1.9.8) — odpowiednik wstawMiejscaLamania w renderer.js.
// Tekst jako tablica kawałków: pdfmake liczy najmniejszą szerokość kolumny z najdłuższego
// kawałka, a linię i tak wypełnia do końca (kawałki jednego słowa trzyma razem).
// Węzłów z noWrap nie ruszamy. Zmienia definicję dokumentu w miejscu.
function pdfLamDlugieCiagi(n) {
  if (typeof n === 'string') {
    const kawalki = podzielDlugieCiagi(n);
    return kawalki ? { text: kawalki } : n;
  }
  if (Array.isArray(n)) {
    n.forEach((x, i) => { n[i] = pdfLamDlugieCiagi(x); });
    return n;
  }
  if (!n || typeof n !== 'object' || n.noWrap) return n;
  if (typeof n.text === 'string') {
    n.text = podzielDlugieCiagi(n.text) || n.text;
  } else if (Array.isArray(n.text)) {
    // fragmenty z własnym stylem: każdy kawałek dostaje styl swojego fragmentu
    n.text = n.text.flatMap(f => {
      const tekst = typeof f === 'string' ? f : (f && !f.noWrap && typeof f.text === 'string' ? f.text : null);
      const kawalki = tekst === null ? null : podzielDlugieCiagi(tekst);
      if (!kawalki) return [f];
      return kawalki.map(k => typeof f === 'string' ? k : Object.assign({}, f, { text: k }));
    });
  }
  if (n.stack) pdfLamDlugieCiagi(n.stack);
  if (n.columns) pdfLamDlugieCiagi(n.columns);
  if (n.table) n.table.body.forEach(pdfLamDlugieCiagi);
  return n;
}

// Kolumna z kwotami w tabeli podsumowania: stała szerokość, ale nie mniejsza niż kwota w jednej
// linii (v1.9.8; do v1.9.7 sztywne 45 pt i kwoty od 10 mln łamały się na dwie linie).
function pdfKolumnaKwoty(szerokosc) {
  return { width: szerokosc, elasticWidth: true };
}

// O ile punktów poszerzyć tabelę podsumowania przy dużych kwotach, żeby kolumna z nazwą
// kategorii nie została ściśnięta. „999 999,99" (10 znaków) mieści się w stałej szerokości.
function pdfZapasNaKwoty(kwoty, ileKolumn, pktNaZnak = 4.8) {
  const najdluzsza = Math.max(...kwoty.map(k => formatPrice(k, true).length));
  return Math.max(0, najdluzsza - 10) * pktNaZnak * ileKolumn;
}

// Pismo tabeli z wieloma kolumnami liczb i kodów (v1.9.8): kwot nie łamiemy, więc gdy najdłuższe
// słowa kolumn razem nie zmieszczą się obok opisu, tabela dostaje mniejsze pismo.
// od — numer pierwszej kolumny po opisie; zwraca rozmiar podstawowy albo o 1–2 pt mniejszy.
function pdfPismoTabeli(body, od, podstawowy, odstep = 8) {
  const szerokosc = szerokoscSlow(body.map(w => w.slice(od).map(kom => kom && typeof kom === 'object' ? kom.text : kom)));
  // miejsce na te kolumny: strona bez marginesów, opisu (min. 60 pt) i odstępów (odstep na kolumnę)
  const miejsce = 545 - 60 - odstep * body[0].length;
  for (const pismo of [podstawowy, podstawowy - 1]) if (szerokosc * pismo <= miejsce) return pismo;
  return podstawowy - 2;
}

// Szacowana wysokość treści w punktach. pdfmake nie podaje wysokości przed złożeniem strony,
// a blok `unbreakable` wyższy niż strona pomija w całości, bez błędu: do v1.9.8 z PDF-a znikały
// tak długie załączniki, listy faktur korygowanych, transporty i stopki. Szacunek może być
// zgrubny, bo próg to około połowy strony (ma ok. 760 pt).
function pdfSzacujWysokosc(n, szer = 545) {
  if (n === null || n === undefined) return 0;
  if (Array.isArray(n)) return n.reduce((s, x) => s + pdfSzacujWysokosc(x, szer), 0);
  if (typeof n !== 'object') return pdfSzacujWysokosc({ text: n }, szer);
  const margines = Array.isArray(n.margin) ? n.margin[1] + n.margin[3] : 0;
  if (n.text !== undefined) {
    const napis = x => Array.isArray(x) ? x.map(napis).join('') : x && typeof x === 'object' ? napis(x.text) : String(x === null || x === undefined ? '' : x);
    const pismo = n.fontSize || 8;
    const linie = napis(n.text).split('\n').reduce((s, l) => s + Math.max(1, Math.ceil(l.length * pismo * 0.55 / szer)), 0);
    return margines + linie * pismo * 1.2;
  }
  if (n.stack) return margines + pdfSzacujWysokosc(n.stack, szer);
  const najwyzsza = komorki => Math.max(0, ...komorki.map(k => pdfSzacujWysokosc(k, szer / komorki.length)));
  if (n.columns) return margines + najwyzsza(n.columns);
  if (n.table) return margines + n.table.body.reduce((s, w) => s + najwyzsza(w) + 3, 0);
  return margines + (n.fit || 0);
}

const PDF_MAX_NIEPODZIELNY = 380;

function pdfBox(content, breakable) {
  const items = Array.isArray(content) ? content : [content];
  const box = {
    table: { widths: ['*'], body: [[{ stack: items }]] },
    layout: {
      hLineWidth: function() { return 0; },
      vLineWidth: function() { return 0; },
      paddingLeft: function() { return 0; },
      paddingRight: function() { return 0; },
      paddingTop: function() { return 2; },
      paddingBottom: function() { return 2; }
    },
    margin: [0, 0, 0, PDF_ODSTEP]
  };
  if (!breakable && pdfSzacujWysokosc(items) < PDF_MAX_NIEPODZIELNY) box.unbreakable = true;
  return box;
}

// breakable — ramka może przejść na następną stronę (strony transakcji z wieloma blokami)
function pdfTwoBox(leftContent, rightContent, breakable) {
  const left = Array.isArray(leftContent) ? leftContent : [leftContent];
  const right = Array.isArray(rightContent) ? rightContent : [rightContent];
  // Twarde 50/50 niezależnie od długości treści. Samo '*' w pdfmake potrafi
  // rozjechać kolumny, gdy jedna komórka ma szerszy/nierozdzielny tekst — wtedy
  // pdfmake jej nie zwęża i druga dostaje mniej niż połowę. Stała równa szerokość
  // wymusza podział. A4 portrait: 595.28pt − marginesy boczne (2×25) = 545.28pt;
  // −1pt na linię działową, /2 ≈ 272.14pt na kolumnę.
  const COL_W = (595.28 - 50 - 1) / 2;
  return {
    table: {
      widths: [COL_W, COL_W],
      body: [[{ stack: left }, { stack: right }]]
    },
    layout: {
      hLineWidth: function() { return 0; },
      vLineWidth: function(i) { return i === 1 ? 0.5 : 0; },
      vLineColor: function() { return '#cccccc'; },
      paddingLeft: function(i) { return i === 0 ? 0 : 10; },
      paddingRight: function(i) { return i === 0 ? 10 : 0; },
      paddingTop: function() { return 2; },
      paddingBottom: function() { return 3; }
    },
    unbreakable: !breakable && Math.max(pdfSzacujWysokosc(left, COL_W), pdfSzacujWysokosc(right, COL_W)) < PDF_MAX_NIEPODZIELNY,
    margin: [0, 0, 0, PDF_ODSTEP]
  };
}

// kol — kolumnyPozycji() z renderer.js: Indeks, EAN/GTIN i „Cena po rabacie" tylko z treścią
function pdfCreateTableBody(wiersze, rodzaj, kol, showDiffRows) {
  // Twardy \n w nagłówkach wielowyrazowych — pdfmake z 'auto' i miękkim wrapem
  // rezerwuje dużo zapasu (mierzy całość przed łamaniem). Wymuszony break sprawia,
  // że kolumna mierzy się po dłuższej z linii, nie po całym napisie.
  const header = ['#', t('Opis / GTU')]
    .concat(kol.indeks ? [t('Indeks')] : [], kol.gtin ? ['EAN/GTIN'] : [])
    .concat([t('Ilość'), t('JM'), tWrap('Cena netto', '\n')])
    .concat(kol.rabat ? [tWrap('Cena po rabacie', '\n')] : [])
    .concat([tWrap('Wart. netto', '\n'), t('VAT%'), t('VAT'), tWrap('Wart. brutto', '\n')]);
  // fontSize: 7 nadpisuje styl 'tableHeader' (8) lokalnie — tylko dla tej tabeli,
  // VAT summary i inne tabele zachowują domyślny rozmiar 8.
  const body = [header.map(h => ({ text: h, style: 'tableHeader', fontSize: 7 }))];

  if (rodzaj.startsWith("KOR")) {
    const grouped = groupCorrectionRows(wiersze);
    for (const item of grouped) {
      if (item.type === 'pair') {
        body.push(pdfRowArray(item.before, true, kol));
        body.push(pdfRowArray(item.after, false, kol));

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
          // Pusta komórka w kolumnie "Cena po rabacie" dla wiersza RÓŻNICA — analogicznie do HTML.
          const span = 1 + (kol.indeks ? 1 : 0) + (kol.gtin ? 1 : 0);
          const diffRow = [
            { text: '', alignment: 'center' },
            { text: t('RÓŻNICA'), colSpan: span }
          ];
          for (let i = 1; i < span; i++) diffRow.push({ text: '' });
          diffRow.push(
            { text: diffQty !== 0 ? fmtQty(diffQty, true) : '', alignment: 'right' },
            { text: '—', alignment: 'center' },
            { text: diffPrice !== 0 ? formatCena(diffPrice, true) : '', alignment: 'right' }
          );
          if (kol.rabat) diffRow.push({ text: '', alignment: 'right' });
          diffRow.push(
            { text: diffNet !== 0 ? formatPrice(diffNet, true) : '', alignment: 'right' },
            { text: stawkaRoznicowa, alignment: 'center' },
            { text: diffVat !== 0 ? formatPrice(diffVat, true) : '', alignment: 'right' },
            { text: diffGross !== 0 ? formatPrice(diffGross, true) : '', alignment: 'right' }
          );
          body.push(diffRow);
        }
      } else {
        body.push(pdfRowArray(item.row, item.isBefore, kol));
      }
    }
  } else {
    for (let w of wiersze) body.push(pdfRowArray(w, false, kol));
  }
  return body;
}

function pdfRowArray(w, isBefore, kol) {
  // Opis z dodatkami. fontSize 7 (zmniejszony o 1 vs domyślne 8) — żeby zmieścić kolumnę "Cena po rabacie".
  let opisFragmenty = [{ text: w.opis || '', fontSize: 7 }];
  // Dopiski — ta sama lista co w HTML (dodatkiWiersza w renderer.js)
  const dodatki = dodatkiWiersza(w, true);

  if (dodatki.length > 0) {
    opisFragmenty.push({ text: ' (' + dodatki.join(' | ') + ')', fontSize: 6, color: '#666666' });
  }

  if (isBefore) {
    opisFragmenty.push({ text: ' ' + t('(przed korektą)'), fontSize: 6, color: '#555555', italics: true });
  }

  // Cena — ta sama logika co w HTML (cenaWiersza w renderer.js): tak jak w XML,
  // przy marży cena brutto z dopiskiem
  const cena = cenaWiersza(w, true);
  const cenaText = cena.brutto ? `${cena.tekst} ${t('(brutto)')}` : cena.tekst;

  // Dla procedury marży - pokazujemy "—" zamiast 0
  let nettoText, vatText;

  if (w.czyMarza) {
    nettoText = { text: '—', alignment: 'right', fontSize: 7, color: '#666666' };
    vatText = { text: '—', alignment: 'right', fontSize: 7, color: '#666666' };
  } else {
    nettoText = { text: formatPrice(w.kwotaNetto, true), alignment: 'right', preserveWhiteSpace: true };
    vatText = { text: formatPrice(w.kwotaVat, true), alignment: 'right', preserveWhiteSpace: true };
  }

  // Komórka "Cena po rabacie": efektywna cena jednostkowa (kwotaNetto / ilość)
  // — tylko gdy wiersz rzeczywiście ma rabat; wspólne z HTML (cenaPoRabacieTekst).
  const rabatCell = { text: cenaPoRabacieTekst(w, true), alignment: 'right', preserveWhiteSpace: true };

  const row = [
    { text: w.nrWiersza || '', alignment: 'center' },
    { text: opisFragmenty }
  ];
  if (kol.indeks) row.push({ text: w.indeks || '—' });
  if (kol.gtin) row.push({ text: w.gtin || '—' });
  row.push(
    { text: fmtQty(w.iloscXml, true), alignment: 'right' },
    { text: w.jednostka || '', alignment: 'center' },
    { text: cenaText, alignment: 'right', preserveWhiteSpace: true }
  );
  if (kol.rabat) row.push(rabatCell);
  row.push(
    nettoText,
    { text: w.stawkaVatDisplay, alignment: 'center' },
    vatText,
    { text: formatPrice(w.kwotaBrutto, true), alignment: 'right', preserveWhiteSpace: true }
  );
  return row;
}

function pdfVatSummary(faData) {
  const v = faData.vatSummary;
  // Wiersze i decyzja o kolumnie "VAT w PLN" — wspólne z HTML (renderer.js)
  const fields = vatSummaryFields(v);
  const czyKolumnaW = vatSummaryHasPln(faData);
  const kwota = (x, bold) => ({ text: formatPrice(x, true), alignment: 'right', preserveWhiteSpace: true, bold: !!bold });

  const naglowek = [
    { text: t('Kategoria'), style: 'tableHeader' },
    { text: t('Netto') + walutaKolumnVat(faData), style: 'tableHeader', alignment: 'right' },
    { text: t('VAT') + walutaKolumnVat(faData), style: 'tableHeader', alignment: 'right' }
  ];
  if (czyKolumnaW) naglowek.push({ text: t('VAT w PLN'), style: 'tableHeader', alignment: 'right' });
  naglowek.push({ text: t('Brutto') + walutaKolumnVat(faData), style: 'tableHeader', alignment: 'right' });
  const body = [naglowek];

  let tn = 0, tv = 0, tw = 0;
  fields.forEach(f => {
    const wiersz = [f.l, kwota(f.n), kwota(f.v)];
    if (czyKolumnaW) wiersz.push(f.w !== 0 ? kwota(f.w) : { text: '—', alignment: 'right' });
    wiersz.push(kwota(f.n + f.v));
    body.push(wiersz);
    tn += f.n;
    tv += f.v;
    tw += f.w;
  });

  // RAZEM: netto, VAT i VAT w PLN to sumy pól; brutto to P_15 z XML.
  const p15 = parseFloat(v.p15) || 0;
  const razem = [{ text: t('RAZEM'), bold: true }, kwota(tn, true), kwota(tv, true)];
  if (czyKolumnaW) razem.push(kwota(tw, true));
  razem.push(kwota(p15, true));
  body.push(razem);

  return {
    table: {
      widths: ['*'].concat((czyKolumnaW ? [45, 45, 50, 45] : [45, 45, 45]).map(pdfKolumnaKwoty)),
      body: body
    },
    layout: {
      hLineWidth: (i, node) => (i === 0 || i === node.table.body.length) ? 0.5 : 0.3,
      vLineWidth: (i, node) => (i === 0 || i === node.table.widths.length) ? 0.5 : 0.3,
      hLineColor: () => '#aaaaaa',
      vLineColor: () => '#aaaaaa',
      paddingLeft: () => 5, paddingRight: () => 5, paddingTop: () => 2, paddingBottom: () => 2
    }
  };
}

// Walidacja spójności nagłówka (ΣP_13 + ΣP_14 vs P_15). Logika wspólna z HTML
// przez vatHeaderConsistencyCalc (renderer.js). Brak ⚠ — Roboto w pdfMake nie
// ma U+26A0 (tofu); wyróżnienie kolorem + bold.
function pdfVatHeaderConsistencyCheck(faData) {
  const mm = vatHeaderConsistencyCalc(faData);
  if (!mm) return null;

  const row = (label, value, bold) => ([
    { text: label, fontSize: 8 },
    { text: formatPrice(value, true), alignment: 'right', fontSize: 8, bold: !!bold, color: bold ? '#b9521a' : undefined }
  ]);
  const innerBody = [
    row(t('Suma netto (P_13)'), mm.net),
    row(t('Suma VAT (P_14)'), mm.vat),
    row(t('Netto + VAT'), mm.expected, true),
    row(t('Brutto zadeklarowane (P_15)'), mm.p15, true),
    row(t('Rozbieżność'), mm.diff, true)
  ];

  const inner = {
    stack: [
      { text: t('Niezgodność sum w nagłówku faktury'), bold: true, color: '#b9521a', fontSize: 10, margin: [0, 0, 0, 3] },
      { text: t('Suma wartości netto i VAT z pól P_13 / P_14 nie zgadza się z zadeklarowaną kwotą brutto (P_15)') + '.', fontSize: 8, color: '#5b3a1a', margin: [0, 0, 0, 4] },
      {
        table: { widths: ['*', 'auto'], body: innerBody },
        layout: {
          hLineWidth: (i, node) => (i === 0 || i === node.table.body.length) ? 0.5 : 0.3,
          vLineWidth: (i, node) => (i === 0 || i === node.table.widths.length) ? 0.5 : 0.3,
          hLineColor: () => '#e67e22',
          vLineColor: () => '#e67e22',
          paddingLeft: () => 5, paddingRight: () => 5, paddingTop: () => 2, paddingBottom: () => 2
        }
      },
      { text: t('KSeFeusz.pl prezentuje dane wyłącznie w formie wizualizacji oryginalnego pliku XML. W razie wątpliwości zweryfikuj dane źródłowe w pliku XML lub bezpośrednio w KSeF — wizualizator nie modyfikuje wartości z faktury.'), fontSize: 7, italics: true, color: '#6b4a22', margin: [0, 5, 0, 0] }
    ]
  };

  return {
    table: { widths: ['*'], body: [[{ stack: [inner], fillColor: '#fff8e6' }]] },
    layout: {
      hLineWidth: () => 0.8,
      vLineWidth: () => 0.8,
      hLineColor: () => '#e67e22',
      vLineColor: () => '#e67e22',
      paddingLeft: () => 8, paddingRight: () => 8, paddingTop: () => 6, paddingBottom: () => 6
    },
    unbreakable: true,
    margin: [0, 0, 0, PDF_ODSTEP]
  };
}

function pdfRenderZamowienie(zamowienieData) {
  if (!zamowienieData || !zamowienieData.wiersze || zamowienieData.wiersze.length === 0) return null;

  let content = [pdfSectionHeader(tUpper('Zamówienie/Umowa'))];

  if (zamowienieData.wartoscZamowienia) {
    content.push(pdfKv([[t('Wartość zamówienia'), formatPrice(zamowienieData.wartoscZamowienia, true)]]));
  }

  // Kolumna "VAT" tylko z P_11VatZ, lista dodatków wspólna z HTML (renderer.js)
  const kolumnaVat = zamowienieMaKwotyVat(zamowienieData);
  const kolumnaIndeks = zamowienieMaIndeks(zamowienieData);   // jak w HTML (v1.9.2)
  const naglowek = [t('Lp.'), t('Opis')].concat(kolumnaIndeks ? [t('Indeks')] : [], [t('Ilość'), t('JM'), t('Cena'), t('Netto'), t('VAT%')]);
  if (kolumnaVat) naglowek.push(t('VAT'));
  naglowek.push(t('Numer umowy/UUID'));   // UU_IDZ — bywa nośnikiem numeru zamówienia/umowy
  const tableBody = [naglowek];

  for (let w of zamowienieData.wiersze) {
    let opis = w.opis || '';
    const dodatki = zamowienieDodatki(w, true);

    if (dodatki.length > 0) {
      opis += ' (' + dodatki.join(' | ') + ')';
    }

    if (w.stanPrzed) {
      opis += ' ' + t('(przed korektą)');
    }

    const wiersz = [w.nrWiersza || '', opis].concat(kolumnaIndeks ? [w.indeks || '—'] : [], [
      fmtQty(w.ilosc, true),
      w.jednostka || '',
      formatCena(w.cenaNetto, true),
      formatPrice(w.kwotaNetto, true),
      w.stawkaVatDisplay || ''
    ]);
    if (kolumnaVat) wiersz.push(w.kwotaVatXml ? formatPrice(w.kwotaVatXml, true) : '—');
    wiersz.push(w.uuid);
    tableBody.push(wiersz);
  }

  content.push({
    fontSize: pdfPismoTabeli(tableBody, 2, 8, 16),
    table: {
      headerRows: 1,
      dontBreakRows: true,   // wiersz nie dzieli się między strony (v1.9.1)
      widths: ['auto', '*'].concat(Array(naglowek.length - 2).fill('auto')),
      body: tableBody
    },
    layout: 'lightHorizontalLines',
    margin: [0, 0, 0, 4]
  });

  return { stack: content };
}


// Oczyszcza nazwę sprzedawcy do użycia w nazwie pliku PDF:
// 1) ucina typowe formy prawne na końcu (sp. z o.o., S.A., S.C., sp.k., sp.j., sp.p., S.K.A., P.S.A. + warianty pełne)
// 2) zamienia polskie znaki diakrytyczne na ASCII (Ł→L itp.)
// 3) usuwa znaki niedozwolone w nazwach plików, spacje → _, redukuje wielokrotne _
// 4) tnie do 35 znaków przy granicy wyrazu
function sanitizeSellerName(nazwa) {
  if (!nazwa) return '';
  let n = nazwa.trim();
  // Forma prawna może być na końcu LUB w środku nazwy (np. "ROYAL PLANT S.C. Tomasz Kowalski & Anna Nowak"
  // — typowy zapis spółki cywilnej z imionami wspólników). Wszystko ZA formą prawną jest konsumowane.
  const legalFormRe = /[\s,\-]+(?:s\.\s*k\.\s*a\.?|p\.\s*s\.\s*a\.?|sp\.\s*z\s*o\.?\s*o\.?|sp\.\s*k\.?|sp\.\s*j\.?|sp\.\s*p\.?|s\.\s*a\.?|s\.\s*c\.?|spółka\s+z\s+ograniczoną\s+odpowiedzialnością|spółka\s+akcyjna|spółka\s+cywilna|spółka\s+komandytowa|spółka\s+jawna|spółka\s+partnerska|spółka\s+komandytowo[-\s]akcyjna|prosta\s+spółka\s+akcyjna)(?:[\s.,].*)?$/i;
  n = n.replace(legalFormRe, '');
  const plMap = { 'ą':'a','ć':'c','ę':'e','ł':'l','ń':'n','ó':'o','ś':'s','ź':'z','ż':'z','Ą':'A','Ć':'C','Ę':'E','Ł':'L','Ń':'N','Ó':'O','Ś':'S','Ź':'Z','Ż':'Z' };
  n = n.replace(/[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/g, ch => plMap[ch] || ch);
  n = n.replace(/[^A-Za-z0-9._\-]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
  if (n.length > 35) {
    const truncated = n.substring(0, 35);
    const lastUnderscore = truncated.lastIndexOf('_');
    n = lastUnderscore > 20 ? truncated.substring(0, lastUnderscore) : truncated;
  }
  return n;
}


function generatePdfWithPdfMake(action = 'download') {
  if (!currentXml || !currentXmlContent) {
    showError("Najpierw wczytaj plik XML");
    return;
  }

  const pdfBtn = document.getElementById("pdfBtn");
  const originalText = pdfBtn.innerHTML;

  try {
    pdfBtn.innerHTML = "⏳ Generowanie PDF...";
    pdfBtn.disabled = true;

    const parser = new DOMParser();
    const xml = parser.parseFromString(currentXmlContent, "application/xml");
    const fakturaNode = xml.getElementsByTagNameNS(ns, "Faktura")[0];
    const faNode = fakturaNode.getElementsByTagNameNS(ns, "Fa")[0];

    // Parsowanie danych
    const naglowekNode = fakturaNode.getElementsByTagNameNS(ns, "Naglowek")[0];
    const naglowekData = naglowekNode ? {
      dataWytworzenia: getText(naglowekNode, "DataWytworzeniaFa"),
      systemInfo: getText(naglowekNode, "SystemInfo")
    } : null;

    const p1Node = fakturaNode.getElementsByTagNameNS(ns, "Podmiot1")[0];
    const p2Node = fakturaNode.getElementsByTagNameNS(ns, "Podmiot2")[0];
    const p3Nodes = fakturaNode.getElementsByTagNameNS(ns, "Podmiot3");
    const puNode = fakturaNode.getElementsByTagNameNS(ns, "PodmiotUpowazniony")[0];

    const p1Data = parsePodmiot(p1Node, 'podmiot1');
    const p2Data = parsePodmiot(p2Node, 'podmiot2');
    const p3DataArray = Array.from(p3Nodes).map(node => parsePodmiot(node, 'podmiot3'));
    const puData = parsePodmiotUpowazniony(puNode);
    // Dane nabywców sprzed korekty — każdy Podmiot2K przy swoim podmiocie (jak w HTML)
    const p2kPary = sparujPodmiot2K(p2Data, p3DataArray,
      Array.from(faNode.getElementsByTagNameNS(ns, "Podmiot2K")).map(node => parsePodmiot(node, 'podmiot2')));
    const p2kData = p2kPary.dlaPodmiot2;

    const faData = parseFa(faNode);
    const platnoscData = parsePlatnosc(faNode.getElementsByTagNameNS(ns, "Platnosc")[0]);
    const rozliczenieData = parseRozliczenie(faNode.getElementsByTagNameNS(ns, "Rozliczenie")[0]);
    const adnotacjeData = parseAdnotacje(faNode.getElementsByTagNameNS(ns, "Adnotacje")[0]);
    const warunkiNode = faNode.getElementsByTagNameNS(ns, "WarunkiTransakcji")[0] || fakturaNode.getElementsByTagNameNS(ns, "WarunkiTransakcji")[0];
    const warunkiData = parseWarunkiTransakcji(warunkiNode);
    const stopkaData = parseStopka(fakturaNode.getElementsByTagNameNS(ns, "Stopka")[0]);
    const zalacznikData = parseZalacznik(fakturaNode.getElementsByTagNameNS(ns, "Zalacznik")[0]);

    const wierszeNodes = faNode.getElementsByTagNameNS(ns, "FaWiersz");
    const wierszeArray = Array.from(wierszeNodes).map(node => parseFaWiersz(node));

    const xmlHash = calculateXmlHash(currentXmlContent);
    const unknownElements = findUnknownFakturaElements(currentXml);
    const nipSprzedawcy = p1Data?.nip;

    // Definicja dokumentu
    const docDefinition = {
      pageSize: 'A4',
      pageMargins: [25, 25, 25, 25],
      defaultStyle: { font: 'Roboto', fontSize: 8 },
      header: function(currentPage, _pageCount) {
        if (currentPage === 1) return {};
        let naglowek = faData.rodzajDisplay;
        if (faData.nrFaktury) naglowek += ` ${t('nr')} ${faData.nrFaktury}`;
        return {
          columns: [
            { text: 'KSeFeusz.pl', fontSize: 7, color: '#bdc3c7', margin: [25, 12, 0, 0] },
            { text: naglowek, alignment: 'right', margin: [0, 12, 25, 0], fontSize: 7, color: '#95a5a6' }
          ]
        };
      },
      footer: function(currentPage, pageCount) {
        const pasek = {
          columns: [
            { text: `ksefeusz.pl`, fontSize: 7, color: '#bdc3c7', margin: [25, 5, 0, 0] },
            { text: t('Strona {n} z {k}', { n: currentPage, k: pageCount }), alignment: 'right', margin: [0, 5, 25, 0], fontSize: 7, color: '#515858' }
          ]
        };
        if (currentPage !== pageCount) return pasek;
        // Podpis aplikacji tylko na ostatniej stronie i w STOPCE, nie w treści:
        // jako blok treści potrafił wypchnąć kolejną stronę, na której nie było
        // już nic poza nim. Rzadkie, bo wymaga faktury kończącej się tuż przy
        // dolnej krawędzi, ale wtedy wygląda na błąd generatora.
        return {
          stack: [
            {
              text: t('Wygenerowano przez KSeFeusz.pl · Darmowy wizualizator faktur ustrukturyzowanych KSeF · Wersja {v}', { v: APP_VERSION }),
              fontSize: 6, color: '#a9b0b3', alignment: 'center', margin: [25, 2, 25, 0]
            },
            pasek
          ]
        };
      },
      content: [],
      styles: {
        header: { fontSize: 18, bold: true, color: '#1a5276' },
        subheader: { fontSize: 9, bold: true, color: '#1a5276' },
        tableHeader: { bold: true, fontSize: 8, color: '#000000', fillColor: '#e8e8e8' }
      }
    };

    // Nagłówek: rodzaj i numer (daty i waluta od v1.9.5 w „Dane faktury")
    docDefinition.content.push(pdfNaglowekTytul(faData));

    // Linia rozdzielająca + numer KSeF (czytelnie), system i data wytworzenia (drobno)
    docDefinition.content.push({
      canvas: [{ type: 'line', x1: 0, y1: 0, x2: 545, y2: 0, lineWidth: 0.5, lineColor: '#bdc3c7' }],
      margin: [0, 0, 0, 3]
    });
    docDefinition.content.push(pdfNaglowekMeta(currentFileName, naglowekData));

    // Kolejność sekcji (v1.9.2, po testach 1.9.3 i w 1.9.5) — ta sama co w HTML (render()
    // w renderer.js): strony transakcji, dane faktury i płatność obok siebie, dane faktury
    // korygowanej, faktury zaliczkowe, pozycje, zamówienie, tabela VAT, kwota, walidator,
    // rozliczenie, zaliczki częściowe, adnotacje, dodatkowe informacje, warunki transakcji,
    // nowe środki transportu, załączniki, stopka, weryfikacja.

    // Strony transakcji — kolumny według roli (stronyFaHTML w renderer.js): sprzedawca
    // (z danymi sprzed korekty), podmiot upoważniony i Podmiot3 po stronie sprzedawcy po
    // lewej; nabywca, Podmiot3 po stronie nabywcy i dane nabywców sprzed korekty bez pary po prawej
    const lewe = [faData.podmiot1K
      ? pdfRenderPodmiotZKorekta(faData.podmiot1K, p1Data, tUpper('Sprzedawca'))
      : pdfRenderPodmiot(p1Data, tUpper('Sprzedawca'))];
    const prawe = [p2kData
      ? pdfRenderPodmiotZKorekta(p2kData, p2Data, tUpper('Nabywca'))
      : pdfRenderPodmiot(p2Data, tUpper('Nabywca'))];
    const puContent = pdfRenderPodmiotUpowazniony(puData);
    if (puContent) lewe.push(puContent);
    p3DataArray.forEach((d, i) => {
      const blok = pdfRenderPodmiot3(d, p2kPary.dlaPodmiot3.get(i));
      if (blok) (podmiot3PoStronieSprzedawcy(d) ? lewe : prawe).push(blok);
    });
    const p2kBezPary = pdfRenderPodmiot2KFull(p2kPary.bezPary);
    if (p2kBezPary) prawe.push(p2kBezPary);
    docDefinition.content.push(pdfStrony(lewe, prawe));

    // Dane faktury po lewej, płatność zawsze po prawej; korekta i faktury zaliczkowe pod nimi,
    // na całą szerokość (numery KSeF), tylko z treścią
    docDefinition.content.push(pdfDanePlatnosc(faData, pdfRenderPaymentInfo(platnoscData)));
    const daneKorygowanejPdf = pdfDaneKorygowanej(faData);
    if (daneKorygowanejPdf) docDefinition.content.push(pdfBox(daneKorygowanejPdf));
    const fakturyZaliczkowePdf = pdfFakturyZaliczkowe(faData);
    if (fakturyZaliczkowePdf) docDefinition.content.push(pdfBox(fakturyZaliczkowePdf));

    // Tabela z wierszami. fontSize: 7 propaguje do komórek bez własnego fontSize
    // — czcionka mniejsza o 1 vs domyślne 8, żeby kolumna "Cena po rabacie" miała miejsce.
    const kol = kolumnyPozycji(wierszeArray);   // wspólne z HTML (renderer.js)
    // Wiersze RÓŻNICA tylko gdy suma delt zgadza się z deklaracją P_13/P_14/P_15
    // (correctionDiffRowsAllowed w renderer.js — wspólne źródło prawdy z HTML).
    const showDiffRows = correctionDiffRowsAllowed(faData, wierszeArray);
    const tableBody = pdfCreateTableBody(wierszeArray, faData.rodzaj, kol, showDiffRows);
    const colWidths = ['auto', '*'].concat(Array(tableBody[0].length - 2).fill('auto'));
    // Bez wierszy nie renderujemy tabeli — same nagłówki kolumn (analogicznie do HTML).
    if (wierszeArray.length > 0) docDefinition.content.push({
      fontSize: pdfPismoTabeli(tableBody, 2, 7),
      // dontBreakRows: wiersz nie dzieli się między strony — do v1.9.0 opis pozycji
      // potrafił zostać na jednej stronie, a kwoty przejść na następną.
      table: { headerRows: 1, dontBreakRows: true, widths: colWidths, body: tableBody },
      layout: {
        fillColor: function(rowIndex, node, _columnIndex) {
          if (rowIndex === 0) return '#e8e8e8';
          if (node.table.body[rowIndex] && node.table.body[rowIndex][1] && node.table.body[rowIndex][1].text === t('RÓŻNICA')) return '#f5f5f5';
          return (rowIndex % 2 === 0) ? '#fafafa' : null;
        },
        hLineWidth: (i, node) => (i === 0 || i === node.table.body.length) ? 0.5 : 0.3,
        vLineWidth: () => 0.3,
        hLineColor: () => '#aaaaaa',
        vLineColor: () => '#aaaaaa',
        paddingLeft: () => 4, paddingRight: () => 4, paddingTop: () => 3, paddingBottom: () => 3
      },
      margin: [0, 3, 0, 6]
    });

    // Zamówienie — treść faktury zaliczkowej (ZAL, KOR_ZAL), zaraz po pozycjach (do v1.9.1
    // pod „Dodatkowymi informacjami"); długa tabela może przejść na następną stronę
    const zamowienieData = parseZamowienie(faNode.getElementsByTagNameNS(ns, "Zamowienie")[0]);
    const zamowienieContent = zamowienieData ? pdfRenderZamowienie(zamowienieData) : null;
    if (zamowienieContent) docDefinition.content.push(pdfBox(zamowienieContent, true));

    // Podsumowanie: kwota należności po lewej, tabela VAT po prawej. Bez danych (brak P_13/P_14,
    // P_15 = 0) pomijamy — hasVatSummaryData w renderer.js, wspólne źródło prawdy z HTML.
    const podsumowanie = pdfPodsumowanie(faData, platnoscData, rozliczenieData);
    if (podsumowanie) docDefinition.content.push(podsumowanie);

    // Walidacja spójności nagłówka ΣP_13+ΣP_14 vs P_15 (tylko przy niezgodności)
    const headerCheck = pdfVatHeaderConsistencyCheck(faData);
    if (headerCheck) docDefinition.content.push(headerCheck);

    // Rozliczenie
    const rozliczenie = pdfRenderRozliczenie(rozliczenieData, !sumyRozliczeniaWKwocie(faData, rozliczenieData));
    if (rozliczenie) docDefinition.content.push(pdfBox(rozliczenie));

    // Zaliczki częściowe
    const zaliczkiContent = pdfRenderZaliczkaCzesciowa(faData.zaliczkiCzesciowe);
    if (zaliczkiContent) docDefinition.content.push(pdfBox(zaliczkiContent));

    // Adnotacje na „tak" (null = sekcji nie ma)
    const adnotacje = pdfAdnotacje(adnotacjeData);
    if (adnotacje) docDefinition.content.push(pdfBox(adnotacje));

    // Dodatkowe informacje (może być dzielona na strony)
    const dodatkoweContent = pdfRenderDodatkoweInformacje(faData);   // null = brak sekcji
    if (dodatkoweContent) docDefinition.content.push(pdfBox(dodatkoweContent, true));

    // Warunki transakcji
    const warunkiContent = pdfRenderWarunkiTransakcji(warunkiData);   // null, gdy nic do pokazania
    if (warunkiContent) docDefinition.content.push(pdfBox(warunkiContent));

    // Nowe środki transportu — tylko z danymi pojazdów (null = brak sekcji)
    const noweSrodkiContent = pdfRenderNoweSrodki(adnotacjeData);
    if (noweSrodkiContent) docDefinition.content.push(pdfBox(noweSrodkiContent));

    // Załącznik
    if (zalacznikData) docDefinition.content.push(pdfBox(pdfRenderZalacznik(zalacznikData)));

    // Stopka
    if (stopkaData) docDefinition.content.push(pdfBox(pdfRenderFooter(stopkaData)));


// QR kod
if (unknownElements.length > 0) {
  const unknownNames = unknownElements.map(el => `<${el.prefix ? el.prefix + ':' : ''}${el.localName}>`).join(', ');
  docDefinition.content.push(pdfBox([
    pdfSectionHeader(tUpper('Weryfikacja faktury w KSeF'), 0),
    { text: t('Weryfikacja niemożliwa — plik zawiera elementy spoza schematu FA(3).'), fontSize: 8, color: '#c0392b', margin: [0, 0, 0, 3] },
    { text: `${t('Nieznane elementy')}: ${unknownNames}`, fontSize: 7.5, color: '#555555' }
  ]));
} else if (nipSprzedawcy && faData.dataWystawienia) {
  const qrUrl = generateVerificationUrl(nipSprzedawcy, faData.dataWystawienia, xmlHash);
  docDefinition.content.push(pdfBox([
    pdfSectionHeader(tUpper('Weryfikacja faktury w KSeF'), 0),
    {
      columnGap: 12,
      columns: [
        pdfKodQR(qrUrl),
        {
          width: '*',
          stack: [
            { text: t('Zeskanuj kod QR lub kliknij link, aby zweryfikować fakturę w systemie KSeF Ministerstwa Finansów.'), fontSize: 8, margin: [0, 0, 0, 4] },
            { text: t('Link weryfikacyjny') + ':', fontSize: 7, color: '#888888', margin: [0, 0, 0, 1] },
            { text: qrUrl, fontSize: 6.5, decoration: 'underline', color: '#3498db', link: qrUrl, noWrap: true, margin: [0, 0, 0, 0] }
          ]
        }
      ]
    }
  ]));
}

    // Gwiazdka o zakresie tłumaczenia — tylko w języku obcym (po polsku nie ma
    // o czym informować, faktura jest w języku oryginału).
    if (currentLang !== 'pl') {
      docDefinition.content.push({
        text: '* ' + t('Tłumaczeniu podlegają jedynie statyczne elementy szablonu dokumentu (etykiety). Treść merytoryczna faktury pozostaje w języku oryginalnym.'),
        fontSize: 6.5, color: '#95a5a6', italics: true, alignment: 'center', margin: [0, 2, 0, 0]
      });
    }

    // Generowanie PDF
    const nrFakturyDoNazwy = faData.nrFaktury
      ? faData.nrFaktury.replace(/[/\\:*?"<>|]/g, '_').replace(/\s+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '')
      : currentFileName;
    const sellerForFilename = sanitizeSellerName(p1Data?.nazwa);
    const pdfFileName = sellerForFilename
      ? `${nrFakturyDoNazwy}_${sellerForFilename}.pdf`
      : `${nrFakturyDoNazwy}.pdf`;
    pdfLamDlugieCiagi(docDefinition.content);
    if (action === 'print') {
      pdfMake.createPdf(docDefinition).print();
      showSuccess("Wysłano do druku!");
    } else if (action === 'open') {
      pdfMake.createPdf(docDefinition).open();
    } else {
      pdfMake.createPdf(docDefinition).download(pdfFileName);
      showSuccess("PDF wygenerowany pomyślnie!");
    }
    return true;

  } catch (error) {
    console.error('Błąd generowania PDF:', error);
    showError('Nie udało się wygenerować PDF');
    return false;
  } finally {
    pdfBtn.innerHTML = originalText;
    pdfBtn.disabled = false;
  }
}

// ============================================================================
// WIDOK UPROSZCZONY / PEŁNY
// ============================================================================
// toggleViewMode (przełącznik „Wszystkie sekcje") usunięty w v1.9.1: wartości „nie" nie są
// już pokazywane w ogóle, więc widok uproszczony nie miał czego chować.

function toggleRowDetails(show) {
  document.getElementById('pages').classList.toggle('hide-row-details', !show);
}

// ============================================================================
// JĘZYK WIZUALIZACJI (v1.7.0)
// ============================================================================
// Pełny ponowny render, nie podmiana napisów w DOM. Powód: część etykiet
// powstaje już na etapie parsowania XML (rodzajDisplay, stawkaVatDisplay,
// gtuDisplay w core.js), więc samo przetłumaczenie widocznego tekstu zostawiłoby
// je w starym języku. PDF nie wymaga nic dodatkowego — generatePdfWithPdfMake
// parsuje XML od nowa i czyta ten sam currentLang.
function changeInvoiceLang(code) {
  setInvoiceLang(code);

  // Trzy selekty (wizualizator, szybki eksport PDF, wiele faktur) — jeden język.
  // Na mobile PDF powstaje bez podglądu, więc wybór musi być dostępny w tamtych
  // panelach; trzymamy je zsynchronizowane, żeby nie pokazywały sprzecznego stanu.
  ['invoiceLang', 'invoiceLangPdf', 'invoiceLangBatch'].forEach(id => {
    const el = document.getElementById(id);
    if (el && el.value !== code) el.value = code;
  });

  if (!currentXml || !currentXmlContent) return;

  // Faktura VAT RR jest wyłącznie po polsku (renderRR wymusza pl). Re-render
  // przy zmianie języka nic by nie zmienił, a przełącznik i tak jest wtedy ukryty.
  if (detectDocType(currentXml) === "FA_RR") return;

  // Re-render TYLKO gdy w wizualizatorze jest faktura (#pages ma zawartość). Sam PDF
  // i tak parsuje XML od nowa i czyta aktualny currentLang.
  const pagesEl = document.getElementById('pages');
  if (!pagesEl || pagesEl.children.length === 0) return;

  przerysujPodglad();
}

// Ponowny render faktury z podglądu (zmiana języka, wpisany numer KSeF). Stan przełączników,
// pozycję strony i AKTYWNY PANEL zachowujemy. render() kończy się switchTab('faktura'),
// a język zmienia się też w panelach „Eksport PDF" i „Wiele faktur" — do v1.9.0 wyrzucało
// to użytkownika do wizualizatora, gdy wisiała w nim faktura. Podgląd przerysowujemy
// w tle, żeby po powrocie był w wybranym języku.
function przerysujPodglad() {
  const rdToggle = document.getElementById('rowDetailsToggle');
  const rdWasChecked = rdToggle ? rdToggle.checked : false;
  const boksOtwarty = !!document.querySelector('#pages .payment-box.open');
  const scrollY = window.scrollY;
  const aktywny = document.querySelector('.panel.active');
  const zakladka = aktywny ? aktywny.id.replace(/^panel-/, '') : 'faktura';

  renderAny(currentXml, detectDocType(currentXml), currentFileName, currentXmlContent);

  if (rdToggle && rdWasChecked) {
    rdToggle.checked = true;
    toggleRowDetails(false);
  }
  // „Dane do przelewu" zostają rozwinięte (v1.9.7): numer KSeF wpisuje się właśnie po to,
  // żeby trafił do tytułu przelewu.
  const boksBtn = boksOtwarty && document.querySelector('#pages .payment-toggle-btn');
  if (boksBtn) togglePaymentBox(boksBtn);
  if (zakladka !== 'faktura') switchTab(zakladka);
  window.scrollTo(0, scrollY);
}

// ============================================================================
// NUMER KSeF WPISANY RĘCZNIE (v1.9.2)
// ============================================================================
// Numeru KSeF nie ma w XML — KSeF nadaje go po przyjęciu faktury — a strona nie pobierze go
// sama: API KSeF wymaga logowania, a strona weryfikacji MF nie wysyła nagłówka CORS. Gdy nie
// ma go w nazwie pliku, użytkownik wkleja go z tej strony (link pod kodem QR) w pole w belce.
// Sprawdzamy format i sumę kontrolną CRC-8 (zły numer nie wchodzi); NIP z początku numeru,
// którego nie ma wśród stron faktury, daje tylko ostrzeżenie. Pusty = powrót do nazwy pliku.
function ustawNumerKSeF(wartosc) {
  if (!currentXml) return;
  const msg = document.getElementById('ksefNumMsg');
  const komunikat = (tekst, klasa) => { if (msg) { msg.textContent = tekst; msg.className = 'ksef-num-msg' + (klasa ? ' ' + klasa : ''); } };
  const numer = String(wartosc || '').replace(/\s+/g, '').toUpperCase();
  if (numer === '') {
    numerKSeFWpisany = null;
    komunikat('');
    przerysujPodglad();
    return;
  }
  if (!/^\d{10}-\d{8}-[0-9A-F]{12}-[0-9A-F]{2}$/.test(numer)) {
    komunikat('To nie jest numer KSeF — wzór: NIP-RRRRMMDD-XXXXXXXXXXXX-XX.', 'blad');
    return;
  }
  if (!isValidKSeFNumber(numer)) {
    komunikat('Błędna suma kontrolna — sprawdź, czy numer jest przepisany bez pomyłki.', 'blad');
    return;
  }
  numerKSeFWpisany = numer;
  const nip = numer.slice(0, 10);
  const nipy = Array.from(currentXml.getElementsByTagNameNS(currentXml.documentElement.namespaceURI, 'NIP')).map(e => e.textContent.trim());
  if (nipy.includes(nip)) komunikat('Numer KSeF przyjęty — jest w podglądzie i w PDF.', 'ok');
  else komunikat(`Uwaga: NIP ${nip} z numeru nie występuje wśród stron tej faktury — sprawdź, czy to numer tej faktury.`, 'ostrzezenie');
  przerysujPodglad();
}

// ============================================================================
// ROUTER WCZYTYWANIA DOKUMENTU
// ============================================================================
// Cztery wejścia (wizualizator, panel PDF, batch, przykłady) miały wcześniej
// skopiowaną walidację namespace. Teraz każde woła loadInvoiceXml() i dostaje
// rozpoznany typ; detectDocType ustawia przy okazji globalne `ns`, więc dalsze
// parsowanie działa dla obu schematów.
function loadInvoiceXml(xmlContent) {
  if (!xmlContent.trim().startsWith('<')) {
    throw new Error("Plik nie jest dokumentem XML. Upewnij się, że wczytujesz plik .xml pobrany z KSeF.");
  }
  const xml = new DOMParser().parseFromString(xmlContent, "application/xml");
  if (xml.getElementsByTagName("parsererror").length > 0) {
    throw new Error("Plik XML jest uszkodzony lub niepoprawnie sformatowany.");
  }

  const typ = detectDocType(xml);
  if (typ === 'UPO') {
    throw new Error('To jest plik UPO, nie faktura. Użyj zakładki "Wizualizator UPO".');
  }
  if (typ !== 'FA3' && typ !== 'FA_RR') {
    throw new Error(unsupportedDocMessage(xml));
  }
  if (!xml.getElementsByTagNameNS(ns, "Faktura")[0]) {
    throw new Error("Brak elementu <Faktura> w dokumencie. Plik może być niekompletny.");
  }
  return { xml, typ };
}

// Renderuje wczytany dokument właściwym torem.
function renderAny(xml, typ, fileName, xmlContent) {
  if (typ === 'FA_RR') renderRR(xml, fileName, xmlContent);
  else render(xml, fileName, xmlContent);
}

// Przełącznik języka nie ma zastosowania do faktur VAT RR — dokument jest
// wyłącznie krajowy i renderRR/generateRRPdf wymuszają polski. Chowamy go,
// zamiast zostawiać kontrolkę, która nic nie robi.
function applyLangVisibility(typ) {
  const grupa = document.querySelector('#panel-faktura .lang-group');
  if (grupa) grupa.style.display = (typ === 'FA_RR') ? 'none' : '';
  // Świadomie NIE przestawiamy tu języka ani wartości selektów: wybór użytkownika
  // ma przetrwać obejrzenie faktury RR. Polski wymuszają renderRR i
  // generateRRPdfWithPdfMake — lokalnie, na czas jednego dokumentu.
}

// ============================================================================
// PRZYKŁADOWE FAKTURY
// ============================================================================
// Przykład na telefonie trafia do panelu „Eksport PDF", nie do wizualizatora — trzymamy go
// osobno, żeby nie nadpisać faktury z podglądu (patrz pdfZPliku).
let przykladDoPdf = null;

function loadSampleFile(url, name) {
  showLoading();
  fetch(url)
    .then(r => {
      if (!r.ok) throw new Error('Nie można pobrać pliku przykładowego.');
      return r.text();
    })
    .then(xmlContent => {
      const { xml, typ } = loadInvoiceXml(xmlContent);

      if (window.innerWidth <= 768) {
        przykladDoPdf = { xml, xmlContent, fileName: name };
        switchTab('pdf');
        window.scrollTo({ top: 0, behavior: 'smooth' });
        document.getElementById('pdfUploadArea').style.display = 'none';
        document.getElementById('pdfStatus').style.display = 'none';
        document.getElementById('pdfSampleFileName').textContent = name;
        document.getElementById('pdfSampleReady').style.display = 'block';
        hideLoading();
      } else {
        currentXml = xml;
        currentXmlContent = xmlContent;
        currentFileName = name;
        zapomnijNumerKSeF();
        applyLangVisibility(typ);
        switchTab('faktura');
        window.scrollTo({ top: 0, behavior: 'smooth' });
        renderAny(xml, typ, name, xmlContent);
      }
    })
    .catch(err => {
      hideLoading();
      showError(err.message);
    });
}

function downloadSamplePdf() {
  if (przykladDoPdf) pdfZPliku(przykladDoPdf.xml, przykladDoPdf.xmlContent, przykladDoPdf.fileName, 'download');
  clearPdfTab();
}

// PDF z pliku, który NIE jest fakturą w wizualizatorze („Eksport PDF", „Wiele faktur",
// przykład na telefonie). generateAnyPdf czyta wspólne currentXml / currentXmlContent /
// currentFileName, a te opisują fakturę w podglądzie. Podstawiamy plik tylko na czas
// jednego PDF-a i przywracamy w finally. Do v1.9.0 panele nadpisywały je na stałe:
// przycisk PDF w wizualizatorze pobierał potem PDF innej faktury niż widoczna, a zmiana
// języka podmieniała podgląd na fakturę z innego panelu.
function pdfZPliku(xml, xmlContent, fileName, action) {
  const zapis = { xml: currentXml, xmlContent: currentXmlContent, fileName: currentFileName, numer: numerKSeFWpisany };
  currentXml = xml;
  currentXmlContent = xmlContent;
  currentFileName = fileName;
  numerKSeFWpisany = null;   // numer wpisany w wizualizatorze dotyczy tylko faktury w podglądzie (v1.9.2)
  try {
    return generateAnyPdf(action);
  } finally {
    currentXml = zapis.xml;
    currentXmlContent = zapis.xmlContent;
    currentFileName = zapis.fileName;
    numerKSeFWpisany = zapis.numer;
    // detectDocType przestawia globalne `ns` (pułapka 30) — wraca do faktury z podglądu
    if (currentXml) detectDocType(currentXml);
  }
}

// ============================================================================
// OBSŁUGA ZDARZEŃ
// ============================================================================
document.getElementById("fileInput").addEventListener("change", function() {
  showLoading();
  const f = this.files[0];
  if (!f) return;

  currentFileName = f.name.replace(/\.xml$/i, "");
  const r = new FileReader();

  r.onload = function(e) {
    try {
      const xmlContent = e.target.result;
      const { xml, typ } = loadInvoiceXml(xmlContent);

      currentXml = xml;
      currentXmlContent = xmlContent;
      zapomnijNumerKSeF();
      applyLangVisibility(typ);

      renderAny(xml, typ, currentFileName, xmlContent);

    } catch (err) {
      hideLoading();
      showError(err.message);
      document.getElementById("pages").innerHTML = "";
    }
  };

  r.onerror = () => { hideLoading(); showError("Nie można odczytać pliku. Sprawdź czy plik nie jest zablokowany lub uszkodzony."); };
  r.readAsText(f);
});

document.getElementById("pdfBtn").addEventListener("click", () => generateAnyPdf('download'));

document.getElementById("fileInputPdf").addEventListener("change", function() {
  const f = this.files[0];
  if (!f) return;

  const statusDiv = document.getElementById('pdfStatus');
  const statusMsg = document.getElementById('pdfStatusMsg');
  document.getElementById('pdfUploadArea').style.display = 'none';
  statusDiv.style.display = 'block';
  statusMsg.textContent = '⏳ Generowanie PDF...';

  const fileName = f.name.replace(/\.xml$/i, "");
  const r = new FileReader();

  r.onload = function(e) {
    try {
      const xmlContent = e.target.result;
      const { xml } = loadInvoiceXml(xmlContent);

      // plik z tego panelu nie zastępuje faktury z wizualizatora (patrz pdfZPliku)
      if (!pdfZPliku(xml, xmlContent, fileName, 'download')) { clearPdfTab(); return; }

      statusMsg.textContent = '✅ PDF pobrany. Możesz wczytać kolejną fakturę.';
      setTimeout(() => clearPdfTab(), 3000);

    } catch (err) {
      showError(err.message);
      clearPdfTab();
    }
  };

  r.onerror = () => { showError("Nie można odczytać pliku. Sprawdź czy plik nie jest zablokowany lub uszkodzony."); clearPdfTab(); };
  r.readAsText(f);
});

// ============================================================================
// BATCH PDF — kolejka wielu faktur
// ============================================================================

let batchQueue = []; // { xml, xmlContent, fileName, nrFaktury, rodzajDisplay, dostawca, kwotaBrutto, kodWaluty, done }

// Kolejka może mieszać FA(3) i FA_RR — typ rozpoznajemy per plik i zapamiętujemy
// w wpisie, żeby generateBatchPdf/printBatchPdf trafiły we właściwy tor.
function parseBatchFile(xmlContent, fileName) {
  const { xml, typ } = loadInvoiceXml(xmlContent);
  const fakturaNode = xml.getElementsByTagNameNS(ns, "Faktura")[0];
  const podmiot1 = parsePodmiot(fakturaNode.getElementsByTagNameNS(ns, "Podmiot1")[0], 'podmiot1');
  const podmiot2 = parsePodmiot(fakturaNode.getElementsByTagNameNS(ns, "Podmiot2")[0], 'podmiot2');

  let nrFaktury, rodzajDisplay, kwota, kodWaluty;
  if (typ === 'FA_RR') {
    const rrData = parseFakturaRR(fakturaNode.getElementsByTagNameNS(ns, "FakturaRR")[0]);
    nrFaktury = rrData.nrFaktury || "—";
    rodzajDisplay = rrData.rodzajDisplay || "FAKTURA VAT RR";
    // Odpowiednik P_15: należność ogółem wraz z kwotą zwrotu
    kwota = rrData.naleznoscOgolem || "—";
    kodWaluty = rrData.kodWaluty || "PLN";
  } else {
    const faData = parseFa(fakturaNode.getElementsByTagNameNS(ns, "Fa")[0]);
    nrFaktury = faData.nrFaktury || "—";
    rodzajDisplay = faData.rodzajDisplay || "FAKTURA";
    kwota = faData.vatSummary ? (faData.vatSummary.p15 || "—") : "—";
    kodWaluty = faData.kodWaluty || "PLN";
  }

  return {
    xml,
    xmlContent,
    typ,
    fileName: fileName.replace(/\.xml$/i, ""),
    // Ten sam numer u innego dostawcy to inna faktura. Nabywca też się liczy: w FA_RR to on
    // wystawia fakturę i nadaje numer. Do v1.9.8 duplikat był rozpoznawany po samym numerze.
    klucz: JSON.stringify([typ, nrFaktury, ...[podmiot1, podmiot2].map(p => p ? (p.nip || p.nazwa) : '')]),
    nrFaktury: nrFaktury,
    rodzajDisplay: rodzajDisplay,
    // W FA_RR "dostawcą" jest rolnik ryczałtowy — to nadal Podmiot1
    dostawca: podmiot1 ? (podmiot1.nazwa || "—") : "—",
    kwotaBrutto: kwota,
    kodWaluty: kodWaluty,
    done: false
  };
}

function renderBatchTable() {
  const tbody = document.getElementById('batchTableBody');
  const count = document.getElementById('batchCount');

  if (batchQueue.length === 0) {
    tbody.innerHTML = '<tr><td colspan="5" class="batch-empty">Brak faktur w kolejce</td></tr>';
    count.textContent = '';
    return;
  }

  const done = batchQueue.filter(e => e.done || e.printed).length;
  count.textContent = `${done} / ${batchQueue.length} gotowych`;

  // Wpisy kolejki trzymają dane surowe (idą do PDF), więc numer, nazwa i waluta
  // z XML są escapowane dopiero tutaj, przy wstawianiu do tabeli.
  tbody.innerHTML = batchQueue.map((entry, i) => `
    <tr class="${entry.done || entry.printed ? 'batch-done' : ''}">
      <td class="batch-nr">${escHtml(entry.rodzajDisplay)} ${escHtml(entry.nrFaktury)}</td>
      <td>${escHtml(entry.dostawca)}</td>
      <td>${formatPrice(entry.kwotaBrutto)} ${escHtml(entry.kodWaluty)}</td>
      <td style="white-space:nowrap;">${
        !entry.done && !entry.printed && !entry.blad
          ? '<span class="batch-status-chip batch-status-pending">Oczekuje</span>'
          : [
              entry.done    ? '<span class="batch-status-chip batch-status-pdf"><i class="fas fa-file-pdf"></i> PDF pobrany</span>' : '',
              entry.printed ? '<span class="batch-status-chip batch-status-print"><i class="fas fa-print"></i> Wydrukowany</span>' : '',
              entry.blad    ? '<span class="batch-status-chip batch-status-error"><i class="fas fa-times-circle"></i> Błąd PDF</span>' : ''
            ].filter(Boolean).join('<br>')
      }</td>
      <td style="white-space:nowrap; display:flex; gap:6px;">
        <button type="button" class="batch-btn-pdf" data-action="batch-pdf" data-index="${i}">
          <i class="fas fa-file-pdf"></i> PDF
        </button>
        <button type="button" class="batch-btn-print" data-action="batch-print" data-index="${i}" title="Drukuj">
          <i class="fas fa-print"></i>
        </button>
        <button type="button" class="batch-btn-remove" data-action="batch-remove" data-index="${i}" title="Usuń">
          <i class="fas fa-times"></i>
        </button>
      </td>
    </tr>
  `).join('');
}

// Pozycja kolejki nie zastępuje faktury z wizualizatora (patrz pdfZPliku). Tor FA(3)
// albo FA_RR wybiera generateAnyPdf po typie dokumentu — kolejka może je mieszać.
function generateBatchPdf(index) {
  const entry = batchQueue[index];
  if (!entry) return;
  entry.blad = !pdfZPliku(entry.xml, entry.xmlContent, entry.fileName, 'download');
  if (!entry.blad) entry.done = true;
  renderBatchTable();
}

function printBatchPdf(index) {
  const entry = batchQueue[index];
  if (!entry) return;
  entry.blad = !pdfZPliku(entry.xml, entry.xmlContent, entry.fileName, 'print');
  if (!entry.blad) entry.printed = true;
  renderBatchTable();
}

let batchModalConfirmFn = null;

function confirmGenerateAll() {
  const pending = batchQueue.map((_e, i) => i).filter(i => !batchQueue[i].done);
  if (pending.length === 0) { showError("Wszystkie faktury mają już wygenerowane PDF."); return; }
  const msg = `Zostanie pobranych <strong>${pending.length} ${pending.length === 1 ? 'plik PDF' : pending.length < 5 ? 'pliki PDF' : 'plików PDF'}</strong>.<br>Przeglądarka może zapytać o zgodę na pobieranie wielu plików — zatwierdź, aby kontynuować.`;
  document.getElementById('batchModalMsg').innerHTML = msg;
  document.getElementById('batchModalTitle').textContent = 'Generowanie PDF';
  document.getElementById('batchModalConfirmBtn').textContent = 'Generuj';
  batchModalConfirmFn = () => {
    closeBatchModal();
    // Wpisy, nie numery: usunięcie pozycji w trakcie przesuwa numerację (do v1.9.8 kolejna
    // faktura była wtedy pomijana). Usunięta z listy ma indeks -1 i nic się nie dzieje.
    batchQueue.filter(e => !e.done).forEach((entry, seq) => {
      setTimeout(() => generateBatchPdf(batchQueue.indexOf(entry)), seq * 400);
    });
  };
  document.getElementById('batchModalOverlay').style.display = 'flex';
}

function confirmPrintAll() {
  const count = batchQueue.length;
  if (count === 0) { showError("Brak faktur na liście."); return; }
  const msg = `Zostanie otwartych <strong>${count} ${count === 1 ? 'okno druku' : count < 5 ? 'okna druku' : 'okien druku'}</strong>.<br>Dla każdej faktury pojawi się dialog drukowania.`;
  document.getElementById('batchModalMsg').innerHTML = msg;
  document.getElementById('batchModalTitle').textContent = 'Drukowanie faktur';
  document.getElementById('batchModalConfirmBtn').textContent = 'Drukuj';
  batchModalConfirmFn = () => {
    closeBatchModal();
    batchQueue.forEach((_, i) => {
      setTimeout(() => printBatchPdf(i), i * 600);
    });
  };
  document.getElementById('batchModalOverlay').style.display = 'flex';
}

function confirmGenerateAllYes() {
  if (batchModalConfirmFn) batchModalConfirmFn();
}

function closeBatchModal() {
  document.getElementById('batchModalOverlay').style.display = 'none';
  batchModalConfirmFn = null;
}

function removeBatchEntry(index) {
  batchQueue.splice(index, 1);
  if (batchQueue.length === 0) {
    document.getElementById('batchPanel').style.display = 'none';
    document.getElementById('batchUploadArea').style.display = 'block';
  }
  renderBatchTable();
}

function clearBatchQueue() {
  batchQueue = [];
  document.getElementById('batchPanel').style.display = 'none';
  document.getElementById('batchUploadArea').style.display = 'block';
}

document.getElementById('fileInputBatch').addEventListener('change', function() {
  const files = Array.from(this.files);
  if (!files.length) return;

  let errors = [];
  let loaded = 0;

  // Po ostatnim pliku, także odrzuconym: komunikat i lista. Komunikat zostaje dłużej,
  // bo mówi, których faktur nie ma na liście.
  const plikGotowy = () => {
    loaded++;
    if (loaded < files.length) return;
    if (errors.length) showError(errors.join('\n'), 20000);
    if (batchQueue.length > 0) {
      document.getElementById('batchUploadArea').style.display = 'none';
      document.getElementById('batchPanel').style.display = 'block';
    }
    renderBatchTable();
  };

  files.forEach(f => {
    if (!f.name.toLowerCase().endsWith('.xml')) {
      errors.push(`${f.name}: nieprawidłowy format`);
      plikGotowy();
      return;
    }
    const reader = new FileReader();
    reader.onload = function(e) {
      try {
        const entry = parseBatchFile(e.target.result, f.name);
        const duplicate = batchQueue.find(e => e.klucz === entry.klucz);
        if (duplicate) {
          errors.push(`${f.name}: faktura ${entry.nrFaktury} już jest na liście — pominięto`);
        } else {
          batchQueue.push(entry);
        }
      } catch (err) {
        errors.push(`${f.name}: ${err.message}`);
      }
      plikGotowy();
    };
    reader.onerror = function() {
      errors.push(`${f.name}: nie można odczytać pliku`);
      plikGotowy();
    };

    reader.readAsText(f);
  });

  this.value = '';
});

document.querySelectorAll('.section-btn').forEach(btn => {
  btn.addEventListener('click', function() {
    scrollToSection(this.getAttribute('data-section'));
  });
});

window.addEventListener('beforeunload', function(e) {
  const pending = batchQueue.filter(entry => !entry.done);
  if (pending.length > 0) {
    e.preventDefault();
    e.returnValue = '';
  }
});

window.addEventListener('scroll', function() {
  const scrollTopBtn = document.getElementById('scrollTop');
  if (scrollTopBtn) {
    if (window.scrollY > 400) {
      scrollTopBtn.classList.add('visible');
    } else {
      scrollTopBtn.classList.remove('visible');
    }
  }

  // Reset aktywnej sekcji gdy użytkownik jest blisko góry strony
  if (window.scrollY < 150) {
    const firstBtn = document.querySelector('.section-btn');
    if (firstBtn && !firstBtn.classList.contains('active')) {
      document.querySelectorAll('.section-btn').forEach(btn => btn.classList.remove('active'));
      firstBtn.classList.add('active');
    }
  }
});

const uploadArea = document.querySelector('.upload-area');
if (uploadArea) {
  uploadArea.addEventListener('dragover', (e) => { e.preventDefault(); uploadArea.style.borderColor = '#3498db'; uploadArea.style.background = '#f0f7ff'; });
  uploadArea.addEventListener('dragleave', (e) => { e.preventDefault(); uploadArea.style.borderColor = '#cbd5e0'; uploadArea.style.background = '#f8fafc'; });
  uploadArea.addEventListener('drop', (e) => {
    e.preventDefault(); uploadArea.style.borderColor = '#cbd5e0'; uploadArea.style.background = '#f8fafc';
    const file = e.dataTransfer.files[0];
    if (file && file.name.endsWith('.xml')) {
      document.getElementById('fileInput').files = e.dataTransfer.files;
      document.getElementById('fileInput').dispatchEvent(new Event('change'));
    } else {
      showError('Nieprawidłowy format pliku. Przeciągnij plik .xml pobrany z KSeF.');
    }
  });
}

// ============================================================================
// FA_RR — EKSPORT PDF
// ----------------------------------------------------------------------------
// Lustro renderRR() z renderer.js. Reużywa layoutowych helperów pdfmake
// (pdfSectionHeader, pdfBox, pdfTwoBox ze stałą COL_W, pdfCreateGrid, pdfKvTable,
// nagłówek/stopkę stron, sanitizeSellerName) oraz logiki wspólnej z HTML
// (rrHeaderConsistencyCalc, rrCorrectionDiffRowsAllowed, hasRRSummaryData,
// groupCorrectionRows) — dokładnie tak, jak tor FA(3).
//
// Bez i18n — etykiety nie przechodzą przez t() (patrz komentarz w renderer.js).
// ============================================================================

// Kolejność jak w FA(3) (pdfRenderPodmiot): nazwa, adres w liniach, NIP, kontakt, reszta.
// Wspólne kawałki wołają t() — renderowanie RR wymusza polski, więc napisy są polskie.
function pdfRenderRRPodmiot(data, tytul) {
  if (!data) return [];
  const content = [pdfSectionHeader(tytul, 0), ...pdfPodmiotGora(data), ...pdfPodmiotKontakt(data.kontakty), ...pdfPodmiotAdresKoresp(data.adresKoresp)];

  const gridItems = [];
  if (data.adres && data.adres.gln) gridItems.push({ text: `GLN: ${data.adres.gln}`, fontSize: 7 });
  if (data.nrKontrahenta) gridItems.push({ text: `Nr kontrahenta: ${data.nrKontrahenta}`, fontSize: 7 });
  if (data.status) gridItems.push({ text: `Status: ${taxpayerStatusMap[data.status] || data.status}`, fontSize: 7 });
  if (gridItems.length > 0) content.push(pdfCreateGrid(gridItems, 3));

  return content;
}

// Podmiot ze stanem przed korektą (Podmiot1K / Podmiot2K).
function pdfRenderRRPodmiotZKorekta(przed, po, tytul) {
  const content = [pdfSectionHeader(tytul, 0)];
  content.push({ text: 'PRZED KOREKTĄ', fontSize: 6.5, color: '#7f8c8d', margin: [0, 0, 0, 1] });
  // nazwa, adres w liniach, NIP — jak w bloku podmiotu, drobniej
  content.push(...pdfPodmiotGora(przed).map(n => Object.assign(n, { fontSize: 7.5 })));
  if (przed.adres && przed.adres.gln) content.push({ text: `GLN: ${przed.adres.gln}`, fontSize: 7.5 });
  content.push({ text: 'PO KOREKCIE', fontSize: 6.5, color: '#27ae60', margin: [0, 5, 0, 1] });
  // Stan po korekcie w pełnym zakresie — jak w HTML i jak w FA(3). Do v1.8.7 PDF
  // pokazywał tu tylko nazwę, NIP i adres; adres korespondencyjny, GLN, kontakt,
  // nr kontrahenta i status podmiotu znikały.
  content.push(...pdfRenderRRPodmiot(po, '').slice(1));
  return content;
}

// null = sekcji „Płatność" nie ma (v1.9.2). Pary wspólne z HTML (platnoscRRPary).
function pdfRenderRRPaymentInfo(pl) {
  const pary = platnoscRRPary(pl);
  // Klikalny tylko zwykły adres http(s) — jak w HTML
  if (pl && pl.linkDoPlatnosci) {
    pary.push(['Link do płatności', { pdf: isHttpUrl(pl.linkDoPlatnosci)
      ? { text: pl.linkDoPlatnosci, link: pl.linkDoPlatnosci, color: '#3498db', decoration: 'underline', fontSize: 7 }
      : { text: pl.linkDoPlatnosci, fontSize: 7 } }]);
  }
  return pdfKv(pary);
}

// Wiersz tabeli pozycji RR — 10 kolumn (lustro rrRowHTML).
function pdfRRRowArray(w, isBefore) {
  let opis = w.nazwa || '';
  const dodatki = dodatkiWierszaRR(w);   // wspólne z HTML (renderer.js)
  if (dodatki.length > 0) opis += ` (${dodatki.join(' | ')})`;
  if (isBefore) opis += ' (przed korektą)';

  return [
    { text: w.nrWiersza || '', alignment: 'center' },
    { text: opis },
    { text: w.klasa || '—' },
    { text: fmtQty(w.iloscXml, true), alignment: 'right' },
    { text: w.jednostka || '', alignment: 'center' },
    { text: formatCena(w.cenaXml, true), alignment: 'right', preserveWhiteSpace: true },
    { text: formatPrice(w.wartoscBez, true), alignment: 'right', preserveWhiteSpace: true },
    { text: w.stawkaZwrotuDisplay, alignment: 'center' },
    { text: formatPrice(w.kwotaZwrotu, true), alignment: 'right', preserveWhiteSpace: true },
    { text: formatPrice(w.wartoscZ, true), alignment: 'right', preserveWhiteSpace: true }
  ];
}

function pdfRRCreateTableBody(wiersze, jestKorekta, showDiffRows) {
  const body = [[
    { text: '#', style: 'tableHeader', alignment: 'center' },
    { text: 'Nazwa produktu / usługi', style: 'tableHeader' },
    { text: 'Klasa /\njakość', style: 'tableHeader' },
    { text: 'Ilość', style: 'tableHeader', alignment: 'right' },
    { text: 'JM', style: 'tableHeader', alignment: 'center' },
    { text: 'Cena\njedn.', style: 'tableHeader', alignment: 'right' },
    { text: 'Wartość\nbez ZZP*', style: 'tableHeader', alignment: 'right' },
    { text: 'Stawka\nZZP', style: 'tableHeader', alignment: 'center' },
    { text: 'Kwota\nZZP', style: 'tableHeader', alignment: 'right' },
    { text: 'Wartość\nz ZZP', style: 'tableHeader', alignment: 'right' }
  ]];

  if (!jestKorekta) {
    for (const w of wiersze) body.push(pdfRRRowArray(w, false));
    return body;
  }

  for (const item of groupCorrectionRows(wiersze, 'cena')) {
    if (item.type === 'pair') {
      body.push(pdfRRRowArray(item.before, true));
      body.push(pdfRRRowArray(item.after, false));

      const dQty = (parseFloat(item.after.ilosc) || 0) - (parseFloat(item.before.ilosc) || 0);
      const dPrice = (parseFloat(item.after.cena) || 0) - (parseFloat(item.before.cena) || 0);
      const dWartosc = (parseFloat(item.after.wartoscBez) || 0) - (parseFloat(item.before.wartoscBez) || 0);
      const dZwrot = (parseFloat(item.after.kwotaZwrotu) || 0) - (parseFloat(item.before.kwotaZwrotu) || 0);
      const dOgolem = (parseFloat(item.after.wartoscZ) || 0) - (parseFloat(item.before.wartoscZ) || 0);

      if (showDiffRows && (dQty !== 0 || dPrice !== 0 || dWartosc !== 0 || dZwrot !== 0 || dOgolem !== 0)) {
        // Zmiana stawki zwrotu (6,5% ↔ 7%) → "—", różnica stawek nie ma sensu liczbowego
        const stawka = (item.before.stawkaZwrotu === item.after.stawkaZwrotu)
          ? item.before.stawkaZwrotuDisplay
          : '—';
        body.push([
          { text: '' },
          { text: 'RÓŻNICA', bold: true, italics: true },
          { text: '' },
          { text: dQty !== 0 ? fmtQty(dQty, true) : '', alignment: 'right', italics: true },
          { text: '—', alignment: 'center' },
          { text: dPrice !== 0 ? formatCena(dPrice, true) : '', alignment: 'right', italics: true, preserveWhiteSpace: true },
          { text: dWartosc !== 0 ? formatPrice(dWartosc, true) : '', alignment: 'right', italics: true, preserveWhiteSpace: true },
          { text: stawka, alignment: 'center', italics: true },
          { text: dZwrot !== 0 ? formatPrice(dZwrot, true) : '', alignment: 'right', italics: true, preserveWhiteSpace: true },
          { text: dOgolem !== 0 ? formatPrice(dOgolem, true) : '', alignment: 'right', italics: true, preserveWhiteSpace: true }
        ]);
      }
    } else {
      body.push(pdfRRRowArray(item.row, item.isBefore));
    }
  }
  return body;
}

// Podsumowanie: trzy kwoty zamiast tabelki VAT wg stawek (lustro rrSummaryHTML).
function pdfRRSummary(rrData) {
  const waluta = rrData.kodWaluty || 'PLN';
  const czyKolumnaW = ['wartoscNabyciaW', 'zwrotZryczaltowanyW', 'naleznoscOgolemW']
    .some(k => (parseFloat(rrData[k]) || 0) !== 0);

  const naglowek = [
    { text: 'Pozycja', style: 'tableHeader' },
    { text: `Kwota (${waluta})`, style: 'tableHeader', alignment: 'right' }
  ];
  if (czyKolumnaW) naglowek.push({ text: 'w PLN', style: 'tableHeader', alignment: 'right' });
  const body = [naglowek];

  const wiersze = [
    { l: 'Wartość nabytych produktów rolnych lub wykonanych usług rolniczych', v: rrData.wartoscNabycia, w: rrData.wartoscNabyciaW },
    { l: 'Kwota zryczałtowanego zwrotu podatku', v: rrData.zwrotZryczaltowany, w: rrData.zwrotZryczaltowanyW },
    { l: 'Kwota należności ogółem', v: rrData.naleznoscOgolem, w: rrData.naleznoscOgolemW, sum: true }
  ];

  // „Kwota należności ogółem" wyróżniona (v1.9.2), jak w HTML — odpowiednik bloku kwoty w FA(3).
  // W korekcie dodatnie różnice z „+" (plusKorekty w renderer.js).
  const kor = rrData.rodzaj === 'KOR_VAT_RR';
  for (const r of wiersze) {
    const wyr = r.sum ? { bold: true, fontSize: 10, color: '#1a5276' } : {};
    const row = [
      Object.assign({ text: r.l }, wyr),
      Object.assign({ text: plusKorekty(r.v, kor) + formatPrice(r.v, true), alignment: 'right', preserveWhiteSpace: true }, wyr)
    ];
    if (czyKolumnaW) {
      row.push(Object.assign({
        text: (parseFloat(r.w) || 0) !== 0 ? plusKorekty(r.w, kor) + formatPrice(r.w, true) : '—',
        alignment: 'right', preserveWhiteSpace: true
      }, wyr));
    }
    body.push(row);
  }

  return {
    table: { widths: ['*'].concat((czyKolumnaW ? [55, 55] : [55]).map(pdfKolumnaKwoty)), body: body },
    layout: {
      hLineWidth: (i, node) => (i === 0 || i === node.table.body.length) ? 0.5 : 0.3,
      vLineWidth: (i, node) => (i === 0 || i === node.table.widths.length) ? 0.5 : 0.3,
      hLineColor: () => '#aaaaaa',
      vLineColor: () => '#aaaaaa',
      paddingLeft: () => 5, paddingRight: () => 5, paddingTop: () => 2, paddingBottom: () => 2
    }
  };
}

// Walidator P_11_1 + P_11_2 = P_12_1. Logika wspólna z HTML przez
// rrHeaderConsistencyCalc (renderer.js). Bez ⚠ — Roboto w pdfMake nie ma U+26A0
// (tofu); wyróżnienie kolorem + bold, jak w torze FA(3).
function pdfRRHeaderConsistencyCheck(rrData) {
  const mm = rrHeaderConsistencyCalc(rrData);
  if (!mm) return null;

  const row = (label, value, bold) => ([
    { text: label, fontSize: 8 },
    { text: formatPrice(value, true), alignment: 'right', fontSize: 8, bold: !!bold, color: bold ? '#b9521a' : undefined }
  ]);

  const inner = {
    stack: [
      { text: 'Niezgodność sum w nagłówku faktury', bold: true, color: '#b9521a', fontSize: 10, margin: [0, 0, 0, 3] },
      { text: 'Wartość nabycia powiększona o zryczałtowany zwrot podatku nie zgadza się z zadeklarowaną należnością ogółem.', fontSize: 8, color: '#5b3a1a', margin: [0, 0, 0, 4] },
      {
        table: {
          widths: ['*', 'auto'],
          body: [
            row('Wartość nabycia (P_11_1)', mm.wartosc),
            row('Zryczałtowany zwrot (P_11_2)', mm.zwrot),
            row('Suma', mm.expected, true),
            row('Należność ogółem (P_12_1)', mm.ogolem, true),
            row('Rozbieżność', mm.diff, true)
          ]
        },
        layout: {
          hLineWidth: (i, node) => (i === 0 || i === node.table.body.length) ? 0.5 : 0.3,
          vLineWidth: (i, node) => (i === 0 || i === node.table.widths.length) ? 0.5 : 0.3,
          hLineColor: () => '#e67e22',
          vLineColor: () => '#e67e22',
          paddingLeft: () => 5, paddingRight: () => 5, paddingTop: () => 2, paddingBottom: () => 2
        }
      },
      { text: 'KSeFeusz.pl prezentuje dane wyłącznie w formie wizualizacji oryginalnego pliku XML. W razie wątpliwości zweryfikuj dane źródłowe w pliku XML lub bezpośrednio w KSeF — wizualizator nie modyfikuje wartości z faktury.', fontSize: 7, italics: true, color: '#6b4a22', margin: [0, 5, 0, 0] }
    ]
  };

  return {
    table: { widths: ['*'], body: [[{ stack: [inner], fillColor: '#fff8e6' }]] },
    layout: {
      hLineWidth: () => 0.8, vLineWidth: () => 0.8,
      hLineColor: () => '#e67e22', vLineColor: () => '#e67e22',
      paddingLeft: () => 8, paddingRight: () => 8, paddingTop: () => 6, paddingBottom: () => 6
    },
    unbreakable: true,
    margin: [0, 0, 0, PDF_ODSTEP]
  };
}

function pdfRenderRRDokumentyZaplaty(rrData) {
  const kv = pdfKv(dokumentyZaplatyPary(rrData));
  return kv ? [pdfSectionHeader('DOKUMENTY ZAPŁATY', 0), kv] : null;
}

// Dodatkowe opisy (TKluczWartosc) — ogólne i przypisane do wierszy.
function pdfRenderRRDodatkoweOpisy(rrData) {
  const opisy = rrData.dodatkoweOpisy || [];
  if (opisy.length === 0) return null;

  const content = [pdfSectionHeader('DODATKOWE INFORMACJE', 0)];

  const bezWiersza = opisy.filter(o => !o.nrWiersza);
  if (bezWiersza.length > 0) {
    content.push(pdfKvTable(bezWiersza.map(o => [
      o.klucz + ':', { text: o.wartosc }
    ])));
  }

  const zWierszem = opisy.filter(o => o.nrWiersza);
  if (zWierszem.length > 0) {
    const klucze = Array.from(new Set(zWierszem.map(o => o.klucz))).sort();
    const nry = Array.from(new Set(zWierszem.map(o => o.nrWiersza))).sort((a, b) => parseInt(a) - parseInt(b));
    const body = [[{ text: 'Nr wiersza', style: 'tableHeader' }]
      .concat(klucze.map(k => ({ text: k, style: 'tableHeader' })))];
    for (const nr of nry) {
      const row = [{ text: nr, alignment: 'center', bold: true }];
      for (const k of klucze) {
        const wartosci = zWierszem.filter(o => o.nrWiersza === nr && o.klucz === k).map(o => o.wartosc);
        row.push({ text: wartosci.length ? wartosci.join(', ') : '—' });
      }
      body.push(row);
    }
    content.push({
      fontSize: 7,
      table: { headerRows: 1, widths: ['auto'].concat(klucze.map(() => '*')), body: body },
      layout: {
        hLineWidth: () => 0.3, vLineWidth: () => 0.3,
        hLineColor: () => '#bdc3c7', vLineColor: () => '#bdc3c7',
        paddingLeft: () => 4, paddingRight: () => 4, paddingTop: () => 2, paddingBottom: () => 2
      },
      margin: [0, 4, 0, 0]
    });
  }
  return content;
}

// ============================================================================
// GŁÓWNA FUNKCJA GENERUJĄCA PDF FA_RR
// ============================================================================
function generateRRPdfWithPdfMake(action = 'download') {
  if (!currentXml || !currentXmlContent) {
    showError("Najpierw wczytaj plik XML");
    return;
  }

  const pdfBtn = document.getElementById("pdfBtn");
  const originalText = pdfBtn ? pdfBtn.innerHTML : '';
  // Wymuszenie polskiego jest lokalne dla tego jednego dokumentu — przywracamy
  // język w finally. Patrz komentarz przy renderRR() w renderer.js.
  const poprzedniJezyk = currentLang;

  try {
    if (pdfBtn) { pdfBtn.innerHTML = "⏳ Generowanie PDF..."; pdfBtn.disabled = true; }

    setInvoiceLang('pl');
    setDocNs(NS_FA_RR);

    const xml = new DOMParser().parseFromString(currentXmlContent, "application/xml");
    const fakturaNode = xml.getElementsByTagNameNS(ns, "Faktura")[0];
    const frrNode = fakturaNode.getElementsByTagNameNS(ns, "FakturaRR")[0];

    const naglowekNode = fakturaNode.getElementsByTagNameNS(ns, "Naglowek")[0];
    const naglowekData = naglowekNode ? {
      dataWytworzenia: getText(naglowekNode, "DataWytworzeniaFa"),
      systemInfo: getText(naglowekNode, "SystemInfo")
    } : null;

    // Kierunek: Podmiot1 = rolnik (dostawca), Podmiot2 = nabywca (wystawca)
    const p1Data = parsePodmiot(fakturaNode.getElementsByTagNameNS(ns, "Podmiot1")[0], 'podmiot1');
    const p2Data = parsePodmiot(fakturaNode.getElementsByTagNameNS(ns, "Podmiot2")[0], 'podmiot2');
    const p3DataArray = Array.from(fakturaNode.getElementsByTagNameNS(ns, "Podmiot3")).map(n => parsePodmiot(n, 'podmiot3'));

    const rrData = parseFakturaRR(frrNode);
    const platnoscData = parsePlatnoscRR(frrNode.getElementsByTagNameNS(ns, "Platnosc")[0]);
    const rozliczenieData = parseRozliczenie(frrNode.getElementsByTagNameNS(ns, "Rozliczenie")[0]);
    const stopkaData = parseStopka(fakturaNode.getElementsByTagNameNS(ns, "Stopka")[0]);
    const wierszeArray = rrData.wiersze;

    const xmlHash = calculateXmlHash(currentXmlContent);
    const unknownElements = findUnknownFakturaElements(xml);
    // Link weryfikacyjny odnosi się do WYSTAWCY — w VAT RR jest nim nabywca (Podmiot2)
    const nipWystawcy = p2Data && p2Data.nip;
    const jestKorekta = rrData.rodzaj === 'KOR_VAT_RR';

    const docDefinition = {
      pageSize: 'A4',
      pageMargins: [25, 25, 25, 25],
      defaultStyle: { font: 'Roboto', fontSize: 8 },
      header: function(currentPage) {
        if (currentPage === 1) return {};
        let naglowek = rrData.rodzajDisplay;
        if (rrData.nrFaktury) naglowek += ` nr ${rrData.nrFaktury}`;
        return {
          columns: [
            { text: 'KSeFeusz.pl', fontSize: 7, color: '#bdc3c7', margin: [25, 12, 0, 0] },
            { text: naglowek, alignment: 'right', margin: [0, 12, 25, 0], fontSize: 7, color: '#95a5a6' }
          ]
        };
      },
      footer: function(currentPage, pageCount) {
        const pasek = {
          columns: [
            { text: 'ksefeusz.pl', fontSize: 7, color: '#bdc3c7', margin: [25, 5, 0, 0] },
            { text: `Strona ${currentPage} z ${pageCount}`, alignment: 'right', margin: [0, 5, 25, 0], fontSize: 7, color: '#515858' }
          ]
        };
        if (currentPage !== pageCount) return pasek;
        // Podpis aplikacji tylko na ostatniej stronie i w STOPCE, nie w treści:
        // jako blok treści potrafił sam wypchnąć drugą stronę, na której nie było
        // już nic poza nim.
        return {
          stack: [
            {
              text: `Wygenerowano przez KSeFeusz.pl · Darmowy wizualizator faktur ustrukturyzowanych KSeF · Wersja ${APP_VERSION}`,
              fontSize: 6, color: '#a9b0b3', alignment: 'center', margin: [25, 2, 25, 0]
            },
            pasek
          ]
        };
      },
      content: [],
      styles: {
        header: { fontSize: 18, bold: true, color: '#1a5276' },
        subheader: { fontSize: 9, bold: true, color: '#1a5276' },
        tableHeader: { bold: true, fontSize: 8, color: '#000000', fillColor: '#e8e8e8' }
      }
    };

    // Nagłówek: rodzaj i numer (data wystawienia, data nabycia i waluta w „Dane faktury")
    docDefinition.content.push(pdfNaglowekTytul(rrData));

    docDefinition.content.push({
      canvas: [{ type: 'line', x1: 0, y1: 0, x2: 545, y2: 0, lineWidth: 0.5, lineColor: '#bdc3c7' }],
      margin: [0, 0, 0, 3]
    });

    docDefinition.content.push(pdfNaglowekMeta(currentFileName, naglowekData));

    // Podmioty — nagłówki z kwalifikatorem roli; Podmiot3 w kolumnie swojej strony (jak w FA(3))
    const lewe = [rrData.podmiot1K
      ? pdfRenderRRPodmiotZKorekta(rrData.podmiot1K, p1Data, 'SPRZEDAWCA (ROLNIK RYCZAŁTOWY)')
      : pdfRenderRRPodmiot(p1Data, 'SPRZEDAWCA (ROLNIK RYCZAŁTOWY)')];
    const prawe = [rrData.podmiot2K
      ? pdfRenderRRPodmiotZKorekta(rrData.podmiot2K, p2Data, 'NABYWCA (WYSTAWCA FAKTURY)')
      : pdfRenderRRPodmiot(p2Data, 'NABYWCA (WYSTAWCA FAKTURY)')];
    p3DataArray.forEach(d => {
      const blok = pdfRenderPodmiot3(d);
      if (blok) (podmiot3PoStronieSprzedawcy(d, true) ? lewe : prawe).push(blok);
    });
    docDefinition.content.push(pdfStrony(lewe, prawe));

    // Dane faktury i płatność obok siebie, pod nimi dane faktury korygowanej — jak w FA(3)
    docDefinition.content.push(pdfDanePlatnosc(rrData, pdfRenderRRPaymentInfo(platnoscData)));
    const daneKorygowanejPdf = pdfDaneKorygowanej(rrData);
    if (daneKorygowanejPdf) docDefinition.content.push(pdfBox(daneKorygowanejPdf));

    // Tabela pozycji — bez wierszy pomijamy całkowicie (jak w HTML)
    if (wierszeArray.length > 0) {
      const showDiffRows = rrCorrectionDiffRowsAllowed(rrData, wierszeArray);
      const tableBody = pdfRRCreateTableBody(wierszeArray, jestKorekta, showDiffRows);
      docDefinition.content.push({
        fontSize: pdfPismoTabeli(tableBody, 2, 7),
        table: {
          headerRows: 1,
          dontBreakRows: true,   // wiersz nie dzieli się między strony (v1.9.1)
          widths: ['auto', '*', 'auto', 'auto', 'auto', 'auto', 'auto', 'auto', 'auto', 'auto'],
          body: tableBody
        },
        layout: {
          fillColor: function(rowIndex, node) {
            if (rowIndex === 0) return '#e8e8e8';
            const r = node.table.body[rowIndex];
            if (r && r[1] && r[1].text === 'RÓŻNICA') return '#f5f5f5';
            return (rowIndex % 2 === 0) ? '#fafafa' : null;
          },
          hLineWidth: (i, node) => (i === 0 || i === node.table.body.length) ? 0.5 : 0.3,
          vLineWidth: () => 0.3,
          hLineColor: () => '#aaaaaa',
          vLineColor: () => '#aaaaaa',
          paddingLeft: () => 4, paddingRight: () => 4, paddingTop: () => 3, paddingBottom: () => 3
        },
        margin: [0, 3, 0, 2]
      });
      // Skrót ZZP jest standardem w wizualizacjach KSeF, ale nie jest powszechnie
      // znany — rozwijamy go pod tabelą, zamiast rozpychać nagłówki kolumn.
      docDefinition.content.push({
        text: '* ZZP — zryczałtowany zwrot podatku',
        fontSize: 6.5, italics: true, color: '#7f8c8d', margin: [0, 0, 0, 6]
      });
    }

    // Podsumowanie (wyrównane do prawej, jak tabelka VAT w FA(3))
    if (hasRRSummaryData(rrData)) {
      docDefinition.content.push({
        columns: [
          { width: '*', text: '' },
          { width: '72%', stack: [pdfRRSummary(rrData)] }
        ],
        margin: [0, 0, 0, rrData.naleznoscSlownie ? 2 : 10]
      });
      if (rrData.naleznoscSlownie) {
        docDefinition.content.push({
          text: `Słownie: ${rrData.naleznoscSlownie}`,
          fontSize: 7.5, italics: true, color: '#546e7a', alignment: 'right', margin: [0, 0, 0, 10]
        });
      }
    }

    const headerCheck = pdfRRHeaderConsistencyCheck(rrData);
    if (headerCheck) docDefinition.content.push(headerCheck);

    const rozliczenie = pdfRenderRozliczenie(rozliczenieData);   // RR: bez bloku kwoty — sumy zostają
    if (rozliczenie) docDefinition.content.push(pdfBox(rozliczenie));

    const dokZaplaty = pdfRenderRRDokumentyZaplaty(rrData);
    if (dokZaplaty) docDefinition.content.push(pdfBox(dokZaplaty));

    const opisy = pdfRenderRRDodatkoweOpisy(rrData);
    if (opisy) docDefinition.content.push(pdfBox(opisy, true));

    if (stopkaData) docDefinition.content.push(pdfBox(pdfRenderFooter(stopkaData)));

    // QR weryfikacyjny KSeF
    if (unknownElements.length > 0) {
      const unknownNames = unknownElements.map(el => `<${el.prefix ? el.prefix + ':' : ''}${el.localName}>`).join(', ');
      docDefinition.content.push(pdfBox([
        pdfSectionHeader('WERYFIKACJA FAKTURY W KSEF', 0),
        { text: 'Weryfikacja niemożliwa — plik zawiera elementy spoza schematu FA_RR(1).', fontSize: 8, color: '#c0392b', margin: [0, 0, 0, 3] },
        { text: `Nieznane elementy: ${unknownNames}`, fontSize: 7.5, color: '#555555' }
      ]));
    } else if (nipWystawcy && rrData.dataWystawienia) {
      const qrUrl = generateVerificationUrl(nipWystawcy, rrData.dataWystawienia, xmlHash);
      docDefinition.content.push(pdfBox([
        pdfSectionHeader('WERYFIKACJA FAKTURY W KSEF', 0),
        {
          columnGap: 12,
          columns: [
            pdfKodQR(qrUrl),
            {
              width: '*',
              stack: [
                { text: 'Zeskanuj kod QR lub kliknij link, aby zweryfikować fakturę w systemie KSeF Ministerstwa Finansów.', fontSize: 8, margin: [0, 0, 0, 4] },
                { text: 'Link weryfikacyjny:', fontSize: 7, color: '#888888', margin: [0, 0, 0, 1] },
                { text: qrUrl, fontSize: 6.5, decoration: 'underline', color: '#3498db', link: qrUrl, noWrap: true }
              ]
            }
          ]
        }
      ]));
    }

    // Nazwa pliku: {P_4C}_{nazwaRolnika}.pdf — konsekwentnie "druga strona
    // transakcji", tak jak w FA(3) plik nosi nazwę sprzedawcy.
    const nrDoNazwy = rrData.nrFaktury
      ? rrData.nrFaktury.replace(/[/\\:*?"<>|]/g, '_').replace(/\s+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '')
      : currentFileName;
    const rolnikDoNazwy = sanitizeSellerName(p1Data && p1Data.nazwa);
    const pdfFileName = rolnikDoNazwy ? `${nrDoNazwy}_${rolnikDoNazwy}.pdf` : `${nrDoNazwy}.pdf`;

    pdfLamDlugieCiagi(docDefinition.content);
    if (action === 'print') {
      pdfMake.createPdf(docDefinition).print();
      showSuccess("Wysłano do druku!");
    } else if (action === 'open') {
      pdfMake.createPdf(docDefinition).open();
    } else {
      pdfMake.createPdf(docDefinition).download(pdfFileName);
      showSuccess("PDF wygenerowany pomyślnie!");
    }
    return true;

  } catch (error) {
    console.error('Błąd generowania PDF (FA_RR):', error);
    showError('Nie udało się wygenerować PDF');
    return false;
  } finally {
    setInvoiceLang(poprzedniJezyk);
    if (pdfBtn) { pdfBtn.innerHTML = originalText; pdfBtn.disabled = false; }
  }
}

// Router eksportu PDF — wybiera tor po namespace wczytanego dokumentu.
// Wołany zamiast generatePdfWithPdfMake wszędzie, gdzie typ nie jest z góry znany.
// Zwraca false, gdy PDF nie powstał (komunikat pokazuje sam tor).
function generateAnyPdf(action = 'download') {
  if (currentXml && detectDocType(currentXml) === 'FA_RR') {
    return generateRRPdfWithPdfMake(action);
  }
  return generatePdfWithPdfMake(action);
}
