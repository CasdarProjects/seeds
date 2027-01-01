// =========================================================================
// CASDAR PROJECT — MODULE 03 : AUTHENTIFICATION SUPABASE (PKCE), TURNSTILE
// SANS BOUCLE FANTÔME, RÉINITIALISATION VERROUILLÉE (A9), RÔLES & DERNIÈRE
// CONNEXION MASTER (003), MON PROFIL (CODE POSTAL) & ÉDITEUR DE PROJETS
// =========================================================================

let initialSessionBootstrapped = false;
let profileHomogeneityWatcherBound = false;
let projectAdminTabSwitcher = null;

const RECOVERY_PENDING_STORAGE_KEY = 'casdar_pending_pwd_recovery';
let recoveryLockActive = false;
let isSubmittingRecoveryPassword = false;

// État brouillon interne de l'Éditeur de Projets (Admin / Master)
let projEditorDraft = {
  isNew: false,
  originalSlug: '',
  quickZooms: [],
  axisWaypoints: [],
  communeEnvelopeList: [],
  polygonGeojson: null,
  bounds: null
};
let allProfilesDirectoryCache = [];

const PROFILS_SAFE_COLUMNS =
  'user_id, email, prenom, nom, telephone, exploitation, commune, commune_insee, role, projets_autorises, receive_daily_digest, created_at, updated_at';

// Capture précoce du signal de réinitialisation avant que Supabase createClient() ne nettoie l'URL
(function captureInitialRecoveryUrlSignal() {
  try {
    const searchParams = new URLSearchParams(window.location.search || '');
    const hashStr = (window.location.hash || '').replace(/^#/, '');
    const hashParams = new URLSearchParams(hashStr);

    const isRecoveryUrl =
      searchParams.get('auth_flow') === 'recovery' ||
      searchParams.get('type') === 'recovery' ||
      hashParams.get('type') === 'recovery';

    if (isRecoveryUrl) {
      sessionStorage.setItem(RECOVERY_PENDING_STORAGE_KEY, '1');
    }

    const errDesc = searchParams.get('error_description') || hashParams.get('error_description');
    const errCode = searchParams.get('error_code') || hashParams.get('error_code');
    if (errDesc || errCode) {
      sessionStorage.setItem('casdar_auth_url_error', errCode || errDesc);
    }
  } catch (_) { /* ignore */ }
})();

// Lecture du claim JWT amr (Authentication Methods References) pour identifier une session "recovery"
function isRecoveryJwtSession(session) {
  const token = session?.access_token;
  if (!token || typeof token !== 'string') return false;
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return false;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
    const jsonPayload = decodeURIComponent(
      atob(padded)
        .split('')
        .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
        .join('')
    );
    const payload = JSON.parse(jsonPayload);
    if (!Array.isArray(payload?.amr) || payload.amr.length === 0) return false;

    let latestMethod = '';
    let latestTs = -1;
    payload.amr.forEach((entry) => {
      if (typeof entry === 'string') {
        latestMethod = entry.toLowerCase();
      } else if (entry && typeof entry.method === 'string') {
        const ts = Number(entry.timestamp) || 0;
        if (ts >= latestTs) {
          latestTs = ts;
          latestMethod = entry.method.toLowerCase();
        }
      }
    });
    return latestMethod === 'recovery';
  } catch (_) {
    return false;
  }
}

function isRecoverySession(session, eventName = '') {
  if (!session?.user) return false;
  if (eventName === 'PASSWORD_RECOVERY') return true;
  try {
    if (sessionStorage.getItem(RECOVERY_PENDING_STORAGE_KEY) === '1') return true;
  } catch (_) { /* ignore */ }
  return isRecoveryJwtSession(session);
}

function cleanRecoveryParamsFromUrl() {
  try {
    const url = new URL(window.location.href);
    let touched = false;
    ['auth_flow', 'type', 'code', 'error', 'error_code', 'error_description'].forEach((k) => {
      if (url.searchParams.has(k)) {
        url.searchParams.delete(k);
        touched = true;
      }
    });
    if (touched) {
      window.history.replaceState({}, '', url.toString());
    }
  } catch (_) { /* ignore */ }
}

function formatLastSignInFr(isoStr) {
  if (!isoStr) return 'Jamais connecté';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return 'Jamais connecté';
  const datePart = d.toLocaleDateString('fr-FR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric'
  });
  const timePart = d.toLocaleTimeString('fr-FR', {
    hour: '2-digit',
    minute: '2-digit'
  });
  return `${datePart} à ${timePart}`;
}

// =========================================================================
// 1. UTILITAIRES D'IDENTITÉ & ANNUAIRE ADHÉRENTS (SANS HOMONYMES — A10)
// =========================================================================
function extractUserFirstNameOnly() {
  const rawPrenom = String(currentProfil?.prenom || currentUser?.user_metadata?.prenom || '').trim();
  if (rawPrenom) return rawPrenom.split(/\s+/)[0];
  const rawNom = String(currentProfil?.nom || currentUser?.user_metadata?.nom || '').trim();
  if (rawNom) return rawNom.split(/\s+/)[0];
  const mail = String(currentUser?.email || '').trim();
  if (mail) return mail.split('@')[0].split(/[._-]/)[0];
  return 'Connecté';
}

function buildProfilContactFallback() {
  const meta = currentUser?.user_metadata || {};
  const prenom = String(currentProfil?.prenom || meta.prenom || '').trim();
  const nom = String(currentProfil?.nom || meta.nom || '').trim();
  const name = [prenom, nom].filter(Boolean).join(' ').trim();
  return {
    user_id: currentUser ? currentUser.id : null,
    prenom,
    nom,
    name,
    exploitation: String(currentProfil?.exploitation || meta.exploitation || '').trim(),
    phone: String(currentProfil?.telephone || meta.telephone || '').trim(),
    email: String(currentProfil?.email || currentUser?.email || '').trim().toLowerCase()
  };
}

function getKnownAdherentDirectory() {
  const byUid = new Map();

  (adminMembersList || []).forEach((m) => {
    if (!m || !m.user_id) return;
    const prenom = String(m.prenom || '').trim();
    const nom = String(m.nom || '').trim();
    byUid.set(m.user_id, {
      user_id: m.user_id,
      prenom,
      nom,
      name: [prenom, nom].filter(Boolean).join(' ').trim() || m.email || 'Adhérent',
      email: String(m.email || '').trim().toLowerCase(),
      phone: String(m.telephone || m.phone || '').trim(),
      exploitation: String(m.exploitation || '').trim(),
      commune: String(m.commune || '').trim(),
      commune_insee: String(m.commune_insee || '').trim(),
      role: m.role || 'adherent'
    });
  });

  (parcels || []).forEach((p) => {
    const uid = p?.user_id || p?.applicant?.user_id;
    if (!uid || byUid.has(uid)) return;
    const a = p.applicant || {};
    const prenom = String(a.prenom || '').trim();
    const nom = String(a.nom || '').trim();
    byUid.set(uid, {
      user_id: uid,
      prenom,
      nom,
      name: [prenom, nom].filter(Boolean).join(' ').trim() || a.name || a.email || 'Adhérent',
      email: String(a.email || '').trim().toLowerCase(),
      phone: String(a.phone || '').trim(),
      exploitation: String(a.exploitation || '').trim(),
      commune: String(p.commune || '').trim(),
      commune_insee: '',
      role: 'adherent'
    });
  });

  return Array.from(byUid.values()).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
}

// Correctif A10 : aucun rapprochement automatique sur nom/prénom homonyme
function resolveMatchingAdherentAccount({ linkedUserId = '', email = '' } = {}) {
  const directory = getKnownAdherentDirectory();
  if (linkedUserId) {
    const exactUid = directory.find((m) => m.user_id === linkedUserId);
    return exactUid || { user_id: linkedUserId };
  }

  const normEmail = String(email || '').trim().toLowerCase();
  if (normEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normEmail)) {
    const byMail = directory.find((m) => m.email && m.email === normEmail);
    if (byMail) return byMail;
  }

  return null;
}

async function loadAdminMembersList() {
  if (!supabaseClient || !isAnyAdmin()) {
    adminMembersList = [];
    return [];
  }
  try {
    const { data, error } = await supabaseClient
      .from('profils')
      .select(PROFILS_SAFE_COLUMNS)
      .order('nom', { ascending: true });
    if (!error && Array.isArray(data)) {
      adminMembersList = data.filter((r) => r && r.user_id);
    }
  } catch (err) {
    console.warn('Chargement annuaire profils ignoré :', err);
  }
  return adminMembersList;
}

// =========================================================================
// 2. INITIALISATION SUPABASE (PKCE), PROFIL & ROUTAGE AU DÉMARRAGE
// =========================================================================
function initSupabaseClient() {
  if (!window.supabase || typeof window.supabase.createClient !== 'function') {
    setSupabaseBadgeState('error', 'SDK Supabase absent');
    return null;
  }

  if (!isSupabaseKeyConfigured()) {
    supabaseClient = null;
    setSupabaseBadgeState('error', 'Configuration Supabase invalide');
    applyRoleUI();
    return null;
  }

  try {
    supabaseClient = window.supabase.createClient(
      getEffectiveSupabaseUrl(),
      getEffectiveSupabaseKey(),
      {
        auth: {
          flowType: 'pkce', // Correctif A5
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true
        }
      }
    );

    setSupabaseBadgeState('ok', 'Supabase connecté');

    supabaseClient.auth.onAuthStateChange((event, session) => {
      if (event === 'INITIAL_SESSION' && !initialSessionBootstrapped) {
        return;
      }
      setTimeout(async () => {
        await handleSessionChange(event, session);
      }, 0);
    });

    attachEmailHomogeneityWatcher();
    return supabaseClient;
  } catch (err) {
    console.error('Erreur initialisation Supabase :', err);
    supabaseClient = null;
    setSupabaseBadgeState('error', 'Erreur configuration');
    applyRoleUI();
    return null;
  }
}

async function loadOrCreateMyProfil() {
  if (!supabaseClient || !currentUser) {
    currentProfil = null;
    return null;
  }

  const meta = currentUser.user_metadata || {};
  let profilRow = null;

  try {
    const { data, error } = await supabaseClient.rpc('get_or_create_my_profil');
    if (error) throw error;
    const candidate = Array.isArray(data) ? data[0] : data;
    if (candidate && candidate.user_id) profilRow = candidate;
  } catch (rpcErr) {
    console.warn('Repli lecture directe table profils :', rpcErr);
    try {
      const { data: fallbackRow } = await supabaseClient
        .from('profils')
        .select(PROFILS_SAFE_COLUMNS)
        .eq('user_id', currentUser.id)
        .maybeSingle();
      if (fallbackRow) profilRow = fallbackRow;
    } catch (_) { /* ignore */ }
  }

  const resolvedProfil = profilRow || {
    user_id: currentUser.id,
    email: (currentUser.email || '').toLowerCase(),
    prenom: meta.prenom || '',
    nom: meta.nom || '',
    telephone: meta.telephone || '',
    exploitation: meta.exploitation || '',
    commune: meta.commune || '',
    commune_insee: meta.commune_insee || '',
    role: 'adherent',
    projets_autorises: [],
    receive_daily_digest: true
  };

  resolvedProfil.role = ['adherent', 'admin', 'master'].includes(resolvedProfil.role)
    ? resolvedProfil.role
    : 'adherent';
  resolvedProfil.projets_autorises = Array.isArray(resolvedProfil.projets_autorises)
    ? resolvedProfil.projets_autorises
    : [];
  resolvedProfil.receive_daily_digest = resolvedProfil.receive_daily_digest !== false;
  resolvedProfil.telephone = resolvedProfil.telephone || meta.telephone || '';
  resolvedProfil.commune = resolvedProfil.commune || meta.commune || '';
  resolvedProfil.commune_insee = resolvedProfil.commune_insee || meta.commune_insee || '';

  if (profilRow && currentUser.id) {
    const patch = {};
    if (!profilRow.telephone && meta.telephone) patch.telephone = meta.telephone;
    if (!profilRow.commune && meta.commune) patch.commune = meta.commune;
    if (!profilRow.commune_insee && meta.commune_insee) patch.commune_insee = meta.commune_insee;
    if (Object.keys(patch).length > 0) {
      patch.updated_at = new Date().toISOString();
      try {
        await supabaseClient.from('profils').update(patch).eq('user_id', currentUser.id);
      } catch (_) { /* ignore */ }
    }
  }

  currentProfil = resolvedProfil;
  if (currentProfil.commune_insee && typeof resolvePostalCodeByInsee === 'function') {
    resolvePostalCodeByInsee(currentProfil.commune_insee);
  }
  return currentProfil;
}

async function zoomToAdherentCommuneIfInActiveProject() {
  if (!map || !isAdherent() || welcomePortalOpenOnBoot || isNationalMasterView) return false;
  if (parseUrlAppParams().gps) return false;

  const insee = String(currentProfil?.commune_insee || '').trim();
  const nom = String(currentProfil?.commune || '').trim();
  if (!insee && !nom) return false;

  try {
    let targetInsee = insee;
    if (!targetInsee && nom) {
      const resolved = await resolveCommuneInsee(nom, '');
      if (resolved?.code) targetInsee = resolved.code;
    }
    if (!targetInsee) return false;

    const communeData = await fetchCommuneContourByInsee(targetInsee);
    const coords = communeData?.centre?.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) return false;

    const [cLng, cLat] = coords;
    let isNearProject = false;

    if (Array.isArray(activeProject?.bounds) && activeProject.bounds.length === 2) {
      const paddedProjBounds = L.latLngBounds(activeProject.bounds).pad(0.65);
      isNearProject = paddedProjBounds.contains([cLat, cLng]);
    } else if (activeProject && typeof turf !== 'undefined') {
      const distKm = turf.distance(
        turf.point([cLng, cLat]),
        turf.point([Number(activeProject.center_lng) || 1.22, Number(activeProject.center_lat) || 43.29]),
        { units: 'kilometers' }
      );
      isNearProject = distKm <= 45;
    }

    if (!isNearProject) return false;

    if (communeData.contour) {
      const rawBounds = L.geoJSON(communeData.contour).getBounds();
      if (rawBounds.isValid()) {
        if (bboxReloadTimer) clearTimeout(bboxReloadTimer);
        map.fitBounds(rawBounds.pad(0.20), { animate: true });
        return true;
      }
    }

    if (bboxReloadTimer) clearTimeout(bboxReloadTimer);
    map.setView([cLat, cLng], 13);
    return true;
  } catch (err) {
    console.warn('Cadrage automatique sur la commune adhérent ignoré :', err);
    return false;
  }
}

// =========================================================================
// 3. MODALE SÉCURISÉE DE RÉINITIALISATION MOT DE PASSE (VERROU STRICT A9)
// =========================================================================
function setPasswordRecoveryFeedback(message, type = 'error') {
  const box = document.getElementById('pwd-recovery-feedback');
  if (!box) return;
  if (!message) {
    box.classList.add('hidden');
    box.textContent = '';
    return;
  }
  const styles = {
    error: 'bg-red-50 border border-red-200 text-red-700',
    success: 'bg-emerald-50 border border-emerald-200 text-emerald-800',
    info: 'bg-sky-50 border border-sky-200 text-sky-800'
  };
  box.className = `rounded-lg p-2.5 text-xs font-medium ${styles[type] || styles.error}`;
  box.textContent = message;
  box.classList.remove('hidden');
}

