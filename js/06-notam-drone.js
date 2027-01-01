// =========================================================================
// CASDAR PROJECT — MODULE 06 : RECHERCHE NOTAM PERSISTANTE (CYAN #06b6d4),
// LECTURE INTÉGRALE PDF SOFIA (PDF.JS V4 SÉCURISÉ A2/A11), TRI DES CERCLES
// SUPERPOSÉS, APERÇU DES ÉCARTÉS & ZONES ROUGES AUTO-EXPIRANTES (SANS ONCLICK)
// =========================================================================

const NOTAM_NM_TO_KM = 1.852;
const SOFIA_PORTAL_URL = 'https://sofia-briefing.aviation-civile.gouv.fr/sofia/pages/homepage.html';

// Correctif A2 : pdf.js >= 4.2.67 (v4.4.168 ESM) + repli CDN + isEvalSupported: false
const PDFJS_V4_MODULES = [
  {
    lib: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.4.168/build/pdf.min.mjs',
    worker: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.4.168/build/pdf.worker.min.mjs'
  },
  {
    lib: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.4.168/pdf.min.mjs',
    worker: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.4.168/pdf.worker.min.mjs'
  }
];

const NOTAM_HAZARD_SUBJECTS = new Set([
  'WU',                   // Drones / Aéromodélisme (Unmanned Aircraft)
  'RT', 'RP', 'RD', 'RA', // Zones réglementées / interdites / dangereuses temporaires (ZRT/ZIT)
  'WE', 'WM', 'WH',       // Exercices, tirs, minage
  'WP', 'WA', 'WB', 'WZ', // Parachutage, meeting aérien, voltige, pyrotechnie
  'OB', 'OL'              // Obstacles (grues, éoliennes, mâts) & balisage
]);

const NOTAM_EXPLICIT_DRONE_RX = /\b(UAS|DRONES?|RPAS|AERONEFS?\s+SANS\s+EQUIPAGE|SANS\s+PILOTE|UNMANNED|TELEPILOT\w*|AERO\s*MODEL\w*)\b/i;
const NOTAM_LOW_ALT_HAZARD_RX = /\b(ZRT|ZIT|SUP\s*AIP|TIR\b|TIRS\b|SHOOTING|FIRING|PARACHUT\w*|HELI\w*|FEU\w*\s+DE\s+FORET|FIREFIGHT\w*|BALLON|CAPTIF|CRANE|GRUE|EOLIEN\w*|CABLE|TREUIL|VOLTIGE|AIR\s*DISPLAY|LASER)\b/i;

let notamLayerGroup = null;
let notamGpsPickActive = false;
let pdfJsLoadPromise = null;
let notamModuleInitialized = false;
let searchPointPatchTimer = null;

const analyzedNotamsByUid = new Map();

let notamModalState = {
  lat: 44.9,
  lng: -0.9667,
  label: '',
  commune: '',
  activeSearchPointId: null,
  sourceParcelId: null,
  searchRadiusKm: 10,
  maxLowerFl: 5,           // FL005 ≈ 150 m
  filterMode: 'all_safety', // 'strict_drone' | 'all_safety'
  rawItems: [],
  sourceKind: 'none',
  sourceLabel: ''
};

// =========================================================================
// 1. FORMATAGE FRANÇAIS (ALTITUDES MÈTRES, HORAIRES SR-SS & EXPIRATION UTC)
// =========================================================================

// Nettoyage local d'un champ individuel (ne tronque jamais le reste d'un bulletin multi-pages)
function cleanSingleNotamFieldNoise(rawStr) {
  return String(rawStr || '')
    .replace(/\r\n/g, '\n')
    .replace(/^\s*Page\s+\d+\s*(?:\/|sur|of)\s*\d+[^\n]*$/gim, '')
    .replace(/^\s*SOFIA-Briefing[^\n]*$/gim, '')
    .replace(/(?:FIN\s+DU\s+BULLETIN|END\s+OF\s+PIB)\s*$/i, '')
    .replace(/\n?\s*Obstacles\s*:?\s*NIL\s*$/i, '')
    .replace(/\n?\s*Autres\s+informations\s*:?\s*NIL\s*$/i, '')
    .trim();
}

function cleanAltitudeField(rawAlt) {
  const s = cleanSingleNotamFieldNoise(rawAlt)
    .split(/\r?\n/)[0]
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return '';
  const exactMatch = s.match(
    /^(SFC|GND|SOL|SURFACE|UNL|ILLIMITE|FL\s*\d{2,3}|\d{1,5}\s*(?:FT|M)\s*(?:AGL|AMSL|ASFC|MSL|SOL|MER)?)/i
  );
  return exactMatch ? exactMatch[1].toUpperCase().replace(/\s+/g, ' ').trim() : s.slice(0, 24);
}

function altitudeTokenToMetersLabel(token, isFloor = false) {
  const t = cleanAltitudeField(token);
  if (!t) return isFloor ? 'Sol' : '';
  if (/^(SFC|GND|SOL|SURFACE|0+\s*FT|0+\s*M|FL\s*000)$/i.test(t)) return 'Sol';
  if (/^(UNL|ILLIMITE|FL\s*999)$/i.test(t)) return 'Illimité';

  const flMatch = t.match(/^FL\s*(\d{2,3})$/i);
  if (flMatch) {
    const fl = parseInt(flMatch[1], 10);
    if (fl === 0) return 'Sol';
    const meters = Math.round((fl * 100 * 0.3048) / 5) * 5;
    return `~${meters} m (${t.replace(/\s+/g, '')})`;
  }

  const ftMatch = t.match(/^(\d{1,5})\s*FT\s*(AGL|ASFC|SOL|AMSL|MSL|MER)?$/i);
  if (ftMatch) {
    const ft = parseInt(ftMatch[1], 10);
    if (ft === 0) return 'Sol';
    const meters = Math.round((ft * 0.3048) / 5) * 5;
    const refRaw = (ftMatch[2] || '').toUpperCase();
    const refFr = /AGL|ASFC|SOL/.test(refRaw) ? 'sol' : (/AMSL|MSL|MER/.test(refRaw) ? 'mer' : '');
    return `${meters} m${refFr ? ` ${refFr}` : ''} (${ft} ft)`;
  }

  const mMatch = t.match(/^(\d{1,5})\s*M\s*(AGL|ASFC|SOL|AMSL|MSL|MER)?$/i);
  if (mMatch) {
    return `${mMatch[1]} m`;
  }

  return t;
}

function formatNotamVerticalSummary(floorText, ceilingText) {
  const fClean = cleanAltitudeField(floorText) || 'SFC';
  const cClean = cleanAltitudeField(ceilingText) || '';
  const fFr = altitudeTokenToMetersLabel(fClean, true);
  const cFr = altitudeTokenToMetersLabel(cClean, false);
  return cFr ? `${fFr} → ${cFr}` : fFr;
}

function formatNotamDateReadable(rawVal, shortYear = false) {
  const s = cleanSingleNotamFieldNoise(rawVal).replace(/\s*EST\b/i, '').trim();
  if (!s) return '';
  if (/^PERM/i.test(s)) return 'Permanent';

  const sofiaM = s.match(/^(\d{2})[\s/.-](\d{2})[\s/.-](\d{4})(?:\s+(\d{2}:\d{2}))?/);
  if (sofiaM) {
    const yr = shortYear ? sofiaM[3].slice(-2) : sofiaM[3];
    return `${sofiaM[1]}/${sofiaM[2]}/${yr}${sofiaM[4] ? ` ${sofiaM[4]}` : ''}`;
  }

  const isoM = s.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})/);
  if (isoM) {
    const yr = shortYear ? isoM[1].slice(-2) : isoM[1];
    return `${isoM[3]}/${isoM[2]}/${yr} ${isoM[4]}`;
  }

  const icaoM = s.match(/^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/);
  if (icaoM) {
    const fullYr = parseInt(icaoM[1], 10) >= 70 ? `19${icaoM[1]}` : `20${icaoM[1]}`;
    const yr = shortYear ? icaoM[1] : fullYr;
    return `${icaoM[3]}/${icaoM[2]}/${yr} ${icaoM[4]}:${icaoM[5]}`;
  }

  return s;
}

// Convertit la date de fin C) / AU: d'un NOTAM en ISO UTC pour la purge automatique en base
function parseNotamValidToIsoUtc(rawVal) {
  const s = cleanSingleNotamFieldNoise(rawVal).replace(/\s*EST\b/i, '').trim();
  if (!s) return '';
  if (/^PERM/i.test(s)) return 'PERM';

  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
    const ms = Date.parse(s);
    if (Number.isFinite(ms)) return new Date(ms).toISOString();
  }

  const sofiaM = s.match(/^(\d{2})[\s/.-](\d{2})[\s/.-](\d{4})(?:\s+(\d{2}):(\d{2}))?/);
  if (sofiaM) {
    const yr = parseInt(sofiaM[3], 10);
    const mo = parseInt(sofiaM[2], 10) - 1;
    const dd = parseInt(sofiaM[1], 10);
    const hh = sofiaM[4] !== undefined ? parseInt(sofiaM[4], 10) : 23;
    const mn = sofiaM[5] !== undefined ? parseInt(sofiaM[5], 10) : 59;
    const ms = Date.UTC(yr, mo, dd, hh, mn, 59);
    if (Number.isFinite(ms)) return new Date(ms).toISOString();
  }

  const icaoM = s.match(/^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/);
  if (icaoM) {
    const yr = parseInt(icaoM[1], 10) >= 70 ? 1900 + parseInt(icaoM[1], 10) : 2000 + parseInt(icaoM[1], 10);
    const mo = parseInt(icaoM[2], 10) - 1;
    const dd = parseInt(icaoM[3], 10);
    const hh = parseInt(icaoM[4], 10);
    const mn = parseInt(icaoM[5], 10);
    const ms = Date.UTC(yr, mo, dd, hh, mn, 59);
    if (Number.isFinite(ms)) return new Date(ms).toISOString();
  }

  return '';
}

function translateNotamScheduleFr(rawD, shortMode = false) {
  const s = cleanSingleNotamFieldNoise(rawD).replace(/\s+/g, ' ').trim();
  if (!s) return '';
  if (/^SR\s*-\s*SS$/i.test(s) || /^HJ$/i.test(s)) {
    return shortMode ? 'Lever-Coucher soleil' : `Jour : lever au coucher du soleil (${s.toUpperCase()})`;
  }
  if (/^SS\s*-\s*SR$/i.test(s) || /^HN$/i.test(s)) {
    return shortMode ? 'Nuit' : `Nuit : coucher au lever du soleil (${s.toUpperCase()})`;
  }
  if (/^H24$/i.test(s)) {
    return '24h/24';
  }
  return s
    .replace(/\bMON\b/gi, 'Lun')
    .replace(/\bTUE\b/gi, 'Mar')
    .replace(/\bWED\b/gi, 'Mer')
    .replace(/\bTHU\b/gi, 'Jeu')
    .replace(/\bFRI\b/gi, 'Ven')
    .replace(/\bSAT\b/gi, 'Sam')
    .replace(/\bSUN\b/gi, 'Dim')
    .replace(/\bSR\b/gi, 'Lever soleil')
    .replace(/\bSS\b/gi, 'Coucher soleil');
}

function buildNotamActivationSummary(n, shortMode = false) {
  const fromStr = formatNotamDateReadable(n.validFrom, shortMode);
  const toStr = formatNotamDateReadable(n.validTo, shortMode);
  const schedStr = translateNotamScheduleFr(n.schedule, shortMode);

  let datePart = '';
  if (fromStr && toStr) {
    datePart = shortMode ? `${fromStr} → ${toStr}` : `Du ${fromStr} au ${toStr} UTC`;
  } else if (fromStr) {
    datePart = `Dès ${fromStr} UTC`;
  } else if (toStr) {
    datePart = `Jusqu'au ${toStr} UTC`;
  }

  if (datePart && schedStr) return `${datePart} · ${schedStr}`;
  return datePart || schedStr || 'Dates non précisées';
}

// =========================================================================
// 2. PARAMÈTRES SOFIA-BRIEFING (SANS ÉTAPE A) & PDF.JS V4 SÉCURISÉ (A2/A11)
// =========================================================================
function estimateFrenchFirClient(lat, lng) {
  if (lat < 45.4) {
    if (lng <= 1.75) return 'LFBB';
    if (lng >= 2.85) return 'LFMM';
    return 'LFBB / LFMM';
  }
  if (lng < 0.0) return 'LFRR';
  if (lng > 3.8) return 'LFEE';
  return 'LFFF';
}

