// ============================================================================
// core.js - wersja 1.9.9 (rdzeń aplikacji)
// ============================================================================

// ============================================================================
// STAŁE I KONFIGURACJA
// ============================================================================
// Przestrzenie nazw obsługiwanych dokumentów
const NS_FA3   = "http://crd.gov.pl/wzor/2025/06/25/13775/";   // faktura FA(3)
const NS_FA_RR = "http://crd.gov.pl/wzor/2026/03/06/14189/";   // faktura VAT RR — FA_RR(1)
const NS_UPO   = "http://upo.schematy.mf.gov.pl/KSeF/v4-3";    // UPO (patrz upo.js)

// Namespace AKTUALNIE parsowanego dokumentu. Ustawia go detectDocType()/setDocNs()
// przed każdym parsowaniem. Wszystkie parsery w core.js czytają tę zmienną — dzięki
// temu parsePodmiot/parsePlatnosc/parseStopka działają dla FA(3) i FA_RR bez zmian.
// PUŁAPKA: to zmienna globalna — nie parsuj dwóch dokumentów naraz. Parsowanie jest
// w pełni synchroniczne (także w batchu), więc w praktyce jest to bezpieczne.
let ns = NS_FA3;

function setDocNs(uri) { ns = uri; }

// Schematy rozpoznawane wyłącznie po to, żeby dać sensowny komunikat błędu.
// Namespace'y sprawdzone w targetNamespace oryginalnych XSD — FA(2) ma numer wzoru
// 12648, nie 11089 (11089 to FA(1)); pomyłka tutaj daje komunikat ogólny zamiast
// nazwania wersji, co jest realne, bo archiwa firm są dziś pełne faktur FA(2).
const LEGACY_INVOICE_SCHEMAS = {
  "http://crd.gov.pl/wzor/2023/06/29/12648/": "FA(2)",
  "http://crd.gov.pl/wzor/2021/11/29/11089/": "FA(1)"
};

// Faktury PEF (zamówienia publiczne): KSeF przyjmuje je jako PEF (3) i PEF_KOR (3), czyli UBL 2.1.
// Nie pokazujemy ich, tylko nazywamy wprost — do v1.9.8 komunikat mówił „nie jest dokumentem KSeF".
const NS_UBL = [
  "urn:oasis:names:specification:ubl:schema:xsd:Invoice-2",
  "urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2"
];

// Router typu dokumentu. UWAGA: dla faktur ustawia globalne `ns` jako efekt uboczny.
// Zwraca 'FA3' | 'FA_RR' | 'UPO' | null
function detectDocType(xmlDom) {
  const root = xmlDom && xmlDom.documentElement;
  if (!root) return null;
  const uri = root.namespaceURI || "";
  if (uri === NS_FA3)   { setDocNs(NS_FA3);   return "FA3"; }
  if (uri === NS_FA_RR) { setDocNs(NS_FA_RR); return "FA_RR"; }
  if (uri === NS_UPO && root.localName === "Potwierdzenie") return "UPO";
  return null;
}

// Wspólny komunikat dla nierozpoznanego dokumentu — jedno miejsce prawdy, żeby lista
// obsługiwanych typów nie rozjechała się między czterema wejściami (wizualizator,
// panel PDF, batch, przykłady).
function unsupportedDocMessage(xmlDom) {
  const root = xmlDom && xmlDom.documentElement;
  const uri = root ? (root.namespaceURI || "") : "";
  if (NS_UBL.includes(uri))
    return "To faktura w formacie PEF (UBL), używanym w zamówieniach publicznych. KSeFeusz jeszcze jej nie obsługuje. Potrzebujesz tego? Napisz na kontakt@ksefeusz.pl.";
  const legacy = LEGACY_INVOICE_SCHEMAS[uri];
  if (legacy) return "Plik jest fakturą " + legacy + ". KSeFeusz obsługuje faktury FA(3) i VAT RR.";
  if (root && root.localName === "Faktura")
    return "Nieobsługiwana przestrzeń nazw faktury. Obsługiwane są schematy FA(3) i FA_RR (faktura VAT RR).";
  return "Plik XML nie jest dokumentem KSeF. Obsługiwane są faktury FA(3), faktury VAT RR i pliki UPO.";
}

// ============================================================================
// SŁOWNIKI
// ============================================================================
const paymentMap = { "1":"Gotówka", "2":"Karta", "3":"Bon", "4":"Czek", "5":"Kredyt", "6":"Przelew", "7":"Mobilna" };
const vatRateMap = {
  "23": "23%", "22": "22%", "8": "8%", "7": "7%", "5": "5%", "4": "4%", "3": "3%",
  "0 KR": "0% (kraj)", "0 WDT": "0% (WDT)", "0 EX": "0% (eksport)",
  "zw": "zwolnione", "oo": "odwrotne obciążenie",
  "np I": "niepodlegające (poza kraj)", "np II": "niepodlegające (art. 100)"
};
// Etykiety wg §10 ust. 3 pkt 1-2 rozporządzenia w sprawie JPK_VAT z deklaracją.
// Uwaga: numeracja bywa mylona — GTU_12 to usługi niematerialne, transport dopiero GTU_13.
const gtuMap = {
  "GTU_01": "GTU_01 Alkohol", "GTU_02": "GTU_02 Paliwa", "GTU_03": "GTU_03 Oleje opałowe i smarowe",
  "GTU_04": "GTU_04 Tytoń", "GTU_05": "GTU_05 Odpady", "GTU_06": "GTU_06 Urządzenia elektroniczne",
  "GTU_07": "GTU_07 Pojazdy", "GTU_08": "GTU_08 Metale szlachetne i nieszlachetne",
  "GTU_09": "GTU_09 Leki i wyroby medyczne", "GTU_10": "GTU_10 Budynki, budowle i grunty",
  "GTU_11": "GTU_11 Uprawnienia do emisji gazów cieplarnianych", "GTU_12": "GTU_12 Usługi niematerialne",
  "GTU_13": "GTU_13 Usługi transportowe i magazynowe"
};
const procedureMap = {
  "WSTO_EE": "WSTO_EE", "IED": "IED", "TT_D": "TT_D", "I_42": "I_42",
  "I_63": "I_63", "B_SPV": "B_SPV", "B_SPV_DOSTAWA": "B_SPV_DOSTAWA",
  "B_MPV_PROWIZJA": "B_MPV_PROWIZJA"
};
const correctionTypeMap = {
  "1": "Korekta w dacie faktury pierwotnej",
  "2": "Korekta w dacie wystawienia",
  "3": "Korekta w innej dacie"
};
const invoiceTypeMap = {
  "VAT": "FAKTURA", "KOR": "FAKTURA KORYGUJĄCA", "ZAL": "FAKTURA ZALICZKOWA",
  "ROZ": "FAKTURA ROZLICZENIOWA", "UPR": "FAKTURA UPROSZCZONA",
  "KOR_ZAL": "FAKTURA KORYGUJĄCA FAKTURĘ ZALICZKOWĄ", "KOR_ROZ": "FAKTURA KORYGUJĄCA FAKTURĘ ROZLICZENIOWĄ"
};
const roleMap = {
  "1": "Faktor", "2": "Odbiorca", "3": "Podmiot pierwotny", "4": "Dodatkowy nabywca",
  "5": "Wystawca faktury", "6": "Dokonujący płatności", "7": "JST - wystawca",
  "8": "JST - odbiorca", "9": "Członek grupy VAT - wystawca",
  "10": "Członek grupy VAT - odbiorca", "11": "Pracownik"
};
const taxpayerStatusMap = {
  "1": "W likwidacji", "2": "Postępowanie restrukturyzacyjne",
  "3": "Upadłość", "4": "Przedsiębiorstwo w spadku"
};
const marzaTypeMap = {
  "P_PMarzy_2": "biura podróży",
  "P_PMarzy_3_1": "towary używane",
  "P_PMarzy_3_2": "dzieła sztuki",
  "P_PMarzy_3_3": "kolekcjonerskie/antyki"
};

// Mapy używane w OBU torach renderowania (renderer.js = HTML, main.js = PDF).
// Trzymane tutaj, a nie lokalnie w każdej z funkcji, żeby nie dało się ich
// rozjechać między torami — reszta słowników kodów siedzi w tym samym miejscu.
const transportTypeMap = {   // TRodzajTransportu — schemat NIE MA wartości "6"
  "1": "Morski", "2": "Kolejowy", "3": "Drogowy", "4": "Lotniczy",
  "5": "Przesyłka pocztowa", "7": "Stałe instalacje przesyłowe", "8": "Żegluga śródlądowa"
};
const cargoMap = {           // TLadunek — rodzaj opakowania ładunku
  "1": "Bańka", "2": "Beczka", "3": "Butla", "4": "Karton", "5": "Kanister",
  "6": "Klatka", "7": "Kontener", "8": "Kosz/koszyk", "9": "Łubianka",
  "10": "Opakowanie zbiorcze", "11": "Paczka", "12": "Pakiet", "13": "Paleta",
  "14": "Pojemnik", "15": "Pojemnik do ładunków masowych stałych",
  "16": "Pojemnik do ładunków masowych w postaci płynnej", "17": "Pudełko",
  "18": "Puszka", "19": "Skrzynia", "20": "Worek"
};
const authorizedRoleMap = {  // TRolaPodmiotuUpowaznionego (≠ roleMap, który dotyczy Podmiot3)
  "1": "Organ egzekucyjny", "2": "Komornik sądowy", "3": "Przedstawiciel podatkowy"
};
const bankAccountTypeMap = { // TRachunekWlasnyBanku
  "1": "rach. własny (wierzytelności)", "2": "rach. własny (pobranie)", "3": "rach. własny (gospodarka)"
};