function ensurePasswordRecoveryModalInjected() {
  if (document.getElementById('modal-password-recovery')) return;
  const root = document.getElementById('dynamic-modals-root') || document.body;

  const wrap = document.createElement('div');
  wrap.id = 'modal-password-recovery';
  wrap.setAttribute('role', 'dialog');
  wrap.setAttribute('aria-modal', 'true');
  wrap.setAttribute('aria-labelledby', 'pwd-recovery-title');
  wrap.className = 'hidden fixed inset-0 z-[2550] bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto select-text';
  wrap.innerHTML = `
    <div class="w-full max-w-md bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden my-auto">
      <div class="bg-slate-900 text-white px-5 py-4 flex items-center justify-between">
        <div class="flex items-center gap-2.5">
          <span class="w-9 h-9 rounded-xl bg-amber-500 text-slate-950 flex items-center justify-center shadow-sm">
            <i class="fa-solid fa-key text-sm"></i>
          </span>
          <div>
            <h3 id="pwd-recovery-title" class="text-sm font-extrabold">Définir votre nouveau mot de passe</h3>
            <p id="pwd-recovery-email-sub" class="text-[11px] text-slate-300">Session de récupération verrouillée</p>
          </div>
        </div>
        <button id="btn-pwd-recovery-close" type="button" title="Annuler et fermer la session de récupération"
          class="w-8 h-8 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 flex items-center justify-center transition">
          <i class="fa-solid fa-xmark"></i>
        </button>
      </div>

      <form id="form-password-recovery" class="p-5 space-y-3.5 text-xs">
        <p class="rounded-xl bg-amber-50 border border-amber-200 p-2.5 text-[11px] text-amber-950 leading-snug">
          Pour votre sécurité, l'accès au portail est verrouillé tant que votre nouveau mot de passe (<strong>8 caractères minimum</strong>, 12+ recommandés pour un compte Équipe) n'est pas enregistré. Une fois validé, cette session temporaire sera fermée pour vous reconnecter proprement.
        </p>

        <div>
          <label for="pwd-recovery-new" class="block font-bold text-slate-700 mb-1">Nouveau mot de passe <span class="text-emerald-600">*</span></label>
          <div class="relative">
            <input id="pwd-recovery-new" type="password" minlength="8" required autocomplete="new-password"
              placeholder="8 caractères minimum (12+ conseillés)"
              class="w-full pl-3 pr-9 py-2 rounded-lg border border-slate-300 focus:border-slate-800 outline-none" />
            <button id="btn-toggle-recovery-pwd" type="button" title="Afficher / masquer"
              class="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700">
              <i class="fa-solid fa-eye"></i>
            </button>
          </div>
        </div>

        <div>
          <label for="pwd-recovery-confirm" class="block font-bold text-slate-700 mb-1">Confirmer le mot de passe <span class="text-emerald-600">*</span></label>
          <input id="pwd-recovery-confirm" type="password" minlength="8" required autocomplete="new-password"
            placeholder="Saisissez à nouveau le mot de passe"
            class="w-full px-3 py-2 rounded-lg border border-slate-300 focus:border-slate-800 outline-none" />
        </div>

        <div id="pwd-recovery-feedback" class="hidden rounded-lg p-2.5 text-xs font-medium"></div>

        <div class="pt-2 border-t border-slate-200 flex items-center justify-end gap-2">
          <button id="btn-pwd-recovery-cancel" type="button"
            class="px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-semibold transition">
            Annuler et déconnecter
          </button>
          <button id="btn-pwd-recovery-submit" type="submit"
            class="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold shadow-sm flex items-center gap-1.5 transition">
            <i class="fa-solid fa-check"></i>
            <span>Enregistrer le mot de passe</span>
          </button>
        </div>
      </form>
    </div>
  `;
  root.appendChild(wrap);

  const cancelAndSignOutRecovery = async () => {
    recoveryLockActive = false;
    isSubmittingRecoveryPassword = false;
    try { sessionStorage.removeItem(RECOVERY_PENDING_STORAGE_KEY); } catch (_) { /* ignore */ }

    const p1 = document.getElementById('pwd-recovery-new');
    const p2 = document.getElementById('pwd-recovery-confirm');
    if (p1) { p1.value = ''; p1.type = 'password'; }
    if (p2) { p2.value = ''; p2.type = 'password'; }
    setPasswordRecoveryFeedback('');
    closeModal('modal-password-recovery');

    if (supabaseClient) {
      try { await supabaseClient.auth.signOut(); } catch (_) { /* ignore */ }
    }
    showToast('Réinitialisation annulée : la session temporaire a été fermée.', 'info', 4200);
  };

  document.getElementById('btn-pwd-recovery-close')?.addEventListener('click', cancelAndSignOutRecovery);
  document.getElementById('btn-pwd-recovery-cancel')?.addEventListener('click', cancelAndSignOutRecovery);

  const btnEye = document.getElementById('btn-toggle-recovery-pwd');
  btnEye?.addEventListener('click', () => {
    const p1 = document.getElementById('pwd-recovery-new');
    const p2 = document.getElementById('pwd-recovery-confirm');
    if (!p1) return;
    const show = p1.type === 'password';
    p1.type = show ? 'text' : 'password';
    if (p2) p2.type = show ? 'text' : 'password';
    btnEye.innerHTML = show ? '<i class="fa-solid fa-eye-slash"></i>' : '<i class="fa-solid fa-eye"></i>';
  });

  document.getElementById('form-password-recovery')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!supabaseClient) return;

    const p1 = document.getElementById('pwd-recovery-new')?.value || '';
    const p2 = document.getElementById('pwd-recovery-confirm')?.value || '';
    if (p1.length < 8) {
      setPasswordRecoveryFeedback('Le nouveau mot de passe doit contenir au moins 8 caractères.', 'error');
      return;
    }
    if (p1 !== p2) {
      setPasswordRecoveryFeedback('Les deux mots de passe ne correspondent pas.', 'error');
      return;
    }

    const submitBtn = document.getElementById('btn-pwd-recovery-submit');
    if (submitBtn) submitBtn.disabled = true;
    setPasswordRecoveryFeedback('');
    isSubmittingRecoveryPassword = true;

    const userEmailToPrefill = String(currentUser?.email || '').trim();
    const openTeamLoginAfter = isAnyAdmin();

    try {
      const { error } = await supabaseClient.auth.updateUser({ password: p1 });
      if (error) throw error;

      try { sessionStorage.removeItem(RECOVERY_PENDING_STORAGE_KEY); } catch (_) { /* ignore */ }
      recoveryLockActive = false;

      const f1 = document.getElementById('pwd-recovery-new');
      const f2 = document.getElementById('pwd-recovery-confirm');
      if (f1) { f1.value = ''; f1.type = 'password'; }
      if (f2) { f2.value = ''; f2.type = 'password'; }
      closeModal('modal-password-recovery');

      // Révocation immédiate de la session temporaire de récupération
      try { await supabaseClient.auth.signOut(); } catch (_) { /* ignore */ }

      openAuthModal(openTeamLoginAfter ? 'equipe' : 'adherent', 'login');
      const emailInput = document.getElementById('auth-email');
      if (emailInput && userEmailToPrefill) emailInput.value = userEmailToPrefill;
      setAuthFeedback('Nouveau mot de passe enregistré ! Connectez-vous maintenant avec celui-ci.', 'success');
      showToast('Mot de passe mis à jour. Reconnectez-vous avec votre nouveau mot de passe.', 'success', 5000);
    } catch (err) {
      setPasswordRecoveryFeedback(`Impossible de mettre à jour le mot de passe : ${err.message}`, 'error');
    } finally {
      isSubmittingRecoveryPassword = false;
      if (submitBtn) submitBtn.disabled = false;
    }
  });
}

function openPasswordRecoveryModal(emailHint = '') {
  ensurePasswordRecoveryModalInjected();
  const modalEl = document.getElementById('modal-password-recovery');
  const subEl = document.getElementById('pwd-recovery-email-sub');
  if (subEl) {
    const mail = emailHint || currentUser?.email || '';
    subEl.textContent = mail ? `Compte : ${mail}` : 'Session de récupération verrouillée';
  }

  if (modalEl && !modalEl.classList.contains('hidden')) {
    return;
  }

  const p1 = document.getElementById('pwd-recovery-new');
  const p2 = document.getElementById('pwd-recovery-confirm');
  if (p1) { p1.value = ''; p1.type = 'password'; }
  if (p2) { p2.value = ''; p2.type = 'password'; }
  const eyeBtn = document.getElementById('btn-toggle-recovery-pwd');
  if (eyeBtn) eyeBtn.innerHTML = '<i class="fa-solid fa-eye"></i>';
  setPasswordRecoveryFeedback('');
  closeModal('modal-auth');
  openModal('modal-password-recovery');
  setTimeout(() => p1?.focus(), 80);
}

async function handleSessionChange(event, session) {
  if (isSubmittingRecoveryPassword) return;

  const nextUser = session?.user || null;
  const prevUserId = currentUser ? currentUser.id : null;
  const nextUserId = nextUser ? nextUser.id : null;

  // Verrou prioritaire : toute session issue d'un lien de réinitialisation est bloquée sur la modale dédiée
  if (nextUser && (recoveryLockActive || isRecoverySession(session, event))) {
    recoveryLockActive = true;
    currentUser = nextUser;
    cleanRecoveryParamsFromUrl();
    await loadOrCreateMyProfil();
    openPasswordRecoveryModal(nextUser.email || '');
    return;
  }

  recoveryLockActive = false;
  currentUser = nextUser;

  if (!currentUser) {
    currentProfil = null;
    adminAllParcelsLoaded = false;
    lastAutoZoomedUserId = null;
    adminMembersList = [];
    adherentOwnParcels = [];
    allMessagesCache = [];
    notamSearchesCache = [];
    nationalOverviewPoints = [];
    nationalOverviewLoaded = false;
    notamSearchLayerGroup?.clearLayers();
    window.casdarNotamResultsGroup?.clearLayers();
    nationalPointsLayerGroup?.clearLayers();
    if (typeof updateUnreadMessagesBadge === 'function') updateUnreadMessagesBadge();

    if (currentTool && typeof setAdminTool === 'function') setAdminTool(null);
    if (adherentSelectionEnabled && typeof window.setAdherentDeclarationMode === 'function') {
      adherentSelectionEnabled = false;
      window.setAdherentDeclarationMode(false);
    }
    if (typeof collapseAllCollapsibleMenus === 'function') collapseAllCollapsibleMenus();
    setCadastreLayerActive(false);

    await loadProjectsCatalogAndSynthesis();
    if (isNationalMasterView || (activeProject && activeProject.etat === 'brouillon')) {
      isNationalMasterView = false;
      const firstOpen = getVisibleProjectsForCurrentUser()[0] || DEFAULT_PROJECTS_FALLBACK[0];
      activeProject = firstOpen;
      applyThemeAndProjectChrome(firstOpen);
      await window.openWelcomePortalModal(true);
      applyRoleUI();
      return;
    }

    applyRoleUI();
    if (!welcomePortalOpenOnBoot && prevUserId !== null) {
      await applyProjectToMap(activeProject, { fitProject: false });
      if (typeof fetchParcelsFromCloud === 'function') await fetchParcelsFromCloud(true);
    }
    return;
  }

  if (prevUserId !== nextUserId) {
    adminAllParcelsLoaded = false;
    if (typeof collapseAllCollapsibleMenus === 'function') collapseAllCollapsibleMenus();
  }

  await loadOrCreateMyProfil();
  await loadProjectsCatalogAndSynthesis();

  if (isAnyAdmin()) {
    await loadAdminMembersList();
  }

  applyRoleUI();

  if (typeof loadAllMessages === 'function') {
    loadAllMessages();
  }

  if (welcomePortalOpenOnBoot) {
    renderWelcomePortal();
    return;
  }

  if (prevUserId !== nextUserId || event === 'SIGNED_IN') {
    await applyProjectToMap(activeProject, { fitProject: false });

    if (isAdmin()) {
      await purgeExpiredNotamRedZones(getActiveProjectSlug(), false);
      if (typeof fetchParcelsFromCloud === 'function') {
        await fetchParcelsFromCloud(true);
      }
      if (typeof window.loadProjectNotamSearches === 'function') {
        await window.loadProjectNotamSearches(getActiveProjectSlug());
      }
    } else if (isAdherent()) {
      setCadastreLayerActive(true);
      if (lastAutoZoomedUserId !== currentUser.id) {
        lastAutoZoomedUserId = currentUser.id;
        await zoomToAdherentCommuneIfInActiveProject();
      }
      if (typeof fetchParcelsFromCloud === 'function') {
        await fetchParcelsFromCloud(true);
      }
    }
  }
}

async function bootCasdarSessionAndRouting() {
  initSupabaseClient();

  let initialSession = null;
  if (supabaseClient) {
    try {
      const { data } = await supabaseClient.auth.getSession();
      initialSession = data?.session || null;
      if (initialSession?.user) {
        currentUser = initialSession.user;
        await loadOrCreateMyProfil();

        // Si la session restaurée ou échangée au démarrage provient d'un lien de réinitialisation
        if (isRecoverySession(initialSession, 'INITIAL_SESSION')) {
          recoveryLockActive = true;
          initialSessionBootstrapped = true;
          cleanRecoveryParamsFromUrl();
          await loadProjectsCatalogAndSynthesis();
          const previewProj = getVisibleProjectsForCurrentUser()[0] || projectsCatalog[0] || DEFAULT_PROJECTS_FALLBACK[0];
          activeProject = previewProj;
          applyThemeAndProjectChrome(previewProj);
          renderWelcomePortal();
          openModal('modal-welcome-portal');
          openPasswordRecoveryModal(initialSession.user.email || '');
          return;
        }

        if (isAnyAdmin()) await loadAdminMembersList();
      }
    } catch (err) {
      console.warn('Lecture session initiale ignorée :', err);
    }
  }

  initialSessionBootstrapped = true;

  try {
    const authUrlErr = sessionStorage.getItem('casdar_auth_url_error');
    if (authUrlErr) {
      sessionStorage.removeItem('casdar_auth_url_error');
      sessionStorage.removeItem(RECOVERY_PENDING_STORAGE_KEY);
      cleanRecoveryParamsFromUrl();
      showToast(
        'Lien expiré ou ouvert dans un autre navigateur : redemandez un lien « Mot de passe oublié » et ouvrez-le dans ce même navigateur sous 5 minutes.',
        'warning',
        6500
      );
    }
  } catch (_) { /* ignore */ }

  await loadProjectsCatalogAndSynthesis();

  const urlParams = parseUrlAppParams();
  const requestedSlug = urlParams.projet || (urlParams.gps ? 'autoroute-pluie' : null);

  if (requestedSlug) {
    const found = projectsBySlug.get(requestedSlug);
    if (found && (found.etat !== 'brouillon' || canAdminProject(found.slug))) {
      welcomePortalOpenOnBoot = false;
      await window.selectAndActivateProject(found.slug, {
        closeWelcome: true,
        fitProject: !urlParams.gps,
        gpsTarget: urlParams.gps || null,
        preserveGpsParams: Boolean(urlParams.gps)
      });
      if (currentUser && typeof loadAllMessages === 'function') loadAllMessages();
      return;
    }
    if (found && found.etat === 'brouillon') {
      showToast('Ce projet est en Brouillon : connectez-vous via Équipe pour l’ouvrir.', 'warning', 5000);
    } else if (urlParams.projet) {
      showToast(`Projet « ${urlParams.projet} » introuvable. Choisissez un secteur ci-dessous.`, 'warning', 4500);
    }
  }

  welcomePortalOpenOnBoot = true;
  const defaultPreview = getVisibleProjectsForCurrentUser()[0] || projectsCatalog[0] || DEFAULT_PROJECTS_FALLBACK[0];
  activeProject = defaultPreview;
  if (typeof collapseAllCollapsibleMenus === 'function') collapseAllCollapsibleMenus();
  applyThemeAndProjectChrome(defaultPreview);
  applyRoleUI();
  renderWelcomePortal();
  openModal('modal-welcome-portal');
  if (currentUser && typeof loadAllMessages === 'function') loadAllMessages();
}

// =========================================================================
// 4. APPLICATION VISUELLE DES RÔLES & DROITS SUR L'INTERFACE (applyRoleUI)
// =========================================================================
function setAdminToolsCollapsed(collapsed) {
  const body = document.getElementById('admin-toolbar-body');
  const icon = document.getElementById('icon-toggle-admin-tools');
  if (!body) return;
  body.classList.toggle('hidden', Boolean(collapsed));
  if (icon) icon.style.transform = collapsed ? 'rotate(180deg)' : 'rotate(0deg)';
}

