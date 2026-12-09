// #1583 — «Inserto de este cajón»: la excepción de inserto de UNA bahía.
//
// Con una pieza del cajón seleccionada dentro del mueble (caja, corredera,
// inserto), el Inspector de pieza ofrece cambiar el inserto SÓLO de ese
// cajón. Decisión del owner (2026-11-11): el mueble conserva su inserto
// general y un cajón concreto puede llevar una excepción; se elige en
// SketchUp con el cajón seleccionado.
//
// Owns: la tarjeta #inspector-bay-insert-card y su escritura.
// Consumes (todo del payload de Ruby, autoridad del servidor):
//   context.bayInsert = { bayKey, groupCodes, furnitureDefinitionId,
//                         parameters, materialChoices }
//   - groupCodes: los grupos que el kit de ESA bahía ofrece (layout Go);
//   - la definición del mueble (Biblioteca) sólo da nombres y miembros.
// Writes: update_furniture del MUEBLE DUEÑO con la clave
//   `<GRUPO>@<bahía>` (modo override) — o la quita («Igual que el mueble»).
//   El motor resuelve la precedencia bahía → mueble → default.
(function () {
  "use strict";

  window.GraneteUI = window.GraneteUI || {};
  if (window.GraneteUI.bayInsert) return;

  var deps = {};
  var NONE = "none";
  var SEPARATOR = "@";

  function el(id) { return document.getElementById(id); }

  function bayChoiceKey(code, bayKey) { return code + SEPARATOR + bayKey; }

  // The insert group's name/members/required, from the owner definition's
  // agregado roles (the same projection the furniture Inspector reads).
  function findAccessoryGroup(def, code) {
    var roles = (def && Array.isArray(def.agregadoRoles)) ? def.agregadoRoles : [];
    for (var r = 0; r < roles.length; r++) {
      var options = roles[r].options || [];
      for (var o = 0; o < options.length; o++) {
        var groups = options[o].accessoryGroups || [];
        for (var g = 0; g < groups.length; g++) {
          if (groups[g] && groups[g].code === code) return groups[g];
        }
      }
    }
    return null;
  }

  function hardwareName(id) {
    if (id === NONE) return "Sin inserto";
    var hw = typeof deps.hardwareById === "function" ? deps.hardwareById(id) : null;
    return hw ? (hw.name || hw.code || id) : id;
  }

  function hide() {
    var card = el("inspector-bay-insert-card");
    if (card) card.style.display = "none";
  }

  function submit(context, code, value) {
    var bay = context.bayInsert;
    var key = bayChoiceKey(code, bay.bayKey);
    var payload = {
      instanceId: context.furnitureInstanceRef,
      definitionId: bay.furnitureDefinitionId,
      parameters: Object.assign({}, bay.parameters || {}),
      materialChoices: {}
    };
    if (value) {
      payload.materialChoices[key] = value;
      payload.materialChoiceModes = {};
      payload.materialChoiceModes[key] = "override";
    } else {
      payload.removedMaterialChoiceRoles = [key];
    }
    // The update targets the OWNER furniture — never the selected piece.
    var target = { furnitureInstanceRef: context.furnitureInstanceRef };
    var sent = window.GraneteMutation ? window.GraneteMutation.submitUpdate(payload, target) : "unavailable";
    if (sent === "busy") {
      if (typeof deps.showToast === "function") deps.showToast("error", "Ya hay una mutación en curso.");
      return false;
    }
    if (sent === "unavailable" && window.sketchup && typeof window.sketchup.update_furniture === "function") {
      window.sketchup.update_furniture(JSON.stringify(payload));
    }
    return true;
  }

  function render(context) {
    var card = el("inspector-bay-insert-card");
    var body = el("inspector-bay-insert-body");
    if (!card || !body) return;
    var bay = context && context.bayInsert;
    var ownerResolved = context && (context.ownerRecovery === "path" || context.ownerRecovery === "scan");
    if (!bay || !bay.bayKey || !Array.isArray(bay.groupCodes) || bay.groupCodes.length === 0 ||
        !context.furnitureInstanceRef || !ownerResolved) {
      hide();
      return;
    }
    var def = typeof deps.findDefinitionById === "function" ? deps.findDefinitionById(bay.furnitureDefinitionId) : null;
    var choices = bay.materialChoices || {};
    body.innerHTML = "";
    var rendered = 0;
    bay.groupCodes.forEach(function (code) {
      var group = findAccessoryGroup(def, code);
      // Fail closed: a group the library does not describe is not offered.
      if (!group) return;
      var exception = choices[bayChoiceKey(code, bay.bayKey)] || "";
      var furnitureChoice = choices[code];
      var inheritLabel = furnitureChoice
        ? "Igual que el mueble (" + hardwareName(furnitureChoice) + ")"
        : "Igual que el mueble (default del juego)";

      var row = document.createElement("div");
      row.className = "material-role-block";
      row.setAttribute("data-testid", "bay-insert-row-" + code);

      var label = document.createElement("label");
      label.className = "material-role-title";
      label.setAttribute("for", "bay-insert-select-" + code);
      label.textContent = group.name || code;
      row.appendChild(label);

      var select = document.createElement("select");
      select.id = "bay-insert-select-" + code;
      select.className = "form-select";
      select.setAttribute("data-testid", "bay-insert-select-" + code);
      var options = [{ value: "", text: inheritLabel }];
      (group.optionIds || []).forEach(function (id) { options.push({ value: id, text: hardwareName(id) }); });
      if (!group.required) options.push({ value: NONE, text: "Sin inserto" });
      options.forEach(function (opt) {
        var option = document.createElement("option");
        option.value = opt.value;
        option.textContent = opt.text;
        select.appendChild(option);
      });
      select.value = exception;
      select.addEventListener("change", function () {
        if (!deps.canEdit || deps.canEdit(context)) {
          submit(context, code, select.value);
        }
      });
      row.appendChild(select);

      var hint = document.createElement("p");
      hint.className = "catalog-form__hint";
      hint.setAttribute("data-testid", "bay-insert-hint-" + code);
      hint.textContent = exception
        ? "Este cajón lleva su propio inserto; el resto del mueble no cambia."
        : "Este cajón usa el inserto del mueble.";
      row.appendChild(hint);

      body.appendChild(row);
      rendered += 1;
    });
    card.style.display = rendered > 0 ? "block" : "none";
  }

  window.GraneteUI.bayInsert = {
    init: function (injected) { deps = injected || {}; },
    render: render,
    hide: hide,
    findAccessoryGroup: findAccessoryGroup,
    // Exposed for the harness: the exact key the engine reads.
    bayChoiceKey: bayChoiceKey
  };
})();
