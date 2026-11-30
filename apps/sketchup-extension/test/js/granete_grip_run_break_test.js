'use strict';
// #1584 fase 3 — harness REAL de granete-grip-run-break.js: «Cortar la gola».
// La tarjeta sólo aparece para un mueble conectado al diseño, refleja los
// cortes del intent y escribe por set_grip_run_breaks con la lista canónica.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const SOURCE = fs.readFileSync(
  path.resolve(__dirname, '../../src/granete_for_sketchup/resources/js/granete-grip-run-break.js'), 'utf8'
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
    id, tagName, children: [], style: {}, value: '', textContent: '', className: '', checked: false, disabled: false,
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

function sandboxWith(deps = {}, withSketchup = true) {
  const registry = {
    'inspector-grip-run-card': el('inspector-grip-run-card'),
    'inspector-grip-run-body': el('inspector-grip-run-body')
  };
  const calls = [];
  const toasts = [];
  const syncs = [];
  const sandbox = {
    console,
    document: {
      getElementById: (id) => registry[id] || null,
      createElement: (tag) => el('', String(tag).toUpperCase())
    },
    window: {
      GraneteUI: {},
      sketchup: withSketchup ? { set_grip_run_breaks: (json) => calls.push(JSON.parse(json)) } : undefined
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(SOURCE, sandbox, { filename: 'granete-grip-run-break.js' });
  const ui = sandbox.window.GraneteUI.gripRunBreak;
  ui.init(Object.assign({
    showToast: (kind, msg) => toasts.push({ kind, msg }),
    scheduleSync: () => syncs.push(true),
    rerender: () => {}
  }, deps));
  return { ui, registry, calls, toasts, syncs };
}

const connected = (breaks) => ({
  kind: 'furniture', furnitureInstanceId: 'fi-1', furnitureInstanceRef: 'ref-1', gripRunBreaks: breaks
});

function checkbox(registry, side) {
  const row = registry['inspector-grip-run-body'].children.find((c) => c.getAttribute('data-testid') === `grip-run-break-${side}`);
  return row.children[0];
}

test('oculta la tarjeta sin mueble conectado al diseño o con varios seleccionados', () => {
  const { ui, registry } = sandboxWith();
  ui.render({ kind: 'furniture', furnitureInstanceRef: 'ref-1' });
  assert.strictEqual(registry['inspector-grip-run-card'].style.display, 'none');
  ui.render(Object.assign(connected([]), { selectionCount: 2 }));
  assert.strictEqual(registry['inspector-grip-run-card'].style.display, 'none');
  ui.render({ kind: 'component', furnitureInstanceId: 'fi-1', furnitureInstanceRef: 'ref-1' });
  assert.strictEqual(registry['inspector-grip-run-card'].style.display, 'none');
});

test('muestra los cortes del intent y su explicación', () => {
  const { ui, registry } = sandboxWith();
  ui.render(connected(['right']));
  assert.strictEqual(registry['inspector-grip-run-card'].style.display, 'block');
  assert.strictEqual(checkbox(registry, 'left').checked, false);
  assert.strictEqual(checkbox(registry, 'right').checked, true);
  const hint = registry['inspector-grip-run-body'].children.find((c) => c.getAttribute('data-testid') === 'grip-run-break-hint');
  assert.match(hint.textContent, /derecha/);
});

test('marcar la izquierda envía la lista canónica izquierda→derecha', () => {
  const { ui, registry, calls } = sandboxWith();
  ui.render(connected(['right']));
  const left = checkbox(registry, 'left');
  left.checked = true;
  left.fire('change');
  assert.deepStrictEqual(calls, [{ instanceId: 'ref-1', breaks: ['left', 'right'] }]);
});

test('desmarcar quita el corte; un segundo cambio en curso se rechaza', () => {
  const { ui, registry, calls, toasts } = sandboxWith();
  ui.render(connected(['left', 'right']));
  const left = checkbox(registry, 'left');
  left.checked = false;
  left.fire('change');
  assert.deepStrictEqual(calls[0].breaks, ['right']);
  const right = checkbox(registry, 'right');
  right.checked = false;
  right.fire('change');
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(right.checked, true, 'el control vuelve a su estado si no se envió');
  assert.strictEqual(toasts[0].kind, 'error');
});

test('la respuesta correcta repinta y agenda la sincronización del diseño', () => {
  const rerenders = [];
  const { ui, registry, syncs, toasts } = sandboxWith({ rerender: (breaks, ref) => rerenders.push({ breaks, ref }) });
  ui.render(connected([]));
  const right = checkbox(registry, 'right');
  right.checked = true;
  right.fire('change');
  ui.onResult({ success: true, instanceId: 'ref-1', breaks: ['right'] });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(rerenders)), [{ breaks: ['right'], ref: 'ref-1' }]);
  assert.strictEqual(syncs.length, 1);
  assert.strictEqual(toasts[0].kind, 'success');
});

test('un error no sincroniza y libera el control', () => {
  const { ui, registry, calls, syncs, toasts } = sandboxWith();
  ui.render(connected([]));
  checkbox(registry, 'left').checked = true;
  checkbox(registry, 'left').fire('change');
  ui.onResult({ success: false, error: 'no se encontró el mueble seleccionado' });
  assert.strictEqual(syncs.length, 0);
  assert.strictEqual(toasts[0].msg, 'no se encontró el mueble seleccionado');
  ui.render(connected([]));
  checkbox(registry, 'right').checked = true;
  checkbox(registry, 'right').fire('change');
  assert.strictEqual(calls.length, 2);
});

test('fuera de SketchUp no escribe y avisa', () => {
  const { ui, registry, toasts } = sandboxWith({}, false);
  ui.render(connected([]));
  const left = checkbox(registry, 'left');
  left.checked = true;
  left.fire('change');
  assert.strictEqual(left.checked, false);
  assert.match(toasts[0].msg, /SketchUp/);
});

console.log(JSON.stringify({ success: true, testsPassed }));