function applyRoleUI() {
  const globalRole = getRole();
  const visitor = isVisitor();
  const anyAdmin = isAnyAdmin();
  const master = isMaster();
  const projectAdmin = isAdmin();
  const projectAdherent = isAdherent();
  const foret = isForetTheme();
  const canDeclare = canDeclareOnActiveProject();
  const droneEnabled = activeProject?.ui_options?.drone_enabled !== false;
  const showDroneAdmin = Boolean(projectAdmin && droneEnabled && !isNationalMasterView);

  document.body.setAttribute('data-role', visitor ? 'visitor' : (projectAdmin ? 'admin' : 'adherent'));
  document.body.setAttribute('data-user-role', globalRole);
  document.body.setAttribute('data-can-admin', String(projectAdmin));
  document.body.setAttribute('data-project-etat', activeProject?.etat || 'ouvert');

  const authBtnsBox = document.getElementById('auth-buttons-box');
  const sessionBox = document.getElementById('user-session-box');
  const rolePill = document.getElementById('user-role-pill');
  const displayNameEl = document.getElementById('user-display-name');

  if (visitor) {
    authBtnsBox?.classList.remove('hidden');
    if (sessionBox) {
      sessionBox.classList.add('hidden');
      sessionBox.classList.remove('flex');
    }
  } else {
    authBtnsBox?.classList.add('hidden');
    if (sessionBox) {
      sessionBox.classList.remove('hidden');
      sessionBox.classList.add('flex');
    }

    const firstName = extractUserFirstNameOnly();
    const fullTooltip = [currentProfil?.prenom, currentProfil?.nom].filter(Boolean).join(' ').trim()
      || currentUser?.email
      || firstName;

    if (displayNameEl) {
      displayNameEl.textContent = firstName;
      displayNameEl.title = fullTooltip;
    }

    if (rolePill) {
      if (master) {
        rolePill.textContent = 'Master';
        rolePill.className = 'px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wide bg-purple-500/25 text-purple-200 border border-purple-400/40';
      } else if (anyAdmin) {
        rolePill.textContent = 'Admin';
        rolePill.className = 'px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wide bg-amber-500/20 text-amber-300 border border-amber-500/40';
      } else {
        rolePill.textContent = 'Adhérent';
        rolePill.className = 'px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wide bg-emerald-500/20 text-emerald-300 border border-emerald-500/30';
      }
    }
  }

  const toggleFlexBtn = (id, show) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.toggle('hidden', !show);
    el.classList.toggle('flex', show);
  };

  toggleFlexBtn('btn-open-synthesis', anyAdmin);
  toggleFlexBtn('btn-open-project-admin', anyAdmin);

  document.getElementById('banner-state-visitor')?.classList.toggle('hidden', !visitor);
  document.getElementById('banner-state-adherent')?.classList.toggle('hidden', !projectAdherent);
  document.getElementById('banner-state-admin')?.classList.toggle('hidden', !projectAdmin);

  const bAdhEmail = document.getElementById('banner-adherent-email');
  const bAdhIcon = document.getElementById('banner-adherent-icon');
  const bAdhDesc = document.getElementById('banner-adherent-desc');
  if (bAdhEmail && currentUser) bAdhEmail.textContent = currentUser.email || 'adhérent';
  if (bAdhIcon) bAdhIcon.className = `fa-solid ${foret ? 'fa-tree' : 'fa-tractor'} text-xs`;
  if (bAdhDesc) {
    if (!canDeclare) {
      bAdhDesc.innerHTML = 'Ce secteur est actuellement <strong>clôturé</strong> : consultation de vos parcelles en lecture seule.';
    } else if (globalRole === 'admin' && !projectAdmin) {
      bAdhDesc.innerHTML = 'Ce secteur ne fait pas partie de vos projets administrés (mode consultation / adhérent · bouton <strong>Synthèse</strong> disponible en haut).';
    } else if (foret) {
      bAdhDesc.innerHTML = 'Touchez une parcelle ou cliquez sur <strong>Déclaration Parcelles</strong> pour calculer en 1 clic vos hectares boisés sinistrés à ré-ensemencer.';
    } else {
      bAdhDesc.innerHTML = 'Touchez une parcelle pour lire sa fiche (et la déclarer en 1 clic), ou cliquez sur <strong>Déclaration Parcelles</strong> ci-dessous.';
    }
  }

  const bAdmTitle = document.getElementById('banner-admin-title');
  const bAdmEmail = document.getElementById('banner-admin-email');
  const bAdmDesc = document.getElementById('banner-admin-desc');
  if (bAdmTitle) bAdmTitle.textContent = master ? 'Connecté Master (Super-Admin)' : 'Connecté Admin';
  if (bAdmEmail && currentUser) bAdmEmail.textContent = currentUser.email || 'admin';
  if (bAdmDesc) {
    bAdmDesc.textContent = isNationalMasterView
      ? `Vue nationale active : points colorés hiérarchisés (bascule polygones au zoom ≥ ${NATIONAL_VIEW_POLYGON_MIN_ZOOM}). Ouvrez un projet pour éditer ou importer.`
      : 'Secteur complet chargé : prospection, imports par commune, édition du périmètre, découpe d’îlots et synthèse.';
  }

  document.getElementById('adherent-toolbar')?.classList.toggle('hidden', !(projectAdherent && canDeclare && !isNationalMasterView));
  document.getElementById('admin-toolbar')?.classList.toggle('hidden', !(projectAdmin && !isNationalMasterView));
  document.getElementById('admin-fire-assistant-row')?.classList.toggle('hidden', !(foret && projectAdmin && !isNationalMasterView));
  document.getElementById('btn-tool-notam-gps')?.classList.toggle('hidden', !showDroneAdmin);
  document.getElementById('admin-notam-searches-box')?.classList.toggle('hidden', !showDroneAdmin);

  if (!projectAdmin && currentTool !== null && currentTool !== 'edit_geom' && currentTool !== 'cutout_split') {
    if (typeof setAdminTool === 'function') setAdminTool(null);
  }
  if ((!projectAdherent || !canDeclare) && adherentSelectionEnabled && typeof window.setAdherentDeclarationMode === 'function') {
    adherentSelectionEnabled = false;
    window.setAdherentDeclarationMode(false);
  }

  document.getElementById('ilots-list-container')?.classList.toggle('hidden', visitor);
  document.getElementById('import-export-bar')?.classList.toggle('hidden', !(projectAdmin && !isNationalMasterView));
  document.getElementById('btn-toggle-batch-mode')?.classList.toggle('hidden', !projectAdmin);
  document.getElementById('admin-subfilters-row')?.classList.toggle('hidden', !projectAdmin);
  document.getElementById('btn-empty-trash')?.classList.toggle('hidden', !projectAdmin);
  document.getElementById('btn-toggle-trash')?.classList.toggle('hidden', visitor);
  document.getElementById('btn-toggle-commune-tree')?.classList.toggle('hidden', visitor);
  document.getElementById('btn-toggle-status-opacity')?.classList.toggle('hidden', visitor);

  if (visitor) {
    document.getElementById('status-opacity-panel')?.classList.add('hidden');
  }

  document.getElementById('ilot-status-filter')?.classList.toggle('hidden', projectAdherent);
  document.getElementById('filtered-surface-box')?.classList.toggle('hidden', projectAdherent);
  if (projectAdherent && uiState.statusFilter !== 'all') {
    uiState.statusFilter = 'all';
  }

  const statusSel = document.getElementById('ilot-status-filter');
  if (statusSel) {
    statusSel.querySelector('option[value="mine"]')?.classList.toggle('hidden', visitor);
    statusSel.querySelector('option[value="interdiction"]')?.classList.toggle('hidden', !projectAdmin);
  }

  if (!projectAdmin && batchSelectMode) {
    batchSelectMode = false;
    batchSelectedIds.clear();
    document.getElementById('admin-batch-bar')?.classList.add('hidden');
  }

  ['btn-map-my-parcels', 'btn-zoom-my-parcels-desktop', 'btn-zoom-my-parcels-mobile'].forEach((id) => {
    toggleFlexBtn(id, projectAdherent && !isNationalMasterView);
  });

  updateGlobalSurfacesUI();
  if (typeof syncInteractivePanesPointerEvents === 'function') syncInteractivePanesPointerEvents();
  if (typeof applyRoleLayersAndProfilePreferences === 'function') applyRoleLayersAndProfilePreferences();
  if (typeof syncFloatingDeclareWidgetUI === 'function') syncFloatingDeclareWidgetUI();
  if (!document.getElementById('modal-welcome-portal')?.classList.contains('hidden')) {
    renderWelcomePortal();
  }
}

// =========================================================================
// 5. MODALE AUTHENTIFICATION & CLOUDFLARE TURNSTILE (SANS BOUCLE EN FOND)
// =========================================================================
function destroyTurnstileWidget() {
  currentTurnstileToken = '';
  if (turnstileWidgetId !== null && window.turnstile && typeof window.turnstile.remove === 'function') {
    try { window.turnstile.remove(turnstileWidgetId); } catch (_) { /* ignore */ }
  }
  turnstileWidgetId = null;
  const container = document.getElementById('turnstile-container');
  if (container) container.innerHTML = '';
}

function renderTurnstileWidget(retryCount = 0) {
  const modalEl = document.getElementById('modal-auth');
  const container = document.getElementById('turnstile-container');
  const msgEl = document.getElementById('turnstile-status-msg');
  if (!container || !modalEl || modalEl.classList.contains('hidden')) return;

  currentTurnstileToken = '';
  const siteKey = getEffectiveTurnstileSiteKey();

  if (!siteKey) {
    container.innerHTML = '';
    turnstileWidgetId = null;
    if (msgEl) msgEl.textContent = 'Protection Cloudflare Turnstile prête.';
    return;
  }

  if (!window.turnstile || typeof window.turnstile.render !== 'function') {
    if (retryCount < 25) {
      if (msgEl) msgEl.textContent = 'Chargement de la vérification Cloudflare Turnstile…';
      setTimeout(() => renderTurnstileWidget(retryCount + 1), 160);
    } else if (msgEl) {
      msgEl.textContent = 'Impossible de charger Cloudflare Turnstile (vérifiez votre bloqueur de contenus).';
    }
    return;
  }

  try {
    destroyTurnstileWidget();

    turnstileWidgetId = window.turnstile.render(container, {
      sitekey: siteKey,
      theme: 'light',
      'refresh-expired': 'manual',
      'refresh-timeout': 'manual',
      callback: (token) => {
        currentTurnstileToken = token || '';
        if (msgEl) msgEl.textContent = 'Vérification anti-robot validée.';
      },
      'expired-callback': () => {
        currentTurnstileToken = '';
        if (msgEl) msgEl.textContent = 'Jeton expiré : cliquez sur le cadre ci-dessus pour revalider.';
      },
      'error-callback': () => {
        currentTurnstileToken = '';
        if (msgEl) msgEl.textContent = 'Erreur Turnstile : vérifiez le domaine autorisé dans Cloudflare.';
      }
    });

    if (msgEl) msgEl.textContent = 'Validez la vérification anti-robot ci-dessus.';
  } catch (err) {
    console.warn('Erreur rendu Turnstile :', err);
  }
}

function resetTurnstileWidget() {
  const modalEl = document.getElementById('modal-auth');
  if (!modalEl || modalEl.classList.contains('hidden')) {
    destroyTurnstileWidget();
    return;
  }
  currentTurnstileToken = '';
  const siteKey = getEffectiveTurnstileSiteKey();
  if (!siteKey || !window.turnstile) return;
  if (turnstileWidgetId !== null) {
    try {
      window.turnstile.reset(turnstileWidgetId);
      return;
    } catch (_) { /* fallback */ }
  }
  renderTurnstileWidget();
}

function setAuthFeedback(message, type = 'error') {
  const box = document.getElementById('auth-feedback');
  if (!box) return;
  if (!message) {
    box.classList.add('hidden');
    box.textContent = '';
    return;
  }
  const styles = {
    error: 'bg-red-50 border border-red-200 text-red-700',
    success: 'bg-emerald-50 border border-emerald-200 text-emerald-800',
    info: 'bg-sky-50 border border-sky-200 text-sky-800'
  };
  box.className = `rounded-lg p-2.5 text-xs font-medium ${styles[type] || styles.info}`;
  box.textContent = message;
  box.classList.remove('hidden');
}

function openAuthModal(context = 'adherent', initialTab = 'login') {
  if (!isSupabaseKeyConfigured() || !supabaseClient) {
    showToast('Service d’authentification momentanément indisponible.', 'error');
    return;
  }

  authModalContext = context === 'equipe' ? 'equipe' : 'adherent';

  const badge = document.getElementById('auth-modal-badge');
  const icon = document.getElementById('auth-modal-icon');
  const title = document.getElementById('auth-modal-title');
  const subtitle = document.getElementById('auth-modal-subtitle');
  const submitBtn = document.getElementById('btn-auth-submit');
  const tabSignup = document.getElementById('tab-auth-signup');
  const tabsGrid = document.getElementById('auth-tabs-grid');

  if (authModalContext === 'equipe') {
    if (badge) badge.className = 'w-9 h-9 rounded-xl bg-amber-500 text-slate-950 flex items-center justify-center shadow-sm';
    if (icon) icon.className = 'fa-solid fa-user-shield text-sm';
    if (title) title.textContent = 'Connexion Équipe (Admin / Master)';
    if (subtitle) subtitle.textContent = 'Accès réservé aux animateurs et administrateurs CASDAR Project';
    if (submitBtn) {
      submitBtn.className = 'w-full py-2.5 px-4 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs shadow-sm flex items-center justify-center gap-2 transition';
    }
    tabSignup?.classList.add('hidden');
    if (tabsGrid) {
      tabsGrid.classList.remove('grid-cols-3');
      tabsGrid.classList.add('grid-cols-2');
    }
    if (initialTab === 'signup') initialTab = 'login';
  } else {
    const foret = isForetTheme();
    if (badge) badge.className = 'w-9 h-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center shadow-sm';
    if (icon) icon.className = `fa-solid ${foret ? 'fa-tree' : 'fa-tractor'} text-sm`;
    if (title) title.textContent = 'Espace Adhérent';
    if (subtitle) subtitle.textContent = 'Déposez et suivez vos demandes parcellaires sur les projets ouverts';
    if (submitBtn) {
      submitBtn.className = 'w-full py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-sm flex items-center justify-center gap-2 transition';
    }
    tabSignup?.classList.remove('hidden');
    if (tabsGrid) {
      tabsGrid.classList.remove('grid-cols-2');
      tabsGrid.classList.add('grid-cols-3');
    }
  }

  setAuthFeedback('');
  switchAuthTab(initialTab);
  openModal('modal-auth');
  renderTurnstileWidget();
}

window.openAuthModal = openAuthModal;

function switchAuthTab(tabName) {
  if (authModalContext === 'equipe' && tabName === 'signup') {
    tabName = 'login';
  }
  authModalTab = ['login', 'signup', 'reset'].includes(tabName) ? tabName : 'login';

  [
    { key: 'login', id: 'tab-auth-login' },
    { key: 'signup', id: 'tab-auth-signup' },
    { key: 'reset', id: 'tab-auth-reset' }
  ].forEach(({ key, id }) => {
    const el = document.getElementById(id);
    if (!el) return;
    const hiddenClass = (key === 'signup' && authModalContext === 'equipe') ? ' hidden' : '';
    el.className = (key === authModalTab
      ? 'py-2 rounded-lg bg-white text-slate-900 shadow-2xs transition'
      : 'py-2 rounded-lg text-slate-600 hover:text-slate-900 transition') + hiddenClass;
  });

  const isSignup = authModalTab === 'signup';
  document.getElementById('auth-signup-fields')?.classList.toggle('hidden', !isSignup);
  document.getElementById('auth-commune-suggestions')?.classList.add('hidden');
  document.getElementById('auth-password-group')?.classList.toggle('hidden', authModalTab === 'reset');

  const prenomInput = document.getElementById('auth-prenom');
  const nomInput = document.getElementById('auth-nom');
  const telInput = document.getElementById('auth-telephone');
  const communeInput = document.getElementById('auth-commune');
  const passwordInput = document.getElementById('auth-password');

  if (prenomInput) prenomInput.required = isSignup;
  if (nomInput) nomInput.required = isSignup;
  if (telInput) telInput.required = isSignup;
  if (communeInput) communeInput.required = isSignup;
  if (passwordInput) {
    passwordInput.required = authModalTab !== 'reset';
    passwordInput.autocomplete = isSignup ? 'new-password' : 'current-password';
    if (isSignup) {
      passwordInput.minLength = 8;
      passwordInput.placeholder = '8 caractères minimum';
    } else {
      passwordInput.removeAttribute('minlength');
      passwordInput.placeholder = '••••••••';
    }
  }

  const submitLabel = document.getElementById('btn-auth-submit-label');
  if (submitLabel) {
    if (authModalTab === 'login') submitLabel.textContent = 'Se connecter';
    else if (isSignup) submitLabel.textContent = 'Créer mon compte';
    else submitLabel.textContent = 'Envoyer le lien par e-mail';
  }

  setAuthFeedback('');
}

