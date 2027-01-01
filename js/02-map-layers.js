// =========================================================================
// CASDAR PROJECT — MODULE 02 (PARTIE 1 / 2) : CARTE LEAFLET, FLUX IGN WMTS,
// MA POSITION GPS TERRAIN, DÉLÉGATION SÉCURISÉE SANS ONCLICK (A1),
// 3 MODES DE PÉRIMÈTRES, COUCHES INCENDIE & GESTIONNAIRE QGIS
// =========================================================================

const HOVER_FIXED_WEIGHT_PX = 3.5;
const openMapTooltipsSet = new Set();
const fireGeojsonUrlCache = new Map();
const qgisGeojsonUrlCache = new Map();

let activeHoveredParcelLayer = null;
let tooltipPointerCheckRaf = null;
let isApplyingProfilePrefs = false;
let autoFittedSessionProjectKey = null;
let explicitProjectFitUntil = 0;
let lastNationalPolygonMode = null;

// État du bouton terrain « Ma position GPS » (#btn-locate-me)
let userGpsWatchId = null;
let userGpsLayerGroup = null;
let userGpsLastLatLng = null;
let userGpsCenteredOnce = false;

const BASE_LAYER_PREF_DEFS = [
  { key: 'couloir', toggleId: 'layer-toggle-couloir', sliderId: 'layer-opacity-couloir', valId: 'layer-opacity-val-couloir', kind: 'couloir', defVisAgri: true, defVisForet: true, defPct: 85 },
  { key: 'fireOuter', toggleId: 'layer-toggle-fire-outer', sliderId: 'layer-opacity-fire-outer', valId: 'layer-opacity-val-fire-outer', kind: 'fireOuter', defVisAgri: false, defVisForet: true, defPct: 85 },
  { key: 'fireGrading', toggleId: 'layer-toggle-fire-grading', sliderId: 'layer-opacity-fire-grading', valId: 'layer-opacity-val-fire-grading', kind: 'fireGrading', defVisAgri: false, defVisForet: true, defPct: 70, adminOnly: true },
  { key: 'planign', toggleId: 'layer-toggle-planign', sliderId: 'layer-opacity-planign', valId: 'layer-opacity-val-planign', defVisAgri: true, defVisForet: true, defPct: 100 },
  { key: 'ortho', toggleId: 'layer-toggle-ortho', sliderId: 'layer-opacity-ortho', valId: 'layer-opacity-val-ortho', defVisAgri: false, defVisForet: false, defPct: 100 },
  { key: 'osm', toggleId: 'layer-toggle-osm', sliderId: 'layer-opacity-osm', valId: 'layer-opacity-val-osm', defVisAgri: false, defVisForet: false, defPct: 85 },
  { key: 'bdforet', toggleId: 'layer-toggle-bdforet', sliderId: 'layer-opacity-bdforet', valId: 'layer-opacity-val-bdforet', defVisAgri: false, defVisForet: true, defPct: 68 },
  { key: 'rpg', toggleId: 'layer-toggle-rpg', sliderId: 'layer-opacity-rpg', valId: 'layer-opacity-val-rpg', defVisAgri: false, defVisForet: false, defPct: 65 },
  { key: 'cadastre', toggleId: 'layer-toggle-cadastre', sliderId: 'layer-opacity-cadastre', valId: 'layer-opacity-val-cadastre', defVisAgri: false, defVisForet: false, defPct: 85 },
  { key: 'routes', toggleId: 'layer-toggle-routes', sliderId: 'layer-opacity-routes', valId: 'layer-opacity-val-routes', defVisAgri: false, defVisForet: false, defPct: 80 },
  { key: 'uas', toggleId: 'layer-toggle-uas', sliderId: 'layer-opacity-uas', valId: 'layer-opacity-val-uas', defVisAgri: false, defVisForet: false, defPct: 65, adminOnly: true },
  { key: 'notamSearch', toggleId: 'layer-toggle-notam-search', sliderId: 'layer-opacity-notam-search', valId: 'layer-opacity-val-notam-search', kind: 'notamSearch', defVisAgri: true, defVisForet: true, defPct: 85, adminOnly: true },
  { key: 'notam', toggleId: 'layer-toggle-notam', sliderId: 'layer-opacity-notam', valId: 'layer-opacity-val-notam', kind: 'notam', defVisAgri: true, defVisForet: true, defPct: 90, adminOnly: true }
];

const LAYER_SUBSECTION_IDS = [
  'layers-sec-parcelles',
  'qgis-layers-block',
  'layers-sec-ign',
  'layers-sec-drone'
];

// =========================================================================
// 1. CRÉATION DES FLUX WMTS IGN GÉOPLATEFORME & INITIALISATION LEAFLET
// =========================================================================
function createIgnWmtsLayer(layerName, options = {}) {
  const format = options.format || 'image/png';
  const style = encodeURIComponent(options.style || 'normal');
  const url =
    'https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0' +
    `&LAYER=${encodeURIComponent(layerName)}` +
    `&STYLE=${style}` +
    '&TILEMATRIXSET=PM&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}' +
    `&FORMAT=${encodeURIComponent(format)}`;

  return L.tileLayer(url, {
    minZoom: options.minZoom || 0,
    maxNativeZoom: options.maxNativeZoom || 18,
    maxZoom: 20,
    opacity: options.opacity !== undefined ? options.opacity : 1,
    pane: options.pane || 'tilePane',
    attribution: options.attribution || '&copy; IGN Géoplateforme',
    crossOrigin: true
  });
}

function scheduleBboxReload(delayMs = 280) {
  if (welcomePortalOpenOnBoot) return;
  if (isNationalMasterView && map && map.getZoom() < NATIONAL_VIEW_POLYGON_MIN_ZOOM) return;
  if (!isNationalMasterView && isAdmin() && adminAllParcelsLoaded) return;

  if (bboxReloadTimer) clearTimeout(bboxReloadTimer);
  bboxReloadTimer = setTimeout(() => {
    if (welcomePortalOpenOnBoot) return;
    if (isNationalMasterView && map && map.getZoom() < NATIONAL_VIEW_POLYGON_MIN_ZOOM) return;
    if (!isNationalMasterView && isAdmin() && adminAllParcelsLoaded) return;
    if (typeof loadParcelsInViewport === 'function') {
      loadParcelsInViewport();
    }
  }, delayMs);
}

// Limitation automatique de la taille des points « Recherche NOTAM » au dézoom
// & bascule automatique Points colorés <-> Polygones en Vue nationale Master
function syncMapZoomDependentClasses() {
  if (!map) return;
  const z = map.getZoom();
  const container = map.getContainer();
  if (container) {
    // Sous le zoom 9 : point central + étiquette 2 lignes (Nom + Date) masqués
    container.classList.toggle('zoom-hide-notam-pins', z < 9);
    // Zooms 9 et 10 : pastille compacte (7px) pour ne pas grossir au dézoom
    container.classList.toggle('zoom-compact-notam-pins', z >= 9 && z <= 10);
    // Étiquette 2 lignes masquée sous le zoom 10 pour éviter tout chevauchement régional
    container.classList.toggle('zoom-hide-notam-labels', z < 10);
  }

  if (isNationalMasterView) {
    const showPolygonsNow = z >= NATIONAL_VIEW_POLYGON_MIN_ZOOM;
    if (lastNationalPolygonMode !== null && lastNationalPolygonMode !== showPolygonsNow) {
      lastNationalPolygonMode = showPolygonsNow;
      if (showPolygonsNow) {
        scheduleBboxReload(80);
      } else if (typeof renderParcelsOnMapAndList === 'function') {
        renderParcelsOnMapAndList();
      }
    } else {
      lastNationalPolygonMode = showPolygonsNow;
    }
  } else {
    lastNationalPolygonMode = null;
  }
}

function setNotamSearchLayerOpacity(ratio) {
  if (!map) return;
  const pane = map.getPane('notamSearchPane');
  if (pane) pane.style.opacity = String(Math.max(0, Math.min(1, Number(ratio) || 0)));
}

function setNotamResultsLayerOpacity(ratio) {
  if (!map) return;
  const pane = map.getPane('notamPane');
  if (pane) pane.style.opacity = String(Math.max(0, Math.min(1, Number(ratio) || 0)));
}

function initMap() {
  if (map) return;

  map = L.map('map', {
    zoomControl: false,
    maxZoom: 20,
    minZoom: 5,
    preferCanvas: false
  });

  L.control.zoom({ position: 'bottomright' }).addTo(map);
  L.control.scale({ position: 'bottomleft', imperial: false, metric: true }).addTo(map);

  // Hiérarchie des panes non interactifs (fonds et référentiels)
  const nonInteractivePanes = [
    ['basemapOrthoPane', 201],
    ['basemapPlanPane', 202],
    ['basemapOsmPane', 203],
    ['overlayBdForetPane', 305],
    ['overlayRpgPane', 310],
    ['overlayQgisTilesPane', 315],
    ['overlayRoutesPane', 320],
    ['overlayUasPane', 325],
    ['overlayCadastrePane', 335],
    ['couloirPane', 350],
    ['fireOuterPane', 365]
  ];
  nonInteractivePanes.forEach(([name, z]) => {
    const pane = map.createPane(name);
    pane.style.zIndex = String(z);
    pane.style.pointerEvents = 'none';
  });

  // Panes vectoriels contextuels (sévérité incendie, Drone NOTAM & vecteurs QGIS)
  map.createPane('fireGradingPane').style.zIndex = '360';
  map.createPane('notamSearchPane').style.zIndex = '367';
  map.createPane('notamPane').style.zIndex = '368';
  map.createPane('qgisVectorPane').style.zIndex = '370';

  // 3 panes parcellaires métier + points Vue nationale Master + sélection, mesure & GPS terrain
  map.createPane('prospectionPane').style.zIndex = '410';
  map.createPane('interdictionPane').style.zIndex = '420';
  map.createPane('adhesionPane').style.zIndex = '430';
  map.createPane('nationalPointsPane').style.zIndex = '435';
  map.createPane('selectionPane').style.zIndex = '455';
  map.createPane('measurePane').style.zIndex = '465';
  map.createPane('userGpsPane').style.zIndex = '475';

  // Couches rasters IGN & OpenStreetMap
  mapLayers.ortho = createIgnWmtsLayer('ORTHOIMAGERY.ORTHOPHOTOS', {
    format: 'image/jpeg',
    style: 'normal',
    maxNativeZoom: 19,
    opacity: 1,
    pane: 'basemapOrthoPane',
    attribution: '&copy; IGN Orthophotos'
  });

  mapLayers.planign = createIgnWmtsLayer('GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2', {
    format: 'image/png',
    style: 'normal',
    maxNativeZoom: 18,
    opacity: 1,
    pane: 'basemapPlanPane',
    attribution: '&copy; IGN Plan v2'
  });

  mapLayers.osm = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxNativeZoom: 19,
    maxZoom: 20,
    opacity: 0.85,
    pane: 'basemapOsmPane',
    attribution: '&copy; OpenStreetMap'
  });

  mapLayers.bdforet = createIgnWmtsLayer('LANDCOVER.FORESTINVENTORY.V2', {
    format: 'image/png',
    style: 'normal',
    maxNativeZoom: 16,
    opacity: 0.68,
    pane: 'overlayBdForetPane',
    attribution: '&copy; IGN BD Forêt® v2'
  });

  mapLayers.rpg = createIgnWmtsLayer('LANDUSE.AGRICULTURE.LATEST', {
    format: 'image/png',
    style: 'normal',
    maxNativeZoom: 16,
    opacity: 0.65,
    pane: 'overlayRpgPane',
    attribution: '&copy; IGN RPG'
  });

  mapLayers.cadastre = createIgnWmtsLayer('CADASTRALPARCELS.PARCELLAIRE_EXPRESS', {
    format: 'image/png',
    style: 'PCI vecteur',
    minZoom: 13,
    maxNativeZoom: 19,
    opacity: 0.85,
    pane: 'overlayCadastrePane',
    attribution: '&copy; IGN Cadastre'
  });

  mapLayers.routes = createIgnWmtsLayer('TRANSPORTNETWORKS.ROADS', {
    format: 'image/png',
    style: 'normal',
    maxNativeZoom: 18,
    opacity: 0.80,
    pane: 'overlayRoutesPane',
    attribution: '&copy; IGN Routes'
  });

  mapLayers.uas = createIgnWmtsLayer('TRANSPORTS.DRONES.RESTRICTIONS', {
    format: 'image/png',
    style: 'normal',
    maxNativeZoom: 16,
    opacity: 0.65,
    pane: 'overlayUasPane',
    attribution: '&copy; IGN / DGAC UAS'
  });

  // Groupes vectoriels périmètre, incendie & couches Drone NOTAM
  couloirLayerGroup = L.layerGroup();
  fireOuterLayerGroup = L.layerGroup();
  fireGradingLayerGroup = L.layerGroup();
  notamSearchLayerGroup = L.featureGroup([], { pane: 'notamSearchPane' });
  window.casdarNotamResultsGroup = window.casdarNotamResultsGroup || L.featureGroup([], { pane: 'notamPane' });

  mapLayers.couloir = couloirLayerGroup;
  mapLayers.fireOuter = fireOuterLayerGroup;
  mapLayers.fireGrading = fireGradingLayerGroup;
  mapLayers.notamSearch = notamSearchLayerGroup;
  mapLayers.notam = window.casdarNotamResultsGroup;

  // Groupes parcellaires, Vue nationale (Canvas), outils & suivi GPS terrain
  prospectionLayerGroup = L.featureGroup([], { pane: 'prospectionPane' }).addTo(map);
  interdictionLayerGroup = L.featureGroup([], { pane: 'interdictionPane' }).addTo(map);
  adhesionLayerGroup = L.featureGroup([], { pane: 'adhesionPane' }).addTo(map);

  nationalCanvasRenderer = L.canvas({ pane: 'nationalPointsPane', padding: 0.5 });
  nationalPointsLayerGroup = L.layerGroup().addTo(map);

  selectionLayerGroup = L.featureGroup([], { pane: 'selectionPane' }).addTo(map);
  searchHighlightLayerGroup = L.featureGroup([], { pane: 'selectionPane' }).addTo(map);
  gpsTargetLayerGroup = L.featureGroup([], { pane: 'selectionPane' }).addTo(map);
  measureLayerGroup = L.featureGroup([], { pane: 'measurePane' }).addTo(map);
  userGpsLayerGroup = L.featureGroup([], { pane: 'userGpsPane' }).addTo(map);

  // Fonds par défaut au démarrage
  mapLayers.planign.addTo(map);
  mapLayers.couloir.addTo(map);
  map.setView([46.2, 2.3], 6);
  syncMapZoomDependentClasses();

  map.on('popupopen', (e) => {
    if (e && e.popup) makePopupDraggable(e.popup);
  });

  map.on('moveend', () => scheduleBboxReload(280));
  map.on('zoomend', () => {
    syncMapZoomDependentClasses();
    scheduleBboxReload(280);
  });
  map.on('click', handleGlobalMapClick);
  map.on('mousemove', handleGlobalMapMouseMove);
  map.on('dblclick', handleGlobalMapDblClick);

  initParcelHoverAndTooltipGuardian();
  initDelegatedMapActions();
  initUserGpsLocateButton();
  bindLayerControls();
  bindQuickZooms();
  applyFamilyPanesOpacity();
  syncInteractivePanesPointerEvents();
}

// =========================================================================
// 2. SURBRILLANCE FIXE (3.5 PX) & GARDIEN ANTI-ÉTIQUETTES FANTÔMES
// =========================================================================
function closeTooltipOnLayerTree(layer) {
  if (!layer) return;
  try { layer.closeTooltip?.(); } catch (_) { /* ignore */ }
  if (layer._eventParents && typeof layer._eventParents === 'object') {
    Object.values(layer._eventParents).forEach((parent) => {
      try { parent?.closeTooltip?.(); } catch (_) { /* ignore */ }
    });
  }
}

function resetHoveredLayerStyle(layer) {
  if (!layer) return;
  layer._isHovered = false;
  const el = typeof layer.getElement === 'function' ? layer.getElement() : null;
  if (el) el.classList.remove('casdar-parcel-hovered');
  if (layer._casdarBaseStyle && currentTool !== 'merge') {
    try { layer.setStyle(layer._casdarBaseStyle); } catch (_) { /* ignore */ }
  }
}

function doesDomNodeBelongToSource(domNode, source) {
  if (!domNode || !source) return false;
  if (source._path === domNode || source._icon === domNode) return true;
  if (source._icon && typeof source._icon.contains === 'function' && source._icon.contains(domNode)) return true;
  if (typeof source.eachLayer === 'function') {
    let found = false;
    source.eachLayer((child) => {
      if (!found && doesDomNodeBelongToSource(domNode, child)) found = true;
    });
    return found;
  }
  return false;
}

window.purgeStuckMapTooltips = function purgeStuckMapTooltips() {
  if (activeHoveredParcelLayer) {
    closeTooltipOnLayerTree(activeHoveredParcelLayer);
    resetHoveredLayerStyle(activeHoveredParcelLayer);
    activeHoveredParcelLayer = null;
  }
  if (map) {
    Array.from(openMapTooltipsSet).forEach((tt) => {
      try { map.closeTooltip(tt); } catch (_) { /* ignore */ }
    });
  }
  openMapTooltipsSet.clear();

  [prospectionLayerGroup, interdictionLayerGroup, adhesionLayerGroup, selectionLayerGroup].forEach((fg) => {
    if (!fg || typeof fg.eachLayer !== 'function') return;
    fg.eachLayer((l) => closeTooltipOnLayerTree(l));
  });

  const tpPane = map ? map.getPane('tooltipPane') : null;
  if (tpPane) {
    tpPane.querySelectorAll('.ilot-map-tooltip').forEach((node) => node.remove());
  }
};

function attachHoverHighlightToLayer(layer) {
  if (!layer) return;
  if (typeof layer.eachLayer === 'function') {
    layer.eachLayer((child) => attachHoverHighlightToLayer(child));
    return;
  }
  if (typeof layer.setStyle !== 'function') return;

  if (layer._casdarOverFn) layer.off('mouseover', layer._casdarOverFn);
  if (layer._casdarOutFn) layer.off('mouseout', layer._casdarOutFn);

  const curCol = String(layer.options.color || '').toLowerCase();
  const curWeight = Number(layer.options.weight) || 2;
  if (!layer._casdarBaseStyle || (curCol !== '#ffffff' && curWeight <= 3)) {
    layer._casdarBaseStyle = {
      color: layer.options.color,
      weight: curWeight <= 3 ? curWeight : 2,
      opacity: layer.options.opacity ?? 1,
      fillOpacity: layer.options.fillOpacity ?? 0.52,
      dashArray: layer.options.dashArray || null
    };
  }

  layer._casdarOverFn = () => {
    if (activeHoveredParcelLayer && activeHoveredParcelLayer !== layer) {
      closeTooltipOnLayerTree(activeHoveredParcelLayer);
      resetHoveredLayerStyle(activeHoveredParcelLayer);
    }
    if (
      !layer._isHovered &&
      String(layer.options.color || '').toLowerCase() !== '#ffffff' &&
      (Number(layer.options.weight) || 2) <= 3
    ) {
      layer._casdarBaseStyle = {
        color: layer.options.color,
        weight: Number(layer.options.weight) || 2,
        opacity: layer.options.opacity ?? 1,
        fillOpacity: layer.options.fillOpacity ?? 0.52,
        dashArray: layer.options.dashArray || null
      };
    }

    activeHoveredParcelLayer = layer;
    layer._isHovered = true;
    const base = layer._casdarBaseStyle || { fillOpacity: 0.52 };
    layer.setStyle({
      color: '#ffffff',
      weight: HOVER_FIXED_WEIGHT_PX,
      opacity: 1,
      fillOpacity: Math.min(0.85, (Number(base.fillOpacity) || 0.52) + 0.15)
    });
    const el = typeof layer.getElement === 'function' ? layer.getElement() : null;
    if (el) el.classList.add('casdar-parcel-hovered');
    if (typeof layer.bringToFront === 'function') {
      try { layer.bringToFront(); } catch (_) { /* ignore */ }
    }
  };

  layer._casdarOutFn = () => {
    closeTooltipOnLayerTree(layer);
    resetHoveredLayerStyle(layer);
    if (activeHoveredParcelLayer === layer) activeHoveredParcelLayer = null;
  };

  layer.on('mouseover', layer._casdarOverFn);
  layer.on('mouseout', layer._casdarOutFn);
  layer.on('click', layer._casdarOutFn);
  layer.on('remove', layer._casdarOutFn);
}

window.attachHoverHighlightToLayer = attachHoverHighlightToLayer;