// ============================================================================
// FUNKCJE POMOCNICZE (getText, fmtPrice, fmtQty, isValidUUID)
// ============================================================================

// UWAGA: szuka na DOWOLNEJ głębokości i zwraca pierwsze trafienie. Tam, gdzie ta sama
// nazwa występuje w kontenerze także głębiej (Platnosc → ZaplataCzesciowa), trzeba
// użyć getChildText — patrz niżej.
// Tekst pola z XML (v1.9.3): znaki końca linii wystawcy zostają — tak robi generator rządowy
// (decyzja Jakuba: pokazujemy oryginał; w v1.9.1 PDF zwijał stopkę do jednej linii). Ujednolicamy
// tylko zapis: CR, CRLF, NEL, LS, PS → "\n"; spacje i tabulatory w linii → jedna spacja, linie
// bez wcięć (ładnie sformatowany plik), najwyżej jedna pusta linia z rzędu. Spacja
// nierozdzielająca zostaje. HTML pokazuje te linie przez `white-space: pre-line` (.tekst-xml,
// .kv-w), PDF — pdfmake łamie na "\n" sam. Pułapka 63.
function tekstZXml(v) {
  return String(v).replace(/\r\n?|[\u0085\u2028\u2029]/g, '\n').replace(/[ \t\f\v]+/g, ' ')
    .split('\n').map(l => l.trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function getText(node, tag) {
  if (!node) return "";
  const el = node.getElementsByTagNameNS(ns, tag)[0];
  if (!el) return "";
  return tekstZXml(el.textContent);
}

// Tekst BEZPOŚREDNIEGO dziecka. W Platnosc element ZaplataCzesciowa ma własne
// FormaPlatnosci / PlatnoscInna / OpisPlatnosci i stoi w XML przed polami o tych samych
// nazwach należącymi do całej faktury — getText zwracał więc formę płatności pierwszej
// zapłaty częściowej jako formę płatności faktury (do v1.8.7).
function getChildText(node, tag) {
  if (!node) return "";
  for (const el of node.children) {
    if (el.localName === tag && el.namespaceURI === ns) return tekstZXml(el.textContent);
  }
  return "";
}

// ============================================================================
// TEKST Z XML A HTML (v1.8.8)
// ============================================================================
// Wszystko, co pochodzi z pliku XML, jest tekstem wystawcy faktury. Schemat
// ogranicza większość pól tylko co do długości, więc nazwa, adres czy opis mogą
// zawierać znaki < > & " ' — a plik spoza KSeF może je mieć w każdym polu.
// Wstawione do strony bez zamiany stałyby się kodem HTML.
//
// Zasada: tor HTML dostaje dane po escDeep(), a funkcje budujące HTML wstawiają je
// bez dalszych zabiegów. Wyjątki, które biorą dane SUROWE i escapują je same
// w miejscu wstawienia: boks „Dane do przelewu" (renderPaymentContainerHTML),
// link weryfikacyjny (addQRCode) i tabela panelu „Wiele faktur" (renderBatchTable)
// — bo te same wartości trafiają też tam, gdzie encji HTML być nie może: do schowka,
// do kodu QR i do PDF.
// Tor PDF niczego nie escapuje: pdfmake drukuje tekst dosłownie.

function escHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Kopia danych, w której każdy napis przeszedł przez escHtml. Liczby, wartości
// logiczne i null zostają bez zmian, więc parseFloat, porównania z kodami
// ("1", "KOR", "PLN") i wyszukiwanie w słownikach działają jak na danych surowych.
function escDeep(v) {
  if (typeof v === 'string') return escHtml(v);
  if (Array.isArray(v)) return v.map(escDeep);
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v)) out[k] = escDeep(v[k]);
    return out;
  }
  return v;
}

// Adres z XML wolno zamienić w klikalny link tylko wtedy, gdy jest zwykłym adresem
// http(s). Inaczej (javascript:, data:, adres względny) pokazujemy go jako tekst.
function isHttpUrl(url) {
  return /^https?:\/\//i.test(String(url || ''));
}

// Długie ciągi bez spacji (v1.9.8). Nazwa pozycji może mieć 512 znaków bez jednego odstępu,
// a przeglądarka i pdfmake dają kolumnie co najmniej szerokość najdłuższego słowa — tabela
// wychodziła poza ekran i poza stronę PDF, razem z kolumnami kwot. Ciąg dłuższy niż DLUGI_CIAG
// dzielimy na kawałki, między którymi linia może się złamać; treść się nie zmienia.
// Łącznik nie liczy się do ciągu — po nim linia łamie się i tak.
// Wynik: tablica kawałków (złożone dają ten sam tekst) albo null, gdy nie ma czego dzielić.
const DLUGI_CIAG = 24;
const KAWALEK_CIAGU = 10;
function podzielDlugieCiagi(tekst) {
  const kawalki = [];
  let podzielony = false;
  for (const czesc of String(tekst).split(/([^\s-]+)/)) {
    if (!czesc) continue;
    const znaki = Array.from(czesc);   // całe znaki, nie połówki par zastępczych
    if (znaki.length <= DLUGI_CIAG || /^\s/.test(czesc)) {
      // zwykły tekst zostaje w jednym kawałku
      if (kawalki.length && !kawalki[kawalki.length - 1].ciag) kawalki[kawalki.length - 1].t += czesc;
      else kawalki.push({ t: czesc });
      continue;
    }
    podzielony = true;
    for (let i = 0; i < znaki.length; i += KAWALEK_CIAGU) kawalki.push({ t: znaki.slice(i, i + KAWALEK_CIAGU).join(''), ciag: true });
  }
  return podzielony ? kawalki.map(k => k.t) : null;
}

function formatPrice(value, forPdf = false) {
  if (value === undefined || value === null || value === "") return forPdf ? "0,00" : "0,00";
  
  // Konwersja na liczbę
  let num;
  if (typeof value === 'string') {
    num = parseFloat(value.replace(/\s/g, '').replace(',', '.'));
  } else {
    num = parseFloat(value);
  }
  
  if (isNaN(num)) return forPdf ? "0,00" : "0,00";
  
  // Zaokrąglenie do 2 miejsc
  const rounded = Math.round(num * 100) / 100;
  const fixed = rounded.toFixed(2);
  const parts = fixed.split('.');
  const integerPart = parts[0];
  const decimalPart = parts[1];
  
  // Formatowanie z spacjami co 3 cyfry
  const formattedInteger = integerPart.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  
  if (forPdf) {
    // Dla PDF - zamień zwykłe spacje na niełamliwe Unicode (\u00A0)
    const withNbsp = formattedInteger.replace(/ /g, '\u00A0');
    return `${withNbsp},${decimalPart}`;
  } else {
    // Dla HTML - niełamliwe spacje HTML
    const formattedIntegerHtml = integerPart.replace(/\B(?=(\d{3})+(?!\d))/g, '&nbsp;');
    return `${formattedIntegerHtml},${decimalPart}`;
  }
}
	

// ============================================================================
// LICZBY Z XML — bez zaokrąglania (v1.9.1)
// ============================================================================
// Cena jednostkowa i ilość pokazujemy TAK JAK W XML (decyzja Jakuba, 2026-10-13):
// nigdy nie zaokrąglamy, ucinamy tylko zera na końcu — cena zachowuje co najmniej dwa
// miejsca (15.380 → 15,38; 15.300 → 15,30), ilość schodzi aż do liczby całkowitej
// (1.000 → 1; 1.001 → 1,001). Do v1.9.0 cena szła przez formatPrice (2 miejsca), choć
// schemat dopuszcza 8 (TKwotowy2): 0,5050 zł/kWh wychodziło „0,51". Ilość szła przez
// toFixed(3), choć TIlosci ma 6 miejsc, a 3,5 wychodziło „3,500".
//
// Formatujemy TEKST z pliku, nie liczbę: double trzyma 15–17 cyfr znaczących, a schemat
// dopuszcza 22. Dlatego parsery oddają też surowy tekst (cenaNettoXml, iloscXml…).
// Wartość wyliczoną (liczbę) zamieniamy na tekst przez toFixed(maxMiejsc) — przy okazji
// znika szum obliczeń typu 1,1 − 1 = 0,1000000000009.
// Separator tysięcy jak w formatPrice: w HTML encja &nbsp;, w PDF znak U+00A0.
function formatDziesietna(value, minMiejsc, maxMiejsc, forPdf = false, separatorTysiecy = true) {
  if (value === undefined || value === null || value === '') return '';
  const s = typeof value === 'number'
    ? (isFinite(value) ? value.toFixed(maxMiejsc) : '')
    : String(value).trim().replace(/\s/g, '').replace(',', '.');
  const m = s.match(/^([+-]?)(\d*)(?:\.(\d*))?$/);
  if (!m || (m[2] === '' && !m[3])) return String(value);   // nie liczba — zostaje jak w pliku
  let znak = m[1] === '-' ? '-' : '';
  const calk = m[2].replace(/^0+(?=\d)/, '') || '0';
  let ulamek = (m[3] || '').replace(/0+$/, '');
  while (ulamek.length < minMiejsc) ulamek += '0';
  if (/^0+$/.test(calk) && /^0*$/.test(ulamek)) znak = '';  // „-0,00" → „0,00"
  const sep = forPdf ? ' ' : '&nbsp;';
  const calkTekst = separatorTysiecy ? calk.replace(/\B(?=(\d{3})+(?!\d))/g, sep) : calk;
  return znak + calkTekst + (ulamek ? ',' + ulamek : '');
}

