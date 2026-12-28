// #1535 — real JavaScript harness for granete-grip.js: the project grip
// module under window.GraneteUI. Drives the actual module file in a vm
// sandbox (mock DOM + recording sketchup bridge) and proves the ownership
// contract: the plugin sends INTENT and paints the server answer; state is
// keyed by project so late answers never cross; the six card states of the
// acceptance (hereda, excepción, varios, bloqueado, sin conexión,
// desactualizado) render with workshop copy — no OPENING_/GRIP_ codes
// visible.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const MODULE_PATH = path.resolve(__dirname, '../../src/granete_for_sketchup/resources/js/granete-grip.js');
const SOURCE = fs.readFileSync(MODULE_PATH, 'utf8');

let testsPassed = 0;
function test(name, fn) {
  fn();
  testsPassed += 1;
}

function mockNode(id) {
  // innerHTML/textContent are INTERCONNECTED (the module's esc() relies on
  // the DOM semantics: textContent set → innerHTML escapes it).
  const node = {
    id,
    style: {},
    className: '',
    disabled: false,
    onclick: null,
    removed: false,
    children: [],
    attrs: {},
    __text: '',
    addEventListener() {},
    setAttribute(k, v) { this.attrs[k] = v; },
    getAttribute(k) { return this.attrs[k] == null ? null : this.attrs[k]; },
    removeAttribute(k) { delete this.attrs[k]; },
    querySelector() { return null; },
    querySelectorAll(selector) {
      // The rows live inside the rendered innerHTML string; the sandbox DOM
      // is not a real parser — the harness asserts on the innerHTML content
      // instead of the selector picks.
      return [];
    },
    appendChild(child) { this.children.push(child); },
    remove() { this.removed = true; }
  };
  Object.defineProperties(node, {
    textContent: {
      get() { return node.__text; },
      set(v) { node.__text = v == null ? '' : String(v); }
    },
    innerHTML: {
      get() { return node.__html !== undefined ? node.__html : node.__text; },
      set(v) { node.__html = v == null ? '' : String(v); }
    }
  });
  return node;
}

function buildSandbox() {
  const registry = {};
  const toastCalls = [];
  const stateChanges = [];
  const bridgeCalls = [];
  const documentMock = {
    getElementById: (id) => (registry[id] = registry[id] || mockNode(id)),
    createElement: (tag) => mockNode(tag),
    querySelector: () => null,
    querySelectorAll: () => []
  };
  const sandbox = {
    window: {},
    document: documentMock,
    JSON,
    isFinite,
    Number,
    String,
    Date,
    Math,
    setTimeout,
    clearTimeout,
    console
  };
  sandbox.window.GraneteUI = {};
  sandbox.sketchup = new Proxy({}, {
    get(_target, action) {
      return (payloadJson) => {
        bridgeCalls.push({ action, payload: JSON.parse(payloadJson) });
      };
    }
  });
  vm.createContext(sandbox);
  vm.runInContext(SOURCE, sandbox, { filename: 'granete-grip.js' });
  const grip = sandbox.window.GraneteUI.grip;
  grip.init({
    sketchup: sandbox.sketchup,
    showToast: (kind, text) => toastCalls.push({ kind, text }),
    onStateChange: () => stateChanges.push(1)
  });
  return { sandbox, grip, registry, toastCalls, stateChanges, bridgeCalls };
}

// Feeds the bridge answer through the module's callback (the dialog dispatch
// would call the same function).
function answer(grip, name, payload) {
  grip[name](payload);
}

// The GET answers must echo the requestId the module issued (the bridge
// contract): the helper takes it from the recorded ensureLoaded call.
function answerGet(grip, bridgeCalls, payload) {
  var rid = bridgeCalls.length > 0 ? bridgeCalls[0].payload.requestId : null;
  payload.requestId = rid;
  grip.onProjectGrip(Object.assign({ projectId: PROJECT }, payload));
}

const STYLE_ID = '11111111-1111-4111-8111-111111111111';
const STYLE_OTHER = '22222222-2222-4222-8222-222222222222';
const PROJECT = '33333333-3333-4333-8333-333333333333';
const PROJECT_B = '44444444-4444-4444-8444-444444444444';
const INSTANCE = '55555555-5555-4555-8555-555555555555';
const INSTANCE_B = '66666666-6666-4666-8666-666666666666';

function okGrip(styleId, overrides, items) {
  return {
    projectId: PROJECT,
    gripVersion: 7,
    gripStyleId: styleId,
    snapshot: { styleId: styleId, styleName: styleId ? 'Gola negra' : '', recipes: {} },
    overrides: (overrides || []).map(function (o) {
      return { furnitureInstanceId: o.id, snapshot: { styleId: o.styleId, styleName: o.name } };
    }),
    report: { items: items || [] }
  };
}

function stylesList() {
  return [
    { id: STYLE_ID, name: 'Gola negra', zone: 'lower', offered: true, isDefault: true },
    { id: STYLE_OTHER, name: 'Italiana 70', zone: 'lower', offered: true, isDefault: false }
  ];
}

function resolvedItem() {
  return {
    furnitureInstanceId: INSTANCE,
    furnitureType: 'inferior',
    source: 'project',
    recipeMode: 'gola',
    applied: { topDiscountMm: 40, betweenDiscountMm: 36 },
    layout: { state: 'resolved', rows: [{ id: 'row-1', heightMm: 680 }, { id: 'row-2', heightMm: 680 }] }
  };
}

