// #784 R1 — Design Inspector READ module under window.GraneteUI.
// Owns:
// - the Design Inspector read state: binding identity subset (connected +
//   designId + names, render copies only — the binding authority stays in
//   js/granete-model-binding.js), the durable authoring defaults payload
//   (from the DesignInspectorBridge get_design_defaults read), the
//   request correlation token, the presentation-only laneActive guard
//   (hide() relinquishes the lane; render() is a no-op while inactive —
//   responses only refresh the cache, never reopen the view) and the
//   honest render states (loading / ready / empty defaults / unknown
//   material / error+retry)
//
// Does NOT own:
// - the material catalog or role labels (injected: materialById,
//   getRoleLabel, optional getMaterials for the picker's catalog-wide
//   fallback of roles no definition offers — presentation only), the
//   binding truth, the selection
//   truth (js/granete-inspector.js routes the no-selection lane here), any
//   write surface (R1 is READ: the only bridge call it may issue is
//   get_design_defaults; working-copy PUTs/host mutations never happen)
// - session defaults: projectDefaultMaterials in
//   js/granete-material-roles.js stays explicitly TEMPORARY and is never a
//   source of truth here
//
// Consumes:
// - window.sketchup.get_design_defaults(requestId/designId JSON) — the
//   Ruby DesignInspectorBridge answers through GraneteDialog.onDesignDefaults
//   with the same requestId so late responses of a previous design are
//   discarded client-side (#784 design switch).
(function () {
  "use strict";

  window.GraneteUI = window.GraneteUI || {};

  if (window.GraneteUI.designInspector) return;

  var deps = {};
  var state = {
    connected: false,
    designId: null,
    projectId: null,
    projectName: "",
    designName: "",
    status: "idle", // idle | loading | ready | error
    defaults: {},   // role -> material id (durable authoring_defaults)
    workingVersion: null,
    requestId: 0,
    // Presentation-only lane guard (#784 R1 final review): true while the
    // no-selection lane BELONGS to the Design Inspector. hide() relinquishes
    // it (Furniture/Child/Batch own the Inspector then) and render() becomes
    // a no-op — late answers only refresh the cache, they never reopen the
    // view. handleNoSelection() re-claims it.
    laneActive: false,
    // #784 R2: the LOCAL pending draft (role -> material id). It never
    // touches the backend until the explicit Aplicar — one PUT with the
    // client's workingVersion token; the draft clears only on a confirmed
    // answer. Descartar clears it read-only.
    draft: {},
    // #784 R2 final review: the draft is PINNED to the working-copy
    // version it started on. draftBase = {version, defaults} captured at
    // the first pending edit; the render and the Apply token both ride
    // that base. An external newer read NEVER silently rebases the draft —
    // it only flags draftStale so the user sees the honest divergence (the
    // bridge remains the authority that refuses a stale token).
    draftBase: null,
    draftStale: false,
    // #969-c: the fresh working version a conflict refusal carried back —
    // the background auto-sync moves the working copy without any user
    // edit, so a refused Apply offers an EXPLICIT rebase (user consent;
    // never a silent one). null = no rebase offered (keep Descartar-only).
    rebaseVersion: null,
    // #784 R3: the server-side per-item inheritance projection
    // {furnitureInstanceId: {role: {mode, applied, designDefault, needsRollout}}}
    // — the ONLY badge authority. Never derived client-side.
    inheritance: {},
    // #784 R5: the server-side inheritance summary and items projection
    // inheritanceSummary: { role: { role, items, designBacked, needsRollout, designCurrent, overridden } }
    inheritanceSummary: {},
    inheritanceItems: [],
    totalDesignItems: 0,
    // #1252: the server projection of consumed hardware option groups
    // {scope: "design"|"project", groups: [{code, name, optionIds,
    // chosenHardwareId, consumedBy}]} — the ONLY source of the
    // "Herrajes del diseño" card. Null = no ready payload (card hidden).
    hardwareGroups: null,
    // #1587: the impact review on screen {role, materialId, scope,
    // signature, verifying, requestId}; null when the modal is closed.
    rolloutReview: null,
    // #784 R2 final review: one user Apply = exactly one apply request.
    // True from applyDraft() until its correlated answer (or the no-bridge
    // fallback) lands; a binding switch invalidates the in-flight request.
    applyInFlight: false
  };

  var view = null;
  var bodyEl = null;
  var hardwareCardEl = null;
  var hardwareBodyEl = null;
  var designNameEl = null;
  var projectNameEl = null;
  var retryEl = null;
  var footerEl = null;
  var pendingEl = null;
  var discardEl = null;
  var applyEl = null;

  function elements() {
    if (!view) {
      view = document.getElementById("inspector-design-view");
      bodyEl = document.getElementById("design-inspector-body");
      hardwareCardEl = document.getElementById("design-inspector-hardware-card");
      hardwareBodyEl = document.getElementById("design-inspector-hardware-body");
      designNameEl = document.getElementById("design-inspector-design-name");
      projectNameEl = document.getElementById("design-inspector-project-name");
      retryEl = document.getElementById("design-inspector-retry");
      footerEl = document.getElementById("design-inspector-footer");
      pendingEl = document.getElementById("design-inspector-pending");
      discardEl = document.getElementById("design-inspector-discard");
      applyEl = document.getElementById("design-inspector-apply");
      if (retryEl) {
        retryEl.addEventListener("click", function () {
          requestDefaults(true);
          render();
        });
      }
      if (discardEl) {
        discardEl.addEventListener("click", function () {
          discardDraft();
        });
      }
      if (applyEl) {
        applyEl.addEventListener("click", function () {
          applyDraft();
        });
      }
    }
    return view;
  }

  function requireDeps() {
    var missing = ["getRoleLabel", "materialById", "rerenderInspector"].filter(function (name) {
      return typeof deps[name] !== "function";
    });
    if (missing.length > 0) {
      throw new Error("GraneteUI.designInspector.init is required before use; missing deps: " + missing.join(", "));
    }
  }

  function hasDeps(names) {
    return names.every(function (name) { return typeof deps[name] === "function"; });
  }

  // #1198-inspector: hardware group codes ride the SAME design defaults map
  // as material roles (kind=hardware option groups, #1046/#1153). This
  // discriminator splits "Acabados del diseño" from "Herrajes del diseño".
  function isHardwareRole(role) {
    // #1580: every group the server projection lists (hardware, agregado
    // or insert) renders in its own card, never as a material row.
    var projected = (state.hardwareGroups && state.hardwareGroups.groups) || [];
    for (var p = 0; p < projected.length; p++) {
      if (matchRole(projected[p].code, role)) return true;
    }
    if (!hasDeps(["getHardwareGroupCodes"])) return false;
    var codes = deps.getHardwareGroupCodes() || [];
    for (var i = 0; i < codes.length; i++) {
      if (matchRole(codes[i], role)) return true;
    }
    return false;
  }

  // #1580: an agregado group's members are agregados (drawer systems,
  // doors), named from the agregado catalog.
  function agregadoName(id) {
    if (!hasDeps(["agregadoById"])) return null;
    var agr = deps.agregadoById(id);
    return agr && (agr.name || agr.code) ? (agr.name || agr.code) : null;
  }

  var GROUP_KIND_COPY = {
    hardware: { noun: "herraje", unavailable: "Herraje no disponible en el catálogo actual",
      unassigned: "Sin herraje asignado", meta: "Clic para elegir un herraje del catálogo" },
    agregado: { noun: "sistema", unavailable: "Sistema no disponible en el catálogo actual",
      unassigned: "Sin sistema asignado", meta: "Clic para elegir un sistema del catálogo" },
    accessory: { noun: "inserto", unavailable: "Inserto no disponible en el catálogo actual",
      unassigned: "Sin inserto asignado", meta: "Clic para elegir un inserto del juego" }
  };

  function hardwareName(id) {
    if (!hasDeps(["hardwareById"])) return null;
    var hw = deps.hardwareById(id);
    return hw && (hw.name || hw.code) ? (hw.name || hw.code) : null;
  }

  function matchRole(r1, r2) {
    if (!r1 || !r2) return false;
    if (r1 === r2) return true;
    var s1 = String(r1).trim().toUpperCase();
    var s2 = String(r2).trim().toUpperCase();
    if (s1 === s2) return true;
    if ((s1 === "FRENTE" && s2 === "FRENTES") || (s1 === "FRENTES" && s2 === "FRENTE")) return true;
    if ((s1 === "INTERIOR" && s2 === "INTERIORES") || (s1 === "INTERIORES" && s2 === "INTERIOR")) return true;
    return false;
  }

  function findRoleInObject(obj, role) {
    if (!obj || !role) return null;
    if (obj[role] !== undefined) return obj[role];
    for (var k in obj) {
      if (matchRole(k, role)) return obj[k];
    }
    return null;
  }

  // The ONLY bridge call of R1: a read. Correlation = monotonically growing
  // requestId + the current designId; late or foreign responses are
  // discarded in onDesignDefaults.
  function requestDefaults(fresh) {
    requireDeps();
    if (!state.connected || !state.designId) return;
    state.requestId += 1;
    if (fresh || state.status !== "ready") state.status = "loading";
    var payload = { requestId: state.requestId, designId: state.designId };
    if (window.sketchup && typeof window.sketchup.get_design_defaults === "function") {
      window.sketchup.get_design_defaults(JSON.stringify(payload));
    } else {
      state.status = "error";
    }
  }

  // #1581: consumers that seed from the cached defaults (the Biblioteca
  // configurator) are told when a defaults read SETTLES — ready, error,
  // unbound or a draft-pinned answer — so they re-seed what the user did
  // not touch. Optional dependency: this module never knows its consumers.
  function notifyDefaultsSettled() {
    if (typeof deps.onDefaultsSettled === "function") deps.onDefaultsSettled();
  }

  // #784 R3: correlated read of the inheritance projection. A fresh read
  // burns a new requestId so any stale answer of a previous generation is
  // discarded by the correlation guard in onDesignInheritance.
  function requestInheritance(fresh) {
    requireDeps();
    if (!state.connected || !state.designId) return;
    if (fresh) state.requestId += 1;
    var inheritancePayload = { requestId: state.requestId, designId: state.designId };
    if (window.sketchup && typeof window.sketchup.get_design_inheritance === "function") {
      window.sketchup.get_design_inheritance(JSON.stringify(inheritancePayload));
    }
  }

  // #1252: correlated read of the consumed hardware option groups. Rides
  // the SAME requestId generation as the defaults read — one authoritative
  // design read refreshes defaults, inheritance AND hardware groups; a late
  // answer of an older generation is discarded by correlation.
  function requestHardwareGroups() {
    if (!state.connected || !state.designId) return;
    var payload = { requestId: state.requestId, designId: state.designId };
    if (window.sketchup && typeof window.sketchup.get_hardware_groups === "function") {
      window.sketchup.get_hardware_groups(JSON.stringify(payload));
    }
  }

  function materialName(materialId) {
    var material = deps.materialById(materialId);
    return material && material.name ? material.name : null;
  }

  function applyMaterialPick(role, pickedId) {
    if (!role) return;
    var materialId = state.defaults ? findRoleInObject(state.defaults, role) : null;
    var draftKey = role;
    for (var k in state.draft) {
      if (matchRole(k, role)) { draftKey = k; break; }
    }
    if (!pickedId || pickedId === materialId) {
      delete state.draft[draftKey];
    } else {
      state.draft[draftKey] = pickedId;
    }
    if (pendingCount() > 0 && !state.draftBase) {
      // First pending edit pins the draft to the current version.
      state.draftBase = { version: state.workingVersion, defaults: shallowCopy(state.defaults) };
      state.draftStale = false;
    }
    if (pendingCount() === 0) {
      // The draft dissolved back to the durable state: drop the base.
      state.draftBase = null;
      state.draftStale = false;
    }
    render();
  }

  function renderRow(role, materialId, isHw, group) {
    var label = group && group.name ? group.name : deps.getRoleLabel(role);
    var groupKind = (group && GROUP_KIND_COPY[group.kind]) ? group.kind : "hardware";
    var kindCopy = GROUP_KIND_COPY[groupKind];
    var memberName = groupKind === "agregado" ? agregadoName : hardwareName;
    var row = document.createElement("div");
    row.id = "design-inspector-row-" + role;
    row.className = "design-insp-row material-role-block";

    var header = document.createElement("div");
    header.className = "material-role-header";

    var roleEl = document.createElement("span");
    roleEl.className = "material-role-title design-insp-role";
    roleEl.textContent = label;
    header.appendChild(roleEl);

    var drafted = findRoleInObject(state.draft, role);
    var defaultId = findRoleInObject(state.defaults, role);
    var baseChoices = (state.draftBase && state.draftBase.defaults) || state.defaults;
    var baseVal = findRoleInObject(baseChoices, role);

    var changeBtn = null;
    var noMembers = false;
    if (isHw && (group || hasDeps(["getHardwareGroup"]))) {
      // #1198-inspector: hardware group defaults change through the
      // floating hardware catalog (open_hardware_selector, context
      // "design") — never through the finishes catalog. #1580: the
      // members are the SERVER projection's (agregados or kit inserts
      // too; the selector resolves agregado ids natively).
      var hwGroup = group || deps.getHardwareGroup(role);
      var hwOptionIds = (hwGroup && hwGroup.optionIds) || [];
      changeBtn = document.createElement("button");
      changeBtn.id = "design-inspector-change-" + role;
      changeBtn.className = "btn btn-secondary btn-sm design-insp-change";
      changeBtn.style.width = "auto";
      changeBtn.style.padding = "2px 10px";
      changeBtn.style.fontSize = "var(--text-xs)";
      changeBtn.style.lineHeight = "1.4";
      changeBtn.textContent = defaultId || drafted ? "Cambiar" : "Asignar";
      // #1789: un grupo sin miembros activos no tiene nada que ofrecer; con
      // optionIds vacío el selector abriría TODO el catálogo de herrajes y
      // se podría guardar un default que el servidor ignora al componer.
      noMembers = hwOptionIds.length === 0;
      if (noMembers) {
        changeBtn.disabled = true;
        changeBtn.title = "El grupo no tiene miembros activos en el catálogo";
      }
      changeBtn.addEventListener("click", function (evt) {
        if (evt && evt.stopPropagation) evt.stopPropagation();
        if (noMembers) return;
        if (window.sketchup && typeof window.sketchup.open_hardware_selector === "function") {
          window.sketchup.open_hardware_selector(JSON.stringify({
            groupCode: role,
            groupName: label || role,
            currentHardwareId: drafted || materialId || null,
            optionIds: hwOptionIds,
            context: "design"
          }));
        }
      });
      header.appendChild(changeBtn);
    } else if (hasDeps(["getRoleCandidates", "openMaterialPicker"])) {
      changeBtn = document.createElement("button");
      changeBtn.id = "design-inspector-change-" + role;
      changeBtn.className = "btn btn-secondary btn-sm design-insp-change";
      changeBtn.style.width = "auto";
      changeBtn.style.padding = "2px 10px";
      changeBtn.style.fontSize = "var(--text-xs)";
      changeBtn.style.lineHeight = "1.4";
      changeBtn.textContent = defaultId || drafted ? "Cambiar" : "Asignar";
      changeBtn.addEventListener("click", function (evt) {
        if (evt && evt.stopPropagation) evt.stopPropagation();
        var candidates = deps.getRoleCandidates(role);
        var curatedCandidates = (candidates && candidates.length > 0) ? candidates : [];
        var roleCandidates = curatedCandidates;
        if (roleCandidates.length === 0 && hasDeps(["getMaterials"])) {
          roleCandidates = deps.getMaterials().map(function (material) { return material.id || material.materialId; });
        }
        var roleEntry = { role: role, label: label, optionIds: roleCandidates || [] };
        if (window.sketchup && typeof window.sketchup.open_material_selector === "function") {
          window.sketchup.open_material_selector(JSON.stringify({
            role: role,
            roleName: label || role,
            currentMaterialId: drafted || materialId || null,
            context: "design",
            allowedMaterialIds: curatedCandidates
          }));
        } else {
          deps.openMaterialPicker(roleEntry, drafted || materialId, function (pickedId) {
            applyMaterialPick(role, pickedId);
          });
        }
      });
      header.appendChild(changeBtn);
    }
    row.appendChild(header);

    // Selected Preview card (interactive)
    var preview = document.createElement("div");
    preview.className = "material-selected-preview";
    preview.title = isHw ? "Clic para abrir el catálogo de herrajes" : "Clic para abrir el catálogo de acabados";
    preview.setAttribute("role", "button");
    preview.setAttribute("tabindex", "0");
    preview.setAttribute("aria-label", (materialId || drafted ? "Cambiar" : "Asignar") + " " + (isHw ? kindCopy.noun : "acabado") + " de " + label);

    var currentMatId = drafted || defaultId;
    var currentMat = currentMatId ? deps.materialById(currentMatId) : null;
    var currentHw = isHw && currentMatId && hasDeps(["hardwareById"]) ? deps.hardwareById(currentMatId) : null;

    var swatch = document.createElement("div");
    if (isHw) {
      swatch.className = "material-swatch material-swatch--hardware";
      var rawHwImg = currentHw ? (currentHw.imageUrl || currentHw.image_url || currentHw.thumbnailUrl) : null;
      if (rawHwImg) {
        swatch.style.backgroundImage = "url('" + rawHwImg + "')";
        swatch.style.backgroundSize = "contain";
        swatch.style.backgroundRepeat = "no-repeat";
        swatch.style.backgroundPosition = "center";
        swatch.style.backgroundColor = "var(--surface-card)";
      } else {
        swatch.style.display = "inline-flex";
        swatch.style.alignItems = "center";
        swatch.style.justifyContent = "center";
        swatch.style.backgroundColor = "#f1f5f9";
        swatch.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color: var(--text-secondary);"><path d="M12 2.5l8 4.5v10l-8 4.5L4 17V7z"/><circle cx="12" cy="12" r="3"/></svg>';
      }
    } else {
      swatch.className = "material-swatch";
      if (typeof deps.updateMaterialSwatch === "function") {
        deps.updateMaterialSwatch(swatch, currentMat);
      } else if (currentMat) {
        if (currentMat.previewColor) swatch.style.backgroundColor = currentMat.previewColor;
        var textureUrl = currentMat.previewTextureUrl || currentMat.imageUrl;
        if (textureUrl) swatch.style.backgroundImage = "url('" + textureUrl + "')";
      } else {
        swatch.style.backgroundColor = "#f1f5f9";
        swatch.style.border = "1px dashed var(--border-default, #cbd5e1)";
      }
    }
    preview.appendChild(swatch);

    var info = document.createElement("div");
    info.className = "material-selected-info";

    var valueEl = document.createElement("div");
    valueEl.className = "material-selected-name design-insp-value";

    if (isHw) {
      if (drafted && drafted !== baseVal) {
        var hwFrom = (baseVal && (memberName(baseVal) || baseVal)) || "Sin asignar";
        var hwTo = memberName(drafted) || drafted;
        valueEl.textContent = hwFrom + " → " + hwTo;
        valueEl.title = drafted;
        valueEl.className += " design-insp-draft";
      } else if (defaultId) {
        var hwValue = memberName(defaultId);
        if (hwValue) {
          valueEl.textContent = hwValue;
        } else {
          valueEl.textContent = kindCopy.unavailable;
          valueEl.title = defaultId;
          valueEl.className += " design-insp-unavailable";
        }
      } else {
        valueEl.textContent = kindCopy.unassigned;
        valueEl.className += " design-insp-unassigned";
        valueEl.style.color = "var(--text-muted)";
        valueEl.style.fontWeight = "normal";
      }
    } else if (drafted && drafted !== baseVal) {
      var from = (baseVal && (materialName(baseVal) || baseVal)) || "Sin asignar";
      var to = materialName(drafted) || drafted;
      valueEl.textContent = from + " → " + to;
      valueEl.title = drafted;
      valueEl.className += " design-insp-draft";
    } else if (defaultId) {
      var value = materialName(defaultId);
      if (value) {
        valueEl.textContent = value;
      } else {
        valueEl.textContent = "Material no disponible en el catálogo actual";
        valueEl.title = defaultId;
        valueEl.className += " design-insp-unavailable";
      }
    } else {
      valueEl.textContent = "Sin default asignado";
      valueEl.className += " design-insp-unassigned";
      valueEl.style.color = "var(--text-muted)";
      valueEl.style.fontWeight = "normal";
    }
    info.appendChild(valueEl);

    var metaEl = document.createElement("div");
    metaEl.className = "material-selected-meta";
    if (isHw) {
      metaEl.textContent = noMembers ? "Sin miembros activos en el catálogo" : kindCopy.meta;
    } else if (currentMat) {
      var parts = [];
      if (currentMat.code) parts.push(currentMat.code);
      if (currentMat.thicknessMm) parts.push(currentMat.thicknessMm + " mm");
      if (currentMat.grain) parts.push("Veta");
      if (currentMat.manufacturer) parts.push(currentMat.manufacturer);
      metaEl.textContent = parts.length > 0 ? parts.join(" · ") : "Acabado de catálogo";
    } else {
      metaEl.textContent = "Clic para elegir un acabado del catálogo";
    }
    info.appendChild(metaEl);
    preview.appendChild(info);

    var chevron = document.createElement("span");
    chevron.className = "material-chevron";
    if (typeof deps.icon === "function") {
      chevron.innerHTML = deps.icon("chevron-right", 16);
    } else {
      chevron.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>';
    }
    preview.appendChild(chevron);

    if (noMembers) {
      preview.setAttribute("aria-disabled", "true");
      preview.setAttribute("tabindex", "-1");
      preview.title = "El grupo no tiene miembros activos en el catálogo";
    }
    preview.addEventListener("click", function () {
      if (changeBtn && !noMembers) {
        changeBtn.click();
      }
    });

    row.appendChild(preview);

    // #784 R5: explicit rollout action to roll the default across existing furniture
    var summary = findRoleInObject(state.inheritanceSummary, role);
    var effectiveMatId = defaultId || drafted;
    if (effectiveMatId && summary && summary.items > 0) {
      var rolloutBtn = document.createElement("button");
      rolloutBtn.id = "design-inspector-rollout-" + role;
      rolloutBtn.className = "btn btn-secondary btn-sm design-insp-rollout";
      rolloutBtn.style.width = "100%";
      rolloutBtn.style.marginTop = "var(--space-2)";
      rolloutBtn.style.fontSize = "var(--text-xs)";
      rolloutBtn.style.padding = "var(--space-2) var(--space-3)";
      rolloutBtn.textContent = "Aplicar a muebles existentes…";
      if (pendingCount() > 0) {
        rolloutBtn.disabled = true;
        rolloutBtn.title = "Aplicá o descartá los cambios pendientes del diseño primero";
      } else {
        rolloutBtn.addEventListener("click", function () {
          openImpactReviewModal(role);
        });
      }
      row.appendChild(rolloutBtn);

      // #1587: furniture left «Personalizado» (e.g. by the #1577 seeding
      // bug) goes back to the design value from here, per role, with the
      // server's count. Same impact review as above, opened on the replace
      // scope: the user sees every count and confirms explicitly.
      // The label promises the replace batch the review will show (inherit +
      // definition + custom, all from the server projection), so the count
      // on the button and «Aplicar a N» in the review always agree.
      var overridden = summary.overridden || 0;
      var restoreCount = overridden > 0 ? rolloutPlan(role, findRoleInObject(state.defaults, role)).replace.length : 0;
      if (restoreCount > 0) {
        var restoreBtn = document.createElement("button");
        restoreBtn.id = "design-inspector-restore-" + role;
        restoreBtn.className = "btn btn-ghost btn-sm design-insp-restore";
        restoreBtn.style.width = "100%";
        restoreBtn.style.marginTop = "var(--space-1)";
        restoreBtn.style.fontSize = "var(--text-xs)";
        restoreBtn.style.padding = "var(--space-2) var(--space-3)";
        restoreBtn.textContent = "Volver " + restoreCount + (restoreCount === 1 ? " mueble" : " muebles") +
          " al valor del diseño…";
        if (pendingCount() > 0) {
          restoreBtn.disabled = true;
          restoreBtn.title = "Aplicá o descartá los cambios pendientes del diseño primero";
        } else {
          restoreBtn.addEventListener("click", function () {
            openImpactReviewModal(role, { scope: "replace" });
          });
        }
        row.appendChild(restoreBtn);
      }
    }
    return row;
  }

  function ensureRolloutElements() {
    var modal = document.getElementById("design-rollout-modal");
    if (!modal) {
      modal = document.createElement("div");
      modal.id = "design-rollout-modal";
      modal.className = "selector-modal-backdrop";
      modal.style.display = "none";
      if (document.body && typeof document.body.appendChild === "function") {
        document.body.appendChild(modal);
      }
    }
    var title = document.getElementById("design-rollout-modal-title") || document.createElement("h2");
    title.id = "design-rollout-modal-title";
    var closeBtn = document.getElementById("btn-design-rollout-close") || document.createElement("button");
    closeBtn.id = "btn-design-rollout-close";
    var statsContainer = document.getElementById("design-rollout-stats") || document.createElement("div");
    statsContainer.id = "design-rollout-stats";
    var scopePreserve = document.getElementById("rollout-scope-preserve") || document.createElement("input");
    scopePreserve.id = "rollout-scope-preserve";
    scopePreserve.type = "radio";
    scopePreserve.name = "design-rollout-scope";
    scopePreserve.value = "preserve";
    var scopeReplace = document.getElementById("rollout-scope-replace") || document.createElement("input");
    scopeReplace.id = "rollout-scope-replace";
    scopeReplace.type = "radio";
    scopeReplace.name = "design-rollout-scope";
    scopeReplace.value = "replace";
    var cancelBtn = document.getElementById("btn-design-rollout-cancel") || document.createElement("button");
    cancelBtn.id = "btn-design-rollout-cancel";
    var applyBtn = document.getElementById("btn-design-rollout-apply") || document.createElement("button");
    applyBtn.id = "btn-design-rollout-apply";
    var status = document.getElementById("design-rollout-status");

    return {
      modal: modal,
      title: title,
      closeBtn: closeBtn,
      statsContainer: statsContainer,
      scopePreserve: scopePreserve,
      scopeReplace: scopeReplace,
      cancelBtn: cancelBtn,
      applyBtn: applyBtn,
      status: status
    };
  }

  function hideRolloutModal() {
    state.rolloutReview = null;
    var modal = document.getElementById("design-rollout-modal");
    if (modal) modal.style.display = "none";
  }

  // #1587: the impact review names the member with the catalog it belongs
  // to — finishes, hardware or agregados (drawer systems). A hardware row
  // used to show the raw id because only the finishes catalog was asked.
  function rolloutMemberName(id) {
    if (!id) return null;
    return materialName(id) || hardwareName(id) || agregadoName(id) || null;
  }

  function hardwareGroupRow(role) {
    var groups = (state.hardwareGroups && state.hardwareGroups.groups) || [];
    for (var i = 0; i < groups.length; i++) {
      if (matchRole(groups[i].code, role)) return groups[i];
    }
    return null;
  }

  function rolloutBatchEntry(item, role, materialId) {
    var actualRoleKey = role;
    if (item.roles) {
      for (var k in item.roles) {
        if (matchRole(k, role)) { actualRoleKey = k; break; }
      }
    }
    var choices = {};
    choices[actualRoleKey] = materialId;
    var modes = {};
    modes[actualRoleKey] = "design";
    return {
      instanceId: item.furnitureInstanceId,
      definitionId: item.furnitureDefinitionId,
      materialChoices: choices,
      materialChoiceModes: modes
    };
  }

  // #784 R5: counts and the batch selection derive from the SAME per-item
  // server projection (explicit modes; equality only decides whether a value
  // still differs, mirroring the server's own needsRollout rule), so the
  // modal can never promise a count the dispatch then misses.
  // Preserve scope: everything that is NOT an explicit user exception —
  // design-lineage items behind the default AND definition-fallback items
  // still carrying a different value both adopt the design default. Replace
  // scope additionally forces explicit overrides.
  // #1587: the signature captures the role state of EVERY compatible item,
  // so a confirmation can prove the set did not change since it was shown.
  function rolloutPlan(role, materialId) {
    var plan = { inheritCount: 0, definitionCount: 0, customCount: 0, preserve: [], replace: [], signature: "" };
    var parts = [];
    (state.inheritanceItems || []).forEach(function (item) {
      var r = item.roles && findRoleInObject(item.roles, role);
      if (!r) return;
      parts.push([item.furnitureInstanceId, r.mode, r.applied || "", r.needsRollout === true ? "1" : "0"].join(":"));
      var inherits = r.mode === "design" && r.needsRollout === true;
      var adopts = r.mode === "definition" && r.applied !== materialId;
      var custom = r.mode === "override";
      if (inherits) plan.inheritCount += 1;
      else if (adopts) plan.definitionCount += 1;
      else if (custom) plan.customCount += 1;
      if (!inherits && !adopts && !custom) return;
      var entry = rolloutBatchEntry(item, role, materialId);
      if (inherits || adopts) plan.preserve.push(entry);
      plan.replace.push(entry);
    });
    parts.sort();
    plan.signature = (materialId || "") + "|" + parts.join(",");
    return plan;
  }

  // kind "error": nothing was verified; otherwise a warning (the set moved).
  function setRolloutStatus(els, text, kind) {
    if (!els.status) return;
    els.status.textContent = text || "";
    els.status.style.display = text ? "block" : "none";
    els.status.style.color = kind === "error" ? "var(--danger-600)" : "var(--warning-700)";
  }

  // #1587: the confirmation read is the FULL authoritative design read
  // (defaults → inheritance + hardware groups), so it never orphans a
  // pending refresh and it also sees a design default changed elsewhere.
  // Any answer correlated at or after the confirmation's requestId is
  // fresh: a later bump (a re-render of the no-selection lane) re-issues
  // the same chain under a newer id, which still completes the review.
  function verifyingReview(payloadRequestId) {
    var review = state.rolloutReview;
    if (!review || !review.verifying || review.requestId === null) return null;
    return payloadRequestId >= review.requestId ? review : null;
  }

  function addRolloutStat(container, id, text) {
    var stat = document.createElement("div");
    stat.id = id;
    stat.className = "rollout-stat";
    stat.textContent = text;
    container.appendChild(stat);
  }

  // Paints the counts of the CURRENT projection and keeps the chosen scope.
  // Returns the plan the counts came from.
  function fillRolloutReview(els, review) {
    var plan = rolloutPlan(review.role, review.materialId);
    var summary = findRoleInObject(state.inheritanceSummary, review.role) || { items: 0 };
    var compatible = summary.items || 0;
    var total = state.totalDesignItems || compatible;
    var unsupported = Math.max(0, total - compatible);

    els.statsContainer.innerHTML = "";
    addRolloutStat(els.statsContainer, "rollout-stat-compatible",
      compatible + (compatible === 1 ? " mueble compatible" : " muebles compatibles"));
    addRolloutStat(els.statsContainer, "rollout-stat-inherit",
      plan.inheritCount + (plan.inheritCount === 1 ? " heredará/cambiará" : " heredarán/cambiarán"));
    // #784 R5: definition-backed furniture materialized the curated
    // fallback at insertion (nobody chose it); the rollout adopts the
    // design default for them and the impact review says so explicitly.
    addRolloutStat(els.statsContainer, "rollout-stat-definition",
      plan.definitionCount + (plan.definitionCount === 1
        ? " usará el default del diseño (fallback de definición)"
        : " usarán el default del diseño (fallback de definición)"));
    addRolloutStat(els.statsContainer, "rollout-stat-custom",
      plan.customCount + (plan.customCount === 1 ? " tiene personalización" : " tienen personalización"));
    addRolloutStat(els.statsContainer, "rollout-stat-unsupported",
      unsupported + (unsupported === 1 ? " no admite este rol" : " no admiten este rol"));

    var count = els.scopeReplace.checked ? plan.replace.length : plan.preserve.length;
    els.applyBtn.textContent = "Aplicar a " + count;
    els.applyBtn.disabled = (count === 0);
    return plan;
  }

  function dispatchRollout(els, items) {
    if (items.length === 0) {
      hideRolloutModal();
      return;
    }
    if (window.GraneteMutation && typeof window.GraneteMutation.submitBatchUpdate === "function") {
      var result = window.GraneteMutation.submitBatchUpdate(items);
      if (result === "busy") {
        if (typeof deps.showToast === "function") deps.showToast("error", "Ya hay una mutación en curso.");
        return;
      }
      if (result === "unavailable") {
        if (typeof deps.showToast === "function") {
          deps.showToast("error", "La edición por lote no está disponible fuera de SketchUp.");
        }
        return;
      }
    }
    hideRolloutModal();
  }

  // #1587: the fresh projection answered the confirmation. Same set as the
  // one the user reviewed → dispatch exactly that batch. Anything changed in
  // between (another session, the web, an Inspector edit) → nothing is
  // written: the review repaints the new counts and asks to confirm again.
  function completeRolloutVerification() {
    var review = state.rolloutReview;
    if (!review) return;
    review.verifying = false;
    review.requestId = null;
    var els = ensureRolloutElements();
    els.applyBtn.removeAttribute && els.applyBtn.removeAttribute("aria-busy");
    var reviewedSignature = review.signature;
    // The fresh read may carry another design default for the role.
    review.materialId = findRoleInObject(state.defaults, review.role);
    paintRolloutTitle(els, review);
    var plan = fillRolloutReview(els, review);
    if (plan.signature !== reviewedSignature) {
      setRolloutStatus(els, "Los muebles o el valor del diseño cambiaron desde que abriste esta revisión. Revisá el nuevo conteo y confirmá de nuevo.");
      return;
    }
    setRolloutStatus(els, "");
    dispatchRollout(els, review.scope === "replace" ? plan.replace : plan.preserve);
  }

  function failRolloutVerification() {
    var review = state.rolloutReview;
    if (!review) return;
    review.verifying = false;
    review.requestId = null;
    var els = ensureRolloutElements();
    els.applyBtn.removeAttribute && els.applyBtn.removeAttribute("aria-busy");
    fillRolloutReview(els, review);
    setRolloutStatus(els, "No se pudo verificar el conteo con el servidor. No se aplicó nada; probá de nuevo.", "error");
  }

  // opts.scope === "replace" opens the review with the replace scope chosen
  // (#1587 shortcut «Volver N muebles al valor del diseño»); the user still
  // sees every count and confirms explicitly.
  function paintRolloutTitle(els, review) {
    var group = hardwareGroupRow(review.role);
    var label = (group && group.name) ||
      (typeof deps.getRoleLabel === "function" && deps.getRoleLabel(review.role)) || review.role;
    els.title.textContent = "Aplicar " + (rolloutMemberName(review.materialId) || review.materialId) + " a " + label;
  }

  function openImpactReviewModal(role, opts) {
    var els = ensureRolloutElements();
    var materialId = findRoleInObject(state.defaults, role);
    var review = { role: role, materialId: materialId, verifying: false, requestId: null, scope: null, signature: null };
    state.rolloutReview = review;

    paintRolloutTitle(els, review);
    var replace = !!(opts && opts.scope === "replace");
    els.scopePreserve.checked = !replace;
    els.scopeReplace.checked = replace;
    setRolloutStatus(els, "");
    fillRolloutReview(els, review);

    function onScopeChange() {
      if (review.verifying) return;
      fillRolloutReview(els, review);
    }
    els.scopePreserve.onchange = onScopeChange;
    els.scopeReplace.onchange = onScopeChange;

    els.closeBtn.onclick = hideRolloutModal;
    els.cancelBtn.onclick = hideRolloutModal;

    // #1587: confirming re-reads the server projection first. The batch is
    // dispatched only when the fresh answer still shows the exact set the
    // user reviewed (completeRolloutVerification).
    els.applyBtn.onclick = function () {
      if (els.applyBtn.disabled || review.verifying || state.rolloutReview !== review) return;
      review.scope = els.scopeReplace.checked ? "replace" : "preserve";
      review.signature = rolloutPlan(role, review.materialId).signature;
      // A design Apply in flight owns the current requestId: a new read
      // would orphan its answer (same guard as refreshDefaults).
      if (state.applyInFlight || pendingCount() > 0) {
        setRolloutStatus(els, "Hay un cambio del diseño sin terminar. Esperá a que se aplique y confirmá de nuevo.");
        return;
      }
      if (!(window.sketchup && typeof window.sketchup.get_design_defaults === "function" &&
            typeof window.sketchup.get_design_inheritance === "function")) {
        setRolloutStatus(els, "No se pudo verificar el conteo con el servidor. No se aplicó nada; probá de nuevo.", "error");
        return;
      }
      review.verifying = true;
      setRolloutStatus(els, "");
      els.applyBtn.disabled = true;
      els.applyBtn.textContent = "Verificando…";
      if (els.applyBtn.setAttribute) els.applyBtn.setAttribute("aria-busy", "true");
      requestDefaults(false);
      review.requestId = state.requestId;
    };

    els.modal.style.display = "flex";
  }

  // ANY real binding change (design switch or unbound) invalidates every
  // in-flight request — reads AND applies. A late answer of the previous
  // design can never pass the requestId correlation again, so it can never
  // run a fail-closed, show a conflict or alter the new design's state.
  function invalidateBindingRequests() {
    state.requestId += 1;
    state.applyInFlight = false;
  }

  function pendingCount() {
    var count = 0;
    for (var role in state.draft) {
      var curVal = findRoleInObject(state.defaults, role);
      if (curVal !== state.draft[role]) count += 1;
    }
    return count;
  }

  function renderFooter() {
    if (!footerEl) return;
    var pending = pendingCount();
    var conflict = state.conflict;
    var visible = state.laneActive && state.connected &&
      (pending > 0 || !!conflict);
    footerEl.style.display = visible ? "block" : "none";
    if (!visible) {
      // A hidden footer must not leave a stale disabled state behind.
      applyEl.disabled = false;
      return;
    }
    if (conflict) {
      pendingEl.textContent = conflict;
      // #969-c: a refusal that carried the fresh working version offers the
      // explicit rebase through the SAME apply button — the user consents
      // to applying the seen draft onto the newer server state.
      if (state.rebaseVersion) {
        applyEl.textContent = "Actualizar y aplicar";
        applyEl.disabled = state.applyInFlight;
      } else {
        applyEl.textContent = "Aplicar";
        applyEl.disabled = true;
      }
    } else if (state.draftStale) {
      applyEl.textContent = "Aplicar";
      pendingEl.textContent = "El diseño cambió en el servidor; tus cambios quedaron sobre la versión anterior.";
      applyEl.disabled = false;
    } else {
      applyEl.textContent = "Aplicar";
      pendingEl.textContent = pending === 1 ? "1 cambio pendiente" : pending + " cambios pendientes";
      // #784 R2 final review: Aplicar disabled while the apply is in flight.
      applyEl.disabled = state.applyInFlight;
    }
  }

  function renderBody() {
    bodyEl.innerHTML = "";
    if (state.status === "loading") {
      var loading = document.createElement("p");
      loading.className = "design-insp-state";
      loading.textContent = "Cargando configuración del Diseño…";
      bodyEl.appendChild(loading);
      return;
    }
    if (state.status === "error") {
      var error = document.createElement("p");
      error.className = "design-insp-state design-insp-error";
      error.textContent = "No se pudo cargar la configuración del Diseño.";
      bodyEl.appendChild(error);
      if (retryEl) retryEl.style.display = "inline-block";
      return;
    }
    if (retryEl) retryEl.style.display = "none";
    if (state.conflict) {
      var conflictNote = document.createElement("p");
      conflictNote.className = "design-insp-state design-insp-error";
      conflictNote.textContent = state.conflict;
      bodyEl.appendChild(conflictNote);
    }

    function discoveredRoles() {
      var list = [];
      function addRole(r) {
        if (!r) return;
        for (var i = 0; i < list.length; i++) {
          if (matchRole(list[i], r)) return;
        }
        list.push(r);
      }
      for (var k in state.defaults) addRole(k);
      for (var d in state.draft) addRole(d);
      if (state.inheritanceSummary) {
        for (var s in state.inheritanceSummary) addRole(s);
      }
      if (typeof deps.getAvailableRoles === "function") {
        var avail = deps.getAvailableRoles() || [];
        for (var j = 0; j < avail.length; j++) addRole(avail[j]);
      }
      return list.sort();
    }

    var roles = discoveredRoles();
    var materialRoles = [];
    for (var r = 0; r < roles.length; r++) {
      // #1198/#1252: hardware group keys ride the same defaults map — they
      // render in "Herrajes del diseño" (endpoint-driven), never here.
      if (!isHardwareRole(roles[r])) materialRoles.push(roles[r]);
    }

    if (materialRoles.length === 0) {
      var empty = document.createElement("p");
      empty.className = "design-insp-state";
      empty.textContent = "Sin defaults configurados todavía";
      bodyEl.appendChild(empty);
    } else {
      for (var i = 0; i < materialRoles.length; i++) {
        bodyEl.appendChild(renderRow(materialRoles[i], state.defaults[materialRoles[i]], false));
      }
    }
    var note = document.createElement("p");
    note.className = "design-insp-note";
    note.textContent = "Estos valores se usarán como defaults del Diseño.";
    bodyEl.appendChild(note);

    // #1252: "Herrajes del diseño" renders from the SERVER projection of
    // consumed por-grupo demand (design scope, project fallback) — never
    // from locally-derived roles: the server is the only authority for what
    // the furniture consumes. Fail-closed: no ready payload, no card.
    // #1580: three blocks — herrajes, sistemas (agregado groups) and
    // insertos (kit accessory groups). An insert is offered only under the
    // drawer system it belongs to: the current (drafted or saved) default
    // of an agregado group must be one of the group's agregadoIds.
    var hardwareGroups = state.hardwareGroups;
    var hwGroupRows = (hardwareGroups && hardwareGroups.groups) || [];
    var blocks = { hardware: [], agregado: [], accessory: [] };
    var chosenAgregados = {};
    for (var g = 0; g < hwGroupRows.length; g++) {
      if (hwGroupRows[g].kind !== "agregado") continue;
      var agrChoice = findRoleInObject(state.draft, hwGroupRows[g].code) ||
        findRoleInObject(state.defaults, hwGroupRows[g].code);
      if (agrChoice) chosenAgregados[agrChoice] = true;
    }
    for (var b = 0; b < hwGroupRows.length; b++) {
      var row = hwGroupRows[b];
      var kind = blocks[row.kind] ? row.kind : "hardware";
      if (kind === "accessory") {
        var offered = false;
        for (var a = 0; a < (row.agregadoIds || []).length; a++) {
          if (chosenAgregados[row.agregadoIds[a]]) offered = true;
        }
        if (!offered) continue;
      }
      blocks[kind].push(row);
    }
    var visibleRows = blocks.hardware.length + blocks.agregado.length + blocks.accessory.length;
    if (hardwareCardEl) hardwareCardEl.style.display = visibleRows > 0 ? "block" : "none";
    if (hardwareBodyEl) {
      hardwareBodyEl.innerHTML = "";
      if (visibleRows > 0) {
        if (hardwareGroups.scope === "project") {
          var scopeNote = document.createElement("p");
          scopeNote.className = "design-insp-note";
          scopeNote.textContent = "Este mueble no consume grupos de herrajes todavía — grupos usados por los modelos del proyecto:";
          hardwareBodyEl.appendChild(scopeNote);
        }
        // Only with more than one block do the sub-headings help: a design
        // that consumes hardware alone keeps the #1252 card as it was.
        var showHeadings = (blocks.agregado.length + blocks.accessory.length) > 0;
        var BLOCK_TITLES = { hardware: "Herrajes", agregado: "Sistemas", accessory: "Insertos" };
        ["hardware", "agregado", "accessory"].forEach(function (blockKind) {
          var list = blocks[blockKind];
          if (list.length === 0) return;
          if (showHeadings) {
            var heading = document.createElement("p");
            heading.id = "design-inspector-hardware-block-" + blockKind;
            heading.className = "design-insp-block-title";
            heading.textContent = BLOCK_TITLES[blockKind];
            hardwareBodyEl.appendChild(heading);
          }
          for (var h = 0; h < list.length; h++) {
            var hwCode = list[h].code;
            hardwareBodyEl.appendChild(renderRow(hwCode, state.defaults[hwCode], true,
              blockKind === "hardware" ? null : list[h]));
          }
        });
      }
    }
  }

  function render() {
    if (!state.laneActive || !elements() || !state.connected) return;
    designNameEl.textContent = state.designName || "";
    projectNameEl.textContent = state.projectName || "";
    renderBody();
    renderFooter();
    view.style.display = "block";
  }

  function hide() {
    state.laneActive = false;
    // #1137: the opening card belongs to this lane — deactivate with it.
    if (!elements()) return;
    view.style.display = "none";
  }

  // #784 R2: Descartar is read-only — it clears the LOCAL draft only.
  function discardDraft() {
    state.draft = {};
    state.draftBase = null;
    state.draftStale = false;
    state.rebaseVersion = null;
    state.conflict = null; // a fresh start after a deliberate discard
    render();
  }

  function shallowCopy(map) {
    var copy = {};
    for (var key in map) copy[key] = map[key];
    return copy;
  }

  // #784 R2: Aplicar — exactly ONE working-copy PUT with the client's
  // workingVersion token and the merged durable ∪ draft block. The answer
  // (onDesignDefaultsApplied) clears the draft only on success.
  function applyDraft() {
    requireDeps();
    if (state.applyInFlight) return; // one user Apply = one request
    var pending = pendingCount();
    if (pending === 0 || !state.connected) return;
    // #969-c: a conflicted Apply that carries a fresh version IS the user's
    // explicit rebase consent — pin the seen draft onto the fresh state and
    // proceed under the same one-write rule. Never a silent rebase: this
    // path only runs from the "Actualizar y aplicar" click.
    if (state.conflict && state.rebaseVersion) {
      if (state.draftBase) {
        state.draftBase.version = state.rebaseVersion;
      } else {
        state.draftBase = { version: state.rebaseVersion, defaults: shallowCopy(state.defaults) };
      }
      state.workingVersion = state.rebaseVersion;
      state.draftStale = false;
      state.conflict = null;
      state.rebaseVersion = null;
    }
    // #784 R2 final review: the Apply token is the DRAFT BASE version —
    // the working copy state the pending edits were made against — never
    // a silently refreshed newer version.
    var token = (state.draftBase && state.draftBase.version) || state.workingVersion;
    if (!token) return;
    var merged = {};
    var baseChoices = (state.draftBase && state.draftBase.defaults) || state.defaults;
    for (var role in baseChoices) merged[role] = baseChoices[role];
    for (var draftRole in state.draft) {
      var targetKey = draftRole;
      for (var mKey in merged) {
        if (matchRole(mKey, draftRole)) {
          delete merged[mKey];
          targetKey = mKey;
          break;
        }
      }
      merged[targetKey] = state.draft[draftRole];
    }
    state.requestId += 1;
    state.conflict = null;
    state.rebaseVersion = null;
    state.applyInFlight = true;
    render(); // Aplicar disabled immediately
    var payload = {
      requestId: state.requestId,
      designId: state.designId,
      expectedWorkingVersion: token,
      authoringDefaults: { materialChoices: merged },
      // #969d: the draft's seen base rides the write so the bridge can prove
      // the defaults the user saw are the server's current ones and
      // auto-advance past a background auto-sync bump — first-click apply.
      // A real defaults drift still refuses with the explicit rebase offer.
      draftBase: { version: token, defaults: baseChoices }
    };
    if (window.sketchup && typeof window.sketchup.apply_design_defaults === "function") {
      window.sketchup.apply_design_defaults(JSON.stringify(payload));
    } else {
      state.applyInFlight = false;
      state.conflict = "Granete no está disponible en este momento.";
      render();
    }
  }

  return window.GraneteUI.designInspector = {
    init: function (injected) { deps = injected || {}; },

    // The binding status fan-out (from the onModelBindingStatus
    // orchestrator). Render-copy identity only; the binding authority
    // stays in the model binding module. A design switch INVALIDATES the
    // cached defaults: the previous design's values stop being truth.
    onBindingStatus: function (status) {
      var binding = (status && status.binding) || {};
      var connected = !!(status && status.state === "connected" && binding.designId);
      var designChanged = connected && state.designId !== binding.designId;
      state.connected = connected;
      if (!connected) {
        state.designId = null;
        state.defaults = {};
        state.workingVersion = null;
        state.status = "idle";
        state.draft = {};
        state.draftBase = null;
        state.draftStale = false;
        state.rebaseVersion = null;
        state.conflict = null;
        state.inheritance = {};
        state.inheritanceSummary = {};
        state.inheritanceItems = [];
        state.totalDesignItems = 0;
        state.hardwareGroups = null;
        hideRolloutModal();
        // The authority is gone: every in-flight request is dead.
        invalidateBindingRequests();
      } else {
        state.designId = binding.designId;
        state.projectId = binding.projectId || null;
        state.projectName = binding.projectName || "";
        state.designName = binding.designName || "";
        if (designChanged) {
          state.defaults = {};
          state.workingVersion = null;
          state.status = "idle";
          state.draft = {};
          state.draftBase = null;
          state.draftStale = false;
          state.rebaseVersion = null;
          state.conflict = null;
          state.inheritance = {};
          state.inheritanceSummary = {};
          state.inheritanceItems = [];
          state.totalDesignItems = 0;
          state.hardwareGroups = null;
          hideRolloutModal();
          // A design switch kills every in-flight request of the old one.
          invalidateBindingRequests();
        }
      }
      if (typeof deps.rerenderInspector === "function") deps.rerenderInspector();
    },

    // Called by the inspector when the selection lane is empty. Returns
    // true when the Design Inspector takes the lane (bound Design); false
    // keeps the legacy empty state (unbound). #846 loading policy: a
    // cached ready payload renders immediately (no flash), with at most
    // one silent refresh in flight.
    handleNoSelection: function () {
      if (!state.connected) {
        hide();
        return false;
      }
      state.laneActive = true;
      if (pendingCount() > 0) {
        // #784 R2 final review: a pending draft is pinned to its base
        // version — silent refreshes are SUPPRESSED so the working copy
        // can never drift under the draft before Apply.
        render();
        return true;
      }
      if (state.status === "ready") {
        requestDefaults(false); // silent refresh, keeps rendered values
      } else {
        requestDefaults(true);
      }
      render();
      return true;
    },

    // Bridge answer. Discards anything that is not the CURRENT request of
    // the CURRENT design — late responses of a previous design can never
    // overwrite the switch target.
    onDesignDefaults: function (payload) {
      if (!payload || payload.requestId !== state.requestId) return;
      var verifying = !!verifyingReview(payload.requestId);
      if (payload.status === "ready") {
        if (!state.connected || payload.designId !== state.designId) {
          if (verifying) failRolloutVerification();
          return;
        }
        var choices = (payload.authoringDefaults && payload.authoringDefaults.materialChoices) || {};
        if (state.draftBase && payload.workingVersion !== state.draftBase.version) {
          // A pinned draft exists and the server moved on: the draft is
          // NEVER rebased. Keep the base as the on-screen truth, flag the
          // divergence honestly; the bridge refuses a stale token at Apply.
          state.draftStale = true;
          render();
          notifyDefaultsSettled();
          if (verifying) failRolloutVerification();
          return;
        }
        state.defaults = choices;
        state.workingVersion = payload.workingVersion || null;
        state.status = "ready";
        state.rebaseVersion = null;
        state.conflict = null;
        requestInheritance();
        // #1252: same authoritative read refreshes the hardware groups —
        // the server projection is the card's only source.
        requestHardwareGroups();
        render();
        notifyDefaultsSettled();
        // #1137: the «Apertura» card rides the same lane — one refresh per
        // authoritative design read; it renders and saves through its own
        // bridge commands and never touches this module's state.
      } else if (payload.status === "error") {
        state.status = "error";
        render();
        notifyDefaultsSettled();
        if (verifying) failRolloutVerification();
      } else if (payload.status === "unbound" || payload.status === "stale_binding") {
        // #1587: no binding, no review — a pending confirmation writes nothing.
        hideRolloutModal();
        // The model is no longer bound to the requested design. FAIL CLOSED
        // immediately: the rendered values of the previous design can never
        // stay on screen. Clear the cached identity AND defaults (the
        // stale_binding's own designId is NEVER adopted here —
        // onModelBindingStatus is the only binding authority), mark
        // disconnected, hide the view and rerender the Inspector into the
        // safe empty/binding lane. No authority means no re-fetch either.
        state.connected = false;
        state.designId = null;
        state.projectId = null;
        state.projectName = "";
        state.designName = "";
        state.defaults = {};
        state.workingVersion = null;
        state.status = "idle";
        hide();
        if (typeof deps.rerenderInspector === "function") deps.rerenderInspector();
        notifyDefaultsSettled();
      }
    },

    // #1581: an explicit, silent defaults read for consumers outside the
    // no-selection lane (the Biblioteca configurator on open). Returns true
    // only when a read was actually issued. It is REFUSED while a draft is
    // pending (#784 R2: the working copy never drifts under a pinned draft)
    // and while an Apply is in flight (a new requestId would orphan its
    // answer) — the caller then keeps the cached values, exactly as today.
    refreshDefaults: function () {
      if (!state.connected || !state.designId) return false;
      if (state.applyInFlight || pendingCount() > 0) return false;
      requestDefaults(false);
      return state.status !== "error";
    },

    // #784 R2: the apply answer. Correlated like the reads — a late or
    // foreign answer never touches the draft. ok refreshes the cached
    // defaults + workingVersion and clears the draft; conflict keeps the
    // draft and shows the honest reason (no fake success); the
    // unbound/stale_binding shapes fail closed exactly like the reads.
    onDesignDefaultsApplied: function (payload) {
      // Foreign/late answers (a switched or unbound binding invalidates the
      // requestId) are fully ignored — they can never touch the current
      // inspector's state or release its guard.
      if (!payload || payload.requestId !== state.requestId) return;
      state.applyInFlight = false;
      if (payload.status === "ok") {
        if (!state.connected || payload.designId !== state.designId) return;
        state.defaults = (payload.authoringDefaults && payload.authoringDefaults.materialChoices) || {};
        state.workingVersion = payload.workingVersion || state.workingVersion;
        state.draft = {};
        state.draftBase = null;
        state.draftStale = false;
        state.rebaseVersion = null;
        state.conflict = null;
        requestInheritance();
        render();
        notifyDefaultsSettled();
      } else if (payload.status === "conflict" || payload.status === "error") {
        state.conflict = payload.reason || "No se pudo aplicar el cambio.";
        // #969-c: only a refusal (conflict) knows the fresh server state —
        // a transport error cannot offer a rebase it never read.
        state.rebaseVersion = payload.status === "conflict" ? (payload.workingVersion || null) : null;
        render();
      } else if (payload.status === "unbound" || payload.status === "stale_binding") {
        state.connected = false;
        state.designId = null;
        state.projectId = null;
        state.projectName = "";
        state.designName = "";
        state.defaults = {};
        state.workingVersion = null;
        state.draft = {};
        state.draftBase = null;
        state.draftStale = false;
        state.rebaseVersion = null;
        state.conflict = null;
        state.status = "idle";
        hide();
        if (typeof deps.rerenderInspector === "function") deps.rerenderInspector();
      }
    },

    // #784 R3 final review: public refresh — called after a successful
    // furniture mutation so the badge returns to the authoritative server
    // projection (mode=design after a restore) instead of any local
    // inference. Reads only: it never mutates anything itself.
    refreshInheritance: function () {
      if (!state.connected || !state.designId) return;
      requestInheritance(true);
    },

    // #784 R3: the projection answer. Correlated; only the current design.
    onDesignInheritance: function (payload) {
      if (!payload || payload.requestId !== state.requestId) return;
      var verifying = !!verifyingReview(payload.requestId);
      if (payload.status !== "ready" || !state.connected || payload.designId !== state.designId) {
        if (verifying) failRolloutVerification();
        return;
      }
      var map = {};
      var itemsList = [];
      (payload.items || []).forEach(function (item) {
        var roles = {};
        (item.roles || []).forEach(function (entry) {
          roles[entry.role] = {
            mode: entry.mode,
            applied: entry.appliedMaterialId,
            designDefault: entry.designDefaultMaterialId || null,
            needsRollout: entry.needsRollout === true
          };
        });
        map[item.furnitureInstanceId] = roles;
        itemsList.push({
          furnitureInstanceId: item.furnitureInstanceId,
          furnitureDefinitionId: item.furnitureDefinitionId || null,
          roles: roles
        });
      });
      state.inheritance = map;
      state.inheritanceItems = itemsList;
      state.totalDesignItems = (payload.items || []).length;

      var summaryMap = {};
      (payload.inheritanceSummary || []).forEach(function (s) {
        summaryMap[s.role] = {
          role: s.role,
          items: s.items || 0,
          designBacked: s.designBacked || 0,
          definitionBacked: s.definitionBacked || 0,
          needsRollout: s.needsRollout || 0,
          designCurrent: s.designCurrent || 0,
          overridden: s.overridden || 0
        };
      });
      state.inheritanceSummary = summaryMap;

      if (!state.laneActive && typeof deps.rerenderInspector === "function") {
        deps.rerenderInspector();
      }
      if (state.laneActive) render();
      if (verifying) completeRolloutVerification();
    },

    // #1252: consumed hardware option groups answer. Correlated like every
    // read — a late/foreign answer never touches the current design. Ready
    // stores the projection; ANY failure (unbound/stale/error) drops the
    // cached payload so the card fails closed (hidden) instead of showing
    // groups the server no longer asserts.
    onHardwareGroups: function (payload) {
      if (!payload || payload.requestId !== state.requestId) return;
      if (payload.status === "ready" && state.connected && payload.designId === state.designId) {
        state.hardwareGroups = {
          scope: payload.scope === "project" ? "project" : "design",
          groups: (payload.groups || []).map(function (group) {
            return {
              code: group.code,
              name: group.name,
              optionIds: group.optionIds || [],
              chosenHardwareId: group.chosenHardwareId || null,
              consumedBy: group.consumedBy || 0,
              // #1580: legacy payloads carry no kind — #1252 hardware.
              kind: group.kind === "agregado" || group.kind === "accessory" ? group.kind : "hardware",
              agregadoIds: Array.isArray(group.agregadoIds) ? group.agregadoIds : []
            };
          })
        };
      } else {
        state.hardwareGroups = null;
      }
      if (state.laneActive) render();
    },

    // #784 R5: batch rollout outcome listener — when a batch update commits,
    // refresh the server inheritance projection so badges and rollout counts
    // update. The user-facing toast belongs to the #471 batch lane
    // (granete-inspector onBatchUpdateResult), which already reports every
    // outcome; duplicating it here would stack two identical toasts.
    onBatchUpdateResult: function (result) {
      if (result && result.success) {
        requestInheritance(true);
      }
    },

    openImpactReviewModal: openImpactReviewModal,
    ensureRolloutElements: ensureRolloutElements,

    // #784 R3: the ONLY badge authority accessor. Returns null when there
    // is no server projection for the item/role — never a guess.
    getRoleBadge: function (furnitureInstanceId, role) {
      var roles = state.inheritance[furnitureInstanceId];
      var entry = roles && roles[role];
      if (!entry) return null;
      if (entry.mode === "design") {
        return entry.needsRollout
          ? { text: "Diseño · pendiente de aplicar", kind: "pending" }
          : { text: "Diseño", kind: "design" };
      }
      if (entry.mode === "definition") {
        return { text: "Definición", kind: "definition" };
      }
      return { text: "Personalizado", kind: "override",
               designDefault: entry.designDefault || null };
    },

    // #784 R4: returns a copy of current design-scoped authoring defaults
    getDesignDefaults: function () {
      if (!state.connected || !state.designId) return {};
      var out = {};
      for (var k in state.defaults) {
        if (Object.prototype.hasOwnProperty.call(state.defaults, k)) {
          out[k] = state.defaults[k];
        }
      }
      return out;
    },

    applyMaterialPick: applyMaterialPick,
    // #1198-inspector: hardware group picks from the floating catalog land
    // in the SAME draft (keyed by group code) — one Aplicar for everything.
    applyHardwarePick: applyMaterialPick,
    hide: hide,
    render: render
  };
})();