// Cena jednostkowa: P_9A, P_9B, P_10 (FA(3)), P_9AZ (zamówienie), P_7 (RR).
function formatCena(value, forPdf = false) {
  return formatDziesietna(value, 2, 8, forPdf);
}

// Ilość: P_8B, P_8BZ (FA(3)), P_6B (RR).
function fmtQty(value, forPdf = false) {
  return formatDziesietna(value, 0, 6, forPdf);
}

// Ile istotnych miejsc po przecinku ma liczba z XML („15.380" → 2). Wartość wyliczona
// z ceny (np. „Cena po rabacie") dostaje tyle miejsc, ile ma cena, z której powstała.
function miejscaPoPrzecinku(value) {
  const m = String(value ?? '').match(/\.(\d*?)0*$/);
  return m ? m[1].length : 0;
}

// Kurs waluty i inne liczby z XML, które zwyczajowo mają stałą liczbę miejsc (kurs: 4):
// tylko przecinek zamiast kropki, cyfry bez zmian („4.2500" → „4,2500").
function formatLiczbaXml(value) {
  return String(value ?? '').trim().replace('.', ',');
}

// Procent bez „%": z XML — jak w pliku, bez zbędnych zer („19.00" → „19", „33.333333"
// zostaje); wyliczony (liczba, np. rabat) — jedno miejsce po przecinku („10.0" → „10").
// Bez separatora tysięcy: wynik jest ten sam w HTML i w PDF (inaczej PDF dostałby „&nbsp;").
function formatProcent(value) {
  return formatDziesietna(typeof value === 'number' ? Number(value.toFixed(1)) : value, 0, 1, false, false);
}

// Czy wartość z XML jest liczbą różną od zera. Do v1.9.0 dopiski wiersza sprawdzały
// `x !== "0"` — porównanie TEKSTU, więc „0.00" przechodziło i wychodziło „Opust: 0,00".
function niezerowa(value) {
  const n = parseFloat(String(value ?? '').replace(',', '.'));
  return !isNaN(n) && n !== 0;
}

// Data z godziną (TDataCzas): bez przeliczania strefy, bo to dana z XML — „Z" → „UTC",
// przesunięcie → „(UTC+01:00)". Do v1.9.0 „Wytworzono" gubiło „Z" (czas UTC wyglądał na
// polski, różnica 1–2 h), a termin transportu stał surowy („2026-02-27T06:30:00Z").
function formatDataCzas(value) {
  const s = String(value || '').trim();
  const m = s.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(Z|[+-]\d{2}:\d{2})?$/);
  if (!m) return s;
  const strefa = m[3];
  return `${m[1]} ${m[2]}` + (!strefa ? '' : strefa === 'Z' ? ' UTC' : ` (UTC${strefa})`);
}

// ============================================================================
// ADRES — kolejność linii i nazwa kraju (v1.8.7)
// ============================================================================
// KodKraju pokazujemy PEŁNĄ NAZWĄ na KOŃCU adresu, po przecinku
// („45-424 Opole, Polska"), a nie jako prefiks przed AdresL1:
// „PL ul. Kwiatowa 1" czytało się jak „plac".
// Kraj jest zawsze, także dla Polski — to element XML-a, nie ozdobnik.
// Nazwa w języku wizualizacji z Intl.DisplayNames (wbudowane w przeglądarkę,
// bez słownika krajów). Z 254 kodów KodyKrajow_v10-0E Intl nie zna trzech
// (kody specjalne UE) — te są w _countryOverrides. Nieznany kod → sam kod.
// AdresL1/AdresL2 to w schemacie wolny tekst — nie zgadujemy, gdzie jest kod
// pocztowy, tylko zachowujemy linie tak, jak podał je wystawca.

const _countryOverrides = {
  XI: { pl: 'Irlandia Północna', en: 'Northern Ireland', de: 'Nordirland', fr: 'Irlande du Nord', uk: 'Північна Ірландія' },
  XC: { pl: 'Ceuta', en: 'Ceuta', de: 'Ceuta', fr: 'Ceuta', uk: 'Сеута' },
  XL: { pl: 'Melilla', en: 'Melilla', de: 'Melilla', fr: 'Melilla', uk: 'Мелілья' },
};
const _countryNamesCache = {};

function countryName(code) {
  if (!code) return '';
  const lang = (typeof currentLang !== 'undefined' && currentLang) || 'pl';
  const ov = _countryOverrides[code.toUpperCase()];
  if (ov) return ov[lang] || ov.pl;
  try {
    if (!(lang in _countryNamesCache)) {
      _countryNamesCache[lang] = new Intl.DisplayNames([lang], { type: 'region', fallback: 'code' });
    }
    return _countryNamesCache[lang].of(code.toUpperCase()) || code;
  } catch (e) {
    return code;
  }
}

// Adres w jednej linii: „ul. Kwiatowa 8C/2, 01-101 Warszawa, Polska" — po etykiecie
// („Adres koresp.:", „Wysyłka z:"). W bloku podmiotu od v1.9.5 adres w liniach (adresLinie).
function adresInline(adres) {
  if (!adres) return '';
  return [adres.linia1, adres.linia2, countryName(adres.kodKraju)]
    .map(s => (s || '').trim())
    .filter(Boolean)
    .join(', ');
}

// Adres w bloku podmiotu (v1.9.5) — w liniach, jak na fakturach z innych systemów: AdresL1
// („ul. Kwiatowa 8C/2"), AdresL2 („01-101 Warszawa"), kraj po przecinku na końcu ostatniej
// linii. Linie wystawcy z XML — nie zgadujemy, gdzie jest kod pocztowy; gdy wystawca wpisał
// wszystko w AdresL1, jest jedna linia. Zgłoszenie Jakuba: nazwa, ulica, kod i miejscowość,
// NIP, kontakt — w tej kolejności. Adres po etykiecie zostaje w jednej linii (adresInline).
function adresLinie(adres) {
  if (!adres) return [];
  const linie = [adres.linia1, adres.linia2].map(s => (s || '').trim()).filter(Boolean);
  const kraj = countryName(adres.kodKraju);
  if (kraj) {
    if (linie.length) linie[linie.length - 1] += ', ' + kraj;
    else linie.push(kraj);
  }
  return linie;
}

// Adres z numerem GLN, gdy wystawca go podał: „ul. X, 00-000 Y, Polska (GLN: 5901234567890)".
// Dla adresów stojących po etykiecie: korespondencyjnego, miejsc wysyłki, przewoźnika.
// Do v1.8.7 GLN z tych miejsc nie trafiał do wizualizacji. W bloku podmiotu (także
// upoważnionego i danych sprzed korekty w FA_RR) adres stoi w liniach (adresLinie),
// a GLN ma własną pozycję.
function adresZGln(adres) {
  if (!adres) return '';
  const tekst = adresInline(adres);
  if (!adres.gln) return tekst;
  return tekst ? `${tekst} (GLN: ${adres.gln})` : `GLN: ${adres.gln}`;
}

// Adres rozdzielony na pola formularza przelewu (v1.9.7) — tylko dla boksu „Dane do przelewu".
// Na fakturze zostają linie wystawcy (adresLinie). AdresL1/AdresL2 to wolny tekst, więc
// dzielimy wyłącznie adres polski, w którym kod 00-000 występuje dokładnie raz, a układ to
// „ulica, kod miejscowość" albo „kod miejscowość, ulica". W każdym innym przypadku null:
// boks pokazuje adres w całości, nie zgadujemy.
function podzielAdres(adres) {
  if (!adres || (adres.kodKraju || '').toUpperCase() !== 'PL') return null;
  const tekst = [adres.linia1, adres.linia2].filter(Boolean).join(', ')
    .replace(/\s*\n\s*/g, ', ')
    .replace(/[\s,]+(Polska|Poland|PL)[\s.]*$/i, '')
    .trim();
  if ((tekst.match(/(^|[^\d-])\d{2}-\d{3}(?![\d-])/g) || []).length !== 1) return null;

  // Miejscowość bez cyfr, poza numerem urzędu pocztowego na końcu („Kraków 1")
  const MIEJSCOWOSC = "(\\p{L}[\\p{L} .()'’-]*(?: \\d{1,2})?)";
  let ulica, kod, miejscowosc;
  let m = tekst.match(new RegExp('^(.+?)[\\s,;]+(\\d{2}-\\d{3})\\s*' + MIEJSCOWOSC + '$', 'u'));
  if (m) {
    [, ulica, kod, miejscowosc] = m;
  } else {
    m = tekst.match(new RegExp('^(\\d{2}-\\d{3})\\s*' + MIEJSCOWOSC + '\\s*[,;]\\s*(.+)$', 'u'));
    if (!m) return null;
    [, kod, miejscowosc, ulica] = m;
    if (!/\d/.test(ulica)) return null;   // bez numeru to raczej województwo niż ulica
  }
  // „00-001 Warszawa ul. Polna" bez przecinka — nie wiadomo, gdzie kończy się miejscowość
  if (/(^|\s)(ul|al|os|pl)\./i.test(miejscowosc)) return null;
  return { ulica: ulica.trim(), kod, miejscowosc: miejscowosc.trim() };
}

