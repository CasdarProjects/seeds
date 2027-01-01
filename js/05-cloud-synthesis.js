// =========================================================================
// CASDAR PROJECT — MODULE 05 (PARTIE 1 / 2) : SYNCHRO SUPABASE DURCIE (A1,
// A3, A10), VUE NATIONALE MASTER (POINTS COLORÉS), CORBEILLE, ACTIONS EN LOT
// & IMPORTATEUR PAR COMMUNE (AFFICHAGE CODE POSTAL, INSEE EN ARRIÈRE-PLAN)
// =========================================================================

const rpgImpSelectedCommunes = new Map();
let rpgImpLastSearchResults = [];
let rpgImpPreviewRows = [];
let activeAuditRoleTab = 'adherent';
let hideAdminUntouchedImportsInLog = true;
let notamRealtimeDebounceTimer = null;

let fireAssistantParsedDraft = {
  outerFc: null,
  gradingFc: null,
  outerHa: 0,
  gradingCount: 0,
  bounds: null
};

// =========================================================================
// 1. SYNCHRONISATION SUPABASE, VUE NATIONALE, BBOX, RETOUR PROSPECTION & LOT
// =========================================================================
function normalizeCloudParcelRow(row, contactsMap = null) {
  if (!row || !row.id || !isValidSafeParcelId(row.id)) return null;
  const d = (row.data && typeof row.data === 'object') ? row.data : {};
  const rawSlug = String(row.projet_slug || d.projet_slug || 'autoroute-pluie').trim().toLowerCase();
  const projetSlug = isValidProjectSlug(rawSlug) ? rawSlug : 'autoroute-pluie';

  let geom = extractPureGeometry(d.geometry || d.geojson || d.feature || d.geom || null);
  if (!geom && Array.isArray(d.coords) && d.coords.length >= 3) {
    const ring = d.coords.map((pt) => (Array.isArray(pt) ? [Number(pt[1]), Number(pt[0])] : [Number(pt.lng), Number(pt.lat)]));
    ring.push([ring[0][0], ring[0][1]]);
    geom = { type: 'Polygon', coordinates: [ring] };
  }

  // Correctif A3 : coordonnées lues uniquement depuis la table isolée adhesions_contacts
  const externalContact = contactsMap && contactsMap.has(row.id) ? contactsMap.get(row.id) : null;

  const rawStatus = row.status || d.status || (externalContact ? 'demande_adhesion' : 'a_verifier');
  const status = STATUS_CONFIG[rawStatus] ? rawStatus : (externalContact ? 'demande_adhesion' : 'a_verifier');
  const family = getStatusFamily(status);

  // Correctif A10 : propriété déduite exclusivement de user_id (jamais de l'e-mail libre)
  const ownerUid = row.user_id || externalContact?.user_id || null;
  const isOwner = Boolean(currentUser && ownerUid && ownerUid === currentUser.id);

  let applicant = null;
  if (family === 'adhesion') {
    if (externalContact) {
      const prenom = String(externalContact.prenom || '').trim();
      const nom = String(externalContact.nom || '').trim();
      const fullName = [prenom, nom].filter(Boolean).join(' ').trim() || String(externalContact.name || '').trim();
      applicant = {
        user_id: ownerUid,
        prenom,
        nom,
        name: fullName,
        exploitation: String(externalContact.exploitation || '').trim(),
        phone: String(externalContact.phone || externalContact.telephone || '').trim(),
        email: String(externalContact.email || '').trim().toLowerCase(),
        submitted_at: externalContact.submitted_at || externalContact.submittedAt || row.updated_at || null
      };
    } else if (isOwner) {
      applicant = buildProfilContactFallback();
    }
  }

  const dateStr = formatToDateStr(d.dateStr || applicant?.submitted_at || row.updated_at);

  // Exclusion systématique des zones rouges drone (0 ha) et contrôle géodésique
  let surfaceHa = 0;
  if (status !== 'interdiction') {
    const rawHa = Number(d.surfaceHa) || 0;
    const geomHa = geom ? computeGeojsonAreaHa(geom) : 0;
    if (geomHa > 0 && (rawHa <= 0 || rawHa > geomHa * 1.20 || rawHa < geomHa * 0.80)) {
      surfaceHa = geomHa;
    } else {
      surfaceHa = rawHa > 0 ? Math.round(rawHa * 100) / 100 : geomHa;
    }
  }

  const rawChecklist = (d.checklist && typeof d.checklist === 'object') ? d.checklist : {};
  const rawCulture = String(d.culture || d.rpg || '').trim();
  const normalizedCulture = rawCulture ? normalizeCultureFormatB(rawCulture) : '';
  const notamExpiresAt = String(d.notam_expires_at || '').trim();

  return {
    id: String(row.id),
    projet_slug: projetSlug,
    user_id: ownerUid,
    isOwner,
    deleted: Boolean(row.deleted),
    updated_at: row.updated_at || null,
    status,
    family,
    name: String(d.name || (family === 'adhesion' ? (applicant?.name || dateStr) : '.')).trim(),
    dateStr,
    commune: String(d.commune || '').trim(),
    cadastreRef: String(d.cadastreRef || d.refCadastre || d.cadastre || '').trim(),
    surfaceHa,
    culture: normalizedCulture,
    rawCultureDb: rawCulture,
    note: String(d.note || d.notes || '').trim(),
    notam_expires_at: notamExpiresAt,
    checklist: {
      acces: Boolean(rawChecklist.acces ?? d.chkAcces ?? false),
      obstacle: Boolean(rawChecklist.obstacle ?? d.chkObstacle ?? false),
      aero: Boolean(rawChecklist.aero ?? d.chkAero ?? false)
    },
    applicant,
    geometry: geom
  };
}

function computeFallbackGlobalSurfaces(parcelList) {
  let prospCount = 0;
  let prospHa = 0;
  let adhCount = 0;
  let adhHa = 0;
  let trashCount = 0;
  const activeSlug = getActiveProjectSlug();

  (parcelList || []).forEach((p) => {
    if (!p) return;
    if (activeSlug && p.projet_slug && p.projet_slug !== activeSlug) return;
    if (p.deleted) {
      trashCount += 1;
      return;
    }
    if (p.status === 'interdiction' || isNotamParcelExpiredClient(p)) return;

    const ha = Number(p.surfaceHa) || 0;
    if (p.family === 'adhesion') {
      adhCount += 1;
      adhHa += ha;
    } else {
      prospCount += 1;
      prospHa += ha;
    }
  });

  globalSurfaces = {
    prospection: { count: prospCount, surface_ha: Math.round(prospHa * 100) / 100 },
    adhesion: { count: adhCount, surface_ha: Math.round(adhHa * 100) / 100 },
    corbeille_count: trashCount
  };
  updateGlobalSurfacesUI();
}

async function loadGlobalSurfaces() {
  if (!supabaseClient || welcomePortalOpenOnBoot) return;
  try {
    const { data, error } = await supabaseClient.rpc('get_global_surfaces', {
      p_projet_slug: getActiveProjectSlug()
    });
    if (error) throw error;
    if (data && typeof data === 'object') {
      globalSurfaces = {
        prospection: {
          count: Number(data.prospection?.count ?? 0),
          surface_ha: Number(data.prospection?.surface_ha ?? 0)
        },
        adhesion: {
          count: Number(data.adhesion?.count ?? 0),
          surface_ha: Number(data.adhesion?.surface_ha ?? 0)
        },
        corbeille_count: Number(data.corbeille_count ?? 0)
      };
      updateGlobalSurfacesUI();
    }
  } catch (err) {
    console.warn('Repli calcul local des surfaces :', err);
    computeFallbackGlobalSurfaces(parcels);
  }
}

// Correctif A3 : filtre explicite sur user_id pour les contacts et parcelles propres de l'adhérent
async function loadAdherentOwnParcels() {
  if (!supabaseClient || !currentUser || !isAdherent()) {
    adherentOwnParcels = [];
    updateGlobalSurfacesUI();
    return [];
  }

  try {
    const contactsMap = new Map();
    const { data: contactRows } = await supabaseClient
      .from('adhesions_contacts')
      .select('*')
      .eq('user_id', currentUser.id);

    if (Array.isArray(contactRows)) {
      contactRows.forEach((c) => {
        if (c?.parcelle_id && isValidSafeParcelId(c.parcelle_id)) {
          contactsMap.set(c.parcelle_id, c);
        }
      });
    }

    const { data: ownRows } = await supabaseClient
      .from('parcelles')
      .select('id, projet_slug, user_id, status, family, deleted, updated_at, data')
      .eq('user_id', currentUser.id);

    const rowsById = new Map();
    (ownRows || []).forEach((r) => {
      if (r?.id && isValidSafeParcelId(r.id)) rowsById.set(r.id, r);
    });

    adherentOwnParcels = Array.from(rowsById.values())
      .map((r) => normalizeCloudParcelRow(r, contactsMap))
      .filter((p) => p && p.user_id === currentUser.id);

    updateGlobalSurfacesUI();
    return adherentOwnParcels;
  } catch (err) {
    console.warn('Chargement des îlots personnels adhérent ignoré :', err);
    return [];
  }
}

