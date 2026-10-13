// ============================================================================
// renderer.js - wersja 1.9.1 (renderowanie HTML faktury)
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

function renderNaglowekHTML(faData, fileName, naglowekData) {
  const title = faData.rodzajDisplay;
  const nrF = faData.nrFaktury;
  const kodWaluty = faData.kodWaluty;

  let tytulZNr = title;
  if (nrF) tytulZNr += ` ${t('nr')} ${nrF}`;

  const ksefNumber = extractKSeFNumberFromFilename(fileName);
  const isValid = ksefNumber && isValidKSeFNumber(ksefNumber);

  let ksefInfo = isValid
    ? `<span>${t('Nr KSeF')}: ${ksefNumber}</span>`
    : ksefNumber
      ? `<span>${t('Nr KSeF')}: ${ksefNumber} <span style="color:#e74c3c" title="${t('Suma kontrolna CRC-8 jest nieprawidłowa — numer może być uszkodzony')}">⚠ ${t('błędna suma kontrolna')}</span></span>`
      : `<span>${t('brak numeru KSeF w nazwie pliku')}</span>`;

  let dodatkoweInfo = [];
  if (naglowekData?.dataWytworzenia) dodatkoweInfo.push(`${t('Wytworzono')}: ${formatDataCzas(naglowekData.dataWytworzenia)}`);
  if (naglowekData?.systemInfo) dodatkoweInfo.push(`${t('System')}: ${naglowekData.systemInfo}`);
  let dodatkoweInfoHtml = dodatkoweInfo.length > 0 ? ` | ${dodatkoweInfo.join(' | ')}` : '';

  return `
    <header>
      <div>
        <h1 style="margin: 0 0 1px 0; font-size: 18px;">${tytulZNr}</h1>
        <div style="font-size: 10px; color: #546e7a; margin-bottom: 1px;">${t('Wizualizacja faktury ustrukturyzowanej XML')}</div>
        <div style="font-size: 10px; color: #546e7a; display: flex; align-items: center; gap: 5px; flex-wrap: wrap;">
          ${ksefInfo}
          <span style="background: #f5f5f5; padding: 2px 5px; border-radius: 12px;">${kodWaluty}</span>
          ${dodatkoweInfoHtml}
        </div>
      </div>
    </header>
  `;
}

function renderPodmiotHTML(podmiot, tytul) {
  if (!podmiot) return '';

  let html = `<div class="col"><h2>${tytul}</h2>`;

  // Nazwa
  if (podmiot.nazwa) html += `<strong>${podmiot.nazwa}</strong><br>`;

  // NIP z prefiksem
  if (podmiot.nip) {
    const nipDisplay = podmiot.prefiks ? `${podmiot.prefiks} ${nipHtml(podmiot.nip)}` : nipHtml(podmiot.nip);
    html += `<div><strong>NIP:</strong> ${nipDisplay}</div>`;
  }

  // Adres
  if (podmiot.adres) {
    let adresTekst = adresInline(podmiot.adres);
    html += `<div>${adresTekst.trim()}</div>`;
  }

  // Adres korespondencyjny
  if (podmiot.adresKoresp) {
    let adresKorespTekst = adresZGln(podmiot.adresKoresp);
    html += `<div style="margin-top: 3px;"><strong>${t('Adres koresp.')}:</strong> ${adresKorespTekst.trim()}</div>`;
  }

  // Grid z dodatkowymi danymi
  let gridItems = [];
  if (podmiot.nrEORI) gridItems.push({html: `<span><strong>EORI:</strong> ${podmiot.nrEORI}</span>`});
  if (podmiot.adres?.gln) gridItems.push({html: `<span><strong>GLN:</strong> ${podmiot.adres.gln}</span>`});
  if (podmiot.nrKlienta) gridItems.push({html: `<span><strong>${t('Nr klienta')}:</strong> ${podmiot.nrKlienta}</span>`});
  if (podmiot.nrKontrahenta) gridItems.push({html: `<span><strong>${t('Nr kontrahenta')}:</strong> ${podmiot.nrKontrahenta}</span>`});
  if (podmiot.idNabywcy) gridItems.push({html: `<span><strong>${t('ID nabywcy')}:</strong> ${podmiot.idNabywcy}</span>`});
  if (podmiot.idWew) gridItems.push({html: `<span><strong>${t('ID wewn.')}:</strong> ${podmiot.idWew}</span>`});
  if (podmiot.kodUE && podmiot.nrVatUE) gridItems.push({html: `<span><strong>${t('VAT UE')}:</strong> ${podmiot.kodUE} ${podmiot.nrVatUE}</span>`});
  if (podmiot.kodKrajuId && podmiot.nrID) gridItems.push({html: `<span><strong>${t('ID zagraniczny')}:</strong> ${podmiot.kodKrajuId} ${podmiot.nrID}</span>`});
  if (podmiot.brakID) gridItems.push({html: `<span><em>${t('bez identyfikatora podatkowego')}</em></span>`});
  if (podmiot.jst) gridItems.push({html: `<span>JST: <strong>${podmiot.jst === "1" ? t('jednostka podrzędna') : t('nie')}</strong></span>`, hide: podmiot.jst !== "1"});
  if (podmiot.gv) gridItems.push({html: `<span>GV: <strong>${podmiot.gv === "1" ? t('członek grupy VAT') : t('nie')}</strong></span>`, hide: podmiot.gv !== "1"});
  if (podmiot.status) gridItems.push({html: `<span><strong>${t('Status')}:</strong> ${t(taxpayerStatusMap[podmiot.status]) || podmiot.status}</span>`});
  if (podmiot.udzial) gridItems.push({html: `<span><strong>${t('Udział')}:</strong> ${formatProcent(podmiot.udzial)}%</span>`});

  if (gridItems.length > 0) {
    html += '<div style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 3px; margin-top: 1px; font-size: 9px;">';
    html += gridItems.map(item => `<div${item.hide ? ' class="hide-in-simplified"' : ''} style="white-space: normal;">${item.html}</div>`).join('');
    html += '</div>';
  }

  // Dane kontaktowe
  if (podmiot.kontakty && podmiot.kontakty.length > 0) {
    let kontaktyHtml = '';
    for (const kontakt of podmiot.kontakty) {
      let linie = [];
         if (kontakt.emaile.length > 0) linie.push(`<i class="fas fa-envelope"></i> ${kontakt.emaile.join(', ')}</span>`);
      if (kontakt.telefony.length > 0) linie.push(`<i class="fas fa-phone"></i> ${kontakt.telefony.join(', ')}`);
      if (linie.length > 0) {
        kontaktyHtml += `<div style="display: flex; gap: 3px; flex-wrap: wrap; margin-top: 1px; font-size: 9px;">${linie.join('')}</div>`;
      }
    }
    html += kontaktyHtml;
  }

  html += `</div>`;
  return html;
}

function renderPodmiotUpowaznionyHTML(puData) {
  if (!puData) return '';

  let html = `<div class="col" style="margin-top: 5px;"><h2>${tUpper('Podmiot upoważniony')}</h2>`;
  html += `<div><strong>${t('Nazwa')}:</strong> ${puData.nazwa}</div>`;
  html += `<div><strong>NIP:</strong> ${nipHtml(puData.nip)}</div>`;
  if (puData.nrEORI) html += `<div><strong>EORI:</strong> ${puData.nrEORI}</div>`;

  if (puData.adres) {
    let adresTekst = adresZGln(puData.adres);
    html += `<div><strong>${t('Adres')}:</strong> ${adresTekst.trim()}</div>`;
  }

  if (puData.adresKoresp) {
    let adresKorespTekst = adresZGln(puData.adresKoresp);
    html += `<div><strong>${t('Adres koresp.')}:</strong> ${adresKorespTekst.trim()}</div>`;
  }

  if (puData.rola) html += `<div><strong>${t('Rola')}:</strong> ${t(authorizedRoleMap[puData.rola]) || puData.rola}</div>`;

  if (puData.kontakty && puData.kontakty.length > 0) {
    for (const kontakt of puData.kontakty) {
      if (kontakt.emaile.length > 0) html += `<div><i class="fas fa-envelope"></i> ${kontakt.emaile.join(', ')}</div>`;
      if (kontakt.telefony.length > 0) html += `<div><i class="fas fa-phone"></i> ${kontakt.telefony.join(', ')}</div>`;
    }
  }

  html += `</div>`;
  return html;
}

// przed — dane tego podmiotu z faktury korygowanej (Podmiot2K sparowany przez
// sparujPodmiot2K), gdy korekta dotyczy danych dodatkowego nabywcy.
function renderPodmiot3HTML(p3Data, przed) {
  if (!p3Data) return '';

  const naglowek = `<h2>${tUpper('Podmiot trzeci')} ${p3Data.rolaInna ? t('(inny)') : ''}</h2>`;
  let html = '';

  if (p3Data.nazwa) html += `<strong>${p3Data.nazwa}</strong><br>`;

  if (p3Data.nip) html += `<div><strong>NIP:</strong> ${p3Data.prefiks ? p3Data.prefiks + ' ' : ''}${nipHtml(p3Data.nip)}</div>`;
  if (p3Data.idWew) html += `<div><strong>${t('ID wewn.')}:</strong> ${p3Data.idWew}</div>`;
  if (p3Data.kodUE && p3Data.nrVatUE) html += `<div><strong>${t('VAT UE')}:</strong> ${p3Data.kodUE} ${p3Data.nrVatUE}</div>`;
  if (p3Data.kodKrajuId && p3Data.nrID) html += `<div><strong>${t('ID zagraniczny')}:</strong> ${p3Data.kodKrajuId} ${p3Data.nrID}</div>`;
  if (p3Data.brakID) html += `<div><em>${t('bez identyfikatora podatkowego')}</em></div>`;

  if (p3Data.adres) {
    let adresTekst = adresInline(p3Data.adres);
    html += `<div>${adresTekst.trim()}</div>`;
  }

  if (p3Data.adresKoresp) {
    let adresKorespTekst = adresZGln(p3Data.adresKoresp);
    html += `<div style="margin-top: 3px;"><strong>${t('Adres koresp.')}:</strong> ${adresKorespTekst.trim()}</div>`;
  }

  html += `<div style="margin-top: 3px;"><strong>${t('Rola')}:</strong> ${t(roleMap[p3Data.rola]) || p3Data.opisRoli || p3Data.rola || '—'}</div>`;

  let gridItems = [];
  if (p3Data.nrEORI) gridItems.push(`<span><strong>EORI:</strong> ${p3Data.nrEORI}</span>`);
  if (p3Data.adres?.gln) gridItems.push(`<span><strong>GLN:</strong> ${p3Data.adres.gln}</span>`);
  if (p3Data.nrKlienta) gridItems.push(`<span><strong>${t('Nr klienta')}:</strong> ${p3Data.nrKlienta}</span>`);
  if (p3Data.idNabywcy) gridItems.push(`<span><strong>${t('ID nabywcy')}:</strong> ${p3Data.idNabywcy}</span>`);
  if (p3Data.udzial) gridItems.push(`<span><strong>${t('Udział')}:</strong> ${formatProcent(p3Data.udzial)}%</span>`);

  if (gridItems.length > 0) {
    html += '<div style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 3px; margin-top: 1px; font-size: 9px;">';
    html += gridItems.join('');
    html += '</div>';
  }

  if (p3Data.kontakty && p3Data.kontakty.length > 0) {
    for (const kontakt of p3Data.kontakty) {
      if (kontakt.emaile.length > 0 || kontakt.telefony.length > 0) {
        html += '<div style="display: flex; gap: 3px; flex-wrap: wrap; margin-top: 1px; font-size: 9px;">';
        if (kontakt.emaile.length > 0) html += `<span><i class="fas fa-envelope"></i> ${kontakt.emaile.join(', ')}</span>`;
        if (kontakt.telefony.length > 0) html += `<span><i class="fas fa-phone"></i> ${kontakt.telefony.join(', ')}</span>`;
        html += '</div>';
      }
    }
  }

  const tresc = przed ? przedPoKorekcieHTML(podmiotTrescHTML(przed), html) : html;
  return `<div class="col">${naglowek}${tresc}</div>`;
}