function isValidUUID(uuid) {
  if (!uuid || uuid === "" || uuid === "0") return false;
  return true;
}

// ============================================================================
// PARSER: Podmiot (wersja uniwersalna)
// ============================================================================

function parsePodmiot(node, typ = 'podmiot1') {
  if (!node) return null;
  
  const daneId = node.getElementsByTagNameNS(ns, "DaneIdentyfikacyjne")[0];
  const adres = node.getElementsByTagNameNS(ns, "Adres")[0];
  const adresKoresp = node.getElementsByTagNameNS(ns, "AdresKoresp")[0];
  
  // Podstawowe dane identyfikacyjne
  const result = {
    typ: typ,
    nip: getText(daneId, "NIP"),
    nazwa: getText(daneId, "Nazwa"),
    prefiks: getText(node, "PrefiksPodatnika"),
    idWew: getText(daneId, "IDWew"),
    kodUE: getText(daneId, "KodUE"),
    nrVatUE: getText(daneId, "NrVatUE"),
    kodKrajuId: getText(daneId, "KodKraju"),
    nrID: getText(daneId, "NrID"),
    brakID: getText(daneId, "BrakID") === "1",
    
    // Adres
    adres: adres ? {
      kodKraju: getText(adres, "KodKraju"),
      linia1: getText(adres, "AdresL1"),
      linia2: getText(adres, "AdresL2"),
      gln: getText(adres, "GLN")
    } : null,
    
    adresKoresp: adresKoresp ? {
      kodKraju: getText(adresKoresp, "KodKraju"),
      linia1: getText(adresKoresp, "AdresL1"),
      linia2: getText(adresKoresp, "AdresL2"),
      gln: getText(adresKoresp, "GLN")
    } : null,
    
    // Dodatkowe pola specyficzne dla podmiotu
    nrEORI: getText(node, "NrEORI"),
    nrKlienta: getText(node, "NrKlienta"),
    nrKontrahenta: getText(node, "NrKontrahenta"),   // tylko FA_RR (Podmiot1)
    idNabywcy: getText(node, "IDNabywcy"),
    status: getText(node, "StatusInfoPodatnika"),
    udzial: getText(node, "Udzial"),
    
    // Specjalne dla Podmiot2
    jst: getText(node, "JST"),
    gv: getText(node, "GV"),
    
    // Rola (dla Podmiot3)
    rola: getText(node, "Rola"),
    rolaInna: getText(node, "RolaInna") === "1",
    opisRoli: getText(node, "OpisRoli"),
    
    // Dane kontaktowe
    kontakty: Array.from(node.getElementsByTagNameNS(ns, "DaneKontaktowe")).map(kontakt => {
      const emaile = Array.from(kontakt.getElementsByTagNameNS(ns, "Email")).map(e => e.textContent.trim());
      const telefony = Array.from(kontakt.getElementsByTagNameNS(ns, "Telefon")).map(t => t.textContent.trim());
      return { emaile, telefony };
    })
  };
  
  return result;
}

// ============================================================================
// PARSER: PodmiotUpowazniony
// ============================================================================

function parsePodmiotUpowazniony(node) {
  if (!node) return null;
  
  const daneId = node.getElementsByTagNameNS(ns, "DaneIdentyfikacyjne")[0];
  const adres = node.getElementsByTagNameNS(ns, "Adres")[0];
  const adresKoresp = node.getElementsByTagNameNS(ns, "AdresKoresp")[0];
  
  return {
    nip: getText(daneId, "NIP"),
    nazwa: getText(daneId, "Nazwa"),
    nrEORI: getText(node, "NrEORI"),
    rola: getText(node, "RolaPU"),
    
    adres: adres ? {
      kodKraju: getText(adres, "KodKraju"),
      linia1: getText(adres, "AdresL1"),
      linia2: getText(adres, "AdresL2"),
      gln: getText(adres, "GLN")
    } : null,
    
    adresKoresp: adresKoresp ? {
      kodKraju: getText(adresKoresp, "KodKraju"),
      linia1: getText(adresKoresp, "AdresL1"),
      linia2: getText(adresKoresp, "AdresL2"),
      gln: getText(adresKoresp, "GLN")
    } : null,
    
    kontakty: Array.from(node.getElementsByTagNameNS(ns, "DaneKontaktowe")).map(kontakt => {
      const emaile = Array.from(kontakt.getElementsByTagNameNS(ns, "EmailPU")).map(e => e.textContent.trim());
      const telefony = Array.from(kontakt.getElementsByTagNameNS(ns, "TelefonPU")).map(t => t.textContent.trim());
      return { emaile, telefony };
    })
  };
}

// ============================================================================
// PARSER: Płatność
// ============================================================================

function parsePlatnosc(node) {
  if (!node) return null;

  // TerminPlatnosci może wystąpić do 100 razy (płatność w ratach) — czytamy listę.
  // Do v1.8.7 parser brał [0] i kolejne terminy nie trafiały do wizualizacji.
  const terminy = Array.from(node.getElementsByTagNameNS(ns, "TerminPlatnosci")).map(te => {
    const opisNode = te.getElementsByTagNameNS(ns, "TerminOpis")[0];
    return {
      data: getText(te, "Termin"),
      opis: opisNode ? {
        ilosc: getText(opisNode, "Ilosc"),
        jednostka: getText(opisNode, "Jednostka"),
        zdarzenie: getText(opisNode, "ZdarzeniePoczatkowe")
      } : null
    };
  });

  // Rachunki bankowe
  const rachunki = Array.from(node.getElementsByTagNameNS(ns, "RachunekBankowy")).map(rach => ({
    nrRB: getText(rach, "NrRB"),
    swift: getText(rach, "SWIFT"),
    nazwaBanku: getText(rach, "NazwaBanku"),
    opis: getText(rach, "OpisRachunku"),
    typWlasny: getText(rach, "RachunekWlasnyBanku")
  }));

  const rachunkiFaktora = Array.from(node.getElementsByTagNameNS(ns, "RachunekBankowyFaktora")).map(rach => ({
    nrRB: getText(rach, "NrRB"),
    swift: getText(rach, "SWIFT"),
    nazwaBanku: getText(rach, "NazwaBanku"),
    opis: getText(rach, "OpisRachunku"),
    typWlasny: getText(rach, "RachunekWlasnyBanku")
  }));
  
  // Zapłaty częściowe
  const zaplatyCzesciowe = Array.from(node.getElementsByTagNameNS(ns, "ZaplataCzesciowa")).map(z => ({
    kwota: getText(z, "KwotaZaplatyCzesciowej"),
    data: getText(z, "DataZaplatyCzesciowej"),
    forma: getText(z, "FormaPlatnosci"),
    platnoscInna: getText(z, "PlatnoscInna") === "1",
    opisPlatnosci: getText(z, "OpisPlatnosci")
  }));
  
  const skontoNode = node.getElementsByTagNameNS(ns, "Skonto")[0];
  
  return {
    zaplacono: getText(node, "Zaplacono") === "1",
    dataZaplaty: getText(node, "DataZaplaty"),
    // "1" — zapłacono w części; "2" — zapłacono w CAŁOŚCI, w dwóch lub więcej częściach
    znacznikZaplatyCzesciowej: getText(node, "ZnacznikZaplatyCzesciowej"),
    zaplatyCzesciowe: zaplatyCzesciowe,

    terminy: terminy,

    // getChildText, nie getText: te trzy nazwy występują także w ZaplataCzesciowa,
    // która stoi w XML wcześniej (opis przy getChildText).
    formaPlatnosci: getChildText(node, "FormaPlatnosci"),
    platnoscInna: getChildText(node, "PlatnoscInna") === "1",
    opisPlatnosci: getChildText(node, "OpisPlatnosci"),

    rachunki: rachunki,
    rachunkiFaktora: rachunkiFaktora,
    
    skonto: skontoNode ? {
      warunki: getText(skontoNode, "WarunkiSkonta"),
      wysokosc: getText(skontoNode, "WysokoscSkonta")
    } : null,
    
    linkDoPlatnosci: getText(node, "LinkDoPlatnosci"),
    ipksef: getText(node, "IPKSeF")
  };
}

