// =========================================================================
// CASDAR PROJECT — MODULE 06 : NOTAM DRONE PAR POINT GPS (ADMIN / MASTER)
// Mode 1 : Direct Edge Function (Autorouter / EAD) avec filtre Drone vs 0-150m
// Mode 2 : Secours & contrôle réglementaire SOFIA-Briefing (copie GPS + parseur)
// =========================================================================

const NOTAM_NM_TO_KM = 1.852;

const NOTAM_HAZARD_SUBJECTS = new Set([
  'WU', // Unmanned Aircraft (Drones)
  'RT', 'RP', 'RD', 'RA', // Zones réglementées / interdites / dangereuses temporaires (ZRT/ZIT)
  'WE', 'WM', 'WH', // Exercices, tirs, minage
  'WP', 'WA', 'WB', 'WZ', // Parachutage, meeting aérien, voltige, feux d'artifice
  'OB', 'OL' // Obstacles (grues, éoliennes) & feux d'obstacles
]);

const NOTAM_EXPLICIT_DRONE_RX = /\b(UAS|DRONES?|RPAS|AERONEFS?\s+SANS\s+EQUIPAGE|SANS\s+PILOTE|UNMANNED|TELEPILOT\w*|AERO\s*MODEL\w*)\b/i;
const NOTAM_LOW_ALT_HAZARD_RX = /\b(ZRT|ZIT|SUP\s*AIP|TIR\b|TIRS\b|SHOOTING|FIRING|PARACHUT\w*|HELI\w*|FEU\w*\s+DE\s+FORET|FIREFIGHT\w*|BALLON|CAPTIF|CRANE|GRUE|EOLIEN\w*|CABLE|TREUIL|VOLTIGE|AIR\s*DISPLAY)\b/i;

let notamLayerGroup = null;
let notamGpsPickActive = false;

let notamModalState = {
  lat: 43.2925,
  lng: 1.2264,
  label: '',
  sourceParcelId: null,
  searchRadiusKm: 10,
  maxLowerFl: 5, // FL005 ≈ 150 m
  filterMode: 'all_safety', // 'strict_drone' | 'all_safety'
  rawItems: [],
  sourceKind: 'none' // 'api' | 'sofia_paste' | 'none'
};

// =========================================================================
// 1. CONVERSION SOFIA-BRIEFING & PARSEUR LOCAL (OACI + COPIER-COLLER SOFIA)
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

  const radiusNm = Math.max(1, Math.min(50, Math.ceil((Number(radiusKm) || 10) / NOTAM_NM_TO_KM)));
  return {
    sofiaLat: toDmsPad(lat, 2, 'N', 'S'),
    sofiaLng: toDmsPad(lng, 3, 'E', 'W'),
    sofiaPair: `${toDmsPad(lat, 2, 'N', 'S')} ${toDmsPad(lng, 3, 'E', 'W')}`,
    radiusNm: String(radiusNm).padStart(2, '0'),
    fir: estimateFrenchFirClient(lat, lng),
    lowerFl: '000',
    upperFl: String(notamModalState.maxLowerFl || 5).padStart(3, '0')
  };
}