function initParcelHoverAndTooltipGuardian() {
  if (!map) return;

  [prospectionLayerGroup, interdictionLayerGroup, adhesionLayerGroup].forEach((fg) => {
    if (!fg || fg._casdarHoverGroupBound) return;
    fg._casdarHoverGroupBound = true;
    fg.on('layeradd', (ev) => attachHoverHighlightToLayer(ev.layer));
  });

  map.on('tooltipopen', (e) => {
    const tt = e?.tooltip;
    if (!tt) return;
    Array.from(openMapTooltipsSet).forEach((other) => {
      if (other !== tt) {
        try { map.closeTooltip(other); } catch (_) { /* ignore */ }
        openMapTooltipsSet.delete(other);
      }
    });
    openMapTooltipsSet.add(tt);
  });

  map.on('tooltipclose', (e) => {
    if (e?.tooltip) openMapTooltipsSet.delete(e.tooltip);
  });

  map.on('popupopen zoomstart dragstart movestart', window.purgeStuckMapTooltips);

  const mapEl = map.getContainer();
  mapEl?.addEventListener('mouseleave', window.purgeStuckMapTooltips);
  window.addEventListener('blur', window.purgeStuckMapTooltips);

  document.addEventListener('pointermove', (ev) => {
    if (openMapTooltipsSet.size === 0 && !activeHoveredParcelLayer) return;
    if (tooltipPointerCheckRaf) return;

    const target = ev.target;
    tooltipPointerCheckRaf = requestAnimationFrame(() => {
      tooltipPointerCheckRaf = null;
      if (!target || !mapEl || !mapEl.contains(target)) {
        window.purgeStuckMapTooltips();
        return;
      }
      if (target.closest?.('.leaflet-popup, .leaflet-control, #btn-locate-me, #measure-toolbar, #adh-floating-declare-box, #presentation-banner')) {
        window.purgeStuckMapTooltips();
        return;
      }
      const interactiveEl = target.classList?.contains('leaflet-interactive')
        ? target
        : target.closest?.('.leaflet-interactive');

      if (!interactiveEl) {
        window.purgeStuckMapTooltips();
        return;
      }
      if (activeHoveredParcelLayer && activeHoveredParcelLayer._path && activeHoveredParcelLayer._path !== interactiveEl) {
        closeTooltipOnLayerTree(activeHoveredParcelLayer);
        resetHoveredLayerStyle(activeHoveredParcelLayer);
        activeHoveredParcelLayer = null;
      }
      Array.from(openMapTooltipsSet).forEach((tt) => {
        if (tt._source && !doesDomNodeBelongToSource(interactiveEl, tt._source)) {
          try { map.closeTooltip(tt); } catch (_) { /* ignore */ }
          openMapTooltipsSet.delete(tt);
        }
      });
    });
  }, { passive: true });
}

// =========================================================================
// 3. POPUPS DÉPLAÇABLES, DÉLÉGATION DATA-MAP-ACTION (A1), BOUTON « MA POSITION
//    GPS » TERRAIN & GESTION DES PANES TRAVERSANTS
// =========================================================================

// Écouteur délégué en phase de capture (traverse L.DomEvent.disableClickPropagation des popups Leaflet)
function initDelegatedMapActions() {
  if (document._casdarMapActionsBound) return;
  document._casdarMapActionsBound = true;

  document.addEventListener('click', (ev) => {
    const btn = ev.target?.closest?.('[data-map-action]');
    if (!btn) return;

    const action = btn.getAttribute('data-map-action');
    if (!action) return;

    ev.preventDefault();
    ev.stopPropagation();

    if (action === 'clear-gps-target') {
      window.clearGpsTargetMarker();
    } else if (action === 'stop-user-gps') {
      window.stopUserGpsTracking(true);
    } else if (action === 'clear-search-highlight') {
      window.clearSearchHighlight();
    } else if (action === 'inspect-point') {
      const lat = parseFloat(btn.getAttribute('data-lat') || '');
      const lng = parseFloat(btn.getAttribute('data-lng') || '');
      if (Number.isFinite(lat) && Number.isFinite(lng) && typeof window.handleInspectRpgClick === 'function') {
        window.handleInspectRpgClick({ lat, lng });
      }
    } else if (action === 'select-searched-cadastre') {
      const cadKey = btn.getAttribute('data-cad-key') || '';
      if (cadKey && typeof window.selectSearchedCadastreParcel === 'function') {
        window.selectSearchedCadastreParcel(cadKey);
      }
    } else if (action === 'inspect-searched-cadastre') {
      const cadKey = btn.getAttribute('data-cad-key') || '';
      if (cadKey && typeof window.inspectRpgForSearchedCadastre === 'function') {
        window.inspectRpgForSearchedCadastre(cadKey);
      }
    } else if (action === 'open-auth-adherent') {
      if (typeof window.openAuthModal === 'function') {
        window.openAuthModal('adherent', 'login');
      }
    }
  }, true);
}

function buildDraggablePopupHtml(titleHtml, bodyHtml) {
  return `
    <div class="select-text">
      <div class="popup-drag-handle" title="Maintenir et glisser pour déplacer cette info-bulle">
        <i class="fa-solid fa-grip-vertical drag-grip"></i>
        <div class="flex items-center gap-1.5 truncate">${titleHtml}</div>
      </div>
      ${bodyHtml}
    </div>
  `;
}

function makePopupDraggable(popup) {
  if (!popup || !map) return;
  const container = popup.getElement();
  if (!container) return;

  L.DomEvent.disableClickPropagation(container);
  L.DomEvent.disableScrollPropagation(container);

  const contentNode = container.querySelector('.leaflet-popup-content');
  if (contentNode && !contentNode.querySelector('.popup-drag-handle')) {
    const wrapperDiv = document.createElement('div');
    wrapperDiv.className = 'popup-drag-handle';
    wrapperDiv.title = 'Maintenir et glisser pour déplacer cette info-bulle';
    wrapperDiv.innerHTML = '<i class="fa-solid fa-grip-vertical drag-grip"></i><span class="truncate">Informations</span>';
    contentNode.insertBefore(wrapperDiv, contentNode.firstChild);
  }

  const handle = container.querySelector('.popup-drag-handle');
  if (!handle || handle._casdarDragBound) return;
  handle._casdarDragBound = true;

  if (!popup._casdarPositionPatched && typeof popup._updatePosition === 'function') {
    const origUpdatePosition = popup._updatePosition.bind(popup);
    popup._customDragOffset = popup._customDragOffset || L.point(0, 0);
    popup._updatePosition = function patchedPopupUpdatePosition() {
      origUpdatePosition();
      if (this._container && this._customDragOffset && (this._customDragOffset.x !== 0 || this._customDragOffset.y !== 0)) {
        const basePos = L.DomUtil.getPosition(this._container) || L.point(0, 0);
        L.DomUtil.setPosition(this._container, basePos.add(this._customDragOffset));
      }
    };
    popup._casdarPositionPatched = true;
  }

  L.DomEvent.on(handle, 'mousedown touchstart dblclick click', (ev) => {
    L.DomEvent.stopPropagation(ev);
  });

  handle.addEventListener('pointerdown', (ev) => {
    if (ev.button !== undefined && ev.button !== 0) return;
    if (ev.target && ev.target.closest('button, a, input, select, textarea')) return;

    ev.preventDefault();
    ev.stopPropagation();

    const wasMapDragging = map.dragging && map.dragging.enabled();
    if (wasMapDragging) map.dragging.disable();

    const startClientX = ev.clientX;
    const startClientY = ev.clientY;
    const startContainerPos = L.DomUtil.getPosition(container) || L.point(0, 0);
    const startOffset = popup._customDragOffset ? L.point(popup._customDragOffset.x, popup._customDragOffset.y) : L.point(0, 0);

    container.classList.add('popup-detached');
    if (handle.setPointerCapture) {
      try { handle.setPointerCapture(ev.pointerId); } catch (_) { /* ignore */ }
    }

    const onPointerMove = (moveEv) => {
      moveEv.preventDefault();
      moveEv.stopPropagation();
      const dx = moveEv.clientX - startClientX;
      const dy = moveEv.clientY - startClientY;
      L.DomUtil.setPosition(container, L.point(startContainerPos.x + dx, startContainerPos.y + dy));
      popup._customDragOffset = L.point(startOffset.x + dx, startOffset.y + dy);
    };

    const onPointerUp = (upEv) => {
      upEv.stopPropagation();
      window.removeEventListener('pointermove', onPointerMove, true);
      window.removeEventListener('pointerup', onPointerUp, true);
      window.removeEventListener('pointercancel', onPointerUp, true);
      if (handle.releasePointerCapture) {
        try { handle.releasePointerCapture(ev.pointerId); } catch (_) { /* ignore */ }
      }
      if (wasMapDragging && map.dragging) map.dragging.enable();
    };

    window.addEventListener('pointermove', onPointerMove, true);
    window.addEventListener('pointerup', onPointerUp, true);
    window.addEventListener('pointercancel', onPointerUp, true);
  });
}

function placeGpsTargetMarker(gpsParams) {
  if (!map || !gpsTargetLayerGroup || !gpsParams) return;
  gpsTargetLayerGroup.clearLayers();

  const lat = Number(gpsParams.lat);
  const lng = Number(gpsParams.lng);
  const z = Number(gpsParams.z) || 17;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

  map.setView([lat, lng], z);
  const marker = L.circleMarker([lat, lng], {
    pane: 'selectionPane',
    radius: 9,
    color: '#ffffff',
    weight: 2.5,
    fillColor: '#10b981',
    fillOpacity: 0.95
  }).addTo(gpsTargetLayerGroup);

  const gmapsUrl = `https://www.google.com/maps/search/?api=1&query=${lat.toFixed(6)},${lng.toFixed(6)}`;
  const popupHtml = buildDraggablePopupHtml(
    '<i class="fa-solid fa-location-crosshairs text-emerald-400"></i><span>Point GPS de la parcelle</span>',
    `
      <div class="p-3 space-y-2 text-xs text-slate-700">
        <p class="font-mono text-[11px] bg-slate-100 px-2 py-1 rounded border border-slate-200 text-slate-800">
          Lat : ${lat.toFixed(5)} · Lng : ${lng.toFixed(5)}
        </p>
        <div class="flex items-center gap-1.5">
          <a href="${escapeHtml(gmapsUrl)}" target="_blank" rel="noopener noreferrer"
            class="btn-gmaps-target flex-1 py-1.5 px-2.5">
            <i class="fa-solid fa-location-crosshairs text-sky-600"></i>
            <span>Google Maps</span>
          </a>
          <button type="button" data-map-action="clear-gps-target"
            class="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white text-[11px] font-semibold transition">
            Effacer
          </button>
        </div>
      </div>
    `
  );
  marker.bindPopup(popupHtml).openPopup();
}

window.clearGpsTargetMarker = function clearGpsTargetMarker() {
  gpsTargetLayerGroup?.clearLayers();
  map?.closePopup();
};

// --- Bouton terrain « Ma position GPS » (#btn-locate-me) en suivi temps réel ---
window.stopUserGpsTracking = function stopUserGpsTracking(showNotice = false) {
  if (userGpsWatchId !== null && navigator.geolocation) {
    try { navigator.geolocation.clearWatch(userGpsWatchId); } catch (_) { /* ignore */ }
  }
  userGpsWatchId = null;
  userGpsLastLatLng = null;
  userGpsCenteredOnce = false;
  userGpsLayerGroup?.clearLayers();

  const btn = document.getElementById('btn-locate-me');
  btn?.classList.remove('is-active', 'is-locating');
  map?.closePopup();

  if (showNotice) {
    showToast('Suivi GPS désactivé.', 'info', 2200);
  }
};

function renderUserGpsPosition(pos) {
  if (!map || !userGpsLayerGroup || !pos?.coords) return;
  const lat = Number(pos.coords.latitude);
  const lng = Number(pos.coords.longitude);
  const acc = Math.max(4, Math.round(Number(pos.coords.accuracy) || 15));
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

  const btn = document.getElementById('btn-locate-me');
  btn?.classList.remove('is-locating');
  btn?.classList.add('is-active');

  userGpsLastLatLng = L.latLng(lat, lng);
  userGpsLayerGroup.clearLayers();

  if (acc <= 2500) {
    L.circle([lat, lng], {
      pane: 'userGpsPane',
      interactive: false,
      radius: acc,
      color: '#0284c7',
      weight: 1.4,
      opacity: 0.55,
      fillColor: '#38bdf8',
      fillOpacity: 0.12
    }).addTo(userGpsLayerGroup);
  }

  const dotMarker = L.marker([lat, lng], {
    pane: 'userGpsPane',
    icon: L.divIcon({
      className: 'user-gps-dot',
      iconSize: [16, 16]
    })
  }).addTo(userGpsLayerGroup);

  const gmapsUrl = `https://www.google.com/maps/search/?api=1&query=${lat.toFixed(6)},${lng.toFixed(6)}`;
  const popupHtml = buildDraggablePopupHtml(
    '<i class="fa-solid fa-location-crosshairs text-sky-400"></i><span>Ma position GPS terrain</span>',
    `
      <div class="p-3 space-y-2 text-xs text-slate-700">
        <div class="flex items-center justify-between gap-2">
          <span class="font-mono text-[11px] text-slate-800">${lat.toFixed(5)}, ${lng.toFixed(5)}</span>
          <span class="px-1.5 py-0.5 rounded bg-sky-100 text-sky-900 font-bold text-[10px]">± ${acc.toLocaleString('fr-FR')} m</span>
        </div>
        <div class="flex items-center gap-1.5">
          <a href="${escapeHtml(gmapsUrl)}" target="_blank" rel="noopener noreferrer"
            class="btn-gmaps-target flex-1 py-1.5 px-2.5">
            <i class="fa-solid fa-location-crosshairs text-sky-600"></i>
            <span>Google Maps</span>
          </a>
          <button type="button" data-map-action="stop-user-gps"
            class="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-red-600 text-white text-[11px] font-semibold transition">
            Arrêter
          </button>
        </div>
      </div>
    `
  );
  dotMarker.bindPopup(popupHtml);

  if (!userGpsCenteredOnce) {
    userGpsCenteredOnce = true;
    map.setView([lat, lng], Math.max(map.getZoom(), 16), { animate: true });
    showToast(`Position GPS acquise (précision ± ${acc} m).`, 'success', 2800);
  }
}

function toggleUserGpsTracking() {
  if (!map) return;
  if (!navigator.geolocation) {
    showToast("La géolocalisation GPS n'est pas prise en charge par ce navigateur.", 'warning');
    return;
  }

  // Si déjà actif : recentrer si l'utilisateur a déplacé la carte, sinon couper le suivi
  if (userGpsWatchId !== null) {
    if (userGpsLastLatLng && map.getCenter().distanceTo(userGpsLastLatLng) > 45) {
      map.setView(userGpsLastLatLng, Math.max(map.getZoom(), 16), { animate: true });
      showToast('Carte recentrée sur votre position GPS.', 'info', 2000);
      return;
    }
    window.stopUserGpsTracking(true);
    return;
  }

  const btn = document.getElementById('btn-locate-me');
  btn?.classList.add('is-locating');
  userGpsCenteredOnce = false;
  closeMobileSidebar();

  userGpsWatchId = navigator.geolocation.watchPosition(
    (pos) => renderUserGpsPosition(pos),
    (err) => {
      window.stopUserGpsTracking(false);
      if (err?.code === 1) {
        showToast("Accès à la position GPS refusé. Autorisez la localisation dans les réglages du navigateur.", 'warning', 4800);
      } else {
        showToast('Signal GPS indisponible ou trop faible pour le moment.', 'warning', 3800);
      }
    },
    {
      enableHighAccuracy: true,
      maximumAge: 5000,
      timeout: 15000
    }
  );
}

function initUserGpsLocateButton() {
  const btn = document.getElementById('btn-locate-me');
  if (!btn || btn._casdarBound) return;
  btn._casdarBound = true;
  if (window.L?.DomEvent) {
    L.DomEvent.disableClickPropagation(btn);
  }
  btn.addEventListener('click', (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    toggleUserGpsTracking();
  });
}

function syncInteractivePanesPointerEvents() {
  if (!map) return;
  const prospPane = map.getPane('prospectionPane');
  const interPane = map.getPane('interdictionPane');
  const adhPane = map.getPane('adhesionPane');
  const natPane = map.getPane('nationalPointsPane');
  const fireGradPane = map.getPane('fireGradingPane');
  const notamSearchPane = map.getPane('notamSearchPane');
  const notamPane = map.getPane('notamPane');
  const qgisVecPane = map.getPane('qgisVectorPane');

  const setPaneInteractive = (pane, enabled) => {
    if (!pane) return;
    pane.style.pointerEvents = enabled ? 'auto' : 'none';
    pane.classList.toggle('pane-click-through', !enabled);
  };

  const bypassAllPolygons =
    measureMode !== null ||
    Boolean(window.casdarNotamPickActive) ||
    currentTool === 'edit_geom' ||
    currentTool === 'cutout_split' ||
    currentTool === 'couloir_edit' ||
    (isAdmin() && ['inspect_rpg', 'cadastre', 'rpg_plus', 'draw'].includes(currentTool));

  if (bypassAllPolygons) {
    setPaneInteractive(prospPane, false);
    setPaneInteractive(interPane, false);
    setPaneInteractive(adhPane, false);
    setPaneInteractive(natPane, false);
    setPaneInteractive(fireGradPane, false);
    setPaneInteractive(notamSearchPane, false);
    setPaneInteractive(notamPane, false);
    setPaneInteractive(qgisVecPane, false);
    return;
  }

  if (isAdherent() && adherentSelectionEnabled) {
    setPaneInteractive(prospPane, false);
    setPaneInteractive(interPane, true);
    setPaneInteractive(adhPane, true);
    setPaneInteractive(natPane, false);
    setPaneInteractive(fireGradPane, false);
    setPaneInteractive(notamSearchPane, false);
    setPaneInteractive(notamPane, false);
    setPaneInteractive(qgisVecPane, false);
    return;
  }

  setPaneInteractive(prospPane, true);
  setPaneInteractive(interPane, true);
  setPaneInteractive(adhPane, true);
  setPaneInteractive(natPane, true);
  setPaneInteractive(fireGradPane, true);
  setPaneInteractive(notamSearchPane, true);
  setPaneInteractive(notamPane, true);
  setPaneInteractive(qgisVecPane, true);
}

function applyFamilyPanesOpacity() {
  if (!map) return;
  const prospPane = map.getPane('prospectionPane');
  const interPane = map.getPane('interdictionPane');
  const adhPane = map.getPane('adhesionPane');
  if (prospPane) prospPane.style.opacity = String(familyLayersState.prospectionOpacity);
  if (interPane) interPane.style.opacity = String(familyLayersState.interdictionOpacity);
  if (adhPane) adhPane.style.opacity = String(familyLayersState.adhesionOpacity);
}

// =========================================================================
// 4. LES 3 MODES DE PÉRIMÈTRES & VARIANTES COLLABORATIVES SUPABASE
// =========================================================================
function getActivePerimeterType() {
  if (isNationalMasterView) return 'national';
  return activeProject?.perimetre_type || 'couloir';
}

function syncCouloirSliderReadout() {
  const pType = getActivePerimeterType();
  const radiusBox = document.getElementById('couloir-radius-controls');
  if (radiusBox) radiusBox.classList.toggle('hidden', pType !== 'couloir');

  const km = Number(couloirConfig.widthKm) || DEFAULT_COULOIR_WIDTH_KM;
  const sl = document.getElementById('couloir-radius-slider');
  const vl = document.getElementById('couloir-radius-val');
  const meta = document.getElementById('tool-help-meta');

  if (sl) sl.value = String(km);
  if (vl) vl.textContent = `${km.toLocaleString('fr-FR')} km (largeur ${(km * 2).toLocaleString('fr-FR')} km)`;
  if (meta && currentTool === 'couloir_edit') {
    meta.textContent = pType === 'couloir'
      ? `±${km.toLocaleString('fr-FR')} km`
      : (pType === 'aucun' ? 'Vue libre' : 'Polygone');
  }
}

function populateCouloirGroupLayers(group = couloirLayerGroup) {
  if (!group) return;
  group.clearLayers();
  group._corridorPolygon = null;
  group._corridorAxis = null;

  const op = Number.isFinite(Number(couloirConfig.opacity)) ? Number(couloirConfig.opacity) : 0.85;
  const pType = getActivePerimeterType();

  if (pType === 'national') {
    (projectsCatalog || []).forEach((proj) => {
      if (!proj || proj.actif === false) return;
      const isForet = proj.theme === 'foret';
      const stroke = isForet ? '#ea580c' : '#0284c7';
      let layer = null;

      if (proj.perimetre_type === 'couloir' && Array.isArray(proj.perimetre_config?.axisLngLat) && proj.perimetre_config.axisLngLat.length >= 2) {
        try {
          const line = turf.lineString(proj.perimetre_config.axisLngLat);
          const buf = turf.buffer(line, Number(proj.perimetre_config.widthKm) || 5.5, { units: 'kilometers', steps: 24 });
          layer = L.geoJSON(buf, {
            pane: 'couloirPane',
            interactive: false,
            style: { color: stroke, weight: 2.2, dashArray: '6, 4', opacity: op, fillColor: stroke, fillOpacity: op * 0.10 }
          });
        } catch (_) { /* fallback bounds */ }
      } else if (proj.perimetre_config?.polygonGeojson) {
        layer = L.geoJSON(proj.perimetre_config.polygonGeojson, {
          pane: 'couloirPane',
          interactive: false,
          style: { color: stroke, weight: 2.2, dashArray: '6, 4', opacity: op, fillColor: stroke, fillOpacity: op * 0.10 }
        });
      } else if (Array.isArray(proj.bounds) && proj.bounds.length === 2) {
        layer = L.rectangle(proj.bounds, {
          pane: 'couloirPane',
          interactive: false,
          color: stroke,
          weight: 2,
          dashArray: '5, 5',
          opacity: op * 0.85,
          fillColor: stroke,
          fillOpacity: op * 0.06
        });
      }

      if (layer) group.addLayer(layer);
    });
    return;
  }

  if (pType === 'aucun') {
    if (Array.isArray(activeProject?.bounds) && activeProject.bounds.length === 2) {
      QUICK_ZOOM_TARGETS.couloir = { bounds: activeProject.bounds };
    }
    return;
  }

  const strokeColor = isForetTheme() ? '#ea580c' : '#0ea5e9';
  const axisColor = isForetTheme() ? '#fb923c' : '#38bdf8';

  if (pType === 'communes' || pType === 'polygone') {
    const polyGeom = extractPureGeometry(couloirConfig.polygonGeojson || activeProject?.perimetre_config?.polygonGeojson);
    if (!polyGeom) return;
    try {
      const polyLayer = L.geoJSON(turf.feature(polyGeom), {
        pane: 'couloirPane',
        interactive: false,
        style: {
          color: strokeColor,
          weight: 2.4,
          dashArray: '7, 5',
          opacity: op,
          fillColor: strokeColor,
          fillOpacity: op * 0.08
        }
      });
      group.addLayer(polyLayer);
      group._corridorPolygon = polyLayer;

      const b = polyLayer.getBounds();
      if (b.isValid()) {
        const padded15 = b.pad(0.15);
        QUICK_ZOOM_TARGETS.couloir = {
          bounds: [
            [padded15.getSouth(), padded15.getWest()],
            [padded15.getNorth(), padded15.getEast()]
          ]
        };
      }
    } catch (err) {
      console.warn('Affichage du périmètre polygonal ignoré :', err);
    }
    return;
  }

  if (!Array.isArray(couloirConfig.axisLngLat) || couloirConfig.axisLngLat.length < 2) return;
  try {
    const axisLine = turf.lineString(couloirConfig.axisLngLat);
    const buffered = turf.buffer(axisLine, Number(couloirConfig.widthKm) || DEFAULT_COULOIR_WIDTH_KM, {
      units: 'kilometers',
      steps: 32
    });

    const corridorGeoJson = L.geoJSON(buffered, {
      pane: 'couloirPane',
      interactive: false,
      style: {
        color: strokeColor,
        weight: 2.2,
        dashArray: '7, 5',
        opacity: op,
        fillColor: strokeColor,
        fillOpacity: op * 0.08
      }
    });

    const centerLine = L.polyline(
      couloirConfig.axisLngLat.map(([lng, lat]) => [lat, lng]),
      {
        pane: 'couloirPane',
        interactive: false,
        color: axisColor,
        weight: 1.6,
        dashArray: '3, 7',
        opacity: op * 0.7
      }
    );

    group.addLayer(corridorGeoJson);
    group.addLayer(centerLine);
    group._corridorPolygon = corridorGeoJson;
    group._corridorAxis = centerLine;

    const b = corridorGeoJson.getBounds();
    if (b.isValid()) {
      const padded15 = b.pad(0.15);
      QUICK_ZOOM_TARGETS.couloir = {
        bounds: [
          [padded15.getSouth(), padded15.getWest()],
          [padded15.getNorth(), padded15.getEast()]
        ]
      };
    }
  } catch (err) {
    console.warn('Construction du couloir ignorée :', err);
  }
}