async function fetchAllRowsPaginated(tableName, selectCols, orderCol, projectSlug = null) {
  const PAGE_SIZE = 1000;
  let allRows = [];
  let from = 0;

  while (true) {
    let query = supabaseClient.from(tableName).select(selectCols);
    if (projectSlug) query = query.eq('projet_slug', projectSlug);
    const { data, error } = await query
      .order(orderCol, { ascending: true })
      .range(from, from + PAGE_SIZE - 1);

    if (error) throw error;
    const batch = Array.isArray(data) ? data : [];
    allRows = allRows.concat(batch);
    if (batch.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }
  return allRows;
}

async function fetchContactsForParcelIds(parcelIds = []) {
  const contactsMap = new Map();
  if (!supabaseClient || !currentUser || parcelIds.length === 0) return contactsMap;

  const safeIds = parcelIds.filter((id) => isValidSafeParcelId(id));
  const CHUNK = 250;
  for (let i = 0; i < safeIds.length; i += CHUNK) {
    const slice = safeIds.slice(i, i + CHUNK);
    let query = supabaseClient
      .from('adhesions_contacts')
      .select('*')
      .in('parcelle_id', slice);

    if (!isAnyAdmin()) {
      query = query.eq('user_id', currentUser.id);
    }

    const { data } = await query;
    if (Array.isArray(data)) {
      data.forEach((c) => {
        if (c?.parcelle_id) contactsMap.set(c.parcelle_id, c);
      });
    }
  }
  return contactsMap;
}

async function fetchBboxParcelsAllPages(bboxArgs) {
  const PAGE_SIZE = 1000;
  let allRows = [];
  let from = 0;

  for (let page = 0; page < 25; page += 1) {
    const query = supabaseClient.rpc('get_parcelles_in_bbox', bboxArgs);
    if (typeof query.range !== 'function') {
      const single = await query;
      if (single.error) throw single.error;
      return Array.isArray(single.data) ? single.data : [];
    }
    const { data, error } = await query.range(from, from + PAGE_SIZE - 1);
    if (error) {
      if (page === 0) {
        const fallback = await supabaseClient.rpc('get_parcelles_in_bbox', bboxArgs);
        if (fallback.error) throw fallback.error;
        return Array.isArray(fallback.data) ? fallback.data : [];
      }
      break;
    }
    const batch = Array.isArray(data) ? data : [];
    allRows = allRows.concat(batch);
    if (batch.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }
  return allRows;
}

// Chargement ultra-léger des centroïdes colorés pour la Vue nationale Master
async function fetchNationalOverviewPointsAllPages() {
  if (!supabaseClient || !isMaster()) return [];
  const PAGE_SIZE = 2000;
  let allPts = [];
  let from = 0;

  for (let page = 0; page < 25; page += 1) {
    const query = supabaseClient.rpc('get_national_parcelles_overview');
    if (typeof query.range !== 'function') {
      const single = await query;
      if (single.error) throw single.error;
      allPts = Array.isArray(single.data) ? single.data : [];
      break;
    }
    const { data, error } = await query.range(from, from + PAGE_SIZE - 1);
    if (error) {
      if (page === 0) {
        const fallback = await supabaseClient.rpc('get_national_parcelles_overview');
        if (fallback.error) throw fallback.error;
        allPts = Array.isArray(fallback.data) ? fallback.data : [];
      }
      break;
    }
    const batch = Array.isArray(data) ? data : [];
    allPts = allPts.concat(batch);
    if (batch.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }

  return allPts.filter((pt) =>
    pt &&
    isValidSafeParcelId(pt.id) &&
    Number.isFinite(Number(pt.center_lat)) &&
    Number.isFinite(Number(pt.center_lng))
  );
}

async function fetchParcelsFromCloud(forceReload = true) {
  if (welcomePortalOpenOnBoot) return;
  if (!supabaseClient || !map) {
    if (typeof renderParcelsOnMapAndList === 'function') renderParcelsOnMapAndList();
    return;
  }
  if (!forceReload && !isNationalMasterView && isAdmin() && adminAllParcelsLoaded) return;

  if (isFetchingParcels) {
    if (forceReload) pendingForceParcelsReload = true;
    return;
  }
  isFetchingParcels = true;
  const refreshIcon = document.getElementById('icon-refresh-data');
  refreshIcon?.classList.add('fa-spin');

  const activeSlug = getActiveProjectSlug();

  try {
    // 1. Cas particulier : Vue nationale Master (points colorés sous zoom 13, polygones BBOX dès zoom 13)
    if (isNationalMasterView && isMaster()) {
      adminAllParcelsLoaded = false;

      if (forceReload || !nationalOverviewLoaded) {
        try {
          const [pts] = await Promise.all([
            fetchNationalOverviewPointsAllPages(),
            loadGlobalSurfaces()
          ]);
          nationalOverviewPoints = pts;
          nationalOverviewLoaded = true;
        } catch (natErr) {
          console.warn('RPC get_national_parcelles_overview indisponible, repli BBOX :', natErr);
          nationalOverviewLoaded = false;
        }
      }

      const needPolygonsInNational =
        uiState.showTrash ||
        !nationalOverviewLoaded ||
        map.getZoom() >= NATIONAL_VIEW_POLYGON_MIN_ZOOM;

      if (!needPolygonsInNational) {
        parcels = [];
        parcelsById = new Map();
        const countablePts = nationalOverviewPoints.filter((pt) => pt.status !== 'interdiction').length;
        setSupabaseBadgeState('ok', `Vue nationale (${countablePts} pts)`);
        if (typeof refreshDynamicAdminSubfilters === 'function') refreshDynamicAdminSubfilters();
        updateGlobalSurfacesUI();
        if (typeof renderParcelsOnMapAndList === 'function') renderParcelsOnMapAndList();
        return;
      }

      const paddedBounds = map.getBounds().pad(0.20);
      const bboxArgs = {
        min_lat: Math.max(-90, paddedBounds.getSouth()),
        min_lng: Math.max(-180, paddedBounds.getWest()),
        max_lat: Math.min(90, paddedBounds.getNorth()),
        max_lng: Math.min(180, paddedBounds.getEast()),
        p_projet_slug: null
      };

      const bboxRows = await fetchBboxParcelsAllPages(bboxArgs);
      const adhIds = (bboxRows || []).filter((r) => r.family === 'adhesion').map((r) => r.id);
      const contactsMap = await fetchContactsForParcelIds(adhIds);
      const loadedNationalParcels = (bboxRows || [])
        .map((r) => normalizeCloudParcelRow(r, contactsMap))
        .filter((p) => p && (!p.deleted ? !isNotamParcelExpiredClient(p) : true));

      if (!nationalOverviewLoaded) {
        nationalOverviewPoints = loadedNationalParcels
          .filter((p) => !p.deleted && p.geometry)
          .map((p) => {
            const c = getGeometryCenterLatLng(p.geometry);
            return c ? {
              id: p.id,
              projet_slug: p.projet_slug,
              status: p.status,
              family: p.family,
              commune: p.commune,
              surface_ha: p.surfaceHa,
              center_lat: c.lat,
              center_lng: c.lng
            } : null;
          })
          .filter(Boolean);
      }

      parcels = loadedNationalParcels;
      parcelsById = new Map(parcels.map((p) => [p.id, p]));
      setSupabaseBadgeState('ok', `Vue nationale (zoom local · ${parcels.length})`);
      if (typeof refreshDynamicAdminSubfilters === 'function') refreshDynamicAdminSubfilters();
      updateGlobalSurfacesUI();
      if (typeof renderParcelsOnMapAndList === 'function') renderParcelsOnMapAndList();
      return;
    }

    let loadedParcels = [];

    if (isAdmin() && !isNationalMasterView && activeSlug) {
      // 2. Mode Admin sur un projet précis : chargement complet du secteur sans BBOX
      const tableRows = await fetchAllRowsPaginated(
        'parcelles',
        'id, projet_slug, user_id, status, family, deleted, updated_at, data',
        'id',
        activeSlug
      );
      const adhIds = tableRows.filter((r) => r.family === 'adhesion').map((r) => r.id);
      const contactsMap = await fetchContactsForParcelIds(adhIds);

      loadedParcels = tableRows
        .map((r) => normalizeCloudParcelRow(r, contactsMap))
        .filter((p) => p && (p.deleted || !isNotamParcelExpiredClient(p)));

      adminAllParcelsLoaded = true;
      computeFallbackGlobalSurfaces(loadedParcels);
    } else {
      // 3. Mode Visiteur ou Adhérent : chargement BBOX paginé via RPC anonymisée
      adminAllParcelsLoaded = false;
      const paddedBounds = map.getBounds().pad(0.20);
      const bboxArgs = {
        min_lat: Math.max(-90, paddedBounds.getSouth()),
        min_lng: Math.max(-180, paddedBounds.getWest()),
        max_lat: Math.min(90, paddedBounds.getNorth()),
        max_lng: Math.min(180, paddedBounds.getEast()),
        p_projet_slug: activeSlug
      };

      const [bboxRows, ownList] = await Promise.all([
        fetchBboxParcelsAllPages(bboxArgs),
        isAdherent() ? loadAdherentOwnParcels() : Promise.resolve([]),
        loadGlobalSurfaces()
      ]);

      loadedParcels = (bboxRows || [])
        .map((r) => normalizeCloudParcelRow(r, null))
        .filter(Boolean);

      if (isAdherent() && Array.isArray(ownList) && ownList.length > 0) {
        const byId = new Map(loadedParcels.map((p) => [p.id, p]));
        ownList
          .filter((ownP) => !activeSlug || ownP.projet_slug === activeSlug)
          .forEach((ownP) => byId.set(ownP.id, ownP));
        loadedParcels = Array.from(byId.values());
      }

      if (uiState.showTrash && currentUser) {
        let trashQuery = supabaseClient
          .from('parcelles')
          .select('id, projet_slug, user_id, status, family, deleted, updated_at, data')
          .eq('deleted', true);
        if (activeSlug) trashQuery = trashQuery.eq('projet_slug', activeSlug);
        if (!isAdmin()) trashQuery = trashQuery.eq('user_id', currentUser.id);

        const { data: trashRows } = await trashQuery;
        if (Array.isArray(trashRows) && trashRows.length > 0) {
          const tContacts = await fetchContactsForParcelIds(trashRows.map((t) => t.id));
          const seenIds = new Set(loadedParcels.map((p) => p.id));
          trashRows
            .map((r) => normalizeCloudParcelRow(r, tContacts))
            .filter(Boolean)
            .forEach((tp) => {
              if (!seenIds.has(tp.id)) loadedParcels.push(tp);
            });
        }
      }
    }

    parcels = loadedParcels;
    parcelsById = new Map(parcels.map((p) => [p.id, p]));
    const activeCount = parcels.filter((p) => !p.deleted && p.status !== 'interdiction').length;
    setSupabaseBadgeState(
      'ok',
      isAdmin() && !isNationalMasterView ? `Secteur chargé (${activeCount})` : 'Supabase synchronisé'
    );

    if (typeof refreshDynamicAdminSubfilters === 'function') refreshDynamicAdminSubfilters();
    updateGlobalSurfacesUI();
    if (typeof renderParcelsOnMapAndList === 'function') renderParcelsOnMapAndList();
  } catch (err) {
    console.error('Erreur chargement parcelles Supabase :', err);
    setSupabaseBadgeState('error', 'Erreur lecture cloud');
  } finally {
    isFetchingParcels = false;
    refreshIcon?.classList.remove('fa-spin');
    if (pendingForceParcelsReload) {
      pendingForceParcelsReload = false;
      fetchParcelsFromCloud(true);
    }
  }
}

async function loadParcelsInViewport() {
  if (welcomePortalOpenOnBoot) return;
  if (!isNationalMasterView && isAdmin() && adminAllParcelsLoaded) return;
  await fetchParcelsFromCloud(false);
}

async function syncParcelToCloud(parcel, contactInfo = null, options = {}) {
  if (!supabaseClient) {
    showToast('Connexion Supabase absente.', 'error');
    return false;
  }
  if (!currentUser) {
    showToast('Veuillez vous connecter pour enregistrer un îlot.', 'warning');
    openAuthModal('adherent', 'login');
    return false;
  }

  const simplifiedGeom = simplifyParcelGeometry(parcel.geometry);
  if (!simplifiedGeom) {
    showToast('Géométrie de l’îlot manquante ou invalide.', 'error');
    return false;
  }

  const rawSlug = String(parcel.projet_slug || getActiveProjectSlug() || 'autoroute-pluie').trim().toLowerCase();
  const projetSlug = isValidProjectSlug(rawSlug) ? rawSlug : 'autoroute-pluie';
  const userIsProjAdmin = canAdminProject(projetSlug);

  const keepAdherentStatus = Boolean(!userIsProjAdmin && options.preserveAdherentStatus && STATUS_CONFIG[parcel.status]);
  const effectiveStatus = !userIsProjAdmin
    ? (keepAdherentStatus ? parcel.status : 'demande_adhesion')
    : (STATUS_CONFIG[parcel.status] ? parcel.status : 'a_verifier');
  const effectiveFamily = getStatusFamily(effectiveStatus);
  const dateStr = (!userIsProjAdmin && !keepAdherentStatus) ? todayDateStr() : formatToDateStr(parcel.dateStr);

  const geomHa = computeGeojsonAreaHa(simplifiedGeom);
  const rawHa = Number(parcel.surfaceHa) || 0;
  const surfaceHa = effectiveStatus === 'interdiction'
    ? 0
    : ((geomHa > 0 && (rawHa <= 0 || rawHa > geomHa * 1.20 || rawHa < geomHa * 0.80)) ? geomHa : Math.round(rawHa * 100) / 100);

  const ownerUserId = effectiveFamily === 'prospection'
    ? null
    : (!userIsProjAdmin ? currentUser.id : (parcel.user_id || contactInfo?.user_id || null));

  const normalizedCulture = parcel.culture ? normalizeCultureFormatB(parcel.culture) : '';
  const storedName = effectiveFamily === 'adhesion'
    ? dateStr
    : (String(parcel.name || '.').trim() || '.');

  const safeId = sanitizeSafeParcelId(
    parcel.id,
    effectiveStatus === 'interdiction' ? 'uas' : (effectiveFamily === 'adhesion' ? 'adh' : 'ilot')
  );

  // Correctif A3 : aucune coordonnée personnelle dans parcelles.data
  const dataPayload = {
    projet_slug: projetSlug,
    geometry: simplifiedGeom,
    name: storedName,
    dateStr,
    status: effectiveStatus,
    family: effectiveFamily,
    commune: String(parcel.commune || '').trim(),
    cadastreRef: String(parcel.cadastreRef || '').trim(),
    surfaceHa,
    culture: normalizedCulture,
    note: String(parcel.note || '').trim(),
    checklist: {
      acces: Boolean(parcel.checklist?.acces),
      obstacle: Boolean(parcel.checklist?.obstacle),
      aero: Boolean(parcel.checklist?.aero)
    }
  };

  if (effectiveStatus === 'interdiction' && parcel.notam_expires_at) {
    dataPayload.notam_expires_at = String(parcel.notam_expires_at).trim();
  }

  const rowPayload = {
    id: safeId,
    projet_slug: projetSlug,
    user_id: ownerUserId,
    status: effectiveStatus,
    family: effectiveFamily,
    deleted: Boolean(parcel.deleted),
    updated_at: new Date().toISOString(),
    data: dataPayload
  };

  try {
    const { error: parcelErr } = await supabaseClient
      .from('parcelles')
      .upsert(rowPayload, { onConflict: 'id' });
    if (parcelErr) throw parcelErr;

    parcel.id = safeId;

    if (effectiveFamily === 'adhesion' && contactInfo) {
      const prenom = String(contactInfo.prenom || '').trim();
      const nom = String(contactInfo.nom || '').trim();
      const fullName = [prenom, nom].filter(Boolean).join(' ').trim() || String(contactInfo.name || '').trim();
      const exploitation = String(contactInfo.exploitation || '').trim();
      const phone = String(contactInfo.phone || '').trim();
      const email = (!userIsProjAdmin && currentUser.email)
        ? currentUser.email.trim().toLowerCase()
        : String(contactInfo.email || '').trim().toLowerCase();

      if (prenom || nom || fullName || exploitation || phone || email || ownerUserId) {
        const { error: contactErr } = await supabaseClient
          .from('adhesions_contacts')
          .upsert({
            parcelle_id: rowPayload.id,
            user_id: ownerUserId,
            prenom: prenom || null,
            nom: nom || null,
            name: fullName || null,
            exploitation: exploitation || null,
            phone: phone || null,
            email: email || null,
            submitted_at: contactInfo.submitted_at || dateStrToTimestamptz(dateStr),
            updated_at: new Date().toISOString()
          }, { onConflict: 'parcelle_id' });
        if (contactErr) throw contactErr;
      }
    } else if (userIsProjAdmin && effectiveFamily === 'prospection') {
      try {
        await supabaseClient.from('adhesions_contacts').delete().eq('parcelle_id', rowPayload.id);
      } catch (_) { /* ignore */ }
    }

    if (
      userIsProjAdmin &&
      !rowPayload.deleted &&
      !options.skipProspectionCleanup &&
      ['adhesion_validee', 'operationnel'].includes(effectiveStatus)
    ) {
      await reconcileProspectionUnderValidatedAdhesion([{
        id: rowPayload.id,
        projet_slug: projetSlug,
        geometry: simplifiedGeom
      }]);
    }

    return true;
  } catch (err) {
    console.error('Erreur syncParcelToCloud :', err);
    showToast(`Échec de l'enregistrement Supabase : ${err.message || 'erreur réseau'}`, 'error');
    return false;
  }
}

// --- Réconciliation géométrique Prospection <-> Adhésion & Retour Corbeille ---
async function reconcileProspectionUnderValidatedAdhesion(validatedList) {
  if (!supabaseClient || !Array.isArray(validatedList) || validatedList.length === 0) return 0;

  let touchedCount = 0;

  for (const adh of validatedList) {
    const pSlug = adh?.projet_slug || getActiveProjectSlug();
    if (!canAdminProject(pSlug)) continue;

    const adhGeom = extractPureGeometry(adh?.geometry);
    if (!adhGeom) continue;

    let adhFeat;
    let adhBbox;
    try {
      adhFeat = turf.feature(adhGeom);
      adhBbox = turf.bbox(adhFeat);
    } catch (_) { continue; }

    const prospectionCandidates = (parcels || []).filter(
      (p) => p && !p.deleted && (!pSlug || p.projet_slug === pSlug) && p.family === 'prospection' && p.status !== 'interdiction' && p.geometry
    );

    for (const prosp of prospectionCandidates) {
      if (prosp._absorbedByValidation || prosp.id === adh.id || !prosp.geometry) continue;
      try {
        const prospFeat = turf.feature(prosp.geometry);
        const pBbox = turf.bbox(prospFeat);
        if (adhBbox[2] < pBbox[0] || adhBbox[0] > pBbox[2] || adhBbox[3] < pBbox[1] || adhBbox[1] > pBbox[3]) continue;
        if (!turf.booleanIntersects(prospFeat, adhFeat)) continue;

        const inter = turf.intersect(prospFeat, adhFeat);
        if (!inter || turf.area(inter) < 30) continue;

        const diff = turf.difference(prospFeat, adhFeat);
        const cleaned = safeCleanDiffGeom(diff, false);
        const remHa = cleaned ? computeGeojsonAreaHa(cleaned) : 0;

        if (!cleaned || remHa < 0.03) {
          const { error: delErr } = await supabaseClient.from('parcelles').delete().eq('id', prosp.id);
          if (!delErr) {
            prosp._absorbedByValidation = true;
            touchedCount += 1;
          }
        } else {
          const simpRem = simplifyParcelGeometry(cleaned);
          const nextData = {
            projet_slug: prosp.projet_slug || pSlug,
            geometry: simpRem,
            name: prosp.name || '.',
            dateStr: prosp.dateStr || todayDateStr(),
            status: prosp.status,
            family: 'prospection',
            commune: prosp.commune || '',
            cadastreRef: prosp.cadastreRef || '',
            surfaceHa: remHa,
            culture: prosp.culture || '',
            note: prosp.note || '',
            checklist: prosp.checklist || { acces: false, obstacle: false, aero: false }
          };
          const { error: updErr } = await supabaseClient
            .from('parcelles')
            .update({ data: nextData, updated_at: new Date().toISOString() })
            .eq('id', prosp.id);
          if (!updErr) {
            prosp.geometry = simpRem;
            prosp.surfaceHa = remHa;
            touchedCount += 1;
          }
        }
      } catch (err) {
        console.warn('Découpe prospection sous adhésion ignorée sur', prosp.id, err);
      }
    }
  }
  return touchedCount;
}

function subtractExistingActiveParcels(targetGeom, excludeParcelId = '', minKeepHa = 0.005, projetSlug = null) {
  let workGeom = extractPureGeometry(targetGeom);
  if (!workGeom) return null;

  const slug = projetSlug || getActiveProjectSlug();
  const others = (parcels || []).filter(
    (p) => p && !p.deleted && p.id !== excludeParcelId && (!slug || p.projet_slug === slug) && p.status !== 'interdiction' && p.geometry
  );

  for (const other of others) {
    try {
      const wFeat = turf.feature(workGeom);
      const oFeat = turf.feature(other.geometry);
      const wb = turf.bbox(wFeat);
      const ob = turf.bbox(oFeat);
      if (wb[2] < ob[0] || wb[0] > ob[2] || wb[3] < ob[1] || wb[1] > ob[3]) continue;
      if (!turf.booleanIntersects(wFeat, oFeat)) continue;

      const inter = turf.intersect(wFeat, oFeat);
      if (!inter || turf.area(inter) < 25) continue;

      const diff = turf.difference(wFeat, oFeat);
      const cleaned = safeCleanDiffGeom(diff, false);
      if (!cleaned || computeGeojsonAreaHa(cleaned) < minKeepHa) return null;
      workGeom = simplifyParcelGeometry(cleaned);
    } catch (_) { /* ignore */ }
  }
  return computeGeojsonAreaHa(workGeom) >= minKeepHa ? workGeom : null;
}

async function insertReturnedProspectionGeometry({ geometry, areaHa, commune = '', culture = '', cadastreRef = '', note = '', projetSlug = null }) {
  if (!supabaseClient || !geometry || areaHa < 0.005) return false;
  const simp = simplifyParcelGeometry(geometry);
  if (!simp) return false;

  const slug = projetSlug || getActiveProjectSlug() || 'autoroute-pluie';
  const { error } = await supabaseClient.rpc('return_geometry_to_prospection', {
    p_geometry: simp,
    p_surface_ha: areaHa,
    p_commune: commune,
    p_culture: culture,
    p_cadastre_ref: cadastreRef,
    p_note: note,
    p_projet_slug: slug
  });

  if (!error) return true;
  console.warn('RPC return_geometry_to_prospection :', error);
  return false;
}

async function maybeReturnRemovedPieceToProspection(oldGeom, newGeom, sourceParcel) {
  if (!supabaseClient || !oldGeom || !newGeom) return false;
  try {
    const slug = sourceParcel?.projet_slug || getActiveProjectSlug();
    const diff = turf.difference(turf.feature(oldGeom), turf.feature(newGeom));
    const cleaned = safeCleanDiffGeom(diff, true);
    if (!cleaned || computeGeojsonAreaHa(cleaned) < 0.03) return false;

    const uncovered = subtractExistingActiveParcels(cleaned, sourceParcel?.id || '', 0.03, slug);
    if (!uncovered) return false;

    const areaHa = computeGeojsonAreaHa(uncovered);
    if (areaHa < 0.03) return false;

    const ok = await insertReturnedProspectionGeometry({
      geometry: uncovered,
      areaHa,
      commune: sourceParcel?.commune || '',
      culture: sourceParcel?.culture || '',
      cadastreRef: '',
      note: 'Zone retirée d’un îlot d’adhésion — remise en prospection à vérifier',
      projetSlug: slug
    });
    if (ok) {
      showToast(`Zone retirée (${formatHa(areaHa)}) remise en Prospection « À vérifier ».`, 'info', 4200);
    }
    return ok;
  } catch (err) {
    console.warn('Retour en prospection de la partie retirée ignoré :', err);
    return false;
  }
}

async function maybeReturnFullParcelToProspection(parcel) {
  if (!supabaseClient || !parcel?.geometry) return false;
  try {
    const slug = parcel.projet_slug || getActiveProjectSlug();
    const uncovered = subtractExistingActiveParcels(parcel.geometry, parcel.id, 0.005, slug);
    if (!uncovered) return false;
    const areaHa = computeGeojsonAreaHa(uncovered);
    if (areaHa < 0.005) return false;

    return await insertReturnedProspectionGeometry({
      geometry: uncovered,
      areaHa,
      commune: parcel.commune || '',
      culture: parcel.culture || '',
      cadastreRef: parcel.cadastreRef || '',
      note: 'Adhésion mise à la corbeille — remise en prospection à vérifier',
      projetSlug: slug
    });
  } catch (err) {
    console.warn('Retour complet en prospection ignoré :', err);
    return false;
  }
}

// --- Corbeille, Suppression & Actions en Lot par paquets de 80 ---
window.moveParcelToTrash = async function moveParcelToTrash(parcelId) {
  if (!isValidSafeParcelId(parcelId)) return;
  const parcel = parcelsById.get(parcelId) || adherentOwnParcels.find((x) => x.id === parcelId);
  if (!parcel || !canUserEditParcel(parcel)) return;

  const isAdhParcel = parcel.family === 'adhesion';
  const confirmed = await confirmDialog({
    title: 'Mettre cet îlot à la corbeille ?',
    message: isAdhParcel
      ? 'L’îlot sera déplacé dans la corbeille et sa surface non couverte reviendra automatiquement en couche Prospection (« À vérifier ») sans vos coordonnées.'
      : 'L’îlot sera masqué de la carte active mais pourra être restauré depuis la corbeille.',
    confirmText: 'Mettre à la corbeille',
    danger: true
  });
  if (!confirmed) return;

  try {
    const { error } = await supabaseClient
      .from('parcelles')
      .update({ deleted: true, updated_at: new Date().toISOString() })
      .eq('id', parcelId);
    if (error) throw error;

    let returnedToProsp = false;
    if (isAdhParcel) {
      returnedToProsp = await maybeReturnFullParcelToProspection(parcel);
    }

    closeModal('modal-ilot');
    map?.closePopup();
    showToast(
      returnedToProsp
        ? 'Îlot mis à la corbeille et surface remise en Prospection (À vérifier).'
        : 'Îlot déplacé dans la corbeille.',
      'info'
    );
    await fetchParcelsFromCloud(true);
  } catch (err) {
    showToast(`Impossible de déplacer dans la corbeille : ${err.message}`, 'error');
  }
};

window.restoreParcelFromTrash = async function restoreParcelFromTrash(parcelId) {
  if (!isValidSafeParcelId(parcelId)) return;
  const parcel = parcelsById.get(parcelId) || adherentOwnParcels.find((x) => x.id === parcelId);
  if (!parcel || !canUserEditParcel(parcel)) return;

  try {
    const { error } = await supabaseClient
      .from('parcelles')
      .update({ deleted: false, updated_at: new Date().toISOString() })
      .eq('id', parcelId);
    if (error) throw error;

    if (
      canAdminProject(parcel.projet_slug || getActiveProjectSlug()) &&
      ['adhesion_validee', 'operationnel'].includes(parcel.status) &&
      parcel.geometry
    ) {
      await reconcileProspectionUnderValidatedAdhesion([parcel]);
    }

    closeModal('modal-ilot');
    showToast('Îlot restauré sur la carte.', 'success');
    await fetchParcelsFromCloud(true);
  } catch (err) {
    showToast(`Impossible de restaurer l'îlot : ${err.message}`, 'error');
  }
};

window.hardDeleteParcel = async function hardDeleteParcel(parcelId) {
  if (!isValidSafeParcelId(parcelId)) return;
  const parcel = parcelsById.get(parcelId) || adherentOwnParcels.find((x) => x.id === parcelId);
  if (!parcel || !canUserEditParcel(parcel)) return;

  const confirmed = await confirmDialog({
    title: 'Suppression définitive',
    message: 'Cette opération supprimera définitivement cet îlot et ses coordonnées associées. Continuer ?',
    confirmText: 'Supprimer définitivement',
    danger: true
  });
  if (!confirmed) return;

  try {
    const { error } = await supabaseClient.from('parcelles').delete().eq('id', parcelId);
    if (error) throw error;

    closeModal('modal-ilot');
    map?.closePopup();
    showToast('Îlot supprimé définitivement.', 'success');
    await fetchParcelsFromCloud(true);
  } catch (err) {
    showToast(`Échec de la suppression définitive : ${err.message}`, 'error');
  }
};

async function emptyAllTrash() {
  const slug = getActiveProjectSlug();
  if (!isAdmin() || !supabaseClient || !slug) return;

  const confirmed = await confirmDialog({
    title: 'Vider la corbeille de ce projet ?',
    message: `Tous les îlots placés dans la corbeille du projet « ${activeProject?.nom || slug} » seront supprimés définitivement.`,
    confirmText: 'Vider la corbeille',
    danger: true
  });
  if (!confirmed) return;

  try {
    const { error } = await supabaseClient
      .from('parcelles')
      .delete()
      .eq('projet_slug', slug)
      .eq('deleted', true);
    if (error) throw error;

    showToast('La corbeille du projet a été vidée.', 'success');
    await fetchParcelsFromCloud(true);
  } catch (err) {
    showToast(`Impossible de vider la corbeille : ${err.message}`, 'error');
  }
}

async function applyBatchStatusChange() {
  if (!isAdmin() || !supabaseClient) return;
  const ids = Array.from(batchSelectedIds || []).filter((id) => isValidSafeParcelId(id));
  if (ids.length === 0) {
    showToast('Cochez au moins un îlot dans la liste.', 'warning');
    return;
  }

  const targetStatus = document.getElementById('batch-target-status')?.value || 'a_verifier';
  const targetFamily = getStatusFamily(targetStatus);
  const statusLabel = STATUS_CONFIG[targetStatus]?.label || targetStatus;
  const selectedParcels = ids.map((id) => parcelsById.get(id)).filter(Boolean);
  const sumHa = selectedParcels.reduce((a, p) => a + (p.status === 'interdiction' ? 0 : (Number(p.surfaceHa) || 0)), 0);

  const confirmed = await confirmDialog({
    title: `Modifier le statut de ${selectedParcels.length} îlot(s) ?`,
    message: `Les ${selectedParcels.length} îlot(s) cochés (${formatHa(sumHa)}) passeront au statut « ${statusLabel} ».`,
    confirmText: 'Appliquer au lot',
    danger: false
  });
  if (!confirmed) return;

  const CHUNK_SIZE = 80;
  const nowIso = new Date().toISOString();
  isBulkImporting = true;
  setMapStatusPill(`Mise à jour du lot (0 / ${selectedParcels.length})…`, true);

  try {
    const rowsToUpsert = selectedParcels.map((p) => {
      const nextHa = targetStatus === 'interdiction'
        ? 0
        : (Number(p.surfaceHa) > 0 ? p.surfaceHa : computeGeojsonAreaHa(p.geometry));
      const dataObj = {
        projet_slug: p.projet_slug || getActiveProjectSlug() || 'autoroute-pluie',
        geometry: p.geometry,
        name: targetFamily === 'adhesion' ? p.dateStr : (p.name || '.'),
        dateStr: p.dateStr,
        status: targetStatus,
        family: targetFamily,
        commune: p.commune,
        cadastreRef: p.cadastreRef,
        surfaceHa: nextHa,
        culture: p.culture,
        note: p.note,
        checklist: p.checklist
      };
      if (targetStatus === 'interdiction' && p.notam_expires_at) {
        dataObj.notam_expires_at = p.notam_expires_at;
      }
      return {
        id: p.id,
        projet_slug: p.projet_slug || getActiveProjectSlug() || 'autoroute-pluie',
        user_id: targetFamily === 'prospection' ? null : (p.user_id || null),
        status: targetStatus,
        family: targetFamily,
        deleted: Boolean(p.deleted),
        updated_at: nowIso,
        data: dataObj
      };
    });

    for (let i = 0; i < rowsToUpsert.length; i += CHUNK_SIZE) {
      const chunk = rowsToUpsert.slice(i, i + CHUNK_SIZE);
      const { error } = await supabaseClient.from('parcelles').upsert(chunk, { onConflict: 'id' });
      if (error) throw error;
      setMapStatusPill(`Mise à jour du lot (${Math.min(rowsToUpsert.length, i + CHUNK_SIZE)} / ${rowsToUpsert.length})…`, true);
    }

    if (['adhesion_validee', 'operationnel'].includes(targetStatus)) {
      await reconcileProspectionUnderValidatedAdhesion(selectedParcels);
    }

    batchSelectedIds.clear();
    showToast(`${rowsToUpsert.length} îlot(s) passé(s) au statut « ${statusLabel} ».`, 'success');
  } catch (err) {
    showToast(`Échec de la mise à jour en lot : ${err.message}`, 'error');
  } finally {
    isBulkImporting = false;
    setMapStatusPill('');
    await fetchParcelsFromCloud(true);
  }
}

async function applyBatchMoveToTrash() {
  if (!isAdmin() || !supabaseClient) return;
  const ids = Array.from(batchSelectedIds || []).filter((id) => isValidSafeParcelId(id));
  if (ids.length === 0) {
    showToast('Cochez au moins un îlot à mettre à la corbeille.', 'warning');
    return;
  }

  const selectedParcels = ids.map((id) => parcelsById.get(id)).filter(Boolean);
  const snapshotAdhesions = selectedParcels
    .filter((p) => !p.deleted && p.family === 'adhesion' && p.geometry)
    .map((p) => JSON.parse(JSON.stringify(p)));

  const warnAdh = snapshotAdhesions.length > 0
    ? `\n(${snapshotAdhesions.length} dossier(s) d'adhésion retourneront automatiquement en Prospection « À vérifier »).`
    : '';

  const confirmed = await confirmDialog({
    title: `Mettre ${selectedParcels.length} îlot(s) à la corbeille ?`,
    message: `Les îlots cochés seront déplacés dans la corbeille.${warnAdh}`,
    confirmText: 'Mettre à la corbeille',
    danger: true
  });
  if (!confirmed) return;

  const CHUNK_SIZE = 80;
  const nowIso = new Date().toISOString();
  isBulkImporting = true;
  setMapStatusPill(`Mise à la corbeille (0 / ${ids.length})…`, true);

  try {
    for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
      const chunk = ids.slice(i, i + CHUNK_SIZE);
      const { error } = await supabaseClient
        .from('parcelles')
        .update({ deleted: true, updated_at: nowIso })
        .in('id', chunk);
      if (error) throw error;
    }

    for (const snap of snapshotAdhesions) {
      await maybeReturnFullParcelToProspection(snap);
    }

    batchSelectedIds.clear();
    showToast(`${ids.length} îlot(s) déplacé(s) dans la corbeille.`, 'info');
  } catch (err) {
    showToast(`Échec de la mise à la corbeille en lot : ${err.message}`, 'error');
  } finally {
    isBulkImporting = false;
    setMapStatusPill('');
    await fetchParcelsFromCloud(true);
  }
}

function initRealtimeSubscription() {
  if (!supabaseClient) return;
  if (realtimeChannel) {
    try { supabaseClient.removeChannel(realtimeChannel); } catch (_) { /* ignore */ }
  }

  const triggerRealtimeRefresh = () => {
    if (welcomePortalOpenOnBoot || isBulkImporting) return;
    if (['edit_geom', 'draw', 'cutout_split'].includes(currentTool)) return;
    if (realtimeDebounceTimer) clearTimeout(realtimeDebounceTimer);
    realtimeDebounceTimer = setTimeout(() => {
      fetchParcelsFromCloud(true);
    }, 650);
  };

  const triggerNotamSearchesRefresh = () => {
    if (welcomePortalOpenOnBoot || isNationalMasterView || !isAdmin()) return;
    if (notamRealtimeDebounceTimer) clearTimeout(notamRealtimeDebounceTimer);
    notamRealtimeDebounceTimer = setTimeout(() => {
      if (typeof window.loadProjectNotamSearches === 'function') {
        window.loadProjectNotamSearches(getActiveProjectSlug());
      }
    }, 500);
  };

  realtimeChannel = supabaseClient
    .channel('casdar-multi-sync')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'parcelles' }, triggerRealtimeRefresh)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'adhesions_contacts' }, triggerRealtimeRefresh)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'notam_recherches' }, triggerNotamSearchesRefresh)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'projets' }, () => {
      loadProjectsCatalogAndSynthesis();
    })
    .subscribe();
}