// #1784 — lower and upper grip are chosen separately.
const UPPER_ID = '77777777-7777-4777-8777-777777777777';
const UPPER_OTHER = '88888888-8888-4888-8888-888888888888';
function zonedStyles() {
  return stylesList().concat([
    { id: UPPER_ID, name: 'Puerta rebasada', zone: 'upper', offered: true, isDefault: true },
    { id: UPPER_OTHER, name: 'Alacena con jaladera', zone: 'upper', offered: true, isDefault: false }
  ]);
}

test('zonas: el proyecto muestra un selector por zona, sin mezclar opciones', () => {
  const { grip, registry, bridgeCalls } = buildSandbox();
  grip.onBindingStatus({ state: 'connected', binding: { projectId: PROJECT, designId: 'd-1' } });
  answerGet(grip, bridgeCalls, { status: 'ok', grip: okGrip(STYLE_ID), styles: zonedStyles() });
  grip.renderProjectSection();
  const body = registry['design-grip-body'].innerHTML;
  const upper = body.slice(body.indexOf('>Alacenas</p>'));
  assert.ok(upper.includes('Puerta rebasada'), 'upper option under Alacenas');
  assert.ok(!upper.includes('Gola negra') && !upper.includes('Italiana 70'), 'no base gola under Alacenas');
  assert.ok(upper.includes('Sin elegir'), 'a project from before the zones says so');
});

test('zonas: una alacena sólo ofrece agarres de alacena', () => {
  const { grip, registry, bridgeCalls, sandbox } = buildSandbox();
  grip.onBindingStatus({ state: 'connected', binding: { projectId: PROJECT, designId: 'd-1' } });
  const item = Object.assign({}, resolvedItem(), { furnitureType: 'superior' });
  const state = okGrip(STYLE_ID, [], [item]);
  state.upperGripStyleId = UPPER_ID;
  state.snapshot.upperStyleName = 'Puerta rebasada';
  answerGet(grip, bridgeCalls, { status: 'ok', grip: state, styles: zonedStyles() });
  // Expand the card the way «Cambiar sólo este mueble» does.
  const toggle = mockNode('toggle');
  let open = null;
  toggle.addEventListener = (_event, fn) => { open = fn; };
  sandbox.document.getElementById('inspector-grip-body').querySelector =
    (selector) => (selector.includes('toggle-furniture') ? toggle : null);
  grip.renderFurnitureCard({ furnitureInstanceId: INSTANCE });
  open();
  grip.renderFurnitureCard({ furnitureInstanceId: INSTANCE });
  const body = registry['inspector-grip-body'].innerHTML;
  assert.ok(body.includes('<strong>Puerta rebasada</strong>'), 'upper style name');
  assert.ok(body.includes('data-grip-style="' + UPPER_ID + '"'), 'upper option offered');
  assert.ok(!body.includes('data-grip-style="' + STYLE_OTHER + '"'), 'base gola not offered');
});

test('zonas: sin agarre en el proyecto la excepción sigue disponible, por zona', () => {
  const { grip, registry, bridgeCalls, sandbox } = buildSandbox();
  grip.onBindingStatus({ state: 'connected', binding: { projectId: PROJECT, designId: 'd-1' } });
  const state = okGrip(STYLE_ID, [], []);
  state.gripStyleId = null;
  delete state.snapshot;
  state.report = { items: [], withoutGrip: [{ furnitureInstanceId: INSTANCE, furnitureType: 'superior' }] };
  answerGet(grip, bridgeCalls, { status: 'ok', grip: state, styles: zonedStyles() });
  const toggle = mockNode('toggle');
  let open = null;
  toggle.addEventListener = (_event, fn) => { open = fn; };
  sandbox.document.getElementById('inspector-grip-body').querySelector =
    (selector) => (selector.includes('toggle-furniture') ? toggle : null);
  grip.renderFurnitureCard({ furnitureInstanceId: INSTANCE });
  open();
  grip.renderFurnitureCard({ furnitureInstanceId: INSTANCE });
  const body = registry['inspector-grip-body'].innerHTML;
  assert.ok(body.includes('data-grip-style="' + UPPER_ID + '"'), 'upper option offered');
  assert.ok(!body.includes('data-grip-style="' + STYLE_OTHER + '"'), 'base gola not offered');
});

test('carga: el GET pinta el estilo en uso y las filas de opción servidas', () => {
  const { grip, registry, bridgeCalls } = buildSandbox();
  grip.onBindingStatus({ state: 'connected', binding: { projectId: PROJECT, designId: 'd-1' } });
  assert.strictEqual(bridgeCalls.length, 1, 'ensureLoaded fires on connect');
  assert.strictEqual(bridgeCalls[0].action, 'get_project_grip');
  answer(grip, 'onProjectGrip', {
    requestId: bridgeCalls[0].payload.requestId, status: 'ok', projectId: PROJECT,
    grip: okGrip(STYLE_ID), styles: stylesList()
  });
  grip.renderProjectSection();
  const body = registry['design-grip-body'];
  assert.ok(body.innerHTML.includes('Gola negra'), 'current style name renders');
  assert.ok(body.innerHTML.includes('Italiana 70'), 'other offered style renders');
  assert.ok(body.innerHTML.includes('Estilo del proyecto: <strong>Gola negra</strong>'), 'project headline');
  assert.ok(!body.innerHTML.includes('OPENING_'), 'no OPENING_ codes visible');
  assert.ok(!body.innerHTML.includes('GRIP_'), 'no GRIP_ codes visible');
});