function formatGpsForSofiaBriefing(lat, lng, radiusKm = 10) {
  const toDmsPad = (val, degDigits, posChar, negChar) => {
    const abs = Math.abs(Number(val) || 0);
    let deg = Math.floor(abs);
    let min = Math.round((abs - deg) * 60);
    if (min === 60) {
      deg += 1;
      min = 0;
    }
    const hemi = Number(val) >= 0 ? posChar : negChar;
    return `${String(deg).padStart(degDigits, '0')}${String(min).padStart(2, '0')}${hemi}`;
  };

  const utcSuggested = new Date(Date.now() + 15 * 60 * 1000);
  const dd = String(utcSuggested.getUTCDate()).padStart(2, '0');
  const mm = String(utcSuggested.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = utcSuggested.getUTCFullYear();
  const hh = String(utcSuggested.getUTCHours()).padStart(2, '0');
  const min = String(utcSuggested.getUTCMinutes()).padStart(2, '0');

  const radiusNm = Math.max(1, Math.min(50, Math.ceil((Number(radiusKm) || 10) / NOTAM_NM_TO_KM)));
  const sofiaLat = toDmsPad(lat, 2, 'N', 'S');
  const sofiaLng = toDmsPad(lng, 3, 'E', 'W');

  return {
    sofiaLat,
    sofiaLng,
    sofiaPair: `${sofiaLat} ${sofiaLng}`,
    radiusNm: String(radiusNm).padStart(2, '0'),
    fir: estimateFrenchFirClient(lat, lng),
    lowerFl: '000',
    upperFl: String(notamModalState.maxLowerFl || 5).padStart(3, '0'),
    utcDateStr: `${dd}/${mm}/${yyyy}`,
    utcTimeStr: `${hh}:${min}`
  };
}

async function loadPdfJsV4Secure() {
  if (pdfJsLoadPromise) return pdfJsLoadPromise;

  pdfJsLoadPromise = (async () => {
    let lastErr = null;
    for (const src of PDFJS_V4_MODULES) {
      try {
        const mod = await import(src.lib);
        if (mod && typeof mod.getDocument === 'function') {
          mod.GlobalWorkerOptions.workerSrc = src.worker;
          return mod;
        }
      } catch (err) {
        lastErr = err;
      }
    }
    pdfJsLoadPromise = null;
    throw new Error(lastErr?.message || 'Impossible de charger le lecteur sécurisé PDF.js v4.');
  })();

  return pdfJsLoadPromise;
}

// Nettoie uniquement les bandeaux de haut et bas de page d'une page PDF SOFIA sans tronquer la suite
function cleanSingleSofiaPdfPageLines(rawPageText) {
  return String(rawPageText || '')
    .split(/\r?\n/)
    .filter((line) => {
      const t = line.trim();
      if (!t) return false;
      if (/^Page\s+\d+\s*(?:\/|sur|of)\s*\d+\b/i.test(t)) return false;
      if (/^-\s*\d+\s*\/\s*\d+\s*-$/.test(t)) return false;
      if (/^SOFIA[-\s]*Briefing\b/i.test(t) && !/\bQ\)\s*[A-Z]{4}\//.test(t)) return false;
      if (/^(?:Bulletin\s+d['’]information\s+pr[ée]-vol|Area\s+PIB|PIB\s+de\s+zone)\b/i.test(t)) return false;
      if (/^(?:G[ée]n[ée]r[ée]\s+le|[ÉE]dit[ée]\s+le|Imprim[ée]\s+le|Generated\s+on)\s*:/i.test(t)) return false;
      return true;
    })
    .join('\n');
}

async function extractTextFromSofiaPdfFile(file) {
  const maxBytes = typeof MAX_SOFIA_PDF_BYTES === 'number' ? MAX_SOFIA_PDF_BYTES : 15 * 1024 * 1024;
  const maxPages = typeof MAX_SOFIA_PDF_PAGES === 'number' ? MAX_SOFIA_PDF_PAGES : 60;

  if (file.size > maxBytes) {
    throw new Error('Fichier PDF trop volumineux (limite de sécurité fixée à 15 Mo).');
  }

  const pdfjsLib = await loadPdfJsV4Secure();
  const buf = await file.arrayBuffer();

  // Correctif A2 : isEvalSupported: false + disableFontFace: true (bloque CVE-2024-4367)
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(buf),
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false
  });

  const pdf = await loadingTask.promise;
  const totalPages = Math.min(pdf.numPages, maxPages);
  if (pdf.numPages > maxPages) {
    showToast(`Bulletin limité aux ${maxPages} premières pages par sécurité.`, 'warning', 4000);
  }

  const pagesText = [];
  for (let p = 1; p <= totalPages; p += 1) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    const items = Array.isArray(content?.items) ? content.items : [];

    let pageBuf = '';
    let prevY = null;
    let prevX = null;

    for (let i = 0; i < items.length; i += 1) {
      const it = items[i];
      const str = String(it?.str ?? '');
      const tr = Array.isArray(it?.transform) ? it.transform : null;
      const curX = tr ? Number(tr[4]) : null;
      const curY = tr ? Number(tr[5]) : null;

      if (
        prevY !== null &&
        curY !== null &&
        Math.abs(curY - prevY) > 4.2 &&
        (curX === null || prevX === null || curX <= prevX + 12) &&
        !pageBuf.endsWith('\n')
      ) {
        pageBuf += '\n';
      }

      pageBuf += str;
      if (it?.hasEOL) {
        pageBuf += '\n';
        prevY = null;
        prevX = null;
      } else {
        pageBuf += ' ';
        prevY = curY;
        prevX = curX;
      }
    }

    const cleanedPage = cleanSingleSofiaPdfPageLines(pageBuf);
    if (cleanedPage) pagesText.push(cleanedPage);
  }

  return pagesText.join('\n');
}

// =========================================================================
// 3. PARSEUR MULTI-PAGES SOFIA & OACI (LECTURE COMPLÈTE SANS PERTE BAS DE PAGE)
// =========================================================================
function parseQLineCoordsClient(coordBlock) {
  const clean = String(coordBlock || '').replace(/\s+/g, '').trim();
  const m = clean.match(/^(\d{2})(\d{2})([NS])(\d{3})(\d{2})([EW])(\d{3})$/);
  if (!m) return null;
  const lat = (parseInt(m[1], 10) + parseInt(m[2], 10) / 60) * (m[3] === 'S' ? -1 : 1);
  const lng = (parseInt(m[4], 10) + parseInt(m[5], 10) / 60) * (m[6] === 'W' ? -1 : 1);
  const radiusNm = parseInt(m[7], 10);
  return {
    lat: Math.round(lat * 100000) / 100000,
    lng: Math.round(lng * 100000) / 100000,
    radiusNm,
    radiusKm: Math.round(radiusNm * NOTAM_NM_TO_KM * 100) / 100,
    isPinpointPsn: false
  };
}

function extractBodyGeoPoint(bodyText) {
  const txt = String(bodyText || '');
  const points = [];

  const rxCompactGlobal = /(\d{2})(\d{2})(\d{2})?\s*([NS])\s*[-,/ ]*\s*(\d{3})(\d{2})(\d{2})?\s*([EW])/gi;
  let m;
  while ((m = rxCompactGlobal.exec(txt)) !== null) {
    const lat = (parseInt(m[1], 10) + parseInt(m[2], 10) / 60 + (m[3] ? parseInt(m[3], 10) / 3600 : 0)) * (m[4].toUpperCase() === 'S' ? -1 : 1);
    const lng = (parseInt(m[5], 10) + parseInt(m[6], 10) / 60 + (m[7] ? parseInt(m[7], 10) / 3600 : 0)) * (m[8].toUpperCase() === 'W' ? -1 : 1);
    if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
      points.push({ lat, lng });
    }
  }

  if (points.length === 0) {
    const mDeg = txt.match(/(\d{1,2})\s*[°º]\s*(\d{1,2})\s*['’]\s*(\d{1,2})?\s*["”]?\s*([NS])\s*[-,/ ]*\s*(\d{1,3})\s*[°º]\s*(\d{1,2})\s*['’]\s*(\d{1,2})?\s*["”]?\s*([EW])/i);
    if (mDeg) {
      const lat = (parseInt(mDeg[1], 10) + parseInt(mDeg[2], 10) / 60 + (mDeg[3] ? parseInt(mDeg[3], 10) / 3600 : 0)) * (mDeg[4].toUpperCase() === 'S' ? -1 : 1);
      const lng = (parseInt(mDeg[5], 10) + parseInt(mDeg[6], 10) / 60 + (mDeg[7] ? parseInt(mDeg[7], 10) / 3600 : 0)) * (mDeg[8].toUpperCase() === 'W' ? -1 : 1);
      if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
        points.push({ lat, lng });
      }
    }
  }

  if (points.length === 0) return null;

  const rMatch = txt.match(/(?:RAYON|RADIUS|R\s*=|DANS\s+UN\s+RAYON\s+DE)\s*(\d+(?:[.,]\d+)?)\s*(NM|KM|M)\b/i);
  let explicitRadiusKm = null;
  if (rMatch) {
    const val = parseFloat(rMatch[1].replace(',', '.')) || 1;
    const unit = rMatch[2].toUpperCase();
    if (unit === 'NM') explicitRadiusKm = val * NOTAM_NM_TO_KM;
    else if (unit === 'KM') explicitRadiusKm = val;
    else if (unit === 'M') explicitRadiusKm = Math.max(0.15, val / 1000);
  }

  // Si polygone multi-sommets (>= 3 points distincts sans rayon explicite), calculer son cercle englobant
  const uniquePts = [];
  points.forEach((pt) => {
    if (!uniquePts.some((u) => Math.abs(u.lat - pt.lat) < 0.0001 && Math.abs(u.lng - pt.lng) < 0.0001)) {
      uniquePts.push(pt);
    }
  });

  if (uniquePts.length >= 3 && explicitRadiusKm === null && typeof turf !== 'undefined') {
    const avgLat = uniquePts.reduce((a, p) => a + p.lat, 0) / uniquePts.length;
    const avgLng = uniquePts.reduce((a, p) => a + p.lng, 0) / uniquePts.length;
    let maxDistKm = 0.6;
    uniquePts.forEach((p) => {
      const d = turf.distance(turf.point([avgLng, avgLat]), turf.point([p.lng, p.lat]), { units: 'kilometers' });
      if (d > maxDistKm) maxDistKm = d;
    });
    return {
      lat: Math.round(avgLat * 100000) / 100000,
      lng: Math.round(avgLng * 100000) / 100000,
      explicitRadiusKm: Math.round(maxDistKm * 100) / 100
    };
  }

  return {
    lat: Math.round(uniquePts[0].lat * 100000) / 100000,
    lng: Math.round(uniquePts[0].lng * 100000) / 100000,
    explicitRadiusKm: explicitRadiusKm !== null ? Math.round(explicitRadiusKm * 100) / 100 : null
  };
}

function parseAltitudeFloorToFl(textFloor) {
  const s = cleanAltitudeField(textFloor);
  if (!s || /\b(SFC|GND|SOL|SURFACE|0\s*FT|0\s*M)\b/.test(s)) return 0;
  const flM = s.match(/FL\s*(\d{2,3})/);
  if (flM) return parseInt(flM[1], 10);
  const ftM = s.match(/(\d{3,5})\s*FT/);
  if (ftM) return Math.floor(parseInt(ftM[1], 10) / 100);
  const mM = s.match(/(\d{2,4})\s*M\b/);
  if (mM) return Math.floor((parseInt(mM[1], 10) * 3.28084) / 100);
  return 0;
}

// Pré-traitement non destructif : nettoie uniquement les lignes parasites sans jamais couper la suite du PDF
function preprocessRawSofiaText(rawText) {
  return String(rawText || '')
    .replace(/\u00a0/g, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/^\s*Page\s+\d+\s*(?:\/|sur|of)\s*\d+[^\n]*$/gim, '')
    .replace(/^\s*-\s*\d+\s*\/\s*\d+\s*-\s*$/gim, '')
    .replace(/^\s*Obstacles\s*:?\s*NIL\s*$/gim, '')
    .replace(/^\s*Autres\s+informations\s*:?\s*NIL\s*$/gim, '')
    .replace(/^\s*(?:FIN\s+DU\s+BULLETIN|END\s+OF\s+PIB)\s*$/gim, '')
    // Désengluer les balises collées par le tableau HTML ou PDF SOFIA (ex : "LFBBQ) LFBB..." ou "AGLF) SFC")
    .replace(/([A-Z0-9.])(Q\)\s*[A-Z]{4}\s*\/)/g, '$1\n$2')
    .replace(/([A-Z0-9.])([ABCDEFG]\)\s)/g, '$1\n$2')
    .trim();
}

// Découpe déterministe de tous les NOTAM d'un bulletin SOFIA multi-pages (insensible aux NOTAMR et sauts de page)
function splitSofiaBulletinIntoBlocks(cleanedText) {
  const qLineGlobalRx = /Q\)\s*[A-Z]{4}\s*\/\s*Q[A-Z]{4}\s*\//g;
  const qPositions = [];
  let qm;
  while ((qm = qLineGlobalRx.exec(cleanedText)) !== null) {
    qPositions.push(qm.index);
  }

  // Cas principal (100 % des PIB SOFIA PDF & Web) : ancrage sur chaque ligne Q) en remontant à son identifiant LFFA-xxxx/xx
  if (qPositions.length > 0) {
    const startIndices = qPositions.map((qIdx, i) => {
      const prevEnd = i === 0 ? 0 : qPositions[i - 1] + 20;
      const lookbackStart = Math.max(prevEnd, qIdx - 360);
      const windowText = cleanedText.slice(lookbackStart, qIdx);

      // Chercher le dernier vrai en-tête d'identifiant NOTAM (hors référence "NOTAMR X1234/26") juste avant ce Q)
      const idRx = /(?:LFFA\s*-\s*)?\b[A-Z]\d{4}\/\d{2}\b/g;
      let idMatch;
      let bestRelOffset = null;

      while ((idMatch = idRx.exec(windowText)) !== null) {
        const before = windowText.slice(Math.max(0, idMatch.index - 18), idMatch.index);
        if (/(?:NOTAM[RC]|REF|VOIR|SEE)\s+$/i.test(before)) continue;
        bestRelOffset = idMatch.index;
      }

      if (bestRelOffset !== null) {
        // Inclure un éventuel "DU: ..." placé juste sur la ligne précédant l'identifiant
        const preId = windowText.slice(Math.max(0, bestRelOffset - 70), bestRelOffset);
        const duPre = preId.match(/\b(?:DU|DEPUIS|FROM)\s*:[^\n]*$/i);
        if (duPre) {
          return lookbackStart + Math.max(0, bestRelOffset - duPre[0].length);
        }
        return lookbackStart + bestRelOffset;
      }
      return qIdx;
    });

    const blocks = [];
    for (let i = 0; i < startIndices.length; i += 1) {
      const from = startIndices[i];
      const to = i + 1 < startIndices.length ? startIndices[i + 1] : cleanedText.length;
      const chunk = cleanedText.slice(from, to).trim();
      if (chunk.length > 20) blocks.push(chunk);
    }
    return blocks;
  }

  // Repli pour extraits OACI sans ligne Q)
  return cleanedText
    .split(/(?=(?:LFFA\s*-\s*[A-Z]\d{4}\/\d{2}|\b[A-Z]\d{4}\/\d{2}\b\s*(?:NOTAM[NRC]|\s+DU\s*:|\s+A\))))/g)
    .map((s) => s.trim())
    .filter((s) => s.length > 20);
}