// =========================================================================
// 2. IMPORTATEUR PAR COMMUNE (CODE POSTAL EN AFFICHAGE, INSEE EN COULISSES)
// =========================================================================
function getProjectLastImportStorageKey() {
  const slug = getActiveProjectSlug() || 'autoroute-pluie';
  return `${STORAGE_KEYS.LAST_RPG_IMPORT}_${slug}`;
}

function logRpgImporter(msg, reset = false) {
  const el = document.getElementById('rpg-imp-log');
  if (!el) return;
  if (reset) el.textContent = msg;
  else el.textContent += `\n${msg}`;
  el.scrollTop = el.scrollHeight;
}

function setRpgImporterProgress(pct) {
  const bar = document.getElementById('rpg-imp-progress-bar');
  if (bar) bar.style.width = `${Math.max(0, Math.min(100, pct))}%`;
}

function refreshLastRpgImportBanner() {
  const infoEl = document.getElementById('rpg-last-import-info');
  const btnUndoModal = document.getElementById('btn-rpg-undo-last');
  const sidebarBar = document.getElementById('admin-undo-import-bar');
  const sidebarCount = document.getElementById('undo-last-import-count');

  let parsed = null;
  try {
    const raw = localStorage.getItem(getProjectLastImportStorageKey());
    parsed = raw ? JSON.parse(raw) : null;
  } catch (_) { parsed = null; }

  const hasBatch = Boolean(parsed && Array.isArray(parsed.ids) && parsed.ids.length > 0 && isAdmin() && !isNationalMasterView);

  if (hasBatch) {
    if (infoEl) {
      infoEl.textContent = `Dernier lot (${parsed.date || ''}) : ${parsed.ids.length} îlot(s) (${formatHa(parsed.totalHa || 0)}) sur ${parsed.communes || 'ce projet'}.`;
    }
    if (btnUndoModal) btnUndoModal.disabled = false;
    if (sidebarCount) sidebarCount.textContent = String(parsed.ids.length);
    sidebarBar?.classList.remove('hidden');
  } else {
    if (infoEl) infoEl.textContent = 'Aucun lot récent mémorisé sur ce projet dans ce navigateur.';
    if (btnUndoModal) btnUndoModal.disabled = true;
    sidebarBar?.classList.add('hidden');
  }
}

function renderRpgImpSelectedCommunes() {
  const box = document.getElementById('rpg-imp-selected-communes');
  if (!box) return;
  rpgImpPreviewRows = [];
  const commitBtn = document.getElementById('btn-rpg-imp-commit');
  if (commitBtn) commitBtn.disabled = true;

  if (rpgImpSelectedCommunes.size === 0) {
    box.innerHTML = '<span class="text-slate-400 italic">Aucune commune sélectionnée.</span>';
    return;
  }

  box.innerHTML = Array.from(rpgImpSelectedCommunes.values()).map((c) => {
    const displayLabel = formatCommuneWithCp(c.nom, c.cp, c.code);
    return `
      <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-sky-100 text-sky-950 border border-sky-300 font-bold">
        <span>${escapeHtml(displayLabel)}</span>
        <button type="button" data-rpg-imp-remove="${escapeHtml(c.code)}" class="text-sky-700 hover:text-red-600 font-extrabold">✕</button>
      </span>
    `;
  }).join('');

  box.querySelectorAll('[data-rpg-imp-remove]').forEach((btn) => {
    btn.addEventListener('click', () => {
      rpgImpSelectedCommunes.delete(btn.getAttribute('data-rpg-imp-remove'));
      renderRpgImpSelectedCommunes();
    });
  });
}

async function searchRpgImportCommunes() {
  const input = document.getElementById('rpg-imp-commune-input');
  const q = (input?.value || '').trim();
  if (q.length < 2) return;

  const results = await searchCommunesGeoApi(q);
  rpgImpLastSearchResults = results;

  const wrap = document.getElementById('rpg-imp-commune-results');
  const list = document.getElementById('rpg-imp-commune-results-list');
  if (!wrap || !list) return;

  if (results.length === 0) {
    wrap.classList.remove('hidden');
    list.innerHTML = '<span class="text-red-600 font-semibold">Aucune commune trouvée.</span>';
    return;
  }

  list.innerHTML = results.map((c) => {
    const cp = extractPrimaryPostalCode(c, c.code);
    const displayLabel = formatCommuneWithCp(c.nom, cp, c.code);
    return `
      <button type="button" data-rpg-imp-add="${escapeHtml(c.code)}"
        class="px-2.5 py-1 rounded-lg bg-white hover:bg-sky-50 border border-slate-300 text-xs font-semibold text-slate-800">
        + ${escapeHtml(displayLabel)}
      </button>
    `;
  }).join('');

  list.querySelectorAll('[data-rpg-imp-add]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const found = rpgImpLastSearchResults.find((x) => x.code === btn.getAttribute('data-rpg-imp-add'));
      if (found) {
        const cp = extractPrimaryPostalCode(found, found.code);
        rpgImpSelectedCommunes.set(found.code, { code: found.code, nom: found.nom, cp });
        renderRpgImpSelectedCommunes();
      }
    });
  });

  wrap.classList.remove('hidden');
}

async function fetchAllWfsFeaturesInBboxForImport(bbox, mode = 'rpg') {
  const PAGE_SIZE = 1000;
  let startIndex = 0;
  let allFeatures = [];
  const [minLng, minLat, maxLng, maxLat] = bbox;

  for (let page = 0; page < 25; page += 1) {
    const batch = mode === 'rpg'
      ? await queryWfsRpgLatestBbox(minLng, minLat, maxLng, maxLat, PAGE_SIZE, startIndex)
      : await queryWfsBdForetBbox(minLng, minLat, maxLng, maxLat, PAGE_SIZE, mode, startIndex);
    allFeatures = allFeatures.concat(batch);
    if (batch.length < PAGE_SIZE) break;
    startIndex += PAGE_SIZE;
  }
  return allFeatures;
}

async function previewRpgImportFromIgn() {
  const slug = getActiveProjectSlug();
  if (!isAdmin() || !slug) return;
  if (rpgImpSelectedCommunes.size === 0) {
    showToast('Sélectionnez au moins une commune à extraire.', 'warning');
    return;
  }

  const foret = isForetTheme();
  const foretSource = document.getElementById('imp-foret-source')?.value || 'bdforet';
  const foretClipFire = Boolean(document.getElementById('imp-foret-clip-fire')?.checked);
  const fireOuterGeom = (foret && foretClipFire) ? getActiveFireOuterGeometry() : null;

  if (foret && foretClipFire && !fireOuterGeom) {
    showToast("Aucun périmètre brûlé n'est encore chargé sur ce projet : chargez d'abord un feu Copernicus ou décochez l'option « Limiter au périmètre brûlé ».", 'warning', 5500);
    return;
  }

  const checkedGroups = new Set(
    Array.from(document.querySelectorAll('.rpg-imp-group-chk:checked')).map((el) => el.value)
  );
  const customCodes = new Set(
    (document.getElementById('rpg-imp-custom-codes')?.value || '')
      .toUpperCase()
      .split(/[,;\s]+/)
      .map((s) => s.trim())
      .filter(Boolean)
  );

  if (!foret && checkedGroups.size === 0 && customCodes.size === 0) {
    showToast('Cochez au moins un groupe de cultures RPG ou saisissez un code PAC.', 'warning');
    return;
  }

  const status = document.getElementById('rpg-imp-status')?.value || 'a_verifier';
  const borderMode = document.getElementById('rpg-imp-border-mode')?.value || 'centroid';
  const dateStr = todayDateStr();

  const btnPreview = document.getElementById('btn-rpg-imp-preview');
  const btnCommit = document.getElementById('btn-rpg-imp-commit');
  if (btnPreview) btnPreview.disabled = true;
  if (btnCommit) btnCommit.disabled = true;
  rpgImpPreviewRows = [];

  logRpgImporter("Interrogation de la Géoplateforme IGN en cours (aucune écriture en base à cette étape)…", true);
  setRpgImporterProgress(5);

  const communesList = Array.from(rpgImpSelectedCommunes.values());
  const seenFids = new Set();
  const candidateRows = [];
  let skippedExistingCount = 0;
  let totalNewHa = 0;

  try {
    if (!adminAllParcelsLoaded) await fetchParcelsFromCloud(true);
    const fireFeature = fireOuterGeom ? turf.feature(fireOuterGeom) : null;
    const fireBbox = fireFeature ? turf.bbox(fireFeature) : null;

    for (let i = 0; i < communesList.length; i += 1) {
      const com = communesList[i];
      const comDisplay = formatCommuneWithCp(com.nom, com.cp, com.code);
      logRpgImporter(`• [${i + 1}/${communesList.length}] ${comDisplay} : lecture du contour communal…`);

      const comData = await fetchCommuneContourByInsee(com.code);
      if (!comData?.contour) throw new Error(`Géométrie absente pour ${comDisplay}`);

      let targetZoneFeature = turf.feature(comData.contour);
      if (fireFeature) {
        if (!turf.booleanIntersects(targetZoneFeature, fireFeature)) {
          logRpgImporter('   → Commune située hors du périmètre brûlé actif (0 ha).');
          setRpgImporterProgress(Math.round(((i + 1) / communesList.length) * 100));
          continue;
        }
        const interZone = turf.intersect(targetZoneFeature, fireFeature);
        const cleanZone = safeCleanDiffGeom(interZone, false);
        if (!cleanZone) {
          logRpgImporter('   → Aucune intersection exploitable avec le périmètre brûlé.');
          continue;
        }
        targetZoneFeature = turf.feature(cleanZone);
      }

      const queryBbox = turf.bbox(targetZoneFeature);
      const wfsMode = foret ? foretSource : 'rpg';
      const rawFeatures = await fetchAllWfsFeaturesInBboxForImport(queryBbox, wfsMode);

      let comNew = 0;
      let comSkipped = 0;
      let comHa = 0;

      for (let j = 0; j < rawFeatures.length; j += 1) {
        const feat = rawFeatures[j];
        if (!feat?.geometry) continue;
        const props = feat.properties || {};

        let cultureLabel = '';
        let cadastreRef = '';

        if (foret) {
          const det = resolveBdForetDetails(props);
          cultureLabel = det?.formattedString || 'Forêt — Peuplement forestier (BDF2)';
          cadastreRef = foretSource === 'foret_publique'
            ? (det?.label || 'Forêt publique ONF')
            : `BD Forêt ${det?.code || 'V2'}`;
        } else {
          const codeCultu = String(props.code_cultu || props.CODE_CULTU || '').trim().toUpperCase();
          const rawGrp = String(props.code_group || props.CODE_GROUP || '').trim();
          const parsedGrp = parseInt(rawGrp, 10);
          const dictGrp = codeCultu && PAC_CULTURE_DICT[codeCultu] ? PAC_CULTURE_DICT[codeCultu][0] : '';
          const normGroup = Number.isFinite(parsedGrp) ? String(parsedGrp).padStart(2, '0') : dictGrp;

          if (!checkedGroups.has(normGroup) && !customCodes.has(codeCultu)) continue;
          cultureLabel = normalizeCultureFormatB(codeCultu, normGroup);
          cadastreRef = props.num_ilot
            ? `Îlot PAC ${props.num_ilot}${props.num_parcel ? `-${props.num_parcel}` : ''}`
            : (props.id_parcel ? `PAC ${props.id_parcel}` : '');
        }

        const rawFid = String(
          feat.id || props.ID || props.FID || props.id_parcel || `${j}_${Math.round(computeGeojsonAreaHa(feat) * 100)}`
        ).replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, 64);

        let targetGeom = null;
        if (foret && fireFeature) {
          try {
            const fBbox = turf.bbox(feat);
            if (fireBbox && (fBbox[2] < fireBbox[0] || fBbox[0] > fireBbox[2] || fBbox[3] < fireBbox[1] || fBbox[1] > fireBbox[3])) continue;
            if (!turf.booleanIntersects(feat, targetZoneFeature)) continue;
            const clipped = turf.intersect(turf.feature(feat.geometry), targetZoneFeature);
            targetGeom = safeCleanDiffGeom(clipped, false);
          } catch (_) { targetGeom = null; }
        } else if (borderMode === 'centroid') {
          if (seenFids.has(rawFid)) continue;
          let pt = null;
          try { pt = turf.pointOnFeature(feat); } catch (_) { pt = turf.centroid(feat); }
          if (!pt || !turf.booleanPointInPolygon(pt, targetZoneFeature)) continue;
          seenFids.add(rawFid);
          targetGeom = feat.geometry;
        } else {
          try {
            if (!turf.booleanIntersects(feat, targetZoneFeature)) continue;
            const clipped = turf.intersect(turf.feature(feat.geometry), targetZoneFeature);
            targetGeom = safeCleanDiffGeom(clipped, false);
          } catch (_) { targetGeom = null; }
        }

        if (!targetGeom) continue;
        const simpGeom = simplifyParcelGeometry(targetGeom);
        if (!simpGeom) continue;
        const surfaceHa = computeGeojsonAreaHa(simpGeom);
        if (surfaceHa < 0.02) continue;

        const prefix = foret ? `for_${foretSource === 'foret_publique' ? 'onf' : 'bdf'}` : 'rpg';
        const deterministicId = sanitizeSafeParcelId(`${prefix}_${slug}_${com.code}_${rawFid}`, prefix);

        if (parcelsById.has(deterministicId)) {
          skippedExistingCount += 1;
          comSkipped += 1;
          continue;
        }

        const nowIso = new Date().toISOString();
        candidateRows.push({
          id: deterministicId,
          projet_slug: slug,
          user_id: null,
          status,
          family: 'prospection',
          deleted: false,
          updated_at: nowIso,
          data: {
            projet_slug: slug,
            geometry: simpGeom,
            name: '.',
            dateStr,
            status,
            family: 'prospection',
            commune: comData.nom || com.nom,
            cadastreRef,
            surfaceHa,
            culture: cultureLabel,
            note: foret && fireFeature
              ? `Extraction IGN × Zone brûlée (${activeProject?.fire_layers?.event_code || 'Feu'})`
              : (props.bio === true ? 'Agriculture Biologique (RPG)' : ''),
            checklist: { acces: false, obstacle: false, aero: false }
          }
        });

        comNew += 1;
        comHa += surfaceHa;
        totalNewHa += surfaceHa;
      }

      logRpgImporter(`   → ${comNew} nouvel(aux) îlot(s) (${formatHa(comHa)})${comSkipped > 0 ? ` · ${comSkipped} déjà en base préservé(s)` : ''}`);
      setRpgImporterProgress(Math.round(((i + 1) / communesList.length) * 100));
    }

    totalNewHa = Math.round(totalNewHa * 100) / 100;
    rpgImpPreviewRows = candidateRows;

    logRpgImporter('--------------------------------------------------');
    logRpgImporter(
      `APERÇU TERMINÉ : ${candidateRows.length} nouvel(aux) îlot(s) prêts à importer (${formatHa(totalNewHa)})` +
      `${skippedExistingCount > 0 ? ` · ${skippedExistingCount} existant(s) ignoré(s).` : '.'}`
    );

    if (candidateRows.length > 0 && btnCommit) {
      btnCommit.disabled = false;
      logRpgImporter('Cliquez sur « 2. Importer dans le projet actif » pour valider.');
    } else {
      logRpgImporter('Aucun nouvel îlot à ajouter pour ces critères.');
    }
  } catch (err) {
    logRpgImporter(`ERREUR : ${err.message || err}`);
    showToast(`Erreur lors de l'aperçu IGN : ${err.message}`, 'error');
  } finally {
    if (btnPreview) btnPreview.disabled = false;
  }
}