function refreshCouloirOverlay() {
  if (!couloirLayerGroup) return;
  populateCouloirGroupLayers(couloirLayerGroup);
}

function setCouloirOpacity(ratio) {
  if (!couloirLayerGroup) return;
  const r = Math.max(0, Math.min(1, Number(ratio) || 0));
  couloirConfig.opacity = r;
  if (couloirLayerGroup._corridorPolygon) {
    couloirLayerGroup._corridorPolygon.setStyle({ opacity: r, fillOpacity: r * 0.08 });
  }
  if (couloirLayerGroup._corridorAxis) {
    couloirLayerGroup._corridorAxis.setStyle({ opacity: r * 0.7 });
  }
}

function insertPointSmartlyOnAxis(lng, lat) {
  const pts = couloirConfig.axisLngLat;
  const p = [Math.round(lng * 100000) / 100000, Math.round(lat * 100000) / 100000];
  if (!Array.isArray(pts) || pts.length < 2) {
    pts.push(p);
    return;
  }
  const distKm = (a, b) => turf.distance(turf.point(a), turf.point(b), { units: 'kilometers' });

  let bestIdx = pts.length;
  let bestExtra = distKm(pts[pts.length - 1], p);
  const prependCost = distKm(p, pts[0]);
  if (prependCost < bestExtra) {
    bestExtra = prependCost;
    bestIdx = 0;
  }
  for (let i = 0; i < pts.length - 1; i += 1) {
    const detour = distKm(pts[i], p) + distKm(p, pts[i + 1]) - distKm(pts[i], pts[i + 1]);
    if (detour < bestExtra) {
      bestExtra = detour;
      bestIdx = i + 1;
    }
  }
  pts.splice(bestIdx, 0, p);
}

function renderCouloirEditHandles() {
  if (!selectionLayerGroup) return;
  selectionLayerGroup.clearLayers();
  couloirEditMarkers = [];
  if (!isAdmin() || currentTool !== 'couloir_edit') return;

  if (getActivePerimeterType() !== 'couloir') {
    syncCouloirSliderReadout();
    return;
  }

  const pts = couloirConfig.axisLngLat;
  pts.forEach(([lng, lat], idx) => {
    const marker = L.marker([lat, lng], {
      pane: 'measurePane',
      draggable: true,
      icon: L.divIcon({ className: 'couloir-waypoint-handle', iconSize: [14, 14] })
    }).addTo(selectionLayerGroup);

    marker.bindTooltip(`Point d'axe #${idx + 1} (glisser pour déplacer · clic droit pour retirer)`, {
      className: 'ilot-map-tooltip'
    });

    marker.on('drag', (ev) => {
      const ll = ev.target.getLatLng();
      couloirConfig.axisLngLat[idx] = [
        Math.round(ll.lng * 100000) / 100000,
        Math.round(ll.lat * 100000) / 100000
      ];
      refreshCouloirOverlay();
    });

    marker.on('dragend', () => {
      refreshCouloirOverlay();
      renderCouloirEditHandles();
    });

    marker.on('contextmenu', (ev) => {
      L.DomEvent.stop(ev);
      if (couloirConfig.axisLngLat.length <= 2) {
        showToast("L'axe du couloir doit conserver au moins 2 extrémités.", 'warning', 2600);
        return;
      }
      couloirConfig.axisLngLat.splice(idx, 1);
      refreshCouloirOverlay();
      renderCouloirEditHandles();
    });

    couloirEditMarkers.push(marker);

    if (idx < pts.length - 1) {
      const [nextLng, nextLat] = pts[idx + 1];
      const midLat = (lat + nextLat) / 2;
      const midLng = (lng + nextLng) / 2;
      const midMarker = L.marker([midLat, midLng], {
        pane: 'measurePane',
        draggable: true,
        icon: L.divIcon({ className: 'vertex-handle-midpoint', iconSize: [10, 10] })
      }).addTo(selectionLayerGroup);

      midMarker.bindTooltip('Cliquer ou glisser pour ajouter un point de passage au couloir', {
        className: 'ilot-map-tooltip'
      });

      midMarker.on('click', (ev) => {
        L.DomEvent.stop(ev);
        couloirConfig.axisLngLat.splice(idx + 1, 0, [
          Math.round(midLng * 100000) / 100000,
          Math.round(midLat * 100000) / 100000
        ]);
        refreshCouloirOverlay();
        renderCouloirEditHandles();
      });

      midMarker.on('dragend', (ev) => {
        const ll = ev.target.getLatLng();
        couloirConfig.axisLngLat.splice(idx + 1, 0, [
          Math.round(ll.lng * 100000) / 100000,
          Math.round(ll.lat * 100000) / 100000
        ]);
        refreshCouloirOverlay();
        renderCouloirEditHandles();
      });
    }
  });

  syncCouloirSliderReadout();
}

function fitMapToActiveCouloir(forceExplicit = false) {
  if (!map) return;
  const now = Date.now();
  const slugKey = isNationalMasterView ? '__all__' : (activeProject?.slug || 'default');
  const sessionKey = `${currentUser?.id ? `u_${currentUser.id}` : 'visitor'}:${slugKey}`;

  if (!forceExplicit && now > explicitProjectFitUntil && autoFittedSessionProjectKey === sessionKey) {
    return;
  }
  autoFittedSessionProjectKey = sessionKey;

  if (QUICK_ZOOM_TARGETS?.couloir?.bounds) {
    map.fitBounds(QUICK_ZOOM_TARGETS.couloir.bounds, { padding: [0, 0], animate: true });
    return;
  }
  if (activeProject && Number.isFinite(Number(activeProject.center_lat)) && Number.isFinite(Number(activeProject.center_lng))) {
    map.setView([Number(activeProject.center_lat), Number(activeProject.center_lng)], Number(activeProject.zoom) || 11);
  }
}

function loadDefaultPerimeterFromActiveProject() {
  const proj = activeProject || DEFAULT_PROJECTS_FALLBACK[0];
  const cfg = (proj.perimetre_config && typeof proj.perimetre_config === 'object') ? proj.perimetre_config : {};

  if (proj.perimetre_type === 'couloir') {
    const fallbackProj = DEFAULT_PROJECTS_FALLBACK.find((p) => p.slug === proj.slug);
    const defaultAxis = Array.isArray(cfg.axisLngLat) && cfg.axisLngLat.length >= 2
      ? cfg.axisLngLat
      : (fallbackProj?.perimetre_config?.axisLngLat || DEFAULT_COULOIR_AXIS_LNG_LAT);
    couloirConfig.axisLngLat = defaultAxis.map(([lng, lat]) => [Number(lng), Number(lat)]);
    couloirConfig.widthKm = Number(cfg.widthKm) || DEFAULT_COULOIR_WIDTH_KM;
    couloirConfig.polygonGeojson = null;
  } else if (proj.perimetre_type === 'communes' || proj.perimetre_type === 'polygone') {
    couloirConfig.polygonGeojson = cfg.polygonGeojson || null;
  } else {
    couloirConfig.polygonGeojson = null;
  }

  syncCouloirSliderReadout();
  refreshCouloirOverlay();
}

function applyCouloirSaveRecord(saveRow, fit15 = false) {
  if (!saveRow) return;
  activeCouloirSaveId = saveRow.id || null;

  if ((saveRow.perimetre_type || getActivePerimeterType()) === 'couloir') {
    if (Array.isArray(saveRow.axis_lng_lat) && saveRow.axis_lng_lat.length >= 2) {
      couloirConfig.axisLngLat = saveRow.axis_lng_lat.map(([lng, lat]) => [Number(lng), Number(lat)]);
    }
    if (Number.isFinite(Number(saveRow.width_km)) && Number(saveRow.width_km) >= 1) {
      couloirConfig.widthKm = Number(saveRow.width_km);
    }
  } else if (saveRow.polygon_geojson) {
    couloirConfig.polygonGeojson = saveRow.polygon_geojson;
  }

  syncCouloirSliderReadout();
  refreshCouloirOverlay();
  if (currentTool === 'couloir_edit') renderCouloirEditHandles();
  if (fit15) fitMapToActiveCouloir(true);
}

async function loadPublicDefaultCouloir(fit15 = false) {
  const slug = getActiveProjectSlug();
  loadDefaultPerimeterFromActiveProject();

  if (!slug || getActivePerimeterType() === 'aucun' || !supabaseClient) {
    if (fit15) fitMapToActiveCouloir(true);
    return;
  }

  try {
    const { data } = await supabaseClient
      .from('couloirs_sauvegardes')
      .select('*')
      .eq('projet_slug', slug)
      .eq('is_default', true)
      .limit(1)
      .maybeSingle();

    if (data) {
      applyCouloirSaveRecord(data, fit15);
      return;
    }
  } catch (_) { /* repli config projet */ }

  if (fit15) fitMapToActiveCouloir(true);
}

function getAdminShortLabel() {
  const full = [currentProfil?.prenom, currentProfil?.nom].filter(Boolean).join(' ').trim();
  return full || (currentUser?.email || 'Admin').split('@')[0];
}

async function loadAdminCouloirSavesAndApplyChoice(fit15 = false) {
  const slug = getActiveProjectSlug();
  if (!supabaseClient || !isAdmin() || !slug) {
    couloirSavesCache = [];
    couloirAdminChoicesCache = [];
    renderCouloirSavesListUI();
    return;
  }

  try {
    const [savesRes, choicesRes] = await Promise.all([
      supabaseClient
        .from('couloirs_sauvegardes')
        .select('*')
        .eq('projet_slug', slug)
        .order('created_at', { ascending: true }),
      supabaseClient
        .from('couloirs_choix_admins')
        .select('*')
        .eq('projet_slug', slug)
    ]);

    couloirSavesCache = Array.isArray(savesRes.data) ? savesRes.data : [];
    couloirAdminChoicesCache = Array.isArray(choicesRes.data) ? choicesRes.data : [];

    const myChoice = couloirAdminChoicesCache.find((c) => c.user_id === currentUser?.id);
    const chosenSave = (myChoice && couloirSavesCache.find((s) => s.id === myChoice.couloir_id))
      || couloirSavesCache.find((s) => s.is_default)
      || null;

    if (chosenSave) {
      applyCouloirSaveRecord(chosenSave, fit15);
    } else {
      loadDefaultPerimeterFromActiveProject();
      if (fit15) fitMapToActiveCouloir(true);
    }
    renderCouloirSavesListUI();
  } catch (err) {
    console.warn('Chargement variantes périmètre ignoré :', err);
  }
}

function renderCouloirSavesListUI() {
  const listEl = document.getElementById('couloir-saves-list');
  if (!listEl) return;

  if (couloirSavesCache.length === 0) {
    listEl.innerHTML = '<p class="text-[10px] text-slate-400 italic">Aucune variante enregistrée sur ce projet.</p>';
    return;
  }

  listEl.innerHTML = couloirSavesCache.map((s) => {
    const isCurrent = s.id === activeCouloirSaveId;
    const choosers = couloirAdminChoicesCache
      .filter((c) => c.couloir_id === s.id)
      .map((c) => c.admin_name || 'Admin');
    const metaLabel = (s.perimetre_type || 'couloir') === 'couloir'
      ? `±${Number(s.width_km || 5.5).toLocaleString('fr-FR')} km`
      : 'Polygone';

    return `
      <div class="rounded-lg p-2 border ${isCurrent ? 'bg-slate-800 border-amber-400' : 'bg-slate-800/60 border-slate-700'} space-y-1">
        <div class="flex items-start justify-between gap-1.5">
          <div class="min-w-0">
            <p class="text-[11px] font-bold text-white truncate">
              ${s.is_default ? '<span class="text-amber-400 mr-1" title="Affiché par défaut au Public">★ Défaut</span>' : ''}
              ${escapeHtml(s.name)}
            </p>
            <p class="text-[10px] text-slate-400">${escapeHtml(metaLabel)} · par ${escapeHtml(s.author_name || 'Équipe')}</p>
          </div>
          <div class="flex items-center gap-1 shrink-0">
            <button type="button" data-couloir-pick="${escapeHtml(s.id)}"
              class="px-1.5 py-0.5 rounded ${isCurrent ? 'bg-amber-500 text-slate-950' : 'bg-slate-700 hover:bg-sky-500 text-white'} text-[10px] font-bold">
              ${isCurrent ? 'Actif' : 'Choisir'}
            </button>
            ${!s.is_default ? `<button type="button" data-couloir-default="${escapeHtml(s.id)}" title="Définir comme périmètre par défaut pour le Public" class="px-1.5 py-0.5 rounded bg-slate-700 hover:bg-amber-500 text-amber-300 hover:text-slate-950 text-[10px] font-bold">★</button>` : ''}
            ${!s.is_default ? `<button type="button" data-couloir-del="${escapeHtml(s.id)}" title="Supprimer cette variante" class="px-1.5 py-0.5 rounded bg-slate-700 hover:bg-red-600 text-slate-300 hover:text-white text-[10px]"><i class="fa-solid fa-trash-can"></i></button>` : ''}
          </div>
        </div>
        <p class="text-[10px] ${choosers.length > 0 ? 'text-emerald-300' : 'text-slate-500'}">
          <i class="fa-solid fa-users text-[9px] mr-1"></i>${choosers.length > 0 ? `Choisi par : ${escapeHtml(choosers.join(', '))}` : 'Aucun admin positionné dessus'}
        </p>
      </div>
    `;
  }).join('');

  listEl.querySelectorAll('[data-couloir-pick]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-couloir-pick');
      const slug = getActiveProjectSlug();
      const s = couloirSavesCache.find((x) => x.id === id);
      if (!s || !slug || !supabaseClient || !currentUser) return;

      explicitProjectFitUntil = Date.now() + 4000;
      activeCouloirSaveId = s.id;
      await supabaseClient.from('couloirs_choix_admins').upsert({
        user_id: currentUser.id,
        projet_slug: slug,
        admin_name: getAdminShortLabel(),
        couloir_id: s.id,
        updated_at: new Date().toISOString()
      }, { onConflict: 'user_id,projet_slug' });

      await loadAdminCouloirSavesAndApplyChoice(true);
      showToast(`Périmètre « ${s.name} » activé pour votre profil (+15 %).`, 'success', 2800);
    });
  });

  listEl.querySelectorAll('[data-couloir-default]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-couloir-default');
      if (!id || !supabaseClient) return;
      const { error } = await supabaseClient.rpc('set_default_couloir_sauvegarde', { p_couloir_id: id });
      if (error) {
        showToast(`Erreur définition par défaut : ${error.message}`, 'error');
        return;
      }
      await loadAdminCouloirSavesAndApplyChoice(false);
      showToast('Périmètre défini par défaut pour tous les visiteurs du projet.', 'success');
    });
  });

  listEl.querySelectorAll('[data-couloir-del]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-couloir-del');
      if (!id || !supabaseClient) return;
      const { error } = await supabaseClient.from('couloirs_sauvegardes').delete().eq('id', id);
      if (!error) {
        await loadAdminCouloirSavesAndApplyChoice(false);
        showToast('Variante de périmètre supprimée.', 'info');
      }
    });
  });
}

// =========================================================================
// 5. COUCHES INCENDIE COPERNICUS EMS (CONTOUR PUBLIC + SÉVÉRITÉ ADMIN)
// =========================================================================
function invalidateFireGeojsonCache(url = null) {
  if (url) fireGeojsonUrlCache.delete(url);
  else fireGeojsonUrlCache.clear();
}

async function fetchCachedGeojsonUrl(url, cacheMap = fireGeojsonUrlCache) {
  const cleanUrl = String(url || '').trim();
  if (!cleanUrl || !isAllowedExternalLayerUrl(cleanUrl)) return null;
  if (cacheMap.has(cleanUrl)) return cacheMap.get(cleanUrl);

  const resp = await fetch(cleanUrl, { credentials: 'omit' });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const data = await resp.json();
  cacheMap.set(cleanUrl, data);
  return data;
}

function classifyCopernicusGradingFeature(props = {}) {
  const raw = String(
    props.grading || props.GRADING || props.damage_gra || props.DAMAGE_GRA ||
    props.severity || props.SEVERITY || props.obj_desc || props.OBJ_DESC || ''
  ).toLowerCase();

  if (/destroy|détruit|detruit|high|sévère|severe|forte|4|3/.test(raw) && !/possibly/.test(raw)) {
    return { key: 'DESTROYED', label: 'Brûlis sévère / Peuplement détruit', color: '#dc2626', fillOpacity: 0.48 };
  }
  if (/possibly|léger|leger|faible|low|trace|1/.test(raw)) {
    return { key: 'POSSIBLY', label: 'Feu léger sous couvert / Faiblement touché', color: '#facc15', fillOpacity: 0.38 };
  }
  if (/damage|endommag|modér|moder|medium|2/.test(raw)) {
    return { key: 'DAMAGED', label: 'Brûlis modéré / Peuplement endommagé', color: '#f97316', fillOpacity: 0.42 };
  }
  return { key: 'OUTER', label: 'Zone parcourue par le feu', color: '#ea580c', fillOpacity: 0.32 };
}

function setFireOuterOpacity(ratio) {
  const r = Math.max(0, Math.min(1, Number(ratio) || 0));
  fireOuterLayerGroup?.eachLayer((l) => {
    if (typeof l.setStyle === 'function') {
      l.setStyle({ opacity: r, fillOpacity: r * 0.14 });
    }
  });
}

function setFireGradingOpacity(ratio) {
  const r = Math.max(0, Math.min(1, Number(ratio) || 0));
  fireGradingLayerGroup?.eachLayer((l) => {
    if (typeof l.setStyle === 'function') {
      l.setStyle({ opacity: Math.min(1, r + 0.15), fillOpacity: r * 0.58 });
    }
  });
}

