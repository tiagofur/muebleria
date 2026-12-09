// #1583 — «Inserto por cajón»: las excepciones de inserto desde el Inspector
// del MUEBLE, sin entrar a seleccionar piezas.
//
// Owns: la tarjeta #inspector-drawer-inserts-card (sólo presentación).
// Consumes: context.doorActors de cajón con { bayKey, insertGroupCodes }
//   (layout del servidor, publicado por Ruby) y las elecciones de trabajo
//   del Inspector.
// Writes: nada. Cada elección vuelve al Inspector por onPick/onRemove y viaja
//   en su mismo borrador y «Aplicar» como `<GRUPO>@<bahía>`.
(function () {
  "use strict";

  window.GraneteUI = window.GraneteUI || {};
  if (window.GraneteUI.drawerInserts) return;

  var NONE = "none";
  var SEPARATOR = "@";

  function el(id) { return document.getElementById(id); }

  function make(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function button(className, text, testId, onClick) {
    var node = make("button", className, text);
    node.type = "button";
    node.setAttribute("data-testid", testId);
    node.addEventListener("click", onClick);
    return node;
  }

  function drawersWithInserts(context) {
    var actors = context && Array.isArray(context.doorActors) ? context.doorActors : [];
    return actors.filter(function (actor) {
      return actor && actor.kind === "drawer" && actor.bayKey &&
        Array.isArray(actor.insertGroupCodes) && actor.insertGroupCodes.length > 0;
    });
  }

  // Exceptions whose bay no longer offers that group (the drawer changed its
  // height or system). The release gate rejects them, so they are named.
  function orphanKeys(drawers, choices) {
    var offered = {};
    drawers.forEach(function (actor) {
      actor.insertGroupCodes.forEach(function (code) { offered[code + SEPARATOR + actor.bayKey] = true; });
    });
    return Object.keys(choices).filter(function (key) {
      return key.indexOf(SEPARATOR) > 0 && choices[key] && !offered[key];
    });
  }

  function insertSelect(options, actor, group) {
    var key = group.code + SEPARATOR + actor.bayKey;
    var nameOf = function (id) {
      if (id === NONE) return "Sin inserto";
      var hw = options.hardwareById(id);
      return hw ? (hw.name || hw.code || id) : id;
    };
    var furnitureChoice = options.choices[group.code];
    var select = make("select", "form-select");
    select.setAttribute("data-testid", "drawer-insert-select-" + key);
    select.setAttribute("aria-label", (group.name || group.code) + " — " + (actor.label || "Cajón"));
    var entries = [{
      value: "",
      text: furnitureChoice
        ? "Igual que el mueble (" + nameOf(furnitureChoice) + ")"
        : "Igual que el mueble (default del juego)"
    }];
    (group.optionIds || []).forEach(function (id) { entries.push({ value: id, text: nameOf(id) }); });
    if (!group.required) entries.push({ value: NONE, text: "Sin inserto" });
    entries.forEach(function (entry) {
      var option = make("option", "", entry.text);
      option.value = entry.value;
      select.appendChild(option);
    });
    select.value = options.choices[key] || "";
    select.disabled = !options.canEdit;
    select.addEventListener("change", function () {
      if (select.value) options.onPick(key, select.value);
      else options.onRemove([key]);
    });
    return select;
  }

  function drawerRow(options, actor, groups) {
    var row = make("div", "material-role-block");
    row.setAttribute("data-testid", "drawer-insert-row-" + actor.bayKey);

    var head = make("div", "material-role-header");
    head.appendChild(make("span", "material-role-title", actor.label || "Cajón"));
    var own = groups.some(function (group) { return options.choices[group.code + SEPARATOR + actor.bayKey]; });
    if (own) head.appendChild(make("span", "material-role-badge material-role-badge--override", "Propio"));
    head.appendChild(button("btn btn-sm btn-ghost", actor.isOpen ? "Cerrar" : "Abrir",
      "drawer-insert-motion-" + actor.bayKey, function () { options.onToggle(actor); }));
    row.appendChild(head);

    groups.forEach(function (group) { row.appendChild(insertSelect(options, actor, group)); });
    return row;
  }

  // options: { context, choices, canEdit, systemPending, groupFor(code),
  //   hardwareById(id), onPick(key, id), onRemove(keys), onToggle(actor) }
  function render(options) {
    var card = el("inspector-drawer-inserts-card");
    var body = el("inspector-drawer-inserts-body");
    if (!card || !body) return;
    body.innerHTML = "";
    card.style.display = "none";
    if (!options || !options.context) return;

    var drawers = drawersWithInserts(options.context);
    var rows = [];
    drawers.forEach(function (actor) {
      // Fail closed: a group the library does not describe is not offered.
      var groups = actor.insertGroupCodes.map(options.groupFor).filter(Boolean);
      if (groups.length) rows.push({ actor: actor, groups: groups });
    });
    // Without a bay for EVERY drawer (no metadata, failed scan, ambiguous
    // pairing) nothing proves an exception stale: it is never offered for removal.
    var allNamed = options.context && Array.isArray(options.context.doorActors) &&
      options.context.doorActors.every(function (actor) {
        return !actor || actor.kind !== "drawer" || Boolean(actor.bayKey);
      });
    var orphans = allNamed ? orphanKeys(drawers, options.choices) : [];
    var hasOwn = rows.some(function (row) {
      return row.groups.some(function (group) { return options.choices[group.code + SEPARATOR + row.actor.bayKey]; });
    });
    // With a single drawer the furniture insert already says the same thing.
    var listed = rows.length > 1 || hasOwn;
    if (!listed && orphans.length === 0) return;

    card.style.display = "block";
    if (options.systemPending) {
      body.appendChild(make("p", "catalog-form__hint",
        "Aplica el cambio de cajón para elegir el inserto de cada uno."));
      return;
    }
    if (listed) {
      // Drawers are numbered bottom-up; the list reads like the furniture.
      rows.slice().reverse().forEach(function (row) {
        body.appendChild(drawerRow(options, row.actor, row.groups));
      });
    }
    if (orphans.length) {
      var warning = make("div", "material-role-block");
      warning.setAttribute("data-testid", "drawer-insert-orphans");
      warning.appendChild(make("p", "catalog-form__hint",
        "Hay un inserto propio que ya no corresponde a ningún cajón (cambió la altura o el sistema)."));
      var remove = button("btn btn-sm btn-secondary", "Quitar", "drawer-insert-remove-orphans",
        function () { options.onRemove(orphans); });
      remove.disabled = !options.canEdit;
      warning.appendChild(remove);
      body.appendChild(warning);
    }
  }

  window.GraneteUI.drawerInserts = { render: render };
})();