function parsePastedSofiaBulletin(rawPasteText) {
  const cleaned = preprocessRawSofiaText(rawPasteText);
  if (!cleaned) return [];

  const chunks = splitSofiaBulletinIntoBlocks(cleaned);
  const validBlocks = (chunks.length > 0 ? chunks : [cleaned]).filter((blk) =>
    /\b([A-Z]\d{4}\/\d{2})\b/.test(blk) || /Q\)\s*[A-Z]{4}\s*\//.test(blk) || /\bE\)\s+\S/.test(blk)
  );

  return validBlocks.map((rawBlk, idx) => {
    const blk = cleanSingleNotamFieldNoise(rawBlk);
    const idMatch = blk.match(/(?:LFFA\s*-\s*)?\b([A-Z]\d{4}\/\d{2})\b/);
    const qMatch = blk.match(
      /Q\)\s*([A-Z]{4})\s*\/\s*(Q[A-Z]{4})\s*\/\s*([^/]*?)\s*\/\s*([^/]*?)\s*\/\s*([^/]*?)\s*\/\s*(\d{3})\s*\/\s*(\d{3})\s*\/\s*([0-9]{4}[NS]\s*[0-9]{5}[EW]\s*\d{3})/
    );

    const getField = (letter, nextPattern) => {
      const rx = new RegExp(`(?:^|\\s)${letter}\\)\\s*([\\s\\S]*?)(?=\\s+(?:${nextPattern})\\)|$)`);
      const m = blk.match(rx);
      return m ? cleanSingleNotamFieldNoise(m[1]).replace(/\s+\n\s+/g, '\n').trim() : '';
    };

    const qCode = qMatch ? qMatch[2].trim() : '';
    const subject2 = qCode.length >= 3 ? qCode.slice(1, 3) : '';

    const rawA = getField('A', 'Q|B|C|D|E|F|G');
    const itemA = (rawA.split(/\r?\n/)[0].match(/^[A-Z]{4}(?:\s+[A-Z]{4})*/) || [''])[0].trim();

    const duMatch = blk.match(/\b(?:DU|DEPUIS|FROM)\s*:?\s*(\d{2}[\s/.-]\d{2}[\s/.-]\d{4}(?:\s+\d{2}:\d{2})?)/i);
    const auMatch = blk.match(/\b(?:AU|JUSQU['’]?[AÀ]|TO)\s*:?\s*(\d{2}[\s/.-]\d{2}[\s/.-]\d{4}(?:\s+\d{2}:\d{2})?|PERM(?:ANENT)?)/i);
    const itemB = getField('B', 'Q|C|D|E|F|G') || (duMatch ? duMatch[1].trim() : '');
    const itemC = getField('C', 'Q|D|E|F|G') || (auMatch ? auMatch[1].trim() : '');

    const itemD = getField('D', 'Q|E|F|G');
    let itemE = getField('E', 'F|G');
    if (!itemE) {
      itemE = blk
        .replace(/^[\s\S]*?Q\)[^\n]+\n?/, '')
        .replace(/\b[ABCDF]\)\s*[^\n]+/g, '')
        .replace(/\bG\)\s*[^\n]+/g, '')
        .replace(/(?:PLANCHER|LOWER)\s*:?[^\n]+/gi, '')
        .trim();
    }
    itemE = cleanSingleNotamFieldNoise(itemE);

    const rawF = getField('F', 'G') || (blk.match(/(?:PLANCHER|LOWER)\s*:?\s*([^\n\r]+?)(?=\s+(?:PLAFOND|UPPER)|$)/i)?.[1] || '');
    const rawG = getField('G', 'Z') || (blk.match(/(?:PLAFOND|UPPER)\s*:?\s*([^\n\r]+)/i)?.[1] || '');
    const itemF = cleanAltitudeField(rawF);
    const itemG = cleanAltitudeField(rawG);

    const lowerFl = itemF ? parseAltitudeFloorToFl(itemF) : (qMatch ? parseInt(qMatch[6], 10) : 0);
    const upperFl = qMatch ? parseInt(qMatch[7], 10) : 999;

    const qGeo = qMatch ? parseQLineCoordsClient(qMatch[8]) : null;
    const bodyGeo = extractBodyGeoPoint(itemE);

    let geo = qGeo;
    if (bodyGeo) {
      const displayRadiusKm = bodyGeo.explicitRadiusKm !== null
        ? bodyGeo.explicitRadiusKm
        : 0.6;
      geo = {
        lat: bodyGeo.lat,
        lng: bodyGeo.lng,
        radiusNm: qGeo ? qGeo.radiusNm : Math.max(1, Math.round(displayRadiusKm / NOTAM_NM_TO_KM)),
        radiusKm: qGeo ? qGeo.radiusKm : displayRadiusKm,
        plotRadiusKm: displayRadiusKm,
        isPinpointPsn: bodyGeo.explicitRadiusKm === null
      };
    }

    return {
      id: idMatch ? idMatch[1] : `NOTAM-${idx + 1}`,
      fir: qMatch ? qMatch[1].trim() : itemA,
      qCode,
      subject2,
      lowerFl,
      upperFl,
      geo,
      location: itemA,
      validFrom: itemB,
      validTo: itemC,
      schedule: itemD,
      body: itemE,
      floorText: itemF || (lowerFl === 0 ? 'SFC' : `FL${String(lowerFl).padStart(3, '0')}`),
      ceilingText: itemG || (upperFl < 999 ? `FL${String(upperFl).padStart(3, '0')}` : 'UNL')
    };
  });
}

// =========================================================================
// 4. ANALYSE, CLASSEMENT & REGISTRE COMPLET (RETENUS + ÉCARTÉS LOCALISABLES)
// =========================================================================
function analyzeNotamItemsWithReport(items) {
  const { lat, lng, searchRadiusKm, maxLowerFl, filterMode } = notamModalState;
  const targetPt = turf.point([Number(lng), Number(lat)]);
  const nowMs = Date.now();

  analyzedNotamsByUid.clear();
  const kept = [];
  const discarded = [];

  (items || []).forEach((n, idx) => {
    const uid = `notam_u_${idx}`;
    const subject2 = String(n.subject2 || (n.qCode ? n.qCode.slice(1, 3) : '')).toUpperCase();
    const bodyStr = cleanSingleNotamFieldNoise(n.body || '');
    const floorClean = cleanAltitudeField(n.floorText);
    const ceilingClean = cleanAltitudeField(n.ceilingText);

    let geo = n.geo ? { ...n.geo } : null;
    const bodyGeo = extractBodyGeoPoint(bodyStr);
    if (bodyGeo && (!geo || geo.radiusNm < 300)) {
      const baseNm = geo ? geo.radiusNm : Math.max(1, Math.round((bodyGeo.explicitRadiusKm || 0.6) / NOTAM_NM_TO_KM));
      const baseKm = geo ? geo.radiusKm : (bodyGeo.explicitRadiusKm || 0.6);
      geo = {
        lat: bodyGeo.lat,
        lng: bodyGeo.lng,
        radiusNm: baseNm,
        radiusKm: baseKm,
        plotRadiusKm: bodyGeo.explicitRadiusKm !== null ? bodyGeo.explicitRadiusKm : 0.6,
        isPinpointPsn: bodyGeo.explicitRadiusKm === null
      };
    }

    const isExplicitDrone = subject2 === 'WU' || NOTAM_EXPLICIT_DRONE_RX.test(bodyStr);
    const isRestrictedZone = ['RT', 'RP', 'RD', 'RA'].includes(subject2) || /\b(ZRT|ZIT|INTERDIT|PROHIBITED|RESTRICTED)\b/i.test(bodyStr);
    const isLowAltHazard = isRestrictedZone || NOTAM_HAZARD_SUBJECTS.has(subject2) || NOTAM_LOW_ALT_HAZARD_RX.test(bodyStr);

    let distanceKm = null;
    let isFirWide = Boolean(n.isFirWide);

    if (geo) {
      if (geo.radiusNm >= 300) {
        isFirWide = true;
      } else {
        distanceKm = Math.round(
          turf.distance(targetPt, turf.point([geo.lng, geo.lat]), { units: 'kilometers' }) * 100
        ) / 100;
      }
    } else {
      isFirWide = true;
    }

    let isUpcoming = false;
    if (n.validFrom && /^\d{4}-\d{2}-\d{2}T/.test(n.validFrom)) {
      isUpcoming = new Date(n.validFrom).getTime() > nowMs;
    }

    let severityColor = '#f59e0b';
    let categoryBadge = 'Danger basse hauteur';
    if (isRestrictedZone) {
      severityColor = '#dc2626';
      categoryBadge = isExplicitDrone ? 'ZRT / Restriction Drone' : 'ZRT / Zone réglementée';
    } else if (isExplicitDrone) {
      severityColor = '#7c3aed';
      categoryBadge = /AEROMODEL/i.test(bodyStr) ? 'Site Aéromodélisme / UAS' : 'Activité Drone (UAS)';
    } else if (['OB', 'OL'].includes(subject2)) {
      severityColor = '#ea580c';
      categoryBadge = 'Obstacle vertical';
    }

    const verticalSummaryFr = formatNotamVerticalSummary(floorClean, ceilingClean);
    const activationLongFr = buildNotamActivationSummary(n, false);
    const activationShortFr = buildNotamActivationSummary(n, true);
    const expiresAtIso = parseNotamValidToIsoUtc(n.validTo);

    const enriched = {
      ...n,
      uid,
      geo,
      body: bodyStr,
      floorText: floorClean || 'SFC',
      ceilingText: ceilingClean,
      verticalSummaryFr,
      activationLongFr,
      activationShortFr,
      expiresAtIso,
      subject2,
      isExplicitDrone,
      isRestrictedZone,
      isLowAltHazard,
      isFirWide,
      isUpcoming,
      distanceKm,
      severityColor,
      categoryBadge
    };

    const maxFl = Number(maxLowerFl) || 5;
    if ((Number(n.lowerFl) || 0) > maxFl) {
      const disc = { ...enriched, isDiscarded: true, discardReason: `Plancher au-dessus du plafond étudié (${verticalSummaryFr})` };
      analyzedNotamsByUid.set(uid, disc);
      discarded.push(disc);
      return;
    }

    if (!isFirWide && geo && distanceKm !== null) {
      const effectiveRadiusKm = Number(geo.plotRadiusKm ?? geo.radiusKm) || 0;
      const limitKm = effectiveRadiusKm + (Number(searchRadiusKm) || 10);
      if (distanceKm > limitKm) {
        const disc = {
          ...enriched,
          isDiscarded: true,
          discardReason: `Hors secteur : à ${distanceKm.toLocaleString('fr-FR')} km de votre point`
        };
        analyzedNotamsByUid.set(uid, disc);
        discarded.push(disc);
        return;
      }
    }

    if (isFirWide && !isExplicitDrone && !isRestrictedZone) {
      const disc = {
        ...enriched,
        isDiscarded: true,
        discardReason: 'Avis général de région FIR sans emprise locale drone'
      };
      analyzedNotamsByUid.set(uid, disc);
      discarded.push(disc);
      return;
    }

    if (filterMode === 'strict_drone' && !isExplicitDrone) {
      const disc = {
        ...enriched,
        isDiscarded: true,
        discardReason: 'Non spécifique Drone (visible dans « Tous dangers 0–150 m »)'
      };
      analyzedNotamsByUid.set(uid, disc);
      discarded.push(disc);
      return;
    }

    if (filterMode !== 'strict_drone' && !isExplicitDrone && !isLowAltHazard) {
      const disc = {
        ...enriched,
        isDiscarded: true,
        discardReason: 'Information radio / procédure aéronautique sans danger sol–150 m'
      };
      analyzedNotamsByUid.set(uid, disc);
      discarded.push(disc);
      return;
    }

    const keptItem = { ...enriched, isDiscarded: false };
    analyzedNotamsByUid.set(uid, keptItem);
    kept.push(keptItem);
  });

  kept.sort((a, b) => {
    if (a.isRestrictedZone !== b.isRestrictedZone) return a.isRestrictedZone ? -1 : 1;
    if (a.isExplicitDrone !== b.isExplicitDrone) return a.isExplicitDrone ? -1 : 1;
    return (a.distanceKm ?? 999) - (b.distanceKm ?? 999);
  });

  return { total: (items || []).length, kept, discarded };
}

// =========================================================================
// 5. POINTS GPS PERSISTANTS « RECHERCHE NOTAM » (CYAN #06b6d4 + ALERTE 7J)
// =========================================================================
function isValidSearchUuid(val) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(val || '').trim());
}

function getEffectiveNotamStaleDays() {
  const inputEl = document.getElementById('notam-stale-days-input');
  const fromInput = inputEl ? parseInt(inputEl.value, 10) : NaN;
  if (Number.isFinite(fromInput) && fromInput >= 1 && fromInput <= 90) {
    return fromInput;
  }
  try {
    const saved = parseInt(localStorage.getItem(STORAGE_KEYS.NOTAM_STALE_DAYS) || '7', 10);
    if (Number.isFinite(saved) && saved >= 1 && saved <= 90) return saved;
  } catch (_) { /* ignore */ }
  return 7;
}

function computeNotamSearchAgeInfo(sp, staleDays = getEffectiveNotamStaleDays()) {
  const rawIso = sp?.checked_at || sp?.created_at || new Date().toISOString();
  const ts = Date.parse(rawIso);
  const validTs = Number.isFinite(ts) ? ts : Date.now();
  const elapsedMs = Math.max(0, Date.now() - validTs);
  const ageDays = Math.floor(elapsedMs / 86400000);
  const isStale = elapsedMs >= staleDays * 86400000;
  const dateStr = formatToDateStr(new Date(validTs));
  return { validTs, ageDays, isStale, dateStr };
}

