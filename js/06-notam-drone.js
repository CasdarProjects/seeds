// =========================================================================
// CASDAR PROJECT — MODULE 06 : NOTAM DRONE PAR POINT GPS (ADMIN / MASTER)
// - Mode 1 : Direct Edge Function Supabase (Autorouter / EUROCONTROL EAD)
// - Mode 2 : Accès direct SOFIA-Briefing (notamsearcharea.html) + Analyseur PDF & Texte
// =========================================================================

const NOTAM_NM_TO_KM = 1.852;
const SOFIA_DIRECT_AREA_URL = 'https://sofia-briefing.aviation-civile.gouv.fr/sofia/pages/notamsearcharea.html';
const PDFJS_CDN_SCRIPT = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
const PDFJS_CDN_WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

const NOTAM_HAZARD_SUBJECTS = new Set([
  'WU', // Unmanned Aircraft (Drones)
  'RT', 'RP', 'RD', 'RA', // Zones réglementées / interdites / dangereuses temporaires (ZRT/ZIT)
  'WE', 'WM', 'WH', // Exercices, tirs, minage
  'WP', 'WA', 'WB', 'WZ', // Parachutage, meeting aérien, voltige, pyrotechnie
  'OB', 'OL' // Obstacles (grues, éoliennes, mâts) & balisage
]);

const NOTAM_EXPLICIT_DRONE_RX = /\b(UAS|DRONES?|RPAS|AERONEFS?\s+SANS\s+EQUIPAGE|SANS\s+PILOTE|UNMANNED|TELEPILOT\w*|AERO\s*MODEL\w*)\b/i;
const NOTAM_LOW_ALT_HAZARD_RX = /\b(ZRT|ZIT|SUP\s*AIP|TIR\b|TIRS\b|SHOOTING|FIRING|PARACHUT\w*|HELI\w*|FEU\w*\s+DE\s+FORET|FIREFIGHT\w*|BALLON|CAPTIF|CRANE|GRUE|EOLIEN\w*|CABLE|TREUIL|VOLTIGE|AIR\s*DISPLAY|TREUIL|LASER)\b/i;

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
  sourceKind: 'none', // 'api' | 'sofia_paste' | 'sofia_pdf' | 'none'
  sourceLabel: ''
};

// =========================================================================
// 1. PRÉPARATION DES PARAMÈTRES SOFIA-BRIEFING (UTC + CYLINDRE OACI)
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

  // Heure UTC + 15 minutes (évite le rejet SOFIA "date dans le passé")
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

// =========================================================================
// 2. LECTEUR PDF SOFIA-BRIEFING (CHARGEMENT À LA DEMANDE DE PDF.JS)
// =========================================================================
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
      reject(new Error('Impossible de charger le lecteur PDF depuis le réseau.'));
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
// 3. PARSEUR ROBUSTE DE BULLETINS SOFIA (TEXTE WEB, OACI BRUT & EXPORT PDF)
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
    radiusKm: Math.round(radiusNm * NOTAM_NM_TO_KM * 100) / 100
  };
}

