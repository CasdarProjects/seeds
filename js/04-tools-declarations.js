// =========================================================================
// CASDAR PROJECT — MODULE 04 (PARTIE 1 / 2) : SÉLECTION 1 CLIC (RPG / FORÊT /
// CADASTRE), DÉCOUPAGE TURF.JS ZONE BRÛLÉE & BOISÉE, BOÎTE FLOTTANTE 4 BOUTONS,
// « MES PARCELLES » & OUTILS ÉQUIPE (CADASTRE+, RPG+/FORÊT+, TRACÉ, FUSION)
// =========================================================================

let drawDraftLine = null;
let drawDraftPolygon = null;
let drawVertexMarkers = [];

let editGeomState = null;
let floatingEditBarEl = null;
let floatingCutoutBarEl = null;

let myParcelsHighlightGroup = null;
let myParcelsHighlightTimer = null;
let lastPopupClosedAt = 0;

// =========================================================================
// 1. UTILITAIRES GÉOMÉTRIQUES MÉTIER : ANTI-DOUBLON ADHÉSION & DÉCOUPE FORÊT
// =========================================================================
async function resolveCommuneGeoAtLatLng(lat, lng) {
  try {
    const url = `https://geo.api.gouv.fr/communes?lat=${encodeURIComponent(Number(lat).toFixed(6))}&lon=${encodeURIComponent(Number(lng).toFixed(6))}&fields=nom,code,codesPostaux,contour&format=json`;
    const resp = await fetch(url);
    if (!resp.ok) return null;
    const arr = await resp.json();
    const first = Array.isArray(arr) && arr.length > 0 ? arr[0] : null;
    if (first?.code) {
      rememberCommunePostalCode(first.code, first.codesPostaux);
    }
    return first;
  } catch (_) {
    return null;
  }
}

function isDeclarableProspectionParcel(p) {
  const activeSlug = getActiveProjectSlug();
  return Boolean(
    p &&
    !p.deleted &&
    (!activeSlug || p.projet_slug === activeSlug) &&
    p.family === 'prospection' &&
    (p.status === 'a_verifier' || p.status === 'valide') &&
    p.geometry
  );
}

// Déduit automatiquement les surfaces déjà engagées en Adhésion sur le projet actif
function clipOutExistingAdhesionsFromSelection(feature, excludeParcelId = '') {
  if (!feature || !feature.geometry || typeof turf === 'undefined') return feature;
  const activeSlug = getActiveProjectSlug();
  const activeAdhesions = (parcels || []).filter(
    (p) => p && !p.deleted && p.id !== excludeParcelId && (!activeSlug || p.projet_slug === activeSlug) && p.family === 'adhesion' && p.geometry
  );
  if (activeAdhesions.length === 0) return feature;

  let workGeom = extractPureGeometry(feature.geometry);
  const origAreaHa = computeGeojsonAreaHa(workGeom);
  if (!workGeom || origAreaHa <= 0) return feature;

  const fBbox = turf.bbox(turf.feature(workGeom));
  let clipped = false;

  for (const adh of activeAdhesions) {
    try {
      const aFeat = turf.feature(adh.geometry);
      const aBbox = turf.bbox(aFeat);
      if (fBbox[2] < aBbox[0] || fBbox[0] > aBbox[2] || fBbox[3] < aBbox[1] || fBbox[1] > aBbox[3]) continue;

      const wFeat = turf.feature(workGeom);
      if (!turf.booleanIntersects(wFeat, aFeat)) continue;
      const inter = turf.intersect(wFeat, aFeat);
      if (!inter || turf.area(inter) < 35) continue;

      const diff = turf.difference(wFeat, aFeat);
      const cleaned = safeCleanDiffGeom(diff, true);
      if (!cleaned || computeGeojsonAreaHa(cleaned) < 0.02) {
        showToast("Ce secteur fait déjà l'objet d'une demande ou d'une adhésion enregistrée.", 'warning', 4200);
        return null;
      }
      workGeom = simplifyParcelGeometry(cleaned);
      clipped = true;
    } catch (_) { /* ignore */ }
  }

  if (!clipped) return feature;
  const nextHa = computeGeojsonAreaHa(workGeom);
  showToast(`Partie déjà engagée déduite automatiquement : surface libre retenue ${formatHa(nextHa)}.`, 'info', 4200);

  return {
    ...feature,
    geometry: workGeom,
    properties: {
      ...(feature.properties || {}),
      surfaceHa: nextHa
    }
  };
}

// Découpage intelligent Forêt post-incendie (Zone brûlée × Partie boisée BD Forêt® v2)
async function prepareForestClippedFeature(rawGeometry, options = {}) {
  let workGeom = extractPureGeometry(rawGeometry);
  if (!workGeom) return null;

  const clipToCommuneContour = options.communeContour || null;
  const wantClipFire = options.clipFire !== false;
  const wantClipWood = Boolean(options.clipWood);
  let wasFireClipped = false;
  let wasWoodClipped = false;
  let detectedEssence = options.initialCulture || '';

  // 1. Découpe éventuelle sur la limite communale (Niveau Massif / Mairie)
  if (clipToCommuneContour) {
    try {
      const interCom = turf.intersect(turf.feature(workGeom), turf.feature(clipToCommuneContour));
      const cleanCom = safeCleanDiffGeom(interCom, false);
      if (cleanCom && computeGeojsonAreaHa(cleanCom) >= 0.01) {
        workGeom = simplifyParcelGeometry(cleanCom);
      }
    } catch (_) { /* conserve la géométrie */ }
  }

  // 2. Découpe sur le périmètre extérieur de la zone brûlée active
  if (wantClipFire && typeof clipGeometryToActiveFireZone === 'function') {
    const fireClip = clipGeometryToActiveFireZone(workGeom);
    if (fireClip.hasFireLayer) {
      if (!fireClip.geometry || computeGeojsonAreaHa(fireClip.geometry) < 0.01) {
        showToast(
          'Cette parcelle est située hors du périmètre brûlé actif (décochez l’option « périmètre brûlé » si vous souhaitez tout de même la retenir).',
          'warning',
          4800
        );
        return null;
      }
      workGeom = fireClip.geometry;
      wasFireClipped = fireClip.clipped;
    }
  }

  // 3. Analyse BD Forêt® v2 (et découpe de la partie boisée en mode Cadastre privé)
  if (wantClipWood || !detectedEssence) {
    const foretAnalysis = await fetchBdForetForGeometry(workGeom);
    if (foretAnalysis?.details?.formattedString && !detectedEssence) {
      detectedEssence = foretAnalysis.details.formattedString;
    }
    if (wantClipWood && foretAnalysis?.woodedGeometry) {
      try {
        const interWood = turf.intersect(turf.feature(workGeom), turf.feature(foretAnalysis.woodedGeometry));
        const cleanWood = safeCleanDiffGeom(interWood, false);
        if (cleanWood && computeGeojsonAreaHa(cleanWood) >= 0.01) {
          workGeom = simplifyParcelGeometry(cleanWood);
          wasWoodClipped = true;
        }
      } catch (_) { /* conserve workGeom */ }
    }
  }

  const finalGeom = simplifyParcelGeometry(workGeom);
  const surfaceHa = computeGeojsonAreaHa(finalGeom);
  if (!finalGeom || surfaceHa < 0.01) return null;

  return {
    geometry: finalGeom,
    surfaceHa,
    culture: detectedEssence,
    wasFireClipped,
    wasWoodClipped
  };
}

function summarizeSelectedCadastreList(featureList) {
  const communesSet = new Set();
  const refsList = [];
  const culturesSet = new Set();
  let totalAreaHa = 0;

  (featureList || []).forEach((feat) => {
    const props = feat?.properties || {};
    const cp = props.code_postal || getCachedPostalCode(props.code_insee);
    if (props.nom_com) communesSet.add(props.nom_com);
    else if (cp) communesSet.add(cp);
    else if (props.code_insee) communesSet.add(props.code_insee);

    const placeFallback = props.nom_com || cp || props.code_insee || '';
    const ref = props.refLabel || `${placeFallback} ${props.section || ''} ${props.numero || ''}`.trim();
    if (ref) refsList.push(ref);

    if (props.culture) {
      const normCult = normalizeCultureFormatB(props.culture);
      if (normCult) culturesSet.add(normCult);
    }

    const ha = Number(props.surfaceHa) || computeGeojsonAreaHa(feat);
    totalAreaHa += ha;
  });

  const unionGeom = safeTurfUnionFeatures(featureList);
  if (unionGeom) {
    const computedUnionHa = computeGeojsonAreaHa(unionGeom);
    if (computedUnionHa > 0) totalAreaHa = computedUnionHa;
  }

  return {
    count: (featureList || []).length,
    communes: Array.from(communesSet).join(', '),
    refs: Array.from(new Set(refsList)).join(' · '),
    cultures: Array.from(culturesSet).join(' / '),
    totalAreaHa: Math.round(totalAreaHa * 100) / 100,
    geometry: unionGeom ? simplifyParcelGeometry(unionGeom) : null
  };
}

// =========================================================================
// 2. INSPECTION 1 CLIC MULTI-THÈME (CADASTRE + RPG / BD FORÊT V2 + MAPS)
// =========================================================================
async function handleInspectRpgClick(latlng, preloadedCadastreFeature = null) {
  if (!map || !latlng) return;
  const lat = Number(latlng.lat);
  const lng = Number(latlng.lng);
  const foret = isForetTheme();

  setMapStatusPill(
    foret ? 'Inspection Cadastre, BD Forêt® v2 & zone brûlée…' : 'Inspection Cadastre & culture RPG IGN…',
    true
  );

  try {
    const cadFeature = preloadedCadastreFeature || await fetchCadastreParcelAtPoint(lat, lng).catch(() => null);
    const [rpgSettled, foretSettled, comSettled] = await Promise.allSettled([
      !foret ? fetchRpgAtPoint(lat, lng, cadFeature) : Promise.resolve(null),
      fetchBdForetAtPoint(lat, lng),
      !cadFeature ? resolveCommuneGeoAtLatLng(lat, lng) : Promise.resolve(null)
    ]);

    const cadProps = cadFeature?.properties || null;
    let cadPostalCode = '';
    if (cadProps) {
      cadPostalCode = cadProps.code_postal
        || getCachedPostalCode(cadProps.code_insee)
        || (cadProps.code_insee ? await resolvePostalCodeByInsee(cadProps.code_insee) : '');
    }

    setMapStatusPill('');
    searchHighlightLayerGroup?.clearLayers();

    const rpgResult = rpgSettled.status === 'fulfilled' ? rpgSettled.value : null;
    const foretResult = foretSettled.status === 'fulfilled' ? foretSettled.value : null;
    const fallbackCom = comSettled.status === 'fulfilled' ? comSettled.value : null;

    if (cadFeature) {
      L.geoJSON(cadFeature, {
        pane: 'selectionPane',
        interactive: false,
        style: { color: '#0284c7', weight: 3, fillColor: '#38bdf8', fillOpacity: 0.18 }
      }).addTo(searchHighlightLayerGroup);
    }

    if (foret && foretResult?.feature?.geometry) {
      L.geoJSON(foretResult.feature, {
        pane: 'selectionPane',
        interactive: false,
        style: {
          color: '#15803d',
          weight: 2.5,
          dashArray: '5, 5',
          fillColor: foretResult.details?.color || '#16a34a',
          fillOpacity: 0.22
        }
      }).addTo(searchHighlightLayerGroup);
    } else if (rpgResult?.feature?.geometry) {
      L.geoJSON(rpgResult.feature, {
        pane: 'selectionPane',
        interactive: false,
        style: {
          color: '#4d7c0f',
          weight: 2.5,
          dashArray: '5, 5',
          fillColor: rpgResult.details?.color || '#84cc16',
          fillOpacity: 0.24
        }
      }).addTo(searchHighlightLayerGroup);
    }

    const gmapsUrl = `https://www.google.com/maps/search/?api=1&query=${lat.toFixed(6)},${lng.toFixed(6)}`;
    const cadCommuneDisplay = cadProps
      ? formatCommuneWithCp(cadProps.nom_com || 'Commune', cadPostalCode, cadProps.code_insee)
      : '';
    const fallbackComDisplay = fallbackCom
      ? formatCommuneWithCp(fallbackCom.nom, extractPrimaryPostalCode(fallbackCom, fallbackCom.code), fallbackCom.code)
      : '';

    const cadHtml = cadProps
      ? `
        <div class="rounded-lg bg-slate-50 border border-slate-200 p-2.5 space-y-1">
          <div class="flex items-center justify-between gap-2">
            <span class="font-bold text-slate-900">${escapeHtml(cadCommuneDisplay)}</span>
            <span class="px-2 py-0.5 rounded-full bg-sky-100 text-sky-900 font-extrabold text-[11px]">${formatHa(cadProps.surfaceHa)}</span>
          </div>
          <p class="font-mono text-[11px] text-slate-600">
            Section <strong>${escapeHtml(cadProps.section)}</strong> · N° <strong>${escapeHtml(cadProps.numero)}</strong>
            ${cadProps.contenance ? ` (${Number(cadProps.contenance).toLocaleString('fr-FR')} m²)` : ''}
          </p>
        </div>
      `
      : `
        <div class="rounded-lg bg-slate-50 border border-slate-200 p-2 text-[11px] text-slate-600">
          ${fallbackComDisplay ? `<p class="font-bold text-slate-800 mb-0.5">${escapeHtml(fallbackComDisplay)}</p>` : ''}
          <p class="italic text-slate-500">Domaine non cadastré (forêt domaniale / piste / voirie).</p>
        </div>
      `;

    let thematicHtml = '';
    if (foret) {
      const fDet = foretResult?.details || null;
      const pubDet = foretResult?.publicForestDetails || null;
      let fireBadgeHtml = '';

      if (activeFireOuterGeojson) {
        let insideFire = false;
        try {
          insideFire = turf.booleanPointInPolygon(turf.point([lng, lat]), turf.feature(extractPureGeometry(activeFireOuterGeojson)));
        } catch (_) { insideFire = false; }
        fireBadgeHtml = insideFire
          ? '<span class="px-2 py-0.5 rounded bg-orange-600 text-white text-[10px] font-extrabold"><i class="fa-solid fa-fire mr-1"></i>Dans le périmètre brûlé</span>'
          : '<span class="px-2 py-0.5 rounded bg-slate-200 text-slate-700 text-[10px] font-bold">Hors périmètre brûlé</span>';
      }

      thematicHtml = fDet
        ? `
          <div class="rounded-lg bg-emerald-50/80 border border-emerald-300 p-2.5 space-y-1.5">
            <div class="flex items-center justify-between gap-2 flex-wrap">
              <span class="text-[10px] font-extrabold uppercase tracking-wider text-emerald-900">
                <i class="fa-solid fa-tree mr-1"></i>IGN BD Forêt® v2
              </span>
              ${fireBadgeHtml}
            </div>
            <div class="flex items-center gap-2">
              <span class="w-4 h-4 rounded border border-black/20 shrink-0" style="background:${escapeHtml(fDet.color)}"></span>
              <p class="font-extrabold text-slate-900 leading-tight">${escapeHtml(fDet.formattedString)}</p>
            </div>
            ${pubDet ? `<p class="text-[11px] font-semibold text-sky-800 pt-1 border-t border-emerald-200"><i class="fa-solid fa-landmark mr-1"></i>${escapeHtml(pubDet.label)}</p>` : ''}
          </div>
        `
        : `
          <div class="rounded-lg bg-slate-100 border border-slate-200 p-2.5 text-[11px] text-slate-600 space-y-1">
            ${fireBadgeHtml ? `<div>${fireBadgeHtml}</div>` : ''}
            <p><i class="fa-solid fa-circle-minus text-slate-400 mr-1"></i>Aucun peuplement BD Forêt® v2 répertorié sous ce clic.</p>
          </div>
        `;
    } else {
      const rpgDetails = rpgResult?.details || null;
      const rpgSurfHa = rpgDetails?.surfParcHa ?? (rpgResult?.feature ? computeGeojsonAreaHa(rpgResult.feature) : null);
      thematicHtml = rpgDetails
        ? `
          <div class="rounded-lg bg-lime-50/80 border border-lime-300 p-2.5 space-y-1.5">
            <div class="flex items-center justify-between gap-2">
              <span class="text-[10px] font-extrabold uppercase tracking-wider text-lime-800">
                <i class="fa-solid fa-wheat-awn mr-1"></i>${escapeHtml(rpgDetails.millesime)}
              </span>
              ${rpgSurfHa !== null ? `<span class="text-[10px] font-bold text-lime-900">Îlot PAC : ${formatHa(rpgSurfHa)}</span>` : ''}
            </div>
            <div class="flex items-center gap-2">
              <span class="w-4 h-4 rounded border border-black/20 shrink-0" style="background:${escapeHtml(rpgDetails.color)}"></span>
              <div class="min-w-0">
                <p class="font-extrabold text-slate-900 leading-tight">${escapeHtml(rpgDetails.formattedString)}</p>
                ${rpgDetails.codeGroup ? `<p class="text-[11px] text-slate-600 mt-0.5">Groupe ${escapeHtml(rpgDetails.codeGroup)} — ${escapeHtml(rpgDetails.groupLabel)}</p>` : ''}
              </div>
            </div>
            ${rpgDetails.derobees.length > 0 ? `<p class="text-[10px] text-teal-800 pt-1 border-t border-lime-200">Dérobée(s) : <strong>${escapeHtml(rpgDetails.derobees.join(', '))}</strong></p>` : ''}
          </div>
        `
        : `
          <div class="rounded-lg bg-slate-100 border border-slate-200 p-2.5 text-[11px] text-slate-600">
            <i class="fa-solid fa-circle-minus text-slate-400 mr-1"></i>
            Aucune culture RPG déclarée à cet emplacement.
          </div>
        `;
    }

    const popupTitle = foret
      ? '<i class="fa-solid fa-tree text-emerald-300"></i><span>Inspection Forêt &amp; Cadastre</span>'
      : '<i class="fa-solid fa-wheat-awn text-teal-300"></i><span>Inspection Cadastre &amp; RPG</span>';

    const popupHtml = buildDraggablePopupHtml(
      popupTitle,
      `
        <div class="p-3 space-y-2.5 text-xs text-slate-700">
          ${cadHtml}
          ${thematicHtml}
          <div class="flex items-center justify-between gap-2 pt-1">
            <a href="${escapeHtml(gmapsUrl)}" target="_blank" rel="noopener noreferrer"
              class="btn-gmaps-target px-2.5 py-1.5">
              <i class="fa-solid fa-location-crosshairs text-sky-600"></i>
              <span>Google Maps</span>
            </a>
            <span class="text-[10px] text-slate-400 italic">Consultation seule</span>
          </div>
        </div>
      `
    );

    L.popup({ autoPan: true })
      .setLatLng([lat, lng])
      .setContent(popupHtml)
      .openOn(map);
  } catch (err) {
    console.error('Erreur inspection IGN :', err);
    setMapStatusPill('');
    showToast("Erreur lors de l'interrogation des référentiels IGN.", 'error');
  }
}

window.handleInspectRpgClick = handleInspectRpgClick;

// =========================================================================
// 3. MODE DÉCLARATION ADHÉRENT, BOÎTE FLOTTANTE 4 BOUTONS & SÉLECTION 1 CLIC
// =========================================================================
function syncFloatingDeclareWidgetUI() {
  const box = document.getElementById('adh-floating-declare-box');
  const measureToolbar = document.getElementById('measure-toolbar');
  const measureReadout = document.getElementById('measure-readout');

  const active = Boolean(isAdherent() && canDeclareOnActiveProject() && adherentSelectionEnabled);

  if (active) {
    if (measureMode !== null && typeof setMeasureMode === 'function') {
      setMeasureMode(null);
    }
    measureToolbar?.classList.add('hidden');
    measureReadout?.classList.add('hidden');
    box?.classList.remove('hidden');
  } else {
    box?.classList.add('hidden');
    measureToolbar?.classList.remove('hidden');
  }

  const btnRpg = document.getElementById('btn-float-adh-rpg');
  const btnCad = document.getElementById('btn-float-adh-cadastre');
  const btnVal = document.getElementById('btn-float-adh-validate');
  const isPrimaryMode = adherentPickMode !== 'cadastre';

  if (btnRpg) {
    btnRpg.className = isPrimaryMode
      ? 'px-2.5 py-1.5 rounded-lg text-xs font-extrabold bg-sky-500 text-slate-950 shadow-2xs flex items-center justify-center gap-1.5 transition'
      : 'px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-800 text-slate-300 hover:bg-slate-700 hover:text-white flex items-center justify-center gap-1.5 transition';
  }
  if (btnCad) {
    btnCad.className = !isPrimaryMode
      ? 'px-2.5 py-1.5 rounded-lg text-xs font-extrabold bg-sky-500 text-slate-950 shadow-2xs flex items-center justify-center gap-1.5 transition'
      : 'px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-800 text-slate-300 hover:bg-slate-700 hover:text-white flex items-center justify-center gap-1.5 transition';
  }
  if (btnVal) {
    const count = Array.isArray(adherentSelectedCadastre) ? adherentSelectedCadastre.length : 0;
    btnVal.className = count > 0
      ? 'px-2.5 py-1.5 rounded-lg text-xs font-bold bg-emerald-600 hover:bg-emerald-500 text-white shadow-2xs flex items-center justify-center gap-1.5 transition'
      : 'px-2.5 py-1.5 rounded-lg text-xs font-bold bg-emerald-600/55 text-white/80 flex items-center justify-center gap-1.5 transition';
  }
}

function setAdherentPickMode(mode) {
  adherentPickMode = mode === 'cadastre' ? 'cadastre' : 'rpg';
  const foret = isForetTheme();

  const btnRpg = document.getElementById('btn-adh-mode-rpg');
  const btnCad = document.getElementById('btn-adh-mode-cadastre');
  const hintEl = document.getElementById('adh-selection-hint');

  if (btnRpg) {
    btnRpg.className = adherentPickMode === 'rpg'
      ? 'py-1.5 px-2 rounded-lg bg-emerald-600 text-white shadow-2xs flex items-center justify-center gap-1.5 transition'
      : 'py-1.5 px-2 rounded-lg text-slate-600 hover:bg-slate-100 flex items-center justify-center gap-1.5 transition';
  }
  if (btnCad) {
    btnCad.className = adherentPickMode === 'cadastre'
      ? 'py-1.5 px-2 rounded-lg bg-emerald-600 text-white shadow-2xs flex items-center justify-center gap-1.5 transition'
      : 'py-1.5 px-2 rounded-lg text-slate-600 hover:bg-slate-100 flex items-center justify-center gap-1.5 transition';
  }

  if (hintEl) {
    if (foret) {
      hintEl.textContent = adherentPickMode === 'rpg'
        ? 'Mode Massif / Mairie : cliquez en 1 clic sur un peuplement BD Forêt® v2 ou une forêt publique dans la zone brûlée.'
        : 'Mode Cadastre (privé) : cliquez sur vos parcelles cadastrales (zoom ≥ 14). Seule la partie boisée sinistrée est retenue si les cases ci-dessus sont cochées.';
    } else {
      hintEl.textContent = adherentPickMode === 'rpg'
        ? 'Mode Îlot PAC / RPG : cliquez en 1 clic sur votre champ déclaré à la PAC (sélection multiple possible).'
        : 'Mode Cadastre (hors PAC) : cliquez sur une ou plusieurs parcelles cadastrales (zoom ≥ 14) pour les terrains non déclarés à la PAC.';
    }
  }

  syncFloatingDeclareWidgetUI();
}

window.setAdherentDeclarationMode = function setAdherentDeclarationMode(enabled) {
  if (enabled && !canDeclareOnActiveProject()) {
    showToast('Ce projet est clôturé : les nouvelles déclarations sont fermées.', 'warning');
    return;
  }

  adherentSelectionEnabled = Boolean(enabled);
  const chk = document.getElementById('adh-select-toggle');
  if (chk) chk.checked = adherentSelectionEnabled;

  if (adherentSelectionEnabled) {
    clearMyParcelsHighlight();
    setAdherentPickMode(adherentPickMode || 'rpg');
  }

  const bigBtn = document.getElementById('btn-adh-big-declare');
  const infoBanner = document.getElementById('adh-info-mode-banner');
  const panel = document.getElementById('adh-declaration-panel');

  if (bigBtn) {
    if (adherentSelectionEnabled) {
      bigBtn.className = 'w-full py-2.5 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 text-amber-300 text-xs font-extrabold shadow flex items-center justify-center gap-2 transition';
      bigBtn.innerHTML = '<i class="fa-solid fa-eye"></i><span>Quitter la déclaration (revenir au mode Infos)</span>';
    } else {
      bigBtn.className = 'w-full py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-extrabold shadow-md flex items-center justify-center gap-2.5 transition';
      bigBtn.innerHTML = '<i class="fa-solid fa-plus-circle text-base"></i><span>Déclaration Parcelles</span>';
    }
  }

  infoBanner?.classList.toggle('hidden', adherentSelectionEnabled);
  panel?.classList.toggle('hidden', !adherentSelectionEnabled);

  if (map) {
    map.getContainer().style.cursor = (isAdherent() && adherentSelectionEnabled) ? 'crosshair' : '';
  }

  syncInteractivePanesPointerEvents();
  syncFloatingDeclareWidgetUI();
};

function cancelAdherentDeclarationAndReturnToInfo() {
  adherentSelectedCadastre = [];
  selectionLayerGroup?.clearLayers();
  searchHighlightLayerGroup?.clearLayers();
  updateAdherentToolbarUI();
  window.setAdherentDeclarationMode(false);
  map?.closePopup();
}

function renderCadastreSelectionLayers() {
  if (!selectionLayerGroup) return;
  if (['draw', 'edit_geom', 'cutout_split', 'couloir_edit', 'rpg_plus'].includes(currentTool)) return;

  selectionLayerGroup.clearLayers();

  const selPane = map ? map.getPane('selectionPane') : null;
  if (selPane) selPane.style.pointerEvents = 'auto';

  const activeList = isAdmin() && currentTool === 'cadastre'
    ? adminSelectedCadastre
    : (isAdherent() ? adherentSelectedCadastre : []);

  const strokeColor = isAdmin() ? '#0284c7' : '#059669';
  const fillColor = isAdmin() ? '#38bdf8' : '#10b981';

  activeList.forEach((feat) => {
    const layer = L.geoJSON(feat, {
      pane: 'selectionPane',
      interactive: true,
      style: {
        color: strokeColor,
        weight: 3,
        dashArray: '6, 4',
        fillColor,
        fillOpacity: 0.36
      }
    });

    layer.on('click', (ev) => {
      L.DomEvent.stopPropagation(ev);
      if (isAdmin() && currentTool === 'cadastre') {
        toggleAdminCadastreFeature(feat, false);
      } else if (isAdherent() && adherentSelectionEnabled) {
        toggleAdherentCadastreFeature(feat, false);
      }
    });

    const props = feat.properties || {};
    const kindLabel = props.sourceType === 'foret' ? 'Peuplement' : (props.sourceType === 'rpg' ? 'Îlot PAC' : 'Cadastre');
    const displayRef = props.refLabel || `${props.nom_com || ''} ${props.section || ''} ${props.numero || ''}`.trim() || 'Parcelle';
    const surfStr = formatHa(props.surfaceHa || computeGeojsonAreaHa(feat));
    const cultPart = props.culture ? ` · ${escapeHtml(props.culture)}` : '';

    layer.bindTooltip(
      `${escapeHtml(kindLabel)} : ${escapeHtml(displayRef)} (${escapeHtml(surfStr)})${cultPart} — cliquer pour retirer`,
      { sticky: true, className: 'ilot-map-tooltip' }
    );

    selectionLayerGroup.addLayer(layer);
  });
}

// Correctif A1 : zéro onclick inline sur les pastilles #adh-selected-chips
function updateAdherentToolbarUI() {
  const countEl = document.getElementById('adh-selected-count');
  const areaEl = document.getElementById('adh-selected-area');
  const chipsEl = document.getElementById('adh-selected-chips');
  const btnClear = document.getElementById('btn-adh-clear-selection');
  const btnValidate = document.getElementById('btn-adh-open-form');

  const summary = summarizeSelectedCadastreList(adherentSelectedCadastre);

  if (countEl) countEl.textContent = String(summary.count);
  if (areaEl) areaEl.textContent = formatHa(summary.totalAreaHa);
  if (btnClear) btnClear.disabled = summary.count === 0;
  if (btnValidate) btnValidate.disabled = summary.count === 0;

  if (chipsEl) {
    if (!chipsEl._casdarChipsDelegated) {
      chipsEl._casdarChipsDelegated = true;
      chipsEl.addEventListener('click', (ev) => {
        const rmBtn = ev.target?.closest?.('[data-remove-adh-cad]');
        if (!rmBtn) return;
        ev.preventDefault();
        ev.stopPropagation();
        const cadKey = rmBtn.getAttribute('data-remove-adh-cad') || '';
        if (cadKey) window.removeAdherentSelectedCadastre(cadKey);
      });
    }

    if (summary.count === 0) {
      chipsEl.innerHTML = '';
      chipsEl.classList.add('hidden');
    } else {
      chipsEl.innerHTML = adherentSelectedCadastre.map((feat) => {
        const p = feat.properties || {};
        const prefix = p.sourceType === 'foret' ? 'Forêt ' : (p.sourceType === 'rpg' ? 'PAC ' : '');
        const cpFallback = p.code_postal || getCachedPostalCode(p.code_insee) || p.code_insee || '';
        const shortLabel = p.shortChip || `${prefix}${p.nom_com ? p.nom_com.slice(0, 12) : cpFallback} ${p.section || ''} ${p.numero || ''}`.trim();
        return `
          <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-950 border border-emerald-300 text-[10px] font-semibold">
            <span>${escapeHtml(shortLabel)} (${escapeHtml(formatHa(p.surfaceHa || 0))})</span>
            <button type="button" data-remove-adh-cad="${escapeHtml(p.cadKey || '')}"
              class="text-emerald-700 hover:text-red-600 ml-0.5" title="Retirer cet élément">
              <i class="fa-solid fa-xmark"></i>
            </button>
          </span>
        `;
      }).join('');
      chipsEl.classList.remove('hidden');
    }
  }

  syncFloatingDeclareWidgetUI();
}

window.removeAdherentSelectedCadastre = function removeAdherentSelectedCadastre(cadKey) {
  adherentSelectedCadastre = adherentSelectedCadastre.filter((f) => f?.properties?.cadKey !== cadKey);
  updateAdherentToolbarUI();
  renderCadastreSelectionLayers();
};