function renderNotamSearchesMapAndSidebar() {
  ensureNotamMapPaneAndLayer();
  if (notamSearchLayerGroup) {
    notamSearchLayerGroup.clearLayers();
  }

  const listEl = document.getElementById('notam-searches-sidebar-list');
  const countBadge = document.getElementById('notam-searches-count-badge');
  const alertDot = document.getElementById('notam-searches-alert-dot');
  const staleDays = getEffectiveNotamStaleDays();

  const items = (!isNationalMasterView && isAdmin() && Array.isArray(notamSearchesCache))
    ? notamSearchesCache
    : [];

  if (countBadge) countBadge.textContent = String(items.length);

  let staleCount = 0;

  items.forEach((sp) => {
    const lat = Number(sp.lat);
    const lng = Number(sp.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

    const radiusKm = [5, 10, 20].includes(Number(sp.radius_km)) ? Number(sp.radius_km) : (Number(sp.radius_km) || 10);
    const age = computeNotamSearchAgeInfo(sp, staleDays);
    if (age.isStale) staleCount += 1;

    const displayName = String(sp.label || sp.commune || 'Recherche NOTAM').trim();
    const shortName = displayName.length > 20 ? `${displayName.slice(0, 19)}…` : displayName;
    const modeShort = sp.filter_mode === 'strict_drone' ? 'Drone seul' : 'Tous dangers';
    const line1Text = `${shortName} · ${radiusKm} km`;
    const line2Text = age.isStale ? `${age.dateStr} · +${age.ageDays}j` : age.dateStr;

    if (notamSearchLayerGroup) {
      // Grand cercle de recherche Cyan (#06b6d4) en pointillés fins sur la couche « Recherche NOTAM »
      L.circle([lat, lng], {
        pane: 'notamSearchPane',
        interactive: false,
        radius: radiusKm * 1000,
        color: '#06b6d4',
        weight: 2,
        dashArray: '6, 5',
        opacity: 0.92,
        fillColor: '#06b6d4',
        fillOpacity: 0.06
      }).addTo(notamSearchLayerGroup);

      // Point central fixe (limité au dézoom via CSS) + étiquette 2 lignes (Nom + Date)
      const pinMarker = L.marker([lat, lng], {
        pane: 'notamSearchPane',
        icon: L.divIcon({
          className: 'notam-search-marker-wrap',
          iconSize: [156, 44],
          iconAnchor: [78, 6],
          html: `
            <div class="notam-search-pin ${age.isStale ? 'is-stale' : ''}"></div>
            <div class="notam-search-label ${age.isStale ? 'is-stale' : ''}">
              <span class="ns-line1">${escapeHtml(line1Text)}</span>
              <span class="ns-line2">${escapeHtml(line2Text)}</span>
            </div>
          `
        })
      }).addTo(notamSearchLayerGroup);

      const safeId = escapeHtml(sp.id);
      const gmapsUrl = `https://www.google.com/maps/search/?api=1&query=${lat.toFixed(6)},${lng.toFixed(6)}`;
      const statusPillHtml = age.isStale
        ? `<span class="px-2 py-0.5 rounded-full bg-red-100 text-red-800 border border-red-300 text-[10px] font-extrabold">Obsolète (${age.ageDays} j ≥ ${staleDays} j)</span>`
        : `<span class="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300 text-[10px] font-extrabold">À jour (${age.ageDays === 0 ? "aujourd'hui" : `${age.ageDays} j`})</span>`;

      const popupHtml = buildDraggablePopupHtml(
        `<span class="w-2.5 h-2.5 rounded-full shrink-0 ${age.isStale ? 'bg-red-500' : 'bg-emerald-400'}"></span><span class="truncate">${escapeHtml(displayName)}</span>`,
        `
          <div class="p-3 space-y-2 text-xs text-slate-700">
            <div class="flex items-center justify-between gap-2">
              ${statusPillHtml}
              <a href="${escapeHtml(gmapsUrl)}" target="_blank" rel="noopener noreferrer" class="btn-gmaps-target px-2 py-0.5 shrink-0">
                <i class="fa-solid fa-location-crosshairs text-sky-600 text-[10px]"></i><span>Maps</span>
              </a>
            </div>
            <div class="rounded-lg bg-cyan-50/70 border border-cyan-200 p-2 space-y-0.5 text-[11px]">
              <p><strong>Cercle :</strong> ${radiusKm} km · <strong>Option :</strong> ${escapeHtml(modeShort)}</p>
              <p><strong>Contrôlé le :</strong> <span class="font-mono font-bold">${escapeHtml(age.dateStr)}</span>${sp.author_name ? ` par ${escapeHtml(sp.author_name)}` : ''}</p>
              <p class="font-mono text-[10px] text-slate-500">GPS : ${lat.toFixed(5)}, ${lng.toFixed(5)}</p>
            </div>
            <div class="grid grid-cols-2 gap-1.5 pt-1">
              <button type="button" data-notam-search-action="open-check" data-search-id="${safeId}"
                class="col-span-2 py-1.5 px-2.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-[11px] font-extrabold flex items-center justify-center gap-1.5 transition">
                <i class="fa-solid fa-tower-broadcast"></i>
                <span>Interroger / Contrôler les NOTAM</span>
              </button>
              <button type="button" data-notam-search-action="refresh-date" data-search-id="${safeId}"
                class="py-1.5 px-2 rounded-lg bg-emerald-50 hover:bg-emerald-600 text-emerald-900 hover:text-white border border-emerald-300 text-[11px] font-bold transition">
                <i class="fa-solid fa-rotate mr-1"></i>Remettre au vert
              </button>
              <button type="button" data-notam-search-action="delete" data-search-id="${safeId}"
                class="py-1.5 px-2 rounded-lg bg-red-50 hover:bg-red-600 text-red-700 hover:text-white border border-red-200 text-[11px] font-bold transition">
                <i class="fa-solid fa-trash-can mr-1"></i>Supprimer
              </button>
            </div>
          </div>
        `
      );
      pinMarker.bindPopup(popupHtml);
      sp._leafletMarker = pinMarker;
    }
  });

  if (alertDot) {
    alertDot.className = staleCount > 0
      ? 'w-2.5 h-2.5 rounded-full bg-red-500 animate-pulse shrink-0'
      : 'w-2.5 h-2.5 rounded-full bg-emerald-500 shrink-0';
    alertDot.title = staleCount > 0
      ? `${staleCount} point(s) de contrôle NOTAM dépassent ${staleDays} jours`
      : 'Tous les points Recherche NOTAM sont à jour';
  }

  if (!listEl) return;

  if (items.length === 0) {
    listEl.innerHTML = `
      <p class="rounded-lg border border-dashed border-cyan-200 bg-white p-2.5 text-center text-[10px] text-slate-500 leading-snug">
        Aucun point GPS enregistré sur ce projet. Cliquez sur <strong>+ Nouveau point</strong> puis sur la carte.
      </p>
    `;
    return;
  }

  listEl.innerHTML = items.map((sp) => {
    const safeId = escapeHtml(sp.id);
    const radiusKm = Number(sp.radius_km) || 10;
    const age = computeNotamSearchAgeInfo(sp, staleDays);
    const displayName = String(sp.label || sp.commune || 'Point NOTAM').trim();
    const modeShort = sp.filter_mode === 'strict_drone' ? 'Drone' : 'Tous dangers';

    return `
      <div class="rounded-lg border ${age.isStale ? 'border-red-300 bg-red-50/40' : 'border-slate-200 bg-white'} p-2 flex items-center justify-between gap-1.5 shadow-2xs">
        <button type="button" data-notam-search-action="focus" data-search-id="${safeId}"
          class="min-w-0 flex-1 text-left group">
          <div class="flex items-center gap-1.5">
            <span class="w-2 h-2 rounded-full shrink-0 ${age.isStale ? 'bg-red-500' : 'bg-emerald-500'}"></span>
            <span class="font-bold text-[11px] text-slate-900 group-hover:text-cyan-700 truncate">${escapeHtml(displayName)}</span>
          </div>
          <p class="text-[10px] text-slate-500 truncate pl-3.5">
            <span class="font-mono ${age.isStale ? 'text-red-700 font-bold' : 'text-slate-600'}">${escapeHtml(age.dateStr)}</span>
            · ${radiusKm} km · ${escapeHtml(modeShort)}
            ${age.isStale ? ` · <strong class="text-red-600">+${age.ageDays}j</strong>` : ''}
          </p>
        </button>
        <div class="flex items-center gap-1 shrink-0">
          <button type="button" data-notam-search-action="open-check" data-search-id="${safeId}"
            title="Interroger les NOTAM sur ce point"
            class="w-6 h-6 rounded-md bg-cyan-50 hover:bg-cyan-600 text-cyan-800 hover:text-white border border-cyan-200 flex items-center justify-center transition">
            <i class="fa-solid fa-tower-broadcast text-[10px]"></i>
          </button>
          <button type="button" data-notam-search-action="delete" data-search-id="${safeId}"
            title="Supprimer manuellement ce point"
            class="w-6 h-6 rounded-md bg-slate-50 hover:bg-red-600 text-slate-500 hover:text-white border border-slate-200 flex items-center justify-center transition">
            <i class="fa-solid fa-trash-can text-[10px]"></i>
          </button>
        </div>
      </div>
    `;
  }).join('');
}

window.loadProjectNotamSearches = async function loadProjectNotamSearches(projetSlug = getActiveProjectSlug()) {
  if (!supabaseClient || !currentUser || !isAdmin() || isNationalMasterView || !projetSlug) {
    notamSearchesCache = [];
    renderNotamSearchesMapAndSidebar();
    return [];
  }

  try {
    const { data, error } = await supabaseClient
      .from('notam_recherches')
      .select('*')
      .eq('projet_slug', projetSlug)
      .order('checked_at', { ascending: false });

    if (error) throw error;
    notamSearchesCache = Array.isArray(data) ? data : [];

    const delayInput = document.getElementById('notam-stale-days-input');
    if (delayInput) {
      const dbDelay = Number(notamSearchesCache[0]?.stale_days);
      const savedLocal = parseInt(localStorage.getItem(STORAGE_KEYS.NOTAM_STALE_DAYS) || '', 10);
      const effectiveDelay = (Number.isFinite(savedLocal) && savedLocal >= 1 && savedLocal <= 90)
        ? savedLocal
        : ((Number.isFinite(dbDelay) && dbDelay >= 1 && dbDelay <= 90) ? dbDelay : 7);
      delayInput.value = String(effectiveDelay);
    }
  } catch (err) {
    console.warn('Lecture notam_recherches ignorée :', err);
    notamSearchesCache = [];
  }

  renderNotamSearchesMapAndSidebar();
  return notamSearchesCache;
};

async function createPersistentNotamSearchPoint({ lat, lng, label = '', commune = '', radiusKm = 10, maxLowerFl = 5, filterMode = 'all_safety' }) {
  const slug = getActiveProjectSlug();
  if (!supabaseClient || !currentUser || !isAdmin() || isNationalMasterView || !slug) return null;

  const cleanRadius = [5, 10, 20].includes(Number(radiusKm)) ? Number(radiusKm) : 10;
  const cleanFl = [5, 10].includes(Number(maxLowerFl)) ? Number(maxLowerFl) : 5;
  const cleanMode = filterMode === 'strict_drone' ? 'strict_drone' : 'all_safety';
  const staleDays = getEffectiveNotamStaleDays();
  const author = typeof getAdminShortLabel === 'function' ? getAdminShortLabel() : 'Admin';
  const nowIso = new Date().toISOString();

  try {
    const { data, error } = await supabaseClient
      .from('notam_recherches')
      .insert({
        projet_slug: slug,
        label: String(label || commune || 'Contrôle NOTAM').trim().slice(0, 80),
        commune: String(commune || '').trim().slice(0, 80),
        lat: Math.round(Number(lat) * 100000) / 100000,
        lng: Math.round(Number(lng) * 100000) / 100000,
        radius_km: cleanRadius,
        max_lower_fl: cleanFl,
        filter_mode: cleanMode,
        stale_days: staleDays,
        checked_at: nowIso,
        created_by: currentUser.id,
        author_name: author,
        updated_at: nowIso
      })
      .select()
      .single();

    if (error) throw error;

    // S'assurer que la couche « Recherche NOTAM » est cochée et visible
    const toggleSearch = document.getElementById('layer-toggle-notam-search');
    if (toggleSearch && !toggleSearch.checked) {
      toggleSearch.checked = true;
    }
    if (notamSearchLayerGroup && map && !map.hasLayer(notamSearchLayerGroup)) {
      map.addLayer(notamSearchLayerGroup);
    }

    notamSearchesCache = [data, ...notamSearchesCache.filter((x) => x.id !== data.id)];
    renderNotamSearchesMapAndSidebar();
    return data;
  } catch (err) {
    showToast(`Impossible d'enregistrer le point Recherche NOTAM : ${err.message}`, 'error');
    return null;
  }
}

async function updatePersistentNotamSearchPoint(searchId, patchObj = {}, silent = true) {
  if (!supabaseClient || !isAdmin() || !isValidSearchUuid(searchId)) return false;

  const payload = { ...patchObj, updated_at: new Date().toISOString() };
  try {
    const { data, error } = await supabaseClient
      .from('notam_recherches')
      .update(payload)
      .eq('id', searchId)
      .select()
      .maybeSingle();

    if (error) throw error;
    if (data) {
      notamSearchesCache = notamSearchesCache.map((sp) => (sp.id === searchId ? data : sp));
      notamSearchesCache.sort((a, b) => String(b.checked_at || '').localeCompare(String(a.checked_at || '')));
      renderNotamSearchesMapAndSidebar();
    }
    if (!silent) showToast('Point Recherche NOTAM mis à jour.', 'success', 2200);
    return true;
  } catch (err) {
    if (!silent) showToast(`Mise à jour impossible : ${err.message}`, 'error');
    return false;
  }
}

async function deletePersistentNotamSearchPoint(searchId) {
  if (!supabaseClient || !isAdmin() || !isValidSearchUuid(searchId)) return;
  const sp = notamSearchesCache.find((x) => x.id === searchId);
  const title = sp?.label || sp?.commune || 'ce point GPS';

  const ok = await confirmDialog({
    title: `Supprimer « ${title} » ?`,
    message: 'Ce point GPS et son cercle Cyan « Recherche NOTAM » seront retirés du projet.',
    confirmText: 'Supprimer le point',
    danger: true
  });
  if (!ok) return;

  try {
    const { error } = await supabaseClient
      .from('notam_recherches')
      .delete()
      .eq('id', searchId);
    if (error) throw error;

    notamSearchesCache = notamSearchesCache.filter((x) => x.id !== searchId);
    if (notamModalState.activeSearchPointId === searchId) {
      notamModalState.activeSearchPointId = null;
      syncModalSearchPointBannerUI();
    }
    map?.closePopup();
    renderNotamSearchesMapAndSidebar();
    showToast('Point Recherche NOTAM supprimé.', 'info', 2400);
  } catch (err) {
    showToast(`Suppression impossible : ${err.message}`, 'error');
  }
}

function focusSavedNotamSearchPoint(searchId) {
  const sp = notamSearchesCache.find((x) => x.id === searchId);
  if (!sp || !map) return;

  const toggleSearch = document.getElementById('layer-toggle-notam-search');
  if (toggleSearch && !toggleSearch.checked) {
    toggleSearch.checked = true;
    if (notamSearchLayerGroup && !map.hasLayer(notamSearchLayerGroup)) {
      map.addLayer(notamSearchLayerGroup);
    }
  }

  closeMobileSidebar();
  const targetZoom = sp.radius_km >= 20 ? 11 : (sp.radius_km >= 10 ? 12 : 13);
  map.setView([Number(sp.lat), Number(sp.lng)], Math.max(map.getZoom(), targetZoom), { animate: true });
  setTimeout(() => {
    try { sp._leafletMarker?.openPopup(); } catch (_) { /* ignore */ }
  }, 180);
}

// =========================================================================
// 6. COUCHE RÉSULTATS « NOTAM » : PLUS PETIT CERCLE CLIQUABLE EN PREMIER,
//    APERÇU VISUEL DES ÉCARTÉS & CONVERSION EN ZONE ROUGE AUTO-EXPIRANTE
// =========================================================================
function ensureNotamMapPaneAndLayer() {
  if (!map) return;

  if (!map.getPane('notamSearchPane')) {
    map.createPane('notamSearchPane').style.zIndex = '367';
  }
  if (!map.getPane('notamPane')) {
    map.createPane('notamPane').style.zIndex = '368';
  }

  if (!notamSearchLayerGroup) {
    notamSearchLayerGroup = L.featureGroup([], { pane: 'notamSearchPane' }).addTo(map);
    mapLayers.notamSearch = notamSearchLayerGroup;
  }

  if (window.casdarNotamResultsGroup) {
    notamLayerGroup = window.casdarNotamResultsGroup;
  } else if (!notamLayerGroup) {
    notamLayerGroup = L.featureGroup([], { pane: 'notamPane' }).addTo(map);
    window.casdarNotamResultsGroup = notamLayerGroup;
  }
  mapLayers.notam = notamLayerGroup;
}

window.clearNotamMapCircles = function clearNotamMapCircles() {
  ensureNotamMapPaneAndLayer();
  notamLayerGroup?.clearLayers();
};

function buildNotamCirclePopupHtml(n, options = {}) {
  const plotKm = Number(n.geo?.plotRadiusKm ?? n.geo?.radiusKm) || 0.6;
  const canConvertRedZone = isAdmin() && !isNationalMasterView && Boolean(n.geo) && !n.isFirWide && plotKm <= 60;
  const gmapsUrl = `https://www.google.com/maps/search/?api=1&query=${n.geo.lat.toFixed(6)},${n.geo.lng.toFixed(6)}`;
  const safeUid = escapeHtml(n.uid);

  const discardedBanner = n.isDiscarded
    ? `<p class="text-[10px] font-bold text-orange-900 bg-orange-50 border border-orange-300 rounded-lg px-2 py-1">
        <i class="fa-solid fa-eye mr-1"></i>Aperçu NOTAM écarté (${escapeHtml(n.discardReason || 'hors filtre')})
      </p>`
    : '';

  const redZoneBtnHtml = canConvertRedZone
    ? `<button type="button" data-notam-action="convert-red" data-notam-uid="${safeUid}"
        class="w-full px-2.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-white text-[11px] font-extrabold flex items-center justify-center gap-1.5 transition">
        <i class="fa-solid fa-ban"></i>
        <span>Valider en Zone rouge (UAS · 0 ha)</span>
      </button>`
    : '';

  const backToListBtnHtml = options.fromPreview
    ? `<button type="button" data-notam-action="reopen-modal"
        class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-slate-100 hover:bg-slate-200 text-slate-800 text-[11px] font-bold flex items-center justify-center gap-1.5 transition">
        <i class="fa-solid fa-arrow-left"></i>
        <span>Revenir à la liste des NOTAM</span>
      </button>`
    : '';

  return buildDraggablePopupHtml(
    `<i class="fa-solid fa-tower-broadcast text-amber-400"></i><span>NOTAM ${escapeHtml(n.id)} — ${escapeHtml(n.categoryBadge)}</span>`,
    `
      <div class="p-3 space-y-2 text-xs text-slate-700">
        ${discardedBanner}
        <div class="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
          <span class="px-2 py-0.5 rounded font-bold text-white" style="background:${escapeHtml(n.severityColor)}">
            ${escapeHtml(n.verticalSummaryFr)}
          </span>
          <div class="flex items-center gap-1.5">
            <span class="text-[10px] font-semibold text-slate-500">Rayon ${plotKm.toLocaleString('fr-FR')} km</span>
            <a href="${escapeHtml(gmapsUrl)}" target="_blank" rel="noopener noreferrer" class="btn-gmaps-target px-2 py-0.5">
              <i class="fa-solid fa-location-crosshairs text-sky-600 text-[10px]"></i><span>Maps</span>
            </a>
          </div>
        </div>
        <p class="text-[11px] font-bold text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1">
          <i class="fa-regular fa-calendar-check mr-1"></i>${escapeHtml(n.activationLongFr)}
        </p>
        <p class="text-[11px] bg-slate-50 border border-slate-200 rounded-lg p-2 font-mono whitespace-pre-line max-h-36 overflow-y-auto">${escapeHtml(n.body)}</p>
        <div class="space-y-1.5 pt-0.5">
          ${redZoneBtnHtml}
          ${backToListBtnHtml}
        </div>
      </div>
    `
  );
}

// Trace les cercles sur la couche « NOTAM » du plus GRAND au plus PETIT rayon
// afin que le plus petit cercle soit toujours au-dessus et cliquable en premier
function renderFilteredNotamsOnMap(filteredList, fitOnMap = false) {
  ensureNotamMapPaneAndLayer();
  if (!notamLayerGroup || !map) return 0;
  notamLayerGroup.clearLayers();

  const toggleEl = document.getElementById('layer-toggle-notam');
  if (toggleEl) toggleEl.checked = true;
  if (!map.hasLayer(notamLayerGroup)) map.addLayer(notamLayerGroup);

  // Si ce contrôle n'est pas déjà matérialisé par un point Recherche NOTAM, afficher un repère discret
  if (!notamModalState.activeSearchPointId) {
    const targetMarker = L.circleMarker([notamModalState.lat, notamModalState.lng], {
      pane: 'notamPane',
      radius: 6,
      color: '#ffffff',
      weight: 2,
      fillColor: '#0f172a',
      fillOpacity: 0.9
    }).addTo(notamLayerGroup);
    targetMarker.bindTooltip('Point étudié NOTAM', { className: 'ilot-map-tooltip' });
  }

  const plottable = (filteredList || [])
    .filter((n) => n && n.geo && !n.isFirWide && n.geo.radiusNm <= 120)
    .map((n) => ({
      item: n,
      plotKm: Math.max(0.15, Number(n.geo.plotRadiusKm ?? n.geo.radiusKm) || 0.6)
    }))
    // Ordre décroissant : grand cercle dessiné dessous, petit cercle dessiné en dernier au-dessus
    .sort((a, b) => b.plotKm - a.plotKm);

  const createdCircles = [];
  plottable.forEach(({ item: n, plotKm }) => {
    const circle = L.circle([n.geo.lat, n.geo.lng], {
      pane: 'notamPane',
      radius: plotKm * 1000,
      color: n.severityColor,
      weight: 2.5,
      dashArray: n.isUpcoming ? '6, 5' : null,
      fillColor: n.severityColor,
      fillOpacity: 0.18
    }).addTo(notamLayerGroup);

    circle.bindTooltip(
      `NOTAM ${escapeHtml(n.id)} · ${escapeHtml(n.verticalSummaryFr)} · ${escapeHtml(n.activationShortFr)}`,
      { sticky: true, className: 'ilot-map-tooltip' }
    );
    circle.bindPopup(buildNotamCirclePopupHtml(n, { fromPreview: false }));
    createdCircles.push(circle);
  });

  // Garantit l'empilement SVG final : le plus petit rayon tout en haut
  createdCircles.forEach((c) => {
    try { c.bringToFront(); } catch (_) { /* ignore */ }
  });

  if (fitOnMap && plottable.length > 0) {
    const b = notamLayerGroup.getBounds();
    if (b.isValid()) {
      map.fitBounds(b.pad(0.15), { maxZoom: 14, animate: true });
    }
  }
  return plottable.length;
}

// Localiser / Prévisualiser sur la carte n'importe quel NOTAM (retenu OU écarté) avant validation en zone rouge
function previewSingleNotamOnMap(uid) {
  const n = analyzedNotamsByUid.get(uid);
  if (!n || !n.geo || n.isFirWide || !map) {
    showToast("Ce NOTAM est un avis général FIR sans coordonnées locales à afficher sur la carte.", 'warning', 3800);
    return;
  }

  ensureNotamMapPaneAndLayer();
  const toggleEl = document.getElementById('layer-toggle-notam');
  if (toggleEl) toggleEl.checked = true;
  if (!map.hasLayer(notamLayerGroup)) map.addLayer(notamLayerGroup);

  // Conserver les cercles retenus en arrière-plan et superposer l'aperçu au premier plan
  const report = analyzeNotamItemsWithReport(notamModalState.rawItems);
  renderFilteredNotamsOnMap(report.kept, false);

  const plotKm = Math.max(0.15, Math.min(60, Number(n.geo.plotRadiusKm ?? n.geo.radiusKm) || 0.6));
  const previewCircle = L.circle([n.geo.lat, n.geo.lng], {
    pane: 'notamPane',
    radius: plotKm * 1000,
    color: n.isDiscarded ? '#ef4444' : n.severityColor,
    weight: 3.5,
    dashArray: n.isDiscarded ? '8, 5' : null,
    fillColor: n.isDiscarded ? '#ef4444' : n.severityColor,
    fillOpacity: 0.24
  }).addTo(notamLayerGroup);

  try { previewCircle.bringToFront(); } catch (_) { /* ignore */ }
  previewCircle.bindPopup(buildNotamCirclePopupHtml(n, { fromPreview: true }));

  closeModal('modal-notam-drone');
  const b = previewCircle.getBounds();
  if (b.isValid()) {
    map.fitBounds(b.pad(0.28), { maxZoom: 15, animate: true });
  }
  setTimeout(() => {
    try { previewCircle.openPopup(); } catch (_) { /* ignore */ }
  }, 220);
}

async function createRedDroneZoneFromNotamUid(uid) {
  const n = analyzedNotamsByUid.get(uid);
  if (!n?.geo || n.isFirWide || !isAdmin() || isNationalMasterView) {
    showToast('Impossible de générer une zone géométrique pour ce NOTAM.', 'warning');
    return;
  }

  const expiresAtIso = n.expiresAtIso || parseNotamValidToIsoUtc(n.validTo);
  if (expiresAtIso && expiresAtIso !== 'PERM') {
    const expMs = Date.parse(expiresAtIso);
    if (Number.isFinite(expMs) && expMs < Date.now()) {
      showToast(
        `La période du NOTAM ${n.id} est déjà terminée (${n.activationShortFr}) : une zone rouge NOTAM expirée serait supprimée automatiquement.`,
        'warning',
        5200
      );
      return;
    }
  }

  const plotKm = Math.max(0.15, Math.min(60, Number(n.geo.plotRadiusKm ?? n.geo.radiusKm) || 0.6));
  const circlePoly = turf.circle([n.geo.lng, n.geo.lat], plotKm, { steps: 48, units: 'kilometers' });
  const simp = simplifyParcelGeometry(circlePoly.geometry);
  if (!simp) return;

  let communeName = '';
  if (typeof resolveCommuneGeoAtLatLng === 'function') {
    setMapStatusPill('Identification de la commune du NOTAM…', true);
    const comGeo = await resolveCommuneGeoAtLatLng(n.geo.lat, n.geo.lng);
    setMapStatusPill('');
    if (comGeo?.nom) communeName = comGeo.nom;
  }
  if (!communeName) {
    const bodyCom = n.body.match(/\bA\s+([A-ZÀ-Ÿ][A-ZÀ-Ÿ\- ]{2,25}?)(?:\s+-|\s*:|\s*\(|\.)/);
    if (bodyCom) communeName = bodyCom[1].trim();
  }

  const cleanSummaryRef = `${n.verticalSummaryFr} · ${n.activationShortFr}`;
  const cleanNoteLines = [
    `${n.categoryBadge} (NOTAM ${n.id})`,
    `• Activation : ${n.activationLongFr}`,
    `• Hauteur : ${n.verticalSummaryFr}`,
    `• Message : ${n.body}`
  ];

  closeModal('modal-notam-drone');
  map?.closePopup();

  // Cadrer la carte derrière la Fiche Îlot pour offrir le repère visuel
  if (map) {
    const b = L.geoJSON(turf.feature(simp)).getBounds();
    if (b.isValid()) map.fitBounds(b.pad(0.25), { maxZoom: 15, animate: true });
  }

  const draftParcel = {
    id: generateParcelId('uas'),
    projet_slug: activeProject?.slug || 'autoroute-pluie',
    isNewDraft: true,
    user_id: null,
    isOwner: false,
    deleted: false,
    status: 'interdiction',
    family: 'prospection',
    name: `NOTAM ${n.id}`,
    dateStr: todayDateStr(),
    commune: communeName,
    cadastreRef: cleanSummaryRef,
    surfaceHa: 0,
    culture: '',
    note: cleanNoteLines.join('\n'),
    notam_expires_at: expiresAtIso || '',
    checklist: { acces: false, obstacle: false, aero: true },
    applicant: null,
    geometry: simp
  };

  openIlotModalWithObject(draftParcel);
}

// =========================================================================
// 7. MODALE CONTRÔLE NOTAM DRONE (AUTOROUTER + SOFIA SANS ÉTAPE A)
// =========================================================================
function scheduleActiveSearchPointSync(extraPatch = {}) {
  const spId = notamModalState.activeSearchPointId;
  if (!spId || !isValidSearchUuid(spId)) return;

  if (searchPointPatchTimer) clearTimeout(searchPointPatchTimer);
  searchPointPatchTimer = setTimeout(() => {
    updatePersistentNotamSearchPoint(spId, {
      label: String(notamModalState.label || notamModalState.commune || 'Contrôle NOTAM').trim().slice(0, 80),
      radius_km: Number(notamModalState.searchRadiusKm) || 10,
      max_lower_fl: Number(notamModalState.maxLowerFl) || 5,
      filter_mode: notamModalState.filterMode === 'strict_drone' ? 'strict_drone' : 'all_safety',
      ...extraPatch
    }, true);
  }, 220);
}

function syncModalSearchPointBannerUI() {
  const savedRow = document.getElementById('notam-saved-point-bar');
  const unsavedRow = document.getElementById('notam-unsaved-point-bar');
  const labelInput = document.getElementById('notam-point-label-input');
  const dateBadge = document.getElementById('notam-point-date-badge');

  const spId = notamModalState.activeSearchPointId;
  const sp = spId ? notamSearchesCache.find((x) => x.id === spId) : null;

  if (sp) {
    savedRow?.classList.remove('hidden');
    unsavedRow?.classList.add('hidden');
    if (labelInput && document.activeElement !== labelInput) {
      labelInput.value = sp.label || notamModalState.label || '';
    }
    if (dateBadge) {
      const age = computeNotamSearchAgeInfo(sp);
      dateBadge.textContent = age.isStale ? `Contrôlé le ${age.dateStr} (+${age.ageDays}j)` : `Contrôlé le ${age.dateStr}`;
      dateBadge.className = age.isStale
        ? 'px-2 py-0.5 rounded-full bg-red-100 text-red-800 border border-red-300 text-[10px] font-extrabold shrink-0'
        : 'px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300 text-[10px] font-extrabold shrink-0';
    }
  } else {
    savedRow?.classList.add('hidden');
    const canSaveHere = isAdmin() && !isNationalMasterView;
    unsavedRow?.classList.toggle('hidden', !canSaveHere);
  }
}

async function fetchNotamsFromEdgeFunction(forceRefresh = false) {
  if (!supabaseClient || !isAnyAdmin()) return;

  const statusBox = document.getElementById('notam-api-status-bar');
  const btnFetch = document.getElementById('btn-notam-fetch-live');
  if (btnFetch) btnFetch.disabled = true;
  if (statusBox) {
    statusBox.className = 'rounded-xl bg-slate-100 border border-slate-200 p-2.5 text-[11px] text-slate-700 flex items-center gap-2';
    statusBox.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin text-sky-600"></i><span>Interrogation de la passerelle Supabase (Autorouter / EUROCONTROL EAD)…</span>';
    statusBox.classList.remove('hidden');
  }

  try {
    const { data, error } = await supabaseClient.functions.invoke('notams-drone', {
      body: {
        lat: notamModalState.lat,
        lng: notamModalState.lng,
        searchRadiusKm: notamModalState.searchRadiusKm,
        maxLowerFl: notamModalState.maxLowerFl,
        forceRefresh
      }
    });

    if (error) throw error;

    if (!data || data.configured === false) {
      if (statusBox) {
        statusBox.className = 'rounded-xl bg-amber-50 border border-amber-300 p-2.5 text-[11px] text-amber-950 space-y-0.5';
        statusBox.innerHTML = `
          <p class="font-extrabold"><i class="fa-solid fa-compass text-amber-600 mr-1"></i>Mode SOFIA-Briefing actif (${escapeHtml(data?.message || 'clés Autorouter en attente')})</p>
          <p>Ouvrez SOFIA-Briefing ci-dessous, lancez une recherche <strong>Cylindre</strong> avec vos paramètres copiables en 1 clic, puis importez le PDF généré.</p>
        `;
      }
      const sofiaDet = document.getElementById('notam-sofia-details');
      if (sofiaDet) sofiaDet.open = true;
      return;
    }

    notamModalState.rawItems = Array.isArray(data.notams) ? data.notams : [];
    notamModalState.sourceKind = 'api';
    notamModalState.sourceLabel = `Autorouter EAD (${Array.isArray(data.firs) ? data.firs.join(' + ') : 'FIR'})`;

    if (notamModalState.activeSearchPointId) {
      await updatePersistentNotamSearchPoint(notamModalState.activeSearchPointId, {
        checked_at: new Date().toISOString()
      }, true);
      syncModalSearchPointBannerUI();
    }

    const cacheTime = data.cachedAt ? new Date(data.cachedAt).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '';

    if (statusBox) {
      statusBox.className = 'rounded-xl bg-emerald-50 border border-emerald-200 p-2.5 text-[11px] text-emerald-950 flex flex-wrap items-center justify-between gap-2';
      statusBox.innerHTML = `
        <span><i class="fa-solid fa-circle-check text-emerald-600 mr-1"></i>Flux direct <strong>${escapeHtml(notamModalState.sourceLabel)}</strong> synchronisé (${notamModalState.rawItems.length} NOTAM · cache ${escapeHtml(cacheTime)})</span>
        <button type="button" id="btn-notam-force-refresh" class="underline font-bold text-emerald-800 hover:text-emerald-600">Forcer MAJ</button>
      `;
      document.getElementById('btn-notam-force-refresh')?.addEventListener('click', () => fetchNotamsFromEdgeFunction(true));
    }

    renderNotamModalResults(true);
  } catch (err) {
    if (statusBox) {
      statusBox.className = 'rounded-xl bg-amber-50 border border-amber-300 p-2.5 text-[11px] text-amber-950';
      statusBox.innerHTML = `<i class="fa-solid fa-circle-info text-amber-600 mr-1"></i>Passerelle directe non active (${escapeHtml(err.message || 'utilisez l’assistant SOFIA-Briefing ci-dessous')}).`;
    }
    const sofiaDet = document.getElementById('notam-sofia-details');
    if (sofiaDet) sofiaDet.open = true;
  } finally {
    if (btnFetch) btnFetch.disabled = false;
  }
}

function renderNotamModalResults(autoPlotOnMap = false) {
  const listEl = document.getElementById('notam-results-list');
  const countBadge = document.getElementById('notam-results-count');
  const sofiaBox = document.getElementById('notam-sofia-coords-bar');
  const discardedWrap = document.getElementById('notam-discarded-details');
  const discardedSummary = document.getElementById('notam-discarded-summary');
  const discardedList = document.getElementById('notam-discarded-list');
  if (!listEl) return;

  syncModalSearchPointBannerUI();

  // Assistant SOFIA simplifié SANS étape A (évite l'erreur JSF de rafraîchissement de formulaire Cylindre)
  const sofia = formatGpsForSofiaBriefing(notamModalState.lat, notamModalState.lng, notamModalState.searchRadiusKm);
  if (sofiaBox) {
    sofiaBox.innerHTML = `
      <div class="space-y-2.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="space-y-0.5 max-w-md">
            <p class="text-[11px] font-extrabold text-slate-900">1. Paramètres prêts à copier pour SOFIA-Briefing (Cylindre) :</p>
            <p class="text-[10px] text-slate-600 leading-snug">
              Dans SOFIA, passez par le menu <strong>Préparation → NOTAM / Autres options → Zone (PIB Area) → Cylindre</strong> (évite la réinitialisation anti-rafraîchissement du site DGAC).
            </p>
          </div>
          <a href="${SOFIA_PORTAL_URL}" target="_blank" rel="noopener noreferrer"
            class="px-3 py-1.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-extrabold text-[11px] flex items-center gap-1.5 shadow-2xs shrink-0">
            <i class="fa-solid fa-arrow-up-right-from-square text-[10px]"></i>
            <span>Ouvrir SOFIA-Briefing</span>
          </a>
        </div>

        <div class="grid grid-cols-2 sm:grid-cols-5 gap-1.5 text-[11px]">
          <button type="button" data-copy-val="${escapeHtml(sofia.utcTimeStr)}" title="Cliquer pour copier l'heure UTC"
            class="p-1.5 rounded-lg bg-slate-50 hover:bg-sky-50 border border-slate-200 text-left transition">
            <span class="block text-[9px] uppercase font-bold text-slate-400">Date &amp; Heure UTC</span>
            <strong class="font-mono text-slate-800">${escapeHtml(sofia.utcDateStr.slice(0, 5))} ${escapeHtml(sofia.utcTimeStr)}</strong>
          </button>
          <button type="button" data-copy-val="${escapeHtml(sofia.upperFl)}" title="Cliquer pour copier le niveau supérieur FL"
            class="p-1.5 rounded-lg bg-slate-50 hover:bg-sky-50 border border-slate-200 text-left transition">
            <span class="block text-[9px] uppercase font-bold text-slate-400">FL Inf / Sup</span>
            <strong class="font-mono text-slate-800">${escapeHtml(sofia.lowerFl)} → ${escapeHtml(sofia.upperFl)}</strong>
          </button>
          <button type="button" data-copy-val="${escapeHtml(sofia.sofiaLat)}" title="Cliquer pour copier la Latitude"
            class="p-1.5 rounded-lg bg-sky-50 hover:bg-sky-100 border border-sky-300 text-left transition">
            <span class="block text-[9px] uppercase font-bold text-sky-700">Latitude (copier)</span>
            <strong class="font-mono text-sky-950 text-xs">${escapeHtml(sofia.sofiaLat)}</strong>
          </button>
          <button type="button" data-copy-val="${escapeHtml(sofia.sofiaLng)}" title="Cliquer pour copier la Longitude (3 chiffres degrés)"
            class="p-1.5 rounded-lg bg-sky-50 hover:bg-sky-100 border border-sky-300 text-left transition">
            <span class="block text-[9px] uppercase font-bold text-sky-700">Longitude (copier)</span>
            <strong class="font-mono text-sky-950 text-xs">${escapeHtml(sofia.sofiaLng)}</strong>
          </button>
          <button type="button" data-copy-val="${escapeHtml(sofia.radiusNm)}" title="Cliquer pour copier le Rayon en NM"
            class="p-1.5 rounded-lg bg-sky-50 hover:bg-sky-100 border border-sky-300 text-left transition">
            <span class="block text-[9px] uppercase font-bold text-sky-700">Rayon NM (copier)</span>
            <strong class="font-mono text-sky-950 text-xs">${escapeHtml(sofia.radiusNm)}</strong>
          </button>
        </div>
      </div>
    `;

    sofiaBox.querySelectorAll('[data-copy-val]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.getAttribute('data-copy-val') || '';
        navigator.clipboard?.writeText(val);
        showToast(`Copié : ${val}`, 'success', 1800);
      });
    });
  }

  const isStrict = notamModalState.filterMode === 'strict_drone';
  const btnStrict = document.getElementById('btn-notam-mode-strict');
  const btnSafety = document.getElementById('btn-notam-mode-safety');
  if (btnStrict) {
    btnStrict.className = isStrict
      ? 'py-2 px-3 rounded-lg bg-purple-600 text-white font-extrabold shadow-2xs flex items-center justify-center gap-1.5 transition'
      : 'py-2 px-3 rounded-lg text-slate-600 hover:bg-slate-100 font-bold flex items-center justify-center gap-1.5 transition';
  }
  if (btnSafety) {
    btnSafety.className = !isStrict
      ? 'py-2 px-3 rounded-lg bg-amber-500 text-slate-950 font-extrabold shadow-2xs flex items-center justify-center gap-1.5 transition'
      : 'py-2 px-3 rounded-lg text-slate-600 hover:bg-slate-100 font-bold flex items-center justify-center gap-1.5 transition';
  }

  if (notamModalState.sourceKind === 'none') {
    if (countBadge) countBadge.textContent = 'Aucun bulletin chargé';
    discardedWrap?.classList.add('hidden');
    listEl.innerHTML = '<p class="text-center text-slate-400 italic py-5">Importez votre PDF SOFIA-Briefing (toutes les pages sont lues automatiquement), collez le texte des résultats ou cliquez sur « Charger en direct ».</p>';
    return;
  }

  const report = analyzeNotamItemsWithReport(notamModalState.rawItems);
  const filtered = report.kept;

  if (countBadge) {
    countBadge.textContent = `${report.total} NOTAM analysé${report.total > 1 ? 's' : ''} → ${filtered.length} retenu${filtered.length > 1 ? 's' : ''} (${report.discarded.length} écarté${report.discarded.length > 1 ? 's' : ''})`;
  }

  if (autoPlotOnMap) {
    renderFilteredNotamsOnMap(filtered, false);
  }

  // Liste des NOTAM écartés avec options « Localiser (aperçu carte) » et « Zone rouge »
  if (discardedWrap && discardedSummary && discardedList) {
    if (report.discarded.length > 0) {
      discardedWrap.classList.remove('hidden');
      discardedSummary.textContent = `Voir les ${report.discarded.length} NOTAM écartés (aperçu carte « Localiser » et option Zone rouge disponibles)`;
      discardedList.innerHTML = report.discarded.map((d) => {
        const safeUid = escapeHtml(d.uid);
        const plotKm = Number(d.geo?.plotRadiusKm ?? d.geo?.radiusKm) || 0;
        const canPreview = Boolean(d.geo && !d.isFirWide);
        const canMakeRed = isAdmin() && !isNationalMasterView && canPreview && plotKm <= 60;

        return `
          <div class="rounded-lg bg-white border border-slate-200 p-2.5 space-y-1.5 text-[11px]">
            <div class="flex flex-wrap items-center justify-between gap-1.5">
              <div class="flex flex-wrap items-center gap-1.5">
                <strong class="font-mono text-slate-800">NOTAM ${escapeHtml(d.id)}</strong>
                <span class="px-1.5 py-0.2 rounded bg-slate-100 border border-slate-200 text-[10px] font-bold text-slate-700">${escapeHtml(d.verticalSummaryFr)}</span>
              </div>
              <span class="px-1.5 py-0.5 rounded bg-amber-50 text-amber-900 border border-amber-200 text-[10px] font-semibold">${escapeHtml(d.discardReason)}</span>
            </div>
            <p class="text-[10px] font-semibold text-slate-600"><i class="fa-regular fa-calendar-check mr-1 text-slate-400"></i>${escapeHtml(d.activationLongFr)}</p>
            <p class="text-[10px] text-slate-600 bg-slate-50 border border-slate-100 rounded p-1.5 font-mono whitespace-pre-line max-h-24 overflow-y-auto">${escapeHtml(d.body)}</p>
            <div class="flex flex-wrap items-center justify-end gap-1.5 pt-0.5">
              ${canPreview
                ? `<button type="button" data-notam-action="preview-map" data-notam-uid="${safeUid}"
                    class="px-2.5 py-1 rounded-lg border border-sky-300 bg-sky-50 hover:bg-sky-600 text-sky-900 hover:text-white text-[10px] font-bold flex items-center gap-1 transition">
                    <i class="fa-solid fa-location-crosshairs"></i>
                    <span>Localiser (aperçu carte)</span>
                  </button>`
                : '<span class="text-[10px] text-slate-400 italic">Avis FIR général sans cercle local</span>'}
              ${canMakeRed
                ? `<button type="button" data-notam-action="convert-red" data-notam-uid="${safeUid}"
                    class="px-2.5 py-1 rounded-lg border border-red-200 bg-red-50 hover:bg-red-600 text-red-700 hover:text-white text-[10px] font-bold flex items-center gap-1 transition">
                    <i class="fa-solid fa-ban"></i>
                    <span>Zone rouge (0 ha)</span>
                  </button>`
                : ''}
            </div>
          </div>
        `;
      }).join('');
    } else {
      discardedWrap.classList.add('hidden');
    }
  }

  if (filtered.length === 0) {
    listEl.innerHTML = `
      <div class="rounded-xl bg-emerald-50 border border-emerald-200 p-4 text-center space-y-1 text-emerald-950">
        <p class="font-extrabold"><i class="fa-solid fa-shield-check text-emerald-600 mr-1"></i>Sur les ${report.total} NOTAM analysés, aucun ne signale ${isStrict ? 'd’activité Drone / Aéromodélisme' : 'de restriction ou danger 0–150 m'} sur votre secteur.</p>
        <p class="text-[11px] text-emerald-800">Vous pouvez déplier les NOTAM écartés ci-dessous pour les inspecter ou les prévisualiser sur la carte.</p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = filtered.map((n) => {
    const safeUid = escapeHtml(n.uid);
    const plotKm = Number(n.geo?.plotRadiusKm ?? n.geo?.radiusKm) || 0;
    const distInfo = n.isFirWide
      ? 'Zone à lire dans le message'
      : (n.distanceKm !== null
        ? `À ${n.distanceKm.toLocaleString('fr-FR')} km de votre point${n.geo?.isPinpointPsn ? ' (site ponctuel localisé)' : ` (rayon ${plotKm} km)`}`
        : 'Position locale');
    const canPreview = Boolean(n.geo && !n.isFirWide);
    const canMakeRed = isAdmin() && !isNationalMasterView && canPreview && plotKm <= 60;

    return `
      <div class="rounded-xl border border-slate-200 bg-white p-3 shadow-2xs space-y-2">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="px-2 py-0.5 rounded text-[10px] font-extrabold text-white" style="background:${escapeHtml(n.severityColor)}">
              ${escapeHtml(n.categoryBadge)}
            </span>
            <strong class="font-mono text-slate-900">NOTAM ${escapeHtml(n.id)}</strong>
            ${n.isUpcoming ? '<span class="px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 text-[10px] font-bold">À venir</span>' : ''}
          </div>
          <span class="px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-[11px] font-extrabold text-slate-900">
            ${escapeHtml(n.verticalSummaryFr)}
          </span>
        </div>

        <div class="rounded-lg bg-amber-50/80 border border-amber-200 px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <span class="font-bold text-amber-950">
            <i class="fa-regular fa-calendar-check text-amber-600 mr-1"></i>${escapeHtml(n.activationLongFr)}
          </span>
          <span class="text-slate-600 font-medium"><i class="fa-solid fa-bullseye mr-1 text-slate-400"></i>${escapeHtml(distInfo)}</span>
        </div>

        <p class="text-[11px] text-slate-800 bg-slate-50 border border-slate-100 rounded-lg p-2 font-mono whitespace-pre-line">${escapeHtml(n.body)}</p>

        ${(canPreview || canMakeRed) ? `
          <div class="flex flex-wrap items-center justify-end gap-1.5">
            ${canPreview ? `
              <button type="button" data-notam-action="preview-map" data-notam-uid="${safeUid}"
                class="px-2.5 py-1 rounded-lg border border-sky-300 bg-sky-50 hover:bg-sky-600 text-sky-900 hover:text-white text-[11px] font-bold transition">
                <i class="fa-solid fa-location-crosshairs mr-1"></i>Localiser
              </button>
            ` : ''}
            ${canMakeRed ? `
              <button type="button" data-notam-action="convert-red" data-notam-uid="${safeUid}"
                class="px-2.5 py-1 rounded-lg border border-red-200 bg-red-50 hover:bg-red-600 text-red-700 hover:text-white text-[11px] font-bold transition">
                <i class="fa-solid fa-ban mr-1"></i>Transformer en Zone rouge (0 ha)
              </button>
            ` : ''}
          </div>
        ` : ''}
      </div>
    `;
  }).join('');
}

function ensureNotamModalInjected() {
  if (document.getElementById('modal-notam-drone')) return;
  const root = document.getElementById('dynamic-modals-root') || document.body;

  const wrap = document.createElement('div');
  wrap.id = 'modal-notam-drone';
  wrap.setAttribute('role', 'dialog');
  wrap.setAttribute('aria-modal', 'true');
  wrap.className = 'hidden fixed inset-0 z-[2470] bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 overflow-y-auto select-text';
  wrap.innerHTML = `
    <div class="w-full max-w-3xl bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden my-auto flex flex-col max-h-[92vh]">
      <div class="bg-slate-900 text-white px-5 py-3.5 flex items-center justify-between gap-2 shrink-0">
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="w-8 h-8 rounded-xl bg-cyan-600 flex items-center justify-center shrink-0">
            <i class="fa-solid fa-tower-broadcast text-white text-sm"></i>
          </span>
          <div class="truncate">
            <h3 class="text-sm font-extrabold truncate">Recherche &amp; Contrôle NOTAM Drone</h3>
            <p id="notam-modal-subtitle" class="text-[11px] text-slate-400 truncate">Réservé Équipe (Admin / Master)</p>
          </div>
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          <button type="button" data-help-topic="notam_drone" title="Fonctionnement Recherche NOTAM & SOFIA" class="info-help-btn">i</button>
          <button type="button" data-close-modal="modal-notam-drone" class="w-8 h-8 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 flex items-center justify-center">
            <i class="fa-solid fa-xmark"></i>
          </button>
        </div>
      </div>

      <div class="p-5 overflow-y-auto space-y-3.5 text-xs flex-1">
        <!-- Bandeau Point GPS persistant « Recherche NOTAM » (cercle Cyan #06b6d4) -->
        <div id="notam-saved-point-bar" class="hidden rounded-xl bg-cyan-50/90 border border-cyan-300 p-2.5 flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2 flex-1 min-w-[200px]">
            <span class="w-2.5 h-2.5 rounded-full bg-cyan-500 shrink-0"></span>
            <input id="notam-point-label-input" type="text" maxlength="80" placeholder="Nom du point Recherche NOTAM…"
              class="flex-1 px-2.5 py-1 rounded-lg border border-cyan-300 bg-white font-bold text-slate-900 text-xs outline-none focus:border-cyan-600" />
          </div>
          <div class="flex flex-wrap items-center gap-1.5">
            <span id="notam-point-date-badge" class="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-extrabold">À jour</span>
            <button type="button" id="btn-notam-point-refresh-date" title="Mettre à jour la date de contrôle à aujourd'hui"
              class="px-2 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[10px] font-extrabold transition">
              <i class="fa-solid fa-rotate mr-1"></i>Date du jour
            </button>
            <button type="button" id="btn-notam-point-delete" title="Supprimer ce point Recherche NOTAM"
              class="px-2 py-1 rounded-lg bg-white hover:bg-red-600 text-red-600 hover:text-white border border-red-200 text-[10px] font-bold transition">
              <i class="fa-solid fa-trash-can"></i>
            </button>
          </div>
        </div>

        <div id="notam-unsaved-point-bar" class="hidden rounded-xl bg-slate-100 border border-slate-200 p-2.5 flex flex-wrap items-center justify-between gap-2">
          <span class="text-[11px] text-slate-700 font-medium">
            <i class="fa-solid fa-circle-dot text-cyan-600 mr-1"></i>Ce point d'îlot n'est pas encore enregistré dans la couche <strong>Recherche NOTAM</strong>.
          </span>
          <button type="button" id="btn-notam-save-as-point"
            class="px-2.5 py-1 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-[11px] font-extrabold transition">
            + Enregistrer ce point GPS (Cyan)
          </button>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
          <div class="sm:col-span-4">
            <label for="notam-radius-select" class="block font-bold text-slate-700 mb-1">Cercle de recherche</label>
            <select id="notam-radius-select" class="w-full px-2.5 py-2 rounded-xl border border-slate-300 bg-white font-semibold outline-none">
              <option value="5">Rayon 5 km (local)</option>
              <option value="10" selected>Rayon 10 km (chantier)</option>
              <option value="20">Rayon 20 km (secteur élargi)</option>
            </select>
          </div>
          <div class="sm:col-span-4">
            <label for="notam-fl-select" class="block font-bold text-slate-700 mb-1">Plancher max retenu</label>
            <select id="notam-fl-select" class="w-full px-2.5 py-2 rounded-xl border border-slate-300 bg-white font-semibold outline-none">
              <option value="5" selected>Sol → 150 m (500 ft · Drone)</option>
              <option value="10">Sol → 300 m (1000 ft · Relief)</option>
            </select>
          </div>
          <div class="sm:col-span-4">
            <button type="button" id="btn-notam-fetch-live"
              class="w-full py-2 px-3 rounded-xl bg-slate-900 hover:bg-sky-700 text-white font-extrabold flex items-center justify-center gap-1.5 shadow-sm transition">
              <i class="fa-solid fa-satellite-dish text-sky-400"></i>
              <span>Charger en direct</span>
            </button>
          </div>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-1 bg-slate-100 p-1 rounded-xl border border-slate-200">
          <button type="button" id="btn-notam-mode-strict"
            class="py-2 px-3 rounded-lg text-slate-600 font-bold flex items-center justify-center gap-1.5 transition">
            <i class="fa-solid fa-helicopter"></i>
            <span>Option Drone &amp; Aéromodèles seuls</span>
          </button>
          <button type="button" id="btn-notam-mode-safety"
            class="py-2 px-3 rounded-lg bg-amber-500 text-slate-950 font-extrabold shadow-2xs flex items-center justify-center gap-1.5 transition">
            <i class="fa-solid fa-triangle-exclamation"></i>
            <span>Option Tous dangers 0–150 m (ZRT, tirs, grues…)</span>
          </button>
        </div>

        <div id="notam-api-status-bar" class="hidden"></div>

        <details id="notam-sofia-details" open class="rounded-xl border border-sky-200 bg-sky-50/50 overflow-hidden">
          <summary class="px-3.5 py-2.5 cursor-pointer flex items-center justify-between font-extrabold text-sky-950 hover:bg-sky-100/60">
            <span class="flex items-center gap-2">
              <i class="fa-solid fa-compass text-sky-600"></i>
              <span>Assistant officiel SOFIA-Briefing (DGAC) — Paramètres Cylindre &amp; Analyseur PDF multi-pages</span>
            </span>
            <i class="fa-solid fa-chevron-down accordion-chevron text-[11px] text-sky-600 transition-transform"></i>
          </summary>
          <div class="p-3.5 pt-2.5 border-t border-sky-200/80 space-y-3">
            <div id="notam-sofia-coords-bar" class="rounded-xl bg-white border border-sky-200 p-3"></div>

            <div class="rounded-xl bg-white border border-sky-200 p-3 space-y-2">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <span class="font-extrabold text-slate-900 text-[11px]">
                  2. Importer le PDF SOFIA complet ou coller le texte des résultats :
                </span>
                <label class="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white font-bold text-[11px] cursor-pointer flex items-center gap-1.5">
                  <i class="fa-solid fa-file-pdf text-red-400"></i>
                  <span>Importer le PDF SOFIA (.pdf)</span>
                  <input id="notam-sofia-pdf-input" type="file" accept=".pdf,application/pdf" class="hidden" />
                </label>
              </div>

              <textarea id="notam-sofia-paste-input" rows="3"
                placeholder="Ou faites Ctrl+A puis Ctrl+C sur la page de résultats SOFIA-Briefing et collez ici (Ctrl+V)…"
                class="w-full px-3 py-2 rounded-lg border border-slate-300 bg-slate-50 focus:bg-white font-mono text-[11px] outline-none focus:border-sky-600 resize-y"></textarea>

              <div class="flex items-center justify-between gap-2">
                <span class="text-[10px] text-slate-500">Lit toutes les pages du PDF sans coupure en bas de page (max. 15 Mo).</span>
                <button type="button" id="btn-notam-parse-sofia"
                  class="px-3.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-extrabold text-[11px] flex items-center gap-1.5 shrink-0">
                  <i class="fa-solid fa-filter"></i>
                  <span>Analyser le texte collé</span>
                </button>
              </div>
            </div>
          </div>
        </details>

        <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
          <span id="notam-results-count" class="px-2.5 py-1 rounded-full bg-slate-200 text-slate-800 font-extrabold text-[11px]">Aucun bulletin chargé</span>
          <div class="flex items-center gap-1.5">
            <button type="button" id="btn-notam-plot-map"
              class="px-2.5 py-1 rounded-lg border border-slate-300 bg-white hover:bg-purple-50 text-slate-800 font-bold text-[11px] flex items-center gap-1">
              <i class="fa-regular fa-circle-dot text-purple-600"></i>
              <span>Voir les cercles NOTAM sur la carte</span>
            </button>
            <button type="button" id="btn-notam-clear-map"
              class="px-2.5 py-1 rounded-lg border border-slate-200 bg-slate-50 hover:bg-red-50 text-slate-600 hover:text-red-700 font-semibold text-[11px]">
              Effacer cercles NOTAM
            </button>
          </div>
        </div>

        <div id="notam-results-list" class="space-y-2 max-h-64 overflow-y-auto pr-1"></div>

        <details id="notam-discarded-details" class="hidden rounded-xl border border-slate-200 bg-slate-50 overflow-hidden">
          <summary id="notam-discarded-summary" class="px-3 py-2 cursor-pointer font-bold text-[11px] text-slate-600 hover:bg-slate-100">
            Voir les NOTAM écartés
          </summary>
          <div id="notam-discarded-list" class="p-2.5 border-t border-slate-200 space-y-1.5 max-h-56 overflow-y-auto"></div>
        </details>
      </div>

      <div class="px-5 py-3 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2 shrink-0 text-xs">
        <button type="button" id="btn-notam-mark-ilot-aero"
          class="hidden px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold items-center gap-1.5 shadow-2xs">
          <i class="fa-solid fa-plane-up"></i>
          <span>Cocher « Carte aéro UAS » sur la Fiche Îlot</span>
        </button>
        <button type="button" data-close-modal="modal-notam-drone"
          class="ml-auto px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold">
          Fermer
        </button>
      </div>
    </div>
  `;
  root.appendChild(wrap);

  // Édition en direct du point persistant « Recherche NOTAM »
  document.getElementById('notam-point-label-input')?.addEventListener('input', (ev) => {
    notamModalState.label = ev.target.value;
    scheduleActiveSearchPointSync();
  });

  document.getElementById('btn-notam-point-refresh-date')?.addEventListener('click', async () => {
    if (!notamModalState.activeSearchPointId) return;
    await updatePersistentNotamSearchPoint(notamModalState.activeSearchPointId, {
      checked_at: new Date().toISOString()
    }, false);
    syncModalSearchPointBannerUI();
  });

  document.getElementById('btn-notam-point-delete')?.addEventListener('click', () => {
    if (notamModalState.activeSearchPointId) {
      deletePersistentNotamSearchPoint(notamModalState.activeSearchPointId);
    }
  });

  document.getElementById('btn-notam-save-as-point')?.addEventListener('click', async () => {
    const created = await createPersistentNotamSearchPoint({
      lat: notamModalState.lat,
      lng: notamModalState.lng,
      label: notamModalState.label || notamModalState.commune || 'Contrôle NOTAM',
      commune: notamModalState.commune || '',
      radiusKm: notamModalState.searchRadiusKm,
      maxLowerFl: notamModalState.maxLowerFl,
      filterMode: notamModalState.filterMode
    });
    if (created) {
      notamModalState.activeSearchPointId = created.id;
      syncModalSearchPointBannerUI();
      showToast('Point GPS enregistré dans la couche « Recherche NOTAM ».', 'success', 2800);
    }
  });

  document.getElementById('notam-radius-select')?.addEventListener('change', (ev) => {
    notamModalState.searchRadiusKm = parseInt(ev.target.value, 10) || 10;
    scheduleActiveSearchPointSync();
    renderNotamModalResults(true);
  });

  document.getElementById('notam-fl-select')?.addEventListener('change', (ev) => {
    notamModalState.maxLowerFl = parseInt(ev.target.value, 10) || 5;
    scheduleActiveSearchPointSync();
    renderNotamModalResults(true);
  });

  document.getElementById('btn-notam-mode-strict')?.addEventListener('click', () => {
    notamModalState.filterMode = 'strict_drone';
    scheduleActiveSearchPointSync();
    renderNotamModalResults(true);
  });

  document.getElementById('btn-notam-mode-safety')?.addEventListener('click', () => {
    notamModalState.filterMode = 'all_safety';
    scheduleActiveSearchPointSync();
    renderNotamModalResults(true);
  });

  document.getElementById('btn-notam-fetch-live')?.addEventListener('click', () => fetchNotamsFromEdgeFunction(false));

  document.getElementById('btn-notam-parse-sofia')?.addEventListener('click', async () => {
    const rawTxt = document.getElementById('notam-sofia-paste-input')?.value || '';
    const parsed = parsePastedSofiaBulletin(rawTxt);
    if (parsed.length === 0) {
      showToast('Aucun NOTAM reconnu dans le texte collé.', 'warning');
      return;
    }
    notamModalState.rawItems = parsed;
    notamModalState.sourceKind = 'sofia_paste';

    if (notamModalState.activeSearchPointId) {
      await updatePersistentNotamSearchPoint(notamModalState.activeSearchPointId, {
        checked_at: new Date().toISOString()
      }, true);
    }

    const statusBox = document.getElementById('notam-api-status-bar');
    if (statusBox) {
      statusBox.className = 'rounded-xl bg-sky-50 border border-sky-200 p-2.5 text-[11px] text-sky-950 font-semibold';
      statusBox.innerHTML = `<i class="fa-solid fa-circle-check text-sky-600 mr-1"></i>Bulletin SOFIA analysé : <strong>${parsed.length} NOTAM</strong> détecté(s).`;
      statusBox.classList.remove('hidden');
    }
    renderNotamModalResults(true);
  });

  const pdfInput = document.getElementById('notam-sofia-pdf-input');
  pdfInput?.addEventListener('change', async () => {
    const file = pdfInput.files?.[0];
    if (!file) return;

    const statusBox = document.getElementById('notam-api-status-bar');
    if (statusBox) {
      statusBox.className = 'rounded-xl bg-slate-100 border border-slate-200 p-2.5 text-[11px] text-slate-700 flex items-center gap-2';
      statusBox.innerHTML = `<i class="fa-solid fa-circle-notch fa-spin text-sky-600"></i><span>Lecture multi-pages sécurisée du PDF « ${escapeHtml(file.name)} »…</span>`;
      statusBox.classList.remove('hidden');
    }

    try {
      const extractedText = await extractTextFromSofiaPdfFile(file);
      const pasteEl = document.getElementById('notam-sofia-paste-input');
      if (pasteEl) pasteEl.value = extractedText;

      const parsed = parsePastedSofiaBulletin(extractedText);
      if (parsed.length === 0) {
        throw new Error('Aucun bloc NOTAM standard détecté dans ce PDF.');
      }

      notamModalState.rawItems = parsed;
      notamModalState.sourceKind = 'sofia_pdf';

      if (notamModalState.activeSearchPointId) {
        await updatePersistentNotamSearchPoint(notamModalState.activeSearchPointId, {
          checked_at: new Date().toISOString()
        }, true);
      }

      if (statusBox) {
        statusBox.className = 'rounded-xl bg-emerald-50 border border-emerald-200 p-2.5 text-[11px] text-emerald-950 font-semibold';
        statusBox.innerHTML = `<i class="fa-solid fa-file-circle-check text-emerald-600 mr-1"></i>PDF SOFIA « ${escapeHtml(file.name)} » analysé intégralement : <strong>${parsed.length} NOTAM</strong> extraits et triés.`;
      }
      renderNotamModalResults(true);
    } catch (err) {
      if (statusBox) {
        statusBox.className = 'rounded-xl bg-red-50 border border-red-200 p-2.5 text-[11px] text-red-700 font-semibold';
        statusBox.textContent = `Impossible d'extraire les NOTAM du PDF : ${err.message}`;
      }
    } finally {
      pdfInput.value = '';
    }
  });

  document.getElementById('btn-notam-plot-map')?.addEventListener('click', () => {
    const report = analyzeNotamItemsWithReport(notamModalState.rawItems);
    const nPlotted = renderFilteredNotamsOnMap(report.kept, true);
    closeModal('modal-notam-drone');
    showToast(`${nPlotted} cercle(s) de résultats NOTAM affichés (le plus petit est cliquable en premier).`, 'info', 3400);
  });

  document.getElementById('btn-notam-clear-map')?.addEventListener('click', () => {
    window.clearNotamMapCircles();
    showToast('Cercles de résultats NOTAM effacés (vos points Recherche NOTAM sont conservés).', 'info', 2600);
  });

  document.getElementById('btn-notam-mark-ilot-aero')?.addEventListener('click', () => {
    const chk = document.getElementById('ilot-chk-aero');
    if (chk) chk.checked = true;
    closeModal('modal-notam-drone');
    showToast('Case « Carte aéro UAS » cochée (pensez à enregistrer la Fiche Îlot).', 'success', 3200);
  });
}