// ============================================================================
// PARSER: Wiersz faktury (FaWiersz)
// ============================================================================

function parseFaWiersz(node, czyFakturaMarza = false) {
  if (!node) return null;
  
  const safeParse = (val) => {
    if (!val) return 0;
    const cleaned = String(val).replace(/,/g, '.').replace(/\s/g, '');
    const num = parseFloat(cleaned);
    return isNaN(num) ? 0 : num;
  };
  
  const net = safeParse(getText(node, "P_11"));
  const rate = getText(node, "P_12");
  const rateNum = parseFloat(rate) || 0;
  const vatFromXml = safeParse(getText(node, "P_11Vat"));
  const grossFromXml = safeParse(getText(node, "P_11A"));
  
  let cenaNetto = safeParse(getText(node, "P_9A"));
  const cenaBrutto = safeParse(getText(node, "P_9B"));
  const ilosc = safeParse(getText(node, "P_8B"));
  
  let kwotaNetto, kwotaBrutto, kwotaVat;
  let stawkaVatDisplay = t(vatRateMap[rate]) || (rate ? rate + "%" : "—");
  // Procedura OSS: P_12 puste, stawka państwa konsumpcji w P_12_XII — w kolumnie VAT% („19% OSS"),
  // do v1.9.2 stało tam „—", a stawka w dopisku pod opisem (v1.9.3).
  if (!rate && getText(node, "P_12_XII")) stawkaVatDisplay = `${formatProcent(getText(node, "P_12_XII"))}% OSS`;
  
  // Sprawdź czy to procedura marży (brak stawki VAT)
  const czyMarza = !rate && grossFromXml > 0 && cenaBrutto > 0;
  
  if (czyMarza) {
    // Procedura marży - pokazujemy tylko brutto
    kwotaNetto = 0;
    kwotaBrutto = grossFromXml;
    kwotaVat = 0;
    stawkaVatDisplay = t("marża");
  }
  // Sprawdź czy mamy wartości brutto, a brakuje netto (faktura w cenach brutto)
  else if (grossFromXml > 0 && net === 0 && rateNum > 0) {
    kwotaBrutto = grossFromXml;
    kwotaNetto = kwotaBrutto / (1 + rateNum / 100);
    kwotaVat = kwotaBrutto - kwotaNetto;
    
    kwotaNetto = Math.round(kwotaNetto * 100) / 100;
    kwotaVat = Math.round(kwotaVat * 100) / 100;
  } 
  // Sprawdź czy mamy cenę brutto, a brakuje ceny netto
  else if (cenaBrutto > 0 && cenaNetto === 0 && rateNum > 0) {
    if (grossFromXml > 0) {
      kwotaBrutto = grossFromXml;
      kwotaNetto = kwotaBrutto / (1 + rateNum / 100);
      kwotaVat = kwotaBrutto - kwotaNetto;
    } else {
      kwotaBrutto = cenaBrutto * ilosc;
      kwotaNetto = kwotaBrutto / (1 + rateNum / 100);
      kwotaVat = kwotaBrutto - kwotaNetto;
    }
    
    kwotaNetto = Math.round(kwotaNetto * 100) / 100;
    kwotaVat = Math.round(kwotaVat * 100) / 100;
  } 
  // Standardowy przypadek
  else {
    kwotaNetto = net;
    kwotaBrutto = grossFromXml;
    kwotaVat = vatFromXml;
    
    if (kwotaVat === 0 && kwotaNetto !== 0 && rateNum > 0) {
      kwotaVat = kwotaNetto * (rateNum / 100);
      kwotaVat = Math.round(kwotaVat * 100) / 100;
    }

    if (kwotaBrutto === 0 && kwotaNetto !== 0) {
      if (kwotaVat !== 0) {
        kwotaBrutto = kwotaNetto + kwotaVat;
      } else if (rateNum > 0) {
        kwotaVat = kwotaNetto * (rateNum / 100);
        kwotaVat = Math.round(kwotaVat * 100) / 100;
        kwotaBrutto = kwotaNetto + kwotaVat;
      } else {
        kwotaBrutto = kwotaNetto;
      }
    }
  }
  
  // Wylicz cenę jednostkową netto jeśli faktura wystawiona w cenach brutto (P_9B bez P_9A).
  // Nie dotyczy marży — tam cena netto jednostkowa nie jest ujawniana z definicji.
  if (cenaBrutto > 0 && cenaNetto === 0 && !czyMarza) {
    if (rateNum > 0) {
      cenaNetto = Math.round(cenaBrutto / (1 + rateNum / 100) * 10000) / 10000;
    } else {
      cenaNetto = cenaBrutto; // stawka 0%, zw, np — netto = brutto
    }
  }

  // Dla stawek zwolnionych
  if (rate === 'zw' || rate === 'oo') {
    if (grossFromXml > 0 && kwotaNetto === 0) {
      kwotaNetto = grossFromXml;
      kwotaVat = 0;
    }
  }
  
  const znaczniki = [];
  const gtu = getText(node, "GTU");
  if (gtu) znaczniki.push(gtu);
  const procedura = getText(node, "Procedura");
  if (procedura) znaczniki.push(procedura);
  const zal15 = getText(node, "P_12_Zal_15");
  if (zal15 === "1") znaczniki.push("Zał.15");
  
  return {
    nrWiersza: getText(node, "NrWierszaFa"),
    uuid: getText(node, "UU_ID"),
    stanPrzed: getText(node, "StanPrzed") === "1",
    
    opis: getText(node, "P_7"),
    indeks: getText(node, "Indeks"),
    gtin: getText(node, "GTIN"),
    pkwiu: getText(node, "PKWiU"),
    cn: getText(node, "CN"),
    pkob: getText(node, "PKOB"),
    
    ilosc: ilosc,
    iloscXml: getText(node, "P_8B"),        // tekst z pliku — do wyświetlenia (fmtQty)
    jednostka: getText(node, "P_8A"),

    cenaNetto: cenaNetto,
    cenaBrutto: cenaBrutto,
    cenaNettoXml: getText(node, "P_9A"),    // tekst z pliku — do wyświetlenia (formatCena)
    cenaBruttoXml: getText(node, "P_9B"),
    opusty: getText(node, "P_10"),
    
    kwotaNetto: kwotaNetto,
    kwotaVat: kwotaVat,
    kwotaBrutto: kwotaBrutto,
    kwotaVatZXml: vatFromXml,
    kwotaBruttoZXml: grossFromXml,
    
    stawkaVat: rate,
    stawkaVatDisplay: stawkaVatDisplay,
    stawkaOSS: getText(node, "P_12_XII"),
    
    kwotaAkcyzy: getText(node, "KwotaAkcyzy"),
    dataPozycji: getText(node, "P_6A"),
    kursWaluty: getText(node, "KursWaluty"),
    
    gtu: gtu,
    gtuDisplay: t(gtuMap[gtu]) || gtu,
    procedura: procedura,
    proceduraDisplay: procedureMap[procedura] || procedura,
    zal15: zal15 === "1",
    
    znaczniki: znaczniki,
    czyMarza: czyMarza
  };
}

// ============================================================================
// PARSER: Dane faktury (Fa)
// ============================================================================