async function loadProjectFireLayers(project = activeProject) {
  if (!fireOuterLayerGroup || !fireGradingLayerGroup) return;
  fireOuterLayerGroup.clearLayers();
  fireGradingLayerGroup.clearLayers();
  activeFireOuterGeojson = null;
  activeFireGradingGeojson = null;

  const fireCfg = (project?.fire_layers && typeof project.fire_layers === 'object') ? project.fire_layers : {};
  const hasFireMeta = Boolean(
    project?.theme === 'foret' ||
    fireCfg.outer_geojson_url ||
    fireCfg.outer_geojson ||
    fireCfg.grading_geojson_url ||
    fireCfg.grading_geojson
  );

  const cardOuter = document.getElementById('layer-card-fire-outer');
  const cardGrading = document.getElementById('layer-card-fire-grading');
  const lblOuter = document.getElementById('lbl-layer-fire-outer');

  if (!hasFireMeta || isNationalMasterView) {
    cardOuter?.classList.add('hidden');
    cardGrading?.classList.add('hidden');
    return;
  }

  if (lblOuter) {
    lblOuter.textContent = fireCfg.event_code
      ? `Contour zone brûlée (${fireCfg.event_code})`
      : 'Contour zone brûlée';
    lblOuter.title = fireCfg.label || lblOuter.textContent;
  }
  cardOuter?.classList.remove('hidden');

  try {
    const outerData = fireCfg.outer_geojson
      || (fireCfg.outer_geojson_url ? await fetchCachedGeojsonUrl(fireCfg.outer_geojson_url) : null);

    if (outerData) {
      activeFireOuterGeojson = outerData;
      const opPct = parseInt(document.getElementById('layer-opacity-fire-outer')?.value || '85', 10) || 85;
      const r = opPct / 100;

      const outerLayer = L.geoJSON(outerData, {
        pane: 'fireOuterPane',
        interactive: false,
        style: {
          color: '#ea580c',
          weight: 3,
          dashArray: '8, 5',
          opacity: r,
          fillColor: '#f97316',
          fillOpacity: r * 0.14
        }
      });
      fireOuterLayerGroup.addLayer(outerLayer);

      if (project.perimetre_type === 'aucun') {
        const b = outerLayer.getBounds();
        if (b.isValid()) {
          const p15 = b.pad(0.15);
          QUICK_ZOOM_TARGETS.couloir = {
            bounds: [[p15.getSouth(), p15.getWest()], [p15.getNorth(), p15.getEast()]]
          };
        }
      }
    }
  } catch (err) {
    console.warn('Chargement contour incendie ignoré :', err);
  }

  const canSeeGrading = isAdmin() && Boolean(fireCfg.grading_geojson || fireCfg.grading_geojson_url);
  cardGrading?.classList.toggle('hidden', !canSeeGrading);

  if (canSeeGrading) {
    try {
      const gradingData = fireCfg.grading_geojson
        || (fireCfg.grading_geojson_url ? await fetchCachedGeojsonUrl(fireCfg.grading_geojson_url) : null);

      if (gradingData) {
        activeFireGradingGeojson = gradingData;
        const opPct = parseInt(document.getElementById('layer-opacity-fire-grading')?.value || '70', 10) || 70;
        const r = opPct / 100;

        const gradingLayer = L.geoJSON(gradingData, {
          pane: 'fireGradingPane',
          style: (feat) => {
            const cls = classifyCopernicusGradingFeature(feat?.properties || {});
            return {
              color: cls.color,
              weight: 1.4,
              opacity: Math.min(1, r + 0.15),
              fillColor: cls.color,
              fillOpacity: r * 0.58
            };
          },
          onEachFeature: (feat, lyr) => {
            const cls = classifyCopernicusGradingFeature(feat?.properties || {});
            const ha = computeGeojsonAreaHa(feat);
            lyr.bindTooltip(
              `${escapeHtml(cls.label)}${ha > 0 ? ` · ${escapeHtml(formatHa(ha))}` : ''}`,
              { sticky: true, className: 'ilot-map-tooltip' }
            );
          }
        });
        fireGradingLayerGroup.addLayer(gradingLayer);
      }
    } catch (err) {
      console.warn('Chargement sévérité incendie Admin ignoré :', err);
    }
  }
}

function getActiveFireOuterGeometry() {
  if (!activeFireOuterGeojson) return null;
  return extractPureGeometry(activeFireOuterGeojson);
}

function clipGeometryToActiveFireZone(targetGeojsonOrGeom) {
  const targetGeom = extractPureGeometry(targetGeojsonOrGeom);
  if (!targetGeom) return { geometry: null, clipped: false, hasFireLayer: false };

  const fireGeom = getActiveFireOuterGeometry();
  if (!fireGeom) {
    return { geometry: targetGeom, clipped: false, hasFireLayer: false };
  }

  try {
    const tFeat = turf.feature(targetGeom);
    const fFeat = turf.feature(fireGeom);
    if (!turf.booleanIntersects(tFeat, fFeat)) {
      return { geometry: null, clipped: true, hasFireLayer: true };
    }
    const inter = turf.intersect(tFeat, fFeat);
    const cleaned = safeCleanDiffGeom(inter, false);
    if (!cleaned || computeGeojsonAreaHa(cleaned) < 0.005) {
      return { geometry: null, clipped: true, hasFireLayer: true };
    }
    return {
      geometry: simplifyParcelGeometry(cleaned),
      clipped: true,
      hasFireLayer: true
    };
  } catch (err) {
    console.warn('Intersection périmètre brûlé repliée sur géométrie source :', err);
    return { geometry: targetGeom, clipped: false, hasFireLayer: true };
  }
}

// =========================================================================
// 6. CHARGEUR & GESTIONNAIRE DE COUCHES QGIS (GEOJSON & TUILES XYZ)
// =========================================================================
function clearAllQgisDynamicLayers() {
  qgisDynamicLayersMap.forEach((entry) => {
    if (entry?.leafletLayer && map && map.hasLayer(entry.leafletLayer)) {
      map.removeLayer(entry.leafletLayer);
    }
  });
  qgisDynamicLayersMap.clear();
}

function setQgisEntryOpacity(entry, ratio) {
  if (!entry || !entry.leafletLayer) return;
  const r = Math.max(0, Math.min(1, Number(ratio) || 0));
  if (entry.cfg.type === 'xyz' && typeof entry.leafletLayer.setOpacity === 'function') {
    entry.leafletLayer.setOpacity(r);
  } else if (typeof entry.leafletLayer.setStyle === 'function') {
    entry.leafletLayer.setStyle({ opacity: r, fillOpacity: r * 0.25 });
  }
}

async function loadProjectQgisLayers(project = activeProject) {
  clearAllQgisDynamicLayers();

  const blockEl = document.getElementById('qgis-layers-block');
  const addBtn = document.getElementById('btn-add-qgis-layer');
  const listEl = document.getElementById('qgis-layers-list');
  if (!blockEl || !listEl) return;

  const canAdm = isAdmin() && !isNationalMasterView;
  const rawList = (!isNationalMasterView && Array.isArray(project?.qgis_layers)) ? project.qgis_layers : [];
  const visibleConfigs = rawList.filter(
    (cfg) => cfg && cfg.url && isAllowedExternalLayerUrl(cfg.url) && (!cfg.admin_only || isAdmin())
  );

  addBtn?.classList.toggle('hidden', !canAdm);
  blockEl.classList.toggle('hidden', visibleConfigs.length === 0 && !canAdm);

  if (visibleConfigs.length === 0) {
    listEl.innerHTML = canAdm
      ? '<p class="text-[11px] text-slate-400 italic px-1">Aucune couche QGIS ajoutée sur ce projet.</p>'
      : '';
    return;
  }

  const visitor = isVisitor();
  listEl.innerHTML = '';

  for (const cfg of visibleConfigs) {
    const layerId = String(cfg.id || `qgis_${Math.random().toString(36).slice(2, 8)}`).replace(/[^A-Za-z0-9_-]/g, '_');
    const initPct = Number.isFinite(Number(cfg.opacity_pct)) ? Number(cfg.opacity_pct) : 80;
    const initChecked = cfg.default_visible !== false;
    const color = cfg.color || '#8b5cf6';

    let leafletLayer = null;
    try {
      if (cfg.type === 'xyz') {
        leafletLayer = L.tileLayer(cfg.url, {
          minZoom: Number(cfg.min_zoom) || 6,
          maxNativeZoom: Number(cfg.max_zoom) || 16,
          maxZoom: 20,
          opacity: initPct / 100,
          pane: 'overlayQgisTilesPane',
          attribution: cfg.name || 'QGIS XYZ'
        });
      } else {
        const geoData = await fetchCachedGeojsonUrl(cfg.url, qgisGeojsonUrlCache);
        if (geoData) {
          leafletLayer = L.geoJSON(geoData, {
            pane: 'qgisVectorPane',
            style: {
              color,
              weight: 2.2,
              opacity: initPct / 100,
              fillColor: color,
              fillOpacity: (initPct / 100) * 0.25
            },
            onEachFeature: (feat, lyr) => {
              const p = feat?.properties || {};
              const label = p.nom || p.name || p.label || p.libelle || cfg.name || 'Entité QGIS';
              lyr.bindTooltip(escapeHtml(String(label)), { sticky: true, className: 'ilot-map-tooltip' });
            }
          });
        }
      }
    } catch (err) {
      console.warn(`Impossible de charger la couche QGIS "${cfg.name}" :`, err);
    }

    const entry = { id: layerId, cfg, leafletLayer };
    qgisDynamicLayersMap.set(layerId, entry);

    if (leafletLayer && initChecked && map) {
      map.addLayer(leafletLayer);
    }

    const card = document.createElement('div');
    card.className = 'rounded-lg bg-slate-50 border border-slate-200 p-2 space-y-1';
    card.innerHTML = `
      <div class="flex items-center justify-between gap-1.5">
        <label class="flex items-center gap-2 font-semibold text-slate-800 cursor-pointer min-w-0">
          <input type="checkbox" data-qgis-toggle="${escapeHtml(layerId)}" ${initChecked ? 'checked' : ''} class="rounded text-indigo-600 focus:ring-indigo-500" />
          <span class="w-2.5 h-2.5 rounded-sm shrink-0" style="background:${escapeHtml(cfg.type === 'xyz' ? '#0284c7' : color)}"></span>
          <span class="truncate" title="${escapeHtml(cfg.name)}">${escapeHtml(cfg.name || 'Couche QGIS')}</span>
          ${cfg.admin_only ? '<span class="px-1 py-0.2 rounded bg-amber-100 text-amber-900 text-[9px] font-bold shrink-0">Admin</span>' : ''}
        </label>
        <div class="flex items-center gap-1 shrink-0">
          ${cfg.type !== 'xyz' && leafletLayer ? `<button type="button" data-qgis-fit="${escapeHtml(layerId)}" title="Cadrer sur cette couche" class="text-slate-400 hover:text-sky-600 px-1"><i class="fa-solid fa-expand text-[10px]"></i></button>` : ''}
          ${canAdm ? `<button type="button" data-qgis-del="${escapeHtml(layerId)}" title="Retirer cette couche du projet" class="text-slate-400 hover:text-red-600 px-1"><i class="fa-solid fa-trash-can text-[10px]"></i></button>` : ''}
          <span data-qgis-val="${escapeHtml(layerId)}" class="layer-opacity-control ${visitor ? 'hidden' : ''} text-[10px] font-mono text-slate-500">${initPct}%</span>
        </div>
      </div>
      <input type="range" min="0" max="100" value="${initPct}" data-qgis-slider="${escapeHtml(layerId)}"
        class="layer-opacity-control ${visitor ? 'hidden' : ''} gis-slider w-full" />
    `;
    listEl.appendChild(card);
  }

  listEl.querySelectorAll('[data-qgis-toggle]').forEach((chk) => {
    chk.addEventListener('change', () => {
      const entry = qgisDynamicLayersMap.get(chk.getAttribute('data-qgis-toggle'));
      if (!entry?.leafletLayer || !map) return;
      if (chk.checked && !map.hasLayer(entry.leafletLayer)) map.addLayer(entry.leafletLayer);
      else if (!chk.checked && map.hasLayer(entry.leafletLayer)) map.removeLayer(entry.leafletLayer);
      saveCurrentProfilePreferences();
    });
  });

  listEl.querySelectorAll('[data-qgis-slider]').forEach((sl) => {
    sl.addEventListener('input', () => {
      const id = sl.getAttribute('data-qgis-slider');
      const pct = Math.max(0, Math.min(100, parseInt(sl.value, 10) || 0));
      const valEl = listEl.querySelector(`[data-qgis-val="${id}"]`);
      if (valEl) valEl.textContent = `${pct}%`;
      setQgisEntryOpacity(qgisDynamicLayersMap.get(id), pct / 100);
      saveCurrentProfilePreferences();
    });
  });

  listEl.querySelectorAll('[data-qgis-fit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const entry = qgisDynamicLayersMap.get(btn.getAttribute('data-qgis-fit'));
      const b = entry?.leafletLayer?.getBounds?.();
      if (b && b.isValid() && map) map.fitBounds(b.pad(0.1), { animate: true });
    });
  });

  listEl.querySelectorAll('[data-qgis-del]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-qgis-del');
      const entry = qgisDynamicLayersMap.get(id);
      if (!entry || !isAdmin() || !activeProject || !supabaseClient) return;
      const ok = await confirmDialog({
        title: `Retirer la couche « ${entry.cfg.name} » ?`,
        message: 'Cette couche QGIS ne sera plus affichée dans le panneau des couches du projet.',
        confirmText: 'Retirer la couche',
        danger: true
      });
      if (!ok) return;

      const nextLayers = (activeProject.qgis_layers || []).filter((l) => String(l.id) !== String(id));
      const { error } = await supabaseClient
        .from('projets')
        .update({ qgis_layers: nextLayers, updated_at: new Date().toISOString() })
        .eq('slug', activeProject.slug);

      if (error) {
        showToast(`Impossible de mettre à jour le projet : ${error.message}`, 'error');
        return;
      }
      activeProject.qgis_layers = nextLayers;
      await loadProjectQgisLayers(activeProject);
      showToast('Couche QGIS retirée du projet.', 'info');
    });
  });
}

function validateWgs84GeojsonSample(geojson) {
  let sampleCoord = null;
  const dig = (c) => {
    if (sampleCoord || !Array.isArray(c)) return;
    if (c.length >= 2 && typeof c[0] === 'number' && typeof c[1] === 'number') {
      sampleCoord = c;
      return;
    }
    c.forEach(dig);
  };
  if (geojson?.type === 'FeatureCollection' && Array.isArray(geojson.features)) {
    geojson.features.slice(0, 5).forEach((f) => dig(f?.geometry?.coordinates));
  } else if (geojson?.type === 'Feature') {
    dig(geojson?.geometry?.coordinates);
  } else {
    dig(geojson?.coordinates);
  }
  if (!sampleCoord) return false;
  return Math.abs(sampleCoord[0]) <= 180 && Math.abs(sampleCoord[1]) <= 90;
}

function ensureQgisModalInjected() {
  if (document.getElementById('modal-qgis-layer')) return;
  const root = document.getElementById('dynamic-modals-root') || document.body;

  const wrap = document.createElement('div');
  wrap.id = 'modal-qgis-layer';
  wrap.className = 'hidden fixed inset-0 z-[2450] bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto select-text';
  wrap.innerHTML = `
    <div class="w-full max-w-lg bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden my-auto">
      <div class="bg-slate-900 text-white px-5 py-3.5 flex items-center justify-between">
        <div class="flex items-center gap-2.5">
          <span class="w-8 h-8 rounded-xl bg-indigo-600 flex items-center justify-center">
            <i class="fa-solid fa-layer-group text-white text-xs"></i>
          </span>
          <div>
            <h3 class="text-sm font-extrabold">Ajouter une carte ou couche QGIS</h3>
            <p class="text-[11px] text-slate-400">Réglable en cochage et opacité comme les fonds IGN</p>
          </div>
        </div>
        <div class="flex items-center gap-1.5">
          <button type="button" data-help-topic="qgis_import" title="Guide pas-à-pas QGIS GeoJSON & Tuiles XYZ" class="info-help-btn">i</button>
          <button type="button" data-close-modal="modal-qgis-layer" class="w-8 h-8 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 flex items-center justify-center">
            <i class="fa-solid fa-xmark"></i>
          </button>
        </div>
      </div>

      <form id="form-add-qgis-layer" class="p-5 space-y-3.5 text-xs">
        <div class="grid grid-cols-2 gap-1 bg-slate-100 p-1 rounded-xl border border-slate-200 font-bold">
          <button type="button" id="btn-qgis-tab-geojson" class="py-1.5 rounded-lg bg-white text-slate-900 shadow-2xs transition">
            Vecteur GeoJSON (.geojson)
          </button>
          <button type="button" id="btn-qgis-tab-xyz" class="py-1.5 rounded-lg text-slate-600 hover:text-slate-900 transition">
            Tuiles d'images XYZ (.png)
          </button>
        </div>
        <input id="qgis-input-type" type="hidden" value="geojson" />

        <div>
          <label for="qgis-input-name" class="block font-bold text-slate-700 mb-1">Nom affiché dans les couches <span class="text-emerald-600">*</span></label>
          <input id="qgis-input-name" type="text" required placeholder="Ex : Pistes DFCI, Zonage ONF, Pentes / NBR…"
            class="w-full px-3 py-2 rounded-lg border border-slate-300 focus:border-slate-800 outline-none" />
        </div>

        <div id="qgis-panel-geojson" class="space-y-3">
          <div class="rounded-xl bg-sky-50 border border-sky-200 p-2.5 text-[11px] text-sky-950">
            Exportez votre couche depuis QGIS au format <strong>GeoJSON</strong> en projection <strong><code>EPSG:4326 (WGS 84)</code></strong> (max. 25 Mo).
          </div>
          <div>
            <label for="qgis-input-file" class="block font-bold text-slate-700 mb-1">Fichier .geojson à héberger sur Supabase Storage</label>
            <input id="qgis-input-file" type="file" accept=".geojson,.json,application/geo+json,application/json"
              class="w-full text-xs file:mr-3 file:px-3 file:py-1.5 file:rounded-lg file:border-0 file:bg-slate-900 file:text-white file:font-bold hover:file:bg-slate-800" />
          </div>
          <div class="grid grid-cols-3 gap-2.5">
            <div class="col-span-2">
              <label for="qgis-input-geo-url" class="block font-bold text-slate-700 mb-1">Ou URL HTTPS directe d'un GeoJSON</label>
              <input id="qgis-input-geo-url" type="text" placeholder="https://... ou ./data/zonage.geojson"
                class="w-full px-3 py-1.5 rounded-lg border border-slate-300 font-mono text-[11px] outline-none" />
            </div>
            <div>
              <label for="qgis-input-color" class="block font-bold text-slate-700 mb-1">Couleur</label>
              <input id="qgis-input-color" type="color" value="#8b5cf6"
                class="w-full h-8 rounded-lg border border-slate-300 cursor-pointer bg-white p-0.5" />
            </div>
          </div>
        </div>

        <div id="qgis-panel-xyz" class="hidden space-y-3">
          <div class="rounded-xl bg-amber-50 border border-amber-300 p-3 text-[11px] text-amber-950 space-y-1">
            <p class="font-extrabold flex items-center justify-between">
              <span><i class="fa-solid fa-triangle-exclamation text-amber-600 mr-1"></i>Alerte poids des tuiles .png</span>
              <button type="button" data-help-topic="qgis_import" class="underline font-bold text-amber-900">Voir le pas-à-pas GitHub ⓘ</button>
            </p>
            <p class="leading-snug">
              Publiez votre dossier de tuiles dans <code>./tiles/mon_dossier/</code> sur le dépôt GitHub via <strong>GitHub Desktop</strong>.
            </p>
          </div>
          <div>
            <label for="qgis-input-xyz-url" class="block font-bold text-slate-700 mb-1">Modèle d'URL des tuiles XYZ <span class="text-emerald-600">*</span></label>
            <input id="qgis-input-xyz-url" type="text" placeholder="./tiles/saumos_nbr/{z}/{x}/{y}.png"
              class="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono text-[11px] focus:border-slate-800 outline-none" />
          </div>
          <div class="grid grid-cols-2 gap-2.5">
            <div>
              <label for="qgis-input-minzoom" class="block font-bold text-slate-700 mb-1">Zoom min</label>
              <input id="qgis-input-minzoom" type="number" min="4" max="18" value="10"
                class="w-full px-3 py-1.5 rounded-lg border border-slate-300 outline-none" />
            </div>
            <div>
              <label for="qgis-input-maxzoom" class="block font-bold text-slate-700 mb-1">Zoom max généré dans QGIS</label>
              <input id="qgis-input-maxzoom" type="number" min="8" max="20" value="16"
                class="w-full px-3 py-1.5 rounded-lg border border-slate-300 outline-none" />
            </div>
          </div>
        </div>

        <div class="grid grid-cols-2 gap-3 pt-1 border-t border-slate-100">
          <div>
            <label for="qgis-input-opacity" class="block font-bold text-slate-700 mb-1">Opacité initiale (%)</label>
            <input id="qgis-input-opacity" type="number" min="10" max="100" value="80"
              class="w-full px-3 py-1.5 rounded-lg border border-slate-300 outline-none" />
          </div>
          <div class="flex flex-col justify-end gap-1.5">
            <label class="flex items-center gap-2 cursor-pointer font-semibold text-slate-700">
              <input id="qgis-input-default-vis" type="checkbox" checked class="rounded text-emerald-600" />
              <span>Cochée par défaut</span>
            </label>
            <label class="flex items-center gap-2 cursor-pointer font-semibold text-amber-900">
              <input id="qgis-input-admin-only" type="checkbox" class="rounded text-amber-600" />
              <span>Réservée Admin / Master</span>
            </label>
          </div>
        </div>

        <div class="pt-2 border-t border-slate-200 flex items-center justify-end gap-2">
          <button type="button" data-close-modal="modal-qgis-layer"
            class="px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-semibold">
            Annuler
          </button>
          <button id="btn-qgis-submit" type="submit"
            class="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold shadow-sm flex items-center gap-1.5">
            <i class="fa-solid fa-plus"></i>
            <span>Ajouter au projet</span>
          </button>
        </div>
      </form>
    </div>
  `;
  root.appendChild(wrap);

  const setTab = (mode) => {
    const isXyz = mode === 'xyz';
    document.getElementById('qgis-input-type').value = isXyz ? 'xyz' : 'geojson';
    document.getElementById('qgis-panel-geojson')?.classList.toggle('hidden', isXyz);
    document.getElementById('qgis-panel-xyz')?.classList.toggle('hidden', !isXyz);
    document.getElementById('btn-qgis-tab-geojson').className = !isXyz
      ? 'py-1.5 rounded-lg bg-white text-slate-900 shadow-2xs transition'
      : 'py-1.5 rounded-lg text-slate-600 hover:text-slate-900 transition';
    document.getElementById('btn-qgis-tab-xyz').className = isXyz
      ? 'py-1.5 rounded-lg bg-white text-slate-900 shadow-2xs transition'
      : 'py-1.5 rounded-lg text-slate-600 hover:text-slate-900 transition';
  };

  document.getElementById('btn-qgis-tab-geojson')?.addEventListener('click', () => setTab('geojson'));
  document.getElementById('btn-qgis-tab-xyz')?.addEventListener('click', () => setTab('xyz'));

  document.getElementById('form-add-qgis-layer')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!isAdmin() || !activeProject || isNationalMasterView || !supabaseClient) return;

    const type = document.getElementById('qgis-input-type')?.value || 'geojson';
    const name = (document.getElementById('qgis-input-name')?.value || '').trim();
    const opacityPct = Math.max(10, Math.min(100, parseInt(document.getElementById('qgis-input-opacity')?.value || '80', 10) || 80));
    const defaultVis = Boolean(document.getElementById('qgis-input-default-vis')?.checked);
    const adminOnly = Boolean(document.getElementById('qgis-input-admin-only')?.checked);
    const submitBtn = document.getElementById('btn-qgis-submit');

    if (!name) return;
    if (submitBtn) submitBtn.disabled = true;

    try {
      let finalUrl = '';
      if (type === 'xyz') {
        finalUrl = (document.getElementById('qgis-input-xyz-url')?.value || '').trim();
        if (!finalUrl || !finalUrl.includes('{z}') || !finalUrl.includes('{x}') || !finalUrl.includes('{y}')) {
          showToast('Le modèle XYZ doit contenir {z}/{x}/{y} (ex : ./tiles/carte/{z}/{x}/{y}.png).', 'warning', 4500);
          return;
        }
        if (!isAllowedExternalLayerUrl(finalUrl)) {
          showToast("URL non autorisée : utilisez un chemin relatif (./tiles/...) ou une URL en https://.", 'error', 4500);
          return;
        }
      } else {
        const fileInput = document.getElementById('qgis-input-file');
        const file = fileInput?.files?.[0] || null;
        const directUrl = (document.getElementById('qgis-input-geo-url')?.value || '').trim();

        if (file) {
          if (file.size > MAX_IMPORT_JSON_BYTES) {
            showToast('Fichier GeoJSON trop volumineux (limite fixée à 25 Mo). Simplifiez la géométrie dans QGIS.', 'error', 5500);
            return;
          }
          const rawText = await file.text();
          const parsed = JSON.parse(rawText);
          if (!validateWgs84GeojsonSample(parsed)) {
            showToast('Coordonnées hors WGS 84 détectées (probable Lambert-93). Ré-exportez depuis QGIS en EPSG:4326.', 'error', 6000);
            return;
          }
          const safeSlug = slugifyProjectName(name);
          const storagePath = `qgis/${activeProject.slug}/${Date.now()}_${safeSlug}.geojson`;
          const blob = new Blob([JSON.stringify(parsed)], { type: 'application/geo+json' });

          const { error: upErr } = await supabaseClient.storage
            .from(STORAGE_BUCKET_GEO)
            .upload(storagePath, blob, { contentType: 'application/geo+json', upsert: true });
          if (upErr) throw upErr;

          const { data: pubData } = supabaseClient.storage.from(STORAGE_BUCKET_GEO).getPublicUrl(storagePath);
          finalUrl = pubData?.publicUrl || '';
          qgisGeojsonUrlCache.set(finalUrl, parsed);
        } else if (directUrl) {
          if (!isAllowedExternalLayerUrl(directUrl)) {
            showToast("URL GeoJSON non autorisée : seules les URL en https:// ou les chemins relatifs ./ sont acceptés.", 'error', 4500);
            return;
          }
          finalUrl = directUrl;
        } else {
          showToast('Sélectionnez un fichier .geojson ou indiquez son URL HTTPS.', 'warning');
          return;
        }
      }

      const newLayerCfg = {
        id: `qgis_${Date.now().toString(36)}`,
        name,
        type,
        url: finalUrl,
        color: document.getElementById('qgis-input-color')?.value || '#8b5cf6',
        min_zoom: parseInt(document.getElementById('qgis-input-minzoom')?.value || '10', 10) || 10,
        max_zoom: parseInt(document.getElementById('qgis-input-maxzoom')?.value || '16', 10) || 16,
        opacity_pct: opacityPct,
        default_visible: defaultVis,
        admin_only: adminOnly
      };

      const nextLayers = [...(Array.isArray(activeProject.qgis_layers) ? activeProject.qgis_layers : []), newLayerCfg];
      const { error } = await supabaseClient
        .from('projets')
        .update({ qgis_layers: nextLayers, updated_at: new Date().toISOString() })
        .eq('slug', activeProject.slug);

      if (error) throw error;

      activeProject.qgis_layers = nextLayers;
      closeModal('modal-qgis-layer');
      document.getElementById('form-add-qgis-layer')?.reset();
      await loadProjectQgisLayers(activeProject);
      showToast(`Couche QGIS « ${name} » ajoutée au projet.`, 'success');
    } catch (err) {
      console.error('Erreur ajout couche QGIS :', err);
      showToast(`Impossible d'ajouter la couche QGIS : ${err.message || 'erreur'}`, 'error');
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });
}