function extractFallbackGeoFromBody(bodyText) {
  const txt = String(bodyText || '');

  // Format 1 : 445412N 0005830W ou 4454N 00058W
  let lat = null;
  let lng = null;
  const mCompact = txt.match(/(\d{2})(\d{2})(\d{2})?\s*([NS])\s*[-,/ ]*\s*(\d{3})(\d{2})(\d{2})?\s*([EW])/i);
  if (mCompact) {
    lat = (parseInt(mCompact[1], 10) + parseInt(mCompact[2], 10) / 60 + (mCompact[3] ? parseInt(mCompact[3], 10) / 3600 : 0)) * (mCompact[4].toUpperCase() === 'S' ? -1 : 1);
    lng = (parseInt(mCompact[5], 10) + parseInt(mCompact[6], 10) / 60 + (mCompact[7] ? parseInt(mCompact[7], 10) / 3600 : 0)) * (mCompact[8].toUpperCase() === 'W' ? -1 : 1);
  } else {
    // Format 2 : 44°54'12"N 000°58'30"W
    const mDeg = txt.match(/(\d{1,2})\s*[°º]\s*(\d{1,2})\s*['’]\s*(\d{1,2})?\s*["”]?\s*([NS])\s*[-,/ ]*\s*(\d{1,3})\s*[°º]\s*(\d{1,2})\s*['’]\s*(\d{1,2})?\s*["”]?\s*([EW])/i);
    if (mDeg) {
      lat = (parseInt(mDeg[1], 10) + parseInt(mDeg[2], 10) / 60 + (mDeg[3] ? parseInt(mDeg[3], 10) / 3600 : 0)) * (mDeg[4].toUpperCase() === 'S' ? -1 : 1);
      lng = (parseInt(mDeg[5], 10) + parseInt(mDeg[6], 10) / 60 + (mDeg[7] ? parseInt(mDeg[7], 10) / 3600 : 0)) * (mDeg[8].toUpperCase() === 'W' ? -1 : 1);
    }
  }

  if (lat === null || lng === null || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return null;
  }

  let radiusKm = 1.85; // 1 NM par défaut si non mentionné dans E)
  const rMatch = txt.match(/(?:RAYON|RADIUS|R\s*=|DANS\s+UN\s+RAYON\s+DE)\s*(\d+(?:[.,]\d+)?)\s*(NM|KM|M)\b/i);
  if (rMatch) {
    const val = parseFloat(rMatch[1].replace(',', '.')) || 1;
    const unit = rMatch[2].toUpperCase();
    if (unit === 'NM') radiusKm = val * NOTAM_NM_TO_KM;
    else if (unit === 'KM') radiusKm = val;
    else if (unit === 'M') radiusKm = Math.max(0.15, val / 1000);
  }

  return {
    lat: Math.round(lat * 100000) / 100000,
    lng: Math.round(lng * 100000) / 100000,
    radiusNm: Math.max(1, Math.round(radiusKm / NOTAM_NM_TO_KM)),
    radiusKm: Math.round(radiusKm * 100) / 100
  };
}

function parseAltitudeFloorToFl(textFloor) {
  const s = String(textFloor || '').trim().toUpperCase();
  if (!s || /\b(SFC|GND|SOL|SURFACE|0\s*FT|0\s*M)\b/.test(s)) return 0;
  const flM = s.match(/FL\s*(\d{2,3})/);
  if (flM) return parseInt(flM[1], 10);
  const ftM = s.match(/(\d{3,5})\s*FT/);
  if (ftM) return Math.floor(parseInt(ftM[1], 10) / 100);
  const mM = s.match(/(\d{2,4})\s*M\b/);
  if (mM) return Math.floor((parseInt(mM[1], 10) * 3.28084) / 100);
  return 0;
}

function parsePastedSofiaBulletin(rawPasteText) {
  const cleaned = String(rawPasteText || '')
    .replace(/\u00a0/g, ' ')
    .replace(/\r\n/g, '\n')
    .trim();
  if (!cleaned) return [];

  // Découpage compatible avec :
  // - En-têtes SOFIA web / PDF : LFFA-W1234/26, LFFA-A0412/26, B1234/26 NOTAMN...
  // - Lignes Q) consécutives si l'identifiant est placé après ou sur une colonne séparée
  let chunks = cleaned
    .split(/(?=(?:LFFA\s*-\s*[A-Z]\d{4}\/\d{2}|\b[A-Z]\d{4}\/\d{2}\b\s*(?:NOTAM[NRC]|\n|\s+Q\))))/g)
    .map((s) => s.trim())
    .filter((s) => s.length > 20);

  if (chunks.length <= 1 && (cleaned.match(/Q\)\s*[A-Z]{4}\s*\//g) || []).length > 1) {
    chunks = cleaned
      .split(/(?=Q\)\s*[A-Z]{4}\s*\/)/g)
      .map((s) => s.trim())
      .filter((s) => s.length > 20);
  }

  // Filtrer un éventuel préambule PDF SOFIA avant le 1er vrai NOTAM
  const validBlocks = (chunks.length > 0 ? chunks : [cleaned]).filter((blk) =>
    /\b([A-Z]\d{4}\/\d{2})\b/.test(blk) || /Q\)\s*[A-Z]{4}\s*\//.test(blk) || /\bE\)\s+\S/.test(blk)
  );

  return validBlocks.map((blk, idx) => {
    const idMatch = blk.match(/(?:LFFA\s*-\s*)?\b([A-Z]\d{4}\/\d{2})\b/);
    // Tolère les espaces ou retours à la ligne insérés par l'export PDF au milieu de la ligne Q)
    const qMatch = blk.match(
      /Q\)\s*([A-Z]{4})\s*\/\s*(Q[A-Z]{4})\s*\/\s*([^/]*?)\s*\/\s*([^/]*?)\s*\/\s*([^/]*?)\s*\/\s*(\d{3})\s*\/\s*(\d{3})\s*\/\s*([0-9]{4}[NS]\s*[0-9]{5}[EW]\s*\d{3})/
    );

    const getField = (letter, nextPattern) => {
      const rx = new RegExp(`\\b${letter}\\)\\s*([\\s\\S]*?)(?=\\s+\\b(?:${nextPattern})\\)|$)`);
      const m = blk.match(rx);
      return m ? m[1].replace(/\s+\n\s+/g, '\n').trim() : '';
    };

    const qCode = qMatch ? qMatch[2].trim() : '';
    const subject2 = qCode.length >= 3 ? qCode.slice(1, 3) : '';
    const itemA = getField('A', 'B|C|D|E|F|G');
    const itemB = getField('B', 'C|D|E|F|G') || (blk.match(/(?:DU|FROM)\s*:?\s*([0-9/ :UTC]{10,22})/i)?.[1] || '').trim();
    const itemC = getField('C', 'D|E|F|G') || (blk.match(/(?:AU|TO)\s*:?\s*([0-9/ :UTCPERM]{4,22})/i)?.[1] || '').trim();
    const itemD = getField('D', 'E|F|G');
    const itemE = getField('E', 'F|G') || blk.replace(/^[\s\S]*?Q\)[^\n]+\n?/, '').trim();
    const itemF = getField('F', 'G') || (blk.match(/(?:PLANCHER|LOWER)\s*:?\s*([^\n\r]+?)(?=\s+(?:PLAFOND|UPPER)|$)/i)?.[1] || '').trim();
    const itemG = getField('G', 'Z') || (blk.match(/(?:PLAFOND|UPPER)\s*:?\s*([^\n\r]+)/i)?.[1] || '').trim();

    const lowerFl = qMatch ? parseInt(qMatch[6], 10) : parseAltitudeFloorToFl(itemF);
    const upperFl = qMatch ? parseInt(qMatch[7], 10) : 999;
    const geo = qMatch ? parseQLineCoordsClient(qMatch[8]) : extractFallbackGeoFromBody(itemE);

    return {
      id: idMatch ? idMatch[1] : `NOTAM-#${idx + 1}`,
      fir: qMatch ? qMatch[1].trim() : (itemA || ''),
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
// 4. DIAGNOSTIC COMPLET (NOTAM RETENUS vs MOTIFS EXACTS DES NOTAM ÉCARTÉS)
// =========================================================================
function analyzeNotamItemsWithReport(items) {
  const { lat, lng, searchRadiusKm, maxLowerFl, filterMode } = notamModalState;
  const targetPt = turf.point([Number(lng), Number(lat)]);
  const nowMs = Date.now();

  const kept = [];
  const discarded = [];

  (items || []).forEach((n) => {
    const subject2 = String(n.subject2 || (n.qCode ? n.qCode.slice(1, 3) : '')).toUpperCase();
    const bodyStr = String(n.body || '');
    const isExplicitDrone = subject2 === 'WU' || NOTAM_EXPLICIT_DRONE_RX.test(bodyStr);
    const isRestrictedZone = ['RT', 'RP', 'RD', 'RA'].includes(subject2) || /\b(ZRT|ZIT|INTERDIT|PROHIBITED|RESTRICTED)\b/i.test(bodyStr);
    const isLowAltHazard = isRestrictedZone || NOTAM_HAZARD_SUBJECTS.has(subject2) || NOTAM_LOW_ALT_HAZARD_RX.test(bodyStr);

    let distanceKm = Number.isFinite(Number(n.distanceKm)) ? Number(n.distanceKm) : null;
    let isFirWide = Boolean(n.isFirWide);

    if (n.geo) {
      if (n.geo.radiusNm >= 300) {
        isFirWide = true;
      } else if (distanceKm === null) {
        distanceKm = Math.round(
          turf.distance(targetPt, turf.point([n.geo.lng, n.geo.lat]), { units: 'kilometers' }) * 100
        ) / 100;
      }
    } else {
      // Sans coordonnée Q) ni coordonnée dans E), c'est généralement un avis général FIR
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
      categoryBadge = isExplicitDrone ? 'ZRT / Restriction UAS' : 'ZRT / Zone réglementée';
    } else if (isExplicitDrone) {
      severityColor = '#7c3aed';
      categoryBadge = 'Activité Drone (UAS)';
    } else if (['OB', 'OL'].includes(subject2)) {
      severityColor = '#ea580c';
      categoryBadge = 'Obstacle vertical';
    }

    const enriched = {
      ...n,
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

    // Vérification des motifs d'exclusion (ordre logique)
    const maxFl = Number(maxLowerFl) || 5;
    if ((Number(n.lowerFl) || 0) > maxFl) {
      discarded.push({ ...enriched, discardReason: `Plancher au-dessus du plafond étudié (${n.floorText})` });
      return;
    }

    if (!isFirWide && n.geo && distanceKm !== null) {
      const limitKm = (Number(n.geo.radiusKm) || 0) + (Number(searchRadiusKm) || 10);
      if (distanceKm > limitKm) {
        discarded.push({
          ...enriched,
          discardReason: `Hors périmètre : à ${distanceKm.toLocaleString('fr-FR')} km (rayon NOTAM ${n.geo.radiusKm} km)`
        });
        return;
      }
    }

    if (isFirWide && !isExplicitDrone && !isRestrictedZone) {
      discarded.push({
        ...enriched,
        discardReason: 'Avis général de région FIR / procédure sans emprise locale drone'
      });
      return;
    }

    if (filterMode === 'strict_drone' && !isExplicitDrone) {
      discarded.push({
        ...enriched,
        discardReason: 'Non spécifique Drone (visible en mode « Tous dangers 0–150 m »)'
      });
      return;
    }

    if (filterMode !== 'strict_drone' && !isExplicitDrone && !isLowAltHazard) {
      discarded.push({
        ...enriched,
        discardReason: `Sujet radio / procédure IFR-VFR (${n.qCode || 'administratif'}) sans impact sol–150 m`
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
// 5. RENDU CARTOGRAPHIQUE LEAFLET DES CERCLES NOTAM & CONVERSION ZONE ROUGE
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

    const radiusMeters = Math.max(150, (Number(n.geo.radiusKm) || 0.5) * 1000);
    const circle = L.circle([n.geo.lat, n.geo.lng], {
      pane: 'notamPane',
      radius: radiusMeters,
      color: n.severityColor,
      weight: 2.5,
      dashArray: n.isUpcoming ? '6, 5' : null,
      fillColor: n.severityColor,
      fillOpacity: 0.16
    }).addTo(notamLayerGroup);

    circle.bindTooltip(
      `${escapeHtml(n.id)} · ${escapeHtml(n.categoryBadge)} (${escapeHtml(n.floorText)} → ${escapeHtml(n.ceilingText)})`,
      { sticky: true, className: 'ilot-map-tooltip' }
    );

    const canConvertRedZone = isAdmin() && !isNationalMasterView && (Number(n.geo.radiusKm) || 0) <= 25;
    const redZoneBtnHtml = canConvertRedZone
      ? `<button type="button" onclick="window.createRedDroneZoneFromNotamIndex(${idx})"
           class="w-full mt-1.5 px-2.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-white text-[11px] font-bold flex items-center justify-center gap-1.5 transition">
           <i class="fa-solid fa-ban"></i>
           <span>Créer une zone Statut rouge (UAS · 0 ha)</span>
         </button>`
      : '';

    const popupHtml = buildDraggablePopupHtml(
      `<i class="fa-solid fa-tower-broadcast text-amber-400"></i><span>${escapeHtml(n.id)} — ${escapeHtml(n.categoryBadge)}</span>`,
      `
        <div class="p-3 space-y-2 text-xs text-slate-700">
          <div class="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
            <span class="px-2 py-0.5 rounded font-bold text-white" style="background:${escapeHtml(n.severityColor)}">
              ${escapeHtml(n.floorText)} → ${escapeHtml(n.ceilingText)}
            </span>
            <span class="font-mono text-slate-500">Rayon : ${escapeHtml(String(n.geo.radiusKm))} km</span>
          </div>
          ${n.validFrom || n.validTo ? `<p class="text-[10px] font-mono text-slate-500">Validité : ${escapeHtml(n.validFrom || '—')} → ${escapeHtml(n.validTo || 'PERM')}</p>` : ''}
          ${n.schedule ? `<p class="text-[11px] font-semibold text-amber-800">Horaires : ${escapeHtml(n.schedule)}</p>` : ''}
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

window.createRedDroneZoneFromNotamIndex = function createRedDroneZoneFromNotamIndex(idx) {
  const list = window._lastPlottedNotamsList || [];
  const n = list[idx];
  if (!n?.geo || !isAdmin() || isNationalMasterView) return;

  const radiusKm = Math.max(0.15, Math.min(25, Number(n.geo.radiusKm) || 0.5));
  const circlePoly = turf.circle([n.geo.lng, n.geo.lat], radiusKm, { steps: 48, units: 'kilometers' });
  const simp = simplifyParcelGeometry(circlePoly.geometry);
  if (!simp) return;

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
    commune: n.location || '',
    cadastreRef: `${n.qCode || 'UAS'} (${n.floorText}-${n.ceilingText})`,
    surfaceHa: 0,
    culture: '',
    note: `${n.categoryBadge} — Validité : ${n.validFrom || ''} -> ${n.validTo || ''}\n${n.body || ''}`.trim(),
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
          <p>Ouvrez <strong>Autres NOTAM (Zone → Cylindre)</strong> en 1 clic ci-dessous, puis glissez le PDF généré ou collez les résultats pour trier vos NOTAM.</p>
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
      statusBox.innerHTML = `<i class="fa-solid fa-circle-info text-amber-600 mr-1"></i>Passerelle directe indisponible (${escapeHtml(err.message || 'utilisez le bloc SOFIA-Briefing ci-dessous')}).`;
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

  // 1. Aide à la saisie rapide pour notamsearcharea.html (Zone -> Cylindre)
  const sofia = formatGpsForSofiaBriefing(notamModalState.lat, notamModalState.lng, notamModalState.searchRadiusKm);
  if (sofiaBox) {
    sofiaBox.innerHTML = `
      <div class="space-y-2.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p class="text-[11px] font-extrabold text-slate-900">1. Ouvrir directement la page « Autres NOTAM » → onglet « Zone » → « Cylindre » :</p>
            <p class="text-[10px] text-slate-500">Cliquez sur chaque valeur bleue ci-dessous pour la copier en 1 clic dans l'ordre du formulaire SOFIA.</p>
          </div>
          <a href="${SOFIA_DIRECT_AREA_URL}" target="_blank" rel="noopener noreferrer"
            class="px-3 py-1.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-extrabold text-[11px] flex items-center gap-1.5 shadow-2xs shrink-0">
            <i class="fa-solid fa-arrow-up-right-from-square text-[10px]"></i>
            <span>Ouvrir SOFIA (Zone / Cylindre)</span>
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
          <button type="button" data-copy-val="${escapeHtml(sofia.sofiaLng)}" title="Cliquer pour copier la Longitude (avec les 3 chiffres degrés)"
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
        showToast(`Copié dans le presse-papiers : ${val}`, 'success', 2000);
      });
    });
  }

  // 2. État des boutons de filtre Point 1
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
    listEl.innerHTML = '<p class="text-center text-slate-400 italic py-5">Importez votre PDF SOFIA-Briefing (ou collez le texte des résultats) ci-dessous, ou cliquez sur « Charger en direct ».</p>';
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

  // Affichage transparent des NOTAM écartés (avec le motif exact pour chaque NOTAM)
  if (discardedWrap && discardedSummary && discardedList) {
    if (report.discarded.length > 0) {
      discardedWrap.classList.remove('hidden');
      discardedSummary.textContent = `Voir les ${report.discarded.length} NOTAM écartés automatiquement (hors zone, haute altitude ou avis généraux FIR)`;
      discardedList.innerHTML = report.discarded.map((d) => `
        <div class="rounded-lg bg-white border border-slate-200 p-2 space-y-0.5 text-[11px]">
          <div class="flex flex-wrap items-center justify-between gap-1">
            <span class="font-mono font-bold text-slate-700">${escapeHtml(d.id)} ${d.qCode ? `(${escapeHtml(d.qCode)})` : ''}</span>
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
        <p class="font-extrabold"><i class="fa-solid fa-shield-check text-emerald-600 mr-1"></i>Sur les ${report.total} NOTAM analysés, aucun ne signale ${isStrict ? 'd’activité Drone (QWU/UAS)' : 'de restriction ou danger 0–150 m'} sur votre secteur.</p>
        <p class="text-[11px] text-emerald-800">Vérifiez toujours les SUP AIP avec cartes (réseau RTBA) et l'aérodrome/hélistation voisin éventuel avant le vol.</p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = filtered.map((n, idx) => {
    const distInfo = n.isFirWide
      ? 'À vérifier dans le texte (sans rayon Q local)'
      : (n.distanceKm !== null ? `Centre à ${n.distanceKm.toLocaleString('fr-FR')} km (rayon ${n.geo?.radiusKm || '?'} km)` : 'Position locale');
    const canMakeRed = isAdmin() && !isNationalMasterView && n.geo && !n.isFirWide && (Number(n.geo.radiusKm) || 0) <= 25;

    return `
      <div class="rounded-xl border border-slate-200 bg-white p-3 shadow-2xs space-y-1.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="px-2 py-0.5 rounded text-[10px] font-extrabold text-white" style="background:${escapeHtml(n.severityColor)}">
              ${escapeHtml(n.categoryBadge)}
            </span>
            <strong class="font-mono text-slate-900">${escapeHtml(n.id)}</strong>
            ${n.qCode ? `<span class="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">${escapeHtml(n.qCode)}</span>` : ''}
            ${n.isUpcoming ? '<span class="px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 text-[10px] font-bold">À venir</span>' : ''}
          </div>
          <span class="text-[11px] font-extrabold text-slate-800">${escapeHtml(n.floorText)} → ${escapeHtml(n.ceilingText)}</span>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
          <span><i class="fa-solid fa-bullseye mr-1 text-slate-400"></i>${escapeHtml(distInfo)}</span>
          ${n.validFrom || n.validTo ? `<span class="font-mono text-[10px]">${escapeHtml(n.validFrom || '')} → ${escapeHtml(n.validTo || 'PERM')}</span>` : ''}
        </div>

        ${n.schedule ? `<p class="text-[11px] font-semibold text-amber-800"><i class="fa-regular fa-clock mr-1"></i>${escapeHtml(n.schedule)}</p>` : ''}
        <p class="text-[11px] text-slate-800 bg-slate-50 border border-slate-100 rounded-lg p-2 font-mono whitespace-pre-line">${escapeHtml(n.body)}</p>

        ${canMakeRed ? `
          <div class="flex justify-end pt-1">
            <button type="button" onclick="window.createRedDroneZoneFromNotamIndex(${idx})"
              class="px-2.5 py-1 rounded-lg border border-red-200 bg-red-50 hover:bg-red-600 text-red-700 hover:text-white text-[11px] font-bold transition">
              <i class="fa-solid fa-ban mr-1"></i>Convertir en zone Statut rouge (0 ha)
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
          <button type="button" data-help-topic="notam_drone" title="Fonctionnement du filtrage Q-code Drone & SOFIA" class="info-help-btn">i</button>
          <button type="button" data-close-modal="modal-notam-drone" class="w-8 h-8 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 flex items-center justify-center">
            <i class="fa-solid fa-xmark"></i>
          </button>
        </div>
      </div>

      <div class="p-5 overflow-y-auto space-y-3.5 text-xs flex-1">
        <!-- Réglages Rayon, Plancher & Appel Direct -->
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
              <option value="5" selected>Sol → 150 m (FL005 · Drone)</option>
              <option value="10">Sol → 300 m (FL010 · Relief)</option>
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

        <!-- Commutateur Point 1 : Activités Drones seules vs Tous dangers 0-150 m -->
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-1 bg-slate-100 p-1 rounded-xl border border-slate-200">
          <button type="button" id="btn-notam-mode-strict"
            class="py-2 px-3 rounded-lg text-slate-600 font-bold flex items-center justify-center gap-1.5 transition">
            <i class="fa-solid fa-helicopter"></i>
            <span>Activités Drones seules (QWU / UAS)</span>
          </button>
          <button type="button" id="btn-notam-mode-safety"
            class="py-2 px-3 rounded-lg bg-amber-500 text-slate-950 font-extrabold shadow-2xs flex items-center justify-center gap-1.5 transition">
            <i class="fa-solid fa-triangle-exclamation"></i>
            <span>Tous dangers 0–150 m (UAS + ZRT, tirs, grues…)</span>
          </button>
        </div>

        <div id="notam-api-status-bar" class="hidden"></div>

        <!-- Point 2 : Assistant SOFIA-Briefing (accès direct notamsearcharea.html + PDF / Texte) -->
        <details id="notam-sofia-details" open class="rounded-xl border border-sky-200 bg-sky-50/50 overflow-hidden">
          <summary class="px-3.5 py-2.5 cursor-pointer flex items-center justify-between font-extrabold text-sky-950 hover:bg-sky-100/60">
            <span class="flex items-center gap-2">
              <i class="fa-solid fa-compass text-sky-600"></i>
              <span>Assistant officiel SOFIA-Briefing (DGAC) — Saisie rapide Cylindre &amp; Analyseur PDF / Texte</span>
            </span>
            <i class="fa-solid fa-chevron-down accordion-chevron text-[11px] text-sky-600 transition-transform"></i>
          </summary>
          <div class="p-3.5 pt-2.5 border-t border-sky-200/80 space-y-3">
            <div id="notam-sofia-coords-bar" class="rounded-xl bg-white border border-sky-200 p-3"></div>

            <div class="rounded-xl bg-white border border-sky-200 p-3 space-y-2">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <span class="font-extrabold text-slate-900 text-[11px]">
                  2. Analyser les résultats obtenus sur SOFIA (PDF téléchargé ou Copier-Coller) :
                </span>
                <label class="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white font-bold text-[11px] cursor-pointer flex items-center gap-1.5">
                  <i class="fa-solid fa-file-pdf text-red-400"></i>
                  <span>Importer le PDF SOFIA (.pdf)</span>
                  <input id="notam-sofia-pdf-input" type="file" accept=".pdf,application/pdf" class="hidden" />
                </label>
              </div>

              <textarea id="notam-sofia-paste-input" rows="3"
                placeholder="Ou faites Ctrl+A puis Ctrl+C sur la page de résultats SOFIA-Briefing et collez le texte ici (Ctrl+V)…"
                class="w-full px-3 py-2 rounded-lg border border-slate-300 bg-slate-50 focus:bg-white font-mono text-[11px] outline-none focus:border-sky-600 resize-y"></textarea>

              <div class="flex items-center justify-between gap-2">
                <span class="text-[10px] text-slate-500">Filtre automatiquement les avis FIR généraux et trace les cercles sur la carte.</span>
                <button type="button" id="btn-notam-parse-sofia"
                  class="px-3.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-extrabold text-[11px] flex items-center gap-1.5 shrink-0">
                  <i class="fa-solid fa-filter"></i>
                  <span>Analyser le texte collé</span>
                </button>
              </div>
            </div>
          </div>
        </details>

        <!-- Résultats filtrés + Projection carte -->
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

        <!-- Accordéon de traçabilité des NOTAM écartés -->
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

  // Analyse d'un copier-coller texte SOFIA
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
      statusBox.innerHTML = `<i class="fa-solid fa-circle-check text-sky-600 mr-1"></i>Bulletin texte SOFIA analysé : <strong>${parsed.length} NOTAM</strong> détecté(s).`;
      statusBox.classList.remove('hidden');
    }
    renderNotamModalResults(true);
  });

  // Analyse directe d'un fichier .pdf SOFIA-Briefing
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
          <p>Cet outil décode les NOTAM autour de votre point GPS (en direct via Autorouter EAD, ou en déposant le PDF / texte issu de la page <strong>Autres NOTAM → Zone → Cylindre</strong> de SOFIA-Briefing) :</p>
          <ul class="list-disc pl-4 space-y-1">
            <li><strong>Activités Drones seules (<code>QWU</code> / UAS) :</strong> isole uniquement les autres opérations de drones publiées.</li>
            <li><strong>Tous dangers 0–150 m :</strong> retient également les zones réglementées ou interdites temporaires (<strong>ZRT / ZIT</strong>), exercices de tir, parachutages, ballons captifs et grues/obstacles débutant sous <code>FL005</code> (~150 m).</li>
            <li><strong>Traçabilité :</strong> les avis généraux couvrant toute la FIR (<code>999 NM</code>) sans rapport avec les drones sont rangés dans l'encadré dépliable <em>« Voir les NOTAM écartés »</em>.</li>
          </ul>
          <div class="rounded-xl bg-amber-50 border border-amber-300 p-3 text-amber-950 text-[11px]">
            <strong>Rappel DGAC :</strong> sur SOFIA-Briefing, la recherche par <em>Zone / Cylindre</em> ne remonte pas systématiquement les NOTAM locaux d'un aérodrome ou d'une hélistation (à vérifier par son code OACI si vous volez à proximité), ni les cartes des <strong>SUP AIP</strong> et créneaux <strong>RTBA</strong>.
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