function parseQLineCoordsClient(coordBlock) {
  const m = String(coordBlock || '').trim().match(/^(\d{2})(\d{2})([NS])(\d{3})(\d{2})([EW])(\d{3})$/);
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

// Extrait un point DMS éventuel dans le corps E) si la ligne Q) est absente d'un copier-coller web SOFIA
function extractFallbackGeoFromBody(bodyText) {
  const m = String(bodyText || '').match(
    /(\d{2})(\d{2})(\d{2})?\s*([NS])\s*[-,/ ]*\s*(\d{3})(\d{2})(\d{2})?\s*([EW])/i
  );
  if (!m) return null;
  const lat = (parseInt(m[1], 10) + parseInt(m[2], 10) / 60 + (m[3] ? parseInt(m[3], 10) / 3600 : 0)) * (m[4].toUpperCase() === 'S' ? -1 : 1);
  const lng = (parseInt(m[5], 10) + parseInt(m[6], 10) / 60 + (m[7] ? parseInt(m[7], 10) / 3600 : 0)) * (m[8].toUpperCase() === 'W' ? -1 : 1);

  let radiusKm = 1.85; // 1 NM par défaut si non précisé
  const rMatch = String(bodyText || '').match(/(?:RAYON|RADIUS|R\s*=)\s*(\d+(?:[.,]\d+)?)\s*(NM|KM|M)\b/i);
  if (rMatch) {
    const val = parseFloat(rMatch[1].replace(',', '.')) || 1;
    const unit = rMatch[2].toUpperCase();
    if (unit === 'NM') radiusKm = val * NOTAM_NM_TO_KM;
    else if (unit === 'KM') radiusKm = val;
    else if (unit === 'M') radiusKm = Math.max(0.1, val / 1000);
  }

  return {
    lat: Math.round(lat * 100000) / 100000,
    lng: Math.round(lng * 100000) / 100000,
    radiusNm: Math.max(1, Math.round(radiusKm / NOTAM_NM_TO_KM)),
    radiusKm: Math.round(radiusKm * 100) / 100
  };
}

function parsePastedSofiaBulletin(rawPasteText) {
  const cleaned = String(rawPasteText || '').replace(/\r\n/g, '\n').trim();
  if (!cleaned) return [];

  // Découpage d'un bulletin multi-NOTAM (identifiants type LFFA-W1234/26, A0412/26, ou blocs Q))
  const chunks = cleaned
    .split(/(?=(?:LFFA-[A-Z]\d{4}\/\d{2}|\b[A-Z]\d{4}\/\d{2}\b\s*(?:NOTAM[NR]|Q\))))/g)
    .map((s) => s.trim())
    .filter((s) => s.length > 15);

  const blocks = chunks.length > 0 ? chunks : [cleaned];

  return blocks.map((blk, idx) => {
    const idMatch = blk.match(/\b([A-Z]\d{4}\/\d{2})\b/);
    const qMatch = blk.match(/Q\)\s*([A-Z]{4})\/(Q[A-Z]{4})\/([^/]*)\/([^/]*)\/([^/]*)\/(\d{3})\/(\d{3})\/([0-9]{4}[NS][0-9]{5}[EW]\d{3})/);

    const getField = (letter, nextPattern) => {
      const rx = new RegExp(`\\b${letter}\\)\\s*([\\s\\S]*?)(?=\\s+\\b(?:${nextPattern})\\)|$)`);
      const m = blk.match(rx);
      return m ? m[1].trim() : '';
    };

    const qCode = qMatch ? qMatch[2] : '';
    const subject2 = qCode.length >= 3 ? qCode.slice(1, 3) : '';
    const itemE = getField('E', 'F|G') || blk;
    const itemF = getField('F', 'G');
    const itemG = getField('G', 'Z');

    let lowerFl = qMatch ? parseInt(qMatch[6], 10) : 0;
    if (!qMatch && itemF) {
      const flMatch = itemF.match(/FL\s*(\d{2,3})/i);
      const ftMatch = itemF.match(/(\d{3,5})\s*FT/i);
      if (/SFC|SOL|GND/i.test(itemF)) lowerFl = 0;
      else if (flMatch) lowerFl = parseInt(flMatch[1], 10);
      else if (ftMatch) lowerFl = Math.floor(parseInt(ftMatch[1], 10) / 100);
    }

    const upperFl = qMatch ? parseInt(qMatch[7], 10) : 999;
    const geo = qMatch ? parseQLineCoordsClient(qMatch[8]) : extractFallbackGeoFromBody(itemE);

    return {
      id: idMatch ? idMatch[1] : `SOFIA-#${idx + 1}`,
      fir: qMatch ? qMatch[1] : (getField('A', 'B|C|D|E') || ''),
      qCode,
      subject2,
      lowerFl,
      upperFl,
      geo,
      location: getField('A', 'B|C|D|E'),
      validFrom: getField('B', 'C|D|E'),
      validTo: getField('C', 'D|E'),
      schedule: getField('D', 'E|F'),
      body: itemE,
      floorText: itemF || (lowerFl === 0 ? 'SFC' : `FL${String(lowerFl).padStart(3, '0')}`),
      ceilingText: itemG || (upperFl < 999 ? `FL${String(upperFl).padStart(3, '0')}` : '')
    };
  });
}

