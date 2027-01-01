// =========================================================================
// CASDAR PROJECT — MODULE 01 : CONFIGURATION, RÉFÉRENTIELS (PAC & BD FORÊT),
// CODES POSTAUX, ÉTAT GLOBAL, SÉCURITÉ, GUIDES (ⓘ) & PORTAIL MULTI-PROJETS
// =========================================================================

const SUPABASE_URL = 'https://tbhbchusqkygbrzwjiog.supabase.co';
const DEFAULT_SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InRiaGJjaHVzcWt5Z2JyendqaW9nIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc1ODEwMTYsImV4cCI6MjExMzE1NzAxNn0.JEJg4nglnxzDaY4MYkybezOk0BU5xM311Tusl9kM1pQ';
const TURNSTILE_SITE_KEY = '0x4AAAAAAG4KEnq0YndcopIG';
const PUBLIC_APP_URL = 'https://casdarprojects.github.io/seeds/';
const STORAGE_BUCKET_GEO = 'casdar-geo';

const SAFE_ENTITY_ID_RX = /^[A-Za-z0-9_.:-]{1,128}$/;
const SAFE_PROJECT_SLUG_RX = /^[a-z0-9-]{1,64}$/;
const NATIONAL_VIEW_POLYGON_MIN_ZOOM = 13;
const MAX_IMPORT_FILE_BYTES = 20 * 1024 * 1024;

const STORAGE_KEYS = {
  STATUS_OPACITIES: 'casdar_status_opacities_v17',
  FAMILY_OPACITIES: 'casdar_family_opacities_v17',
  COULOIR_CONFIG: 'casdar_couloir_config_v17',
  LAST_RPG_IMPORT: 'casdar_last_rpg_import_v16',
  LAST_ACTIVE_PROJECT: 'casdar_last_project_slug',
  NOTAM_STALE_DAYS: 'casdar_notam_stale_days_v1'
};

const LEGACY_CREDENTIAL_STORAGE_KEYS = ['casdar_supabase_url', 'casdar_supabase_key', 'casdar_turnstile_site_key'];

const FRENCH_REGIONS = [
  'Auvergne-Rhône-Alpes', 'Bourgogne-Franche-Comté', 'Bretagne', 'Centre-Val de Loire', 'Corse',
  'Grand Est', 'Hauts-de-France', 'Île-de-France', 'Normandie', 'Nouvelle-Aquitaine',
  'Occitanie', 'Pays de la Loire', "Provence-Alpes-Côte d'Azur", 'Outre-mer'
];

const PROJECT_THEMES = {
  agriculture: { label: 'Agriculture — couvert végétal', shortLabel: 'Agriculture', icon: 'fa-seedling', badgeCls: 'bg-emerald-100 text-emerald-900 border-emerald-300' },
  foret: { label: 'Forêt — couvert post-incendie', shortLabel: 'Forêt post-incendie', icon: 'fa-tree', badgeCls: 'bg-orange-100 text-orange-950 border-orange-300' }
};

const PROJECT_ETATS = {
  brouillon: { label: 'Brouillon (visible Admin seul)', shortLabel: 'Brouillon' },
  ouvert: { label: 'Ouvert aux déclarations', shortLabel: 'Ouvert' },
  cloture: { label: 'Clôturé (lecture seule)', shortLabel: 'Clôturé' }
};