function parseFa(faNode) {
  if (!faNode) return null;
  
  const okresFaNode = faNode.getElementsByTagNameNS(ns, "OkresFa")[0];
  const daneKorygList = Array.from(faNode.getElementsByTagNameNS(ns, "DaneFaKorygowanej"));
  
  // Podsumowanie VAT - zbierz wszystkie pola
  const vatSummary = {
    p13_1: getText(faNode, "P_13_1"),
    p14_1: getText(faNode, "P_14_1"),
    p14_1w: getText(faNode, "P_14_1W"),
    p13_2: getText(faNode, "P_13_2"),
    p14_2: getText(faNode, "P_14_2"),
    p14_2w: getText(faNode, "P_14_2W"),
    p13_3: getText(faNode, "P_13_3"),
    p14_3: getText(faNode, "P_14_3"),
    p14_3w: getText(faNode, "P_14_3W"),
    p13_4: getText(faNode, "P_13_4"),
    p14_4: getText(faNode, "P_14_4"),
    p14_4w: getText(faNode, "P_14_4W"),
    p13_5: getText(faNode, "P_13_5"),
    p14_5: getText(faNode, "P_14_5"),
    p13_6_1: getText(faNode, "P_13_6_1"),
    p13_6_2: getText(faNode, "P_13_6_2"),
    p13_6_3: getText(faNode, "P_13_6_3"),
    p13_7: getText(faNode, "P_13_7"),
    p13_8: getText(faNode, "P_13_8"),
    p13_9: getText(faNode, "P_13_9"),
    p13_10: getText(faNode, "P_13_10"),
    p13_11: getText(faNode, "P_13_11"),
    p15: getText(faNode, "P_15")
  };
  
  return {
    kodWaluty: getText(faNode, "KodWaluty"),
    dataWystawienia: getText(faNode, "P_1"),
    miejsceWystawienia: getText(faNode, "P_1M"),
    nrFaktury: getText(faNode, "P_2"),
    rodzaj: getText(faNode, "RodzajFaktury"),
    rodzajDisplay: t(invoiceTypeMap[getText(faNode, "RodzajFaktury")]) || t("FAKTURA"),
    
    dataSprzedazy: getText(faNode, "P_6"),
    okresSprzedazy: okresFaNode ? {
      od: getText(okresFaNode, "P_6_Od"),
      do: getText(okresFaNode, "P_6_Do")
    } : null,
    
    wz: Array.from(faNode.getElementsByTagNameNS(ns, "WZ")).map(w => w.textContent.trim()),
    
    vatSummary: vatSummary,
    
    // Korekty
    przyczynaKorekty: getText(faNode, "PrzyczynaKorekty"),
    typKorekty: getText(faNode, "TypKorekty"),
    typKorektyDisplay: t(correctionTypeMap[getText(faNode, "TypKorekty")]) || getText(faNode, "TypKorekty"),
    daneKorygowane: daneKorygList.map(dk => ({
      data: getText(dk, "DataWystFaKorygowanej"),
      nr: getText(dk, "NrFaKorygowanej"),
      nrKSeF: getText(dk, "NrKSeFFaKorygowanej"),
      pozaKSeF: getText(dk, "NrKSeFN") === "1"
    })),
    okresFaKorygowanej: getText(faNode, "OkresFaKorygowanej"),
    nrFaKorygowany: getText(faNode, "NrFaKorygowany"),
    zaliczkiCzesciowe: parseZaliczkaCzesciowa(faNode),
	podmiot1K: faNode.getElementsByTagNameNS(ns, "Podmiot1K")[0] ? 
    parsePodmiot1K(faNode.getElementsByTagNameNS(ns, "Podmiot1K")[0]) : null,
	
    // Dodatkowe znaczniki
    fp: getText(faNode, "FP") === "1",
    tp: getText(faNode, "TP") === "1",
    zwrotAkcyzy: getText(faNode, "ZwrotAkcyzy") === "1",
    
    kursWalutyZ: getText(faNode, "KursWalutyZ"),
    p15zk: getText(faNode, "P_15ZK"),
    kursWalutyZK: getText(faNode, "KursWalutyZK"),
    
    // Faktury zaliczkowe
    fakturyZaliczkowe: Array.from(faNode.getElementsByTagNameNS(ns, "FakturaZaliczkowa")).map(fz => ({
      nrKSeF: getText(fz, "NrKSeFFaZaliczkowej"),
      nrPoza: getText(fz, "NrFaZaliczkowej"),
      znacznik: getText(fz, "NrKSeFZN") === "1"
    })),
    
    // Dodatkowe opisy
    dodatkoweOpisy: Array.from(faNode.getElementsByTagNameNS(ns, "DodatkowyOpis")).map(opis => ({
      nrWiersza: getText(opis, "NrWiersza"),
      klucz: getText(opis, "Klucz"),
      wartosc: getText(opis, "Wartosc")
    }))
  };
}

// ============================================================================
// PARSER: Adnotacje
// ============================================================================

function parseAdnotacje(node) {
  if (!node) return null;
  
  const zwolnienieNode = node.getElementsByTagNameNS(ns, "Zwolnienie")[0];
  const noweSrodkiNode = node.getElementsByTagNameNS(ns, "NoweSrodkiTransportu")[0];
  const pMarzyNode = node.getElementsByTagNameNS(ns, "PMarzy")[0];
  
  // Nowe środki transportu
  let noweSrodki = null;
  if (noweSrodkiNode && getText(noweSrodkiNode, "P_22N") === "1") {
    noweSrodki = { p22n: true, pojazdy: [] };
  } else if (noweSrodkiNode && getText(noweSrodkiNode, "P_22") === "1") {
    noweSrodki = {
      p42_5: getText(noweSrodkiNode, "P_42_5") === "1",
      pojazdy: Array.from(noweSrodkiNode.getElementsByTagNameNS(ns, "NowySrodekTransportu")).map(pojazd => ({
        dataDopuszczenia: getText(pojazd, "P_22A"),
        nrWiersza: getText(pojazd, "P_NrWierszaNST"),
        marka: getText(pojazd, "P_22BMK"),
        model: getText(pojazd, "P_22BMD"),
        kolor: getText(pojazd, "P_22BK"),
        nrRej: getText(pojazd, "P_22BNR"),
        rokProd: getText(pojazd, "P_22BRP"),
        przebieg: getText(pojazd, "P_22B"),
        vin: getText(pojazd, "P_22B1"),
        nadwozie: getText(pojazd, "P_22B2"),
        podwozie: getText(pojazd, "P_22B3"),
        rama: getText(pojazd, "P_22B4"),
        typ: getText(pojazd, "P_22BT"),
        godzinyLodz: getText(pojazd, "P_22C"),
        kadlub: getText(pojazd, "P_22C1"),
        godzinySamolot: getText(pojazd, "P_22D"),
        fabryczny: getText(pojazd, "P_22D1")
      }))
    };
  }
  
  return {
    p16: getText(node, "P_16"),
    p17: getText(node, "P_17"),
    p18: getText(node, "P_18"),
    p18a: getText(node, "P_18A"),
    p23: getText(node, "P_23"),
    
    zwolnienie: zwolnienieNode ? {
      p19: getText(zwolnienieNode, "P_19") === "1",
      p19a: getText(zwolnienieNode, "P_19A"),
      p19b: getText(zwolnienieNode, "P_19B"),
      p19c: getText(zwolnienieNode, "P_19C"),
      p19n: getText(zwolnienieNode, "P_19N") === "1"
    } : null,
    
    noweSrodkiTransportu: noweSrodki,
    
    proceduraMarzy: pMarzyNode ? {
      wystepuje: getText(pMarzyNode, "P_PMarzy") === "1",
      brak: getText(pMarzyNode, "P_PMarzyN") === "1",
      biuraPodrozy: getText(pMarzyNode, "P_PMarzy_2") === "1",
      towaryUzywane: getText(pMarzyNode, "P_PMarzy_3_1") === "1",
      dzielaSztuki: getText(pMarzyNode, "P_PMarzy_3_2") === "1",
      antyki: getText(pMarzyNode, "P_PMarzy_3_3") === "1"
    } : null
  };
}

// ============================================================================
// PARSER: Warunki transakcji
// ============================================================================

function parseWarunkiTransakcji(node) {
  if (!node) return null;
  
  // Umowy
  const umowy = Array.from(node.getElementsByTagNameNS(ns, "Umowy")).map(u => ({
    data: getText(u, "DataUmowy"),
    nr: getText(u, "NrUmowy")
  }));
  
  const zamowienia = Array.from(node.getElementsByTagNameNS(ns, "Zamowienia")).map(z => ({
    data: getText(z, "DataZamowienia"),
    nr: getText(z, "NrZamowienia")
  }));
  
  const partie = Array.from(node.getElementsByTagNameNS(ns, "NrPartiiTowaru")).map(p => p.textContent.trim());
  
  // Transport
  const transporty = Array.from(node.getElementsByTagNameNS(ns, "Transport")).map(t => {
    const przewoznikNode = t.getElementsByTagNameNS(ns, "Przewoznik")[0];
    const przewoznikDane = przewoznikNode ? przewoznikNode.getElementsByTagNameNS(ns, "DaneIdentyfikacyjne")[0] : null;
    const przewoznikAdres = przewoznikNode ? przewoznikNode.getElementsByTagNameNS(ns, "AdresPrzewoznika")[0] : null;
    
    const wysylkaZ = t.getElementsByTagNameNS(ns, "WysylkaZ")[0];
    const wysylkaDo = t.getElementsByTagNameNS(ns, "WysylkaDo")[0];
    const wysylkaPrzez = Array.from(t.getElementsByTagNameNS(ns, "WysylkaPrzez"));
    
    return {
      rodzaj: getText(t, "RodzajTransportu"),
      transportInny: getText(t, "TransportInny") === "1",
      opisInnegoTransportu: getText(t, "OpisInnegoTransportu"),
      
      przewoznik: przewoznikNode ? {
        nip: getText(przewoznikDane, "NIP"),
        nazwa: getText(przewoznikDane, "Nazwa"),
        kodUE: getText(przewoznikDane, "KodUE"),
        nrVatUE: getText(przewoznikDane, "NrVatUE"),
        kodKrajuId: getText(przewoznikDane, "KodKraju"),
        nrID: getText(przewoznikDane, "NrID"),
        brakID: getText(przewoznikDane, "BrakID") === "1",
        adres: przewoznikAdres ? {
          kodKraju: getText(przewoznikAdres, "KodKraju"),
          linia1: getText(przewoznikAdres, "AdresL1"),
          linia2: getText(przewoznikAdres, "AdresL2"),
          gln: getText(przewoznikAdres, "GLN")
        } : null
      } : null,
      
      nrZlecenia: getText(t, "NrZleceniaTransportu"),
      
      ladunek: getText(t, "OpisLadunku"),
      ladunekInny: getText(t, "LadunekInny") === "1",
      opisInnegoLadunku: getText(t, "OpisInnegoLadunku"),
      jednostkaOpakowania: getText(t, "JednostkaOpakowania"),
      
      dataRozp: getText(t, "DataGodzRozpTransportu"),
      dataZak: getText(t, "DataGodzZakTransportu"),
      
      wysylkaZ: wysylkaZ ? {
        kodKraju: getText(wysylkaZ, "KodKraju"),
        linia1: getText(wysylkaZ, "AdresL1"),
        linia2: getText(wysylkaZ, "AdresL2"),
        gln: getText(wysylkaZ, "GLN")
      } : null,
      
      wysylkaDo: wysylkaDo ? {
        kodKraju: getText(wysylkaDo, "KodKraju"),
        linia1: getText(wysylkaDo, "AdresL1"),
        linia2: getText(wysylkaDo, "AdresL2"),
        gln: getText(wysylkaDo, "GLN")
      } : null,
      
      wysylkaPrzez: wysylkaPrzez.map(wp => ({
        kodKraju: getText(wp, "KodKraju"),
        linia1: getText(wp, "AdresL1"),
        linia2: getText(wp, "AdresL2"),
        gln: getText(wp, "GLN")
      }))
    };
  });
  
  return {
    umowy: umowy,
    zamowienia: zamowienia,
    partie: partie,
    warunkiDostawy: getText(node, "WarunkiDostawy"),
    kursUmowny: getText(node, "KursUmowny"),
    walutaUmowna: getText(node, "WalutaUmowna"),
    podmiotPosredniczacy: getText(node, "PodmiotPosredniczacy") === "1",
    transporty: transporty
  };
}

