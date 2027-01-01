// =========================================================================
// CASDAR PROJECT — MODULE 01 : CONFIGURATION SÉCURISÉE, RÉFÉRENTIELS (PAC &
// BD FORÊT), CACHE CODES POSTAUX, ÉTAT GLOBAL, PRÉFÉRENCES ZONES ROUGES,
// PURGE NOTAM EXPIRÉS, GUIDES (ⓘ) & PORTAIL MULTI-PROJETS
// =========================================================================

const SUPABASE_URL = 'https://tbhbchusqkygbrzwjiog.supabase.co';
const DEFAULT_SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InRiaGJjaHVzcWt5Z2JyendqaW9nIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc1ODEwMTYsImV4cCI6MjExMzE1NzAxNn0.JEJg4nglnxzDaY4MYkybezOk0BU5xM311Tusl9kM1pQ';
const TURNSTILE_SITE_KEY = '0x4AAAAAAG4KEnq0YndcopIG';
const PUBLIC_APP_URL = 'https://casdarprojects.github.io/seeds/';
const STORAGE_BUCKET_GEO = 'casdar-geo';

// Expressions régulières strictes alignées sur 002_security_and_notam_searches.sql (A1 / B3 / B4)
const PARCEL_ID_REGEX = /^[A-Za-z0-9_.:-]{1,128}$/;
const PROJECT_SLUG_REGEX = /^[a-z0-9-]{1,64}$/;

// Plafonds de sécurité sur la taille des fichiers importés côté navigateur (A11)
const MAX_IMPORT_JSON_BYTES = 25 * 1024 * 1024;       // 25 Mo max pour un GeoJSON / JSON
const MAX_IMPORT_ZIP_BYTES = 30 * 1024 * 1024;        // 30 Mo max pour une archive ZIP Copernicus
const MAX_ZIP_UNCOMPRESSED_BYTES = 60 * 1024 * 1024;  // Plafond anti zip-bomb après décompression
const MAX_SOFIA_PDF_BYTES = 15 * 1024 * 1024;         // 15 Mo max pour un bulletin PDF SOFIA
const MAX_SOFIA_PDF_PAGES = 60;                       // Plafond de pages lues dans pdf.js

// Seuil de zoom de la Vue nationale Master : < 13 = points colorés, >= 13 = vrais polygones
const NATIONAL_VIEW_POLYGON_MIN_ZOOM = 13;

const STORAGE_KEYS = {
  STATUS_OPACITIES: 'casdar_status_opacities_v16',
  FAMILY_OPACITIES: 'casdar_family_opacities_v16',
  COULOIR_CONFIG: 'casdar_couloir_config_v16',
  LAST_RPG_IMPORT: 'casdar_last_rpg_import_v16',
  LAST_ACTIVE_PROJECT: 'casdar_last_project_slug',
  INSEE_CP_CACHE: 'casdar_insee_cp_cache_v1',
  NOTAM_STALE_DAYS: 'casdar_notam_stale_days_v1',
  RED_ZONE_PARCEL_PREFS: 'casdar_red_zone_parcel_prefs_v1'
};

// Nettoyage immédiat d'éventuelles anciennes clés localStorage (correctif A4)
(function purgeLegacySupabaseLocalStorageOverrides() {
  try {
    localStorage.removeItem('casdar_supabase_url');
    localStorage.removeItem('casdar_supabase_key');
    localStorage.removeItem('casdar_turnstile_site_key');
  } catch (_) { /* ignore */ }
})();

// Liste normalisée des régions françaises (menu déroulant Accueil & Éditeur Admin)
const FRENCH_REGIONS = [
  'Auvergne-Rhône-Alpes',
  'Bourgogne-Franche-Comté',
  'Bretagne',
  'Centre-Val de Loire',
  'Corse',
  'Grand Est',
  'Hauts-de-France',
  'Île-de-France',
  'Normandie',
  'Nouvelle-Aquitaine',
  'Occitanie',
  'Pays de la Loire',
  "Provence-Alpes-Côte d'Azur",
  'Outre-mer'
];

const PROJECT_THEMES = {
  agriculture: {
    label: 'Agriculture — couvert végétal',
    shortLabel: 'Agriculture',
    icon: 'fa-seedling',
    badgeCls: 'bg-emerald-100 text-emerald-900 border-emerald-300'
  },
  foret: {
    label: 'Forêt — couvert post-incendie',
    shortLabel: 'Forêt post-incendie',
    icon: 'fa-tree',
    badgeCls: 'bg-orange-100 text-orange-950 border-orange-300'
  }
};

const PROJECT_ETATS = {
  brouillon: { label: 'Brouillon (visible Admin seul)', shortLabel: 'Brouillon' },
  ouvert: { label: 'Ouvert aux déclarations', shortLabel: 'Ouvert' },
  cloture: { label: 'Clôturé (lecture seule)', shortLabel: 'Clôturé' }
};

// Palette fixe des 7 statuts parcellaires (identique sur tous les projets)
const STATUS_CONFIG = {
  a_verifier: {
    label: 'À vérifier',
    family: 'prospection',
    color: '#facc15',
    stroke: '#ca8a04',
    badgeBg: 'bg-yellow-100 text-yellow-900 border-yellow-400',
    defaultOpacity: 0.52
  },
  valide: {
    label: 'Validée',
    family: 'prospection',
    color: '#38bdf8',
    stroke: '#0284c7',
    badgeBg: 'bg-sky-100 text-sky-900 border-sky-300',
    defaultOpacity: 0.52
  },
  ecartee: {
    label: 'Écartée',
    family: 'prospection',
    color: '#f97316',
    stroke: '#c2410c',
    badgeBg: 'bg-orange-100 text-orange-900 border-orange-300',
    defaultOpacity: 0.50
  },
  interdiction: {
    label: 'Interdiction — Vol drone',
    family: 'prospection',
    color: '#ef4444',
    stroke: '#b91c1c',
    badgeBg: 'bg-red-100 text-red-800 border-red-300',
    defaultOpacity: 0.55
  },
  demande_adhesion: {
    label: "Demande d'adhésion",
    family: 'adhesion',
    color: '#166534',
    stroke: '#052e16',
    badgeBg: 'bg-green-800 text-white border-green-950',
    defaultOpacity: 0.62
  },
  adhesion_validee: {
    label: 'Adhésion validée',
    family: 'adhesion',
    color: '#4ade80',
    stroke: '#16a34a',
    badgeBg: 'bg-green-100 text-green-900 border-green-400',
    defaultOpacity: 0.55
  },
  operationnel: {
    label: 'Opérationnelle',
    family: 'adhesion',
    color: '#1e40af',
    stroke: '#172554',
    badgeBg: 'bg-blue-900 text-white border-blue-950',
    defaultOpacity: 0.65
  }
};

// Ordre d'empilement des 7 statuts (Vue nationale Master : Opérationnelle tout au-dessus)
const STATUS_DRAW_RANK = {
  a_verifier: 1,
  valide: 2,
  ecartee: 3,
  interdiction: 4,
  demande_adhesion: 5,
  adhesion_validee: 6,
  operationnel: 7
};

// Correspondances initiales INSEE -> Code Postal (complétées dynamiquement par GeoAPI)
const KNOWN_INSEE_TO_CP = {
  '31368': '31230', // Montbernard
  '31193': '31430', // Le Fousseret
  '31107': '31390', // Carbonne
  '31033': '31190', // Auterive
  '34344': '34280', // La Grande-Motte
  '13004': '13200', // Arles
  '13078': '13230', // Port-Saint-Louis-du-Rhône
  '33503': '33680', // Saumos
  '33333': '33680', // Le Porge
  '33214': '33680', // Lacanau
  '33229': '33138'  // Lanton
};

const inseePostalCache = new Map(Object.entries(KNOWN_INSEE_TO_CP));
(function hydrateInseePostalCacheFromStorage() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.INSEE_CP_CACHE);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      Object.entries(parsed).forEach(([insee, cp]) => {
        if (/^\d{2}[0-9AB]\d{2}$/i.test(insee) && /^\d{5}$/.test(String(cp))) {
          inseePostalCache.set(insee.toUpperCase(), String(cp));
        }
      });
    }
  } catch (_) { /* ignore */ }
})();

function persistInseePostalCache() {
  try {
    const obj = {};
    inseePostalCache.forEach((cp, insee) => { obj[insee] = cp; });
    localStorage.setItem(STORAGE_KEYS.INSEE_CP_CACHE, JSON.stringify(obj));
  } catch (_) { /* ignore */ }
}

function rememberCommunePostalCode(insee, cpOrArray) {
  const code = String(insee || '').trim().toUpperCase();
  if (!/^\d{2}[0-9AB]\d{2}$/.test(code)) return '';
  let cp = '';
  if (Array.isArray(cpOrArray) && cpOrArray.length > 0) {
    cp = String(cpOrArray[0] || '').trim();
  } else if (typeof cpOrArray === 'string') {
    cp = cpOrArray.trim();
  }
  if (/^\d{5}$/.test(cp)) {
    const prev = inseePostalCache.get(code);
    inseePostalCache.set(code, cp);
    if (prev !== cp) persistInseePostalCache();
    return cp;
  }
  return inseePostalCache.get(code) || '';
}

function getCachedPostalCode(insee) {
  const code = String(insee || '').trim().toUpperCase();
  if (!code) return '';
  return inseePostalCache.get(code) || '';
}

function extractPrimaryPostalCode(communeObjOrCp, fallbackInsee = '') {
  if (communeObjOrCp && typeof communeObjOrCp === 'object') {
    const code = String(communeObjOrCp.code || communeObjOrCp.code_insee || fallbackInsee || '').trim().toUpperCase();
    const cps = Array.isArray(communeObjOrCp.codesPostaux) ? communeObjOrCp.codesPostaux : [];
    const directCp = String(communeObjOrCp.cp || communeObjOrCp.codePostal || cps[0] || '').trim();
    if (/^\d{5}$/.test(directCp)) {
      if (code) rememberCommunePostalCode(code, directCp);
      return directCp;
    }
    if (code) return getCachedPostalCode(code);
    return '';
  }
  const str = String(communeObjOrCp || '').trim();
  if (/^\d{5}$/.test(str)) {
    if (fallbackInsee) rememberCommunePostalCode(fallbackInsee, str);
    return str;
  }
  return getCachedPostalCode(fallbackInsee);
}

function stripTrailingCodeInParens(communeLabel) {
  return String(communeLabel || '')
    .replace(/\s*\(\s*(?:INSEE\s*)?\d{2}[0-9AB]\d{2}\s*\)\s*$/i, '')
    .trim();
}

function formatCommuneWithCp(nom, cpOrObj = '', insee = '') {
  const cleanNom = stripTrailingCodeInParens(nom);
  if (!cleanNom) return '';
  const cp = extractPrimaryPostalCode(cpOrObj, insee);
  return cp ? `${cleanNom} (${cp})` : cleanNom;
}

const pendingInseeLookups = new Map();
async function resolvePostalCodeByInsee(insee) {
  const code = String(insee || '').trim().toUpperCase();
  if (!/^\d{2}[0-9AB]\d{2}$/.test(code)) return '';
  const cached = getCachedPostalCode(code);
  if (cached) return cached;

  if (pendingInseeLookups.has(code)) return pendingInseeLookups.get(code);

  const lookupPromise = (async () => {
    try {
      const resp = await fetch(`https://geo.api.gouv.fr/communes/${encodeURIComponent(code)}?fields=nom,code,codesPostaux`);
      if (!resp.ok) return '';
      const data = await resp.json();
      return extractPrimaryPostalCode(data, code);
    } catch (_) {
      return '';
    } finally {
      pendingInseeLookups.delete(code);
    }
  })();

  pendingInseeLookups.set(code, lookupPromise);
  return lookupPromise;
}

async function warmProjectPostalCodesCache(project) {
  const qzList = Array.isArray(project?.quick_zooms) ? project.quick_zooms : [];
  const missingCodes = qzList
    .map((qz) => String(qz?.insee || '').trim().toUpperCase())
    .filter((code) => /^\d{2}[0-9AB]\d{2}$/.test(code) && !getCachedPostalCode(code));

  if (missingCodes.length === 0) return;

  await Promise.allSettled(missingCodes.map((code) => resolvePostalCodeByInsee(code)));

  if (project && activeProject && project.slug === activeProject.slug) {
    document.querySelectorAll('#cad-presets-container .btn-cad-preset').forEach((btn) => {
      const code = btn.getAttribute('data-preset-insee') || '';
      const label = btn.textContent.trim();
      const cp = getCachedPostalCode(code);
      if (cp && label) {
        btn.setAttribute('data-preset-cp', cp);
        btn.setAttribute('data-preset-name', `${label} (${cp})`);
      }
    });
  }
}

// Valeurs de repli des 3 projets initiaux (synchronisées avec la table public.projets)
const DEFAULT_COULOIR_AXIS_LNG_LAT = [
  [0.7725, 43.2983],
  [1.0658, 43.2814],
  [1.2264, 43.2925],
  [1.4747, 43.3508]
];
const DEFAULT_COULOIR_WIDTH_KM = 5.5;

const DEFAULT_PROJECTS_FALLBACK = [
  {
    slug: 'autoroute-pluie',
    nom: 'L’autoroute de la pluie',
    sous_titre: 'Montbernard · Le Fousseret · Carbonne · Auterive',
    description: 'Couvert végétal agricole et suivi parcellaire sur le couloir pluvial garonnais.',
    region: 'Occitanie',
    theme: 'agriculture',
    etat: 'ouvert',
    perimetre_type: 'couloir',
    perimetre_config: {
      axisLngLat: JSON.parse(JSON.stringify(DEFAULT_COULOIR_AXIS_LNG_LAT)),
      widthKm: 5.5
    },
    center_lat: 43.3150,
    center_lng: 1.1300,
    zoom: 11,
    bounds: [[43.225, 0.715], [43.405, 1.545]],
    quick_zooms: [
      { key: 'montbernard', label: 'Montbernard', center: [43.2983, 0.7725], zoom: 14, insee: '31368', cp: '31230' },
      { key: 'lefousseret', label: 'Le Fousseret', center: [43.2814, 1.0658], zoom: 14, insee: '31193', cp: '31430' },
      { key: 'carbonne', label: 'Carbonne', center: [43.2925, 1.2264], zoom: 14, insee: '31107', cp: '31390' },
      { key: 'auterive', label: 'Auterive', center: [43.3508, 1.4747], zoom: 14, insee: '31033', cp: '31190' }
    ],
    fire_layers: {},
    qgis_layers: [],
    ui_options: { drone_enabled: true },
    ordre: 1,
    actif: true
  },
  {
    slug: 'camargue-verte',
    nom: 'La Camargue Verte',
    sous_titre: 'La Grande-Motte · Arles · Port-Saint-Louis-du-Rhône',
    description: 'Couvert végétal agricole sur l’axe littoral et deltaïque camarguais.',
    region: "Provence-Alpes-Côte d'Azur",
    theme: 'agriculture',
    etat: 'ouvert',
    perimetre_type: 'couloir',
    perimetre_config: {
      axisLngLat: [[4.0853, 43.5606], [4.6278, 43.6766], [4.8047, 43.3879]],
      widthKm: 6.0
    },
    center_lat: 43.5400,
    center_lng: 4.4900,
    zoom: 10,
    bounds: [[43.310, 3.980], [43.760, 4.920]],
    quick_zooms: [
      { key: 'grandemotte', label: 'La Grande-Motte', center: [43.5606, 4.0853], zoom: 13, insee: '34344', cp: '34280' },
      { key: 'arles', label: 'Arles', center: [43.6766, 4.6278], zoom: 13, insee: '13004', cp: '13200' },
      { key: 'portstlouis', label: 'Port-Saint-Louis', center: [43.3879, 4.8047], zoom: 13, insee: '13078', cp: '13230' }
    ],
    fire_layers: {},
    qgis_layers: [],
    ui_options: { drone_enabled: true },
    ordre: 2,
    actif: true
  },
  {
    slug: 'phoenix-aquitaine',
    nom: 'Phoenix Aquitaine',
    sous_titre: 'Saumos · Le Porge · Lacanau',
    description: 'Semis de couvert végétal post-incendie pour la protection des sols forestiers sinistrés (feu été 2026 — Copernicus EMSR899).',
    region: 'Nouvelle-Aquitaine',
    theme: 'foret',
    etat: 'ouvert',
    perimetre_type: 'aucun',
    perimetre_config: {},
    center_lat: 44.8950,
    center_lng: -0.9900,
    zoom: 11,
    bounds: [[44.740, -1.210], [45.030, -0.750]],
    quick_zooms: [
      { key: 'saumos', label: 'Saumos', center: [44.9225, -0.9856], zoom: 13, insee: '33503', cp: '33680' },
      { key: 'leporge', label: 'Le Porge', center: [44.8728, -1.0919], zoom: 13, insee: '33333', cp: '33680' },
      { key: 'lacanau', label: 'Lacanau', center: [44.9789, -1.0792], zoom: 13, insee: '33214', cp: '33680' },
      { key: 'lanton', label: 'Lanton', center: [44.7039, -1.0353], zoom: 13, insee: '33229', cp: '33138' }
    ],
    fire_layers: {
      event_code: 'EMSR899',
      label: 'Incendie Saumos — Été 2026 (EMSR899)',
      outer_geojson_url: '',
      grading_geojson_url: ''
    },
    qgis_layers: [],
    ui_options: { drone_enabled: true },
    ordre: 3,
    actif: true
  }
];