const STATUS_CONFIG = {
  a_verifier: { label: 'À vérifier', family: 'prospection', color: '#facc15', stroke: '#ca8a04', badgeBg: 'bg-yellow-100 text-yellow-900 border-yellow-400', defaultOpacity: 0.52 },
  valide: { label: 'Validée', family: 'prospection', color: '#38bdf8', stroke: '#0284c7', badgeBg: 'bg-sky-100 text-sky-900 border-sky-300', defaultOpacity: 0.52 },
  ecartee: { label: 'Écartée', family: 'prospection', color: '#f97316', stroke: '#c2410c', badgeBg: 'bg-orange-100 text-orange-900 border-orange-300', defaultOpacity: 0.50 },
  interdiction: { label: 'Interdiction — Vol drone', family: 'prospection', color: '#ef4444', stroke: '#b91c1c', badgeBg: 'bg-red-100 text-red-800 border-red-300', defaultOpacity: 0.55 },
  demande_adhesion: { label: "Demande d'adhésion", family: 'adhesion', color: '#166534', stroke: '#052e16', badgeBg: 'bg-green-800 text-white border-green-950', defaultOpacity: 0.62 },
  adhesion_validee: { label: 'Adhésion validée', family: 'adhesion', color: '#4ade80', stroke: '#16a34a', badgeBg: 'bg-green-100 text-green-900 border-green-400', defaultOpacity: 0.55 },
  operationnel: { label: 'Opérationnelle', family: 'adhesion', color: '#1e40af', stroke: '#172554', badgeBg: 'bg-blue-900 text-white border-blue-950', defaultOpacity: 0.65 }
};

const DEFAULT_COULOIR_AXIS_LNG_LAT = [[0.7725, 43.2983], [1.0658, 43.2814], [1.2264, 43.2925], [1.4747, 43.3508]];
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
    perimetre_config: { axisLngLat: JSON.parse(JSON.stringify(DEFAULT_COULOIR_AXIS_LNG_LAT)), widthKm: 5.5 },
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
    perimetre_config: { axisLngLat: [[4.0853, 43.5606], [4.6278, 43.6766], [4.8047, 43.3879]], widthKm: 6.0 },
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
    fire_layers: { event_code: 'EMSR899', label: 'Incendie Saumos — Été 2026 (EMSR899)', outer_geojson_url: '', grading_geojson_url: '' },
    qgis_layers: [],
    ui_options: { drone_enabled: true },
    ordre: 3,
    actif: true
  }
];

// Cache INSEE -> Code Postal (affichage CP systématique, INSEE préservé en coulisses)
const inseeToPostalCache = new Map([
  ['31368', '31230'], ['31193', '31430'], ['31107', '31390'], ['31033', '31190'],
  ['34344', '34280'], ['13004', '13200'], ['13078', '13230'],
  ['33503', '33680'], ['33333', '33680'], ['33214', '33680'], ['33229', '33138']
]);

function rememberCommunePostalCode(codeInsee, cp) {
  const cleanInsee = String(codeInsee || '').trim().toUpperCase();
  const cleanCp = String(cp || '').trim();
  if (cleanInsee && /^\d{5}$/.test(cleanCp)) inseeToPostalCache.set(cleanInsee, cleanCp);
}

function getCachedPostalCodeForInsee(codeInsee) {
  const cleanInsee = String(codeInsee || '').trim().toUpperCase();
  return cleanInsee ? (inseeToPostalCache.get(cleanInsee) || '') : '';
}

function getCommunePostalCode(c) {
  if (!c || typeof c !== 'object') return '';
  let cp = '';
  if (Array.isArray(c.codesPostaux) && c.codesPostaux.length > 0) cp = String(c.codesPostaux[0] || '').trim();
  else if (c.cp || c.codePostal) cp = String(c.cp || c.codePostal || '').trim();
  const insee = String(c.code || c.insee || c.code_insee || '').trim().toUpperCase();
  if (cp && insee) rememberCommunePostalCode(insee, cp);
  if (!cp && insee) cp = getCachedPostalCodeForInsee(insee);
  return cp;
}

async function lookupPostalCodeByInsee(codeInsee) {
  const cleanInsee = String(codeInsee || '').trim().toUpperCase();
  if (!cleanInsee) return '';
  const cached = getCachedPostalCodeForInsee(cleanInsee);
  if (cached) return cached;
  try {
    const resp = await fetch(`https://geo.api.gouv.fr/communes/${encodeURIComponent(cleanInsee)}?fields=nom,code,codesPostaux`);
    if (resp.ok) return getCommunePostalCode(await resp.json());
  } catch (_) { /* ignore */ }
  return '';
}

function formatCommuneLabelWithCp(nom, cp = '', codeInsee = '') {
  const cleanNom = String(nom || '').trim();
  const resolvedCp = String(cp || '').trim() || getCachedPostalCodeForInsee(codeInsee);
  if (!cleanNom) return resolvedCp;
  return resolvedCp ? `${cleanNom} (${resolvedCp})` : cleanNom;
}

