// =========================================================================
// CASDAR PROJECT — MODULE 06 : NOTAM DRONE PAR POINT GPS (ADMIN / MASTER)
// - Mode 1 : Direct Edge Function Supabase (Autorouter / EUROCONTROL EAD)
// - Mode 2 : Assistant SOFIA-Briefing (CGU + notamsearcharea.html + PDF/Texte)
// =========================================================================

const NOTAM_NM_TO_KM = 1.852;
const SOFIA_HOME_CGU_URL = 'https://sofia-briefing.aviation-civile.gouv.fr/sofia/pages/homepage.html';
const SOFIA_DIRECT_CYLINDER_URL = 'https://sofia-briefing.aviation-civile.gouv.fr/sofia/pages/notamsearcharea.html';
const PDFJS_CDN_SCRIPT = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
const PDFJS_CDN_WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

const NOTAM_HAZARD_SUBJECTS = new Set([
  'WU', // Drones / Aéromodélisme (Unmanned Aircraft)
  'RT', 'RP', 'RD', 'RA', // Zones réglementées / interdites / dangereuses temporaires (ZRT/ZIT)
  'WE', 'WM', 'WH', // Exercices, tirs, minage
  'WP', 'WA', 'WB', 'WZ', // Parachutage, meeting aérien, voltige, pyrotechnie
  'OB', 'OL' // Obstacles (grues, éoliennes, mâts) & balisage
]);

const NOTAM_EXPLICIT_DRONE_RX = /\b(UAS|DRONES?|RPAS|AERONEFS?\s+SANS\s+EQUIPAGE|SANS\s+PILOTE|UNMANNED|TELEPILOT\w*|AERO\s*MODEL\w*)\b/i;
const NOTAM_LOW_ALT_HAZARD_RX = /\b(ZRT|ZIT|SUP\s*AIP|TIR\b|TIRS\b|SHOOTING|FIRING|PARACHUT\w*|HELI\w*|FEU\w*\s+DE\s+FORET|FIREFIGHT\w*|BALLON|CAPTIF|CRANE|GRUE|EOLIEN\w*|CABLE|TREUIL|VOLTIGE|AIR\s*DISPLAY|LASER)\b/i;

let notamLayerGroup = null;
let notamGpsPickActive = false;
let pdfJsLoadPromise = null;

let notamModalState = {
  lat: 44.9,
  lng: -0.9667,
  label: '',
  sourceParcelId: null,
  searchRadiusKm: 10,
  maxLowerFl: 5, // FL005 ≈ 150 m
  filterMode: 'all_safety', // 'strict_drone' | 'all_safety'
  rawItems: [],
  sourceKind: 'none',
  sourceLabel: ''
};

// =========================================================================
// 1. FORMATAGE LISIBLE EN FRANÇAIS (DATES, HORAIRES SR-SS & MÈTRES)
// =========================================================================
function cleanSofiaFooterNoise(rawStr) {
  return String(rawStr || '')
    .replace(/(?:Obstacles\s*:?\s*NIL|Autres\s+informations|FIN\s+DU\s+BULLETIN|END\s+OF\s+PIB)[\s\S]*$/i, '')
    .trim();
}

function cleanAltitudeField(rawAlt) {
  const s = cleanSofiaFooterNoise(rawAlt)
    .split(/\r?\n/)[0]
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return '';
  // Conserver uniquement l'expression d'altitude valide (SFC, GND, UNL, FLxxx, xxxFT AGL/AMSL, xxxM...)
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
  const s = cleanSofiaFooterNoise(rawVal).trim();
  if (!s) return '';
  if (/^PERM/i.test(s)) return 'Permanent';

  // Format SOFIA français : "23 11 2026 07:11" ou "23/11/2026 07:11"
  const sofiaM = s.match(/^(\d{2})[\s/.-](\d{2})[\s/.-](\d{4})(?:\s+(\d{2}:\d{2}))?/);
  if (sofiaM) {
    const yr = shortYear ? sofiaM[3].slice(-2) : sofiaM[3];
    return `${sofiaM[1]}/${sofiaM[2]}/${yr}${sofiaM[4] ? ` ${sofiaM[4]}` : ''}`;
  }

  // Format ISO : "2026-11-23T07:11:00Z"
  const isoM = s.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})/);
  if (isoM) {
    const yr = shortYear ? isoM[1].slice(-2) : isoM[1];
    return `${isoM[3]}/${isoM[2]}/${yr} ${isoM[4]}`;
  }

  // Format OACI 10 chiffres : "2611230711"
  const icaoM = s.match(/^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/);
  if (icaoM) {
    const fullYr = parseInt(icaoM[1], 10) >= 70 ? `19${icaoM[1]}` : `20${icaoM[1]}`;
    const yr = shortYear ? icaoM[1] : fullYr;
    return `${icaoM[3]}/${icaoM[2]}/${yr} ${icaoM[4]}:${icaoM[5]}`;
  }

  return s;
}

function translateNotamScheduleFr(rawD, shortMode = false) {
  const s = cleanSofiaFooterNoise(rawD).replace(/\s+/g, ' ').trim();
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
// 2. PARAMÈTRES SOFIA-BRIEFING (UTC + CYLINDRE) & LECTEUR PDF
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

function loadPdfJsOnDemand() {
  if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
  if (pdfJsLoadPromise) return pdfJsLoadPromise;

  pdfJsLoadPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = PDFJS_CDN_SCRIPT;
    script.onload = () => {
      if (window.pdfjsLib) {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_CDN_WORKER;
        resolve(window.pdfjsLib);
      } else {
        reject(new Error('Bibliothèque PDF.js indisponible.'));
      }
    };
    script.onerror = () => {
      pdfJsLoadPromise = null;
      reject(new Error('Impossible de charger le lecteur PDF.'));
    };
    document.head.appendChild(script);
  });

  return pdfJsLoadPromise;
}