window.openAddQgisLayerModal = function openAddQgisLayerModal() {
  if (!isAdmin() || isNationalMasterView) return;
  ensureQgisModalInjected();
  openModal('modal-qgis-layer');
};

// =========================================================================
// CASDAR PROJECT — MODULE 02 (PARTIE 2 / 2) : SOUS-SECTIONS COUCHES FERMÉES
// PAR DÉFAUT, BARRE MAÎTRESSE ZONES ROUGES (MENU DRONE), GEOAPI CODE POSTAL,
// FLUX WFS IGN (CADASTRE, RPG, BD FORÊT V2), RECHERCHES & RÈGLE DE MESURE
// =========================================================================

// =========================================================================
// 7. VISIBILITÉ DES COUCHES PAR THÈME, BARRE MAÎTRESSE ZONES ROUGES & PROFIL
// =========================================================================
function getProfilePrefsKey() {
  if (!currentUser?.id) return '';
  const themeKey = isForetTheme() ? 'foret' : 'agriculture';
  return `casdar_prefs_v16_${currentUser.id}_${themeKey}`;
}

function setCadastreLayerActive(active) {
  if (!map || !mapLayers.cadastre) return;
  if (isAdherent() && currentUser?.id && localStorage.getItem(getProfilePrefsKey())) {
    return;
  }
  const toggleEl = document.getElementById('layer-toggle-cadastre');
  if (toggleEl) toggleEl.checked = Boolean(active);
  if (active) {
    if (!map.hasLayer(mapLayers.cadastre)) map.addLayer(mapLayers.cadastre);
  } else if (map.hasLayer(mapLayers.cadastre)) {
    map.removeLayer(mapLayers.cadastre);
  }
}

function syncMasterRedZoneControlsUI() {
  const vis = Boolean(familyLayersState.interdictionVisible);
  const ratio = Number.isFinite(Number(statusOpacities.interdiction))
    ? Math.max(0, Math.min(1, Number(statusOpacities.interdiction)))
    : STATUS_CONFIG.interdiction.defaultOpacity;
  const pct = Math.round(ratio * 100);

  const masterToggle = document.getElementById('layer-toggle-interdiction');
  const masterSlider = document.getElementById('layer-opacity-interdiction');
  const masterVal = document.getElementById('layer-opacity-val-interdiction');
  const statusSlider = document.querySelector('input[data-status-opacity="interdiction"]');
  const statusVal = document.getElementById('opacity-val-interdiction');

  if (masterToggle) masterToggle.checked = vis;
  if (masterSlider) masterSlider.value = String(pct);
  if (masterVal) masterVal.textContent = `${pct}%`;
  if (statusSlider) statusSlider.value = String(pct);
  if (statusVal) statusVal.textContent = `${pct}%`;
}

// Barre maîtresse « Zones statut rouge (drone) » du sous-menu Drone :
// - Désactivation : masque toutes les zones rouges et décoche leurs cases individuelles
// - Réactivation / Curseur : réactive toutes les zones rouges désactivées et cale leur intensité sur cette barre
window.applyMasterRedZoneBarChange = function applyMasterRedZoneBarChange(visible, ratio) {
  const vis = Boolean(visible);
  const clamped = Number.isFinite(Number(ratio))
    ? Math.max(0, Math.min(1, Number(ratio)))
    : (Number.isFinite(Number(statusOpacities.interdiction))
      ? Number(statusOpacities.interdiction)
      : STATUS_CONFIG.interdiction.defaultOpacity);
  const pct = Math.round(clamped * 100);

  familyLayersState.interdictionVisible = vis;
  familyLayersState.interdictionOpacity = 1.0;
  statusOpacities.interdiction = clamped;

  if (typeof resetAllRedZoneParcelPrefs === 'function') {
    resetAllRedZoneParcelPrefs(clamped, vis);
  }

  applyFamilyPanesOpacity();
  syncMasterRedZoneControlsUI();

  if (interdictionLayerGroup && map) {
    if (vis) {
      if (!map.hasLayer(interdictionLayerGroup)) {
        map.addLayer(interdictionLayerGroup);
      }
      redZoneLayersById.forEach((geoLayer) => {
        if (!geoLayer) return;
        if (!interdictionLayerGroup.hasLayer(geoLayer)) {
          interdictionLayerGroup.addLayer(geoLayer);
        }
        if (typeof geoLayer.setStyle === 'function') {
          geoLayer.setStyle({ fillOpacity: clamped });
        }
        if (typeof geoLayer.eachLayer === 'function') {
          geoLayer.eachLayer((child) => {
            if (child._casdarBaseStyle) child._casdarBaseStyle.fillOpacity = clamped;
          });
        }
      });
    } else {
      redZoneLayersById.forEach((geoLayer) => {
        if (geoLayer && interdictionLayerGroup.hasLayer(geoLayer)) {
          interdictionLayerGroup.removeLayer(geoLayer);
        }
      });
      if (map.hasLayer(interdictionLayerGroup)) {
        map.removeLayer(interdictionLayerGroup);
      }
    }
  }

  // Synchronisation directe (sans flash DOM) des encarts de parcelles « Zone rouge » dans la liste de gauche
  const listContainer = document.getElementById('ilots-list-container');
  if (listContainer) {
    listContainer.querySelectorAll('input[data-redzone-vis-chk]').forEach((chk) => {
      chk.checked = vis;
    });
    listContainer.querySelectorAll('input[data-redzone-opacity-id]').forEach((sl) => {
      sl.value = String(pct);
      sl.disabled = !vis;
      sl.classList.toggle('opacity-40', !vis);
    });
    listContainer.querySelectorAll('[data-redzone-opacity-val]').forEach((lbl) => {
      lbl.textContent = `${pct}%`;
      lbl.classList.toggle('opacity-40', !vis);
    });
  }

  saveCurrentProfilePreferences();
};

function saveCurrentProfilePreferences() {
  if (isApplyingProfilePrefs || !currentUser?.id) return;
  const key = getProfilePrefsKey();
  if (!key) return;

  const layersSnap = {};
  BASE_LAYER_PREF_DEFS.forEach((d) => {
    const t = document.getElementById(d.toggleId);
    const s = document.getElementById(d.sliderId);
    const defVis = isForetTheme() ? d.defVisForet : d.defVisAgri;
    layersSnap[d.key] = {
      visible: t ? Boolean(t.checked) : defVis,
      pct: s ? (parseInt(s.value, 10) || d.defPct) : d.defPct
    };
  });

  const payload = {
    layers: layersSnap,
    familyLayers: {
      ...familyLayersState,
      interdictionOpacity: 1.0
    },
    statusOpacities: { ...statusOpacities }
  };

  try {
    localStorage.setItem(key, JSON.stringify(payload));
  } catch (_) { /* ignore */ }
}

function applyRoleLayersAndProfilePreferences() {
  if (!map) return;
  isApplyingProfilePrefs = true;

  try {
    const visitor = isVisitor();
    const admin = isAdmin();
    const adherent = isAdherent();
    const foret = isForetTheme();

    let saved = null;
    if (!visitor && currentUser?.id) {
      try {
        saved = JSON.parse(localStorage.getItem(getProfilePrefsKey()) || 'null');
      } catch (_) { saved = null; }
    }

    // Curseurs d'opacité masqués en mode Public (Visiteur)
    document.querySelectorAll('.layer-opacity-control').forEach((el) => {
      el.classList.toggle('hidden', visitor);
    });

    // Sous-section 4 Drone (Carte UAS -> Recherche NOTAM -> NOTAM -> Zones statut rouge)
    const droneEnabled = activeProject?.ui_options?.drone_enabled !== false;
    const showDroneSection = Boolean(admin && droneEnabled && !isNationalMasterView);

    document.getElementById('layers-sec-drone')?.classList.toggle('hidden', !showDroneSection);
    document.getElementById('layer-card-uas')?.classList.toggle('hidden', !showDroneSection);
    document.getElementById('layer-card-notam-search')?.classList.toggle('hidden', !showDroneSection);
    document.getElementById('layer-card-notam')?.classList.toggle('hidden', !showDroneSection);
    document.getElementById('layer-card-interdiction')?.classList.toggle('hidden', !admin);
    document.querySelector('[data-status-row="interdiction"]')?.classList.toggle('hidden', !admin);
    document.getElementById('admin-notam-searches-box')?.classList.toggle('hidden', !showDroneSection);

    // En mode Public : uniquement Carte IGN v2 parmi les fonds et référentiels IGN
    ['layer-card-ortho', 'layer-card-osm', 'layer-card-rpg', 'layer-card-cadastre', 'layer-card-routes', 'layer-card-bdforet'].forEach((cardId) => {
      document.getElementById(cardId)?.classList.toggle('hidden', visitor);
    });
    if (visitor) {
      document.getElementById('details-agri-extra-foret')?.classList.add('hidden');
    } else if (!foret) {
      document.getElementById('details-agri-extra-foret')?.classList.remove('hidden');
    }

    // Application de chaque couche IGN, Périmètre, Incendie & Drone selon thème + rôle + préférences
    BASE_LAYER_PREF_DEFS.forEach((d) => {
      const layer = mapLayers[d.key];
      const t = document.getElementById(d.toggleId);
      const s = document.getElementById(d.sliderId);
      const v = document.getElementById(d.valId);

      let vis = foret ? d.defVisForet : d.defVisAgri;
      let pct = d.defPct;

      if (adherent && d.key === 'cadastre' && !saved) {
        vis = true;
      }
      if (saved?.layers?.[d.key]) {
        vis = Boolean(saved.layers[d.key].visible);
        pct = Number.isFinite(Number(saved.layers[d.key].pct)) ? Number(saved.layers[d.key].pct) : d.defPct;
      }
      if (d.adminOnly && !admin) {
        vis = false;
      }
      if (['uas', 'notamSearch', 'notam'].includes(d.key) && !showDroneSection) {
        vis = false;
      }
      if (visitor) {
        if (['ortho', 'osm', 'rpg', 'bdforet', 'cadastre', 'routes', 'uas', 'fireGrading', 'notamSearch', 'notam'].includes(d.key)) {
          vis = false;
        } else if (d.key === 'planign') {
          vis = true;
          pct = 100;
        }
      }
      if (d.key === 'couloir' && getActivePerimeterType() === 'aucun') {
        vis = false;
      }

      if (t) {
        t.checked = vis;
        if (d.key === 'planign') t.disabled = visitor;
      }
      if (s) s.value = String(pct);
      if (v) v.textContent = `${pct}%`;

      if (layer) {
        if (vis) {
          if (!map.hasLayer(layer)) map.addLayer(layer);
        } else if (map.hasLayer(layer)) {
          map.removeLayer(layer);
        }

        if (d.kind === 'couloir') setCouloirOpacity(pct / 100);
        else if (d.kind === 'fireOuter') setFireOuterOpacity(pct / 100);
        else if (d.kind === 'fireGrading') setFireGradingOpacity(pct / 100);
        else if (d.kind === 'notamSearch') setNotamSearchLayerOpacity(pct / 100);
        else if (d.kind === 'notam') setNotamResultsLayerOpacity(pct / 100);
        else if (typeof layer.setOpacity === 'function') layer.setOpacity(pct / 100);
      }
    });

    // Opacités individuelles des 7 statuts
    Object.keys(STATUS_CONFIG).forEach((k) => {
      const fallbackOp = STATUS_CONFIG[k].defaultOpacity;
      const nextOp = (!visitor && saved?.statusOpacities && Number.isFinite(Number(saved.statusOpacities[k])))
        ? Number(saved.statusOpacities[k])
        : fallbackOp;
      statusOpacities[k] = nextOp;
      const pct = Math.round(nextOp * 100);
      const sl = document.querySelector(`input[data-status-opacity="${k}"]`);
      const vl = document.getElementById(`opacity-val-${k}`);
      if (sl) sl.value = String(pct);
      if (vl) vl.textContent = `${pct}%`;
    });

    // Application des 3 familles parcellaires (l'opacité CSS du pane interdiction reste à 1.0)
    const defFam = {
      adhesionVisible: true,
      adhesionOpacity: 1.0,
      prospectionVisible: true,
      prospectionOpacity: 1.0,
      interdictionVisible: admin,
      interdictionOpacity: 1.0
    };
    if (saved?.familyLayers) Object.assign(defFam, saved.familyLayers);
    defFam.interdictionOpacity = 1.0;

    if (adherent) {
      defFam.adhesionVisible = true;
      defFam.adhesionOpacity = Math.max(0.15, Number(defFam.adhesionOpacity) || 1);
    }
    if (!admin) {
      defFam.interdictionVisible = false;
    }
    Object.assign(familyLayersState, defFam);

    const syncFamControl = (visKey, opKey, toggleId, sliderId, valId, grp, locked = false) => {
      const t = document.getElementById(toggleId);
      const s = document.getElementById(sliderId);
      const v = document.getElementById(valId);
      if (t) {
        t.checked = Boolean(familyLayersState[visKey]);
        t.disabled = locked;
      }
      if (s) {
        s.min = locked ? '15' : '0';
        const p = Math.round((Number(familyLayersState[opKey]) ?? 1) * 100);
        s.value = String(p);
        if (v) v.textContent = `${p}%`;
      }
      if (grp) {
        if (familyLayersState[visKey] && !map.hasLayer(grp)) map.addLayer(grp);
        else if (!familyLayersState[visKey] && map.hasLayer(grp)) map.removeLayer(grp);
      }
    };

    document.getElementById('layer-adh-locked-badge')?.classList.toggle('hidden', !adherent);
    syncFamControl('adhesionVisible', 'adhesionOpacity', 'layer-toggle-fam-adhesion', 'layer-opacity-fam-adhesion', 'layer-opacity-val-fam-adhesion', adhesionLayerGroup, adherent);
    syncFamControl('prospectionVisible', 'prospectionOpacity', 'layer-toggle-fam-prospection', 'layer-opacity-fam-prospection', 'layer-opacity-val-fam-prospection', prospectionLayerGroup, false);

    if (interdictionLayerGroup) {
      if (familyLayersState.interdictionVisible && !map.hasLayer(interdictionLayerGroup)) {
        map.addLayer(interdictionLayerGroup);
      } else if (!familyLayersState.interdictionVisible && map.hasLayer(interdictionLayerGroup)) {
        map.removeLayer(interdictionLayerGroup);
      }
    }

    syncMasterRedZoneControlsUI();
    applyFamilyPanesOpacity();
  } finally {
    isApplyingProfilePrefs = false;
  }

  if (typeof renderParcelsOnMapAndList === 'function') {
    renderParcelsOnMapAndList();
  }
}

// Application complète d'un projet (ou de la Vue nationale) sur la carte
async function applyProjectToMap(project, options = {}) {
  if (!map) initMap();
  if (!project) return;

  window.clearGpsTargetMarker();
  searchHighlightLayerGroup?.clearLayers();
  selectionLayerGroup?.clearLayers();
  window.casdarNotamResultsGroup?.clearLayers();

  const shouldFit = options.fitProject !== false && !options.gpsTarget;
  if (shouldFit) {
    explicitProjectFitUntil = Date.now() + 4000;
  }

  if (isNationalMasterView) {
    couloirSavesCache = [];
    couloirAdminChoicesCache = [];
    notamSearchLayerGroup?.clearLayers();
    populateCouloirGroupLayers(couloirLayerGroup);
    await loadProjectFireLayers(project);
    await loadProjectQgisLayers(project);
    applyRoleLayersAndProfilePreferences();
    if (shouldFit && Array.isArray(project.bounds)) {
      map.fitBounds(project.bounds, { padding: [20, 20], animate: true });
    }
    syncMapZoomDependentClasses();
    return;
  }

  await Promise.all([
    loadProjectFireLayers(project),
    loadProjectQgisLayers(project)
  ]);

  applyRoleLayersAndProfilePreferences();

  if (isAdmin()) {
    await loadAdminCouloirSavesAndApplyChoice(shouldFit);
  } else {
    await loadPublicDefaultCouloir(shouldFit);
  }

  if (options.gpsTarget) {
    placeGpsTargetMarker(options.gpsTarget);
  }
  syncMapZoomDependentClasses();
}