let QUICK_ZOOM_TARGETS = { couloir: { bounds: [[43.225, 0.715], [43.405, 1.545]] } };

// =========================================================================
// RÉFÉRENTIELS MÉTIER : 28 GROUPES RPG + CODES PAC + IGN BD FORÊT® V2 + FEUX
// =========================================================================
const RPG_GROUPS = {
  '01': { label: 'Blé tendre', color: '#ffffa8' }, '02': { label: 'Maïs grain et ensilage', color: '#ffd300' },
  '03': { label: 'Orge', color: '#ffff00' }, '04': { label: 'Autres céréales', color: '#e6bf00' },
  '05': { label: 'Colza', color: '#d6ff70' }, '06': { label: 'Tournesol', color: '#ffa600' },
  '07': { label: 'Autres oléagineux', color: '#c47a00' }, '08': { label: 'Protéagineux', color: '#55ff00' },
  '09': { label: 'Plantes à fibres', color: '#b299ff' }, '10': { label: 'Semences', color: '#ffbee8' },
  '11': { label: 'Gel (surfaces gelées)', color: '#e1e1e1' }, '12': { label: 'Gel industriel', color: '#9c9c9c' },
  '13': { label: 'Autres gels', color: '#b8b8b8' }, '14': { label: 'Riz', color: '#73b2ff' },
  '15': { label: 'Légumineuses à grains', color: '#ff7f7f' }, '16': { label: 'Fourrage', color: '#a3ff73' },
  '17': { label: 'Estives et landes', color: '#d7c29e' }, '18': { label: 'Prairies permanentes', color: '#38a800' },
  '19': { label: 'Prairies temporaires', color: '#89cd66' }, '20': { label: 'Vergers', color: '#ff0000' },
  '21': { label: 'Vignes', color: '#a80084' }, '22': { label: 'Fruits à coque', color: '#895a44' },
  '23': { label: 'Oliviers', color: '#5c8944' }, '24': { label: 'Autres cultures industrielles', color: '#00a884' },
  '25': { label: 'Légumes ou fleurs', color: '#00ffc5' }, '26': { label: 'Canne à sucre', color: '#cd6699' },
  '27': { label: 'Arboriculture', color: '#734c00' }, '28': { label: 'Divers', color: '#cccccc' }
};

const PAC_CULTURE_DICT = {
  BTH: ['01', "Blé tendre d'hiver"], BTP: ['01', 'Blé tendre de printemps'],
  MID: ['02', 'Maïs doux'], MIE: ['02', 'Maïs ensilage'], MIS: ['02', 'Maïs grain'], MTS: ['02', 'Maïs semence'],
  ORH: ['03', "Orge d'hiver"], ORP: ['03', 'Orge de printemps'],
  AVH: ['04', "Avoine d'hiver"], AVP: ['04', 'Avoine de printemps'], BDH: ['04', "Blé dur d'hiver"],
  BDP: ['04', 'Blé dur de printemps'], EPE: ['04', 'Épeautre'], MCG: ['04', 'Mélange de céréales'],
  MLT: ['04', 'Millet / Moha'], MPC: ['04', 'Mélange céréales / légumineuses'], SGH: ['04', 'Sorgho'],
  SOG: ['04', 'Sorgho'], SGL: ['04', "Seigle d'hiver"], SGP: ['04', 'Seigle de printemps'],
  SRS: ['04', 'Sarrasin'], TTH: ['04', "Triticale d'hiver"], TTP: ['04', 'Triticale de printemps'], CAG: ['04', 'Autre céréale'],
  CZH: ['05', "Colza d'hiver"], CZP: ['05', 'Colza de printemps'], TRN: ['06', 'Tournesol'],
  ARA: ['07', 'Arachide'], CAM: ['07', 'Cameline'], LIN: ['07', 'Lin oléagineux (non textile)'],
  LOL: ['07', 'Lin oléagineux'], MOT: ['07', 'Moutarde'], NVT: ['07', 'Navette'],
  OEI: ['07', 'Œillette'], OLA: ['07', 'Autre oléagineux'], SOJ: ['07', 'Soja'],
  FEV: ['08', 'Féverole'], FVH: ['08', "Féverole d'hiver"], FVL: ['08', "Féverole d'hiver"],
  FVP: ['08', 'Féverole de printemps'], LUP: ['08', 'Lupin doux'], LUH: ['08', "Lupin doux d'hiver"],
  PHI: ['08', "Pois protéagineux d'hiver"], POI: ['08', 'Pois protéagineux'],
  PPR: ['08', 'Pois protéagineux de printemps'], MPP: ['08', 'Mélange protéagineux'],
  CHV: ['09', 'Chanvre'], LFL: ['09', 'Lin fibres'], SEM: ['10', 'Culture porte-graine / Semences'],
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
  DIV: ['28', 'Culture diverse'], MIS_DIV: ['28', 'Divers'], PHC: ['28', 'Phacélie'], TCR: ['28', 'Taillis à courte rotation']
};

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

  if (/^(Forêt|Peupleraie|Lande|Conifères|Feuillus)\b/i.test(str) && str.includes('—')) return str;
  const exactForest = BDFORET_ESSENCES.find(
    (f) => f.code.toUpperCase() === str.toUpperCase() || f.label.toLowerCase() === str.toLowerCase()
  );
  if (exactForest) return `Forêt — ${exactForest.label} (${exactForest.code})`;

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
    return str && str.toLowerCase() !== grpLabel.toLowerCase() ? `${grpLabel} — ${str}` : grpLabel;
  }
  return str;
}