let QUICK_ZOOM_TARGETS = {
  couloir: { bounds: [[43.225, 0.715], [43.405, 1.545]] }
};

// =========================================================================
// RÉFÉRENTIELS MÉTIER : 28 GROUPES RPG + CODES PAC + IGN BD FORÊT® V2 + FEUX
// =========================================================================
const RPG_GROUPS = {
  '01': { label: 'Blé tendre', color: '#ffffa8' },
  '02': { label: 'Maïs grain et ensilage', color: '#ffd300' },
  '03': { label: 'Orge', color: '#ffff00' },
  '04': { label: 'Autres céréales', color: '#e6bf00' },
  '05': { label: 'Colza', color: '#d6ff70' },
  '06': { label: 'Tournesol', color: '#ffa600' },
  '07': { label: 'Autres oléagineux', color: '#c47a00' },
  '08': { label: 'Protéagineux', color: '#55ff00' },
  '09': { label: 'Plantes à fibres', color: '#b299ff' },
  '10': { label: 'Semences', color: '#ffbee8' },
  '11': { label: 'Gel (surfaces gelées)', color: '#e1e1e1' },
  '12': { label: 'Gel industriel', color: '#9c9c9c' },
  '13': { label: 'Autres gels', color: '#b8b8b8' },
  '14': { label: 'Riz', color: '#73b2ff' },
  '15': { label: 'Légumineuses à grains', color: '#ff7f7f' },
  '16': { label: 'Fourrage', color: '#a3ff73' },
  '17': { label: 'Estives et landes', color: '#d7c29e' },
  '18': { label: 'Prairies permanentes', color: '#38a800' },
  '19': { label: 'Prairies temporaires', color: '#89cd66' },
  '20': { label: 'Vergers', color: '#ff0000' },
  '21': { label: 'Vignes', color: '#a80084' },
  '22': { label: 'Fruits à coque', color: '#895a44' },
  '23': { label: 'Oliviers', color: '#5c8944' },
  '24': { label: 'Autres cultures industrielles', color: '#00a884' },
  '25': { label: 'Légumes ou fleurs', color: '#00ffc5' },
  '26': { label: 'Canne à sucre', color: '#cd6699' },
  '27': { label: 'Arboriculture', color: '#734c00' },
  '28': { label: 'Divers', color: '#cccccc' }
};

const PAC_CULTURE_DICT = {
  BTH: ['01', "Blé tendre d'hiver"], BTP: ['01', 'Blé tendre de printemps'],
  MID: ['02', 'Maïs doux'], MIE: ['02', 'Maïs ensilage'], MIS: ['02', 'Maïs grain'], MTS: ['02', 'Maïs semence'],
  ORH: ['03', "Orge d'hiver"], ORP: ['03', 'Orge de printemps'],
  AVH: ['04', "Avoine d'hiver"], AVP: ['04', 'Avoine de printemps'], BDH: ['04', "Blé dur d'hiver"],
  BDP: ['04', 'Blé dur de printemps'], EPE: ['04', 'Épeautre'], MCG: ['04', 'Mélange de céréales'],
  MLT: ['04', 'Millet / Moha'], MPC: ['04', 'Mélange céréales / légumineuses'], SGH: ['04', 'Sorgho'],
  SOG: ['04', 'Sorgho'], SGL: ['04', "Seigle d'hiver"], SGP: ['04', 'Seigle de printemps'],
  SRS: ['04', 'Sarrasin'], TTH: ['04', "Triticale d'hiver"], TTP: ['04', 'Triticale de printemps'],
  CAG: ['04', 'Autre céréale'],
  CZH: ['05', "Colza d'hiver"], CZP: ['05', 'Colza de printemps'],
  TRN: ['06', 'Tournesol'],
  ARA: ['07', 'Arachide'], CAM: ['07', 'Cameline'], LIN: ['07', 'Lin oléagineux (non textile)'],
  LOL: ['07', 'Lin oléagineux'], MOT: ['07', 'Moutarde'], NVT: ['07', 'Navette'],
  OEI: ['07', 'Œillette'], OLA: ['07', 'Autre oléagineux'], SOJ: ['07', 'Soja'],
  FEV: ['08', 'Féverole'], FVH: ['08', "Féverole d'hiver"], FVL: ['08', "Féverole d'hiver"],
  FVP: ['08', 'Féverole de printemps'], LUP: ['08', 'Lupin doux'], LUH: ['08', "Lupin doux d'hiver"],
  PHI: ['08', "Pois protéagineux d'hiver"], POI: ['08', 'Pois protéagineux'],
  PPR: ['08', 'Pois protéagineux de printemps'], MPP: ['08', 'Mélange protéagineux'],
  CHV: ['09', 'Chanvre'], LFL: ['09', 'Lin fibres'],
  SEM: ['10', 'Culture porte-graine / Semences'],
  JAC: ['11', 'Jachère'], J5M: ['11', 'Jachère mellifère'], J6P: ['11', 'Jachère PAC'],
  J6S: ['11', 'Jachère de 6 ans ou plus'], JNO: ['11', 'Jachère noire'], GEL: ['11', 'Surface gelée'],
  RIZ: ['14', 'Riz'],
  GES: ['15', 'Gesse'], HAR: ['15', 'Haricot / Flageolet'], LEC: ['15', 'Lentille cultivée'],
  LEN: ['15', 'Lentille cultivée'], PCH: ['15', 'Pois chiche'],
  FOU: ['16', 'Fourrage annuel'], LUZ: ['16', 'Luzerne'], LU6: ['16', 'Luzerne'],
  MLF: ['16', 'Mélange de légumineuses fourragères'], MLG: ['16', 'Mélange graminées / légumineuses fourragères'],
  MOH: ['16', 'Moha fourrager'], SAI: ['16', 'Sainfoin'], TRE: ['16', 'Trèfle'],
  VES: ['16', 'Vesce / Mélange fourrager'], LOT: ['16', 'Lotier'], MIN: ['16', 'Minette'],
  BOP: ['17', 'Bois pâturé'], SNE: ['17', 'Surface temporairement non exploitée'],
  SPH: ['17', 'Surface pastorale — herbe prédominante'], SPL: ['17', 'Surface pastorale — ressources ligneuses'],
  PPH: ['18', 'Prairie permanente'],
  DAC: ['19', 'Dactyle'], DTY: ['19', 'Dactyle'], FET: ['19', 'Fétuque'],
  FLO: ['19', 'Fléole'], PAT: ['19', 'Pâturin'], PRL: ['19', 'Prairie en rotation longue (6 ans ou +)'],
  PTR: ['19', 'Prairie temporaire (5 ans ou -)'], RGA: ['19', 'Ray-grass'],
  AGR: ['20', 'Agrume'], CER: ['20', 'Cerisier'], PWT: ['20', 'Prunier'],
  POM: ['20', 'Pommier'], PRU: ['20', 'Prunier / Pruneau'], PVO: ['20', 'Pêcher / Abricotier / Poirier'],
  VRG: ['20', 'Verger'], KIW: ['20', 'Kiwi'],
  VRC: ['21', 'Vigne — raisins de cuve'], VRT: ['21', 'Vigne — raisins de table'],
  AMA: ['22', 'Amandier'], CHA: ['22', 'Châtaignier'], NOY: ['22', 'Noyer'], NZT: ['22', 'Noisetier'],
  OLI: ['23', 'Olivier'],
  BET: ['24', 'Betterave'], HBL: ['24', 'Houblon'], LAV: ['24', 'Lavande / Lavandin'],
  PAP: ['24', 'Plante aromatique ou médicinale'], TBH: ['24', 'Tabac'],
  AIL: ['25', 'Ail'], ART: ['25', 'Artichaut'], CAR: ['25', 'Carotte'],
  CHU: ['25', 'Chou'], CON: ['25', 'Concombre / Cornichon'], COU: ['25', 'Courge / Courgette'],
  EPI: ['25', 'Épinard'], FRA: ['25', 'Fraisier'], LGM: ['25', 'Légume de plein champ'],
  MEL: ['25', 'Melon'], NAV: ['25', 'Navet'], OIG: ['25', 'Oignon / Échalote'],
  PAQ: ['25', 'Pastèque'], PFR: ['25', 'Petit fruit rouge'], PoI: ['25', 'Poireau'],
  PTC: ['25', 'Pomme de terre de consommation'], PTF: ['25', 'Pomme de terre féculière'],
  SAL: ['25', 'Salade / Laitue'], TOM: ['25', 'Tomate'], FLR: ['25', 'Fleur / Horticulture'],
  CSA: ['26', 'Canne à sucre'],
  ARB: ['27', 'Arboriculture / Pépinière'], PEP: ['27', 'Pépinière'], TRU: ['27', 'Truffière'],
  BCH: ['28', 'Bordure de champ'], BFS: ['28', 'Bordure de forêt sans production'],
  BTA: ['28', 'Bande tampon'], CID: ['28', 'Culture inter-rang / Couvert'],
  DIV: ['28', 'Culture diverse'], MIS_DIV: ['28', 'Divers'], PHC: ['28', 'Phacélie'],
  TCR: ['28', 'Taillis à courte rotation']
};

// Référentiel IGN BD Forêt® v2 (types regroupés par grandes essences forestières)
const BDFORET_ESSENCES = [
  { code: 'FF2-51-51', label: 'Forêt fermée de pin maritime pur', family: 'Conifères (Pins)', color: '#14532d' },
  { code: 'FF2-52-52', label: 'Forêt fermée de pin sylvestre pur', family: 'Conifères (Pins)', color: '#166534' },
  { code: 'FF2-53-53', label: 'Forêt fermée de pin laricio ou pin noir', family: 'Conifères (Pins)', color: '#15803d' },
  { code: 'FF2-55-55', label: "Forêt fermée de pin d'Alep", family: 'Conifères (Pins)', color: '#16a34a' },
  { code: 'FF2-57-57', label: 'Forêt fermée de pins mélangés', family: 'Conifères (Pins)', color: '#22c55e' },
  { code: 'FF2-61-61', label: 'Forêt fermée de sapin ou épicéa', family: 'Autres conifères', color: '#064e3b' },
  { code: 'FF2-63-63', label: 'Forêt fermée de mélèze', family: 'Autres conifères', color: '#047857' },
  { code: 'FF2-64-64', label: 'Forêt fermée de douglas', family: 'Autres conifères', color: '#059669' },
  { code: 'FF2-80-80', label: "Forêt fermée d'autres conifères purs ou mélangés", family: 'Autres conifères', color: '#10b981' },
  { code: 'FF1-09-09', label: 'Forêt fermée de chênes décidus purs', family: 'Feuillus', color: '#3f6212' },
  { code: 'FF1-10-10', label: 'Forêt fermée de chênes sempervirens (chêne vert / liège)', family: 'Feuillus', color: '#4d7c0f' },
  { code: 'FF1-14-14', label: 'Forêt fermée de hêtre pur', family: 'Feuillus', color: '#65a30d' },
  { code: 'FF1-38-38', label: 'Forêt fermée de châtaignier pur', family: 'Feuillus', color: '#84cc16' },
  { code: 'FF1-40-40', label: 'Forêt fermée de robinier', family: 'Feuillus', color: '#a3e635' },
  { code: 'FF1-49-49', label: 'Forêt fermée de feuillus purs ou mélangés', family: 'Feuillus', color: '#bef264' },
  { code: 'FF3-00-00', label: 'Forêt fermée mixte (feuillus et conifères)', family: 'Peuplements mixtes & ouverts', color: '#0d9488' },
  { code: 'FO1-00-00', label: 'Forêt ouverte de feuillus', family: 'Peuplements mixtes & ouverts', color: '#2dd4bf' },
  { code: 'FO2-00-00', label: 'Forêt ouverte de conifères', family: 'Peuplements mixtes & ouverts', color: '#14b8a6' },
  { code: 'FO3-00-00', label: 'Forêt ouverte mixte', family: 'Peuplements mixtes & ouverts', color: '#5eead4' },
  { code: 'FP-00-00', label: 'Peupleraie', family: 'Peuplements mixtes & ouverts', color: '#6ee7b7' },
  { code: 'LA4-00-00', label: 'Lande ligneuse / Maquis / Garrigue', family: 'Landes & Forêts publiques', color: '#d97706' },
  { code: 'LA6-00-00', label: 'Formation herbacée / Coupe ou régénération forestière', family: 'Landes & Forêts publiques', color: '#f59e0b' },
  { code: 'ONF-PUB', label: 'Forêt publique (Domaniale ou Communale — ONF)', family: 'Landes & Forêts publiques', color: '#0284c7' }
];

const FIRE_GRADING_LEGEND = [
  { code: 'DESTROYED', label: 'Peuplement détruit / Brûlis sévère (priorité haute)', color: '#dc2626' },
  { code: 'DAMAGED', label: 'Peuplement endommagé / Brûlis modéré', color: '#f97316' },
  { code: 'POSSIBLY', label: 'Feu léger sous couvert / Faiblement touché', color: '#facc15' },
  { code: 'OUTER', label: 'Contour extérieur global de la zone parcourue par le feu', color: '#ea580c' }
];