function toggleAdherentCadastreFeature(feature, forceAdd = false) {
  if (!feature?.properties) return;
  const key = feature.properties.cadKey;
  const idx = adherentSelectedCadastre.findIndex((f) => f?.properties?.cadKey === key);
  const cleanLabel = feature.properties.refLabel || 'Parcelle';
  const cleanSurf = formatHa(feature.properties.surfaceHa || computeGeojsonAreaHa(feature));

  if (idx >= 0 && !forceAdd) {
    adherentSelectedCadastre.splice(idx, 1);
    showToast(`${cleanLabel} retirée de votre sélection.`, 'info', 2200);
  } else if (idx < 0) {
    adherentSelectedCadastre.push(feature);
    showToast(`${cleanLabel} (${cleanSurf}) ajoutée à votre sélection.`, 'success', 2600);
  }

  updateAdherentToolbarUI();
  renderCadastreSelectionLayers();
}

async function handleAdherentSearchedCadastrePick(rawFeature) {
  if (!rawFeature?.geometry) return;
  let candidate = JSON.parse(JSON.stringify(rawFeature));

  if (isForetTheme()) {
    const clipFire = Boolean(document.getElementById('adh-foret-clip-fire')?.checked);
    const clipWood = Boolean(document.getElementById('adh-foret-clip-wood')?.checked);
    setMapStatusPill('Calcul de la surface boisée sinistrée…', true);
    const clippedRes = await prepareForestClippedFeature(candidate.geometry, { clipFire, clipWood });
    setMapStatusPill('');
    if (!clippedRes) return;
    candidate.geometry = clippedRes.geometry;
    candidate.properties = {
      ...(candidate.properties || {}),
      surfaceHa: clippedRes.surfaceHa,
      culture: clippedRes.culture || candidate.properties?.culture || ''
    };
  }

  const freeFeat = clipOutExistingAdhesionsFromSelection(candidate);
  if (freeFeat) toggleAdherentCadastreFeature(freeFeat, true);
}

// Sélection 1 clic sur Cadastre (Adhérent & Admin Cadastre+)
async function handleCadastrePickAtLatLng(latlng, targetRole) {
  if (!map || !latlng) return;
  if (map.getZoom() < 14) {
    showToast('Zoomez davantage sur la carte (niveau 14+) pour toucher précisément une parcelle cadastrale.', 'warning', 3400);
    return;
  }

  setMapStatusPill('Lecture de la parcelle cadastrale IGN…', true);
  try {
    const feat = await fetchCadastreParcelAtPoint(latlng.lat, latlng.lng);
    if (!feat) {
      setMapStatusPill('');
      showToast('Aucune parcelle cadastrale numérotée à cet endroit (domaine public ou piste).', 'warning', 2800);
      return;
    }

    if (targetRole === 'admin') {
      setMapStatusPill('');
      toggleAdminCadastreFeature(feat, false);
      return;
    }

    let targetFeat = feat;
    if (isForetTheme()) {
      const clipFire = Boolean(document.getElementById('adh-foret-clip-fire')?.checked);
      const clipWood = Boolean(document.getElementById('adh-foret-clip-wood')?.checked);
      setMapStatusPill('Découpage zone brûlée & partie boisée (BD Forêt® v2)…', true);
      const forestClip = await prepareForestClippedFeature(feat.geometry, { clipFire, clipWood });
      if (!forestClip) {
        setMapStatusPill('');
        return;
      }
      const suffix = (forestClip.wasFireClipped || forestClip.wasWoodClipped) ? ' (boisé brûlé)' : '';
      targetFeat = {
        type: 'Feature',
        geometry: forestClip.geometry,
        properties: {
          ...feat.properties,
          refLabel: `${feat.properties.refLabel}${suffix}`,
          surfaceHa: forestClip.surfaceHa,
          culture: forestClip.culture || ''
        }
      };
    }

    setMapStatusPill('');
    const clippedFree = clipOutExistingAdhesionsFromSelection(targetFeat);
    if (clippedFree) toggleAdherentCadastreFeature(clippedFree, false);
  } catch (err) {
    console.error('Erreur sélection cadastre :', err);
    setMapStatusPill('');
    showToast('Impossible de récupérer la parcelle cadastrale IGN.', 'error');
  }
}

// Sélection 1 clic Adhérent en mode primaire : Îlot PAC / RPG (Agri) OU Massif / Peuplement BD Forêt (Forêt)
async function handleAdherentRpgPickAtLatLng(latlng) {
  if (!map || !latlng) return;
  const pt = turf.point([Number(latlng.lng), Number(latlng.lat)]);
  const foret = isForetTheme();

  // 1. Priorité aux îlots de Prospection déjà recensés sur le projet (y compris à zoom < 13)
  const matchedProsp = (parcels || []).find((p) => {
    if (!isDeclarableProspectionParcel(p)) return false;
    try { return turf.booleanPointInPolygon(pt, turf.feature(p.geometry)); } catch (_) { return false; }
  });

  if (matchedProsp) {
    let nomCom = matchedProsp.commune || '';
    const cadRef = matchedProsp.cadastreRef || '';
    if (!nomCom) {
      const comGeo = await resolveCommuneGeoAtLatLng(latlng.lat, latlng.lng);
      if (comGeo) nomCom = comGeo.nom || '';
    }
    const surfHa = Number(matchedProsp.surfaceHa) || computeGeojsonAreaHa(matchedProsp.geometry);
    const normCulture = normalizeCultureFormatB(matchedProsp.culture || '');
    const prefix = foret ? 'Forêt' : 'PAC';

    const rawFeat = {
      type: 'Feature',
      geometry: JSON.parse(JSON.stringify(matchedProsp.geometry)),
      properties: {
        sourceType: foret ? 'foret' : 'rpg',
        cadKey: sanitizeSafeParcelId(`prosp_${matchedProsp.id}`, 'prosp'),
        nom_com: nomCom,
        refLabel: cadRef ? `${nomCom ? `${nomCom} · ` : ''}${cadRef}` : `${prefix} ${nomCom}`.trim(),
        shortChip: `${prefix} ${nomCom}`.trim(),
        surfaceHa: surfHa,
        culture: normCulture
      }
    };
    const clippedProsp = clipOutExistingAdhesionsFromSelection(rawFeat);
    if (clippedProsp) toggleAdherentCadastreFeature(clippedProsp, false);
    return;
  }

  if (map.getZoom() < 13) {
    showToast(
      foret
        ? 'Zoomez au niveau 13+ pour sélectionner un peuplement forestier IGN en 1 clic.'
        : 'Zoomez au niveau 13+ pour sélectionner un îlot PAC (RPG) en 1 clic.',
      'warning',
      3400
    );
    return;
  }

  // 2A. Thème Forêt : Niveau Massif / Mairie (Commune × Zone brûlée × BD Forêt® v2 / Forêt publique)
  if (foret) {
    setMapStatusPill('Lecture du peuplement IGN BD Forêt® v2 & découpe zone brûlée…', true);
    try {
      const [foretSettled, comSettled, cadSettled] = await Promise.allSettled([
        fetchBdForetAtPoint(latlng.lat, latlng.lng),
        resolveCommuneGeoAtLatLng(latlng.lat, latlng.lng),
        fetchCadastreParcelAtPoint(latlng.lat, latlng.lng)
      ]);

      const foretRes = foretSettled.status === 'fulfilled' ? foretSettled.value : null;
      const comGeo = comSettled.status === 'fulfilled' ? comSettled.value : null;
      const cadFeat = cadSettled.status === 'fulfilled' ? cadSettled.value : null;

      if (!foretRes?.feature?.geometry) {
        setMapStatusPill('');
        showToast(
          'Aucun peuplement BD Forêt® v2 détecté sous ce clic. Basculez sur « Cadastre (privé) » pour sélectionner une parcelle cadastrale.',
          'warning',
          4600
        );
        return;
      }

      const clipFire = Boolean(document.getElementById('adh-foret-clip-fire')?.checked);
      const clipped = await prepareForestClippedFeature(foretRes.feature.geometry, {
        communeContour: comGeo?.contour || null,
        clipFire,
        clipWood: false,
        initialCulture: foretRes.details?.formattedString || ''
      });
      setMapStatusPill('');
      if (!clipped) return;

      const nomCom = cadFeat?.properties?.nom_com || comGeo?.nom || '';
      const codeInsee = cadFeat?.properties?.code_insee || comGeo?.code || '';
      const codePostal = cadFeat?.properties?.code_postal || extractPrimaryPostalCode(comGeo, codeInsee);
      const placeLabel = nomCom || codePostal || codeInsee;
      const pubName = foretRes.publicForestDetails?.label || '';
      const rawId = String(
        foretRes.feature.id || `${codeInsee}_${latlng.lat.toFixed(4)}_${latlng.lng.toFixed(4)}`
      ).replace(/[^a-zA-Z0-9_-]/g, '_');

      const refLabel = pubName
        ? `${nomCom ? `${nomCom} · ` : ''}${pubName}`
        : `Massif ${placeLabel} (${foretRes.details?.code || 'BDF2'})`.trim();

      const feat = {
        type: 'Feature',
        geometry: clipped.geometry,
        properties: {
          sourceType: 'foret',
          cadKey: sanitizeSafeParcelId(`foret_ign_${codeInsee}_${rawId}`, 'foret'),
          nom_com: nomCom,
          code_insee: codeInsee,
          code_postal: codePostal,
          refLabel,
          shortChip: `Forêt ${placeLabel}`.trim(),
          surfaceHa: clipped.surfaceHa,
          culture: clipped.culture
        }
      };

      const freeFeat = clipOutExistingAdhesionsFromSelection(feat);
      if (freeFeat) toggleAdherentCadastreFeature(freeFeat, false);
    } catch (err) {
      console.error('Erreur sélection Forêt Adhérent :', err);
      setMapStatusPill('');
      showToast('Impossible de consulter la BD Forêt® v2 IGN.', 'error');
    }
    return;
  }

  // 2B. Thème Agriculture : Sélection 1 clic Îlot PAC (WFS RPG.LATEST)
  setMapStatusPill('Lecture de la parcelle agricole PAC (RPG IGN)…', true);
  try {
    const [rpgSettled, cadSettled] = await Promise.allSettled([
      fetchRpgAtPoint(latlng.lat, latlng.lng, null, true),
      fetchCadastreParcelAtPoint(latlng.lat, latlng.lng)
    ]);
    setMapStatusPill('');

    const rpgRes = rpgSettled.status === 'fulfilled' ? rpgSettled.value : null;
    const cadFeat = cadSettled.status === 'fulfilled' ? cadSettled.value : null;

    if (!rpgRes?.feature?.geometry) {
      showToast(
        'Aucune parcelle déclarée à la PAC (RPG) à cet endroit. Pour un terrain hors PAC, cliquez sur « Cadastre ».',
        'warning',
        4600
      );
      return;
    }

    const simpGeom = simplifyParcelGeometry(rpgRes.feature.geometry);
    const surfHa = computeGeojsonAreaHa(simpGeom);
    const nomCom = cadFeat?.properties?.nom_com || '';
    const codeInsee = cadFeat?.properties?.code_insee || '';
    const codePostal = cadFeat?.properties?.code_postal || getCachedPostalCode(codeInsee);
    const placeLabel = nomCom || codePostal || codeInsee;
    const rawId = String(
      rpgRes.feature.id || rpgRes.details?.idParcel || `${latlng.lat.toFixed(5)}_${latlng.lng.toFixed(5)}`
    ).replace(/[^a-zA-Z0-9_-]/g, '_');

    const cadSubRef = cadFeat?.properties?.section
      ? ` (${cadFeat.properties.section} ${cadFeat.properties.numero})`
      : '';
    const refLabel = `PAC ${placeLabel}${cadSubRef}`.trim();

    const feat = {
      type: 'Feature',
      geometry: simpGeom,
      properties: {
        sourceType: 'rpg',
        cadKey: sanitizeSafeParcelId(`rpg_ign_${rawId}`, 'rpg'),
        nom_com: nomCom,
        code_insee: codeInsee,
        code_postal: codePostal,
        refLabel,
        shortChip: `PAC ${placeLabel}`.trim(),
        surfaceHa: surfHa,
        culture: rpgRes.details?.formattedString || ''
      }
    };

    const clippedIgnFeat = clipOutExistingAdhesionsFromSelection(feat);
    if (clippedIgnFeat) toggleAdherentCadastreFeature(clippedIgnFeat, false);
  } catch (err) {
    console.error('Erreur sélection RPG Adhérent :', err);
    setMapStatusPill('');
    showToast('Impossible de consulter le RPG IGN. Basculez si besoin sur « Cadastre ».', 'error');
  }
}

// Déclaration 1 clic depuis l'info-bulle d'une parcelle en Prospection (PC & Mobile)
window.declareProspectionParcelById = async function declareProspectionParcelById(parcelId) {
  if (!isAdherent() || !canDeclareOnActiveProject()) return;
  const p = parcelsById.get(parcelId);
  if (!isDeclarableProspectionParcel(p)) return;

  let nomCom = p.commune || '';
  const cadRef = p.cadastreRef || '';
  if (!nomCom) {
    const center = getGeometryCenterLatLng(p.geometry);
    if (center) {
      const comGeo = await resolveCommuneGeoAtLatLng(center.lat, center.lng);
      if (comGeo) nomCom = comGeo.nom || '';
    }
  }

  const foret = isForetTheme();
  const prefix = foret ? 'Forêt' : 'PAC';
  const surfHa = Number(p.surfaceHa) || computeGeojsonAreaHa(p.geometry);
  const normCulture = normalizeCultureFormatB(p.culture || '');

  const rawFeature = {
    type: 'Feature',
    geometry: JSON.parse(JSON.stringify(p.geometry)),
    properties: {
      sourceType: foret ? 'foret' : 'rpg',
      cadKey: sanitizeSafeParcelId(`prosp_${p.id}`, 'prosp'),
      nom_com: nomCom,
      refLabel: cadRef ? `${nomCom ? `${nomCom} · ` : ''}${cadRef}` : `${prefix} ${nomCom}`.trim(),
      shortChip: `${prefix} ${nomCom}`.trim(),
      surfaceHa: surfHa,
      culture: normCulture
    }
  };

  const clipped = clipOutExistingAdhesionsFromSelection(rawFeature);
  if (!clipped) return;

  searchHighlightLayerGroup?.clearLayers();
  map?.closePopup();
  closeMobileSidebar();
  setAdherentPickMode('rpg');
  window.setAdherentDeclarationMode(true);
  toggleAdherentCadastreFeature(clipped, true);
};

// Consultation directe d'une parcelle RPG ou BD Forêt hors prospection en mode Infos Adhérent
async function inspectAndOfferDeclareIgnLayerAtLatLng(latlng) {
  if (!map || !latlng || map.getZoom() < 13 || !canDeclareOnActiveProject()) return;
  const foretLayerOn = Boolean(mapLayers?.bdforet && map.hasLayer(mapLayers.bdforet));
  const rpgLayerOn = Boolean(mapLayers?.rpg && map.hasLayer(mapLayers.rpg));
  if (!foretLayerOn && !rpgLayerOn) return;

  const useForet = isForetTheme() ? foretLayerOn : (!rpgLayerOn && foretLayerOn);
  const gmapsUrl = `https://www.google.com/maps/search/?api=1&query=${latlng.lat.toFixed(6)},${latlng.lng.toFixed(6)}`;

  if (useForet) {
    setMapStatusPill('Lecture du peuplement BD Forêt® v2…', true);
    try {
      const [foretRes, comGeo] = await Promise.all([
        fetchBdForetAtPoint(latlng.lat, latlng.lng),
        resolveCommuneGeoAtLatLng(latlng.lat, latlng.lng)
      ]);
      if (!foretRes?.feature?.geometry) {
        setMapStatusPill('');
        return;
      }
      const clipFire = Boolean(document.getElementById('adh-foret-clip-fire')?.checked);
      const clipped = await prepareForestClippedFeature(foretRes.feature.geometry, {
        communeContour: comGeo?.contour || null,
        clipFire,
        clipWood: false,
        initialCulture: foretRes.details?.formattedString || ''
      });
      setMapStatusPill('');
      if (!clipped) return;

      const nomCom = comGeo?.nom || '';
      const codeInsee = comGeo?.code || '';
      const codePostal = extractPrimaryPostalCode(comGeo, codeInsee);
      const placeLabel = nomCom ? formatCommuneWithCp(nomCom, codePostal, codeInsee) : (codePostal || 'Secteur forestier');

      const feat = {
        type: 'Feature',
        geometry: clipped.geometry,
        properties: {
          sourceType: 'foret',
          cadKey: sanitizeSafeParcelId(`foret_ign_${codeInsee}_${latlng.lat.toFixed(4)}_${latlng.lng.toFixed(4)}`, 'foret'),
          nom_com: nomCom,
          code_insee: codeInsee,
          code_postal: codePostal,
          refLabel: `Massif ${nomCom || codePostal || codeInsee}`.trim(),
          shortChip: `Forêt ${nomCom || codePostal || codeInsee}`.trim(),
          surfaceHa: clipped.surfaceHa,
          culture: clipped.culture
        }
      };

      openTempDeclarablePopupOnMap(latlng, feat, {
        titleHtml: '<i class="fa-solid fa-tree text-emerald-400"></i><span>Peuplement BD Forêt® v2</span>',
        placeLabel,
        themeLabel: 'Peuplement',
        themeValue: clipped.culture || 'Forêt',
        gmapsUrl
      });
    } catch (_) {
      setMapStatusPill('');
    }
    return;
  }

  setMapStatusPill('Lecture de la parcelle RPG IGN…', true);
  try {
    const [rpgRes, cadFeat] = await Promise.all([
      fetchRpgAtPoint(latlng.lat, latlng.lng, null, true),
      fetchCadastreParcelAtPoint(latlng.lat, latlng.lng).catch(() => null)
    ]);
    setMapStatusPill('');
    if (!rpgRes?.feature?.geometry) return;

    const simpGeom = simplifyParcelGeometry(rpgRes.feature.geometry);
    const surfHa = computeGeojsonAreaHa(simpGeom);
    const nomCom = cadFeat?.properties?.nom_com || '';
    const codeInsee = cadFeat?.properties?.code_insee || '';
    const codePostal = cadFeat?.properties?.code_postal || getCachedPostalCode(codeInsee);
    const rawId = String(rpgRes.feature.id || rpgRes.details?.idParcel || `${latlng.lat.toFixed(5)}_${latlng.lng.toFixed(5)}`).replace(/[^a-zA-Z0-9_-]/g, '_');

    const feat = {
      type: 'Feature',
      geometry: simpGeom,
      properties: {
        sourceType: 'rpg',
        cadKey: sanitizeSafeParcelId(`rpg_ign_${rawId}`, 'rpg'),
        nom_com: nomCom,
        code_insee: codeInsee,
        code_postal: codePostal,
        refLabel: `PAC ${nomCom || codePostal || codeInsee}`.trim(),
        shortChip: `PAC ${nomCom || codePostal || codeInsee}`.trim(),
        surfaceHa: surfHa,
        culture: rpgRes.details?.formattedString || ''
      }
    };

    const placeLabel = nomCom
      ? formatCommuneWithCp(nomCom, codePostal, codeInsee)
      : (codePostal || 'Parcelle agricole');

    openTempDeclarablePopupOnMap(latlng, feat, {
      titleHtml: '<i class="fa-solid fa-wheat-awn text-emerald-400"></i><span>Parcelle PAC / RPG</span>',
      placeLabel,
      themeLabel: 'Culture RPG',
      themeValue: rpgRes.details?.formattedString || 'Non renseignée',
      gmapsUrl
    });
  } catch (_) {
    setMapStatusPill('');
  }
}

function openTempDeclarablePopupOnMap(latlng, feature, meta) {
  searchHighlightLayerGroup?.clearLayers();
  const tempLayer = L.geoJSON(feature, {
    pane: 'selectionPane',
    interactive: false,
    style: { color: '#10b981', weight: 3, dashArray: '5, 5', fillColor: '#34d399', fillOpacity: 0.22 }
  }).addTo(searchHighlightLayerGroup);

  const popupHtml = buildDraggablePopupHtml(
    meta.titleHtml,
    `
      <div class="p-3 space-y-2 text-xs text-slate-700">
        <div class="flex items-center justify-between gap-2">
          <span class="font-bold text-slate-900">${escapeHtml(meta.placeLabel)}</span>
          <span class="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-900 font-extrabold">${escapeHtml(formatHa(feature.properties.surfaceHa))}</span>
        </div>
        <p class="text-[11px] text-slate-600"><strong>${escapeHtml(meta.themeLabel)} :</strong> ${escapeHtml(meta.themeValue)}</p>
        <div class="flex items-center gap-1.5 pt-1">
          <button type="button" class="btn-popup-adh-declare flex-1 py-2 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold shadow-sm flex items-center justify-center gap-1.5 transition">
            <i class="fa-solid fa-file-signature"></i>
            <span>Déclarer</span>
          </button>
          <a href="${escapeHtml(meta.gmapsUrl)}" target="_blank" rel="noopener noreferrer"
            title="Ouvrir dans Google Maps" class="btn-gmaps-target py-2 px-2.5 shrink-0">
            <i class="fa-solid fa-location-crosshairs text-sky-600"></i>
          </a>
        </div>
      </div>
    `
  );

  const popup = L.popup({ autoPan: true }).setLatLng(latlng).setContent(popupHtml);
  popup.on('add', () => {
    const btn = popup.getElement()?.querySelector('.btn-popup-adh-declare');
    btn?.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const clipped = clipOutExistingAdhesionsFromSelection(feature);
      if (!clipped) return;
      searchHighlightLayerGroup?.clearLayers();
      map?.closePopup();
      closeMobileSidebar();
      setAdherentPickMode('rpg');
      window.setAdherentDeclarationMode(true);
      toggleAdherentCadastreFeature(clipped, true);
    });
  });
  popup.on('remove', () => {
    try { searchHighlightLayerGroup?.removeLayer(tempLayer); } catch (_) { /* ignore */ }
  });
  popup.openOn(map);
}

// =========================================================================
// 4. VUE 1 CLIC « MES PARCELLES » CÔTÉ ADHÉRENT (CADRAGE + HALO)
// =========================================================================
function getMyActiveAdherentParcelsOnCurrentProject() {
  if (!currentUser) return [];
  const activeSlug = getActiveProjectSlug();
  const byId = new Map();

  [...(adherentOwnParcels || []), ...(parcels || [])].forEach((p) => {
    if (
      p &&
      !p.deleted &&
      p.status !== 'interdiction' &&
      p.geometry &&
      (!activeSlug || p.projet_slug === activeSlug) &&
      (p.isOwner || p.user_id === currentUser.id)
    ) {
      byId.set(p.id, p);
    }
  });
  return Array.from(byId.values());
}

function clearMyParcelsHighlight() {
  if (myParcelsHighlightTimer) {
    clearTimeout(myParcelsHighlightTimer);
    myParcelsHighlightTimer = null;
  }
  myParcelsHighlightGroup?.clearLayers();
}

window.focusAllMyAdherentParcels = async function focusAllMyAdherentParcels() {
  if (!map || !isAdherent() || !currentUser) return;
  closeMobileSidebar();
  map.closePopup();

  let myList = getMyActiveAdherentParcelsOnCurrentProject();
  if (myList.length === 0 && typeof loadAdherentOwnParcels === 'function') {
    setMapStatusPill('Recherche de vos parcelles sur ce projet…', true);
    await loadAdherentOwnParcels();
    setMapStatusPill('');
    myList = getMyActiveAdherentParcelsOnCurrentProject();
  }

  if (myList.length === 0) {
    showToast("Vous n'avez pas encore de parcelle active déclarée sur ce projet.", 'info', 3400);
    return;
  }

  if (!myParcelsHighlightGroup) {
    myParcelsHighlightGroup = L.featureGroup([], { pane: 'selectionPane' }).addTo(map);
  }
  clearMyParcelsHighlight();

  let combinedBounds = null;
  let totalHa = 0;

  myList.forEach((p) => {
    if (!p.geometry) return;
    totalHa += Number(p.surfaceHa) || computeGeojsonAreaHa(p.geometry);
    const feat = turf.feature(p.geometry);

    const outerHalo = L.geoJSON(feat, {
      pane: 'selectionPane',
      interactive: false,
      style: { color: '#ffffff', weight: 6, opacity: 0.95, fillOpacity: 0 }
    }).addTo(myParcelsHighlightGroup);

    L.geoJSON(feat, {
      pane: 'selectionPane',
      interactive: false,
      style: { color: '#10b981', weight: 3, dashArray: '6, 4', opacity: 1, fillColor: '#34d399', fillOpacity: 0.16 }
    }).addTo(myParcelsHighlightGroup);

    const c = getGeometryCenterLatLng(p.geometry);
    if (c) {
      L.circleMarker([c.lat, c.lng], {
        pane: 'selectionPane',
        interactive: false,
        radius: 6,
        color: '#ffffff',
        weight: 2,
        fillColor: '#059669',
        fillOpacity: 0.95
      }).addTo(myParcelsHighlightGroup);
    }

    const b = outerHalo.getBounds();
    if (b?.isValid()) {
      if (!combinedBounds) combinedBounds = L.latLngBounds(b.getSouthWest(), b.getNorthEast());
      else combinedBounds.extend(b);
    }
  });

  if (combinedBounds?.isValid()) {
    map.fitBounds(combinedBounds.pad(0.18), { maxZoom: 17, padding: [28, 28], animate: true });
  }

  showToast(
    `Mes parcelles : ${myList.length} îlot${myList.length > 1 ? 's' : ''} (${formatHa(Math.round(totalHa * 100) / 100)}).`,
    'success',
    3600
  );

  myParcelsHighlightTimer = setTimeout(clearMyParcelsHighlight, 7500);
};

// =========================================================================
// 5. GESTIONNAIRE DES OUTILS ÉQUIPE (CADASTRE+, RPG+/FORÊT+, TRACÉ, FUSION)
// =========================================================================
function cleanupToolsState(prevTool, nextTool) {
  if (prevTool === 'cadastre' && nextTool !== 'cadastre') {
    adminSelectedCadastre = [];
    selectionLayerGroup?.clearLayers();
  }
  if (prevTool === 'rpg_plus' && nextTool !== 'rpg_plus') {
    adminSelectedRpg = [];
    selectionLayerGroup?.clearLayers();
  }
  if (prevTool === 'draw' && nextTool !== 'draw') {
    clearDrawDraftLayers();
  }
  if (prevTool === 'merge' && nextTool !== 'merge') {
    mergeSelectedIds.clear();
    if (typeof renderParcelsOnMapAndList === 'function') renderParcelsOnMapAndList();
  }
  if (prevTool === 'edit_geom' && nextTool !== 'edit_geom') {
    editingIlotId = null;
    editGeomState = null;
    vertexEraserActive = false;
    document.body.classList.remove('vertex-eraser-active');
    floatingEditBarEl?.classList.add('hidden');
    selectionLayerGroup?.clearLayers();
    if (typeof renderParcelsOnMapAndList === 'function') renderParcelsOnMapAndList();
  }
  if (prevTool === 'cutout_split' && nextTool !== 'cutout_split') {
    cutoutParentId = null;
    drawVertices = [];
    drawVertexMarkers = [];
    drawDraftLine = null;
    drawDraftPolygon = null;
    floatingCutoutBarEl?.classList.add('hidden');
    selectionLayerGroup?.clearLayers();
    if (typeof renderParcelsOnMapAndList === 'function') renderParcelsOnMapAndList();
  }
}