async function commitRpgImportToSupabase() {
  const slug = getActiveProjectSlug();
  if (!isAdmin() || !supabaseClient || !slug || rpgImpPreviewRows.length === 0) return;

  const totalCount = rpgImpPreviewRows.length;
  const totalHa = Math.round(rpgImpPreviewRows.reduce((a, r) => a + (Number(r.data?.surfaceHa) || 0), 0) * 100) / 100;
  const communesNames = Array.from(new Set(rpgImpPreviewRows.map((r) => r.data?.commune).filter(Boolean))).join(', ');

  const confirmed = await confirmDialog({
    title: `Importer ${totalCount} îlot(s) dans « ${activeProject?.nom || slug} » ?`,
    message: `Commune(s) : ${communesNames}\nSurface totale : ${formatHa(totalHa)}\nLes îlots déjà présents en base ne seront pas modifiés.`,
    confirmText: `Importer ${totalCount} îlot(s)`,
    danger: false
  });
  if (!confirmed) return;

  const btnCommit = document.getElementById('btn-rpg-imp-commit');
  const btnPreview = document.getElementById('btn-rpg-imp-preview');
  if (btnCommit) btnCommit.disabled = true;
  if (btnPreview) btnPreview.disabled = true;

  isBulkImporting = true;
  setRpgImporterProgress(0);
  logRpgImporter(`Envoi groupé vers Supabase (${totalCount} îlots par paquets de 150)…`);

  try {
    const CHUNK_SIZE = 150;
    const insertedIds = [];

    for (let i = 0; i < rpgImpPreviewRows.length; i += CHUNK_SIZE) {
      const chunk = rpgImpPreviewRows.slice(i, i + CHUNK_SIZE);
      const { error } = await supabaseClient
        .from('parcelles')
        .upsert(chunk, { onConflict: 'id', ignoreDuplicates: true });
      if (error) throw error;

      chunk.forEach((r) => insertedIds.push(r.id));
      setRpgImporterProgress(Math.round((insertedIds.length / totalCount) * 100));
    }

    try {
      localStorage.setItem(getProjectLastImportStorageKey(), JSON.stringify({
        projet_slug: slug,
        date: todayDateStr(),
        communes: communesNames,
        totalHa,
        ids: insertedIds
      }));
    } catch (_) { /* ignore */ }

    rpgImpPreviewRows = [];
    refreshLastRpgImportBanner();
    logRpgImporter(`IMPORT RÉUSSI : ${insertedIds.length} îlot(s) enregistrés sur le projet.`);
    showToast(`${insertedIds.length} îlot(s) importés (${formatHa(totalHa)}).`, 'success', 5000);
  } catch (err) {
    logRpgImporter(`ERREUR SUPABASE : ${err.message}`);
    showToast(`Échec de l'import Supabase : ${err.message}`, 'error');
  } finally {
    isBulkImporting = false;
    if (btnPreview) btnPreview.disabled = false;
    await fetchParcelsFromCloud(true);
  }
}

async function undoLastRpgImport() {
  const slug = getActiveProjectSlug();
  if (!isAdmin() || !supabaseClient || !slug) return;

  let savedBatch = null;
  try {
    savedBatch = JSON.parse(localStorage.getItem(getProjectLastImportStorageKey()) || 'null');
  } catch (_) { savedBatch = null; }

  if (!savedBatch || !Array.isArray(savedBatch.ids) || savedBatch.ids.length === 0) {
    showToast('Aucun dernier import mémorisé sur ce projet.', 'warning');
    return;
  }

  const safeIds = savedBatch.ids.filter((id) => isValidSafeParcelId(id));
  if (safeIds.length === 0) {
    localStorage.removeItem(getProjectLastImportStorageKey());
    refreshLastRpgImportBanner();
    return;
  }

  const confirmed = await confirmDialog({
    title: `Annuler le dernier import (${safeIds.length} îlots) ?`,
    message: `Les ${safeIds.length} îlots de prospection importés sur ${savedBatch.communes || 'ce projet'} (${formatHa(savedBatch.totalHa || 0)}) seront retirés de la base (les dossiers d'adhésion ne sont jamais touchés).`,
    confirmText: "Annuler l'import",
    danger: true
  });
  if (!confirmed) return;

  isBulkImporting = true;
  setMapStatusPill('Annulation du dernier import en cours…', true);
  try {
    for (let i = 0; i < safeIds.length; i += 150) {
      const chunk = safeIds.slice(i, i + 150);
      const { error } = await supabaseClient
        .from('parcelles')
        .delete()
        .eq('projet_slug', slug)
        .eq('family', 'prospection')
        .in('id', chunk);
      if (error) throw error;
    }

    localStorage.removeItem(getProjectLastImportStorageKey());
    refreshLastRpgImportBanner();
    logRpgImporter(`Dernier import annulé (${safeIds.length} îlot(s) retirés).`);
    showToast(`Import annulé : ${safeIds.length} îlot(s) retirés.`, 'success');
  } catch (err) {
    showToast(`Erreur lors de l'annulation : ${err.message}`, 'error');
  } finally {
    isBulkImporting = false;
    setMapStatusPill('');
    await fetchParcelsFromCloud(true);
  }
}

async function normalizeExistingDatabaseCultures() {
  const slug = getActiveProjectSlug();
  if (!isAdmin() || !supabaseClient || !slug) return;
  if (!adminAllParcelsLoaded) await fetchParcelsFromCloud(true);

  const toUpdate = parcels.filter((p) => {
    if (p.projet_slug !== slug) return false;
    const rawDb = String(p.rawCultureDb || '').trim();
    if (!rawDb) return false;
    const norm = normalizeCultureFormatB(rawDb);
    return Boolean(norm && norm !== rawDb);
  });

  if (toUpdate.length === 0) {
    showToast('Tous les libellés de ce projet sont déjà normalisés !', 'info');
    return;
  }

  const confirmed = await confirmDialog({
    title: `Normaliser ${toUpdate.length} îlot(s) sur ce projet ?`,
    message: `Les codes abrégés de ${toUpdate.length} îlot(s) seront convertis en libellés normalisés.`,
    confirmText: 'Normaliser maintenant',
    danger: false
  });
  if (!confirmed) return;

  isBulkImporting = true;
  setMapStatusPill(`Normalisation de ${toUpdate.length} îlot(s)…`, true);
  try {
    const nowIso = new Date().toISOString();
    const payloads = toUpdate.map((p) => {
      const normCult = normalizeCultureFormatB(p.rawCultureDb || p.culture);
      const dataObj = {
        projet_slug: slug,
        geometry: p.geometry,
        name: p.family === 'adhesion' ? p.dateStr : (p.name || '.'),
        dateStr: p.dateStr,
        status: p.status,
        family: p.family,
        commune: p.commune,
        cadastreRef: p.cadastreRef,
        surfaceHa: p.status === 'interdiction' ? 0 : p.surfaceHa,
        culture: normCult,
        note: p.note,
        checklist: p.checklist
      };
      if (p.status === 'interdiction' && p.notam_expires_at) {
        dataObj.notam_expires_at = p.notam_expires_at;
      }
      return {
        id: p.id,
        projet_slug: slug,
        user_id: p.user_id || null,
        status: p.status,
        family: p.family,
        deleted: Boolean(p.deleted),
        updated_at: nowIso,
        data: dataObj
      };
    });

    for (let i = 0; i < payloads.length; i += 150) {
      const chunk = payloads.slice(i, i + 150);
      const { error } = await supabaseClient.from('parcelles').upsert(chunk, { onConflict: 'id' });
      if (error) throw error;
    }

    showToast(`${payloads.length} îlot(s) normalisés avec succès.`, 'success');
  } catch (err) {
    showToast(`Erreur lors de la normalisation : ${err.message}`, 'error');
  } finally {
    isBulkImporting = false;
    setMapStatusPill('');
    await fetchParcelsFromCloud(true);
  }
}

// =========================================================================
// CASDAR PROJECT — MODULE 05 (PARTIE 2 / 2) : ASSISTANT FEU COPERNICUS
// SÉCURISÉ (A11), MESSAGERIE & JOURNAL SANS ONCLICK (A1), SYNTHÈSE & EXPORTS
// CSV PROTÉGÉS ANTI-FORMULES EXCEL (A6) & AMORÇAGE GLOBAL
// =========================================================================

// =========================================================================
// 3. ASSISTANT PAS-À-PAS « NOUVEAU FEU COPERNICUS » (ANTI-ZIP-BOMB — A11)
// =========================================================================
function inspectZipBufferSafety(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);
  let offset = 0;
  let entryCount = 0;
  let declaredUncompressedTotal = 0;

  while (offset + 30 <= bytes.length) {
    const sig = view.getUint32(offset, true);
    if (sig !== 0x04034b50) break;

    entryCount += 1;
    if (entryCount > 300) {
      throw new Error("Archive ZIP refusée : trop de fichiers contenus dans l'archive (max. 300).");
    }

    const compSize = view.getUint32(offset + 18, true);
    const uncompSize = view.getUint32(offset + 22, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const dataStart = offset + 30 + nameLen + extraLen;
    const dataEnd = dataStart + compSize;

    if (dataEnd > bytes.length) {
      throw new Error('Archive ZIP tronquée ou corrompue.');
    }

    declaredUncompressedTotal += uncompSize;
    if (declaredUncompressedTotal > MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw new Error('Archive ZIP refusée : volume décompressé supérieur au plafond de sécurité (60 Mo).');
    }

    if (compSize === 0 && uncompSize > 0) {
      throw new Error('Archive ZIP non supportée (flux ZIP sans taille déclarée).');
    }
    if (compSize === 0) break;
    offset = dataEnd;
  }
}

async function readStreamTextWithByteLimit(readableStream, maxBytes, trackerObj) {
  const reader = readableStream.getReader();
  const decoder = new TextDecoder('utf-8');
  const chunks = [];

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunkLen = value ? value.byteLength : 0;
      trackerObj.totalBytes += chunkLen;
      if (trackerObj.totalBytes > maxBytes) {
        try { await reader.cancel(); } catch (_) { /* ignore */ }
        throw new Error('Décompression interrompue : plafond de sécurité de 60 Mo dépassé.');
      }
      chunks.push(decoder.decode(value, { stream: true }));
    }
    chunks.push(decoder.decode());
    return chunks.join('');
  } finally {
    try { reader.releaseLock(); } catch (_) { /* ignore */ }
  }
}

async function extractJsonFilesFromZipBuffer(arrayBuffer) {
  inspectZipBufferSafety(arrayBuffer);

  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);
  const decoder = new TextDecoder('utf-8');
  const results = [];
  const tracker = { totalBytes: 0 };
  let offset = 0;

  while (offset + 30 < bytes.length) {
    if (view.getUint32(offset, true) !== 0x04034b50) break;
    const compression = view.getUint16(offset + 8, true);
    const compSize = view.getUint32(offset + 18, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const fileName = decoder.decode(bytes.subarray(offset + 30, offset + 30 + nameLen));
    const dataStart = offset + 30 + nameLen + extraLen;
    const dataEnd = dataStart + compSize;

    if (/\.(geojson|json)$/i.test(fileName) && !fileName.includes('__MACOSX') && dataEnd <= bytes.length) {
      try {
        const slice = bytes.subarray(dataStart, dataEnd);
        let text = '';
        if (compression === 0) {
          tracker.totalBytes += slice.byteLength;
          if (tracker.totalBytes > MAX_ZIP_UNCOMPRESSED_BYTES) {
            throw new Error('Volume décompressé supérieur à 60 Mo.');
          }
          text = decoder.decode(slice);
        } else if (compression === 8 && typeof DecompressionStream === 'function') {
          const ds = new DecompressionStream('deflate-raw');
          const stream = new Blob([slice]).stream().pipeThrough(ds);
          text = await readStreamTextWithByteLimit(stream, MAX_ZIP_UNCOMPRESSED_BYTES, tracker);
        }
        if (text) {
          const parsed = JSON.parse(text);
          if (parsed?.type === 'FeatureCollection' || parsed?.type === 'Feature') {
            parsed.fileName = fileName;
            results.push(parsed);
          }
        }
      } catch (zipErr) {
        if (/plafond|60 Mo/i.test(String(zipErr?.message || ''))) throw zipErr;
      }
    }
    if (compSize === 0) break;
    offset = dataEnd;
  }
  return results;
}

async function parseCopernicusFireArchive(file, tolerance = 0.00004) {
  const nameLow = (file.name || '').toLowerCase();
  let collections = [];

  if (nameLow.endsWith('.zip')) {
    if (file.size > MAX_IMPORT_ZIP_BYTES) {
      throw new Error('Archive ZIP trop volumineuse (limite fixée à 30 Mo).');
    }
    const buf = await file.arrayBuffer();
    inspectZipBufferSafety(buf);

    if (typeof window.shp === 'function') {
      try {
        const shpOut = await window.shp(buf);
        if (Array.isArray(shpOut)) collections = shpOut;
        else if (shpOut && typeof shpOut === 'object') collections = [shpOut];
      } catch (_) { /* essai GeoJSON zippé */ }
    }
    if (collections.length === 0) {
      collections = await extractJsonFilesFromZipBuffer(buf);
    }
  } else {
    if (file.size > MAX_IMPORT_JSON_BYTES) {
      throw new Error('Fichier GeoJSON trop volumineux (limite fixée à 25 Mo).');
    }
    const parsed = JSON.parse(await file.text());
    if (parsed?.type === 'FeatureCollection') collections = [parsed];
    else if (parsed?.type === 'Feature') collections = [{ type: 'FeatureCollection', features: [parsed] }];
    else if (parsed?.type === 'Polygon' || parsed?.type === 'MultiPolygon') {
      collections = [{ type: 'FeatureCollection', features: [turf.feature(parsed)] }];
    }
  }

  // Filtrer les couches contenant des polygones et privilégier observedEventA / burnt / grading / delineation
  const polyCollections = collections
    .map((fc) => {
      const feats = (fc?.features || []).filter((f) => {
        const t = f?.geometry?.type;
        return t === 'Polygon' || t === 'MultiPolygon';
      });
      return { fileName: String(fc?.fileName || file.name || ''), features: feats };
    })
    .filter((c) => c.features.length > 0);

  if (polyCollections.length === 0) {
    throw new Error('Aucun polygone trouvé dans ce fichier (vérifiez qu’il s’agit bien du pack Vector data Copernicus ou d’un GeoJSON).');
  }

  const scoreCollection = (fn) => {
    const s = fn.toLowerCase();
    if (/area_?of_?interest|aoi|footprint|tile|grid|hydro|transp|settlement|built/.test(s)) return -10;
    if (/observed_?event/.test(s)) return 20;
    if (/grading|burnt|burned|fire|delineation|brul|incendie/.test(s)) return 15;
    return 1;
  };

  polyCollections.sort((a, b) => scoreCollection(b.fileName) - scoreCollection(a.fileName));
  const best = polyCollections[0];

  const gradedFeatures = [];
  best.features.forEach((f) => {
    const simp = simplifyParcelGeometry(f.geometry, tolerance);
    if (!simp) return;
    const cls = classifyCopernicusGradingFeature(f.properties || {});
    gradedFeatures.push({
      type: 'Feature',
      properties: {
        grading: cls.key,
        label: cls.label,
        raw_grading: f.properties?.grading || f.properties?.GRADING || f.properties?.damage_gra || f.properties?.obj_desc || ''
      },
      geometry: simp
    });
  });

  if (gradedFeatures.length === 0) {
    throw new Error('Les géométries du fichier sont vides ou invalides.');
  }

  const unionRaw = safeTurfUnionFeatures(gradedFeatures);
  const outerGeom = simplifyParcelGeometry(unionRaw, tolerance);
  const outerHa = computeGeojsonAreaHa(outerGeom);

  const outerFc = {
    type: 'FeatureCollection',
    features: [{
      type: 'Feature',
      properties: { surface_ha: outerHa, source_layer: best.fileName },
      geometry: outerGeom
    }]
  };

  const hasDistinctGrading = gradedFeatures.length > 1 ||
    gradedFeatures.some((f) => ['DESTROYED', 'DAMAGED', 'POSSIBLY'].includes(f.properties.grading));

  const gradingFc = hasDistinctGrading
    ? { type: 'FeatureCollection', features: gradedFeatures }
    : null;

  const bLayer = L.geoJSON(outerFc);
  const b = bLayer.getBounds();
  const padded15 = b.isValid() ? b.pad(0.15) : null;

  return {
    sourceFileName: best.fileName,
    outerFc,
    gradingFc,
    outerHa,
    gradingCount: gradingFc ? gradedFeatures.length : 0,
    bounds: padded15
      ? [[Math.round(padded15.getSouth() * 100000) / 100000, Math.round(padded15.getWest() * 100000) / 100000],
         [Math.round(padded15.getNorth() * 100000) / 100000, Math.round(padded15.getEast() * 100000) / 100000]]
      : null
  };
}