// Enrichissement, classification Drone / Danger 0-150m et filtrage par point GPS
function classifyAndFilterNotamItems(items) {
  const { lat, lng, searchRadiusKm, maxLowerFl, filterMode } = notamModalState;
  const targetPt = turf.point([Number(lng), Number(lat)]);
  const nowMs = Date.now();

  return (items || [])
    .map((n) => {
      const subject2 = String(n.subject2 || (n.qCode ? n.qCode.slice(1, 3) : '')).toUpperCase();
      const bodyStr = String(n.body || '');
      const isExplicitDrone = subject2 === 'WU' || NOTAM_EXPLICIT_DRONE_RX.test(bodyStr);
      const isRestrictedZone = ['RT', 'RP', 'RD', 'RA'].includes(subject2) || /\b(ZRT|ZIT|INTERDIT|PROHIBITED|RESTRICTED)\b/i.test(bodyStr);
      const isLowAltHazard = isRestrictedZone || NOTAM_HAZARD_SUBJECTS.has(subject2) || NOTAM_LOW_ALT_HAZARD_RX.test(bodyStr);

      let distanceKm = Number.isFinite(Number(n.distanceKm)) ? Number(n.distanceKm) : null;
      let isFirWide = Boolean(n.isFirWide);
      let intersects = true;

      if (n.geo) {
        if (n.geo.radiusNm >= 300) {
          isFirWide = true;
          intersects = isExplicitDrone; // Un NOTAM général FIR 999 NM n'est gardé que s'il traite explicitement de drones
        } else {
          if (distanceKm === null) {
            distanceKm = Math.round(
              turf.distance(targetPt, turf.point([n.geo.lng, n.geo.lat]), { units: 'kilometers' }) * 100
            ) / 100;
          }
          intersects = distanceKm <= (Number(n.geo.radiusKm || 0) + Number(searchRadiusKm || 10));
        }
      }

      let isUpcoming = false;
      if (n.validFrom && /^\d{4}-\d{2}-\d{2}T/.test(n.validFrom)) {
        isUpcoming = new Date(n.validFrom).getTime() > nowMs;
      }

      let severityColor = '#f59e0b'; // Ambre par défaut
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

      return {
        ...n,
        subject2,
        isExplicitDrone,
        isRestrictedZone,
        isLowAltHazard,
        isFirWide,
        isUpcoming,
        distanceKm,
        intersects,
        severityColor,
        categoryBadge
      };
    })
    .filter((n) => {
      if (!n.intersects) return false;
      if ((Number(n.lowerFl) || 0) > (Number(maxLowerFl) || 5)) return false;
      if (filterMode === 'strict_drone') return n.isExplicitDrone;
      return n.isExplicitDrone || n.isLowAltHazard;
    })
    .sort((a, b) => {
      if (a.isRestrictedZone !== b.isRestrictedZone) return a.isRestrictedZone ? -1 : 1;
      if (a.isExplicitDrone !== b.isExplicitDrone) return a.isExplicitDrone ? -1 : 1;
      return (a.distanceKm ?? 999) - (b.distanceKm ?? 999);
    });
}

// =========================================================================
// 2. RENDU CARTOGRAPHIQUE LEAFLET DES CERCLES NOTAM & CONVERSION ZONE ROUGE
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
  if (!notamLayerGroup || !map) return;
  notamLayerGroup.clearLayers();

  const toggleEl = document.getElementById('layer-toggle-notam');
  if (toggleEl) toggleEl.checked = true;
  if (!map.hasLayer(notamLayerGroup)) map.addLayer(notamLayerGroup);

  // Repère du point GPS interrogé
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
    surfaceHa: 0, // Toujours 0 ha pour les zones rouges drone
    culture: '',
    note: `${n.categoryBadge} — Validité : ${n.validFrom || ''} -> ${n.validTo || ''}\n${n.body || ''}`.trim(),
    checklist: { acces: false, obstacle: false, aero: true },
    applicant: null,
    geometry: simp
  };

  openIlotModalWithObject(draftParcel);
};