// =========================================================================
// 8. CONTRÔLES DU PANNEAU COUCHES, ZOOMS RAPIDES & ROUTE GLOBALE CARTE
// =========================================================================
function bindLayerControls() {
  BASE_LAYER_PREF_DEFS.forEach(({ key, toggleId, sliderId, valId, kind }) => {
    const toggleEl = document.getElementById(toggleId);
    const sliderEl = document.getElementById(sliderId);
    const valEl = document.getElementById(valId);

    if (toggleEl && !toggleEl._casdarBound) {
      toggleEl._casdarBound = true;
      toggleEl.addEventListener('change', () => {
        const layer = mapLayers[key];
        if (layer && map) {
          if (toggleEl.checked && !map.hasLayer(layer)) map.addLayer(layer);
          else if (!toggleEl.checked && map.hasLayer(layer)) map.removeLayer(layer);
        }
        saveCurrentProfilePreferences();
      });
    }

    if (sliderEl && !sliderEl._casdarBound) {
      sliderEl._casdarBound = true;
      sliderEl.addEventListener('input', () => {
        const pct = Math.max(0, Math.min(100, parseInt(sliderEl.value, 10) || 0));
        if (valEl) valEl.textContent = `${pct}%`;
        const layer = mapLayers[key];
        if (kind === 'couloir') setCouloirOpacity(pct / 100);
        else if (kind === 'fireOuter') setFireOuterOpacity(pct / 100);
        else if (kind === 'fireGrading') setFireGradingOpacity(pct / 100);
        else if (kind === 'notamSearch') setNotamSearchLayerOpacity(pct / 100);
        else if (kind === 'notam') setNotamResultsLayerOpacity(pct / 100);
        else if (layer && typeof layer.setOpacity === 'function') layer.setOpacity(pct / 100);
        saveCurrentProfilePreferences();
      });
    }
  });

  // Bouton « Effacer » de la couche NOTAM (cercles de résultats SOFIA / Autorouter)
  const btnClearNotam = document.getElementById('btn-layer-clear-notam');
  if (btnClearNotam && !btnClearNotam._casdarBound) {
    btnClearNotam._casdarBound = true;
    btnClearNotam.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (typeof window.clearNotamMapCircles === 'function') {
        window.clearNotamMapCircles();
      } else {
        window.casdarNotamResultsGroup?.clearLayers();
      }
      showToast('Cercles de résultats NOTAM effacés de la carte.', 'info', 2200);
    });
  }

  // Familles Adhésion & Prospection
  const vectorFamilyDefs = [
    { visKey: 'adhesionVisible', opKey: 'adhesionOpacity', groupGetter: () => adhesionLayerGroup, toggleId: 'layer-toggle-fam-adhesion', sliderId: 'layer-opacity-fam-adhesion', valId: 'layer-opacity-val-fam-adhesion' },
    { visKey: 'prospectionVisible', opKey: 'prospectionOpacity', groupGetter: () => prospectionLayerGroup, toggleId: 'layer-toggle-fam-prospection', sliderId: 'layer-opacity-fam-prospection', valId: 'layer-opacity-val-fam-prospection' }
  ];

  vectorFamilyDefs.forEach(({ visKey, opKey, groupGetter, toggleId, sliderId, valId }) => {
    const toggleEl = document.getElementById(toggleId);
    const sliderEl = document.getElementById(sliderId);
    const valEl = document.getElementById(valId);

    if (toggleEl && !toggleEl._casdarBound) {
      toggleEl._casdarBound = true;
      toggleEl.addEventListener('change', () => {
        if (isAdherent() && visKey === 'adhesionVisible') {
          toggleEl.checked = true;
          return;
        }
        familyLayersState[visKey] = toggleEl.checked;
        const g = groupGetter();
        if (g && map) {
          if (toggleEl.checked && !map.hasLayer(g)) map.addLayer(g);
          else if (!toggleEl.checked && map.hasLayer(g)) map.removeLayer(g);
        }
        saveCurrentProfilePreferences();
      });
    }

    if (sliderEl && !sliderEl._casdarBound) {
      sliderEl._casdarBound = true;
      sliderEl.addEventListener('input', () => {
        const minPct = (isAdherent() && opKey === 'adhesionOpacity') ? 15 : 0;
        const pct = Math.max(minPct, Math.min(100, parseInt(sliderEl.value, 10) || 0));
        if (valEl) valEl.textContent = `${pct}%`;
        familyLayersState[opKey] = pct / 100;
        applyFamilyPanesOpacity();
        saveCurrentProfilePreferences();
      });
    }
  });

  // Barre maîtresse « Zones statut rouge (drone) » dans le sous-menu Drone
  const interToggleEl = document.getElementById('layer-toggle-interdiction');
  const interSliderEl = document.getElementById('layer-opacity-interdiction');

  if (interToggleEl && !interToggleEl._casdarBound) {
    interToggleEl._casdarBound = true;
    interToggleEl.addEventListener('change', () => {
      const rawPct = interSliderEl ? parseInt(interSliderEl.value, 10) : Math.round(statusOpacities.interdiction * 100);
      const pct = Number.isFinite(rawPct) ? Math.max(0, Math.min(100, rawPct)) : 55;
      window.applyMasterRedZoneBarChange(interToggleEl.checked, pct / 100);
    });
  }

  if (interSliderEl && !interSliderEl._casdarBound) {
    interSliderEl._casdarBound = true;
    interSliderEl.addEventListener('input', () => {
      const pct = Math.max(0, Math.min(100, parseInt(interSliderEl.value, 10) || 0));
      window.applyMasterRedZoneBarChange(true, pct / 100);
    });
  }

  const btnAddQgis = document.getElementById('btn-add-qgis-layer');
  if (btnAddQgis && !btnAddQgis._casdarBound) {
    btnAddQgis._casdarBound = true;
    btnAddQgis.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      window.openAddQgisLayerModal();
    });
  }
}

function bindQuickZooms() {
  document.querySelectorAll('.btn-quick-zoom').forEach((btn) => {
    if (btn._casdarBound) return;
    btn._casdarBound = true;
    btn.addEventListener('click', () => {
      if (!map) return;
      const targetKey = btn.getAttribute('data-zoom-target');
      if (targetKey === 'couloir') {
        explicitProjectFitUntil = Date.now() + 4000;
        fitMapToActiveCouloir(true);
        closeMobileSidebar();
        return;
      }
      const target = QUICK_ZOOM_TARGETS[targetKey];
      if (!target) return;
      if (target.bounds) map.fitBounds(target.bounds, { padding: [24, 24] });
      else if (target.center) map.setView(target.center, target.zoom || 14);
      closeMobileSidebar();
    });
  });
}

function handleGlobalMapClick(e) {
  if (!e || !e.latlng) return;
  if (window.casdarNotamPickActive && typeof window.handleNotamGpsMapClick === 'function') {
    window.handleNotamGpsMapClick(e);
    return;
  }
  if (measureMode !== null) {
    handleMeasureMapClick(e);
    return;
  }
  if (isAdmin() && currentTool === 'couloir_edit') {
    if (getActivePerimeterType() === 'couloir') {
      insertPointSmartlyOnAxis(e.latlng.lng, e.latlng.lat);
      refreshCouloirOverlay();
      renderCouloirEditHandles();
    }
    return;
  }
  if (isAdmin() && currentTool === 'inspect_rpg' && typeof handleInspectRpgClick === 'function') {
    handleInspectRpgClick(e.latlng);
    return;
  }
  if (typeof handleToolsMapClick === 'function') {
    handleToolsMapClick(e);
  }
}

function handleGlobalMapMouseMove(e) {
  if (measureMode !== null) {
    handleMeasureMouseMove(e);
    return;
  }
  if (typeof handleToolsMapMouseMove === 'function') {
    handleToolsMapMouseMove(e);
  }
}

function handleGlobalMapDblClick(e) {
  if (measureMode !== null) {
    L.DomEvent.stop(e);
    finishMeasurement();
    return;
  }
  if (typeof handleToolsMapDblClick === 'function') {
    handleToolsMapDblClick(e);
  }
}

// =========================================================================
// 9. SERVICES GEOAPI COMMUNES (CODE POSTAL AFFICHÉ, INSEE EN COULISSES)
//    & FLUX WFS IGN (CADASTRE, RPG, BD FORÊT V2)
// =========================================================================
function getActiveProjectDepartmentCodes() {
  const depts = new Set();
  const qz = Array.isArray(activeProject?.quick_zooms) ? activeProject.quick_zooms : [];
  qz.forEach((item) => {
    const insee = String(item?.insee || '').trim();
    if (insee.length >= 2) {
      depts.add(insee.startsWith('97') ? insee.slice(0, 3) : insee.slice(0, 2));
    }
  });
  return depts;
}

async function searchCommunesGeoApi(rawInput) {
  const q = String(rawInput || '').trim();
  if (q.length < 2) return [];

  const parenMatch = q.match(/\(\s*(\d{2}[0-9AB]\d{2})\s*\)/i);
  const parenCode = parenMatch ? parenMatch[1].toUpperCase() : '';
  const textWithoutParens = q.replace(/\([^)]*\)/g, '').trim();

  const results = [];
  const seen = new Set();
  const pushUnique = (item) => {
    if (item && item.code && !seen.has(item.code)) {
      seen.add(item.code);
      rememberCommunePostalCode(item.code, item.codesPostaux);
      results.push(item);
    }
  };

  try {
    if (!textWithoutParens || /^\d{2}[0-9AB]\d{2}$/i.test(q)) {
      const codeQuery = (parenCode || q).toUpperCase();
      const queries = [];
      if (/^\d{5}$/.test(codeQuery)) {
        queries.push(
          fetch(`https://geo.api.gouv.fr/communes?codePostal=${encodeURIComponent(codeQuery)}&fields=nom,code,codesPostaux,codeDepartement,centre&limit=15`)
        );
      }
      queries.push(
        fetch(`https://geo.api.gouv.fr/communes/${encodeURIComponent(codeQuery)}?fields=nom,code,codesPostaux,codeDepartement,centre`)
      );

      const settled = await Promise.allSettled(queries);
      for (const res of settled) {
        if (res.status === 'fulfilled' && res.value.ok) {
          const payload = await res.value.json();
          if (Array.isArray(payload)) payload.forEach(pushUnique);
          else pushUnique(payload);
        }
      }
    } else {
      const resp = await fetch(
        `https://geo.api.gouv.fr/communes?nom=${encodeURIComponent(textWithoutParens)}&fields=nom,code,codesPostaux,codeDepartement,centre&boost=population&limit=15`
      );
      if (resp.ok) {
        const arr = await resp.json();
        if (Array.isArray(arr)) arr.forEach(pushUnique);
      }
    }
  } catch (err) {
    console.warn('Erreur geo.api.gouv.fr :', err);
  }

  const boostDepts = getActiveProjectDepartmentCodes();
  results.sort((a, b) => {
    if (parenCode) {
      const aExact = (a.code === parenCode || (Array.isArray(a.codesPostaux) && a.codesPostaux.includes(parenCode))) ? 1 : 0;
      const bExact = (b.code === parenCode || (Array.isArray(b.codesPostaux) && b.codesPostaux.includes(parenCode))) ? 1 : 0;
      if (aExact !== bExact) return bExact - aExact;
    }
    if (boostDepts.size > 0) {
      const aMatch = boostDepts.has(String(a.codeDepartement || '')) ? 1 : 0;
      const bMatch = boostDepts.has(String(b.codeDepartement || '')) ? 1 : 0;
      if (aMatch !== bMatch) return bMatch - aMatch;
    }
    return 0;
  });

  return results;
}

async function resolveCommuneInsee(communeText, hiddenInseeVal = '') {
  const explicitInsee = String(hiddenInseeVal || '').trim().toUpperCase();
  if (/^\d{2}[0-9AB]\d{2}$/.test(explicitInsee)) {
    const cleanLabel = stripTrailingCodeInParens(communeText);
    const cp = getCachedPostalCode(explicitInsee) || await resolvePostalCodeByInsee(explicitInsee);
    return {
      code: explicitInsee,
      nom: cleanLabel || explicitInsee,
      cp
    };
  }

  const list = await searchCommunesGeoApi(communeText);
  if (list.length > 0) {
    const best = list[0];
    const cp = extractPrimaryPostalCode(best, best.code);
    return {
      code: best.code,
      nom: best.nom,
      cp
    };
  }
  return null;
}

async function fetchCommuneContourByInsee(codeInsee) {
  const code = String(codeInsee || '').trim().toUpperCase();
  if (!code) return null;
  const resp = await fetch(`https://geo.api.gouv.fr/communes/${encodeURIComponent(code)}?fields=nom,code,codesPostaux,contour,centre`);
  if (!resp.ok) throw new Error(`Contour communal introuvable (${code})`);
  const data = await resp.json();
  if (data?.code) rememberCommunePostalCode(data.code, data.codesPostaux);
  return data;
}

async function buildCommunesEnvelopeGeojson(inseeCodes = []) {
  const features = [];
  for (const code of inseeCodes) {
    try {
      const c = await fetchCommuneContourByInsee(code);
      if (c?.contour) features.push(turf.feature(c.contour));
    } catch (_) { /* ignore */ }
  }
  const unionGeom = safeTurfUnionFeatures(features);
  return unionGeom ? simplifyParcelGeometry(unionGeom, 0.00005) : null;
}

// --- Cadastre IGN Apicarto ---
function formatCadastreSection(rawSection) {
  const cleaned = String(rawSection || '').toUpperCase().replace(/[^A-Z0-9]/g, '').trim();
  if (!cleaned) return '';
  if (cleaned.length === 1) return `0${cleaned}`;
  if (cleaned.length === 2) return cleaned;
  return cleaned.slice(-2);
}

function formatCadastreNumero(rawNumero) {
  const digits = String(rawNumero || '').replace(/\D/g, '');
  if (!digits) return '';
  return digits.slice(-4).padStart(4, '0');
}

async function fetchCadastreParcelAtPoint(lat, lng) {
  const pointGeom = JSON.stringify({
    type: 'Point',
    coordinates: [Number(lng), Number(lat)]
  });
  const url = `https://apicarto.ign.fr/api/cadastre/parcelle?geom=${encodeURIComponent(pointGeom)}`;
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`Cadastre HTTP ${resp.status}`);
  const fc = await resp.json();
  const features = Array.isArray(fc?.features) ? fc.features : [];
  if (features.length === 0) return null;

  const feat = features[0];
  const props = feat.properties || {};
  const nomCom = props.nom_com || '';
  const codeInsee = String(props.code_insee || '').trim().toUpperCase();
  const codePostal = codeInsee
    ? (getCachedPostalCode(codeInsee) || await resolvePostalCodeByInsee(codeInsee))
    : '';
  const sec = formatCadastreSection(props.section || '');
  const num = formatCadastreNumero(props.numero || '');
  const cadKey = `cad_${codeInsee}_${props.com_abs || '000'}_${sec}_${num}`;
  const surfaceHa = props.contenance
    ? Math.round((Number(props.contenance) / 10000) * 100) / 100
    : computeGeojsonAreaHa(feat);

  const fallbackComLabel = nomCom || codePostal || codeInsee;

  feat.properties = {
    ...props,
    sourceType: 'cadastre',
    nom_com: nomCom,
    code_insee: codeInsee,
    code_postal: codePostal,
    section: sec,
    numero: num,
    cadKey,
    refLabel: `${fallbackComLabel} ${sec} ${num}`.trim(),
    shortChip: `${fallbackComLabel} ${sec} ${num}`.trim(),
    surfaceHa
  };
  return feat;
}

// --- RPG IGN WFS (RPG.LATEST:parcelles_graphiques) ---
function resolveRpgCultureDetails(rawProps) {
  if (!rawProps) return null;
  const codeCultu = String(rawProps.code_cultu || rawProps.CODE_CULTU || '').trim().toUpperCase();
  const rawGroup = String(rawProps.code_group || rawProps.CODE_GROUP || '').trim();
  const parsedGrp = parseInt(rawGroup, 10);
  const dictEntry = codeCultu && PAC_CULTURE_DICT[codeCultu] ? PAC_CULTURE_DICT[codeCultu] : null;
  const codeGroup = Number.isFinite(parsedGrp)
    ? String(parsedGrp).padStart(2, '0')
    : (dictEntry ? dictEntry[0] : '');

  const groupInfo = RPG_GROUPS[codeGroup] || null;
  const explicitLabel = rawProps.lbl_cultu || rawProps.libelle_culture || rawProps.nom_cultu || '';
  const cultureLabel =
    (dictEntry ? dictEntry[1] : '') ||
    explicitLabel ||
    (groupInfo ? groupInfo.label : (codeCultu ? `Culture PAC ${codeCultu}` : ''));

  if (!codeCultu && !codeGroup && !explicitLabel) return null;

  const formattedString = normalizeCultureFormatB(codeCultu || cultureLabel, codeGroup);
  const surfParc = rawProps.surf_parc !== undefined && rawProps.surf_parc !== null
    ? Number(rawProps.surf_parc)
    : null;

  const derobee1 = String(rawProps.culture_d1 || '').trim().toUpperCase();
  const derobee2 = String(rawProps.culture_d2 || '').trim().toUpperCase();
  const derobees = [derobee1, derobee2].filter(Boolean).map((c) => normalizeCultureFormatB(c));

  const rawId = rawProps.id_parcel || rawProps.ID_PARCEL ||
    (rawProps.num_ilot ? `${rawProps.num_ilot}-${rawProps.num_parcel || '1'}` : '');

  return {
    codeCultu: codeCultu || (codeGroup ? `GRP-${codeGroup}` : 'RPG'),
    cultureLabel: cultureLabel || formattedString,
    codeGroup,
    groupLabel: groupInfo ? groupInfo.label : '',
    color: groupInfo ? groupInfo.color : '#84cc16',
    surfParcHa: Number.isFinite(surfParc) ? surfParc : null,
    idParcel: String(rawId || ''),
    millesime: rawProps._millesime || 'RPG IGN (LATEST)',
    derobees,
    formattedString
  };
}

async function queryWfsRpgLatestBbox(minLng, minLat, maxLng, maxLat, maxCount = 40, startIndex = 0) {
  const bboxStr = `${minLng.toFixed(6)},${minLat.toFixed(6)},${maxLng.toFixed(6)},${maxLat.toFixed(6)},CRS:84`;
  const wfsUrl =
    'https://data.geopf.fr/wfs/ows?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature' +
    '&TYPENAMES=RPG.LATEST:parcelles_graphiques&SRSNAME=CRS:84' +
    `&BBOX=${encodeURIComponent(bboxStr)}&COUNT=${maxCount}&STARTINDEX=${startIndex}&OUTPUTFORMAT=application/json`;

  const resp = await fetch(wfsUrl);
  if (!resp.ok) throw new Error(`WFS RPG HTTP ${resp.status}`);
  const fc = await resp.json();
  return Array.isArray(fc?.features) ? fc.features : [];
}

async function fetchRpgForGeometry(geojsonOrGeom) {
  if (!geojsonOrGeom || typeof turf === 'undefined') return null;
  const pure = extractPureGeometry(geojsonOrGeom);
  if (!pure) return null;
  const targetFeature = turf.feature(pure);

  try {
    const [minLng, minLat, maxLng, maxLat] = turf.bbox(targetFeature);
    const pad = 0.0002;
    const candidates = await queryWfsRpgLatestBbox(minLng - pad, minLat - pad, maxLng + pad, maxLat + pad, 60);

    let bestMatch = null;
    let bestOverlapSqm = 0;

    for (const cand of candidates) {
      if (!cand?.geometry) continue;
      let overlapSqm = 0;
      try {
        if (!turf.booleanIntersects(targetFeature, cand)) continue;
        const inter = turf.intersect(targetFeature, turf.feature(cand.geometry));
        if (inter?.geometry) overlapSqm = turf.area(inter);
      } catch (_) {
        try {
          const ptRpg = turf.pointOnFeature(cand);
          if (turf.booleanPointInPolygon(ptRpg, targetFeature)) {
            overlapSqm = Math.min(turf.area(cand), turf.area(targetFeature)) * 0.5;
          }
        } catch (__) { overlapSqm = 0; }
      }

      if (overlapSqm > bestOverlapSqm && overlapSqm > 15) {
        cand.properties = { ...(cand.properties || {}), _millesime: 'RPG IGN (LATEST)' };
        const details = resolveRpgCultureDetails(cand.properties);
        if (details) {
          bestOverlapSqm = overlapSqm;
          bestMatch = {
            feature: cand,
            details,
            overlapHa: Math.round((overlapSqm / 10000) * 100) / 100
          };
        }
      }
    }

    if (bestMatch) return bestMatch;
  } catch (wfsErr) {
    console.warn('Recherche surfacique WFS RPG.LATEST repliée sur point central :', wfsErr);
  }

  const center = getGeometryCenterLatLng(targetFeature);
  if (center) return fetchRpgAtPoint(center.lat, center.lng, null, true);
  return null;
}

async function fetchRpgAtPoint(lat, lng, fallbackCadastreFeature = null, skipGeomFallback = false) {
  const numLat = Number(lat);
  const numLng = Number(lng);
  const turfPt = turf.point([numLng, numLat]);

  try {
    const d = 0.00035;
    const feats = await queryWfsRpgLatestBbox(numLng - d, numLat - d, numLng + d, numLat + d, 15);
    if (feats.length > 0) {
      let chosen = feats.find((f) => {
        try { return turf.booleanPointInPolygon(turfPt, f); } catch (_) { return false; }
      });

      if (!chosen) {
        let minDistM = Infinity;
        feats.forEach((f) => {
          try {
            const polyLine = turf.polygonToLine(f);
            const distKm = turf.pointToLineDistance(turfPt, polyLine, { units: 'kilometers' });
            if (distKm * 1000 < 8 && distKm * 1000 < minDistM) {
              minDistM = distKm * 1000;
              chosen = f;
            }
          } catch (_) { /* ignore */ }
        });
      }

      if (chosen) {
        chosen.properties = { ...(chosen.properties || {}), _millesime: 'RPG IGN (LATEST)' };
        const details = resolveRpgCultureDetails(chosen.properties);
        if (details) return { feature: chosen, details };
      }
    }
  } catch (wfsErr) {
    console.warn('WFS RPG.LATEST indisponible au point, essai Apicarto :', wfsErr);
  }

  if (!skipGeomFallback && fallbackCadastreFeature?.geometry) {
    const byGeom = await fetchRpgForGeometry(fallbackCadastreFeature);
    if (byGeom) return byGeom;
  }

  const encodedGeom = encodeURIComponent(JSON.stringify({ type: 'Point', coordinates: [numLng, numLat] }));
  for (const year of ['2023', '2022']) {
    try {
      const resp = await fetch(`https://apicarto.ign.fr/api/rpg/v2?annee=${year}&geom=${encodedGeom}`);
      if (resp.ok) {
        const fc = await resp.json();
        const feats = Array.isArray(fc?.features) ? fc.features : [];
        if (feats.length > 0) {
          const chosen = feats[0];
          chosen.properties = { ...(chosen.properties || {}), _millesime: `RPG ${year}` };
          const details = resolveRpgCultureDetails(chosen.properties);
          if (details) return { feature: chosen, details };
        }
      }
    } catch (_) { /* ignore */ }
  }

  return null;
}

