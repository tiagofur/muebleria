// #848 Phase B C4.4 — real JavaScript harness for granete-configurator.js:
// the configurator module under window.GraneteUI. Drives the actual module
// file in a vm sandbox (mock DOM + recording GraneteUI.media/library mocks
// and sketchup bridge, injected shared-helper doubles) and proves the
// ownership contract: active definition configuration (params, material
// choices snapshot, presets), the browser↔configurator transition, the
// preview/summary dock, registered measures and the whole catalog placement
// intent (#469 preview payload + repeat + legacy fallbacks + idempotency).
// Shared helpers are INJECTED — the module must never duplicate them.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const MODULE_PATH = path.resolve(__dirname, '../../src/granete_for_sketchup/resources/js/granete-configurator.js');
const SOURCE = fs.readFileSync(MODULE_PATH, 'utf8');

let testsPassed = 0;
function test(name, fn) {
  fn();
  testsPassed += 1;
}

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
    hidden: false,
    type: '',
    title: '',
    value: '',
    checked: false,
    onchange: null,
    onclick: null,
    onerror: null,
    alt: '',
    src: '',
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
      contains: (c) => classes.has(c)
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
    querySelectorAll: (selector) => {
      // Shallow class query over direct children (preset chips).
      const cls = selector.replace(/^\./, '');
      return children.filter((c) => c.classList && c.classList.contains(cls));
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

function definition(overrides) {
  return Object.assign({
    furniture_definition_id: 'def-x',
    name: 'Mueble X',
    parameters: [
      { name: 'widthMm', label: 'Ancho (mm)', type: 'number', unit: 'mm', defaultValue: 800 },
      { name: 'heightMm', label: 'Alto (mm)', type: 'number', unit: 'mm', defaultValue: 720 }
    ]
  }, overrides);
}

// Fresh sandbox per test: mock DOM registry, recording GraneteUI.media /
// GraneteUI.library mocks (the real modules own those domains), the
// sketchup bridge and shared-helper doubles that record every call. The
// param/material onChange handles are captured so tests can drive edits.
function runModule(overrides) {
  const registry = {};
  const calls = {
    bridge: [],
    media: { filenameFromPath: [], resolveUrl: [], requestRefresh: [] },
    toasts: [],
    getDefaultParams: [],
    renderParamForm: [],
    defaultMaterialChoices: [],
    renderMaterialSelectors: [],
    estimatedPartsLabel: [],
    parameterIssueMessage: [],
    materialById: [],
    setProjectDefaultMaterial: [],
    switchTab: [],
    requestProjectFurniture: [],
    libraryRender: 0,
    formatCategoryLabel: [],
    insertionResults: []
  };
  const timeouts = [];
  let uuid = 0;

  const documentMock = {
    getElementById: (id) => (registry[id] = registry[id] || createMockElement(id)),
    createElement: (tag) => createMockElement('', tag)
  };

  const state = { connected: false, mediaUrls: {}, catalog: [], failBegin: false, hardwareCatalog: [], agregadosCatalog: [] };

  const deps = {
    icon: (name) => '<svg-' + name + '>',
    showToast: (type, message, actions) => calls.toasts.push({ type, message, actions }),
    createFurniturePlaceholderSvg: () => 'PLACEHOLDER-SVG',
    getDefaultParams: (def) => {
      calls.getDefaultParams.push(def);
      const p = {};
      ((def && def.parameters) || []).forEach((param) => { p[param.name] = param.defaultValue; });
      return p;
    },
    renderParamForm: (container, def, values, onChange) => {
      calls.renderParamForm.push({ container, def, values: Object.assign({}, values) });
      registry.__paramOnChange = onChange;
    },
    defaultMaterialChoices: (def) => {
      calls.defaultMaterialChoices.push(def);
      return { INTERIOR: 'mat-a', FRENTES: 'mat-b' };
    },
    renderMaterialSelectors: (card, container, def, choices, onChange, ctx) => {
      calls.renderMaterialSelectors.push({
        card, container, def,
        choices: Object.assign({}, choices),
        ctx: Object.assign({}, ctx)
      });
      registry.__materialOnChange = onChange;
    },
    estimatedPartsLabel: (def, values) => {
      calls.estimatedPartsLabel.push({ def, values: Object.assign({}, values) });
      return 'Aprox. 5 piezas';
    },
    parameterIssueMessage: (result, fallback) => {
      calls.parameterIssueMessage.push({ result, fallback });
      return 'ISSUE: ' + fallback;
    },
    materialById: (id) => {
      calls.materialById.push(id);
      return { materialId: id, name: 'Material ' + id };
    },
    isModelConnected: () => state.connected,
    setProjectDefaultMaterial: (role, id) => calls.setProjectDefaultMaterial.push({ role, id }),
    switchTab: (tab) => calls.switchTab.push(tab),
    requestProjectFurniture: () => calls.requestProjectFurniture.push('reload'),
    pfPlaceFailureMessage: (result) => (result && result.reason) || 'fallo de colocación',
    getHardwareCatalog: () => state.hardwareCatalog,
    getAgregadosCatalog: () => state.agregadosCatalog
  };

  const sandbox = {
    document: documentMock,
    setTimeout: (fn) => timeouts.push(fn),
    window: {
      crypto: { randomUUID: () => 'uuid-' + (++uuid) },
      sketchup: {
        begin_catalog_placement_preview: (payload) => {
          if (state.failBegin) { state.failBegin = false; throw new Error('bridge refused'); }
          calls.bridge.push({ fn: 'begin_catalog_placement_preview', payload: JSON.parse(payload) });
        },
        cancel_catalog_placement_preview: () => calls.bridge.push({ fn: 'cancel_catalog_placement_preview' }),
        select_furniture: (payload) => calls.bridge.push({ fn: 'select_furniture', payload: JSON.parse(payload) }),
        select_project_furniture: (payload) => calls.bridge.push({ fn: 'select_project_furniture', payload: JSON.parse(payload) }),
        create_project_furniture: (payload) => calls.bridge.push({ fn: 'create_project_furniture', payload: JSON.parse(payload) }),
        insert_furniture: (payload) => calls.bridge.push({ fn: 'insert_furniture', payload: JSON.parse(payload) }),
        // #1258: the Biblioteca hardware rows open the SAME floating catalog
        // as the Inspector (context "configurator").
        open_hardware_selector: (payload) => calls.bridge.push({ fn: 'open_hardware_selector', payload: JSON.parse(payload) })
      },
      GraneteDialog: {
        onInsertionResult: (result) => calls.insertionResults.push(result)
      },
      GraneteUI: {
        media: {
          filenameFromPath: (p) => {
            calls.media.filenameFromPath.push(p);
            return typeof p === 'string' && p ? p.split('/').pop() : '';
          },
          resolveUrl: (p) => {
            calls.media.resolveUrl.push(p);
            const name = typeof p === 'string' && p ? p.split('/').pop() : '';
            return state.mediaUrls[name];
          },
          requestRefresh: (f) => calls.media.requestRefresh.push(f)
        },
        library: {
          render: () => { calls.libraryRender += 1; },
          formatCategoryLabel: (catKey) => {
            calls.formatCategoryLabel.push(catKey);
            return 'Cat:' + catKey;
          },
          findDefinitionById: (id) => state.catalog.find((d) => d.furniture_definition_id === id) || null
        }
      }
    }
  };
  sandbox.__registry = registry;
  sandbox.__calls = calls;
  sandbox.__timeouts = timeouts;
  sandbox.__state = state;
  vm.createContext(sandbox);
  vm.runInContext(SOURCE, sandbox, { filename: MODULE_PATH });

  sandbox.window.GraneteUI.configurator.init(Object.assign({}, deps, overrides));
  return sandbox;
}

function el(sandbox, id) {
  return sandbox.__registry[id];
}

function visible(elm) {
  return elm.style.display !== 'none';
}

const PREVIEW_HOST = 'library-selected-preview';

test('registers window.GraneteUI.configurator with the expected public API', () => {
  const { window } = runModule();
  const configurator = window.GraneteUI.configurator;
  assert(configurator, 'window.GraneteUI.configurator must exist');
  ['init', 'open', 'close', 'getActiveDefinitionId', 'hasActiveDefinition', 'setPresets',
    'refreshAfterCatalog', 'updateInsertButton', 'rearmInsertButton',
    'getIntentKey', 'onInsertionResult', 'onCreateProjectFurnitureResult',
    'applyMaterialChoice']
    .forEach((key) => assert.strictEqual(typeof configurator[key], 'function', key));
});

test('re-execution is idempotent — one registration, same authority', () => {
  const sandbox = runModule();
  const first = sandbox.window.GraneteUI.configurator;
  vm.runInContext(SOURCE, sandbox, { filename: MODULE_PATH });
  assert.strictEqual(sandbox.window.GraneteUI.configurator, first,
    'dialog reopen safety: the module never registers a second authority');
});

test('init fails fast when a shared helper is missing — no silent duplication', () => {
  const sandbox = { document: { getElementById: () => createMockElement(), createElement: () => createMockElement() }, window: {} };
  vm.createContext(sandbox);
  vm.runInContext(SOURCE, sandbox, { filename: MODULE_PATH });
  assert.throws(() => sandbox.window.GraneteUI.configurator.init({ icon: () => '' }),
    /missing deps/);
});

test('open(def) switches the pane and renders identity, badge and description', () => {
  const sandbox = runModule();
  const def = definition({ code: 'BASE-60', category: 'kitchen_base', description: 'Módulo base' });
  sandbox.window.GraneteUI.configurator.open(def);
  assert.strictEqual(el(sandbox, 'library-browser-view').style.display, 'none');
  assert.strictEqual(el(sandbox, 'library-configurator-view').style.display, 'block');
  assert.strictEqual(el(sandbox, 'library-selected-name').textContent, 'Mueble X');
  assert.strictEqual(el(sandbox, 'library-selected-code').textContent, 'BASE-60');
  assert.strictEqual(el(sandbox, 'library-selected-category-badge').textContent, 'Cat:kitchen_base',
    'the category label comes from the Library authority API');
  assert.strictEqual(el(sandbox, 'library-furniture-desc').textContent, 'Módulo base');
  assert.deepStrictEqual(sandbox.__calls.formatCategoryLabel, ['kitchen_base']);
});

test('active definition identity: getActiveDefinitionId / hasActiveDefinition', () => {
  const sandbox = runModule();
  const configurator = sandbox.window.GraneteUI.configurator;
  assert.strictEqual(configurator.getActiveDefinitionId(), null);
  assert.strictEqual(configurator.hasActiveDefinition(), false);
  configurator.open(definition());
  assert.strictEqual(configurator.getActiveDefinitionId(), 'def-x');
  assert.strictEqual(configurator.hasActiveDefinition(), true);
  // Distinct semantics preserved: a definition object without id keeps
  // hasActiveDefinition true while getActiveDefinitionId is falsy
  // (undefined, exactly like the original inline accessor).
  configurator.open(definition({ furniture_definition_id: undefined }));
  assert.ok(!configurator.getActiveDefinitionId());
  assert.strictEqual(configurator.hasActiveDefinition(), true);
});

test('open resets params to the definition defaults through the injected helper', () => {
  const sandbox = runModule();
  sandbox.window.GraneteUI.configurator.open(definition());
  assert.strictEqual(sandbox.__calls.getDefaultParams.length, 1);
  const form = sandbox.__calls.renderParamForm[sandbox.__calls.renderParamForm.length - 1];
  assert.strictEqual(form.container.id, 'library-params-container');
  assert.deepStrictEqual(form.values, { widthMm: 800, heightMm: 720 });
});

test('open resets the material choices snapshot (explicit configurator lineage context)', () => {
  const sandbox = runModule();
  sandbox.window.GraneteUI.configurator.open(definition());
  assert.strictEqual(sandbox.__calls.defaultMaterialChoices.length, 1);
  const render = sandbox.__calls.renderMaterialSelectors[sandbox.__calls.renderMaterialSelectors.length - 1];
  assert.strictEqual(render.card.id, 'library-materials-card');
  assert.deepStrictEqual(render.choices, { INTERIOR: 'mat-a', FRENTES: 'mat-b' });
  // #784 R4: the open path passes the EXPLICIT configurator context — the
  // lineage badges read the customization signal, never card-identity
  // heuristics or value equality.
  assert.strictEqual(render.ctx.context, 'configurator');
  assert.strictEqual(render.ctx.designLineage, false);
  assert.strictEqual(Object.keys(render.ctx.customizedRoles || {}).length, 0);
});

test('preview renders the media-backed image with its grant name', () => {
  const sandbox = runModule();
  sandbox.__state.mediaUrls['preview.png'] = 'https://cdn.test/grant?exp=1';
  sandbox.window.GraneteUI.configurator.open(definition({ imageUrl: 'https://cdn.test/previews/preview.png' }));
  const host = el(sandbox, PREVIEW_HOST);
  assert.strictEqual(host.children.length, 1);
  const img = host.children[0];
  assert.strictEqual(img.tagName.toLowerCase(), 'img');
  assert.strictEqual(img.getAttribute('data-media-name'), 'preview.png');
  assert.strictEqual(img.src, 'https://cdn.test/grant?exp=1');
});

test('preview image failure falls back to the isometric placeholder and asks for a re-mint', () => {
  const sandbox = runModule();
  sandbox.__state.mediaUrls['preview.png'] = 'https://cdn.test/grant?exp=1';
  sandbox.window.GraneteUI.configurator.open(definition({ imageUrl: 'x/preview.png' }));
  const img = el(sandbox, PREVIEW_HOST).children[0];
  img.onerror();
  assert.strictEqual(el(sandbox, PREVIEW_HOST).innerHTML, 'PLACEHOLDER-SVG');
  assert.deepStrictEqual(sandbox.__calls.media.requestRefresh, ['preview.png']);
});

test('preview without any URL renders the placeholder fallback', () => {
  const sandbox = runModule();
  sandbox.window.GraneteUI.configurator.open(definition({}));
  assert.strictEqual(el(sandbox, PREVIEW_HOST).innerHTML, 'PLACEHOLDER-SVG');
  assert.deepStrictEqual(sandbox.__calls.media.requestRefresh, [],
    'no media name → no refresh request');
});

test('a parameter edit updates the state, the summary and clears the intent key', () => {
  const sandbox = runModule();
  const configurator = sandbox.window.GraneteUI.configurator;
  configurator.open(definition());
  el(sandbox, 'btn-insert').click(); // mints an intent key
  const keyBefore = configurator.getIntentKey();
  assert.ok(keyBefore);
  sandbox.__registry.__paramOnChange('widthMm', 900, 'mm');
  assert.strictEqual(el(sandbox, 'library-summary-dims').textContent, '900 × 720 × 590 mm');
  assert.strictEqual(configurator.getIntentKey(), null, 'editing invalidates the intent');
  const parts = sandbox.__calls.estimatedPartsLabel[sandbox.__calls.estimatedPartsLabel.length - 1];
  assert.strictEqual(parts.values.widthMm, 900, 'the parts label consumes the CURRENT values');
});

test('summary dims follow the widthMm || lengthMm chain with honest fallbacks', () => {
  const sandbox = runModule();
  const configurator = sandbox.window.GraneteUI.configurator;
  configurator.open(definition({ parameters: [{ name: 'lengthMm', type: 'number', unit: 'mm', defaultValue: 1200 }] }));
  assert.strictEqual(el(sandbox, 'library-summary-dims').textContent, '1200 × 720 × 590 mm');
  configurator.open(definition({ parameters: [] }));
  assert.strictEqual(el(sandbox, 'library-summary-dims').textContent, '600 × 720 × 590 mm');
});

test('a project-scoped material choice updates the snapshot and the project default', () => {
  const sandbox = runModule();
  const configurator = sandbox.window.GraneteUI.configurator;
  configurator.open(definition());
  el(sandbox, 'btn-insert').click();
  sandbox.__registry.__materialOnChange('FRENTES', 'mat-z', 'project');
  const render = sandbox.__calls.renderMaterialSelectors[sandbox.__calls.renderMaterialSelectors.length - 1];
  // The onChange writes through the choices object the renderer owns.
  assert.deepStrictEqual(sandbox.__calls.setProjectDefaultMaterial, [{ role: 'FRENTES', id: 'mat-z' }]);
  assert.strictEqual(configurator.getIntentKey(), null, 'a material change invalidates the intent');
  assert.ok(render);
});

test('registered measures show the recorded values and restore them on click', () => {
  const sandbox = runModule();
  const configurator = sandbox.window.GraneteUI.configurator;
  const def = definition({ parameters: [
    { name: 'widthMm', type: 'number', unit: 'mm', defaultValue: 600 },
    { name: 'heightMm', type: 'number', unit: 'mm', defaultValue: 2000 }
  ] });
  configurator.open(def);
  sandbox.__registry.__paramOnChange('widthMm', 900, 'mm');
  sandbox.__registry.__paramOnChange('heightMm', 1600, 'mm');
  const button = el(sandbox, 'btn-registered-measures');
  assert.strictEqual(button.style.display, 'flex');
  assert.ok(button.innerHTML.includes('Medidas registradas: 600 mm × 2000 mm'));
  button.onclick();
  const form = sandbox.__calls.renderParamForm[sandbox.__calls.renderParamForm.length - 1];
  assert.deepStrictEqual(form.values, { widthMm: 600, heightMm: 2000 },
    'the registered defaults replace the edited values');
  assert.strictEqual(el(sandbox, 'library-summary-dims').textContent, '600 × 2000 × 590 mm');
  const toast = sandbox.__calls.toasts[sandbox.__calls.toasts.length - 1];
  assert.strictEqual(toast.type, 'success');
  assert.ok(toast.message.includes('Medidas del registro aplicadas'));
});

test('definitions without registered mm measures hide the button', () => {
  const sandbox = runModule();
  sandbox.window.GraneteUI.configurator.open(definition({ parameters: [
    { name: 'shelfCount', type: 'number', unit: 'count', defaultValue: 3 }
  ] }));
  const button = el(sandbox, 'btn-registered-measures');
  assert.strictEqual(button.style.display, 'none');
  assert.strictEqual(button.onclick, null);
});

test('presets are filtered per definition and hidden when none match', () => {
  const sandbox = runModule();
  const configurator = sandbox.window.GraneteUI.configurator;
  configurator.setPresets([
    { furnitureDefinitionId: 'def-x', name: 'Estándar', parameters: { widthMm: 900 } },
    { furnitureDefinitionId: 'def-other', name: 'Ajeno', parameters: {} }
  ]);
  configurator.open(definition());
  const container = el(sandbox, 'library-presets-container');
  assert.strictEqual(el(sandbox, 'library-presets-card').style.display, 'block');
  assert.strictEqual(container.children.length, 1);
  assert.strictEqual(container.children[0].textContent, 'Estándar');

  configurator.open(definition({ furniture_definition_id: 'def-third' }));
  assert.strictEqual(el(sandbox, 'library-presets-card').style.display, 'none');
  assert.strictEqual(el(sandbox, 'library-presets-container').children.length, 0);
});

test('applying a preset merges defaults + preset params and marks the chip active', () => {
  const sandbox = runModule();
  const configurator = sandbox.window.GraneteUI.configurator;
  configurator.setPresets([
    { furnitureDefinitionId: 'def-x', name: 'Estándar', parameters: { widthMm: 900 } }
  ]);
  configurator.open(definition());
  const chip = el(sandbox, 'library-presets-container').children[0];
  chip.click();
  const form = sandbox.__calls.renderParamForm[sandbox.__calls.renderParamForm.length - 1];
  assert.deepStrictEqual(form.values, { widthMm: 900, heightMm: 720 },
    'preset parameters ride on top of the definition defaults');
  assert(chip.classList.contains('active'));
  assert.strictEqual(el(sandbox, 'library-summary-dims').textContent, '900 × 720 × 590 mm');
});

test('insert label follows the model connection through the injected accessor', () => {
  const sandbox = runModule();
  const configurator = sandbox.window.GraneteUI.configurator;
  configurator.open(definition());
  const button = el(sandbox, 'btn-insert');
  assert.ok(button.innerHTML.includes('Insertar en Modelo'));
  assert.strictEqual(button.title, 'Inserta el mueble localmente en el modelo');
  sandbox.__state.connected = true;
  configurator.updateInsertButton();
  assert.ok(button.innerHTML.includes('Agregar al diseño'));
  assert.strictEqual(button.title, 'Crea un nuevo mueble en el proyecto y lo agrega a este diseño');
});

test('insert click sends the catalog placement payload with a fresh idempotency key', () => {
  const sandbox = runModule();
  const configurator = sandbox.window.GraneteUI.configurator;
  configurator.open(definition());
  sandbox.__registry.__paramOnChange('widthMm', 900, 'mm');
  const button = el(sandbox, 'btn-insert');
  button.click();
  assert.strictEqual(sandbox.__calls.bridge.length, 1);
  const call = sandbox.__calls.bridge[0];
  assert.strictEqual(call.fn, 'begin_catalog_placement_preview');
  assert.deepStrictEqual(call.payload, {
    definitionId: 'def-x',
    parameters: { widthMm: 900, heightMm: 720 },
    materialChoices: { INTERIOR: 'mat-a', FRENTES: 'mat-b' },
    idempotencyKey: 'uuid-1'
  });
  assert.strictEqual(button.disabled, true);
  assert.ok(button.innerHTML.includes('Vista previa en el modelo'));
  assert.strictEqual(configurator.getIntentKey(), 'uuid-1');
});

test('retry within one gesture keeps the key; an invalidated gesture mints a fresh one', () => {
  const sandbox = runModule();
  const configurator = sandbox.window.GraneteUI.configurator;
  configurator.open(definition());
  const button = el(sandbox, 'btn-insert');
  button.click();
  assert.strictEqual(configurator.getIntentKey(), 'uuid-1');
  // Cancel → re-arm → click again is a RETRY of the same gesture: the
  // configuration never changed, so the identity is stable.
  configurator.rearmInsertButton();
  button.click();
  assert.strictEqual(configurator.getIntentKey(), 'uuid-1');
  // An edit invalidates the intent: the next click is a new gesture.
  sandbox.__registry.__paramOnChange('widthMm', 900, 'mm');
  assert.strictEqual(configurator.getIntentKey(), null);
  button.click();
  assert.strictEqual(configurator.getIntentKey(), 'uuid-2');
});

function lastToast(sandbox) {
  return sandbox.__calls.toasts[sandbox.__calls.toasts.length - 1];
}

function runToastAction(sandbox, label) {
  lastToast(sandbox).actions.find((action) => action.label === label).run();
}

function placeLocally(sandbox) {
  const configurator = sandbox.window.GraneteUI.configurator;
  configurator.open(definition());
  el(sandbox, 'btn-insert').click();
  sandbox.__calls.bridge.length = 0;
  configurator.onInsertionResult({ success: true, name: 'Mueble X', placed_via_preview: true,
    instance_id: 'local-1', component_count: 4, hardware_count: 2 });
  return configurator;
}

test('one click places one furniture and returns to the Library list (#1782)', () => {
  const sandbox = runModule();
  const configurator = placeLocally(sandbox);
  assert.strictEqual(sandbox.__calls.bridge.length, 0, 'no preview is re-begun');
  assert.strictEqual(configurator.hasActiveDefinition(), false);
  assert.strictEqual(el(sandbox, 'library-browser-view').style.display, 'block');
  assert.strictEqual(sandbox.__calls.switchTab.length, 0);
  const toast = lastToast(sandbox);
  assert.ok(toast.message.includes('4 componente') && toast.message.includes('2 herrajes'));
  assert.strictEqual(toast.actions.map((a) => a.label).join(' | '), 'Insertar otro igual | Ajustar');
});

test('«Insertar otro igual» previews the SAME preset with a fresh key', () => {
  const sandbox = runModule();
  placeLocally(sandbox);
  runToastAction(sandbox, 'Insertar otro igual');
  assert.deepStrictEqual(sandbox.__calls.bridge[0].payload, {
    definitionId: 'def-x',
    parameters: { widthMm: 800, heightMm: 720 },
    materialChoices: { INTERIOR: 'mat-a', FRENTES: 'mat-b' },
    idempotencyKey: 'uuid-2'
  });
  assert.strictEqual(el(sandbox, 'btn-insert').disabled, true);
});

test('«Ajustar» selects the placed furniture on each lane', () => {
  const local = runModule();
  placeLocally(local);
  runToastAction(local, 'Ajustar');
  assert.deepStrictEqual(local.__calls.bridge, [
    { fn: 'select_furniture', payload: { furnitureInstanceRef: 'local-1' } }
  ]);

  const connected = runModule();
  connected.__state.connected = true;
  const configurator = connected.window.GraneteUI.configurator;
  configurator.open(definition());
  el(connected, 'btn-insert').click();
  connected.__calls.bridge.length = 0;
  configurator.onCreateProjectFurnitureResult({ ok: true, code: 'placed', instanceId: 'fi-1' });
  assert.strictEqual(connected.__calls.switchTab.length, 0);
  assert.strictEqual(configurator.hasActiveDefinition(), false);
  assert.strictEqual(connected.__calls.bridge.length, 0);
  runToastAction(connected, 'Ajustar');
  assert.deepStrictEqual(connected.__calls.bridge, [
    { fn: 'select_project_furniture', payload: { furnitureInstanceId: 'fi-1', openInspector: true } }
  ]);
  assert.deepStrictEqual(connected.__calls.switchTab, [],
    'the host opens the Inspector, and only when it could select the furniture');
});

test('opening another furniture ends the live preview of the previous one', () => {
  const sandbox = runModule();
  const configurator = sandbox.window.GraneteUI.configurator;
  configurator.open(definition());
  const button = el(sandbox, 'btn-insert');
  button.click();
  configurator.close();
  sandbox.__calls.bridge.length = 0;

  configurator.open(definition());
  assert.strictEqual(sandbox.__calls.bridge.length, 0, 'browsing back to the SAME furniture keeps its preview');

  configurator.open(definition({ furniture_definition_id: 'def-y' }));
  assert.deepStrictEqual(sandbox.__calls.bridge.map((c) => c.fn), ['cancel_catalog_placement_preview']);

  configurator.rearmInsertButton(); // the host answers preview_cancelled
  assert.strictEqual(button.disabled, false);
  button.click();
  assert.strictEqual(sandbox.__calls.bridge[1].payload.definitionId, 'def-y');
});

test('opening another furniture with no live placement cancels nothing', () => {
  const sandbox = runModule();
  const configurator = sandbox.window.GraneteUI.configurator;
  configurator.open(definition());
  configurator.open(definition({ furniture_definition_id: 'def-y' }));
  assert.strictEqual(sandbox.__calls.bridge.length, 0);
});

test('a successful legacy insert advertises the Move handoff', () => {
  const sandbox = runModule();
  const configurator = sandbox.window.GraneteUI.configurator;
  configurator.open(definition());
  el(sandbox, 'btn-insert').click();
  configurator.onInsertionResult({ success: true, name: 'Mueble X' });
  const toast = sandbox.__calls.toasts[sandbox.__calls.toasts.length - 1];
  assert.ok(toast.message.includes('tecla M'));
  assert.strictEqual(el(sandbox, 'btn-insert').disabled, false);
});

test('a failed insert reports the shared parameter issue copy', () => {
  const sandbox = runModule();
  const configurator = sandbox.window.GraneteUI.configurator;
  configurator.open(definition());
  el(sandbox, 'btn-insert').click();
  configurator.onInsertionResult({ success: false, issues: [{ code: 'PARAMETER_OUT_OF_RANGE' }] });
  assert.strictEqual(el(sandbox, 'btn-insert').disabled, false);
  const toast = sandbox.__calls.toasts[sandbox.__calls.toasts.length - 1];
  assert.strictEqual(toast.type, 'error');
  assert.strictEqual(toast.message, 'ISSUE: No se pudo insertar el mueble.');
  assert.strictEqual(sandbox.__calls.parameterIssueMessage.length, 1);
});

test('rearmInsertButton restores the honest entry point', () => {
  const sandbox = runModule();
  const configurator = sandbox.window.GraneteUI.configurator;
  configurator.open(definition());
  el(sandbox, 'btn-insert').click();
  configurator.rearmInsertButton();
  const button = el(sandbox, 'btn-insert');
  assert.strictEqual(button.disabled, false);
  assert.ok(button.innerHTML.includes('Insertar en Modelo'),
    'the label follows the (disconnected) model state again');
});

test('legacy connected fallback: create_project_furniture and its result flow', () => {
  const sandbox = runModule();
  const configurator = sandbox.window.GraneteUI.configurator;
  sandbox.__state.connected = true;
  delete sandbox.window.sketchup.begin_catalog_placement_preview;
  configurator.open(definition());
  el(sandbox, 'btn-insert').click();
  assert.strictEqual(sandbox.__calls.bridge.length, 1);
  assert.strictEqual(sandbox.__calls.bridge[0].fn, 'create_project_furniture');
  assert.strictEqual(sandbox.__calls.bridge[0].payload.idempotencyKey, 'uuid-1');
  assert.ok(el(sandbox, 'btn-insert').innerHTML.includes('Agregando al diseño'));

  // ok result of a PURE create gesture: no preview payload was saved by the
  // create path (original behavior) → navigate to the Project tab.
  configurator.onCreateProjectFurnitureResult({ ok: true });
  assert.deepStrictEqual(sandbox.__calls.switchTab, ['project']);
  assert.deepStrictEqual(sandbox.__calls.requestProjectFurniture, ['reload']);

  // created_pending → honest warning + project tab
  configurator.onCreateProjectFurnitureResult({ ok: false, code: 'created_pending', instanceId: 'fi-1' });
  const toast = sandbox.__calls.toasts[sandbox.__calls.toasts.length - 1];
  assert.strictEqual(toast.type, 'warning');
  assert.ok(toast.message.includes('fi-1'));

  // hard failure → shared failure copy
  configurator.onCreateProjectFurnitureResult({ ok: false, code: 'unbound' });
  const error = sandbox.__calls.toasts[sandbox.__calls.toasts.length - 1];
  assert.strictEqual(error.type, 'error');
});

test('create result offers the follow-ups only from a prior preview gesture', () => {
  const sandbox = runModule();
  const configurator = sandbox.window.GraneteUI.configurator;
  sandbox.__state.connected = true;
  configurator.open(definition());
  const button = el(sandbox, 'btn-insert');
  // Gesture 1: the preview path saves the payload.
  button.click();
  assert.strictEqual(sandbox.__calls.bridge[0].fn, 'begin_catalog_placement_preview');
  // Degraded runtime mid-gesture: the preview callback disappears, the
  // re-armed retry keeps the SAME key and falls back to create.
  delete sandbox.window.sketchup.begin_catalog_placement_preview;
  configurator.rearmInsertButton();
  button.click();
  assert.strictEqual(sandbox.__calls.bridge[1].fn, 'create_project_furniture');
  assert.strictEqual(sandbox.__calls.bridge[1].payload.idempotencyKey, 'uuid-1',
    'same-gesture retry keeps the identity');
  // Host recovers the preview callback before the result lands: the ok
  // result offers it again (fresh key, on request) and never hijacks the tab.
  sandbox.window.sketchup.begin_catalog_placement_preview = (payload) => {
    sandbox.__calls.bridge.push({ fn: 'begin_catalog_placement_preview', payload: JSON.parse(payload) });
  };
  sandbox.__calls.switchTab.length = 0;
  configurator.onCreateProjectFurnitureResult({ ok: true });
  assert.strictEqual(sandbox.__calls.bridge.length, 2, 'nothing re-begins on its own');
  runToastAction(sandbox, 'Insertar otro igual');
  assert.strictEqual(sandbox.__calls.bridge[2].fn, 'begin_catalog_placement_preview');
  assert.strictEqual(sandbox.__calls.bridge[2].payload.idempotencyKey, 'uuid-2');
  assert.deepStrictEqual(sandbox.__calls.switchTab, []);
  assert.deepStrictEqual(sandbox.__calls.requestProjectFurniture, ['reload']);
});

test('legacy local fallback: origin-first insert without idempotency key', () => {
  const sandbox = runModule();
  const configurator = sandbox.window.GraneteUI.configurator;
  delete sandbox.window.sketchup.begin_catalog_placement_preview;
  delete sandbox.window.sketchup.create_project_furniture;
  configurator.open(definition());
  el(sandbox, 'btn-insert').click();
  assert.strictEqual(sandbox.__calls.bridge.length, 1);
  assert.strictEqual(sandbox.__calls.bridge[0].fn, 'insert_furniture');
  assert.strictEqual(sandbox.__calls.bridge[0].payload.idempotencyKey, undefined,
    'the legacy local path never minted an identity');
  assert.strictEqual(configurator.getIntentKey(), null);
  assert.ok(el(sandbox, 'btn-insert').innerHTML.includes('Insertando…'));
});

test('no bridge at all: the demo timeout settles through GraneteDialog.onInsertionResult', () => {
  const sandbox = runModule();
  const configurator = sandbox.window.GraneteUI.configurator;
  delete sandbox.window.sketchup.begin_catalog_placement_preview;
  delete sandbox.window.sketchup.create_project_furniture;
  delete sandbox.window.sketchup.insert_furniture;
  configurator.open(definition());
  el(sandbox, 'btn-insert').click();
  assert.strictEqual(sandbox.__timeouts.length, 1);
  sandbox.__timeouts[0]();
  assert.strictEqual(sandbox.__calls.insertionResults.length, 1);
  assert.strictEqual(sandbox.__calls.insertionResults[0].success, true);
  assert.strictEqual(sandbox.__calls.insertionResults[0].name, 'Mueble X');
});

test('close() returns to the browser and clears the active definition', () => {
  const sandbox = runModule();
  const configurator = sandbox.window.GraneteUI.configurator;
  configurator.open(definition());
  const renders = sandbox.__calls.libraryRender;
  configurator.close();
  assert.strictEqual(el(sandbox, 'library-browser-view').style.display, 'block');
  assert.strictEqual(el(sandbox, 'library-configurator-view').style.display, 'none');
  assert.strictEqual(sandbox.__calls.libraryRender, renders + 1, 'the browser re-renders');
  assert.strictEqual(configurator.hasActiveDefinition(), false);
  assert.strictEqual(configurator.getActiveDefinitionId(), null);
});

test('refreshAfterCatalog re-opens with the FRESH definition object when it still exists', () => {
  const sandbox = runModule();
  const configurator = sandbox.window.GraneteUI.configurator;
  const stale = definition({ description: 'vieja' });
  configurator.open(stale);
  const fresh = definition({ description: 'nueva' });
  sandbox.__state.catalog = [fresh];
  configurator.setPresets([]);
  configurator.refreshAfterCatalog();
  assert.strictEqual(el(sandbox, 'library-furniture-desc').textContent, 'nueva',
    'the configurator re-renders from the fresh catalog object, never a stale copy');
  assert.strictEqual(el(sandbox, 'library-configurator-view').style.display, 'block');
});

test('refreshAfterCatalog shows the browser when the definition disappeared — without resetting the active reference (preserved quirk)', () => {
  const sandbox = runModule();
  const configurator = sandbox.window.GraneteUI.configurator;
  configurator.open(definition());
  sandbox.__state.catalog = [];
  configurator.refreshAfterCatalog();
  assert.strictEqual(el(sandbox, 'library-browser-view').style.display, 'block');
  assert.strictEqual(configurator.hasActiveDefinition(), true,
    'pre-existing behavior: a disappeared definition does NOT null the active reference');
});

test('applyMaterialChoice updates the snapshot through the injected renderer', () => {
  const sandbox = runModule();
  const configurator = sandbox.window.GraneteUI.configurator;
  configurator.open(definition());
  const renders = sandbox.__calls.renderMaterialSelectors.length;
  configurator.applyMaterialChoice('FRENTES', 'mat-z', false);
  assert.strictEqual(sandbox.__calls.renderMaterialSelectors.length, renders + 1);
  const render = sandbox.__calls.renderMaterialSelectors[renders];
  assert.strictEqual(render.ctx.context, 'configurator');
  assert.strictEqual(render.ctx.definitionId, 'def-x');
  assert.ok(sandbox.__calls.materialById.includes('mat-z'));
  const toast = sandbox.__calls.toasts[sandbox.__calls.toasts.length - 1];
  assert.ok(toast.message.includes('Material mat-z'));
  assert.ok(toast.message.includes('Acabado seleccionado'));

  configurator.applyMaterialChoice('INTERIOR', 'mat-p', true);
  const projectToast = sandbox.__calls.toasts[sandbox.__calls.toasts.length - 1];
  assert.ok(projectToast.message.includes('Acabado temporal de sesión'),
    'project scope keeps the session-scope copy');
});

test('#784 R4: insert click in connected mode sends payload.materialOverrides containing only customized roles', () => {
  const sandbox = runModule();
  const configurator = sandbox.window.GraneteUI.configurator;
  sandbox.__state.connected = true;
  configurator.open(definition());

  // 1. Untouched finishes: materialOverrides is empty
  el(sandbox, 'btn-insert').click();
  assert.strictEqual(sandbox.__calls.bridge.length, 1);
  const call1 = sandbox.__calls.bridge[0];
  assert.strictEqual(call1.fn, 'begin_catalog_placement_preview');
  assert.deepStrictEqual(call1.payload.materialOverrides, {}, 'untouched roles produce empty materialOverrides');
  assert.deepStrictEqual(call1.payload.materialChoices, { INTERIOR: 'mat-a', FRENTES: 'mat-b' });

  // 2. Customizing one role: only that role appears in materialOverrides
  configurator.rearmInsertButton();
  configurator.applyMaterialChoice('FRENTES', 'mat-custom', false);
  el(sandbox, 'btn-insert').click();
  assert.strictEqual(sandbox.__calls.bridge.length, 2);
  const call2 = sandbox.__calls.bridge[1];
  assert.deepStrictEqual(call2.payload.materialOverrides, { FRENTES: 'mat-custom' },
    'customized role is the ONLY key in materialOverrides');
  assert.strictEqual(call2.payload.materialChoices.FRENTES, 'mat-custom');
  assert.strictEqual(call2.payload.materialChoices.INTERIOR, 'mat-a');
});

test('#784 R4: renderMaterialSelectors receives the explicit lineage context (customization signal, never equality)', () => {
  const sandbox = runModule();
  const configurator = sandbox.window.GraneteUI.configurator;

  // Unbound model: no lineage context flags — badges stay off.
  configurator.open(definition());
  let render = sandbox.__calls.renderMaterialSelectors[sandbox.__calls.renderMaterialSelectors.length - 1];
  assert.strictEqual(render.ctx.context, 'configurator');
  assert.strictEqual(render.ctx.designLineage, false, 'unbound model carries no lineage');
  assert.strictEqual(Object.keys(render.ctx.customizedRoles || {}).length, 0);

  // Connected model: lineage context on, still no customization.
  sandbox.__state.connected = true;
  configurator.open(definition());
  render = sandbox.__calls.renderMaterialSelectors[sandbox.__calls.renderMaterialSelectors.length - 1];
  assert.strictEqual(render.ctx.designLineage, true);

  // A visual-picker choice marks the role customized BEFORE re-rendering,
  // so a later revert-to-default value still reads Personalizado.
  configurator.applyMaterialChoice('FRENTES', 'mat-b', false);
  render = sandbox.__calls.renderMaterialSelectors[sandbox.__calls.renderMaterialSelectors.length - 1];
  assert.strictEqual(render.ctx.designLineage, true);
  assert.strictEqual(render.ctx.customizedRoles.FRENTES, true,
    'the explicit customization signal travels to the shared renderer');
});

test('#784 R4: onCreateProjectFurnitureResult calls deps.refreshDesignInheritance when placement succeeds', () => {
  let refreshed = 0;
  const sandbox = runModule({
    refreshDesignInheritance: () => { refreshed += 1; }
  });
  const configurator = sandbox.window.GraneteUI.configurator;
  configurator.open(definition());

  // Successful placement triggers refreshDesignInheritance
  configurator.onCreateProjectFurnitureResult({ ok: true, name: 'Mueble X' });
  assert.strictEqual(refreshed, 1, 'successful placement refreshed design inheritance');

  // Failed placement does NOT trigger refreshDesignInheritance
  configurator.onCreateProjectFurnitureResult({ ok: false, reason: 'failed' });
  assert.strictEqual(refreshed, 1, 'failed placement does not refresh design inheritance');
});

test('structural: the module owns no material catalog or project furniture state', () => {
  ['var catalogMaterials', 'var catalogMaterialCategories', 'var catalogHardware',
    'var projectDefaultMaterials', 'var modelBindingState', 'pfPlacing',
    'renderLibraryBrowser', 'var catalog ='].forEach((symbol) => {
    assert.ok(!SOURCE.includes(symbol), 'configurator must not carry ' + symbol);
  });
  // Shared helpers enter by injection only — never a local implementation.
  ['function getDefaultParams', 'function renderParamForm', 'function defaultMaterialChoices',
    'function renderMaterialSelectors', 'function estimatedPartsLabel',
    'function parameterIssueMessage', 'function materialById'].forEach((symbol) => {
    assert.ok(!SOURCE.includes(symbol), 'shared helper must stay injected, not duplicated: ' + symbol);
  });
});

// #1144/#1258 — pre-insert hardware group selection: the configurator seeds
// the default (first active member), renders the SAME floating-catalog row
// as the Inspector (open_hardware_selector, context "configurator"), sends
// the choice inside materialChoices on insert, and blocks Insert honestly
// when a required group has no members.
test('hardware roles: seed + floating catalog row + choice rides materialChoices to the insert payload', () => {
  const sandbox = runModule();
  sandbox.__state.hardwareCatalog = [
    { id: 'hw-blum', code: 'B-CL', name: 'Bisagra Blum' },
    { id: 'hw-eco', code: 'B-ECO', name: 'Bisagra económica' }
  ];
  sandbox.window.GraneteUI.configurator.open(definition({
    hardwareRoles: [
      { code: 'BISAGRA', name: 'Bisagras', required: true, optionIds: ['hw-blum', 'hw-eco'] }
    ]
  }));

  assert(visible(el(sandbox, 'library-hardware-card')), 'the hardware card appears for consumed groups');
  const block = el(sandbox, 'library-hardware-container').children[0];
  const header = block.children[0];
  assert.strictEqual(header.children[0].textContent, 'Bisagras');
  const preview = block.children[1];
  assert.strictEqual(preview.children[1].children[0].textContent, 'Bisagra Blum',
    'default choice = first active member, shown in the row');
  assert.strictEqual(header.children[header.children.length - 1].textContent, 'Cambiar');

  // The row opens the SAME floating hardware catalog the Inspector uses,
  // never a plain <select>.
  sandbox.__calls.bridge.length = 0;
  preview.click();
  const opened = sandbox.__calls.bridge.filter((c) => c.fn === 'open_hardware_selector').pop();
  assert(opened, 'open_hardware_selector called');
  assert.strictEqual(opened.payload.groupCode, 'BISAGRA');
  assert.strictEqual(opened.payload.context, 'configurator');
  assert.deepStrictEqual(opened.payload.optionIds, ['hw-blum', 'hw-eco']);
  assert.strictEqual(opened.payload.currentHardwareId, 'hw-blum');

  // The pick returns through onHardwareChoiceApplied routing → applyHardwareChoice.
  sandbox.window.GraneteUI.configurator.applyHardwareChoice('BISAGRA', 'hw-eco');
  sandbox.__calls.bridge.length = 0;
  el(sandbox, 'btn-insert').click();
  const sent = sandbox.__calls.bridge.filter((c) => c.fn === 'begin_catalog_placement_preview').pop();
  assert(sent, 'insert payload sent');
  assert.strictEqual(sent.payload.materialChoices.BISAGRA, 'hw-eco',
    'the group choice rides materialChoices next to the board roles');
  assert.strictEqual(sent.payload.materialChoices.INTERIOR, 'mat-a', 'board roles untouched');
});

test('hardware roles: required group without active members disables Insert with an honest reason', () => {
  const sandbox = runModule();
  sandbox.window.GraneteUI.configurator.open(definition({
    hardwareRoles: [
      { code: 'CORREDERA', name: 'Correderas', required: true, optionIds: [] }
    ]
  }));

  assert(visible(el(sandbox, 'library-hardware-card')));
  const block = el(sandbox, 'library-hardware-container').children[0];
  const preview = block.children[1];
  assert(preview.disabled, 'empty group renders a disabled row');
  assert.strictEqual(el(sandbox, 'btn-insert').disabled, true, 'Insert is blocked');
  assert(/Correderas/.test(el(sandbox, 'btn-insert').title), 'the reason names the missing group');
});

test('hardware roles: no consumed groups means no card and no gating', () => {
  const sandbox = runModule();
  sandbox.window.GraneteUI.configurator.open(definition({}));

  assert(!visible(el(sandbox, 'library-hardware-card')), 'no groups, no card noise');
  assert.strictEqual(el(sandbox, 'btn-insert').disabled, false);
});

// #1153: connected inserts carry the hardware group choice the user PICKED
// as an override — without it the resolve loses the explicit choice.
test('hardware roles: connected insert sends group choices inside materialOverrides', () => {
  const sandbox = runModule();
  sandbox.__state.hardwareCatalog = [
    { id: 'hw-blum', code: 'B-CL', name: 'Bisagra Blum' },
    { id: 'hw-eco', code: 'B-ECO', name: 'Bisagra económica' }
  ];
  sandbox.__state.connected = true;
  sandbox.window.GraneteUI.configurator.open(definition({
    hardwareRoles: [
      { code: 'BISAGRA', name: 'Bisagras', required: true, optionIds: ['hw-blum', 'hw-eco'] }
    ]
  }));

  sandbox.window.GraneteUI.configurator.applyHardwareChoice('BISAGRA', 'hw-eco');

  sandbox.__calls.bridge.length = 0;
  el(sandbox, 'btn-insert').click();
  const sent = sandbox.__calls.bridge.filter((c) => c.fn === 'begin_catalog_placement_preview').pop();
  assert(sent, 'preview dispatched');
  assert.strictEqual(sent.payload.materialOverrides.BISAGRA, 'hw-eco',
    'the explicit hardware choice rides materialOverrides in connected mode');
  assert.strictEqual(sent.payload.materialChoices.BISAGRA, 'hw-eco',
    'and the same map for the local/disconnected resolve path');
});

// Design defaults for hardware/agregado groups: the seed follows the Design
// default (same rule as the server composition) and an UNTOUCHED seed never
// rides materialOverrides — otherwise every furniture is born pinned to the
// first member and the Design default is never inherited.
function designDefaultsFixture(designDefaults) {
  const sandbox = runModule({ getDesignDefaults: () => designDefaults });
  sandbox.__state.hardwareCatalog = [
    { id: 'hw-blum', code: 'B-CL', name: 'Bisagra Blum' },
    { id: 'hw-eco', code: 'B-ECO', name: 'Bisagra económica' }
  ];
  sandbox.__state.agregadosCatalog = [
    { id: 'agr-tele', code: 'CAJ-TELE', name: 'Cajón telescópico' },
    { id: 'agr-mbox', code: 'CAJ-MBOX', name: 'Cajón MERIVOBOX' }
  ];
  sandbox.__state.connected = true;
  sandbox.window.GraneteUI.configurator.open(definition({
    hardwareRoles: [
      { code: 'BISAGRA', name: 'Bisagras', required: true, optionIds: ['hw-blum', 'hw-eco'] }
    ],
    agregadoRoles: [
      { code: 'SISTEMA_CAJON', name: 'Cajón', required: true, optionIds: ['agr-tele', 'agr-mbox'] }
    ]
  }));
  return sandbox;
}

function sendInsert(sandbox) {
  sandbox.__calls.bridge.length = 0;
  el(sandbox, 'btn-insert').click();
  return sandbox.__calls.bridge.filter((c) => c.fn === 'begin_catalog_placement_preview').pop();
}

test('design defaults: hardware and agregado groups seed from the Design default, not the first member', () => {
  const sandbox = designDefaultsFixture({ BISAGRA: 'hw-eco', SISTEMA_CAJON: 'agr-mbox' });

  const hwRow = el(sandbox, 'library-hardware-container').children[0].children[1];
  assert.strictEqual(hwRow.children[1].children[0].textContent, 'Bisagra económica',
    'the hardware row shows the Design default');
  const agrRow = el(sandbox, 'library-agregados-container').children[0].children[1];
  assert.strictEqual(agrRow.children[1].children[0].textContent, 'Cajón MERIVOBOX',
    'the agregado row shows the Design default');

  const sent = sendInsert(sandbox);
  assert(sent, 'preview dispatched');
  assert.strictEqual(sent.payload.materialChoices.BISAGRA, 'hw-eco');
  assert.strictEqual(sent.payload.materialChoices.SISTEMA_CAJON, 'agr-mbox');
  assert.deepStrictEqual(sent.payload.materialOverrides, {},
    'an untouched seed is inherited from the Design — never an override');
});

test('design defaults: a Design default outside the group members falls back to the first member', () => {
  const sandbox = designDefaultsFixture({ BISAGRA: 'hw-retired', SISTEMA_CAJON: 'agr-gone' });

  const sent = sendInsert(sandbox);
  assert.strictEqual(sent.payload.materialChoices.BISAGRA, 'hw-blum',
    'incompatible default ignored, as the server composition does');
  assert.strictEqual(sent.payload.materialChoices.SISTEMA_CAJON, 'agr-tele');
  assert.deepStrictEqual(sent.payload.materialOverrides, {});
});

test('design defaults: without Design defaults the untouched first member is not an override either', () => {
  const sandbox = designDefaultsFixture({});

  const sent = sendInsert(sandbox);
  assert.strictEqual(sent.payload.materialChoices.BISAGRA, 'hw-blum');
  assert.strictEqual(sent.payload.materialChoices.SISTEMA_CAJON, 'agr-tele');
  assert.deepStrictEqual(sent.payload.materialOverrides, {},
    'the server composes the same first member with mode=definition');
});

test('design defaults: only the group the user picked becomes an override', () => {
  const sandbox = designDefaultsFixture({ BISAGRA: 'hw-eco', SISTEMA_CAJON: 'agr-mbox' });

  sandbox.window.GraneteUI.configurator.applyHardwareChoice('SISTEMA_CAJON', 'agr-tele');
  const sent = sendInsert(sandbox);
  assert.deepStrictEqual(sent.payload.materialOverrides, { SISTEMA_CAJON: 'agr-tele' },
    'the explicit pick is the ONLY exception; the untouched hinge group still inherits');
  assert.strictEqual(sent.payload.materialChoices.BISAGRA, 'hw-eco');
});

// #1581: opening the configurator on a connected model asks for a FRESH
// defaults read, holds Insert until it settles and re-seeds only what the
// user did not touch.
function freshDefaultsFixture(options) {
  const live = { defaults: {}, refreshCalls: 0 };
  const sandbox = runModule({
    getDesignDefaults: () => live.defaults,
    refreshDesignDefaults: () => {
      live.refreshCalls += 1;
      return options.refreshAccepted !== false;
    }
  });
  sandbox.__state.hardwareCatalog = [
    { id: 'hw-blum', code: 'B-CL', name: 'Bisagra Blum' },
    { id: 'hw-eco', code: 'B-ECO', name: 'Bisagra económica' }
  ];
  sandbox.__state.agregadosCatalog = [
    { id: 'agr-tele', code: 'CAJ-TELE', name: 'Cajón telescópico' },
    { id: 'agr-mbox', code: 'CAJ-MBOX', name: 'Cajón MERIVOBOX' }
  ];
  sandbox.__state.connected = options.connected !== false;
  sandbox.window.GraneteUI.configurator.open(definition({
    hardwareRoles: [
      { code: 'BISAGRA', name: 'Bisagras', required: true, optionIds: ['hw-blum', 'hw-eco'] }
    ],
    agregadoRoles: [
      { code: 'SISTEMA_CAJON', name: 'Cajón', required: true, optionIds: ['agr-tele', 'agr-mbox'] }
    ]
  }));
  return { sandbox, live };
}

test('#1581: stale cache on open — the fresh read re-seeds untouched groups and Insert waits for it', () => {
  const { sandbox, live } = freshDefaultsFixture({});
  assert.strictEqual(live.refreshCalls, 1, 'one fresh read asked on open');
  assert.strictEqual(el(sandbox, 'btn-insert').disabled, true, 'Insert waits for the read');
  assert(/valores del diseño/.test(el(sandbox, 'btn-insert').title), 'with an honest reason');
  sandbox.__calls.bridge.length = 0;
  el(sandbox, 'btn-insert').click();
  assert.strictEqual(sandbox.__calls.bridge.length, 0, 'a click during the wait dispatches nothing');

  live.defaults = { BISAGRA: 'hw-eco', SISTEMA_CAJON: 'agr-mbox' };
  sandbox.window.GraneteUI.configurator.onDesignDefaultsSettled();

  assert.strictEqual(el(sandbox, 'btn-insert').disabled, false, 'the settled read releases Insert');
  const hwRow = el(sandbox, 'library-hardware-container').children[0].children[1];
  assert.strictEqual(hwRow.children[1].children[0].textContent, 'Bisagra económica',
    'the row now shows the fresh Design default');
  const sent = sendInsert(sandbox);
  assert.strictEqual(sent.payload.materialChoices.BISAGRA, 'hw-eco');
  assert.strictEqual(sent.payload.materialChoices.SISTEMA_CAJON, 'agr-mbox');
  assert.deepStrictEqual(sent.payload.materialOverrides, {}, 'still inherited, never an override');
});

test('#1581: a group the user touched before the read settles keeps its choice', () => {
  const { sandbox, live } = freshDefaultsFixture({});
  sandbox.window.GraneteUI.configurator.applyHardwareChoice('BISAGRA', 'hw-blum');

  live.defaults = { BISAGRA: 'hw-eco', SISTEMA_CAJON: 'agr-mbox' };
  sandbox.window.GraneteUI.configurator.onDesignDefaultsSettled();

  const sent = sendInsert(sandbox);
  assert.strictEqual(sent.payload.materialChoices.BISAGRA, 'hw-blum', 'the explicit pick never moves');
  assert.strictEqual(sent.payload.materialChoices.SISTEMA_CAJON, 'agr-mbox', 'the untouched group follows');
  assert.deepStrictEqual(sent.payload.materialOverrides, { BISAGRA: 'hw-blum' });
});

test('#1581: a lost answer never strands Insert — the bounded wait releases it', () => {
  const { sandbox } = freshDefaultsFixture({});
  assert.strictEqual(el(sandbox, 'btn-insert').disabled, true);
  assert.strictEqual(sandbox.__timeouts.length, 1, 'one bounded wait armed');
  sandbox.__timeouts[0]();
  assert.strictEqual(el(sandbox, 'btn-insert').disabled, false, 'released with the cached seeds');
});

test('#1581: no read when the model is unbound or the owner refuses it', () => {
  const unbound = freshDefaultsFixture({ connected: false });
  assert.strictEqual(unbound.live.refreshCalls, 0, 'unbound model: no read at all');
  assert.strictEqual(el(unbound.sandbox, 'btn-insert').disabled, false);
  assert.strictEqual(unbound.sandbox.__timeouts.length, 0);

  const refused = freshDefaultsFixture({ refreshAccepted: false });
  assert.strictEqual(refused.live.refreshCalls, 1);
  assert.strictEqual(el(refused.sandbox, 'btn-insert').disabled, false,
    'a refused read (pending draft) keeps today\'s behavior');
});

// #1482: agregado option groups (cajones, puertas)
test('agregado roles: definition with agregado groups renders card and defaults to first member', () => {
  const sandbox = runModule();
  sandbox.__state.agregadosCatalog = [
    { id: 'agr-blum', code: 'CAJ-BLUM', name: 'Cajón Blum Tandembox' },
    { id: 'agr-hafele', code: 'CAJ-HAFELE', name: 'Cajón Hafele Alto' }
  ];
  sandbox.window.GraneteUI.configurator.open(definition({
    agregadoRoles: [
      { code: 'CAJON', name: 'Cajón', required: true, optionIds: ['agr-blum', 'agr-hafele'] }
    ]
  }));

  assert(visible(el(sandbox, 'library-agregados-card')), 'the agregados card appears for consumed groups');
  const block = el(sandbox, 'library-agregados-container').children[0];
  const header = block.children[0];
  assert.strictEqual(header.children[0].textContent, 'Cajón');
  const preview = block.children[1];
  assert.strictEqual(preview.children[1].children[0].textContent, 'Cajón Blum Tandembox',
    'default choice = first active member, shown in the row');
  assert.strictEqual(header.children[header.children.length - 1].textContent, 'Cambiar');

  // Clicking row opens selector
  sandbox.__calls.bridge.length = 0;
  preview.click();
  const opened = sandbox.__calls.bridge.filter((c) => c.fn === 'open_hardware_selector').pop();
  assert(opened, 'open_hardware_selector called');
  assert.strictEqual(opened.payload.groupCode, 'CAJON');
  assert.strictEqual(opened.payload.context, 'configurator');
  assert.deepStrictEqual(opened.payload.optionIds, ['agr-blum', 'agr-hafele']);
  assert.strictEqual(opened.payload.currentHardwareId, 'agr-blum');

  // Picking an option updates choice
  sandbox.window.GraneteUI.configurator.applyHardwareChoice('CAJON', 'agr-hafele');
  sandbox.__calls.bridge.length = 0;
  el(sandbox, 'btn-insert').click();
  const sent = sandbox.__calls.bridge.filter((c) => c.fn === 'begin_catalog_placement_preview').pop();
  assert(sent, 'insert payload sent');
  assert.strictEqual(sent.payload.materialChoices.CAJON, 'agr-hafele',
    'the agregado choice rides materialChoices');
});

test('agregado roles: required group without active members disables Insert with honest reason', () => {
  const sandbox = runModule();
  sandbox.window.GraneteUI.configurator.open(definition({
    agregadoRoles: [
      { code: 'CAJON', name: 'Cajón', required: true, optionIds: [] }
    ]
  }));

  assert(visible(el(sandbox, 'library-agregados-card')));
  const block = el(sandbox, 'library-agregados-container').children[0];
  const preview = block.children[1];
  assert(preview.disabled, 'empty group renders a disabled row');
  assert.strictEqual(el(sandbox, 'btn-insert').disabled, true, 'Insert is blocked');
  assert(/Cajón/.test(el(sandbox, 'btn-insert').title), 'the reason names the missing group');
});

// ---------------------------------------------------------------------------
// #1555 — accesorios del juego: fila bajo el cajón, gate de requeridos,
// overrides del modo conectado y limpieza de elecciones huérfanas al cambiar
// de cajón. El motor (Go accessory_kit.go + espejo TS) ya consume la
// elección; estos tests cubren el TRANSPORTE del lado plugin.
// ---------------------------------------------------------------------------

function accessoryFixture(sandbox) {
  sandbox.__state.hardwareCatalog = [
    { id: 'hw-gal-e', code: 'GAL-E', name: 'Galería E' },
    { id: 'hw-gal-m', code: 'GAL-M', name: 'Galería M' }
  ];
  sandbox.__state.agregadosCatalog = [
    { id: 'agr-e', code: 'AGR-E', name: 'Cajón E cacerolero' },
    { id: 'agr-m', code: 'AGR-M', name: 'Cajón M estándar' }
  ];
  return definition({
    agregadoRoles: [
      {
        code: 'CAJON', name: 'Cajón', required: true, optionIds: ['agr-e', 'agr-m'],
        options: [
          {
            agregadoId: 'agr-e',
            accessoryGroups: [
              { code: 'LATERAL_E', name: 'Lateral superior E', required: true, optionIds: ['hw-gal-e'] }
            ]
          },
          {
            agregadoId: 'agr-m',
            accessoryGroups: [
              { code: 'LATERAL_M', name: 'Lateral M', required: false, optionIds: ['hw-gal-m'] }
            ]
          }
        ]
      }
    ]
  });
}

test('accessories: row under the chosen drawer shows the default first option and never blocks insert', () => {
  const sandbox = runModule();
  accessoryFixture(sandbox);
  sandbox.__state.connected = true;
  sandbox.window.GraneteUI.configurator.open(accessoryFixture(sandbox));

  const container = el(sandbox, 'library-agregados-container');
  // Seed default de agregado = primer miembro (agr-e) → la fila del accesorio E aparece.
  assert.strictEqual(container.children.length, 2, 'drawer row + accessory row of the seeded drawer');
  const accRow = container.children[1];
  assert.strictEqual(accRow.children[0].children[0].textContent, 'Lateral superior E');
  // Sin elección, la fila muestra la PRIMERA opción: la que el motor monta
  // y cotiza por defecto.
  assert.strictEqual(accRow.children[1].children[1].children[0].textContent, 'Galería E',
    'no explicit choice → the default first option is shown');
  assert.strictEqual(accRow.children[1].children[1].children[1].textContent, 'GAL-E');
  assert.strictEqual(el(sandbox, 'btn-insert').disabled, false,
    'a required accessory with options never blocks insert (title: ' + el(sandbox, 'btn-insert').title + ')');

  // El default es sólo visual: no viaja como override — el mueble sigue el
  // orden del catálogo.
  sandbox.__calls.bridge.length = 0;
  el(sandbox, 'btn-insert').click();
  const sent = sandbox.__calls.bridge.filter((c) => c.fn === 'begin_catalog_placement_preview').pop();
  assert(sent, 'preview dispatched');
  assert.strictEqual(sent.payload.materialOverrides.LATERAL_E, undefined,
    'the default insert is not sent as an explicit override');
});

test('accessories: a required group without options still blocks insert naming the accessory', () => {
  const sandbox = runModule();
  const def = accessoryFixture(sandbox);
  def.agregadoRoles[0].options[0].accessoryGroups[0].optionIds = [];
  sandbox.window.GraneteUI.configurator.open(def);

  assert.strictEqual(el(sandbox, 'btn-insert').disabled, true, 'required accessory without options blocks insert');
  assert(/Lateral superior E/.test(el(sandbox, 'btn-insert').title), 'the reason names the accessory');
});

test('accessories: connected insert rides chosen accessory groups inside materialOverrides', () => {
  const sandbox = runModule();
  accessoryFixture(sandbox);
  sandbox.__state.connected = true;
  sandbox.window.GraneteUI.configurator.open(accessoryFixture(sandbox));

  sandbox.window.GraneteUI.configurator.applyHardwareChoice('LATERAL_E', 'hw-gal-e');
  sandbox.__calls.bridge.length = 0;
  el(sandbox, 'btn-insert').click();
  const sent = sandbox.__calls.bridge.filter((c) => c.fn === 'begin_catalog_placement_preview').pop();
  assert(sent, 'preview dispatched');
  assert.strictEqual(sent.payload.materialChoices.LATERAL_E, 'hw-gal-e',
    'accessory choice rides materialChoices for the local resolve');
  assert.strictEqual(sent.payload.materialOverrides.LATERAL_E, 'hw-gal-e',
    '#1555: the chosen accessory group ALSO rides materialOverrides — without it the connected resolve loses the choice');
});

test('accessories: changing the drawer drops orphan accessory choices from the insert payload', () => {
  const sandbox = runModule();
  accessoryFixture(sandbox);
  sandbox.__state.connected = true;
  sandbox.window.GraneteUI.configurator.open(accessoryFixture(sandbox));

  // Elegir accesorio del kit E, luego cambiar el cajón a M.
  sandbox.window.GraneteUI.configurator.applyHardwareChoice('LATERAL_E', 'hw-gal-e');
  sandbox.window.GraneteUI.configurator.applyHardwareChoice('CAJON', 'agr-m');

  sandbox.__calls.bridge.length = 0;
  el(sandbox, 'btn-insert').click();
  const sent = sandbox.__calls.bridge.filter((c) => c.fn === 'begin_catalog_placement_preview').pop();
  assert(sent, 'preview dispatched after drawer change');
  assert.strictEqual(sent.payload.materialChoices.CAJON, 'agr-m', 'new drawer choice active');
  assert(!('LATERAL_E' in sent.payload.materialChoices),
    '#1555: the orphan E accessory choice is dropped, never sent to the resolve');
  assert(!('LATERAL_E' in sent.payload.materialOverrides), 'overrides clean too');
  // La fila de accesorio ahora es la del kit M (otro código).
  assert(!('LATERAL_M' in sent.payload.materialChoices), 'M accessory not silently seeded');
});

test('accessories: no accessory groups on the chosen drawer means clean payload and no gating', () => {
  const sandbox = runModule();
  sandbox.__state.agregadosCatalog = [{ id: 'agr-plain', code: 'AGR-P', name: 'Cajón sin accesorios' }];
  sandbox.window.GraneteUI.configurator.open(definition({
    agregadoRoles: [
      { code: 'CAJON', name: 'Cajón', required: true, optionIds: ['agr-plain'], options: [{ agregadoId: 'agr-plain', accessoryGroups: [] }] }
    ]
  }));

  assert.strictEqual(el(sandbox, 'btn-insert').disabled, false, 'no accessory groups → no gating');
  sandbox.__calls.bridge.length = 0;
  el(sandbox, 'btn-insert').click();
  const sent = sandbox.__calls.bridge.filter((c) => c.fn === 'begin_catalog_placement_preview').pop();
  assert(sent, 'insert flows');
  assert.deepStrictEqual(Object.keys(sent.payload.materialChoices).filter((k) => k.startsWith('LATERAL')), [],
    'no accessory keys in the payload');
});

// #1555 (P2 del review #1563): la fila del accesorio abre el MISMO
// catálogo flotante con el payload groupCode del grupo accesorio.
test('accessories: the row opens the shared hardware selector with the accessory groupCode payload', () => {
  const sandbox = runModule();
  sandbox.window.GraneteUI.configurator.open(accessoryFixture(sandbox));

  const accRow = el(sandbox, 'library-agregados-container').children[1];
  const accPreview = accRow.children[1];
  sandbox.__calls.bridge.length = 0;
  accPreview.click();
  const opened = sandbox.__calls.bridge.filter((c) => c.fn === 'open_hardware_selector').pop();
  assert(opened, 'open_hardware_selector called from the accessory row');
  assert.strictEqual(opened.payload.groupCode, 'LATERAL_E', 'the accessory group code rides the bridge');
  assert.deepStrictEqual(opened.payload.optionIds, ['hw-gal-e']);
  assert.strictEqual(opened.payload.currentHardwareId, 'hw-gal-e',
    'no explicit choice yet → the picker opens on the default first option');
  assert.strictEqual(opened.payload.context, 'configurator');
  assert(/Cajón · Lateral superior E/.test(opened.payload.groupName), 'the label names drawer and accessory');
});

// #1555 (P2 del review #1563): a gate re-render during an in-flight preview
// (picker, binding push, catalog refresh) never RE-ENABLES Insert; the
// rearm/result handlers do.
test('insert: gate re-render mid-flight keeps Insert disabled until rearm', () => {
  const sandbox = runModule();
  sandbox.window.GraneteUI.configurator.open(accessoryFixture(sandbox));
  sandbox.window.GraneteUI.configurator.applyHardwareChoice('LATERAL_E', 'hw-gal-e');
  assert.strictEqual(el(sandbox, 'btn-insert').disabled, false, 'ready to insert');

  el(sandbox, 'btn-insert').click();
  assert.strictEqual(el(sandbox, 'btn-insert').disabled, true, 'dispatch disables Insert');

  // A picker choice mid-flight re-runs the gate: Insert must stay disabled.
  sandbox.window.GraneteUI.configurator.applyHardwareChoice('LATERAL_E', 'hw-gal-e');
  assert.strictEqual(el(sandbox, 'btn-insert').disabled, true,
    'mid-flight gate re-render must not re-enable Insert (#1555)');

  // The Ruby side refuses/cancels the preview → rearm restores the gate.
  sandbox.window.GraneteUI.configurator.rearmInsertButton();
  assert.strictEqual(el(sandbox, 'btn-insert').disabled, false, 'rearm re-enables Insert');
});

// #1627 — default del selector «ninguno» y «Sin inserto» explícito.
test('accessories #1627: default «ninguno» shows «Sin inserto»; required without default blocks insert', () => {
  const sandbox = runModule();
  const def = accessoryFixture(sandbox);
  def.agregadoRoles[0].options[0].accessoryGroups[0].defaultChoice = 'none';
  sandbox.window.GraneteUI.configurator.open(def);
  const accRow = el(sandbox, 'library-agregados-container').children[1];
  assert.strictEqual(accRow.children[1].children[1].children[0].textContent, 'Sin inserto');
  assert.strictEqual(accRow.children[1].children[1].children[1].textContent, 'Default del juego');
  // LATERAL_E is required in the fixture: without a default the user must choose.
  assert.strictEqual(el(sandbox, 'btn-insert').disabled, true, 'required + default none blocks insert');
});

test('accessories #1627: «Sin inserto» button on an optional group rides as an explicit override', () => {
  const sandbox = runModule();
  const def = accessoryFixture(sandbox);
  def.agregadoRoles[0].options[0].accessoryGroups[0].required = false;
  sandbox.__state.connected = true;
  sandbox.window.GraneteUI.configurator.open(def);
  const accRow = el(sandbox, 'library-agregados-container').children[1];
  const noneBtn = accRow.children[2];
  assert.strictEqual(noneBtn.textContent, 'Sin inserto');
  noneBtn.click();
  const rowAfter = el(sandbox, 'library-agregados-container').children[1];
  assert.strictEqual(rowAfter.children[1].children[1].children[0].textContent, 'Sin inserto');
  assert.strictEqual(rowAfter.children[2].textContent, 'Usar el default del juego',
    'once chosen, «Sin inserto» is replaced by a way back to the default');
  sandbox.__calls.bridge.length = 0;
  el(sandbox, 'btn-insert').click();
  const sent = sandbox.__calls.bridge.filter((c) => c.fn === 'begin_catalog_placement_preview').pop();
  assert.strictEqual(sent.payload.materialOverrides.LATERAL_E, 'none');
});

test('accessories #1627: «Usar el default del juego» removes the explicit «Sin inserto»', () => {
  const sandbox = runModule();
  const def = accessoryFixture(sandbox);
  def.agregadoRoles[0].options[0].accessoryGroups[0].required = false;
  sandbox.__state.connected = true;
  sandbox.window.GraneteUI.configurator.open(def);
  el(sandbox, 'library-agregados-container').children[1].children[2].click();
  el(sandbox, 'library-agregados-container').children[1].children[2].click();
  const row = el(sandbox, 'library-agregados-container').children[1];
  assert.strictEqual(row.children[1].children[1].children[0].textContent, 'Galería E', 'back to the default first option');
  sandbox.__calls.bridge.length = 0;
  el(sandbox, 'btn-insert').click();
  const sent = sandbox.__calls.bridge.filter((c) => c.fn === 'begin_catalog_placement_preview').pop();
  assert.strictEqual(sent.payload.materialOverrides.LATERAL_E, undefined, 'no override travels after going back to the default');
});

test('accessories #1627: a required group offers no «Sin inserto» button', () => {
  const sandbox = runModule();
  sandbox.window.GraneteUI.configurator.open(accessoryFixture(sandbox));
  const accRow = el(sandbox, 'library-agregados-container').children[1];
  assert.strictEqual(accRow.children[2], undefined);
});

// ---------------------------------------------------------------------------
// #1580: el inserto (grupo accesorio del agregado ELEGIDO) se siembra desde
// el default del diseño sólo si es miembro del grupo; sembrado sin tocar
// se hereda (no viaja como override); elegido a mano sí viaja.
// ---------------------------------------------------------------------------
function accessoryDesignFixture(designDefaults) {
  const sandbox = runModule({ getDesignDefaults: () => designDefaults });
  const def = accessoryFixture(sandbox);
  def.agregadoRoles[0].options[0].accessoryGroups[0].optionIds = ['hw-gal-e', 'hw-gal-m'];
  sandbox.__state.connected = true;
  sandbox.window.GraneteUI.configurator.open(def);
  return sandbox;
}

test('#1580 accessories: a Design default member of the chosen drawer\'s group is seeded and not an override', () => {
  const sandbox = accessoryDesignFixture({ CAJON: 'agr-e', LATERAL_E: 'hw-gal-m' });

  const accRow = el(sandbox, 'library-agregados-container').children[1];
  assert.strictEqual(accRow.children[1].children[1].children[0].textContent, 'Galería M',
    'the insert row shows the Design default');
  assert.strictEqual(accRow.children[1].children[1].children[1].textContent, 'Default del diseño · GAL-M');
  const sent = sendInsert(sandbox);
  assert.strictEqual(sent.payload.materialChoices.LATERAL_E, 'hw-gal-m');
  assert.deepStrictEqual(sent.payload.materialOverrides, {},
    'an untouched insert seeded from the Design is inherited — the server composes it');
});

test('#1580 accessories: a Design default outside the group or of another kit is not seeded', () => {
  const outside = accessoryDesignFixture({ LATERAL_E: 'hw-retired' });
  assert(!('LATERAL_E' in sendInsert(outside).payload.materialChoices), 'incompatible default ignored');

  // LATERAL_M belongs to the M kit: with drawer E chosen it is not offered.
  const otherKit = accessoryDesignFixture({ LATERAL_M: 'hw-gal-m' });
  const sent = sendInsert(otherKit);
  assert(!('LATERAL_M' in sent.payload.materialChoices), 'the other kit\'s insert is never seeded');
  assert.deepStrictEqual(sent.payload.materialOverrides, {});
});

test('#1580 accessories: without a Design default nothing is seeded (explicit choice, #1555)', () => {
  const sandbox = accessoryDesignFixture({});
  const sent = sendInsert(sandbox);
  assert(!('LATERAL_E' in sent.payload.materialChoices));
  assert.deepStrictEqual(sent.payload.materialOverrides, {});
});

test('#1580 accessories: a hand-picked insert still rides as override over the Design default', () => {
  const sandbox = accessoryDesignFixture({ LATERAL_E: 'hw-gal-m' });
  sandbox.window.GraneteUI.configurator.applyHardwareChoice('LATERAL_E', 'hw-gal-e');
  const sent = sendInsert(sandbox);
  assert.deepStrictEqual(sent.payload.materialOverrides, { LATERAL_E: 'hw-gal-e' });
});

test('#1580 accessories: changing the drawer clears the seeded insert of the previous kit', () => {
  const sandbox = accessoryDesignFixture({ LATERAL_E: 'hw-gal-m' });
  sandbox.window.GraneteUI.configurator.applyHardwareChoice('CAJON', 'agr-m');
  const sent = sendInsert(sandbox);
  assert(!('LATERAL_E' in sent.payload.materialChoices), '#1555 regression: orphan insert dropped');
  assert(!('LATERAL_M' in sent.payload.materialChoices), 'the M kit has no Design default: nothing seeded');
  assert.deepStrictEqual(sent.payload.materialOverrides, { CAJON: 'agr-m' });
});

test('#1789: «Usar el default del juego» vuelve a sembrar el default del diseño', () => {
  const sandbox = runModule({ getDesignDefaults: () => ({ CAJON: 'agr-e', LATERAL_E: 'hw-gal-m' }) });
  const def = accessoryFixture(sandbox);
  def.agregadoRoles[0].options[0].accessoryGroups[0].optionIds = ['hw-gal-e', 'hw-gal-m'];
  def.agregadoRoles[0].options[0].accessoryGroups[0].required = false;
  sandbox.__state.connected = true;
  sandbox.window.GraneteUI.configurator.open(def);
  el(sandbox, 'library-agregados-container').children[1].children[2].click(); // «Sin inserto»
  el(sandbox, 'library-agregados-container').children[1].children[2].click(); // «Usar el default del juego»
  const row = el(sandbox, 'library-agregados-container').children[1];
  assert.strictEqual(row.children[1].children[1].children[0].textContent, 'Galería M',
    'la fila muestra lo que compone el servidor: el default del diseño');
  assert.strictEqual(row.children[1].children[1].children[1].textContent, 'Default del diseño · GAL-M');
  const sent = sendInsert(sandbox);
  assert.strictEqual(sent.payload.materialChoices.LATERAL_E, 'hw-gal-m');
  assert.deepStrictEqual(sent.payload.materialOverrides, {}, 'heredado: no viaja como override');
});

test('#1789: a design-defaults answer that lands mid-insert re-seeds the rows once the insert settles', () => {
  const { sandbox, live } = freshDefaultsFixture({});
  sandbox.__timeouts[0](); // the bounded wait expires: Insert released with the cached seeds
  sendInsert(sandbox);     // preview in flight
  live.defaults = { BISAGRA: 'hw-eco', SISTEMA_CAJON: 'agr-mbox' };
  sandbox.window.GraneteUI.configurator.onDesignDefaultsSettled();
  const hwName = () => el(sandbox, 'library-hardware-container').children[0].children[1].children[1].children[0].textContent;
  assert.strictEqual(hwName(), 'Bisagra Blum', 'nothing repaints under the in-flight payload');
  sandbox.window.GraneteUI.configurator.rearmInsertButton();
  assert.strictEqual(hwName(), 'Bisagra económica', 'the late answer is applied once the insert settles');
  const sent = sendInsert(sandbox);
  assert.strictEqual(sent.payload.materialChoices.BISAGRA, 'hw-eco');
  assert.deepStrictEqual(sent.payload.materialOverrides, {});
});

test('#1789: a settled read repaints the material selectors even when no value moved', () => {
  const { sandbox } = freshDefaultsFixture({});
  const before = sandbox.__calls.renderMaterialSelectors.length;
  sandbox.window.GraneteUI.configurator.onDesignDefaultsSettled(); // same (empty) defaults
  assert.ok(sandbox.__calls.renderMaterialSelectors.length > before,
    'the lineage label is recomputed against the fresh defaults');
});

console.log(JSON.stringify({ success: true, testsPassed }));