async function handleAuthSubmit(e) {
  e.preventDefault();
  if (!supabaseClient) {
    setAuthFeedback('Service Supabase non initialisé.', 'error');
    return;
  }

  const email = (document.getElementById('auth-email')?.value || '').trim().toLowerCase();
  const password = document.getElementById('auth-password')?.value || '';
  const prenom = (document.getElementById('auth-prenom')?.value || '').trim();
  const nom = (document.getElementById('auth-nom')?.value || '').trim();
  const telephone = (document.getElementById('auth-telephone')?.value || '').trim();
  const exploitation = (document.getElementById('auth-exploitation')?.value || '').trim();
  const communeRaw = (document.getElementById('auth-commune')?.value || '').trim();
  const communeInseeHidden = (document.getElementById('auth-commune-insee')?.value || '').trim();

  if (!email) {
    setAuthFeedback('Veuillez saisir votre adresse e-mail.', 'error');
    return;
  }

  const siteKey = getEffectiveTurnstileSiteKey();
  if (siteKey && !currentTurnstileToken) {
    setAuthFeedback('Veuillez valider la vérification anti-robot Cloudflare Turnstile.', 'error');
    return;
  }
  const captchaToken = siteKey ? currentTurnstileToken : undefined;

  const submitBtn = document.getElementById('btn-auth-submit');
  if (submitBtn) submitBtn.disabled = true;
  setAuthFeedback('');

  try {
    const redirectUrl = getAuthRedirectUrl();

    if (authModalTab === 'login') {
      const { data, error } = await supabaseClient.auth.signInWithPassword({
        email,
        password,
        options: captchaToken ? { captchaToken } : undefined
      });
      if (error) throw error;

      currentUser = data.user;
      await loadOrCreateMyProfil();
      closeModal('modal-auth'); // Détruit immédiatement le widget Turnstile sans émettre de défi supplémentaire

      if (authModalContext === 'equipe' && !isAnyAdmin()) {
        showToast("Ce compte n'a pas de droits Admin/Master (connecté en espace Adhérent).", 'warning', 5500);
      } else if (authModalContext === 'equipe' && getRole() === 'admin' && !isAdmin() && !welcomePortalOpenOnBoot) {
        const allowedNames = (currentProfil?.projets_autorises || [])
          .map((s) => projectsBySlug.get(s)?.nom || s)
          .join(', ');
        showToast(
          allowedNames
            ? `Connecté Admin. Vos droits d'édition portent sur : ${allowedNames}.`
            : "Connecté Admin (aucun secteur d'édition assigné par le Master pour le moment).",
          'info',
          5500
        );
      } else {
        const who = [currentProfil?.prenom, currentProfil?.nom].filter(Boolean).join(' ') || email;
        showToast(`Bienvenue ${who} !`, 'success');
      }
    } else if (authModalTab === 'signup') {
      if (authModalContext === 'equipe') {
        setAuthFeedback("La création de compte n'est pas autorisée dans l'espace Équipe.", 'error');
        return;
      }
      if (!prenom || !nom) {
        setAuthFeedback('Veuillez renseigner votre Prénom et votre Nom.', 'error');
        return;
      }
      if (telephone.replace(/\D/g, '').length < 10) {
        setAuthFeedback('Veuillez renseigner un numéro de téléphone valide (10 chiffres minimum).', 'error');
        return;
      }
      if (!communeRaw) {
        setAuthFeedback('Veuillez renseigner votre commune principale.', 'error');
        return;
      }
      if (password.length < 8) {
        setAuthFeedback('Le mot de passe doit contenir au moins 8 caractères.', 'error');
        return;
      }

      let communeNom = stripTrailingCodeInParens(communeRaw);
      let communeInsee = communeInseeHidden;
      try {
        const resolved = await resolveCommuneInsee(communeRaw, communeInseeHidden);
        if (!resolved?.code) {
          setAuthFeedback('Commune introuvable. Tapez son nom ou code postal et choisissez dans la liste.', 'error');
          return;
        }
        communeNom = stripTrailingCodeInParens(resolved.nom || communeRaw);
        communeInsee = resolved.code;
      } catch (_) { /* conserve la saisie texte si coupure GeoAPI */ }

      const { data, error } = await supabaseClient.auth.signUp({
        email,
        password,
        options: {
          emailRedirectTo: redirectUrl,
          data: {
            prenom,
            nom,
            telephone,
            exploitation,
            commune: communeNom,
            commune_insee: communeInsee
          },
          ...(captchaToken ? { captchaToken } : {})
        }
      });

      const neutralSignupMsg =
        "Si cette adresse n'est pas déjà enregistrée, un e-mail de confirmation vient d'être envoyé (pensez à vérifier vos spams). Si vous possédez déjà un compte, utilisez « Connexion » ou « Mot de passe oublié ».";

      if (error) {
        resetTurnstileWidget();
        const errStr = `${error.code || ''} ${error.message || ''}`;
        if (/already registered|already exists|user_already_exists|duplicate|existe déjà/i.test(errStr)) {
          setAuthFeedback(neutralSignupMsg, 'info');
          return;
        }
        throw error;
      }

      if (data?.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
        resetTurnstileWidget();
        setAuthFeedback(neutralSignupMsg, 'info');
        return;
      }

      if (data.session && data.user) {
        currentUser = data.user;
        await loadOrCreateMyProfil();
        closeModal('modal-auth');
        showToast('Compte créé et connecté avec succès !', 'success');
      } else {
        resetTurnstileWidget();
        setAuthFeedback(neutralSignupMsg, 'success');
      }
    } else if (authModalTab === 'reset') {
      const recoveryRedirectUrl = `${redirectUrl}?auth_flow=recovery`;
      const { error } = await supabaseClient.auth.resetPasswordForEmail(email, {
        redirectTo: recoveryRedirectUrl,
        ...(captchaToken ? { captchaToken } : {})
      });
      if (error) throw error;
      resetTurnstileWidget();
      setAuthFeedback(
        'Si un compte correspond à cette adresse, un lien de réinitialisation vient d’être envoyé (ouvrez-le dans ce même navigateur).',
        'success'
      );
    }
  } catch (err) {
    resetTurnstileWidget();
    const rawMsg = err?.message || "Échec de l'authentification.";
    const friendlyMsg = /invalid login credentials/i.test(rawMsg)
      ? 'E-mail ou mot de passe incorrect.'
      : rawMsg;
    setAuthFeedback(friendlyMsg, 'error');
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

async function handleLogout() {
  adherentSelectedCadastre = [];
  adminSelectedCadastre = [];
  adminSelectedRpg = [];
  selectionLayerGroup?.clearLayers();
  if (typeof updateAdherentToolbarUI === 'function') updateAdherentToolbarUI();

  if (supabaseClient) {
    try {
      await supabaseClient.auth.signOut();
    } catch (err) {
      console.warn('Déconnexion :', err);
    }
  }

  showToast('Vous êtes déconnecté.', 'info');
}

// =========================================================================
// 6. FENÊTRE « MON PROFIL » (CODE POSTAL AFFICHÉ, INSEE CACHÉ) & HOMOGÉNÉITÉ
// =========================================================================
function attachEmailHomogeneityWatcher() {
  if (profileHomogeneityWatcherBound || !supabaseClient) return;
  profileHomogeneityWatcherBound = true;
  supabaseClient.auth.onAuthStateChange((event, session) => {
    if (!session?.user) return;
    if (event === 'SIGNED_IN' || event === 'USER_UPDATED' || event === 'INITIAL_SESSION') {
      setTimeout(() => reconcileConfirmedAccountHomogeneity(session.user), 800);
    }
  });
}

async function reconcileConfirmedAccountHomogeneity(authUser) {
  if (!supabaseClient || !authUser?.id || !authUser?.email) return;
  const authEmail = authUser.email.trim().toLowerCase();
  const nowIso = new Date().toISOString();

  try {
    if (currentProfil && (currentProfil.email || '').trim().toLowerCase() !== authEmail) {
      await supabaseClient
        .from('profils')
        .update({ email: authEmail, updated_at: nowIso })
        .eq('user_id', authUser.id);
      currentProfil.email = authEmail;
    }
    if (!isAnyAdmin()) {
      await supabaseClient
        .from('adhesions_contacts')
        .update({ email: authEmail, updated_at: nowIso })
        .eq('user_id', authUser.id)
        .neq('email', authEmail);
    }
  } catch (_) { /* ignore */ }
}

function ensureMyProfileModalInjected() {
  if (document.getElementById('modal-my-profile')) return;
  const root = document.getElementById('dynamic-modals-root') || document.body;

  const modalWrap = document.createElement('div');
  modalWrap.id = 'modal-my-profile';
  modalWrap.setAttribute('role', 'dialog');
  modalWrap.setAttribute('aria-modal', 'true');
  modalWrap.className = 'hidden fixed inset-0 z-[2420] bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto select-text';
  modalWrap.innerHTML = `
    <div class="w-full max-w-md bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden my-auto">
      <div class="bg-slate-900 text-white px-5 py-4 flex items-center justify-between">
        <div class="flex items-center gap-2.5">
          <span id="my-profile-badge" class="w-9 h-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center shadow-sm">
            <i class="fa-solid fa-user-gear text-sm"></i>
          </span>
          <div>
            <h3 class="text-sm font-extrabold">Mon profil</h3>
            <p id="my-profile-modal-subtitle" class="text-[11px] text-slate-300">Coordonnées &amp; préférences du compte</p>
          </div>
        </div>
        <button type="button" data-close-modal="modal-my-profile"
          class="w-8 h-8 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 flex items-center justify-center transition">
          <i class="fa-solid fa-xmark"></i>
        </button>
      </div>

      <form id="form-my-profile" class="p-5 space-y-3.5 text-xs max-h-[84vh] overflow-y-auto">
        <div class="grid grid-cols-2 gap-2.5">
          <div>
            <label for="profile-prenom" class="block font-bold text-slate-700 mb-1">Prénom <span id="profile-req-prenom" class="text-emerald-600">*</span></label>
            <input id="profile-prenom" type="text" autocomplete="given-name" placeholder="Prénom"
              class="w-full px-3 py-2 rounded-lg border border-slate-300 focus:border-slate-800 outline-none" />
          </div>
          <div>
            <label for="profile-nom" class="block font-bold text-slate-700 mb-1">Nom <span id="profile-req-nom" class="text-emerald-600">*</span></label>
            <input id="profile-nom" type="text" autocomplete="family-name" placeholder="Nom"
              class="w-full px-3 py-2 rounded-lg border border-slate-300 focus:border-slate-800 outline-none" />
          </div>
        </div>

        <div class="grid grid-cols-2 gap-2.5">
          <div>
            <label for="profile-telephone" class="block font-bold text-slate-700 mb-1">Téléphone <span id="profile-req-tel" class="text-emerald-600">*</span></label>
            <input id="profile-telephone" type="tel" autocomplete="tel" placeholder="06 12 34 56 78"
              class="w-full px-3 py-2 rounded-lg border border-slate-300 focus:border-slate-800 outline-none" />
          </div>
          <div class="relative">
            <label for="profile-commune" class="block font-bold text-slate-700 mb-1">Commune</label>
            <input id="profile-commune" type="text" autocomplete="off" placeholder="Nom ou code postal…"
              class="w-full px-3 py-2 rounded-lg border border-slate-300 focus:border-slate-800 outline-none" />
            <input id="profile-commune-insee" type="hidden" value="" />
            <ul id="profile-commune-suggestions"
              class="hidden absolute left-0 right-0 top-full mt-1 z-40 rounded-lg border border-slate-200 bg-white divide-y divide-slate-100 max-h-36 overflow-y-auto shadow-lg text-xs"></ul>
          </div>
        </div>

        <div id="profile-exploitation-group">
          <label for="profile-exploitation" class="block font-bold text-slate-700 mb-1">Exploitation / Structure / Mairie</label>
          <input id="profile-exploitation" type="text" autocomplete="organization" placeholder="EARL, Groupement forestier, Mairie… (facultatif)"
            class="w-full px-3 py-2 rounded-lg border border-slate-300 focus:border-slate-800 outline-none" />
        </div>

        <div id="profile-admin-digest-box" class="hidden rounded-xl bg-amber-50 border border-amber-200 p-3 space-y-2">
          <div id="profile-admin-projects-info" class="text-[11px] text-amber-950 font-semibold"></div>
          <label class="flex items-start gap-2 cursor-pointer text-[11px] text-amber-900 font-medium leading-snug pt-1 border-t border-amber-200/70">
            <input id="profile-receive-digest" type="checkbox" checked class="mt-0.5 rounded text-amber-600 focus:ring-amber-500" />
            <span>Recevoir l'e-mail récapitulatif de <strong>08h00</strong> lorsqu'il y a des demandes d'adhésion en attente sur mes projets</span>
          </label>
        </div>

        <p id="profile-homogeneity-note" class="rounded-xl bg-emerald-50 border border-emerald-200 p-2.5 text-[11px] text-emerald-950 leading-snug">
          <i class="fa-solid fa-arrows-rotate text-emerald-600 mr-1"></i>
          Toute modification de vos coordonnées est automatiquement répercutée sur l'ensemble de vos demandes d'adhésion.
        </p>

        <div class="border-t border-slate-200 pt-3 space-y-1.5">
          <label for="profile-email" class="block font-bold text-slate-700">Adresse e-mail de connexion</label>
          <input id="profile-email" type="email" autocomplete="email"
            class="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white focus:border-slate-800 outline-none" />
          <p class="text-[11px] text-slate-500 leading-snug">
            En cas de changement d'e-mail, un lien de confirmation est envoyé avant synchronisation automatique sur vos dossiers.
          </p>
        </div>

        <div class="border-t border-slate-200 pt-3 space-y-2.5">
          <p class="font-bold text-slate-800 flex items-center gap-1.5">
            <i class="fa-solid fa-key text-amber-500"></i>
            <span>Changer mon mot de passe <span class="font-normal text-slate-400">(laisser vide sinon)</span></span>
          </p>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div class="relative">
              <input id="profile-new-password" type="password" minlength="8" autocomplete="new-password"
                placeholder="Nouveau (8 car. min.)"
                class="w-full pl-3 pr-8 py-2 rounded-lg border border-slate-300 focus:border-slate-800 outline-none" />
              <button id="btn-toggle-profile-pwd" type="button" title="Afficher / masquer"
                class="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700">
                <i class="fa-solid fa-eye"></i>
              </button>
            </div>
            <div>
              <input id="profile-confirm-password" type="password" minlength="8" autocomplete="new-password"
                placeholder="Confirmer le mot de passe"
                class="w-full px-3 py-2 rounded-lg border border-slate-300 focus:border-slate-800 outline-none" />
            </div>
          </div>
        </div>

        <div id="profile-feedback" class="hidden rounded-lg p-2.5 text-xs font-medium"></div>

        <div class="pt-2 border-t border-slate-200 flex items-center justify-end gap-2">
          <button type="button" data-close-modal="modal-my-profile"
            class="px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-semibold transition">
            Fermer
          </button>
          <button id="btn-profile-save" type="submit"
            class="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold shadow-sm flex items-center gap-1.5 transition">
            <i class="fa-solid fa-floppy-disk"></i>
            <span>Enregistrer</span>
          </button>
        </div>
      </form>
    </div>
  `;
  root.appendChild(modalWrap);

  const btnPwd = document.getElementById('btn-toggle-profile-pwd');
  btnPwd?.addEventListener('click', () => {
    const p1 = document.getElementById('profile-new-password');
    const p2 = document.getElementById('profile-confirm-password');
    if (!p1) return;
    const show = p1.type === 'password';
    p1.type = show ? 'text' : 'password';
    if (p2) p2.type = show ? 'text' : 'password';
    btnPwd.innerHTML = show ? '<i class="fa-solid fa-eye-slash"></i>' : '<i class="fa-solid fa-eye"></i>';
  });

  const comInput = document.getElementById('profile-commune');
  const comInsee = document.getElementById('profile-commune-insee');
  const comList = document.getElementById('profile-commune-suggestions');
  let profComTimer = null;

  comInput?.addEventListener('input', () => {
    if (comInsee) comInsee.value = '';
    const val = comInput.value.trim();
    if (profComTimer) clearTimeout(profComTimer);
    if (val.length < 2) {
      comList?.classList.add('hidden');
      return;
    }
    profComTimer = setTimeout(async () => {
      const communes = await searchCommunesGeoApi(val);
      if (!comList) return;
      if (communes.length === 0) {
        comList.classList.add('hidden');
        return;
      }
      comList.innerHTML = '';
      communes.forEach((c) => {
        const cp = extractPrimaryPostalCode(c, c.code);
        const li = document.createElement('li');
        li.className = 'px-2.5 py-1.5 hover:bg-emerald-50 cursor-pointer flex items-center justify-between gap-2';
        li.innerHTML = `
          <span class="font-semibold text-slate-800 truncate">${escapeHtml(c.nom)}</span>
          <span class="text-[10px] font-mono text-slate-500 shrink-0">${escapeHtml(cp || '—')}</span>
        `;
        li.addEventListener('click', () => {
          comInput.value = formatCommuneWithCp(c.nom, cp, c.code);
          if (comInsee) comInsee.value = c.code;
          comList.classList.add('hidden');
        });
        comList.appendChild(li);
      });
      comList.classList.remove('hidden');
    }, 240);
  });

  document.getElementById('form-my-profile')?.addEventListener('submit', handleMyProfileSubmit);
}

function setMyProfileFeedback(message, type = 'error') {
  const box = document.getElementById('profile-feedback');
  if (!box) return;
  if (!message) {
    box.classList.add('hidden');
    box.textContent = '';
    return;
  }
  const styles = {
    error: 'bg-red-50 border border-red-200 text-red-700',
    success: 'bg-emerald-50 border border-emerald-200 text-emerald-800',
    warning: 'bg-amber-50 border border-amber-300 text-amber-900'
  };
  box.className = `rounded-lg p-2.5 text-xs font-medium ${styles[type] || styles.success}`;
  box.textContent = message;
  box.classList.remove('hidden');
}

function openMyProfileModal() {
  if (!currentUser || !supabaseClient) return;
  ensureMyProfileModalInjected();

  const anyAdm = isAnyAdmin();
  const master = isMaster();
  const meta = currentUser.user_metadata || {};

  const badge = document.getElementById('my-profile-badge');
  const sub = document.getElementById('my-profile-modal-subtitle');
  const saveBtn = document.getElementById('btn-profile-save');

  if (anyAdm) {
    if (badge) badge.className = 'w-9 h-9 rounded-xl bg-amber-500 text-slate-950 flex items-center justify-center shadow-sm';
    if (sub) sub.textContent = master ? 'Compte Super-Admin (Master)' : 'Compte Équipe (Admin)';
    if (saveBtn) saveBtn.className = 'px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold shadow-sm flex items-center gap-1.5 transition';
  } else {
    if (badge) badge.className = 'w-9 h-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center shadow-sm';
    if (sub) sub.textContent = 'Espace Adhérent — Coordonnées & sécurité';
    if (saveBtn) saveBtn.className = 'px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold shadow-sm flex items-center gap-1.5 transition';
  }

  document.getElementById('profile-req-tel')?.classList.toggle('hidden', anyAdm);
  document.getElementById('profile-req-prenom')?.classList.toggle('hidden', anyAdm);
  document.getElementById('profile-req-nom')?.classList.toggle('hidden', anyAdm);
  document.getElementById('profile-exploitation-group')?.classList.toggle('hidden', anyAdm);
  document.getElementById('profile-homogeneity-note')?.classList.toggle('hidden', anyAdm);
  document.getElementById('profile-admin-digest-box')?.classList.toggle('hidden', !anyAdm);

  if (anyAdm) {
    const projInfoEl = document.getElementById('profile-admin-projects-info');
    if (projInfoEl) {
      if (master) {
        projInfoEl.innerHTML = '<i class="fa-solid fa-crown text-amber-600 mr-1"></i>Droits <strong>Master</strong> : administration complète de tous les projets.';
      } else {
        const names = (currentProfil?.projets_autorises || []).map((s) => projectsBySlug.get(s)?.nom || s);
        projInfoEl.innerHTML = names.length > 0
          ? `<i class="fa-solid fa-folder-open text-amber-600 mr-1"></i>Projets autorisés : <strong>${escapeHtml(names.join(' · '))}</strong>`
          : '<i class="fa-solid fa-circle-info text-amber-600 mr-1"></i>Aucun projet assigné en édition par le Master.';
      }
    }
    const digestChk = document.getElementById('profile-receive-digest');
    if (digestChk) digestChk.checked = currentProfil?.receive_daily_digest !== false;
  }

  const savedCom = String(currentProfil?.commune || meta.commune || '').trim();
  const savedInsee = String(currentProfil?.commune_insee || meta.commune_insee || '').trim().toUpperCase();
  const comEl = document.getElementById('profile-commune');
  const inseeEl = document.getElementById('profile-commune-insee');

  document.getElementById('profile-prenom').value = String(currentProfil?.prenom || meta.prenom || '').trim();
  document.getElementById('profile-nom').value = String(currentProfil?.nom || meta.nom || '').trim();
  document.getElementById('profile-telephone').value = String(currentProfil?.telephone || meta.telephone || '').trim();
  if (inseeEl) inseeEl.value = savedInsee;
  if (comEl) {
    comEl.value = formatCommuneWithCp(savedCom, '', savedInsee);
    if (savedCom && savedInsee && !getCachedPostalCode(savedInsee)) {
      resolvePostalCodeByInsee(savedInsee).then((cp) => {
        if (cp && inseeEl.value === savedInsee && comEl.value === stripTrailingCodeInParens(savedCom)) {
          comEl.value = formatCommuneWithCp(savedCom, cp, savedInsee);
        }
      });
    }
  }
  document.getElementById('profile-exploitation').value = String(currentProfil?.exploitation || meta.exploitation || '').trim();
  document.getElementById('profile-email').value = String(currentUser.email || currentProfil?.email || '').trim();
  document.getElementById('profile-commune-suggestions')?.classList.add('hidden');

  const p1 = document.getElementById('profile-new-password');
  const p2 = document.getElementById('profile-confirm-password');
  if (p1) { p1.value = ''; p1.type = 'password'; }
  if (p2) { p2.value = ''; p2.type = 'password'; }
  const eyeBtn = document.getElementById('btn-toggle-profile-pwd');
  if (eyeBtn) eyeBtn.innerHTML = '<i class="fa-solid fa-eye"></i>';

  setMyProfileFeedback('');
  openModal('modal-my-profile');
}

async function handleMyProfileSubmit(e) {
  e.preventDefault();
  if (!currentUser || !supabaseClient) return;

  const anyAdm = isAnyAdmin();
  const prenom = (document.getElementById('profile-prenom')?.value || '').trim();
  const nom = (document.getElementById('profile-nom')?.value || '').trim();
  const telephone = (document.getElementById('profile-telephone')?.value || '').trim();
  const communeRaw = (document.getElementById('profile-commune')?.value || '').trim();
  const communeInseeHidden = (document.getElementById('profile-commune-insee')?.value || '').trim();
  const exploitation = (document.getElementById('profile-exploitation')?.value || '').trim();
  const receiveDigest = anyAdm ? Boolean(document.getElementById('profile-receive-digest')?.checked) : true;
  const newPassword = document.getElementById('profile-new-password')?.value || '';
  const confirmPassword = document.getElementById('profile-confirm-password')?.value || '';

  const currentEmail = (currentUser.email || '').trim().toLowerCase();
  const requestedEmail = (document.getElementById('profile-email')?.value || '').trim().toLowerCase();

  if (!anyAdm && (!prenom || !nom)) {
    setMyProfileFeedback('Veuillez renseigner votre Prénom et votre Nom.', 'error');
    return;
  }

  const phoneDigits = telephone.replace(/\D/g, '');
  if ((!anyAdm && phoneDigits.length < 10) || (anyAdm && telephone && phoneDigits.length < 10)) {
    setMyProfileFeedback('Veuillez saisir un numéro de téléphone valide (10 chiffres minimum).', 'error');
    return;
  }

  if (!requestedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(requestedEmail)) {
    setMyProfileFeedback('Veuillez saisir une adresse e-mail valide.', 'error');
    return;
  }

  if (newPassword || confirmPassword) {
    if (newPassword.length < 8) {
      setMyProfileFeedback('Le nouveau mot de passe doit contenir au moins 8 caractères.', 'error');
      return;
    }
    if (newPassword !== confirmPassword) {
      setMyProfileFeedback('La confirmation du mot de passe ne correspond pas.', 'error');
      return;
    }
  }

  let communeNom = stripTrailingCodeInParens(communeRaw);
  let communeInsee = communeInseeHidden;
  if (communeRaw) {
    try {
      const resolved = await resolveCommuneInsee(communeRaw, communeInseeHidden);
      if (resolved?.code) {
        communeNom = stripTrailingCodeInParens(resolved.nom || communeRaw);
        communeInsee = resolved.code;
      }
    } catch (_) { /* conserve la saisie */ }
  }

  const emailChanged = requestedEmail !== currentEmail;
  const passwordChanged = newPassword.length >= 8;
  const saveBtn = document.getElementById('btn-profile-save');
  if (saveBtn) saveBtn.disabled = true;
  setMyProfileFeedback('');

  try {
    const authPayload = {
      data: {
        ...(currentUser.user_metadata || {}),
        prenom,
        nom,
        telephone,
        exploitation,
        commune: communeNom,
        commune_insee: communeInsee
      }
    };
    if (passwordChanged) authPayload.password = newPassword;
    if (emailChanged) authPayload.email = requestedEmail;

    const { data: authData, error: authErr } = await supabaseClient.auth.updateUser(
      authPayload,
      emailChanged ? { emailRedirectTo: getAuthRedirectUrl() } : undefined
    );

    if (authErr) {
      const errStr = `${authErr.code || ''} ${authErr.message || ''}`;
      if (/already registered|already exists|email_exists|duplicate/i.test(errStr)) {
        setMyProfileFeedback('Cette adresse e-mail ne peut pas être utilisée.', 'error');
        return;
      }
      throw authErr;
    }

    if (authData?.user) currentUser = authData.user;
    const effectiveActiveEmail = (currentUser.email || '').trim().toLowerCase();
    const nowIso = new Date().toISOString();

    const profilPatch = {
      prenom: prenom || null,
      nom: nom || null,
      telephone: telephone || null,
      exploitation: exploitation || null,
      commune: communeNom || null,
      commune_insee: communeInsee || null,
      email: effectiveActiveEmail || currentEmail,
      receive_daily_digest: receiveDigest,
      updated_at: nowIso
    };

    const { error: profErr } = await supabaseClient
      .from('profils')
      .update(profilPatch)
      .eq('user_id', currentUser.id);
    if (profErr) throw profErr;

    if (!anyAdm) {
      const fullName = [prenom, nom].filter(Boolean).join(' ').trim();
      await supabaseClient
        .from('adhesions_contacts')
        .update({
          prenom: prenom || null,
          nom: nom || null,
          name: fullName || null,
          phone: telephone || null,
          exploitation: exploitation || null,
          email: effectiveActiveEmail || currentEmail,
          updated_at: nowIso
        })
        .eq('user_id', currentUser.id);
    }

    if (currentProfil) {
      Object.assign(currentProfil, {
        prenom,
        nom,
        telephone,
        exploitation,
        commune: communeNom,
        commune_insee: communeInsee,
        email: effectiveActiveEmail || currentEmail,
        receive_daily_digest: receiveDigest
      });
    }

    applyRoleUI();
    if (!anyAdm && !welcomePortalOpenOnBoot && typeof fetchParcelsFromCloud === 'function') {
      await fetchParcelsFromCloud(true);
    }

    const emailPendingConfirmation = emailChanged && effectiveActiveEmail !== requestedEmail;
    if (emailPendingConfirmation) {
      setMyProfileFeedback(
        `Coordonnées enregistrées. Un lien de confirmation a été envoyé à ${requestedEmail} : votre nouvel e-mail sera actif dès validation.`,
        'warning'
      );
      showToast('Profil mis à jour (confirmez votre nouvel e-mail via le lien reçu).', 'warning', 5500);
    } else {
      const msg = passwordChanged
        ? 'Profil et nouveau mot de passe enregistrés.'
        : 'Profil mis à jour avec succès.';
      setMyProfileFeedback(msg, 'success');
      showToast(msg, 'success');
      setTimeout(() => closeModal('modal-my-profile'), 800);
    }
  } catch (err) {
    console.error('Erreur mise à jour profil :', err);
    setMyProfileFeedback(err?.message || 'Impossible de mettre à jour votre profil.', 'error');
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
}

// =========================================================================
// 7. ÉDITEUR DE PROJETS (ADMIN/MASTER) & ATTRIBUTION DES DROITS (MASTER)
// =========================================================================
function getEditableProjectsForCurrentUser() {
  if (isMaster()) return [...projectsCatalog];
  if (getRole() === 'admin') {
    const allowed = new Set(currentProfil?.projets_autorises || []);
    return projectsCatalog.filter((p) => allowed.has(p.slug));
  }
  return [];
}

function ensureProjectAdminModalInjected() {
  if (document.getElementById('modal-project-admin')) return;
  const root = document.getElementById('dynamic-modals-root') || document.body;

  const wrap = document.createElement('div');
  wrap.id = 'modal-project-admin';
  wrap.setAttribute('role', 'dialog');
  wrap.setAttribute('aria-modal', 'true');
  wrap.className = 'hidden fixed inset-0 z-[2440] bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 overflow-y-auto select-text';
  wrap.innerHTML = `
    <div class="w-full max-w-4xl bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden my-auto flex flex-col max-h-[92vh]">
      <div class="bg-slate-900 text-white px-5 py-3.5 flex items-center justify-between gap-3 shrink-0">
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="w-8 h-8 rounded-xl bg-amber-500 text-slate-950 flex items-center justify-center shrink-0">
            <i class="fa-solid fa-sliders text-sm"></i>
          </span>
          <div class="truncate">
            <h3 class="text-sm font-extrabold truncate">Administration des Projets &amp; Droits Équipe</h3>
            <p class="text-[11px] text-slate-400 truncate">Configuration sans retoucher au code · Sauvegarde directe Supabase</p>
          </div>
        </div>
        <button type="button" data-close-modal="modal-project-admin"
          class="w-8 h-8 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 flex items-center justify-center shrink-0">
          <i class="fa-solid fa-xmark"></i>
        </button>
      </div>

      <div class="px-5 pt-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 shrink-0 text-xs">
        <div class="flex items-center gap-1 pb-2">
          <button type="button" id="tab-btn-proj-editor"
            class="px-3.5 py-1.5 rounded-xl bg-slate-900 text-white font-extrabold flex items-center gap-1.5 transition">
            <i class="fa-solid fa-map-location-dot text-amber-400"></i>
            <span>Configurer un projet</span>
          </button>
          <button type="button" id="tab-btn-proj-roles"
            class="hidden px-3.5 py-1.5 rounded-xl bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 font-bold items-center gap-1.5 transition">
            <i class="fa-solid fa-user-shield text-purple-600"></i>
            <span>Droits &amp; Comptes Équipe (Master)</span>
          </button>
        </div>

        <button type="button" id="btn-proj-ed-new"
          class="hidden mb-2 px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold items-center gap-1.5 shadow-2xs transition">
          <i class="fa-solid fa-plus"></i>
          <span>Nouveau projet</span>
        </button>
      </div>

      <!-- ONGLET 1 : FORMULAIRE ÉDITEUR DE PROJET -->
      <form id="form-project-editor" class="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
        <div id="proj-ed-empty-rights" class="hidden rounded-xl bg-amber-50 border border-amber-300 p-4 text-amber-950">
          Aucun projet ne vous est encore rattaché en édition. Contactez le compte <strong>Master</strong> pour qu'il coche vos secteurs dans l'onglet <em>Droits &amp; Comptes Équipe</em>.
        </div>

        <div id="proj-ed-fields-wrap" class="space-y-4">
          <div id="proj-ed-picker-row" class="rounded-xl bg-slate-100 border border-slate-200 p-3 flex flex-wrap items-center justify-between gap-2">
            <label for="proj-ed-select" class="font-extrabold text-slate-800">Projet sélectionné :</label>
            <select id="proj-ed-select" class="flex-1 min-w-[220px] px-3 py-1.5 rounded-lg border border-slate-300 bg-white font-bold text-slate-900 outline-none"></select>
          </div>

          <div id="proj-ed-new-banner" class="hidden rounded-xl bg-amber-50 border border-amber-300 p-3 flex items-center justify-between gap-2 text-amber-950">
            <span class="font-extrabold"><i class="fa-solid fa-sparkles text-amber-600 mr-1.5"></i>Création d'un nouveau projet CASDAR</span>
            <button type="button" id="btn-proj-ed-cancel-new" class="px-2.5 py-1 rounded-lg bg-white border border-amber-300 text-[11px] font-bold hover:bg-amber-100">
              Revenir aux projets existants
            </button>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-12 gap-3">
            <div class="sm:col-span-5">
              <label for="proj-ed-nom" class="block font-bold text-slate-700 mb-1">Nom du projet <span class="text-emerald-600">*</span></label>
              <input id="proj-ed-nom" type="text" required placeholder="Ex : Phoenix Les Corbières"
                class="w-full px-3 py-2 rounded-lg border border-slate-300 font-bold focus:border-slate-800 outline-none" />
            </div>
            <div class="sm:col-span-4">
              <label for="proj-ed-slug" class="block font-bold text-slate-700 mb-1">Identifiant URL (<code class="text-[10px]">?projet=…</code>) <span class="text-emerald-600">*</span></label>
              <input id="proj-ed-slug" type="text" required placeholder="phoenix-corbieres"
                class="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono text-[11px] bg-slate-50 outline-none" />
            </div>
            <div class="sm:col-span-3">
              <label for="proj-ed-ordre" class="block font-bold text-slate-700 mb-1">Ordre d'affichage</label>
              <input id="proj-ed-ordre" type="number" min="1" max="999" value="10"
                class="w-full px-3 py-2 rounded-lg border border-slate-300 outline-none" />
            </div>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label for="proj-ed-region" class="block font-bold text-slate-700 mb-1">Région <span class="text-emerald-600">*</span></label>
              <select id="proj-ed-region" class="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white font-semibold outline-none"></select>
            </div>
            <div>
              <label for="proj-ed-theme" class="block font-bold text-slate-700 mb-1">Thème métier <span class="text-emerald-600">*</span></label>
              <select id="proj-ed-theme" class="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white font-semibold outline-none">
                <option value="agriculture">🌱 Agriculture — couvert végétal</option>
                <option value="foret">🌲 Forêt — couvert post-incendie</option>
              </select>
            </div>
            <div>
              <label for="proj-ed-etat" class="block font-bold text-slate-700 mb-1">État de publication <span class="text-emerald-600">*</span></label>
              <select id="proj-ed-etat" class="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white font-semibold outline-none">
                <option value="brouillon">Brouillon (Admin seul)</option>
                <option value="ouvert">Ouvert aux déclarations</option>
                <option value="cloture">Clôturé (lecture seule)</option>
              </select>
            </div>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-12 gap-3">
            <div class="sm:col-span-6">
              <label for="proj-ed-soustitre" class="block font-bold text-slate-700 mb-1">Sous-titre / Communes repères</label>
              <input id="proj-ed-soustitre" type="text" placeholder="Ex : Lézignan-Corbières · Lagrasse · Durban-Corbières"
                class="w-full px-3 py-2 rounded-lg border border-slate-300 outline-none" />
            </div>
            <div class="sm:col-span-6 flex items-end">
              <label class="w-full flex items-center gap-2 p-2.5 rounded-lg border border-slate-200 bg-slate-50 cursor-pointer font-semibold text-slate-700">
                <input id="proj-ed-drone" type="checkbox" checked class="rounded text-sky-600" />
                <span>Activer la Carte UAS (IGN / DGAC), NOTAM et Zones rouges</span>
              </label>
            </div>
          </div>

          <div>
            <label for="proj-ed-desc" class="block font-bold text-slate-700 mb-1">Description d'accueil du projet</label>
            <textarea id="proj-ed-desc" rows="2" placeholder="Présentation synthétique affichée sur la fiche d'accueil du portail…"
              class="w-full px-3 py-2 rounded-lg border border-slate-300 outline-none resize-y"></textarea>
          </div>

          <!-- Raccourcis de zooms rapides (Code Postal affiché, zéro window.prompt) -->
          <div class="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-2.5">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <span class="font-extrabold text-slate-800"><i class="fa-solid fa-bolt text-amber-500 mr-1"></i>Raccourcis de zooms rapides (barre haute &amp; cadastre)</span>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-12 gap-2">
              <div class="sm:col-span-6 relative">
                <input id="proj-ed-qz-commune-input" type="text" autocomplete="off"
                  placeholder="Ajouter une commune (nom ou code postal)…"
                  class="w-full px-3 py-1.5 rounded-lg border border-slate-300 bg-white outline-none" />
                <ul id="proj-ed-qz-suggestions"
                  class="hidden absolute left-0 right-0 top-full mt-1 z-40 rounded-lg border border-slate-200 bg-white divide-y divide-slate-100 max-h-40 overflow-y-auto shadow-lg"></ul>
              </div>
              <div class="sm:col-span-6 flex items-center gap-1.5">
                <input id="proj-ed-qz-map-label" type="text" autocomplete="off"
                  placeholder="Nom vue libre (ex : Massif Nord)"
                  class="flex-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-[11px] outline-none" />
                <button type="button" id="btn-proj-ed-qz-from-map"
                  class="px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-sky-50 text-[11px] font-bold text-slate-700 shrink-0">
                  + Vue carte
                </button>
              </div>
            </div>
            <div id="proj-ed-qz-list" class="flex flex-wrap gap-1.5 min-h-[28px]"></div>
          </div>

          <!-- Les 3 types de périmètres / cadrages -->
          <div class="rounded-xl border border-sky-200 bg-sky-50/40 p-3.5 space-y-3">
            <div class="flex items-center justify-between gap-2">
              <label for="proj-ed-perim-type" class="font-extrabold text-slate-900 flex items-center gap-1.5">
                <i class="fa-solid fa-draw-polygon text-sky-600"></i>
                <span>Mode de périmètre &amp; cadrage initial</span>
              </label>
              <button type="button" data-help-topic="perimeter_modes" title="Détail des 3 modes de périmètres" class="info-help-btn">i</button>
            </div>

            <select id="proj-ed-perim-type" class="w-full px-3 py-2 rounded-lg border border-sky-300 bg-white font-bold text-slate-900 outline-none">
              <option value="couloir">1. Couloir / Axe tampon en km (modèle Carbonne &amp; Camargue)</option>
              <option value="communes">2. Enveloppe communale ou Polygone GeoJSON libre</option>
              <option value="aucun">3. Sans périmètre dessiné — Vue carte ou Référence cadastrale (idéal Forêt post-incendie)</option>
            </select>

            <!-- Sous-panneau 1 : Couloir -->
            <div id="proj-ed-perim-panel-couloir" class="space-y-2.5 bg-white rounded-xl border border-slate-200 p-3">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <span class="font-bold text-slate-700">Points de passage de l'axe du couloir (min. 2 communes) :</span>
                <button type="button" id="btn-proj-ed-import-live-couloir"
                  class="px-2.5 py-1 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-950 font-bold text-[11px]">
                  Reprendre l'axe affiché sur la carte
                </button>
              </div>
              <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div class="sm:col-span-2 relative">
                  <input id="proj-ed-axis-commune" type="text" autocomplete="off"
                    placeholder="Ajouter une commune jalon (nom ou code postal)…"
                    class="w-full px-3 py-1.5 rounded-lg border border-slate-300 outline-none" />
                  <ul id="proj-ed-axis-suggestions"
                    class="hidden absolute left-0 right-0 top-full mt-1 z-40 rounded-lg border border-slate-200 bg-white divide-y divide-slate-100 max-h-36 overflow-y-auto shadow-lg"></ul>
                </div>
                <div>
                  <div class="flex items-center gap-1.5">
                    <span class="text-[11px] font-bold text-slate-600 shrink-0">Rayon (km) :</span>
                    <input id="proj-ed-axis-width" type="number" min="1" max="30" step="0.5" value="5.5"
                      class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 font-bold outline-none" />
                  </div>
                </div>
              </div>
              <div id="proj-ed-axis-list" class="flex flex-wrap gap-1.5 min-h-[26px]"></div>
            </div>

            <!-- Sous-panneau 2 : Enveloppe communale ou Polygone GeoJSON -->
            <div id="proj-ed-perim-panel-communes" class="hidden space-y-2.5 bg-white rounded-xl border border-slate-200 p-3">
              <div class="relative flex flex-wrap items-center gap-2">
                <input id="proj-ed-env-commune" type="text" autocomplete="off"
                  placeholder="Rechercher des communes à fusionner (nom ou code postal)…"
                  class="flex-1 min-w-[200px] px-3 py-1.5 rounded-lg border border-slate-300 outline-none" />
                <button type="button" id="btn-proj-ed-build-envelope"
                  class="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-bold">
                  Assembler les contours
                </button>
                <ul id="proj-ed-env-suggestions"
                  class="hidden absolute left-0 right-44 top-full mt-1 z-40 rounded-lg border border-slate-200 bg-white divide-y divide-slate-100 max-h-36 overflow-y-auto shadow-lg"></ul>
              </div>
              <div id="proj-ed-env-list" class="flex flex-wrap gap-1.5"></div>
              <div class="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
                <label class="text-[11px] font-semibold text-slate-600">
                  Ou charger un polygone libre <code>.geojson</code> (WGS 84) :
                  <input id="proj-ed-poly-file" type="file" accept=".geojson,.json" class="ml-1 text-[11px]" />
                </label>
                <span id="proj-ed-poly-status" class="text-[11px] font-bold text-emerald-700">Aucun polygone assemblé</span>
              </div>
            </div>

            <!-- Sous-panneau 3 & Coordonnées de cadrage communes -->
            <div class="bg-white rounded-xl border border-slate-200 p-3 space-y-2.5">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <span class="font-bold text-slate-800">Centre GPS &amp; zoom initial à l'ouverture du projet :</span>
                <button type="button" id="btn-proj-ed-use-map-view"
                  class="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-[11px] flex items-center gap-1.5 shadow-2xs">
                  <i class="fa-solid fa-camera"></i>
                  <span>Utiliser la vue actuelle de la carte</span>
                </button>
              </div>

              <div class="grid grid-cols-1 sm:grid-cols-12 gap-1.5 pt-1">
                <div class="sm:col-span-5 relative">
                  <input id="proj-ed-cad-commune" type="text" autocomplete="off" placeholder="Centrer sur commune ou code postal…"
                    class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 text-[11px] outline-none" />
                  <input id="proj-ed-cad-insee" type="hidden" value="" />
                  <ul id="proj-ed-cad-suggestions"
                    class="hidden absolute left-0 right-0 top-full mt-1 z-40 rounded-lg border border-slate-200 bg-white divide-y divide-slate-100 max-h-36 overflow-y-auto shadow-lg"></ul>
                </div>
                <input id="proj-ed-cad-section" type="text" maxlength="5" placeholder="Section (opt.)"
                  class="sm:col-span-2 px-2.5 py-1.5 rounded-lg border border-slate-300 text-[11px] uppercase font-mono outline-none" />
                <input id="proj-ed-cad-numero" type="text" maxlength="6" placeholder="N° (opt.)"
                  class="sm:col-span-2 px-2.5 py-1.5 rounded-lg border border-slate-300 text-[11px] font-mono outline-none" />
                <button type="button" id="btn-proj-ed-locate-cad"
                  class="sm:col-span-3 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white font-bold text-[11px]">
                  <i class="fa-solid fa-crosshairs mr-1"></i>Cadrer dessus
                </button>
              </div>

              <div class="grid grid-cols-3 gap-2 pt-1">
                <div>
                  <label for="proj-ed-lat" class="block text-[10px] font-bold uppercase text-slate-500">Latitude centre</label>
                  <input id="proj-ed-lat" type="number" step="0.00001" required value="43.315"
                    class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 font-mono outline-none" />
                </div>
                <div>
                  <label for="proj-ed-lng" class="block text-[10px] font-bold uppercase text-slate-500">Longitude centre</label>
                  <input id="proj-ed-lng" type="number" step="0.00001" required value="1.13"
                    class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 font-mono outline-none" />
                </div>
                <div>
                  <label for="proj-ed-zoom" class="block text-[10px] font-bold uppercase text-slate-500">Zoom initial</label>
                  <input id="proj-ed-zoom" type="number" min="5" max="19" required value="11"
                    class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 font-mono outline-none" />
                </div>
              </div>
            </div>
          </div>

          <div class="pt-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <button type="button" id="btn-proj-ed-archive"
              class="hidden px-3 py-2 rounded-xl border border-red-200 bg-red-50 hover:bg-red-600 text-red-700 hover:text-white font-bold transition">
              <i class="fa-solid fa-box-archive mr-1"></i>Archiver ce projet
            </button>
            <div class="flex items-center gap-2 ml-auto">
              <button type="button" data-close-modal="modal-project-admin"
                class="px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-semibold">
                Fermer
              </button>
              <button type="submit" id="btn-proj-ed-save"
                class="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold shadow-sm flex items-center gap-1.5">
                <i class="fa-solid fa-floppy-disk"></i>
                <span>Enregistrer et ouvrir le projet</span>
              </button>
            </div>
          </div>
        </div>
      </form>

      <!-- ONGLET 2 : GESTION DES RÔLES & PROJETS AUTORISÉS (MASTER SEUL) -->
      <div id="panel-project-roles" class="hidden flex-1 overflow-y-auto p-5 space-y-3.5 text-xs bg-slate-50/60">
        <div class="rounded-xl bg-purple-50 border border-purple-200 p-3 text-[11px] text-purple-950 leading-snug">
          <strong>Gestion Master des habilitations :</strong> promouvez un compte inscrit au rôle <strong>Admin</strong> en cochant ses <code>projets_autorises</code>, ou au rôle <strong>Master</strong> (accès national complet). Les adresses finissant par <code>@casdar.test</code> sont exclues automatiquement du récapitulatif de 08h00.
        </div>

        <div class="flex items-center gap-2">
          <input id="roles-mgr-search" type="text" placeholder="Rechercher un utilisateur par nom, e-mail, commune ou rôle…"
            class="flex-1 px-3 py-2 rounded-xl border border-slate-300 bg-white outline-none focus:border-slate-800" />
          <button type="button" id="btn-roles-mgr-refresh"
            class="px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold">
            <i class="fa-solid fa-arrows-rotate mr-1"></i>Actualiser
          </button>
        </div>

        <div id="roles-mgr-list" class="space-y-2.5"></div>
      </div>
    </div>
  `;
  root.appendChild(wrap);

  const regSel = document.getElementById('proj-ed-region');
  if (regSel) {
    regSel.innerHTML = FRENCH_REGIONS.map((r) => `<option value="${escapeHtml(r)}">${escapeHtml(r)}</option>`).join('');
  }

  bindProjectEditorEvents();
}

function attachCommuneAutocompleteInput(inputId, listId, onPickCallback) {
  const inputEl = document.getElementById(inputId);
  const listEl = document.getElementById(listId);
  if (!inputEl || !listEl) return;
  let timer = null;

  inputEl.addEventListener('input', () => {
    const val = inputEl.value.trim();
    if (timer) clearTimeout(timer);
    if (val.length < 2) {
      listEl.classList.add('hidden');
      return;
    }
    timer = setTimeout(async () => {
      const communes = await searchCommunesGeoApi(val);
      if (communes.length === 0) {
        listEl.classList.add('hidden');
        return;
      }
      listEl.innerHTML = '';
      communes.slice(0, 8).forEach((c) => {
        const cp = extractPrimaryPostalCode(c, c.code);
        const li = document.createElement('li');
        li.className = 'px-2.5 py-1.5 hover:bg-sky-50 cursor-pointer flex items-center justify-between gap-2 text-xs';
        li.innerHTML = `
          <span class="font-semibold text-slate-800 truncate">${escapeHtml(c.nom)}</span>
          <span class="text-[10px] font-mono text-slate-500 shrink-0">${escapeHtml(cp || '—')}</span>
        `;
        li.addEventListener('click', () => {
          listEl.classList.add('hidden');
          onPickCallback(c, cp);
        });
        listEl.appendChild(li);
      });
      listEl.classList.remove('hidden');
    }, 220);
  });
}

function renderProjEditorDraftChips() {
  const qzBox = document.getElementById('proj-ed-qz-list');
  if (qzBox) {
    if (projEditorDraft.quickZooms.length === 0) {
      qzBox.innerHTML = '<span class="text-[11px] text-slate-400 italic">Aucun raccourci défini.</span>';
    } else {
      qzBox.innerHTML = projEditorDraft.quickZooms.map((qz, idx) => {
        const cp = qz.insee ? extractPrimaryPostalCode(qz.cp || '', qz.insee) : '';
        const cpPart = cp ? ` (${cp})` : '';
        return `
          <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white border border-slate-300 text-[11px] font-bold text-slate-800">
            <span>${escapeHtml(qz.label)}${escapeHtml(cpPart)} · z${Number(qz.zoom) || 13}</span>
            <button type="button" data-qz-del="${idx}" class="text-slate-400 hover:text-red-600"><i class="fa-solid fa-xmark"></i></button>
          </span>
        `;
      }).join('');
      qzBox.querySelectorAll('[data-qz-del]').forEach((b) => {
        b.addEventListener('click', () => {
          projEditorDraft.quickZooms.splice(Number(b.getAttribute('data-qz-del')), 1);
          renderProjEditorDraftChips();
        });
      });

      const missingQz = projEditorDraft.quickZooms.filter((q) => q.insee && !extractPrimaryPostalCode(q.cp || '', q.insee));
      if (missingQz.length > 0) {
        Promise.allSettled(missingQz.map((q) => resolvePostalCodeByInsee(q.insee))).then(() => {
          if (!document.getElementById('modal-project-admin')?.classList.contains('hidden')) {
            renderProjEditorDraftChips();
          }
        });
      }
    }
  }

  const axisBox = document.getElementById('proj-ed-axis-list');
  if (axisBox) {
    if (projEditorDraft.axisWaypoints.length === 0) {
      axisBox.innerHTML = '<span class="text-[11px] text-slate-400 italic">Ajoutez au moins 2 communes pour tracer le couloir.</span>';
    } else {
      axisBox.innerHTML = projEditorDraft.axisWaypoints.map((wp, idx) => `
        <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-50 border border-amber-300 text-[11px] font-bold text-amber-950">
          <span>${idx + 1}. ${escapeHtml(wp.label || `${wp.lat.toFixed(3)}, ${wp.lng.toFixed(3)}`)}</span>
          <button type="button" data-axis-del="${idx}" class="text-amber-700 hover:text-red-600"><i class="fa-solid fa-xmark"></i></button>
        </span>
      `).join('');
      axisBox.querySelectorAll('[data-axis-del]').forEach((b) => {
        b.addEventListener('click', () => {
          projEditorDraft.axisWaypoints.splice(Number(b.getAttribute('data-axis-del')), 1);
          recomputeDraftCouloirFraming();
          renderProjEditorDraftChips();
        });
      });
    }
  }

  const envBox = document.getElementById('proj-ed-env-list');
  if (envBox) {
    envBox.innerHTML = projEditorDraft.communeEnvelopeList.map((c, idx) => {
      const cp = extractPrimaryPostalCode(c.cp || '', c.code);
      return `
        <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-sky-50 border border-sky-300 text-[11px] font-bold text-sky-950">
          <span>${escapeHtml(formatCommuneWithCp(c.nom, cp, c.code))}</span>
          <button type="button" data-env-del="${idx}" class="text-sky-700 hover:text-red-600"><i class="fa-solid fa-xmark"></i></button>
        </span>
      `;
    }).join('');
    envBox.querySelectorAll('[data-env-del]').forEach((b) => {
      b.addEventListener('click', () => {
        projEditorDraft.communeEnvelopeList.splice(Number(b.getAttribute('data-env-del')), 1);
        renderProjEditorDraftChips();
      });
    });

    const missingEnv = projEditorDraft.communeEnvelopeList.filter((c) => c.code && !extractPrimaryPostalCode(c.cp || '', c.code));
    if (missingEnv.length > 0) {
      Promise.allSettled(missingEnv.map((c) => resolvePostalCodeByInsee(c.code))).then(() => {
        if (!document.getElementById('modal-project-admin')?.classList.contains('hidden')) {
          renderProjEditorDraftChips();
        }
      });
    }
  }

  const polyStatus = document.getElementById('proj-ed-poly-status');
  if (polyStatus) {
    if (projEditorDraft.polygonGeojson) {
      const ha = computeGeojsonAreaHa(projEditorDraft.polygonGeojson);
      polyStatus.textContent = `Polygone prêt (${formatHa(ha)})`;
      polyStatus.className = 'text-[11px] font-bold text-emerald-700';
    } else {
      polyStatus.textContent = 'Aucun polygone assemblé';
      polyStatus.className = 'text-[11px] font-semibold text-slate-400';
    }
  }
}

function syncPerimeterPanelsVisibility() {
  const pType = document.getElementById('proj-ed-perim-type')?.value || 'couloir';
  document.getElementById('proj-ed-perim-panel-couloir')?.classList.toggle('hidden', pType !== 'couloir');
  document.getElementById('proj-ed-perim-panel-communes')?.classList.toggle('hidden', pType !== 'communes' && pType !== 'polygone');
}

function applyGeometryFramingToEditorInputs(geojsonOrGeom) {
  const pure = extractPureGeometry(geojsonOrGeom);
  if (!pure || typeof L === 'undefined') return;
  const layer = L.geoJSON(turf.feature(pure));
  const b = layer.getBounds();
  if (!b.isValid()) return;
  const p15 = b.pad(0.15);
  const c = p15.getCenter();

  projEditorDraft.bounds = [
    [Math.round(p15.getSouth() * 100000) / 100000, Math.round(p15.getWest() * 100000) / 100000],
    [Math.round(p15.getNorth() * 100000) / 100000, Math.round(p15.getEast() * 100000) / 100000]
  ];
  document.getElementById('proj-ed-lat').value = c.lat.toFixed(5);
  document.getElementById('proj-ed-lng').value = c.lng.toFixed(5);
}

function recomputeDraftCouloirFraming() {
  if (projEditorDraft.axisWaypoints.length < 2 || typeof turf === 'undefined') return;
  try {
    const widthKm = Math.max(1, parseFloat(document.getElementById('proj-ed-axis-width')?.value || '5.5') || 5.5);
    const line = turf.lineString(projEditorDraft.axisWaypoints.map((w) => [w.lng, w.lat]));
    const buf = turf.buffer(line, widthKm, { units: 'kilometers', steps: 24 });
    applyGeometryFramingToEditorInputs(buf);
  } catch (_) { /* ignore */ }
}

function loadProjectIntoEditorForm(proj) {
  const isNew = !proj;
  projEditorDraft.isNew = isNew;
  projEditorDraft.originalSlug = isNew ? '' : proj.slug;

  document.getElementById('proj-ed-picker-row')?.classList.toggle('hidden', isNew);
  document.getElementById('proj-ed-new-banner')?.classList.toggle('hidden', !isNew);

  const slugInput = document.getElementById('proj-ed-slug');
  if (slugInput) {
    slugInput.readOnly = !isNew;
    slugInput.classList.toggle('bg-slate-100', !isNew);
    slugInput.classList.toggle('text-slate-500', !isNew);
  }

  const protectedSlugs = new Set(['autoroute-pluie', 'camargue-verte', 'phoenix-aquitaine']);
  document.getElementById('btn-proj-ed-archive')?.classList.toggle(
    'hidden',
    isNew || !isMaster() || protectedSlugs.has(proj?.slug)
  );

  if (isNew) {
    const c = map ? map.getCenter() : { lat: 43.15, lng: 2.65 };
    const z = map ? map.getZoom() : 11;
    document.getElementById('proj-ed-nom').value = '';
    document.getElementById('proj-ed-slug').value = '';
    document.getElementById('proj-ed-ordre').value = String((projectsCatalog.length + 1) * 10);
    document.getElementById('proj-ed-region').value = 'Occitanie';
    document.getElementById('proj-ed-theme').value = 'foret';
    document.getElementById('proj-ed-etat').value = 'ouvert';
    document.getElementById('proj-ed-soustitre').value = '';
    document.getElementById('proj-ed-desc').value = '';
    document.getElementById('proj-ed-drone').checked = true;
    document.getElementById('proj-ed-perim-type').value = 'aucun';
    document.getElementById('proj-ed-axis-width').value = '5.5';
    document.getElementById('proj-ed-lat').value = c.lat.toFixed(5);
    document.getElementById('proj-ed-lng').value = c.lng.toFixed(5);
    document.getElementById('proj-ed-zoom').value = String(Math.max(9, z));

    projEditorDraft.quickZooms = [];
    projEditorDraft.axisWaypoints = [];
    projEditorDraft.communeEnvelopeList = [];
    projEditorDraft.polygonGeojson = null;
    projEditorDraft.bounds = null;
  } else {
    document.getElementById('proj-ed-nom').value = proj.nom || '';
    document.getElementById('proj-ed-slug').value = proj.slug || '';
    document.getElementById('proj-ed-ordre').value = String(proj.ordre ?? 10);
    document.getElementById('proj-ed-region').value = FRENCH_REGIONS.includes(proj.region) ? proj.region : 'Occitanie';
    document.getElementById('proj-ed-theme').value = proj.theme === 'foret' ? 'foret' : 'agriculture';
    document.getElementById('proj-ed-etat').value = ['brouillon', 'ouvert', 'cloture'].includes(proj.etat) ? proj.etat : 'ouvert';
    document.getElementById('proj-ed-soustitre').value = proj.sous_titre || '';
    document.getElementById('proj-ed-desc').value = proj.description || '';
    document.getElementById('proj-ed-drone').checked = proj.ui_options?.drone_enabled !== false;

    const pType = proj.perimetre_type === 'polygone' ? 'communes' : (proj.perimetre_type || 'couloir');
    document.getElementById('proj-ed-perim-type').value = pType;
    document.getElementById('proj-ed-axis-width').value = String(proj.perimetre_config?.widthKm || 5.5);
    document.getElementById('proj-ed-lat').value = Number(proj.center_lat || 43.315).toFixed(5);
    document.getElementById('proj-ed-lng').value = Number(proj.center_lng || 1.13).toFixed(5);
    document.getElementById('proj-ed-zoom').value = String(proj.zoom || 11);

    projEditorDraft.quickZooms = Array.isArray(proj.quick_zooms) ? JSON.parse(JSON.stringify(proj.quick_zooms)) : [];
    const rawAxis = Array.isArray(proj.perimetre_config?.axisLngLat) ? proj.perimetre_config.axisLngLat : [];
    projEditorDraft.axisWaypoints = rawAxis.map(([lng, lat], i) => ({
      lng: Number(lng),
      lat: Number(lat),
      label: proj.perimetre_config?.axisLabels?.[i] || `Point #${i + 1}`
    }));
    projEditorDraft.communeEnvelopeList = Array.isArray(proj.perimetre_config?.communes)
      ? JSON.parse(JSON.stringify(proj.perimetre_config.communes))
      : [];
    projEditorDraft.polygonGeojson = proj.perimetre_config?.polygonGeojson || null;
    projEditorDraft.bounds = Array.isArray(proj.bounds) ? JSON.parse(JSON.stringify(proj.bounds)) : null;
  }

  syncPerimeterPanelsVisibility();
  renderProjEditorDraftChips();
}

function bindProjectEditorEvents() {
  const switchAdminTab = (tab) => {
    const isRoles = tab === 'roles' && isMaster();
    document.getElementById('form-project-editor')?.classList.toggle('hidden', isRoles);
    document.getElementById('panel-project-roles')?.classList.toggle('hidden', !isRoles);
    document.getElementById('btn-proj-ed-new')?.classList.toggle('hidden', isRoles || !isMaster());

    const bEd = document.getElementById('tab-btn-proj-editor');
    const bRo = document.getElementById('tab-btn-proj-roles');
    if (bEd) {
      bEd.className = !isRoles
        ? 'px-3.5 py-1.5 rounded-xl bg-slate-900 text-white font-extrabold flex items-center gap-1.5 transition'
        : 'px-3.5 py-1.5 rounded-xl bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 font-bold flex items-center gap-1.5 transition';
    }
    if (bRo) {
      bRo.className = (isMaster() ? 'flex ' : 'hidden ') + (isRoles
        ? 'px-3.5 py-1.5 rounded-xl bg-slate-900 text-white font-extrabold items-center gap-1.5 transition'
        : 'px-3.5 py-1.5 rounded-xl bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 font-bold items-center gap-1.5 transition');
    }
    if (isRoles) refreshMasterRolesDirectory();
  };
  projectAdminTabSwitcher = switchAdminTab;

  document.getElementById('tab-btn-proj-editor')?.addEventListener('click', () => switchAdminTab('editor'));
  document.getElementById('tab-btn-proj-roles')?.addEventListener('click', () => switchAdminTab('roles'));

  document.getElementById('proj-ed-select')?.addEventListener('change', (ev) => {
    const p = projectsBySlug.get(ev.target.value);
    if (p) loadProjectIntoEditorForm(p);
  });

  document.getElementById('btn-proj-ed-new')?.addEventListener('click', () => {
    if (!isMaster()) return;
    switchAdminTab('editor');
    loadProjectIntoEditorForm(null);
    document.getElementById('proj-ed-nom')?.focus();
  });

  document.getElementById('btn-proj-ed-cancel-new')?.addEventListener('click', () => {
    const sel = document.getElementById('proj-ed-select');
    const p = projectsBySlug.get(sel?.value) || getEditableProjectsForCurrentUser()[0];
    if (p) loadProjectIntoEditorForm(p);
  });

  document.getElementById('proj-ed-nom')?.addEventListener('input', (ev) => {
    if (!projEditorDraft.isNew) return;
    const slugEl = document.getElementById('proj-ed-slug');
    if (slugEl) slugEl.value = slugifyProjectName(ev.target.value);
  });

  document.getElementById('proj-ed-perim-type')?.addEventListener('change', syncPerimeterPanelsVisibility);
  document.getElementById('proj-ed-axis-width')?.addEventListener('input', recomputeDraftCouloirFraming);

  attachCommuneAutocompleteInput('proj-ed-qz-commune-input', 'proj-ed-qz-suggestions', (c, cp) => {
    document.getElementById('proj-ed-qz-commune-input').value = '';
    const coords = c?.centre?.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) return;
    const key = slugifyProjectName(c.nom).replace(/-/g, '');
    if (!projEditorDraft.quickZooms.some((q) => q.insee === c.code)) {
      projEditorDraft.quickZooms.push({
        key: key || `com_${c.code}`,
        label: c.nom,
        center: [Math.round(coords[1] * 10000) / 10000, Math.round(coords[0] * 10000) / 10000],
        zoom: 13,
        insee: c.code,
        cp: cp || ''
      });
      const subEl = document.getElementById('proj-ed-soustitre');
      if (subEl && !subEl.value.trim()) {
        subEl.value = projEditorDraft.quickZooms.map((q) => q.label).join(' · ');
      }
      renderProjEditorDraftChips();
    }
  });

  document.getElementById('btn-proj-ed-qz-from-map')?.addEventListener('click', () => {
    if (!map) return;
    const lblInput = document.getElementById('proj-ed-qz-map-label');
    const label = (lblInput?.value || '').trim();
    if (!label) {
      showToast('Saisissez un nom pour ce raccourci (ex : Massif Nord) puis cliquez « + Vue carte ».', 'warning', 3200);
      lblInput?.focus();
      return;
    }
    const c = map.getCenter();
    projEditorDraft.quickZooms.push({
      key: slugifyProjectName(label).replace(/-/g, ''),
      label,
      center: [Math.round(c.lat * 10000) / 10000, Math.round(c.lng * 10000) / 10000],
      zoom: map.getZoom()
    });
    if (lblInput) lblInput.value = '';
    renderProjEditorDraftChips();
  });

  attachCommuneAutocompleteInput('proj-ed-axis-commune', 'proj-ed-axis-suggestions', (c) => {
    document.getElementById('proj-ed-axis-commune').value = '';
    const coords = c?.centre?.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) return;
    projEditorDraft.axisWaypoints.push({
      lng: Math.round(coords[0] * 100000) / 100000,
      lat: Math.round(coords[1] * 100000) / 100000,
      label: c.nom
    });
    recomputeDraftCouloirFraming();
    renderProjEditorDraftChips();
  });

  document.getElementById('btn-proj-ed-import-live-couloir')?.addEventListener('click', () => {
    if (!Array.isArray(couloirConfig?.axisLngLat) || couloirConfig.axisLngLat.length < 2) {
      showToast('Aucun axe de couloir actif sur la carte.', 'warning');
      return;
    }
    projEditorDraft.axisWaypoints = couloirConfig.axisLngLat.map(([lng, lat], i) => ({
      lng: Number(lng),
      lat: Number(lat),
      label: `Jalon #${i + 1}`
    }));
    document.getElementById('proj-ed-axis-width').value = String(couloirConfig.widthKm || 5.5);
    recomputeDraftCouloirFraming();
    renderProjEditorDraftChips();
    showToast('Tracé et rayon du couloir repris depuis la carte.', 'success');
  });

  attachCommuneAutocompleteInput('proj-ed-env-commune', 'proj-ed-env-suggestions', (c, cp) => {
    document.getElementById('proj-ed-env-commune').value = '';
    if (!projEditorDraft.communeEnvelopeList.some((x) => x.code === c.code)) {
      projEditorDraft.communeEnvelopeList.push({ code: c.code, nom: c.nom, cp: cp || '' });
      renderProjEditorDraftChips();
    }
  });

  document.getElementById('btn-proj-ed-build-envelope')?.addEventListener('click', async () => {
    if (projEditorDraft.communeEnvelopeList.length === 0) {
      showToast('Ajoutez d’abord au moins une commune dans la liste.', 'warning');
      return;
    }
    const codes = projEditorDraft.communeEnvelopeList.map((c) => c.code);
    const geom = await buildCommunesEnvelopeGeojson(codes);
    if (!geom) {
      showToast("Impossible d'assembler les contours communaux.", 'error');
      return;
    }
    projEditorDraft.polygonGeojson = geom;
    applyGeometryFramingToEditorInputs(geom);
    renderProjEditorDraftChips();
    showToast('Enveloppe communale assemblée et cadrée (+15 %).', 'success');
  });

  document.getElementById('proj-ed-poly-file')?.addEventListener('change', async (ev) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    if (file.size > MAX_IMPORT_JSON_BYTES) {
      showToast('Fichier GeoJSON trop volumineux (max. 25 Mo).', 'error');
      ev.target.value = '';
      return;
    }
    try {
      const parsed = JSON.parse(await file.text());
      const pure = extractPureGeometry(parsed);
      if (!pure) throw new Error('Polygone GeoJSON non reconnu.');
      projEditorDraft.polygonGeojson = simplifyParcelGeometry(pure, 0.00004);
      applyGeometryFramingToEditorInputs(projEditorDraft.polygonGeojson);
      renderProjEditorDraftChips();
      showToast('Polygone GeoJSON chargé et cadré (+15 %).', 'success');
    } catch (err) {
      showToast(`Fichier GeoJSON invalide : ${err.message}`, 'error');
    }
  });

  document.getElementById('btn-proj-ed-use-map-view')?.addEventListener('click', () => {
    if (!map) return;
    const c = map.getCenter();
    const z = map.getZoom();
    const b = map.getBounds();
    document.getElementById('proj-ed-lat').value = c.lat.toFixed(5);
    document.getElementById('proj-ed-lng').value = c.lng.toFixed(5);
    document.getElementById('proj-ed-zoom').value = String(z);
    projEditorDraft.bounds = [
      [Math.round(b.getSouth() * 100000) / 100000, Math.round(b.getWest() * 100000) / 100000],
      [Math.round(b.getNorth() * 100000) / 100000, Math.round(b.getEast() * 100000) / 100000]
    ];
    showToast(`Vue actuelle capturée (Lat ${c.lat.toFixed(4)}, Lng ${c.lng.toFixed(4)}, Zoom ${z}).`, 'success');
  });

  attachCommuneAutocompleteInput('proj-ed-cad-commune', 'proj-ed-cad-suggestions', (c, cp) => {
    document.getElementById('proj-ed-cad-commune').value = formatCommuneWithCp(c.nom, cp, c.code);
    document.getElementById('proj-ed-cad-insee').value = c.code;
  });

  document.getElementById('btn-proj-ed-locate-cad')?.addEventListener('click', async () => {
    const comRaw = (document.getElementById('proj-ed-cad-commune')?.value || '').trim();
    const inseeHid = (document.getElementById('proj-ed-cad-insee')?.value || '').trim();
    const sec = formatCadastreSection(document.getElementById('proj-ed-cad-section')?.value || '');
    const num = formatCadastreNumero(document.getElementById('proj-ed-cad-numero')?.value || '');

    if (!comRaw) {
      showToast('Indiquez une commune ou un code postal pour centrer le projet.', 'warning');
      return;
    }

    try {
      const resolved = await resolveCommuneInsee(comRaw, inseeHid);
      if (!resolved?.code) {
        showToast('Commune introuvable.', 'warning');
        return;
      }

      const displayCom = formatCommuneWithCp(resolved.nom, resolved.cp, resolved.code);
      if (sec && num) {
        const url = `https://apicarto.ign.fr/api/cadastre/parcelle?code_insee=${encodeURIComponent(resolved.code)}&section=${encodeURIComponent(sec)}&numero=${encodeURIComponent(num)}`;
        const resp = await fetch(url);
        const fc = resp.ok ? await resp.json() : null;
        const feat = fc?.features?.[0];
        if (!feat) {
          showToast(`Parcelle ${sec} ${num} introuvable sur ${displayCom}.`, 'warning');
          return;
        }
        const center = getGeometryCenterLatLng(feat);
        if (center) {
          document.getElementById('proj-ed-lat').value = center.lat.toFixed(5);
          document.getElementById('proj-ed-lng').value = center.lng.toFixed(5);
          document.getElementById('proj-ed-zoom').value = '16';
          projEditorDraft.bounds = [
            [center.lat - 0.015, center.lng - 0.02],
            [center.lat + 0.015, center.lng + 0.02]
          ];
          showToast(`Cadrage centré sur ${displayCom} ${sec} ${num}.`, 'success');
          return;
        }
      }

      const comData = await fetchCommuneContourByInsee(resolved.code);
      if (comData?.contour) {
        applyGeometryFramingToEditorInputs(comData.contour);
        document.getElementById('proj-ed-zoom').value = '13';
        showToast(`Cadrage ajusté sur la commune de ${displayCom}.`, 'success');
      }
    } catch (err) {
      showToast(`Erreur de localisation : ${err.message}`, 'error');
    }
  });

  document.getElementById('form-project-editor')?.addEventListener('submit', handleSaveProjectEditor);

  document.getElementById('btn-proj-ed-archive')?.addEventListener('click', async () => {
    if (!isMaster() || projEditorDraft.isNew || !projEditorDraft.originalSlug) return;
    const slug = projEditorDraft.originalSlug;
    const ok = await confirmDialog({
      title: `Archiver le projet « ${slug} » ?`,
      message: "Le projet sera masqué de l'accueil (actif = false) sans supprimer ses éventuelles parcelles en base.",
      confirmText: 'Archiver le projet',
      danger: true
    });
    if (!ok) return;

    const { error } = await supabaseClient
      .from('projets')
      .update({ actif: false, updated_at: new Date().toISOString() })
      .eq('slug', slug);
    if (error) {
      showToast(`Impossible d'archiver le projet : ${error.message}`, 'error');
      return;
    }
    closeModal('modal-project-admin');
    await loadProjectsCatalogAndSynthesis();
    const fallbackSlug = getVisibleProjectsForCurrentUser()[0]?.slug || 'autoroute-pluie';
    await window.selectAndActivateProject(fallbackSlug, { closeWelcome: true, fitProject: true });
    showToast('Projet archivé.', 'info');
  });

  document.getElementById('roles-mgr-search')?.addEventListener('input', renderMasterRolesList);
  document.getElementById('btn-roles-mgr-refresh')?.addEventListener('click', refreshMasterRolesDirectory);
}