// --- BD Forêt® v2 & Forêts Publiques ONF WFS (Géoplateforme IGN) ---
async function queryWfsBdForetBbox(minLng, minLat, maxLng, maxLat, maxCount = 50, sourceType = 'bdforet', startIndex = 0) {
  const typeName = sourceType === 'foret_publique'
    ? 'BDTOPO_V3:foret_publique'
    : 'LANDCOVER.FORESTINVENTORY.V2:formation_vegetale';

  const bboxStr = `${minLng.toFixed(6)},${minLat.toFixed(6)},${maxLng.toFixed(6)},${maxLat.toFixed(6)},CRS:84`;
  const wfsUrl =
    'https://data.geopf.fr/wfs/ows?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature' +
    `&TYPENAMES=${encodeURIComponent(typeName)}&SRSNAME=CRS:84` +
    `&BBOX=${encodeURIComponent(bboxStr)}&COUNT=${maxCount}&STARTINDEX=${startIndex}&OUTPUTFORMAT=application/json`;

  const resp = await fetch(wfsUrl);
  if (!resp.ok) throw new Error(`WFS Forêt (${typeName}) HTTP ${resp.status}`);
  const fc = await resp.json();
  return Array.isArray(fc?.features) ? fc.features : [];
}

async function fetchBdForetAtPoint(lat, lng) {
  const numLat = Number(lat);
  const numLng = Number(lng);
  const turfPt = turf.point([numLng, numLat]);
  const d = 0.00045;

  const [vegRes, pubRes] = await Promise.allSettled([
    queryWfsBdForetBbox(numLng - d, numLat - d, numLng + d, numLat + d, 20, 'bdforet'),
    queryWfsBdForetBbox(numLng - d, numLat - d, numLng + d, numLat + d, 10, 'foret_publique')
  ]);

  const findContaining = (feats) => (feats || []).find((f) => {
    try { return f?.geometry && turf.booleanPointInPolygon(turfPt, f); } catch (_) { return false; }
  });

  const vegFeat = vegRes.status === 'fulfilled' ? findContaining(vegRes.value) : null;
  const pubFeat = pubRes.status === 'fulfilled' ? findContaining(pubRes.value) : null;

  if (!vegFeat && !pubFeat) return null;

  const primaryFeat = vegFeat || pubFeat;
  const details = vegFeat
    ? resolveBdForetDetails(vegFeat.properties)
    : resolveBdForetDetails(pubFeat.properties);
  const publicDetails = pubFeat ? resolveBdForetDetails(pubFeat.properties) : null;

  return {
    feature: primaryFeat,
    details,
    publicForestFeature: pubFeat || null,
    publicForestDetails: publicDetails
  };
}

async function fetchBdForetForGeometry(geojsonOrGeom) {
  const pure = extractPureGeometry(geojsonOrGeom);
  if (!pure || typeof turf === 'undefined') return null;
  const targetFeature = turf.feature(pure);

  try {
    const [minLng, minLat, maxLng, maxLat] = turf.bbox(targetFeature);
    const pad = 0.00025;
    const candidates = await queryWfsBdForetBbox(minLng - pad, minLat - pad, maxLng + pad, maxLat + pad, 80, 'bdforet');

    let bestDetails = null;
    let bestOverlapSqm = 0;
    let totalWoodedSqm = 0;
    const woodedPieces = [];

    for (const cand of candidates) {
      if (!cand?.geometry) continue;
      try {
        if (!turf.booleanIntersects(targetFeature, cand)) continue;
        const inter = turf.intersect(targetFeature, turf.feature(cand.geometry));
        if (!inter?.geometry) continue;
        const sqm = turf.area(inter);
        if (sqm < 20) continue;

        totalWoodedSqm += sqm;
        woodedPieces.push(inter);

        const det = resolveBdForetDetails(cand.properties);
        if (det && sqm > bestOverlapSqm) {
          bestOverlapSqm = sqm;
          bestDetails = det;
        }
      } catch (_) { /* ignore self-intersection */ }
    }

    if (woodedPieces.length > 0) {
      const unionWood = safeTurfUnionFeatures(woodedPieces);
      const cleanedWood = safeCleanDiffGeom(unionWood, false);
      return {
        details: bestDetails,
        woodedGeometry: cleanedWood ? simplifyParcelGeometry(cleanedWood) : null,
        woodedAreaHa: Math.round((totalWoodedSqm / 10000) * 100) / 100
      };
    }
  } catch (err) {
    console.warn('Analyse surfacique BD Forêt® v2 repliée sur point central :', err);
  }

  const center = getGeometryCenterLatLng(targetFeature);
  if (center) {
    const ptRes = await fetchBdForetAtPoint(center.lat, center.lng);
    if (ptRes?.details) {
      return {
        details: ptRes.details,
        woodedGeometry: null,
        woodedAreaHa: 0
      };
    }
  }
  return null;
}

async function detectIgnThemeCultureOrForest(geojsonOrGeom) {
  if (isForetTheme()) {
    const foretRes = await fetchBdForetForGeometry(geojsonOrGeom);
    if (foretRes?.details?.formattedString) {
      return { source: 'bdforet', formattedString: foretRes.details.formattedString, details: foretRes.details, foretRes };
    }
    const rpgRes = await fetchRpgForGeometry(geojsonOrGeom);
    if (rpgRes?.details?.formattedString) {
      return { source: 'rpg', formattedString: rpgRes.details.formattedString, details: rpgRes.details };
    }
    return null;
  }

  const rpgRes = await fetchRpgForGeometry(geojsonOrGeom);
  if (rpgRes?.details?.formattedString) {
    return { source: 'rpg', formattedString: rpgRes.details.formattedString, details: rpgRes.details };
  }
  const foretRes = await fetchBdForetForGeometry(geojsonOrGeom);
  if (foretRes?.details?.formattedString) {
    return { source: 'bdforet', formattedString: foretRes.details.formattedString, details: foretRes.details, foretRes };
  }
  return null;
}

// =========================================================================
// 10. RECHERCHE ADRESSE POSTALE (BAN) & RECHERCHE CADASTRALE (SANS ONCLICK)
// =========================================================================
async function searchPostalAddress(query) {
  const q = (query || '').trim();
  const resultsList = document.getElementById('address-search-results');
  if (!resultsList) return;

  if (q.length < 3) {
    resultsList.innerHTML = '';
    resultsList.classList.add('hidden');
    return;
  }

  const refLat = Number(activeProject?.center_lat) || 43.2925;
  const refLng = Number(activeProject?.center_lng) || 1.2264;

  try {
    const url = `https://api-adresse.data.gouv.fr/search/?q=${encodeURIComponent(q)}&lat=${refLat}&lon=${refLng}&limit=8`;
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const json = await resp.json();
    const features = Array.isArray(json.features) ? json.features : [];

    features.forEach((f) => {
      const p = f?.properties;
      if (p?.citycode && p?.postcode) {
        rememberCommunePostalCode(p.citycode, p.postcode);
      }
    });

    const boostDepts = getActiveProjectDepartmentCodes();
    if (boostDepts.size > 0) {
      features.sort((a, b) => {
        const codeA = String(a?.properties?.citycode || a?.properties?.postcode || '');
        const codeB = String(b?.properties?.citycode || b?.properties?.postcode || '');
        const matchA = Array.from(boostDepts).some((d) => codeA.startsWith(d)) ? 1 : 0;
        const matchB = Array.from(boostDepts).some((d) => codeB.startsWith(d)) ? 1 : 0;
        if (matchA !== matchB) return matchB - matchA;
        return (b?.properties?.score || 0) - (a?.properties?.score || 0);
      });
    }

    if (features.length === 0) {
      resultsList.innerHTML = '<li class="px-3 py-2 text-slate-500 italic">Aucune adresse trouvée.</li>';
      resultsList.classList.remove('hidden');
      return;
    }

    const typeLabels = {
      housenumber: 'Adresse',
      street: 'Voie',
      locality: 'Lieu-dit',
      municipality: 'Commune'
    };

    resultsList.innerHTML = '';
    features.forEach((feat) => {
      const props = feat.properties || {};
      const coords = feat.geometry?.coordinates || [];
      if (coords.length < 2) return;

      const li = document.createElement('li');
      li.className = 'px-3 py-2 hover:bg-sky-50 cursor-pointer flex items-start justify-between gap-2 transition';
      const badgeLabel = typeLabels[props.type] || 'Lieu';
      li.innerHTML = `
        <div class="min-w-0">
          <p class="font-semibold text-slate-800 truncate">${escapeHtml(props.name || props.label || '')}</p>
          <p class="text-[11px] text-slate-500 truncate">${escapeHtml(props.postcode || '')} ${escapeHtml(props.city || '')}</p>
        </div>
        <span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] font-semibold shrink-0">
          ${escapeHtml(badgeLabel)}
        </span>
      `;
      li.addEventListener('click', () => selectAddressResult(feat));
      resultsList.appendChild(li);
    });

    resultsList.classList.remove('hidden');
  } catch (err) {
    console.warn('Erreur recherche BAN :', err);
    resultsList.innerHTML = '<li class="px-3 py-2 text-red-600">Service d’adresse indisponible.</li>';
    resultsList.classList.remove('hidden');
  }
}

function selectAddressResult(feature) {
  if (!map || !feature?.geometry) return;
  const [rawLng, rawLat] = feature.geometry.coordinates;
  const lat = Number(rawLat);
  const lng = Number(rawLng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

  const props = feature.properties || {};
  const resultsList = document.getElementById('address-search-results');
  const input = document.getElementById('address-search-input');

  if (input) input.value = props.label || props.name || '';
  resultsList?.classList.add('hidden');

  window.clearSearchHighlight();
  const targetZoom = props.type === 'municipality' ? 14 : 17;
  map.setView([lat, lng], targetZoom);

  const marker = L.circleMarker([lat, lng], {
    pane: 'selectionPane',
    radius: 8,
    color: '#ffffff',
    weight: 2.5,
    fillColor: '#0284c7',
    fillOpacity: 0.95
  }).addTo(searchHighlightLayerGroup);

  const gmapsUrl = `https://www.google.com/maps/search/?api=1&query=${lat.toFixed(6)},${lng.toFixed(6)}`;
  const inspectLabel = isForetTheme() ? 'Inspecter Forêt' : 'Inspecter RPG';
  const inspectBtnHtml = isAdmin()
    ? `<button type="button" data-map-action="inspect-point" data-lat="${lat.toFixed(6)}" data-lng="${lng.toFixed(6)}"
        class="flex-1 px-2.5 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-500 text-white text-[11px] font-bold transition">
        <i class="fa-solid ${isForetTheme() ? 'fa-tree' : 'fa-wheat-awn'} mr-1"></i>${escapeHtml(inspectLabel)}
      </button>`
    : '';

  const popupHtml = buildDraggablePopupHtml(
    '<i class="fa-solid fa-location-dot text-sky-400"></i><span>Adresse localisée</span>',
    `
      <div class="p-3 space-y-2 text-xs text-slate-700">
        <div class="flex items-start justify-between gap-2">
          <div>
            <p class="font-bold text-slate-900">${escapeHtml(props.name || props.label || 'Adresse')}</p>
            <p class="text-[11px] text-slate-500">${escapeHtml(props.postcode || '')} ${escapeHtml(props.city || '')}</p>
          </div>
          <a href="${escapeHtml(gmapsUrl)}" target="_blank" rel="noopener noreferrer"
            title="Ouvrir dans Google Maps" class="btn-gmaps-target px-2 py-1 shrink-0">
            <i class="fa-solid fa-location-crosshairs text-sky-600"></i>
          </a>
        </div>
        <p class="font-mono text-[10px] text-slate-500">GPS : ${lat.toFixed(5)}, ${lng.toFixed(5)}</p>
        <div class="flex items-center gap-1.5 pt-1">
          ${inspectBtnHtml}
          <button type="button" data-map-action="clear-search-highlight"
            class="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-700 text-[11px] font-semibold transition">
            Effacer
          </button>
        </div>
      </div>
    `
  );

  marker.bindPopup(popupHtml).openPopup();
  closeMobileSidebar();
}

window.clearSearchHighlight = function clearSearchHighlight() {
  searchHighlightLayerGroup?.clearLayers();
  map?.closePopup();
};

function initAddressSearch() {
  const input = document.getElementById('address-search-input');
  const btnClear = document.getElementById('btn-address-clear');
  const btnSearch = document.getElementById('btn-address-search');
  const resultsList = document.getElementById('address-search-results');
  if (!input) return;

  input.addEventListener('input', () => {
    const val = input.value.trim();
    btnClear?.classList.toggle('hidden', val.length === 0);
    if (addressSearchTimer) clearTimeout(addressSearchTimer);
    addressSearchTimer = setTimeout(() => searchPostalAddress(val), 280);
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (addressSearchTimer) clearTimeout(addressSearchTimer);
      searchPostalAddress(input.value);
    }
  });

  btnSearch?.addEventListener('click', () => {
    if (addressSearchTimer) clearTimeout(addressSearchTimer);
    searchPostalAddress(input.value);
  });

  btnClear?.addEventListener('click', () => {
    input.value = '';
    btnClear.classList.add('hidden');
    if (resultsList) {
      resultsList.innerHTML = '';
      resultsList.classList.add('hidden');
    }
    window.clearSearchHighlight();
  });
}

// --- Recherche Cadastrale (affichage Code Postal, INSEE conservé dans #cad-search-insee) ---
function setCadSearchFeedback(msg, isError = true) {
  const fb = document.getElementById('cad-search-feedback');
  if (!fb) return;
  if (!msg) {
    fb.textContent = '';
    fb.classList.add('hidden');
    return;
  }
  fb.textContent = msg;
  fb.className = isError
    ? 'text-[11px] font-medium text-red-600'
    : 'text-[11px] font-medium text-emerald-700';
  fb.classList.remove('hidden');
}

async function handleCadastreSearchSubmit(e) {
  if (e) e.preventDefault();

  const communeInput = document.getElementById('cad-search-commune');
  const inseeInput = document.getElementById('cad-search-insee');
  const sectionInput = document.getElementById('cad-search-section');
  const numeroInput = document.getElementById('cad-search-numero');
  const suggestionsEl = document.getElementById('cad-commune-suggestions');

  suggestionsEl?.classList.add('hidden');

  const communeRaw = (communeInput?.value || '').trim();
  const sectionFormatted = formatCadastreSection(sectionInput?.value || '');
  const numeroFormatted = formatCadastreNumero(numeroInput?.value || '');

  if (!communeRaw) {
    setCadSearchFeedback('Veuillez indiquer une commune ou un code postal.');
    return;
  }
  if (!sectionFormatted || !numeroFormatted) {
    setCadSearchFeedback('Veuillez renseigner la Section (ex : AB ou A) et le Numéro (ex : 142).');
    return;
  }

  if (sectionInput) sectionInput.value = sectionFormatted;
  if (numeroInput) numeroInput.value = numeroFormatted;

  setCadSearchFeedback('Recherche de la parcelle cadastrale IGN…', false);

  try {
    const resolved = await resolveCommuneInsee(communeRaw, inseeInput?.value);
    if (!resolved?.code) {
      setCadSearchFeedback('Commune introuvable. Choisissez une suggestion dans la liste.');
      return;
    }

    const cp = resolved.cp || getCachedPostalCode(resolved.code) || await resolvePostalCodeByInsee(resolved.code);
    const displayCommuneCp = formatCommuneWithCp(resolved.nom, cp, resolved.code);

    if (inseeInput) inseeInput.value = resolved.code;
    if (communeInput) communeInput.value = displayCommuneCp;

    const apiUrl =
      `https://apicarto.ign.fr/api/cadastre/parcelle?code_insee=${encodeURIComponent(resolved.code)}` +
      `&section=${encodeURIComponent(sectionFormatted)}&numero=${encodeURIComponent(numeroFormatted)}`;
    const resp = await fetch(apiUrl);
    if (!resp.ok) throw new Error(`Apicarto HTTP ${resp.status}`);

    const fc = await resp.json();
    const features = Array.isArray(fc?.features) ? fc.features : [];

    if (features.length === 0) {
      setCadSearchFeedback(`Aucune parcelle ${sectionFormatted} ${numeroFormatted} trouvée sur ${displayCommuneCp}.`);
      return;
    }

    const feature = features[0];
    const props = feature.properties || {};
    const nomCom = props.nom_com || resolved.nom || displayCommuneCp;
    const codeInsee = String(props.code_insee || resolved.code).toUpperCase();
    const sec = formatCadastreSection(props.section || sectionFormatted);
    const num = formatCadastreNumero(props.numero || numeroFormatted);
    const cadKey = sanitizeSafeParcelId(`cad_${codeInsee}_${props.com_abs || '000'}_${sec}_${num}`, 'cad');
    const surfaceHa = props.contenance
      ? Math.round((Number(props.contenance) / 10000) * 100) / 100
      : computeGeojsonAreaHa(feature);

    feature.properties = {
      ...props,
      sourceType: 'cadastre',
      nom_com: nomCom,
      code_insee: codeInsee,
      code_postal: cp,
      section: sec,
      numero: num,
      cadKey,
      refLabel: `${nomCom} ${sec} ${num}`,
      shortChip: `${nomCom} ${sec} ${num}`,
      surfaceHa
    };
    lastSearchedCadastreMap.set(cadKey, feature);

    window.clearSearchHighlight();
    const layer = L.geoJSON(feature, {
      pane: 'selectionPane',
      style: {
        color: '#0284c7',
        weight: 3.5,
        fillColor: '#38bdf8',
        fillOpacity: 0.32
      }
    }).addTo(searchHighlightLayerGroup);

    const bounds = layer.getBounds();
    if (bounds.isValid()) {
      map.fitBounds(bounds, { maxZoom: 18, padding: [55, 55] });
    }

    const center = getGeometryCenterLatLng(feature) || bounds.getCenter();
    const gmapsUrl = `https://www.google.com/maps/search/?api=1&query=${center.lat.toFixed(6)},${center.lng.toFixed(6)}`;
    const headerCommuneDisplay = formatCommuneWithCp(nomCom, cp, codeInsee);

    let actionBtnHtml = '';
    if (isAdherent() && canDeclareOnActiveProject()) {
      actionBtnHtml = `
        <button type="button" data-map-action="select-searched-cadastre" data-cad-key="${escapeHtml(cadKey)}"
          class="btn-popup-adh-declare w-full px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition">
          <i class="fa-solid fa-plus"></i>
          <span>Ajouter à ma demande d'adhésion</span>
        </button>
      `;
    } else if (isAdmin()) {
      const readLabel = isForetTheme() ? 'Lire Forêt' : 'Lire RPG';
      actionBtnHtml = `
        <div class="grid grid-cols-2 gap-1.5">
          <button type="button" data-map-action="select-searched-cadastre" data-cad-key="${escapeHtml(cadKey)}"
            class="px-2.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-[11px] font-bold transition">
            <i class="fa-solid fa-plus mr-1"></i>Sélectionner
          </button>
          <button type="button" data-map-action="inspect-searched-cadastre" data-cad-key="${escapeHtml(cadKey)}"
            class="px-2.5 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-500 text-white text-[11px] font-bold transition">
            <i class="fa-solid ${isForetTheme() ? 'fa-tree' : 'fa-wheat-awn'} mr-1"></i>${escapeHtml(readLabel)}
          </button>
        </div>
      `;
    } else if (isVisitor() && canDeclareOnActiveProject()) {
      actionBtnHtml = `
        <button type="button" data-map-action="open-auth-adherent"
          class="w-full px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold transition">
          Se connecter (Adhérent) pour déclarer
        </button>
      `;
    }

    const popupHtml = buildDraggablePopupHtml(
      `<i class="fa-solid fa-border-all text-sky-400"></i><span>Parcelle ${escapeHtml(sec)} ${escapeHtml(num)}</span>`,
      `
        <div class="p-3 space-y-2.5 text-xs text-slate-700">
          <div class="flex items-center justify-between gap-2">
            <span class="font-bold text-slate-900">${escapeHtml(headerCommuneDisplay)}</span>
            <span class="px-2 py-0.5 rounded-full bg-sky-100 text-sky-800 font-extrabold">${formatHa(surfaceHa)}</span>
          </div>
          <div class="flex items-center justify-between gap-2">
            <p class="text-[11px] text-slate-500 font-mono">
              Section ${escapeHtml(sec)} · N° ${escapeHtml(num)}
            </p>
            <a href="${escapeHtml(gmapsUrl)}" target="_blank" rel="noopener noreferrer"
              title="Ouvrir dans Google Maps" class="btn-gmaps-target px-2 py-1 shrink-0">
              <i class="fa-solid fa-location-crosshairs text-sky-600"></i>
              <span>Maps</span>
            </a>
          </div>
          ${actionBtnHtml}
        </div>
      `
    );

    L.popup({ autoPan: true })
      .setLatLng([center.lat, center.lng])
      .setContent(popupHtml)
      .openOn(map);

    setCadSearchFeedback(`Parcelle ${nomCom} ${sec} ${num} (${formatHa(surfaceHa)}) localisée.`, false);
    closeMobileSidebar();
  } catch (err) {
    console.error('Erreur recherche cadastrale :', err);
    setCadSearchFeedback('Erreur lors de la consultation du cadastre IGN.');
  }
}

