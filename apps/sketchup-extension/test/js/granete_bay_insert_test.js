'use strict';
// #1583 — harness REAL de granete-bay-insert.js: «Inserto de este cajón».
// La tarjeta ofrece sólo los grupos que el servidor publicó para ESA bahía,
// nombra «Igual que el mueble», y escribe sobre el MUEBLE DUEÑO la clave
// `<grupo>@<bahía>` como override (o la quita).
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const SOURCE = fs.readFileSync(
  path.resolve(__dirname, '../../src/granete_for_sketchup/resources/js/granete-bay-insert.js'), 'utf8'
);

let testsPassed = 0;
function test(name, fn) {
  try {
    fn();
    testsPassed += 1;
  } catch (err) {
    console.log(JSON.stringify({ success: false, failed: name, error: String(err && err.stack ? err.stack : err) }));
    process.exit(1);
  }
}

function el(id = '', tagName = 'DIV') {
  const listeners = {};
  const attributes = {};
  const node = {
    id, tagName, children: [], style: {}, value: '', textContent: '', className: '',
    set innerHTML(v) { if (v === '') node.children.length = 0; },
    get innerHTML() { return ''; },
    setAttribute: (k, v) => { attributes[k] = String(v); },
    getAttribute: (k) => (k in attributes ? attributes[k] : null),
    appendChild: (child) => { node.children.push(child); return child; },
    addEventListener: (evt, cb) => { (listeners[evt] = listeners[evt] || []).push(cb); },
    fire: (evt) => (listeners[evt] || []).forEach((cb) => cb({ type: evt }))
  };
  return node;
}

function sandboxWith(deps) {
  const registry = {
    'inspector-bay-insert-card': el('inspector-bay-insert-card'),
    'inspector-bay-insert-body': el('inspector-bay-insert-body')
  };
  const calls = [];
  const sandbox = {
    console,
    document: {
      getElementById: (id) => registry[id] || null,
      createElement: (tag) => el('', String(tag).toUpperCase())
    },
    window: {
      GraneteUI: {},
      GraneteMutation: { submitUpdate: (payload, target) => { calls.push({ payload, target }); return 'sent'; } }
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(SOURCE, sandbox, { filename: 'granete-bay-insert.js' });
  sandbox.window.GraneteUI.bayInsert.init(deps);
  return { sandbox, registry, calls, api: sandbox.window.GraneteUI.bayInsert };
}

const HARDWARE = { 'hw-gal': { id: 'hw-gal', name: 'Galería E' }, 'hw-cap': { id: 'hw-cap', name: 'BOXCAP E' } };
const DEFINITION = {
  agregadoRoles: [{
    code: 'SISTEMA_CAJON',
    options: [{ agregadoId: 'agr-e', accessoryGroups: [
      { code: 'LATERAL_E', name: 'Lateral superior E', required: false, optionIds: ['hw-gal', 'hw-cap'] }
    ] }]
  }]
};
const deps = {
  findDefinitionById: (id) => (id === 'def-1' ? DEFINITION : null),
  hardwareById: (id) => HARDWARE[id] || null,
  showToast: () => {}
};
const context = (choices = { LATERAL_E: 'hw-gal' }, extra = {}) => Object.assign({
  kind: 'part',
  furnitureInstanceRef: 'fi-1',
  componentInstanceId: 'box-a',
  ownerRecovery: 'scan',
  bayInsert: {
    bayKey: 'asm-inst-u1', groupCodes: ['LATERAL_E'], furnitureDefinitionId: 'def-1',
    parameters: { widthMm: 600 }, materialChoices: choices
  }
}, extra);
const findByTestId = (node, id) => {
  if (node.getAttribute && node.getAttribute('data-testid') === id) return node;
  for (const child of node.children || []) {
    const hit = findByTestId(child, id);
    if (hit) return hit;
  }
  return null;
};

test('la tarjeta ofrece «Igual que el mueble», los miembros del grupo y «Sin inserto»', () => {
  const { registry, api } = sandboxWith(deps);
  api.render(context());
  assert.strictEqual(registry['inspector-bay-insert-card'].style.display, 'block');
  const select = findByTestId(registry['inspector-bay-insert-body'], 'bay-insert-select-LATERAL_E');
  assert.deepStrictEqual(select.children.map((o) => o.textContent),
    ['Igual que el mueble (Galería E)', 'Galería E', 'BOXCAP E', 'Sin inserto']);
  assert.strictEqual(select.value, '', 'sin excepción, hereda del mueble');
});

test('elegir un inserto escribe la clave de la bahía como override en el MUEBLE dueño', () => {
  const { registry, api, calls } = sandboxWith(deps);
  api.render(context());
  const select = findByTestId(registry['inspector-bay-insert-body'], 'bay-insert-select-LATERAL_E');
  select.value = 'hw-cap';
  select.fire('change');
  assert.strictEqual(calls.length, 1);
  const { payload, target } = calls[0];
  assert.deepStrictEqual(JSON.parse(JSON.stringify(target)), { furnitureInstanceRef: 'fi-1' }, 'el blanco es el mueble, no la pieza');
  assert.strictEqual(payload.instanceId, 'fi-1');
  assert.strictEqual(payload.definitionId, 'def-1');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(payload.materialChoices)), { 'LATERAL_E@asm-inst-u1': 'hw-cap' });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(payload.materialChoiceModes)), { 'LATERAL_E@asm-inst-u1': 'override' });
  assert.strictEqual(payload.parameters.widthMm, 600);
});