function normalizeCultureFormatB(rawCultureOrCode, rawGroupCode = '') {
  const str = String(rawCultureOrCode || '').trim();
  const grpNum = parseInt(String(rawGroupCode || '').trim(), 10);
  const normGrp = Number.isFinite(grpNum) ? String(grpNum).padStart(2, '0') : '';

  if (!str && !normGrp) return '';

  if (/^(Forêt|Peupleraie|Lande|Conifères|Feuillus)\b/i.test(str) && str.includes('—')) {
    return str;
  }
  const exactForest = BDFORET_ESSENCES.find(
    (f) => f.code.toUpperCase() === str.toUpperCase() || f.label.toLowerCase() === str.toLowerCase()
  );
  if (exactForest) {
    return `Forêt — ${exactForest.label} (${exactForest.code})`;
  }

  let detectedCode = '';
  const parenMatch = str.match(/\(([A-Z0-9]{3})\)\s*$/i);
  const prefixMatch = str.match(/^([A-Z0-9]{3})\s*(?:—|-|:)\s*(.+)$/i);
  const exactCodeMatch = str.match(/^[A-Z0-9]{3}$/i);

  if (parenMatch) detectedCode = parenMatch[1].toUpperCase();
  else if (prefixMatch) detectedCode = prefixMatch[1].toUpperCase();
  else if (exactCodeMatch) detectedCode = exactCodeMatch[0].toUpperCase();

  if (detectedCode && PAC_CULTURE_DICT[detectedCode]) {
    const [dictGrp, dictLabel] = PAC_CULTURE_DICT[detectedCode];
    const finalGrp = normGrp || dictGrp;
    const grpLabel = RPG_GROUPS[finalGrp]?.label || dictLabel;
    return `${grpLabel} — ${dictLabel} (${detectedCode})`;
  }

  if (detectedCode) {
    const fallbackLabel = prefixMatch ? prefixMatch[2].trim() : '';
    const grpLabel = normGrp && RPG_GROUPS[normGrp] ? RPG_GROUPS[normGrp].label : '';
    if (grpLabel && fallbackLabel) return `${grpLabel} — ${fallbackLabel} (${detectedCode})`;
    if (grpLabel) return `${grpLabel} — Culture PAC (${detectedCode})`;
    if (fallbackLabel) return `${fallbackLabel} (${detectedCode})`;
    return `Culture PAC (${detectedCode})`;
  }

  const lower = str.toLowerCase();
  for (const [code, [dictGrp, dictLabel]] of Object.entries(PAC_CULTURE_DICT)) {
    if (dictLabel.toLowerCase() === lower) {
      const grpLabel = RPG_GROUPS[normGrp || dictGrp]?.label || dictLabel;
      return `${grpLabel} — ${dictLabel} (${code})`;
    }
  }

  if (normGrp && RPG_GROUPS[normGrp]) {
    const grpLabel = RPG_GROUPS[normGrp].label;
    return str && str.toLowerCase() !== grpLabel.toLowerCase()
      ? `${grpLabel} — ${str}`
      : grpLabel;
  }

  return str;
}

// Convertit les attributs WFS IGN BD Forêt® v2 ou BDTOPO Forêt publique en libellé normalisé
function resolveBdForetDetails(rawProps) {
  if (!rawProps || typeof rawProps !== 'object') return null;

  if (rawProps.nature || rawProps.nom_foret || (rawProps.nom && !rawProps.tfv && !rawProps.code_tfv)) {
    const pubName = String(rawProps.nom || rawProps.nom_foret || '').trim();
    const nature = String(rawProps.nature || 'Forêt publique').trim();
    const label = pubName ? `${nature} — ${pubName}` : nature;
    return {
      code: 'ONF-PUB',
      label,
      family: 'Forêt publique',
      color: '#0284c7',
      formattedString: `Forêt — ${label} (ONF-PUB)`
    };
  }

  const codeTfv = String(rawProps.code_tfv || rawProps.CODE_TFV || '').trim().toUpperCase();
  const tfvLabel = String(rawProps.tfv || rawProps.TFV || rawProps.essence || rawProps.ESSENCE || rawProps.tfv_g11 || '').trim();

  if (!codeTfv && !tfvLabel) return null;

  let match = BDFORET_ESSENCES.find((e) => e.code === codeTfv);
  if (!match && codeTfv) {
    const prefix = codeTfv.split('-')[0];
    match = BDFORET_ESSENCES.find((e) => e.code.startsWith(prefix));
  }
  if (!match && tfvLabel) {
    const low = tfvLabel.toLowerCase();
    if (low.includes('pin maritime')) match = BDFORET_ESSENCES[0];
    else if (low.includes('pin sylvestre')) match = BDFORET_ESSENCES[1];
    else if (low.includes('pin')) match = BDFORET_ESSENCES[4];
    else if (low.includes('chêne') || low.includes('chene')) match = BDFORET_ESSENCES[9];
    else if (low.includes('feuillu')) match = BDFORET_ESSENCES[14];
    else if (low.includes('conif')) match = BDFORET_ESSENCES[8];
    else if (low.includes('mixte')) match = BDFORET_ESSENCES[15];
    else if (low.includes('lande') || low.includes('maquis') || low.includes('garrigue')) match = BDFORET_ESSENCES[20];
    else if (low.includes('herbac')) match = BDFORET_ESSENCES[21];
  }

  const cleanLabel = tfvLabel || match?.label || 'Peuplement forestier';
  const cleanCode = codeTfv || match?.code || 'BDF2';

  return {
    code: cleanCode,
    label: cleanLabel,
    family: match?.family || 'BD Forêt® v2',
    color: match?.color || '#15803d',
    formattedString: `Forêt — ${cleanLabel} (${cleanCode})`
  };
}

// =========================================================================
// ÉTAT GLOBAL PARTAGÉ ENTRE LES 6 MODULES JAVASCRIPT (js/01 à js/06)
// =========================================================================
let supabaseClient = null;
let currentUser = null;
let currentProfil = null;
let adminMembersList = [];

// Catalogue multi-projets & Vue nationale Master (points colorés)
let projectsCatalog = JSON.parse(JSON.stringify(DEFAULT_PROJECTS_FALLBACK));
let projectsBySlug = new Map(projectsCatalog.map((p) => [p.slug, p]));
let activeProject = projectsCatalog[0];
let isNationalMasterView = false;
let welcomePortalOpenOnBoot = false;
let synthesisStatsCache = { global: {}, projects: [] };

let nationalOverviewPoints = [];
let nationalOverviewLoaded = false;
let nationalPointsLayerGroup = null;
let nationalCanvasRenderer = null;

// Parcelles, préférences individuelles des Zones rouges & compteurs
let parcels = [];
let parcelsById = new Map();
let redZoneLayersById = new Map();
let redZoneParcelPrefs = {};
let adherentOwnParcels = [];
let adminAllParcelsLoaded = false;
let lastAutoZoomedUserId = null;
let globalSurfaces = {
  prospection: { count: 0, surface_ha: 0 },
  adhesion: { count: 0, surface_ha: 0 },
  corbeille_count: 0
};

(function hydrateRedZoneParcelPrefsFromStorage() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.RED_ZONE_PARCEL_PREFS);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      redZoneParcelPrefs = parsed;
    }
  } catch (_) { /* ignore */ }
})();

// Outils, mode tactile Gomme sommet & sélections
let currentTool = null;
let adherentSelectionEnabled = false;
let adherentPickMode = 'rpg';
let adherentSelectedCadastre = [];
let adminSelectedCadastre = [];
let adminSelectedRpg = [];
let drawVertices = [];
let mergeSelectedIds = new Set();
let editingIlotId = null;
let cutoutParentId = null;
let vertexEraserActive = false;

// Sélection multiple en lot (Admin)
let batchSelectMode = false;
let batchSelectedIds = new Set();

// Périmètre / Couloir & Géométries Incendie actives
let couloirConfig = {
  axisLngLat: JSON.parse(JSON.stringify(DEFAULT_COULOIR_AXIS_LNG_LAT)),
  widthKm: DEFAULT_COULOIR_WIDTH_KM,
  opacity: 0.85,
  polygonGeojson: null
};
let couloirEditMarkers = [];
let couloirSavesCache = [];
let couloirAdminChoicesCache = [];
let activeCouloirSaveId = null;

let activeFireOuterGeojson = null;
let activeFireGradingGeojson = null;

// Règle de mesure
let measureMode = null;
let measurePoints = [];
let measurePreviewLine = null;
let measureActiveShape = null;
let measureVertexMarkers = [];

// Opacités & filtres UI
let statusOpacities = {
  a_verifier: 0.52,
  valide: 0.52,
  ecartee: 0.50,
  interdiction: 0.55,
  demande_adhesion: 0.62,
  adhesion_validee: 0.55,
  operationnel: 0.65
};

let familyLayersState = {
  adhesionVisible: true,
  adhesionOpacity: 1.0,
  prospectionVisible: true,
  prospectionOpacity: 1.0,
  interdictionVisible: true,
  interdictionOpacity: 1.0
};

let uiState = {
  showTrash: false,
  groupByCommune: true,
  openedCommunes: new Set(),
  searchQuery: '',
  statusFilter: 'all',
  communeFilter: 'all',
  cultureFilter: 'all',
  presentationMode: false
};

// Carte Leaflet, GPS terrain, Couches Drone / NOTAM & groupes vectoriels
let map = null;
let mapLayers = {};
let prospectionLayerGroup = null;
let adhesionLayerGroup = null;
let interdictionLayerGroup = null;
let selectionLayerGroup = null;
let searchHighlightLayerGroup = null;
let measureLayerGroup = null;
let couloirLayerGroup = null;
let gpsTargetLayerGroup = null;
let fireOuterLayerGroup = null;
let fireGradingLayerGroup = null;
let notamSearchLayerGroup = null;
let notamSearchesCache = [];
let qgisDynamicLayersMap = new Map();

// Messagerie, Temps réel & Timers
let allMessagesCache = [];
let activeMessageThreadAdherentId = null;
let messagesRealtimeChannel = null;
let realtimeChannel = null;
let realtimeDebounceTimer = null;
let isFetchingParcels = false;
let pendingForceParcelsReload = false;
let isBulkImporting = false;
let currentModalDraftParcel = null;

let bboxReloadTimer = null;
let addressSearchTimer = null;
let communeSuggestTimer = null;
let lastSearchedCadastreMap = new Map();

let authModalContext = 'adherent';
let authModalTab = 'login';
let turnstileWidgetId = null;
let currentTurnstileToken = '';
let confirmModalResolver = null;

// =========================================================================
// PRÉFÉRENCES INDIVIDUELLES DES PARCELLES « ZONE ROUGE » (VISIBILITÉ & OPACITÉ)
// =========================================================================
function persistRedZoneParcelPrefs() {
  try {
    localStorage.setItem(STORAGE_KEYS.RED_ZONE_PARCEL_PREFS, JSON.stringify(redZoneParcelPrefs));
  } catch (_) { /* ignore */ }
}

function getRedZoneParcelPref(parcelId) {
  const defOp = Number.isFinite(Number(statusOpacities?.interdiction))
    ? Number(statusOpacities.interdiction)
    : STATUS_CONFIG.interdiction.defaultOpacity;
  const entry = parcelId && redZoneParcelPrefs[parcelId];
  if (!entry || typeof entry !== 'object') {
    return { visible: true, opacity: defOp };
  }
  return {
    visible: entry.visible !== false,
    opacity: Number.isFinite(Number(entry.opacity))
      ? Math.max(0, Math.min(1, Number(entry.opacity)))
      : defOp
  };
}

function setRedZoneParcelPref(parcelId, patch = {}) {
  if (!parcelId || !isValidSafeParcelId(parcelId)) return null;
  const current = getRedZoneParcelPref(parcelId);
  const next = {
    visible: patch.visible !== undefined ? Boolean(patch.visible) : current.visible,
    opacity: patch.opacity !== undefined
      ? Math.max(0, Math.min(1, Number(patch.opacity)))
      : current.opacity
  };
  redZoneParcelPrefs[parcelId] = next;
  persistRedZoneParcelPrefs();
  return next;
}

function resetAllRedZoneParcelPrefs(targetOpacityRatio = null, targetVisible = true) {
  const ratio = targetOpacityRatio !== null && Number.isFinite(Number(targetOpacityRatio))
    ? Math.max(0, Math.min(1, Number(targetOpacityRatio)))
    : (Number.isFinite(Number(statusOpacities?.interdiction))
      ? Number(statusOpacities.interdiction)
      : STATUS_CONFIG.interdiction.defaultOpacity);

  const vis = Boolean(targetVisible);
  statusOpacities.interdiction = ratio;

  const knownIds = new Set(Object.keys(redZoneParcelPrefs || {}));
  (parcels || []).forEach((p) => {
    if (p && p.status === 'interdiction' && isValidSafeParcelId(p.id)) {
      knownIds.add(p.id);
    }
  });

  knownIds.forEach((id) => {
    if (isValidSafeParcelId(id)) {
      redZoneParcelPrefs[id] = { visible: vis, opacity: ratio };
    }
  });

  persistRedZoneParcelPrefs();
  return ratio;
}

// Ferme par défaut l'ensemble des panneaux et sous-menus rétractables du portail
function collapseAllCollapsibleMenus() {
  [
    'acc-search',
    'acc-layers',
    'layers-sec-parcelles',
    'qgis-layers-block',
    'layers-sec-ign',
    'layers-sec-drone',
    'details-agri-extra-foret',
    'admin-notam-searches-box'
  ].forEach((id) => {
    const el = document.getElementById(id);
    if (el) {
      el.open = false;
      el.removeAttribute('open');
    }
  });

  const admBody = document.getElementById('admin-toolbar-body');
  const admIcon = document.getElementById('icon-toggle-admin-tools');
  admBody?.classList.add('hidden');
  if (admIcon) admIcon.style.transform = 'rotate(180deg)';

  document.getElementById('status-opacity-panel')?.classList.add('hidden');
  document.getElementById('btn-toggle-status-opacity')?.setAttribute('aria-expanded', 'false');
  uiState.openedCommunes.clear();
}

// =========================================================================
// RÔLES & DROITS MULTI-PROJETS (visitor / adherent / admin / master)
// =========================================================================
function getActiveProjectSlug() {
  if (isNationalMasterView) return null;
  return activeProject?.slug || 'autoroute-pluie';
}

function isForetTheme() {
  return Boolean(activeProject && activeProject.theme === 'foret');
}

function getRole() {
  if (!currentUser) return 'visitor';
  const r = String(currentProfil?.role || 'adherent').toLowerCase();
  if (r === 'master') return 'master';
  if (r === 'admin') return 'admin';
  return 'adherent';
}

function isVisitor() {
  return !currentUser;
}

function isMaster() {
  return getRole() === 'master';
}

function isAnyAdmin() {
  const r = getRole();
  return r === 'admin' || r === 'master';
}

function canAdminProject(slug = getActiveProjectSlug()) {
  if (!currentUser) return false;
  if (isMaster()) return true;
  if (!slug) return false;
  if (getRole() !== 'admin') return false;
  const allowed = Array.isArray(currentProfil?.projets_autorises) ? currentProfil.projets_autorises : [];
  return allowed.includes(slug);
}

function isAdmin() {
  if (isNationalMasterView) return isMaster();
  return canAdminProject(getActiveProjectSlug());
}

function isAdherent() {
  return Boolean(currentUser && !isAdmin());
}

function canDeclareOnActiveProject() {
  if (isNationalMasterView || !activeProject) return false;
  if (isAdmin()) return true;
  return activeProject.etat === 'ouvert';
}

// =========================================================================
// SÉCURITÉ (A1, A4, A5, A12, A13), IDENTIFIANTS, DATES & GÉOMÉTRIE TURF
// =========================================================================

// Correctif A4 : aucune surcharge localStorage possible en production
function getEffectiveSupabaseUrl() {
  return SUPABASE_URL;
}

function getEffectiveSupabaseKey() {
  return DEFAULT_SUPABASE_KEY;
}