async function handleSaveProjectEditor(ev) {
  ev.preventDefault();
  if (!supabaseClient || !isAnyAdmin()) return;

  const isNew = projEditorDraft.isNew;
  if (isNew && !isMaster()) {
    showToast('La création d’un nouveau projet est réservée au compte Master.', 'error');
    return;
  }

  const nom = (document.getElementById('proj-ed-nom')?.value || '').trim();
  const slug = slugifyProjectName(document.getElementById('proj-ed-slug')?.value || nom);
  const sousTitre = (document.getElementById('proj-ed-soustitre')?.value || '').trim();
  const description = (document.getElementById('proj-ed-desc')?.value || '').trim();
  const region = document.getElementById('proj-ed-region')?.value || 'Occitanie';
  const theme = document.getElementById('proj-ed-theme')?.value === 'foret' ? 'foret' : 'agriculture';
  const etat = document.getElementById('proj-ed-etat')?.value || 'ouvert';
  const ordre = parseInt(document.getElementById('proj-ed-ordre')?.value || '10', 10) || 10;
  const droneEnabled = Boolean(document.getElementById('proj-ed-drone')?.checked);
  const perimetreType = document.getElementById('proj-ed-perim-type')?.value || 'aucun';

  const centerLat = parseFloat(document.getElementById('proj-ed-lat')?.value || '43.315');
  const centerLng = parseFloat(document.getElementById('proj-ed-lng')?.value || '1.13');
  const zoom = Math.max(5, Math.min(19, parseInt(document.getElementById('proj-ed-zoom')?.value || '11', 10) || 11));

  if (!nom || !slug || !isValidProjectSlug(slug)) {
    showToast('Veuillez renseigner un nom et un identifiant URL valide (minuscules, chiffres et tirets).', 'warning');
    return;
  }
  if (!Number.isFinite(centerLat) || !Number.isFinite(centerLng) || Math.abs(centerLat) > 90 || Math.abs(centerLng) > 180) {
    showToast('Coordonnées GPS du centre invalides.', 'warning');
    return;
  }
  if (!isNew && !canAdminProject(slug)) {
    showToast('Droits insuffisants sur ce projet.', 'error');
    return;
  }
  if (isNew && projectsBySlug.has(slug)) {
    showToast(`L'identifiant « ${slug} » existe déjà. Choisissez un autre slug.`, 'warning');
    return;
  }

  let perimetreConfig = {};
  if (perimetreType === 'couloir') {
    if (projEditorDraft.axisWaypoints.length < 2) {
      showToast('En mode Couloir, ajoutez au moins 2 communes jalons à l’axe (ou passez en mode Sans périmètre).', 'warning');
      return;
    }
    const widthKm = Math.max(1, Math.min(30, parseFloat(document.getElementById('proj-ed-axis-width')?.value || '5.5') || 5.5));
    perimetreConfig = {
      axisLngLat: projEditorDraft.axisWaypoints.map((w) => [Number(w.lng), Number(w.lat)]),
      axisLabels: projEditorDraft.axisWaypoints.map((w) => w.label || ''),
      widthKm
    };
    recomputeDraftCouloirFraming();
  } else if (perimetreType === 'communes') {
    if (!projEditorDraft.polygonGeojson && projEditorDraft.communeEnvelopeList.length > 0) {
      projEditorDraft.polygonGeojson = await buildCommunesEnvelopeGeojson(
        projEditorDraft.communeEnvelopeList.map((c) => c.code)
      );
      if (projEditorDraft.polygonGeojson) applyGeometryFramingToEditorInputs(projEditorDraft.polygonGeojson);
    }
    if (!projEditorDraft.polygonGeojson) {
      showToast('Assemblez au moins une commune ou chargez un polygone GeoJSON.', 'warning');
      return;
    }
    perimetreConfig = {
      communes: projEditorDraft.communeEnvelopeList,
      polygonGeojson: projEditorDraft.polygonGeojson
    };
  }

  const existing = projectsBySlug.get(slug);
  const bounds = projEditorDraft.bounds || existing?.bounds || [
    [Math.round((centerLat - 0.10) * 10000) / 10000, Math.round((centerLng - 0.15) * 10000) / 10000],
    [Math.round((centerLat + 0.10) * 10000) / 10000, Math.round((centerLng + 0.15) * 10000) / 10000]
  ];

  const payload = {
    slug,
    nom,
    sous_titre: sousTitre,
    description,
    region,
    theme,
    etat,
    perimetre_type: perimetreType,
    perimetre_config: perimetreConfig,
    center_lat: centerLat,
    center_lng: centerLng,
    zoom,
    bounds,
    quick_zooms: projEditorDraft.quickZooms,
    ui_options: { ...(existing?.ui_options || {}), drone_enabled: droneEnabled },
    ordre,
    actif: true,
    updated_at: new Date().toISOString()
  };

  if (isNew) {
    payload.fire_layers = theme === 'foret' ? { event_code: '', label: '', outer_geojson_url: '', grading_geojson_url: '' } : {};
    payload.qgis_layers = [];
  }

  const saveBtn = document.getElementById('btn-proj-ed-save');
  if (saveBtn) saveBtn.disabled = true;

  try {
    const query = isNew
      ? supabaseClient.from('projets').insert(payload)
      : supabaseClient.from('projets').update(payload).eq('slug', slug);

    const { error } = await query;
    if (error) throw error;

    if (perimetreType === 'couloir' && Array.isArray(perimetreConfig.axisLngLat)) {
      const { data: defSave } = await supabaseClient
        .from('couloirs_sauvegardes')
        .select('id')
        .eq('projet_slug', slug)
        .eq('is_default', true)
        .maybeSingle();

      if (defSave?.id) {
        await supabaseClient
          .from('couloirs_sauvegardes')
          .update({
            axis_lng_lat: perimetreConfig.axisLngLat,
            width_km: perimetreConfig.widthKm
          })
          .eq('id', defSave.id);
      } else {
        await supabaseClient
          .from('couloirs_sauvegardes')
          .insert({
            projet_slug: slug,
            name: `Couloir ${nom} (défaut)`,
            perimetre_type: 'couloir',
            axis_lng_lat: perimetreConfig.axisLngLat,
            width_km: perimetreConfig.widthKm,
            created_by: currentUser?.id || null,
            author_name: 'CASDAR',
            is_default: true
          });
      }
    }

    closeModal('modal-project-admin');
    await loadProjectsCatalogAndSynthesis();
    await window.selectAndActivateProject(slug, { closeWelcome: true, fitProject: true });
    showToast(isNew ? `Projet « ${nom} » créé et ouvert !` : `Projet « ${nom} » mis à jour.`, 'success', 4500);
  } catch (err) {
    console.error('Erreur sauvegarde projet :', err);
    showToast(`Échec de l'enregistrement du projet : ${err.message}`, 'error');
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
}

// --- Onglet 2 Master : Attribution des Rôles, Projets Autorisés & Dernière Connexion ---
async function refreshMasterRolesDirectory() {
  if (!isMaster() || !supabaseClient) return;
  const listEl = document.getElementById('roles-mgr-list');
  if (listEl) listEl.innerHTML = '<p class="text-center text-slate-400 py-6">Chargement des comptes inscrits…</p>';

  try {
    let rows = null;
    const rpcRes = await supabaseClient.rpc('get_master_profiles_directory');
    if (!rpcRes.error && Array.isArray(rpcRes.data)) {
      rows = rpcRes.data;
    } else {
      const { data, error } = await supabaseClient
        .from('profils')
        .select(PROFILS_SAFE_COLUMNS)
        .order('created_at', { ascending: true });
      if (error) throw error;
      rows = Array.isArray(data) ? data : [];
    }

    allProfilesDirectoryCache = rows;
    adminMembersList = allProfilesDirectoryCache.filter((r) => r && r.user_id);

    const missingCpCodes = Array.from(new Set(
      allProfilesDirectoryCache
        .map((u) => String(u.commune_insee || '').trim().toUpperCase())
        .filter((code) => /^\d{2}[0-9AB]\d{2}$/.test(code) && !getCachedPostalCode(code))
    ));
    if (missingCpCodes.length > 0) {
      await Promise.allSettled(missingCpCodes.map((code) => resolvePostalCodeByInsee(code)));
    }

    renderMasterRolesList();
  } catch (err) {
    if (listEl) {
      listEl.innerHTML = `<p class="text-red-600 p-3">Erreur lecture des profils : ${escapeHtml(err.message)}</p>`;
    }
  }
}

function renderMasterRolesList() {
  const listEl = document.getElementById('roles-mgr-list');
  if (!listEl) return;

  const q = normalizeSearchText(document.getElementById('roles-mgr-search')?.value || '');
  const roleRank = { master: 0, admin: 1, adherent: 2 };

  const sorted = [...allProfilesDirectoryCache]
    .filter((u) => {
      if (!q) return true;
      const comDisp = formatCommuneWithCp(u.commune, '', u.commune_insee);
      const hay = normalizeSearchText(`${u.prenom || ''} ${u.nom || ''} ${u.email || ''} ${comDisp} ${u.role || ''}`);
      return hay.includes(q);
    })
    .sort((a, b) => (roleRank[a.role] ?? 9) - (roleRank[b.role] ?? 9));

  if (sorted.length === 0) {
    listEl.innerHTML = '<p class="text-center text-slate-400 italic py-6">Aucun compte correspondant.</p>';
    return;
  }

  listEl.innerHTML = sorted.map((u) => {
    const uid = String(u.user_id || '');
    const isSelf = uid === currentUser?.id;
    const fullName = [u.prenom, u.nom].filter(Boolean).join(' ').trim() || 'Sans nom';
    const allowedSet = new Set(Array.isArray(u.projets_autorises) ? u.projets_autorises : []);
    const comDisp = u.commune ? formatCommuneWithCp(u.commune, '', u.commune_insee) : '';
    const testBadge = isTestEmail(u.email)
      ? '<span class="ml-1 px-1.5 py-0.5 rounded bg-slate-200 text-slate-600 text-[9px] font-bold uppercase" title="Exclu du rapport quotidien de 08h00">Test</span>'
      : '';
    const hasLoggedIn = Boolean(u.last_sign_in_at);
    const lastLoginLabel = formatLastSignInFr(u.last_sign_in_at);

    return `
      <div data-role-card="${escapeHtml(uid)}" class="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs space-y-2.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="min-w-0 space-y-0.5">
            <p class="font-extrabold text-slate-900 truncate">
              ${escapeHtml(fullName)}
              ${isSelf ? '<span class="ml-1 px-1.5 py-0.5 rounded bg-purple-100 text-purple-900 text-[10px]">Vous</span>' : ''}
              ${testBadge}
            </p>
            <p class="text-[11px] text-slate-500 truncate">
              ${escapeHtml(u.email || '—')}
              ${u.telephone ? ` · ${escapeHtml(u.telephone)}` : ''}
              ${comDisp ? ` · ${escapeHtml(comDisp)}` : ''}
            </p>
            <p class="text-[10px] ${hasLoggedIn ? 'text-emerald-700' : 'text-slate-400'} flex items-center gap-1">
              <i class="fa-regular fa-clock text-[9.5px]"></i>
              <span>Dernière connexion : <strong class="${hasLoggedIn ? 'font-bold text-slate-800' : 'font-medium italic'}">${escapeHtml(lastLoginLabel)}</strong></span>
            </p>
          </div>

          <div class="flex items-center gap-2 shrink-0">
            <select data-role-select="${escapeHtml(uid)}" ${isSelf ? 'disabled title="Vous ne pouvez pas retirer votre propre rôle Master"' : ''}
              class="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-slate-50 font-bold text-slate-900 outline-none">
              <option value="adherent" ${u.role === 'adherent' ? 'selected' : ''}>Adhérent</option>
              <option value="admin" ${u.role === 'admin' ? 'selected' : ''}>Admin (par projets)</option>
              <option value="master" ${u.role === 'master' ? 'selected' : ''}>Master (global)</option>
            </select>
            <button type="button" data-role-save="${escapeHtml(uid)}"
              class="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-emerald-600 text-white font-bold text-[11px] transition">
              Appliquer
            </button>
          </div>
        </div>

        <div data-role-projects-wrap="${escapeHtml(uid)}" class="${u.role === 'admin' ? '' : 'hidden'} pt-2 border-t border-slate-100">
          <p class="text-[11px] font-bold text-slate-700 mb-1.5">Projets autorisés en administration et export CSV nominatif :</p>
          <div class="flex flex-wrap gap-2">
            ${projectsCatalog.map((p) => `
              <label class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-slate-200 bg-slate-50 hover:bg-amber-50 cursor-pointer text-[11px] font-semibold">
                <input type="checkbox" data-role-proj-chk="${escapeHtml(uid)}" value="${escapeHtml(p.slug)}"
                  ${allowedSet.has(p.slug) ? 'checked' : ''} class="rounded text-amber-600" />
                <span>${escapeHtml(p.nom)}</span>
              </label>
            `).join('')}
          </div>
        </div>
      </div>
    `;
  }).join('');

  listEl.querySelectorAll('[data-role-select]').forEach((sel) => {
    sel.addEventListener('change', () => {
      const card = sel.closest('[data-role-card]');
      const wrap = card?.querySelector('[data-role-projects-wrap]');
      wrap?.classList.toggle('hidden', sel.value !== 'admin');
    });
  });

  listEl.querySelectorAll('[data-role-save]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!isMaster()) return;
      const uid = btn.getAttribute('data-role-save');
      const card = btn.closest('[data-role-card]');
      const sel = card?.querySelector('[data-role-select]');
      if (!uid || !sel) return;

      const newRole = sel.value;
      const checkedSlugs = newRole === 'admin'
        ? Array.from(card.querySelectorAll('input[data-role-proj-chk]:checked')).map((c) => c.value)
        : [];

      btn.disabled = true;
      try {
        const { error } = await supabaseClient.rpc('admin_set_user_role', {
          p_target_user_id: uid,
          p_new_role: newRole,
          p_projets_autorises: checkedSlugs
        });
        if (error) throw error;
        showToast('Droits utilisateur mis à jour.', 'success');
        await refreshMasterRolesDirectory();
      } catch (err) {
        showToast(`Impossible de modifier les droits : ${err.message}`, 'error');
      } finally {
        btn.disabled = false;
      }
    });
  });
}