test('hereda: la tarjeta del mueble muestra el estilo del proyecto y la oración del taller', () => {
  const { grip, registry, bridgeCalls } = buildSandbox();
  grip.onBindingStatus({ state: 'connected', binding: { projectId: PROJECT, designId: 'd-1' } });
  answerGet(grip, bridgeCalls, { status: 'ok', grip: okGrip(STYLE_ID, [], [resolvedItem()]), styles: stylesList() });
  grip.renderFurnitureCard({ furnitureInstanceId: INSTANCE });
  assert.strictEqual(registry['inspector-grip-card'].style.display, 'block');
  assert.strictEqual(registry['inspector-grip-badge'].textContent, 'Del proyecto', 'S1: badge de procedencia');
  assert.strictEqual(registry['inspector-grip-badge'].className, 'status-badge neutral');
  const body = registry['inspector-grip-body'].innerHTML;
  assert.ok(body.includes('<strong>Gola negra</strong>'), 'S1: el nombre del estilo');
  assert.strictEqual(body.split('Gola negra').length - 1, 1, 'S1: el nombre aparece una sola vez');
  assert.ok(!body.includes('Predeterminado'), 'S1: sin badge Predeterminado en la tarjeta');
  assert.ok(body.includes('2 frentes: 680 y 680 mm · gola arriba + gola entre frentes'), 'workshop sentence from the server report');
  assert.ok(body.includes('Cambiar sólo este mueble'), 'override affordance');
  assert.ok(!body.includes('Volver al del proyecto'), 'no return affordance while inheriting');
});

test('excepción: badge, nombre del estilo del override y volver al del proyecto', () => {
  const { grip, registry, bridgeCalls } = buildSandbox();
  grip.onBindingStatus({ state: 'connected', binding: { projectId: PROJECT, designId: 'd-1' } });
  const item = Object.assign({}, resolvedItem(), { source: 'override' });
  answerGet(grip, bridgeCalls, { status: 'ok', grip: okGrip(STYLE_ID, [{ id: INSTANCE, styleId: STYLE_OTHER, name: 'Italiana 70' }], [item]), styles: stylesList() });
  grip.renderFurnitureCard({ furnitureInstanceId: INSTANCE });
  assert.strictEqual(registry['inspector-grip-badge'].textContent, 'Propio de este mueble', 'S2: badge de procedencia');
  assert.strictEqual(registry['inspector-grip-badge'].className, 'status-badge pending');
  assert.ok(registry['inspector-grip-body'].innerHTML.includes('<strong>Italiana 70</strong>'), 'S2: nombre del estilo propio');
  assert.ok(registry['inspector-grip-body'].innerHTML.includes('Volver al del proyecto'), 'return affordance');
});

test('varios: el bloque del lote arma N excepciones en UNA operación', () => {
  const { grip, registry, bridgeCalls } = buildSandbox();
  grip.onBindingStatus({ state: 'connected', binding: { projectId: PROJECT, designId: 'd-1' } });
  answerGet(grip, bridgeCalls, { status: 'ok', grip: okGrip(STYLE_ID), styles: stylesList()
  });
  grip.renderBatchBlock([{ furnitureInstanceId: INSTANCE }, { furnitureInstanceId: INSTANCE_B }, { furnitureInstanceId: 'i-3' }]);
  assert.strictEqual(registry['inspector-batch-grip-card'].style.display, 'block');
  assert.ok(registry['inspector-batch-grip'].innerHTML.includes('una sola operación'));
});

test('bloqueado: el motivo del taller sin códigos visibles', () => {
  const { grip, registry, bridgeCalls } = buildSandbox();
  grip.onBindingStatus({ state: 'connected', binding: { projectId: PROJECT, designId: 'd-1' } });
  const blocked = Object.assign({}, resolvedItem(), {
    layout: { state: 'blocked', reason: 'la copia congelada del agarre no se puede usar' }
  });
  answerGet(grip, bridgeCalls, { status: 'ok', grip: okGrip(STYLE_ID, [], [blocked]), styles: stylesList() });
  grip.renderFurnitureCard({ furnitureInstanceId: INSTANCE });
  const body = registry['inspector-grip-body'].innerHTML;
  assert.ok(body.includes('Bloqueado:'), 'blocked headline');
  assert.ok(body.includes('la copia congelada del agarre no se puede usar'), 'server reason rendered');
  assert.ok(!body.includes('GRIP_'), 'no raw codes');
});

test('sin conexión: sin proyecto vinculado las superficies quedan ocultas', () => {
  const { grip, registry, bridgeCalls } = buildSandbox();
  grip.onBindingStatus({ state: 'unbound', binding: null });
  grip.renderProjectSection();
  grip.renderFurnitureCard({ furnitureInstanceId: INSTANCE });
  assert.strictEqual(registry['design-grip-card'].style.display, 'none', 'project card hidden');
  assert.strictEqual(registry['inspector-grip-card'].style.display, 'none', 'furniture card hidden');
});