// ============================================================================
// PARSER: Stopka
// ============================================================================

function parseStopka(node) {
  if (!node) return null;
  
  const informacje = Array.from(node.getElementsByTagNameNS(ns, "Informacje")).map(i => ({
    stopkaFaktury: getText(i, "StopkaFaktury")
  }));
  
  const rejestry = Array.from(node.getElementsByTagNameNS(ns, "Rejestry")).map(r => ({
    pelnaNazwa: getText(r, "PelnaNazwa"),
    krs: getText(r, "KRS"),
    regon: getText(r, "REGON"),
    bdo: getText(r, "BDO")
  }));
  
  return {
    informacje: informacje,
    rejestry: rejestry
  };
}

// ============================================================================
// PARSER: Załącznik
// ============================================================================

function parseZalacznik(node) {
  if (!node) return null;
  
  const bloki = Array.from(node.getElementsByTagNameNS(ns, "BlokDanych")).map(blok => {
    const metaDane = Array.from(blok.getElementsByTagNameNS(ns, "MetaDane")).map(m => ({
      klucz: getText(m, "ZKlucz"),
      wartosc: getText(m, "ZWartosc")
    }));
    
    const akapity = Array.from(blok.getElementsByTagNameNS(ns, "Akapit")).map(a => a.textContent.trim());
    
    const tabele = Array.from(blok.getElementsByTagNameNS(ns, "Tabela")).map(tabela => {
      const tMetaDane = Array.from(tabela.getElementsByTagNameNS(ns, "TMetaDane")).map(m => ({
        klucz: getText(m, "TKlucz"),
        wartosc: getText(m, "TWartosc")
      }));
      
      const naglowek = tabela.getElementsByTagNameNS(ns, "TNaglowek")[0];
      const kolumny = naglowek ? Array.from(naglowek.getElementsByTagNameNS(ns, "Kol")).map(k => ({
        nazwa: getText(k, "NKom"),
        typ: k.getAttribute("Typ")
      })) : [];
      
      const wiersze = Array.from(tabela.getElementsByTagNameNS(ns, "Wiersz")).map(w => 
        Array.from(w.getElementsByTagNameNS(ns, "WKom")).map(kom => kom.textContent.trim())
      );
      
      const suma = tabela.getElementsByTagNameNS(ns, "Suma")[0];
      const sumaKomorki = suma ? Array.from(suma.getElementsByTagNameNS(ns, "SKom")).map(s => s.textContent.trim()) : [];
      
      return {
        opis: getText(tabela, "Opis"),
        metaDane: tMetaDane,
        kolumny: kolumny,
        wiersze: wiersze,
        suma: sumaKomorki
      };
    });
    
    return {
      naglowek: getText(blok, "ZNaglowek"),
      metaDane: metaDane,
      akapity: akapity,
      tabele: tabele
    };
  });
  
  return {
    bloki: bloki
  };
}

// ============================================================================
// PARSER: Rozliczenie
// ============================================================================

function parseRozliczenie(node) {
  if (!node) return null;
  
  // Obciążenia
  const obciazenia = Array.from(node.getElementsByTagNameNS(ns, "Obciazenia")).map(obc => ({
    kwota: getText(obc, "Kwota"),
    powod: getText(obc, "Powod")
  }));
  
  const sumaObciazen = getText(node, "SumaObciazen");
  
  // Odliczenia
  const odliczenia = Array.from(node.getElementsByTagNameNS(ns, "Odliczenia")).map(odl => ({
    kwota: getText(odl, "Kwota"),
    powod: getText(odl, "Powod")
  }));
  
  const sumaOdliczen = getText(node, "SumaOdliczen");
  
  // Do zapłaty / Do rozliczenia
  const doZaplaty = getText(node, "DoZaplaty");
  const doRozliczenia = getText(node, "DoRozliczenia");
  
  return {
    obciazenia: obciazenia,
    sumaObciazen: sumaObciazen,
    odliczenia: odliczenia,
    sumaOdliczen: sumaOdliczen,
    doZaplaty: doZaplaty,
    doRozliczenia: doRozliczenia
  };
}

// ============================================================================
// PARSER: Zamowienie
// ============================================================================

function parseZamowienie(node) {
  if (!node) return null;
  
  const wartoscZamowienia = getText(node, "WartoscZamowienia");
  
  // Wiersze zamówienia
  const wiersze = Array.from(node.getElementsByTagNameNS(ns, "ZamowienieWiersz")).map(w => {
    // Obliczenia VAT dla zamówienia
    const netto = parseFloat(getText(w, "P_11NettoZ") || 0);
    const vatZ = getText(w, "P_11VatZ");
    const stawka = getText(w, "P_12Z");
    
    let vat;
    if (vatZ && vatZ !== "0") {
      vat = parseFloat(vatZ);
    } else {
      vat = netto * (parseFloat(stawka) || 0) / 100;
    }
    
    // Znaczniki
    const znaczniki = [];
    const gtuZ = getText(w, "GTUZ");
    if (gtuZ) znaczniki.push(gtuZ);
    const proceduraZ = getText(w, "ProceduraZ");
    if (proceduraZ) znaczniki.push(proceduraZ);
    const zal15Z = getText(w, "P_12Z_Zal_15");
    if (zal15Z === "1") znaczniki.push("Zał.15");
    
    return {
      nrWiersza: getText(w, "NrWierszaZam"),
      uuid: getText(w, "UU_IDZ"),               // DODANE
      stanPrzed: getText(w, "StanPrzedZ") === "1",
      
      opis: getText(w, "P_7Z"),
      indeks: getText(w, "IndeksZ"),
      gtin: getText(w, "GTINZ"),
      pkwiu: getText(w, "PKWiUZ"),
      cn: getText(w, "CNZ"),
      pkob: getText(w, "PKOBZ"),
      
      ilosc: getText(w, "P_8BZ"),
      jednostka: getText(w, "P_8AZ"),
      
      cenaNetto: getText(w, "P_9AZ"),
      kwotaNetto: netto,
      kwotaVat: vat,              // P_11VatZ albo wyliczone ze stawki — do obliczeń
      kwotaVatXml: vatZ,          // tylko P_11VatZ z XML — to trafia do wizualizacji
      
      stawkaVat: stawka,
      stawkaVatDisplay: t(vatRateMap[stawka]) || (stawka ? stawka + "%" : "")
        || (getText(w, "P_12Z_XII") ? `${formatProcent(getText(w, "P_12Z_XII"))}% OSS` : ""),   // OSS jak w wierszach faktury
      stawkaOSS: getText(w, "P_12Z_XII"),
      
      kwotaAkcyzy: getText(w, "KwotaAkcyzyZ"),
      
      gtu: gtuZ,
      gtuDisplay: t(gtuMap[gtuZ]) || gtuZ,
      procedura: proceduraZ,
      proceduraDisplay: procedureMap[proceduraZ] || proceduraZ,
      zal15: zal15Z === "1",
      
      znaczniki: znaczniki
    };
  });
  
  return {
    wartoscZamowienia: wartoscZamowienia,
    wiersze: wiersze
  };
}

// ============================================================================
// PARSER: ZaliczkaCzesciowa
// ============================================================================

function parseZaliczkaCzesciowa(node) {
  if (!node) return null;
  
  const zaplaty = Array.from(node.getElementsByTagNameNS(ns, "ZaliczkaCzesciowa")).map(z => ({
    dataOtrzymania: getText(z, "P_6Z"),
    kwota: getText(z, "P_15Z"),
    kursWaluty: getText(z, "KursWalutyZW")
  }));
  
  return {
    zaplaty: zaplaty
  };
}

// ============================================================================
// PARSER: Podmiot1K (dane sprzedawcy przed korektą)
// ============================================================================

