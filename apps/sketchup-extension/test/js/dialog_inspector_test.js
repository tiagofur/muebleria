// Real JavaScript test harness for the #476 contextual inspector in
// dialog.html: renders SelectionContext payloads through the actual dialog
// script (vm sandbox + mock DOM) and asserts capability-driven gating,
// breadcrumb navigation, provenance copy, unmanaged state and multi-selection
// fail-closed behavior. Complements the Ruby tests (which prove the payload)
// by proving what the HtmlDialog actually renders and blocks.
const vm = require('vm');
const { runDialogScripts } = require('./support/dialog_scripts');
const assert = require('assert');

function createMockElement(id = '', tagName = 'DIV') {
  const classes = new Set();
  const attributes = {};
  const listeners = {};
  const children = [];
  let innerHTMLValue = '';
  let textContentValue = '';

  let classNameValue = '';
  const el = {
    id,
    tagName,
    children,
    style: {},
    disabled: false,
    type: '',
    title: '',
    value: '',
    checked: false,
    required: false,
    maxLength: -1,
    get className() {
      return classNameValue;
    },
    set className(val) {
      classNameValue = String(val);
      classes.clear();
      classNameValue.split(/\s+/).filter(Boolean).forEach((c) => classes.add(c));
    },
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
      toggle: (c) => (classes.has(c) ? classes.delete(c) : classes.add(c))
    },
    getAttribute: (k) => (k in attributes ? attributes[k] : null),
    setAttribute: (k, v) => { attributes[k] = String(v); },
    removeAttribute: (k) => { delete attributes[k]; },
    addEventListener: (evt, cb) => {
      listeners[evt] = listeners[evt] || [];
      listeners[evt].push(cb);
    },
    dispatchEvent: (event) => {
      (listeners[event.type] || []).forEach((cb) => cb(event));
      return true;
    },
    click: () => {
      (listeners['click'] || []).forEach((cb) => cb({ preventDefault: () => {} }));
    },
    focus: () => {},
    appendChild: (child) => {
      children.push(child);
      return child;
    },
    get innerHTML() {
      return innerHTMLValue;
    },
    set innerHTML(val) {
      innerHTMLValue = String(val);
      children.length = 0;
    },
    get textContent() {
      return textContentValue;
    },
    set textContent(val) {
      textContentValue = String(val);
    }
  };
  return el;
}

function buildSandbox() {
  const registry = {};
  const created = [];
  const bridgeCalls = [];

  const documentMock = {
    getElementById: (id) => (registry[id] = registry[id] || createMockElement(id)),
    createElement: (tag) => {
      const el = createMockElement('', tag);
      created.push(el);
      return el;
    },
    querySelector: (selector) => {
      // #1717: the Apertura card resolves its rendered button by
      // .door-toggle-motion-btn[data-door-slot] — honor it over the real
      // registry so the toggle feedback is observable. Anything else keeps
      // the throwaway tab probe (getAttribute -> null).
      const bySlot = selector && selector.match(/^\.door-toggle-motion-btn\[data-door-slot="(\d+)"\]$/);
      if (bySlot) {
        const flatten = (root) => (root.children || []).reduce((all, c) => all.concat([c], flatten(c)), []);
        const candidates = Object.keys(registry).reduce((all, id) => all.concat(flatten(registry[id])), []);
        const hit = candidates.find((node) => String(node.className || '').includes('door-toggle-motion-btn') &&
          node.getAttribute && node.getAttribute('data-door-slot') === bySlot[1]);
        if (hit) return hit;
      }
      return createMockElement('q', 'BUTTON'); // tab probe: getAttribute -> null
    },
    querySelectorAll: () => [],
    addEventListener: (evt, cb) => {
      (registry.__docListeners = registry.__docListeners || {})[evt] =
        (registry.__docListeners[evt] || []).concat(cb);
    }
  };

  const sandbox = {
    console,
    setTimeout: (fn) => { fn(); return 0; },
    clearTimeout: () => {},
    setInterval: () => 0,
    document: documentMock,
    window: {
      addEventListener: () => {},
      sketchup: {
        dialog_ready: () => bridgeCalls.push({ action: 'dialog_ready' }),
        get_catalog: () => bridgeCalls.push({ action: 'get_catalog' }),
        insert_furniture: (p) => bridgeCalls.push({ action: 'insert_furniture', payload: JSON.parse(p) }),
        update_furniture: (p) => bridgeCalls.push({ action: 'update_furniture', payload: JSON.parse(p) }),
        delete_selected_furniture: (p) => bridgeCalls.push({ action: 'delete_selected_furniture', payload: JSON.parse(p) }),
        select_furniture: (p) => bridgeCalls.push({ action: 'select_furniture', payload: JSON.parse(p) }),
        open_material_selector: (p) => bridgeCalls.push({ action: 'open_material_selector', payload: JSON.parse(p) }),
        toggle_door_motion: (p) => bridgeCalls.push({ action: 'toggle_door_motion', payload: JSON.parse(p) }),
        login: () => {}, logout: () => {}, close_dialog: () => {}
      }
    }
  };
  sandbox.__registry = registry;
  sandbox.__created = created;
  sandbox.__bridge = bridgeCalls;
  return sandbox;
}