window.openProjectAdminModal = async function openProjectAdminModal(modeOrSlug = null) {
  if (!isAnyAdmin()) {
    showToast('Accès réservé aux comptes Admin et Master.', 'warning');
    return;
  }

  ensureProjectAdminModalInjected();
  await loadProjectsCatalogAndSynthesis();

  const master = isMaster();
  const tabRolesBtn = document.getElementById('tab-btn-proj-roles');
  const newProjBtn = document.getElementById('btn-proj-ed-new');
  if (tabRolesBtn) {
    tabRolesBtn.classList.toggle('hidden', !master);
    tabRolesBtn.classList.toggle('flex', master);
  }
  if (newProjBtn) {
    newProjBtn.classList.toggle('hidden', !master);
    newProjBtn.classList.toggle('inline-flex', master);
  }

  if (typeof projectAdminTabSwitcher === 'function') {
    projectAdminTabSwitcher('editor');
  } else {
    document.getElementById('form-project-editor')?.classList.remove('hidden');
    document.getElementById('panel-project-roles')?.classList.add('hidden');
  }

  const editableList = getEditableProjectsForCurrentUser();
  const emptyRights = document.getElementById('proj-ed-empty-rights');
  const fieldsWrap = document.getElementById('proj-ed-fields-wrap');
  const sel = document.getElementById('proj-ed-select');

  if (editableList.length === 0 && !master) {
    emptyRights?.classList.remove('hidden');
    fieldsWrap?.classList.add('hidden');
    openModal('modal-project-admin');
    return;
  }

  emptyRights?.classList.add('hidden');
  fieldsWrap?.classList.remove('hidden');

  if (sel) {
    sel.innerHTML = editableList.map((p) => {
      const et = p.etat === 'brouillon' ? ' [Brouillon]' : (p.etat === 'cloture' ? ' [Clôturé]' : '');
      return `<option value="${escapeHtml(p.slug)}">${escapeHtml(p.nom)} (${escapeHtml(p.region)})${et}</option>`;
    }).join('');
  }

  if (modeOrSlug === 'new' && master) {
    loadProjectIntoEditorForm(null);
  } else {
    const preferredSlug = (modeOrSlug && projectsBySlug.has(modeOrSlug))
      ? modeOrSlug
      : (activeProject && editableList.some((p) => p.slug === activeProject.slug) ? activeProject.slug : editableList[0]?.slug);
    if (sel && preferredSlug) sel.value = preferredSlug;
    loadProjectIntoEditorForm(projectsBySlug.get(preferredSlug) || editableList[0] || null);
  }

  openModal('modal-project-admin');
};