function getEffectiveTurnstileSiteKey() {
  return (TURNSTILE_SITE_KEY || '').trim();
}

function isSupabaseKeyConfigured() {
  const url = getEffectiveSupabaseUrl();
  const key = getEffectiveSupabaseKey();
  return Boolean(url && url.startsWith('https://') && key && key.length > 20);
}

// Correctif A1 : validation stricte des slugs projets et identifiants d'îlots
function isValidProjectSlug(slug) {
  return PROJECT_SLUG_REGEX.test(String(slug || '').trim());
}

function isValidSafeParcelId(id) {
  return PARCEL_ID_REGEX.test(String(id || '').trim());
}

function sanitizeSafeParcelId(rawId, fallbackPrefix = 'ilot') {
  const str = String(rawId || '').trim();
  if (PARCEL_ID_REGEX.test(str)) return str;
  const cleaned = str.replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, 120);
  if (cleaned && PARCEL_ID_REGEX.test(cleaned)) return cleaned;
  return generateParcelId(fallbackPrefix);
}

// Exclusion des comptes de test @casdar.test
function isTestEmail(email) {
  const clean = String(email || '').trim().toLowerCase();
  return Boolean(clean && clean.endsWith('@casdar.test'));
}

// Correctif A13 : encodage sûr des liens tel: et mailto:
function sanitizeTelHref(rawPhone) {
  const cleaned = String(rawPhone || '').replace(/[^\d+]/g, '');
  return cleaned ? `tel:${cleaned}` : '';
}

function sanitizeMailtoHref(rawEmail) {
  const cleaned = String(rawEmail || '').trim().replace(/[\r\n?&]/g, '');
  if (!cleaned || !/^[^\s@?&]+@[^\s@?&]+\.[^\s@?&]+$/.test(cleaned)) return '';
  return `mailto:${encodeURIComponent(cleaned)}`;
}

// Correctif A12 : validation des URL externes de couches (HTTPS ou chemin relatif propre)
function isAllowedExternalLayerUrl(rawUrl) {
  const u = String(rawUrl || '').trim();
  if (!u) return false;
  if (/^(javascript|data|vbscript|blob|file):/i.test(u)) return false;
  if (u.startsWith('./') || (u.startsWith('/') && !u.startsWith('//'))) return true;
  try {
    const parsed = new URL(u);
    return parsed.protocol === 'https:';
  } catch (_) {
    return false;
  }
}

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeSearchText(val) {
  return String(val || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function slugifyProjectName(str) {
  return normalizeSearchText(str)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || `projet-${Date.now().toString(36)}`;
}

function formatHa(value, withUnit = true) {
  const num = Number(value) || 0;
  const formatted = num.toLocaleString('fr-FR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
  return withUnit ? `${formatted} ha` : formatted;
}

function formatDistance(meters) {
  const m = Number(meters) || 0;
  if (m >= 1000) {
    return `${(m / 1000).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} km`;
  }
  return `${Math.round(m).toLocaleString('fr-FR')} m`;
}

function todayDateStr() {
  const now = new Date();
  const dd = String(now.getDate()).padStart(2, '0');
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const yy = String(now.getFullYear()).slice(-2);
  return `${dd}/${mm}/${yy}`;
}

function formatToDateStr(input) {
  if (input === null || input === undefined || input === '') return todayDateStr();
  if (input instanceof Date && !Number.isNaN(input.getTime())) {
    const dd = String(input.getDate()).padStart(2, '0');
    const mm = String(input.getMonth() + 1).padStart(2, '0');
    const yy = String(input.getFullYear()).slice(-2);
    return `${dd}/${mm}/${yy}`;
  }
  const raw = String(input).trim();
  if (/^\d{2}\/\d{2}\/\d{2}$/.test(raw)) return raw;
  const dmy4 = raw.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (dmy4) return `${dmy4[1].padStart(2, '0')}/${dmy4[2].padStart(2, '0')}/${dmy4[3].slice(-2)}`;
  const dmy2 = raw.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2})$/);
  if (dmy2) return `${dmy2[1].padStart(2, '0')}/${dmy2[2].padStart(2, '0')}/${dmy2[3]}`;
  const isoMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) return `${isoMatch[3]}/${isoMatch[2]}/${isoMatch[1].slice(-2)}`;
  if (/^\d{6}$/.test(raw)) return `${raw.slice(0, 2)}/${raw.slice(2, 4)}/${raw.slice(4, 6)}`;
  if (raw.includes('dd/') || raw.includes('{')) return todayDateStr();
  const parsed = new Date(raw);
  if (!Number.isNaN(parsed.getTime())) return formatToDateStr(parsed);
  return todayDateStr();
}

function dateStrToIsoDate(dateStr) {
  const norm = formatToDateStr(dateStr);
  const parts = norm.split('/');
  if (parts.length !== 3) return new Date().toISOString().slice(0, 10);
  const [dd, mm, yy] = parts;
  const yearNum = parseInt(yy, 10);
  const fullYear = yearNum >= 70 ? 1900 + yearNum : 2000 + yearNum;
  return `${fullYear}-${mm}-${dd}`;
}

function dateStrToTimestamptz(dateStr) {
  const isoDay = dateStrToIsoDate(dateStr);
  const parsed = new Date(`${isoDay}T12:00:00`);
  return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
}

function attachDateInputFormatter(inputEl) {
  if (!inputEl) return;
  inputEl.addEventListener('blur', () => {
    const val = inputEl.value.trim();
    inputEl.value = val ? formatToDateStr(val) : todayDateStr();
  });
}

// --- Utilitaires Géométriques Turf & Nettoyage des résidus ---
function extractPureGeometry(geojsonOrGeom) {
  if (!geojsonOrGeom || typeof geojsonOrGeom !== 'object') return null;
  if (geojsonOrGeom.type === 'Feature') return extractPureGeometry(geojsonOrGeom.geometry);
  if (geojsonOrGeom.type === 'FeatureCollection' && Array.isArray(geojsonOrGeom.features) && geojsonOrGeom.features.length > 0) {
    if (geojsonOrGeom.features.length === 1) return extractPureGeometry(geojsonOrGeom.features[0]);
    return safeTurfUnionFeatures(geojsonOrGeom.features);
  }
  if (geojsonOrGeom.type === 'Polygon' || geojsonOrGeom.type === 'MultiPolygon') return geojsonOrGeom;
  if (geojsonOrGeom.geometry) return extractPureGeometry(geojsonOrGeom.geometry);
  return null;
}

function roundCoordsRecursive(coords, factor = 1000000) {
  if (!Array.isArray(coords)) return coords;
  if (coords.length >= 2 && typeof coords[0] === 'number' && typeof coords[1] === 'number') {
    return [Math.round(coords[0] * factor) / factor, Math.round(coords[1] * factor) / factor];
  }
  return coords.map((c) => roundCoordsRecursive(c, factor));
}

function isValidPolygonGeometry(geom) {
  if (!geom || !Array.isArray(geom.coordinates) || geom.coordinates.length === 0) return false;
  if (geom.type === 'Polygon') {
    return Array.isArray(geom.coordinates[0]) && geom.coordinates[0].length >= 4;
  }
  if (geom.type === 'MultiPolygon') {
    return geom.coordinates.some((poly) => Array.isArray(poly) && Array.isArray(poly[0]) && poly[0].length >= 4);
  }
  return false;
}

function simplifyParcelGeometry(geom, customTolerance = 0.00001) {
  const pure = extractPureGeometry(geom);
  if (!pure) return null;

  if (typeof turf !== 'undefined' && typeof turf.simplify === 'function') {
    try {
      const wrapped = turf.feature(pure);
      const simplified = turf.simplify(wrapped, {
        tolerance: customTolerance,
        highQuality: false
      });
      const candidate = simplified && simplified.geometry ? simplified.geometry : simplified;
      if (isValidPolygonGeometry(candidate)) {
        return {
          type: candidate.type,
          coordinates: roundCoordsRecursive(candidate.coordinates)
        };
      }
    } catch (_) { /* repli */ }
  }

  return {
    type: pure.type,
    coordinates: roundCoordsRecursive(pure.coordinates)
  };
}

function computeGeojsonAreaHa(geojsonOrGeom) {
  if (!geojsonOrGeom || typeof turf === 'undefined') return 0;
  try {
    const areaSqm = turf.area(geojsonOrGeom);
    if (!Number.isFinite(areaSqm) || areaSqm <= 0) return 0;
    return Math.round((areaSqm / 10000) * 100) / 100;
  } catch (_) {
    return 0;
  }
}

function getGeometryCenterLatLng(geojsonOrGeom) {
  if (!geojsonOrGeom || typeof turf === 'undefined') return null;
  try {
    const pt = turf.pointOnFeature(geojsonOrGeom);
    const coords = pt?.geometry?.coordinates;
    if (Array.isArray(coords) && coords.length >= 2) return { lat: coords[1], lng: coords[0] };
  } catch (_) { /* fallback */ }
  try {
    const c = turf.centroid(geojsonOrGeom);
    const coords = c?.geometry?.coordinates;
    if (Array.isArray(coords) && coords.length >= 2) return { lat: coords[1], lng: coords[0] };
  } catch (_) { return null; }
  return null;
}

function safeTurfUnionFeatures(features) {
  const validFeatures = [];
  (features || []).forEach((f) => {
    if (!f) return;
    if (f.type === 'FeatureCollection' && Array.isArray(f.features)) {
      f.features.forEach((sub) => {
        const sg = sub?.type === 'Feature' ? sub.geometry : sub;
        if (sg && (sg.type === 'Polygon' || sg.type === 'MultiPolygon')) validFeatures.push(turf.feature(sg));
      });
      return;
    }
    const g = f.type === 'Feature' ? f.geometry : (f.type === 'Polygon' || f.type === 'MultiPolygon' ? f : null);
    if (g) validFeatures.push(turf.feature(g));
  });

  if (validFeatures.length === 0) return null;
  if (validFeatures.length === 1) return validFeatures[0].geometry;

  let acc = validFeatures[0];
  for (let i = 1; i < validFeatures.length; i += 1) {
    const nextFeat = validFeatures[i];
    try {
      const merged = turf.union(acc, nextFeat);
      if (merged && merged.geometry) {
        acc = merged;
        continue;
      }
    } catch (_) { /* repli MultiPolygon */ }
    const coordsA = acc.geometry.type === 'MultiPolygon' ? acc.geometry.coordinates : [acc.geometry.coordinates];
    const coordsB = nextFeat.geometry.type === 'MultiPolygon' ? nextFeat.geometry.coordinates : [nextFeat.geometry.coordinates];
    acc = turf.multiPolygon([...coordsA, ...coordsB]);
  }
  return acc.geometry;
}

function measureRingMetrics(ring) {
  if (!Array.isArray(ring) || ring.length < 4 || typeof turf === 'undefined') return { areaSqm: 0, perimM: 0 };
  try {
    const areaSqm = Math.abs(turf.area(turf.polygon([ring])));
    const perimM = turf.length(turf.lineString(ring), { units: 'kilometers' }) * 1000;
    return {
      areaSqm: Number.isFinite(areaSqm) ? areaSqm : 0,
      perimM: Number.isFinite(perimM) && perimM > 0 ? perimM : 0
    };
  } catch (_) {
    return { areaSqm: 0, perimM: 0 };
  }
}

function isResidualSliverRing(ring, maxSmallAreaSqm, maxSliverAreaSqm, minThicknessRatio) {
  const m = measureRingMetrics(ring);
  if (m.areaSqm <= 0 || m.areaSqm < maxSmallAreaSqm) return true;
  const ratio = m.perimM > 0 ? (m.areaSqm / m.perimM) : 999;
  return Boolean(m.areaSqm < maxSliverAreaSqm && ratio < minThicknessRatio);
}

function cleanDifferenceGeometry(diffFeature, aggressive = false) {
  const pure = extractPureGeometry(diffFeature);
  if (!pure) return null;

  const smallThreshold = aggressive ? 150 : 45;
  const sliverThreshold = aggressive ? 650 : 450;
  const thicknessRatio = aggressive ? 1.05 : 0.85;

  const rawPolys = pure.type === 'Polygon'
    ? [pure.coordinates]
    : (pure.type === 'MultiPolygon' ? pure.coordinates : []);

  if (!Array.isArray(rawPolys) || rawPolys.length === 0) return null;

  const scored = rawPolys
    .filter((rings) => Array.isArray(rings) && Array.isArray(rings[0]) && rings[0].length >= 4)
    .map((rings) => ({ rings, metrics: measureRingMetrics(rings[0]) }))
    .sort((a, b) => b.metrics.areaSqm - a.metrics.areaSqm);

  if (scored.length === 0) return null;

  const cleanedPolys = [];
  scored.forEach((item, idx) => {
    if (idx > 0 && isResidualSliverRing(item.rings[0], smallThreshold, sliverThreshold, thicknessRatio)) return;
    const outer = item.rings[0];
    const cleanHoles = item.rings.slice(1).filter(
      (hole) => !isResidualSliverRing(hole, smallThreshold, sliverThreshold, thicknessRatio)
    );
    cleanedPolys.push([outer, ...cleanHoles]);
  });

  if (cleanedPolys.length === 0) return null;
  if (cleanedPolys.length === 1) return { type: 'Polygon', coordinates: cleanedPolys[0] };
  return { type: 'MultiPolygon', coordinates: cleanedPolys };
}

function safeCleanDiffGeom(diffFeat, aggressive = false) {
  if (!diffFeat) return null;
  return cleanDifferenceGeometry(diffFeat, aggressive);
}

function generateParcelId(prefix = 'ilot') {
  const safePrefix = String(prefix || 'ilot').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 32) || 'ilot';
  const rand = Math.random().toString(36).replace(/[^a-z0-9]/g, '').slice(0, 6) || 'x1';
  return `${safePrefix}_${Date.now()}_${rand}`;
}

function getStatusFamily(status) {
  if (['demande_adhesion', 'adhesion_validee', 'operationnel'].includes(status)) {
    return 'adhesion';
  }
  return 'prospection';
}

// --- Correctif A5 : URL publique constante pour Auth PKCE & liens partagés ---
function getAuthRedirectUrl() {
  return PUBLIC_APP_URL.split('?')[0];
}

function getAppBaseUrl() {
  return PUBLIC_APP_URL.split('?')[0];
}

function buildParcelGpsInfo(geometry, projectSlug = null) {
  const pure = extractPureGeometry(geometry);
  const baseUrl = getAppBaseUrl();
  const slug = projectSlug || getActiveProjectSlug() || 'autoroute-pluie';
  const projectBaseLink = `${baseUrl}?projet=${encodeURIComponent(slug)}`;

  if (!pure) {
    return { lat: null, lng: null, coordsStr: 'Non disponible', appLink: projectBaseLink, googleMapsLink: '' };
  }

  const center = getGeometryCenterLatLng(pure);
  if (center && Number.isFinite(center.lat) && Number.isFinite(center.lng)) {
    const lat = Number(center.lat).toFixed(6);
    const lng = Number(center.lng).toFixed(6);
    return {
      lat,
      lng,
      coordsStr: `${lat}, ${lng}`,
      appLink: `${baseUrl}?projet=${encodeURIComponent(slug)}&lat=${lat}&lng=${lng}&z=17`,
      googleMapsLink: `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`
    };
  }
  return { lat: null, lng: null, coordsStr: 'Non disponible', appLink: projectBaseLink, googleMapsLink: '' };
}

function buildParcelGpsLink(geometry, projectSlug = null) {
  return buildParcelGpsInfo(geometry, projectSlug).appLink;
}