function setAdminTool(toolName) {
  if (!isAdmin() && toolName !== null && toolName !== 'edit_geom' && toolName !== 'cutout_split') return;
  if (isNationalMasterView && toolName !== null) {
    showToast('Sélectionnez un projet précis pour utiliser les outils d’édition.', 'info');
    return;
  }

  const nextTool = currentTool === toolName ? null : toolName;
  const foret = isForetTheme();

  if (nextTool !== null && measureMode !== null && typeof setMeasureMode === 'function') {
    setMeasureMode(null);
  }
  if (nextTool !== null && window.casdarNotamPickActive && typeof window.setNotamGpsPickMode === 'function') {
    window.setNotamGpsPickMode(false);
  }

  cleanupToolsState(currentTool, nextTool);
  if (currentTool === 'inspect_rpg' && nextTool !== 'inspect_rpg') {
    searchHighlightLayerGroup?.clearLayers();
  }
  if (currentTool === 'couloir_edit' && nextTool !== 'couloir_edit') {
    couloirEditMarkers = [];
    selectionLayerGroup?.clearLayers();
  }

  currentTool = nextTool;

  document.querySelectorAll('.admin-tool-btn').forEach((btn) => {
    const t = btn.getAttribute('data-admin-tool');
    const active = t === currentTool;
    btn.classList.toggle('ring-2', active);
    btn.classList.toggle('ring-slate-900', active);
    btn.classList.toggle('bg-amber-100', active && (t === 'cadastre' || t === 'couloir_edit'));
    btn.classList.toggle('bg-emerald-100', active && (t === 'draw' || t === 'rpg_plus'));
    btn.classList.toggle('bg-indigo-100', active && t === 'merge');
    btn.classList.toggle('bg-teal-100', active && t === 'inspect_rpg');
  });

  const badge = document.getElementById('admin-active-tool-badge');
  const helpBox = document.getElementById('admin-tool-help');
  const helpTitle = document.getElementById('tool-help-title');
  const helpText = document.getElementById('tool-help-text');
  const helpMeta = document.getElementById('tool-help-meta');

  const actionPanels = [
    'tool-actions-cadastre',
    'tool-actions-rpg-plus',
    'tool-actions-draw',
    'tool-actions-merge',
    'tool-actions-edit-geom',
    'tool-actions-couloir',
    'tool-actions-cutout'
  ];
  actionPanels.forEach((id) => document.getElementById(id)?.classList.add('hidden'));

  const mapContainer = map ? map.getContainer() : null;

  if (!currentTool) {
    if (badge) {
      badge.textContent = 'Navigation';
      badge.className = 'text-[10px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 text-slate-600';
    }
    helpBox?.classList.add('hidden');
    if (mapContainer && !window.casdarNotamPickActive) mapContainer.style.cursor = '';
  } else {
    if (isAdmin()) helpBox?.classList.remove('hidden');
    if (mapContainer) mapContainer.style.cursor = currentTool === 'merge' ? 'pointer' : 'crosshair';

    if (currentTool === 'inspect_rpg') {
      if (badge) {
        badge.textContent = foret ? 'Inspection Forêt' : 'Inspection RPG';
        badge.className = 'text-[10px] font-bold px-2 py-0.5 rounded-full bg-teal-100 text-teal-800';
      }
      if (helpTitle) helpTitle.textContent = foret ? 'Inspecter BD Forêt® v2, Cadastre & Feu' : 'Inspecter Cadastre & Culture RPG';
      if (helpText) {
        helpText.textContent = foret
          ? 'Cliquez sur la carte pour lire la référence cadastrale, le peuplement BD Forêt® v2 / ONF et la situation dans le périmètre brûlé.'
          : 'Cliquez sur une parcelle pour lire sa référence cadastrale et sa culture RPG.';
      }
      if (helpMeta) helpMeta.textContent = 'Lecture';
    } else if (currentTool === 'cadastre') {
      if (badge) {
        badge.textContent = 'Cadastre+';
        badge.className = 'text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800';
      }
      if (helpTitle) helpTitle.textContent = 'Sélection cadastrale multiple (Cadastre+)';
      if (helpText) helpText.textContent = 'Cliquez sur une ou plusieurs parcelles cadastrales (zoom ≥ 14) pour créer un îlot en Prospection ou en Adhésion.';
      document.getElementById('tool-actions-cadastre')?.classList.remove('hidden');
      updateAdminCadastreHelpUI();
    } else if (currentTool === 'rpg_plus') {
      const toolLabel = foret ? 'Forêt+' : 'RPG+';
      if (badge) {
        badge.textContent = toolLabel;
        badge.className = 'text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800';
      }
      if (helpTitle) helpTitle.textContent = foret ? 'Sélection 1 clic Peuplement × Zone brûlée (Forêt+)' : 'Création par îlots PAC (RPG+)';
      if (helpText) {
        helpText.textContent = foret
          ? 'Cliquez un ou plusieurs peuplements BD Forêt® v2 (découpés sur la commune et la zone brûlée active) puis créez en Prospection ou Adhésion.'
          : 'Cliquez un ou plusieurs îlots RPG (zoom ≥ 13) puis créez en Prospection ou déclarez en Adhésion pour un adhérent.';
      }
      document.getElementById('tool-actions-rpg-plus')?.classList.remove('hidden');
      updateAdminRpgPlusUI();
    } else if (currentTool === 'draw') {
      if (badge) {
        badge.textContent = 'Tracé libre';
        badge.className = 'text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800';
      }
      if (helpTitle) helpTitle.textContent = 'Tracer un nouvel îlot (polygone libre)';
      if (helpText) helpText.textContent = 'Cliquez sur la carte pour poser chaque sommet du polygone (minimum 3 points), puis validez.';
      if (helpMeta) helpMeta.textContent = `${drawVertices.length} pt`;
      document.getElementById('tool-actions-draw')?.classList.remove('hidden');
    } else if (currentTool === 'merge') {
      if (badge) {
        badge.textContent = 'Regrouper';
        badge.className = 'text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800';
      }
      if (helpTitle) helpTitle.textContent = 'Regrouper / Fusionner des îlots';
      if (helpText) helpText.textContent = 'Cliquez sur au moins 2 îlots existants sur la carte pour fusionner leurs géométries.';
      if (helpMeta) helpMeta.textContent = `${mergeSelectedIds.size} sel.`;
      document.getElementById('tool-actions-merge')?.classList.remove('hidden');
    } else if (currentTool === 'couloir_edit') {
      const pType = getActivePerimeterType();
      if (badge) {
        badge.textContent = pType === 'couloir' ? 'Zone Couloir' : 'Périmètre';
        badge.className = 'text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800';
      }
      if (helpTitle) helpTitle.textContent = pType === 'couloir' ? 'Ajuster la zone du Couloir' : 'Variantes de périmètre du projet';
      if (helpText) {
        helpText.textContent = pType === 'couloir'
          ? 'Glissez les poignées orange (clic droit = retirer, clic carte ou point bleu = ajouter) et réglez le rayon.'
          : 'Consultez les variantes sauvegardées ou ouvrez « Projets » en haut à droite pour changer de mode de périmètre.';
      }
      const toggleCouloir = document.getElementById('layer-toggle-couloir');
      if (toggleCouloir && !toggleCouloir.checked && pType !== 'aucun') {
        toggleCouloir.checked = true;
        if (mapLayers.couloir && !map.hasLayer(mapLayers.couloir)) map.addLayer(mapLayers.couloir);
      }
      document.getElementById('tool-actions-couloir')?.classList.remove('hidden');
      syncCouloirSliderReadout();
      renderCouloirEditHandles();
      loadAdminCouloirSavesAndApplyChoice(false);
    } else if (currentTool === 'edit_geom') {
      if (badge) {
        badge.textContent = 'Édition limites';
        badge.className = 'text-[10px] font-bold px-2 py-0.5 rounded-full bg-sky-100 text-sky-800';
      }
      if (helpTitle) helpTitle.textContent = 'Modifier les limites de l’îlot';
      if (helpText) helpText.textContent = 'Déplacez les poignées blanches, activez « Gomme sommet » sur mobile, ou cliquez un îlot adjacent.';
      if (helpMeta) helpMeta.textContent = 'Édition';
      document.getElementById('tool-actions-edit-geom')?.classList.remove('hidden');
    } else if (currentTool === 'cutout_split') {
      if (badge) {
        badge.textContent = 'Découpe îlot';
        badge.className = 'text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800';
      }
      if (helpTitle) helpTitle.textContent = 'Découper une zone en nouvel îlot';
      if (helpText) helpText.textContent = 'Tracez un polygone dans l’îlot : sa surface sera soustraite de l’îlot d’origine et enregistrée comme nouvel îlot.';
      if (helpMeta) helpMeta.textContent = `${drawVertices.length} pt`;
      document.getElementById('tool-actions-cutout')?.classList.remove('hidden');
    }
  }

  syncInteractivePanesPointerEvents();
}

// --- Cadastre+ Admin ---
function updateAdminCadastreHelpUI() {
  const sum = summarizeSelectedCadastreList(adminSelectedCadastre);
  const liveEl = document.getElementById('cadastre-admin-live-ha');
  const metaEl = document.getElementById('tool-help-meta');
  if (liveEl) liveEl.textContent = `${formatHa(sum.totalAreaHa)} (${sum.count} parc.)`;
  if (currentTool === 'cadastre' && metaEl) {
    metaEl.textContent = `${sum.count} parc. · ${formatHa(sum.totalAreaHa)}`;
  }
}

function toggleAdminCadastreFeature(feature, forceAdd = false) {
  if (!feature?.properties) return;
  const key = feature.properties.cadKey;
  const idx = adminSelectedCadastre.findIndex((f) => f?.properties?.cadKey === key);
  const cleanLabel = feature.properties.refLabel || 'Parcelle';
  const cleanSurf = formatHa(feature.properties.surfaceHa || computeGeojsonAreaHa(feature));

  if (idx >= 0 && !forceAdd) {
    adminSelectedCadastre.splice(idx, 1);
    showToast(`${cleanLabel} retirée (${cleanSurf}).`, 'info', 2000);
  } else if (idx < 0) {
    adminSelectedCadastre.push(feature);
    showToast(`${cleanLabel} ajoutée (${cleanSurf}).`, 'success', 2000);
  }

  updateAdminCadastreHelpUI();
  renderCadastreSelectionLayers();
}

async function createAdminIlotFromCadastreSelection(initialStatus = 'a_verifier') {
  if (!isAdmin()) return;
  if (adminSelectedCadastre.length === 0) {
    showToast('Sélectionnez au moins une parcelle cadastrale sur la carte.', 'warning');
    return;
  }

  const summary = summarizeSelectedCadastreList(adminSelectedCadastre);
  if (!summary.geometry) {
    showToast('Impossible de construire la géométrie à partir de la sélection.', 'error');
    return;
  }

  let detectedCulture = summary.cultures || '';
  if (!detectedCulture) {
    setMapStatusPill(
      isForetTheme() ? 'Recherche du peuplement BD Forêt® v2 majoritaire…' : 'Recherche de la culture RPG majoritaire…',
      true
    );
    try {
      const det = await detectIgnThemeCultureOrForest(summary.geometry);
      if (det?.formattedString) detectedCulture = det.formattedString;
    } catch (_) { /* ignore */ }
    setMapStatusPill('');
  }

  const family = getStatusFamily(initialStatus);
  const draftParcel = {
    id: generateParcelId(family === 'adhesion' ? 'adh' : 'ilot'),
    projet_slug: activeProject?.slug || 'autoroute-pluie',
    isNewDraft: true,
    user_id: null,
    isOwner: false,
    deleted: false,
    status: initialStatus,
    family,
    name: family === 'adhesion' ? todayDateStr() : '.',
    dateStr: todayDateStr(),
    commune: summary.communes,
    cadastreRef: summary.refs,
    surfaceHa: summary.totalAreaHa,
    culture: detectedCulture,
    note: '',
    checklist: { acces: false, obstacle: false, aero: false },
    applicant: family === 'adhesion' ? { prenom: '', nom: '', exploitation: '', phone: '', email: '' } : null,
    geometry: summary.geometry
  };

  adminSelectedCadastre = [];
  setAdminTool(null);
  openIlotModalWithObject(draftParcel);
}

// --- RPG+ / Forêt+ Admin ---
function updateAdminRpgPlusUI() {
  const sum = summarizeSelectedCadastreList(adminSelectedRpg);
  const liveEl = document.getElementById('rpg-admin-live-ha');
  const metaEl = document.getElementById('tool-help-meta');
  const unit = isForetTheme() ? 'zone' : 'îlot';
  if (liveEl) liveEl.textContent = `${formatHa(sum.totalAreaHa)} (${sum.count} ${unit}${sum.count > 1 ? 's' : ''})`;
  if (metaEl && currentTool === 'rpg_plus') metaEl.textContent = `${sum.count} · ${formatHa(sum.totalAreaHa)}`;
}

function renderAdminRpgSelectionLayers() {
  if (!selectionLayerGroup || currentTool !== 'rpg_plus') return;
  selectionLayerGroup.clearLayers();
  adminSelectedRpg.forEach((feat) => {
    const layer = L.geoJSON(feat, {
      pane: 'selectionPane',
      interactive: true,
      style: { color: '#059669', weight: 3, dashArray: '6, 4', fillColor: '#34d399', fillOpacity: 0.38 }
    });
    layer.on('click', (ev) => {
      L.DomEvent.stopPropagation(ev);
      toggleAdminRpgFeature(feat, false);
    });
    const p = feat.properties || {};
    layer.bindTooltip(
      `${escapeHtml(p.refLabel || 'Sélection')} (${escapeHtml(formatHa(p.surfaceHa || 0))}) — cliquer pour retirer`,
      { sticky: true, className: 'ilot-map-tooltip' }
    );
    selectionLayerGroup.addLayer(layer);
  });
}

function toggleAdminRpgFeature(feature, forceAdd = false) {
  if (!feature?.properties) return;
  const key = feature.properties.cadKey;
  const idx = adminSelectedRpg.findIndex((f) => f?.properties?.cadKey === key);
  if (idx >= 0 && !forceAdd) {
    adminSelectedRpg.splice(idx, 1);
    showToast(`${feature.properties.refLabel || 'Élément'} retiré.`, 'info', 2000);
  } else if (idx < 0) {
    adminSelectedRpg.push(feature);
    showToast(`${feature.properties.refLabel || 'Élément'} (${formatHa(feature.properties.surfaceHa || 0)}) ajouté.`, 'success', 2000);
  }
  updateAdminRpgPlusUI();
  renderAdminRpgSelectionLayers();
}

async function handleAdminRpgPlusPickAtLatLng(latlng) {
  if (!map || !latlng) return;
  const foret = isForetTheme();

  if (map.getZoom() < 13) {
    showToast(`Zoomez au niveau 13+ pour utiliser ${foret ? 'Forêt+' : 'RPG+'}.`, 'warning', 3200);
    return;
  }

  if (foret) {
    setMapStatusPill('Lecture du peuplement BD Forêt® v2 & intersection zone brûlée…', true);
    try {
      const [foretRes, comGeo, cadFeat] = await Promise.all([
        fetchBdForetAtPoint(latlng.lat, latlng.lng),
        resolveCommuneGeoAtLatLng(latlng.lat, latlng.lng),
        fetchCadastreParcelAtPoint(latlng.lat, latlng.lng).catch(() => null)
      ]);

      if (!foretRes?.feature?.geometry) {
        setMapStatusPill('');
        showToast('Aucun peuplement BD Forêt® v2 à cet endroit. Utilisez Cadastre+ ou Tracer îlot.', 'warning', 3800);
        return;
      }

      let insideFire = false;
      if (activeFireOuterGeojson) {
        try {
          insideFire = turf.booleanPointInPolygon(
            turf.point([latlng.lng, latlng.lat]),
            turf.feature(extractPureGeometry(activeFireOuterGeojson))
          );
        } catch (_) { insideFire = false; }
      }

      const clipped = await prepareForestClippedFeature(foretRes.feature.geometry, {
        communeContour: comGeo?.contour || null,
        clipFire: insideFire,
        clipWood: false,
        initialCulture: foretRes.details?.formattedString || ''
      });
      setMapStatusPill('');
      if (!clipped) return;

      const nomCom = cadFeat?.properties?.nom_com || comGeo?.nom || '';
      const codeInsee = cadFeat?.properties?.code_insee || comGeo?.code || '';
      const codePostal = cadFeat?.properties?.code_postal || extractPrimaryPostalCode(comGeo, codeInsee);
      const placeLabel = nomCom || codePostal || codeInsee;
      const rawId = String(foretRes.feature.id || `${codeInsee}_${latlng.lat.toFixed(4)}_${latlng.lng.toFixed(4)}`).replace(/[^a-zA-Z0-9_-]/g, '_');
      const refLabel = `Forêt ${placeLabel} (${foretRes.details?.code || 'BDF2'})`.trim();

      toggleAdminRpgFeature({
        type: 'Feature',
        geometry: clipped.geometry,
        properties: {
          sourceType: 'foret',
          cadKey: sanitizeSafeParcelId(`admin_foret_${rawId}`, 'foret'),
          nom_com: nomCom,
          code_insee: codeInsee,
          code_postal: codePostal,
          refLabel,
          surfaceHa: clipped.surfaceHa,
          culture: clipped.culture
        }
      }, false);
    } catch (err) {
      console.error('Erreur Forêt+ Admin :', err);
      setMapStatusPill('');
      showToast('Erreur lors de la lecture BD Forêt® v2.', 'error');
    }
    return;
  }

  setMapStatusPill('Lecture de l’îlot PAC (RPG IGN)…', true);
  try {
    const [rpgSettled, cadSettled] = await Promise.allSettled([
      fetchRpgAtPoint(latlng.lat, latlng.lng, null, true),
      fetchCadastreParcelAtPoint(latlng.lat, latlng.lng)
    ]);
    setMapStatusPill('');
    const rpgRes = rpgSettled.status === 'fulfilled' ? rpgSettled.value : null;
    const cadFeat = cadSettled.status === 'fulfilled' ? cadSettled.value : null;

    if (!rpgRes?.feature?.geometry) {
      showToast('Aucun îlot déclaré à la PAC (RPG) à cet endroit. Utilisez Cadastre+ pour du hors PAC.', 'warning', 4000);
      return;
    }
    const simpGeom = simplifyParcelGeometry(rpgRes.feature.geometry);
    const surfHa = computeGeojsonAreaHa(simpGeom);
    const nomCom = cadFeat?.properties?.nom_com || '';
    const codeInsee = cadFeat?.properties?.code_insee || '';
    const codePostal = cadFeat?.properties?.code_postal || getCachedPostalCode(codeInsee);
    const placeLabel = nomCom || codePostal || codeInsee;
    const rawId = String(rpgRes.feature.id || rpgRes.details?.idParcel || `${latlng.lat.toFixed(5)}_${latlng.lng.toFixed(5)}`).replace(/[^a-zA-Z0-9_-]/g, '_');
    const cadSub = cadFeat?.properties?.section ? ` (${cadFeat.properties.section} ${cadFeat.properties.numero})` : '';
    const refLabel = `PAC ${placeLabel}${cadSub}`.trim();

    toggleAdminRpgFeature({
      type: 'Feature',
      geometry: simpGeom,
      properties: {
        sourceType: 'rpg',
        cadKey: sanitizeSafeParcelId(`admin_rpg_${rawId}`, 'rpg'),
        nom_com: nomCom,
        code_insee: codeInsee,
        code_postal: codePostal,
        refLabel,
        surfaceHa: surfHa,
        culture: rpgRes.details?.formattedString || ''
      }
    }, false);
  } catch (err) {
    console.error('Erreur RPG+ Admin :', err);
    setMapStatusPill('');
    showToast('Erreur lors de la lecture du RPG IGN.', 'error');
  }
}

async function createAdminIlotFromRpgSelection(initialStatus = 'a_verifier') {
  if (!isAdmin()) return;
  if (adminSelectedRpg.length === 0) {
    showToast(isForetTheme() ? 'Cliquez au moins un peuplement forestier sur la carte.' : 'Cliquez au moins un îlot PAC / RPG sur la carte.', 'warning');
    return;
  }
  const summary = summarizeSelectedCadastreList(adminSelectedRpg);
  if (!summary.geometry) return;

  const family = getStatusFamily(initialStatus);
  const draftParcel = {
    id: generateParcelId(family === 'adhesion' ? 'adh' : 'ilot'),
    projet_slug: activeProject?.slug || 'autoroute-pluie',
    isNewDraft: true,
    user_id: null,
    isOwner: false,
    deleted: false,
    status: initialStatus,
    family,
    name: family === 'adhesion' ? todayDateStr() : '.',
    dateStr: todayDateStr(),
    commune: summary.communes,
    cadastreRef: summary.refs,
    surfaceHa: summary.totalAreaHa,
    culture: summary.cultures || '',
    note: '',
    checklist: { acces: false, obstacle: false, aero: false },
    applicant: family === 'adhesion' ? { prenom: '', nom: '', exploitation: '', phone: '', email: '' } : null,
    geometry: summary.geometry
  };

  adminSelectedRpg = [];
  setAdminTool(null);
  openIlotModalWithObject(draftParcel);
}

// --- Tracé libre polygone (`draw`, `Retracer` & `cutout_split`) ---
function clearDrawDraftLayers() {
  drawVertices = [];
  drawDraftLine = null;
  drawDraftPolygon = null;
  drawVertexMarkers = [];
  if (selectionLayerGroup && currentTool !== 'edit_geom' && currentTool !== 'cutout_split') {
    selectionLayerGroup.clearLayers();
  }
}

function addDrawVertex(latlng) {
  if (!latlng || !selectionLayerGroup) return;
  drawVertices.push(latlng);

  const isCutout = currentTool === 'cutout_split';
  const isFirst = drawVertices.length === 1;
  const marker = L.circleMarker(latlng, {
    pane: 'measurePane',
    radius: isFirst ? 6.5 : 4.5,
    color: '#ffffff',
    weight: 2,
    fillColor: isFirst ? '#f59e0b' : (isCutout ? '#6366f1' : '#0284c7'),
    fillOpacity: 1
  }).addTo(selectionLayerGroup);

  if (isFirst) {
    marker.bindTooltip('Cliquer ici pour fermer le polygone', { className: 'ilot-map-tooltip' });
    marker.on('click', (ev) => {
      if (drawVertices.length >= 3) {
        L.DomEvent.stop(ev);
        if (currentTool === 'edit_geom' && editGeomState?.redrawMode) {
          applyRedrawToEditGeom();
        } else if (currentTool === 'cutout_split') {
          window.finishCutoutSplitParcel();
        } else {
          finishFreehandDrawIlot();
        }
      }
    });
  }
  drawVertexMarkers.push(marker);
  refreshDrawDraftShape();
}

function undoLastDrawVertex() {
  if (drawVertices.length === 0) return;
  drawVertices.pop();
  const lastMarker = drawVertexMarkers.pop();
  if (lastMarker && selectionLayerGroup) {
    selectionLayerGroup.removeLayer(lastMarker);
  }
  refreshDrawDraftShape();
}

window.undoLastDrawVertex = undoLastDrawVertex;

function refreshDrawDraftShape(cursorLatLng = null) {
  if (!selectionLayerGroup) return;
  if (drawDraftLine) {
    selectionLayerGroup.removeLayer(drawDraftLine);
    drawDraftLine = null;
  }
  if (drawDraftPolygon) {
    selectionLayerGroup.removeLayer(drawDraftPolygon);
    drawDraftPolygon = null;
  }

  const pts = cursorLatLng && drawVertices.length > 0
    ? [...drawVertices, cursorLatLng]
    : [...drawVertices];

  const shapeColor = currentTool === 'cutout_split' ? '#6366f1' : '#0284c7';

  if (pts.length >= 3) {
    drawDraftPolygon = L.polygon(pts, {
      pane: 'selectionPane',
      color: shapeColor,
      weight: 2.5,
      dashArray: '6, 4',
      fillColor: shapeColor,
      fillOpacity: 0.28
    }).addTo(selectionLayerGroup);
  } else if (pts.length === 2) {
    drawDraftLine = L.polyline(pts, {
      pane: 'selectionPane',
      color: shapeColor,
      weight: 2.5,
      dashArray: '6, 4'
    }).addTo(selectionLayerGroup);
  }

  const metaEl = document.getElementById('tool-help-meta');
  if (metaEl && (currentTool === 'draw' || currentTool === 'cutout_split')) {
    if (drawVertices.length >= 3) {
      const { ha } = computeLatLngPolygonAreaHa(drawVertices);
      metaEl.textContent = `${drawVertices.length} pts · ${formatHa(ha)}`;
    } else {
      metaEl.textContent = `${drawVertices.length} pt`;
    }
  }

  if (typeof updateFloatingEditBarReadout === 'function') updateFloatingEditBarReadout();
  if (typeof updateFloatingCutoutBarReadout === 'function') updateFloatingCutoutBarReadout();
}

async function finishFreehandDrawIlot() {
  if (!isAdmin()) return;
  if (drawVertices.length < 3) {
    showToast('Posez au moins 3 sommets sur la carte pour former un îlot.', 'warning');
    return;
  }

  const ring = drawVertices.map((ll) => [ll.lng, ll.lat]);
  ring.push([drawVertices[0].lng, drawVertices[0].lat]);
  const simplified = simplifyParcelGeometry({ type: 'Polygon', coordinates: [ring] });

  if (!simplified) {
    showToast('Le polygone tracé est invalide.', 'error');
    return;
  }

  const surfaceHa = computeGeojsonAreaHa(simplified);
  let commune = '';
  let culture = '';

  const center = getGeometryCenterLatLng(simplified);
  setMapStatusPill('Identification commune & référentiel IGN…', true);
  const [comRes, ignRes] = await Promise.allSettled([
    center ? resolveCommuneGeoAtLatLng(center.lat, center.lng) : Promise.resolve(null),
    detectIgnThemeCultureOrForest(simplified)
  ]);
  setMapStatusPill('');

  if (comRes.status === 'fulfilled' && comRes.value?.nom) {
    commune = comRes.value.nom;
  }
  if (ignRes.status === 'fulfilled' && ignRes.value?.formattedString) {
    culture = ignRes.value.formattedString;
  }

  const draftParcel = {
    id: generateParcelId('ilot'),
    projet_slug: activeProject?.slug || 'autoroute-pluie',
    isNewDraft: true,
    user_id: null,
    isOwner: false,
    deleted: false,
    status: 'a_verifier',
    family: 'prospection',
    name: '.',
    dateStr: todayDateStr(),
    commune,
    cadastreRef: '',
    surfaceHa,
    culture,
    note: '',
    checklist: { acces: false, obstacle: false, aero: false },
    applicant: null,
    geometry: simplified
  };

  clearDrawDraftLayers();
  setAdminTool(null);
  openIlotModalWithObject(draftParcel);
}

// --- Regroupement / Fusion d'îlots (`merge`) ---
function resolveMergedOwnerAndApplicant(selectedParcels) {
  if (!Array.isArray(selectedParcels) || selectedParcels.length === 0) {
    return { userId: null, applicant: null };
  }

  const normStr = (v) => String(v || '').trim().toLowerCase();
  const getUid = (p) => p.user_id || p.applicant?.user_id || null;
  const getEmail = (p) => normStr(p.applicant?.email);

  const first = selectedParcels[0];
  const refUid = selectedParcels.map(getUid).find(Boolean) || null;
  const refEmail = selectedParcels.map(getEmail).find(Boolean) || '';

  // Correctif A10 : fusion du propriétaire uniquement sur même user_id ou même e-mail exact (jamais sur homonyme)
  const sameOwnerEverywhere = Boolean(refUid || refEmail) &&
    selectedParcels.every((p) => {
      const u = getUid(p);
      const e = getEmail(p);
      if (refUid && u && u === refUid) return true;
      if (!refUid && refEmail && e && e === refEmail) return true;
      return false;
    });

  if (!sameOwnerEverywhere) return { userId: null, applicant: null };

  const mergedApplicant = {
    user_id: refUid,
    prenom: '',
    nom: '',
    name: '',
    exploitation: '',
    phone: '',
    email: '',
    submitted_at: first.applicant?.submitted_at || new Date().toISOString()
  };

  selectedParcels.forEach((p) => {
    const a = p.applicant;
    if (!a) return;
    if (!mergedApplicant.prenom && a.prenom) mergedApplicant.prenom = a.prenom.trim();
    if (!mergedApplicant.nom && a.nom) mergedApplicant.nom = a.nom.trim();
    if (!mergedApplicant.name && a.name) mergedApplicant.name = a.name.trim();
    if (!mergedApplicant.exploitation && a.exploitation) mergedApplicant.exploitation = a.exploitation.trim();
    if (!mergedApplicant.phone && a.phone) mergedApplicant.phone = a.phone.trim();
    if (!mergedApplicant.email && a.email) mergedApplicant.email = a.email.trim().toLowerCase();
  });

  if (!mergedApplicant.name) {
    mergedApplicant.name = [mergedApplicant.prenom, mergedApplicant.nom].filter(Boolean).join(' ').trim();
  }

  return { userId: refUid, applicant: mergedApplicant };
}

async function executeMergeIlots() {
  if (!isAdmin() || !supabaseClient) return;
  if (mergeSelectedIds.size < 2) {
    showToast('Cliquez sur au moins 2 îlots existants sur la carte pour les fusionner.', 'warning');
    return;
  }

  const selectedList = Array.from(mergeSelectedIds)
    .map((id) => parcelsById.get(id))
    .filter((p) => p && p.geometry && !p.deleted);

  if (selectedList.length < 2) {
    showToast('Sélection insuffisante pour effectuer la fusion.', 'warning');
    return;
  }

  const confirmed = await confirmDialog({
    title: `Fusionner ${selectedList.length} îlots ?`,
    message: 'Un nouvel îlot regroupé sera créé et les anciens îlots sources seront déplacés dans la corbeille.',
    confirmText: 'Fusionner les îlots',
    danger: false
  });
  if (!confirmed) return;

  const rawUnion = safeTurfUnionFeatures(selectedList.map((p) => p.geometry));
  const simplifiedGeom = simplifyParcelGeometry(rawUnion);
  if (!simplifiedGeom) {
    showToast('Échec de la fusion géométrique des polygones sélectionnés.', 'error');
    return;
  }

  const { userId: preservedUserId, applicant: preservedApplicant } = resolveMergedOwnerAndApplicant(selectedList);

  const uniqueStatuses = Array.from(new Set(selectedList.map((p) => p.status)));
  let mergedStatus = uniqueStatuses.length === 1 ? uniqueStatuses[0] : 'a_verifier';
  if (preservedApplicant || selectedList.some((p) => p.family === 'adhesion')) {
    if (getStatusFamily(mergedStatus) !== 'adhesion') mergedStatus = 'demande_adhesion';
  }
  const mergedFamily = getStatusFamily(mergedStatus);

  const uniqueJoin = (arr, sep = ', ') => Array.from(new Set(arr.map((s) => String(s || '').trim()).filter(Boolean))).join(sep);

  const communes = uniqueJoin(selectedList.map((p) => p.commune), ', ');
  const cadastreRefs = uniqueJoin(selectedList.map((p) => p.cadastreRef), ' · ');
  const cultures = uniqueJoin(selectedList.map((p) => p.culture), ' / ');
  const notes = uniqueJoin(selectedList.map((p) => p.note), '\n');
  const surfaceHa = mergedStatus === 'interdiction' ? 0 : computeGeojsonAreaHa(simplifiedGeom);

  const defaultMergedName = mergedFamily === 'adhesion'
    ? (preservedApplicant?.name || todayDateStr())
    : (uniqueJoin(selectedList.map((p) => (p.name && p.name !== '.' ? p.name : '')), ' + ') || '.');

  const mergedParcel = {
    id: generateParcelId(mergedFamily === 'adhesion' ? 'adh' : 'ilot'),
    projet_slug: selectedList[0]?.projet_slug || activeProject?.slug || 'autoroute-pluie',
    user_id: mergedFamily === 'adhesion' ? preservedUserId : null,
    isOwner: Boolean(currentUser && preservedUserId === currentUser.id),
    deleted: false,
    status: mergedStatus,
    family: mergedFamily,
    name: defaultMergedName,
    dateStr: todayDateStr(),
    commune: communes,
    cadastreRef: cadastreRefs,
    surfaceHa,
    culture: cultures,
    note: notes,
    checklist: {
      acces: selectedList.some((p) => p.checklist?.acces),
      obstacle: selectedList.some((p) => p.checklist?.obstacle),
      aero: selectedList.some((p) => p.checklist?.aero)
    },
    applicant: mergedFamily === 'adhesion' ? preservedApplicant : null,
    geometry: simplifiedGeom
  };

  setMapStatusPill('Fusion des îlots en cours…', true);
  const saved = await syncParcelToCloud(mergedParcel, mergedParcel.applicant);
  if (!saved) {
    setMapStatusPill('');
    return;
  }

  try {
    await supabaseClient
      .from('parcelles')
      .update({ deleted: true, updated_at: new Date().toISOString() })
      .in('id', selectedList.map((p) => p.id));
  } catch (err) {
    console.warn('Avertissement mise en corbeille des îlots fusionnés :', err);
  }

  setMapStatusPill('');
  mergeSelectedIds.clear();
  setAdminTool(null);

  await fetchParcelsFromCloud(true);
  showToast(`Îlots fusionnés avec succès (${formatHa(surfaceHa)}).`, 'success', 4500);

  const reloaded = parcelsById.get(mergedParcel.id) || mergedParcel;
  openIlotModalWithObject(reloaded);
}