window.openNotamDroneModalAtGps = function openNotamDroneModalAtGps(lat, lng, options = {}) {
  if (!isAnyAdmin()) {
    showToast('Outil NOTAM réservé aux comptes Admin et Master.', 'warning');
    return;
  }
  ensureNotamModalInjected();
  ensureNotamMapPaneAndLayer();

  notamModalState.lat = Math.round(Number(lat) * 100000) / 100000;
  notamModalState.lng = Math.round(Number(lng) * 100000) / 100000;
  notamModalState.label = options.label || '';
  notamModalState.commune = options.commune || '';
  notamModalState.activeSearchPointId = options.searchPointId || null;
  notamModalState.sourceParcelId = options.parcelId || null;

  if (options.radiusKm && [5, 10, 20].includes(Number(options.radiusKm))) {
    notamModalState.searchRadiusKm = Number(options.radiusKm);
  } else if (options.minRadiusKm) {
    notamModalState.searchRadiusKm = options.minRadiusKm > 10 ? 20 : 10;
  }

  if (options.maxLowerFl && [5, 10].includes(Number(options.maxLowerFl))) {
    notamModalState.maxLowerFl = Number(options.maxLowerFl);
  }

  if (options.filterMode && ['strict_drone', 'all_safety'].includes(options.filterMode)) {
    notamModalState.filterMode = options.filterMode;
  }

  const rSel = document.getElementById('notam-radius-select');
  if (rSel) rSel.value = String(notamModalState.searchRadiusKm);
  const flSel = document.getElementById('notam-fl-select');
  if (flSel) flSel.value = String(notamModalState.maxLowerFl);

  const sub = document.getElementById('notam-modal-subtitle');
  if (sub) {
    sub.textContent = `${notamModalState.label ? `${notamModalState.label} · ` : ''}GPS ${notamModalState.lat.toFixed(5)}, ${notamModalState.lng.toFixed(5)}`;
  }

  const btnMarkAero = document.getElementById('btn-notam-mark-ilot-aero');
  if (btnMarkAero) {
    const showAeroBtn = Boolean(options.fromIlotModal && isAdmin());
    btnMarkAero.classList.toggle('hidden', !showAeroBtn);
    btnMarkAero.classList.toggle('flex', showAeroBtn);
  }

  renderNotamModalResults(false);
  openModal('modal-notam-drone');

  if (options.autoFetch !== false) {
    fetchNotamsFromEdgeFunction(false);
  }
};