// =========================================================================
// PURGE AUTOMATIQUE DES ZONES ROUGES « NOTAM » EXPIRÉES (SUPPRESSION BASE)
// =========================================================================
function parseNotamEndUtcMsClient(parcelOrData) {
  if (!parcelOrData || typeof parcelOrData !== 'object') return null;
  const isoRaw = String(parcelOrData.notam_expires_at || parcelOrData.data?.notam_expires_at || '').trim();
  if (isoRaw && isoRaw.toUpperCase() !== 'PERM') {
    const ms = Date.parse(isoRaw);
    if (Number.isFinite(ms)) return ms;
  }

  const txt = `${parcelOrData.cadastreRef || parcelOrData.data?.cadastreRef || ''} ${parcelOrData.note || parcelOrData.data?.note || ''}`;
  if (/Permanent|PERM/i.test(txt)) return null;

  const m = txt.match(/(?:→|->|\bau\s+)(\d{2})\/(\d{2})\/(\d{2,4})(?:\s+(\d{2}):(\d{2}))?/i);
  if (!m) return null;
  let yr = parseInt(m[3], 10);
  if (yr < 100) yr += 2000;
  const mm = parseInt(m[2], 10) - 1;
  const dd = parseInt(m[1], 10);
  const hh = m[4] !== undefined ? parseInt(m[4], 10) : 23;
  const mn = m[5] !== undefined ? parseInt(m[5], 10) : 59;
  const utcMs = Date.UTC(yr, mm, dd, hh, mn, 59);
  return Number.isFinite(utcMs) ? utcMs : null;
}

function isNotamParcelExpiredClient(parcel) {
  if (!parcel || parcel.status !== 'interdiction') return false;
  const isNotamDesignated = /^NOTAM\b/i.test(String(parcel.name || '').trim()) || String(parcel.id || '').startsWith('uas_');
  if (!isNotamDesignated) return false;
  const endMs = parseNotamEndUtcMsClient(parcel);
  return Boolean(endMs !== null && endMs < Date.now());
}

async function purgeExpiredNotamRedZones(projetSlug = null, silent = false) {
  if (!supabaseClient || !currentUser) return 0;
  try {
    const { data, error } = await supabaseClient.rpc('purge_expired_notam_parcels', {
      p_projet_slug: projetSlug || null
    });
    if (error) return 0;
    const purgedCount = Number(data) || 0;
    if (purgedCount > 0 && !silent) {
      showToast(
        `${purgedCount} zone${purgedCount > 1 ? 's' : ''} rouge${purgedCount > 1 ? 's' : ''} NOTAM expirée${purgedCount > 1 ? 's' : ''} supprimée${purgedCount > 1 ? 's' : ''} automatiquement.`,
        'info',
        4000
      );
    }
    return purgedCount;
  } catch (_) {
    return 0;
  }
}

// =========================================================================
// NOTIFICATIONS TOAST, MODALES, TIROIR MOBILE & COMPTEURS SURFACES
// =========================================================================
function showToast(message, type = 'info', durationMs = 4200) {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const palette = {
    success: { bg: 'bg-slate-900 border-emerald-500/60 text-white', icon: 'fa-circle-check text-emerald-400' },
    error: { bg: 'bg-slate-900 border-red-500/70 text-white', icon: 'fa-circle-exclamation text-red-400' },
    warning: { bg: 'bg-slate-900 border-amber-500/70 text-white', icon: 'fa-triangle-exclamation text-amber-400' },
    info: { bg: 'bg-slate-900 border-sky-500/60 text-white', icon: 'fa-circle-info text-sky-400' }
  };
  const style = palette[type] || palette.info;
  const el = document.createElement('div');
  el.className = `toast-enter pointer-events-auto rounded-xl border px-3.5 py-2.5 shadow-xl flex items-start gap-2.5 text-xs ${style.bg}`;
  el.innerHTML = `
    <i class="fa-solid ${style.icon} mt-0.5 shrink-0"></i>
    <div class="flex-1 leading-snug font-medium">${escapeHtml(message)}</div>
    <button type="button" class="text-slate-400 hover:text-white shrink-0 ml-1" aria-label="Fermer">
      <i class="fa-solid fa-xmark"></i>
    </button>
  `;
  const removeEl = () => { if (el.parentNode) el.parentNode.removeChild(el); };
  el.querySelector('button')?.addEventListener('click', removeEl);
  container.appendChild(el);
  if (durationMs > 0) setTimeout(removeEl, durationMs);
}

function setMapStatusPill(text, loading = true, autoHideMs = 0) {
  const pill = document.getElementById('map-status-pill');
  const icon = document.getElementById('map-status-pill-icon');
  const label = document.getElementById('map-status-pill-text');
  if (!pill || !label) return;
  if (!text) {
    pill.classList.add('hidden');
    return;
  }
  label.textContent = text;
  if (icon) {
    icon.className = loading
      ? 'fa-solid fa-circle-notch fa-spin text-emerald-400 text-xs'
      : 'fa-solid fa-circle-info text-amber-400 text-xs';
  }
  pill.classList.remove('hidden');
  if (autoHideMs > 0) {
    setTimeout(() => { if (label.textContent === text) pill.classList.add('hidden'); }, autoHideMs);
  }
}

function setSupabaseBadgeState(state, label) {
  const dot = document.getElementById('supabase-status-dot');
  const text = document.getElementById('supabase-status-text');
  if (dot) {
    dot.className = 'w-2 h-2 rounded-full';
    if (state === 'ok') dot.classList.add('bg-emerald-400');
    else if (state === 'error') dot.classList.add('bg-red-500');
    else if (state === 'warn') dot.classList.add('bg-amber-400');
    else dot.classList.add('bg-amber-400', 'animate-pulse');
  }
  if (text && label) text.textContent = label;
}

function openModal(modalId) {
  document.getElementById(modalId)?.classList.remove('hidden');
}

function closeModal(modalId) {
  document.getElementById(modalId)?.classList.add('hidden');
  if (modalId === 'modal-auth' && typeof destroyTurnstileWidget === 'function') {
    destroyTurnstileWidget();
  }
}

function confirmDialog({ title = 'Confirmation', message = 'Confirmez-vous cette action ?', confirmText = 'Confirmer', danger = false } = {}) {
  return new Promise((resolve) => {
    confirmModalResolver = resolve;
    const titleEl = document.getElementById('confirm-modal-title');
    const msgEl = document.getElementById('confirm-modal-message');
    const okBtn = document.getElementById('btn-confirm-ok');
    const iconBox = document.getElementById('confirm-modal-icon-box');
    const iconEl = document.getElementById('confirm-modal-icon');

    if (titleEl) titleEl.textContent = title;
    if (msgEl) msgEl.textContent = message;
    if (okBtn) {
      okBtn.textContent = confirmText;
      okBtn.className = danger
        ? 'px-4 py-2 rounded-xl bg-red-600 hover:bg-red-500 text-xs font-bold text-white transition'
        : 'px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-xs font-bold text-white transition';
    }
    if (iconBox && iconEl) {
      iconBox.className = danger
        ? 'w-10 h-10 rounded-xl bg-red-100 text-red-600 flex items-center justify-center shrink-0'
        : 'w-10 h-10 rounded-xl bg-amber-100 text-amber-600 flex items-center justify-center shrink-0';
      iconEl.className = danger
        ? 'fa-solid fa-triangle-exclamation text-base'
        : 'fa-solid fa-circle-question text-base';
    }
    openModal('modal-confirm');
  });
}

function openMobileSidebar() {
  document.getElementById('sidebar')?.classList.remove('-translate-x-full');
  document.getElementById('sidebar-backdrop')?.classList.remove('hidden');
}

function closeMobileSidebar() {
  document.getElementById('sidebar')?.classList.add('-translate-x-full');
  document.getElementById('sidebar-backdrop')?.classList.add('hidden');
}

function updateGlobalSurfacesUI() {
  const prospCount = Number(globalSurfaces?.prospection?.count || 0);
  const prospHa = Number(globalSurfaces?.prospection?.surface_ha || 0);
  const adhCount = Number(globalSurfaces?.adhesion?.count || 0);
  const adhHa = Number(globalSurfaces?.adhesion?.surface_ha || 0);
  const activeSlug = getActiveProjectSlug();

  const trashCount = (isAdherent() && currentUser)
    ? (adherentOwnParcels.length > 0 ? adherentOwnParcels : parcels).filter(
      (p) => p && p.deleted && (!activeSlug || p.projet_slug === activeSlug) && (p.isOwner || p.user_id === currentUser.id)
    ).length
    : Number(globalSurfaces?.corbeille_count || 0);

  const elProspCount = document.getElementById('stat-prospection-count');
  const elProspHa = document.getElementById('stat-prospection-ha');
  const elAdhCount = document.getElementById('stat-adhesion-count');
  const elAdhHa = document.getElementById('stat-adhesion-ha');
  const elTrashBadge = document.getElementById('trash-count-badge');
  const elPresProspHa = document.getElementById('pres-prospection-ha');
  const elPresAdhHa = document.getElementById('pres-adhesion-ha');

  if (elProspCount) elProspCount.textContent = `${prospCount} îlot${prospCount > 1 ? 's' : ''}`;
  if (elProspHa) elProspHa.textContent = formatHa(prospHa);
  if (elAdhCount) elAdhCount.textContent = `${adhCount} îlot${adhCount > 1 ? 's' : ''}`;
  if (elAdhHa) elAdhHa.textContent = formatHa(adhHa);
  if (elTrashBadge) elTrashBadge.textContent = String(trashCount);
  if (elPresProspHa) elPresProspHa.textContent = formatHa(prospHa);
  if (elPresAdhHa) elPresAdhHa.textContent = formatHa(adhHa);

  const ownBox = document.getElementById('adherent-own-surface-box');
  if (ownBox) {
    if (isAdherent() && currentUser) {
      const sourceOwn = adherentOwnParcels.length > 0 ? adherentOwnParcels : parcels;
      const activeOwn = sourceOwn.filter(
        (p) => !p.deleted && p.status !== 'interdiction' && (!activeSlug || p.projet_slug === activeSlug) && (p.isOwner || p.user_id === currentUser.id)
      );
      const ownCount = activeOwn.length;
      const ownHa = activeOwn.reduce((acc, p) => acc + (Number(p.surfaceHa) || 0), 0);
      ownBox.classList.remove('hidden');
      const ownCountEl = document.getElementById('stat-adherent-own-count');
      const ownHaEl = document.getElementById('stat-adherent-own-ha');
      if (ownCountEl) ownCountEl.textContent = `${ownCount} îlot${ownCount > 1 ? 's' : ''}`;
      if (ownHaEl) ownHaEl.textContent = formatHa(ownHa);
    } else {
      ownBox.classList.add('hidden');
    }
  }
}

// =========================================================================
// GUIDES D'AIDE CONTEXTUELLE (ICÔNES ⓘ : QGIS / FEU / VUE NATIONALE / PÉRIMÈTRES)
// =========================================================================
const INFO_HELP_TOPICS = {
  qgis_import: {
    title: 'Importer une couche QGIS dans CASDAR Project (GeoJSON ou Tuiles XYZ)',
    html: `
      <div class="space-y-3">
        <div class="rounded-xl bg-sky-50 border border-sky-200 p-3 space-y-1.5">
          <p class="font-extrabold text-sky-950"><i class="fa-solid fa-draw-polygon mr-1.5 text-sky-600"></i>Option A — Couche vectorielle (.geojson) : contours, zonages, pistes</p>
          <ol class="list-decimal pl-4 space-y-1 text-slate-700">
            <li>Dans QGIS : clic droit sur votre couche → <strong>Exporter → Enregistrer les entités sous…</strong> → format <strong>GeoJSON</strong>.</li>
            <li><strong>Paramètre indispensable :</strong> choisissez le système de coordonnées <strong><code>EPSG:4326 - WGS 84</code></strong> (et non Lambert-93).</li>
            <li>Dans <em>Options de couche</em>, réglez <code>COORDINATE_PRECISION = 5</code> (allège fortement le fichier sous 3–4 Mo).</li>
            <li>Cliquez sur <strong>+ Couche</strong> dans la sous-section <em>QGIS — Cartes &amp; Couches</em> pour l'envoyer en 1 clic dans Supabase Storage ou coller son lien HTTPS.</li>
          </ol>
        </div>

        <div class="rounded-xl bg-amber-50 border border-amber-300 p-3 space-y-2">
          <p class="font-extrabold text-amber-950 flex items-center gap-1.5">
            <i class="fa-solid fa-triangle-exclamation text-amber-600"></i>
            <span>Option B — Tuiles d'images XYZ (<code>{z}/{x}/{y}.png</code>) : cartes denses, pentes, satellite, ortho-drone</span>
          </p>
          <p class="text-[11px] text-amber-900 bg-white/80 border border-amber-200 rounded-lg p-2">
            <strong>Attention stockage :</strong> un export en tuiles XYZ découpe la carte en centaines ou milliers de petites images <code>.png</code>. Ne l'envoyez <strong>pas</strong> dans Supabase Storage : hébergez ce dossier gratuitement sur votre dépôt GitHub <code>CasdarProjects/seeds</code>.
          </p>
          <ol class="list-decimal pl-4 space-y-1 text-slate-700">
            <li><strong>Dans QGIS :</strong> menu <em>Traitement → Boîte à outils → Outils raster → Générer des tuiles XYZ (Répertoire)</em>. Réglez <em>Zoom min</em> = <code>10</code>, <em>Zoom max</em> = <code>16</code>, format <code>PNG</code>.</li>
            <li><strong>Envoi sur GitHub :</strong> placez ce dossier dans <code>tiles/mon_dossier/</code> à la racine du dépôt <code>CasdarProjects/seeds</code> via <strong>GitHub Desktop</strong>.</li>
            <li><strong>Activation :</strong> cliquez sur <strong>+ Couche</strong>, choisissez <em>Tuiles XYZ</em> et collez <code>./tiles/mon_dossier/{z}/{x}/{y}.png</code>.</li>
          </ol>
        </div>
      </div>
    `
  },
  copernicus_fire: {
    title: 'Récupérer et charger un incendie (Copernicus EMS) sans logiciel tiers',
    html: `
      <div class="space-y-3">
        <p>Vous pouvez intégrer le périmètre officiel et les niveaux d'intensité d'un incendie directement depuis votre navigateur, sans passer par QGIS :</p>
        <ol class="list-decimal pl-4 space-y-2">
          <li>
            <strong>Télécharger l'archive officielle gratuite :</strong> ouvrez le portail européen
            <a href="https://mapping.emergency.copernicus.eu/activations/" target="_blank" rel="noopener noreferrer" class="text-sky-700 font-bold underline">Copernicus EMS Rapid Mapping</a>
            (ex. feu de Saumos : code <strong><code>EMSR899</code></strong>).
          </li>
          <li>
            Sur la ligne <strong>Grading Monitoring</strong> ou <strong>Delineation</strong>, téléchargez le fichier <strong>Vector data (<code>.zip</code>)</strong>.
          </li>
          <li>
            <strong>Glisser l'archive dans l'outil :</strong> ouvrez <strong>Charger / Mettre à jour un Feu</strong> dans <em>Outils Équipe</em> et déposez votre fichier <code>.zip</code> ou <code>.geojson</code>.
          </li>
          <li>
            <strong>Extraction automatique :</strong> le navigateur lit la couche <code>observedEventA</code>, simplifie la géométrie et sépare le contour extérieur public des sous-zones d'intensité réservées aux comptes Admin / Master.
          </li>
        </ol>
      </div>
    `
  },
  master_national_view: {
    title: 'Vue nationale (Master) — Points colorés hiérarchisés & bascule dynamique',
    html: `
      <div class="space-y-2.5">
        <p>La <strong>Vue nationale</strong> est réservée au rôle <strong>Master</strong> pour superviser tous les secteurs CASDAR sur une seule carte de France sans alourdir le navigateur :</p>
        <div class="rounded-xl bg-sky-50 border border-sky-200 p-3 text-sky-950 space-y-1.5">
          <p><strong>• Échelle France / Région (zoom inférieur à ${NATIONAL_VIEW_POLYGON_MIN_ZOOM}) :</strong> chaque îlot est représenté par un <strong>point coloré ultra-léger</strong> (rendu Canvas) empilé du statut <em>À vérifier</em> (dessous) jusqu'à <em>Opérationnelle</em> (tout au-dessus). Un clic sur un point zoome directement sur l'îlot.</p>
          <p><strong>• Échelle locale (zoom ${NATIONAL_VIEW_POLYGON_MIN_ZOOM} et plus) :</strong> dès que vous zoomez sur un secteur, les points basculent automatiquement sur les <strong>vrais polygones détaillés</strong> de la zone affichée à l'écran.</p>
        </div>
        <p>Pour importer des communes, gérer des points Recherche NOTAM ou créer des îlots, ouvrez directement le projet concerné.</p>
      </div>
    `
  },
  perimeter_modes: {
    title: 'Les 3 modes de cadrage et de périmètre d’un projet',
    html: `
      <div class="space-y-2.5">
        <p>À la création ou modification d'un projet, trois modes de cadrage initial sont disponibles et partagés entre tous les admins via Supabase :</p>
        <ul class="list-disc pl-4 space-y-1.5">
          <li><strong>1. Mode « Couloir / Axe tampon » (modèle Carbonne &amp; Camargue) :</strong> ligne d'axe à poignées orange déplaçables + rayon en kilomètres + cadrage automatique avec 15 % de marge et sauvegarde de variantes d'équipe.</li>
          <li><strong>2. Mode « Enveloppe communale ou Polygone libre » :</strong> assemble automatiquement les contours officiels des communes sélectionnées ou affiche un polygone de massif.</li>
          <li><strong>3. Mode « Sans périmètre dessiné » (idéal en Forêt post-incendie) :</strong> pas de bordure bleue ; le bouton <em>« Utiliser la vue actuelle de la carte »</em> fige le centre GPS et le zoom du territoire.</li>
        </ul>
      </div>
    `
  }
};