// =========================================================================
// CASDAR PROJECT — MODULE 04 (PARTIE 2 / 2) : ÉDITEUR DE LIMITES + GOMME
// SOMMET TACTILE, DÉCOUPE CISEAUX, VUE NATIONALE MASTER (POINTS EMPILÉS),
// ENCARTS INDIVIDUELS ZONES ROUGES, RENDU 3 PANES SANS ONCLICK & MODALES
// =========================================================================

// =========================================================================
// 6. ÉDITEUR DE LIMITES GÉOMÉTRIQUES (RPG+/FORÊT+, GOMME TACTILE & RÉSIDUS)
// =========================================================================
function canUserEditParcel(parcel) {
  if (!parcel) return false;
  const pSlug = parcel.projet_slug || getActiveProjectSlug();
  if (canAdminProject(pSlug)) return true;

  if (isAdherent() && currentUser) {
    const proj = projectsBySlug.get(pSlug) || activeProject;
    if (proj && proj.etat !== 'ouvert') return false;
    return Boolean((parcel.user_id && parcel.user_id === currentUser.id) || (parcel.isNewDraft && parcel.isOwner));
  }
  return false;
}

function geojsonToEditablePolygonsLatLngs(geom) {
  const pure = extractPureGeometry(geom);
  if (!pure) return [];

  const convertRingToLatLngs = (ring) => {
    if (!Array.isArray(ring) || ring.length < 3) return [];
    const pts = ring.map(([lng, lat]) => L.latLng(lat, lng));
    if (pts.length > 3) {
      const first = pts[0];
      const last = pts[pts.length - 1];
      if (Math.abs(first.lat - last.lat) < 1e-8 && Math.abs(first.lng - last.lng) < 1e-8) {
        pts.pop();
      }
    }
    return pts;
  };

  if (pure.type === 'Polygon') {
    const rings = pure.coordinates.map(convertRingToLatLngs).filter((r) => r.length >= 3);
    return rings.length > 0 ? [rings] : [];
  }
  if (pure.type === 'MultiPolygon') {
    return pure.coordinates
      .map((polyCoords) => polyCoords.map(convertRingToLatLngs).filter((r) => r.length >= 3))
      .filter((rings) => rings.length > 0);
  }
  return [];
}

function editablePolygonsLatLngsToGeojson(polygonsLatLngs) {
  if (!Array.isArray(polygonsLatLngs) || polygonsLatLngs.length === 0) return null;

  const closeRingLngLat = (ringLatLngs) => {
    const coords = ringLatLngs.map((ll) => [Number(ll.lng), Number(ll.lat)]);
    if (coords.length < 3) return null;
    coords.push([coords[0][0], coords[0][1]]);
    return coords;
  };

  const validPolys = polygonsLatLngs
    .map((rings) => rings.map(closeRingLngLat).filter(Boolean))
    .filter((rings) => rings.length > 0);

  if (validPolys.length === 0) return null;
  if (validPolys.length === 1) return { type: 'Polygon', coordinates: validPolys[0] };
  return { type: 'MultiPolygon', coordinates: validPolys };
}

function setVertexEraserVisualState(active) {
  vertexEraserActive = Boolean(active && editGeomState);
  if (editGeomState) editGeomState.eraserMode = vertexEraserActive;
  document.body.classList.toggle('vertex-eraser-active', vertexEraserActive);
}

function ensureFloatingEditBar() {
  if (floatingEditBarEl) return floatingEditBarEl;
  const wrapper = document.getElementById('map-wrapper');
  if (!wrapper) return null;

  const bar = document.createElement('div');
  bar.id = 'floating-geom-edit-bar';
  bar.className = 'hidden absolute bottom-6 left-1/2 -translate-x-1/2 z-[1150] bg-slate-900/95 backdrop-blur-md text-white px-3.5 py-2.5 rounded-2xl border border-slate-700 shadow-2xl flex flex-wrap items-center gap-2 max-w-[95vw]';
  bar.innerHTML = `
    <div class="flex items-center gap-2 pr-2 border-r border-slate-700">
      <span class="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse"></span>
      <div class="leading-tight">
        <p class="text-[11px] font-extrabold text-white">Édition des limites</p>
        <p id="floating-edit-area" class="text-[10px] font-mono text-emerald-300">0,00 ha</p>
      </div>
    </div>

    <button id="btn-floating-rpg-toggle" type="button" data-edit-bar-action="toggle-rpg"
      title="Ajouter ou retirer un îlot PAC / peuplement forestier entier en cliquant dessus"
      class="px-2.5 py-1.5 rounded-xl border border-emerald-300 bg-emerald-500 text-slate-950 text-[11px] font-extrabold flex items-center gap-1.5 shadow-2xs transition">
      <i class="fa-solid fa-wheat-awn"></i>
      <span>RPG+</span>
    </button>

    <button id="btn-floating-cadastre-toggle" type="button" data-edit-bar-action="toggle-cadastre"
      title="Ajouter ou retirer une parcelle cadastrale entière en cliquant dessus"
      class="px-2.5 py-1.5 rounded-xl border border-slate-600 bg-slate-800 hover:bg-slate-700 text-[11px] font-semibold text-slate-200 flex items-center gap-1.5 transition">
      <i class="fa-solid fa-border-all text-amber-400"></i>
      <span>+ / - Cadastre</span>
    </button>

    <button id="btn-floating-eraser-toggle" type="button" data-edit-bar-action="toggle-eraser"
      title="Mode tactile : touchez un sommet rouge pour le supprimer sans clic droit"
      class="px-2.5 py-1.5 rounded-xl border border-slate-600 bg-slate-800 hover:bg-red-600 text-[11px] font-semibold text-slate-200 hover:text-white flex items-center gap-1.5 transition">
      <i class="fa-solid fa-eraser text-rose-400"></i>
      <span>Gomme sommet</span>
    </button>

    <button type="button" data-edit-bar-action="clean-residues"
      title="Supprimer automatiquement les petits triangles et bordures résiduelles"
      class="px-2.5 py-1.5 rounded-xl border border-amber-500/50 bg-amber-950/60 hover:bg-amber-600 text-[11px] font-semibold text-amber-200 hover:text-white flex items-center gap-1.5 transition">
      <i class="fa-solid fa-broom text-amber-300"></i>
      <span>Nettoyer résidus</span>
    </button>

    <button type="button" data-edit-bar-action="cutout-split"
      title="Tracer un polygone à soustraire de cet îlot pour en faire un nouvel îlot séparé"
      class="px-2.5 py-1.5 rounded-xl border border-indigo-500/50 bg-indigo-950/70 hover:bg-indigo-700 text-[11px] font-semibold text-indigo-200 hover:text-white flex items-center gap-1.5 transition">
      <i class="fa-solid fa-scissors text-indigo-300"></i>
      <span>Découper</span>
    </button>

    <button type="button" data-edit-bar-action="redraw"
      title="Effacer et redessiner entièrement les contours au clic"
      class="px-2.5 py-1.5 rounded-xl border border-slate-600 bg-slate-800 hover:bg-slate-700 text-[11px] font-semibold text-slate-200 flex items-center gap-1.5 transition">
      <i class="fa-solid fa-draw-polygon text-sky-400"></i>
      <span>Retracer</span>
    </button>

    <button type="button" data-edit-bar-action="save"
      class="px-3 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-extrabold flex items-center gap-1.5 shadow-sm transition">
      <i class="fa-solid fa-floppy-disk"></i>
      <span>Enregistrer</span>
    </button>

    <button type="button" data-edit-bar-action="cancel"
      class="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-red-600 text-slate-300 hover:text-white text-[11px] font-semibold transition">
      Annuler
    </button>
  `;

  L.DomEvent.disableClickPropagation(bar);
  bar.addEventListener('click', (ev) => {
    const btn = ev.target?.closest?.('[data-edit-bar-action]');
    if (!btn) return;
    ev.preventDefault();
    ev.stopPropagation();
    const act = btn.getAttribute('data-edit-bar-action');
    if (act === 'toggle-rpg') window.toggleEditGeomRpgMode();
    else if (act === 'toggle-cadastre') window.toggleEditGeomCadastreMode();
    else if (act === 'toggle-eraser') window.toggleEditGeomVertexEraser();
    else if (act === 'clean-residues') window.cleanEditGeomResidues();
    else if (act === 'cutout-split') window.switchEditBarToCutoutSplit();
    else if (act === 'redraw') window.startRedrawInEditGeom();
    else if (act === 'save') window.saveGeometryEdit();
    else if (act === 'cancel') window.cancelGeometryEdit();
  });

  wrapper.appendChild(bar);
  floatingEditBarEl = bar;
  return bar;
}

window.switchEditBarToCutoutSplit = function switchEditBarToCutoutSplit() {
  if (!editGeomState?.parcelId) return;
  const targetId = editGeomState.parcelId;
  window.cancelGeometryEdit();
  window.startCutoutSplitParcel(targetId);
};

function updateFloatingEditBarReadout() {
  const areaEl = document.getElementById('floating-edit-area');
  const cadBtn = document.getElementById('btn-floating-cadastre-toggle');
  const rpgBtn = document.getElementById('btn-floating-rpg-toggle');
  const eraserBtn = document.getElementById('btn-floating-eraser-toggle');
  const admRpgBtn = document.getElementById('btn-admin-edit-geom-rpg');
  const admEraserBtn = document.getElementById('btn-admin-edit-geom-eraser');
  if (!editGeomState) return;

  const foret = isForetTheme();
  const modeShort = foret ? 'Forêt+' : 'RPG+';
  const modeIcon = foret ? 'fa-tree' : 'fa-wheat-awn';
  const rpgActive = Boolean(editGeomState.rpgMode);
  const cadActive = Boolean(editGeomState.cadastreMode);
  const eraserOn = Boolean(editGeomState.eraserMode);

  if (rpgBtn) {
    rpgBtn.className = rpgActive
      ? 'px-2.5 py-1.5 rounded-xl border border-emerald-300 bg-emerald-500 text-slate-950 text-[11px] font-extrabold flex items-center gap-1.5 shadow-2xs transition'
      : 'px-2.5 py-1.5 rounded-xl border border-slate-600 bg-slate-800 hover:bg-slate-700 text-[11px] font-semibold text-slate-200 flex items-center gap-1.5 transition';
    rpgBtn.innerHTML = `<i class="fa-solid ${modeIcon} ${rpgActive ? 'text-slate-950' : 'text-emerald-400'}"></i><span>${modeShort}</span>`;
  }

  if (admRpgBtn) {
    admRpgBtn.className = rpgActive
      ? 'w-full px-2.5 py-1.5 rounded-lg border border-emerald-300 bg-emerald-500 text-slate-950 text-xs font-extrabold transition'
      : 'w-full px-2.5 py-1.5 rounded-lg border border-slate-600 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold transition';
    admRpgBtn.innerHTML = `<i class="fa-solid ${modeIcon} ${rpgActive ? '' : 'text-emerald-400'} mr-1"></i>${modeShort} ${rpgActive ? 'actif (+ / - clic)' : '(+ / - clic)'}`;
  }

  if (cadBtn) {
    cadBtn.className = cadActive
      ? 'px-2.5 py-1.5 rounded-xl border border-amber-400 bg-amber-500 text-slate-950 text-[11px] font-extrabold flex items-center gap-1.5 transition'
      : 'px-2.5 py-1.5 rounded-xl border border-slate-600 bg-slate-800 hover:bg-slate-700 text-[11px] font-semibold text-slate-200 flex items-center gap-1.5 transition';
  }

  if (eraserBtn) {
    eraserBtn.className = eraserOn
      ? 'px-2.5 py-1.5 rounded-xl border border-red-300 bg-red-600 text-white text-[11px] font-extrabold flex items-center gap-1.5 shadow-2xs transition'
      : 'px-2.5 py-1.5 rounded-xl border border-slate-600 bg-slate-800 hover:bg-red-600 text-[11px] font-semibold text-slate-200 hover:text-white flex items-center gap-1.5 transition';
  }

  if (admEraserBtn) {
    admEraserBtn.className = eraserOn
      ? 'w-full px-2.5 py-1.5 rounded-lg border border-red-300 bg-red-600 text-white text-xs font-extrabold transition'
      : 'w-full px-2.5 py-1.5 rounded-lg border border-slate-600 bg-slate-800 hover:bg-red-600 text-slate-200 hover:text-white text-xs font-semibold transition';
    admEraserBtn.innerHTML = `<i class="fa-solid fa-eraser mr-1 ${eraserOn ? 'text-white' : 'text-rose-400'}"></i>${eraserOn ? 'Gomme sommet ACTIVE (toucher = effacer)' : 'Gomme sommet (tactile)'}`;
  }

  if (!areaEl) return;

  if (editGeomState.redrawMode) {
    if (drawVertices.length >= 3) {
      const { ha } = computeLatLngPolygonAreaHa(drawVertices);
      areaEl.textContent = `Nouveau tracé : ${formatHa(ha)} (double-clic pour valider)`;
    } else {
      areaEl.textContent = `Cliquez au moins 3 sommets (${drawVertices.length}/3)…`;
    }
  } else {
    const currentGeo = editablePolygonsLatLngsToGeojson(editGeomState.polygonsLatLngs);
    const ha = currentGeo ? computeGeojsonAreaHa(currentGeo) : 0;
    if (eraserOn) {
      areaEl.textContent = `${formatHa(ha)} · Gomme active : touchez un point rouge pour l'effacer`;
    } else if (rpgActive) {
      areaEl.textContent = `${formatHa(ha)} · ${modeShort} actif (clic = + / -) ou glissez les sommets`;
    } else if (cadActive) {
      areaEl.textContent = `${formatHa(ha)} · Cadastre actif (clic = + / -) ou glissez les sommets`;
    } else {
      areaEl.textContent = `${formatHa(ha)} · Glissez les sommets (clic droit ou Gomme = retirer)`;
    }
  }
}

function deleteEditableVertexAt(polyIdx, ringIdx, vIdx) {
  if (!editGeomState) return;
  const targetPoly = editGeomState.polygonsLatLngs[polyIdx];
  const targetRing = targetPoly ? targetPoly[ringIdx] : null;
  if (!targetRing) return;

  if (targetRing.length <= 3) {
    if (ringIdx > 0) {
      targetPoly.splice(ringIdx, 1);
      rebuildEditableGeometryHandles();
      updateFloatingEditBarReadout();
      showToast('Triangle intérieur supprimé.', 'success', 2200);
      return;
    }
    if (editGeomState.polygonsLatLngs.length > 1) {
      editGeomState.polygonsLatLngs.splice(polyIdx, 1);
      rebuildEditableGeometryHandles();
      updateFloatingEditBarReadout();
      showToast('Triangle résiduel supprimé.', 'success', 2200);
      return;
    }
    showToast("Impossible : l'îlot principal doit conserver au moins 3 sommets.", 'warning', 2500);
    return;
  }

  targetRing.splice(vIdx, 1);
  rebuildEditableGeometryHandles();
  updateFloatingEditBarReadout();
}

function rebuildEditableGeometryHandles() {
  if (!editGeomState || !selectionLayerGroup) return;
  selectionLayerGroup.clearLayers();
  editGeomState.vertexMarkers = [];
  editGeomState.midpointMarkers = [];

  editGeomState.polygonLayer = L.polygon(editGeomState.polygonsLatLngs, {
    pane: 'selectionPane',
    color: '#059669',
    weight: 3,
    fillColor: '#10b981',
    fillOpacity: 0.28,
    interactive: false
  }).addTo(selectionLayerGroup);

  editGeomState.polygonsLatLngs.forEach((rings, polyIdx) => {
    rings.forEach((ring, ringIdx) => {
      const len = ring.length;
      for (let vIdx = 0; vIdx < len; vIdx += 1) {
        const latlng = ring[vIdx];

        const vMarker = L.marker(latlng, {
          pane: 'measurePane',
          draggable: !vertexEraserActive,
          icon: L.divIcon({ className: 'vertex-handle', iconSize: [12, 12] })
        }).addTo(selectionLayerGroup);

        vMarker.on('drag', (ev) => {
          if (vertexEraserActive) return;
          editGeomState.polygonsLatLngs[polyIdx][ringIdx][vIdx] = ev.target.getLatLng();
          editGeomState.polygonLayer?.setLatLngs(editGeomState.polygonsLatLngs);
          updateFloatingEditBarReadout();
        });

        vMarker.on('dragend', () => {
          if (vertexEraserActive) return;
          rebuildEditableGeometryHandles();
          updateFloatingEditBarReadout();
        });

        // Suppression au toucher quand « Gomme sommet (tactile) » est active
        vMarker.on('click', (ev) => {
          if (!vertexEraserActive) return;
          L.DomEvent.stop(ev);
          deleteEditableVertexAt(polyIdx, ringIdx, vIdx);
        });

        // Suppression au clic droit sur ordinateur
        vMarker.on('contextmenu', (ev) => {
          L.DomEvent.stop(ev);
          deleteEditableVertexAt(polyIdx, ringIdx, vIdx);
        });

        editGeomState.vertexMarkers.push(vMarker);

        const nextLatLng = ring[(vIdx + 1) % len];
        const midLatLng = L.latLng(
          (latlng.lat + nextLatLng.lat) / 2,
          (latlng.lng + nextLatLng.lng) / 2
        );

        const mMarker = L.marker(midLatLng, {
          pane: 'measurePane',
          draggable: !vertexEraserActive,
          icon: L.divIcon({ className: 'vertex-handle-midpoint', iconSize: [10, 10] })
        }).addTo(selectionLayerGroup);

        mMarker.on('click', (ev) => {
          if (vertexEraserActive) return;
          L.DomEvent.stop(ev);
          editGeomState.polygonsLatLngs[polyIdx][ringIdx].splice(vIdx + 1, 0, midLatLng);
          rebuildEditableGeometryHandles();
          updateFloatingEditBarReadout();
        });

        mMarker.on('dragend', (ev) => {
          if (vertexEraserActive) return;
          const newPos = ev.target.getLatLng();
          editGeomState.polygonsLatLngs[polyIdx][ringIdx].splice(vIdx + 1, 0, newPos);
          rebuildEditableGeometryHandles();
          updateFloatingEditBarReadout();
        });

        editGeomState.midpointMarkers.push(mMarker);
      }
    });
  });
}

window.toggleEditGeomVertexEraser = function toggleEditGeomVertexEraser(forceState = null) {
  if (!editGeomState) return;
  if (editGeomState.redrawMode) {
    editGeomState.redrawMode = false;
    clearDrawDraftLayers();
  }
  const nextState = typeof forceState === 'boolean' ? forceState : !Boolean(editGeomState.eraserMode);
  setVertexEraserVisualState(nextState);

  if (nextState) {
    editGeomState.rpgMode = false;
    editGeomState.cadastreMode = false;
    showToast('Gomme sommet activée : touchez un point rouge pour le supprimer.', 'info', 2800);
  }

  if (map) {
    map.getContainer().style.cursor = (editGeomState.rpgMode || editGeomState.cadastreMode) ? 'crosshair' : '';
  }
  rebuildEditableGeometryHandles();
  updateFloatingEditBarReadout();
};

window.cleanEditGeomResidues = function cleanEditGeomResidues() {
  if (!editGeomState || !Array.isArray(editGeomState.polygonsLatLngs)) return;
  const beforePolys = editGeomState.polygonsLatLngs.length;
  const beforeHoles = editGeomState.polygonsLatLngs.reduce((acc, r) => acc + Math.max(0, r.length - 1), 0);

  const currentGeo = editablePolygonsLatLngsToGeojson(editGeomState.polygonsLatLngs);
  if (!currentGeo) return;

  const cleaned = cleanDifferenceGeometry(currentGeo, true);
  if (!cleaned) {
    showToast('Aucun résidu détecté.', 'info', 2500);
    return;
  }

  const simplified = simplifyParcelGeometry(cleaned);
  const nextPolys = geojsonToEditablePolygonsLatLngs(simplified || cleaned);
  if (nextPolys.length === 0) return;

  const afterPolys = nextPolys.length;
  const afterHoles = nextPolys.reduce((acc, r) => acc + Math.max(0, r.length - 1), 0);
  const removedCount = Math.max(0, (beforePolys - afterPolys) + (beforeHoles - afterHoles));

  editGeomState.polygonsLatLngs = nextPolys;
  rebuildEditableGeometryHandles();
  updateFloatingEditBarReadout();

  if (removedCount > 0) {
    showToast(`${removedCount} triangle(s) résiduel(s) supprimé(s). Cliquez sur « Enregistrer ».`, 'success', 4200);
  } else {
    showToast('Aucun micro-résidu automatique : activez « Gomme sommet » ou clic droit sur un point pour l’effacer.', 'info', 4200);
  }
};

window.startEditParcelGeometry = function startEditParcelGeometry(parcelId) {
  const parcel = parcelsById.get(parcelId) || adherentOwnParcels.find((x) => x.id === parcelId);
  if (!parcel?.geometry) {
    showToast('Géométrie introuvable pour cet îlot.', 'error');
    return;
  }
  if (!canUserEditParcel(parcel)) {
    showToast('Droits insuffisants ou projet clôturé.', 'warning');
    return;
  }

  closeModal('modal-ilot');
  map?.closePopup();
  clearMyParcelsHighlight();

  if (adherentSelectionEnabled) window.setAdherentDeclarationMode(false);
  if (measureMode !== null) setMeasureMode(null);
  if (currentTool === 'cutout_split') window.cancelCutoutSplit();
  if (isAdmin() && currentTool && currentTool !== 'edit_geom') setAdminTool(null);

  const polygonsLatLngs = geojsonToEditablePolygonsLatLngs(parcel.geometry);
  if (polygonsLatLngs.length === 0) {
    showToast("Impossible d'ouvrir l'éditeur sur cette géométrie.", 'error');
    return;
  }

  editingIlotId = parcel.id;
  editGeomState = {
    parcelId: parcel.id,
    polygonsLatLngs,
    polygonLayer: null,
    vertexMarkers: [],
    midpointMarkers: [],
    rpgMode: true,
    cadastreMode: false,
    eraserMode: false,
    redrawMode: false,
    cadastreRefsAdded: [],
    rpgCultureDetected: '',
    originalGeom: JSON.parse(JSON.stringify(parcel.geometry))
  };
  setVertexEraserVisualState(false);

  if (isAdmin()) {
    setAdminTool('edit_geom');
  } else {
    currentTool = 'edit_geom';
    syncInteractivePanesPointerEvents();
  }

  if (map) map.getContainer().style.cursor = 'crosshair';

  renderParcelsOnMapAndList();
  rebuildEditableGeometryHandles();

  const bar = ensureFloatingEditBar();
  bar?.classList.remove('hidden');
  updateFloatingEditBarReadout();

  if (editGeomState.polygonLayer) {
    const b = editGeomState.polygonLayer.getBounds();
    if (b.isValid()) map.fitBounds(b, { maxZoom: 18, padding: [65, 65] });
  }

  closeMobileSidebar();
  showToast(`Édition des limites activée (${isForetTheme() ? 'Forêt+' : 'RPG+'} prêt au clic).`, 'info', 3400);
};

window.toggleEditGeomRpgMode = function toggleEditGeomRpgMode(forceState = null) {
  if (!editGeomState) return;
  if (editGeomState.redrawMode) {
    editGeomState.redrawMode = false;
    clearDrawDraftLayers();
  }
  const wasEraser = Boolean(editGeomState.eraserMode);
  const nextState = typeof forceState === 'boolean' ? forceState : !Boolean(editGeomState.rpgMode);
  editGeomState.rpgMode = nextState;
  if (nextState) {
    editGeomState.cadastreMode = false;
    setVertexEraserVisualState(false);
  }
  if (wasEraser) rebuildEditableGeometryHandles();

  if (map) {
    map.getContainer().style.cursor = (editGeomState.rpgMode || editGeomState.cadastreMode) ? 'crosshair' : '';
  }
  updateFloatingEditBarReadout();
};

window.toggleEditGeomCadastreMode = function toggleEditGeomCadastreMode() {
  if (!editGeomState) return;
  if (editGeomState.redrawMode) {
    editGeomState.redrawMode = false;
    clearDrawDraftLayers();
  }
  const wasEraser = Boolean(editGeomState.eraserMode);
  editGeomState.rpgMode = false;
  editGeomState.cadastreMode = !editGeomState.cadastreMode;
  if (editGeomState.cadastreMode) {
    setVertexEraserVisualState(false);
  }
  if (wasEraser) rebuildEditableGeometryHandles();

  if (map) {
    map.getContainer().style.cursor = editGeomState.cadastreMode ? 'crosshair' : '';
  }
  updateFloatingEditBarReadout();
  if (editGeomState.cadastreMode) {
    showToast('Cliquez sur une parcelle cadastrale (zoom ≥ 14) pour l’ajouter ou la retirer de cet îlot.', 'info', 3200);
  }
};

async function handleEditGeomRpgToggleAtPoint(latlng) {
  if (!editGeomState || !map || !latlng) return;
  const foret = isForetTheme();

  if (map.getZoom() < 13) {
    showToast(`Zoomez au niveau 13+ pour ajouter ou retirer via ${foret ? 'Forêt+' : 'RPG+'}.`, 'warning', 3200);
    return;
  }

  const currentGeo = editablePolygonsLatLngsToGeojson(editGeomState.polygonsLatLngs);
  if (!currentGeo) return;

  const currentFeat = turf.feature(currentGeo);
  const pt = turf.point([Number(latlng.lng), Number(latlng.lat)]);
  let clickedInsideCurrent = false;
  try {
    clickedInsideCurrent = turf.booleanPointInPolygon(pt, currentFeat);
  } catch (_) {
    clickedInsideCurrent = false;
  }

  setMapStatusPill(`Calcul géométrique (${foret ? 'Forêt+' : 'RPG+'})…`, true);
  try {
    let candidateGeom = null;
    let detectedCulture = '';
    let nomCom = '';
    let refLabel = '';

    const activeSlug = getActiveProjectSlug();
    const findProspectionAtPoint = () => (parcels || []).find((p) => {
      if (!p || p.deleted || p.family !== 'prospection' || p.status === 'interdiction' || !p.geometry) return false;
      if (activeSlug && p.projet_slug !== activeSlug) return false;
      if (p.id === editGeomState.parcelId) return false;
      try { return turf.booleanPointInPolygon(pt, turf.feature(p.geometry)); } catch (_) { return false; }
    });

    if (!clickedInsideCurrent) {
      const matchedProsp = findProspectionAtPoint();
      if (matchedProsp) {
        candidateGeom = extractPureGeometry(matchedProsp.geometry);
        nomCom = matchedProsp.commune || '';
        detectedCulture = matchedProsp.culture ? normalizeCultureFormatB(matchedProsp.culture) : '';
        refLabel = `${foret ? 'Forêt' : 'PAC'} ${nomCom}`.trim();
      }
    }

    if (!candidateGeom) {
      if (foret) {
        const [foretRes, comGeo] = await Promise.all([
          fetchBdForetAtPoint(latlng.lat, latlng.lng),
          resolveCommuneGeoAtLatLng(latlng.lat, latlng.lng)
        ]);
        if (foretRes?.feature?.geometry) {
          let clipFire = isAdherent() ? Boolean(document.getElementById('adh-foret-clip-fire')?.checked) : false;
          if (!isAdherent() && activeFireOuterGeojson) {
            try {
              clipFire = turf.booleanPointInPolygon(pt, turf.feature(extractPureGeometry(activeFireOuterGeojson)));
            } catch (_) { clipFire = false; }
          }
          const clipped = await prepareForestClippedFeature(foretRes.feature.geometry, {
            communeContour: comGeo?.contour || null,
            clipFire,
            clipWood: false,
            initialCulture: foretRes.details?.formattedString || ''
          });
          if (clipped?.geometry) {
            candidateGeom = clipped.geometry;
            detectedCulture = clipped.culture || '';
            nomCom = comGeo?.nom || '';
            const cp = extractPrimaryPostalCode(comGeo, comGeo?.code);
            refLabel = `Forêt ${nomCom || cp || comGeo?.code || ''}`.trim();
          }
        }
      } else {
        const [rpgSettled, cadSettled] = await Promise.allSettled([
          fetchRpgAtPoint(latlng.lat, latlng.lng, null, true),
          fetchCadastreParcelAtPoint(latlng.lat, latlng.lng)
        ]);
        const rpgRes = rpgSettled.status === 'fulfilled' ? rpgSettled.value : null;
        const cadFeat = cadSettled.status === 'fulfilled' ? cadSettled.value : null;

        if (rpgRes?.feature?.geometry) {
          candidateGeom = extractPureGeometry(rpgRes.feature.geometry);
          detectedCulture = rpgRes.details?.formattedString || '';
        }
        if (cadFeat?.properties) {
          nomCom = cadFeat.properties.nom_com || '';
          const cp = cadFeat.properties.code_postal || getCachedPostalCode(cadFeat.properties.code_insee);
          const sub = cadFeat.properties.section ? ` (${cadFeat.properties.section} ${cadFeat.properties.numero})` : '';
          refLabel = `PAC ${nomCom || cp || cadFeat.properties.code_insee || ''}${sub}`.trim();
        }
      }

      if (!candidateGeom && clickedInsideCurrent) {
        const matchedProsp = findProspectionAtPoint();
        if (matchedProsp) {
          candidateGeom = extractPureGeometry(matchedProsp.geometry);
          nomCom = nomCom || matchedProsp.commune || '';
          refLabel = refLabel || `${foret ? 'Forêt' : 'PAC'} ${nomCom}`.trim();
        }
      }
    }

    setMapStatusPill('');

    if (!candidateGeom) {
      showToast(
        `Aucun élément ${foret ? 'BD Forêt® v2' : 'PAC / RPG'} trouvé ici (cliquez sur « + / - Cadastre » si besoin).`,
        'warning',
        3800
      );
      return;
    }

    const candGeom = simplifyParcelGeometry(candidateGeom);
    if (!candGeom) return;

    const candFeat = turf.feature(candGeom);
    const candArea = Math.max(1, turf.area(candFeat));
    let overlapArea = 0;
    try {
      const inter = turf.intersect(currentFeat, candFeat);
      if (inter) overlapArea = turf.area(inter);
    } catch (_) { overlapArea = 0; }

    let updatedGeom = null;

    if (overlapArea / candArea > 0.45) {
      const diff = turf.difference(currentFeat, candFeat);
      const cleanedDiff = safeCleanDiffGeom(diff, true);
      if (!cleanedDiff || computeGeojsonAreaHa(cleanedDiff) < 0.005) {
        showToast('Impossible de retirer la dernière parcelle restante de l’îlot.', 'warning', 3500);
        return;
      }
      updatedGeom = simplifyParcelGeometry(cleanedDiff);
      showToast(`${refLabel || 'Élément'} retiré des limites de l’îlot.`, 'info', 2500);
    } else {
      const freeCand = clipOutExistingAdhesionsFromSelection(
        { type: 'Feature', geometry: candGeom, properties: {} },
        editGeomState.parcelId
      );
      if (!freeCand?.geometry) return;

      const unioned = safeTurfUnionFeatures([currentFeat, turf.feature(freeCand.geometry)]);
      updatedGeom = simplifyParcelGeometry(unioned);
      if (refLabel) editGeomState.cadastreRefsAdded.push(refLabel);
      if (detectedCulture && !editGeomState.rpgCultureDetected) {
        editGeomState.rpgCultureDetected = detectedCulture;
      }
      showToast(`${refLabel || 'Élément'} (${formatHa(computeGeojsonAreaHa(freeCand.geometry))}) ajouté à l’îlot.`, 'success', 2500);
    }

    const nextPolys = geojsonToEditablePolygonsLatLngs(updatedGeom);
    if (nextPolys.length > 0) {
      editGeomState.polygonsLatLngs = nextPolys;
      rebuildEditableGeometryHandles();
      updateFloatingEditBarReadout();
    }
  } catch (err) {
    console.error('Erreur RPG+/Forêt+ en édition de limites :', err);
    setMapStatusPill('');
    showToast('Erreur lors de la mise à jour géométrique.', 'error');
  }
}

