// #1584 fase 3 — «Cortar la gola» (ADR-0009 enmienda 2, §15.4).
//
// Muebles contiguos con la misma gola arriba forman una corrida que se
// cotiza una sola vez. Con un mueble seleccionado, el diseñador puede partir
// la corrida a la izquierda o a la derecha de ese mueble (p. ej. una heladera
// o un hueco en medio). El corte es un hecho de colocación: no cambia la
// geometría ni el resolve del mueble.
//
// Owns: la tarjeta #inspector-grip-run-card y su escritura.
// Consumes: context.gripRunBreaks (el intent del mueble, payload de Ruby).
// Writes: window.sketchup.set_grip_run_breaks({ instanceId, breaks }) — Ruby
//   guarda el intent en una operación deshacible y marca el mueble para
//   sincronizar; la corrida la decide el servidor al cotizar.
(function () {
  "use strict";

  window.GraneteUI = window.GraneteUI || {};
  if (window.GraneteUI.gripRunBreak) return;

  var deps = {};
  var SIDES = ["left", "right"];
  var LABELS = { left: "Cortar la gola a la izquierda", right: "Cortar la gola a la derecha" };
  var pending = false;

  function el(id) { return document.getElementById(id); }

  function hide() {
    var card = el("inspector-grip-run-card");
    if (card) card.style.display = "none";
  }

  function canonical(breaks) {
    var list = Array.isArray(breaks) ? breaks : [];
    return SIDES.filter(function (side) { return list.indexOf(side) !== -1; });
  }

  function hintFor(breaks) {
    if (breaks.length === 2) return "La gola de este mueble no se une con sus vecinos.";
    if (breaks.length === 1) {
      return breaks[0] === "left"
        ? "La gola no se une con el mueble de la izquierda."
        : "La gola no se une con el mueble de la derecha.";
    }
    return "La gola se une con los muebles contiguos que llevan la misma gola arriba.";
  }

  function submit(context, breaks) {
    if (pending) {
      if (typeof deps.showToast === "function") deps.showToast("error", "Ya hay un cambio de corte en curso.");
      return false;
    }
    if (!window.sketchup || typeof window.sketchup.set_grip_run_breaks !== "function") {
      if (typeof deps.showToast === "function") deps.showToast("error", "Disponible sólo dentro de SketchUp.");
      return false;
    }
    pending = true;
    window.sketchup.set_grip_run_breaks(JSON.stringify({
      instanceId: context.furnitureInstanceRef,
      breaks: breaks
    }));
    return true;
  }

  function render(context) {
    var card = el("inspector-grip-run-card");
    var body = el("inspector-grip-run-body");
    if (!card || !body) return;
    var multi = context && context.selectionCount && context.selectionCount > 1;
    // Only a furniture connected to the design (it has a unit) can run.
    if (!context || context.kind !== "furniture" || !context.furnitureInstanceId ||
        !context.furnitureInstanceRef || multi) {
      hide();
      return;
    }
    // #1723: a furniture without fronts has no gola to cut.
    var grip = window.GraneteUI.grip;
    if (grip && grip.hiddenFor && grip.hiddenFor(context.furnitureInstanceId)) {
      hide();
      return;
    }
    var editable = !deps.canEdit || deps.canEdit(context);
    var breaks = canonical(context.gripRunBreaks);
    body.innerHTML = "";
    SIDES.forEach(function (side) {
      var row = document.createElement("label");
      row.className = "checkbox-row";
      row.setAttribute("data-testid", "grip-run-break-" + side);
      var input = document.createElement("input");
      input.type = "checkbox";
      input.id = "grip-run-break-" + side;
      input.checked = breaks.indexOf(side) !== -1;
      input.disabled = !editable || pending;
      input.addEventListener("change", function () {
        var next = canonical(breaks.filter(function (s) { return s !== side; }).concat(input.checked ? [side] : []));
        if (!submit(context, next)) input.checked = !input.checked;
      });
      row.appendChild(input);
      var text = document.createElement("span");
      text.textContent = LABELS[side];
      row.appendChild(text);
      body.appendChild(row);
    });
    var hint = document.createElement("p");
    hint.className = "subhead";
    hint.setAttribute("data-testid", "grip-run-break-hint");
    hint.setAttribute("aria-live", "polite");
    hint.textContent = hintFor(breaks);
    body.appendChild(hint);
    card.style.display = "block";
  }

  // Ruby's answer: on success the selection context is re-pushed by Ruby's
  // selection observer only on change, so the card repaints from the answer
  // and the design sync is scheduled (the quote reads the working copy).
  function onResult(result) {
    pending = false;
    if (!result || result.success !== true) {
      if (typeof deps.showToast === "function") {
        deps.showToast("error", (result && result.error) || "No se pudo cortar la gola.");
      }
      if (typeof deps.rerender === "function") deps.rerender(null);
      return;
    }
    if (typeof deps.showToast === "function") deps.showToast("success", "Corte de gola guardado.");
    if (typeof deps.rerender === "function") deps.rerender(canonical(result.breaks), result.instanceId);
    if (typeof deps.scheduleSync === "function") deps.scheduleSync();
  }

  window.GraneteUI.gripRunBreak = {
    init: function (injected) { deps = injected || {}; },
    render: render,
    hide: hide,
    onResult: onResult
  };
})();