window.openInfoHelpModal = function openInfoHelpModal(topicKey) {
  const topic = INFO_HELP_TOPICS[topicKey];
  if (!topic) return;
  const titleEl = document.getElementById('info-help-title');
  const bodyEl = document.getElementById('info-help-body');
  if (titleEl) titleEl.textContent = topic.title;
  if (bodyEl) bodyEl.innerHTML = topic.html;
  openModal('modal-info-help');
};

// =========================================================================
// PANNEAUX DYNAMIQUES (OPACITÉS STATUTS, MENUS CULTURES/FORÊT & LÉGENDES)
// =========================================================================
function populateCultureAndForestSelect(selectEl) {
  if (!selectEl || selectEl.tagName !== 'SELECT') return;
  selectEl.innerHTML = '';

  const foretFirst = isForetTheme();

  const emptyOpt = document.createElement('option');
  emptyOpt.value = '';
  emptyOpt.textContent = foretFirst
    ? '— Choisir un peuplement forestier ou couvert (indicatif) —'
    : '— Choisir une culture RPG ou un couvert (indicatif) —';
  selectEl.appendChild(emptyOpt);

  const buildForestOptgroups = () => {
    const byFam = new Map();
    BDFORET_ESSENCES.forEach((it) => {
      if (!byFam.has(it.family)) byFam.set(it.family, []);
      byFam.get(it.family).push(it);
    });
    byFam.forEach((items, famName) => {
      const og = document.createElement('optgroup');
      og.label = `🌲 BD Forêt® v2 — ${famName}`;
      items.forEach((it) => {
        const formatted = `Forêt — ${it.label} (${it.code})`;
        const opt = document.createElement('option');
        opt.value = formatted;
        opt.textContent = `${it.label} (${it.code})`;
        og.appendChild(opt);
      });
      selectEl.appendChild(og);
    });
  };

  const buildRpgOptgroups = () => {
    const byGroup = {};
    Object.entries(PAC_CULTURE_DICT).forEach(([code, [grp, label]]) => {
      if (!byGroup[grp]) byGroup[grp] = [];
      byGroup[grp].push({ code, label, formatted: normalizeCultureFormatB(code, grp) });
    });

    Object.keys(RPG_GROUPS).sort().forEach((grpCode) => {
      const items = byGroup[grpCode] || [];
      const optgroup = document.createElement('optgroup');
      optgroup.label = `🌾 ${grpCode} — ${RPG_GROUPS[grpCode].label}`;
      if (items.length > 0) {
        const seen = new Set();
        items.sort((a, b) => a.label.localeCompare(b.label, 'fr')).forEach((it) => {
          if (seen.has(it.formatted)) return;
          seen.add(it.formatted);
          const opt = document.createElement('option');
          opt.value = it.formatted;
          opt.textContent = `${it.label} (${it.code})`;
          optgroup.appendChild(opt);
        });
      } else {
        const opt = document.createElement('option');
        opt.value = RPG_GROUPS[grpCode].label;
        opt.textContent = RPG_GROUPS[grpCode].label;
        optgroup.appendChild(opt);
      }
      selectEl.appendChild(optgroup);
    });
  };

  if (foretFirst) {
    buildForestOptgroups();
    buildRpgOptgroups();
  } else {
    buildRpgOptgroups();
    buildForestOptgroups();
  }

  const customGrp = document.createElement('optgroup');
  customGrp.label = 'Hors PAC / Autres couverts';
  customGrp.setAttribute('data-custom-rpg', '1');
  const horsPacOpt = document.createElement('option');
  horsPacOpt.value = 'Divers — Hors PAC / Non déclaré';
  horsPacOpt.textContent = 'Hors PAC / Non déclaré';
  customGrp.appendChild(horsPacOpt);
  selectEl.appendChild(customGrp);
}

function installSmartCultureSelect(selectId) {
  const sel = document.getElementById(selectId);
  if (!sel || sel.tagName !== 'SELECT') return;
  populateCultureAndForestSelect(sel);

  if (sel._smartCultureInstalled) return;
  const desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
  if (desc && desc.get && desc.set) {
    Object.defineProperty(sel, 'value', {
      configurable: true,
      get() { return desc.get.call(this); },
      set(rawVal) {
        const raw = String(rawVal || '').trim();
        if (!raw) {
          desc.set.call(this, '');
          return;
        }
        const norm = normalizeCultureFormatB(raw);
        const hasOption = Array.from(this.options).some((o) => o.value === norm);
        if (!hasOption) {
          const targetGrp = this.querySelector('optgroup[data-custom-rpg="1"]') || this;
          const opt = document.createElement('option');
          opt.value = norm;
          opt.textContent = norm;
          targetGrp.appendChild(opt);
        }
        desc.set.call(this, norm);
      }
    });
  }
  sel._smartCultureInstalled = true;
}

window.openThematicLegendModal = function openThematicLegendModal(mode = 'rpg') {
  const titleEl = document.getElementById('rpg-legend-title');
  const subEl = document.getElementById('rpg-legend-subtitle');
  const iconEl = document.getElementById('legend-modal-icon');
  const listEl = document.getElementById('rpg-legend-list');
  const filterEl = document.getElementById('rpg-legend-filter');
  if (!listEl) return;

  if (filterEl) filterEl.value = '';

  if (mode === 'foret') {
    if (iconEl) iconEl.className = 'fa-solid fa-tree text-emerald-400';
    if (titleEl) titleEl.textContent = 'Légende IGN BD Forêt® v2 & Forêts publiques';
    if (subEl) subEl.textContent = 'Types de formations végétales forestières et landes';
    listEl.innerHTML = BDFORET_ESSENCES.map((it) => `
      <div class="rpg-legend-item flex items-center gap-2.5 p-1.5 rounded-lg bg-slate-50 border border-slate-200/70">
        <span class="w-5 h-5 rounded shrink-0 border border-black/15" style="background:${it.color}"></span>
        <span class="leading-tight"><strong>${escapeHtml(it.code)}</strong> — ${escapeHtml(it.label)}</span>
      </div>
    `).join('');
  } else if (mode === 'fire') {
    if (iconEl) iconEl.className = 'fa-solid fa-fire-flame-curved text-orange-400';
    if (titleEl) titleEl.textContent = 'Légende Intensité des dégâts (Copernicus EMS Grading)';
    if (subEl) subEl.textContent = 'Sous-zones réservées aux comptes Admin / Master pour prioriser les semis';
    listEl.innerHTML = FIRE_GRADING_LEGEND.map((it) => `
      <div class="rpg-legend-item col-span-1 sm:col-span-2 flex items-center gap-2.5 p-2 rounded-lg bg-slate-50 border border-slate-200/70">
        <span class="w-5 h-5 rounded shrink-0 border border-black/15" style="background:${it.color}"></span>
        <span>${escapeHtml(it.label)}</span>
      </div>
    `).join('');
  } else {
    if (iconEl) iconEl.className = 'fa-solid fa-wheat-awn text-lime-400';
    if (titleEl) titleEl.textContent = 'Légende officielle RPG (IGN Géoportail)';
    if (subEl) subEl.textContent = 'Registre Parcellaire Graphique — 28 groupes de cultures';
    listEl.innerHTML = Object.entries(RPG_GROUPS).map(([code, g]) => `
      <div class="rpg-legend-item flex items-center gap-2.5 p-1.5 rounded-lg bg-slate-50 border border-slate-200/70">
        <span class="w-5 h-5 rounded shrink-0 border border-black/15" style="background:${g.color}"></span>
        <span><strong>${code}</strong> — ${escapeHtml(g.label)}</span>
      </div>
    `).join('');
  }

  openModal('modal-rpg-legend');
};

function initStaticDomPanels() {
  const opacityPanel = document.getElementById('status-opacity-panel');
  if (opacityPanel) {
    opacityPanel.innerHTML = `
      <div class="flex items-center justify-between pb-1 border-b border-slate-100">
        <span class="font-bold text-slate-700">Couleurs &amp; opacités par statut</span>
        <button id="btn-reset-status-opacity" type="button" class="text-[10px] font-semibold text-sky-600 hover:underline">Réinitialiser</button>
      </div>
      <div class="space-y-1.5">
        <p class="text-[10px] font-bold uppercase tracking-wider text-sky-700">Prospection</p>
        ${['a_verifier', 'valide', 'ecartee', 'interdiction'].map((k) => {
          const c = STATUS_CONFIG[k];
          const pct = Math.round(c.defaultOpacity * 100);
          return `
            <div data-status-row="${k}" class="flex items-center gap-2">
              <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:${c.color}"></span>
              <span class="w-32 truncate font-medium text-slate-700">${escapeHtml(c.label)}</span>
              <input type="range" min="0" max="100" value="${pct}" data-status-opacity="${k}" class="gis-slider flex-1" />
              <span id="opacity-val-${k}" class="w-8 text-right font-mono text-[10px] text-slate-500">${pct}%</span>
            </div>`;
        }).join('')}
        <p class="text-[10px] font-bold uppercase tracking-wider text-emerald-700 pt-1">Adhésion</p>
        ${['demande_adhesion', 'adhesion_validee', 'operationnel'].map((k) => {
          const c = STATUS_CONFIG[k];
          const pct = Math.round(c.defaultOpacity * 100);
          return `
            <div data-status-row="${k}" class="flex items-center gap-2">
              <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:${c.color}"></span>
              <span class="w-32 truncate font-medium text-slate-700">${escapeHtml(c.label)}</span>
              <input type="range" min="0" max="100" value="${pct}" class="gis-slider flex-1" data-status-opacity="${k}" />
              <span id="opacity-val-${k}" class="w-8 text-right font-mono text-[10px] text-slate-500">${pct}%</span>
            </div>`;
        }).join('')}
      </div>
    `;
  }

  const impGroupsGrid = document.getElementById('rpg-imp-groups-grid');
  if (impGroupsGrid && impGroupsGrid.children.length === 0) {
    const defaultChecked = new Set(['01', '02', '03', '04', '05', '06', '07', '08']);
    impGroupsGrid.innerHTML = Object.entries(RPG_GROUPS).map(([code, g]) => `
      <label class="flex items-center gap-2 p-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-white cursor-pointer">
        <input type="checkbox" class="rpg-imp-group-chk rounded text-sky-600" value="${code}" ${defaultChecked.has(code) ? 'checked' : ''} />
        <span class="w-3.5 h-3.5 rounded border border-black/20 shrink-0" style="background:${g.color}"></span>
        <span class="truncate"><strong>${code}</strong> — ${escapeHtml(g.label)}</span>
      </label>
    `).join('');
  }

  installSmartCultureSelect('adh-form-culture');
  installSmartCultureSelect('ilot-culture');
}

// =========================================================================
// PORTAIL D'ACCUEIL (../seeds/), ROUTAGE URL & ACTIVATION D'UN PROJET
// =========================================================================
function parseUrlAppParams() {
  try {
    const params = new URLSearchParams(window.location.search);
    const rawProj = (params.get('projet') || params.get('project') || '').trim().toLowerCase();
    const projet = isValidProjectSlug(rawProj) ? rawProj : null;
    const rawLat = params.get('lat');
    const rawLng = params.get('lng') !== null ? params.get('lng') : params.get('lon');
    let gps = null;
    if (rawLat !== null && rawLng !== null) {
      const lat = parseFloat(rawLat);
      const lng = parseFloat(rawLng);
      if (Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
        const rawZ = parseInt(params.get('z') || '17', 10);
        gps = { lat, lng, z: Number.isFinite(rawZ) ? Math.min(20, Math.max(6, rawZ)) : 17 };
      }
    }
    return { projet, gps };
  } catch (_) {
    return { projet: null, gps: null };
  }
}

function getVisibleProjectsForCurrentUser() {
  return projectsCatalog.filter((p) => {
    if (!p || p.actif === false) return false;
    if (p.etat === 'brouillon') return canAdminProject(p.slug);
    return true;
  });
}

// Correctif B7 : utilise en priorité la RPC get_visible_projets() qui masque les URL admin_only aux visiteurs
async function loadProjectsCatalogAndSynthesis() {
  if (!supabaseClient) {
    renderWelcomePortal();
    return;
  }

  try {
    const fetchVisibleProjects = async () => {
      const rpcRes = await supabaseClient.rpc('get_visible_projets');
      if (!rpcRes.error && Array.isArray(rpcRes.data) && rpcRes.data.length > 0) {
        return rpcRes;
      }
      return supabaseClient
        .from('projets')
        .select('*')
        .eq('actif', true)
        .order('ordre', { ascending: true })
        .order('nom', { ascending: true });
    };

    const [projRes, statsRes] = await Promise.all([
      fetchVisibleProjects(),
      supabaseClient.rpc('get_casdar_synthesis_stats')
    ]);

    if (!projRes.error && Array.isArray(projRes.data) && projRes.data.length > 0) {
      projectsCatalog = projRes.data;
      projectsBySlug = new Map(projectsCatalog.map((p) => [p.slug, p]));
      if (activeProject && projectsBySlug.has(activeProject.slug)) {
        activeProject = projectsBySlug.get(activeProject.slug);
      }
      projectsCatalog.forEach((p) => {
        if (Array.isArray(p?.quick_zooms)) {
          p.quick_zooms.forEach((qz) => {
            if (qz?.insee && qz?.cp) rememberCommunePostalCode(qz.insee, qz.cp);
          });
        }
      });
    }

    if (!statsRes.error && statsRes.data && typeof statsRes.data === 'object') {
      synthesisStatsCache = {
        global: statsRes.data.global || {},
        projects: Array.isArray(statsRes.data.projects) ? statsRes.data.projects : []
      };
    }
  } catch (err) {
    console.warn('Lecture catalogue projets / synthèse repliée sur valeurs locales :', err);
  }

  renderWelcomePortal();
}