function parsePodmiot1K(node) {
  if (!node) return null;
  
  const daneId = node.getElementsByTagNameNS(ns, "DaneIdentyfikacyjne")[0];
  const adres = node.getElementsByTagNameNS(ns, "Adres")[0];
  
  return {
    prefiks: getText(node, "PrefiksPodatnika"),
    nip: getText(daneId, "NIP"),
    nazwa: getText(daneId, "Nazwa"),
    adres: adres ? {
      kodKraju: getText(adres, "KodKraju"),
      linia1: getText(adres, "AdresL1"),
      linia2: getText(adres, "AdresL2"),
      gln: getText(adres, "GLN")
    } : null
  };
}

// ============================================================================
// FA_RR — faktura VAT RR (rolnik ryczałtowy, art. 116 ustawy o VAT)
// ----------------------------------------------------------------------------
// Odwrócony kierunek dokumentu: Podmiot1 to DOSTAWCA (rolnik ryczałtowy),
// Podmiot2 to NABYWCA — i to nabywca wystawia fakturę.
// Dokument jest wyłącznie krajowy, więc etykiety NIE przechodzą przez t()
// (patrz decyzja o braku i18n w CLAUDE.md).
// ============================================================================

// Zryczałtowany zwrot podatku — schemat dopuszcza tylko dwie stawki
const rrStawkaMap = { "6.5": "6,5%", "7": "7%" };

// Osobna mapa form płatności: w FA_RR "1" znaczy przelew, w FA(3) "1" to gotówka
const rrPaymentMap = { "1": "Przelew" };

const rrInvoiceTypeMap = {
  "VAT_RR": "FAKTURA VAT RR",
  "KOR_VAT_RR": "FAKTURA KORYGUJĄCA VAT RR"
};

// FA_RR ma czwarty typ korekty, którego nie ma w FA(3)
const rrCorrectionTypeMap = {
  "1": "Korekta w dacie ujęcia faktury pierwotnej",
  "2": "Korekta w dacie wystawienia korekty",
  "3": "Korekta w innej dacie",
  "4": "Korekta w dacie zwrotu należności"
};

// ============================================================================
// PARSER: wiersz faktury RR (FakturaRRWiersz)
// ============================================================================
// Nazwy pól celowo zbliżone do parseFaWiersz tam, gdzie karmią wspólny kod:
// nrWiersza / uuid / stanPrzed / gtin / ilosc czyta groupCorrectionRows bez zmian.
// Kwoty mają nazwy własne dla RR — "netto" i "VAT" w tym dokumencie nie występują.
function parseFakturaRRWiersz(node) {
  if (!node) return null;

  const num = (val) => {
    if (!val) return 0;
    const n = parseFloat(String(val).replace(/,/g, ".").replace(/\s/g, ""));
    return isNaN(n) ? 0 : n;
  };

  const stawka = getText(node, "P_9");

  return {
    nrWiersza: getText(node, "NrWierszaFa"),
    uuid: getText(node, "UU_ID"),
    stanPrzed: getText(node, "StanPrzed") === "1",

    dataNabycia: getText(node, "P_4AA"),
    nazwa: getText(node, "P_5"),
    gtin: getText(node, "GTIN"),
    pkwiu: getText(node, "PKWiU"),
    cn: getText(node, "CN"),
    indeks: "",                       // FA_RR nie ma Indeksu — pole dla groupCorrectionRows

    jednostka: getText(node, "P_6A"),
    ilosc: num(getText(node, "P_6B")),
    iloscXml: getText(node, "P_6B"),  // tekst z pliku — do wyświetlenia (fmtQty)
    klasa: getText(node, "P_6C"),     // klasa/jakość — w schemacie wymagana

    cena: num(getText(node, "P_7")),          // cena jednostkowa bez zwrotu
    cenaXml: getText(node, "P_7"),            // tekst z pliku — do wyświetlenia (formatCena)
    wartoscBez: num(getText(node, "P_8")),    // wartość bez kwoty zwrotu
    stawkaZwrotu: stawka,
    stawkaZwrotuDisplay: rrStawkaMap[stawka] || (stawka ? stawka + "%" : "—"),
    kwotaZwrotu: num(getText(node, "P_10")),  // zryczałtowany zwrot podatku
    wartoscZ: num(getText(node, "P_11")),     // wartość wraz z kwotą zwrotu

    kursWaluty: getText(node, "KursWaluty")   // w FA_RR kurs jest PER WIERSZ, nie w nagłówku
  };
}

// ============================================================================
// PARSER: dane faktury RR (FakturaRR)
// ============================================================================
function parseFakturaRR(node) {
  if (!node) return null;

  const rodzaj = getText(node, "RodzajFaktury");
  const typKorekty = getText(node, "TypKorekty");
  const p1kNode = node.getElementsByTagNameNS(ns, "Podmiot1K")[0];
  const p2kNode = node.getElementsByTagNameNS(ns, "Podmiot2K")[0];

  return {
    kodWaluty: getText(node, "KodWaluty"),
    wz: [],   // FA_RR nie ma WZ — pole obecne, bo renderDodatkoweInformacjeHTML je czyta
    miejsceWystawienia: getText(node, "P_1M"),
    dataNabycia: getText(node, "P_4A"),
    dataWystawienia: getText(node, "P_4B"),
    nrFaktury: getText(node, "P_4C"),

    // Podsumowanie — odpowiednik tabelki VAT w FA(3), ale tylko trzy kwoty
    wartoscNabycia: getText(node, "P_11_1"),
    wartoscNabyciaW: getText(node, "P_11_1W"),
    zwrotZryczaltowany: getText(node, "P_11_2"),
    zwrotZryczaltowanyW: getText(node, "P_11_2W"),
    naleznoscOgolem: getText(node, "P_12_1"),
    naleznoscOgolemW: getText(node, "P_12_1W"),
    naleznoscSlownie: getText(node, "P_12_2"),

    rodzaj: rodzaj,
    rodzajDisplay: rrInvoiceTypeMap[rodzaj] || "FAKTURA VAT RR",

    // Korekta
    przyczynaKorekty: getText(node, "PrzyczynaKorekty"),
    typKorekty: typKorekty,
    typKorektyDisplay: rrCorrectionTypeMap[typKorekty] || typKorekty,
    daneKorygowane: Array.from(node.getElementsByTagNameNS(ns, "DaneFaKorygowanej")).map(dk => ({
      data: getText(dk, "DataWystFaKorygowanej"),
      nr: getText(dk, "NrFaKorygowanej"),
      nrKSeF: getText(dk, "NrKSeFFaKorygowanej"),
      pozaKSeF: getText(dk, "NrKSeFN") === "1"
    })),
    nrFaKorygowany: getText(node, "NrFaKorygowany"),
    podmiot1K: p1kNode ? parsePodmiot1K(p1kNode) : null,
    podmiot2K: p2kNode ? parsePodmiot1K(p2kNode) : null,

    // Bez dowodu zapłaty nabywca nie odliczy zryczałtowanego zwrotu — stąd osobna sekcja
    dokumentyZaplaty: Array.from(node.getElementsByTagNameNS(ns, "DokumentZaplaty")).map(d => ({
      nr: getText(d, "NrDokumentu"),
      data: getText(d, "DataDokumentu")
    })),

    dodatkoweOpisy: Array.from(node.getElementsByTagNameNS(ns, "DodatkowyOpis")).map(o => ({
      nrWiersza: getText(o, "NrWiersza"),
      klucz: getText(o, "Klucz"),
      wartosc: getText(o, "Wartosc")
    })),

    wiersze: Array.from(node.getElementsByTagNameNS(ns, "FakturaRRWiersz")).map(parseFakturaRRWiersz)
  };
}

// ============================================================================
// PARSER: płatność RR (Platnosc w FakturaRR)
// ============================================================================
// Osobno od parsePlatnosc, bo FA_RR rozdziela rachunki na dwa elementy:
// RachunekBankowy1 = rachunek ROLNIKA (tam idzie przelew),
// RachunekBankowy2 = rachunek NABYWCY (informacyjnie).
// Nie ma tu Zaplacono, TerminPlatnosci, Skonta ani zapłat częściowych.
function parsePlatnoscRR(node) {
  if (!node) return null;

  const mapRachunki = (tag) => Array.from(node.getElementsByTagNameNS(ns, tag)).map(r => ({
    nrRB: getText(r, "NrRB"),
    swift: getText(r, "SWIFT"),
    nazwaBanku: getText(r, "NazwaBanku"),
    opis: getText(r, "OpisRachunku")
  }));

  const forma = getText(node, "FormaPlatnosci");

  return {
    formaPlatnosci: forma,
    formaPlatnosciDisplay: rrPaymentMap[forma] || forma,
    platnoscInna: getText(node, "PlatnoscInna") === "1",
    opisPlatnosci: getText(node, "OpisPlatnosci"),

    rachunkiRolnika: mapRachunki("RachunekBankowy1"),
    rachunkiNabywcy: mapRachunki("RachunekBankowy2"),

    ipksef: getText(node, "IPKSeF"),
    linkDoPlatnosci: getText(node, "LinkDoPlatnosci")
  };
}