// =========================================================================
// 8. ÉCOUTEURS DU MODULE 03 (AVEC BOUTONS MOBILES SYNTHÈSE & PROJETS)
// =========================================================================
function initModule03AuthAndRoles() {
  document.getElementById('btn-login-adherent')?.addEventListener('click', () => openAuthModal('adherent', 'login'));
  document.getElementById('btn-login-equipe')?.addEventListener('click', () => openAuthModal('equipe', 'login'));
  document.getElementById('btn-logout')?.addEventListener('click', handleLogout);
  document.getElementById('btn-my-profile')?.addEventListener('click', openMyProfileModal);
  document.getElementById('btn-open-project-admin')?.addEventListener('click', () => window.openProjectAdminModal());

  // Boutons rapides mobiles dans le bandeau Admin du tiroir latéral
  document.getElementById('btn-mobile-open-synthesis')?.addEventListener('click', () => {
    closeMobileSidebar();
    if (typeof window.openSynthesisModal === 'function') window.openSynthesisModal();
  });
  document.getElementById('btn-mobile-open-project-admin')?.addEventListener('click', () => {
    closeMobileSidebar();
    window.openProjectAdminModal();
  });

  // Repliement de la boîte Outils Équipe
  document.getElementById('admin-toolbar-header')?.addEventListener('click', (ev) => {
    if (ev.target.closest('button') && ev.target.closest('button').id !== 'btn-toggle-admin-tools') return;
    const body = document.getElementById('admin-toolbar-body');
    if (body) setAdminToolsCollapsed(!body.classList.contains('hidden'));
  });

  // Formulaire Modale Auth
  document.getElementById('form-auth')?.addEventListener('submit', handleAuthSubmit);

  ['tab-auth-login', 'tab-auth-signup', 'tab-auth-reset'].forEach((id) => {
    const tabBtn = document.getElementById(id);
    tabBtn?.addEventListener('click', () => switchAuthTab(tabBtn.getAttribute('data-auth-tab')));
  });

  const btnTogglePwd = document.getElementById('btn-toggle-password');
  btnTogglePwd?.addEventListener('click', () => {
    const pwd = document.getElementById('auth-password');
    if (!pwd) return;
    const show = pwd.type === 'password';
    pwd.type = show ? 'text' : 'password';
    btnTogglePwd.innerHTML = show ? '<i class="fa-solid fa-eye-slash"></i>' : '<i class="fa-solid fa-eye"></i>';
  });

  // Autocomplétion commune à l'inscription Adhérent (Code Postal affiché, INSEE caché)
  const authCommuneInput = document.getElementById('auth-commune');
  const authCommuneInsee = document.getElementById('auth-commune-insee');
  const authCommuneSuggestions = document.getElementById('auth-commune-suggestions');
  let authCommuneTimer = null;

  authCommuneInput?.addEventListener('input', () => {
    if (authCommuneInsee) authCommuneInsee.value = '';
    const val = authCommuneInput.value.trim();
    if (authCommuneTimer) clearTimeout(authCommuneTimer);
    if (val.length < 2) {
      authCommuneSuggestions?.classList.add('hidden');
      return;
    }
    authCommuneTimer = setTimeout(async () => {
      const communes = await searchCommunesGeoApi(val);
      if (!authCommuneSuggestions) return;
      if (communes.length === 0) {
        authCommuneSuggestions.classList.add('hidden');
        return;
      }
      authCommuneSuggestions.innerHTML = '';
      communes.forEach((c) => {
        const cp = extractPrimaryPostalCode(c, c.code);
        const li = document.createElement('li');
        li.className = 'px-2.5 py-1.5 hover:bg-emerald-50 cursor-pointer flex items-center justify-between gap-2';
        li.innerHTML = `
          <span class="font-semibold text-slate-800 truncate">${escapeHtml(c.nom)}</span>
          <span class="text-[10px] font-mono text-slate-500 shrink-0">${escapeHtml(cp || '—')}</span>
        `;
        li.addEventListener('click', () => {
          authCommuneInput.value = formatCommuneWithCp(c.nom, cp, c.code);
          if (authCommuneInsee) authCommuneInsee.value = c.code;
          authCommuneSuggestions.classList.add('hidden');
        });
        authCommuneSuggestions.appendChild(li);
      });
      authCommuneSuggestions.classList.remove('hidden');
    }, 240);
  });
}