function ensureFireAssistantModalInjected() {
  if (document.getElementById('modal-fire-assistant')) return;
  const root = document.getElementById('dynamic-modals-root') || document.body;

  const wrap = document.createElement('div');
  wrap.id = 'modal-fire-assistant';
  wrap.className = 'hidden fixed inset-0 z-[2460] bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto select-text';
  wrap.innerHTML = `
    <div class="w-full max-w-xl bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden my-auto">
      <div class="bg-slate-900 text-white px-5 py-3.5 flex items-center justify-between">
        <div class="flex items-center gap-2.5">
          <span class="w-8 h-8 rounded-xl bg-orange-600 flex items-center justify-center">
            <i class="fa-solid fa-fire-flame-curved text-white text-sm"></i>
          </span>
          <div>
            <h3 class="text-sm font-extrabold">Assistant Nouveau Feu (Copernicus EMS)</h3>
            <p class="text-[11px] text-slate-400">Sans logiciel tiers · Extraction contour public + sévérité Admin</p>
          </div>
        </div>
        <div class="flex items-center gap-1.5">
          <button type="button" data-help-topic="copernicus_fire" class="info-help-btn">i</button>
          <button type="button" data-close-modal="modal-fire-assistant" class="w-8 h-8 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 flex items-center justify-center">
            <i class="fa-solid fa-xmark"></i>
          </button>
        </div>
      </div>

      <form id="form-fire-assistant" class="p-5 space-y-3.5 text-xs">
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <div>
            <label for="fire-ast-code" class="block font-bold text-slate-700 mb-1">Code événement</label>
            <input id="fire-ast-code" type="text" placeholder="EMSR899"
              class="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono uppercase font-bold outline-none" />
          </div>
          <div class="sm:col-span-2">
            <label for="fire-ast-label" class="block font-bold text-slate-700 mb-1">Libellé de l'incendie <span class="text-orange-600">*</span></label>
            <input id="fire-ast-label" type="text" required placeholder="Incendie Saumos — Été 2026 (EMSR899)"
              class="w-full px-3 py-2 rounded-lg border border-slate-300 font-semibold outline-none" />
          </div>
        </div>

        <div id="fire-ast-dropzone" class="fire-dropzone rounded-2xl border-2 border-dashed border-orange-300 bg-orange-50/50 p-4 text-center space-y-2 cursor-pointer transition">
          <i class="fa-solid fa-file-zipper text-2xl text-orange-600"></i>
          <p class="font-extrabold text-slate-800">Glissez ici l'archive Copernicus Vector data (<code>.zip</code>) ou un fichier <code>.geojson</code></p>
          <p class="text-[11px] text-slate-500">Détecte automatiquement <code>observedEventA</code>, simplifie la géométrie et sépare le contour global des niveaux de brûlis (max. 30 Mo).</p>
          <input id="fire-ast-file" type="file" accept=".zip,.geojson,.json" class="hidden" />
          <button type="button" id="btn-fire-ast-browse" class="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white font-bold text-[11px]">
            Choisir un fichier (.zip ou .geojson)
          </button>
        </div>

        <div id="fire-ast-preview-box" class="hidden rounded-xl bg-emerald-50 border border-emerald-200 p-3 space-y-1.5 text-[11px] text-emerald-950"></div>

        <label class="flex items-center gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer font-semibold text-slate-700">
          <input id="fire-ast-reframe-project" type="checkbox" checked class="rounded text-orange-600" />
          <span>Ajuster automatiquement le cadrage par défaut du projet sur cet incendie (+15 %)</span>
        </label>

        <div class="pt-2 border-t border-slate-200 flex items-center justify-end gap-2">
          <button type="button" data-close-modal="modal-fire-assistant"
            class="px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-semibold">
            Annuler
          </button>
          <button id="btn-fire-ast-submit" type="submit" disabled
            class="px-4 py-2 rounded-xl bg-orange-600 hover:bg-orange-500 disabled:opacity-40 disabled:pointer-events-none text-white font-extrabold shadow-sm flex items-center gap-1.5">
            <i class="fa-solid fa-cloud-arrow-up"></i>
            <span>Publier sur le projet</span>
          </button>
        </div>
      </form>
    </div>
  `;
  root.appendChild(wrap);

  const fileInput = document.getElementById('fire-ast-file');
  const dropzone = document.getElementById('fire-ast-dropzone');
  const previewBox = document.getElementById('fire-ast-preview-box');
  const submitBtn = document.getElementById('btn-fire-ast-submit');

  const handleSelectedFireFile = async (file) => {
    if (!file) return;
    previewBox.className = 'rounded-xl bg-slate-100 border border-slate-200 p-3 text-[11px] text-slate-700';
    previewBox.textContent = `Analyse de « ${file.name} » dans le navigateur…`;
    previewBox.classList.remove('hidden');
    if (submitBtn) submitBtn.disabled = true;

    try {
      const parsed = await parseCopernicusFireArchive(file);
      fireAssistantParsedDraft = parsed;

      const emsrMatch = file.name.toUpperCase().match(/\b(EMSR\d{3,5})\b/);
      const codeEl = document.getElementById('fire-ast-code');
      const lblEl = document.getElementById('fire-ast-label');
      if (emsrMatch && codeEl && !codeEl.value.trim()) codeEl.value = emsrMatch[1];
      if (lblEl && !lblEl.value.trim()) {
        lblEl.value = `Incendie ${activeProject?.nom || ''} ${codeEl?.value ? `(${codeEl.value})` : ''}`.trim();
      }

      previewBox.className = 'rounded-xl bg-emerald-50 border border-emerald-200 p-3 space-y-1 text-[11px] text-emerald-950';
      previewBox.innerHTML = `
        <p class="font-extrabold"><i class="fa-solid fa-circle-check text-emerald-600 mr-1"></i>Couche détectée : <code>${escapeHtml(parsed.sourceFileName)}</code></p>
        <p>• <strong>Contour extérieur public :</strong> ${formatHa(parsed.outerHa)} (prêt pour découpage 1 clic Turf.js)</p>
        <p>• <strong>Sous-zones sévérité Admin :</strong> ${parsed.gradingCount > 0 ? `${parsed.gradingCount} polygone(s) classifié(s)` : 'Aucune sous-zone distincte (contour simple)'}</p>
      `;
      if (submitBtn) submitBtn.disabled = false;
    } catch (err) {
      previewBox.className = 'rounded-xl bg-red-50 border border-red-200 p-3 text-[11px] text-red-700 font-semibold';
      previewBox.textContent = err.message || 'Impossible de lire cette archive.';
    }
  };

  document.getElementById('btn-fire-ast-browse')?.addEventListener('click', (e) => {
    e.stopPropagation();
    fileInput?.click();
  });
  dropzone?.addEventListener('click', (e) => {
    if (e.target.tagName !== 'BUTTON') fileInput?.click();
  });
  fileInput?.addEventListener('change', () => handleSelectedFireFile(fileInput.files?.[0]));

  dropzone?.addEventListener('dragover', (e) => { e.preventDefault(); dropzone.classList.add('drag-over'); });
  dropzone?.addEventListener('dragleave', () => dropzone.classList.remove('drag-over'));
  dropzone?.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('drag-over');
    handleSelectedFireFile(e.dataTransfer?.files?.[0]);
  });

  document.getElementById('form-fire-assistant')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!isAdmin() || !activeProject || isNationalMasterView || !supabaseClient || !fireAssistantParsedDraft.outerFc) return;

    const slug = activeProject.slug;
    const eventCode = (document.getElementById('fire-ast-code')?.value || 'FEU').trim().toUpperCase();
    const label = (document.getElementById('fire-ast-label')?.value || '').trim() || `Périmètre incendie (${eventCode})`;
    const reframe = Boolean(document.getElementById('fire-ast-reframe-project')?.checked);
    const stamp = Date.now();

    if (submitBtn) submitBtn.disabled = true;
    setMapStatusPill('Envoi des couches incendie vers Supabase Storage…', true);

    try {
      const safeCode = slugifyProjectName(eventCode);
      const outerPath = `fires/${slug}/${stamp}_${safeCode}_outer.geojson`;
      const outerBlob = new Blob([JSON.stringify(fireAssistantParsedDraft.outerFc)], { type: 'application/geo+json' });

      const { error: upOuterErr } = await supabaseClient.storage
        .from(STORAGE_BUCKET_GEO)
        .upload(outerPath, outerBlob, { contentType: 'application/geo+json', upsert: true });
      if (upOuterErr) throw upOuterErr;

      const outerUrl = supabaseClient.storage.from(STORAGE_BUCKET_GEO).getPublicUrl(outerPath)?.data?.publicUrl || '';

      let gradingUrl = '';
      if (fireAssistantParsedDraft.gradingFc) {
        const gradingPath = `fires/${slug}/${stamp}_${safeCode}_grading.geojson`;
        const gradingBlob = new Blob([JSON.stringify(fireAssistantParsedDraft.gradingFc)], { type: 'application/geo+json' });
        const { error: upGradErr } = await supabaseClient.storage
          .from(STORAGE_BUCKET_GEO)
          .upload(gradingPath, gradingBlob, { contentType: 'application/geo+json', upsert: true });
        if (upGradErr) throw upGradErr;
        gradingUrl = supabaseClient.storage.from(STORAGE_BUCKET_GEO).getPublicUrl(gradingPath)?.data?.publicUrl || '';
      }

      const nextFireLayers = {
        event_code: eventCode,
        label,
        surface_ha: fireAssistantParsedDraft.outerHa,
        outer_geojson_url: outerUrl,
        grading_geojson_url: gradingUrl,
        updated_at: new Date().toISOString()
      };

      const projectPatch = {
        fire_layers: nextFireLayers,
        updated_at: new Date().toISOString()
      };

      if (reframe && Array.isArray(fireAssistantParsedDraft.bounds)) {
        const b = L.latLngBounds(fireAssistantParsedDraft.bounds);
        const c = b.getCenter();
        projectPatch.bounds = fireAssistantParsedDraft.bounds;
        projectPatch.center_lat = Math.round(c.lat * 100000) / 100000;
        projectPatch.center_lng = Math.round(c.lng * 100000) / 100000;
      }

      const { error: dbErr } = await supabaseClient
        .from('projets')
        .update(projectPatch)
        .eq('slug', slug);
      if (dbErr) throw dbErr;

      Object.assign(activeProject, projectPatch);
      invalidateFireGeojsonCache();
      await loadProjectFireLayers(activeProject);
      applyRoleLayersAndProfilePreferences();

      if (Array.isArray(fireAssistantParsedDraft.bounds) && map) {
        map.fitBounds(fireAssistantParsedDraft.bounds, { animate: true });
      }

      closeModal('modal-fire-assistant');
      showToast(`Incendie « ${label} » publié (${formatHa(fireAssistantParsedDraft.outerHa)}).`, 'success', 5000);
    } catch (err) {
      console.error('Erreur publication feu Copernicus :', err);
      showToast(`Échec de l'envoi vers Supabase : ${err.message}`, 'error');
    } finally {
      setMapStatusPill('');
      if (submitBtn) submitBtn.disabled = false;
    }
  });
}

window.openFireAssistantModal = function openFireAssistantModal() {
  if (!isAdmin() || isNationalMasterView || !activeProject) return;
  ensureFireAssistantModalInjected();
  fireAssistantParsedDraft = { outerFc: null, gradingFc: null, outerHa: 0, gradingCount: 0, bounds: null };

  const fc = activeProject.fire_layers || {};
  document.getElementById('fire-ast-code').value = fc.event_code || '';
  document.getElementById('fire-ast-label').value = fc.label || '';
  document.getElementById('fire-ast-preview-box')?.classList.add('hidden');
  const submitBtn = document.getElementById('btn-fire-ast-submit');
  if (submitBtn) submitBtn.disabled = true;

  openModal('modal-fire-assistant');
};

// =========================================================================
// 4. MESSAGERIE INTERNE À PASTILLE ROUGE & JOURNAL D'ACTIVITÉ (SANS ONCLICK)
// =========================================================================
function getMySenderDisplayName() {
  const full = [currentProfil?.prenom, currentProfil?.nom].filter(Boolean).join(' ').trim();
  return full || currentUser?.email || (isAnyAdmin() ? 'Équipe CASDAR' : 'Adhérent');
}