async function handleEditGeomCadastreToggleAtPoint(latlng) {
  if (!editGeomState || !map) return;
  if (map.getZoom() < 14) {
    showToast('Zoomez au niveau 14+ pour ajouter ou retirer une parcelle cadastrale.', 'warning');
    return;
  }

  setMapStatusPill('Calcul géométrique avec la parcelle cadastrale…', true);
  try {
    const cadFeat = await fetchCadastreParcelAtPoint(latlng.lat, latlng.lng);
    setMapStatusPill('');
    if (!cadFeat?.geometry) {
      showToast('Aucune parcelle cadastrale trouvée à cet emplacement.', 'warning');
      return;
    }

    const currentGeo = editablePolygonsLatLngsToGeojson(editGeomState.polygonsLatLngs);
    if (!currentGeo) return;

    const currentFeat = turf.feature(currentGeo);
    const cadArea = Math.max(1, turf.area(cadFeat));
    let overlapArea = 0;
    try {
      const inter = turf.intersect(currentFeat, cadFeat);
      if (inter) overlapArea = turf.area(inter);
    } catch (_) { overlapArea = 0; }

    let updatedGeom = null;
    const refLabel = cadFeat.properties?.refLabel || 'parcelle';

    if (overlapArea / cadArea > 0.45) {
      const diff = turf.difference(currentFeat, cadFeat);
      const cleanedDiff = cleanDifferenceGeometry(diff, false);
      if (!cleanedDiff || computeGeojsonAreaHa(cleanedDiff) < 0.005) {
        showToast('Impossible de retirer la dernière parcelle restante de l’îlot.', 'warning');
        return;
      }
      updatedGeom = simplifyParcelGeometry(cleanedDiff);
      showToast(`Parcelle ${refLabel} retirée des limites de l’îlot.`, 'info', 2600);
    } else {
      const freeCad = clipOutExistingAdhesionsFromSelection(cadFeat, editGeomState.parcelId);
      if (!freeCad?.geometry) return;

      const unioned = safeTurfUnionFeatures([currentFeat, freeCad]);
      updatedGeom = simplifyParcelGeometry(unioned);
      if (cadFeat.properties?.refLabel) {
        editGeomState.cadastreRefsAdded.push(cadFeat.properties.refLabel);
      }
      showToast(`Parcelle ${refLabel} ajoutée aux limites de l’îlot.`, 'success', 2600);
    }

    const nextPolys = geojsonToEditablePolygonsLatLngs(updatedGeom);
    if (nextPolys.length > 0) {
      editGeomState.polygonsLatLngs = nextPolys;
      rebuildEditableGeometryHandles();
      updateFloatingEditBarReadout();
    }
  } catch (err) {
    console.error('Erreur modification cadastre sur îlot :', err);
    setMapStatusPill('');
    showToast('Erreur lors de la mise à jour géométrique cadastrale.', 'error');
  }
}

window.startRedrawInEditGeom = async function startRedrawInEditGeom() {
  if (!editGeomState || !selectionLayerGroup) return;

  const confirmed = await confirmDialog({
    title: 'Retracer entièrement cet îlot ?',
    message: "Attention, vous allez effacer les sommets actuels.\nVous pourrez retrouver le tracé initial tant que vous cliquez sur « Annuler ».",
    confirmText: 'Effacer et retracer',
    danger: true
  });
  if (!confirmed || !editGeomState) return;

  editGeomState.rpgMode = false;
  editGeomState.cadastreMode = false;
  setVertexEraserVisualState(false);
  editGeomState.redrawMode = true;
  selectionLayerGroup.clearLayers();
  drawVertices = [];
  drawVertexMarkers = [];
  drawDraftLine = null;
  drawDraftPolygon = null;
  if (map) map.getContainer().style.cursor = 'crosshair';
  updateFloatingEditBarReadout();
  showToast('Cliquez les nouveaux sommets de l’îlot sur la carte (double-clic pour terminer).', 'info', 3800);
};

function applyRedrawToEditGeom() {
  if (!editGeomState || drawVertices.length < 3) return;
  const ring = drawVertices.map((ll) => [ll.lng, ll.lat]);
  ring.push([drawVertices[0].lng, drawVertices[0].lat]);
  const simplified = simplifyParcelGeometry({ type: 'Polygon', coordinates: [ring] });
  const nextPolys = geojsonToEditablePolygonsLatLngs(simplified);

  editGeomState.redrawMode = false;
  drawVertices = [];
  drawVertexMarkers = [];
  drawDraftLine = null;
  drawDraftPolygon = null;

  if (nextPolys.length > 0) editGeomState.polygonsLatLngs = nextPolys;
  rebuildEditableGeometryHandles();
  updateFloatingEditBarReadout();
}

window.cancelGeometryEdit = function cancelGeometryEdit() {
  setVertexEraserVisualState(false);
  editingIlotId = null;
  editGeomState = null;
  drawVertices = [];
  drawVertexMarkers = [];
  drawDraftLine = null;
  drawDraftPolygon = null;
  selectionLayerGroup?.clearLayers();
  floatingEditBarEl?.classList.add('hidden');

  if (currentTool === 'edit_geom') currentTool = null;
  if (isAdmin()) {
    setAdminTool(null);
  } else {
    if (map) map.getContainer().style.cursor = '';
    syncInteractivePanesPointerEvents();
  }
  renderCadastreSelectionLayers();
  renderParcelsOnMapAndList();
};

window.saveGeometryEdit = async function saveGeometryEdit() {
  if (!editGeomState) return;
  if (editGeomState.redrawMode) {
    if (drawVertices.length >= 3) {
      applyRedrawToEditGeom();
    } else {
      showToast('Terminez d’abord le nouveau tracé (minimum 3 sommets) ou cliquez sur Annuler.', 'warning');
      return;
    }
  }

  const parcel = parcelsById.get(editGeomState.parcelId) || adherentOwnParcels.find((x) => x.id === editGeomState.parcelId);
  if (!parcel) {
    window.cancelGeometryEdit();
    return;
  }
  if (!canUserEditParcel(parcel)) {
    showToast('Droits insuffisants pour enregistrer ces limites.', 'error');
    return;
  }

  const rawGeo = editablePolygonsLatLngsToGeojson(editGeomState.polygonsLatLngs);
  const simplified = simplifyParcelGeometry(rawGeo);
  if (!simplified || !isValidPolygonGeometry(simplified)) {
    showToast('La géométrie modifiée est invalide.', 'error');
    return;
  }

  const previousStatus = parcel.status;
  const newAreaHa = parcel.status === 'interdiction' ? 0 : computeGeojsonAreaHa(simplified);
  const addedRefs = editGeomState.cadastreRefsAdded || [];
  let mergedCadRef = parcel.cadastreRef || '';
  if (addedRefs.length > 0) {
    const existingSet = new Set(mergedCadRef.split('·').map((s) => s.trim()).filter(Boolean));
    addedRefs.forEach((r) => existingSet.add(r));
    mergedCadRef = Array.from(existingSet).join(' · ');
  }

  const updatedParcel = {
    ...parcel,
    geometry: simplified,
    surfaceHa: newAreaHa,
    cadastreRef: mergedCadRef,
    culture: parcel.culture || editGeomState.rpgCultureDetected || ''
  };

  const adhEditing = !canAdminProject(parcel.projet_slug || getActiveProjectSlug());
  const wasValidatedOrOperational = ['adhesion_validee', 'operationnel'].includes(previousStatus);

  if (adhEditing) {
    updatedParcel.status = 'demande_adhesion';
    updatedParcel.family = 'adhesion';
    updatedParcel.dateStr = todayDateStr();
  }

  const originalGeomBeforeEdit = editGeomState?.originalGeom
    ? JSON.parse(JSON.stringify(editGeomState.originalGeom))
    : null;

  setMapStatusPill('Enregistrement des nouvelles limites…', true);
  const ok = await syncParcelToCloud(
    updatedParcel,
    updatedParcel.family === 'adhesion' ? (updatedParcel.applicant || (adhEditing ? buildProfilContactFallback() : null)) : null
  );

  if (ok && parcel.family === 'adhesion' && originalGeomBeforeEdit && typeof maybeReturnRemovedPieceToProspection === 'function') {
    await maybeReturnRemovedPieceToProspection(originalGeomBeforeEdit, simplified, parcel);
  }
  setMapStatusPill('');

  if (!ok) return;

  if (adhEditing && wasValidatedOrOperational) {
    showToast(
      "Limites enregistrées : votre îlot est repassé en « Demande d'adhésion » pour validation par l'équipe.",
      'warning',
      5200
    );
  } else {
    showToast(`Nouvelles limites enregistrées (${formatHa(newAreaHa)}).`, 'success');
  }

  window.cancelGeometryEdit();
  await fetchParcelsFromCloud(true);
};

// =========================================================================
// 7. OUTIL CISEAUX : DÉCOUPE D'UN POLYGONE EN NOUVEL ÎLOT (`cutout_split`)
// =========================================================================
function ensureFloatingCutoutBar() {
  if (floatingCutoutBarEl) return floatingCutoutBarEl;
  const wrapper = document.getElementById('map-wrapper');
  if (!wrapper) return null;

  const bar = document.createElement('div');
  bar.id = 'floating-cutout-bar';
  bar.className = 'hidden absolute bottom-6 left-1/2 -translate-x-1/2 z-[1150] bg-slate-900/95 backdrop-blur-md text-white px-3.5 py-2.5 rounded-2xl border border-indigo-500/60 shadow-2xl flex flex-wrap items-center gap-2 max-w-[95vw]';
  bar.innerHTML = `
    <div class="flex items-center gap-2 pr-2 border-r border-slate-700">
      <i class="fa-solid fa-scissors text-indigo-400"></i>
      <div class="leading-tight">
        <p class="text-[11px] font-extrabold text-white">Découper une zone en nouvel îlot</p>
        <p id="floating-cutout-readout" class="text-[10px] font-mono text-indigo-300">Cliquez au moins 3 sommets dans l’îlot…</p>
      </div>
    </div>

    <button type="button" data-cutout-bar-action="undo"
      class="px-2.5 py-1.5 rounded-xl border border-slate-600 bg-slate-800 hover:bg-slate-700 text-[11px] font-semibold text-slate-200 transition">
      <i class="fa-solid fa-rotate-left mr-1"></i>Dernier point
    </button>

    <button type="button" data-cutout-bar-action="finish"
      class="px-3 py-1.5 rounded-xl bg-indigo-500 hover:bg-indigo-400 text-white text-xs font-extrabold flex items-center gap-1.5 shadow-sm transition">
      <i class="fa-solid fa-check"></i>
      <span>Extraire en nouvel îlot</span>
    </button>

    <button type="button" data-cutout-bar-action="cancel"
      class="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-red-600 text-slate-300 hover:text-white text-[11px] font-semibold transition">
      Annuler
    </button>
  `;

  L.DomEvent.disableClickPropagation(bar);
  bar.addEventListener('click', (ev) => {
    const btn = ev.target?.closest?.('[data-cutout-bar-action]');
    if (!btn) return;
    ev.preventDefault();
    ev.stopPropagation();
    const act = btn.getAttribute('data-cutout-bar-action');
    if (act === 'undo') undoLastDrawVertex();
    else if (act === 'finish') window.finishCutoutSplitParcel();
    else if (act === 'cancel') window.cancelCutoutSplit();
  });

  wrapper.appendChild(bar);
  floatingCutoutBarEl = bar;
  return bar;
}

function updateFloatingCutoutBarReadout() {
  const el = document.getElementById('floating-cutout-readout');
  if (!el || currentTool !== 'cutout_split') return;
  if (drawVertices.length >= 3) {
    const { ha } = computeLatLngPolygonAreaHa(drawVertices);
    el.textContent = `Zone tracée : ${formatHa(ha)} (double-clic ou « Extraire » pour détacher)`;
  } else {
    el.textContent = `Tracez le polygone à détacher (${drawVertices.length}/3 sommets min.)…`;
  }
}

window.startCutoutSplitParcel = function startCutoutSplitParcel(parcelId) {
  const parcel = parcelsById.get(parcelId) || adherentOwnParcels.find((x) => x.id === parcelId);
  if (!parcel?.geometry) {
    showToast('Îlot introuvable pour la découpe.', 'error');
    return;
  }
  if (!canUserEditParcel(parcel)) {
    showToast('Droits insuffisants ou projet clôturé.', 'warning');
    return;
  }

  closeModal('modal-ilot');
  map?.closePopup();
  if (measureMode !== null) setMeasureMode(null);
  if (currentTool === 'edit_geom') window.cancelGeometryEdit();

  cutoutParentId = parcel.id;
  drawVertices = [];
  drawVertexMarkers = [];
  drawDraftLine = null;
  drawDraftPolygon = null;

  if (isAdmin()) {
    setAdminTool('cutout_split');
  } else {
    currentTool = 'cutout_split';
    if (map) map.getContainer().style.cursor = 'crosshair';
    syncInteractivePanesPointerEvents();
  }

  selectionLayerGroup?.clearLayers();

  const parentOutline = L.geoJSON(turf.feature(parcel.geometry), {
    pane: 'selectionPane',
    interactive: false,
    style: {
      color: '#f59e0b',
      weight: 3,
      dashArray: '7, 5',
      fillColor: '#f59e0b',
      fillOpacity: 0.10
    }
  }).addTo(selectionLayerGroup);

  const b = parentOutline.getBounds();
  if (b.isValid()) map.fitBounds(b, { maxZoom: 18, padding: [60, 60] });

  const bar = ensureFloatingCutoutBar();
  bar?.classList.remove('hidden');
  updateFloatingCutoutBarReadout();
  closeMobileSidebar();

  showToast(
    'Tracez un polygone dans l’îlot : cette surface sera soustraite de l’îlot et enregistrée comme nouvel îlot.',
    'info',
    4800
  );
};

window.cancelCutoutSplit = function cancelCutoutSplit() {
  cutoutParentId = null;
  drawVertices = [];
  drawVertexMarkers = [];
  drawDraftLine = null;
  drawDraftPolygon = null;
  selectionLayerGroup?.clearLayers();
  floatingCutoutBarEl?.classList.add('hidden');

  if (currentTool === 'cutout_split') currentTool = null;
  if (isAdmin()) {
    setAdminTool(null);
  } else {
    if (map) map.getContainer().style.cursor = '';
    syncInteractivePanesPointerEvents();
  }
  renderCadastreSelectionLayers();
  renderParcelsOnMapAndList();
};

window.finishCutoutSplitParcel = async function finishCutoutSplitParcel() {
  if (currentTool !== 'cutout_split' || !cutoutParentId) return;
  if (drawVertices.length < 3) {
    showToast('Cliquez au moins 3 sommets pour définir le polygone à détacher.', 'warning');
    return;
  }

  const parentParcel = parcelsById.get(cutoutParentId) || adherentOwnParcels.find((x) => x.id === cutoutParentId);
  if (!parentParcel?.geometry) {
    window.cancelCutoutSplit();
    return;
  }

  try {
    const ring = drawVertices.map((ll) => [Number(ll.lng), Number(ll.lat)]);
    ring.push([ring[0][0], ring[0][1]]);
    const drawnPoly = turf.polygon([ring]);
    const parentFeat = turf.feature(parentParcel.geometry);

    let detachedFeat = null;
    try {
      detachedFeat = turf.intersect(parentFeat, drawnPoly);
    } catch (_) {
      detachedFeat = drawnPoly;
    }

    const cleanDetached = safeCleanDiffGeom(detachedFeat, false);
    if (!cleanDetached || computeGeojsonAreaHa(cleanDetached) < 0.002) {
      showToast("Le polygone tracé ne recouvre pas l'îlot sélectionné.", 'warning');
      return;
    }

    const remainingFeat = turf.difference(parentFeat, drawnPoly);
    const cleanRemaining = safeCleanDiffGeom(remainingFeat, false);
    if (!cleanRemaining || computeGeojsonAreaHa(cleanRemaining) < 0.002) {
      showToast("La découpe enlèverait la totalité de l'îlot. Tracez une zone plus petite à détacher.", 'warning');
      return;
    }

    const remainingGeom = simplifyParcelGeometry(cleanRemaining);
    const detachedGeom = simplifyParcelGeometry(cleanDetached);
    const remainingHa = parentParcel.status === 'interdiction' ? 0 : computeGeojsonAreaHa(remainingGeom);
    const detachedHa = computeGeojsonAreaHa(detachedGeom);

    const adhEditing = !canAdminProject(parentParcel.projet_slug || getActiveProjectSlug());

    const updatedParent = {
      ...parentParcel,
      geometry: remainingGeom,
      surfaceHa: remainingHa
    };
    if (adhEditing) {
      updatedParent.status = 'demande_adhesion';
      updatedParent.family = 'adhesion';
      updatedParent.dateStr = todayDateStr();
    }

    const newStatus = adhEditing
      ? 'demande_adhesion'
      : (parentParcel.family === 'adhesion' ? 'demande_adhesion' : 'a_verifier');
    const newFamily = getStatusFamily(newStatus);

    const newDetachedParcel = {
      id: generateParcelId(newFamily === 'adhesion' ? 'adh' : 'ilot'),
      projet_slug: parentParcel.projet_slug || activeProject?.slug || 'autoroute-pluie',
      user_id: parentParcel.user_id || (adhEditing ? currentUser?.id : null),
      isOwner: Boolean(parentParcel.isOwner || adhEditing),
      deleted: false,
      status: newStatus,
      family: newFamily,
      name: newFamily === 'adhesion'
        ? (parentParcel.name || todayDateStr())
        : (parentParcel.name && parentParcel.name !== '.' ? `${parentParcel.name} (découpe)` : '.'),
      dateStr: todayDateStr(),
      commune: parentParcel.commune || '',
      cadastreRef: '',
      surfaceHa: detachedHa,
      culture: parentParcel.culture || '',
      note: parentParcel.note ? `Découpé depuis ${parentParcel.commune || 'îlot'} — ${parentParcel.note}` : '',
      checklist: { ...(parentParcel.checklist || { acces: false, obstacle: false, aero: false }) },
      applicant: newFamily === 'adhesion' ? (parentParcel.applicant || (adhEditing ? buildProfilContactFallback() : null)) : null,
      geometry: detachedGeom
    };

    setMapStatusPill('Enregistrement de la découpe et création du nouvel îlot…', true);
    const parentContact = updatedParent.family === 'adhesion'
      ? (updatedParent.applicant || (adhEditing ? buildProfilContactFallback() : null))
      : null;

    const okParent = await syncParcelToCloud(updatedParent, parentContact);
    if (!okParent) {
      setMapStatusPill('');
      return;
    }
    const okChild = await syncParcelToCloud(newDetachedParcel, newDetachedParcel.applicant);
    setMapStatusPill('');

    if (!okChild) return;

    window.cancelCutoutSplit();
    await fetchParcelsFromCloud(true);

    showToast(
      `Découpe effectuée : îlot d'origine réduit à ${formatHa(remainingHa)} et nouvel îlot de ${formatHa(detachedHa)} créé.`,
      'success',
      5000
    );

    const createdInStore = parcelsById.get(newDetachedParcel.id) || newDetachedParcel;
    openIlotModalWithObject(createdInStore);
  } catch (err) {
    console.error('Erreur lors de la découpe de l’îlot :', err);
    setMapStatusPill('');
    showToast('Impossible de découper ce polygone (vérifiez que les traits ne se croisent pas).', 'error');
  }
};

// =========================================================================
// 8. RENDU 3 PANES, VUE NATIONALE MASTER (POINTS EMPILÉS 1→7), CONTRÔLES
//    INDIVIDUELS ZONES ROUGES, POPUPS & LISTE PAR COMMUNES
// =========================================================================

// Correctif A10 : propriété strictement déduite de user_id (jamais de l'e-mail libre)
function getParcelDisplayInfo(p) {
  const cfg = STATUS_CONFIG[p.status] || STATUS_CONFIG.a_verifier;
  const isAdhesion = p.family === 'adhesion';
  const pSlug = p.projet_slug || getActiveProjectSlug();
  const admin = canAdminProject(pSlug);

  const owner = Boolean(
    currentUser && (
      (p.user_id && p.user_id === currentUser.id) ||
      (p.isNewDraft && p.isOwner)
    )
  );

  const canSeePii = admin || owner;
  const canEdit = canUserEditParcel(p);

  const applicantName = p.applicant
    ? (([p.applicant.prenom, p.applicant.nom].filter(Boolean).join(' ').trim()) || p.applicant.name || '')
    : '';
  const ownFallbackName = owner
    ? ([currentProfil?.prenom, currentProfil?.nom].filter(Boolean).join(' ').trim())
    : '';

  let title = '';
  if (isAdhesion) {
    if (admin) {
      title = applicantName || (p.name && p.name !== p.dateStr ? p.name : '') || p.dateStr || "Demande d'adhésion";
    } else if (owner) {
      title = applicantName || ownFallbackName || (p.name && p.name !== p.dateStr ? p.name : '') || p.dateStr;
    } else {
      title = p.dateStr || '—';
    }
  } else {
    title = p.name && p.name !== '.'
      ? p.name
      : (p.commune ? `Prospection · ${p.commune}` : 'Prospection');
  }

  const showDateSubtitle = !(isAdhesion && !canSeePii && title === p.dateStr);

  return {
    title,
    dateStr: p.dateStr || '',
    showDateSubtitle,
    canSeePii,
    canEdit,
    isOwner: owner,
    isAdhesion,
    statusConfig: cfg
  };
}

function matchesMultiCriteriaQuery(haystackNorm, rawQuery) {
  const q = normalizeSearchText(rawQuery);
  if (!q) return true;

  const orBranches = q.split(/\s*,\s*|\s+ou\s+/i).map((b) => b.trim()).filter(Boolean);
  if (orBranches.length === 0) return true;

  return orBranches.some((branch) => {
    const tokens = branch.split(/\s+/).filter(Boolean);
    return tokens.every((tok) => {
      if ((tok.startsWith('-') || tok.startsWith('!')) && tok.length > 1) {
        return !haystackNorm.includes(tok.slice(1));
      }
      const positive = tok.startsWith('+') && tok.length > 1 ? tok.slice(1) : tok;
      return haystackNorm.includes(positive);
    });
  });
}

function refreshDynamicAdminSubfilters() {
  const comSelect = document.getElementById('ilot-commune-filter');
  const cultSelect = document.getElementById('ilot-culture-filter');
  if (!comSelect || !cultSelect) return;

  const useNatOverview = Boolean(
    isNationalMasterView &&
    Array.isArray(nationalOverviewPoints) &&
    nationalOverviewPoints.length > 0 &&
    (!map || map.getZoom() < NATIONAL_VIEW_POLYGON_MIN_ZOOM)
  );

  const comCounts = new Map();
  const cultCounts = new Map();
  const emptyCultLabel = isForetTheme() ? 'Sans peuplement' : 'Sans culture RPG';

  let totalItems = 0;
  if (useNatOverview) {
    nationalOverviewPoints.forEach((pt) => {
      totalItems += 1;
      const c = pt.commune || 'Non renseignée';
      comCounts.set(c, (comCounts.get(c) || 0) + 1);
    });
  } else {
    const baseList = parcels.filter((p) => (uiState.showTrash ? p.deleted : (!p.deleted && !isNotamParcelExpiredClient(p))));
    totalItems = baseList.length;
    baseList.forEach((p) => {
      const c = p.commune || 'Non renseignée';
      comCounts.set(c, (comCounts.get(c) || 0) + 1);
      const cu = p.culture || emptyCultLabel;
      cultCounts.set(cu, (cultCounts.get(cu) || 0) + 1);
    });
  }

  const prevCom = uiState.communeFilter || 'all';
  const prevCult = uiState.cultureFilter || 'all';

  const sortedComs = Array.from(comCounts.entries()).sort((a, b) => a[0].localeCompare(b[0], 'fr'));
  comSelect.innerHTML = `<option value="all">Toutes communes (${totalItems})</option>` +
    sortedComs.map(([name, n]) => `<option value="${escapeHtml(name)}">${escapeHtml(name)} (${n})</option>`).join('');
  comSelect.value = comCounts.has(prevCom) ? prevCom : 'all';
  uiState.communeFilter = comSelect.value;

  const allCultTitle = isForetTheme() ? 'Toutes essences' : 'Toutes cultures';
  const sortedCults = Array.from(cultCounts.entries()).sort((a, b) => a[0].localeCompare(b[0], 'fr'));
  cultSelect.innerHTML = `<option value="all">${allCultTitle} (${totalItems})</option>` +
    sortedCults.map(([name, n]) => `<option value="${escapeHtml(name)}">${escapeHtml(name)} (${n})</option>`).join('');
  cultSelect.value = cultCounts.has(prevCult) ? prevCult : 'all';
  uiState.cultureFilter = cultSelect.value;
}

function filterParcelsForDisplay() {
  const rawQuery = uiState.searchQuery.trim();
  const statusFilter = uiState.statusFilter;
  const comFilter = isAdmin() ? (uiState.communeFilter || 'all') : 'all';
  const cultFilter = isAdmin() ? (uiState.cultureFilter || 'all') : 'all';
  const activeSlug = getActiveProjectSlug();
  const emptyCultLabel = isForetTheme() ? 'Sans peuplement' : 'Sans culture RPG';

  return parcels.filter((p) => {
    if (!p) return false;
    if (activeSlug && p.projet_slug && p.projet_slug !== activeSlug) return false;
    if (p.status === 'interdiction' && !canAdminProject(p.projet_slug || activeSlug)) return false;
    if (!p.deleted && isNotamParcelExpiredClient(p)) return false;

    const disp = getParcelDisplayInfo(p);

    if (uiState.showTrash) {
      if (!p.deleted) return false;
      if (!isAdmin() && !disp.isOwner) return false;
    } else if (p.deleted) {
      return false;
    }

    if (statusFilter === 'family:prospection' && p.family !== 'prospection') return false;
    if (statusFilter === 'family:adhesion' && p.family !== 'adhesion') return false;
    if (statusFilter === 'mine') {
      if (!currentUser || !disp.isOwner) return false;
    } else if (
      statusFilter !== 'all' &&
      statusFilter !== 'family:prospection' &&
      statusFilter !== 'family:adhesion' &&
      p.status !== statusFilter
    ) {
      return false;
    }

    if (comFilter !== 'all' && (p.commune || 'Non renseignée') !== comFilter) return false;
    if (cultFilter !== 'all' && (p.culture || emptyCultLabel) !== cultFilter) return false;

    if (!rawQuery) return true;

    const searchableParts = [
      disp.title,
      p.dateStr,
      p.commune,
      p.cadastreRef,
      p.culture,
      disp.statusConfig.label
    ];

    if (disp.canSeePii) {
      searchableParts.push(
        p.note,
        p.applicant?.prenom,
        p.applicant?.nom,
        p.applicant?.name,
        p.applicant?.exploitation,
        p.applicant?.phone,
        p.applicant?.email
      );
    }

    const haystack = normalizeSearchText(searchableParts.filter(Boolean).join(' '));
    return matchesMultiCriteriaQuery(haystack, rawQuery);
  });
}

function updateFilteredSurfaceBoxUI(filteredList) {
  const countEl = document.getElementById('filtered-surface-count');
  const haEl = document.getElementById('filtered-surface-ha');
  const labelEl = document.getElementById('filtered-surface-label');
  if (!countEl || !haEl) return;

  const countable = (filteredList || []).filter((p) => p && p.status !== 'interdiction');
  const count = countable.length;
  const sumHa = countable.reduce((acc, p) => acc + (Number(p.surfaceHa ?? p.surface_ha) || 0), 0);

  let filterLabel = 'Résultat du filtre';
  if (uiState.statusFilter && uiState.statusFilter !== 'all') {
    if (uiState.statusFilter === 'family:prospection') filterLabel = 'Résultat Prospection';
    else if (uiState.statusFilter === 'family:adhesion') filterLabel = 'Résultat Adhésion';
    else if (uiState.statusFilter === 'mine') filterLabel = 'Résultat Mes îlots';
    else if (STATUS_CONFIG[uiState.statusFilter]) filterLabel = STATUS_CONFIG[uiState.statusFilter].label;
  }
  if (labelEl) labelEl.textContent = filterLabel;
  countEl.textContent = `${count} îlot${count > 1 ? 's' : ''}`;
  haEl.textContent = formatHa(sumHa);
}