function renderPodmiot1KHTML(p1kData) {
  if (!p1kData) return "";

  let html = `<div class="additional-info"><h2>${t('Dane sprzedawcy przed korektą')}</h2>`;
  html += '<div class="info-item" style="background: #fef5e7; grid-column: span 3;">';

  if (p1kData.nazwa) html += `<div><strong>${t('Nazwa')}:</strong> ${p1kData.nazwa}</div>`;
  if (p1kData.nip) {
    const nipDisplay = p1kData.prefiks ? `${p1kData.prefiks} ${nipHtml(p1kData.nip)}` : nipHtml(p1kData.nip);
    html += `<div><strong>NIP:</strong> ${nipDisplay}</div>`;
  }

  if (p1kData.adres) {
    let adresTekst = adresInline(p1kData.adres);
    html += `<div><strong>${t('Adres')}:</strong> ${adresTekst.trim()}</div>`;
    if (p1kData.adres.gln) html += `<div><small>GLN: ${p1kData.adres.gln}</small></div>`;
  }

  html += '</div></div>';
  return html;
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

// Treść bloku podmiotu bez kolumny i bez nagłówka — do bloków „przed / po korekcie".
// Do v1.9.0 zamiast tego usuwano z HTML-a pierwsze '</div>' (zamykało blok NIP-u,
// nie kolumnę), a pusty nagłówek zostawał i rysował zbędną linię.
function podmiotTrescHTML(podmiot) {
  return renderPodmiotHTML(podmiot, '').replace(/^<div class="col"><h2><\/h2>/, '').replace(/<\/div>$/, '');
}

function przedPoKorekcieHTML(przedHtml, poHtml) {
  return `<div style="margin-bottom:5px; background:#fef5e7; padding:5px;">`
    + `<small style="color:#7f8c8d;">${tUpper('Przed korektą')}</small><br>${przedHtml}</div>`
    + `<div style="background:#e8f8f5; padding:5px;">`
    + `<small style="color:#27ae60;">${tUpper('Po korekcie')}</small><br>${poHtml}</div>`;
}

function renderPodmiot2KFullHTML(p2kFullArray) {
  if (!p2kFullArray || p2kFullArray.length === 0) return "";

  let html = `<div class="additional-info"><h2>${t('Dane nabywców przed korektą')}</h2>`;

  for (let p2k of p2kFullArray) {
    html += '<div class="info-item" style="background: #fef5e7; grid-column: span 3; margin-bottom: 5px;">';
    html += `<span class="info-label">${t('Nabywca przed korektą')}</span>`;

    if (p2k.nazwa) html += `<div><strong>${t('Nazwa')}:</strong> ${p2k.nazwa}</div>`;

    if (p2k.nip) html += `<div><strong>NIP:</strong> ${nipHtml(p2k.nip)}</div>`;
    if (p2k.kodUE && p2k.nrVatUE) html += `<div><strong>${t('VAT UE')}:</strong> ${p2k.kodUE} ${p2k.nrVatUE}</div>`;
    if (p2k.kodKrajuId && p2k.nrID) html += `<div><strong>${t('ID zagraniczny')}:</strong> ${p2k.kodKrajuId} ${p2k.nrID}</div>`;
    if (p2k.brakID) html += `<div><em>${t('bez identyfikatora podatkowego')}</em></div>`;
    if (p2k.idNabywcy) html += `<div><small>ID nabywcy: ${p2k.idNabywcy}</small></div>`;

    if (p2k.adres) {
      let adresTekst = adresInline(p2k.adres);
      html += `<div><strong>${t('Adres')}:</strong> ${adresTekst.trim()}</div>`;
      if (p2k.adres.gln) html += `<div><small>GLN: ${p2k.adres.gln}</small></div>`;
    }

    html += '</div>';
  }

  html += '</div>';
  return html;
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

// Rachunek bankowy — ten sam układ dla rachunku zwykłego i rachunku faktora
// (do v1.8.7 kopia dla faktora nie miała opisu rachunku).
function rachunekHTML(rach, etykieta) {
  if (!rach.nrRB) return '';
  let html = `<div style="margin-top: 5px;"><strong>${etykieta}:</strong> ${formatujRachunek(rach.nrRB)}`;
  if (rach.swift) html += ` (SWIFT: ${rach.swift})`;
  if (rach.typWlasny) html += `<br><small>${t(bankAccountTypeMap[rach.typWlasny]) || t('rachunek własny')}</small>`;
  if (rach.nazwaBanku) html += `<br>${rach.nazwaBanku}`;
  if (rach.opis) html += `<br><small>${rach.opis}</small>`;
  return html + `</div>`;
}

// Link do płatności z XML (wartość po escDeep). Klikalny tylko zwykły adres http(s);
// wszystko inne — javascript:, data:, adres względny — zostaje tekstem. Tekstem linku
// jest sam adres: widać, dokąd prowadzi, także na wydruku.
function linkDoPlatnosciHTML(url) {
  return isHttpUrl(url)
    ? `<a href="${url}" target="_blank" rel="noopener noreferrer" style="color: #3498db;">${url}</a>`
    : url;
}

function renderPaymentInfoHTML(p) {
  if (!p) return "—";

  let html = "";

  // Podstawowe dane
  if (p.formaPlatnosci) html += `<div><strong>${t('Forma')}:</strong> ${t(paymentMap[p.formaPlatnosci]) || p.formaPlatnosci}</div>`;
  if (p.platnoscInna && p.opisPlatnosci) html += `<div><strong>${t('Inna forma')}:</strong> ${p.opisPlatnosci}</div>`;

  // Terminy — każdy TerminPlatnosci w osobnym wierszu
  for (const termin of p.terminy) {
    const tekst = terminPlatnosciText(termin);
    if (tekst) html += `<div><strong>${t('Termin')}:</strong> ${tekst}</div>`;
  }

  // Rachunki
  for (const rach of p.rachunki) html += rachunekHTML(rach, t('Rachunek'));
  for (const rach of p.rachunkiFaktora) html += rachunekHTML(rach, t('Rachunek faktora'));

  // Zapłacono
  if (p.zaplacono) html += `<div><strong>${t('Zapłacono')}:</strong> ${t('Tak, dnia')} ${p.dataZaplaty}</div>`;

  // Zapłaty częściowe
  if (p.znacznikZaplatyCzesciowej || p.zaplatyCzesciowe.length > 0) {
    html += `<div><strong>${t('Zapłaty częściowe')}:</strong> ${znacznikZaplatyText(p)}</div>`;
    for (const z of p.zaplatyCzesciowe) {
      html += `<div style="margin-left: 10px;"><small>- ${zaplataCzesciowaText(z)}</small></div>`;
    }
  }

  // Skonto
  if (p.skonto) {
    html += `<div><strong>${t('Skonto')}:</strong> ${p.skonto.warunki || ''} ${p.skonto.wysokosc ? '(' + p.skonto.wysokosc + ')' : ''}</div>`;
  }

  // Link i IPKSeF
  if (p.linkDoPlatnosci) html += `<div><strong>${t('Link do płatności')}:</strong> ${linkDoPlatnosciHTML(p.linkDoPlatnosci)}</div>`;
  if (p.ipksef) html += `<div><strong>IPKSeF:</strong> ${p.ipksef}</div>`;

  return html || "—";
}

// Efektywna cena jednostkowa po rabacie = kwotaNetto / ilość. Zwraca liczbę
// tylko wtedy gdy rzeczywiście jest rabat (cena × ilość ≠ kwotaNetto). Działa
// dla obu źródeł rabatu: jawnego P_10 (Opust) i rabatu zaszytego w kwotaNetto.
function rabatEffectivePrice(w) {
  if (w.czyMarza) return null;
  const il = parseFloat(w.ilosc) || 0;
  const cN = parseFloat(w.cenaNetto) || 0;
  const kwN = parseFloat(w.kwotaNetto) || 0;
  const expected = cN * il;
  if (il > 0 && expected > 0.01 && Math.abs(expected - kwN) > 0.01) {
    return kwN / il;
  }
  return null;
}

// Czy któryś wiersz ma rabat? Decyduje, czy w tabeli pojawia się kolumna
// "Cena po rabacie" (gdy żaden wiersz nie ma — kolumna w ogóle nie istnieje).
function hasAnyRabat(wiersze) {
  return wiersze.some(w => rabatEffectivePrice(w) !== null);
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
  if (w.stawkaOSS) d.push(`OSS: ${formatProcent(w.stawkaOSS)}%`);
  // Rabat — dwa źródła, deduplikujemy:
  //  1) jawne P_10 (w.opusty) — pokazujemy jako "Opust: X" tylko gdy NIE pojawi się
  //     wyliczony "Rabat: X (Y%)" niżej (typowo P_10 jest wliczone w kwotaNetto i te dwa
  //     wpisy by się duplikowały). Pokazuje się tylko w rzadkim przypadku gdy P_10
  //     jest deklarowane bez wpływu na kwotaNetto.
  //  2) Rabat/narzut zaszyty w wartości netto (gdy cena × ilość ≠ kwotaNetto) —
  //     pokazuje wartość i procent, bardziej użyteczne.
  const expectedN = (parseFloat(w.cenaNetto) || 0) * (parseFloat(w.ilosc) || 0);
  const actualN = parseFloat(w.kwotaNetto) || 0;
  const hasCalcRabat = !w.czyMarza && expectedN > 0.01 && Math.abs(expectedN - actualN) > 0.01;
  if (niezerowa(w.opusty) && !hasCalcRabat) d.push(`${t('Opust')}: ${formatCena(w.opusty, forPdf)}`);
  if (hasCalcRabat) {
    const diff = expectedN - actualN;
    const pct = formatProcent(Math.abs(diff / expectedN * 100));
    d.push(diff > 0
      ? `${t('Rabat')}: ${formatPrice(diff, forPdf)} (${pct}%)`
      : `${t('Narzut')}: ${formatPrice(-diff, forPdf)} (${pct}%)`);
  }
  if (w.dataPozycji) d.push(`${t('Data')}: ${w.dataPozycji}`);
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

function rowHTML(w, isBefore = false, showRabatCol = false) {
  const net = w.kwotaNetto;
  const rateDisplay = w.stawkaVatDisplay;
  const vat = w.kwotaVat;
  const gross = w.kwotaBrutto;

  // Dla procedury marży pokazujemy "—" zamiast 0
  const pokazNetto = w.czyMarza ? '—' : formatPrice(net);
  const pokazVat = w.czyMarza ? '—' : formatPrice(vat);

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
  const rabatCell = showRabatCol ? `<td class="right">${cenaPoRabacieTekst(w)}</td>` : '';

  return `
<tr class="${rowClass}">
  <td class="center">${w.nrWiersza || ''}</td>
  <td>${pelnyOpis}</td>
  <td>${w.indeks || '—'}</td>
  <td>${w.gtin || '—'}</td>
  <td class="right">${fmtQty(w.iloscXml)}</td>
  <td class="center">${w.jednostka || ''}</td>
  <td class="right">${cenaKomorka}</td>
  ${rabatCell}
  <td class="right">${pokazNetto}</td>
  <td class="center">${rateDisplay}</td>
  <td class="right">${pokazVat}</td>
  <td class="right">${formatPrice(gross)}</td>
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
    { n: v.p13_8, l: t("niepodlegające") },
    { n: v.p13_9, l: t("art. 100") },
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

function vatSummaryHTML(faData) {
  if (!hasVatSummaryData(faData)) return "";

  const v = faData.vatSummary;
  const fields = vatSummaryFields(v);
  const czyKolumnaW = vatSummaryHasPln(faData);

  let html = `<table class="vat-summary no-break"><tr><th>${t('Kategoria')}</th><th class="right">${t('Netto')}</th><th class="right">${t('VAT')}</th>`;
  if (czyKolumnaW) html += `<th class="right">${t('VAT w PLN')}</th>`;
  html += `<th class="right">${t('Brutto')}</th></tr>`;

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

function renderRozliczenieHTML(r) {
  if (!r) return "";

  let html = `<div class="additional-info no-break"><h2>${t('Rozliczenie')}</h2><div class="info-grid">`;
  let hasContent = false;

  // Obciążenia
  for (let obc of r.obciazenia) {
    if (obc.kwota && obc.powod) {
      html += `<div class="info-item">
        <span class="info-label">${t('Obciążenie')}</span>
        <strong>${formatPrice(obc.kwota)}</strong><br>
        <small>${obc.powod}</small>
      </div>`;
      hasContent = true;
    }
  }

  if (r.sumaObciazen) {
    html += `<div class="info-item">
      <span class="info-label">${t('Suma obciążeń')}</span>
      <strong>${formatPrice(r.sumaObciazen)}</strong>
    </div>`;
    hasContent = true;
  }

  // Odliczenia
  for (let odl of r.odliczenia) {
    if (odl.kwota && odl.powod) {
      html += `<div class="info-item">
        <span class="info-label">${t('Odliczenie')}</span>
        <strong>${formatPrice(odl.kwota)}</strong><br>
        <small>${odl.powod}</small>
      </div>`;
      hasContent = true;
    }
  }

  if (r.sumaOdliczen) {
    html += `<div class="info-item">
      <span class="info-label">${t('Suma odliczeń')}</span>
      <strong>${formatPrice(r.sumaOdliczen)}</strong>
    </div>`;
    hasContent = true;
  }

  if (r.doZaplaty) {
    html += `<div class="info-item" style="background: #e8f8f5;">
      <span class="info-label">${t('Do zapłaty')}</span>
      <strong>${formatPrice(r.doZaplaty)}</strong>
    </div>`;
    hasContent = true;
  }

  if (r.doRozliczenia) {
    html += `<div class="info-item" style="background: #fef5e7;">
      <span class="info-label">${t('Do rozliczenia')}</span>
      <strong>${formatPrice(r.doRozliczenia)}</strong>
    </div>`;
    hasContent = true;
  }

  html += '</div></div>';
  return hasContent ? html : "";
}


function renderZaliczkaCzesciowaHTML(zaliczkiData) {
  if (!zaliczkiData || !zaliczkiData.zaplaty || zaliczkiData.zaplaty.length === 0) return "";

  let html = `<div class="additional-info"><h2>${t('Zaliczki częściowe')}</h2><div class="info-grid">`;

  for (let z of zaliczkiData.zaplaty) {
    html += `<div class="info-item" style="grid-column: span 3;">`;
    html += `<span class="info-label">${t('Zaliczka')}</span>`;
    if (z.dataOtrzymania) html += `<div><strong>${t('Data otrzymania')}:</strong> ${z.dataOtrzymania}</div>`;
    if (z.kwota) html += `<div><strong>${t('Kwota')}:</strong> ${formatPrice(z.kwota)}</div>`;
    if (z.kursWaluty) html += `<div><strong>${t('Kurs waluty')}:</strong> ${formatLiczbaXml(z.kursWaluty)}</div>`;
    html += `</div>`;
  }

  html += '</div></div>';
  return html;
}

function renderWarunkiTransakcjiHTML(w) {
  if (!w) return '';

  let html = `<div class="additional-info"><h2>${t('Warunki transakcji')}</h2><div class="info-grid">`;
  let hasContent = false;

  // Umowy
  if (w.umowy && w.umowy.length > 0) {
    const umowyList = w.umowy.map(u => (u.nr && u.data) ? `${u.nr} ${t('z dnia')} ${u.data}` : (u.nr || u.data)).filter(Boolean);
    if (umowyList.length > 0) {
      html += `<div class="info-item"><span class="info-label">${t('Umowy')}:</span> ${umowyList.join('; ')}</div>`;
      hasContent = true;
    }
  }

  // Zamówienia
  if (w.zamowienia && w.zamowienia.length > 0) {
    const zamowieniaList = w.zamowienia.map(z => (z.nr && z.data) ? `${z.nr} ${t('z dnia')} ${z.data}` : (z.nr || z.data)).filter(Boolean);
    if (zamowieniaList.length > 0) {
      html += `<div class="info-item"><span class="info-label">${t('Zamówienia')}:</span> ${zamowieniaList.join('; ')}</div>`;
      hasContent = true;
    }
  }

  // Partie towaru
  if (w.partie && w.partie.length > 0) {
    html += `<div class="info-item"><span class="info-label">${t('Partie towaru')}:</span> ${w.partie.join(', ')}</div>`;
    hasContent = true;
  }

  // Warunki dostawy (Incoterms)
  if (w.warunkiDostawy) {
    html += `<div class="info-item"><span class="info-label">${t('Incoterms')}:</span> ${w.warunkiDostawy}</div>`;
    hasContent = true;
  }

  // Kurs umowny
  if (w.kursUmowny && w.walutaUmowna) {
    html += `<div class="info-item"><span class="info-label">${t('Kurs umowny')}:</span> 1 ${w.walutaUmowna} = ${formatLiczbaXml(w.kursUmowny)} PLN</div>`;
    hasContent = true;
  }

  // Podmiot pośredniczący (transakcja łańcuchowa)
  if (w.podmiotPosredniczacy !== null) {
    const positive = w.podmiotPosredniczacy;
    html += `<div class="info-item${positive ? '' : ' hide-in-simplified'}"><span class="info-label">${t('Transakcja łańcuchowa')}:</span> ${positive ? t('Tak (podmiot pośredniczący)') : t('Nie')}</div>`;
    hasContent = true;
  }

  html += '</div>';

  // Transport
  const maTransport = w.transporty && w.transporty.length > 0;
  if (maTransport) {
    hasContent = true;
    html += '<div style="margin-top: 5px;">';
    for (let tr of w.transporty) {
      html += '<div class="info-item" style="grid-column: span 3; margin-bottom: 5px;">';
      html += `<span class="info-label">${t('Transport')}</span>`;

      // Rodzaj transportu
      if (tr.rodzaj) {
        html += `<div><strong>${t('Rodzaj')}:</strong> ${t(transportTypeMap[tr.rodzaj]) || tr.rodzaj}</div>`;
      } else if (tr.transportInny && tr.opisInnegoTransportu) {
        html += `<div><strong>${t('Rodzaj')}:</strong> ${tr.opisInnegoTransportu} ${t('(inny)')}</div>`;
      }

		  // Przewoźnik - rozszerzona wersja
	if (tr.przewoznik) {
	  html += `<div><strong>${t('Przewoźnik')}:</strong> `;
	  if (tr.przewoznik.nazwa) html += tr.przewoznik.nazwa;
	  html += `</div>`;

	  if (tr.przewoznik.nip) html += `<div><small>NIP: ${nipHtml(tr.przewoznik.nip)}</small></div>`;
	  if (tr.przewoznik.kodUE && tr.przewoznik.nrVatUE) html += `<div><small>${t('VAT UE')}: ${tr.przewoznik.kodUE} ${tr.przewoznik.nrVatUE}</small></div>`;
	  if (tr.przewoznik.kodKrajuId && tr.przewoznik.nrID) html += `<div><small>${t('ID zagraniczny')}: ${tr.przewoznik.kodKrajuId} ${tr.przewoznik.nrID}</small></div>`;
	  if (tr.przewoznik.brakID) html += `<div><small>${t('bez identyfikatora podatkowego')}</small></div>`;

	  if (tr.przewoznik.adres) {
		let adresTekst = adresZGln(tr.przewoznik.adres);
		html += `<div><small>${t('Adres')}: ${adresTekst.trim()}</small></div>`;
	  }
	}

      // Numer zlecenia
      if (tr.nrZlecenia) html += `<div><strong>${t('Zlecenie')}:</strong> ${tr.nrZlecenia}</div>`;

      // Ładunek
      if (tr.ladunek) {
        html += `<div><strong>${t('Ładunek')}:</strong> ${t(cargoMap[tr.ladunek]) || tr.ladunek}`;
        if (tr.jednostkaOpakowania) html += ` (${tr.jednostkaOpakowania})`;
        html += `</div>`;
      } else if (tr.ladunekInny && tr.opisInnegoLadunku) {
        html += `<div><strong>${t('Ładunek')}:</strong> ${tr.opisInnegoLadunku} ${t('(inny)')}`;
        if (tr.jednostkaOpakowania) html += ` (${tr.jednostkaOpakowania})`;
        html += `</div>`;
      }

      // Daty transportu
      if (tr.dataRozp || tr.dataZak) {
        let daty = [];
        if (tr.dataRozp) daty.push(`${t('od:')} ${formatDataCzas(tr.dataRozp)}`);
        if (tr.dataZak) daty.push(`${t('do:')} ${formatDataCzas(tr.dataZak)}`);
        html += `<div><strong>${t('Termin')}:</strong> ${daty.join(' ')}</div>`;
      }

      // Miejsca
      if (tr.wysylkaZ) {
        let miejsce = adresZGln(tr.wysylkaZ);
        html += `<div><strong>${t('Wysyłka z')}:</strong> ${miejsce.trim()}</div>`;
      }

      if (tr.wysylkaDo) {
        let miejsce = adresZGln(tr.wysylkaDo);
        html += `<div><strong>${t('Wysyłka do')}:</strong> ${miejsce.trim()}</div>`;
      }

      if (tr.wysylkaPrzez && tr.wysylkaPrzez.length > 0) {
        const przezList = tr.wysylkaPrzez.map((p, idx) => {
          let miejsce = adresZGln(p);
          return `${idx + 1}. ${miejsce}`;
        }).join('; ');
        html += `<div><strong>${t('Wysyłka przez')}:</strong> ${przezList}</div>`;
      }

      html += `</div>`;
    }
    html += '</div>';
    hasContent = true;
  }

  html += '</div>';
  return hasContent ? html : "";
}

function renderAdnotacjeHTML(a) {
  if (!a) return '';

  let innerHtml = '';
  let hasContent = false;
  let hasPositive = false;

  // Podstawowe adnotacje
  if (a.p16) {
    const pos = a.p16 === "1";
    if (pos) hasPositive = true;
    innerHtml += `<div class="info-item">${t('Metoda kasowa')}: <span class="info-label">${pos ? t('Tak') : t('Nie')}</span></div>`;
    hasContent = true;
  }
  if (a.p17) {
    const pos = a.p17 === "1";
    if (pos) hasPositive = true;
    innerHtml += `<div class="info-item">${t('Samofakturowanie')}: <span class="info-label">${pos ? t('Tak') : t('Nie')}</span></div>`;
    hasContent = true;
  }
  if (a.p18) {
    const pos = a.p18 === "1";
    if (pos) hasPositive = true;
    innerHtml += `<div class="info-item">${t('Odwrotne obciążenie')}: <span class="info-label">${pos ? t('Tak') : t('Nie')}</span></div>`;
    hasContent = true;
  }
  if (a.p18a) {
    const pos = a.p18a === "1";
    if (pos) hasPositive = true;
    innerHtml += `<div class="info-item">${t('Mechanizm podzielonej płatności')}: <span class="info-label">${pos ? t('Tak') : t('Nie')}</span></div>`;
    hasContent = true;
  }
  if (a.p23) {
    const pos = a.p23 === "1";
    if (pos) hasPositive = true;
    innerHtml += `<div class="info-item">${t('Procedura uproszczona WE')}: <span class="info-label">${pos ? t('Tak') : t('Nie')}</span></div>`;
    hasContent = true;
  }

  // Zwolnienie
  if (a.zwolnienie) {
    if (a.zwolnienie.p19) {
      hasPositive = true;
      let podstawa = a.zwolnienie.p19a || a.zwolnienie.p19b || a.zwolnienie.p19c;
      innerHtml += `<div class="info-item">${t('Zwolnienie')}: <span class="info-label">${t('Tak')} (${podstawa || t('brak podstawy')})</span></div>`;
      hasContent = true;
    } else if (a.zwolnienie.p19n) {
      innerHtml += `<div class="info-item">${t('Zwolnienie')}: <span class="info-label">${t('Nie dotyczy')}</span></div>`;
      hasContent = true;
    }
  }

  // Procedura marży
  if (a.proceduraMarzy) {
    if (a.proceduraMarzy.wystepuje) {
      hasPositive = true;
      let typy = [];
      if (a.proceduraMarzy.biuraPodrozy) typy.push(t("biura podróży"));
      if (a.proceduraMarzy.towaryUzywane) typy.push(t("towary używane"));
      if (a.proceduraMarzy.dzielaSztuki) typy.push(t("dzieła sztuki"));
      if (a.proceduraMarzy.antyki) typy.push(t("kolekcjonerskie/antyki"));
      innerHtml += `<div class="info-item">${t('Procedura marży')}: <span class="info-label">${t('Tak')} (${typy.join(', ')})</span></div>`;
      hasContent = true;
    } else if (a.proceduraMarzy.brak) {
      innerHtml += `<div class="info-item">${t('Procedura marży')}: <span class="info-label">${t('Nie')}</span></div>`;
      hasContent = true;
    }
  }

  if (!hasContent) return '';
  const simplifiedClass = hasPositive ? '' : ' hide-in-simplified';
  return `<div class="additional-info${simplifiedClass}"><h2>${t('Adnotacje')}</h2><div class="info-grid">${innerHtml}</div></div>`;
}

function renderNoweSrodkiHTML(a) {
  if (!a?.noweSrodkiTransportu) return '';

  const nst = a.noweSrodkiTransportu;

  if (nst.p22n) {
    return `<div class="additional-info hide-in-simplified"><h2>${t('Nowe środki transportu')}</h2><div class="info-grid"><div class="info-item" style="grid-column: span 3;">${t('Wewnątrzwspólnotowa dostawa nowych środków transportu')}: <span class="info-label">${t('Nie dotyczy')}</span></div></div></div>`;
  }

  let html = `<div class="additional-info"><h2>${t('Nowe środki transportu')}</h2><div class="info-grid">`;

  if (nst.p42_5 !== undefined) {
    html += `<div class="info-item"><span class="info-label">${t('Art. 42 ust. 5')}</span> ${nst.p42_5 ? t('Tak') : t('Nie')}</div>`;
  }

  for (let pojazd of nst.pojazdy) {
    html += `<div class="info-item" style="grid-column: span 3;">`;
    html += `<span class="info-label">${t('Nowy środek transportu')}</span>`;
    if (pojazd.dataDopuszczenia) html += `<div><strong>${t('Data dopuszczenia')}:</strong> ${pojazd.dataDopuszczenia}</div>`;
    if (pojazd.nrWiersza) html += `<div><strong>${t('Nr wiersza')}:</strong> ${pojazd.nrWiersza}</div>`;

    let dane = [];
    if (pojazd.marka) dane.push(pojazd.marka);
    if (pojazd.model) dane.push(pojazd.model);
    if (pojazd.kolor) dane.push(`(${pojazd.kolor})`);
    if (pojazd.nrRej) dane.push(`[${pojazd.nrRej}]`);
    if (pojazd.rokProd) dane.push(`${t('rocznik')} ${pojazd.rokProd}`);
    if (dane.length > 0) html += `<div><strong>${t('Dane')}:</strong> ${dane.join(' ')}</div>`;

    if (pojazd.przebieg) html += `<div><strong>${t('Przebieg')}:</strong> ${pojazd.przebieg} km</div>`;
    if (pojazd.vin || pojazd.nadwozie || pojazd.podwozie || pojazd.rama) {
      let numery = [];
      if (pojazd.vin) numery.push(`VIN: ${pojazd.vin}`);
      if (pojazd.nadwozie) numery.push(`${t('nadwozie')}: ${pojazd.nadwozie}`);
      if (pojazd.podwozie) numery.push(`${t('podwozie')}: ${pojazd.podwozie}`);
      if (pojazd.rama) numery.push(`${t('rama')}: ${pojazd.rama}`);
      html += `<div><strong>${t('Numery')}:</strong> ${numery.join(' ')}</div>`;
    }
    if (pojazd.typ) html += `<div><strong>${t('Typ')}:</strong> ${pojazd.typ}</div>`;
    if (pojazd.godzinyLodz) html += `<div><strong>${t('Godziny robocze (jednostka pływająca)')}:</strong> ${pojazd.godzinyLodz}</div>`;
    if (pojazd.kadlub) html += `<div><strong>${t('Nr kadłuba')}:</strong> ${pojazd.kadlub}</div>`;
    if (pojazd.godzinySamolot) html += `<div><strong>${t('Godziny robocze (statek powietrzny)')}:</strong> ${pojazd.godzinySamolot}</div>`;
    if (pojazd.fabryczny) html += `<div><strong>${t('Nr fabryczny')}:</strong> ${pojazd.fabryczny}</div>`;

    html += `</div>`;
  }

  html += '</div></div>';
  return html;
}

function renderFakturyZaliczkoweHTML(faData) {
  if (!faData.fakturyZaliczkowe || faData.fakturyZaliczkowe.length === 0) return "";

  let html = `<div class="additional-info"><h2>${t('Faktury zaliczkowe')}</h2><div class="info-grid">`;

  for (let fz of faData.fakturyZaliczkowe) {
    let zalInfo = '';
    if (fz.nrKSeF) {
      zalInfo = `KSeF: ${fz.nrKSeF}`;
    } else if (fz.nrPoza) {
      zalInfo = `${t('poza KSeF')}: ${fz.nrPoza}`;
    } else if (fz.znacznik) {
      zalInfo = t('(wystawiona poza KSeF)');
    }
    if (zalInfo) {
      html += `<div class="info-item"><span class="info-label">${t('Faktura zaliczkowa')}:</span> ${zalInfo}</div>`;
    }
  }

  html += '</div></div>';
  return html;
}

function renderDodatkoweInformacjeHTML(faData, p1Data) {
  let html = `<div class="additional-info"><h2>${t('Dodatkowe informacje')}</h2>`;
  let infoItems = [];

  if (faData.kodWaluty) infoItems.push({ label: t("Waluta"), value: faData.kodWaluty });
  if (faData.wz.length > 0) infoItems.push({ label: "WZ", value: faData.wz.join(', ') });
  if (faData.fp) infoItems.push({ label: t("Faktura do paragonu"), value: t("Tak"), title: t("Faktura, o której mowa w art. 109 ust. 3d ustawy") });
  if (faData.tp) infoItems.push({ label: t("Powiązania"), value: t("Tak") });
  if (faData.zwrotAkcyzy) infoItems.push({ label: t("Zwrot akcyzy"), value: t("Tak") });
  if (faData.kursWalutyZ) infoItems.push({ label: t("Kurs waluty"), value: formatLiczbaXml(faData.kursWalutyZ) });
  if (faData.p15zk) infoItems.push({ label: t("Kwota przed korektą"), value: formatPrice(faData.p15zk) });
  if (faData.kursWalutyZK) infoItems.push({ label: t("Kurs waluty przed korektą"), value: formatLiczbaXml(faData.kursWalutyZK) });

  // Status sprzedawcy
  if (p1Data?.status) {
    infoItems.push({ label: t("Status sprzedawcy"), value: t(taxpayerStatusMap[p1Data.status]) || p1Data.status });
  }

  // Okres korekty
  if (faData.okresFaKorygowanej) {
    infoItems.push({ label: t("Okres korekty"), value: faData.okresFaKorygowanej });
  }

  if (infoItems.length > 0) {
    html += '<div class="info-grid" style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 3px; margin-bottom: 5px;">';
    for (let item of infoItems) {
      html += `
        <div class="info-item"${item.title ? ` title="${item.title}"` : ''} style="border: 1px solid #e0e0e0; padding: 2px 2px; background: #fafafa; border-radius: 3px; display: flex; align-items: baseline; gap: 3px;">
          <span class="info-label" style="font-weight: bold; color: #2c3e50; font-size: 10px; text-transform: uppercase; white-space: nowrap;">${item.label}:</span>
          <span style="font-size: 10px;">${item.value}</span>
        </div>
      `;
    }
    const remaining = infoItems.length % 3;
    if (remaining !== 0) {
      for (let i = 0; i < 3 - remaining; i++) html += '<div style="border: none; padding: 3px 5px;"></div>';
    }
    html += '</div>';
  }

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

    // Opisy bez wiersza
    const opisyBezWiersza = faData.dodatkoweOpisy.filter(o => !o.nrWiersza);
    if (opisyBezWiersza.length > 0) {
      html += '<div style="margin-top: 10px;">';
      html += `<h3 style="font-size:12px; margin-bottom:2px;">${t('Informacje ogólne')}</h3>`;
      html += '<div class="info-grid" style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 3px;">';
      for (let opis of opisyBezWiersza) {
        html += `
          <div class="info-item" style="border: 1px solid #e0e0e0; padding: 3px 5px; background: #fafafa; border-radius: 3px; display: flex; align-items: baseline; gap: 2px;">
            <span class="info-label" style="font-weight: bold; color: #2c3e50; font-size: 10px; text-transform: uppercase; white-space: nowrap;">${opis.klucz}:</span>
            <span style="font-size: 10px;">${opis.wartosc}</span>
          </div>
        `;
      }
      const remaining = opisyBezWiersza.length % 3;
      if (remaining !== 0) {
        for (let i = 0; i < 3 - remaining; i++) html += '<div style="border: none; padding: 2px 2px;"></div>';
      }
      html += '</div></div>';
    }

    // Jeśli są opisy związane z wierszami - wyświetl ZBIORCZĄ TABELĘ
    if (opisyWedlugWiersza.size > 0) {
      const rdGroupEl = document.getElementById('rowDetailsToggleGroup');
      if (rdGroupEl) { rdGroupEl.style.display = 'inline-flex'; }
      const sortedWiersze = Array.from(opisyWedlugWiersza.keys()).sort((a, b) => parseInt(a) - parseInt(b));
      const sortedKlucze = Array.from(wszystkieKlucze).sort();
      html += '<div class="row-details-section" style="margin-top: 4px;">';
      html += `<h3 style="font-size:10px; margin-bottom:0px;">${t('Dodatkowe informacje dla wierszy')}</h3>`;

      // === ROZWIĄZANIE: GRUPOWANIE KOLUMN W WIERSZE ===
      const MAX_COLUMNS_PER_ROW = 5; // Maksymalnie 3 kolumny danych na wiersz tabeli

      // Oblicz ile wierszy potrzeba dla każdej pozycji
      const chunks = [];
      for (let i = 0; i < sortedKlucze.length; i += MAX_COLUMNS_PER_ROW) {
        chunks.push(sortedKlucze.slice(i, i + MAX_COLUMNS_PER_ROW));
      }

      html += `<table style="width:100%; border-collapse:collapse; font-size:9px;">`;

      // Dla każdej grupy kolumn tworzymy osobny fragment tabeli
      for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex++) {
        const chunkKlucze = chunks[chunkIndex];

        // Nagłówek dla tej grupy
        html += '<thead><tr>';
        html += `<th style="border:1px solid #bdc3c7; padding:1px 1px 1px 4px; background:#ecf0f1;">${t('Nr wiersza')}</th>`;
        for (let klucz of chunkKlucze) {
          html += `<th style="border:1px solid #bdc3c7; padding:1px 1px 1px 4px; background:#ecf0f1;">${klucz}</th>`;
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
          html += `<td style="border:1px solid #bdc3c7; padding:1px 1px 1px 4px; font-weight:bold; text-align:center;">${nr}</td>`;

          for (let klucz of chunkKlucze) {
            const wartosci = opisyMap.get(klucz);
            // Wartość to wolny tekst wystawcy — pokazujemy go bez zmian, jak PDF.
            // Do v1.9.0 każdą liczbę formatowaliśmy jak kwotę: „2024" → „2 024,00",
            // „00123" → „123,00" (rok, kod, numer, liczba sztuk).
            const wyswietlanaWartosc = wartosci ? wartosci.join(', ') : '—';

            html += `<td style="border:1px solid #bdc3c7; padding:1px 1px 1px 4px;">${wyswietlanaWartosc}</td>`;
          }

          html += '</tr>';
        }
        html += '</tbody>';

        // Dodaj odstęp między grupami
        if (chunkIndex < chunks.length - 1) {
          html += '<tr><td colspan="' + (chunkKlucze.length + 1) + '" style="padding:1px;"></td></tr>';
        }
      }

      html += '</table>';

      // Informacja o podziale
      if (chunks.length > 1) {
        html += '<p style="font-size:8px; color:#666; margin-top:2px; font-style:italic;">';
        html += `↕️ ${t('Tabela została podzielona na {n} części ze względu na dużą liczbę etykiet ({k}).', { n: chunks.length, k: sortedKlucze.length })}`;
        html += '</p>';
      }

      html += '</div>'; // koniec row-details-section
      html += `<div class="row-details-placeholder">${t('Dodatkowe informacje dla wierszy zostały ukryte.')}</div>`;
    }
  }

  html += '</div>';
  return html;
}

function renderZalacznikHTML(zalacznikData) {
  if (!zalacznikData || !zalacznikData.bloki || zalacznikData.bloki.length === 0) return "";

  let html = `<div class="additional-info"><h2>${t('Załączniki')}</h2>`;

  for (let blok of zalacznikData.bloki) {
    html += `<div class="info-item" style="grid-column: span 3; margin-bottom: 10px;">`;

    if (blok.naglowek) {
      html += `<span class="info-label" style="font-size:12px;">${blok.naglowek}</span><br>`;
    }

    // Metadane
    for (let meta of blok.metaDane) {
      html += `<p style="margin:3px 0;"><strong>${meta.klucz}:</strong> ${meta.wartosc}</p>`;
    }

    // Tekst (akapity)
    for (let akapit of blok.akapity) {
      html += `<p style="margin:5px 0;">${akapit}</p>`;
    }

    // Tabele
    for (let tabela of blok.tabele) {
      if (tabela.opis) html += `<p><strong>${tabela.opis}</strong></p>`;

      // Metadane tabeli (TMetaDane) — np. „Nr gazomierza", „Typ odczytu" w rozliczeniu
      // paliwa gazowego (przykład z broszury MF). Do v1.8.7 nie były wyświetlane.
      for (let meta of tabela.metaDane) {
        html += `<p style="margin:2px 0;"><strong>${meta.klucz}:</strong> ${meta.wartosc}</p>`;
      }

      if (tabela.kolumny.length > 0 && tabela.wiersze.length > 0) {
        html += '<table style="width:100%; border-collapse:collapse; font-size: 8px; margin:5px 0; border:1px solid #bdc3c7;">';

        // Nagłówek
        html += '<thead><tr>';
        for (let kol of tabela.kolumny) {
          html += `<th style="border:1px solid #bdc3c7; padding:1px 1px 1px 4px; background:#ecf0f1;">${kol.nazwa || ''}</th>`;
        }
        html += '</tr></thead>';

        // Dane
        html += '<tbody>';
        for (let wiersz of tabela.wiersze) {
          html += '<tr>';
          for (let i = 0; i < tabela.kolumny.length; i++) {
            const wartosc = wiersz[i] || '—';
            html += `<td style="border:1px solid #bdc3c7; padding:1px 1px 1px 4px;">${wartosc}</td>`;
          }
          html += '</tr>';
        }
        html += '</tbody>';

        // Suma
        if (tabela.suma && tabela.suma.length > 0) {
          html += '<tfoot><tr>';
          for (let i = 0; i < tabela.kolumny.length; i++) {
            const wartosc = tabela.suma[i] || '—';
            html += `<td style="border:1px solid #bdc3c7; padding:1px 1px 1px 4px; font-weight:bold;">${wartosc}</td>`;
          }
          html += '</tr></tfoot>';
        }

        html += '</table>';
      }
    }

    html += `</div>`;
  }

  html += '</div>';
  return html;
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
  if (w.stawkaOSS) d.push(`OSS: ${formatProcent(w.stawkaOSS)}%`);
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

function renderZamowienieHTML(zamowienieData) {
  if (!zamowienieData || !zamowienieData.wiersze || zamowienieData.wiersze.length === 0) return "";

  let html = `<div class="additional-info"><h2>${t('Zamówienie/Umowa')}</h2>`;

  if (zamowienieData.wartoscZamowienia) {
    html += `<div class="info-item"><span class="info-label">${t('Wartość zamówienia')}:</span> ${formatPrice(zamowienieData.wartoscZamowienia)}</div>`;
  }

  if (zamowienieData.wiersze.length > 0) {
    const kolumnaVat = zamowienieMaKwotyVat(zamowienieData);

    html += '<table style="width:100%; margin-top:5px;"><tr>';
    html += `<th>${t('Lp.')}</th><th>${t('Opis')}</th><th>${t('Indeks')}</th><th>${t('Ilość')}</th><th>${t('JM')}</th><th>${t('Cena')}</th><th>${t('Netto')}</th><th>${t('VAT%')}</th>`;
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
      html += `<td>${opisPelny}</td>`;
      html += `<td>${w.indeks || '—'}</td>`;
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

  html += '</div>';
  return html;
}

function renderFooterHTML(stopkaData) {
  if (!stopkaData) return "";

  let html = '<div class="footer-section-invoice"><div class="footer-content-invoice">';
  let hasContent = false;

  if (stopkaData.informacje && stopkaData.informacje.length > 0) {
    for (let info of stopkaData.informacje) {
      if (info.stopkaFaktury) {
        html += `<div class="footer-line"><span class="footer-label">${t('Stopka faktury')}:</span> ${info.stopkaFaktury}</div>`;
        hasContent = true;
      }
    }
  }

  if (stopkaData.rejestry && stopkaData.rejestry.length > 0) {
    for (let rej of stopkaData.rejestry) {
      if (rej.pelnaNazwa) { html += `<div class="footer-line"><span class="footer-label">${t('Pełna nazwa')}:</span> ${rej.pelnaNazwa}</div>`; hasContent = true; }
      if (rej.krs) { html += `<div class="footer-line"><span class="footer-label">KRS:</span> ${rej.krs}</div>`; hasContent = true; }
      if (rej.regon) { html += `<div class="footer-line"><span class="footer-label">REGON:</span> ${rej.regon}</div>`; hasContent = true; }
      if (rej.bdo) { html += `<div class="footer-line"><span class="footer-label">BDO:</span> ${rej.bdo}</div>`; hasContent = true; }
    }
  }

  html += '</div></div>';
  return hasContent ? html : "";
}

// Numer KSeF do nagłówka i do podpisu pod kodem QR — ten sam stan w obu miejscach
// i w obu torach. Numer znamy tylko z nazwy pliku: w XML go nie ma, bo KSeF nadaje go
// po przyjęciu faktury (generator rządowy też dostaje go z zewnątrz, od aplikacji).
// MF: „Pod kodem QR należy zamieścić numer KSeF e-Faktury". Bez numeru w nazwie pliku
// piszemy wprost, dlaczego go nie ma (decyzja Jakuba, 2026-10-13); generator rządowy
// zostawia wtedy puste miejsce.
function numerKSeFZPliku(fileName) {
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

// Kod QR weryfikacji (KOD I) z numerem KSeF pod spodem (`podpis` — tekst z podpisKoduQR).
// Do v1.9.0 zamiast numeru stał hash dokumentu — jest w linku, czytelnikowi nic nie mówi.
function addQRCode(containerId, nip, dataWystawienia, hash, podpis) {
  const container = document.getElementById(containerId);
  if (!container) return;
  container.innerHTML = '';
  const url = generateVerificationUrl(nip, dataWystawienia, hash);
  const canvas = document.createElement('canvas');
  canvas.className = 'qr-code';
  QRCode.toCanvas(canvas, url, { width: 180, margin: 2 }, function(error) {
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
    // adres escapujemy dopiero przy wstawianiu do HTML.
    infoDiv.innerHTML = `
      <strong>${t('Weryfikacja faktury w KSeF')}</strong>
      <div>${t('Zeskanuj kod QR lub kliknij link poniżej:')}</div>
      <div class="qr-link">
        <a href="${escHtml(url)}" target="_blank" rel="noopener noreferrer">${escHtml(url)}</a>
      </div>
      <small>${t('Strona weryfikacyjna Ministerstwa Finansów')}</small>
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

// opts pozwala obsłużyć FA_RR, gdzie te same dane leżą gdzie indziej:
//   rachunki      — w RR przelew idzie na RachunekBankowy1 (rachunek rolnika)
//   formaPrzelewu — w RR "1" znaczy przelew, w FA(3) "1" to gotówka (kolizja numeracji)
//   amount        — kwota z kwotaDoPrzelewu()
//   nota          — rozbicie kwoty z kwotaDoPrzelewu(), gdy faktura jest zapłacona w części
//   whiteList     — w RR wyłączona (uzasadnienie przy wywołaniu w renderRR)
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

  if (!platnoscData || !rachunki || rachunki.length === 0) return null;
  const forma = platnoscData.formaPlatnosci;
  if (forma && forma !== formaPrzelewu) return null;
  // Faktura opłacona: Zaplacono = 1 albo ZnacznikZaplatyCzesciowej = 2 (zapłacono
  // w całości, w częściach) — nie ma czego przelewać.
  if (platnoscData.zaplacono || platnoscData.znacznikZaplatyCzesciowej === "2") return null;

  const amount = String((opts.amount !== undefined && opts.amount !== null && opts.amount !== ''
                    ? opts.amount : (faData.vatSummary ? faData.vatSummary.p15 : '')) || "0");
  if (!(parseFloat(amount) > 0)) return null;

  const currency = faData.kodWaluty || "PLN";
  const title = faData.nrFaktury || "";
  const recipientName = p1Data?.nazwa || "";
  const nip = p1Data?.nip || "";
  const adres = p1Data?.adres || null;
  const isPLN = currency === "PLN";
  // Mechanizm podzielonej płatności (opts.mpp = { kwotaVat }) — przelew zleca się
  // komunikatem MPP z kwotą VAT, a kod QR ZBP nie ma na nią pola (zeskanowany dałby
  // zwykły przelew). Do v1.9.0 boks pomijał MPP i proponował zwykły przelew z kodem QR.
  const mpp = opts.mpp || null;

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
    const cleanNrb = r.nrRB.replace(/\s/g, '').replace(/^PL/i, '');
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
  if (adres && (adres.linia1 || adres.linia2)) {
    const adresDisplay = [adres.linia1, adres.linia2].filter(Boolean).map(l => escAttr(l)).join('<br>');
    const adresCopy = [adres.linia1, adres.linia2].filter(Boolean).join('\n');
    adresHtml = copyRow('Adres', adresDisplay, adresCopy);
  }

  const nipHtml = nip ? copyRow('NIP', escAttr(nip), nip) : '';

  const qrSection = mpp ? `
    <div class="payment-qr-section">
      <div class="payment-qr-label">Kod QR (standard ZBP) nie obsługuje<br>przelewu MPP — dane wpisz<br>w formularzu przelewu VAT w banku</div>
    </div>` : isPLN ? `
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

  return `<div class="payment-container">
    <button class="payment-toggle-btn" data-action="payment-box">
      <i class="fa fa-university" aria-hidden="true"></i>
      <span class="payment-toggle-text">Pokaż dane do przelewu</span>
      <span class="payment-toggle-arrow">▾</span>
    </button>
    <div class="payment-box">
      <div class="payment-fields">
        ${mppNotaHtml}
        ${copyRow('Odbiorca', escAttr(recipientName), recipientName)}
        ${adresHtml}
        ${nipHtml}
        ${accountsHtml}
        ${copyRow('Kwota', formattedAmountHtml, formattedAmountCopy)}
        ${notaHtml}
        ${kwotaVatHtml}
        ${copyRow('Tytuł przelewu', escAttr(title), title)}
      </div>
      ${qrSection}
    </div>
  </div>`;
}

function addPaymentQR(qrId, amount, nrb, nip, recipientName, title) {
  const el = document.getElementById(qrId);
  if (!el) return;
  const digits = nrb.replace(/\s/g, '');
  const grosze = String(Math.round(parseFloat(amount) * 100)).padStart(6, '0');
  const name = recipientName.substring(0, 20);
  const tit = title.substring(0, 32);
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
  return `<div style="text-align:center; margin-top:4px; font-size:9px; color:#95a5a6; font-style:italic;">* ${t('Tłumaczeniu podlegają jedynie statyczne elementy szablonu dokumentu (etykiety). Treść merytoryczna faktury pozostaje w języku oryginalnym.')}</div>`;
}

// ============================================================================
// GŁÓWNA FUNKCJA RENDERUJĄCA (HTML)
// ============================================================================

function render(xml, fileName, xmlContent) {
  const root = xml.documentElement;
  if (root.namespaceURI !== ns) { showError("Plik XML ma nieprawidłową przestrzeń nazw"); return; }

  document.getElementById("pages").innerHTML = "";
  document.getElementById("currentFile").textContent = fileName;
  document.getElementById("fileInfo").style.display = "flex";
  const rdToggle = document.getElementById('rowDetailsToggle');
  if (rdToggle) { rdToggle.checked = false; }
  document.getElementById("pages").classList.remove('hide-row-details');
  const rdGroup = document.getElementById('rowDetailsToggleGroup');
  if (rdGroup) { rdGroup.style.display = 'none'; }

  const fakturaNode = xml.getElementsByTagNameNS(ns, "Faktura")[0];
  if (!fakturaNode) { showError("Nieprawidłowa struktura XML - brak elementu Faktura"); return; }

  const faNode = fakturaNode.getElementsByTagNameNS(ns, "Fa")[0];
  if (!faNode) { showError("Brak elementu Fa w fakturze"); return; }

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
  if (wierszeNodes.length > 5000) { showError("Faktura zawiera zbyt wiele wierszy (max 5000)"); return; }
  const wierszeArray = escDeep(Array.from(wierszeNodes).map(node => parseFaWiersz(node)));

  const xmlHash = calculateXmlHash(xmlContent);
  const unknownElements = findUnknownFakturaElements(xml);
  const nipSprzedawcy = p1Raw?.nip;

  // ===== BUDOWANIE HTML =====
  let containerContent = renderNaglowekHTML(faData, fileName, naglowekData);

  // Sprzedawca / Nabywca + Podmiot upoważniony
  containerContent += `<div class="section two-cols">`;
  containerContent += renderPodmiotHTML(p1Data, tUpper('Sprzedawca'));

  containerContent += `<div class="col">`;
  if (p2kData) {
    containerContent += `<h2>${tUpper('Nabywca')}</h2>`;
    containerContent += przedPoKorekcieHTML(podmiotTrescHTML(p2kData), podmiotTrescHTML(p2Data));
  } else {
    containerContent += renderPodmiotHTML(p2Data, tUpper('Nabywca')).replace(/^<div class="col">/, '').replace(/<\/div>$/, '');
  }

  if (puData) {
    containerContent += renderPodmiotUpowaznionyHTML(puData);
  }
  containerContent += `</div>`; // zamknięcie col
  containerContent += `</div>`; // zamknięcie two-cols

  // Podmioty trzecie
  if (p3DataArray.length > 0) {
    for (let i = 0; i < p3DataArray.length; i += 2) {
      containerContent += `<div class="section two-cols">`;
      containerContent += renderPodmiot3HTML(p3DataArray[i], p2kPary.dlaPodmiot3.get(i));
      if (i + 1 < p3DataArray.length) {
        containerContent += renderPodmiot3HTML(p3DataArray[i + 1], p2kPary.dlaPodmiot3.get(i + 1));
      } else {
        containerContent += `<div class="col"></div>`;
      }
      containerContent += `</div>`;
    }
  }

  // Dane faktury i płatność
let korygowaneInfo = "";
if (faData.rodzaj.startsWith("KOR") && faData.daneKorygowane.length > 0) {
  let fakturyList = faData.daneKorygowane.map(dk => {
    let opis = `${dk.nr}&nbsp;${t('z dnia')}&nbsp;${dk.data}`;
    if (dk.nrKSeF) {
      opis += ` KSeF:&nbsp;${dk.nrKSeF}`;
    } else if (dk.pozaKSeF) {
      opis += `&nbsp;${t('(poza KSeF)').replace(/ /g, '&nbsp;')}`;
    }
    return opis;
  });

  korygowaneInfo = `<strong>${t('Korygowane faktury')}:</strong>&nbsp;${fakturyList.join('<br>')}<br>`;

  if (faData.typKorekty) {
    korygowaneInfo += `<strong>${t('Typ korekty').replace(/ /g, '&nbsp;')}:</strong>&nbsp;${faData.typKorektyDisplay}<br>`;
  }
}
// NrFaKorygowany — POPRAWNY numer faktury korygowanej, gdy powodem korekty jest błędny
// numer (błędny stoi w NrFaKorygowanej, na liście wyżej). Przy takiej korekcie to pole
// jest całą jej treścią, więc pokazujemy je niezależnie od listy korygowanych faktur.
if (faData.nrFaKorygowany) {
  korygowaneInfo += `<strong>${t('Poprawny numer faktury korygowanej')}:</strong> ${faData.nrFaKorygowany}<br>`;
}

  let przyczynaInfo = faData.przyczynaKorekty ? `<strong>${t('Przyczyna korekty')}:</strong> ${faData.przyczynaKorekty}<br>` : "";

  containerContent += `
    <div class="section two-cols">
      <div class="col">
        <h2>${tUpper('Dane faktury')}</h2>
        <strong>${t('Numer')}:</strong> ${faData.nrFaktury}<br>
        <strong>${t('Data wystawienia')}:</strong> ${faData.dataWystawienia}${faData.miejsceWystawienia ? ', ' + faData.miejsceWystawienia : ''}<br>
        ${faData.dataSprzedazy ? `<strong>${t('Data sprzedaży')}:</strong> ${faData.dataSprzedazy}<br>` : ''}
        ${faData.okresSprzedazy ? `<strong>${t('Okres')}:</strong> ${faData.okresSprzedazy.od} - ${faData.okresSprzedazy.do}<br>` : ''}
        ${korygowaneInfo}
        ${przyczynaInfo}
      </div>
      <div class="col">
        <h2>${tUpper('Płatność')}</h2>
        ${renderPaymentInfoHTML(platnoscData)}
      </div>
    </div>
  `;

  // Tabela z pozycjami
  const showRabatCol = hasAnyRabat(wierszeArray);
  let tableRows = "";
  if (faData.rodzaj.startsWith("KOR")) {
    const groupedRows = groupCorrectionRows(wierszeArray);
    // Wiersze RÓŻNICA tylko gdy suma delt zgadza się z deklaracją P_13/P_14/P_15.
    const showDiffRows = correctionDiffRowsAllowed(faData, wierszeArray);
    for (const item of groupedRows) {
      if (item.type === 'pair') {
        tableRows += rowHTML(item.before, true, showRabatCol);
        tableRows += rowHTML(item.after, false, showRabatCol);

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
          const rabatEmpty = showRabatCol ? '<td></td>' : '';
          tableRows += `
<tr class="diff-row">
  <td></td>
  <td colspan="2"><b>${t('RÓŻNICA')}</b></td>
  <td></td>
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
        tableRows += rowHTML(item.row, item.isBefore, showRabatCol);
      }
    }
  } else {
    for (let w of wierszeArray) {
      tableRows += rowHTML(w, false, showRabatCol);
    }
  }

  // Twardy <br> w nagłówkach — z auto-layout przeglądarka mierzy szerokość po
  // najszerszej nieprzerywalnej sekwencji (analogicznie do \n w pdfmake).
  // Bez tego "Cena po rabacie" rezerwuje znacznie więcej miejsca niż realna zawartość.
  const rabatHeader = showRabatCol ? `<th class="right">${tWrap('Cena po rabacie', '<br>')}</th>` : '';
  // Faktura bez FaWiersz (np. korekta samych danych nabywcy) — same nagłówki kolumn
  // bez ani jednego wiersza to szum, nie informacja. Pomijamy całą tabelę.
  if (wierszeArray.length > 0) containerContent += `
    <table>
      <tr>
        <th>#</th>
        <th>${t('Opis / GTU')}</th>
        <th>${t('Indeks')}</th>
        <th>EAN/GTIN</th>
        <th class="right">${t('Ilość')}</th>
        <th class="center">${t('JM')}</th>
        <th class="right">${tWrap('Cena netto', '<br>')}</th>
        ${rabatHeader}
        <th class="right">${tWrap('Wart. netto', '<br>')}</th>
        <th class="center">${t('VAT%')}</th>
        <th class="right">${t('VAT')}</th>
        <th class="right">${tWrap('Wart. brutto', '<br>')}</th>
      </tr>
      ${tableRows}
    </table>
  `;

  // Podsumowanie i dodatkowe sekcje
  containerContent += vatSummaryHTML(faData);
  containerContent += vatHeaderConsistencyCheckHTML(faData);
  containerContent += renderRozliczenieHTML(rozliczenieData);
  containerContent += renderDodatkoweInformacjeHTML(faData, p1Data);
  containerContent += renderZaliczkaCzesciowaHTML(faData.zaliczkiCzesciowe);
  containerContent += renderPodmiot1KHTML(faData.podmiot1K);
  containerContent += renderPodmiot2KFullHTML(p2kPary.bezPary);   // tylko te bez pary
  containerContent += renderWarunkiTransakcjiHTML(warunkiData);
  containerContent += renderNoweSrodkiHTML(adnotacjeData);
  containerContent += renderAdnotacjeHTML(adnotacjeData);
  containerContent += renderFakturyZaliczkoweHTML(faData);

    // Zamówienie
  const zamowienieData = escDeep(parseZamowienie(faNode.getElementsByTagNameNS(ns, "Zamowienie")[0]));
  containerContent += renderZamowienieHTML(zamowienieData);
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
      <div class="qr-section">
        <div class="schema-warning">
          <strong>${t('Weryfikacja w KSeF niemożliwa')}</strong>
          ${t('Plik zawiera elementy spoza schematu FA(3). Hash dokumentu może nie odpowiadać oryginałowi z KSeF.')}
          <div class="unknown-elements-list">${elementsHtml}</div>
        </div>
      </div>
      ${translationNoteHTML()}
      <div style="text-align:center; margin-top:10px; font-size:10px; color:#7f8c8d;">
        ${t('KSeFeusz.pl - darmowy wizualizator faktur ustrukturyzowanych KSeF wersja {v}', { v: APP_VERSION })}
      </div>
    `;
  } else {
    containerContent += `
      <div class="qr-section">
        <div id="${qrContainerId}" class="qr-container"></div>
      </div>
      ${translationNoteHTML()}
      <div style="text-align:center; margin-top:10px; font-size:10px; color:#7f8c8d;">
        ${t('KSeFeusz.pl - darmowy wizualizator faktur ustrukturyzowanych KSeF wersja {v}', { v: APP_VERSION })}
      </div>
    `;
  }

  // Wstawienie do strony
  const container = document.createElement("div");
  const isFullView = document.getElementById('viewToggle')?.checked;
  container.className = "invoice-container" + (isFullView ? "" : " simplified");
  container.innerHTML = containerContent;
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

  const paymentQrId = 'pqr-' + Date.now();
  const paymentHtml = renderPaymentContainerHTML(p1Raw, platnoscRaw, faRaw, paymentQrId, { amount: przelew.kwota, nota: przelew.nota, mpp });
  if (paymentHtml) {
    const paymentEl = document.createElement('div');
    paymentEl.innerHTML = paymentHtml;
    document.getElementById("pages").appendChild(paymentEl.firstElementChild);
    if ((faRaw.kodWaluty || 'PLN') === 'PLN' && !mpp) {
      addPaymentQR(paymentQrId, przelew.kwota || '0', platnoscRaw.rachunki[0].nrRB, p1Raw?.nip || '', p1Raw?.nazwa || '', faRaw.nrFaktury || '');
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

  for (const r of wiersze) {
    const tag = r.sum ? 'th' : 'td';
    html += `<tr><${tag}>${r.l}</${tag}><${tag} class="right">${formatPrice(r.v)}</${tag}>`;
    if (czyKolumnaW) html += `<${tag} class="right">${(parseFloat(r.w) || 0) !== 0 ? formatPrice(r.w) : '—'}</${tag}>`;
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
  <td>${opis}</td>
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

// Płatność RR. Rozdzielamy rachunki wprost, bo pomylenie ich kierunku to
// najgroźniejszy błąd w tym dokumencie: przelew idzie do ROLNIKA.
function renderRRPaymentInfoHTML(pl) {
  if (!pl) return '<em>Brak danych o płatności</em>';

  let html = '';
  if (pl.platnoscInna && pl.opisPlatnosci) {
    html += `<strong>Forma:</strong> ${pl.opisPlatnosci}<br>`;
  } else if (pl.formaPlatnosciDisplay) {
    html += `<strong>Forma:</strong> ${pl.formaPlatnosciDisplay}<br>`;
  }

  // Ten sam komplet pól dla obu rachunków (do v1.8.7 rachunek nabywcy nie miał SWIFT-u
  // ani opisu). Rachunek nabywcy jest informacyjny — w widoku uproszczonym go nie ma.
  const rachunek = (r, etykieta, tylkoPelny) => {
    let h = `<strong>${etykieta}:</strong> <span class="payment-nrb">${formatNRB(r.nrRB)}</span>`;
    if (r.nazwaBanku) h += ` <small>(${r.nazwaBanku})</small>`;
    h += '<br>';
    if (r.swift) h += `<small>SWIFT: ${r.swift}</small><br>`;
    if (r.opis) h += `<small>${r.opis}</small><br>`;
    return tylkoPelny ? `<span class="hide-in-simplified">${h}</span>` : h;
  };
  for (const r of pl.rachunkiRolnika) html += rachunek(r, 'Rachunek rolnika', false);
  for (const r of pl.rachunkiNabywcy) html += rachunek(r, 'Rachunek nabywcy', true);

  if (pl.ipksef) html += `<small>IPKSeF: ${pl.ipksef}</small><br>`;
  if (pl.linkDoPlatnosci) html += `<small>Link do płatności: ${linkDoPlatnosciHTML(pl.linkDoPlatnosci)}</small><br>`;

  return html || '<em>Brak danych o płatności</em>';
}

// Dowód zapłaty nie jest w VAT RR ozdobnikiem: bez niego nabywca nie zwiększa
// podatku naliczonego o zryczałtowany zwrot (art. 116 ust. 6 ustawy o VAT).
function renderRRDokumentyZaplatyHTML(rrData) {
  if (!rrData.dokumentyZaplaty || rrData.dokumentyZaplaty.length === 0) return '';

  let html = `<div class="additional-info no-break"><h2>Dokumenty zapłaty</h2><div class="info-grid" style="display:grid; grid-template-columns:repeat(3,1fr); gap:3px;">`;
  for (const d of rrData.dokumentyZaplaty) {
    html += `<div class="info-item" style="border:1px solid #e0e0e0; padding:2px; background:#fafafa; border-radius:3px; font-size:10px;">
      <strong>${d.nr}</strong>${d.data ? ` <span style="color:#7f8c8d;">z dnia ${d.data}</span>` : ''}
    </div>`;
  }
  const remaining = rrData.dokumentyZaplaty.length % 3;
  if (remaining !== 0) for (let i = 0; i < 3 - remaining; i++) html += '<div style="border:none;"></div>';
  html += '</div></div>';
  return html;
}

// Podmiot1K / Podmiot2K w RR zawierają tylko dane identyfikacyjne i adres,
// więc renderujemy je skrótowo.
function rrPodmiotKorektaHTML(pkData) {
  if (!pkData) return '';
  let html = '';
  if (pkData.nazwa) html += `<strong>${pkData.nazwa}</strong><br>`;
  if (pkData.nip) html += `<div><strong>NIP:</strong> ${nipHtml(pkData.nip)}</div>`;
  if (pkData.adres) {
    let a = adresZGln(pkData.adres);
    html += `<div>${a.trim()}</div>`;
  }
  return html;
}

// Sekcja podmiotu z ewentualnym stanem przed korektą (Podmiot1K / Podmiot2K).
function rrPodmiotSekcjaHTML(podmiot, podmiotK, tytul) {
  if (!podmiotK) {
    return renderPodmiotHTML(podmiot, tytul);
  }
  let html = `<div class="col"><h2>${tytul}</h2>`;
  html += `<div style="margin-bottom:5px; background:#fef5e7; padding:5px;">`;
  html += `<small style="color:#7f8c8d;">PRZED KOREKTĄ</small><br>`;
  html += rrPodmiotKorektaHTML(podmiotK);
  html += `</div><div style="background:#e8f8f5; padding:5px;">`;
  html += `<small style="color:#27ae60;">PO KOREKCIE</small><br>`;
  html += renderPodmiotHTML(podmiot, "").replace('<div class="col">', '').replace(/<\/div>$/, '');
  html += `</div></div>`;
  return html;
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
  if (root.namespaceURI !== NS_FA_RR) { showError("Plik XML ma nieprawidłową przestrzeń nazw"); return; }
  setDocNs(NS_FA_RR);

  document.getElementById("pages").innerHTML = "";
  document.getElementById("currentFile").textContent = fileName;
  document.getElementById("fileInfo").style.display = "flex";
  const rdToggle = document.getElementById('rowDetailsToggle');
  if (rdToggle) { rdToggle.checked = false; }
  document.getElementById("pages").classList.remove('hide-row-details');
  const rdGroup = document.getElementById('rowDetailsToggleGroup');
  if (rdGroup) { rdGroup.style.display = 'none'; }

  const fakturaNode = xml.getElementsByTagNameNS(ns, "Faktura")[0];
  if (!fakturaNode) { showError("Nieprawidłowa struktura XML - brak elementu Faktura"); return; }
  const frrNode = fakturaNode.getElementsByTagNameNS(ns, "FakturaRR")[0];
  if (!frrNode) { showError("Brak elementu FakturaRR w dokumencie"); return; }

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

  if (frrNode.getElementsByTagNameNS(ns, "FakturaRRWiersz").length > 5000) { showError("Faktura zawiera zbyt wiele wierszy (max 5000)"); return; }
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

  // Podmioty — nagłówki z kwalifikatorem roli
  c += `<div class="section two-cols">`;
  c += rrPodmiotSekcjaHTML(p1Data, rrData.podmiot1K, 'SPRZEDAWCA (ROLNIK RYCZAŁTOWY)');
  c += rrPodmiotSekcjaHTML(p2Data, rrData.podmiot2K, 'NABYWCA (WYSTAWCA FAKTURY)');
  c += `</div>`;

  if (p3DataArray.length > 0) {
    for (let i = 0; i < p3DataArray.length; i += 2) {
      c += `<div class="section two-cols">`;
      c += renderPodmiot3HTML(p3DataArray[i]);
      c += (i + 1 < p3DataArray.length) ? renderPodmiot3HTML(p3DataArray[i + 1]) : `<div class="col"></div>`;
      c += `</div>`;
    }
  }

  // Dane faktury + płatność
  let korygowaneInfo = '';
  if (jestKorekta && rrData.daneKorygowane.length > 0) {
    const lista = rrData.daneKorygowane.map(dk => {
      let o = `${dk.nr}&nbsp;z&nbsp;dnia&nbsp;${dk.data}`;
      if (dk.nrKSeF) o += ` KSeF:&nbsp;${dk.nrKSeF}`;
      else if (dk.pozaKSeF) o += `&nbsp;(poza&nbsp;KSeF)`;
      return o;
    });
    korygowaneInfo = `<strong>Korygowane faktury:</strong>&nbsp;${lista.join('<br>')}<br>`;
    if (rrData.typKorekty) korygowaneInfo += `<strong>Typ&nbsp;korekty:</strong>&nbsp;${rrData.typKorektyDisplay}<br>`;
  }
  // NrFaKorygowany to POPRAWNY numer przy korekcie błędnego numeru (błędny stoi
  // w NrFaKorygowanej) — etykieta „Nr faktury korygowanej" sugerowała odwrotnie.
  if (rrData.nrFaKorygowany) korygowaneInfo += `<strong>Poprawny numer faktury korygowanej:</strong> ${rrData.nrFaKorygowany}<br>`;
  const przyczynaInfo = rrData.przyczynaKorekty ? `<strong>Przyczyna korekty:</strong> ${rrData.przyczynaKorekty}<br>` : '';

  c += `
    <div class="section two-cols">
      <div class="col">
        <h2>DANE FAKTURY</h2>
        <strong>Numer:</strong> ${rrData.nrFaktury}<br>
        <strong>Data wystawienia:</strong> ${rrData.dataWystawienia}${rrData.miejsceWystawienia ? ', ' + rrData.miejsceWystawienia : ''}<br>
        ${rrData.dataNabycia ? `<strong>Data nabycia:</strong> ${rrData.dataNabycia}<br>` : ''}
        ${korygowaneInfo}
        ${przyczynaInfo}
      </div>
      <div class="col">
        <h2>PŁATNOŚĆ</h2>
        ${renderRRPaymentInfoHTML(platnoscData)}
      </div>
    </div>
  `;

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
  // p1Data celowo nie przekazujemy: helper pokazałby "Status sprzedawcy",
  // a w RR StatusInfoPodatnika ma nabywca — trafia do jego sekcji podmiotu.
  c += renderDodatkoweInformacjeHTML(rrData, null);
  c += renderFooterHTML(stopkaData);

  // QR weryfikacyjny KSeF
  const qrContainerId = "qr-container-main";
  if (unknownElements.length > 0) {
    const serializer = new XMLSerializer();
    const elementsHtml = unknownElements.map(el => {
      const raw = serializer.serializeToString(el);
      return `<pre class="unknown-element-xml">${raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</pre>`;
    }).join('');
    c += `
      <div class="qr-section">
        <div class="schema-warning">
          <strong>Weryfikacja w KSeF niemożliwa</strong>
          Plik zawiera elementy spoza schematu FA_RR(1). Hash dokumentu może nie odpowiadać oryginałowi z KSeF.
          <div class="unknown-elements-list">${elementsHtml}</div>
        </div>
      </div>`;
  } else {
    c += `<div class="qr-section"><div id="${qrContainerId}" class="qr-container"></div></div>`;
  }
  c += `<div style="text-align:center; margin-top:10px; font-size:10px; color:#7f8c8d;">
    KSeFeusz.pl - darmowy wizualizator faktur ustrukturyzowanych KSeF wersja ${APP_VERSION}
  </div>`;

  // ===== WSTAWIENIE DO STRONY =====
  const container = document.createElement("div");
  const isFullView = document.getElementById('viewToggle') && document.getElementById('viewToggle').checked;
  container.className = "invoice-container" + (isFullView ? "" : " simplified");
  container.innerHTML = c;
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