function formatShortDateTimeFr(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

async function loadAllMessages() {
  if (!supabaseClient || !currentUser) {
    allMessagesCache = [];
    updateUnreadMessagesBadge();
    return;
  }
  try {
    const { data, error } = await supabaseClient
      .from('messages')
      .select('*')
      .order('created_at', { ascending: true });
    if (!error && Array.isArray(data)) {
      allMessagesCache = data;
    }
  } catch (err) {
    console.warn('Lecture messagerie ignorée :', err);
  }
  updateUnreadMessagesBadge();
}

function getScopedMessagesForCurrentContext() {
  const slug = getActiveProjectSlug();
  return allMessagesCache.filter((m) => !slug || !m.projet_slug || m.projet_slug === slug);
}

function updateUnreadMessagesBadge() {
  const badge = document.getElementById('messages-unread-badge');
  if (!badge || !currentUser) return;

  const scoped = getScopedMessagesForCurrentContext();
  const unread = isAdmin()
    ? scoped.filter((m) => !m.read_by_admin).length
    : scoped.filter((m) => m.adherent_id === currentUser.id && !m.read_by_adherent).length;

  if (unread > 0) {
    badge.textContent = unread > 99 ? '99+' : String(unread);
    badge.classList.remove('hidden');
  } else {
    badge.classList.add('hidden');
  }
}

async function sendInternalMessage({ projetSlug = null, parcelleId = null, parcelleLabel = null, adherentId = null, adherentName = null, content = '', silentToast = false } = {}) {
  if (!supabaseClient || !currentUser) return false;
  const cleanText = String(content || '').trim();
  if (!cleanText) return false;

  const rawSlug = String(projetSlug || getActiveProjectSlug() || 'autoroute-pluie').trim().toLowerCase();
  const slug = isValidProjectSlug(rawSlug) ? rawSlug : 'autoroute-pluie';
  const adminSender = canAdminProject(slug);
  const targetAdherentId = adminSender ? adherentId : currentUser.id;

  if (!targetAdherentId) {
    showToast("Sélectionnez d'abord un adhérent destinataire.", 'warning');
    return false;
  }

  const safeParcelId = (parcelleId && isValidSafeParcelId(parcelleId)) ? String(parcelleId).trim() : null;

  let resolvedAdhName = adherentName || '';
  if (!resolvedAdhName) {
    if (!adminSender) {
      resolvedAdhName = getMySenderDisplayName();
    } else {
      const dir = getKnownAdherentDirectory().find((m) => m.user_id === targetAdherentId);
      resolvedAdhName = dir ? (dir.name || dir.email) : 'Adhérent';
    }
  }

  const senderRole = adminSender ? (isMaster() ? 'master' : 'admin') : 'adherent';

  const { error } = await supabaseClient.from('messages').insert({
    projet_slug: slug,
    parcelle_id: safeParcelId,
    parcelle_label: parcelleLabel || null,
    adherent_id: targetAdherentId,
    adherent_name: resolvedAdhName,
    sender_id: currentUser.id,
    sender_role: senderRole,
    sender_name: getMySenderDisplayName(),
    content: cleanText,
    read_by_admin: adminSender,
    read_by_adherent: !adminSender
  });

  if (error) {
    showToast(`Impossible d'envoyer le message : ${error.message}`, 'error');
    return false;
  }

  await loadAllMessages();
  if (!silentToast) showToast('Message envoyé.', 'success', 2200);
  return true;
}

function renderIlotMessagesBox(parcel) {
  const box = document.getElementById('ilot-messages-box');
  const listEl = document.getElementById('ilot-messages-list');
  const countEl = document.getElementById('ilot-messages-count');
  if (!box || !listEl) return;

  const pSlug = parcel?.projet_slug || getActiveProjectSlug();
  const admin = canAdminProject(pSlug);
  const ownerUid = parcel?.user_id || parcel?.applicant?.user_id || (!admin && parcel?.isOwner ? currentUser?.id : null);

  if (!parcel || parcel.isNewDraft || parcel.family !== 'adhesion' || (!admin && !parcel.isOwner) || !ownerUid) {
    box.classList.add('hidden');
    return;
  }

  box.classList.remove('hidden');
  const msgs = allMessagesCache.filter((m) => m.parcelle_id === parcel.id);
  if (countEl) countEl.textContent = `${msgs.length} message${msgs.length > 1 ? 's' : ''}`;

  if (msgs.length === 0) {
    listEl.innerHTML = '<p class="text-[11px] text-slate-500 italic">Aucun message sur cet îlot pour le moment.</p>';
  } else {
    listEl.innerHTML = msgs.map((m) => {
      const fromTeam = m.sender_role !== 'adherent';
      return `
        <div class="rounded-lg p-2 text-[11px] ${fromTeam ? 'bg-amber-50 border border-amber-200' : 'bg-white border border-sky-200'}">
          <div class="flex items-center justify-between gap-2 text-[10px] text-slate-500 mb-0.5">
            <strong class="${fromTeam ? 'text-amber-900' : 'text-emerald-800'}">${escapeHtml(fromTeam ? `Équipe (${m.sender_name || 'Admin'})` : (m.sender_name || 'Adhérent'))}</strong>
            <span>${escapeHtml(formatShortDateTimeFr(m.created_at))}</span>
          </div>
          <p class="text-slate-800 whitespace-pre-line">${escapeHtml(m.content)}</p>
        </div>
      `;
    }).join('');
    listEl.scrollTop = listEl.scrollHeight;
  }

  const hasUnreadHere = admin
    ? msgs.some((m) => !m.read_by_admin)
    : msgs.some((m) => !m.read_by_adherent);
  if (hasUnreadHere && supabaseClient) {
    supabaseClient.rpc('mark_messages_read', { p_adherent_id: ownerUid, p_parcelle_id: parcel.id })
      .then(() => loadAllMessages());
  }
}

function ensureMessagesAndAuditModalsInjected() {
  const root = document.getElementById('dynamic-modals-root') || document.body;

  if (!document.getElementById('modal-messages')) {
    const mWrap = document.createElement('div');
    mWrap.id = 'modal-messages';
    mWrap.className = 'hidden fixed inset-0 z-[2430] bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-4 select-text';
    mWrap.innerHTML = `
      <div class="w-full max-w-4xl bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col h-[82vh]">
        <div class="bg-slate-900 text-white px-5 py-3.5 flex items-center justify-between shrink-0">
          <div class="flex items-center gap-2.5">
            <span class="w-8 h-8 rounded-xl bg-sky-600 flex items-center justify-center"><i class="fa-solid fa-comments text-sm"></i></span>
            <div>
              <h3 class="text-sm font-extrabold">Messagerie interne CASDAR Project</h3>
              <p id="msg-modal-project-sub" class="text-[11px] text-slate-400">Échanges directs &amp; notes parcellaires</p>
            </div>
          </div>
          <button type="button" data-close-modal="modal-messages" class="w-8 h-8 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 flex items-center justify-center"><i class="fa-solid fa-xmark"></i></button>
        </div>
        <div class="flex-1 flex min-h-0 divide-x divide-slate-200">
          <div id="msg-threads-col" class="w-64 sm:w-72 flex flex-col bg-slate-50 shrink-0">
            <div class="p-2 border-b border-slate-200">
              <select id="msg-admin-new-recipient" class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold outline-none"></select>
            </div>
            <div id="msg-threads-list" class="flex-1 overflow-y-auto"></div>
          </div>
          <div class="flex-1 flex flex-col min-w-0 bg-slate-50/40">
            <div class="px-4 py-2.5 bg-white border-b border-slate-200 font-extrabold text-xs text-slate-800" id="msg-active-thread-title">Discussion</div>
            <div id="msg-active-feed" class="flex-1 overflow-y-auto p-4 space-y-2.5"></div>
            <form id="form-send-internal-msg" class="p-3 bg-white border-t border-slate-200 space-y-2">
              <select id="msg-parcel-select" class="hidden w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-slate-50 text-xs font-medium outline-none"></select>
              <div class="flex items-center gap-2">
                <input id="msg-input-text" type="text" required placeholder="Écrire un message…"
                  class="flex-1 px-3 py-2 rounded-xl border border-slate-300 text-xs outline-none focus:border-sky-600" />
                <button type="submit" class="px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold flex items-center gap-1.5 shrink-0 transition">
                  <i class="fa-solid fa-paper-plane"></i><span>Envoyer</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      </div>
    `;
    root.appendChild(mWrap);

    document.getElementById('msg-admin-new-recipient')?.addEventListener('change', (ev) => {
      const uid = ev.target.value;
      if (!uid) return;
      activeMessageThreadAdherentId = uid;
      ev.target.value = '';
      renderMessagesModalContent();
    });

    // Délégation sécurisée sans onclick (A1) sur les boutons « Voir l'îlot » du fil de messagerie
    document.getElementById('msg-active-feed')?.addEventListener('click', (ev) => {
      const btn = ev.target?.closest?.('[data-focus-parcel-id]');
      if (!btn) return;
      ev.preventDefault();
      const pid = btn.getAttribute('data-focus-parcel-id') || '';
      if (isValidSafeParcelId(pid)) window.focusParcelFromMessage(pid);
    });

    document.getElementById('form-send-internal-msg')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const input = document.getElementById('msg-input-text');
      const parcelSel = document.getElementById('msg-parcel-select');
      const pid = !isAdmin() && parcelSel ? parcelSel.value : '';
      const pObj = (pid && isValidSafeParcelId(pid)) ? (parcelsById.get(pid) || adherentOwnParcels.find((x) => x.id === pid)) : null;
      const ok = await sendInternalMessage({
        projetSlug: pObj?.projet_slug || getActiveProjectSlug() || 'autoroute-pluie',
        parcelleId: pObj ? pObj.id : null,
        parcelleLabel: pObj ? `${pObj.commune || 'Îlot'} · ${formatHa(pObj.surfaceHa)}` : null,
        adherentId: activeMessageThreadAdherentId,
        content: input?.value || ''
      });
      if (ok && input) {
        input.value = '';
        renderMessagesModalContent();
      }
    });
  }

  // Bouton Journal d'activité & Maintenance (déjà présent dans index.html ou injecté en secours)
  const adminGrid = document.querySelector('#admin-toolbar-body .grid');
  if (adminGrid && !document.getElementById('btn-open-audit-log')) {
    const histBtn = document.createElement('button');
    histBtn.id = 'btn-open-audit-log';
    histBtn.type = 'button';
    histBtn.className = 'col-span-2 px-2.5 py-2 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-500 text-amber-950 hover:text-slate-950 text-xs font-bold flex items-center justify-center gap-2 transition';
    histBtn.innerHTML = '<i class="fa-solid fa-clock-rotate-left"></i><span>Journal d’activité &amp; Maintenance</span>';
    adminGrid.appendChild(histBtn);
  }
  const existingAuditBtn = document.getElementById('btn-open-audit-log');
  if (existingAuditBtn && !existingAuditBtn._casdarBound) {
    existingAuditBtn._casdarBound = true;
    existingAuditBtn.addEventListener('click', openActivityAuditModal);
  }

  if (!document.getElementById('modal-audit-log')) {
    const aWrap = document.createElement('div');
    aWrap.id = 'modal-audit-log';
    aWrap.className = 'hidden fixed inset-0 z-[2435] bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-4 select-text';
    aWrap.innerHTML = `
      <div class="w-full max-w-4xl bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[88vh]">
        <div class="bg-slate-900 text-white px-5 py-3.5 flex items-center justify-between shrink-0">
          <div class="flex items-center gap-2.5">
            <span class="w-8 h-8 rounded-xl bg-amber-500 text-slate-950 flex items-center justify-center"><i class="fa-solid fa-clock-rotate-left text-sm"></i></span>
            <div>
              <h3 class="text-sm font-extrabold">Journal d'activité &amp; Maintenance du projet</h3>
              <p class="text-[11px] text-slate-400">Séparation Activité Adhérents / Équipe &amp; nettoyage des superpositions</p>
            </div>
          </div>
          <button type="button" data-close-modal="modal-audit-log" class="w-8 h-8 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 flex items-center justify-center"><i class="fa-solid fa-xmark"></i></button>
        </div>

        <div class="px-4 py-2.5 bg-slate-100 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div class="inline-flex items-center p-1 rounded-xl bg-white border border-slate-300 gap-1">
            <button type="button" id="btn-audit-role-adherent"
              class="px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-extrabold flex items-center gap-1.5 transition">
              <i class="fa-solid fa-tractor"></i><span>Activité Adhérents</span>
            </button>
            <button type="button" id="btn-audit-role-admin"
              class="px-3 py-1.5 rounded-lg text-slate-700 hover:bg-slate-100 font-bold flex items-center gap-1.5 transition">
              <i class="fa-solid fa-user-shield text-amber-500"></i><span>Activité Équipe (Admin)</span>
            </button>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <label id="lbl-audit-hide-bulk" class="hidden items-center gap-1.5 text-[11px] font-semibold text-slate-700 cursor-pointer bg-white px-2.5 py-1.5 rounded-lg border border-slate-300">
              <input id="chk-audit-hide-bulk" type="checkbox" checked class="rounded text-amber-600" />
              <span>Masquer les imports bruts non retouchés</span>
            </label>
            <input id="audit-search-input" type="text" placeholder="Filtrer commune, nom, note…"
              class="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs outline-none" />
            <button id="btn-clean-validated-prospection" type="button"
              class="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-[11px] flex items-center gap-1 transition">
              <i class="fa-solid fa-broom"></i><span>Nettoyer prospection sous validées</span>
            </button>
          </div>
        </div>

        <div id="audit-log-list" class="p-4 overflow-y-auto space-y-2 flex-1 bg-slate-50/50 text-xs"></div>
      </div>
    `;
    root.appendChild(aWrap);

    // Délégation sécurisée sans onclick (A1) sur les boutons « Localiser » du journal
    document.getElementById('audit-log-list')?.addEventListener('click', (ev) => {
      const btn = ev.target?.closest?.('[data-focus-parcel-id]');
      if (!btn) return;
      ev.preventDefault();
      const pid = btn.getAttribute('data-focus-parcel-id') || '';
      if (isValidSafeParcelId(pid)) window.focusParcelFromMessage(pid);
    });

    const syncAuditRoleTabsUI = () => {
      const isAdh = activeAuditRoleTab === 'adherent';
      document.getElementById('btn-audit-role-adherent').className = isAdh
        ? 'px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-extrabold flex items-center gap-1.5 transition'
        : 'px-3 py-1.5 rounded-lg text-slate-700 hover:bg-slate-100 font-bold flex items-center gap-1.5 transition';
      document.getElementById('btn-audit-role-admin').className = !isAdh
        ? 'px-3 py-1.5 rounded-lg bg-amber-500 text-slate-950 font-extrabold flex items-center gap-1.5 transition'
        : 'px-3 py-1.5 rounded-lg text-slate-700 hover:bg-slate-100 font-bold flex items-center gap-1.5 transition';
      const lblBulk = document.getElementById('lbl-audit-hide-bulk');
      lblBulk?.classList.toggle('hidden', isAdh);
      lblBulk?.classList.toggle('inline-flex', !isAdh);
    };

    document.getElementById('btn-audit-role-adherent')?.addEventListener('click', () => {
      activeAuditRoleTab = 'adherent';
      syncAuditRoleTabsUI();
      renderActivityAuditList();
    });
    document.getElementById('btn-audit-role-admin')?.addEventListener('click', () => {
      activeAuditRoleTab = 'admin';
      syncAuditRoleTabsUI();
      renderActivityAuditList();
    });
    document.getElementById('chk-audit-hide-bulk')?.addEventListener('change', (ev) => {
      hideAdminUntouchedImportsInLog = Boolean(ev.target.checked);
      renderActivityAuditList();
    });
    document.getElementById('audit-search-input')?.addEventListener('input', renderActivityAuditList);

    document.getElementById('btn-clean-validated-prospection')?.addEventListener('click', async () => {
      const slug = getActiveProjectSlug();
      const alreadyValidated = (parcels || []).filter(
        (p) => !p.deleted && (!slug || p.projet_slug === slug) && ['adhesion_validee', 'operationnel'].includes(p.status) && p.geometry
      );
      if (alreadyValidated.length === 0) {
        showToast('Aucun îlot en Adhésion validée ou Opérationnelle sur ce projet.', 'info');
        return;
      }
      setMapStatusPill('Nettoyage des couches Prospection sous les adhésions validées…', true);
      const count = await reconcileProspectionUnderValidatedAdhesion(alreadyValidated);
      setMapStatusPill('');
      showToast(
        count > 0
          ? `${count} îlot(s) de prospection découpé(s) ou retiré(s) sous vos adhésions validées.`
          : 'Aucune couche de prospection superposée restante.',
        'success'
      );
      if (count > 0) await fetchParcelsFromCloud(true);
    });
  }
}

function openMessagesModal(preselectAdherentId = null) {
  if (!currentUser) return;
  ensureMessagesAndAuditModalsInjected();
  if (preselectAdherentId) activeMessageThreadAdherentId = preselectAdherentId;
  const sub = document.getElementById('msg-modal-project-sub');
  if (sub) sub.textContent = isNationalMasterView ? 'Tous les projets' : `Projet : ${activeProject?.nom || 'CASDAR'}`;
  openModal('modal-messages');
  renderMessagesModalContent();
}

function renderMessagesModalContent() {
  const threadsCol = document.getElementById('msg-threads-col');
  const threadsList = document.getElementById('msg-threads-list');
  const headerTitle = document.getElementById('msg-active-thread-title');
  const feedEl = document.getElementById('msg-active-feed');
  const parcelPicker = document.getElementById('msg-parcel-select');
  const newRecipientSel = document.getElementById('msg-admin-new-recipient');
  if (!feedEl) return;

  const admin = isAdmin();
  const scopedMsgs = getScopedMessagesForCurrentContext();
  const activeSlug = getActiveProjectSlug();

  threadsCol?.classList.toggle('hidden', !admin);

  if (!admin) {
    activeMessageThreadAdherentId = currentUser.id;
    if (headerTitle) headerTitle.textContent = `Mes échanges avec l’équipe (${activeProject?.nom || 'CASDAR Project'})`;

    if (parcelPicker) {
      const ownActive = (adherentOwnParcels.length > 0 ? adherentOwnParcels : parcels)
        .filter((p) => p && !p.deleted && (!activeSlug || p.projet_slug === activeSlug) && (p.isOwner || p.user_id === currentUser.id));
      parcelPicker.innerHTML = '<option value="">Message général sur ce projet (sans îlot précis)</option>' +
        ownActive.map((p) => `<option value="${escapeHtml(p.id)}">Îlot : ${escapeHtml(p.commune || 'Parcelle')} (${escapeHtml(formatHa(p.surfaceHa))})</option>`).join('');
      parcelPicker.classList.remove('hidden');
    }
  } else {
    parcelPicker?.classList.add('hidden');
    const directory = getKnownAdherentDirectory().filter((d) => d.role === 'adherent');

    if (newRecipientSel) {
      newRecipientSel.innerHTML = '<option value="">+ Nouveau fil avec un adhérent…</option>' +
        directory.map((d) => {
          const comDisp = d.commune ? formatCommuneWithCp(d.commune, '', d.commune_insee) : '';
          return `<option value="${escapeHtml(d.user_id)}">${escapeHtml(d.name)}${comDisp ? ` (${escapeHtml(comDisp)})` : ''}</option>`;
        }).join('');
    }

    const threadsMap = new Map();
    scopedMsgs.forEach((m) => {
      const existing = threadsMap.get(m.adherent_id) || {
        adherent_id: m.adherent_id,
        name: m.adherent_name || 'Adhérent',
        unread: 0,
        lastAt: m.created_at,
        lastText: m.content
      };
      if (m.adherent_name) existing.name = m.adherent_name;
      if (!m.read_by_admin) existing.unread += 1;
      existing.lastAt = m.created_at;
      existing.lastText = m.content;
      threadsMap.set(m.adherent_id, existing);
    });

    threadsMap.forEach((t) => {
      const dir = directory.find((d) => d.user_id === t.adherent_id);
      if (dir?.name) t.name = dir.name;
    });

    const threads = Array.from(threadsMap.values()).sort((a, b) => {
      if ((b.unread > 0) !== (a.unread > 0)) return b.unread > 0 ? 1 : -1;
      return String(b.lastAt || '').localeCompare(String(a.lastAt || ''));
    });

    if (!activeMessageThreadAdherentId && threads.length > 0) {
      activeMessageThreadAdherentId = threads[0].adherent_id;
    }

    if (threadsList) {
      if (threads.length === 0) {
        threadsList.innerHTML = '<p class="p-3 text-[11px] text-slate-400 italic">Aucun échange sur ce projet. Choisissez un adhérent ci-dessus pour démarrer.</p>';
      } else {
        threadsList.innerHTML = threads.map((t) => {
          const active = t.adherent_id === activeMessageThreadAdherentId;
          return `
            <button type="button" data-thread-uid="${escapeHtml(t.adherent_id)}"
              class="w-full text-left px-3 py-2.5 border-b border-slate-100 hover:bg-sky-50 transition flex items-start justify-between gap-2 ${active ? 'bg-sky-50 border-l-4 border-l-sky-600' : ''}">
              <div class="min-w-0">
                <p class="font-bold text-slate-800 truncate">${escapeHtml(t.name)}</p>
                <p class="text-[11px] text-slate-500 truncate">${escapeHtml(t.lastText || '')}</p>
              </div>
              <div class="flex flex-col items-end gap-1 shrink-0">
                <span class="text-[10px] text-slate-400">${escapeHtml(formatShortDateTimeFr(t.lastAt))}</span>
                ${t.unread > 0 ? `<span class="px-1.5 py-0.5 rounded-full bg-red-600 text-white text-[10px] font-extrabold">${t.unread}</span>` : ''}
              </div>
            </button>
          `;
        }).join('');

        threadsList.querySelectorAll('[data-thread-uid]').forEach((btn) => {
          btn.addEventListener('click', () => {
            activeMessageThreadAdherentId = btn.getAttribute('data-thread-uid');
            renderMessagesModalContent();
          });
        });
      }
    }

    const activeDir = directory.find((d) => d.user_id === activeMessageThreadAdherentId);
    const activeThread = threadsMap.get(activeMessageThreadAdherentId);
    if (headerTitle) {
      headerTitle.textContent = activeMessageThreadAdherentId
        ? `Discussion avec ${activeDir?.name || activeThread?.name || 'Adhérent'}`
        : 'Sélectionnez une discussion';
    }
  }

  if (!activeMessageThreadAdherentId) {
    feedEl.innerHTML = '<p class="text-center text-slate-400 italic py-8">Sélectionnez un adhérent à gauche pour afficher ou démarrer une discussion.</p>';
    return;
  }

  const threadMsgs = scopedMsgs.filter((m) => m.adherent_id === activeMessageThreadAdherentId);
  if (threadMsgs.length === 0) {
    feedEl.innerHTML = '<p class="text-center text-slate-400 italic py-8">Aucun message pour le moment. Écrivez ci-dessous pour démarrer l’échange.</p>';
  } else {
    feedEl.innerHTML = threadMsgs.map((m) => {
      const fromTeam = m.sender_role !== 'adherent';
      const isMe = (admin && fromTeam) || (!admin && !fromTeam);
      const hasSafeParcel = Boolean(m.parcelle_id && isValidSafeParcelId(m.parcelle_id));
      const parcelBtn = hasSafeParcel
        ? `<button type="button" data-focus-parcel-id="${escapeHtml(m.parcelle_id)}"
            class="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-900/10 hover:bg-slate-900/20 text-[10px] font-bold">
            <i class="fa-solid fa-location-crosshairs"></i>
            <span>${escapeHtml(m.parcelle_label || 'Voir l’îlot sur la carte')}</span>
          </button>`
        : '';
      return `
        <div class="flex ${isMe ? 'justify-end' : 'justify-start'}">
          <div class="max-w-[85%] rounded-2xl px-3.5 py-2 text-xs shadow-2xs ${isMe ? 'bg-sky-600 text-white' : 'bg-white border border-slate-200 text-slate-800'}">
            <div class="flex items-center justify-between gap-3 text-[10px] ${isMe ? 'text-sky-100' : 'text-slate-400'} mb-0.5">
              <strong>${escapeHtml(fromTeam ? `Équipe (${m.sender_name || 'Admin'})` : (m.sender_name || 'Adhérent'))}</strong>
              <span>${escapeHtml(formatShortDateTimeFr(m.created_at))}</span>
            </div>
            <p class="whitespace-pre-line leading-relaxed">${escapeHtml(m.content)}</p>
            ${parcelBtn}
          </div>
        </div>
      `;
    }).join('');
    feedEl.scrollTop = feedEl.scrollHeight;
  }

  const needsMarkRead = admin
    ? threadMsgs.some((m) => !m.read_by_admin)
    : threadMsgs.some((m) => !m.read_by_adherent);
  if (needsMarkRead && supabaseClient) {
    supabaseClient.rpc('mark_messages_read', { p_adherent_id: activeMessageThreadAdherentId, p_parcelle_id: null })
      .then(() => loadAllMessages());
  }
}