function renderWelcomePortal() {
  const regionSel = document.getElementById('welcome-filter-region');
  const themeSel = document.getElementById('welcome-filter-theme');
  const projSel = document.getElementById('welcome-project-select');
  const cardEl = document.getElementById('welcome-selected-project-card');
  const perProjEl = document.getElementById('welcome-per-project-stats');
  if (!projSel) return;

  if (regionSel && regionSel.options.length <= 1) {
    regionSel.innerHTML = '<option value="all">Toutes les régions françaises</option>' +
      FRENCH_REGIONS.map((r) => `<option value="${escapeHtml(r)}">${escapeHtml(r)}</option>`).join('');
  }

  document.getElementById('btn-welcome-login-adh')?.classList.toggle('hidden', !isVisitor());
  document.getElementById('btn-welcome-login-adm')?.classList.toggle('hidden', !isVisitor());
  const closeBtn = document.getElementById('btn-close-welcome-portal');
  if (closeBtn) {
    const canClose = !welcomePortalOpenOnBoot;
    closeBtn.classList.toggle('hidden', !canClose);
    closeBtn.classList.toggle('flex', canClose);
  }

  const adminActions = document.getElementById('welcome-admin-actions');
  const btnNewProj = document.getElementById('btn-welcome-new-project');
  const allProjWrap = document.getElementById('welcome-all-projects-wrap');
  if (adminActions) {
    adminActions.classList.toggle('hidden', !isMaster());
    adminActions.classList.toggle('flex', isMaster());
  }
  if (btnNewProj) {
    btnNewProj.classList.toggle('hidden', !isMaster());
    btnNewProj.classList.toggle('inline-flex', isMaster());
  }
  if (allProjWrap) {
    allProjWrap.classList.toggle('hidden', !isMaster());
    allProjWrap.classList.toggle('inline-flex', isMaster());
  }

  const regFilter = regionSel?.value || 'all';
  const thmFilter = themeSel?.value || 'all';
  const visibleProjects = getVisibleProjectsForCurrentUser().filter((p) => {
    if (regFilter !== 'all' && p.region !== regFilter) return false;
    if (thmFilter !== 'all' && p.theme !== thmFilter) return false;
    return true;
  });

  const prevSelectedSlug = projSel.value || activeProject?.slug || '';
  if (visibleProjects.length === 0) {
    projSel.innerHTML = '<option value="">Aucun projet ouvert sur ce filtre Région / Thème</option>';
  } else {
    projSel.innerHTML = visibleProjects.map((p) => {
      const thmIcon = p.theme === 'foret' ? '🌲' : '🌱';
      const etatSuffix = p.etat === 'brouillon' ? ' [Brouillon]' : (p.etat === 'cloture' ? ' [Clôturé]' : '');
      return `<option value="${escapeHtml(p.slug)}">${thmIcon} ${escapeHtml(p.nom)} — ${escapeHtml(p.region)}${etatSuffix}</option>`;
    }).join('');

    const targetSlug = visibleProjects.some((p) => p.slug === prevSelectedSlug)
      ? prevSelectedSlug
      : visibleProjects[0].slug;
    projSel.value = targetSlug;
  }

  const statsMap = new Map((synthesisStatsCache.projects || []).map((s) => [s.slug, s]));
  const selectedProj = projectsBySlug.get(projSel.value) || null;
  const enterBtn = document.getElementById('btn-welcome-enter-project');
  if (enterBtn) enterBtn.disabled = !selectedProj;

  if (cardEl) {
    if (!selectedProj) {
      cardEl.innerHTML = '<p class="text-slate-400 italic">Aucun secteur ne correspond aux filtres sélectionnés.</p>';
    } else {
      const thm = PROJECT_THEMES[selectedProj.theme] || PROJECT_THEMES.agriculture;
      const etatObj = PROJECT_ETATS[selectedProj.etat] || PROJECT_ETATS.ouvert;
      const st = statsMap.get(selectedProj.slug) || { prospection_ha: 0, adhesion_ha: 0 };
      cardEl.innerHTML = `
        <div class="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h4 class="text-sm font-extrabold text-slate-900">${escapeHtml(selectedProj.nom)}</h4>
            <p class="text-[11px] font-semibold text-slate-500">${escapeHtml(selectedProj.sous_titre || selectedProj.region)}</p>
          </div>
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="px-2 py-0.5 rounded-md border text-[10px] font-bold ${thm.badgeCls}">
              <i class="fa-solid ${thm.icon} mr-1"></i>${escapeHtml(thm.label)}
            </span>
            <span data-etat="${escapeHtml(selectedProj.etat)}" class="project-etat-pill px-2 py-0.5 rounded-md text-[10px] font-bold">
              ${escapeHtml(etatObj.shortLabel)}
            </span>
          </div>
        </div>
        ${selectedProj.description ? `<p class="text-xs text-slate-600 leading-relaxed">${escapeHtml(selectedProj.description)}</p>` : ''}
        <div class="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <span class="font-semibold text-slate-600"><i class="fa-solid fa-location-dot text-slate-400 mr-1"></i>Région : <strong>${escapeHtml(selectedProj.region)}</strong></span>
          <div class="flex items-center gap-3">
            <span class="text-sky-700 font-bold">Prosp. : ${formatHa(st.prospection_ha || 0)}</span>
            <span class="text-emerald-700 font-bold">Adhésion : ${formatHa(st.adhesion_ha || 0)}</span>
          </div>
        </div>
      `;
    }
  }

  const g = synthesisStatsCache.global || {};
  const allVisible = getVisibleProjectsForCurrentUser();
  const elProjCnt = document.getElementById('welcome-global-projects-count');
  const elGProspHa = document.getElementById('welcome-global-prosp-ha');
  const elGProspCnt = document.getElementById('welcome-global-prosp-count');
  const elGAdhHa = document.getElementById('welcome-global-adh-ha');
  const elGAdhCnt = document.getElementById('welcome-global-adh-count');

  const pCnt = Number(g.projects_count ?? allVisible.length);
  if (elProjCnt) elProjCnt.textContent = `${pCnt} projet${pCnt > 1 ? 's' : ''}`;
  if (elGProspHa) elGProspHa.textContent = formatHa(g.prospection_ha || 0);
  if (elGProspCnt) elGProspCnt.textContent = `${Number(g.prospection_count || 0)} îlot(s) recensé(s)`;
  if (elGAdhHa) elGAdhHa.textContent = formatHa(g.adhesion_ha || 0);
  if (elGAdhCnt) elGAdhCnt.textContent = `${Number(g.adhesion_count || 0)} îlot(s) engagé(s)`;

  if (perProjEl) {
    perProjEl.innerHTML = allVisible.map((p) => {
      const st = statsMap.get(p.slug) || {};
      const isSel = selectedProj && selectedProj.slug === p.slug;
      const isForet = p.theme === 'foret';
      return `
        <div data-welcome-pick-slug="${escapeHtml(p.slug)}"
          class="project-selector-card ${isSel ? 'is-selected' : ''} rounded-xl border border-slate-200 bg-white p-3 cursor-pointer space-y-1.5">
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0">
              <p class="font-extrabold text-slate-900 truncate flex items-center gap-1.5">
                <i class="fa-solid ${isForet ? 'fa-tree text-orange-600' : 'fa-seedling text-emerald-600'} text-[11px]"></i>
                <span class="truncate">${escapeHtml(p.nom)}</span>
              </p>
              <p class="text-[10px] text-slate-500 truncate">${escapeHtml(p.region)}${p.sous_titre ? ` · ${escapeHtml(p.sous_titre)}` : ''}</p>
            </div>
            <span data-etat="${escapeHtml(p.etat)}" class="project-etat-pill px-1.5 py-0.5 rounded text-[9px] font-bold shrink-0">
              ${escapeHtml((PROJECT_ETATS[p.etat] || PROJECT_ETATS.ouvert).shortLabel)}
            </span>
          </div>
          <div class="grid grid-cols-2 gap-1.5 pt-1 text-[11px]">
            <div class="rounded-lg bg-sky-50/80 border border-sky-100 px-2 py-1 flex items-center justify-between">
              <span class="text-sky-800 font-medium">Prosp.</span>
              <strong class="text-sky-700 font-extrabold">${formatHa(st.prospection_ha || 0)}</strong>
            </div>
            <div class="rounded-lg bg-emerald-50/80 border border-emerald-100 px-2 py-1 flex items-center justify-between">
              <span class="text-emerald-800 font-medium">Adhésion</span>
              <strong class="text-emerald-700 font-extrabold">${formatHa(st.adhesion_ha || 0)}</strong>
            </div>
          </div>
        </div>
      `;
    }).join('');

    perProjEl.querySelectorAll('[data-welcome-pick-slug]').forEach((card) => {
      card.addEventListener('click', () => {
        const slug = card.getAttribute('data-welcome-pick-slug');
        if (!slug) return;
        if (regionSel) regionSel.value = 'all';
        if (themeSel) themeSel.value = 'all';
        renderWelcomePortal();
        const sel = document.getElementById('welcome-project-select');
        if (sel) sel.value = slug;
        renderWelcomePortal();
      });
      card.addEventListener('dblclick', () => {
        const slug = card.getAttribute('data-welcome-pick-slug');
        if (slug) window.selectAndActivateProject(slug, { closeWelcome: true, fitProject: true });
      });
    });
  }
}

window.openWelcomePortalModal = async function openWelcomePortalModal(isInitialBoot = false) {
  welcomePortalOpenOnBoot = Boolean(isInitialBoot);
  openModal('modal-welcome-portal');
  await loadProjectsCatalogAndSynthesis();
};

function applyThemeAndProjectChrome(project) {
  const isForet = project.theme === 'foret';
  const canAdm = isAdmin();
  const droneEnabled = project?.ui_options?.drone_enabled !== false;

  document.body.setAttribute('data-theme', isForet ? 'foret' : 'agriculture');
  document.body.setAttribute('data-project-etat', project.etat || 'ouvert');
  document.body.setAttribute('data-can-admin', String(canAdm));

  const brandEl = document.getElementById('topbar-brand-title');
  const nameEl = document.getElementById('topbar-project-name');
  const subEl = document.getElementById('topbar-project-subtitle');
  const iconEl = document.getElementById('topbar-theme-icon');
  const etatPill = document.getElementById('topbar-project-etat-pill');

  if (brandEl) brandEl.textContent = 'CASDAR Project';
  if (nameEl) nameEl.textContent = isNationalMasterView ? 'Vue nationale (Tous projets)' : project.nom;
  if (subEl) subEl.textContent = isNationalMasterView ? 'Supervision consolidée multi-secteurs' : (project.sous_titre || project.region || '');
  if (iconEl) iconEl.className = `fa-solid ${isForet ? 'fa-tree' : 'fa-seedling'} text-white text-sm`;

  if (etatPill) {
    const etObj = PROJECT_ETATS[project.etat] || PROJECT_ETATS.ouvert;
    etatPill.setAttribute('data-etat', project.etat || 'ouvert');
    etatPill.textContent = etObj.shortLabel;
    etatPill.classList.toggle('hidden', isNationalMasterView);
  }

  document.title = `CASDAR Project — ${isNationalMasterView ? 'Vue nationale' : project.nom}`;
  const presTitle = document.getElementById('pres-project-title');
  const presSub = document.getElementById('pres-project-subtitle');
  const adhProjName = document.getElementById('adhesion-modal-project-name');
  if (presTitle) presTitle.textContent = `CASDAR Project · ${project.nom}`;
  if (presSub) presSub.textContent = project.sous_titre || project.region || '';
  if (adhProjName) adhProjName.textContent = `${project.nom} (${project.region})`;

  const stateAlert = document.getElementById('banner-project-state-alert');
  if (stateAlert) {
    if (!isNationalMasterView && project.etat === 'cloture') {
      stateAlert.className = 'rounded-xl bg-slate-100 border border-slate-300 text-slate-800 p-2 text-[11px] font-semibold flex items-center gap-2';
      stateAlert.innerHTML = '<i class="fa-solid fa-lock text-slate-600"></i><span>Ce projet est clôturé (consultation en lecture seule).</span>';
      stateAlert.classList.remove('hidden');
    } else if (!isNationalMasterView && project.etat === 'brouillon') {
      stateAlert.className = 'rounded-xl bg-amber-100 border border-amber-300 text-amber-950 p-2 text-[11px] font-bold flex items-center gap-2';
      stateAlert.innerHTML = '<i class="fa-solid fa-eye-slash text-amber-700"></i><span>Projet en Brouillon : visible uniquement par les administrateurs.</span>';
      stateAlert.classList.remove('hidden');
    } else {
      stateAlert.classList.add('hidden');
    }
  }

  // Sous-section 4 Drone (Carte UAS -> Recherche NOTAM -> NOTAM -> Zones statut rouge)
  document.getElementById('layers-sec-drone')?.classList.toggle('hidden', !(canAdm && droneEnabled));

  // Placement dynamique de IGN BD Forêt® v2
  const bdForetCard = document.getElementById('layer-card-bdforet');
  const primaryForetSlot = document.getElementById('slot-foret-primary-layers');
  const extraAgriSlot = document.getElementById('slot-agri-extra-foret-layers');
  const extraAgriDetails = document.getElementById('details-agri-extra-foret');

  if (bdForetCard && primaryForetSlot && extraAgriSlot) {
    if (isForet) {
      primaryForetSlot.appendChild(bdForetCard);
      extraAgriDetails?.classList.add('hidden');
    } else {
      extraAgriSlot.appendChild(bdForetCard);
      extraAgriDetails?.classList.remove('hidden');
      if (extraAgriDetails) extraAgriDetails.open = false;
    }
  }

  const setTxt = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
  const setCls = (id, cls) => { const el = document.getElementById(id); if (el) el.className = cls; };

  setTxt('lbl-adh-mode-primary', isForet ? 'Massif / Peuplement' : 'Îlot PAC / RPG');
  setCls('icon-adh-mode-primary', isForet ? 'fa-solid fa-tree text-[10px]' : 'fa-solid fa-wheat-awn text-[10px]');
  setTxt('lbl-adh-mode-cadastre', isForet ? 'Cadastre (privé)' : 'Cadastre (hors PAC)');

  setTxt('lbl-float-adh-primary', isForet ? 'Forêt' : 'RPG');
  setCls('icon-float-adh-primary', isForet ? 'fa-solid fa-tree text-[11px]' : 'fa-solid fa-wheat-awn text-[11px]');

  setTxt('lbl-tool-rpg-plus', isForet ? 'Forêt+' : 'RPG+');
  setCls('icon-tool-rpg-plus', isForet ? 'fa-solid fa-tree text-emerald-700' : 'fa-solid fa-wheat-awn text-emerald-600');
  setTxt('lbl-tool-inspect', isForet ? 'Inspecter Forêt' : 'Inspecter RPG');
  setTxt('lbl-open-commune-importer', isForet ? 'Importer Massif / Forêt par commune' : 'Importer RPG par commune');
  setCls('icon-open-commune-importer', isForet ? 'fa-solid fa-tree' : 'fa-solid fa-cloud-arrow-down');

  const pType = project.perimetre_type || 'couloir';
  setTxt('lbl-tool-couloir', pType === 'couloir' ? 'Zone Couloir' : 'Périmètre projet');
  setTxt('lbl-layer-couloir', pType === 'couloir' ? 'Périmètre du Couloir' : 'Périmètre du secteur');
  document.getElementById('layer-card-couloir')?.classList.toggle('hidden', pType === 'aucun' && !isNationalMasterView);

  document.getElementById('adh-foret-options-box')?.classList.toggle('hidden', !isForet);
  document.getElementById('admin-fire-assistant-row')?.classList.toggle('hidden', !(isForet && canAdm));
  document.getElementById('imp-foret-mode-box')?.classList.toggle('hidden', !isForet);
  document.getElementById('imp-rpg-groups-section')?.classList.toggle('hidden', isForet);

  setTxt('rpg-import-modal-title', isForet
    ? 'Import automatique Forêt × Zone brûlée par commune → Prospection'
    : 'Import automatique RPG IGN par commune → Prospection');

  populateCultureAndForestSelect(document.getElementById('adh-form-culture'));
  populateCultureAndForestSelect(document.getElementById('ilot-culture'));

  rebuildProjectQuickZoomsUI(project);
  warmProjectPostalCodesCache(project);
}