// =========================================================================
// 3. APPEL DIRECT EDGE FUNCTION & INTERFACE MODALE NOTAM DRONE
// =========================================================================
async function fetchNotamsFromEdgeFunction(forceRefresh = false) {
  if (!supabaseClient || !isAnyAdmin()) return;

  const statusBox = document.getElementById('notam-api-status-bar');
  const btnFetch = document.getElementById('btn-notam-fetch-live');
  if (btnFetch) btnFetch.disabled = true;
  if (statusBox) {
    statusBox.className = 'rounded-xl bg-slate-100 border border-slate-200 p-2.5 text-[11px] text-slate-700 flex items-center gap-2';
    statusBox.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin text-sky-600"></i><span>Interrogation de la passerelle Supabase (Autorouter / EUROCONTROL EAD)…</span>';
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
        statusBox.className = 'rounded-xl bg-amber-50 border border-amber-300 p-2.5 text-[11px] text-amber-950 space-y-1';
        statusBox.innerHTML = `
          <p class="font-extrabold"><i class="fa-solid fa-key text-amber-600 mr-1"></i>Passerelle directe en attente des clés Autorouter</p>
          <p>Utilisez ci-dessous l'assistant <strong>SOFIA-Briefing (DGAC)</strong> prêt à l'emploi en attendant l'enregistrement de <code>AUTOROUTER_CLIENT_ID</code> dans vos Secrets Supabase.</p>
        `;
      }
      const sofiaDet = document.getElementById('notam-sofia-details');
      if (sofiaDet) sofiaDet.open = true;
      return;
    }

    notamModalState.rawItems = Array.isArray(data.notams) ? data.notams : [];
    notamModalState.sourceKind = 'api';

    const firLabel = Array.isArray(data.firs) ? data.firs.join(' + ') : '';
    const cacheTime = data.cachedAt ? new Date(data.cachedAt).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '';

    if (statusBox) {
      statusBox.className = 'rounded-xl bg-emerald-50 border border-emerald-200 p-2.5 text-[11px] text-emerald-950 flex flex-wrap items-center justify-between gap-2';
      statusBox.innerHTML = `
        <span><i class="fa-solid fa-circle-check text-emerald-600 mr-1"></i>Flux européen <strong>${escapeHtml(firLabel)}</strong> synchronisé (cache ${escapeHtml(cacheTime)})</span>
        <button type="button" id="btn-notam-force-refresh" class="underline font-bold text-emerald-800 hover:text-emerald-600">Forcer MAJ</button>
      `;
      document.getElementById('btn-notam-force-refresh')?.addEventListener('click', () => fetchNotamsFromEdgeFunction(true));
    }

    renderNotamModalResults(true);
  } catch (err) {
    if (statusBox) {
      statusBox.className = 'rounded-xl bg-amber-50 border border-amber-300 p-2.5 text-[11px] text-amber-950';
      statusBox.innerHTML = `<i class="fa-solid fa-triangle-exclamation text-amber-600 mr-1"></i>Edge Function <code>notams-drone</code> non déployée ou indisponible (${escapeHtml(err.message || 'utilisez le mode SOFIA ci-dessous')}).`;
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
  if (!listEl) return;

  // Mise à jour de l'encadré Point 2 : Coordonnées SOFIA-Briefing pré-formatées
  const sofia = formatGpsForSofiaBriefing(notamModalState.lat, notamModalState.lng, notamModalState.searchRadiusKm);
  if (sofiaBox) {
    sofiaBox.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="space-y-0.5">
          <p class="text-[11px] font-extrabold text-slate-800">Paramètres prêts à coller dans SOFIA-Briefing (PIB Étroit / Zone) :</p>
          <p class="font-mono text-xs text-sky-900 font-bold">
            FIR : ${escapeHtml(sofia.fir)} · Centre : <span class="bg-sky-100 px-1.5 py-0.5 rounded">${escapeHtml(sofia.sofiaLat)}</span> <span class="bg-sky-100 px-1.5 py-0.5 rounded">${escapeHtml(sofia.sofiaLng)}</span> · Rayon : ${escapeHtml(sofia.radiusNm)} NM · FL${escapeHtml(sofia.lowerFl)} à FL${escapeHtml(sofia.upperFl)}
          </p>
        </div>
        <div class="flex items-center gap-1.5">
          <button type="button" id="btn-copy-sofia-coords"
            class="px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 text-slate-800 font-bold text-[11px] flex items-center gap-1">
            <i class="fa-regular fa-copy"></i><span>Copier centre</span>
          </button>
          <a href="https://sofia-briefing.aviation-civile.gouv.fr/" target="_blank" rel="noopener noreferrer"
            class="px-2.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-bold text-[11px] flex items-center gap-1">
            <i class="fa-solid fa-arrow-up-right-from-square text-[10px]"></i><span>SOFIA-Briefing</span>
          </a>
        </div>
      </div>
    `;
    document.getElementById('btn-copy-sofia-coords')?.addEventListener('click', () => {
      navigator.clipboard?.writeText(sofia.sofiaPair);
      showToast(`Coordonnées OACI copiées : ${sofia.sofiaPair}`, 'success', 2400);
    });
  }

  // Bascule visuelle Point 1 : Activités Drones seules vs Tous dangers 0-150 m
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
    if (countBadge) countBadge.textContent = 'En attente';
    listEl.innerHTML = '<p class="text-center text-slate-400 italic py-6">Cliquez sur « Charger les NOTAM en direct » ou collez un bulletin texte SOFIA-Briefing ci-dessous.</p>';
    return;
  }

  const filtered = classifyAndFilterNotamItems(notamModalState.rawItems);
  if (countBadge) countBadge.textContent = `${filtered.length} NOTAM retenu${filtered.length > 1 ? 's' : ''}`;

  if (autoPlotOnMap) {
    renderFilteredNotamsOnMap(filtered, false);
  }

  if (filtered.length === 0) {
    listEl.innerHTML = `
      <div class="rounded-xl bg-emerald-50 border border-emerald-200 p-4 text-center space-y-1 text-emerald-950">
        <p class="font-extrabold"><i class="fa-solid fa-shield-check text-emerald-600 mr-1"></i>Aucun NOTAM ${isStrict ? 'spécifique Drone (QWU/UAS)' : 'basse hauteur (0–150 m)'} détecté dans un rayon de ${notamModalState.searchRadiusKm} km.</p>
        <p class="text-[11px] text-emerald-800">Vérifiez toujours les SUP AIP avec cartes (réseau RTBA / ZRT) sur SOFIA-Briefing avant le vol.</p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = filtered.map((n, idx) => {
    const distInfo = n.isFirWide
      ? 'Portée générale FIR'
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
            ${n.isUpcoming ? '<span class="px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 text-[10px] font-bold">À venir (&lt;48h)</span>' : ''}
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
        <!-- Réglages Rayon, Plancher & Bascule Point 1 -->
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

        <!-- En-tête résultats + Projection carte -->
        <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
          <span id="notam-results-count" class="px-2.5 py-0.5 rounded-full bg-slate-200 text-slate-800 font-extrabold text-[11px]">En attente</span>
          <div class="flex items-center gap-1.5">
            <button type="button" id="btn-notam-plot-map"
              class="px-2.5 py-1 rounded-lg border border-slate-300 bg-white hover:bg-sky-50 text-slate-800 font-bold text-[11px] flex items-center gap-1">
              <i class="fa-regular fa-circle-dot text-red-600"></i>
              <span>Voir les cercles sur la carte</span>
            </button>
            <button type="button" id="btn-notam-clear-map"
              class="px-2.5 py-1 rounded-lg border border-slate-200 bg-slate-50 hover:bg-red-50 text-slate-600 hover:text-red-700 font-semibold text-[11px]">
              Effacer cercles
            </button>
          </div>
        </div>

        <div id="notam-results-list" class="space-y-2 max-h-64 overflow-y-auto pr-1"></div>

        <!-- Point 2 : Assistant de secours & vérification réglementaire SOFIA-Briefing (DGAC) -->
        <details id="notam-sofia-details" class="rounded-xl border border-sky-200 bg-sky-50/50 overflow-hidden">
          <summary class="px-3.5 py-2.5 cursor-pointer flex items-center justify-between font-extrabold text-sky-950 hover:bg-sky-100/60">
            <span class="flex items-center gap-2">
              <i class="fa-solid fa-compass text-sky-600"></i>
              <span>Secours &amp; Contrôle officiel SOFIA-Briefing (DGAC) — Coordonnées OACI &amp; Analyseur texte</span>
            </span>
            <i class="fa-solid fa-chevron-down accordion-chevron text-[11px] text-sky-600 transition-transform"></i>
          </summary>
          <div class="p-3.5 pt-2 border-t border-sky-200/80 space-y-2.5">
            <div id="notam-sofia-coords-bar" class="rounded-lg bg-white border border-sky-200 p-2.5"></div>
            <div class="space-y-1.5">
              <label for="notam-sofia-paste-input" class="block font-bold text-slate-700 text-[11px]">
                Collez ici un bulletin texte copié depuis SOFIA-Briefing pour filtrer et projeter ses cercles sur la carte :
              </label>
              <textarea id="notam-sofia-paste-input" rows="3"
                placeholder="Ex : Q) LFBB/QWUAW/IV/BO/W/000/004/4318N00114E003 A) LFBB B) ... E) ACTIVITE DRONE..."
                class="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white font-mono text-[11px] outline-none focus:border-sky-600 resize-y"></textarea>
              <div class="flex justify-end">
                <button type="button" id="btn-notam-parse-sofia"
                  class="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-bold text-[11px] flex items-center gap-1.5">
                  <i class="fa-solid fa-filter"></i>
                  <span>Filtrer et cartographier ce bulletin SOFIA</span>
                </button>
              </div>
            </div>
          </div>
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
      showToast('Collez au moins un message NOTAM issu de SOFIA-Briefing.', 'warning');
      return;
    }
    notamModalState.rawItems = parsed;
    notamModalState.sourceKind = 'sofia_paste';
    const statusBox = document.getElementById('notam-api-status-bar');
    if (statusBox) {
      statusBox.className = 'rounded-xl bg-sky-50 border border-sky-200 p-2 text-[11px] text-sky-900';
      statusBox.textContent = `${parsed.length} bloc(s) analysé(s) depuis le texte SOFIA-Briefing collé.`;
      statusBox.classList.remove('hidden');
    }
    renderNotamModalResults(true);
  });

  document.getElementById('btn-notam-plot-map')?.addEventListener('click', () => {
    const filtered = classifyAndFilterNotamItems(notamModalState.rawItems);
    const nPlotted = renderFilteredNotamsOnMap(filtered, true);
    closeModal('modal-notam-drone');
    showToast(`${nPlotted} cercle(s) NOTAM affiché(s) sur la carte.`, 'info', 3200);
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
// 4. POINTEUR CARTE, BOUTON FICHE ÎLOT, COUCHE & AIDE CONTEXTUELLE (ⓘ)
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
  // 1. Aide contextuelle ⓘ intégrée au dictionnaire INFO_HELP_TOPICS du Module 01
  if (typeof INFO_HELP_TOPICS === 'object') {
    INFO_HELP_TOPICS.notam_drone = {
      title: 'Filtrage des NOTAM Drone & vérification pré-vol',
      html: `
        <div class="space-y-2.5">
          <p>Cet outil interroge les NOTAM actifs ou prévus sous 48 h autour du point GPS sélectionné et décode la ligne aéronautique <code>Q)</code> OACI :</p>
          <ul class="list-disc pl-4 space-y-1">
            <li><strong>Activités Drones seules (<code>QWU</code> / UAS) :</strong> isole uniquement les avis signalant d'autres opérations de drones déclarées dans le secteur.</li>
            <li><strong>Tous dangers 0–150 m :</strong> ajoute l'ensemble des restrictions et dangers débutant sous <code>FL005</code> (~150 m) : zones réglementées temporaires (<strong>ZRT / ZIT</strong>, feux de forêt), tirs, parachutages, voltige, ballons captifs et grues/éoliennes non balisées.</li>
          </ul>
          <div class="rounded-xl bg-amber-50 border border-amber-300 p-3 text-amber-950 text-[11px]">
            <strong>Rappel réglementaire télépilote :</strong> un tri automatisé facilite le repérage parcellaire mais ne remplace pas la consultation officielle avant décollage sur <strong>SOFIA-Briefing</strong> ainsi que des <strong>SUP AIP avec cartes</strong> (notamment pour les créneaux d'activation du réseau militaire très basse altitude RTBA / SETBA).
          </div>
        </div>
      `
    };
  }

  ensureNotamMapPaneAndLayer();

  // 2. Carte de couche « Cercles NOTAM Drone » sous « Carte UAS (IGN / DGAC) »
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

  // 3. Bouton « NOTAM Drone (clic GPS) » dans Outils Équipe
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

  // 4. Bouton « Vérifier NOTAM Drone » dans la Fiche Îlot (au-dessus de Check-list terrain & drone)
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

      // Ajuster la marge si l'îlot est très étendu (ex. massif forestier)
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

  // 5. Interception propre du clic carte en mode pointeur NOTAM + touche Échap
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

  // Désactiver le pointeur NOTAM si un autre outil Admin est activé
  if (typeof setAdminTool === 'function' && !setAdminTool._notamWrapped) {
    const origSetAdminTool = setAdminTool;
    setAdminTool = function wrappedSetAdminTool(toolName) {
      if (toolName && notamGpsPickActive) setNotamGpsPickMode(false);
      return origSetAdminTool(toolName);
    };
    setAdminTool._notamWrapped = true;
  }

  // Synchroniser la visibilité à chaque changement de rôle ou de projet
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