function runDialog() {
  const sandbox = buildSandbox();
  vm.createContext(sandbox);
  runDialogScripts(sandbox);
  return sandbox;
}

function el(sandbox, id) {
  return sandbox.__registry[id];
}

function visible(elm) {
  return elm.style.display !== 'none';
}

function descendants(root) {
  return (root.children || []).reduce((all, child) => all.concat([child], descendants(child)), []);
}

const DEFINITION = {
  furniture_definition_id: 'mod-test',
  name: 'Mueble de Prueba',
  parameters: [{ name: 'widthMm', defaultValue: 600, type: 'number', label: 'Ancho', min: 300, max: 900, step: 10, unit: 'mm' }],
  materialRoles: [{ role: 'BODY', label: 'Cuerpo', optionIds: ['mat-1'] }]
};

function furnitureContext(overrides) {
  return Object.assign({
    kind: 'furniture',
    furnitureInstanceRef: 'ref-1',
    furnitureDefinitionId: 'mod-test',
    representation: 'native',
    ownerRecovery: 'none',
    semanticPath: ['Mueble de Prueba'],
    display: { name: 'Mueble de Prueba' },
    definition: DEFINITION,
    parameters: { widthMm: 600 },
    materialChoices: {},
    capabilities: {
      canEditParameters: { supported: true, reason: null },
      canEditMaterialRoles: { supported: true, reason: null },
      canEditHighLevelHardware: { supported: false, reason: 'x' },
      canDuplicate: { supported: false, reason: 'x' },
      canDelete: { supported: true, reason: null },
      canReviewPreflight: { supported: false, reason: 'x' },
      canInspectManufacturing: { supported: false, reason: 'x' }
    }
  }, overrides);
}

function partContext(overrides) {
  return Object.assign({
    kind: 'part',
    furnitureInstanceRef: 'ref-1',
    componentInstanceId: 'shelf-a',
    componentDefinitionId: 'st-comp-shelf',
    ownerRecovery: 'scan',
    semanticPath: ['Mueble de Prueba', 'Entrepaño 1'],
    display: { name: 'Entrepaño 1', role: 'shelf_1' },
    capabilities: {
      canMoveWithinConstraint: { supported: false, reason: 'Las posiciones internas las resuelve Granete.' },
      canDuplicate: { supported: false, reason: 'r' },
      canAddRelated: { supported: false, reason: 'r' },
      canRemove: { supported: false, reason: 'r' },
      canChangeJoinery: { supported: false, reason: 'r' },
      canInspectManufacturing: { supported: false, reason: 'r' }
    }
  }, overrides);
}