window.focusParcelFromMessage = function focusParcelFromMessage(parcelId) {
  if (!isValidSafeParcelId(parcelId)) return;
  const p = parcelsById.get(parcelId) || adherentOwnParcels.find((x) => x.id === parcelId);
  if (!p?.geometry) {
    showToast("Cet îlot n'est plus sur la carte active (vérifiez la corbeille).", 'warning');
    return;
  }
  closeModal('modal-messages');
  closeModal('modal-audit-log');
  window.zoomToParcelById(p.id);
};

async function openActivityAuditModal() {
  if (!isAdmin()) return;
  ensureMessagesAndAuditModalsInjected();
  if (!adminAllParcelsLoaded) await fetchParcelsFromCloud(true);
  openModal('modal-audit-log');
  renderActivityAuditList();
}

function renderActivityAuditList() {
  const listEl = document.getElementById('audit-log-list');
  if (!listEl) return;

  const q = normalizeSearchText(document.getElementById('audit-search-input')?.value || '');
  const slug = getActiveProjectSlug();
  const isAdhTab = activeAuditRoleTab === 'adherent';

  const candidates = (parcels || [])
    .filter((p) => {
      if (!p || (slug && p.projet_slug !== slug)) return false;
      if (isAdhTab) return p.family === 'adhesion';
      if (p.family !== 'prospection') return false;
      if (hideAdminUntouchedImportsInLog) {
        const isBulkId = /^(rpg|for)_/.test(p.id);
        if (isBulkId && p.status === 'a_verifier' && !p.deleted && !p.note) return false;
      }
      return true;
    })
    .filter((p) => {
      if (!q) return true;
      const appName = [p.applicant?.prenom, p.applicant?.nom].filter(Boolean).join(' ') || p.applicant?.name || '';
      const hay = normalizeSearchText(`${p.commune} ${p.cadastreRef} ${p.culture} ${p.note} ${appName} ${STATUS_CONFIG[p.status]?.label || ''}`);
      return hay.includes(q);
    })
    .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))
    .slice(0, 200);

  if (candidates.length === 0) {
    listEl.innerHTML = `<p class="text-center text-slate-400 italic py-8">${isAdhTab ? 'Aucune activité Adhérent enregistrée sur ce projet.' : 'Aucune modification manuelle Équipe (décochez le filtre ci-dessus pour voir les lots importés).'}</p>`;
    return;
  }

  listEl.innerHTML = candidates.map((p) => {
    const cfg = STATUS_CONFIG[p.status] || STATUS_CONFIG.a_verifier;
    const disp = getParcelDisplayInfo(p);
    const canFocus = !p.deleted && p.geometry && isValidSafeParcelId(p.id);
    return `
      <div class="rounded-xl border border-slate-200 bg-white p-3 flex flex-wrap items-center justify-between gap-2">
        <div class="space-y-0.5 min-w-0 flex-1">
          <div class="flex flex-wrap items-center gap-1.5">
            ${p.deleted ? '<span class="px-2 py-0.5 rounded bg-red-100 text-red-800 border border-red-300 text-[10px] font-extrabold">Corbeille</span>' : ''}
            <span class="px-2 py-0.5 rounded border text-[10px] font-bold ${cfg.badgeBg}">${escapeHtml(cfg.label)}</span>
            <strong class="text-slate-900">${escapeHtml(disp.title)}</strong>
            ${p.commune ? `<span class="text-slate-600">· ${escapeHtml(p.commune)}</span>` : ''}
            <span class="font-extrabold text-slate-800">(${escapeHtml(p.status === 'interdiction' ? 'Zone UAS' : formatHa(p.surfaceHa))})</span>
          </div>
          <p class="text-[11px] text-slate-500">
            Mis à jour : ${escapeHtml(formatShortDateTimeFr(p.updated_at) || p.dateStr)}
            ${p.cadastreRef ? ` · <span class="font-mono text-[10px]">${escapeHtml(p.cadastreRef)}</span>` : ''}
          </p>
          ${p.note ? `<p class="mt-1 rounded bg-sky-50 border border-sky-200 px-2 py-1 text-[11px] text-sky-950"><strong>Note :</strong> ${escapeHtml(p.note)}</p>` : ''}
        </div>
        ${canFocus ? `<button type="button" data-focus-parcel-id="${escapeHtml(p.id)}" class="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-sky-600 text-slate-800 hover:text-white text-[11px] font-bold transition shrink-0"><i class="fa-solid fa-location-crosshairs mr-1"></i>Localiser</button>` : ''}
      </div>
    `;
  }).join('');
}

// =========================================================================
// 5. SYNTHÈSE MULTI-PROJETS & EXPORTS CSV PROTÉGÉS ANTI-FORMULES (A6)
// =========================================================================
function downloadBlobFile(content, filename, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 150);
}