test('desactualizado: el 412 produce el banner con Recargar y re-lee el GET', () => {
  const { grip, registry, bridgeCalls } = buildSandbox();
  grip.onBindingStatus({ state: 'connected', binding: { projectId: PROJECT, designId: 'd-1' } });
  answerGet(grip, bridgeCalls, { status: 'ok', grip: okGrip(STYLE_ID), styles: stylesList()
  });
  answer(grip, 'onProjectGripApplied', {
    requestId: null, status: 'error', projectId: PROJECT, httpStatus: 412,
    reason: 'la versión del agarre del proyecto cambió'
  });
  // The stale banner waits for Recargar: rendering does NOT auto-fire a
  // GET (r1 repro: unguarded re-fire = 2772 GETs/600ms), and the stale
  // banner stays until the user presses Recargar.
  const before = bridgeCalls.length;
  grip.renderProjectSection();
  assert.strictEqual(bridgeCalls.length, before, 'stale does not auto-GET');
  const body = registry['design-grip-body'].innerHTML;
  assert.ok(body.includes('Alguien más cambió el agarre del proyecto'), 'stale banner copy');
  assert.ok(body.includes('Recargar'), 'reload affordance');
  // Recargar resets the terminal state and re-reads the server truth.
  grip.reload(PROJECT);
  assert.ok(bridgeCalls.length > before, 'Recargar re-reads the GET');
  assert.strictEqual(bridgeCalls[bridgeCalls.length - 1].action, 'get_project_grip');
});

test('respuestas tardías: otro proyecto o request viejo se descarta sin renderizar', () => {
  const { grip, registry, bridgeCalls } = buildSandbox();
  grip.onBindingStatus({ state: 'connected', binding: { projectId: PROJECT, designId: 'd-1' } });
  // The initial GET answers with the bound truth (Gola negra).
  answerGet(grip, bridgeCalls, { status: 'ok', grip: okGrip(STYLE_ID), styles: stylesList() });
  // Foreign project: dropped (its own distinct style name must never render).
  const foreign = okGrip(STYLE_OTHER);
  foreign.snapshot.styleName = 'Estilo Ajeno';
  answer(grip, 'onProjectGrip', {
    requestId: null, status: 'ok', projectId: PROJECT_B,
    grip: foreign, styles: []
  });
  // A late ok-apply answer with a matching projectId forces a re-read and
  // NEVER paints the payload (it carries no report): the body goes to
  // loading and the re-GET answer restores the server truth — the foreign
  // style name from the payload is never rendered.
  answer(grip, 'onProjectGripApplied', {
    requestId: 'late-apply', status: 'ok', projectId: PROJECT, grip: okGrip(STYLE_OTHER)
  });
  grip.renderProjectSection();
  assert.ok(registry['design-grip-body'].innerHTML.includes('skeleton-line'), 'the card goes to loading on the forced re-read');
  // The re-GET answer (the server truth of THIS project).
  const reGet = bridgeCalls.filter(function (c) { return c.action === 'get_project_grip'; })[1];
  answer(grip, 'onProjectGrip', {
    requestId: reGet.payload.requestId, status: 'ok', projectId: PROJECT,
    grip: okGrip(STYLE_ID), styles: stylesList()
  });
  grip.renderProjectSection();
  const body = registry['design-grip-body'].innerHTML;
  assert.ok(!body.includes('Estilo Ajeno'), 'the late payload style never rendered');
  assert.ok(body.includes('Gola negra'), 'the re-read restores the server truth');
});

test('intención de estilo: el PUT lleva If-Match implícito (versión del último GET) y el deshacer re-aplica la anterior', () => {
  const { grip, bridgeCalls } = buildSandbox();
  grip.onBindingStatus({ state: 'connected', binding: { projectId: PROJECT, designId: 'd-1' } });
  answerGet(grip, bridgeCalls, { status: 'ok', grip: okGrip(STYLE_ID), styles: stylesList()
  });
  grip.applyStyle(PROJECT, STYLE_OTHER, STYLE_ID);
  const apply = bridgeCalls.filter(function (c) { return c.action === 'apply_project_grip_style'; })[0];
  assert.ok(apply, 'style intention travels');
  assert.strictEqual(apply.payload.gripStyleId, STYLE_OTHER);
  assert.strictEqual(apply.payload.previousStyleId, STYLE_ID, 'the previous style rides for undo');
  // The Ruby bridge owns the If-Match header (gripVersion 7 from the GET);
  // the JS payload carries no version — it never guesses one.
  assert.strictEqual(apply.payload.gripVersion, undefined);
  // Undo: the bridge replays the previous intention.
  answer(grip, 'onProjectGripApplied', {
    requestId: null, status: 'ok', projectId: PROJECT,
    grip: okGrip(STYLE_OTHER), styles: stylesList(), canUndo: true
  });
  grip.undo(PROJECT);
  const undo = bridgeCalls.filter(function (c) { return c.action === 'undo_project_grip'; })[0];
  assert.ok(undo, 'undo intention travels');
});

test('oración: sin dimensiones conocidas y sin filas son estados honestos', () => {
  const { grip } = buildSandbox();
  assert.ok(grip.sentenceFor({
    recipeMode: 'gola',
    layout: { state: 'unknown_dims' }
  }).includes('Sin dimensiones conocidas'), 'unknown dims honest line');
  assert.ok(grip.sentenceFor({ recipeMode: 'handle', layout: { state: 'resolved', rows: [] } }).length > 0, 'handle with no rows still names the mode');
});