// =========================================================================
// 8. DÉLÉGATION D'ACTIONS SANS ONCLICK (A1), CLIC GPS & INITIALISATION 06
// =========================================================================
function setNotamGpsPickMode(enabled) {
  notamGpsPickActive = Boolean(enabled && isAdmin() && !isNationalMasterView);
  window.casdarNotamPickActive = notamGpsPickActive;

  const btnTool = document.getElementById('btn-tool-notam-gps');
  const btnSidebarNew = document.getElementById('btn-new-notam-search-point');
  const badge = document.getElementById('admin-active-tool-badge');

  if (notamGpsPickActive) {
    if (currentTool && typeof setAdminTool === 'function') setAdminTool(null);
    if (measureMode !== null && typeof setMeasureMode === 'function') setMeasureMode(null);

    btnTool?.classList.add('ring-2', 'ring-cyan-600', 'bg-cyan-100');
    btnSidebarNew?.classList.add('ring-2', 'ring-cyan-900');

    if (badge) {
      badge.textContent = 'Point NOTAM';
      badge.className = 'text-[10px] font-bold px-2 py-0.5 rounded-full bg-cyan-100 text-cyan-900';
    }
    if (map) {
      map.getContainer().style.cursor = 'crosshair';
    }
    if (typeof syncInteractivePanesPointerEvents === 'function') {
      syncInteractivePanesPointerEvents();
    }
    closeMobileSidebar();
    showToast('Cliquez sur la carte pour créer un point GPS « Recherche NOTAM » (cercle Cyan).', 'info', 3400);
  } else {
    btnTool?.classList.remove('ring-2', 'ring-cyan-600', 'bg-cyan-100');
    btnSidebarNew?.classList.remove('ring-2', 'ring-cyan-900');

    if (!currentTool && badge) {
      badge.textContent = 'Navigation';
      badge.className = 'text-[10px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 text-slate-600';
    }
    if (map && !currentTool && !measureMode) {
      map.getContainer().style.cursor = '';
    }
    if (typeof syncInteractivePanesPointerEvents === 'function') {
      syncInteractivePanesPointerEvents();
    }
  }
}