function hardwareContext(placementKind, overrides) {
  return Object.assign({
    kind: 'hardware',
    furnitureInstanceRef: 'ref-1',
    hardwarePlacementId: 'place-hw-1',
    hardwareDefinitionId: 'hw-handle',
    hostComponentInstanceId: 'door-1',
    placementKind: placementKind,
    ownerRecovery: 'scan',
    semanticPath: ['Mueble de Prueba', 'Manija 160'],
    display: { name: 'Manija 160' },
    capabilities: {
      canMove: { supported: false, reason: 'porvenancia' },
      canRotate: { supported: false, reason: 'r' },
      canChangeHandedness: { supported: false, reason: 'r' },
      canReplaceDefinition: { supported: false, reason: 'r' },
      canInspectMachining: { supported: false, reason: 'r' }
    }
  }, overrides);
}

function runTests() {
  const sandbox = runDialog();
  const dialog = sandbox.window.GraneteDialog;
  assert(dialog && typeof dialog.onSelectionChange === 'function', 'GraneteDialog.onSelectionChange must exist');
  let passed = 0;
  const check = (cond, msg) => { assert(cond, msg); passed += 1; };

  // --- furniture, editable: params + materials on, buttons enabled ---
  dialog.onSelectionChange(furnitureContext());
  check(visible(el(sandbox, 'inspector-active-view')), 'furniture shows the active view');
  check(!visible(el(sandbox, 'inspector-empty-state')), 'empty state hidden for furniture');
  check(!el(sandbox, 'inspector-edit-fieldset').disabled, 'fieldset enabled when editable');
  check(!el(sandbox, 'btn-apply').disabled, 'apply enabled when canEditParameters and no draft is pending');
  check(visible(el(sandbox, 'inspector-params-card')), 'params card visible when editable');
  check(!visible(el(sandbox, 'inspector-edit-blocker')), 'no blocker when editable');

  // --- furniture, capability denial (legacy/missing definition) ---
  dialog.onSelectionChange(furnitureContext({
    representation: 'legacy-group',
    definition: null,
    capabilities: {
      canEditParameters: { supported: false, reason: 'Representación legacy: requerí la migración.' },
      canEditMaterialRoles: { supported: false, reason: 'r' },
      canDelete: { supported: false, reason: 'r' }
    }
  }));
  check(el(sandbox, 'inspector-edit-fieldset').disabled, 'fieldset fail-closed when canEditParameters=false');
  check(el(sandbox, 'btn-apply').disabled, 'apply disabled when canEditParameters=false');
  check(visible(el(sandbox, 'inspector-edit-blocker')), 'blocker visible when canEditParameters=false');
  assert(el(sandbox, 'inspector-edit-blocker-reason').textContent.includes('legacy'),
    'blocker shows the capability reason');
  passed += 1;
  check(!visible(el(sandbox, 'inspector-params-card')), 'params hidden when not editable');

  // --- delete obeys its OWN capability: a missing catalog definition must
  //     not disable deleting the placed furniture ---
  dialog.onSelectionChange(furnitureContext({
    definition: null,
    capabilities: {
      canEditParameters: { supported: false, reason: 'La definición ya no está disponible.' },
      canEditMaterialRoles: { supported: false, reason: 'r' },
      canDelete: { supported: true, reason: null }
    }
  }));
  check(el(sandbox, 'inspector-edit-fieldset').disabled, 'edit fieldset fail-closed without definition');
  check(!el(sandbox, 'btn-delete').disabled, 'delete stays enabled when only canEditParameters is false');
  check(el(sandbox, 'inspector-delete-blocker').hidden === true, 'delete blocker note hidden while canDelete is enabled');

  // --- denied canDelete explains itself with the capability reason ---
  dialog.onSelectionChange(furnitureContext({
    capabilities: Object.assign({}, furnitureContext().capabilities, {
      canDelete: { supported: false, reason: 'Este mueble pertenece al proyecto conectado; eliminálo desde Granete.' }
    })
  }));
  check(el(sandbox, 'btn-delete').disabled, 'delete disabled when canDelete denied');
  check(el(sandbox, 'inspector-delete-blocker').hidden === false, 'delete blocker note visible when canDelete denied');
  check(el(sandbox, 'inspector-delete-blocker').textContent.includes('proyecto conectado'),
    'delete blocker note carries the capability reason');
  dialog.onSelectionChange(furnitureContext({ selectionCount: 3 }));
  check(el(sandbox, 'inspector-delete-blocker').hidden === true, 'delete blocker note hidden under multi-selection');
  check(visible(el(sandbox, 'inspector-multi-note')), 'multi note shown instead under multi-selection');

  // --- furniture, materials capability gates its own card ---
  dialog.onSelectionChange(furnitureContext({
    definition: Object.assign({}, DEFINITION, { materialRoles: [] }),
    capabilities: {
      canEditParameters: { supported: true, reason: null },
      canEditMaterialRoles: { supported: false, reason: 'Esta definición no expone roles.' },
      canDelete: { supported: true, reason: null }
    }
  }));
  check(!el(sandbox, 'inspector-edit-fieldset').disabled, 'fieldset stays enabled');
  check(!visible(el(sandbox, 'inspector-materials-card')), 'materials card obeys canEditMaterialRoles, not canEditParameters');
  check(el(sandbox, 'btn-apply').disabled === false, 'apply still available for parameters');

  // --- typed parameter controls execute real change handlers and preserve
  //     explicit false / empty string values instead of falling back to defaults ---
  const typedDefinition = Object.assign({}, DEFINITION, {
    parameters: DEFINITION.parameters.concat([
      { name: 'hasBackPanel', defaultValue: true, type: 'boolean', label: 'Respaldo', required: true },
      { name: 'customerNote', defaultValue: 'default', type: 'string', label: 'Nota', required: false, maxLength: 32 }
    ])
  });
  dialog.onSelectionChange(furnitureContext({
    definition: typedDefinition,
    parameters: { widthMm: 600, hasBackPanel: false, customerNote: '' }
  }));
  const paramControls = descendants(el(sandbox, 'inspector-params-container'));
  const booleanControl = paramControls.find((node) => node.id === 'param-hasBackPanel-inspector-params-container');
  const stringControl = paramControls.find((node) => node.id === 'param-customerNote-inspector-params-container');
  check(booleanControl && booleanControl.type === 'checkbox', 'boolean renders a native checkbox');
  check(booleanControl.checked === false, 'explicit false is preserved over the true default');
  check(booleanControl.getAttribute('aria-label') === 'Respaldo', 'boolean control has an accessible name');
  check(stringControl && stringControl.type === 'text', 'string renders a native text input');
  check(stringControl.value === '', 'explicit empty string is preserved over the non-empty default');
  check(stringControl.maxLength === 32, 'string input exposes the contract maxLength');
  booleanControl.checked = true;
  booleanControl.dispatchEvent({ type: 'change' });
  stringControl.value = 'Visible note';
  stringControl.dispatchEvent({ type: 'change' });
  check(visible(el(sandbox, 'inspector-footer')) &&
        el(sandbox, 'inspector-pending').textContent === '2 cambios pendientes',
    'both typed edits count as pending draft changes, nothing mutated yet');
  check(sandbox.__bridge.every((c) => c.action !== 'update_furniture'),
    'typed edits stay local until the explicit Apply');
  el(sandbox, 'btn-apply').click();
  const typedUpdate = sandbox.__bridge.filter((call) => call.action === 'update_furniture').pop();
  check(typedUpdate.payload.parameters.hasBackPanel === true, 'boolean change reaches the update payload');
  check(typedUpdate.payload.parameters.customerNote === 'Visible note', 'string change reaches the update payload');

  // Structured server codes produce stable user guidance without parsing messages.
  dialog.onUpdateResult({ success: false, issues: [{ code: 'PARAMETER_STRING_TOO_LONG', parameter: 'customerNote' }] });
  check(el(sandbox, 'toast-message').textContent.includes('longitud permitida'),
    'structured parameter code renders actionable copy');

  // --- multi-selection: inspectable, every mutation fail-closed ---
  dialog.onSelectionChange(furnitureContext({ selectionCount: 3 }));
  check(el(sandbox, 'inspector-edit-fieldset').disabled, 'multi-selection disables the whole mutation fieldset');
  check(el(sandbox, 'btn-apply').disabled, 'apply disabled on multi-selection');
  check(el(sandbox, 'btn-delete').disabled, 'delete disabled on multi-selection');
  check(visible(el(sandbox, 'inspector-multi-note')), 'multi-selection note visible');
  check(el(sandbox, 'inspector-multi-note').textContent.indexOf('#') === -1, 'multi note uses user copy without tracking numbers');

  // material apply must not mutate under multi-selection
  const bridgeBefore = sandbox.__bridge.length;
  dialog.onMaterialChoiceApplied({ role: 'BODY', materialId: 'mat-1', scope: 'furniture', context: 'inspector', instanceId: 'ref-1' });
  check(sandbox.__bridge.slice(bridgeBefore).every((c) => c.action !== 'update_furniture'),
    'onMaterialChoiceApplied never mutates under multi-selection');

  // and not when the materials capability is off
  dialog.onSelectionChange(furnitureContext({
    definition: Object.assign({}, DEFINITION, { materialRoles: [] }),
    capabilities: {
      canEditParameters: { supported: true, reason: null },
      canEditMaterialRoles: { supported: false, reason: 'no roles' },
      canDelete: { supported: true, reason: null }
    }
  }));
  const before2 = sandbox.__bridge.length;
  dialog.onMaterialChoiceApplied({ role: 'BODY', materialId: 'mat-1', scope: 'furniture', context: 'inspector', instanceId: 'ref-1' });
  check(sandbox.__bridge.slice(before2).every((c) => c.action !== 'update_furniture'),
    'onMaterialChoiceApplied obeys canEditMaterialRoles');

  // --- the draft Apply sends the LOCAL ref, never a fabricated business id ---
  dialog.onSelectionChange(furnitureContext());
  dialog.onMaterialChoiceApplied({ role: 'BODY', materialId: 'mat-1', scope: 'furniture', context: 'inspector', instanceId: 'ref-1' });
  el(sandbox, 'btn-apply').click();
  const updateCall = sandbox.__bridge.filter((c) => c.action === 'update_furniture').pop();
  check(updateCall && updateCall.payload.instanceId === 'ref-1', 'Apply sends furnitureInstanceRef as instanceId');
  check(updateCall.payload.materialChoices.BODY === 'mat-1', 'Apply materializes the drafted role');

  // --- part drill-down: breadcrumb + capabilities + collapsed tech detail ---
  dialog.onSelectionChange(partContext());
  check(visible(el(sandbox, 'inspector-child-view')), 'part shows the child view');
  check(!visible(el(sandbox, 'inspector-active-view')), 'furniture view hidden for part');
  const crumbOwner = el(sandbox, 'child-breadcrumb').children.find((c) => c.classList.contains('crumb-link'));
  check(!!crumbOwner && crumbOwner.textContent === 'Mueble de Prueba', 'breadcrumb names the owning furniture');
  check(el(sandbox, 'btn-goto-furniture').style.display === 'inline-flex', 'goto visible when owner resolved by scan');
  check(el(sandbox, 'child-capabilities').children.length === 6, 'all part capabilities rendered');
  const firstCap = el(sandbox, 'child-capabilities').children[0];
  check(firstCap.children.some((c) => c.textContent.includes('Las posiciones internas')),
    'capability denial shows its reason');
  check(el(sandbox, 'child-facts').children.length > 0, 'technical facts render inside the collapsible detail');

  // --- #467: structural part keeps the internal authoring card hidden ---
  check(!visible(el(sandbox, 'part-authoring-card')),
    'structural part does not offer internal authoring');

  // --- #467: movable internal renders the authoring card prefilled + gated ---
  const movablePart = partContext({
    componentPlacement: 'interno',
    assemblyTranslationMm: [18, 18, 150],
    capabilities: {
      canMoveWithinConstraint: { supported: true, reason: null },
      canDuplicate: { supported: true, reason: null },
      canAddRelated: { supported: true, reason: null },
      canRemove: { supported: true, reason: null },
      canChangeJoinery: { supported: false, reason: 'unión desde parámetros' },
      canInspectManufacturing: { supported: true, reason: null }
    }
  });
  dialog.onSelectionChange(movablePart);
  check(visible(el(sandbox, 'part-authoring-card')), 'movable internal shows the authoring card');
  check(descendants(el(sandbox, 'child-facts')).some((n) => n.textContent === 'shelf-a'),
    'collapsed tech facts still carry the exact occurrence id');
  check(el(sandbox, 'part-pos-x').value === 18 && el(sandbox, 'part-pos-y').value === 18 &&
    el(sandbox, 'part-pos-z').value === 150, 'position inputs prefilled with the resolved pose');
  check(el(sandbox, 'btn-apply-part-move').disabled === false, 'move enabled for movable internal');
  check(el(sandbox, 'btn-part-remove').disabled === false, 'remove enabled for movable internal');

  // hardware selection never shows the component card
  dialog.onSelectionChange(hardwareContext('manual'));
  check(!visible(el(sandbox, 'part-authoring-card')), 'hardware keeps the component card hidden');

  // breadcrumb crumb click navigates via the ref
  const crumb = el(sandbox, 'child-breadcrumb').children.find((c) => c.classList.contains('crumb-link'));
  check(!!crumb, 'owner breadcrumb crumb exists');
  crumb.click();
  const selectCall = sandbox.__bridge.filter((c) => c.action === 'select_furniture').pop();
  check(selectCall && selectCall.payload.furnitureInstanceRef === 'ref-1',
    'breadcrumb navigation sends furnitureInstanceRef');

  // ambiguous owner: honest note, no navigation
  dialog.onSelectionChange(partContext({ ownerRecovery: 'ambiguous' }));
  check(el(sandbox, 'child-owner-note').textContent.includes('varias copias'),
    'ambiguous owner explains itself');
  check(el(sandbox, 'btn-goto-furniture').style.display === 'none', 'no navigation when owner is ambiguous');

  // --- hardware provenance copy: manual / derived / unknown ---
  dialog.onSelectionChange(hardwareContext('manual'));
  check(el(sandbox, 'child-origin-note').textContent.includes('manual'), 'manual provenance copy');
  dialog.onSelectionChange(hardwareContext('derived'));
  check(el(sandbox, 'child-origin-note').textContent.includes('derivado'), 'derived provenance copy');
  dialog.onSelectionChange(hardwareContext('unknown'));
  check(el(sandbox, 'child-origin-note').textContent.includes('sin determinar'), 'unknown provenance fails closed in copy');

  // --- anchor face renders translated for display only; nothing fabricated ---
  dialog.onSelectionChange(hardwareContext('manual'));
  check(el(sandbox, 'hw-face-val').textContent === '--', 'missing anchor face renders -- instead of a fabricated face');
  dialog.onSelectionChange(hardwareContext('manual', { anchorFace: 'front' }));
  check(el(sandbox, 'hw-face-val').textContent === 'Frontal', 'known anchor face renders translated');
  dialog.onSelectionChange(hardwareContext('manual', { anchorFace: 'weird-face' }));
  check(el(sandbox, 'hw-face-val').textContent === 'weird-face', 'unknown anchor face renders raw');

  // --- unmanaged ---
  dialog.onSelectionChange({ kind: 'unmanaged', ownerRecovery: 'none', display: { name: '' }, capabilities: {} });
  check(visible(el(sandbox, 'inspector-unmanaged-view')), 'unmanaged shows its own state');
  check(!visible(el(sandbox, 'inspector-child-view')), 'child view hidden for unmanaged');
  check(!visible(el(sandbox, 'inspector-active-view')), 'furniture view hidden for unmanaged');

  // --- cleared selection ---
  dialog.onSelectionChange(null);
  check(visible(el(sandbox, 'inspector-empty-state')), 'cleared selection returns to empty state');

  // --- review #847: managed selection reaches the Inspector, and the
  // explicit "editar en el panel" intent wins even with the configurator
  // (activeLibDef) still open. Class-aware tab probe: the real panel marks
  // the active tab with .tab-button.active — the selector under test. ---
  const tabs = {
    library: sandbox.document.getElementById('tab-btn-library'),
    project: sandbox.document.getElementById('tab-btn-project'),
    inspector: sandbox.document.getElementById('tab-btn-inspector')
  };
  tabs.library.setAttribute('data-tab', 'library');
  tabs.project.setAttribute('data-tab', 'project');
  tabs.inspector.setAttribute('data-tab', 'inspector');
  tabs.library.classList.add('active');
  const originalQuerySelector = sandbox.document.querySelector;
  const originalQuerySelectorAll = sandbox.document.querySelectorAll;
  sandbox.document.querySelector = (sel) => {
    if (sel === '.tab-button.active') {
      return Object.values(tabs).find((t) => t.classList.contains('active')) || null;
    }
    const byDataTab = sel && sel.match(/^\.tab-button\[data-tab='(.+)'\]$/);
    if (byDataTab) return tabs[byDataTab[1]] || null;
    return originalQuerySelector(sel);
  };
  sandbox.document.querySelectorAll = (sel) => {
    if (sel === '.tab-button') return Object.values(tabs);
    return originalQuerySelectorAll(sel);
  };

  // Without activeLibDef a managed selection lands on the Inspector.
  dialog.onSelectionChange(furnitureContext());
  check(el(sandbox, 'pane-inspector').classList.contains('active'),
    'una selección gestionada activa el Inspector (selector .tab-button.active funcional)');

  // Back to the library with the configurator open (activeLibDef set).
  dialog.setCatalog({ definitions: [DEFINITION], presets: [], categories: [], materials: [], source: 'workshop' });
  const grid = el(sandbox, 'library-cards-grid');
  assert(grid.children.length > 0, 'la tarjeta del catálogo se renderizó');
  grid.children[0].click(); // opens the configurator: activeLibDef != null
  el(sandbox, 'pane-inspector').classList.remove('active');
  tabs.library.classList.add('active');
  tabs.inspector.classList.remove('active');
  dialog.onSelectionChange(furnitureContext({ furnitureInstanceRef: 'ref-2' }));
  check(!el(sandbox, 'pane-inspector').classList.contains('active'),
    'la selección NO expulsa al usuario del configurador abierto (contexto preservado)');
  check(el(sandbox, 'library-configurator-view').style.display !== 'none',
    'el configurador sigue visible tras la selección externa');

  // The explicit bridge Ruby pushes for "Granete: editar en el panel".
  dialog.activateInspectorTab();
  check(el(sandbox, 'pane-inspector').classList.contains('active') &&
        tabs.inspector.classList.contains('active') && !tabs.library.classList.contains('active'),
    'activateInspectorTab lleva al Inspector aunque el configurador siga abierto');

  // --- #1717 Apertura: el label del botón viene de la pose real que el
  // bridge decora en el payload (isOpen), NUNCA de una caché del dialog.
  // El bug: abrir la puerta del mueble A y seleccionar el mueble B cerrado
  // mostraba «Cerrar» en B (estado heredado por slot compartido).
  const doorContext = (ref, isOpen) => furnitureContext({
    furnitureInstanceRef: ref,
    definition: Object.assign({}, DEFINITION, {
      parameters: DEFINITION.parameters.concat([{ name: 'doorSwing', defaultValue: 'left', type: 'string', label: 'Lado' }])
    }),
    doorActors: [{ slotIndex: 0, kind: 'door', isOpen }]
  });
  const doorBtn = () => descendants(el(sandbox, 'inspector-opening-accessories-container'))
    .find((node) => node.className && String(node.className).includes('door-toggle-motion-btn'));

  // Mueble A: puerta abierta de verdad (decorado por Ruby) → «Cerrar».
  dialog.onSelectionChange(doorContext('ref-1', true));
  check(visible(el(sandbox, 'inspector-opening-accessories-card')), 'la card Apertura aparece con doorActors');
  check(doorBtn() && doorBtn().textContent === 'Cerrar', 'puerta abierta publicada muestra «Cerrar»');

  // Mueble B (OTRA instancia), puerta cerrada → «Abrir». El slot es el
  // mismo (0): el label no puede heredar el estado del mueble anterior.
  dialog.onSelectionChange(doorContext('ref-2', false));
  check(doorBtn() && doorBtn().textContent === 'Abrir',
    'la selección de otro mueble repinta el label desde SU payload, sin heredar el estado');

  // Toggle real: la respuesta del bridge muta el CONTEXTO actual (no un
  // mapa global) — un re-render del mismo mueble conserva la pose togglada.
  dialog.onDoorMotionToggled({ doorSlotIndex: 0, isOpen: true });
  check(doorBtn().textContent === 'Cerrar', 'el toggle repinta su botón al instante');
  dialog.onSelectionChange(doorContext('ref-2', false)); // Ruby re-publica verdad
  check(doorBtn().textContent === 'Abrir',
    'la próxima publicación del bridge manda: el re-render vuelve a la pose real');

  // Sin isOpen en el payload (actores sin decorar) → fail-closed a cerrada.
  dialog.onSelectionChange(furnitureContext({
    definition: Object.assign({}, DEFINITION, {
      parameters: DEFINITION.parameters.concat([{ name: 'doorSwing', defaultValue: 'left', type: 'string', label: 'Lado' }])
    }),
    doorActors: [{ slotIndex: 0, kind: 'door' }]
  }));
  check(doorBtn() && doorBtn().textContent === 'Abrir', 'actor sin isOpen se interpreta cerrado');

  // --- #1574: el lado de bisagra viaja desde Ruby (herrajes montados) —
  // una puerta única con bisagras a la derecha NUNCA cae al default «left».
  const doorTitle = () => descendants(el(sandbox, 'inspector-opening-accessories-container'))
    .find((node) => node.className && String(node.className).includes('door-group-title'));
  const toggleCalls = () => sandbox.__bridge.filter((c) => c.action === 'toggle_door_motion');
  dialog.onSelectionChange(furnitureContext({
    furnitureInstanceRef: 'ref-1574',
    doorActors: [{ slotIndex: 0, kind: 'door', swingSide: 'right', isOpen: false }]
  }));
  check(doorTitle() && doorTitle().textContent === 'Puerta 1 · Derecha',
    'puerta única con swingSide publicado se rotula con SU lado');
  const before = toggleCalls().length;
  doorBtn().onclick({ stopPropagation: () => {} });
  const sent = toggleCalls()[before];
  check(sent && sent.payload.swingSide === 'right' && sent.payload.doorSlotIndex === 0,
    'Abrir envía el lado publicado, no el default de la convención');

  // Sin dato publicado: una puerta única no inventa rótulo de lado.
  dialog.onSelectionChange(furnitureContext({
    furnitureInstanceRef: 'ref-1574b',
    doorActors: [{ slotIndex: 0, kind: 'door', isOpen: false }]
  }));
  check(doorTitle() && doorTitle().textContent === 'Puerta 1',
    'puerta única sin swingSide no se rotula con un lado desconocido');

  // Par de puertas: cada una con su lado publicado (aunque contradiga el slot).
  dialog.onSelectionChange(furnitureContext({
    furnitureInstanceRef: 'ref-1574c',
    doorActors: [{ slotIndex: 0, kind: 'door', swingSide: 'right' }, { slotIndex: 1, kind: 'door', swingSide: 'left' }]
  }));
  const titles = descendants(el(sandbox, 'inspector-opening-accessories-container'))
    .filter((node) => node.className && String(node.className).includes('door-group-title'))
    .map((node) => node.textContent);
  check(titles.join('|') === 'Puerta 1 · Derecha|Puerta 2 · Izquierda',
    'par de puertas: el rótulo sigue el lado publicado, no la convención de slots');

  return { success: true, testsPassed: passed };
}

try {
  const result = runTests();
  console.log(JSON.stringify(result));
} catch (err) {
  console.log(JSON.stringify({ success: false, error: String(err && err.message ? err.message : err) }));
  process.exit(1);
}