test('#1683 convergencia: el write ok con modelo fallido avisa la divergencia, nunca la calla', () => {
  const { grip, bridgeCalls, toastCalls } = buildSandbox();
  grip.onBindingStatus({ state: 'connected', binding: { projectId: PROJECT, designId: 'd-1' } });
  answerGet(grip, bridgeCalls, { status: 'ok', grip: okGrip(STYLE_ID), styles: stylesList() });
  answer(grip, 'onProjectGripApplied', {
    requestId: null, status: 'ok', projectId: PROJECT, grip: okGrip(STYLE_OTHER),
    model: { status: 'failed', reason: 'el canal de resolución de autoría no está disponible' }
  });
  const divergence = toastCalls.filter(function (t) { return t.kind === 'error' && t.text.indexOf('modelo no se actualizó') !== -1; });
  assert.strictEqual(divergence.length, 1, 'one honest divergence toast');
  assert.ok(divergence[0].text.indexOf('Aplicado en el servidor') !== -1, 'the toast says the server write stands');
  // A converged answer keeps the single success toast — no noise.
  answer(grip, 'onProjectGripApplied', {
    requestId: null, status: 'ok', projectId: PROJECT, grip: okGrip(STYLE_ID),
    model: { status: 'converged', units: 1 }
  });
  const again = toastCalls.filter(function (t) { return t.kind === 'error' && t.text.indexOf('modelo no se actualizó') !== -1; });
  assert.strictEqual(again.length, 1, 'converged adds no divergence toast');
});

test('razones: el mapa del taller nombra la acción y el lugar (sin códigos crudos)', () => {
  const { grip } = buildSandbox();
  assert.ok(grip.reasonText('GRIP_PROFILE_UNUSABLE').includes('Perfiles de apertura'), 'names the place');
  assert.ok(grip.reasonText('GRIP_STYLE_NOT_OFFERED').includes('Ajustes › Agarres'), 'names the adjustments');
  assert.ok(grip.reasonText('UNKNOWN_CODE').includes('No se pudo guardar'), 'generic fallback');
  assert.ok(!grip.reasonText('GRIP_PROFILE_UNUSABLE').includes('GRIP_'), 'no raw code in the copy');
});

// #1723 — a niche (no door or drawer front) is offered no grip.
function connectedWith(report) {
  const box = buildSandbox();
  box.grip.onBindingStatus({ state: 'connected', binding: { projectId: PROJECT, designId: 'd-1' } });
  const served = okGrip(STYLE_ID, [], report.items);
  served.report.notApplicableFurnitureInstanceIds = report.notApplicable;
  answerGet(box.grip, box.bridgeCalls, { status: 'ok', grip: served, styles: stylesList() });
  return box;
}

test('nicho: sin puertas ni cajones no hay tarjeta de Agarre ni corte de gola', () => {
  const { grip, registry, bridgeCalls } = connectedWith({ items: [], notApplicable: [INSTANCE] });
  grip.renderFurnitureCard({ furnitureInstanceId: INSTANCE });
  assert.strictEqual(registry['inspector-grip-card'].style.display, 'none');
  assert.strictEqual(grip.hiddenFor(INSTANCE), true);
  assert.strictEqual(bridgeCalls.length, 1, 'a declared niche asks nothing more');
});

test('mueble nuevo para el reporte: se re-lee una vez y la tarjeta espera la respuesta', () => {
  const { grip, registry, bridgeCalls } = connectedWith({ items: [resolvedItem()], notApplicable: [] });
  grip.renderFurnitureCard({ furnitureInstanceId: INSTANCE_B });
  grip.renderFurnitureCard({ furnitureInstanceId: INSTANCE_B });
  assert.strictEqual(bridgeCalls.length, 2, 'exactly one re-read');
  assert.strictEqual(registry['inspector-grip-card'].style.display, 'none', 'no flash while unknown');
  const served = okGrip(STYLE_ID, [], [resolvedItem()]);
  served.report.notApplicableFurnitureInstanceIds = [];
  grip.onProjectGrip({ requestId: bridgeCalls[1].payload.requestId, projectId: PROJECT, status: 'ok', grip: served, styles: stylesList() });
  grip.renderFurnitureCard({ furnitureInstanceId: INSTANCE_B });
  assert.strictEqual(registry['inspector-grip-card'].style.display, 'block', 'still unknown after the re-read: offered as before');
  assert.strictEqual(bridgeCalls.length, 2, 'never loops');
});

test('lote: los nichos quedan fuera y un lote sólo de nichos no muestra el bloque', () => {
  const mixed = connectedWith({ items: [resolvedItem()], notApplicable: [INSTANCE_B] });
  mixed.grip.renderBatchBlock([{ furnitureInstanceId: INSTANCE }, { furnitureInstanceId: INSTANCE_B }]);
  const html = mixed.registry['inspector-batch-grip'].innerHTML;
  assert.ok(html.includes('al mueble del lote'), 'only the fronted one counts');
  assert.ok(html.includes('1 sin puertas ni cajones queda fuera'), 'says who is left out');
  const niches = connectedWith({ items: [], notApplicable: [INSTANCE, INSTANCE_B] });
  niches.grip.renderBatchBlock([{ furnitureInstanceId: INSTANCE }, { furnitureInstanceId: INSTANCE_B }]);
  assert.strictEqual(niches.registry['inspector-batch-grip-card'].style.display, 'none');
});