window.setNotamGpsPickMode = setNotamGpsPickMode;

window.handleNotamGpsMapClick = async function handleNotamGpsMapClick(ev) {
  if (!notamGpsPickActive || !ev?.latlng) return;
  setNotamGpsPickMode(false);

  const lat = Math.round(Number(ev.latlng.lat) * 100000) / 100000;
  const lng = Math.round(Number(ev.latlng.lng) * 100000) / 100000;

  let communeNom = '';
  let pointLabel = activeProject?.nom || 'Point NOTAM';

  if (typeof resolveCommuneGeoAtLatLng === 'function') {
    setMapStatusPill('Création du point GPS Recherche NOTAM…', true);
    const comGeo = await resolveCommuneGeoAtLatLng(lat, lng);
    setMapStatusPill('');
    if (comGeo?.nom) {
      communeNom = comGeo.nom;
      const cp = typeof extractPrimaryPostalCode === 'function' ? extractPrimaryPostalCode(comGeo, comGeo.code) : '';
      pointLabel = typeof formatCommuneWithCp === 'function'
        ? formatCommuneWithCp(comGeo.nom, cp, comGeo.code)
        : comGeo.nom;
    }
  }

  const created = await createPersistentNotamSearchPoint({
    lat,
    lng,
    label: pointLabel,
    commune: communeNom,
    radiusKm: notamModalState.searchRadiusKm || 10,
    maxLowerFl: notamModalState.maxLowerFl || 5,
    filterMode: notamModalState.filterMode || 'all_safety'
  });

  window.openNotamDroneModalAtGps(lat, lng, {
    searchPointId: created?.id || null,
    label: created?.label || pointLabel,
    commune: communeNom,
    radiusKm: created?.radius_km || notamModalState.searchRadiusKm || 10,
    maxLowerFl: created?.max_lower_fl || notamModalState.maxLowerFl || 5,
    filterMode: created?.filter_mode || notamModalState.filterMode || 'all_safety',
    autoFetch: true
  });
};