function resolveBdForetDetails(rawProps) {
  if (!rawProps || typeof rawProps !== 'object') return null;
  if (rawProps.nature || rawProps.nom_foret || (rawProps.nom && !rawProps.tfv && !rawProps.code_tfv)) {
    const pubName = String(rawProps.nom || rawProps.nom_foret || '').trim();
    const nature = String(rawProps.nature || 'Forêt publique').trim();
    const label = pubName ? `${nature} — ${pubName}` : nature;
    return { code: 'ONF-PUB', label, family: 'Forêt publique', color: '#0284c7', formattedString: `Forêt — ${label} (ONF-PUB)` };
  }
  const codeTfv = String(rawProps.code_tfv || rawProps.CODE_TFV || '').trim().toUpperCase();
  const tfvLabel = String(rawProps.tfv || rawProps.TFV || rawProps.essence || rawProps.ESSENCE || rawProps.tfv_g11 || '').trim();
  if (!codeTfv && !tfvLabel) return null;

  let match = BDFORET_ESSENCES.find((e) => e.code === codeTfv);
  if (!match && codeTfv) match = BDFORET_ESSENCES.find((e) => e.code.startsWith(codeTfv.split('-')[0]));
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
// ÉTAT GLOBAL PARTAGÉ ENTRE LES 6 MODULES JAVASCRIPT
// =========================================================================
let supabaseClient = null;
let currentUser = null;
let currentProfil = null;
let adminMembersList = [];

let projectsCatalog = JSON.parse(JSON.stringify(DEFAULT_PROJECTS_FALLBACK));
let projectsBySlug = new Map(projectsCatalog.map((p) => [p.slug, p]));
let activeProject = projectsCatalog[0];
let isNationalMasterView = false;
let welcomePortalOpenOnBoot = false;
let synthesisStatsCache = { global: {}, projects: [] };

let parcels = [];
let parcelsById = new Map();
let adherentOwnParcels = [];
let adminAllParcelsLoaded = false;
let nationalOverviewPoints = [];
let nationalOverviewLoaded = false;
let lastAutoZoomedUserId = null;
let globalSurfaces = {
  prospection: { count: 0, surface_ha: 0 },
  adhesion: { count: 0, surface_ha: 0 },
  corbeille_count: 0
};

let currentTool = null;
let adherentSelectionEnabled = false;
let adherentPickMode = 'rpg';
let adherentSelectedCadastre = [];
let adminSelectedCadastre = [];
let adminSelectedRpg = [];