// ————— #1682: brief de UX (S1–S6) —————

/** Abre la tarjeta y devuelve el body; expone las filas como nodos que
 * disparan el click real del módulo (el mock no parsea innerHTML). */
function openCard(ctx, styleIds) {
  const { grip, sandbox, registry } = ctx;
  const body = sandbox.document.getElementById('inspector-grip-body');
  const toggle = mockNode('toggle');
  let open = null;
  toggle.addEventListener = (_event, fn) => { open = fn; };
  toggle.focusCalls = 0;
  toggle.focus = () => { toggle.focusCalls += 1; };
  const rows = {};
  (styleIds || []).forEach((id) => {
    const row = mockNode('row-' + id);
    row.attrs['data-grip-style'] = id;
    row.addEventListener = (event, fn) => { if (event === 'click') row.click = fn.bind(row); };
    rows[id] = row;
  });
  body.querySelector = (selector) => (selector.includes('toggle-furniture') ? toggle : null);
  body.querySelectorAll = (selector) => (selector.includes('data-grip-pick="furniture"') ? Object.values(rows) : []);
  grip.renderFurnitureCard({ furnitureInstanceId: INSTANCE });
  if (open) open();
  grip.renderFurnitureCard({ furnitureInstanceId: INSTANCE });
  return { body: registry['inspector-grip-body'], toggle, rows };
}

function loaded(gripState, styles) {
  const ctx = buildSandbox();
  ctx.grip.onBindingStatus({ state: 'connected', binding: { projectId: PROJECT, designId: 'd-1' } });
  answerGet(ctx.grip, ctx.bridgeCalls, { status: 'ok', grip: gripState, styles: styles });
  return ctx;
}

test('#1682 S1: la lista desplegada lleva un solo badge (En uso) y marca el del proyecto con texto', () => {
  const ctx = loaded(okGrip(STYLE_ID, [], [resolvedItem()]), stylesList());
  const { body } = openCard(ctx, [STYLE_ID, STYLE_OTHER]);
  const html = body.innerHTML;
  assert.ok(html.includes('Listo'), 'el botón desplegado dice Listo');
  assert.ok(!html.includes('Predeterminado'), 'sin badge Predeterminado');
  assert.strictEqual(html.split('status-badge').length - 1, 1, 'un solo badge en la lista: En uso');
  assert.ok(html.includes('· estilo del proyecto'), 'el estilo del proyecto va como texto');
});

test('#1682 S2: con excepción, «Volver al del proyecto» manda la intención de volver', () => {
  const item = Object.assign({}, resolvedItem(), { source: 'override' });
  const ctx = loaded(okGrip(STYLE_ID, [{ id: INSTANCE, styleId: STYLE_OTHER, name: 'Italiana 70' }], [item]), stylesList());
  const html = openCard(ctx, []).body.innerHTML;
  assert.ok(html.includes('Volver al del proyecto'));
  assert.ok(!html.includes('Excepción'), 'sin el rótulo viejo');
});

test('#1682 S3: elegir el estilo del proyecto vuelve al proyecto, nunca crea una excepción igual', () => {
  const item = Object.assign({}, resolvedItem(), { source: 'override' });
  const ctx = loaded(okGrip(STYLE_ID, [{ id: INSTANCE, styleId: STYLE_OTHER, name: 'Italiana 70' }], [item]), stylesList());
  const { rows, toggle } = openCard(ctx, [STYLE_ID, STYLE_OTHER]);
  rows[STYLE_ID].click();
  const write = ctx.bridgeCalls.filter((c) => c.action !== 'get_project_grip').pop();
  assert.ok(write, 'se envió una intención');
  assert.strictEqual(write.payload.overrides[0].gripStyleId, null, 'volver = gripStyleId null');
  ctx.grip.renderFurnitureCard({ furnitureInstanceId: INSTANCE });
  assert.ok(toggle.focusCalls > 0, 'el foco vuelve al botón de la tarjeta');
  // Sin excepción, elegir el del proyecto no escribe nada.
  const inherit = loaded(okGrip(STYLE_ID, [], [resolvedItem()]), stylesList());
  const before = inherit.bridgeCalls.length;
  openCard(inherit, [STYLE_ID, STYLE_OTHER]).rows[STYLE_ID].click();
  assert.strictEqual(inherit.bridgeCalls.length, before, 'heredando, elegir el del proyecto no escribe');
  // Otro estilo sí crea la excepción.
  openCard(inherit, [STYLE_ID, STYLE_OTHER]).rows[STYLE_OTHER].click();
  const other = inherit.bridgeCalls.filter((c) => c.action !== 'get_project_grip').pop();
  assert.strictEqual(other.payload.overrides[0].gripStyleId, STYLE_OTHER);
});