function rebuildProjectQuickZoomsUI(project) {
  const desktopBox = document.getElementById('topbar-quick-zooms-items');
  const mobileBox = document.getElementById('mobile-quick-zooms-items');
  const cadPresetsBox = document.getElementById('cad-presets-container');

  QUICK_ZOOM_TARGETS = {};
  const defaultBounds = Array.isArray(project.bounds) && project.bounds.length === 2
    ? project.bounds
    : [[project.center_lat - 0.08, project.center_lng - 0.12], [project.center_lat + 0.08, project.center_lng + 0.12]];

  QUICK_ZOOM_TARGETS.couloir = { bounds: defaultBounds };

  const qzList = Array.isArray(project.quick_zooms) ? project.quick_zooms : [];
  qzList.forEach((qz, idx) => {
    const key = qz.key || `qz_${idx}`;
    if (qz?.insee && qz?.cp) rememberCommunePostalCode(qz.insee, qz.cp);
    if (Array.isArray(qz.center) && qz.center.length >= 2) {
      QUICK_ZOOM_TARGETS[key] = { center: qz.center, zoom: Number(qz.zoom) || 14 };
    }
  });

  const mainLabel = project.perimetre_type === 'couloir' ? 'Couloir complet' : 'Vue globale';
  const mainIcon = project.theme === 'foret' ? 'fa-fire-flame-curved text-orange-400' : 'fa-route text-amber-400';

  if (desktopBox) {
    desktopBox.innerHTML = `
      <button type="button" data-zoom-target="couloir"
        class="btn-quick-zoom px-2.5 py-1 rounded-lg text-xs font-semibold bg-slate-700 text-white hover:bg-slate-600 transition flex items-center gap-1.5 shrink-0">
        <i class="fa-solid ${mainIcon} text-[11px]"></i>
        <span>${escapeHtml(mainLabel)}</span>
      </button>
      ${qzList.map((qz, idx) => {
        const key = qz.key || `qz_${idx}`;
        return `<button type="button" data-zoom-target="${escapeHtml(key)}"
          class="btn-quick-zoom px-2 py-1 rounded-lg text-xs font-medium text-slate-300 hover:text-white hover:bg-slate-700/70 transition shrink-0">
          ${escapeHtml(qz.label)}
        </button>`;
      }).join('')}
    `;
  }

  if (mobileBox) {
    mobileBox.innerHTML = `
      <button type="button" data-zoom-target="couloir"
        class="btn-quick-zoom px-2.5 py-1 rounded-md text-[11px] font-semibold bg-slate-700 text-white shrink-0">
        ${escapeHtml(project.perimetre_type === 'couloir' ? 'Couloir' : 'Secteur')}
      </button>
      ${qzList.map((qz, idx) => {
        const key = qz.key || `qz_${idx}`;
        return `<button type="button" data-zoom-target="${escapeHtml(key)}"
          class="btn-quick-zoom px-2 py-1 rounded-md text-[11px] font-medium text-slate-300 bg-slate-800 shrink-0">
          ${escapeHtml(qz.label)}
        </button>`;
      }).join('')}
    `;
  }

  // Présélections cadastrales : affichage Code Postal (et INSEE conservé dans data-preset-insee)
  if (cadPresetsBox) {
    const withInsee = qzList.filter((qz) => qz.insee);
    cadPresetsBox.innerHTML = withInsee.map((qz) => {
      const cp = extractPrimaryPostalCode(qz.cp || '', qz.insee);
      const visibleLabel = formatCommuneWithCp(qz.label, cp, qz.insee);
      return `
        <button type="button"
          data-preset-insee="${escapeHtml(qz.insee)}"
          data-preset-cp="${escapeHtml(cp)}"
          data-preset-name="${escapeHtml(visibleLabel)}"
          class="btn-cad-preset px-1.5 py-0.5 rounded bg-slate-100 hover:bg-sky-100 text-slate-600 hover:text-sky-800 font-medium">
          ${escapeHtml(qz.label)}
        </button>
      `;
    }).join('');

    cadPresetsBox.querySelectorAll('.btn-cad-preset').forEach((btn) => {
      btn.addEventListener('click', () => {
        const communeInput = document.getElementById('cad-search-commune');
        const inseeInput = document.getElementById('cad-search-insee');
        if (communeInput) communeInput.value = btn.getAttribute('data-preset-name') || '';
        if (inseeInput) inseeInput.value = btn.getAttribute('data-preset-insee') || '';
        document.getElementById('cad-commune-suggestions')?.classList.add('hidden');
        document.getElementById('cad-search-section')?.focus();
      });
    });
  }

  if (typeof bindQuickZooms === 'function') {
    bindQuickZooms();
  }
}

window.selectAndActivateProject = async function selectAndActivateProject(slug, options = {}) {
  const target = projectsBySlug.get(slug) || projectsCatalog[0];
  if (!target) return;

  if (target.etat === 'brouillon' && !canAdminProject(target.slug)) {
    showToast('Ce projet est actuellement en Brouillon (réservé aux administrateurs).', 'warning');
    return;
  }

  isNationalMasterView = false;
  nationalOverviewPoints = [];
  nationalOverviewLoaded = false;
  nationalPointsLayerGroup?.clearLayers();

  activeProject = target;
  welcomePortalOpenOnBoot = false;

  adherentSelectedCadastre = [];
  adminSelectedCadastre = [];
  adminSelectedRpg = [];
  batchSelectedIds.clear();
  uiState.openedCommunes.clear();
  adminAllParcelsLoaded = false;

  if (currentTool && typeof setAdminTool === 'function') setAdminTool(null);
  if (adherentSelectionEnabled && typeof window.setAdherentDeclarationMode === 'function') {
    adherentSelectionEnabled = false;
    window.setAdherentDeclarationMode(false);
  }

  try { localStorage.setItem(STORAGE_KEYS.LAST_ACTIVE_PROJECT, target.slug); } catch (_) { /* ignore */ }

  try {
    const url = new URL(window.location.href);
    url.searchParams.set('projet', target.slug);
    if (!options.preserveGpsParams) {
      url.searchParams.delete('lat');
      url.searchParams.delete('lng');
      url.searchParams.delete('lon');
      url.searchParams.delete('z');
    }
    window.history.replaceState({}, '', url.toString());
  } catch (_) { /* ignore */ }

  if (options.closeWelcome !== false) {
    closeModal('modal-welcome-portal');
  }

  collapseAllCollapsibleMenus();
  applyThemeAndProjectChrome(target);

  if (typeof applyRoleUI === 'function') applyRoleUI();
  if (typeof applyProjectToMap === 'function') {
    await applyProjectToMap(target, {
      fitProject: options.fitProject !== false,
      gpsTarget: options.gpsTarget || null
    });
  }

  if (currentUser) {
    await purgeExpiredNotamRedZones(target.slug, false);
  }

  if (typeof refreshLastRpgImportBanner === 'function') refreshLastRpgImportBanner();
  if (typeof fetchParcelsFromCloud === 'function') await fetchParcelsFromCloud(true);
  if (typeof window.loadProjectNotamSearches === 'function') {
    await window.loadProjectNotamSearches(target.slug);
  }
  if (currentUser && typeof loadAllMessages === 'function') loadAllMessages();
};

window.activateMasterNationalView = async function activateMasterNationalView() {
  if (!isMaster()) return;
  const confirmed = await confirmDialog({
    title: 'Ouvrir la Vue nationale (Tous projets) ?',
    message: `Tous les secteurs actifs s'afficheront en points colorés par statut (d'« À vérifier » jusqu'à « Opérationnelle » au premier plan), avec bascule automatique en vrais polygones dès le zoom ${NATIONAL_VIEW_POLYGON_MIN_ZOOM}.\n\nPour éditer, importer des communes ou gérer les points NOTAM, ouvrez un projet précis.`,
    confirmText: 'Ouvrir la Vue nationale',
    danger: false
  });
  if (!confirmed) return;

  isNationalMasterView = true;
  welcomePortalOpenOnBoot = false;
  adminAllParcelsLoaded = false;
  nationalOverviewPoints = [];
  nationalOverviewLoaded = false;
  closeModal('modal-welcome-portal');

  const nationalVirtual = {
    slug: '__all__',
    nom: 'Vue nationale (Tous projets)',
    sous_titre: 'Supervision Master multi-projets',
    region: 'France entière',
    theme: 'agriculture',
    etat: 'ouvert',
    perimetre_type: 'aucun',
    center_lat: 46.2,
    center_lng: 2.3,
    zoom: 6,
    bounds: [[42.3, -2.2], [49.5, 7.2]],
    quick_zooms: projectsCatalog.map((p) => ({
      key: `proj_${p.slug}`,
      label: p.nom,
      center: [p.center_lat, p.center_lng],
      zoom: p.zoom || 11
    })),
    fire_layers: {},
    qgis_layers: [],
    ui_options: { drone_enabled: false }
  };

  collapseAllCollapsibleMenus();
  applyThemeAndProjectChrome(nationalVirtual);
  if (typeof applyRoleUI === 'function') applyRoleUI();
  if (typeof applyProjectToMap === 'function') {
    await applyProjectToMap(nationalVirtual, { fitProject: true });
  }
  if (currentUser) {
    await purgeExpiredNotamRedZones(null, true);
  }
  if (typeof window.loadProjectNotamSearches === 'function') {
    await window.loadProjectNotamSearches(null);
  }
  if (typeof fetchParcelsFromCloud === 'function') await fetchParcelsFromCloud(true);
};

// =========================================================================
// ÉCOUTEURS COMMUNS DE NAVIGATION, MODALES, AIDES (ⓘ) & ACCUEIL
// =========================================================================
function initModule01Bindings() {
  initStaticDomPanels();

  const btnToggleSb = document.getElementById('btn-toggle-sidebar');
  const backdrop = document.getElementById('sidebar-backdrop');
  btnToggleSb?.addEventListener('click', () => {
    const sb = document.getElementById('sidebar');
    if (sb && sb.classList.contains('-translate-x-full')) openMobileSidebar();
    else closeMobileSidebar();
  });
  backdrop?.addEventListener('click', closeMobileSidebar);

  document.addEventListener('click', (ev) => {
    const closeBtn = ev.target.closest('[data-close-modal]');
    if (closeBtn) {
      const targetId = closeBtn.getAttribute('data-close-modal');
      if (targetId) closeModal(targetId);
      return;
    }
    const helpBtn = ev.target.closest('[data-help-topic]');
    if (helpBtn) {
      ev.preventDefault();
      ev.stopPropagation();
      window.openInfoHelpModal(helpBtn.getAttribute('data-help-topic'));
    }
  });

  document.getElementById('btn-confirm-ok')?.addEventListener('click', () => {
    closeModal('modal-confirm');
    if (confirmModalResolver) {
      const r = confirmModalResolver;
      confirmModalResolver = null;
      r(true);
    }
  });

  document.getElementById('btn-confirm-cancel')?.addEventListener('click', () => {
    closeModal('modal-confirm');
    if (confirmModalResolver) {
      const r = confirmModalResolver;
      confirmModalResolver = null;
      r(false);
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (measureMode !== null && typeof setMeasureMode === 'function') {
      setMeasureMode(null);
      return;
    }
    if (currentTool === 'edit_geom' && typeof window.cancelGeometryEdit === 'function') {
      window.cancelGeometryEdit();
      return;
    }
    if (currentTool === 'cutout_split' && typeof window.cancelCutoutSplit === 'function') {
      window.cancelCutoutSplit();
      return;
    }
    if (currentTool !== null && typeof setAdminTool === 'function') {
      setAdminTool(null);
      return;
    }
    if (document.body.classList.contains('presentation-mode')) {
      document.body.classList.remove('presentation-mode');
      uiState.presentationMode = false;
      setTimeout(() => map && map.invalidateSize(), 100);
    }
  });

  document.getElementById('btn-open-rpg-legend')?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    window.openThematicLegendModal('rpg');
  });
  document.getElementById('btn-open-foret-legend')?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    window.openThematicLegendModal('foret');
  });
  document.getElementById('btn-open-fire-legend')?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    window.openThematicLegendModal('fire');
  });

  const legendFilter = document.getElementById('rpg-legend-filter');
  legendFilter?.addEventListener('input', () => {
    const q = normalizeSearchText(legendFilter.value);
    document.querySelectorAll('#rpg-legend-list .rpg-legend-item').forEach((item) => {
      item.classList.toggle('hidden', Boolean(q && !normalizeSearchText(item.textContent).includes(q)));
    });
  });

  document.getElementById('btn-open-welcome-portal')?.addEventListener('click', () => window.openWelcomePortalModal(false));
  document.getElementById('btn-mobile-switch-project')?.addEventListener('click', () => {
    closeMobileSidebar();
    window.openWelcomePortalModal(false);
  });
  document.getElementById('btn-close-welcome-portal')?.addEventListener('click', () => closeModal('modal-welcome-portal'));

  document.getElementById('welcome-filter-region')?.addEventListener('change', renderWelcomePortal);
  document.getElementById('welcome-filter-theme')?.addEventListener('change', renderWelcomePortal);
  document.getElementById('welcome-project-select')?.addEventListener('change', renderWelcomePortal);

  document.getElementById('btn-welcome-enter-project')?.addEventListener('click', () => {
    const slug = document.getElementById('welcome-project-select')?.value;
    if (slug) window.selectAndActivateProject(slug, { closeWelcome: true, fitProject: true });
  });

  document.getElementById('btn-welcome-login-adh')?.addEventListener('click', () => {
    if (typeof openAuthModal === 'function') openAuthModal('adherent', 'login');
  });
  document.getElementById('btn-welcome-login-adm')?.addEventListener('click', () => {
    if (typeof openAuthModal === 'function') openAuthModal('equipe', 'login');
  });
  document.getElementById('btn-welcome-new-project')?.addEventListener('click', () => {
    if (typeof window.openProjectAdminModal === 'function') window.openProjectAdminModal('new');
  });
  document.getElementById('btn-welcome-all-projects')?.addEventListener('click', () => {
    window.activateMasterNationalView();
  });

  collapseAllCollapsibleMenus();
}
