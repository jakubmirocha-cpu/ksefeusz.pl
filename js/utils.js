// ============================================================================
// utils.js - wersja 1.9.9 (pomocnicze funkcje UI i nawigacji)
// ============================================================================
const APP_VERSION = '1.9.9';
const BUILD_DATE = '2026-12-31';

// ============================================================================
// STAŁE GLOBALNE (UI)
// ============================================================================

let currentXml = null;
let currentFileName = "";
let currentXmlContent = null;
// Numer KSeF wpisany ręcznie w belce wizualizatora (v1.9.2), gdy nie ma go w nazwie pliku —
// dotyczy tylko faktury w podglądzie i żyje do wczytania kolejnego pliku. Bez localStorage
// (polityka prywatności). Ustawia go ustawNumerKSeF (main.js), czyta numerKSeFZPliku (renderer.js).
let numerKSeFWpisany = null;

// ============================================================================
// POMOCNICZE FUNKCJE UI
// ============================================================================

// Jeden licznik dla wszystkich komunikatów: licznik poprzedniego nie chowa następnego.
let komunikatTimer = null;

function showError(msg, ms = 5000) {
  const errorDiv = document.getElementById("errorMessage");
  errorDiv.style.display = "block";
  errorDiv.className = "error-message error";
  errorDiv.textContent = "❌ " + msg;
  clearTimeout(komunikatTimer);
  komunikatTimer = setTimeout(() => { errorDiv.style.display = "none"; }, ms);
}

function showSuccess(msg) {
  const errorDiv = document.getElementById("errorMessage");
  errorDiv.style.display = "block";
  errorDiv.className = "error-message success";
  errorDiv.textContent = "✅ " + msg;
  clearTimeout(komunikatTimer);
  komunikatTimer = setTimeout(() => { errorDiv.style.display = "none"; }, 3000);
}

function showLoading() {
  const loader = document.createElement('div');
  loader.id = 'loader';
  loader.style.cssText = `position: fixed; top: 50%; left: 50%; transform: translate(-50%, -50%); padding: 20px; background: white; border-radius: 10px; box-shadow: 0 4px 20px rgba(0,0,0,0.2); z-index: 2000;`;
  loader.innerHTML = '⏳ Przetwarzanie...';
  document.body.appendChild(loader);
}

function hideLoading() {
  const loader = document.getElementById('loader');
  if (loader) loader.remove();
}

function formatujRachunek(nrRB) {
  if (!nrRB) return "";
  const czystyNr = nrRB.replace(/[\s-]/g, '');
  if (czystyNr.length === 26 && /^\d+$/.test(czystyNr)) {
    return czystyNr.replace(/(\d{2})(\d{4})(\d{4})(\d{4})(\d{4})(\d{4})(\d{4})/, '$1 $2 $3 $4 $5 $6 $7');
  }
  if (czystyNr.length > 0) {
    return czystyNr.replace(/(.{4})(?=.)/g, '$1 ');
  }
  return nrRB;
}

function calculateXmlHash(xmlContent) {
  let cleanContent = xmlContent;
  if (cleanContent.charCodeAt(0) === 0xFEFF) cleanContent = cleanContent.substring(1);
  return CryptoJS.enc.Base64.stringify(CryptoJS.SHA256(cleanContent));
}

// Dozwolone bezpośrednie dzieci elementu <Faktura> wg schematu FA(3)
const VALID_FAKTURA_CHILDREN = new Set([
  'Naglowek', 'Podmiot1', 'Podmiot2', 'PodmiotUpowazniony', 'Podmiot3',
  'Fa', 'Stopka', 'Zalacznik'
]);

// ...i wg schematu FA_RR(1). Zestaw jest węższy — RR nie ma PodmiotUpowazniony
// ani Zalacznika.
const VALID_FA_RR_CHILDREN = new Set([
  'Naglowek', 'Podmiot1', 'Podmiot2', 'Podmiot3', 'FakturaRR', 'Stopka'
]);

function findUnknownFakturaElements(xmlDom) {
  const root = xmlDom.documentElement;
  const dozwolone = (root.namespaceURI === NS_FA_RR) ? VALID_FA_RR_CHILDREN : VALID_FAKTURA_CHILDREN;
  const unknown = [];
  for (const child of root.children) {
    if (!dozwolone.has(child.localName)) {
      unknown.push(child);
    }
  }
  return unknown;
}

function generateVerificationUrl(nip, dataWystawienia, hash) {
  const dataParts = dataWystawienia.split('-');
  const dataFormat = `${dataParts[2]}-${dataParts[1]}-${dataParts[0]}`;
  let cleanHash = hash.replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `https://qr.ksef.mf.gov.pl/invoice/${nip}/${dataFormat}/${cleanHash}`;
}