test('«Igual que el mueble» quita la excepción de la bahía', () => {
  const { registry, api, calls } = sandboxWith(deps);
  api.render(context({ LATERAL_E: 'hw-gal', 'LATERAL_E@asm-inst-u1': 'hw-cap' }));
  const select = findByTestId(registry['inspector-bay-insert-body'], 'bay-insert-select-LATERAL_E');
  assert.strictEqual(select.value, 'hw-cap', 'muestra la excepción vigente');
  assert.ok(/propio inserto/.test(findByTestId(registry['inspector-bay-insert-body'], 'bay-insert-hint-LATERAL_E').textContent));
  select.value = '';
  select.fire('change');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(calls[0].payload.removedMaterialChoiceRoles)), ['LATERAL_E@asm-inst-u1']);
  assert.strictEqual(calls[0].payload.materialChoiceModes, undefined);
});

test('falla cerrado: sin bahía, dueño ambiguo o grupo que la biblioteca no describe → sin tarjeta', () => {
  const { registry, api } = sandboxWith(deps);
  api.render(context(undefined, { bayInsert: undefined }));
  assert.strictEqual(registry['inspector-bay-insert-card'].style.display, 'none');
  api.render(context(undefined, { ownerRecovery: 'ambiguous' }));
  assert.strictEqual(registry['inspector-bay-insert-card'].style.display, 'none');
  const unknown = context();
  unknown.bayInsert.groupCodes = ['OTRO_GRUPO'];
  api.render(unknown);
  assert.strictEqual(registry['inspector-bay-insert-card'].style.display, 'none');
});

test('un grupo obligatorio no ofrece «Sin inserto»', () => {
  const required = JSON.parse(JSON.stringify(DEFINITION));
  required.agregadoRoles[0].options[0].accessoryGroups[0].required = true;
  const { registry, api } = sandboxWith(Object.assign({}, deps, { findDefinitionById: () => required }));
  api.render(context({}));
  const select = findByTestId(registry['inspector-bay-insert-body'], 'bay-insert-select-LATERAL_E');
  assert.deepStrictEqual(select.children.map((o) => o.textContent),
    ['Igual que el mueble (default del juego)', 'Galería E', 'BOXCAP E']);
});

test('la clave es la del motor', () => {
  const { api } = sandboxWith(deps);
  assert.strictEqual(api.bayChoiceKey('LATERAL_E', 'asm-inst-u1'), 'LATERAL_E@asm-inst-u1');
});

console.log(JSON.stringify({ success: true, testsPassed }));