// Correctif A6 : neutralisation des formules Excel / Calc (=, +, -, @, tabulation, retour chariot)
function csvCellFr(val) {
  const raw = String(val ?? '');
  const startsWithCtrl = /^[\t\r\n]/.test(raw);
  let str = raw.replace(/\r?\n/g, ' ');
  if (startsWithCtrl || /^[=+\-@\t\r]/.test(str) || /^\s+[=+\-@]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

function formatDecimalFr(num) {
  return String(Number(num || 0).toFixed(2)).replace('.', ',');
}

function buildDetailedCsvFromParcelsList(parcelRows, filenamePrefix = 'casdar_export') {
  const headers = [
    'Projet_Slug', 'Projet_Nom', 'Region', 'Theme', 'ID_Parcelle', 'Famille', 'Statut',
    'Nom_Affiche', 'Date_JJMMAA', 'Commune', 'Reference_Cadastre_Ilot', 'Surface_ha',
    'Culture_ou_Peuplement', 'Acces_OK', 'Obstacle', 'Carte_Aero_UAS',
    'Adherent_Prenom', 'Adherent_Nom', 'Exploitation_Structure', 'Telephone', 'Email',
    'Note', 'Lien_Carte_CASDAR', 'Lien_Google_Maps'
  ];

  const lines = [headers.join(';')];
  parcelRows.forEach((p) => {
    if (!p || p.deleted || p.status === 'interdiction') return;
    const proj = projectsBySlug.get(p.projet_slug) || activeProject || {};
    const disp = getParcelDisplayInfo(p);
    const app = disp.isAdhesion ? (p.applicant || {}) : {};
    const gps = buildParcelGpsInfo(p.geometry, p.projet_slug);

    lines.push([
      p.projet_slug || '',
      proj.nom || '',
      proj.region || '',
      proj.theme === 'foret' ? 'Forêt post-incendie' : 'Agriculture',
      p.id,
      p.family,
      STATUS_CONFIG[p.status]?.label || p.status,
      disp.title,
      p.dateStr,
      p.commune,
      p.cadastreRef,
      formatDecimalFr(p.surfaceHa),
      p.culture,
      p.checklist?.acces ? 'OUI' : 'NON',
      p.checklist?.obstacle ? 'OUI' : 'NON',
      p.checklist?.aero ? 'OUI' : 'NON',
      app.prenom || '',
      app.nom || '',
      app.exploitation || '',
      app.phone || '',
      app.email || '',
      p.note || '',
      gps.appLink,
      gps.googleMapsLink
    ].map(csvCellFr).join(';'));
  });

  const stamp = new Date().toISOString().slice(0, 10);
  downloadBlobFile(`\uFEFF${lines.join('\r\n')}`, `${filenamePrefix}_${stamp}.csv`, 'text/csv;charset=utf-8');
}

window.exportProjectDetailedCsvBySlug = async function exportProjectDetailedCsvBySlug(targetSlug = null) {
  const isAllNational = targetSlug === '__all__';
  if (isAllNational && !isMaster()) {
    showToast('L’export nominatif national est réservé au compte Master.', 'error');
    return;
  }
  if (!isAllNational && (!isValidProjectSlug(targetSlug) || !canAdminProject(targetSlug))) {
    showToast('Vous ne pouvez exporter le CSV nominatif que sur vos projets autorisés.', 'warning');
    return;
  }

  setMapStatusPill('Préparation de l’export CSV Excel FR…', true);
  try {
    const rawRows = await fetchAllRowsPaginated(
      'parcelles',
      'id, projet_slug, user_id, status, family, deleted, updated_at, data',
      'projet_slug',
      isAllNational ? null : targetSlug
    );
    const activeRows = rawRows.filter((r) => !r.deleted && r.status !== 'interdiction');
    if (activeRows.length === 0) {
      setMapStatusPill('');
      showToast('Aucun îlot actif à exporter sur cette sélection.', 'info');
      return;
    }

    const adhIds = activeRows.filter((r) => r.family === 'adhesion').map((r) => r.id);
    const contactsMap = await fetchContactsForParcelIds(adhIds);
    const normalized = activeRows.map((r) => normalizeCloudParcelRow(r, contactsMap)).filter(Boolean);

    buildDetailedCsvFromParcelsList(
      normalized,
      isAllNational ? 'casdar_national_nominatif' : `casdar_${targetSlug}_nominatif`
    );
    showToast(`${normalized.length} îlot(s) exporté(s) en CSV Excel FR.`, 'success');
  } catch (err) {
    showToast(`Erreur lors de l'export CSV : ${err.message}`, 'error');
  } finally {
    setMapStatusPill('');
  }
};

function exportSynthesisSummaryTableCsv() {
  if (!isAnyAdmin()) return;
  const rows = synthesisStatsCache.projects || [];
  if (rows.length === 0) {
    showToast('Aucune statistique projet disponible.', 'warning');
    return;
  }

  const headers = [
    'Projet_Slug', 'Projet_Nom', 'Region', 'Theme', 'Etat',
    'Prospection_Ilots', 'Prospection_ha', 'A_Verifier_ha', 'Valide_ha', 'Ecartee_ha',
    'Demandes_Attente_Ilots', 'Demandes_Attente_ha',
    'Adhesions_Validees_Ilots', 'Adhesions_Validees_ha',
    'Operationnel_Ilots', 'Operationnel_ha',
    'Total_Adhesion_Ilots', 'Total_Adhesion_ha'
  ];

  const lines = [headers.join(';')];
  rows.forEach((r) => {
    lines.push([
      r.slug,
      r.nom,
      r.region,
      r.theme === 'foret' ? 'Forêt post-incendie' : 'Agriculture',
      r.etat,
      r.prospection_count || 0,
      formatDecimalFr(r.prospection_ha),
      formatDecimalFr(r.a_verifier_ha),
      formatDecimalFr(r.valide_ha),
      formatDecimalFr(r.ecartee_ha),
      r.demande_count || 0,
      formatDecimalFr(r.demande_ha),
      r.adhesion_validee_count || 0,
      formatDecimalFr(r.adhesion_validee_ha),
      r.operationnel_count || 0,
      formatDecimalFr(r.operationnel_ha),
      r.adhesion_count || 0,
      formatDecimalFr(r.adhesion_ha)
    ].map(csvCellFr).join(';'));
  });

  const stamp = new Date().toISOString().slice(0, 10);
  downloadBlobFile(`\uFEFF${lines.join('\r\n')}`, `casdar_synthese_projets_${stamp}.csv`, 'text/csv;charset=utf-8');
  showToast('Tableau de synthèse consolidé exporté en CSV.', 'success');
}

function ensureSynthesisModalInjected() {
  if (document.getElementById('modal-synthesis')) return;
  const root = document.getElementById('dynamic-modals-root') || document.body;

  const wrap = document.createElement('div');
  wrap.id = 'modal-synthesis';
  wrap.className = 'hidden fixed inset-0 z-[2455] bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 overflow-y-auto select-text';
  wrap.innerHTML = `
    <div class="w-full max-w-6xl bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden my-auto flex flex-col max-h-[92vh]">
      <div class="bg-slate-900 text-white px-5 py-3.5 flex items-center justify-between shrink-0">
        <div class="flex items-center gap-2.5">
          <span class="w-8 h-8 rounded-xl bg-emerald-600 flex items-center justify-center">
            <i class="fa-solid fa-chart-pie text-white text-sm"></i>
          </span>
          <div>
            <h3 class="text-sm font-extrabold">Synthèse générale CASDAR Project</h3>
            <p class="text-[11px] text-slate-400">Surfaces consolidées par projet (hors zones rouges drone) &amp; exports CSV Excel FR</p>
          </div>
        </div>
        <button type="button" data-close-modal="modal-synthesis" class="w-8 h-8 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 flex items-center justify-center">
          <i class="fa-solid fa-xmark"></i>
        </button>
      </div>

      <div class="p-5 overflow-y-auto space-y-4 text-xs flex-1">
        <div id="synthesis-kpi-cards" class="grid grid-cols-2 lg:grid-cols-5 gap-2.5"></div>

        <div class="rounded-xl border border-slate-200 overflow-x-auto">
          <table class="synthesis-table w-full text-left border-collapse">
            <thead>
              <tr class="border-b border-slate-200 text-[10px] font-extrabold uppercase tracking-wider text-slate-500">
                <th class="py-2.5 px-3">Projet &amp; Région</th>
                <th class="py-2.5 px-2">Thème / État</th>
                <th class="py-2.5 px-2 text-right">Prospection</th>
                <th class="py-2.5 px-2 text-right">Demandes attente</th>
                <th class="py-2.5 px-2 text-right">Adhésions validées</th>
                <th class="py-2.5 px-2 text-right">Opérationnelles</th>
                <th class="py-2.5 px-2 text-right">Total Adhésion</th>
                <th class="py-2.5 px-3 text-right">Actions &amp; Export</th>
              </tr>
            </thead>
            <tbody id="synthesis-table-body" class="divide-y divide-slate-100 text-xs"></tbody>
          </table>
        </div>
      </div>

      <div class="px-5 py-3 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2 shrink-0 text-xs">
        <button type="button" id="btn-synth-export-summary"
          class="px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 font-bold text-slate-800 flex items-center gap-1.5">
          <i class="fa-solid fa-table text-sky-600"></i>
          <span>Exporter ce tableau de synthèse (CSV)</span>
        </button>
        <div class="flex items-center gap-2">
          <button type="button" id="btn-synth-export-national"
            class="hidden px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-600 text-white font-extrabold items-center gap-1.5 shadow-sm">
            <i class="fa-solid fa-file-csv"></i>
            <span>CSV nominatif national (Master)</span>
          </button>
          <button type="button" data-close-modal="modal-synthesis"
            class="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold">
            Fermer
          </button>
        </div>
      </div>
    </div>
  `;
  root.appendChild(wrap);

  document.getElementById('btn-synth-export-summary')?.addEventListener('click', exportSynthesisSummaryTableCsv);
  document.getElementById('btn-synth-export-national')?.addEventListener('click', () => {
    window.exportProjectDetailedCsvBySlug('__all__');
  });

  // Délégation sécurisée sans onclick (A1) sur les actions du tableau de synthèse
  document.getElementById('synthesis-table-body')?.addEventListener('click', (ev) => {
    const openBtn = ev.target?.closest?.('[data-synth-open-slug]');
    if (openBtn) {
      ev.preventDefault();
      const slug = openBtn.getAttribute('data-synth-open-slug') || '';
      if (isValidProjectSlug(slug)) {
        closeModal('modal-synthesis');
        window.selectAndActivateProject(slug, { closeWelcome: true, fitProject: true });
      }
      return;
    }

    const expBtn = ev.target?.closest?.('[data-synth-export-slug]');
    if (expBtn) {
      ev.preventDefault();
      const slug = expBtn.getAttribute('data-synth-export-slug') || '';
      if (isValidProjectSlug(slug)) {
        window.exportProjectDetailedCsvBySlug(slug);
      }
    }
  });
}

window.openSynthesisModal = async function openSynthesisModal() {
  if (!isAnyAdmin()) {
    showToast('La synthèse multi-projets est réservée aux comptes Admin et Master.', 'warning');
    return;
  }
  ensureSynthesisModalInjected();
  openModal('modal-synthesis');

  await loadProjectsCatalogAndSynthesis();
  const g = synthesisStatsCache.global || {};
  const list = synthesisStatsCache.projects || [];

  const natBtn = document.getElementById('btn-synth-export-national');
  if (natBtn) {
    natBtn.classList.toggle('hidden', !isMaster());
    natBtn.classList.toggle('flex', isMaster());
  }

  const kpiEl = document.getElementById('synthesis-kpi-cards');
  if (kpiEl) {
    kpiEl.innerHTML = `
      <div class="rounded-xl bg-slate-50 border border-slate-200 p-3">
        <p class="text-[10px] font-extrabold uppercase text-slate-500">Projets actifs</p>
        <p class="mt-1 text-base font-extrabold text-slate-900">${Number(g.projects_count || list.length)}</p>
      </div>
      <div class="rounded-xl bg-sky-50 border border-sky-200 p-3">
        <p class="text-[10px] font-extrabold uppercase text-sky-700">Total Prospection</p>
        <p class="mt-1 text-base font-extrabold text-sky-700">${formatHa(g.prospection_ha || 0)}</p>
        <p class="text-[10px] text-sky-800">${Number(g.prospection_count || 0)} îlot(s)</p>
      </div>
      <div class="rounded-xl bg-green-900/10 border border-green-800/30 p-3">
        <p class="text-[10px] font-extrabold uppercase text-green-900">Demandes en attente</p>
        <p class="mt-1 text-base font-extrabold text-green-900">${formatHa(g.demande_ha || 0)}</p>
        <p class="text-[10px] text-green-800">${Number(g.demande_count || 0)} dossier(s)</p>
      </div>
      <div class="rounded-xl bg-emerald-50 border border-emerald-200 p-3">
        <p class="text-[10px] font-extrabold uppercase text-emerald-700">Validées + Opérat.</p>
        <p class="mt-1 text-base font-extrabold text-emerald-700">${formatHa((Number(g.adhesion_validee_ha) || 0) + (Number(g.operationnel_ha) || 0))}</p>
        <p class="text-[10px] text-emerald-800">${Number(g.adhesion_validee_count || 0) + Number(g.operationnel_count || 0)} îlot(s)</p>
      </div>
      <div class="rounded-xl bg-emerald-600 text-white p-3">
        <p class="text-[10px] font-extrabold uppercase text-emerald-100">Total Adhésion</p>
        <p class="mt-1 text-base font-extrabold">${formatHa(g.adhesion_ha || 0)}</p>
        <p class="text-[10px] text-emerald-100">${Number(g.adhesion_count || 0)} îlot(s) engagé(s)</p>
      </div>
    `;
  }

  const tbody = document.getElementById('synthesis-table-body');
  if (tbody) {
    tbody.innerHTML = list.map((r) => {
      const safeSlug = isValidProjectSlug(r.slug) ? escapeHtml(r.slug) : '';
      const canExportNominative = Boolean(safeSlug && canAdminProject(r.slug));
      const isForet = r.theme === 'foret';
      const etObj = PROJECT_ETATS[r.etat] || PROJECT_ETATS.ouvert;

      return `
        <tr class="hover:bg-slate-50 transition">
          <td class="py-2.5 px-3">
            <p class="font-extrabold text-slate-900">${escapeHtml(r.nom)}</p>
            <p class="text-[11px] text-slate-500">${escapeHtml(r.region)}${r.sous_titre ? ` · ${escapeHtml(r.sous_titre)}` : ''}</p>
          </td>
          <td class="py-2.5 px-2 space-y-1">
            <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-bold ${isForet ? 'bg-orange-50 text-orange-900 border-orange-200' : 'bg-emerald-50 text-emerald-900 border-emerald-200'}">
              <i class="fa-solid ${isForet ? 'fa-tree' : 'fa-seedling'}"></i>
              <span>${isForet ? 'Forêt' : 'Agriculture'}</span>
            </span>
            <div>
              <span data-etat="${escapeHtml(r.etat)}" class="project-etat-pill px-1.5 py-0.5 rounded text-[9px] font-bold">${escapeHtml(etObj.shortLabel)}</span>
            </div>
          </td>
          <td class="py-2.5 px-2 text-right font-semibold text-sky-700">
            ${formatHa(r.prospection_ha || 0)}
            <div class="text-[10px] text-slate-400 font-normal">${Number(r.prospection_count || 0)} îlot(s)</div>
          </td>
          <td class="py-2.5 px-2 text-right font-semibold text-green-900">
            ${formatHa(r.demande_ha || 0)}
            <div class="text-[10px] text-slate-400 font-normal">${Number(r.demande_count || 0)}</div>
          </td>
          <td class="py-2.5 px-2 text-right font-semibold text-emerald-700">
            ${formatHa(r.adhesion_validee_ha || 0)}
            <div class="text-[10px] text-slate-400 font-normal">${Number(r.adhesion_validee_count || 0)}</div>
          </td>
          <td class="py-2.5 px-2 text-right font-semibold text-blue-800">
            ${formatHa(r.operationnel_ha || 0)}
            <div class="text-[10px] text-slate-400 font-normal">${Number(r.operationnel_count || 0)}</div>
          </td>
          <td class="py-2.5 px-2 text-right font-extrabold text-emerald-800">
            ${formatHa(r.adhesion_ha || 0)}
            <div class="text-[10px] text-slate-400 font-normal">${Number(r.adhesion_count || 0)} îlot(s)</div>
          </td>
          <td class="py-2.5 px-3 text-right">
            <div class="inline-flex items-center gap-1.5">
              ${safeSlug ? `<button type="button" data-synth-open-slug="${safeSlug}"
                class="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 font-bold text-[11px]">
                Carte
              </button>` : ''}
              ${canExportNominative
                ? `<button type="button" data-synth-export-slug="${safeSlug}"
                    class="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-[11px] flex items-center gap-1">
                    <i class="fa-solid fa-file-csv"></i><span>CSV nominatif</span>
                  </button>`
                : '<span class="px-2 py-1 rounded bg-slate-100 text-slate-400 text-[10px] font-semibold" title="Totaux visibles en lecture seule (hors de vos projets autorisés)">Lecture seule</span>'}
            </div>
          </td>
        </tr>
      `;
    }).join('');
  }
};

// --- Exports CSV / GeoJSON & Import JSON sécurisé du projet actif (A1, A11) ---
function exportActiveViewCsv() {
  if (!isAdmin()) {
    showToast('Export réservé aux administrateurs autorisés sur ce projet.', 'warning');
    return;
  }
  const activeParcels = filterParcelsForDisplay().filter((p) => !p.deleted && p.status !== 'interdiction');
  if (activeParcels.length === 0) {
    showToast('Aucun îlot actif à exporter dans le filtre courant.', 'warning');
    return;
  }
  const slug = getActiveProjectSlug() || 'selection';
  buildDetailedCsvFromParcelsList(activeParcels, `casdar_${slug}_filtre`);
  showToast(`${activeParcels.length} îlot(s) exporté(s) en CSV Excel FR.`, 'success');
}

function exportActiveViewGeojson() {
  if (!isAdmin()) {
    showToast('Export réservé aux administrateurs autorisés sur ce projet.', 'warning');
    return;
  }
  const activeParcels = filterParcelsForDisplay();
  if (activeParcels.length === 0) {
    showToast('Aucun îlot à exporter.', 'warning');
    return;
  }

  const slug = getActiveProjectSlug() || 'national';
  const features = activeParcels
    .filter((p) => p.geometry)
    .map((p) => {
      const disp = getParcelDisplayInfo(p);
      return {
        type: 'Feature',
        id: p.id,
        properties: {
          id: p.id,
          projet_slug: p.projet_slug,
          status: p.status,
          family: p.family,
          name: disp.title,
          dateStr: p.dateStr,
          commune: p.commune,
          cadastreRef: p.cadastreRef,
          surfaceHa: p.status === 'interdiction' ? 0 : p.surfaceHa,
          culture: p.culture,
          checklist: p.checklist,
          note: p.note,
          ...(p.notam_expires_at ? { notam_expires_at: p.notam_expires_at } : {}),
          ...(p.user_id ? { user_id: p.user_id } : {}),
          ...(disp.isAdhesion && p.applicant ? { applicant: p.applicant } : {})
        },
        geometry: p.geometry
      };
    });

  const stamp = new Date().toISOString().slice(0, 10);
  downloadBlobFile(
    JSON.stringify({ type: 'FeatureCollection', name: `CASDAR_${slug}`, exportedAt: new Date().toISOString(), features }, null, 2),
    `casdar_${slug}_ilots_${stamp}.geojson`,
    'application/geo+json;charset=utf-8'
  );
  showToast(`${features.length} îlot(s) exporté(s) en GeoJSON.`, 'success');
}

async function handleImportJsonFile(file) {
  const slug = getActiveProjectSlug();
  if (!file || !isAdmin() || !slug) return;

  if (file.size > MAX_IMPORT_JSON_BYTES) {
    showToast('Fichier JSON / GeoJSON trop volumineux (limite fixée à 25 Mo).', 'error', 5000);
    return;
  }

  try {
    const parsed = JSON.parse(await file.text());
    const items = parsed.type === 'FeatureCollection' && Array.isArray(parsed.features)
      ? parsed.features
      : (Array.isArray(parsed) ? parsed : (Array.isArray(parsed.parcels) ? parsed.parcels : null));

    if (!items) throw new Error('Format JSON non reconnu (attendu : FeatureCollection GeoJSON).');
    if (items.length === 0) {
      showToast('Le fichier sélectionné ne contient aucun îlot.', 'warning');
      return;
    }
    if (items.length > 15000) {
      throw new Error('Le fichier dépasse la limite de 15 000 entités par import.');
    }

    const confirmed = await confirmDialog({
      title: `Importer ${items.length} élément(s) dans « ${activeProject?.nom || slug} » ?`,
      message: 'Les identifiants seront vérifiés, les libellés normalisés et les îlots déjà présents en base ne seront pas écrasés.',
      confirmText: 'Lancer l’import',
      danger: false
    });
    if (!confirmed) return;

    isBulkImporting = true;
    setMapStatusPill(`Import de ${items.length} îlot(s) en cours…`, true);

    const prospectionBatch = [];
    const importedProspIds = [];
    let totalHa = 0;
    let adhImported = 0;

    for (const item of items) {
      const props = item.properties || item.data || item;
      const geom = simplifyParcelGeometry(item.geometry || props.geometry || item);
      if (!geom) continue;

      // Correctif A1 : assainissement systématique de l'identifiant importé
      const rawIdCandidate = String(item.id || props.id || '').trim();
      const id = rawIdCandidate
        ? sanitizeSafeParcelId(rawIdCandidate, `imp_${slug}`)
        : generateParcelId(`imp_${slug}`);
      if (parcelsById.has(id)) continue;

      const rawStatus = props.status || (props.applicant ? 'demande_adhesion' : 'a_verifier');
      const status = STATUS_CONFIG[rawStatus] ? rawStatus : 'a_verifier';
      const family = getStatusFamily(status);
      const surfaceHa = status === 'interdiction'
        ? 0
        : (Number(props.surfaceHa) > 0 ? Number(props.surfaceHa) : computeGeojsonAreaHa(geom));
      const rawCult = String(props.culture || props.code_cultu || props.CODE_CULTU || props.tfv || '').trim();
      const rawGrp = String(props.code_group || props.CODE_GROUP || '').trim();
      const culture = normalizeCultureFormatB(rawCult, rawGrp);
      const notamExp = status === 'interdiction' ? String(props.notam_expires_at || '').trim() : '';

      if (family === 'adhesion' && props.applicant) {
        const ok = await syncParcelToCloud({
          id,
          projet_slug: slug,
          user_id: props.user_id || props.applicant?.user_id || null,
          deleted: Boolean(props.deleted || false),
          status,
          family,
          name: String(props.name || '.').trim(),
          dateStr: formatToDateStr(props.dateStr),
          commune: String(props.commune || props.nom_com || '').trim(),
          cadastreRef: String(props.cadastreRef || '').trim(),
          surfaceHa,
          culture,
          note: String(props.note || '').trim(),
          checklist: props.checklist || { acces: false, obstacle: false, aero: false },
          geometry: geom
        }, props.applicant);
        if (ok) adhImported += 1;
      } else {
        const dataObj = {
          projet_slug: slug,
          geometry: geom,
          name: String(props.name || '.').trim() || '.',
          dateStr: formatToDateStr(props.dateStr),
          status,
          family: 'prospection',
          commune: String(props.commune || props.nom_com || '').trim(),
          cadastreRef: String(props.cadastreRef || '').trim(),
          surfaceHa,
          culture,
          note: String(props.note || '').trim(),
          checklist: {
            acces: Boolean(props.checklist?.acces),
            obstacle: Boolean(props.checklist?.obstacle),
            aero: Boolean(props.checklist?.aero)
          }
        };
        if (notamExp) dataObj.notam_expires_at = notamExp;

        prospectionBatch.push({
          id,
          projet_slug: slug,
          user_id: null,
          status,
          family: 'prospection',
          deleted: Boolean(props.deleted || false),
          updated_at: new Date().toISOString(),
          data: dataObj
        });
        importedProspIds.push(id);
        totalHa += surfaceHa;
      }
    }

    for (let i = 0; i < prospectionBatch.length; i += 150) {
      const chunk = prospectionBatch.slice(i, i + 150);
      const { error } = await supabaseClient
        .from('parcelles')
        .upsert(chunk, { onConflict: 'id', ignoreDuplicates: true });
      if (error) throw error;
    }

    if (importedProspIds.length > 0) {
      try {
        localStorage.setItem(getProjectLastImportStorageKey(), JSON.stringify({
          projet_slug: slug,
          date: todayDateStr(),
          communes: file.name,
          totalHa: Math.round(totalHa * 100) / 100,
          ids: importedProspIds
        }));
      } catch (_) { /* ignore */ }
      refreshLastRpgImportBanner();
    }

    showToast(`${importedProspIds.length + adhImported} nouvel(aux) îlot(s) importé(s).`, 'success');
  } catch (err) {
    console.error('Erreur import JSON :', err);
    showToast(`Échec de l'import JSON : ${err.message}`, 'error');
  } finally {
    isBulkImporting = false;
    setMapStatusPill('');
    await fetchParcelsFromCloud(true);
  }
}

// =========================================================================
// 6. INITIALISATION DU MODULE 05 & AMORÇAGE GLOBAL DE L'APPLICATION
// =========================================================================
function initModule05CloudAndSynthesis() {
  ensureMessagesAndAuditModalsInjected();

  document.getElementById('btn-refresh-data')?.addEventListener('click', () => fetchParcelsFromCloud(true));
  document.getElementById('btn-open-synthesis')?.addEventListener('click', () => window.openSynthesisModal());
  document.getElementById('btn-open-messages')?.addEventListener('click', () => openMessagesModal());

  document.getElementById('btn-ilot-quick-msg-send')?.addEventListener('click', async () => {
    const input = document.getElementById('ilot-quick-msg-input');
    const ilotId = (document.getElementById('ilot-id')?.value || '').trim();
    const parcel = parcelsById.get(ilotId) || adherentOwnParcels.find((p) => p.id === ilotId);
    if (!parcel || !input || !input.value.trim()) return;

    const pSlug = parcel.projet_slug || getActiveProjectSlug() || 'autoroute-pluie';
    const ownerUid = parcel.user_id || parcel.applicant?.user_id || (!canAdminProject(pSlug) ? currentUser?.id : null);
    const ok = await sendInternalMessage({
      projetSlug: pSlug,
      parcelleId: parcel.id,
      parcelleLabel: `${parcel.commune || 'Îlot'} · ${formatHa(parcel.surfaceHa)}`,
      adherentId: ownerUid,
      adherentName: parcel.applicant?.name || '',
      content: input.value
    });
    if (ok) {
      input.value = '';
      renderIlotMessagesBox(parcel);
    }
  });

  // Corbeille & Actions en Lot
  const setTrashView = (active) => {
    uiState.showTrash = Boolean(active);
    const btnTrash = document.getElementById('btn-toggle-trash');
    const banner = document.getElementById('trash-mode-banner');
    if (btnTrash) {
      btnTrash.setAttribute('aria-pressed', String(uiState.showTrash));
      btnTrash.classList.toggle('bg-red-600', uiState.showTrash);
      btnTrash.classList.toggle('text-white', uiState.showTrash);
      btnTrash.classList.toggle('bg-white', !uiState.showTrash);
    }
    banner?.classList.toggle('hidden', !uiState.showTrash);
    fetchParcelsFromCloud(true);
  };

  document.getElementById('btn-toggle-trash')?.addEventListener('click', () => setTrashView(!uiState.showTrash));
  document.getElementById('btn-exit-trash')?.addEventListener('click', () => setTrashView(false));
  document.getElementById('btn-empty-trash')?.addEventListener('click', emptyAllTrash);
  document.getElementById('btn-batch-apply-status')?.addEventListener('click', applyBatchStatusChange);
  document.getElementById('btn-batch-trash')?.addEventListener('click', applyBatchMoveToTrash);

  // Importateur par commune (Agriculture & Forêt) + Annulation 1 clic
  document.getElementById('btn-open-rpg-importer')?.addEventListener('click', () => {
    if (!isAdmin() || isNationalMasterView) return;
    refreshLastRpgImportBanner();
    openModal('modal-rpg-import');
  });

  document.getElementById('btn-rpg-imp-search-commune')?.addEventListener('click', searchRpgImportCommunes);
  document.getElementById('rpg-imp-commune-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      searchRpgImportCommunes();
    }
  });

  document.getElementById('btn-rpg-imp-add-all')?.addEventListener('click', () => {
    rpgImpLastSearchResults.forEach((c) => {
      const cp = extractPrimaryPostalCode(c, c.code);
      rpgImpSelectedCommunes.set(c.code, { code: c.code, nom: c.nom, cp });
    });
    renderRpgImpSelectedCommunes();
  });

  document.getElementById('btn-rpg-imp-clear-communes')?.addEventListener('click', () => {
    rpgImpSelectedCommunes.clear();
    renderRpgImpSelectedCommunes();
  });

  document.querySelectorAll('[data-rpg-imp-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const preset = btn.getAttribute('data-rpg-imp-preset');
      document.querySelectorAll('.rpg-imp-group-chk').forEach((chk) => {
        if (preset === 'all') chk.checked = true;
        else if (preset === 'none') chk.checked = false;
        else if (preset === 'grandes_cultures') chk.checked = ['01', '02', '03', '04', '05', '06', '07', '08'].includes(chk.value);
        else if (preset === 'prairies') chk.checked = ['16', '17', '18', '19'].includes(chk.value);
      });
    });
  });

  document.getElementById('btn-rpg-imp-preview')?.addEventListener('click', previewRpgImportFromIgn);
  document.getElementById('btn-rpg-imp-commit')?.addEventListener('click', commitRpgImportToSupabase);
  document.getElementById('btn-rpg-undo-last')?.addEventListener('click', undoLastRpgImport);
  document.getElementById('btn-undo-last-import')?.addEventListener('click', undoLastRpgImport);
  document.getElementById('btn-rpg-normalize-db')?.addEventListener('click', normalizeExistingDatabaseCultures);

  document.getElementById('btn-open-fire-assistant')?.addEventListener('click', () => window.openFireAssistantModal());

  document.getElementById('btn-export-csv')?.addEventListener('click', exportActiveViewCsv);
  document.getElementById('btn-export-json')?.addEventListener('click', exportActiveViewGeojson);

  const btnImport = document.getElementById('btn-import-json');
  const fileInput = document.getElementById('input-import-json');
  btnImport?.addEventListener('click', () => {
    if (!isAdmin() || isNationalMasterView) return;
    if (fileInput) {
      fileInput.value = '';
      fileInput.click();
    }
  });
  fileInput?.addEventListener('change', () => {
    const f = fileInput.files?.[0];
    if (f) handleImportJsonFile(f);
  });
}

function bindMessagesRealtimeChannel() {
  if (!supabaseClient || messagesRealtimeChannel) return;
  messagesRealtimeChannel = supabaseClient
    .channel('casdar-messages-sync')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'messages' }, () => {
      loadAllMessages().then(() => {
        if (!document.getElementById('modal-messages')?.classList.contains('hidden')) {
          renderMessagesModalContent();
        }
      });
    })
    .subscribe();
}

// Séquence d'initialisation unique et déterministe des 6 modules
window.addEventListener('DOMContentLoaded', async () => {
  initModule01Bindings();
  initModule02MapAndLayers();
  initModule03AuthAndRoles();
  initModule04ToolsAndDeclarations();
  initModule05CloudAndSynthesis();
  if (typeof initModule06NotamDrone === 'function') {
    initModule06NotamDrone();
  }

  await bootCasdarSessionAndRouting();

  initRealtimeSubscription();
  bindMessagesRealtimeChannel();
  refreshLastRpgImportBanner();
});