test('#1682 S3 lote: elegir el estilo del proyecto en el lote vuelve los muebles al proyecto', () => {
  const ctx = loaded(okGrip(STYLE_ID, [], [resolvedItem()]), stylesList());
  const container = ctx.sandbox.document.getElementById('inspector-batch-grip');
  const rows = [];
  container.querySelectorAll = (selector) => (selector.includes('data-grip-pick="batch"') ? rows : []);
  [STYLE_ID, STYLE_OTHER].forEach((id) => {
    const row = mockNode('b-' + id);
    row.attrs['data-grip-style'] = id;
    row.addEventListener = (event, fn) => { if (event === 'click') row.click = fn.bind(row); };
    rows.push(row);
  });
  ctx.grip.renderBatchBlock([{ furnitureInstanceId: INSTANCE }]);
  rows[0].click();
  ctx.registry['inspector-batch-grip-footer'].onclick();
  const write = ctx.bridgeCalls.filter((c) => c.action !== 'get_project_grip').pop();
  assert.strictEqual(write.payload.overrides[0].gripStyleId, null);
});

test('#1682 S4: un solo estilo en la zona — texto explícito, sin botón de cambio', () => {
  const single = [{ id: STYLE_ID, name: 'Jaladera', zone: 'lower', offered: true, isDefault: true }];
  const state = okGrip(STYLE_ID, [], [resolvedItem()]);
  state.snapshot.styleName = 'Jaladera';
  const ctx = loaded(state, single);
  const html = openCard(ctx, []).body.innerHTML;
  assert.ok(html.includes('El taller ofrece un solo estilo para esta zona: <strong>Jaladera</strong>'), 'texto explícito');
  assert.ok(html.includes('Granete Web › Ajustes › Agarres'), 'destino en la web');
  assert.ok(!html.includes('Cambiar sólo este mueble') && !html.includes('radiogroup'), 'sin lista de una fila ni botón');
  ctx.grip.renderProjectSection();
  assert.ok(ctx.registry['design-grip-body'].innerHTML.includes('un solo estilo'), 'también en Agarre del proyecto');
  // Con excepción vigente sigue el camino de vuelta.
  const item = Object.assign({}, resolvedItem(), { source: 'override' });
  const legacy = loaded(okGrip(STYLE_ID, [{ id: INSTANCE, styleId: STYLE_OTHER, name: 'Italiana 70' }], [item]), single);
  assert.ok(openCard(legacy, []).body.innerHTML.includes('Volver al del proyecto'), 'volver sigue visible');
});

test('#1682 S5: la oración no repite el modo salvo cuando nombra un lugar', () => {
  const { grip } = buildSandbox();
  const handle = { recipeMode: 'handle', applied: {}, layout: { state: 'resolved', rows: [{ id: 'r', heightMm: 717 }] } };
  assert.strictEqual(grip.sentenceFor(handle), '1 frente de 717 mm');
  const two = Object.assign({}, handle, { layout: { state: 'resolved', rows: [{ id: 'a', heightMm: 360 }, { id: 'b', heightMm: 357 }] } });
  assert.strictEqual(grip.sentenceFor(two), '2 frentes: 360 y 357 mm');
  const wall = Object.assign({}, handle, { recipeMode: 'gola', applied: { bottomGola: true } });
  assert.strictEqual(grip.sentenceFor(wall), '1 frente: 717 mm · gola en el piso');
  assert.ok(grip.sentenceFor(resolvedItem()).endsWith('· gola arriba + gola entre frentes'), 'la gola dice dónde');
});

test('#1682 S6: bloqueado mantiene la lista operable', () => {
  const blocked = Object.assign({}, resolvedItem(), { layout: { state: 'blocked', reason: 'el perfil no se puede usar' } });
  const ctx = loaded(okGrip(STYLE_ID, [], [blocked]), stylesList());
  const html = openCard(ctx, [STYLE_ID, STYLE_OTHER]).body.innerHTML;
  assert.strictEqual(ctx.registry['inspector-grip-badge'].textContent, 'Bloqueado');
  assert.ok(html.includes('radiogroup'), 'la lista sigue disponible');
});

// #1585 — «Rebase de este mueble: __ mm».
function overhangItem(extra) {
  return Object.assign({}, resolvedItem(), {
    furnitureType: 'superior', recipeMode: 'bottom_overhang',
    applied: { bottomOverhangMm: 20 },
    layout: { state: 'resolved', rows: [{ id: 'row-1', heightMm: 700 }] }
  }, extra || {});
}

test('#1585: sólo un mueble con agarre de rebase ofrece «Rebase de este mueble»', () => {
  const rebase = loaded(okGrip(STYLE_ID, [], [overhangItem()]), stylesList());
  const html = openCard(rebase, []).body.innerHTML;
  assert.ok(html.includes('Rebase de este mueble'), 'el campo aparece en modo rebase');
  assert.ok(html.includes('value="20"'), 'parte del rebase vigente');
  assert.ok(html.includes('Es el rebase del estilo'), 'dice que el valor es del estilo');
  const gola = loaded(okGrip(STYLE_ID, [], [resolvedItem()]), stylesList());
  assert.ok(!openCard(gola, []).body.innerHTML.includes('Rebase de este mueble'), 'en gola no hay campo');
  assert.ok(!/OPENING_|GRIP_/.test(html), 'sin códigos internos visibles');
});