// Correctifs A1 & A13 : zéro onclick inline + tel: et mailto: strictement encodés
function buildParcelPopupHtml(p) {
  const disp = getParcelDisplayInfo(p);
  const cfg = disp.statusConfig;
  const gps = buildParcelGpsInfo(p.geometry, p.projet_slug);
  const projObj = projectsBySlug.get(p.projet_slug) || activeProject;
  const cultLabel = (projObj?.theme === 'foret') ? 'Forêt' : 'RPG';
  const safeId = escapeHtml(p.id);

  const gmapsBtnHtml = gps.googleMapsLink
    ? `<a href="${escapeHtml(gps.googleMapsLink)}" target="_blank" rel="noopener noreferrer"
        title="Ouvrir la position GPS dans Google Maps"
        class="btn-gmaps-target px-2 py-0.5 shrink-0">
        <i class="fa-solid fa-location-crosshairs text-sky-600 text-[11px]"></i>
        <span>Maps</span>
      </a>`
    : '';

  const nationalProjBadge = isNationalMasterView && projObj
    ? `<p class="text-[10px] font-bold text-indigo-700 bg-indigo-50 border border-indigo-200 rounded px-1.5 py-0.5 inline-block">${escapeHtml(projObj.nom)}</p>`
    : '';

  let applicantSectionHtml = '';
  if (disp.isAdhesion && disp.canSeePii && p.applicant) {
    const appName = [p.applicant.prenom, p.applicant.nom].filter(Boolean).join(' ').trim() || p.applicant.name || '—';
    const safeTelHref = sanitizeTelHref(p.applicant.phone);
    const safeMailHref = sanitizeMailtoHref(p.applicant.email);
    const phoneLine = p.applicant.phone
      ? (safeTelHref
        ? `<p class="text-emerald-900"><i class="fa-solid fa-phone text-[10px] mr-1 opacity-75"></i><a href="${escapeHtml(safeTelHref)}" class="underline font-semibold">${escapeHtml(p.applicant.phone)}</a></p>`
        : `<p class="text-emerald-900"><i class="fa-solid fa-phone text-[10px] mr-1 opacity-75"></i>${escapeHtml(p.applicant.phone)}</p>`)
      : '';
    const emailLine = p.applicant.email
      ? (safeMailHref && !isTestEmail(p.applicant.email)
        ? `<p class="text-emerald-900 truncate"><i class="fa-solid fa-envelope text-[10px] mr-1 opacity-75"></i><a href="${escapeHtml(safeMailHref)}" class="underline">${escapeHtml(p.applicant.email)}</a></p>`
        : `<p class="text-emerald-900 truncate"><i class="fa-solid fa-envelope text-[10px] mr-1 opacity-75"></i><span>${escapeHtml(p.applicant.email)}</span></p>`)
      : '';

    applicantSectionHtml = `
      <div class="rounded-lg bg-emerald-50 border border-emerald-200 p-2 space-y-0.5 text-[11px]">
        <p class="font-bold text-emerald-950 flex items-center gap-1.5">
          <i class="fa-solid fa-user-check text-emerald-600"></i>
          <span>${escapeHtml(appName)}</span>
        </p>
        ${p.applicant.exploitation ? `<p class="text-emerald-900"><i class="fa-solid fa-warehouse text-[10px] mr-1 opacity-75"></i>${escapeHtml(p.applicant.exploitation)}</p>` : ''}
        ${phoneLine}
        ${emailLine}
      </div>
    `;
  }

  const checklistBadges = [];
  if (p.checklist?.acces) checklistBadges.push('<span class="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold">Accès OK</span>');
  if (p.checklist?.obstacle) checklistBadges.push('<span class="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-semibold">Obstacle</span>');
  if (p.checklist?.aero) checklistBadges.push('<span class="px-1.5 py-0.5 rounded bg-sky-50 text-sky-800 border border-sky-200 text-[10px] font-semibold">Carte aéro</span>');

  let actionsHtml = '';
  if (p.deleted && disp.canEdit) {
    actionsHtml = `
      <div class="grid grid-cols-2 gap-1.5 pt-2 border-t border-slate-100">
        <button type="button" data-parcel-action="restore" data-parcel-id="${safeId}"
          class="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold transition">
          <i class="fa-solid fa-trash-arrow-up mr-1"></i>Restaurer
        </button>
        <button type="button" data-parcel-action="hard-delete" data-parcel-id="${safeId}"
          class="px-2.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-white text-[11px] font-bold transition">
          Supprimer
        </button>
      </div>
    `;
  } else if (disp.canEdit) {
    const canAdminThis = canAdminProject(p.projet_slug || getActiveProjectSlug());
    const canEmailConfirm = canAdminThis && disp.isAdhesion && p.applicant?.email && !isTestEmail(p.applicant.email);
    const emailBtn = canEmailConfirm
      ? `
        <button type="button" data-parcel-action="confirm-email" data-parcel-id="${safeId}"
          class="col-span-3 px-2.5 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-600 text-white text-[11px] font-bold flex items-center justify-center gap-1.5 transition">
          <i class="fa-solid fa-envelope-circle-check"></i>
          <span>Confirmer par e-mail à l'adhérent</span>
        </button>
      `
      : '';

    actionsHtml = `
      <div class="grid grid-cols-3 gap-1.5 pt-2 border-t border-slate-100">
        <button type="button" data-parcel-action="open-modal" data-parcel-id="${safeId}"
          class="px-2 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-bold flex items-center justify-center gap-1 transition">
          <i class="fa-solid fa-pen-to-square"></i>
          <span>Fiche</span>
        </button>
        <button type="button" data-parcel-action="edit-geom" data-parcel-id="${safeId}"
          class="px-2 py-1.5 rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-800 text-[11px] font-bold flex items-center justify-center gap-1 transition">
          <i class="fa-solid fa-vector-square text-amber-600"></i>
          <span>Limites</span>
        </button>
        <button type="button" data-parcel-action="cutout-split" data-parcel-id="${safeId}"
          title="Découper une partie en nouvel îlot"
          class="px-2 py-1.5 rounded-lg border border-indigo-200 bg-indigo-50 hover:bg-indigo-600 text-indigo-800 hover:text-white text-[11px] font-bold flex items-center justify-center gap-1 transition">
          <i class="fa-solid fa-scissors"></i>
          <span>Découper</span>
        </button>
        ${emailBtn}
      </div>
    `;
  } else if (isAdherent() && canDeclareOnActiveProject() && !adherentSelectionEnabled && isDeclarableProspectionParcel(p)) {
    actionsHtml = `
      <div class="pt-2 border-t border-slate-100">
        <button type="button" data-parcel-action="declare-prosp" data-parcel-id="${safeId}"
          class="btn-popup-adh-declare w-full py-2 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold shadow-sm flex items-center justify-center gap-1.5 transition">
          <i class="fa-solid fa-file-signature"></i>
          <span>Déclarer</span>
        </button>
      </div>
    `;
  }

  const surfDisplay = p.status === 'interdiction' ? 'Zone UAS' : formatHa(p.surfaceHa);

  const bodyHtml = `
    <div class="p-3 space-y-2 text-xs text-slate-700">
      ${nationalProjBadge}
      <div class="flex items-center justify-between gap-2">
        <span class="px-2 py-0.5 rounded-full border text-[10px] font-bold ${cfg.badgeBg}">
          ${escapeHtml(cfg.label)}
        </span>
        <div class="flex items-center gap-1.5">
          <span class="font-extrabold text-slate-900 text-xs">${escapeHtml(surfDisplay)}</span>
          ${gmapsBtnHtml}
        </div>
      </div>

      <div class="space-y-0.5 text-[11px]">
        ${p.commune ? `<p><span class="text-slate-400">Commune :</span> <strong class="text-slate-800">${escapeHtml(p.commune)}</strong></p>` : ''}
        ${p.cadastreRef ? `<p class="font-mono text-[10px] text-slate-600 break-words">Réf. : ${escapeHtml(p.cadastreRef)}</p>` : ''}
        ${p.culture ? `<p><span class="text-slate-400">${escapeHtml(cultLabel)} :</span> <strong class="text-teal-800">${escapeHtml(p.culture)}</strong></p>` : ''}
        <p><span class="text-slate-400">Date :</span> <span class="font-mono font-semibold text-slate-700">${escapeHtml(p.dateStr)}</span></p>
      </div>

      ${applicantSectionHtml}
      ${checklistBadges.length > 0 && disp.canSeePii ? `<div class="flex flex-wrap gap-1">${checklistBadges.join('')}</div>` : ''}
      ${p.note && disp.canSeePii ? `<p class="text-[11px] text-slate-600 bg-slate-50 border border-slate-200 rounded-lg p-2 whitespace-pre-line">${escapeHtml(p.note)}</p>` : ''}
      ${actionsHtml}
    </div>
  `;

  const titleBadge = disp.isOwner && !isAdmin()
    ? '<span class="px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[9px] uppercase shrink-0">Mon îlot</span>'
    : `<span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:${cfg.color}"></span>`;

  return buildDraggablePopupHtml(
    `${titleBadge}<span class="truncate">${escapeHtml(disp.title)}</span>`,
    bodyHtml
  );
}

function updateBatchBarUI() {
  const bar = document.getElementById('admin-batch-bar');
  const countEl = document.getElementById('batch-selected-count');
  const btnToggle = document.getElementById('btn-toggle-batch-mode');
  if (bar) bar.classList.toggle('hidden', !(isAdmin() && batchSelectMode));
  if (countEl) countEl.textContent = String(batchSelectedIds.size);
  if (btnToggle) {
    btnToggle.classList.toggle('bg-slate-900', batchSelectMode);
    btnToggle.classList.toggle('text-white', batchSelectMode);
    btnToggle.classList.toggle('bg-white', !batchSelectMode);
  }
}

window.toggleBatchParcelId = function toggleBatchParcelId(parcelId) {
  if (!isAdmin() || !isValidSafeParcelId(parcelId)) return;
  if (batchSelectedIds.has(parcelId)) batchSelectedIds.delete(parcelId);
  else batchSelectedIds.add(parcelId);
  updateBatchBarUI();
  renderParcelsOnMapAndList();
};

// --- Pilotage individuel (case d'activation & curseur d'intensité) d'une parcelle Zone rouge ---
function applySingleRedZoneVisibilityFromCard(parcelId, visible, cardEl = null) {
  if (!isAdmin() || !isValidSafeParcelId(parcelId)) return;
  const vis = Boolean(visible);
  const nextPref = setRedZoneParcelPref(parcelId, { visible: vis });
  if (!nextPref) return;

  const geoLayer = redZoneLayersById.get(parcelId);

  if (vis) {
    // Si la barre globale Drone était décochée, on rallume le groupe sans réactiver les autres zones rouges décochées
    if (!familyLayersState.interdictionVisible) {
      familyLayersState.interdictionVisible = true;
      const masterChk = document.getElementById('layer-toggle-interdiction');
      if (masterChk) masterChk.checked = true;
      if (interdictionLayerGroup && map && !map.hasLayer(interdictionLayerGroup)) {
        map.addLayer(interdictionLayerGroup);
      }
      if (typeof saveCurrentProfilePreferences === 'function') {
        saveCurrentProfilePreferences();
      }
    }

    if (geoLayer && interdictionLayerGroup) {
      if (!interdictionLayerGroup.hasLayer(geoLayer)) {
        interdictionLayerGroup.addLayer(geoLayer);
      }
      if (typeof geoLayer.setStyle === 'function') {
        geoLayer.setStyle({ fillOpacity: nextPref.opacity });
      }
      if (typeof geoLayer.eachLayer === 'function') {
        geoLayer.eachLayer((child) => {
          if (child._casdarBaseStyle) child._casdarBaseStyle.fillOpacity = nextPref.opacity;
        });
      }
    }
  } else if (geoLayer && interdictionLayerGroup && interdictionLayerGroup.hasLayer(geoLayer)) {
    interdictionLayerGroup.removeLayer(geoLayer);
  }

  if (cardEl) {
    const sl = cardEl.querySelector('input[data-redzone-opacity-id]');
    const vl = cardEl.querySelector('[data-redzone-opacity-val]');
    if (sl) {
      sl.disabled = !vis;
      sl.classList.toggle('opacity-40', !vis);
    }
    if (vl) {
      vl.classList.toggle('opacity-40', !vis);
    }
  }
}

function applySingleRedZoneOpacityFromCard(parcelId, pctValue, cardEl = null) {
  if (!isAdmin() || !isValidSafeParcelId(parcelId)) return;
  const pct = Math.max(0, Math.min(100, parseInt(pctValue, 10) || 0));
  const ratio = pct / 100;

  setRedZoneParcelPref(parcelId, { visible: true, opacity: ratio });

  if (!familyLayersState.interdictionVisible) {
    familyLayersState.interdictionVisible = true;
    const masterChk = document.getElementById('layer-toggle-interdiction');
    if (masterChk) masterChk.checked = true;
    if (interdictionLayerGroup && map && !map.hasLayer(interdictionLayerGroup)) {
      map.addLayer(interdictionLayerGroup);
    }
    if (typeof saveCurrentProfilePreferences === 'function') {
      saveCurrentProfilePreferences();
    }
  }

  const geoLayer = redZoneLayersById.get(parcelId);
  if (geoLayer && interdictionLayerGroup) {
    if (!interdictionLayerGroup.hasLayer(geoLayer)) {
      interdictionLayerGroup.addLayer(geoLayer);
    }
    if (typeof geoLayer.setStyle === 'function') {
      geoLayer.setStyle({ fillOpacity: ratio });
    }
    if (typeof geoLayer.eachLayer === 'function') {
      geoLayer.eachLayer((child) => {
        if (child._casdarBaseStyle) child._casdarBaseStyle.fillOpacity = ratio;
      });
    }
  }

  if (cardEl) {
    const chk = cardEl.querySelector('input[data-redzone-vis-chk]');
    const sl = cardEl.querySelector('input[data-redzone-opacity-id]');
    const vl = cardEl.querySelector('[data-redzone-opacity-val]');
    if (chk && !chk.checked) chk.checked = true;
    if (sl) {
      sl.disabled = false;
      sl.classList.remove('opacity-40');
    }
    if (vl) {
      vl.textContent = `${pct}%`;
      vl.classList.remove('opacity-40');
    }
  }
}

// --- Rendu Vue nationale Master en points colorés empilés 1→7 (zoom < 13) ---
function filterNationalOverviewPoints() {
  const rawQuery = uiState.searchQuery.trim();
  const statusFilter = uiState.statusFilter;
  const comFilter = uiState.communeFilter || 'all';

  return (nationalOverviewPoints || []).filter((pt) => {
    if (!pt || !Number.isFinite(Number(pt.center_lat)) || !Number.isFinite(Number(pt.center_lng))) return false;

    if (pt.status === 'interdiction' && !familyLayersState.interdictionVisible) return false;
    if (pt.family === 'adhesion' && !familyLayersState.adhesionVisible) return false;
    if (pt.family === 'prospection' && pt.status !== 'interdiction' && !familyLayersState.prospectionVisible) return false;

    if (statusFilter === 'family:prospection' && pt.family !== 'prospection') return false;
    if (statusFilter === 'family:adhesion' && pt.family !== 'adhesion') return false;
    if (
      statusFilter !== 'all' &&
      statusFilter !== 'family:prospection' &&
      statusFilter !== 'family:adhesion' &&
      statusFilter !== 'mine' &&
      pt.status !== statusFilter
    ) {
      return false;
    }

    if (comFilter !== 'all' && (pt.commune || 'Non renseignée') !== comFilter) return false;

    if (!rawQuery) return true;
    const projName = projectsBySlug.get(pt.projet_slug)?.nom || pt.projet_slug || '';
    const stLabel = STATUS_CONFIG[pt.status]?.label || pt.status || '';
    const haystack = normalizeSearchText(`${projName} ${pt.commune || ''} ${stLabel}`);
    return matchesMultiCriteriaQuery(haystack, rawQuery);
  });
}

function renderNationalOverviewPointsOnMap() {
  if (!nationalPointsLayerGroup || !map) return;
  nationalPointsLayerGroup.clearLayers();

  const filteredPts = filterNationalOverviewPoints();
  const z = map.getZoom();
  const dotRadius = z <= 6 ? 4.5 : (z <= 8 ? 5.5 : (z <= 10 ? 6.5 : 7.5));

  const visibleCountEl = document.getElementById('ilots-visible-count');
  if (visibleCountEl) {
    visibleCountEl.textContent = String(filteredPts.filter((x) => x.status !== 'interdiction').length);
  }
  updateFilteredSurfaceBoxUI(filteredPts);
  updateBatchBarUI();

  // Tri strict d'empilement sur le Canvas :
  // 1. À vérifier (dessous) -> 2. Validée -> 3. Écartée -> 4. Statut rouge ->
  // 5. Demande d'adhésion -> 6. Adhésion validée -> 7. Opérationnelle (tout au-dessus)
  const getDrawRank = (statusKey) => (typeof STATUS_DRAW_RANK === 'object' && STATUS_DRAW_RANK[statusKey])
    ? STATUS_DRAW_RANK[statusKey]
    : 0;
  const orderedPts = [...filteredPts].sort((a, b) => getDrawRank(a.status) - getDrawRank(b.status));

  orderedPts.forEach((pt) => {
    const cfg = STATUS_CONFIG[pt.status] || STATUS_CONFIG.a_verifier;
    const lat = Number(pt.center_lat);
    const lng = Number(pt.center_lng);
    const projObj = projectsBySlug.get(pt.projet_slug);
    const projName = projObj?.nom || pt.projet_slug || 'Projet';
    const surfLabel = pt.status === 'interdiction' ? 'Zone UAS' : formatHa(pt.surface_ha);

    const marker = L.circleMarker([lat, lng], {
      renderer: nationalCanvasRenderer || undefined,
      pane: 'nationalPointsPane',
      radius: dotRadius,
      color: '#ffffff',
      weight: 1.3,
      fillColor: cfg.color,
      fillOpacity: 0.92
    });

    marker.bindTooltip(
      `${escapeHtml(projName)} · ${escapeHtml(pt.commune || 'Îlot')} · ${escapeHtml(cfg.label)} (${escapeHtml(surfLabel)})`,
      { sticky: true, className: 'ilot-map-tooltip' }
    );

    marker.on('click', (ev) => {
      L.DomEvent.stopPropagation(ev);
      const gmapsUrl = `https://www.google.com/maps/search/?api=1&query=${lat.toFixed(6)},${lng.toFixed(6)}`;
      const popupHtml = buildDraggablePopupHtml(
        `<span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:${cfg.color}"></span><span class="truncate">${escapeHtml(projName)}</span>`,
        `
          <div class="p-3 space-y-2 text-xs text-slate-700">
            <div class="flex items-center justify-between gap-2">
              <span class="px-2 py-0.5 rounded-full border text-[10px] font-bold ${cfg.badgeBg}">${escapeHtml(cfg.label)}</span>
              <span class="font-extrabold text-slate-900">${escapeHtml(surfLabel)}</span>
            </div>
            ${pt.commune ? `<p class="text-[11px]"><span class="text-slate-400">Commune :</span> <strong>${escapeHtml(pt.commune)}</strong></p>` : ''}
            <div class="grid grid-cols-2 gap-1.5 pt-1 border-t border-slate-100">
              <button type="button" data-nat-action="zoom-point" data-lat="${lat.toFixed(6)}" data-lng="${lng.toFixed(6)}"
                class="px-2.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-[11px] font-bold transition">
                <i class="fa-solid fa-magnifying-glass-plus mr-1"></i>Voir polygone
              </button>
              <button type="button" data-nat-action="open-project" data-projet-slug="${escapeHtml(pt.projet_slug || '')}"
                class="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-bold transition">
                Ouvrir projet
              </button>
            </div>
            <a href="${escapeHtml(gmapsUrl)}" target="_blank" rel="noopener noreferrer" class="btn-gmaps-target w-full py-1 px-2">
              <i class="fa-solid fa-location-crosshairs text-sky-600 text-[10px]"></i><span>Google Maps</span>
            </a>
          </div>
        `
      );
      L.popup({ autoPan: true }).setLatLng([lat, lng]).setContent(popupHtml).openOn(map);
    });

    nationalPointsLayerGroup.addLayer(marker);
  });

  const container = document.getElementById('ilots-list-container');
  if (!container) return;
  if (filteredPts.length === 0) {
    container.innerHTML = `
      <div class="rounded-xl border border-dashed border-slate-300 bg-white p-5 text-center space-y-1">
        <i class="fa-solid fa-earth-europe text-slate-300 text-xl"></i>
        <p class="text-xs font-semibold text-slate-600">Aucun point dans ce filtre national</p>
        <p class="text-[11px] text-slate-400">Zoomez au niveau ${NATIONAL_VIEW_POLYGON_MIN_ZOOM}+ sur un secteur pour afficher ses polygones détaillés.</p>
      </div>
    `;
    return;
  }

  const byProj = new Map();
  filteredPts.forEach((pt) => {
    const slug = pt.projet_slug || 'autoroute-pluie';
    if (!byProj.has(slug)) byProj.set(slug, []);
    byProj.get(slug).push(pt);
  });

  container.innerHTML = Array.from(byProj.entries()).map(([slug, items]) => {
    const proj = projectsBySlug.get(slug);
    const projName = proj?.nom || slug;
    const sumHa = items.reduce((acc, it) => acc + (it.status === 'interdiction' ? 0 : (Number(it.surface_ha) || 0)), 0);
    return `
      <div class="rounded-xl border border-slate-200 bg-white p-3 space-y-2 shadow-2xs">
        <div class="flex items-center justify-between gap-2">
          <div class="min-w-0">
            <p class="text-xs font-extrabold text-slate-900 truncate">${escapeHtml(projName)}</p>
            <p class="text-[10px] text-slate-500">${items.filter((x) => x.status !== 'interdiction').length} îlot(s) · Zoomez ≥ ${NATIONAL_VIEW_POLYGON_MIN_ZOOM} pour les polygones</p>
          </div>
          <span class="px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-slate-800 font-extrabold text-[11px] shrink-0">${escapeHtml(formatHa(sumHa))}</span>
        </div>
        <div class="flex items-center gap-1.5">
          <button type="button" data-nat-action="zoom-point" data-lat="${Number(items[0].center_lat).toFixed(6)}" data-lng="${Number(items[0].center_lng).toFixed(6)}"
            class="flex-1 py-1 px-2 rounded-lg bg-sky-50 hover:bg-sky-600 text-sky-800 hover:text-white border border-sky-200 text-[10px] font-bold transition">
            Zoomer (polygones)
          </button>
          <button type="button" data-nat-action="open-project" data-projet-slug="${escapeHtml(slug)}"
            class="flex-1 py-1 px-2 rounded-lg bg-slate-900 hover:bg-emerald-600 text-white text-[10px] font-bold transition">
            Ouvrir ce projet
          </button>
        </div>
      </div>
    `;
  }).join('');
}

function renderParcelsOnMapAndList() {
  if (!prospectionLayerGroup || !adhesionLayerGroup || !interdictionLayerGroup) return;

  if (typeof window.purgeStuckMapTooltips === 'function') {
    window.purgeStuckMapTooltips();
  }

  prospectionLayerGroup.clearLayers();
  interdictionLayerGroup.clearLayers();
  adhesionLayerGroup.clearLayers();
  nationalPointsLayerGroup?.clearLayers();
  redZoneLayersById.clear();

  // Vue nationale Master dézoomée (< zoom 13) : affichage exclusif en points colorés empilés
  if (isNationalMasterView && !uiState.showTrash && map && map.getZoom() < NATIONAL_VIEW_POLYGON_MIN_ZOOM) {
    renderNationalOverviewPointsOnMap();
    return;
  }

  const filtered = filterParcelsForDisplay();
  const sidebarList = isAdherent()
    ? filtered.filter((p) => getParcelDisplayInfo(p).isOwner)
    : filtered;

  const visibleCountEl = document.getElementById('ilots-visible-count');
  if (visibleCountEl) {
    const countableSidebar = sidebarList.filter((p) => p.status !== 'interdiction');
    visibleCountEl.textContent = String(countableSidebar.length);
  }

  updateFilteredSurfaceBoxUI(isAdherent() ? sidebarList : filtered);
  updateGlobalSurfacesUI();
  updateBatchBarUI();

  filtered.forEach((p) => {
    if (!p.geometry || p.id === editingIlotId) return;

    const disp = getParcelDisplayInfo(p);
    const cfg = disp.statusConfig;
    const isMergeSelected = currentTool === 'merge' && mergeSelectedIds.has(p.id);
    const isBatchChecked = isAdmin() && batchSelectMode && batchSelectedIds.has(p.id);
    const isRedZone = p.status === 'interdiction';
    const redPref = isRedZone ? getRedZoneParcelPref(p.id) : null;

    const fillOpacity = (isMergeSelected || isBatchChecked)
      ? 0.80
      : (isRedZone && redPref
        ? redPref.opacity
        : (statusOpacities[p.status] !== undefined ? statusOpacities[p.status] : cfg.defaultOpacity));

    let targetPane = 'prospectionPane';
    let targetGroup = prospectionLayerGroup;
    if (isRedZone) {
      targetPane = 'interdictionPane';
      targetGroup = interdictionLayerGroup;
    } else if (disp.isAdhesion) {
      targetPane = 'adhesionPane';
      targetGroup = adhesionLayerGroup;
    }

    const geoLayer = L.geoJSON(turf.feature(p.geometry), {
      pane: targetPane,
      style: {
        color: isMergeSelected ? '#4f46e5' : (isBatchChecked ? '#f59e0b' : (disp.isOwner && !isAdmin() ? '#047857' : cfg.stroke)),
        weight: (isMergeSelected || isBatchChecked) ? 4 : (disp.isAdhesion ? 2.8 : 2),
        dashArray: p.deleted ? '4, 6' : ((isMergeSelected || isBatchChecked) ? '6, 4' : null),
        fillColor: isMergeSelected ? '#6366f1' : (isBatchChecked ? '#fbbf24' : cfg.color),
        fillOpacity
      }
    });

    const surfPart = isRedZone ? 'Zone UAS' : formatHa(p.surfaceHa);
    const tooltipText = disp.showDateSubtitle && disp.dateStr
      ? `${disp.title} (${disp.dateStr}) · ${surfPart}`
      : `${disp.title} · ${surfPart}`;

    geoLayer.bindTooltip(escapeHtml(tooltipText), {
      sticky: true,
      className: 'ilot-map-tooltip'
    });

    geoLayer.on('click', (ev) => {
      if (isAdherent() && adherentSelectionEnabled && !disp.isAdhesion && !isRedZone) {
        L.DomEvent.stopPropagation(ev);
        if (adherentPickMode === 'rpg') handleAdherentRpgPickAtLatLng(ev.latlng);
        else handleCadastrePickAtLatLng(ev.latlng, 'adherent');
        return;
      }

      L.DomEvent.stopPropagation(ev);

      if (isAdmin() && currentTool === 'merge') {
        if (mergeSelectedIds.has(p.id)) mergeSelectedIds.delete(p.id);
        else mergeSelectedIds.add(p.id);
        const metaEl = document.getElementById('tool-help-meta');
        if (metaEl) metaEl.textContent = `${mergeSelectedIds.size} sel.`;
        renderParcelsOnMapAndList();
        return;
      }

      if (isAdmin() && batchSelectMode) {
        window.toggleBatchParcelId(p.id);
        return;
      }

      L.popup({ autoPan: true })
        .setLatLng(ev.latlng)
        .setContent(buildParcelPopupHtml(p))
        .openOn(map);
    });

    if (isRedZone && !p.deleted) {
      redZoneLayersById.set(p.id, geoLayer);
      if (familyLayersState.interdictionVisible && redPref.visible) {
        targetGroup.addLayer(geoLayer);
      }
    } else {
      targetGroup.addLayer(geoLayer);
    }
  });

  renderSidebarIlotsList(sidebarList);
}