function extractKSeFNumberFromFilename(filename) {
  if (!filename) return null;
  const nameWithoutExt = filename.replace(/\.xml$/i, '');
  const ksefRegex = /(\d{10}-\d{8}-[0-9A-F]{12}-[0-9A-F]{2})/i;
  const match = nameWithoutExt.match(ksefRegex);
  return match ? match[1].toUpperCase() : null;
}

// Suma kontrolna NIP (wagi MF: 6,5,7,2,3,4,5,6,7) — dotyczy tylko pola NIP (polskie numery)
function isValidNIP(nip) {
  if (!nip) return false;
  const digits = nip.replace(/[-\s]/g, '');
  if (!/^\d{10}$/.test(digits)) return false;
  const weights = [6, 5, 7, 2, 3, 4, 5, 6, 7];
  const sum = weights.reduce((acc, w, i) => acc + w * parseInt(digits[i]), 0);
  const check = sum % 11;
  return check !== 10 && check === parseInt(digits[9]);
}

// CRC-8 (polinom 0x07, init 0x00) — zgodnie ze specyfikacją CIRT MF
function crc8(str) {
  let crc = 0x00;
  for (let i = 0; i < str.length; i++) {
    crc ^= str.charCodeAt(i);
    for (let j = 0; j < 8; j++) {
      crc = (crc & 0x80) ? ((crc << 1) ^ 0x07) & 0xFF : (crc << 1) & 0xFF;
    }
  }
  return crc;
}

function isValidKSeFNumber(ksefNumber) {
  if (!ksefNumber) return false;
  const n = ksefNumber.toUpperCase();
  if (n.length !== 35) return false;
  if (!/^\d{10}-\d{8}-[0-9A-F]{12}-[0-9A-F]{2}$/.test(n)) return false;
  const dataPart = n.substring(0, 32);
  const checksumStr = n.substring(33);
  return crc8(dataPart) === parseInt(checksumStr, 16);
}

// Po wczytaniu pliku, pokaż komunikat na telefonie
function showMobileMessage() {
  const mobileMsg = document.querySelector('.mobile-message');
  if (mobileMsg) {
    if (window.innerWidth <= 768) {
      mobileMsg.style.display = 'block';
    } else {
      mobileMsg.style.display = 'none';
    }
  }
}

// Wywołaj w funkcji render (po hideLoading)
showMobileMessage();

// Dodaj nasłuchiwanie na zmianę rozmiaru okna
window.addEventListener('resize', showMobileMessage);

// ============================================================================
// FUNKCJE POMOCNICZE INTERFEJSU
// ============================================================================
function switchTab(tabName) {
  document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
  document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
  document.getElementById(`panel-${tabName}`).classList.add('active');
  const activeBtn = document.querySelector(`.tab[data-tab="${tabName}"]`);
  if (activeBtn) activeBtn.classList.add('active');
}

function clearPdfTab() {
  document.getElementById('fileInputPdf').value = '';
  document.getElementById('pdfUploadArea').style.display = 'block';
  document.getElementById('pdfStatus').style.display = 'none';
  document.getElementById('pdfSampleReady').style.display = 'none';
}

function showUploadArea() {
  const uploadArea = document.querySelector('#panel-faktura .upload-area');
  const fileInfo = document.getElementById('fileInfo');
  const newInvoiceBtn = document.getElementById('newInvoiceBtn');
  if (uploadArea) uploadArea.style.display = 'block';
  if (fileInfo) fileInfo.style.display = 'none';
  if (newInvoiceBtn) newInvoiceBtn.style.display = 'none';
  clearFile();
}

// NIP z początku numeru KSeF, gdy nie ma go żadna strona faktury z podglądu; inaczej null.
function nipSpozaFaktury(numerKSeF) {
  if (!currentXml) return null;
  const nip = numerKSeF.slice(0, 10);
  const nipy = Array.from(currentXml.getElementsByTagNameNS(currentXml.documentElement.namespaceURI, 'NIP')).map(e => e.textContent.trim());
  return nipy.includes(nip) ? null : nip;
}