async function extractTextFromSofiaPdfFile(file) {
  const pdfjsLib = await loadPdfJsOnDemand();
  const buf = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
  const pagesText = [];

  for (let p = 1; p <= pdf.numPages; p += 1) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    const pageStr = (content.items || [])
      .map((it) => `${it.str || ''}${it.hasEOL ? '\n' : ' '}`)
      .join('');
    pagesText.push(pageStr);
  }

  return pagesText.join('\n\n');
}

// =========================================================================
// 3. PARSEUR SOFIA & OACI (SÉPARATION LFBBQ), POSITION EXACTE PSN & PIED DE PAGE)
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

// Extrait une position précise "PSN 444858N 0005755W" dans le texte E) si présente
function extractBodyGeoPoint(bodyText) {
  const txt = String(bodyText || '');
  let lat = null;
  let lng = null;

  const mCompact = txt.match(/(\d{2})(\d{2})(\d{2})?\s*([NS])\s*[-,/ ]*\s*(\d{3})(\d{2})(\d{2})?\s*([EW])/i);
  if (mCompact) {
    lat = (parseInt(mCompact[1], 10) + parseInt(mCompact[2], 10) / 60 + (mCompact[3] ? parseInt(mCompact[3], 10) / 3600 : 0)) * (mCompact[4].toUpperCase() === 'S' ? -1 : 1);
    lng = (parseInt(mCompact[5], 10) + parseInt(mCompact[6], 10) / 60 + (mCompact[7] ? parseInt(mCompact[7], 10) / 3600 : 0)) * (mCompact[8].toUpperCase() === 'W' ? -1 : 1);
  } else {
    const mDeg = txt.match(/(\d{1,2})\s*[°º]\s*(\d{1,2})\s*['’]\s*(\d{1,2})?\s*["”]?\s*([NS])\s*[-,/ ]*\s*(\d{1,3})\s*[°º]\s*(\d{1,2})\s*['’]\s*(\d{1,2})?\s*["”]?\s*([EW])/i);
    if (mDeg) {
      lat = (parseInt(mDeg[1], 10) + parseInt(mDeg[2], 10) / 60 + (mDeg[3] ? parseInt(mDeg[3], 10) / 3600 : 0)) * (mDeg[4].toUpperCase() === 'S' ? -1 : 1);
      lng = (parseInt(mDeg[5], 10) + parseInt(mDeg[6], 10) / 60 + (mDeg[7] ? parseInt(mDeg[7], 10) / 3600 : 0)) * (mDeg[8].toUpperCase() === 'W' ? -1 : 1);
    }
  }

  if (lat === null || lng === null || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return null;
  }

  const rMatch = txt.match(/(?:RAYON|RADIUS|R\s*=|DANS\s+UN\s+RAYON\s+DE)\s*(\d+(?:[.,]\d+)?)\s*(NM|KM|M)\b/i);
  let explicitRadiusKm = null;
  if (rMatch) {
    const val = parseFloat(rMatch[1].replace(',', '.')) || 1;
    const unit = rMatch[2].toUpperCase();
    if (unit === 'NM') explicitRadiusKm = val * NOTAM_NM_TO_KM;
    else if (unit === 'KM') explicitRadiusKm = val;
    else if (unit === 'M') explicitRadiusKm = Math.max(0.15, val / 1000);
  }

  return {
    lat: Math.round(lat * 100000) / 100000,
    lng: Math.round(lng * 100000) / 100000,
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

function preprocessRawSofiaText(rawText) {
  return cleanSofiaFooterNoise(rawText)
    .replace(/\u00a0/g, ' ')
    .replace(/\r\n/g, '\n')
    // Désengluer les balises collées par le tableau HTML SOFIA (ex : "LFBBQ) LFBB..." ou "AGLF) SFC")
    .replace(/([A-Z0-9.])(Q\)\s*[A-Z]{4}\s*\/)/g, '$1\n$2')
    .replace(/([A-Z0-9.])([ABCDEFG]\)\s)/g, '$1\n$2')
    .trim();
}

function parsePastedSofiaBulletin(rawPasteText) {
  const cleaned = preprocessRawSofiaText(rawPasteText);
  if (!cleaned) return [];

  let chunks = cleaned
    .split(/(?=(?:LFFA\s*-\s*[A-Z]\d{4}\/\d{2}|\b[A-Z]\d{4}\/\d{2}\b\s*(?:NOTAM[NRC]|\n|\s+DU\s*:|\s+Q\))))/g)
    .map((s) => s.trim())
    .filter((s) => s.length > 20);

  if (chunks.length <= 1 && (cleaned.match(/Q\)\s*[A-Z]{4}\s*\//g) || []).length > 1) {
    chunks = cleaned
      .split(/(?=Q\)\s*[A-Z]{4}\s*\/)/g)
      .map((s) => s.trim())
      .filter((s) => s.length > 20);
  }

  const validBlocks = (chunks.length > 0 ? chunks : [cleaned]).filter((blk) =>
    /\b([A-Z]\d{4}\/\d{2})\b/.test(blk) || /Q\)\s*[A-Z]{4}\s*\//.test(blk) || /\bE\)\s+\S/.test(blk)
  );

  return validBlocks.map((rawBlk, idx) => {
    const blk = cleanSofiaFooterNoise(rawBlk);
    const idMatch = blk.match(/(?:LFFA\s*-\s*)?\b([A-Z]\d{4}\/\d{2})\b/);
    const qMatch = blk.match(
      /Q\)\s*([A-Z]{4})\s*\/\s*(Q[A-Z]{4})\s*\/\s*([^/]*?)\s*\/\s*([^/]*?)\s*\/\s*([^/]*?)\s*\/\s*(\d{3})\s*\/\s*(\d{3})\s*\/\s*([0-9]{4}[NS]\s*[0-9]{5}[EW]\s*\d{3})/
    );

    // Extraction d'un champ lettre en s'arrêtant systématiquement sur Q) ainsi que A)..G)
    const getField = (letter, nextPattern) => {
      const rx = new RegExp(`(?:^|\\s)${letter}\\)\\s*([\\s\\S]*?)(?=\\s+(?:${nextPattern})\\)|$)`);
      const m = blk.match(rx);
      return m ? cleanSofiaFooterNoise(m[1]).replace(/\s+\n\s+/g, '\n').trim() : '';
    };

    const qCode = qMatch ? qMatch[2].trim() : '';
    const subject2 = qCode.length >= 3 ? qCode.slice(1, 3) : '';

    // Champ A) strictement limité aux codes OACI (sans jamais avaler la ligne Q))
    const rawA = getField('A', 'Q|B|C|D|E|F|G');
    const itemA = (rawA.split(/\r?\n/)[0].match(/^[A-Z]{4}(?:\s+[A-Z]{4})*/) || [''])[0].trim();

    // Extraction dates SOFIA ("DU: 23 11 2026 07:11 AU: 23 05 2027 19:34") ou champs B) / C)
    const duMatch = blk.match(/\b(?:DU|FROM)\s*:?\s*(\d{2}[\s/.-]\d{2}[\s/.-]\d{4}\s+\d{2}:\d{2})/i);
    const auMatch = blk.match(/\b(?:AU|TO)\s*:?\s*(\d{2}[\s/.-]\d{2}[\s/.-]\d{4}\s+\d{2}:\d{2}|PERM)/i);
    const itemB = getField('B', 'Q|C|D|E|F|G') || (duMatch ? duMatch[1].trim() : '');
    const itemC = getField('C', 'Q|D|E|F|G') || (auMatch ? auMatch[1].trim() : '');

    const itemD = getField('D', 'Q|E|F|G');
    let itemE = getField('E', 'F|G');
    if (!itemE) {
      // Repli si l'étiquette E) est absente : on retire l'en-tête et la ligne Q)
      itemE = blk
        .replace(/^[\s\S]*?Q\)[^\n]+\n?/, '')
        .replace(/\b[FG]\)\s*[^\n]+/g, '')
        .trim();
    }
    itemE = cleanSofiaFooterNoise(itemE);

    const rawF = getField('F', 'G') || (blk.match(/(?:PLANCHER|LOWER)\s*:?\s*([^\n\r]+?)(?=\s+(?:PLAFOND|UPPER)|$)/i)?.[1] || '');
    const rawG = getField('G', 'Z') || (blk.match(/(?:PLAFOND|UPPER)\s*:?\s*([^\n\r]+)/i)?.[1] || '');
    const itemF = cleanAltitudeField(rawF);
    const itemG = cleanAltitudeField(rawG);

    const lowerFl = itemF ? parseAltitudeFloorToFl(itemF) : (qMatch ? parseInt(qMatch[6], 10) : 0);
    const upperFl = qMatch ? parseInt(qMatch[7], 10) : 999;

    // Géométrie : on combine le rayon de filtrage Q) avec le point GPS exact PSN de E) s'il existe
    const qGeo = qMatch ? parseQLineCoordsClient(qMatch[8]) : null;
    const bodyGeo = extractBodyGeoPoint(itemE);

    let geo = qGeo;
    if (bodyGeo) {
      const displayRadiusKm = bodyGeo.explicitRadiusKm !== null
        ? bodyGeo.explicitRadiusKm
        : 0.6; // Terrain ponctuel (ex: aéromodélisme PSN) -> disque local de 600 m sur la carte au lieu de 5 NM (9,3 km)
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
      id: idMatch ? idMatch[1] : `NOTAM-#${idx + 1}`,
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
// 4. ANALYSE, CLASSEMENT & MOTIFS DES NOTAM ÉCARTÉS
// =========================================================================
function analyzeNotamItemsWithReport(items) {
  const { lat, lng, searchRadiusKm, maxLowerFl, filterMode } = notamModalState;
  const targetPt = turf.point([Number(lng), Number(lat)]);
  const nowMs = Date.now();

  const kept = [];
  const discarded = [];

  (items || []).forEach((n) => {
    const subject2 = String(n.subject2 || (n.qCode ? n.qCode.slice(1, 3) : '')).toUpperCase();
    const bodyStr = cleanSofiaFooterNoise(n.body || '');
    const floorClean = cleanAltitudeField(n.floorText);
    const ceilingClean = cleanAltitudeField(n.ceilingText);

    // Si l'enregistrement vient de l'API directe, vérifier aussi une éventuelle PSN précise dans E)
    let geo = n.geo ? { ...n.geo } : null;
    const bodyGeo = extractBodyGeoPoint(bodyStr);
    if (bodyGeo && geo && geo.radiusNm < 300) {
      geo.lat = bodyGeo.lat;
      geo.lng = bodyGeo.lng;
      geo.plotRadiusKm = bodyGeo.explicitRadiusKm !== null ? bodyGeo.explicitRadiusKm : 0.6;
      geo.isPinpointPsn = bodyGeo.explicitRadiusKm === null;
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

    const enriched = {
      ...n,
      geo,
      body: bodyStr,
      floorText: floorClean || 'SFC',
      ceilingText: ceilingClean,
      verticalSummaryFr,
      activationLongFr,
      activationShortFr,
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
      discarded.push({ ...enriched, discardReason: `Plancher au-dessus du plafond étudié (${verticalSummaryFr})` });
      return;
    }

    if (!isFirWide && geo && distanceKm !== null) {
      const effectiveRadiusKm = Number(geo.plotRadiusKm ?? geo.radiusKm) || 0;
      const limitKm = effectiveRadiusKm + (Number(searchRadiusKm) || 10);
      if (distanceKm > limitKm) {
        discarded.push({
          ...enriched,
          discardReason: `Hors secteur : à ${distanceKm.toLocaleString('fr-FR')} km de votre point`
        });
        return;
      }
    }

    if (isFirWide && !isExplicitDrone && !isRestrictedZone) {
      discarded.push({
        ...enriched,
        discardReason: 'Avis général de région FIR sans emprise locale drone'
      });
      return;
    }

    if (filterMode === 'strict_drone' && !isExplicitDrone) {
      discarded.push({
        ...enriched,
        discardReason: 'Non spécifique Drone (visible dans « Tous dangers 0–150 m »)'
      });
      return;
    }

    if (filterMode !== 'strict_drone' && !isExplicitDrone && !isLowAltHazard) {
      discarded.push({
        ...enriched,
        discardReason: 'Information radio / procédure aéronautique sans danger sol–150 m'
      });
      return;
    }

    kept.push(enriched);
  });

  kept.sort((a, b) => {
    if (a.isRestrictedZone !== b.isRestrictedZone) return a.isRestrictedZone ? -1 : 1;
    if (a.isExplicitDrone !== b.isExplicitDrone) return a.isExplicitDrone ? -1 : 1;
    return (a.distanceKm ?? 999) - (b.distanceKm ?? 999);
  });

  return { total: (items || []).length, kept, discarded };
}

function classifyAndFilterNotamItems(items) {
  return analyzeNotamItemsWithReport(items).kept;
}

// =========================================================================
// 5. RENDU CARTOGRAPHIQUE LEAFLET & CRÉATION DE FICHE STATUT ROUGE PROPRE
// =========================================================================
function ensureNotamMapPaneAndLayer() {
  if (!map || notamLayerGroup) return;
  const pane = map.createPane('notamPane');
  pane.style.zIndex = '368';
  notamLayerGroup = L.featureGroup([], { pane: 'notamPane' }).addTo(map);
  mapLayers.notam = notamLayerGroup;
}

function setNotamLayerOpacity(ratio) {
  if (!map) return;
  const pane = map.getPane('notamPane');
  if (pane) pane.style.opacity = String(Math.max(0, Math.min(1, Number(ratio) || 0)));
}

window.clearNotamMapCircles = function clearNotamMapCircles() {
  notamLayerGroup?.clearLayers();
};

function renderFilteredNotamsOnMap(filteredList, fitOnMap = false) {
  ensureNotamMapPaneAndLayer();
  if (!notamLayerGroup || !map) return 0;
  notamLayerGroup.clearLayers();

  const toggleEl = document.getElementById('layer-toggle-notam');
  if (toggleEl) toggleEl.checked = true;
  if (!map.hasLayer(notamLayerGroup)) map.addLayer(notamLayerGroup);

  const targetMarker = L.circleMarker([notamModalState.lat, notamModalState.lng], {
    pane: 'notamPane',
    radius: 7,
    color: '#ffffff',
    weight: 2.5,
    fillColor: '#0f172a',
    fillOpacity: 0.95
  }).addTo(notamLayerGroup);
  targetMarker.bindTooltip('Point de contrôle NOTAM Drone', { className: 'ilot-map-tooltip' });

  let plottedCount = 0;

  (filteredList || []).forEach((n, idx) => {
    if (!n.geo || n.isFirWide || n.geo.radiusNm > 100) return;
    plottedCount += 1;

    const plotKm = Number(n.geo.plotRadiusKm ?? n.geo.radiusKm) || 0.6;
    const radiusMeters = Math.max(150, plotKm * 1000);
    const circle = L.circle([n.geo.lat, n.geo.lng], {
      pane: 'notamPane',
      radius: radiusMeters,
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

    const canConvertRedZone = isAdmin() && !isNationalMasterView && plotKm <= 25;
    const redZoneBtnHtml = canConvertRedZone
      ? `<button type="button" onclick="window.createRedDroneZoneFromNotamIndex(${idx})"
           class="w-full mt-1.5 px-2.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-white text-[11px] font-bold flex items-center justify-center gap-1.5 transition">
           <i class="fa-solid fa-ban"></i>
           <span>Créer une fiche Statut rouge (UAS · 0 ha)</span>
         </button>`
      : '';

    const gmapsUrl = `https://www.google.com/maps/search/?api=1&query=${n.geo.lat.toFixed(6)},${n.geo.lng.toFixed(6)}`;

    const popupHtml = buildDraggablePopupHtml(
      `<i class="fa-solid fa-tower-broadcast text-amber-400"></i><span>NOTAM ${escapeHtml(n.id)} — ${escapeHtml(n.categoryBadge)}</span>`,
      `
        <div class="p-3 space-y-2 text-xs text-slate-700">
          <div class="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
            <span class="px-2 py-0.5 rounded font-bold text-white" style="background:${escapeHtml(n.severityColor)}">
              ${escapeHtml(n.verticalSummaryFr)}
            </span>
            <a href="${escapeHtml(gmapsUrl)}" target="_blank" rel="noopener noreferrer" class="btn-gmaps-target px-2 py-0.5">
              <i class="fa-solid fa-location-crosshairs text-sky-600 text-[10px]"></i><span>Maps</span>
            </a>
          </div>
          <p class="text-[11px] font-bold text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1">
            <i class="fa-regular fa-calendar-check mr-1"></i>${escapeHtml(n.activationLongFr)}
          </p>
          <p class="text-[11px] bg-slate-50 border border-slate-200 rounded-lg p-2 font-mono whitespace-pre-line max-h-36 overflow-y-auto">${escapeHtml(n.body)}</p>
          ${redZoneBtnHtml}
        </div>
      `
    );
    circle.bindPopup(popupHtml);
  });

  window._lastPlottedNotamsList = filteredList;

  if (fitOnMap) {
    const b = notamLayerGroup.getBounds();
    if (b.isValid()) {
      map.fitBounds(b.pad(0.15), { maxZoom: 14, animate: true });
    }
  }
  return plottedCount;
}

window.createRedDroneZoneFromNotamIndex = async function createRedDroneZoneFromNotamIndex(idx) {
  const list = window._lastPlottedNotamsList || [];
  const n = list[idx];
  if (!n?.geo || !isAdmin() || isNationalMasterView) return;

  const plotKm = Math.max(0.15, Math.min(25, Number(n.geo.plotRadiusKm ?? n.geo.radiusKm) || 0.6));
  const circlePoly = turf.circle([n.geo.lng, n.geo.lat], plotKm, { steps: 48, units: 'kilometers' });
  const simp = simplifyParcelGeometry(circlePoly.geometry);
  if (!simp) return;

  // Résolution automatique de la vraie commune sous le point GPS du NOTAM (ex: "Lanton" au lieu de "LFBB")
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

  // Résumé compact dans Réf. incluant hauteur en mètres + dates & horaires d'activation
  const cleanSummaryRef = `${n.verticalSummaryFr} · ${n.activationShortFr}`;

  // Résumé structuré et lisible dans la Note de la Fiche Îlot
  const cleanNoteLines = [
    `${n.categoryBadge} (NOTAM ${n.id})`,
    `• Activation : ${n.activationLongFr}`,
    `• Hauteur : ${n.verticalSummaryFr}`,
    `• Message : ${n.body}`
  ];

  closeModal('modal-notam-drone');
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
    checklist: { acces: false, obstacle: false, aero: true },
    applicant: null,
    geometry: simp
  };

  openIlotModalWithObject(draftParcel);
};

// =========================================================================
// 6. APPEL EDGE FUNCTION & RENDU DE LA MODALE NOTAM DRONE
// =========================================================================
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
          <p class="font-extrabold"><i class="fa-solid fa-compass text-amber-600 mr-1"></i>Mode SOFIA-Briefing actif (en attente des clés Autorouter)</p>
          <p>Suivez les 2 boutons bleus ci-dessous pour ouvrir le formulaire <strong>Cylindre</strong>, puis importez le PDF ou collez le texte des résultats.</p>
        `;
      }
      const sofiaDet = document.getElementById('notam-sofia-details');
      if (sofiaDet) sofiaDet.open = true;
      return;
    }

    notamModalState.rawItems = Array.isArray(data.notams) ? data.notams : [];
    notamModalState.sourceKind = 'api';
    notamModalState.sourceLabel = `Autorouter EAD (${Array.isArray(data.firs) ? data.firs.join(' + ') : 'FIR'})`;

    const cacheTime = data.cachedAt ? new Date(data.cachedAt).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '';

    if (statusBox) {
      statusBox.className = 'rounded-xl bg-emerald-50 border border-emerald-200 p-2.5 text-[11px] text-emerald-950 flex flex-wrap items-center justify-between gap-2';
      statusBox.innerHTML = `
        <span><i class="fa-solid fa-circle-check text-emerald-600 mr-1"></i>Flux direct <strong>${escapeHtml(notamModalState.sourceLabel)}</strong> synchronisé (cache ${escapeHtml(cacheTime)})</span>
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

  const sofia = formatGpsForSofiaBriefing(notamModalState.lat, notamModalState.lng, notamModalState.searchRadiusKm);
  if (sofiaBox) {
    sofiaBox.innerHTML = `
      <div class="space-y-2.5">
        <div class="flex flex-wrap items-start justify-between gap-2">
          <div class="space-y-0.5 max-w-md">
            <p class="text-[11px] font-extrabold text-slate-900">1. Accès rapide au formulaire « Cylindre » de SOFIA-Briefing :</p>
            <p class="text-[10px] text-slate-500 leading-snug">
              Si vous n'avez pas encore ouvert SOFIA aujourd'hui, validez une fois les CGU via l'étape A, puis cliquez sur l'étape B qui ouvre directement la page <strong>Cylindre</strong>.
            </p>
          </div>
          <div class="flex flex-wrap items-center gap-1.5 shrink-0">
            <a href="${SOFIA_HOME_CGU_URL}" target="_blank" rel="noopener noreferrer"
              title="À faire 1 fois par session pour accepter les CGU de la DGAC"
              class="px-2.5 py-1.5 rounded-xl border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-700 font-bold text-[11px] flex items-center gap-1">
              <span>A. Accueil CGU</span>
            </a>
            <a href="${SOFIA_DIRECT_CYLINDER_URL}" target="_blank" rel="noopener noreferrer"
              title="Ouvre directement le formulaire Cylindre une fois les CGU acceptées"
              class="px-3 py-1.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-extrabold text-[11px] flex items-center gap-1.5 shadow-2xs">
              <i class="fa-solid fa-arrow-up-right-from-square text-[10px]"></i>
              <span>B. Ouvrir Cylindre direct</span>
            </a>
          </div>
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
          <button type="button" data-copy-val="${escapeHtml(sofia.sofiaLng)}" title="Cliquer pour copier la Longitude (garder les 3 chiffres degrés)"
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
        showToast(`Copié : ${val}`, 'success', 2000);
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
    listEl.innerHTML = '<p class="text-center text-slate-400 italic py-5">Importez votre PDF SOFIA-Briefing (ou collez le texte des résultats) ci-dessus, ou cliquez sur « Charger en direct ».</p>';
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

  if (discardedWrap && discardedSummary && discardedList) {
    if (report.discarded.length > 0) {
      discardedWrap.classList.remove('hidden');
      discardedSummary.textContent = `Voir les ${report.discarded.length} NOTAM écartés automatiquement (avis généraux FIR, haute altitude ou hors zone)`;
      discardedList.innerHTML = report.discarded.map((d) => `
        <div class="rounded-lg bg-white border border-slate-200 p-2 space-y-0.5 text-[11px]">
          <div class="flex flex-wrap items-center justify-between gap-1">
            <span class="font-mono font-bold text-slate-700">NOTAM ${escapeHtml(d.id)}</span>
            <span class="px-1.5 py-0.2 rounded bg-slate-100 text-slate-600 text-[10px] font-semibold">${escapeHtml(d.discardReason)}</span>
          </div>
          <p class="text-[10px] text-slate-500 font-mono line-clamp-2">${escapeHtml(d.body)}</p>
        </div>
      `).join('');
    } else {
      discardedWrap.classList.add('hidden');
    }
  }

  if (filtered.length === 0) {
    listEl.innerHTML = `
      <div class="rounded-xl bg-emerald-50 border border-emerald-200 p-4 text-center space-y-1 text-emerald-950">
        <p class="font-extrabold"><i class="fa-solid fa-shield-check text-emerald-600 mr-1"></i>Sur les ${report.total} NOTAM analysés, aucun ne signale ${isStrict ? 'd’activité Drone / Aéromodélisme' : 'de restriction ou danger 0–150 m'} sur votre secteur.</p>
        <p class="text-[11px] text-emerald-800">Vérifiez toujours les SUP AIP avec cartes (réseau RTBA) et l'aérodrome voisin éventuel avant le décollage.</p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = filtered.map((n, idx) => {
    const plotKm = Number(n.geo?.plotRadiusKm ?? n.geo?.radiusKm) || 0;
    const distInfo = n.isFirWide
      ? 'Zone à lire dans le message'
      : (n.distanceKm !== null
          ? `À ${n.distanceKm.toLocaleString('fr-FR')} km de votre point${n.geo?.isPinpointPsn ? ' (site ponctuel localisé)' : ` (rayon ${plotKm} km)`}`
          : 'Position locale');
    const canMakeRed = isAdmin() && !isNationalMasterView && n.geo && !n.isFirWide && plotKm <= 25;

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

        ${canMakeRed ? `
          <div class="flex justify-end">
            <button type="button" onclick="window.createRedDroneZoneFromNotamIndex(${idx})"
              class="px-2.5 py-1 rounded-lg border border-red-200 bg-red-50 hover:bg-red-600 text-red-700 hover:text-white text-[11px] font-bold transition">
              <i class="fa-solid fa-ban mr-1"></i>Créer une fiche Statut rouge (0 ha) avec dates &amp; horaires
            </button>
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
          <span class="w-8 h-8 rounded-xl bg-red-600 flex items-center justify-center shrink-0">
            <i class="fa-solid fa-plane-circle-exclamation text-white text-sm"></i>
          </span>
          <div class="truncate">
            <h3 class="text-sm font-extrabold truncate">Contrôle NOTAM Drone autour du point GPS</h3>
            <p id="notam-modal-subtitle" class="text-[11px] text-slate-400 truncate">Réservé Équipe (Admin / Master)</p>
          </div>
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          <button type="button" data-help-topic="notam_drone" title="Fonctionnement du filtrage Drone & SOFIA" class="info-help-btn">i</button>
          <button type="button" data-close-modal="modal-notam-drone" class="w-8 h-8 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 flex items-center justify-center">
            <i class="fa-solid fa-xmark"></i>
          </button>
        </div>
      </div>

      <div class="p-5 overflow-y-auto space-y-3.5 text-xs flex-1">
        <div class="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
          <div class="sm:col-span-4">
            <label for="notam-radius-select" class="block font-bold text-slate-700 mb-1">Marge autour du point</label>
            <select id="notam-radius-select" class="w-full px-2.5 py-2 rounded-xl border border-slate-300 bg-white font-semibold outline-none">
              <option value="5">Rayon + 5 km (local)</option>
              <option value="10" selected>Rayon + 10 km (chantier)</option>
              <option value="20">Rayon + 20 km (secteur élargi)</option>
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
            <span>Activités Drones &amp; Aéromodèles seules</span>
          </button>
          <button type="button" id="btn-notam-mode-safety"
            class="py-2 px-3 rounded-lg bg-amber-500 text-slate-950 font-extrabold shadow-2xs flex items-center justify-center gap-1.5 transition">
            <i class="fa-solid fa-triangle-exclamation"></i>
            <span>Tous dangers 0–150 m (Drones + ZRT, tirs, grues…)</span>
          </button>
        </div>

        <div id="notam-api-status-bar" class="hidden"></div>

        <details id="notam-sofia-details" open class="rounded-xl border border-sky-200 bg-sky-50/50 overflow-hidden">
          <summary class="px-3.5 py-2.5 cursor-pointer flex items-center justify-between font-extrabold text-sky-950 hover:bg-sky-100/60">
            <span class="flex items-center gap-2">
              <i class="fa-solid fa-compass text-sky-600"></i>
              <span>Assistant officiel SOFIA-Briefing (DGAC) — Accès Cylindre &amp; Analyseur PDF / Texte</span>
            </span>
            <i class="fa-solid fa-chevron-down accordion-chevron text-[11px] text-sky-600 transition-transform"></i>
          </summary>
          <div class="p-3.5 pt-2.5 border-t border-sky-200/80 space-y-3">
            <div id="notam-sofia-coords-bar" class="rounded-xl bg-white border border-sky-200 p-3"></div>

            <div class="rounded-xl bg-white border border-sky-200 p-3 space-y-2">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <span class="font-extrabold text-slate-900 text-[11px]">
                  2. Déposer le PDF SOFIA téléchargé ou coller le texte de la page de résultats :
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
                <span class="text-[10px] text-slate-500">Nettoie le pied de page SOFIA, convertit les pieds en mètres et affiche les horaires d'activation.</span>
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
              class="px-2.5 py-1 rounded-lg border border-slate-300 bg-white hover:bg-sky-50 text-slate-800 font-bold text-[11px] flex items-center gap-1">
              <i class="fa-regular fa-circle-dot text-red-600"></i>
              <span>Centrer la carte sur les cercles</span>
            </button>
            <button type="button" id="btn-notam-clear-map"
              class="px-2.5 py-1 rounded-lg border border-slate-200 bg-slate-50 hover:bg-red-50 text-slate-600 hover:text-red-700 font-semibold text-[11px]">
              Effacer cercles
            </button>
          </div>
        </div>

        <div id="notam-results-list" class="space-y-2 max-h-64 overflow-y-auto pr-1"></div>

        <details id="notam-discarded-details" class="hidden rounded-xl border border-slate-200 bg-slate-50 overflow-hidden">
          <summary id="notam-discarded-summary" class="px-3 py-2 cursor-pointer font-bold text-[11px] text-slate-600 hover:bg-slate-100">
            Voir les NOTAM écartés
          </summary>
          <div id="notam-discarded-list" class="p-2.5 border-t border-slate-200 space-y-1.5 max-h-44 overflow-y-auto"></div>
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

  document.getElementById('notam-radius-select')?.addEventListener('change', (ev) => {
    notamModalState.searchRadiusKm = parseInt(ev.target.value, 10) || 10;
    renderNotamModalResults(true);
  });

  document.getElementById('notam-fl-select')?.addEventListener('change', (ev) => {
    notamModalState.maxLowerFl = parseInt(ev.target.value, 10) || 5;
    renderNotamModalResults(true);
  });

  document.getElementById('btn-notam-mode-strict')?.addEventListener('click', () => {
    notamModalState.filterMode = 'strict_drone';
    renderNotamModalResults(true);
  });

  document.getElementById('btn-notam-mode-safety')?.addEventListener('click', () => {
    notamModalState.filterMode = 'all_safety';
    renderNotamModalResults(true);
  });

  document.getElementById('btn-notam-fetch-live')?.addEventListener('click', () => fetchNotamsFromEdgeFunction(false));

  document.getElementById('btn-notam-parse-sofia')?.addEventListener('click', () => {
    const rawTxt = document.getElementById('notam-sofia-paste-input')?.value || '';
    const parsed = parsePastedSofiaBulletin(rawTxt);
    if (parsed.length === 0) {
      showToast('Aucun NOTAM reconnu dans le texte collé.', 'warning');
      return;
    }
    notamModalState.rawItems = parsed;
    notamModalState.sourceKind = 'sofia_paste';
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
      statusBox.innerHTML = `<i class="fa-solid fa-circle-notch fa-spin text-sky-600"></i><span>Lecture du PDF SOFIA « ${escapeHtml(file.name)} »…</span>`;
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

      if (statusBox) {
        statusBox.className = 'rounded-xl bg-emerald-50 border border-emerald-200 p-2.5 text-[11px] text-emerald-950 font-semibold';
        statusBox.innerHTML = `<i class="fa-solid fa-file-circle-check text-emerald-600 mr-1"></i>PDF SOFIA « ${escapeHtml(file.name)} » analysé : <strong>${parsed.length} NOTAM</strong> extraits et triés.`;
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
    const filtered = classifyAndFilterNotamItems(notamModalState.rawItems);
    const nPlotted = renderFilteredNotamsOnMap(filtered, true);
    closeModal('modal-notam-drone');
    showToast(`${nPlotted} cercle(s) NOTAM localisé(s) sur la carte.`, 'info', 3200);
  });

  document.getElementById('btn-notam-clear-map')?.addEventListener('click', () => {
    window.clearNotamMapCircles();
    showToast('Cercles NOTAM effacés de la carte.', 'info', 2200);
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
  notamModalState.sourceParcelId = options.parcelId || null;

  if (options.minRadiusKm) {
    const r = options.minRadiusKm > 10 ? 20 : 10;
    notamModalState.searchRadiusKm = r;
    const rSel = document.getElementById('notam-radius-select');
    if (rSel) rSel.value = String(r);
  }

  const sub = document.getElementById('notam-modal-subtitle');
  if (sub) {
    sub.textContent = `${options.label ? `${options.label} · ` : ''}GPS ${notamModalState.lat.toFixed(5)}, ${notamModalState.lng.toFixed(5)}`;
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
// 7. POINTEUR CARTE, BOUTON FICHE ÎLOT, COUCHE & AIDE CONTEXTUELLE (ⓘ)
// =========================================================================
function setNotamGpsPickMode(enabled) {
  notamGpsPickActive = Boolean(enabled && isAnyAdmin());
  const btn = document.getElementById('btn-tool-notam-gps');
  const badge = document.getElementById('admin-active-tool-badge');

  if (notamGpsPickActive) {
    if (currentTool && typeof setAdminTool === 'function') setAdminTool(null);
    if (measureMode !== null && typeof setMeasureMode === 'function') setMeasureMode(null);
    btn?.classList.add('ring-2', 'ring-red-600', 'bg-red-100');
    if (badge) {
      badge.textContent = 'Point NOTAM';
      badge.className = 'text-[10px] font-bold px-2 py-0.5 rounded-full bg-red-100 text-red-800';
    }
    if (map) {
      map.getContainer().style.cursor = 'crosshair';
      ['prospectionPane', 'interdictionPane', 'adhesionPane'].forEach((pName) => {
        const p = map.getPane(pName);
        if (p) {
          p.style.pointerEvents = 'none';
          p.classList.add('pane-click-through');
        }
      });
    }
    closeMobileSidebar();
    showToast('Cliquez sur un point de la carte pour contrôler les NOTAM Drone autour de cette position.', 'info', 3400);
  } else {
    btn?.classList.remove('ring-2', 'ring-red-600', 'bg-red-100');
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

function syncNotamAdminVisibility() {
  const showForTeam = isAnyAdmin() && activeProject?.ui_options?.drone_enabled !== false;
  document.getElementById('layer-card-notam')?.classList.toggle('hidden', !showForTeam);
  document.getElementById('btn-tool-notam-gps')?.classList.toggle('hidden', !showForTeam);
  document.getElementById('btn-ilot-check-notam')?.classList.toggle('hidden', !isAdmin());

  if (!showForTeam) {
    if (notamGpsPickActive) setNotamGpsPickMode(false);
    window.clearNotamMapCircles();
  }
}

function initModule06NotamDrone() {
  if (typeof INFO_HELP_TOPICS === 'object') {
    INFO_HELP_TOPICS.notam_drone = {
      title: 'Filtrage des NOTAM Drone & utilisation avec SOFIA-Briefing',
      html: `
        <div class="space-y-2.5">
          <p>Cet outil décode les NOTAM autour de votre point GPS, convertit automatiquement les hauteurs de pieds en <strong>mètres</strong> et affiche les <strong>dates et créneaux horaires d'activation</strong> (ex. <code>SR-SS</code> = du lever au coucher du soleil) :</p>
          <ul class="list-disc pl-4 space-y-1">
            <li><strong>Accès SOFIA-Briefing en 2 étapes :</strong> le serveur de la DGAC impose de valider une fois par session les CGU sur l'accueil (bouton <em>A. Accueil CGU</em>), après quoi le bouton <em>B. Ouvrir Cylindre direct</em> ouvre directement le formulaire GPS (accessible aussi via <em>Préparation → Autres options → Zone (PIB Area) → Cylindre</em>).</li>
            <li><strong>Activités Drones seules :</strong> isole uniquement les opérations de drones et sites d'aéromodélisme publiés.</li>
            <li><strong>Tous dangers 0–150 m :</strong> retient également les zones réglementées temporaires (<strong>ZRT / ZIT</strong>), tirs, parachutages, ballons captifs et grues/obstacles débutant sous 150 m.</li>
          </ul>
          <div class="rounded-xl bg-amber-50 border border-amber-300 p-3 text-amber-950 text-[11px]">
            <strong>Rappel DGAC :</strong> la recherche par <em>Cylindre</em> ne remonte pas systématiquement les NOTAM locaux d'un aérodrome ou d'une hélistation voisine (à vérifier par son code OACI à 4 lettres), ni les cartes des <strong>SUP AIP</strong> et créneaux <strong>RTBA</strong>.
          </div>
        </div>
      `
    };
  }

  ensureNotamMapPaneAndLayer();

  const uasCard = document.getElementById('layer-card-uas');
  if (uasCard && !document.getElementById('layer-card-notam')) {
    const card = document.createElement('div');
    card.id = 'layer-card-notam';
    card.className = 'hidden rounded-lg bg-red-50/50 border border-red-200 p-2 space-y-1';
    card.innerHTML = `
      <div class="flex items-center justify-between">
        <label class="flex items-center gap-2 font-semibold text-red-950 cursor-pointer">
          <input id="layer-toggle-notam" type="checkbox" checked class="rounded text-red-600 focus:ring-red-500" />
          <i class="fa-solid fa-tower-broadcast text-red-600 text-[11px]"></i>
          <span>Cercles NOTAM Drone</span>
        </label>
        <span id="layer-opacity-val-notam" class="text-[10px] font-mono text-red-800">90%</span>
      </div>
      <input id="layer-opacity-notam" type="range" min="0" max="100" value="90" class="gis-slider w-full" />
    `;
    uasCard.insertAdjacentElement('afterend', card);

    document.getElementById('layer-toggle-notam')?.addEventListener('change', (ev) => {
      if (!map || !notamLayerGroup) return;
      if (ev.target.checked && !map.hasLayer(notamLayerGroup)) map.addLayer(notamLayerGroup);
      else if (!ev.target.checked && map.hasLayer(notamLayerGroup)) map.removeLayer(notamLayerGroup);
    });

    document.getElementById('layer-opacity-notam')?.addEventListener('input', (ev) => {
      const pct = Math.max(0, Math.min(100, parseInt(ev.target.value, 10) || 0));
      const valEl = document.getElementById('layer-opacity-val-notam');
      if (valEl) valEl.textContent = `${pct}%`;
      setNotamLayerOpacity(pct / 100);
    });
  }

  const adminGrid = document.querySelector('#admin-toolbar-body .grid');
  if (adminGrid && !document.getElementById('btn-tool-notam-gps')) {
    const btn = document.createElement('button');
    btn.id = 'btn-tool-notam-gps';
    btn.type = 'button';
    btn.title = 'Cliquer un point GPS sur la carte pour vérifier les NOTAM Drone actifs';
    btn.className = 'col-span-2 px-2.5 py-2 rounded-lg border border-red-300 bg-red-50 hover:bg-red-600 text-red-950 hover:text-white text-xs font-bold flex items-center justify-center gap-2 transition';
    btn.innerHTML = '<i class="fa-solid fa-tower-broadcast"></i><span>Contrôler NOTAM Drone (clic GPS)</span>';
    adminGrid.appendChild(btn);

    btn.addEventListener('click', () => setNotamGpsPickMode(!notamGpsPickActive));
  }

  const chkAero = document.getElementById('ilot-chk-aero');
  const checklistBlock = chkAero?.closest('div.rounded-xl');
  const checklistHeaderSpan = checklistBlock?.querySelector('span.uppercase');
  if (checklistBlock && checklistHeaderSpan && !document.getElementById('btn-ilot-check-notam')) {
    const headerRow = document.createElement('div');
    headerRow.className = 'flex items-center justify-between gap-2 mb-2';
    checklistHeaderSpan.classList.remove('mb-2');
    checklistBlock.insertBefore(headerRow, checklistHeaderSpan);
    headerRow.appendChild(checklistHeaderSpan);

    const btnIlotNotam = document.createElement('button');
    btnIlotNotam.id = 'btn-ilot-check-notam';
    btnIlotNotam.type = 'button';
    btnIlotNotam.className = 'px-2.5 py-1 rounded-lg bg-red-600 hover:bg-red-500 text-white text-[11px] font-bold flex items-center gap-1.5 shadow-2xs transition';
    btnIlotNotam.innerHTML = '<i class="fa-solid fa-tower-broadcast text-[10px]"></i><span>Vérifier NOTAM Drone</span>';
    headerRow.appendChild(btnIlotNotam);

    btnIlotNotam.addEventListener('click', () => {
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
        label: com,
        parcelId: currentModalDraftParcel.id || null,
        minRadiusKm,
        fromIlotModal: true,
        autoFetch: true
      });
    });
  }

  if (map) {
    map.on('click', (ev) => {
      if (!notamGpsPickActive || !ev?.latlng) return;
      setNotamGpsPickMode(false);
      window.openNotamDroneModalAtGps(ev.latlng.lat, ev.latlng.lng, {
        label: activeProject?.nom || 'Point GPS',
        autoFetch: true
      });
    });
  }

  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && notamGpsPickActive) {
      setNotamGpsPickMode(false);
    }
  });

  if (typeof setAdminTool === 'function' && !setAdminTool._notamWrapped) {
    const origSetAdminTool = setAdminTool;
    setAdminTool = function wrappedSetAdminTool(toolName) {
      if (toolName && notamGpsPickActive) setNotamGpsPickMode(false);
      return origSetAdminTool(toolName);
    };
    setAdminTool._notamWrapped = true;
  }

  if (typeof applyRoleUI === 'function' && !applyRoleUI._notamWrapped) {
    const origApplyRoleUI = applyRoleUI;
    applyRoleUI = function wrappedApplyRoleUI() {
      const res = origApplyRoleUI();
      syncNotamAdminVisibility();
      return res;
    };
    applyRoleUI._notamWrapped = true;
  }

  syncNotamAdminVisibility();
}

window.addEventListener('DOMContentLoaded', initModule06NotamDrone);