// Correctif A1 : zéro onclick inline + case d'activation et curseur d'intensité sur chaque parcelle Zone rouge
function buildIlotListCardHtml(p) {
  const disp = getParcelDisplayInfo(p);
  const cfg = disp.statusConfig;
  const isMergeSelected = currentTool === 'merge' && mergeSelectedIds.has(p.id);
  const isBatchChecked = isAdmin() && batchSelectMode && batchSelectedIds.has(p.id);
  const cultIcon = isForetTheme() ? 'fa-tree' : 'fa-wheat-awn';
  const safeId = escapeHtml(p.id);
  const isActiveRedZone = !p.deleted && p.status === 'interdiction';

  const batchCheckboxHtml = (isAdmin() && batchSelectMode)
    ? `<input type="checkbox" ${isBatchChecked ? 'checked' : ''}
        data-parcel-batch-chk="${safeId}"
        class="rounded text-sky-600 focus:ring-sky-500 mt-0.5 shrink-0 cursor-pointer" />`
    : '';

  const editButtonsHtml = (!p.deleted && disp.canEdit)
    ? `
      <div class="flex items-center gap-1 shrink-0">
        <button type="button" data-parcel-action="open-modal" data-parcel-id="${safeId}"
          title="Ouvrir la fiche de l'îlot"
          class="px-2 py-1 rounded-md bg-slate-100 hover:bg-slate-900 text-slate-700 hover:text-white text-[10px] font-bold transition">
          Fiche
        </button>
        <button type="button" data-parcel-action="edit-geom" data-parcel-id="${safeId}"
          title="Modifier les limites géométriques"
          class="px-2 py-1 rounded-md bg-amber-50 hover:bg-amber-500 text-amber-800 hover:text-slate-950 border border-amber-200 text-[10px] font-bold transition">
          Limites
        </button>
      </div>
    `
    : (p.deleted && disp.canEdit
      ? `
        <div class="flex items-center gap-1 shrink-0">
          <button type="button" data-parcel-action="restore" data-parcel-id="${safeId}"
            class="px-2 py-1 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-[10px] font-bold transition">
            Restaurer
          </button>
        </div>
      `
      : '');

  const highlightBorder = isMergeSelected
    ? 'border-indigo-500 ring-2 ring-indigo-500/20'
    : (isBatchChecked
      ? 'border-amber-500 ring-2 ring-amber-500/25 bg-amber-50/30'
      : (isActiveRedZone ? 'border-red-200 hover:border-red-300 bg-white' : 'border-slate-200 hover:border-slate-300 bg-white'));

  // En haut à droite : case d'activation individuelle pour les Zones rouges (à la place de « Zone UAS »)
  let topRightSlotHtml = '';
  let bottomLeftSlotHtml = '';

  if (isActiveRedZone) {
    const redPref = getRedZoneParcelPref(p.id);
    const isChecked = Boolean(familyLayersState.interdictionVisible && redPref.visible);
    const pct = Math.round(redPref.opacity * 100);

    topRightSlotHtml = `
      <label data-redzone-stop-zoom="1" title="Activer ou désactiver l'affichage de cette zone rouge sur la carte"
        class="inline-flex items-center justify-center px-1.5 py-1 rounded-md bg-red-50 hover:bg-red-100 border border-red-200 cursor-pointer shrink-0 select-none transition">
        <input type="checkbox" data-redzone-vis-chk="${safeId}" ${isChecked ? 'checked' : ''}
          aria-label="Activer cette zone rouge"
          class="rounded text-red-600 focus:ring-red-500 cursor-pointer" />
      </label>
    `;

    bottomLeftSlotHtml = `
      <div data-redzone-stop-zoom="1" class="flex items-center gap-1.5 flex-1 min-w-0 pr-1">
        <input type="range" min="0" max="100" value="${pct}"
          data-redzone-opacity-id="${safeId}"
          ${!isChecked ? 'disabled' : ''}
          title="Régler l'intensité de la surface de cette zone rouge"
          class="gis-slider-red flex-1 min-w-[64px] ${!isChecked ? 'opacity-40' : ''}" />
        <span data-redzone-opacity-val="${safeId}"
          class="w-7 text-right font-mono text-[10px] font-bold text-red-700 shrink-0 ${!isChecked ? 'opacity-40' : ''}">${pct}%</span>
      </div>
    `;
  } else {
    const surfStr = p.status === 'interdiction' ? 'Zone UAS' : formatHa(p.surfaceHa);
    topRightSlotHtml = `<span class="text-xs font-extrabold text-slate-800 shrink-0">${escapeHtml(surfStr)}</span>`;
    bottomLeftSlotHtml = `
      <p class="text-[10px] text-teal-700 font-medium truncate">
        ${p.culture ? `<i class="fa-solid ${cultIcon} mr-1"></i>${escapeHtml(p.culture)}` : (p.cadastreRef ? `<span class="font-mono text-slate-400">${escapeHtml(p.cadastreRef)}</span>` : '')}
      </p>
    `;
  }

  return `
    <div data-parcel-action="zoom" data-parcel-id="${safeId}"
      class="rounded-xl border ${highlightBorder} p-2.5 shadow-2xs cursor-pointer transition space-y-1.5">
      <div class="flex items-start justify-between gap-2">
        <div class="flex items-center gap-2 min-w-0">
          ${batchCheckboxHtml}
          <span class="w-2.5 h-2.5 rounded-full shrink-0 mt-0.5" style="background:${cfg.color}"></span>
          <div class="min-w-0">
            <div class="flex items-center gap-1.5">
              <p class="text-xs font-bold text-slate-900 truncate">${escapeHtml(disp.title)}</p>
              ${disp.isOwner && !isAdmin() ? '<span class="px-1.5 py-0.2 rounded bg-emerald-100 text-emerald-800 text-[9px] font-extrabold shrink-0">Mon îlot</span>' : ''}
            </div>
            <p class="text-[10px] text-slate-500 truncate">
              ${escapeHtml(cfg.label)}
              ${disp.showDateSubtitle && disp.dateStr ? ` · <span class="font-mono">${escapeHtml(disp.dateStr)}</span>` : ''}
              ${p.commune ? ` · ${escapeHtml(p.commune)}` : ''}
            </p>
          </div>
        </div>
        ${topRightSlotHtml}
      </div>

      <div class="flex items-center justify-between gap-2 pt-0.5">
        ${bottomLeftSlotHtml}
        ${editButtonsHtml}
      </div>
    </div>
  `;
}

function renderSidebarIlotsList(filtered) {
  const container = document.getElementById('ilots-list-container');
  if (!container || isVisitor()) return;

  if (!filtered || filtered.length === 0) {
    const emptyTitle = uiState.showTrash
      ? 'La corbeille est vide'
      : (isAdherent() ? 'Aucun îlot déclaré sur ce projet' : 'Aucun îlot dans cette sélection');
    const emptySub = isAdherent()
      ? 'Touchez une parcelle sur la carte ou cliquez sur « Déclaration Parcelles » pour déposer votre demande.'
      : 'Déplacez la carte, ajustez les filtres ou lancez un import par commune.';

    container.innerHTML = `
      <div class="rounded-xl border border-dashed border-slate-300 bg-white p-5 text-center space-y-1">
        <i class="fa-solid fa-map-location-dot text-slate-300 text-xl"></i>
        <p class="text-xs font-semibold text-slate-600">${escapeHtml(emptyTitle)}</p>
        <p class="text-[11px] text-slate-400">${escapeHtml(emptySub)}</p>
      </div>
    `;
    return;
  }

  const sorted = [...filtered].sort((a, b) => {
    const ta = a.updated_at ? new Date(a.updated_at).getTime() : 0;
    const tb = b.updated_at ? new Date(b.updated_at).getTime() : 0;
    return tb - ta;
  });

  if (!uiState.groupByCommune) {
    container.innerHTML = sorted.map(buildIlotListCardHtml).join('');
    return;
  }

  const groups = new Map();
  sorted.forEach((p) => {
    const key = p.commune || 'Sans commune';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  });

  const sortedCommunes = Array.from(groups.keys()).sort((a, b) => a.localeCompare(b, 'fr'));
  container.innerHTML = sortedCommunes.map((communeName) => {
    const items = groups.get(communeName);
    const sumHa = Math.round(
      items.reduce((acc, it) => acc + (it.status === 'interdiction' ? 0 : (Number(it.surfaceHa) || 0)), 0) * 100
    ) / 100;
    const isOpen = uiState.openedCommunes.has(communeName);

    return `
      <details data-commune-folder="${escapeHtml(communeName)}" ${isOpen ? 'open' : ''}
        class="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <summary class="px-3 py-2 bg-white hover:bg-slate-100 cursor-pointer flex items-center justify-between gap-2 select-none transition">
          <div class="flex items-center gap-2 min-w-0">
            <i class="fa-solid fa-folder text-amber-500 text-xs shrink-0"></i>
            <span class="font-bold text-xs text-slate-800 truncate">${escapeHtml(communeName)}</span>
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <span class="px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-slate-800 font-extrabold text-[11px]">${escapeHtml(formatHa(sumHa))}</span>
            <i class="fa-solid fa-chevron-down accordion-chevron text-[10px] text-slate-400 transition-transform duration-150"></i>
          </div>
        </summary>
        <div class="p-1.5 space-y-1.5 bg-slate-50 border-t border-slate-200">
          ${items.map(buildIlotListCardHtml).join('')}
        </div>
      </details>
    `;
  }).join('');

  container.querySelectorAll('details[data-commune-folder]').forEach((det) => {
    det.addEventListener('toggle', () => {
      const name = det.getAttribute('data-commune-folder');
      if (!name) return;
      if (det.open) uiState.openedCommunes.add(name);
      else uiState.openedCommunes.delete(name);
    });
  });
}

window.zoomToParcelById = function zoomToParcelById(parcelId) {
  if (!isValidSafeParcelId(parcelId)) return;
  const p = parcelsById.get(parcelId) || adherentOwnParcels.find((x) => x.id === parcelId);
  if (!p?.geometry || !map) return;

  if (isAdmin() && currentTool === 'merge') {
    if (mergeSelectedIds.has(p.id)) mergeSelectedIds.delete(p.id);
    else mergeSelectedIds.add(p.id);
    const metaEl = document.getElementById('tool-help-meta');
    if (metaEl) metaEl.textContent = `${mergeSelectedIds.size} sel.`;
    renderParcelsOnMapAndList();
    return;
  }

  const tempLayer = L.geoJSON(turf.feature(p.geometry));
  const bounds = tempLayer.getBounds();
  if (bounds.isValid()) {
    map.fitBounds(bounds, { maxZoom: 17, padding: [50, 50] });
  }

  const center = getGeometryCenterLatLng(p.geometry) || bounds.getCenter();
  L.popup({ autoPan: true })
    .setLatLng([center.lat, center.lng])
    .setContent(buildParcelPopupHtml(p))
    .openOn(map);

  closeMobileSidebar();
};

// =========================================================================
// 9. MODALE DEMANDE D'ADHÉSION & SYNCHRO TÉLÉPHONE -> PROFIL
// =========================================================================
function detectAdhesionFormProfileChanges() {
  if (!isAdherent() || !currentUser) return { changed: false, phoneChanged: false };
  const meta = currentUser.user_metadata || {};
  const savedPrenom = String(currentProfil?.prenom || meta.prenom || '').trim();
  const savedNom = String(currentProfil?.nom || meta.nom || '').trim();
  const savedExpl = String(currentProfil?.exploitation || meta.exploitation || '').trim();
  const savedPhone = String(currentProfil?.telephone || meta.telephone || '').trim();

  const fPrenom = String(document.getElementById('adh-form-prenom')?.value || '').trim();
  const fNom = String(document.getElementById('adh-form-nom')?.value || '').trim();
  const fExpl = String(document.getElementById('adh-form-exploitation')?.value || '').trim();
  const fPhone = String(document.getElementById('adh-form-phone')?.value || '').trim();

  const phoneChanged = Boolean(fPhone.replace(/\D/g, '') && fPhone.replace(/\D/g, '') !== savedPhone.replace(/\D/g, ''));
  const identityChanged =
    (fPrenom && fPrenom !== savedPrenom) ||
    (fNom && fNom !== savedNom) ||
    (fExpl !== savedExpl);

  return {
    changed: phoneChanged || identityChanged,
    phoneChanged,
    values: { prenom: fPrenom, nom: fNom, exploitation: fExpl, telephone: fPhone }
  };
}

function updateAdhesionProfileSyncBanner() {
  const banner = document.getElementById('adh-profile-sync-notice');
  if (!banner) return;
  const diff = detectAdhesionFormProfileChanges();
  if (!diff.changed) {
    banner.classList.add('hidden');
    return;
  }
  banner.innerHTML = `
    <i class="fa-solid fa-user-pen text-emerald-700 mt-0.5 shrink-0"></i>
    <div>
      <strong>Mise à jour automatique de votre Profil :</strong>
      ${diff.phoneChanged ? 'votre nouveau numéro de téléphone' : 'vos coordonnées modifiées'}
      sera également enregistré dans <strong>Mon profil</strong> et répercuté sur vos autres îlots d'adhésion.
    </div>
  `;
  banner.classList.remove('hidden');
}

async function syncProfileFromAdhesionFormValues({ prenom, nom, exploitation, telephone }) {
  if (!supabaseClient || !currentUser || !isAdherent()) return;
  const nowIso = new Date().toISOString();
  const fullName = [prenom, nom].filter(Boolean).join(' ').trim();

  try {
    const { data: authData } = await supabaseClient.auth.updateUser({
      data: { ...(currentUser.user_metadata || {}), prenom, nom, telephone, exploitation }
    });
    if (authData?.user) currentUser = authData.user;

    await supabaseClient
      .from('profils')
      .update({
        prenom: prenom || null,
        nom: nom || null,
        telephone: telephone || null,
        exploitation: exploitation || null,
        updated_at: nowIso
      })
      .eq('user_id', currentUser.id);

    await supabaseClient
      .from('adhesions_contacts')
      .update({
        prenom: prenom || null,
        nom: nom || null,
        name: fullName || null,
        phone: telephone || null,
        exploitation: exploitation || null,
        updated_at: nowIso
      })
      .eq('user_id', currentUser.id);

    if (currentProfil) {
      Object.assign(currentProfil, { prenom, nom, telephone, exploitation });
    }
    applyRoleUI();
  } catch (err) {
    console.warn('Synchro Mon profil depuis Demande adhésion :', err);
  }
}

async function openAdhesionRequestModal() {
  if (!currentUser) {
    openAuthModal('adherent', 'login');
    return;
  }
  if (!canDeclareOnActiveProject()) {
    showToast('Ce projet est clôturé : les nouvelles demandes sont fermées.', 'warning');
    return;
  }
  if (adherentSelectedCadastre.length === 0) {
    showToast('Sélectionnez d’abord au moins une parcelle sur la carte.', 'warning');
    return;
  }

  const summary = summarizeSelectedCadastreList(adherentSelectedCadastre);
  document.getElementById('adh-modal-total-ha').textContent = formatHa(summary.totalAreaHa);
  document.getElementById('adh-modal-communes').textContent = summary.communes || '—';
  document.getElementById('adh-modal-parcel-count').textContent = String(summary.count);
  document.getElementById('adh-modal-refs-list').textContent = summary.refs || '—';

  const contact = buildProfilContactFallback();
  document.getElementById('adh-form-prenom').value = contact.prenom || '';
  document.getElementById('adh-form-nom').value = contact.nom || '';
  document.getElementById('adh-form-exploitation').value = contact.exploitation || '';
  document.getElementById('adh-form-phone').value = contact.phone || '';

  const emailEl = document.getElementById('adh-form-email');
  if (emailEl) {
    emailEl.value = contact.email || '';
    const lockMail = isAdherent() && Boolean(currentUser?.email);
    emailEl.readOnly = lockMail;
    emailEl.classList.toggle('bg-slate-100', lockMail);
    emailEl.classList.toggle('text-slate-500', lockMail);
    emailEl.classList.toggle('cursor-not-allowed', lockMail);
  }

  document.getElementById('adh-form-date').value = todayDateStr();
  document.getElementById('adh-form-culture').value = summary.cultures ? summary.cultures.split(' / ')[0] : '';
  document.getElementById('adh-form-note').value = '';

  const lblCult = document.getElementById('lbl-adh-form-culture');
  const lblBtn = document.getElementById('lbl-adh-detect-btn');
  if (lblCult) lblCult.textContent = isForetTheme() ? 'Peuplement forestier / Couvert (indicatif)' : 'Culture / Couvert RPG (indicatif)';
  if (lblBtn) lblBtn.textContent = isForetTheme() ? 'Détecter via BD Forêt® v2' : 'Détecter via RPG IGN';

  updateAdhesionProfileSyncBanner();
  openModal('modal-adhesion');

  if (!summary.cultures) {
    await detectRpgForAdhesionModal(true);
  }
}

async function detectRpgForAdhesionModal(silent = false) {
  const summary = summarizeSelectedCadastreList(adherentSelectedCadastre);
  if (!summary.geometry) return;

  const cultureInput = document.getElementById('adh-form-culture');
  if (!silent) setMapStatusPill('Détection surfacique via les référentiels IGN…', true);
  try {
    const det = await detectIgnThemeCultureOrForest(summary.geometry);
    if (!silent) setMapStatusPill('');
    if (det?.formattedString && cultureInput) {
      if (!silent || !cultureInput.value.trim()) {
        cultureInput.value = det.formattedString;
      }
      if (!silent) showToast(`Détecté : ${det.formattedString}`, 'success');
    } else if (!silent) {
      showToast('Aucun référentiel RPG / BD Forêt déclaré sur cette emprise.', 'info');
    }
  } catch (_) {
    if (!silent) {
      setMapStatusPill('');
      showToast('Service IGN momentanément indisponible.', 'warning');
    }
  }
}

async function submitAdhesionRequestForm(e) {
  e.preventDefault();
  if (!currentUser) {
    openAuthModal('adherent', 'login');
    return;
  }

  const summary = summarizeSelectedCadastreList(adherentSelectedCadastre);
  if (!summary.geometry) {
    showToast('Aucune parcelle sélectionnée.', 'warning');
    return;
  }

  const prenom = (document.getElementById('adh-form-prenom')?.value || '').trim();
  const nom = (document.getElementById('adh-form-nom')?.value || '').trim();
  const exploitation = (document.getElementById('adh-form-exploitation')?.value || '').trim();
  const phone = (document.getElementById('adh-form-phone')?.value || '').trim();
  const email = (isAdherent() && currentUser.email)
    ? currentUser.email.trim().toLowerCase()
    : (document.getElementById('adh-form-email')?.value || '').trim().toLowerCase();
  const dateStr = todayDateStr();
  const rawCulture = (document.getElementById('adh-form-culture')?.value || '').trim();
  const culture = rawCulture ? normalizeCultureFormatB(rawCulture) : '';
  const note = (document.getElementById('adh-form-note')?.value || '').trim();

  if (!prenom || !nom || !phone || !email) {
    showToast('Veuillez remplir tous les champs obligatoires (*).', 'warning');
    return;
  }
  if (phone.replace(/\D/g, '').length < 10) {
    showToast('Veuillez saisir un numéro de téléphone valide (10 chiffres minimum).', 'warning');
    return;
  }

  const profileDiff = detectAdhesionFormProfileChanges();
  const fullName = `${prenom} ${nom}`.trim();
  const slug = activeProject?.slug || 'autoroute-pluie';

  const newParcel = {
    id: generateParcelId('adh'),
    projet_slug: slug,
    user_id: currentUser.id,
    isOwner: true,
    deleted: false,
    status: 'demande_adhesion',
    family: 'adhesion',
    name: fullName,
    dateStr,
    commune: summary.communes,
    cadastreRef: summary.refs,
    surfaceHa: summary.totalAreaHa,
    culture,
    note,
    checklist: { acces: false, obstacle: false, aero: false },
    geometry: summary.geometry
  };

  const contactInfo = {
    user_id: currentUser.id,
    prenom,
    nom,
    name: fullName,
    exploitation,
    phone,
    email,
    submitted_at: new Date().toISOString()
  };

  const submitBtn = document.getElementById('btn-adh-submit');
  if (submitBtn) submitBtn.disabled = true;

  const saved = await syncParcelToCloud(newParcel, contactInfo);
  if (submitBtn) submitBtn.disabled = false;
  if (!saved) return;

  if (profileDiff.changed) {
    await syncProfileFromAdhesionFormValues(profileDiff.values);
  }

  if (note && typeof sendInternalMessage === 'function') {
    await sendInternalMessage({
      projetSlug: slug,
      parcelleId: newParcel.id,
      parcelleLabel: `${summary.communes || 'Demande'} · ${formatHa(summary.totalAreaHa)}`,
      adherentId: currentUser.id,
      content: `📝 Note lors de la demande : ${note}`,
      silentToast: true
    });
  }

  closeModal('modal-adhesion');
  adherentSelectedCadastre = [];
  updateAdherentToolbarUI();
  renderCadastreSelectionLayers();
  window.setAdherentDeclarationMode(false);

  showToast("Votre demande d'adhésion a bien été enregistrée !", 'success', 5000);
  await fetchParcelsFromCloud(true);
}

// =========================================================================
// 10. MODALE FICHE ÎLOT (GOOGLE MAPS, BOUTON NOTAM, A10 & MAILTO A13)
// =========================================================================
function populateAdminMemberSelect(selectedUid = '') {
  const sel = document.getElementById('ilot-admin-member-select');
  if (!sel) return;
  const members = getKnownAdherentDirectory().filter((m) => m.role === 'adherent' || m.user_id === selectedUid);
  sel.innerHTML = '<option value="">— Choisir un adhérent inscrit ou saisir ses coordonnées ci-dessous —</option>' +
    members.map((m) => {
      const comDisp = m.commune ? formatCommuneWithCp(m.commune, '', m.commune_insee) : '';
      const comPart = comDisp ? ` · ${comDisp}` : '';
      const mailPart = m.email ? ` (${m.email})` : '';
      return `<option value="${escapeHtml(m.user_id)}">${escapeHtml(m.name)}${escapeHtml(comPart)}${escapeHtml(mailPart)}</option>`;
    }).join('');
  sel.value = selectedUid && members.some((m) => m.user_id === selectedUid) ? selectedUid : '';
}

function syncIlotModalFamilyFields(statusVal, canAdm = isAdmin()) {
  const isAdh = getStatusFamily(statusVal) === 'adhesion';
  document.getElementById('ilot-applicant-box')?.classList.toggle('hidden', !isAdh);
  document.getElementById('ilot-admin-member-picker-wrap')?.classList.toggle('hidden', !(canAdm && isAdh));
  document.getElementById('btn-ilot-confirm-email')?.classList.toggle('hidden', !(canAdm && isAdh));
}

window.openIlotModalById = function openIlotModalById(parcelId) {
  if (!isValidSafeParcelId(parcelId)) return;
  const p = parcelsById.get(parcelId) || adherentOwnParcels.find((x) => x.id === parcelId);
  if (!p) return;
  if (!canUserEditParcel(p)) {
    showToast('Accès réservé à l’équipe du projet ou au propriétaire de cet îlot (sur projet ouvert).', 'warning');
    return;
  }
  openIlotModalWithObject(p);
};

async function openIlotModalWithObject(parcel) {
  if (!parcel) return;
  currentModalDraftParcel = JSON.parse(JSON.stringify(parcel));

  const pSlug = parcel.projet_slug || getActiveProjectSlug();
  const projObj = projectsBySlug.get(pSlug) || activeProject;
  const admin = canAdminProject(pSlug);
  const adh = !admin;

  if (admin && adminMembersList.length === 0 && typeof loadAdminMembersList === 'function') {
    await loadAdminMembersList();
  }

  const disp = getParcelDisplayInfo(parcel);
  const cfg = STATUS_CONFIG[parcel.status] || STATUS_CONFIG.a_verifier;
  const isAdhesion = parcel.family === 'adhesion';
  const foret = (projObj?.theme) === 'foret';

  const dot = document.getElementById('ilot-modal-color-dot');
  const titleEl = document.getElementById('ilot-modal-title');
  const subEl = document.getElementById('ilot-modal-subtitle');
  const gmapsBtn = document.getElementById('btn-ilot-gmaps-target');

  if (dot) dot.style.backgroundColor = cfg.color;
  if (titleEl) titleEl.textContent = parcel.isNewDraft ? 'Nouvel Îlot' : `Fiche Îlot — ${disp.title}`;
  if (subEl) subEl.textContent = `${cfg.label} · ${parcel.status === 'interdiction' ? 'Zone UAS (0 ha)' : formatHa(parcel.surfaceHa)}`;

  const gps = buildParcelGpsInfo(parcel.geometry, pSlug);
  if (gmapsBtn) {
    if (gps.googleMapsLink) {
      gmapsBtn.href = gps.googleMapsLink;
      gmapsBtn.classList.remove('hidden');
      gmapsBtn.classList.add('flex');
    } else {
      gmapsBtn.classList.add('hidden');
    }
  }

  const btnCheckNotam = document.getElementById('btn-ilot-check-notam');
  if (btnCheckNotam) {
    const showNotamBtn = Boolean(admin && projObj?.ui_options?.drone_enabled !== false && parcel.geometry);
    btnCheckNotam.classList.toggle('hidden', !showNotamBtn);
    btnCheckNotam.classList.toggle('flex', showNotamBtn);
  }

  const lblCult = document.getElementById('lbl-ilot-culture');
  const iconAssoc = document.getElementById('icon-ilot-associer');
  const lblAssoc = document.getElementById('lbl-ilot-associer');
  if (lblCult) lblCult.textContent = foret ? 'Peuplement forestier (BD Forêt® v2) / Couvert' : 'Culture / Couvert RPG (Format normalisé)';
  if (iconAssoc) iconAssoc.className = `fa-solid ${foret ? 'fa-tree' : 'fa-wheat-awn'}`;
  if (lblAssoc) lblAssoc.textContent = foret ? 'Associer Forêt' : 'Associer RPG';

  const warnBox = document.getElementById('ilot-adherent-edit-warning');
  if (warnBox) {
    if (adh) {
      warnBox.innerHTML = `
        <i class="fa-solid fa-circle-info text-sky-600 mt-0.5 shrink-0"></i>
        <span>Le <strong>${foret ? 'peuplement forestier' : 'couvert RPG'}</strong> (indicatif) et vos <strong>notes / messages</strong> n'altèrent pas le statut validé de votre îlot. Seule une modification géométrique (<em>Modifier limites</em> ou <em>Découper</em>) repasse l'îlot en <strong>Demande d'adhésion</strong>.</span>
      `;
      warnBox.classList.remove('hidden');
    } else {
      warnBox.classList.add('hidden');
    }
  }

  document.getElementById('ilot-id').value = parcel.id || '';
  document.getElementById('ilot-name').value = isAdhesion ? (disp.title || parcel.dateStr || '.') : (parcel.name || '.');
  document.getElementById('ilot-date').value = formatToDateStr(parcel.dateStr);
  document.getElementById('ilot-commune').value = parcel.commune || '';
  document.getElementById('ilot-cadastre-ref').value = parcel.cadastreRef || '';
  document.getElementById('ilot-surface-ha').value = parcel.status === 'interdiction' ? '0.00' : Number(parcel.surfaceHa || 0).toFixed(2);
  document.getElementById('ilot-culture').value = parcel.culture ? normalizeCultureFormatB(parcel.culture) : '';

  const statusSelect = document.getElementById('ilot-status');
  if (statusSelect) {
    statusSelect.value = parcel.status || 'a_verifier';
    statusSelect.disabled = adh;
    statusSelect.classList.toggle('bg-slate-100', adh);
    statusSelect.classList.toggle('text-slate-500', adh);
    statusSelect.classList.toggle('cursor-not-allowed', adh);
    statusSelect.onchange = () => {
      syncIlotModalFamilyFields(statusSelect.value, admin);
      if (statusSelect.value === 'interdiction') {
        document.getElementById('ilot-surface-ha').value = '0.00';
      } else if (currentModalDraftParcel?.geometry) {
        document.getElementById('ilot-surface-ha').value = computeGeojsonAreaHa(currentModalDraftParcel.geometry).toFixed(2);
      }
      if (['adhesion_validee', 'operationnel'].includes(parcel.status) && statusSelect.value === 'demande_adhesion') {
        document.getElementById('ilot-date').value = todayDateStr();
      }
    };
  }

  const app = isAdhesion ? (parcel.applicant || (adh ? buildProfilContactFallback() : {})) : {};
  const linkedUid = isAdhesion ? (parcel.user_id || app?.user_id || '') : '';
  const linkedUidInput = document.getElementById('ilot-linked-user-id');
  if (linkedUidInput) linkedUidInput.value = linkedUid;

  if (admin) populateAdminMemberSelect(linkedUid);

  document.getElementById('ilot-app-prenom').value = app?.prenom || '';
  document.getElementById('ilot-app-nom').value = app?.nom || '';
  document.getElementById('ilot-app-exploitation').value = app?.exploitation || '';
  document.getElementById('ilot-app-phone').value = app?.phone || '';
  document.getElementById('ilot-app-email').value = app?.email || '';

  document.getElementById('ilot-chk-acces').checked = Boolean(parcel.checklist?.acces);
  document.getElementById('ilot-chk-obstacle').checked = Boolean(parcel.checklist?.obstacle);
  document.getElementById('ilot-chk-aero').checked = Boolean(parcel.checklist?.aero);
  document.getElementById('ilot-note').value = parcel.note || '';

  const lockReadonlyIds = [
    'ilot-name', 'ilot-date', 'ilot-commune', 'ilot-cadastre-ref',
    'ilot-app-prenom', 'ilot-app-nom', 'ilot-app-exploitation', 'ilot-app-phone', 'ilot-app-email'
  ];
  lockReadonlyIds.forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.readOnly = adh;
    el.classList.toggle('bg-slate-100', adh);
    el.classList.toggle('text-slate-500', adh);
    el.classList.toggle('cursor-not-allowed', adh);
  });

  document.getElementById('btn-ilot-recalc-area')?.classList.toggle('hidden', adh);
  ['ilot-chk-acces', 'ilot-chk-obstacle', 'ilot-chk-aero'].forEach((chkId) => {
    const chk = document.getElementById(chkId);
    if (!chk) return;
    chk.disabled = adh;
    const lbl = chk.closest('label');
    if (lbl) {
      lbl.classList.toggle('opacity-60', adh);
      lbl.classList.toggle('pointer-events-none', adh);
    }
  });

  const isNew = Boolean(parcel.isNewDraft);
  const isDeleted = Boolean(parcel.deleted);

  document.getElementById('btn-ilot-trash')?.classList.toggle('hidden', isNew || isDeleted);
  document.getElementById('btn-ilot-restore')?.classList.toggle('hidden', isNew || !isDeleted);
  document.getElementById('btn-ilot-hard-delete')?.classList.toggle('hidden', isNew || !isDeleted);
  document.getElementById('btn-ilot-edit-limits')?.classList.toggle('hidden', isNew || isDeleted);
  document.getElementById('btn-ilot-cutout-split')?.classList.toggle('hidden', isNew || isDeleted);

  syncIlotModalFamilyFields(parcel.status || 'a_verifier', admin);

  if (typeof renderIlotMessagesBox === 'function') {
    renderIlotMessagesBox(parcel);
  }

  map?.closePopup();
  openModal('modal-ilot');
}

