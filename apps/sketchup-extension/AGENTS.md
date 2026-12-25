# AGENTS.md — Granete for SketchUp

This file is the scoped entry point for any agent modifying `apps/sketchup-extension/`.

## Mapa rápido de bridges

Empieza por la fila que describe la interacción; `DialogController` sólo compone
los bridges y no debe recuperar lógica de cada dueño.

| Interacción | Dueño / no dueño | Empieza aquí | Prueba focal |
| --- | --- | --- | --- |
| Placement preview | `ui/bridges/placement_preview_bridge.rb`: ciclo begin/commit/cancel, anchors y wiring. `host/placement_environment.rb` posee base planes, targets snap y tolerancia geométrica. No crea identidad comercial ni calcula fabricación. | `ui/bridges/placement_preview_bridge.rb`; `host/placement_environment.rb`; `ui/dialog_controller.rb`; `tools/furniture_placement_tool.rb`; `connection/project_furniture.rb` | `test/unit/placement_preview_controller_test.rb` |
| Project Furniture | `ui/bridges/project_furniture_bridge.rb`: panel por `FurnitureInstance`, colocar/crear/restaurar/seleccionar e inventario. No es dueño del preview ni de publicar/validar diseño. | `ui/bridges/project_furniture_bridge.rb`; `ui/dialog_controller.rb`; `connection/project_furniture.rb`; `test/unit/project_furniture_test.rb` | `test/unit/project_furniture_test.rb` |
| Design workflow | `ui/bridges/design_workflow_bridge.rb`: publicar/validar diseño, batch, gate y proyección de excepciones. No realiza mutación de placement. | `ui/bridges/design_workflow_bridge.rb`; `host/design_preflight_batch.rb`; `connection/design_publish.rb`; `test/unit/dialog_publish_workflow_test.rb` | `test/unit/dialog_publish_workflow_test.rb` |
| Design Sync | No es un bridge C2 separado: `handle_synchronize_design` permanece con Project Furniture porque sincroniza el frontier de unidades del proyecto. | `ui/bridges/project_furniture_bridge.rb`; `connection/design_sync.rb`; `ui/dialog_controller.rb`; `test/unit/project_furniture_test.rb` | `test/unit/project_furniture_test.rb` |
| Deshacer/Rehacer tras sincronizar (#1883) | `connection/undone_authoring.rb`: memoria de sesión de lo confirmado con el servidor; decide si lo deshecho se envía, ya está o choca con otra computadora. Nunca escribe en el modelo. Todo escritor pasa por `AuthoringStatement`. | `connection/undone_authoring.rb`; `host/undo_observer.rb`; `connection/design_sync.rb` | `test/unit/undone_authoring_test.rb` |

### Resto de bridges (`ui/bridges/`)

La tabla anterior cubre las interacciones principales; éste es el índice del
resto. Los marcados con JS tienen además fila en el mapa de abajo.

| Bridge | Responsabilidad |
| --- | --- |
| `furniture_bridge.rb` | CRUD de muebles (insert/update/delete) y menú contextual de la selección gestionada |
| `inspector_bridge.rb` | Selección → payload canónico del Inspector |
| `design_inspector_bridge.rb`, `design_inheritance_bridge.rb`, `design_hardware_groups_bridge.rb` | Lecturas del diseño: defaults, herencia y grupos de herraje |
| `design_opening_geometry_bridge.rb`, `design_opening_channel_bridge.rb`, `layout_resolve_bridge.rb` | Apertura/gola y composición resuelta por el servidor |
| `host_mutation_bridge.rb` | Mutación de autoría versionada (#498) |
| `model_binding_bridge.rb`, `session_bridge.rb` | Vinculación modelo↔proyecto/diseño; login y pairing |
| `commercial_bootstrap_bridge.rb`, `commercial_projection_bridge.rb` | Alta de proyecto/diseño inicial; proyección comercial |
| `preflight_review_bridge.rb`, `manufacturing_inspection_bridge.rb` | Revisión de preflight y overlay de manufactura |
| `option_selector_bridge.rb`, `hardware_mount_bridge.rb` | Selector de acabados; montaje de herrajes |
| `grip_run_break_bridge.rb`, `project_grip_bridge.rb` | Corte de corrida de gola; agarre del proyecto |
| `observer_bridge.rb`, `migration_bridge.rb` | Observers de selección/entidades; migración de representaciones legacy |

Lo editado dentro de un mueble (piezas y herrajes, #1861/#1863): el set vive en
`library/authoring_edits.rb`; su viaje al diseño y su redibujo, en
`connection/inner_edits_contract.rb`. Pruebas: `furniture_authoring_test.rb` y
`working_copy_contract_test.rb`.

**Runtime y evidencia.** Usa Ruby `3.2.11` — confirma con `ruby -v` antes
de la suite. Cualquier instalación 3.2.11 válida sirve (rbenv o Homebrew
`ruby@3.2`); si una no puede cargar la extensión nativa del bundle
vendoreado (`vendor/bundle`), usa la otra en lugar de reinstalar gems ni
tocar Gemfile/Gemfile.lock. Ejecuta una prueba focal y después
`bundle exec rake verify`. `git diff --check` y
`python3 scripts/verify_affected.py --base origin/main --plan` completan la
evidencia local. El smoke real en SketchUp macOS/Windows sigue siendo evidencia
V2: nunca lo sustituyas con estas pruebas ni lo declares ejecutado sin host.

## Mapa rápido de JS del diálogo (#848 Phase B)

`resources/js/` crece módulo por módulo bajo el namespace `window.GraneteUI`;
`dialog.html` conserva markup + bootstrap inline y carga cada módulo antes
del código inline que lo consume. Los siete `granete-{state,bridge,mutation,
commercial-*,manufacturing,preflight-review}.js` son runtime #498 y no se
tocan en Phase B.

| Problema | Empieza aquí | Prueba focal |
| --- | --- | --- |
| imagen/textura de catálogo no carga o signed URL expiró | `resources/js/granete-media.js` | `test/js/granete_media_test.js` (vía `test/unit/granete_media_js_test.rb`) |
| sesión / vinculación / código / cuenta / popover | `resources/js/granete-account.js` | `test/js/granete_account_test.js` (vía `test/unit/granete_account_js_test.rb`) |
| búsqueda/categorías/tarjetas/estado vacío de Biblioteca | `resources/js/granete-library.js` | `test/js/granete_library_test.js` (vía `test/unit/granete_library_js_test.rb`) |
| configuración de parámetros/presets/preview/acción de inserción | `resources/js/granete-configurator.js` | `test/js/granete_configurator_test.js` (vía `test/unit/granete_configurator_js_test.rb`) |
| selector visual de acabados / búsqueda / Miller columns / detalle / apply | `resources/js/granete-finish-selector.js` | `test/js/granete_finish_selector_test.js` (vía `test/unit/granete_finish_selector_js_test.rb`) |
| materiales / roles / opciones / defaults de proyecto / swatches | `resources/js/granete-material-roles.js` | `test/js/granete_material_roles_test.js` (vía `test/unit/granete_material_roles_js_test.rb`) |
| Inspector / selección / mueble / update / delete / routing de materiales | `resources/js/granete-inspector.js` | `test/js/granete_inspector_test.js` (vía `test/unit/granete_inspector_js_test.rb`) |
| Inspector child: pieza / herraje / aggregate / breadcrumb / #467 / #468 | `resources/js/granete-inspector-child.js` | `test/js/granete_inspector_child_test.js` (vía `test/unit/granete_inspector_child_js_test.rb`) |
| «Corrida de gola» / cortar la gola a la izquierda o derecha (#1584) | `resources/js/granete-grip-run-break.js`; bridge `ui/bridges/grip_run_break_bridge.rb` | `test/js/granete_grip_run_break_test.js` (vía `test/unit/grip_run_break_bridge_test.rb`) |
| conexión modelo/proyecto/diseño / pairing / rebind / publicar / validar diseño | `resources/js/granete-model-binding.js` | `test/js/granete_model_binding_test.js` (vía `test/unit/granete_model_binding_js_test.rb`) |
| muebles del proyecto no aparecen / panel Proyecto / colocar-restaurar unidades / #810 sincronización de diseño / banner de guardado | `resources/js/granete-project-furniture.js` | `test/js/granete_project_furniture_test.js` (vía `test/unit/granete_project_furniture_js_test.rb`); bridge Ruby `ui/bridges/project_furniture_bridge.rb` |
| formulario de parámetros mal renderizado / stepper o mm cambia mal / defaults no aparecen / error de parámetro equivocado / estimado de piezas incorrecto | `resources/js/granete-param-form.js` | `test/js/granete_param_form_test.js` (vía `test/unit/granete_param_form_js_test.rb`) |
| elegir herraje de un grupo (modal «Elegir herraje», #1046) | `resources/js/granete-hardware-group-selector.js` | `test/js/granete_hardware_group_selector_test.js` (vía `test/unit/granete_hardware_group_selector_js_test.rb`) |
| Inspector de diseño: defaults de autoría del diseño (#784) | `resources/js/granete-design-inspector.js`; bridge `ui/bridges/design_inspector_bridge.rb` | `test/js/granete_design_inspector_test.js` (vía `test/unit/granete_design_inspector_js_test.rb`) |
| agarre del proyecto y excepciones por mueble (#1535) | `resources/js/granete-grip.js`; bridge `ui/bridges/project_grip_bridge.rb` | `test/js/granete_grip_test.js` (vía `test/unit/granete_grip_js_test.rb`) |
| inserto de UN cajón desde el Inspector de pieza (#1583) | `resources/js/granete-bay-insert.js` | `test/js/granete_bay_insert_test.js` (vía `test/unit/granete_bay_insert_js_test.rb`) |
| «Inserto por cajón» desde el Inspector del mueble (#1583) | `resources/js/granete-drawer-inserts.js` | `test/js/granete_inspector_test.js` |

Límites entre consumidores del formulario de parámetros: Configurator =
configuración activa + intent de inserción; Inspector = working copy de la
selección; `granete-param-form.js` = presentación/semántica compartida del
formulario (defaults, render, copy de issues PARAMETER_*, estimado honesto
#847) — módulo stateless, sin init ni dependency bag; renderParamForm
consume el DOM y muta únicamente el container recibido por el caller.

Los harnesses Node que ejecutan `dialog.html` cargan los scripts reales en
orden de diálogo mediante `test/js/support/dialog_scripts.js` — nunca copies
el contenido de un módulo dentro del test.

## Lectura por tarea

Empieza por la issue aprobada, sus criterios/exclusiones y los prerrequisitos
confirmados. Después lee el módulo y la prueba focal de la tabla inicial y sólo
los contratos aplicables abajo. Esto sustituye la lectura obligatoria de todos
los documentos antes de cualquier cambio; no rebaja las invariantes ni la
evidencia que exige el DoD.

| Cambio | Lee primero | Amplía sólo si… |
| --- | --- | --- |
| JS/HtmlDialog | fila JS + módulo + prueba focal | cambian bootstrap/estado compartido: #498 y contrato de interacción |
| Bridge/callback Ruby | bridge dueño + prueba focal | cambia mutación, rollback o coordinación: `../../docs/architecture/sketchup-authoring-interaction-contract.md` |
| Placement/preview/snapping | bridge/tool/environment dueños + prueba focal | cambia semántica de interacción: `../../docs/architecture/sketchup-designer-workflow.md` |
| Entidad nativa/metadata/undo | `../../docs/architecture/sketchup-authoring-interaction-contract.md` + `../../docs/architecture/sketchup-native-entity-model.md` + prueba focal | cambia ownership o fabricación: añade contrato de manufactura y `sketchup-plugin-excellence.md` |
| Project/Design/sync/publicación | bridge/conexión dueños + `../../docs/architecture/sketchup-backend-web-integration-excellence.md` + Digital Thread/ADR-0003 | cambia identidad, revisiones o API: #384/#496 y contrato generado |
| Catálogo/parámetros/materiales | módulo + prueba focal; `material-aware-furniture-resolution.md` si aplica | cambia schema o autoridad de resolución: #496 + fuente canónica del dominio |
| Herrajes/juntas/mecanizado/máquinas | `manufacturing-feature-model.md` + contrato de manufactura + prueba focal | cambia representación nativa o salida: modelo nativo y perfiles/adapters |
| Auth/pairing/soporte | código dueño + contrato de integración + #460/#499 o #504 según el caso | cambia capability, expiración, revocación, privacidad o límites de confianza |
| Cambio transversal | contratos de cada superficie afectada | la issue exige integración Go/API/React/SketchUp o evidencia V2 |

Los números de issues son pistas de navegación, no prueba de estado actual:
comprueba GitHub cuando importe. Rutas útiles: #496/#448/#477 (API); #498/#474
(runtime/host); #497/#483/#486 (catálogo); #384/ADR-0003 (Project/Design);
#388/#499 (pairing); #396/#500–#502 (workspace); #460 (sesiones); #461/#504
(diagnóstico); #469 (placement); #784/#471 (defaults/Inspector); #402–#405
(materiales); #350/#356 (relaciones/mecanizado); #348/#351–#355/#503 (máquinas).

Lee `../../docs/sketchup-excellence-execution-plan.md` sólo si la issue continúa
una fase de ese plan o afecta su secuencia. La lectura selectiva no rebaja los
requisitos de TestUp/host real, browser, PostgreSQL o máquina cuando el DoD los
exige.

## Non-negotiable ownership boundary

> **SketchUp owns authoring/host interaction. Granete owns business identity and manufacturing truth. React owns administration/visibility/business workflow UX.**

Ruby/HtmlDialog must not become a second industrial engine. React must not become a second manufacturing/reconciliation engine.

Never calculate or own in the plugin:

- BOM;
- productive board thickness;
- joint resolution;
- derived drilling/machining;
- nesting/kerf;
- reconciliation/approval;
- ProductionRelease/readiness;
- MachineProfile/postprocessor output.

The plugin may present authoritative results and calculate transient host-interaction preview only.

## Generated contract rule

For furniture/catalog/authoring/preflight/Design APIs, consume #496's generated/validated authority.

Do not add:

- handwritten parallel HTTP DTOs;
- ad-hoc query parameters for authoring intent;
- message-substring behavior;
- Ruby/JavaScript acceptance of schema versions rejected by Go/TypeScript;
- host mutation before capability/schema compatibility is established.

The generic API error envelope and structured authoring/preflight issues keep their reviewed responsibilities; preserve stable codes, correlation and semantic remediation.

## Identity rules

Never infer business/authoring identity from:

- SketchUp name;
- GUID;
- `persistent_id`;
- entity ID;
- filename/path;
- dimensions;
- transform;
- geometry similarity;
- array/index order.

Keep separate:

```text
organizationId
projectId
designId
designRevisionId
quoteRevisionId
productionReleaseId

furnitureInstanceId
furnitureDefinitionId
componentInstanceId
componentDefinitionId
catalogComponentId
hardwarePlacementId
hardwareDefinitionId
relationshipId
jointPlacementId

SketchUp host locators
```

`componentInstanceId` is the concrete occurrence. Hardware hosts/relationship anchors target occurrences, not only reusable definitions.

`furnitureInstanceId` is Project-owned business identity in connected mode. A local compatibility `instanceRef` is never silently promoted to server identity.

## Shared host mutation rule

#498 owns the reusable host interaction/runtime mechanics for #466–#471.

Every productive managed edit follows one shared sequence:

```text
capture exact SelectionContext and accepted snapshot
→ allocate correlation/message identity
→ submit authoritative resolve through #477/#496
→ reject malformed/stale/superseded result
→ validate complete accepted contract
→ prepare assets/definitions
→ start one SketchUp operation
→ rebuild/rebind managed hierarchy
→ write accepted metadata
→ restore semantic selection/context
→ invalidate/refresh preflight/overlays
→ commit
```

On failure, abort or never start the operation and preserve the previous valid hierarchy/metadata.

Do not:

- clear current geometry before resolution succeeds;
- build shelf-specific and hardware-specific mutation coordinators;
- apply a late response to a newer selection/command;
- report network/auth/license/schema failure as ready/success.

## HtmlDialog architecture

New professional surfaces must consume modular bridge/state/view/controller boundaries from #498.

Do not continue growing one opaque global dialog script with duplicated callbacks and state. A framework rewrite is not required; modular vanilla JavaScript is acceptable.

Callbacks must register once, close/reopen safely and be testable through the Node harness where host-independent.

## Native representation

Managed furniture and productive physical parts use native `Sketchup::ComponentInstance`.

- local part geometry at definition origin;
- authoritative local→furniture transform from Granete;
- no world-AABB baking;
- no non-uniform scale for productive dimensions;
- top-level definition isolated per FurnitureInstance in V1;
- shared part definitions only if immutable/content-addressed;
- never mutate a shared definition in place.

## Authoring UX completion rule

A host UX issue is not done because a TypeScript helper, Go resolver or Ruby method exists.

If the issue promises a user interaction, DoD normally requires:

- HtmlDialog/viewport interaction;
- Ruby host adapter/tool behavior;
- generated contract/domain/API integration;
- rollback/undo;
- negative proof;
- real-host TestUp where SketchUp behavior matters.

This is especially important for #466/#467/#468. Historical #349/#350 domain closure is not proof of their professional host UX.

## Interactive validation vs preflight

Local UI may validate parseability and constraints supplied by definitions.

Local UI must never infer manufacturing readiness.

Only Granete authoritative preflight may produce manufacturing `ready|warning|blocked|stale|unavailable`. #466 owns review/navigation.

## Manufacturing visualization

Resolved ManufacturingFeatures may be visualized read-only (#470).

Never scan overlay geometry back into manufacturing data. Derived operations are not directly editable holes. Accepted-state changes must refresh or mark overlays stale through #498.

## Offline/fallback

#498 owns the minimum shared fail-closed state/mutation guards. #474 owns complete cache/reconnect/pending-intent policy.

A generic/static/local fallback may be test/dev or explicit preview, but cannot masquerade as resolved productive furniture.

Keep distinct:

```text
resolved_current
resolved_stale
unresolved_preview
offline_cached
sync_required
blocked_incompatible
```

No local offline Project IDs or false manufacturing ready state.

## Project/Digital Thread

Do not invent a SketchUp-only Project/Design business store.

#384 owns server Project FurnitureInstance identity, DesignRevision, reconciliation, publication and release.

Before Foundation Gate A #462, do not create a new persistent business family to “unblock” the plugin.

Correct ownership:

- #388 model binding;
- #499 secure Web↔SketchUp pairing;
- #389 place existing Project Furniture;
- #390 connected catalog insertion;
- #391 copy/duplicate business identity;
- #392 publication/artifacts;
- #393 reconciliation;
- #397 existing SKP adoption.

## Copy/delete/migration

- `make_unique` isolates SketchUp definitions; it does not allocate business identity.
- top-level copy business identity is #391.
- legacy Group → native representation is #416.
- arbitrary/existing SKP business adoption is #397.
- connected delete follows #384 business lifecycle; host `erase_entities` alone is not the final command.

## Security and pairing

No new credential shortcuts.

- SketchUp gets its own least-privilege revocable client/session via #460;
- Web and SketchUp share contracts, never credentials;
- no generic bearer session token in media/artifact/deep-link query strings;
- #499 pairing uses one-time, short-lived, exact-scope grants;
- invoking a deep link alone is not confirmed success;
- failed pairing/rebind preserves existing binding;
- never log secrets/passwords/tokens/pairing codes/private model data.

## Diagnostics and privacy

#504 owns the commercial support bundle.

Diagnostics are allowlist-based, previewable and explicit-consent. They exclude credentials, cookies, pairing grants, signed URLs, personal/customer data, private paths, geometry, BOM and machining payloads.

Automatic support upload is prohibited.

## Performance/support claims

- measure before optimizing (#472);
- never share mutable definitions across independent furniture for speed;
- no OS/SketchUp support claim without real-host evidence (#473);
- record RBZ SHA/version with host evidence;
- a support bundle is not compatibility evidence;
- machine compatibility requires exact software/version/import/readback evidence (#348/#351–#354).

## Required plan before coding

In the issue/PR plan answer:

1. exact semantic/business entity being edited;
2. stable ID used;
3. authoring intent vs resolved manufacturing vs view-only state;
4. authority that validates/resolves consequences;
5. generated contract/domain/API code reused;
6. session/capability/Gate A dependency;
7. concurrency/idempotency/correlation behavior;
8. network/domain/host failure and rollback;
9. SketchUp undo unit;
10. positive tests;
11. forbidden-shortcut negative proof;
12. real-host/browser/PostgreSQL/machine evidence required;
13. privacy/observability impact;
14. React/backend integration required by the issue.

If one is unknown, update canonical docs/issue before guessing.

## Cross-surface PR checklist

Declare applicable layers:

```text
[ ] domain
[ ] Go backend/API/storage/RLS
[ ] generated OpenAPI/JSON Schema
[ ] React UI/server state
[ ] Ruby host/adapter
[ ] HtmlDialog/interaction
[ ] shared fixture/parity
[ ] real-host TestUp
[ ] browser + real PostgreSQL E2E
[ ] real machine/software readback
[ ] docs/ledger/readback
```

A cross-surface issue cannot close because only one box is implemented.

## Verification

Minimum applicable gates:

```bash
bundle exec rake verify
pnpm openapi:check
pnpm test
pnpm typecheck
go test ./...                 # when backend/domain integration changes
scripts/pilot-gate.sh         # when owning gate/feature requires it
# TestUp real-host smoke when host semantics are part of DoD
# browser E2E with real Go/PostgreSQL for Project/Web gates
```

Never replace unavailable real-host/browser/database/machine evidence with a simulated green pass.