function initDelegatedNotamActions() {
  if (document._casdarNotamDelegationBound) return;
  document._casdarNotamDelegationBound = true;

  // Phase de capture : fonctionne à la fois dans les modales, la barre latérale et les popups Leaflet
  document.addEventListener('click', (ev) => {
    // 1. Actions sur les points persistants « Recherche NOTAM »
    const spBtn = ev.target?.closest?.('[data-notam-search-action]');
    if (spBtn) {
      ev.preventDefault();
      ev.stopPropagation();
      const act = spBtn.getAttribute('data-notam-search-action');
      const spId = spBtn.getAttribute('data-search-id') || '';
      if (!isValidSearchUuid(spId)) return;

      const sp = notamSearchesCache.find((x) => x.id === spId);
      if (act === 'focus') {
        focusSavedNotamSearchPoint(spId);
      } else if (act === 'open-check' && sp) {
        map?.closePopup();
        closeMobileSidebar();
        window.openNotamDroneModalAtGps(sp.lat, sp.lng, {
          searchPointId: sp.id,
          label: sp.label || sp.commune || 'Point NOTAM',
          commune: sp.commune || '',
          radiusKm: Number(sp.radius_km) || 10,
          maxLowerFl: Number(sp.max_lower_fl) || 5,
          filterMode: sp.filter_mode || 'all_safety',
          autoFetch: true
        });
      } else if (act === 'refresh-date') {
        updatePersistentNotamSearchPoint(spId, { checked_at: new Date().toISOString() }, false);
      } else if (act === 'delete') {
        deletePersistentNotamSearchPoint(spId);
      }
      return;
    }

    // 2. Actions sur les résultats NOTAM (retenus & écartés : aperçu carte, zone rouge, retour liste)
    const nBtn = ev.target?.closest?.('[data-notam-action]');
    if (!nBtn) return;

    ev.preventDefault();
    ev.stopPropagation();
    const nAct = nBtn.getAttribute('data-notam-action');
    const uid = nBtn.getAttribute('data-notam-uid') || '';

    if (nAct === 'preview-map' && uid) {
      previewSingleNotamOnMap(uid);
    } else if (nAct === 'convert-red' && uid) {
      createRedDroneZoneFromNotamUid(uid);
    } else if (nAct === 'reopen-modal') {
      map?.closePopup();
      openModal('modal-notam-drone');
    }
  }, true);
}

function initModule06NotamDrone() {
  if (notamModuleInitialized) return;
  notamModuleInitialized = true;

  if (typeof INFO_HELP_TOPICS === 'object') {
    INFO_HELP_TOPICS.notam_drone = {
      title: 'Workflow Recherche NOTAM (Cyan) · Résultats NOTAM · Zones rouges',
      html: `
        <div class="space-y-2.5">
          <p>Les couches Drone sont regroupées dans <strong>Fonds de carte &amp; Couches → Drone</strong> en 4 niveaux complémentaires :</p>
          <ul class="list-disc pl-4 space-y-1">
            <li><strong>1. Carte UAS (IGN / DGAC) :</strong> restrictions permanentes de vol drone en catégorie Ouverte.</li>
            <li><strong>2. Recherche NOTAM (cercles Cyan <code>#06b6d4</code>) :</strong> points GPS persistants enregistrés sur le projet (5 / 10 / 20 km). Le point central affiche son nom et sa date sur 2 lignes, ne grossit pas au dézoom et passe automatiquement du <strong>vert au rouge après 7 jours</strong> (délai réglable dans le menu de gauche).</li>
            <li><strong>3. NOTAM (cercles de résultats) :</strong> affiche les NOTAM issus d'Autorouter ou d'un PDF SOFIA-Briefing (toutes pages lues). En cas de superposition, <strong>le plus petit cercle est toujours cliquable en premier</strong>, et le bouton <em>Effacer</em> vide uniquement ces résultats sans toucher à vos points Recherche NOTAM.</li>
            <li><strong>4. Zones statut rouge (drone) :</strong> tout NOTAM retenu ou écarté peut être prévisualisé (<em>Localiser</em>) puis validé en Zone rouge (0 ha), avec <strong>suppression automatique</strong> dès que la date/heure de fin du NOTAM est dépassée.</li>
          </ul>
          <div class="rounded-xl bg-amber-50 border border-amber-300 p-3 text-amber-950 text-[11px]">
            <strong>Rappel DGAC :</strong> dans SOFIA-Briefing, ouvrez le formulaire via <em>Préparation → NOTAM / Autres options → Zone (PIB Area) → Cylindre</em>, et vérifiez toujours les cartes <strong>SUP AIP</strong> / créneaux <strong>RTBA</strong> avant décollage.
          </div>
        </div>
      `
    };
  }

  ensureNotamMapPaneAndLayer();
  initDelegatedNotamActions();

  // Liaison des boutons existants dans index.html
  document.getElementById('btn-tool-notam-gps')?.addEventListener('click', () => {
    setNotamGpsPickMode(!notamGpsPickActive);
  });

  document.getElementById('btn-new-notam-search-point')?.addEventListener('click', (ev) => {
    ev.preventDefault();
    setNotamGpsPickMode(!notamGpsPickActive);
  });

  // Réglage du délai d'obsolescence (7 jours par défaut) dans l'encart gauche
  const staleInput = document.getElementById('notam-stale-days-input');
  if (staleInput) {
    staleInput.value = String(getEffectiveNotamStaleDays());
    staleInput.addEventListener('change', async () => {
      const clamped = Math.max(1, Math.min(90, parseInt(staleInput.value, 10) || 7));
      staleInput.value = String(clamped);
      try {
        localStorage.setItem(STORAGE_KEYS.NOTAM_STALE_DAYS, String(clamped));
      } catch (_) { /* ignore */ }
      renderNotamSearchesMapAndSidebar();

      const slug = getActiveProjectSlug();
      if (supabaseClient && isAdmin() && slug && notamSearchesCache.length > 0) {
        try {
          await supabaseClient
            .from('notam_recherches')
            .update({ stale_days: clamped, updated_at: new Date().toISOString() })
            .eq('projet_slug', slug);
        } catch (_) { /* ignore */ }
      }
    });
  }

  // Bouton « Vérifier NOTAM Drone » dans la Fiche Îlot
  document.getElementById('btn-ilot-check-notam')?.addEventListener('click', () => {
    if (!currentModalDraftParcel?.geometry) return;
    const center = getGeometryCenterLatLng(currentModalDraftParcel.geometry);
    if (!center) return;

    let minRadiusKm = 10;
    try {
      const bb = turf.bbox(turf.feature(currentModalDraftParcel.geometry));
      const diagKm = turf.distance(turf.point([bb[0], bb[1]]), turf.point([bb[2], bb[3]]), { units: 'kilometers' });
      if (diagKm / 2 > 8) minRadiusKm = 20;
    } catch (_) { /* ignore */ }

    const com = (document.getElementById('ilot-commune')?.value || currentModalDraftParcel.commune || 'Îlot').trim();
    window.openNotamDroneModalAtGps(center.lat, center.lng, {
      searchPointId: null,
      label: com,
      commune: com,
      parcelId: currentModalDraftParcel.id || null,
      minRadiusKm,
      fromIlotModal: true,
      autoFetch: true
    });
  });

  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && notamGpsPickActive) {
      setNotamGpsPickMode(false);
    }
  });
}