async function handleIlotFormSubmit(e) {
  e.preventDefault();
  if (!currentModalDraftParcel) return;

  const pSlug = currentModalDraftParcel.projet_slug || getActiveProjectSlug() || 'autoroute-pluie';
  const admin = canAdminProject(pSlug);

  // Cas 1 : Sauvegarde Adhérent
  if (!admin) {
    const ilotId = (document.getElementById('ilot-id')?.value || '').trim();
    const parcel = parcelsById.get(ilotId) || adherentOwnParcels.find((p) => p.id === ilotId);
    if (!parcel || !canUserEditParcel(parcel)) {
      showToast('Vous ne pouvez modifier que vos propres îlots sur un projet ouvert.', 'error');
      return;
    }

    const nextCulture = normalizeCultureFormatB(document.getElementById('ilot-culture')?.value || '');
    const nextNote = (document.getElementById('ilot-note')?.value || '').trim();
    const prevNote = (parcel.note || '').trim();
    const noteChanged = Boolean(nextNote && nextNote !== prevNote);

    const saveBtn = document.getElementById('btn-ilot-save');
    if (saveBtn) saveBtn.disabled = true;

    try {
      const updatedParcel = { ...parcel, culture: nextCulture, note: nextNote };
      const ok = await syncParcelToCloud(
        updatedParcel,
        parcel.applicant || buildProfilContactFallback(),
        { preserveAdherentStatus: true }
      );
      if (!ok) return;

      if (noteChanged && typeof sendInternalMessage === 'function') {
        await sendInternalMessage({
          projetSlug: pSlug,
          parcelleId: parcel.id,
          parcelleLabel: `${parcel.commune || 'Îlot'} · ${formatHa(parcel.surfaceHa)}`,
          adherentId: currentUser.id,
          content: `📝 Note sur l'îlot : ${nextNote}`,
          silentToast: true
        });
      }

      closeModal('modal-ilot');
      currentModalDraftParcel = null;
      showToast(
        noteChanged
          ? "Fiche enregistrée (statut conservé) et note transmise à l'équipe dans la messagerie."
          : 'Fiche enregistrée (statut conservé).',
        'success',
        4200
      );
      await fetchParcelsFromCloud(true);
    } finally {
      if (saveBtn) saveBtn.disabled = false;
    }
    return;
  }

  // Cas 2 : Sauvegarde Admin / Master (rattachement strict sans homonyme — A10)
  const previousStatus = currentModalDraftParcel.status;
  const selectedStatus = document.getElementById('ilot-status')?.value || 'a_verifier';
  const family = getStatusFamily(selectedStatus);

  let prenom = (document.getElementById('ilot-app-prenom')?.value || '').trim();
  let nom = (document.getElementById('ilot-app-nom')?.value || '').trim();
  let exploitation = (document.getElementById('ilot-app-exploitation')?.value || '').trim();
  let phone = (document.getElementById('ilot-app-phone')?.value || '').trim();
  let email = (document.getElementById('ilot-app-email')?.value || '').trim().toLowerCase();
  const explicitLinkedUid = (document.getElementById('ilot-linked-user-id')?.value || '').trim();
  const rawNameInput = (document.getElementById('ilot-name')?.value || '').trim() || '.';

  let resolvedOwnerUid = family === 'adhesion'
    ? (explicitLinkedUid || currentModalDraftParcel.user_id || null)
    : null;

  if (family === 'adhesion') {
    const matchedAccount = resolveMatchingAdherentAccount({
      linkedUserId: explicitLinkedUid,
      email
    });
    if (matchedAccount?.user_id) {
      resolvedOwnerUid = matchedAccount.user_id;
      if (!prenom && matchedAccount.prenom) prenom = matchedAccount.prenom;
      if (!nom && matchedAccount.nom) nom = matchedAccount.nom;
      if (!email && matchedAccount.email) email = matchedAccount.email;
      if (!phone && matchedAccount.phone) phone = matchedAccount.phone;
      if (!exploitation && matchedAccount.exploitation) exploitation = matchedAccount.exploitation;
    }
  }

  const fullApplicantName = [prenom, nom].filter(Boolean).join(' ').trim();
  const effectiveName = family === 'adhesion'
    ? (fullApplicantName || rawNameInput)
    : rawNameInput;

  const repasseEnDemande =
    selectedStatus === 'demande_adhesion' &&
    ['adhesion_validee', 'operationnel'].includes(previousStatus);

  const dateStr = repasseEnDemande
    ? todayDateStr()
    : formatToDateStr(document.getElementById('ilot-date')?.value);

  const surfaceHa = selectedStatus === 'interdiction'
    ? 0
    : (parseFloat(String(document.getElementById('ilot-surface-ha')?.value || '0').replace(',', '.')) || computeGeojsonAreaHa(currentModalDraftParcel.geometry));

  const rawCulture = (document.getElementById('ilot-culture')?.value || '').trim();
  const culture = rawCulture ? normalizeCultureFormatB(rawCulture) : '';

  const updatedParcel = {
    ...currentModalDraftParcel,
    id: sanitizeSafeParcelId(currentModalDraftParcel.id, family === 'adhesion' ? 'adh' : 'ilot'),
    projet_slug: pSlug,
    isNewDraft: false,
    user_id: resolvedOwnerUid,
    name: effectiveName,
    dateStr,
    status: selectedStatus,
    family,
    commune: (document.getElementById('ilot-commune')?.value || '').trim(),
    cadastreRef: (document.getElementById('ilot-cadastre-ref')?.value || '').trim(),
    surfaceHa,
    culture,
    note: (document.getElementById('ilot-note')?.value || '').trim(),
    checklist: {
      acces: Boolean(document.getElementById('ilot-chk-acces')?.checked),
      obstacle: Boolean(document.getElementById('ilot-chk-obstacle')?.checked),
      aero: Boolean(document.getElementById('ilot-chk-aero')?.checked)
    }
  };

  const contactInfo = family === 'adhesion'
    ? {
      user_id: resolvedOwnerUid,
      prenom,
      nom,
      name: fullApplicantName || (rawNameInput !== '.' ? rawNameInput : ''),
      exploitation,
      phone,
      email,
      submitted_at: currentModalDraftParcel.applicant?.submitted_at || dateStrToTimestamptz(dateStr)
    }
    : null;

  const saveBtn = document.getElementById('btn-ilot-save');
  if (saveBtn) saveBtn.disabled = true;

  const ok = await syncParcelToCloud(updatedParcel, contactInfo);
  if (saveBtn) saveBtn.disabled = false;
  if (!ok) return;

  if (family === 'adhesion' && resolvedOwnerUid) {
    showToast(`Fiche enregistrée et rattachée au compte de ${fullApplicantName || email || "l'adhérent"}.`, 'success');
  } else {
    showToast('Fiche îlot enregistrée.', 'success');
  }

  closeModal('modal-ilot');
  currentModalDraftParcel = null;
  await fetchParcelsFromCloud(true);
}

// Confirmation par e-mail direct à l'adhérent (encodage strict A13 + exclusion @casdar.test)
window.confirmAdhesionByEmail = function confirmAdhesionByEmail(parcelId = null) {
  const modalOpen = !document.getElementById('modal-ilot')?.classList.contains('hidden');
  const activeModalId = (document.getElementById('ilot-id')?.value || '').trim();
  const targetId = parcelId || activeModalId;
  const storedParcel = parcelsById.get(targetId);
  const pSlug = storedParcel?.projet_slug || currentModalDraftParcel?.projet_slug || getActiveProjectSlug() || 'autoroute-pluie';

  if (!canAdminProject(pSlug)) {
    showToast('Action réservée aux administrateurs autorisés sur ce projet.', 'error');
    return;
  }

  const useModalFields = modalOpen && (!parcelId || parcelId === activeModalId);
  const statusKey = useModalFields
    ? (document.getElementById('ilot-status')?.value || storedParcel?.status || 'adhesion_validee')
    : (storedParcel?.status || 'adhesion_validee');

  if (getStatusFamily(statusKey) !== 'adhesion') {
    showToast("L'envoi de confirmation e-mail ne concerne que les îlots d'adhésion.", 'warning');
    return;
  }

  const rawEmail = useModalFields
    ? (document.getElementById('ilot-app-email')?.value || '').trim()
    : (storedParcel?.applicant?.email || '').trim();
  const cleanEmail = rawEmail.replace(/[\r\n?&]/g, '').trim();

  if (!cleanEmail || !/^[^\s@?&]+@[^\s@?&]+\.[^\s@?&]+$/.test(cleanEmail)) {
    showToast("Aucune adresse e-mail valide n'est renseignée pour cet adhérent.", 'warning');
    return;
  }

  if (isTestEmail(cleanEmail)) {
    showToast('Adresse de test (@casdar.test) : aucun e-mail externe envoyé.', 'info', 4000);
    return;
  }

  const prenom = useModalFields
    ? (document.getElementById('ilot-app-prenom')?.value || '').trim()
    : (storedParcel?.applicant?.prenom || '').trim();
  const nom = useModalFields
    ? (document.getElementById('ilot-app-nom')?.value || '').trim()
    : (storedParcel?.applicant?.nom || '').trim();
  const fullName = [prenom, nom].filter(Boolean).join(' ').trim() || storedParcel?.applicant?.name || 'Madame, Monsieur';

  const projObj = projectsBySlug.get(pSlug) || activeProject;
  const projName = projObj?.nom || 'CASDAR Project';
  const statusLabel = STATUS_CONFIG[statusKey]?.label || statusKey;
  const commune = useModalFields
    ? (document.getElementById('ilot-commune')?.value || '').trim()
    : (storedParcel?.commune || '').trim();
  const cadastreRef = useModalFields
    ? (document.getElementById('ilot-cadastre-ref')?.value || '').trim()
    : (storedParcel?.cadastreRef || '').trim();
  const surfaceRaw = useModalFields
    ? parseFloat(String(document.getElementById('ilot-surface-ha')?.value || '0').replace(',', '.'))
    : (storedParcel?.surfaceHa || 0);
  const culture = useModalFields
    ? (document.getElementById('ilot-culture')?.value || '').trim()
    : (storedParcel?.culture || '').trim();

  const gpsInfo = buildParcelGpsInfo(storedParcel?.geometry || currentModalDraftParcel?.geometry, pSlug);
  const subject = `[CASDAR Project — ${projName}] Confirmation de votre îlot — ${commune || 'Parcellaire'} (${statusLabel})`;

  const bodyLines = [
    `Bonjour ${fullName},`,
    '',
    `Nous vous confirmons la prise en compte et le suivi de votre îlot dans le cadre du projet collectif « ${projName} » (CASDAR Project) :`,
    '',
    `- Statut retenu : ${statusLabel}`,
    `- Commune : ${commune || 'Non précisée'}`,
    ...(cadastreRef ? [`- Référence(s) : ${cadastreRef}`] : []),
    `- Surface retenue : ${formatHa(surfaceRaw)}`,
    ...(culture ? [`- Couvert / Peuplement : ${culture}`] : []),
    '',
    'Lien direct vers votre îlot sur la carte CASDAR Project :',
    gpsInfo.appLink,
    ...(gpsInfo.googleMapsLink ? ['', `Position Google Maps : ${gpsInfo.googleMapsLink}`] : []),
    '',
    'Nous restons à votre disposition pour toute précision complémentaire.',
    '',
    'Cordialement,',
    `L'équipe d'animation CASDAR Project (${projName})`
  ];

  window.location.href = `mailto:${encodeURIComponent(cleanEmail)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(bodyLines.join('\r\n'))}`;
};

// =========================================================================
// 11. DÉLÉGATION D'ACTIONS PARCELLAIRES & ZONES ROUGES (A1), CARTE & INIT 04
// =========================================================================
function initDelegatedParcelAndNationalActions() {
  if (document._casdarParcelActionsBound) return;
  document._casdarParcelActionsBound = true;

  // Délégation des cases d'activation individuelle des parcelles « Zone rouge »
  document.addEventListener('change', (ev) => {
    const redChk = ev.target?.closest?.('input[data-redzone-vis-chk]');
    if (!redChk) return;
    ev.stopPropagation();
    const pid = redChk.getAttribute('data-redzone-vis-chk') || '';
    const cardEl = redChk.closest('[data-parcel-id]');
    applySingleRedZoneVisibilityFromCard(pid, redChk.checked, cardEl);
  });

  // Délégation des curseurs d'intensité individuelle des parcelles « Zone rouge »
  document.addEventListener('input', (ev) => {
    const redSlider = ev.target?.closest?.('input[data-redzone-opacity-id]');
    if (!redSlider) return;
    ev.stopPropagation();
    const pid = redSlider.getAttribute('data-redzone-opacity-id') || '';
    const cardEl = redSlider.closest('[data-parcel-id]');
    applySingleRedZoneOpacityFromCard(pid, redSlider.value, cardEl);
  });

  // Phase de capture : traverse L.DomEvent.disableClickPropagation des popups Leaflet
  document.addEventListener('click', (ev) => {
    // 0. Ne jamais déclencher le zoom carte lorsqu'on touche la case ou le curseur d'une zone rouge
    if (ev.target?.closest?.('[data-redzone-stop-zoom], [data-redzone-vis-chk], [data-redzone-opacity-id]')) {
      ev.stopPropagation();
      return;
    }

    // 1. Cases à cocher du mode Sélection en lot dans la liste latérale
    const batchChk = ev.target?.closest?.('[data-parcel-batch-chk]');
    if (batchChk) {
      ev.stopPropagation();
      const pid = batchChk.getAttribute('data-parcel-batch-chk') || '';
      if (isValidSafeParcelId(pid)) window.toggleBatchParcelId(pid);
      return;
    }

    // 2. Actions de la Vue nationale Master (zoom sur point coloré ou ouverture du projet)
    const natBtn = ev.target?.closest?.('[data-nat-action]');
    if (natBtn) {
      ev.preventDefault();
      ev.stopPropagation();
      const natAct = natBtn.getAttribute('data-nat-action');
      if (natAct === 'zoom-point' && map) {
        const lat = parseFloat(natBtn.getAttribute('data-lat') || '');
        const lng = parseFloat(natBtn.getAttribute('data-lng') || '');
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          map.closePopup();
          closeMobileSidebar();
          map.setView([lat, lng], Math.max(NATIONAL_VIEW_POLYGON_MIN_ZOOM + 2, 15), { animate: true });
        }
      } else if (natAct === 'open-project') {
        const slug = natBtn.getAttribute('data-projet-slug') || '';
        if (isValidProjectSlug(slug) && typeof window.selectAndActivateProject === 'function') {
          map?.closePopup();
          closeMobileSidebar();
          window.selectAndActivateProject(slug, { closeWelcome: true, fitProject: true });
        }
      }
      return;
    }

    // 3. Laisser passer tout clic sur un lien hypertexte réel (Google Maps, tel:, mailto:)
    if (ev.target?.closest?.('a[href]')) return;

    // 4. Actions parcellaires déléguées (popups carte & cartes de la liste latérale)
    const actionEl = ev.target?.closest?.('[data-parcel-action]');
    if (!actionEl) return;

    const action = actionEl.getAttribute('data-parcel-action');
    const pid = actionEl.getAttribute('data-parcel-id') || '';
    if (!action || !isValidSafeParcelId(pid)) return;

    ev.preventDefault();
    ev.stopPropagation();

    if (action === 'zoom') {
      window.zoomToParcelById(pid);
    } else if (action === 'open-modal') {
      window.openIlotModalById(pid);
    } else if (action === 'edit-geom') {
      window.startEditParcelGeometry(pid);
    } else if (action === 'cutout-split') {
      window.startCutoutSplitParcel(pid);
    } else if (action === 'declare-prosp') {
      window.declareProspectionParcelById(pid);
    } else if (action === 'confirm-email') {
      window.confirmAdhesionByEmail(pid);
    } else if (action === 'restore') {
      if (typeof window.restoreParcelFromTrash === 'function') window.restoreParcelFromTrash(pid);
    } else if (action === 'hard-delete') {
      if (typeof window.hardDeleteParcel === 'function') window.hardDeleteParcel(pid);
    }
  }, true);
}

function handleToolsMapClick(e) {
  if (!e?.latlng) return;
  clearMyParcelsHighlight();

  if (currentTool === 'cutout_split') {
    addDrawVertex(e.latlng);
    return;
  }

  if (currentTool === 'edit_geom' && editGeomState) {
    if (editGeomState.eraserMode) {
      return;
    }
    if (editGeomState.redrawMode) {
      addDrawVertex(e.latlng);
      return;
    }
    if (editGeomState.rpgMode) {
      handleEditGeomRpgToggleAtPoint(e.latlng);
      return;
    }
    if (editGeomState.cadastreMode) {
      handleEditGeomCadastreToggleAtPoint(e.latlng);
      return;
    }
    return;
  }

  if (isAdmin()) {
    if (currentTool === 'cadastre') {
      handleCadastrePickAtLatLng(e.latlng, 'admin');
      return;
    }
    if (currentTool === 'rpg_plus') {
      handleAdminRpgPlusPickAtLatLng(e.latlng);
      return;
    }
    if (currentTool === 'draw') {
      addDrawVertex(e.latlng);
      return;
    }
    return;
  }

  if (isAdherent() && canDeclareOnActiveProject()) {
    if (adherentSelectionEnabled) {
      if (adherentPickMode === 'rpg') handleAdherentRpgPickAtLatLng(e.latlng);
      else handleCadastrePickAtLatLng(e.latlng, 'adherent');
      return;
    }

    if (
      !currentTool &&
      measureMode === null &&
      Date.now() - lastPopupClosedAt > 250 &&
      map &&
      ((mapLayers?.rpg && map.hasLayer(mapLayers.rpg)) || (mapLayers?.bdforet && map.hasLayer(mapLayers.bdforet)))
    ) {
      inspectAndOfferDeclareIgnLayerAtLatLng(e.latlng);
    }
  }
}

function handleToolsMapMouseMove(e) {
  if (!e?.latlng) return;
  if ((currentTool === 'draw' || currentTool === 'cutout_split') && drawVertices.length > 0) {
    refreshDrawDraftShape(e.latlng);
  } else if (currentTool === 'edit_geom' && editGeomState?.redrawMode && drawVertices.length > 0) {
    refreshDrawDraftShape(e.latlng);
  }
}

function handleToolsMapDblClick(e) {
  if (currentTool === 'draw' && drawVertices.length >= 3) {
    L.DomEvent.stop(e);
    finishFreehandDrawIlot();
  } else if (currentTool === 'cutout_split' && drawVertices.length >= 3) {
    L.DomEvent.stop(e);
    window.finishCutoutSplitParcel();
  } else if (currentTool === 'edit_geom' && editGeomState?.redrawMode && drawVertices.length >= 3) {
    L.DomEvent.stop(e);
    applyRedrawToEditGeom();
  }
}

function initModule04ToolsAndDeclarations() {
  initDelegatedParcelAndNationalActions();
  attachDateInputFormatter(document.getElementById('ilot-date'));

  if (map) {
    map.on('popupclose', () => { lastPopupClosedAt = Date.now(); });
    map.on('popupopen', clearMyParcelsHighlight);
  }

  // Mode Présentation plein écran
  const togglePresentationMode = (forceState = null) => {
    const next = forceState !== null ? Boolean(forceState) : !document.body.classList.contains('presentation-mode');
    uiState.presentationMode = next;
    document.body.classList.toggle('presentation-mode', next);
    if (next && currentTool !== null) setAdminTool(null);
    updateGlobalSurfacesUI();
    setTimeout(() => map?.invalidateSize(), 120);
  };
  document.getElementById('btn-presentation-mode')?.addEventListener('click', () => togglePresentationMode(true));
  document.getElementById('btn-exit-presentation')?.addEventListener('click', () => togglePresentationMode(false));

  // Barre d'outils Adhérent (panneau gauche)
  document.getElementById('btn-adh-big-declare')?.addEventListener('click', () => {
    const next = !adherentSelectionEnabled;
    window.setAdherentDeclarationMode(next);
    if (next) {
      setAdherentPickMode('rpg');
      closeMobileSidebar();
    } else {
      adherentSelectedCadastre = [];
      selectionLayerGroup?.clearLayers();
      updateAdherentToolbarUI();
    }
  });

  document.getElementById('btn-adh-mode-rpg')?.addEventListener('click', () => setAdherentPickMode('rpg'));
  document.getElementById('btn-adh-mode-cadastre')?.addEventListener('click', () => setAdherentPickMode('cadastre'));
  document.getElementById('btn-adh-clear-selection')?.addEventListener('click', () => {
    adherentSelectedCadastre = [];
    updateAdherentToolbarUI();
    renderCadastreSelectionLayers();
  });
  document.getElementById('btn-adh-open-form')?.addEventListener('click', openAdhesionRequestModal);
  document.getElementById('btn-adh-detect-rpg')?.addEventListener('click', () => detectRpgForAdhesionModal(false));
  document.getElementById('form-adhesion')?.addEventListener('submit', submitAdhesionRequestForm);

  ['adh-form-prenom', 'adh-form-nom', 'adh-form-exploitation', 'adh-form-phone'].forEach((id) => {
    document.getElementById(id)?.addEventListener('input', updateAdhesionProfileSyncBanner);
  });

  // Boîte flottante 4 boutons (haut-droite en mode Déclaration Adhérent)
  const floatingBox = document.getElementById('adh-floating-declare-box');
  if (floatingBox && window.L?.DomEvent) {
    L.DomEvent.disableClickPropagation(floatingBox);
    L.DomEvent.disableScrollPropagation(floatingBox);
  }

  document.getElementById('btn-float-adh-rpg')?.addEventListener('click', () => {
    setAdherentPickMode('rpg');
  });

  document.getElementById('btn-float-adh-cadastre')?.addEventListener('click', () => {
    setAdherentPickMode('cadastre');
    if (map && mapLayers?.cadastre && !map.hasLayer(mapLayers.cadastre)) {
      map.addLayer(mapLayers.cadastre);
      const cadChk = document.getElementById('layer-toggle-cadastre');
      if (cadChk) cadChk.checked = true;
    }
    if (map && map.getZoom() < 14) {
      showToast('Mode Cadastre : zoomez au niveau 14+ pour toucher une parcelle.', 'info', 3000);
    }
  });

  document.getElementById('btn-float-adh-validate')?.addEventListener('click', () => {
    if (adherentSelectedCadastre.length === 0) {
      showToast('Touchez au moins une parcelle sur la carte avant de valider.', 'warning', 3000);
      return;
    }
    openAdhesionRequestModal();
  });

  document.getElementById('btn-float-adh-cancel')?.addEventListener('click', () => {
    cancelAdherentDeclarationAndReturnToInfo();
  });

  // Boutons 1 clic « Mes parcelles »
  ['btn-map-my-parcels', 'btn-zoom-my-parcels-desktop', 'btn-zoom-my-parcels-mobile', 'adherent-own-surface-box'].forEach((id) => {
    document.getElementById(id)?.addEventListener('click', () => window.focusAllMyAdherentParcels());
  });

  // Boutons Outils Équipe (Admin / Master)
  document.querySelectorAll('.admin-tool-btn').forEach((btn) => {
    btn.addEventListener('click', () => setAdminTool(btn.getAttribute('data-admin-tool')));
  });

  document.getElementById('btn-tool-cancel')?.addEventListener('click', () => {
    if (currentTool === 'edit_geom') {
      window.cancelGeometryEdit();
      return;
    }
    if (currentTool === 'cutout_split') {
      window.cancelCutoutSplit();
      return;
    }
    setAdminTool(null);
  });

  document.getElementById('btn-cadastre-create-ilot')?.addEventListener('click', () => createAdminIlotFromCadastreSelection('a_verifier'));
  document.getElementById('btn-cadastre-adh-ilot')?.addEventListener('click', () => createAdminIlotFromCadastreSelection('demande_adhesion'));
  document.getElementById('btn-cadastre-clear')?.addEventListener('click', () => {
    adminSelectedCadastre = [];
    updateAdminCadastreHelpUI();
    renderCadastreSelectionLayers();
  });

  document.getElementById('btn-rpg-create-ilot')?.addEventListener('click', () => createAdminIlotFromRpgSelection('a_verifier'));
  document.getElementById('btn-rpg-adh-ilot')?.addEventListener('click', () => createAdminIlotFromRpgSelection('demande_adhesion'));
  document.getElementById('btn-rpg-clear')?.addEventListener('click', () => {
    adminSelectedRpg = [];
    selectionLayerGroup?.clearLayers();
    updateAdminRpgPlusUI();
  });

  document.getElementById('btn-draw-finish')?.addEventListener('click', finishFreehandDrawIlot);
  document.getElementById('btn-draw-undo')?.addEventListener('click', undoLastDrawVertex);
  document.getElementById('btn-merge-confirm')?.addEventListener('click', executeMergeIlots);

  document.getElementById('btn-edit-geom-save')?.addEventListener('click', () => window.saveGeometryEdit());
  document.getElementById('btn-edit-geom-redraw')?.addEventListener('click', () => window.startRedrawInEditGeom());
  document.getElementById('btn-admin-edit-geom-rpg')?.addEventListener('click', () => window.toggleEditGeomRpgMode());
  document.getElementById('btn-admin-edit-geom-eraser')?.addEventListener('click', () => window.toggleEditGeomVertexEraser());
  document.getElementById('btn-edit-geom-cutout')?.addEventListener('click', () => window.switchEditBarToCutoutSplit());

  document.getElementById('btn-cutout-finish')?.addEventListener('click', () => window.finishCutoutSplitParcel());
  document.getElementById('btn-cutout-undo')?.addEventListener('click', undoLastDrawVertex);

  // Liste Îlots : Groupement par communes, Recherche multi-critères, Filtres & Mode Lot
  const btnTree = document.getElementById('btn-toggle-commune-tree');
  btnTree?.addEventListener('click', () => {
    uiState.groupByCommune = !uiState.groupByCommune;
    uiState.openedCommunes.clear();
    btnTree.setAttribute('aria-pressed', String(uiState.groupByCommune));
    btnTree.classList.toggle('bg-slate-900', uiState.groupByCommune);
    btnTree.classList.toggle('text-white', uiState.groupByCommune);
    btnTree.classList.toggle('bg-white', !uiState.groupByCommune);
    btnTree.classList.toggle('text-slate-600', !uiState.groupByCommune);
    renderParcelsOnMapAndList();
  });

  document.getElementById('btn-toggle-batch-mode')?.addEventListener('click', () => {
    if (!isAdmin()) return;
    batchSelectMode = !batchSelectMode;
    if (!batchSelectMode) batchSelectedIds.clear();
    updateBatchBarUI();
    renderParcelsOnMapAndList();
  });

  document.getElementById('btn-batch-select-all')?.addEventListener('click', () => {
    filterParcelsForDisplay().forEach((p) => batchSelectedIds.add(p.id));
    updateBatchBarUI();
    renderParcelsOnMapAndList();
  });

  document.getElementById('btn-batch-clear')?.addEventListener('click', () => {
    batchSelectedIds.clear();
    updateBatchBarUI();
    renderParcelsOnMapAndList();
  });

  const searchInput = document.getElementById('ilot-search-input');
  const btnSearchClear = document.getElementById('btn-ilot-search-clear');
  searchInput?.addEventListener('input', () => {
    uiState.searchQuery = searchInput.value;
    btnSearchClear?.classList.toggle('hidden', !searchInput.value);
    renderParcelsOnMapAndList();
  });
  btnSearchClear?.addEventListener('click', () => {
    if (searchInput) searchInput.value = '';
    uiState.searchQuery = '';
    btnSearchClear.classList.add('hidden');
    renderParcelsOnMapAndList();
  });

  document.getElementById('ilot-status-filter')?.addEventListener('change', (ev) => {
    uiState.statusFilter = ev.target.value || 'all';
    renderParcelsOnMapAndList();
  });
  document.getElementById('ilot-commune-filter')?.addEventListener('change', (ev) => {
    uiState.communeFilter = ev.target.value || 'all';
    renderParcelsOnMapAndList();
  });
  document.getElementById('ilot-culture-filter')?.addEventListener('change', (ev) => {
    uiState.cultureFilter = ev.target.value || 'all';
    renderParcelsOnMapAndList();
  });

  // Modale Fiche Îlot : rattachement Adhérent & actions
  document.getElementById('ilot-admin-member-select')?.addEventListener('change', (ev) => {
    const uid = ev.target.value || '';
    const hiddenUid = document.getElementById('ilot-linked-user-id');
    if (hiddenUid) hiddenUid.value = uid;
    if (!uid) return;

    const member = getKnownAdherentDirectory().find((m) => m.user_id === uid);
    if (!member) return;

    document.getElementById('ilot-app-prenom').value = member.prenom || '';
    document.getElementById('ilot-app-nom').value = member.nom || '';
    document.getElementById('ilot-app-exploitation').value = member.exploitation || '';
    document.getElementById('ilot-app-phone').value = member.phone || '';
    document.getElementById('ilot-app-email').value = member.email || '';
    if (member.name) document.getElementById('ilot-name').value = member.name;
    const comField = document.getElementById('ilot-commune');
    if (comField && !comField.value.trim() && member.commune) {
      comField.value = member.commune;
    }
  });

  ['ilot-app-prenom', 'ilot-app-nom'].forEach((fieldId) => {
    document.getElementById(fieldId)?.addEventListener('input', () => {
      const currentFam = getStatusFamily(document.getElementById('ilot-status')?.value || currentModalDraftParcel?.status);
      if (currentFam !== 'adhesion') return;
      const p = (document.getElementById('ilot-app-prenom')?.value || '').trim();
      const n = (document.getElementById('ilot-app-nom')?.value || '').trim();
      const full = [p, n].filter(Boolean).join(' ').trim();
      if (full) document.getElementById('ilot-name').value = full;
    });
  });

  document.getElementById('form-ilot')?.addEventListener('submit', handleIlotFormSubmit);

  document.getElementById('btn-ilot-recalc-area')?.addEventListener('click', () => {
    if (!currentModalDraftParcel?.geometry) return;
    const st = document.getElementById('ilot-status')?.value || currentModalDraftParcel.status;
    const ha = st === 'interdiction' ? 0 : computeGeojsonAreaHa(currentModalDraftParcel.geometry);
    currentModalDraftParcel.surfaceHa = ha;
    document.getElementById('ilot-surface-ha').value = ha.toFixed(2);
    showToast(`Surface géodésique recalculée : ${formatHa(ha)}`, 'info', 2500);
  });

  document.getElementById('btn-ilot-associer-rpg')?.addEventListener('click', async () => {
    if (!currentModalDraftParcel?.geometry) return;
    setMapStatusPill('Analyse surfacique via les référentiels IGN…', true);
    try {
      const det = await detectIgnThemeCultureOrForest(currentModalDraftParcel.geometry);
      setMapStatusPill('');
      if (det?.formattedString) {
        document.getElementById('ilot-culture').value = det.formattedString;
        showToast(`Associé : ${det.formattedString}`, 'success');
      } else {
        showToast('Aucune culture RPG ou essence BD Forêt® v2 détectée sur cette surface.', 'warning');
      }
    } catch (_) {
      setMapStatusPill('');
      showToast('Erreur lors de la consultation des référentiels IGN.', 'error');
    }
  });

  document.getElementById('btn-ilot-trash')?.addEventListener('click', () => {
    const id = document.getElementById('ilot-id')?.value;
    if (id && typeof window.moveParcelToTrash === 'function') window.moveParcelToTrash(id);
  });
  document.getElementById('btn-ilot-restore')?.addEventListener('click', () => {
    const id = document.getElementById('ilot-id')?.value;
    if (id && typeof window.restoreParcelFromTrash === 'function') window.restoreParcelFromTrash(id);
  });
  document.getElementById('btn-ilot-hard-delete')?.addEventListener('click', () => {
    const id = document.getElementById('ilot-id')?.value;
    if (id && typeof window.hardDeleteParcel === 'function') window.hardDeleteParcel(id);
  });
  document.getElementById('btn-ilot-edit-limits')?.addEventListener('click', () => {
    const id = document.getElementById('ilot-id')?.value;
    if (id) window.startEditParcelGeometry(id);
  });
  document.getElementById('btn-ilot-cutout-split')?.addEventListener('click', () => {
    const id = document.getElementById('ilot-id')?.value;
    if (id) window.startCutoutSplitParcel(id);
  });
  document.getElementById('btn-ilot-confirm-email')?.addEventListener('click', () => {
    const id = document.getElementById('ilot-id')?.value;
    window.confirmAdhesionByEmail(id || null);
  });

  setAdherentPickMode('rpg');
  window.setAdherentDeclarationMode(false);
  updateAdherentToolbarUI();
}