// Pole „Numer KSeF" w belce wizualizatora (v1.9.2): widoczne, gdy nazwa pliku nie ma
// poprawnego numeru albo numer już wpisano (żeby dało się go poprawić).
function odswiezPoleNumeruKSeF(fileName) {
  const grupa = document.getElementById('ksefNumGroup');
  if (!grupa) return;
  const zPliku = extractKSeFNumberFromFilename(fileName);
  grupa.style.display = (numerKSeFWpisany || !(zPliku && isValidKSeFNumber(zPliku))) ? 'flex' : 'none';
  const pole = document.getElementById('ksefNumInput');
  if (pole && document.activeElement !== pole) pole.value = numerKSeFWpisany || '';

  // Numer z nazwy pliku z NIP-em spoza faktury: ostrzeżenie, bo ten numer idzie też do tytułu
  // przelewu (v1.9.9). Podpowiedź „nazwa pliku nie zawiera numeru" wtedy się nie należy.
  const obcyNip = !numerKSeFWpisany && zPliku && isValidKSeFNumber(zPliku) ? nipSpozaFaktury(zPliku) : null;
  const msg = document.getElementById('ksefNumMsg');
  if (obcyNip && msg) {
    grupa.style.display = 'flex';
    msg.textContent = `Uwaga: NIP ${obcyNip} z numeru KSeF w nazwie pliku nie występuje wśród stron tej faktury. Sprawdź, czy plik nie ma nazwy innej faktury, albo wpisz właściwy numer.`;
    msg.className = 'ksef-num-msg ostrzezenie';
  }
  const podpowiedz = grupa.querySelector('.ksef-num-hint');
  if (podpowiedz) podpowiedz.style.display = obcyNip ? 'none' : '';
}

// Nowy plik w wizualizatorze — numer wpisany dla poprzedniego przestaje obowiązywać.
function zapomnijNumerKSeF() {
  numerKSeFWpisany = null;
  const msg = document.getElementById('ksefNumMsg');
  if (msg) { msg.textContent = ''; msg.className = 'ksef-num-msg'; }
}

function clearFile() {
  currentXml = null; currentFileName = ""; currentXmlContent = null;
  zapomnijNumerKSeF();
  document.getElementById("pages").innerHTML = "";
  document.getElementById("currentFile").textContent = "";
  document.getElementById("fileInfo").style.display = "none";
  document.getElementById("fileInput").value = "";
  const uploadArea = document.querySelector('#panel-faktura .upload-area');
  if (uploadArea) uploadArea.style.display = 'block';
  const newInvoiceBtn = document.getElementById('newInvoiceBtn');
  if (newInvoiceBtn) newInvoiceBtn.style.display = 'none';
}

function togglePaymentBox(btn) {
  const box = btn.nextElementSibling;
  const isOpen = box.classList.toggle('open');
  btn.classList.toggle('open', isOpen);
  btn.querySelector('.payment-toggle-arrow').textContent = isOpen ? '▴' : '▾';
  btn.querySelector('.payment-toggle-text').textContent = isOpen ? 'Ukryj dane do przelewu' : 'Pokaż dane do przelewu';
}

function checkWhiteList(btn, nip, nrb) {
  const resultEl = btn.nextElementSibling;
  btn.disabled = true;
  resultEl.innerHTML = '<i class="fa fa-spinner fa-spin" aria-hidden="true"></i> sprawdzam...';
  resultEl.className = 'payment-bl-result loading';

  // Data z zegara użytkownika; toISOString dawał datę UTC, po północy jeszcze wczorajszą
  const d = new Date();
  const today = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(x => String(x).padStart(2, '0')).join('-');
  // Adres API od 15.10.2026; dawny wl-api.mf.gov.pl MF wyłączyło w grudniu 2026 (v1.9.7).
  // Ten sam serwer musi stać w connect-src w .htaccess.
  const url = `https://wykazpodatnikowvat.mf.gov.pl/api/check/nip/${encodeURIComponent(nip)}/bank-account/${encodeURIComponent(nrb)}?date=${today}`;

  fetch(url)
    .then(r => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    })
    .then(data => {
      const assigned = data?.result?.accountAssigned;
      if (assigned === 'TAK') {
        resultEl.innerHTML = '<i class="fa fa-check-circle" aria-hidden="true"></i> TAK — konto na białej liście';
        resultEl.className = 'payment-bl-result ok';
      } else if (assigned === 'NIE') {
        resultEl.innerHTML = '<i class="fa fa-times-circle" aria-hidden="true"></i> NIE — brak na białej liście';
        resultEl.className = 'payment-bl-result fail';
      } else {
        resultEl.innerHTML = '<i class="fa fa-exclamation-triangle" aria-hidden="true"></i> Nieznana odpowiedź';
        resultEl.className = 'payment-bl-result error';
      }
    })
    .catch(() => {
      resultEl.innerHTML = '<i class="fa fa-exclamation-triangle" aria-hidden="true"></i> Błąd połączenia z API MF';
      resultEl.className = 'payment-bl-result error';
    })
    .finally(() => { btn.disabled = false; });
}

function copyPaymentField(btn) {
  const text = btn.dataset.copy || '';
  const finish = () => {
    btn.textContent = 'Skopiowano';
    btn.classList.add('copied');
    setTimeout(() => { btn.textContent = 'Kopiuj'; btn.classList.remove('copied'); }, 1500);
  };
  if (!navigator.clipboard) {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    finish();
    return;
  }
  navigator.clipboard.writeText(text).then(finish);
}

// Wersja w stopce
const footerVersion = document.getElementById('footerVersion');
if (footerVersion) footerVersion.textContent = APP_VERSION;