window.selectSearchedCadastreParcel = function selectSearchedCadastreParcel(cadKey) {
  const feature = lastSearchedCadastreMap.get(cadKey);
  if (!feature) return;

  if (isAdherent()) {
    if (!adherentSelectionEnabled && typeof window.setAdherentDeclarationMode === 'function') {
      window.setAdherentDeclarationMode(true);
    }
    if (typeof setAdherentPickMode === 'function') setAdherentPickMode('cadastre');
    if (typeof handleAdherentSearchedCadastrePick === 'function') {
      handleAdherentSearchedCadastrePick(feature);
    } else if (typeof toggleAdherentCadastreFeature === 'function') {
      toggleAdherentCadastreFeature(feature, true);
    }
    return;
  }

  if (isAdmin()) {
    if (currentTool !== 'cadastre' && typeof setAdminTool === 'function') setAdminTool('cadastre');
    if (typeof toggleAdminCadastreFeature === 'function') {
      toggleAdminCadastreFeature(feature, true);
    }
  }
};

window.inspectRpgForSearchedCadastre = function inspectRpgForSearchedCadastre(cadKey) {
  const feature = lastSearchedCadastreMap.get(cadKey);
  if (!feature) return;
  const center = getGeometryCenterLatLng(feature);
  if (center && typeof handleInspectRpgClick === 'function') {
    handleInspectRpgClick(center, feature);
  }
};

function initCadastreSearch() {
  const form = document.getElementById('form-cadastre-search');
  const communeInput = document.getElementById('cad-search-commune');
  const inseeInput = document.getElementById('cad-search-insee');
  const suggestionsEl = document.getElementById('cad-commune-suggestions');

  if (communeInput) {
    communeInput.addEventListener('input', () => {
      if (inseeInput) inseeInput.value = '';
      const val = communeInput.value.trim();
      if (communeSuggestTimer) clearTimeout(communeSuggestTimer);

      if (val.length < 2) {
        suggestionsEl?.classList.add('hidden');
        return;
      }

      communeSuggestTimer = setTimeout(async () => {
        const communes = await searchCommunesGeoApi(val);
        if (!suggestionsEl) return;
        if (communes.length === 0) {
          suggestionsEl.classList.add('hidden');
          return;
        }

        suggestionsEl.innerHTML = '';
        communes.forEach((c) => {
          const cp = extractPrimaryPostalCode(c, c.code);
          const li = document.createElement('li');
          li.className = 'px-2.5 py-1.5 hover:bg-sky-50 cursor-pointer flex items-center justify-between gap-2';
          li.innerHTML = `
            <span class="font-semibold text-slate-800 truncate">${escapeHtml(c.nom)}</span>
            <span class="text-[10px] font-mono text-slate-500 shrink-0">${escapeHtml(cp || '—')}</span>
          `;
          li.addEventListener('click', () => {
            communeInput.value = formatCommuneWithCp(c.nom, cp, c.code);
            if (inseeInput) inseeInput.value = c.code;
            suggestionsEl.classList.add('hidden');
            document.getElementById('cad-search-section')?.focus();
          });
          suggestionsEl.appendChild(li);
        });
        suggestionsEl.classList.remove('hidden');
      }, 240);
    });
  }

  form?.addEventListener('submit', handleCadastreSearchSubmit);
}

// =========================================================================
// 11. RÈGLE DE MESURE FLOTTANTE (DISTANCE & SURFACE GÉODÉSIQUE)
// =========================================================================
function resetActiveMeasureDraft() {
  measurePoints = [];
  if (measurePreviewLine && measureLayerGroup) measureLayerGroup.removeLayer(measurePreviewLine);
  if (measureActiveShape && measureLayerGroup) measureLayerGroup.removeLayer(measureActiveShape);
  measureVertexMarkers.forEach((m) => measureLayerGroup?.removeLayer(m));
  measurePreviewLine = null;
  measureActiveShape = null;
  measureVertexMarkers = [];
}

function setMeasureMode(mode) {
  const nextMode = measureMode === mode ? null : mode;

  if (nextMode !== null && currentTool !== null) {
    if (currentTool === 'edit_geom' && typeof window.cancelGeometryEdit === 'function') window.cancelGeometryEdit();
    else if (currentTool === 'cutout_split' && typeof window.cancelCutoutSplit === 'function') window.cancelCutoutSplit();
    else if (typeof setAdminTool === 'function') setAdminTool(null);
  }

  resetActiveMeasureDraft();
  measureMode = nextMode;

  const btnDist = document.getElementById('btn-measure-distance');
  const btnArea = document.getElementById('btn-measure-area');
  const readout = document.getElementById('measure-readout');
  const readoutText = document.getElementById('measure-readout-text');

  if (btnDist) {
    btnDist.className = measureMode === 'distance'
      ? 'px-2.5 py-1.5 rounded-lg text-xs font-bold bg-sky-600 text-white flex items-center gap-1.5 transition'
      : 'px-2.5 py-1.5 rounded-lg text-xs font-semibold text-slate-200 hover:bg-slate-800 flex items-center gap-1.5 transition';
  }
  if (btnArea) {
    btnArea.className = measureMode === 'area'
      ? 'px-2.5 py-1.5 rounded-lg text-xs font-bold bg-emerald-600 text-white flex items-center gap-1.5 transition'
      : 'px-2.5 py-1.5 rounded-lg text-xs font-semibold text-slate-200 hover:bg-slate-800 flex items-center gap-1.5 transition';
  }

  const mapContainer = map ? map.getContainer() : null;
  if (measureMode) {
    readout?.classList.remove('hidden');
    if (readoutText) {
      readoutText.textContent = measureMode === 'distance'
        ? 'Distance : cliquez pour poser les points (double-clic pour terminer).'
        : 'Surface : cliquez au moins 3 sommets (double-clic ou clic sur le 1er point pour terminer).';
    }
    if (mapContainer) mapContainer.style.cursor = 'crosshair';
  } else {
    if (readout && (!measureLayerGroup || measureLayerGroup.getLayers().length === 0)) {
      readout.classList.add('hidden');
    }
    if (mapContainer && !currentTool && !window.casdarNotamPickActive) mapContainer.style.cursor = '';
  }

  syncInteractivePanesPointerEvents();
}

function clearMeasurements() {
  resetActiveMeasureDraft();
  measureLayerGroup?.clearLayers();
  if (measureMode !== null) setMeasureMode(null);
  document.getElementById('measure-readout')?.classList.add('hidden');
}

function computePolylineDistanceMeters(latlngs) {
  if (!map || !Array.isArray(latlngs) || latlngs.length < 2) return 0;
  let total = 0;
  for (let i = 1; i < latlngs.length; i += 1) {
    total += map.distance(latlngs[i - 1], latlngs[i]);
  }
  return total;
}

function computeLatLngPolygonAreaHa(latlngs) {
  if (!Array.isArray(latlngs) || latlngs.length < 3 || typeof turf === 'undefined') {
    return { ha: 0, sqm: 0 };
  }
  try {
    const cleaned = [];
    latlngs.forEach((ll) => {
      const lng = Number(ll.lng);
      const lat = Number(ll.lat);
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;
      const prev = cleaned[cleaned.length - 1];
      if (!prev || Math.abs(prev[0] - lng) > 1e-9 || Math.abs(prev[1] - lat) > 1e-9) {
        cleaned.push([lng, lat]);
      }
    });
    if (cleaned.length < 3) return { ha: 0, sqm: 0 };
    cleaned.push([cleaned[0][0], cleaned[0][1]]);

    const poly = turf.polygon([cleaned]);
    let sqm = Math.abs(turf.area(poly));
    if (!Number.isFinite(sqm)) sqm = 0;

    return {
      sqm: Math.round(sqm),
      ha: Math.round((sqm / 10000) * 100) / 100
    };
  } catch (_) {
    return { ha: 0, sqm: 0 };
  }
}

function handleMeasureMapClick(e) {
  if (!measureMode || !map || !measureLayerGroup) return;
  const pt = e.latlng;
  measurePoints.push(pt);

  const vertex = L.circleMarker(pt, {
    pane: 'measurePane',
    radius: measurePoints.length === 1 && measureMode === 'area' ? 6 : 4.5,
    color: '#ffffff',
    weight: 2,
    fillColor: measureMode === 'distance' ? '#0284c7' : '#10b981',
    fillOpacity: 1
  }).addTo(measureLayerGroup);

  if (measureMode === 'area' && measurePoints.length === 1) {
    vertex.on('click', (ev) => {
      if (measurePoints.length >= 3) {
        L.DomEvent.stop(ev);
        finishMeasurement();
      }
    });
  }
  measureVertexMarkers.push(vertex);
  updateActiveMeasureGeometry();
}

function handleMeasureMouseMove(e) {
  if (!measureMode || measurePoints.length === 0 || !e.latlng) return;
  updateActiveMeasureGeometry([...measurePoints, e.latlng]);
}

function updateActiveMeasureGeometry(pointsList = measurePoints) {
  const readoutText = document.getElementById('measure-readout-text');
  if (!measureLayerGroup) return;

  if (measureActiveShape) {
    measureLayerGroup.removeLayer(measureActiveShape);
    measureActiveShape = null;
  }

  if (measureMode === 'distance') {
    if (pointsList.length >= 2) {
      measureActiveShape = L.polyline(pointsList, {
        pane: 'measurePane',
        color: '#38bdf8',
        weight: 3,
        dashArray: '6, 4'
      }).addTo(measureLayerGroup);
    }
    const dist = computePolylineDistanceMeters(pointsList);
    if (readoutText) {
      readoutText.textContent = pointsList.length < 2
        ? 'Cliquez un second point… (double-clic pour terminer)'
        : `Distance : ${formatDistance(dist)} (double-clic pour figer)`;
    }
  } else if (measureMode === 'area') {
    if (pointsList.length >= 3) {
      measureActiveShape = L.polygon(pointsList, {
        pane: 'measurePane',
        color: '#34d399',
        weight: 2.5,
        dashArray: '6, 4',
        fillColor: '#10b981',
        fillOpacity: 0.25
      }).addTo(measureLayerGroup);
      const { ha, sqm } = computeLatLngPolygonAreaHa(pointsList);
      const perim = computePolylineDistanceMeters([...pointsList, pointsList[0]]);
      if (readoutText) {
        readoutText.textContent = `Surface : ${formatHa(ha)} (${sqm.toLocaleString('fr-FR')} m²) · Périmètre : ${formatDistance(perim)}`;
      }
    } else if (pointsList.length === 2) {
      measureActiveShape = L.polyline(pointsList, {
        pane: 'measurePane',
        color: '#34d399',
        weight: 2.5,
        dashArray: '6, 4'
      }).addTo(measureLayerGroup);
      if (readoutText) readoutText.textContent = 'Ajoutez au moins un 3e sommet…';
    }
  }
}

function finishMeasurement() {
  if (!measureMode || !measureLayerGroup) return;

  if (measureMode === 'distance' && measurePoints.length >= 2) {
    const pts = [...measurePoints];
    const dist = computePolylineDistanceMeters(pts);
    const finalLine = L.polyline(pts, {
      pane: 'measurePane',
      color: '#0284c7',
      weight: 3.5
    }).addTo(measureLayerGroup);

    const lastPt = pts[pts.length - 1];
    const html = buildDraggablePopupHtml(
      '<i class="fa-solid fa-ruler-horizontal text-sky-400"></i><span>Mesure de distance</span>',
      `
        <div class="p-3 space-y-1 text-xs text-slate-700">
          <p class="text-sm font-extrabold text-slate-900">${formatDistance(dist)}</p>
          <p class="text-[11px] text-slate-500">${pts.length} sommets mesurés</p>
        </div>
      `
    );
    finalLine.bindPopup(html);
    L.popup().setLatLng(lastPt).setContent(html).openOn(map);
  } else if (measureMode === 'area' && measurePoints.length >= 3) {
    const pts = [...measurePoints];
    const { ha, sqm } = computeLatLngPolygonAreaHa(pts);
    const perim = computePolylineDistanceMeters([...pts, pts[0]]);
    const finalPoly = L.polygon(pts, {
      pane: 'measurePane',
      color: '#059669',
      weight: 3,
      fillColor: '#10b981',
      fillOpacity: 0.28
    }).addTo(measureLayerGroup);

    const center = finalPoly.getBounds().getCenter();
    const html = buildDraggablePopupHtml(
      '<i class="fa-solid fa-draw-polygon text-emerald-400"></i><span>Mesure de surface</span>',
      `
        <div class="p-3 space-y-1 text-xs text-slate-700">
          <p class="text-sm font-extrabold text-emerald-700">${formatHa(ha)}</p>
          <p class="text-[11px] text-slate-600">${sqm.toLocaleString('fr-FR')} m² · Périmètre : ${formatDistance(perim)}</p>
        </div>
      `
    );
    finalPoly.bindPopup(html);
    L.popup().setLatLng(center).setContent(html).openOn(map);
  }

  measureVertexMarkers = [];
  if (measureActiveShape && measureLayerGroup) {
    measureLayerGroup.removeLayer(measureActiveShape);
    measureActiveShape = null;
  }
  measurePoints = [];
  setMeasureMode(null);
}

function initMeasureTool() {
  document.getElementById('btn-measure-distance')?.addEventListener('click', () => setMeasureMode('distance'));
  document.getElementById('btn-measure-area')?.addEventListener('click', () => setMeasureMode('area'));
  document.getElementById('btn-measure-clear')?.addEventListener('click', clearMeasurements);
}

// =========================================================================
// 12. CONTRÔLES INTERACTIFS DU COULOIR, STATUTS & INITIALISATION MODULE 02
// =========================================================================
function initCouloirInteractiveBindings() {
  document.getElementById('couloir-radius-slider')?.addEventListener('input', (ev) => {
    const km = Math.max(1, Math.min(25, parseFloat(ev.target.value) || DEFAULT_COULOIR_WIDTH_KM));
    couloirConfig.widthKm = km;
    syncCouloirSliderReadout();
    refreshCouloirOverlay();
  });

  document.getElementById('btn-couloir-reset')?.addEventListener('click', () => {
    explicitProjectFitUntil = Date.now() + 4000;
    activeCouloirSaveId = null;
    loadDefaultPerimeterFromActiveProject();
    if (currentTool === 'couloir_edit') renderCouloirEditHandles();
    fitMapToActiveCouloir(true);
    renderCouloirSavesListUI();
    showToast('Tracé par défaut du projet restauré (+15 %).', 'info');
  });

  document.getElementById('btn-couloir-fit-15')?.addEventListener('click', () => {
    explicitProjectFitUntil = Date.now() + 4000;
    fitMapToActiveCouloir(true);
  });

  const couloirComInput = document.getElementById('couloir-add-commune-input');
  const couloirComSug = document.getElementById('couloir-commune-suggestions');
  let couloirComTimer = null;

  const addCommuneObjToCouloir = async (cObj) => {
    if (!cObj) return;
    if (getActivePerimeterType() !== 'couloir') {
      showToast('Ce projet utilise un périmètre polygonal ou sans bordure (modifiable dans Projets).', 'info');
      return;
    }
    let coords = cObj?.centre?.coordinates;
    if (!Array.isArray(coords) && cObj.code) {
      try {
        const j = await fetchCommuneContourByInsee(cObj.code);
        coords = j?.centre?.coordinates;
      } catch (_) { /* ignore */ }
    }
    if (!Array.isArray(coords) || coords.length < 2) {
      showToast('Coordonnées introuvables pour cette commune.', 'warning');
      return;
    }
    insertPointSmartlyOnAxis(coords[0], coords[1]);
    refreshCouloirOverlay();
    renderCouloirEditHandles();
    if (couloirComInput) couloirComInput.value = '';
    couloirComSug?.classList.add('hidden');
    showToast(`${cObj.nom || 'Commune'} ajoutée à l’axe du couloir.`, 'success', 2600);
  };

  couloirComInput?.addEventListener('input', () => {
    const val = couloirComInput.value.trim();
    if (couloirComTimer) clearTimeout(couloirComTimer);
    if (val.length < 2) {
      couloirComSug?.classList.add('hidden');
      return;
    }
    couloirComTimer = setTimeout(async () => {
      const list = await searchCommunesGeoApi(val);
      if (!couloirComSug) return;
      if (list.length === 0) {
        couloirComSug.classList.add('hidden');
        return;
      }
      couloirComSug.innerHTML = '';
      list.slice(0, 8).forEach((c) => {
        const cp = extractPrimaryPostalCode(c, c.code);
        const li = document.createElement('li');
        li.className = 'px-2.5 py-1.5 hover:bg-slate-800 cursor-pointer flex items-center justify-between text-slate-200';
        li.innerHTML = `<span class="font-semibold truncate">${escapeHtml(c.nom)}</span><span class="text-[10px] font-mono text-amber-300 ml-2">${escapeHtml(cp || '—')}</span>`;
        li.addEventListener('click', () => addCommuneObjToCouloir(c));
        couloirComSug.appendChild(li);
      });
      couloirComSug.classList.remove('hidden');
    }, 220);
  });

  document.getElementById('btn-couloir-add-commune')?.addEventListener('click', async () => {
    const val = (couloirComInput?.value || '').trim();
    if (!val) return;
    const list = await searchCommunesGeoApi(val);
    if (list.length === 0) {
      showToast('Aucune commune trouvée pour ce code postal ou ce nom.', 'warning');
      return;
    }
    await addCommuneObjToCouloir(list[0]);
  });

  document.getElementById('btn-couloir-save-new')?.addEventListener('click', async () => {
    const slug = getActiveProjectSlug();
    if (!isAdmin() || !supabaseClient || !currentUser || !slug) return;

    const pType = getActivePerimeterType();
    const nameInput = document.getElementById('couloir-save-name-input');
    const author = getAdminShortLabel();
    const label = (nameInput?.value || '').trim() ||
      (pType === 'couloir' ? `Var. ${author} (±${couloirConfig.widthKm.toLocaleString('fr-FR')} km)` : `Périmètre ${author}`);

    const { data, error } = await supabaseClient
      .from('couloirs_sauvegardes')
      .insert({
        projet_slug: slug,
        name: label,
        perimetre_type: pType === 'aucun' ? 'couloir' : pType,
        axis_lng_lat: couloirConfig.axisLngLat || [],
        width_km: Number(couloirConfig.widthKm) || DEFAULT_COULOIR_WIDTH_KM,
        polygon_geojson: couloirConfig.polygonGeojson || null,
        created_by: currentUser.id,
        author_name: author,
        is_default: false
      })
      .select()
      .single();

    if (error) {
      showToast(`Sauvegarde impossible : ${error.message}`, 'error');
      return;
    }

    if (nameInput) nameInput.value = '';
    explicitProjectFitUntil = Date.now() + 4000;
    activeCouloirSaveId = data.id;

    await supabaseClient.from('couloirs_choix_admins').upsert({
      user_id: currentUser.id,
      projet_slug: slug,
      admin_name: author,
      couloir_id: data.id,
      updated_at: new Date().toISOString()
    }, { onConflict: 'user_id,projet_slug' });

    await loadAdminCouloirSavesAndApplyChoice(true);
    showToast(`Variante « ${label} » enregistrée et activée pour votre profil.`, 'success');
  });
}

function initStatusOpacityControls() {
  const btnOpacityPanel = document.getElementById('btn-toggle-status-opacity');
  const opacityPanel = document.getElementById('status-opacity-panel');
  if (btnOpacityPanel && opacityPanel && !btnOpacityPanel._casdarBound) {
    btnOpacityPanel._casdarBound = true;
    btnOpacityPanel.addEventListener('click', () => {
      const isHidden = opacityPanel.classList.toggle('hidden');
      btnOpacityPanel.setAttribute('aria-expanded', String(!isHidden));
    });
  }

  document.querySelectorAll('input[data-status-opacity]').forEach((slider) => {
    if (slider._casdarBound) return;
    slider._casdarBound = true;
    slider.addEventListener('input', () => {
      const key = slider.getAttribute('data-status-opacity');
      if (!key) return;
      const pct = Math.max(0, Math.min(100, parseInt(slider.value, 10) || 0));
      if (key === 'interdiction') {
        window.applyMasterRedZoneBarChange(true, pct / 100);
        return;
      }
      statusOpacities[key] = pct / 100;
      const labelEl = document.getElementById(`opacity-val-${key}`);
      if (labelEl) labelEl.textContent = `${pct}%`;
      saveCurrentProfilePreferences();
      if (typeof renderParcelsOnMapAndList === 'function') renderParcelsOnMapAndList();
    });
  });

  const btnReset = document.getElementById('btn-reset-status-opacity');
  if (btnReset && !btnReset._casdarBound) {
    btnReset._casdarBound = true;
    btnReset.addEventListener('click', () => {
      Object.keys(STATUS_CONFIG).forEach((k) => {
        statusOpacities[k] = STATUS_CONFIG[k].defaultOpacity;
        const pct = Math.round(statusOpacities[k] * 100);
        const sl = document.querySelector(`input[data-status-opacity="${k}"]`);
        const vl = document.getElementById(`opacity-val-${k}`);
        if (sl) sl.value = String(pct);
        if (vl) vl.textContent = `${pct}%`;
      });
      if (isAdmin()) {
        resetAllRedZoneParcelPrefs(STATUS_CONFIG.interdiction.defaultOpacity, true);
        familyLayersState.interdictionVisible = true;
      }
      syncMasterRedZoneControlsUI();
      saveCurrentProfilePreferences();
      if (typeof renderParcelsOnMapAndList === 'function') renderParcelsOnMapAndList();
    });
  }
}

function initModule02MapAndLayers() {
  initMap();
  initMeasureTool();
  initAddressSearch();
  initCadastreSearch();
  initCouloirInteractiveBindings();
  initStatusOpacityControls();
}