test('#1585: con valor propio la tarjeta lo dice y «Volver al del proyecto» lo borra', () => {
  const item = overhangItem({ source: 'override', applied: { bottomOverhangMm: 25 } });
  const state = okGrip(STYLE_ID, [{ id: INSTANCE, styleId: STYLE_ID, name: 'Gola negra' }], [item]);
  state.overrides[0].snapshot.recipes = { superior: { mode: 'bottom_overhang', overhangMm: 25, overhangCustom: true } };
  const ctx = loaded(state, stylesList());
  const html = openCard(ctx, []).body.innerHTML;
  assert.ok(html.includes('value="25"') && html.includes('Valor propio de este mueble.'), 'valor propio visible');
  assert.ok(html.includes('Volver al del proyecto'), 'volver al del proyecto sigue disponible');
});

test('#1585: aplicar manda la intención overhangMm, sin estilo y sin calcular nada', () => {
  const ctx = loaded(okGrip(STYLE_ID, [], [overhangItem()]), stylesList());
  ctx.bridgeCalls.length = 0;
  ctx.grip.applyFurnitureOwnOverhang(PROJECT, INSTANCE, '25');
  assert.strictEqual(ctx.bridgeCalls.length, 1);
  const call = ctx.bridgeCalls[0];
  assert.strictEqual(call.action, 'apply_project_grip_furniture');
  assert.deepStrictEqual(call.payload.overrides, [{ furnitureInstanceId: INSTANCE, overhangMm: 25 }]);
  assert.strictEqual(call.payload.projectId, PROJECT);
});

test('#1585: un valor inválido o igual al vigente no escribe', () => {
  const ctx = loaded(okGrip(STYLE_ID, [], [overhangItem()]), stylesList());
  ctx.bridgeCalls.length = 0;
  ['', '0', '-5', '22.5', 'abc'].forEach((bad) => ctx.grip.applyFurnitureOwnOverhang(PROJECT, INSTANCE, bad));
  ctx.grip.applyFurnitureOwnOverhang(PROJECT, INSTANCE, '20');
  assert.strictEqual(ctx.bridgeCalls.length, 0, 'nada viaja al servidor');
  assert.ok(ctx.toastCalls.length >= 5 && ctx.toastCalls.every((t) => t.kind === 'error' || t.kind === 'info'));
  assert.ok(ctx.toastCalls[0].text.includes('milímetros enteros mayores a 0'), 'el motivo está en español claro');
});

test('#1585: el rechazo del servidor se muestra en español, sin código', () => {
  const ctx = loaded(okGrip(STYLE_ID, [], [overhangItem()]), stylesList());
  ctx.bridgeCalls.length = 0;
  ctx.grip.applyFurnitureOwnOverhang(PROJECT, INSTANCE, '25');
  ctx.grip.onProjectGripApplied({
    requestId: ctx.bridgeCalls[0].payload.requestId,
    projectId: PROJECT, status: 'error', httpStatus: 422, reasonCode: 'GRIP_OVERHANG_MODE_MISMATCH',
    reason: 'GRIP_OVERHANG_MODE_MISMATCH: este mueble no usa agarre de rebase'
  });
  const last = ctx.toastCalls[ctx.toastCalls.length - 1];
  assert.strictEqual(last.kind, 'error');
  assert.ok(last.text.includes('no usa agarre de rebase') && !/GRIP_/.test(last.text));
});

test('#1585: mientras el servidor confirma, el campo conserva lo escrito y no vuelve al valor viejo', () => {
  const ctx = loaded(okGrip(STYLE_ID, [], [overhangItem()]), stylesList());
  ctx.bridgeCalls.length = 0;
  ctx.grip.applyFurnitureOwnOverhang(PROJECT, INSTANCE, '25');
  // Un repintado del inspector antes de la respuesta: el reporte aún dice 20.
  ctx.grip.renderFurnitureCard({ furnitureInstanceId: INSTANCE });
  const pending = ctx.registry['inspector-grip-body'].innerHTML;
  assert.ok(pending.includes('value="25"') && pending.includes('Aplicando…') && pending.includes(' disabled'), 'conserva 25 y marca aplicando');
  ctx.grip.applyFurnitureOwnOverhang(PROJECT, INSTANCE, '30');
  assert.strictEqual(ctx.bridgeCalls.length, 1, 'un segundo clic no manda otra escritura en vuelo');
  // Respuesta: se limpia lo pendiente y manda el reporte vigente.
  ctx.grip.onProjectGripApplied({ requestId: ctx.bridgeCalls[0].payload.requestId, projectId: PROJECT, status: 'ok', grip: okGrip(STYLE_ID, [], []) });
  const get = ctx.bridgeCalls[ctx.bridgeCalls.length - 1];
  const fresh = okGrip(STYLE_ID, [{ id: INSTANCE, styleId: STYLE_ID, name: 'Gola negra' }], [overhangItem({ source: 'override', applied: { bottomOverhangMm: 25 } })]);
  ctx.grip.onProjectGrip({ requestId: get.payload.requestId, projectId: PROJECT, status: 'ok', grip: fresh, styles: stylesList() });
  ctx.grip.renderFurnitureCard({ furnitureInstanceId: INSTANCE });
  const done = ctx.registry['inspector-grip-body'].innerHTML;
  assert.ok(done.includes('value="25"') && !done.includes('Aplicando…'), 'ya con el valor del servidor');
});

console.log(JSON.stringify({ success: true, testsPassed: testsPassed, module: 'granete-grip.js' }));
