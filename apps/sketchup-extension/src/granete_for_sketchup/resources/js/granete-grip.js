/**
 * Granete UI — Project grip (#1535, ADR-0009 Amendment 1 A2.3).
 *
 * El plugin manda INTENCIONES (estilo del proyecto, excepciones por mueble)
 * y pinta lo que el servidor devuelve: snapshot congelado + reporte por
 * mueble (A3). Nada se calcula aquí. El estado vive INDEXADO POR PROYECTO y
 * toda respuesta tardía cuyo projectId no coincida con el proyecto vinculado
 * se descarta sin renderizar (aceptación de la issue).
 *
 * Superficies:
 *  - sin selección: «Agarre del proyecto» (#design-grip-card) — un clic
 *    cambia el estilo de UNA zona (#1784: inferiores o alacenas) y es
 *    deshacible (re-PUT de la intención previa).
 *  - un mueble: tarjeta «Agarre» (#inspector-grip-card) — del proyecto o
 *    propio de este mueble (#1682: un solo badge de procedencia; elegir el
 *    estilo del proyecto equivale a volver a él, nunca crea una excepción).
 *  - varios: bloque del lote (#inspector-batch-grip) — N excepciones en UNA
 *    operación.
 */
(function () {
  'use strict';

  var GraneteUI = window.GraneteUI = window.GraneteUI || {};

  // Estado por proyecto — nunca global: dos proyectos no se cruzan.
  var state = {};
  var inflight = {};
  var appliedInflight = {};
  var askedFor = {}; // projectId|instanceId ya re-leídos (una sola vez)
  var boundProjectId = '';
  var expandedFor = null; // 'project' | furnitureInstanceId con las filas abiertas
  var focusToggleFor = null; // #1682: tras elegir, el foco vuelve al botón de la tarjeta
  var deps = {
    sketchup: null,
    showToast: function () {},
    onStateChange: function () {}
  };

  // Mapa del taller (#1527): la acción y el lugar donde se arregla. Los
  // códigos GRIP_* viajan hoy en details.reason del 422 (mismo envelope que
  // la fachada de apertura).
  var GRIP_REASON_TEXT = {
    GRIP_SNAPSHOT_INVALID: 'La copia congelada del agarre no es válida: actualizá el agarre del proyecto y volvé a aplicar.',
    GRIP_PROFILE_UNUSABLE: 'Un perfil del estilo no se puede usar (le falta la ficha): completala en Granete Web › Catálogo › Perfiles de apertura.',
    GRIP_PROFILE_UNKNOWN: 'El perfil que nombra el estilo ya no existe: revisá el estilo en Granete Web › Ajustes › Agarres.',
    GRIP_PROFILE_MISSING: 'Al estilo le falta el perfil de la posición que necesita: completalo en Granete Web › Ajustes › Agarres.',
    GRIP_PROFILE_INVALID: 'El perfil del estilo no tiene su identidad congelada: volvé a aplicar el agarre del proyecto.',
    GRIP_TYPE_UNCOVERED: 'El estilo no cubre un tipo de mueble del proyecto: revisá el estilo en Granete Web › Ajustes › Agarres.',
    GRIP_TYPE_UNKNOWN: 'El estilo nombra un tipo de mueble que no existe: revisalo en Granete Web › Ajustes › Agarres.',
    GRIP_STYLE_UNKNOWN: 'El estilo del agarre ya no existe: elegí otro estilo.',
    GRIP_STYLE_INVALID: 'El estilo tiene datos inválidos: revisalo en Granete Web › Ajustes › Agarres.',
    GRIP_STYLE_NOT_OFFERED: 'El taller dejó de ofrecer ese estilo: elegí otro en Granete Web › Ajustes › Agarres.',
    GRIP_STYLE_NONE: 'El proyecto no tiene estilo de agarre: elegilo en la sección Agarre del proyecto.',
    GRIP_STYLE_ZONE_MISMATCH: 'Ese agarre es de otra zona: elegí uno de la zona del mueble (inferiores o alacenas).',
    GRIP_MODE_UNKNOWN: 'El estilo declara un tipo de agarre desconocido: revisalo en Granete Web › Ajustes › Agarres.',
    GRIP_OVERHANG_INVALID: 'El rebase necesita milímetros enteros mayores a 0.',
    GRIP_OVERHANG_MODE_MISMATCH: 'Este mueble no usa agarre de rebase: elegí «puerta rebasada» para ese mueble y después ajustá los milímetros.',
    GRIP_RECIPE_CONFLICT: 'La receta del estilo tiene datos en conflicto: revisala en Granete Web › Ajustes › Agarres.',
    GRIP_OVERRIDES_EMPTY: 'No hay muebles para la excepción: seleccioná al menos un mueble.',
    FURNITURE_INSTANCE_UNKNOWN: 'El mueble ya no existe en este proyecto: recargá el inspector.'
  };
  var GENERIC_REASON_TEXT = 'No se pudo guardar el agarre. Revisá el estilo del proyecto en Granete Web › Ajustes › Agarres.';
  var STALE_TEXT = 'Alguien más cambió el agarre del proyecto. Recargá y volvé a aplicar.';

  /** La razón del taller JAMÁS muestra un código interno: si el servidor
   * manda «CODE: mensaje», el CODE se separa y el mensaje queda limpio
   * (aceptación: ningún texto visible contiene un código OPENING_). */
  function workshopReason(raw) {
    var text = raw == null ? '' : String(raw);
    var match = text.match(/^([A-Z][A-Z0-9_]+):\s*(.+)$/);
    if (match) return match[2];
    return text;
  }

  function reasonText(reasonCode, fallback) {
    if (reasonCode && GRIP_REASON_TEXT[reasonCode]) return GRIP_REASON_TEXT[reasonCode];
    var cleaned = workshopReason(fallback);
    if (cleaned && cleaned !== fallback) return cleaned;
    return fallback ? cleaned || fallback : GENERIC_REASON_TEXT;
  }

  // ————— helpers de forma —————

  function esc(text) {
    var div = document.createElement('div');
    div.textContent = text == null ? '' : String(text);
    return div.innerHTML;
  }

  function fmtMm(value) {
    var n = Number(value);
    if (!isFinite(n)) return '—';
    return String(Math.round(n * 100) / 100);
  }

  var MODE_LABEL = { gola: 'gola', handle: 'jaladera', bottom_overhang: 'rebase' };

  /**
   * La oración del taller, SOLO con lo que el servidor resuelve (alturas por
   * fila del A3, modo y descuentos aplicados del reporte). Sin anchos ni
   * cantidades que el servidor no manda.
   */
  function sentenceFor(item) {
    if (!item) return '';
    var layout = item.layout || {};
    if (layout.state === 'blocked') {
      return 'Bloqueado: ' + workshopReason(layout.reason || 'el agarre no se puede resolver');
    }
    if (layout.state === 'unknown_dims') {
      return 'Sin dimensiones conocidas: no se pueden resolver los frentes.';
    }
    var rows = layout.rows || [];
    var mode = MODE_LABEL[item.recipeMode] || item.recipeMode || 'agarre';
    if (rows.length === 0) return mode.charAt(0).toUpperCase() + mode.slice(1);
    var heights = rows.map(function (row) { return fmtMm(row.heightMm); });
    var fronts = rows.length === 1 ? '1 frente' : rows.length + ' frentes';
    var applied = item.applied || {};
    var places = [];
    if (applied.topDiscountMm != null) places.push('gola arriba');
    if (applied.betweenDiscountMm != null) places.push('gola entre frentes');
    if (applied.bottomGola) places.push('gola en el piso');
    if (applied.bottomOverhangMm != null) places.push('rebase abajo');
    // #1682: el modo sólo se dice cuando nombra un lugar; el nombre del
    // estilo ya está en la línea principal de la tarjeta.
    if (places.length === 0) {
      return rows.length === 1
        ? '1 frente de ' + heights[0] + ' mm'
        : fronts + ': ' + heights.join(' y ') + ' mm';
    }
    return fronts + ': ' + heights.join(' y ') + ' mm · ' + places.join(' + ');
  }

  // ————— acceso al estado —————

  function stateFor(projectId) {
    if (!projectId) return null;
    if (!state[projectId]) {
      state[projectId] = { grip: null, styles: [], loadStatus: 'loading', stale: false, error: null, canUndo: false, canRedo: false };
    }
    return state[projectId];
  }

  function boundProject() { return boundProjectId; }

  function notify() { deps.onStateChange(); }

  // ————— transporte —————

  function callRuby(action, payload) {
    if (!deps.sketchup || typeof deps.sketchup[action] !== 'function') return;
    deps.sketchup[action](JSON.stringify(payload));
  }

  function ensureLoaded(projectId) {
    if (!projectId || inflight[projectId]) return;
    var record = stateFor(projectId);
    // Terminal states stay until the user acts: a stale banner waits for
    // Recargar, an error waits for Reintentar — the render hooks call this
    // on EVERY repaint and an unguarded re-fire loops GETs forever
    // (r1 repros: 2772-8555 requests in 600 ms with the module real).
    if (record.stale) return;
    if (record.loadStatus === 'error') return;
    if (record.grip && record.loadStatus === 'ready') return;
    inflight[projectId] = 'grip-get-' + projectId + '-' + String(Date.now());
    callRuby('get_project_grip', { requestId: inflight[projectId], projectId: projectId });
  }

  function applyStyle(projectId, styleId, previousStyleId) {
    if (!projectId || appliedInflight[projectId]) return;
    appliedInflight[projectId] = 'grip-style-' + String(Date.now());
    callRuby('apply_project_grip_style', {
      requestId: appliedInflight[projectId], projectId: projectId,
      gripStyleId: styleId, previousStyleId: previousStyleId == null ? '' : previousStyleId
    });
  }
  /** r2 MAJOR: clicking the row already in use must NOT re-PUT — the server
   * would re-freeze a new snapshot (§14.8 reserves that to the explicit
   * «Actualizar») and the undo stack would arm a no-op. */
  function applyStyleIfChanged(projectId, styleId, previousStyleId) {
    if (styleId === previousStyleId) return;
    applyStyle(projectId, styleId, previousStyleId);
  }

  function applyFurnitureOverrides(projectId, overrides) {
    if (!projectId || appliedInflight[projectId]) return;
    appliedInflight[projectId] = 'grip-furn-' + String(Date.now());
    callRuby('apply_project_grip_furniture', {
      requestId: appliedInflight[projectId], projectId: projectId, overrides: overrides
    });
  }

  /** #1585: «Rebase de este mueble: __ mm». El plugin sólo manda la intención
   * (milímetros enteros > 0, la forma que el servidor vuelve a validar); el
   * servidor decide si el mueble usa rebase y congela el valor propio. Un
   * valor igual al vigente no escribe: no hay nada que cambiar. */
  // El valor que el taller acaba de escribir y el servidor todavía no
  // confirmó: la tarjeta lo conserva mientras tanto (un repintado del
  // inspector no debe devolver el campo al valor viejo).
  var pendingOwnOverhang = {};

  function applyFurnitureOwnOverhang(projectId, furnitureInstanceId, rawValue) {
    if (!projectId || !furnitureInstanceId) return;
    var text = rawValue == null ? '' : String(rawValue).trim();
    var mm = text === '' ? NaN : Number(text);
    if (!isFinite(mm) || mm <= 0 || Math.floor(mm) !== mm) {
      deps.showToast('error', GRIP_REASON_TEXT.GRIP_OVERHANG_INVALID);
      return;
    }
    var item = reportItemFor(stateFor(projectId), furnitureInstanceId);
    var current = item && item.applied ? item.applied.bottomOverhangMm : null;
    if (current != null && Number(current) === mm) {
      notify();
      return;
    }
    if (appliedInflight[projectId]) return;
    pendingOwnOverhang[projectId + '|' + furnitureInstanceId] = mm;
    applyFurnitureOverrides(projectId, [{ furnitureInstanceId: furnitureInstanceId, overhangMm: mm }]);
    notify();
  }

  function undo(projectId) {
    if (projectId) callRuby('undo_project_grip', { requestId: 'grip-undo-' + String(Date.now()), projectId: projectId });
  }

  function redo(projectId) {
    if (projectId) callRuby('redo_project_grip', { requestId: 'grip-redo-' + String(Date.now()), projectId: projectId });
  }

  function reload(projectId) {
    if (!projectId) return;
    var record = stateFor(projectId);
    record.stale = false;
    record.error = null;
    record.grip = null;
    record.loadStatus = 'loading';
    ensureLoaded(projectId);
    notify();
  }

  // ————— respuestas del puente (todas con descarte por proyecto) —————

  function accepts(payload) {
    // Respuesta tardía de otro proyecto o sesión: se descarta sin renderizar.
    var projectId = payload && payload.projectId;
    return projectId && projectId === boundProjectId;
  }

  function onProjectGrip(payload) {
    if (!accepts(payload)) return;
    var projectId = payload.projectId;
    if (inflight[projectId] && payload.requestId !== inflight[projectId]) return;
    delete inflight[projectId];
    var record = stateFor(projectId);
    if (payload.status === 'ok') {
      record.grip = payload.grip || null;
      record.styles = payload.styles || [];
      record.loadStatus = 'ready';
      record.error = null;
    } else {
      record.loadStatus = 'error';
      record.error = reasonText(payload.reasonCode, payload.reason);
    }
    notify();
  }

  function onGripMutation(payload) {
    if (!accepts(payload)) return;
    var projectId = payload.projectId;
    if (appliedInflight[projectId] && payload.requestId !== appliedInflight[projectId]) return;
    delete appliedInflight[projectId];
    Object.keys(pendingOwnOverhang).forEach(function (key) {
      if (key.indexOf(projectId + '|') === 0) delete pendingOwnOverhang[key];
    });
    var record = stateFor(projectId);
    if (payload.status === 'ok') {
      // The mutation answer carries NO report and (for the style PUT) an
      // empty overrides list — replacing state with it would paint the card
      // against a server that says otherwise (r1 repros). Keep the
      // version/canUndo and FORCE the re-read: drop the cached grip AND the
      // inflight marker so ensureLoaded issues a FRESH request — any older
      // in-flight answer (the pre-mutation GET, the mutation's own re-GET)
      // is then discarded by the requestId guard and the LAST issued GET
      // paints the latest server truth (reviewer repro: without this, an
      // undo during the re-read window painted the pre-undo style forever).
      record.canUndo = !!payload.canUndo;
      record.canRedo = !!payload.canRedo;
      record.stale = false;
      record.error = null;
      record.loadStatus = 'loading';
      record.grip = null;
      delete inflight[projectId];
      ensureLoaded(projectId);
      deps.showToast('success', 'Agarre aplicado.');
      // #1683: the server write committed but the model could not rebuild —
      // honest divergence, never a silent stale geometry.
      if (payload.model && payload.model.status === 'failed') {
        deps.showToast('error', 'Aplicado en el servidor, pero el modelo no se actualizó: ' +
          workshopReason(payload.model.reason || 'reintentá desde el diseño'));
      }
    } else if (payload.status === 'noop') {
      deps.showToast('info', 'Nada que deshacer o rehacer.');
    } else {
      var httpStatus = payload.httpStatus;
      if (httpStatus === 412) {
        record.stale = true;
        record.error = STALE_TEXT;
      } else {
        record.error = reasonText(payload.reasonCode, payload.reason);
        // A refused undo (GRIP_STYLE_NOT_OFFERED, …) stops being offered:
        // the bridge no longer re-arms it, so Deshacer goes away until a
        // reload re-reads what the server can actually undo (r3: the r2
        // fix never landed).
        if (httpStatus === 422) record.canUndo = false;
      }
      deps.showToast('error', record.error);
    }
    notify();
  }

  // ————— zonas (#1784): inferiores y alacenas se eligen por separado —————

  var ZONES = ['lower', 'upper'];
  var ZONE_TITLE = { lower: 'Inferiores y muebles altos', upper: 'Alacenas' };

  function zoneOfType(furnitureType) {
    return furnitureType === 'superior' ? 'upper' : 'lower';
  }

  function projectStyleId(grip, zone) {
    return (grip && (zone === 'upper' ? grip.upperGripStyleId : grip.gripStyleId)) || '';
  }

  /** El nombre de la zona en una copia congelada; una copia anterior a las
   * zonas sólo trae el nombre único. */
  function snapshotName(snapshot, zone) {
    if (!snapshot) return '';
    if (zone === 'upper') return snapshot.upperStyleName || snapshot.styleName || '';
    return snapshot.styleName || '';
  }

  function snapshotStyleId(snapshot, zone) {
    if (!snapshot) return '';
    if (zone === 'upper') return snapshot.upperStyleId || snapshot.styleId || '';
    return snapshot.styleId || '';
  }

  function zoneHeading(zone) {
    return '<p style="margin: var(--space-2) 0 var(--space-1); font-size: var(--text-xs); font-weight: 600;">' + ZONE_TITLE[zone] + '</p>';
  }

  // ————— filas de opción (mundo visual compartido) —————

  function offeredStyles(record, zone) {
    return (record.styles || []).filter(function (style) { return style.offered !== false && style.zone === zone; });
  }

  /** #1682: la zona ofrece un único estilo y ya es el del proyecto — no hay
   * nada que elegir, así que se dice en vez de pintar una lista de una fila
   * (que parece rota). */
  function onlyStyleIsProject(record, zone) {
    var styles = offeredStyles(record, zone);
    return styles.length === 1 && styles[0].id === projectStyleId(record.grip, zone);
  }

  function singleStyleNote(record, zone) {
    var style = offeredStyles(record, zone)[0];
    return '<p class="subhead" style="font-size: var(--text-xs); margin: 0 0 var(--space-2);">El taller ofrece un solo estilo para esta zona: <strong>' +
      esc(style.name || style.id) + '</strong>. Para otras opciones, como gola, creá estilos en Granete Web › Ajustes › Agarres.</p>';
  }

  /** Filas de opción. Como mucho UN badge por fila («En uso»); lo que es
   * meta (predeterminado del taller, estilo del proyecto) va como texto
   * secundario, sin cápsula (design.md §5.2, #1682). */
  function styleRows(record, zone, selectedStyleId, onPickAttr) {
    var styles = offeredStyles(record, zone);
    if (styles.length === 0) {
      return '<p class="subhead" style="font-size: var(--text-xs);">El taller aún no ofrece estilos de agarre para esta zona: crealos en Granete Web › Ajustes › Agarres.</p>';
    }
    var projectStyle = projectStyleId(record.grip, zone);
    var html = '<div role="radiogroup" aria-label="Estilos de agarre: ' + ZONE_TITLE[zone] + '">';
    for (var i = 0; i < styles.length; i++) {
      var style = styles[i];
      var selected = selectedStyleId === style.id;
      html += '<div class="hw-group-option' + (selected ? ' selected' : '') + '" role="radio" aria-checked="' + (selected ? 'true' : 'false') + '" tabindex="0" data-grip-style="' + esc(style.id) + '" data-grip-pick="' + onPickAttr + '" style="display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); padding: var(--space-2); cursor: pointer;">' +
        '<span style="min-width: 0;">' + esc(style.name || style.id) +
        metaNote(style, onPickAttr, projectStyle) +
        '</span>' +
        (selected ? '<span class="status-badge valid">En uso</span>' : '') +
        '</div>';
    }
    html += '</div>';
    return html;
  }

  function metaNote(style, surface, projectStyle) {
    var note = '';
    if (surface === 'project') {
      note = style.isDefault ? 'predeterminado del taller' : '';
    } else if (style.id === projectStyle) {
      note = 'estilo del proyecto';
    }
    return note ? ' <span class="subhead" style="font-size: var(--text-xs);">· ' + note + '</span>' : '';
  }

  function staleBanner(record) {
    if (!record.stale) return '';
    return '<p role="alert" class="design-insp-error" style="font-size: var(--text-xs);">' + esc(STALE_TEXT) + '</p>' +
      '<button type="button" class="btn btn-sm btn-secondary" data-grip-action="reload">Recargar</button>';
  }

  function errorLine(record) {
    if (record.loadStatus !== 'error' || !record.error) return '';
    return '<p role="alert" class="design-insp-error" style="font-size: var(--text-xs);">' + esc(record.error) + '</p>' +
      '<button type="button" class="btn btn-sm btn-secondary" data-grip-action="reload">Reintentar</button>';
  }

  function skeleton() {
    return '<div class="skeleton-line" style="height: 14px; width: 70%; margin-bottom: var(--space-2);"></div>' +
      '<div class="skeleton-line" style="height: 14px; width: 45%;"></div>';
  }

  // ————— superficie 1: sin selección — «Agarre del proyecto» —————

  function renderProjectSection() {
    var card = document.getElementById('design-grip-card');
    var body = document.getElementById('design-grip-body');
    var undoBtn = document.getElementById('grip-undo');
    if (!card || !body) return;
    var projectId = boundProject();
    if (!projectId) {
      card.style.display = 'none';
      return;
    }
    card.style.display = 'block';
    var record = stateFor(projectId);
    ensureLoaded(projectId);
    if (undoBtn) {
      undoBtn.style.display = record.canUndo ? 'inline-flex' : 'none';
      undoBtn.disabled = !record.canUndo;
    }
    var redoBtn = document.getElementById('grip-redo');
    if (redoBtn) {
      redoBtn.style.display = record.canRedo ? 'inline-flex' : 'none';
      redoBtn.disabled = !record.canRedo;
    }
    if (record.loadStatus === 'loading' && !record.grip) {
      body.innerHTML = skeleton();
      return;
    }
    var html = errorLine(record) + staleBanner(record);
    if (record.grip) {
      var snapshot = record.grip.snapshot || {};
      for (var z = 0; z < ZONES.length; z++) {
        var zone = ZONES[z];
        var current = projectStyleId(record.grip, zone);
        html += zoneHeading(zone);
        if (current && onlyStyleIsProject(record, zone)) {
          html += singleStyleNote(record, zone);
          continue;
        }
        if (current) {
          html += '<p class="subhead" style="font-size: var(--text-xs); margin: 0 0 var(--space-2);">Estilo del proyecto: <strong>' +
            esc((zone === 'upper' ? snapshot.upperStyleName : snapshot.styleName) || current) + '</strong></p>';
        } else {
          html += '<p class="subhead" style="font-size: var(--text-xs); margin: 0 0 var(--space-2);">Sin elegir: el proyecto conserva lo que tenía hasta que elijas.</p>';
        }
        html += styleRows(record, zone, current, 'project');
      }
    }
    body.innerHTML = html;
    bindCommonActions(body, projectId);
  }

  // ————— muebles sin agarre (#1723) —————

  /** El servidor declara qué muebles no tienen puertas ni cajones; el plugin
   * no mira nombres ni códigos. */
  function notApplicable(record, instanceId) {
    var grip = record && record.grip;
    var ids = grip && grip.report && grip.report.notApplicableFurnitureInstanceIds;
    return !!ids && ids.indexOf(instanceId) !== -1;
  }

  /** Un mueble que el reporte cargado no nombra (recién insertado) se re-lee
   * UNA vez, conservando lo pintado. */
  function askIfUnknown(projectId, record, instanceIds) {
    if (!record.grip || record.loadStatus !== 'ready' || record.stale || inflight[projectId]) return;
    var unknown = instanceIds.filter(function (id) {
      return !askedFor[projectId + '|' + id] && !typeEntryFor(record, id) && !notApplicable(record, id);
    });
    if (unknown.length === 0) return;
    unknown.forEach(function (id) { askedFor[projectId + '|' + id] = true; });
    inflight[projectId] = 'grip-get-' + projectId + '-' + String(Date.now()) + '-' + unknown[0];
    callRuby('get_project_grip', { requestId: inflight[projectId], projectId: projectId });
  }

  /** Sin tarjetas de gola: el mueble no la lleva, o todavía no se sabe. */
  function hiddenFor(instanceId) {
    var projectId = boundProject();
    var record = projectId && state[projectId];
    if (!record || !record.grip) return false;
    if (notApplicable(record, instanceId)) return true;
    return !!inflight[projectId] && !!askedFor[projectId + '|' + instanceId] && !typeEntryFor(record, instanceId);
  }

  // ————— superficie 2: un mueble — tarjeta «Agarre» —————

  function reportItemFor(record, furnitureInstanceId) {
    var grip = record && record.grip;
    var items = grip && grip.report && grip.report.items ? grip.report.items : [];
    for (var i = 0; i < items.length; i++) {
      if (items[i].furnitureInstanceId === furnitureInstanceId) return items[i];
    }
    return null;
  }

  /** Lo que el reporte sabe del tipo de un mueble: su ítem, o la entrada de
   * un mueble que todavía no tiene agarre. */
  function typeEntryFor(record, furnitureInstanceId) {
    var item = reportItemFor(record, furnitureInstanceId);
    if (item) return item;
    var grip = record && record.grip;
    var list = (grip && grip.report && grip.report.withoutGrip) || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].furnitureInstanceId === furnitureInstanceId) return list[i];
    }
    return null;
  }

  function renderFurnitureCard(context) {
    var card = document.getElementById('inspector-grip-card');
    var body = document.getElementById('inspector-grip-body');
    var badge = document.getElementById('inspector-grip-badge');
    if (!card || !body) return;
    var projectId = boundProject();
    var instanceId = context && context.furnitureInstanceId;
    if (!projectId || !instanceId) {
      card.style.display = 'none';
      return;
    }
    var record = stateFor(projectId);
    ensureLoaded(projectId);
    askIfUnknown(projectId, record, [instanceId]);
    if (hiddenFor(instanceId)) {
      card.style.display = 'none';
      return;
    }
    card.style.display = 'block';
    var item = reportItemFor(record, instanceId);
    var isOverride = !!(item && item.source === 'override');
    var isBlocked = !!(item && item.layout && item.layout.state === 'blocked');
    if (badge) {
      badge.textContent = isBlocked ? 'Bloqueado' : (isOverride ? 'Propio de este mueble' : 'Del proyecto');
      badge.className = 'status-badge ' + (isBlocked ? 'error' : (isOverride ? 'pending' : 'neutral'));
    }
    if (record.loadStatus === 'loading' && !item) {
      body.innerHTML = skeleton();
      return;
    }
    var snapshot = record.grip && record.grip.snapshot ? record.grip.snapshot : {};
    var overrideSnapshot = overrideSnapshotFor(record, instanceId);
    var typed = typeEntryFor(record, instanceId);
    var zone = typed ? zoneOfType(typed.furnitureType) : null;
    var selectedStyleId = snapshotStyleId(overrideSnapshot, zone) || projectStyleId(record.grip, zone);
    // #1682: la procedencia la dice el badge; la línea nombra el estilo una vez.
    var headline = '<strong>' + esc(snapshotName(isOverride ? overrideSnapshot : snapshot, zone) || '—') + '</strong>';
    var sentence = sentenceFor(item);
    var html = errorLine(record) + staleBanner(record) +
      '<p style="margin: 0 0 var(--space-1); font-size: var(--text-xs);">' + headline + '</p>' +
      '<p aria-live="polite" class="subhead" style="margin: 0 0 var(--space-2); font-size: var(--text-xs);">' + esc(sentence) + '</p>';
    // #1682: con un solo estilo (el del proyecto) no hay nada que elegir.
    var single = !!zone && onlyStyleIsProject(record, zone);
    var expanded = expandedFor === instanceId && !single;
    var actions = '<div style="display: flex; gap: var(--space-2);">';
    if (!single) {
      actions += '<button type="button" class="btn btn-sm btn-secondary" data-grip-action="toggle-furniture">' + (expanded ? 'Listo' : 'Cambiar sólo este mueble') + '</button>';
    }
    if (isOverride) {
      actions += '<button type="button" class="btn btn-sm btn-ghost" data-grip-action="clear-override">Volver al del proyecto</button>';
    }
    actions += '</div>';
    if (single) html += singleStyleNote(record, zone);
    html += actions;
    html += ownOverhangField(item, overrideSnapshot, typed, pendingOwnOverhang[projectId + '|' + instanceId]);
    if (expanded) {
      // Sólo las opciones de la zona del mueble; sin reporte no se adivina.
      html += '<div style="margin-top: var(--space-2);">' + (zone
        ? styleRows(record, zone, selectedStyleId, 'furniture')
        : '<p class="subhead" style="font-size: var(--text-xs);">Todavía no se sabe de qué zona es este mueble: recargá el inspector.</p>') + '</div>';
    }
    body.innerHTML = html;
    bindCommonActions(body, projectId);
    wireFurnitureCard(body, projectId, instanceId, zone);
    if (focusToggleFor === instanceId) {
      focusToggleFor = null;
      var toggleBtn = body.querySelector('[data-grip-action="toggle-furniture"]');
      if (toggleBtn && toggleBtn.focus) toggleBtn.focus();
    }
  }

  /** #1585: sólo un mueble cuyo agarre vigente es rebase ofrece sus propios
   * milímetros; la procedencia («valor propio» / «del estilo») la dice el
   * servidor en el snapshot congelado, no la adivina el plugin. */
  function ownOverhangField(item, overrideSnapshot, typed, pendingMm) {
    if (!item || item.recipeMode !== 'bottom_overhang') return '';
    var applied = item.applied && item.applied.bottomOverhangMm != null ? Number(item.applied.bottomOverhangMm) : null;
    var pending = pendingMm != null;
    if (pending) applied = pendingMm;
    var ftype = typed && typed.furnitureType;
    var recipes = overrideSnapshot && overrideSnapshot.recipes ? overrideSnapshot.recipes : {};
    var own = !!(ftype && recipes[ftype] && recipes[ftype].overhangCustom);
    return '<div style="margin-top: var(--space-2);">' +
      '<label for="grip-own-overhang" class="subhead" style="font-size: var(--text-xs); display: block;">Rebase de este mueble</label>' +
      '<div style="display: flex; gap: var(--space-2); align-items: center;">' +
      '<input id="grip-own-overhang" type="number" min="1" step="1" inputmode="numeric" style="width: 72px;" ' +
      'value="' + (applied != null && isFinite(applied) ? esc(String(applied)) : '') + '" aria-describedby="grip-own-overhang-note">' +
      '<span class="subhead" style="font-size: var(--text-xs);">mm</span>' +
      '<button type="button" class="btn btn-sm btn-secondary" data-grip-action="apply-own-overhang"' + (pending ? ' disabled' : '') + '>' + (pending ? 'Aplicando…' : 'Aplicar') + '</button>' +
      '</div>' +
      '<p id="grip-own-overhang-note" class="subhead" style="margin: var(--space-1) 0 0; font-size: var(--text-xs);">' +
      (own ? 'Valor propio de este mueble.' : 'Es el rebase del estilo; escribí otro para sólo este mueble.') + '</p>' +
      '</div>';
  }

  /** La excepción vigente de UN mueble: {styleId, styleName} del snapshot
   * congelado del override; null cuando el mueble hereda. */
  function overrideSnapshotFor(record, furnitureInstanceId) {
    var overrides = record.grip && record.grip.overrides ? record.grip.overrides : [];
    for (var i = 0; i < overrides.length; i++) {
      if (overrides[i].furnitureInstanceId === furnitureInstanceId) {
        return overrides[i].snapshot || null;
      }
    }
    return null;
  }

  /** #1682: elegir el estilo del proyecto es «volver al del proyecto»; un
   * mueble nunca guarda una excepción igual al proyecto. */
  function intentFor(record, zone, styleId) {
    return styleId && styleId === projectStyleId(record.grip, zone) ? null : styleId;
  }

  function wireFurnitureCard(body, projectId, instanceId, zone) {
    var toggle = body.querySelector('[data-grip-action="toggle-furniture"]');
    if (toggle) {
      toggle.addEventListener('click', function () {
        expandedFor = expandedFor === instanceId ? null : instanceId;
        notify();
      });
    }
    var clear = body.querySelector('[data-grip-action="clear-override"]');
    if (clear) {
      clear.addEventListener('click', function () {
        applyFurnitureOverrides(projectId, [{ furnitureInstanceId: instanceId, gripStyleId: null }]);
      });
    }
    var applyOwn = body.querySelector('[data-grip-action="apply-own-overhang"]');
    if (applyOwn) {
      applyOwn.addEventListener('click', function () {
        var input = body.querySelector('#grip-own-overhang');
        applyFurnitureOwnOverhang(projectId, instanceId, input ? input.value : '');
      });
    }
    var picks = body.querySelectorAll('[data-grip-pick="furniture"]');
    for (var i = 0; i < picks.length; i++) {
      bindRowKeyboard(picks[i], body);
      picks[i].addEventListener('click', function () {
        var record = stateFor(projectId);
        var intent = intentFor(record, zone, this.getAttribute('data-grip-style'));
        var hasOverride = !!overrideSnapshotFor(record, instanceId);
        expandedFor = null;
        focusToggleFor = instanceId;
        if (intent === null && !hasOverride) {
          notify();
          return;
        }
        applyFurnitureOverrides(projectId, [{ furnitureInstanceId: instanceId, gripStyleId: intent }]);
      });
    }
  }

  // ————— superficie 3: lote — N excepciones en UNA operación —————

  function renderBatchBlock(members) {
    var container = document.getElementById('inspector-batch-grip');
    var card = document.getElementById('inspector-batch-grip-card');
    if (!container || !card) return;
    var projectId = boundProject();
    if (!projectId || !members || members.length === 0) {
      card.style.display = 'none';
      return;
    }
    var record = stateFor(projectId);
    ensureLoaded(projectId);
    var connected = members.filter(function (member) {
      return member && member.furnitureInstanceId;
    });
    askIfUnknown(projectId, record, connected.map(function (member) { return member.furnitureInstanceId; }));
    var withId = connected.filter(function (member) {
      return !notApplicable(record, member.furnitureInstanceId);
    });
    var leftOut = connected.length - withId.length;
    if (leftOut > 0 && withId.length === 0) {
      card.style.display = 'none';
      return;
    }
    card.style.display = 'block';
    if (record.loadStatus === 'loading' && !record.grip) {
      container.innerHTML = skeleton();
      return;
    }
    // The pending pick never survives a re-render or a selection change
    // (r2 A-7/B-6: it leaked across both and even across projects).
    container.removeAttribute('data-grip-pending');
    var scope = withId.length === 1 ? 'al mueble del lote' : 'a los ' + withId.length + ' muebles del lote';
    var excluded = leftOut === 0 ? '' : ' ' + leftOut + ' sin puertas ni cajones ' + (leftOut === 1 ? 'queda' : 'quedan') + ' fuera.';
    var html = errorLine(record) + staleBanner(record) +
      '<p class="subhead" style="font-size: var(--text-xs); margin: 0 0 var(--space-2);">La excepción se aplica ' + scope + ' en una sola operación.' + excluded + '</p>';
    ZONES.forEach(function (zone) {
      if (membersOfZone(record, withId, zone).length === 0) return;
      html += zoneHeading(zone) + styleRows(record, zone, null, 'batch');
    });
    container.innerHTML = html;
    bindCommonActions(container, projectId);
    var picks = container.querySelectorAll('[data-grip-pick="batch"]');
    for (var i = 0; i < picks.length; i++) {
      bindRowKeyboard(picks[i], container);
      picks[i].addEventListener('click', function () {
        container.setAttribute('data-grip-pending', this.getAttribute('data-grip-style'));
        updateBatchGripFooter(projectId, withId);
      });
    }
    updateBatchGripFooter(projectId, withId);
  }

  /** Los muebles del lote a los que un agarre de esa zona puede aplicarse. */
  function membersOfZone(record, members, zone) {
    return members.filter(function (member) {
      var typed = typeEntryFor(record, member.furnitureInstanceId);
      return !!typed && zoneOfType(typed.furnitureType) === zone;
    });
  }

  function updateBatchGripFooter(projectId, members) {
    var container = document.getElementById('inspector-batch-grip');
    if (!container) return;
    var pending = container.getAttribute('data-grip-pending');
    var footerId = 'inspector-batch-grip-footer';
    var footer = document.getElementById(footerId);
    if (!pending) {
      if (footer) footer.remove();
      return;
    }
    if (!footer) {
      footer = document.createElement('button');
      footer.id = footerId;
      footer.type = 'button';
      footer.className = 'btn btn-primary';
      footer.style.width = '100%';
      footer.style.marginTop = 'var(--space-2)';
      container.appendChild(footer);
    }
    // Same filter as the block sentence and the payload (r3 regressed this:
    // withId is renderBatchBlock-scoped — the footer must filter locally or
    // it throws a ReferenceError that kills «Aplicar a N muebles»).
    var record = stateFor(projectId);
    var pendingStyle = (record.styles || []).filter(function (style) { return style.id === pending; })[0];
    var withId = membersOfZone(record, (members || []).filter(function (member) {
      return member && member.furnitureInstanceId && member.furnitureInstanceId !== '';
    }), pendingStyle && pendingStyle.zone);
    footer.textContent = 'Aplicar a ' + withId.length + (withId.length === 1 ? ' mueble' : ' muebles');
    footer.onclick = function () {
      var overrides = withId.map(function (member) {
        return {
          furnitureInstanceId: member.furnitureInstanceId,
          gripStyleId: intentFor(record, pendingStyle && pendingStyle.zone, pending)
        };
      });
      applyFurnitureOverrides(projectId, overrides);
      container.removeAttribute('data-grip-pending');
      updateBatchGripFooter(projectId, members);
    };
  }

  // ————— acciones comunes (recargar / deshacer / elegir estilo) —————

  /** Teclado del radiogroup (brief Accesibilidad; r2 A-9/B-10: la ronda 1
   * lo declaró sin entregarlo). Enter/Espacio activan la fila enfocada;
   * las flechas mueven el ancla y activan. */
  function bindRowKeyboard(row, group) {
    row.addEventListener('keydown', function (e) {
      var rows = Array.prototype.slice.call(
        group.querySelectorAll('[data-grip-pick]'));
      var index = rows.indexOf(row);
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        row.click();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        var next = rows[(index + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length];
        if (next) next.focus();
      }
    });
  }

  function bindCommonActions(root, projectId) {
    var reloads = root.querySelectorAll('[data-grip-action="reload"]');
    for (var i = 0; i < reloads.length; i++) {
      reloads[i].addEventListener('click', function () { reload(projectId); });
    }
    var picks = root.querySelectorAll('[data-grip-pick="project"]');
    for (var j = 0; j < picks.length; j++) {
      picks[j].addEventListener('click', function () {
        var record = stateFor(projectId);
        var styleId = this.getAttribute('data-grip-style');
        var picked = (record.styles || []).filter(function (style) { return style.id === styleId; })[0];
        var previous = projectStyleId(record.grip, picked && picked.zone);
        applyStyleIfChanged(projectId, styleId, previous);
      });
      bindRowKeyboard(picks[j], root);
    }
  }

  function bindUndoButton() {
    var undoBtn = document.getElementById('grip-undo');
    if (undoBtn) undoBtn.addEventListener('click', function () { undo(boundProject()); });
    var redoBtn = document.getElementById('grip-redo');
    if (redoBtn) redoBtn.addEventListener('click', function () { redo(boundProject()); });
  }

  // ————— init / binding —————

  function init(options) {
    deps.sketchup = options.sketchup || null;
    deps.showToast = options.showToast || deps.showToast;
    deps.onStateChange = options.onStateChange || deps.onStateChange;
    bindUndoButton();
  }

  /** El binding manda: proyecto vinculado = el único que se renderiza. */
  function onBindingStatus(status) {
    var binding = (status && status.binding) || {};
    var connected = !!(status && status.state === 'connected' && binding.projectId);
    var next = connected ? binding.projectId : '';
    if (next === boundProjectId) {
      if (next) ensureLoaded(next);
      return;
    }
    boundProjectId = next;
    expandedFor = null;
    if (boundProjectId) ensureLoaded(boundProjectId);
    notify();
  }

  window.GraneteUI.grip = {
    init: init,
    onBindingStatus: onBindingStatus,
    ensureLoaded: ensureLoaded,
    onProjectGrip: onProjectGrip,
    onProjectGripApplied: onGripMutation,
    onProjectGripUndone: onGripMutation,
    onProjectGripRedone: onGripMutation,
    renderProjectSection: renderProjectSection,
    renderFurnitureCard: renderFurnitureCard,
    renderBatchBlock: renderBatchBlock,
    applyStyle: applyStyle,
    applyFurnitureOverrides: applyFurnitureOverrides,
    applyFurnitureOwnOverhang: applyFurnitureOwnOverhang,
    undo: undo,
    redo: redo,
    reload: reload,
    hiddenFor: hiddenFor,
    sentenceFor: sentenceFor,
    reasonText: reasonText,
    boundProjectId: boundProject,
    // prueba: reset del estado por proyecto entre casos
    _resetForTest: function () { pendingOwnOverhang = {}; state = {}; inflight = {}; appliedInflight = {}; askedFor = {}; boundProjectId = ''; expandedFor = null; focusToggleFor = null; }
  };
})();
