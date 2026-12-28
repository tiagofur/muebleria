# Project Design Digital Thread

> **Estado:** CANÓNICO  
> **Fecha:** 2026-08-26  
> **ADR relacionado:** [`ADR-0003`](../adr/0003-project-owned-furniture-identity-and-versioned-design.md)  
> **Ámbito:** Sales → Projects → Design/SketchUp → Engineering → Production Release  
> **Invariante central:** **Project owns FurnitureInstance identity; quote, design and manufacturing are revisioned representations of that identity.**

---

## 1. Propósito

Este documento define el contrato arquitectónico para enlazar cotización, proyecto, diseño 3D, SketchUp y producción sin crear identidades paralelas ni depender de un archivo `.skp` como fuente de verdad empresarial.

Su objetivo es permitir de forma segura los dos flujos principales:

```text
Quote-first
Quote → Project Furniture → 3D Design → Reconciliation → Approval → Production Release

Design-first
3D Design → Project Furniture → Quote/Requote → Approval → Production Release
```

El mismo modelo debe seguir siendo válido para Proyectar 3D, SketchUp y futuros clientes 3D.

Este documento es normativo. Si un issue, PR, agente o implementación contradice una invariante aquí definida, debe cambiarse la implementación o modificarse explícitamente esta arquitectura mediante ADR; no se debe introducir una excepción local silenciosa.

---

## 2. Decisión principal

La identidad de un mueble físico pertenece al `Project` mediante `FurnitureInstance`.

```text
Project
 └── FurnitureInstance
      ├── commercial representation (QuoteRevision)
      ├── spatial/design representation (DesignRevision)
      └── manufacturing representation (resolved BOM / ProductionRelease)
```

Por tanto:

- `QuoteLine` **no** es la identidad de un mueble físico;
- `DesignRevisionItem` **no** es la identidad de un mueble físico;
- un grupo/componente de SketchUp **no** es la identidad de un mueble físico;
- `.skp` **no** es el Project;
- `Sketchup::Entity#persistent_id` **no** es un business identifier;
- `ProductionRelease` no crea una identidad distinta: libera una revisión exacta de las mismas unidades del proyecto.

La identidad empresarial estable es `FurnitureInstance.id` / `furnitureInstanceId`.

---

## 3. Invariantes obligatorias

### I1 — Project owns furniture identity

`FurnitureInstance` es una entidad de nivel Project. Debe poder existir aunque aún no tenga cotización, representación 3D o producción.

### I2 — Una unidad física, una identidad

Cada mueble físico que pueda diferir en posición, dimensiones, configuración o fabricación debe tener un `FurnitureInstance.id` distinto.

Una línea comercial con `quantity = 3` puede representar tres instancias físicas:

```text
QuoteLine QL-001 — Base Cabinet — qty 3
 ├── FurnitureInstance FI-001
 ├── FurnitureInstance FI-002
 └── FurnitureInstance FI-003
```

### I3 — QuoteRevision owns commercial truth

Una revisión de cotización describe precios, cantidades, opciones y snapshots comerciales. Una revisión aceptada no se modifica in-place.

### I4 — DesignRevision owns approved spatial/design truth

Una revisión publicada es un snapshot inmutable de la intención de diseño en un momento concreto. Cambios posteriores crean otra revisión.

### I5 — Granete owns manufacturing truth

SketchUp y Proyectar capturan intención. El dominio/backend resuelve BOM, componentes, herrajes, maquinado, validaciones y preflight.

### I6 — ProductionRelease pins exact revisions

Producción nunca consume `latest design`. Un `ProductionRelease` referencia exactamente la revisión de diseño y la revisión/fingerprint de manufactura que fueron aprobadas.

### I7 — Business identity is independent from SketchUp technical identity

`Sketchup::Entity#persistent_id` puede guardarse como locator técnico dentro de un modelo específico, pero nunca sustituye `furnitureInstanceId`.

### I8 — Copy creates identity

Copiar un mueble gestionado en SketchUp o Proyectar no puede dejar dos entidades con el mismo `furnitureInstanceId`. La copia debe recibir una nueva identidad de Project.

### I9 — Configuration changes preserve physical identity by default

Cambiar ancho, material, frente, herraje o posición no crea automáticamente un nuevo `FurnitureInstance`. Es la misma intención física evolucionando entre revisiones, salvo una acción explícita de reemplazo/split.

### I10 — Reconciliation detects; it does not silently mutate

La reconciliación compara revisiones y propone acciones. Nunca modifica silenciosamente una cotización aceptada ni una revisión de diseño publicada.

### I11 — Semantic scope controls manufacturing inclusion

Arquitectura, decoración, electrodomésticos o geometría libre pueden convivir dentro de un `.skp`. Sólo entidades semánticamente gestionadas por Granete entran al flujo productivo.

### I12 — Published revisions are immutable

Una `DesignRevision` publicada no se sobrescribe. Una nueva publicación crea una nueva revisión con `parentRevisionId`/base explícita.

### I13 — No binary-diff requirement

El versionado de `.skp` es por artefactos completos. No se requiere Git, merge binario ni delta de archivos `.skp`.

### I14 — No server-side SKP parsing as domain source

El servidor no debe necesitar abrir un `.skp` para conocer los muebles, parámetros o estado semántico de una revisión. La extensión publica un `manifest` estructurado.

---

## 4. Aggregate y relaciones canónicas

Modelo lógico:

```text
Project
├── FurnitureInstance
├── Quote
│   └── QuoteRevision
│       └── QuoteLine
│           └── QuoteLineFurnitureInstance (relation)
├── Design
│   └── DesignRevision
│       └── DesignRevisionItem
└── ProductionRelease
```

Los nombres físicos de tablas pueden adaptarse al storage actual, pero los conceptos y ownership no deben cambiar.

### No crear `ProjectFurniture`

El dominio ya define `FurnitureInstance` como una instancia real de proyecto. No introducir otra entidad con semántica equivalente (`ProjectFurniture`, `QuotedFurniture`, `SketchUpFurniture`, etc.). Si se necesita una proyección para UI, debe ser DTO/read model, no una segunda identidad.

---

## 5. FurnitureInstance

`FurnitureInstance` representa una unidad física pretendida dentro del Project.

Shape conceptual mínimo:

```ts
interface FurnitureInstance {
  id: string;
  projectId: string;
  furnitureDefinitionId?: string;

  origin: 'quote' | 'design' | 'manual' | 'import' | 'duplicate';
  originFurnitureInstanceId?: string;

  lifecycleStatus: 'active' | 'removed' | 'cancelled';

  createdAt: string;
  updatedAt: string;
}
```

### Qué NO debe contener como única verdad mutable

No usar `FurnitureInstance` como único lugar histórico para:

- precio de la cotización;
- posición aprobada;
- snapshot completo de parámetros de una revisión;
- BOM liberado;
- `productionStatus` monolítico.

Esos datos pertenecen a sus bounded contexts/revisiones.

### Estados derivados por contexto

No crear un megaestado:

```text
quoted → designed → manufacturing → assembled → installed
```

Cada contexto conserva su propio estado o lo deriva de relaciones:

- Sales: incluido/no incluido en `QuoteRevision`, accepted, pending requote;
- Design: pending placement, present, modified, removed;
- Production: released, piece execution, unit execution;
- Installation: scheduled, installed, punch, sign-off.

---

## 6. QuoteLine y materialización de unidades físicas

`QuoteLine.quantity` es una agrupación comercial; no equivale a una identidad física.

Se requiere una relación estable entre línea/revisión comercial e instancias físicas, conceptualmente:

```text
QuoteLineFurnitureInstance
- quoteRevisionId
- quoteLineId
- furnitureInstanceId
```

La implementación puede normalizar esta relación de otra manera si preserva exactamente las mismas invariantes.

### Materialization trigger

No es requisito arquitectónico que las instancias se creen en un único momento exacto. Sí es obligatorio que estén materializadas **antes de requerir trazabilidad individual**, por ejemplo antes de:

- colocar unidades distintas en un diseño;
- aceptar/liberar una cotización que debe conservar unidad física;
- generar un flujo productivo por unidad.

La función/servicio deberá ser idempotente y determinista respecto al estado comercial actual.

### Reducción de quantity

- En draft, instancias todavía no utilizadas pueden retirarse/cancelarse según reglas de dominio explícitas.
- Después de aceptación o si una instancia ya posee historia de diseño/producción, no reutilizar ni reciclar su ID.
- Cambios sobre una cotización aceptada generan nueva `QuoteRevision` (o futuro `ChangeOrder`).

### Implementación #386 (2026-09, DT-2)

La relación existe como tabla `quote_line_furniture_instances` con la
representación equivalente permitida por §4: **QuoteLine** se ancla hoy en
`project_items` (línea comercial persistida: module + quantity) y la
**aceptación** en `projects.status` (`accepted`/`produced`), sin crear un
modelo comercial paralelo. Reglas implementadas y probadas:

- `quantity=N` materializa N identidades únicas `origin='quote'` mediante un
  servicio idempotente de convergencia (advisory lock por línea); increase
  preserva identidades y agrega sólo el delta.
- Decrease en draft retira las unidades más nuevas con lifecycle terminal
  `cancelled` + unlink; las identidades nunca se borran ni se re-linkean.
  Historia durable: además de la aceptación (bloqueada), un hook explícito
  (`quoteLineInstanceDurableHistory`) es el punto de extensión donde #387+
  (DesignRevisionItem, revisiones aceptadas, producción) debe registrar
  referencias que impiden el retiro.
- Aceptada/producido es inmutable en tres capas: error tipado, policies RLS
  de INSERT/DELETE (`app_project_quote_mutable` + organización dueña) y FKs
  compuestas deferibles que hacen imposible el link cross-project y el
  borrado silencioso de una línea materializada.
- La unicidad instancia↔línea está acotada a la **representación comercial
  viva** (`state='current'` + índice unique parcial): NO es un invariante del
  Digital Thread sobre toda la historia. Cuando existan QuoteRevision reales,
  el mismo FurnitureInstance puede aparecer en revisiones sucesivas
  (Q1 aceptada Line A → FI-001 conservada como historia `superseded`;
  Q2 vigente Line B → FI-001 `current`) — suplantar un link marca historia,
  nunca borra una revisión aceptada.
- Cuando la familia revisionada de SalesQuote aterrice, añade su FK de
  revisión aquí y migra el ancla con autoridad explícita.

---

## 7. Design aggregate

`Design` representa un diseño lógico dentro de un `Project`, no un archivo SketchUp.

Ejemplos:

```text
Project PRJ-100
├── Design D-01 — Cocina principal
├── Design D-02 — Closet principal
└── Design D-03 — Cocina alternativa B
```

Shape conceptual:

```ts
interface Design {
  id: string;
  projectId: string;
  name: string;
  sourceQuoteRevisionId?: string;
  status: 'draft' | 'active' | 'archived';
  createdBy: string;
  createdAt: string;
}
```

`sourceQuoteRevisionId` expresa **provenance**: “este diseño nació desde esa revisión”. No crea ownership, no obliga igualdad permanente y no provoca cascade delete del Design si cambia la Quote.

### Client-agnostic

No nombrar la entidad `SketchUpProject` o `SketchUpDesign`. El mismo `Design` puede ser autorado por SketchUp, Proyectar 3D u otro cliente compatible.

---

## 8. DesignRevision

Una revisión publicada es un snapshot inmutable del diseño.

```ts
interface DesignRevision {
  id: string;
  designId: string;
  revisionNumber: number;
  parentRevisionId?: string;
  sourceType: 'sketchup' | 'proyectar' | 'import' | 'system';
  status: 'published' | 'approved' | 'superseded';
  createdBy: string;
  createdAt: string;
}
```

### Working copy vs published revision

La working copy puede vivir en el cliente/archivo en edición. No debe confundirse con una revisión publicada.

```text
Published R7
   ↓ open/edit
Working Copy (baseRevisionId = R7)
   ↓ publish
Published R8 (parentRevisionId = R7)
```

Nunca:

```text
Published R7 → overwrite R7
```

### Revision numbers

Los números visibles (`R1`, `R2`, ...) son secuenciales dentro de `Design`. La identidad técnica sigue siendo `designRevisionId`.

---

## 9. DesignRevisionItem

Cada revisión publicada debe indexar un snapshot semántico por mueble.

Shape conceptual:

```ts
interface DesignRevisionItem {
  designRevisionId: string;
  furnitureInstanceId: string;
  furnitureDefinitionId?: string;
  definitionVersion?: string;

  parameters: Record<string, string | number | boolean>;
  materialChoices: Record<string, string>;

  transform: {
    translationMm: [number, number, number];
    rotationDeg?: [number, number, number];
  };

  roomId?: string;

  semanticFingerprint?: string;
  commercialFingerprint?: string;
  manufacturingFingerprint?: string;
  spatialFingerprint?: string;

  clientEntityLocator?: {
    kind: 'sketchup_persistent_id' | 'proyectar_entity_id';
    value: string;
  };
}
```

Los fingerprints pueden introducirse incrementalmente; su existencia conceptual debe preservarse para evitar diseñar reconciliation alrededor de comparaciones de JSON ad hoc.

---

## 10. Artefactos de DesignRevision

Una revisión publicada puede poseer artefactos externos:

```text
projects/{projectId}/designs/{designId}/revisions/{designRevisionId}/
  model.skp
  manifest.json
  preview.webp
```

Posteriormente pueden añadirse escenas, renders, PDF u otros derivados.

### Storage rule

- Metadata relacional: DB.
- Archivos pesados/binarios: object/file storage.
- No almacenar `.skp` como blob principal dentro de PostgreSQL salvo decisión futura respaldada por ADR.

### Integrity

Guardar al menos:

- storage key;
- content type;
- size;
- SHA-256;
- SketchUp/client version cuando aplique;
- plugin/app version;
- uploader;
- timestamp.

### Health post-publicación (#640)

La metadata prueba que una revisión fue publicada; no prueba que los bytes
referenciados sigan existiendo o coincidiendo. El read model de artefactos
expone salud autoritativa observada del storage en el momento del request:

```text
health:
  status: available | missing | integrity_mismatch
  checked_at: <observación>
```

- `available` exige bytes existentes cuyo size y SHA-256 coincidan con la
  metadata persistida (formato canónico único `sha256-<64 hex lowercase>`).
  Nunca se deriva de la presencia de la fila.
- `missing`: la metadata existe pero los bytes no se encuentran.
- `integrity_mismatch`: los bytes existen pero difieren en size y/o digest,
  o el digest persistido no es canónico (fail-closed, sin reinterpretación).

Reglas duras:

- La autorización de lectura firmada fail-closed: `missing` responde
  `ARTIFACT_MISSING` (409) y `integrity_mismatch` responde
  `ARTIFACT_INTEGRITY_MISMATCH` (409); jamás se emite grant para un artefacto
  no verificado. La verificación corre DESPUÉS de resolver la revisión bajo
  el tenant del llamador: un caller cruzado nunca aprende el estado de los
  bytes.
- El grant de un artefacto de diseño fija la organización propietaria, el
  tamaño y el digest publicados. El GET vuelve a verificar esos pins sobre el
  mismo descriptor de archivo que entrega; un bearer de sesión sin grant no
  es una credencial válida para `/api/design-artifacts/{key}`. Un cambio o
  borrado posterior al minteo termina en 404 neutral y nunca sirve bytes no
  verificados.
- Verificar salud nunca muta la revisión ni la metadata (inmutabilidad I4);
  no existe un segundo store de salud ni caching persistido.
- Costo: una pasada de streaming SHA-256 por artefacto por request, con
  short-circuit por size; aceptable para los tamaños DEMO actuales
  (manifest ≤1 MiB, preview ≤16 MiB, model ≤256 MiB). No debilitar identidad
  exacta, aislamiento tenant ni digest para acelerar.
- La UI nunca colapsa estados de salud en "sin artefactos": disponible,
  missing, integrity_mismatch, cargando y fallo del request son estados
  distintos; la recuperación nombra publicar una nueva revisión (la revisión
  publicada es inmutable y no se repara in-place).

La metadata se resuelve primero bajo RLS y recién entonces la salud usa
`DesignRevisionArtifact.organization_id` como partición física. Por eso un
partner explícitamente autorizado observa la misma verdad del artefacto que
el owner, mientras un caller no autorizado recibe 404 sin oracle de salud.

---

## 11. Manifest contract

El cliente de autoría publica un `manifest` estructurado junto al artefacto 3D.

Ejemplo mínimo:

```json
{
  "schemaVersion": 1,
  "projectId": "PRJ-100",
  "designId": "D-01",
  "baseRevisionId": "DR-007",
  "sourceType": "sketchup",
  "items": [
    {
      "furnitureInstanceId": "FI-001",
      "furnitureDefinitionId": "kitchen-base-standard",
      "parameters": {
        "widthMm": 600,
        "heightMm": 720,
        "depthMm": 560
      },
      "materialChoices": {
        "CARCASS": "MAT-WHITE-18"
      },
      "transform": {
        "translationMm": [0, 0, 0],
        "rotationDeg": [0, 0, 0]
      }
    }
  ]
}
```

### Validation authority

El backend debe validar:

- project/design ownership;
- permisos;
- `baseRevisionId`/concurrency;
- `FurnitureInstance` pertenece al Project;
- referencias de catálogo/definition/materials;
- parámetros según contrato vigente;
- IDs duplicados;
- schema version;
- hashes/artefactos.

Un manifest válido no convierte SketchUp en manufacturing truth. El servidor/dominio sigue resolviendo el resultado industrial.

### Schema versioning

`schemaVersion` existe desde v1. Cambios incompatibles deben tener migración explícita o rechazo fail-closed.

---

## 12. Binding de modelo SketchUp

El modelo SketchUp conectado a Granete debe almacenar metadata de binding a nivel modelo:

```text
Dictionary: com.granete.project

projectId
 designId
 baseRevisionId
 schemaVersion
```

Implementación #388 (2026-09, DT-4): el binding se persiste como un único
envelope JSON versionado (`granete.project-binding.v1`) dentro del
dictionary `com.granete.project`, atómico en write/read, que sobrevive
save/close/reopen y copias del archivo — nunca depende de filename, path ni
`model.guid`.

Cada mueble Nivel 1 debe conservar:

```text
Dictionary: com.granete.sketchup_extension

kind = furnitureInstance
furnitureInstanceId
furnitureDefinitionId
parameters / authoring metadata required by current contract
```

### Validación autoritativa del binding

Antes de considerar un modelo conectado, el cliente llama a:

```http
POST /api/projects/{projectId}/designs/{designId}/binding:validate
{ "client_schema_version": 1, "base_revision_id": "<stored | null>" }
```

El backend responde con el contexto exacto (organization/project/design
summaries, working copy base autoritativo, capabilities derivadas de los
mismos permisos que working-copy/publish) y con estados servidor
`valid | design_archived`. Proyecto/diseño/revision inexistentes, cross-org
o cross-project responden 404 uniforme e indistinguible (RLS + match de
project). El cliente deriva `stale_base` comparando su base guardada contra
la autoritativa, `incompatible` cuando el `schema_version` del servidor
excede el que entiende, y `unauthenticated`/`unauthorized` de errores
tipados 401/403. Ninguna metadata de modelo se escribe antes de que la
validación tenga éxito; un rebind explícito conserva el binding anterior
hasta que el nuevo valide.

El token de la extensión SketchUp accede sólo a este endpoint de validación
(POST stateless allowlisted), a `GET /api/projects` y a
`GET /api/projects/{id}/designs` para el picker — sin abrir el resto de la
superficie de proyectos al credential de extensión.

### `instanceRef` compatibility

El `instanceRef` ya usado por el contrato de SketchUp debe converger semánticamente con la identidad estable de `FurnitureInstance`. No crear dos IDs permanentes para el mismo concepto. Durante migración, si ambos campos existen, debe documentarse explícitamente cuál es alias/legacy y cuál es autoridad.

Implementación #388: `instanceRef` y `project_ref` quedan documentados como
alias/locators locales de compatibilidad — nunca identidad de servidor. El
lado lectura ya espera `furnitureInstanceId`/`projectId`/`designId` en la
metadata de cada mueble; implementación #389: el lado escritura escribe
exactamente el `furnitureInstanceId` entregado por el backend (autoridad) y
`instanceRef` aliasa el MISMO valor — locator técnico de compatibilidad,
nunca una segunda identidad de negocio.

### Persistent ID

`Sketchup::Entity#persistent_id` se utiliza sólo para volver a localizar una entidad dentro de un modelo. Debe poder regenerarse/reasociarse sin cambiar `furnitureInstanceId`.

---

## 13. Project Furniture panel en SketchUp

Cuando un Design está conectado a un Project, la extensión necesita dos fuentes claramente distintas:

```text
Project Furniture
- unidades ya existentes en el Project
- quoted / pending placement / placed / modified

Catalog / Library
- FurnitureDefinition reutilizable
- al insertar crea una nueva FurnitureInstance de Project
```

Ejemplo:

```text
Proyecto: Cocina García

Pendientes de colocar (2)

FI-001 · Gabinete 1 puerta · 600 × 720 × 560
[Colocar]

FI-002 · Cajonero 3 cajones · 600 × 720 × 560
[Colocar]
```

### Place existing

`Place` materializa una `FurnitureInstance` existente. No crea otro business object.

Implementación #389 (2026-09, DT-5): el panel "Muebles del proyecto" es una
fuente separada del Catálogo; su proyecto proviene siempre del binding #388.
La lista `GET /api/projects/{projectId}/furniture-instances` incluye el
bloque de presentación server-computed `display` (nombre del módulo y
dimensiones que priorizan los `custom_dims` de la quote line actual sobre los
defaults del módulo) — presentación only, jamás identidad. pending/placed se
deriva por `furnitureInstanceId` contra el DesignWorkingCopy actual (qty > 1
permanece N unidades individuales). `Place` revalida el binding primero
(stale/archived fallan loud), resuelve la composición server-side (una
resolución rechazada aborta — nunca geometría local adivinada), materializa
la jerarquía nativa #415 estampando el `furnitureInstanceId` entregado por el
backend (`instanceRef` aliasa el mismo valor como locator de compatibilidad;
`persistent_id` viaja como `technical_client_locator` separado), y sincroniza
el working copy con merge (GET → merge by id → PUT completo: los demás items
sobreviven). Un fallo del backend revierte la inserción local y falla loud;
ya colocada hace focus del root existente; roots duplicados bloquean (preview
#391) sin crear identidad. El credential de extensión recibe exactamente GET
furniture-instances, GET working-copy y su única superficie PUT
(working-copy); la creación de unidades (POST, #390) sigue denegada.

Frontera de escritura (#810): TODO PUT del working copy exige la precondición
canónica `expected_working_version` — el token `workingVersion` (el
`updated_at` del WorkingCopy tal como lo devolvió la última lectura
autoritativa del writer) — validada bajo el lock autoritativo del servidor.
Un token stale recibe 409 tipado `VERSION_CONFLICT` sin sobrescribir el
estado más nuevo; omitirlo recibe 428 `PRECONDITION_REQUIRED`. La operación
explícita "Sincronizar diseño" construye el estado deseado desde
`WorkingCopy del servidor + dirty local intent` (adds de raíces locales,
updates sólo de ítems con bandera `authoringDirty` persistida o transform
distinto, removes conscientes de ítems `missing_local`), escribe por esa
frontera y sólo reporta éxito tras readback autoritativo; una respuesta
perdida que se reintenta converge cuando el servidor ya iguala la intención
(ver `sketchup-host-reconciliation.md` §6bis). Quitar un ítem del Design NUNCA
toca la FurnitureInstance del Project.

### Insert from catalog

Con un Project conectado, la selección/búsqueda de una definición y su preview siguen siendo **transitorios**. No crear una unidad física sólo porque el usuario abrió una tarjeta o está moviendo una preview.

Flujo canónico:

```text
FurnitureDefinition selected/configured
        ↓
transient resolved placement preview
        ↓
user commits placement with click
        ↓
create exactly one FurnitureInstance in Project (#390)
        ↓
server returns furnitureInstanceId
        ↓
finalize managed semantic furniture + working-copy intent
```

La preview puede mostrar geometría resuelta y usar inferencias/snaps sin poseer todavía identidad empresarial. Antes de quedar como objeto gestionado/productivo, el commit debe obtener identidad autoritativa.

La creación en commit debe ser idempotente y definir cleanup/retry/orphan handling. Un fallo remoto no puede dejar un mueble que parezca válido con un ID local/falso.

En la primera implementación connected/online, no permitir instancias productivas locales sin identidad autoritativa. Offline creation requerirá un contrato propio de IDs/sync y queda fuera del MVP.

### Inner edits of one furniture (#1863)

`inner_edits` on `design_working_items` and `design_revision_items` (migration
000207) keeps only what the designer edited inside one furniture: occurrences
of movable internals and manual hardware placements. Everything else follows
the definition; a null coordinate follows it on that axis, and an empty
occurrence list means every occurrence was removed.

- **Absent keeps:** a writer that omits the field (a web save) keeps the stored
  edits. `{}` clears them. A furniture that changes definition starts without
  edits, because they name parts of one definition.
- **Never lost silently:** publish freezes them, reset restores them from the
  revision, and dropping the item keeps them in the #977 recovery snapshot. A
  malformed set is rejected with 400 and never replaces the stored one.
- **Delivery 1 (implemented):** persistence and contract.
- **Delivery 2 (implemented):** the release cut list, hardware and machining, the
  design projection and the quotes resolve the furniture WITH its edits
  (`engine/inner_edits.go`, the Go mirror of the plugin's `AuthoringEdits`;
  parity in `contracts/designInnerEdits.contract.json`). An added part is cut,
  drilled and charged with the hardware it carries; a removed one is not. An
  edit the definition can no longer carry blocks the release naming its code
  and the furniture; it is never dropped.
- **Sold edits:** each quote revision freezes them in its commercial snapshot
  (`units[].pricingContext.innerEdits`), so requotes, price refreshes and the
  live estimate price the same furniture.
- **Quote vs. design** (owner decision, 2026-12-25): `innerEdits.parts.*` and
  `innerEdits.hardware.*` are commercial and ask for a requote;
  `innerEdits.layout` (something moved) is manufacturing only and changes the
  manufacturing fingerprint. `innerEdits.unresolved` means the two sides could
  not be compared and counts as commercial.
- **Delivery 3 (implemented, plugin 0.1.160):** the plugin sends the set
  (`connection/inner_edits_contract.rb` is the one mapping) and draws it again
  on restore, placement, preview and copies; the #1864 publish block is gone.
  - Unsynchronized local edits replace the server's, including «none» (#810
    rule C). Otherwise the server's stand; the one exception is a set the
    server never received (edited with an older plugin), which is stated on the
    next sync or publish while the definition is still the same.
  - An edited furniture is never drawn plain: without the server's answer
    nothing is placed.
  - The web lists the edited furniture and what was edited, in the working copy
    and in each revision. It is read-only: editing them there is out of scope.

### Typed parameters in the price (#1884)

A furniture is charged for the pieces its typed parameters make the workshop
cut. `engine.ComposePricedModule` applies component and agregado quantity and
condition before pricing, with the same evaluation as the release unit, so the
projection, design Q1, requote, price refresh and live price share one result.

- **One count:** a quantity parameter owns how many parts there are; inner edits
  place them. A shelf present in both is charged once, as it is cut.
- **Live price:** each line takes the parameters its latest quote revision sold,
  so an unquoted design change does not move it. A line without a design uses
  the definition's defaults.
- **Fails closed:** an unknown or invalid value names the furniture and the
  parameter (`UnitParametersError`; the projection issue is
  `working_item_parameters_not_priceable:<message>`). Published revisions keep
  their frozen price.
- **Web:** with a session, every project price is the server's: the list and the
  detail read the frozen revision, and Inicio, Producción, the presentation and
  read-only Proyectar use the frozen one or `POST /projects/{id}/calculate`.
  Without an answer they show no price, and Inicio says how many projects its
  monthly total is missing. The local total, which prices the defaults, is only
  for guest mode and for the line estimate while editing in Proyectar. The A/B
  option comparison is computed locally too, and is refused when its side A is
  not the server's price.

### Design authoring defaults and overrides

La working copy puede poseer defaults de autoría del **Design** para acelerar trabajo repetitivo, por ejemplo roles de material y elecciones de herrajes explícitamente soportadas por las definiciones.

Conceptualmente:

```text
Design working copy
├── authoringDefaults
│   ├── material choices
│   ├── hardware choices
│   └── explicitly defaultable parameters
└── items
    ├── inherited/default-backed intent
    └── explicit furniture overrides
```

Reglas:

- el scope es Design, no una variable de sesión del HtmlDialog;
- no se presenta como Project-wide truth porque un Project puede tener diseños alternativos;
- el estado inherited/override es explícito, no inferido comparando valores iguales;
- cambiar el default no muta silenciosamente los items existentes;
- aplicar un nuevo default a items existentes es un comando explícito/batch (#471/#784);
- cada `DesignRevisionItem` publicada conserva los valores efectivos necesarios para interpretación histórica exacta;
- una revisión puede snapshotear también los defaults de autoría para continuidad de edición, pero manufacturing/release nunca re-resuelve un item histórico contra defaults actuales;
- published revisions siguen inmutables.

La UX canónica vive en `sketchup-designer-workflow.md` y #784.

### Implementación #784 (2026-09, backend contract)

El contrato backend ratificado (OWNER DECISIONS 2026-09-28) persiste el modelo así:

```text
design_working_copies.authoring_defaults      = {"materialChoices": {role: materialId}}  (durable, Design-scoped)
design_working_items.material_choice_modes    = {role: design | override}  (linaje client-authorable, verbatim)
design_revisions.authoring_defaults_snapshot  = freeze del momento de publicar
design_revision_items.material_choice_modes   = freeze por item
```

Semántica ratificada (obligatoria; renegociar exige nueva decisión del owner):

- **`mode=design` es linaje, NO un puntero vivo.** El item conserva su `material_choices` materializado; cambiar un default del Design NO reescribe items ni dispara resolves ocultos. Sólo el rollout explícito (#471) o el reset materializan el valor nuevo.
- **`material_choice_modes` es una dimensión SEPARADA de `material_choice_sources`** (proveniencia comercial/autoral: authored/quoted/unresolved). Sources conserva su significado; jamás se usa para los badges Diseño/Personalizado.
- **La igualdad nunca infiere herencia.** Sólo decide "al día vs detrás" DESPUÉS de que el mode persistido demostró el linaje: `needsRollout = mode=design AND applied != default vigente` (override ⇒ siempre false). Los items existentes migran conservadoramente a `override` (backfill 000138); los ítems de revisiones pre-#784 leen modes NULL ⇒ override conservador — el pasado inmutable jamás se backfillea.
- **Go/domain es la única autoridad de composición.** La proyección server-side (`GET …/working-copy/material-provenance`: mode / applied / designDefault / needsRollout + conteos por rol) alimenta badges e impact review; ningún cliente (SketchUp/React) recalcula la herencia por su cuenta. La categoría "unsupported" depende de capabilities de catálogo y se une aparte, sin adivinar.
- Paridad canónica por item: `keys(material_choice_modes) == keys(material_choices)` — toda elección está materializada y todo rol materializado declara linaje. Un statement parcial de linaje rechaza con 400. La ausencia total (writer legacy) NO colapsa a override: un item existente conserva el linaje persistido cuando el valor no cambió; sólo un valor explícitamente cambiado por un writer legacy se convierte en override (la igualdad detecta el cambio de valor, jamás infiere linaje); roles nuevos y items nuevos parten como override.
- **Frontera de composición efectiva (explícito):** este contrato backend entrega **persistencia + proyección Go** (defaults durables, modes, needsRollout, conteos). La **composición efectiva definition-aware** (`override || Design default || compatibilidad de FurnitureDefinition → intención efectiva autorizada`) NO está implementada en este slice y es un **follow-up backend/domain requerido antes de #784 R4 (herencia en inserción)**. Ningún cliente (SketchUp/React) puede implementarla localmente — el plugin no puede inventarla en `defaultMaterialChoices(def)`.
- Tres valores distintos por rol, sin colapsarse: **valor aplicado/materializado** (lo que el mueble lleva hoy), **default vigente del Design** (a qué se rueda) y **needsRollout** (drift proyectado para el impact review).

---

## 14. Duplicate identity handling

Copiar una entidad gestionada puede duplicar también su attribute dictionary. Por tanto la extensión debe detectar duplicados de `furnitureInstanceId`.

Caso:

```text
Before:
FI-001

User copy/paste:
FI-001
FI-001   ← invalid steady state
```

Resolución esperada:

```text
FI-001
FI-009   ← new FurnitureInstance
origin = duplicate
originFurnitureInstanceId = FI-001
```

### Reglas

- nunca dejar dos muebles activos distintos con el mismo `furnitureInstanceId`;
- no usar posición o definition+dimensions como identidad;
- creación de la nueva identidad debe ser auditable;
- si falla la creación remota, el plugin debe mostrar estado explícito y bloquear publish/release de identidad ambigua.

---

## 15. Reconciliation Engine

La reconciliación compara una `QuoteRevision` y una `DesignRevision` por `furnitureInstanceId`.

Contrato conceptual inicial:

```ts
type ReconciliationStatus =
  | 'synced'
  | 'quoted_not_modeled'
  | 'modeled_not_quoted'
  | 'modified'
  | 'removed'
  | 'conflict';
```

Evolución esperada de `modified`:

```text
commercially_changed
manufacturing_changed
spatially_changed
```

Implementado en #394 / DT-10 como grupos de impacto NO exclusivos por instancia
(`commercial`, `manufacturing`, `spatial`): un mismo cambio puede ser comercial y
de manufactura a la vez (p. ej. ancho 600→650). La clasificación consume el
`ReconciliationResult` exacto de #393 — nunca recompara snapshots — mediante una
política central y testeada por contrato
(`contracts/reconciliationImpact.json`); `requiresRequote` se deriva
estrictamente de impactos comerciales y `conflict` bloquea el requote
(fail-closed). El impacto espacial sólo se clasifica cuando AMBOS snapshots
llevan evidencia espacial explícita; la ausencia de transform en la
cotización nunca se inventa como diferencia.

### Reglas

- comparar snapshots/revisiones, no estado mutable “actual” sin revision ID;
- devolver diferencias estructuradas y accionables;
- no modificar ninguna revisión automáticamente;
- una diferencia espacial pura no debe forzar requote si no afecta verdad comercial/manufactura;
- un cambio que invalida BOM/release debe ser marcado como manufacturing change/stale;
- una instancia modelada que no está cotizada debe aparecer como pending quote;
- una instancia cotizada pero no modelada debe aparecer como pending placement.

### Fingerprints

Diseñar tres categorías, aunque se implementen gradualmente:

- `commercialFingerprint`: propiedades que afectan precio/alcance comercial;
- `manufacturingFingerprint`: resolved parts/materials/hardware/machining;
- `spatialFingerprint`: transform/room/posición y otros datos puramente espaciales.

No usar un único hash opaco para decidir todos los tipos de cambio si el usuario necesita acciones diferentes.

---

## 16. QuoteRevision después de cambios de diseño

Una `QuoteRevision` aceptada es histórica e inmutable.

```text
Accepted Quote R4
      ↓
Design changes FI-002 width 600 → 650
      ↓
Reconciliation: commercial/manufacturing change
      ↓
Create Quote R5 (or future ChangeOrder)
```

No se permite:

```text
accepted R4 → silently mutate R4
```

`ChangeOrder` queda como evolución de producto; el MVP puede utilizar una nueva `QuoteRevision` mientras preserve historial y aceptación.

---

## 16A. Autoridad comercial única: QuoteRevision (#642)

> Decisión canónica: la `QuoteRevision` exacta es la **única autoridad comercial**
> — estado comercial, totales, historial de cotización visible al cliente, PDF,
> XLSX y acciones comerciales de UI.

Cada `QuoteRevision` lleva un **snapshot comercial inmutable** server-owned
(`granete.quote-commercial-snapshot.v1`, capturado en el mismo comando atómico de
creación) que congela exactamente lo que los documentos y la UI comercial
necesitan reproducir sin consultar NADA mutable:

```text
moneda · identidad comercial de cliente {id, nombre} · identidad comercial de obra {id, nombre}
breakdown autoritativo calculado UNA vez (materialsCost, edgeTotal, hardwareTotal,
directCost, laborModular, laborFixedCost, marginFactor, salePrice)
líneas comerciales congeladas {quoteLineId, quantity, furnitureInstanceIds,
amounts {materialsCost, edgeTotal, hardwareTotal, directCost, laborModular,
salePrice}} · descriptores congelados por unidad física {furnitureInstanceId,
quoteLineId, moduleCode, moduleName, opciones {groupCode, groupLabel, choiceId,
choiceLabel}} · capturedAt
```

Cada unidad congela además el contexto interno necesario para una re-cotización
exacta: `measurePresetId`, modo/base efectiva, pin estructural y retornos de
zócalo derivados del layout. Las opciones heredadas a nivel de obra se aplanan
como opciones efectivas por unidad. R1 sólo puede superponer dimensiones y
materiales autorizados sobre ese contexto; nunca se infiere un preset desde la
geometría ni se releen `project_items`/`kitchen_layout` mutables como historia.
Un pin estructural `nil`/live se materializa como la revisión efectiva al crear
Q1; los módulos fijos congelan evidencia explícita de independencia estructural.
Snapshots anteriores sin este contexto siguen siendo legibles, pero fallan
cerrado al re-cotizar con una recuperación accionable.

Timestamps de lifecycle **reales** (`published_at`, `accepted_at`) los fijan los
comandos de transición; `created_at`/`updated_at` nunca los sustituyen.

Reglas duras:

1. **Sin dependencia mutable**: reproducir una revisión publicada/aceptada no
   consulta `Project` mutable, nombres/precios de catálogo actuales, settings,
   `priceSnapshot` legacy, ni cálculo vivo de precios. El snapshot congela el
   OUTPUT del motor de precios existente calculado una vez en la creación
   (estrategia "authoritative calculated amounts": el motor puede evolucionar sin
   reescribir historia).
2. **Clasificación de legado**:
   - `Project.status` queda sólo para workflow operativo/legacy del proyecto; ya
     NO define estado comercial de cotización.
   - `QuoteRevision.accepted ≠ Project.status accepted`: aceptar una revisión
     NO escribe ni sincroniza `Project.status`, y un `Project.status=accepted`
     legado NO constituye aceptación comercial. La cadena de autoridad es:
     aceptación comercial → `QuoteRevision`; aprobación de diseño →
     `DesignRevision` exacta + `QuoteRevision` compatible; autoridad de
     fabricación → `ProductionRelease(QN, RN)`. `Project.status` no participa
     en esa cadena.
   - `priceSnapshot` (`quote_snapshots`) queda explícitamente
     `compatibility-only`; nunca es autoridad histórica.
3. **Fail-closed**: revisión publicada/aceptada sin snapshot comercial requerido
   → error tipado accionable (re-cotizar); JAMÁS recalcular desde
   Project/catálogo/settings actuales. Publicar un draft legacy sin snapshot
   falla cerrado (backstop en trigger DB).
4. **Inmutabilidad**: el snapshot, `published_at` y `accepted_at` son inmutables
   una vez escritos (trigger DB + grants); cambio comercial = nueva revisión.
   `quoteLineId` conserva la agrupación comercial aunque dos líneas tengan la
   misma presentación; `quantity` es explícita y debe coincidir con las unidades
   físicas activas de esa línea. Los montos por línea son autoridad congelada y
   su suma debe reconciliar exactamente con el breakdown global (más el labor
   fijo, que se aplica una sola vez a nivel snapshot).
5. **Costos**: el read model del snapshot aplica la misma redacción de costos
   (`RedactQuoteBreakdown`) que el resto de la plataforma para actores sin
   permiso de costos. El `salePrice` global es comercial y permanece, pero
   TODOS los montos de línea —incluido su `salePrice`— se proyectan a cero: si
   se conservaran las ventas de línea, `salePrice global - suma de líneas`
   revelaría el labor fijo oculto. La agrupación, cantidad, descriptores y total
   comercial exacto siguen disponibles.
6. Campos no inventados: sin impuestos (no existen en el modelo runtime) y sin
   descuentos congelados adicionales (los tiers TS no tienen fuente persistida;
   el breakdown congelado ES el monto autoritativo).
7. **Presentación determinista**: módulo, grupo y opción requieren un descriptor
   customer-facing real al capturar. Un label ausente falla de forma tipada y
   accionable; nunca se muestra un UUID como fallback. Las opciones se ordenan
   por `groupCode` + `choiceId` antes de persistir.
8. **Upgrade honesto**: revisiones legacy draft/published/accepted permanecen
   con snapshot y timestamps NULL, identidad y status intactos. Sólo una nueva
   revisión puede nacer con autoridad v1; no existe backfill inventado.

Inventario de consumidores runtime (Slice 2):

| Consumer | Estado |
|---|---|
| Detalle de Cotizaciones: identidad, estado, totales y Enviar/Aceptar | Migrado: QuoteRevision aceptada o última exacta; lifecycle exacto |
| Detalle de Cotizaciones: muebles, líneas y medidas congeladas (#642) | Migrado: renderiza líneas/unidades del snapshot y parámetros congelados de QuoteRevision exacta; sin fallback a `project.items` mutable; desglosa unidades físicas (`quantity > 1`); badges `Q{N} · Solo lectura` |
| Chrome de avance a producción en Cotizaciones (`Abrir en Producción`, export de producción F041) | Migrado a autoridad de fabricación: `resolveChromePrimary`/`productionExportOk` se habilitan por `releaseAuthorityOf(project)` canónico (el ProductionRelease exacto que resolvió el server). Una QuoteRevision aceptada es condición para CREAR el release, nunca un sustituto de tenerlo. Los statuses accepted/produced quedan compatibility-only para obras pre-DT (sin revisiones de cotización del Digital Thread) y nunca autorizan producción en una obra moderna; `Marcar producida` permanece ligado al lifecycle literal del proyecto |
| Lista de Cotizaciones y `projectEstimates` | Migrado en #664 (#642 / 2A): el Shell carga UN batch `GET /projects/commercial-summaries` por scope de sesión/organización; cada tarjeta consume la QuoteRevision exacta (badge, filtros, total, cantidad activa). Un snapshot válido congela identidad (nombre de obra, cliente, moneda); `commercialActivityAt` es un evento real de la revisión o null; error de request ≠ `none`; sin fallback a `projectEstimates`/`project.items`/`Project.updatedAt`. La ordenación de la pantalla sigue siendo la del workspace de proyectos (el endpoint ordena determinista, no por actividad comercial) |
| Dashboard Inicio — tarjetas recientes (`dashboardRecent`) | Migrado (#642 / 2C): las tarjetas de «Cotizaciones recientes» consumen el MISMO batch `commercial-summaries` de la lista (badge `Q{n} · estado`, identidad congelada, total exacto con moneda, `commercialActivityAt`); importe oculto ≠ cero, legacy «No disponible», error de batch ≠ «Sin cotización»; sin fallback a `Project.status`/`priceSnapshot`/estimación viva/`Project.updatedAt`. La navegación abre el detalle del proyecto; la ordenación sigue siendo la del workspace |
| Dashboard Inicio — métricas (`dashboardStats` `monthlyQuotedTotal`, `dashboardOwnerBreakdown`, funnel) | Pendiente: siguen sumando estimados legacy (`projectEstimates`/`priceSnapshot`) sobre `Project.status`+`Project.updatedAt`. Una mejora fiable requiere un read model fechado por el evento real de la revisión y una política de agregación de monedas; no relabel silencioso |
| Operaciones/Producción (`ProductionQueue`, workspace) | Pendiente: separar aceptación comercial de etapa operativa |
| Costing/version history | Pendiente: clasificar autoridad comercial vs. costo operativo |
| PDF comercial (cliente) | Migrado (#642 / 3): un único modelo de export `ExactCommercialQuoteExportModel` derivado exclusivamente de `QuoteRevision + commercialSnapshot` alimenta los renderers PDF y XLSX (`@granete/excel`). El PDF identifica la revisión exacta (`Cotización Q{n}`, título/metadata/estado), usa identidad congelada (obra/cliente/moneda del snapshot), fecha real de lifecycle (`acceptedAt → publishedAt → createdAt`), líneas/unidades exactas y total de venta congelado. Filename `Cotizacion-{obra}-{cliente}-Q{n}-{variante}.pdf` |
| XLSX comercial (cliente) | Migrado (#642 / 3): mismo modelo exacto que el PDF; el workbook reproduce la misma Q{n} (identidad congelada, líneas con cantidad/medidas/opciones por unidad, precio de línea sólo si la política de visibilidad lo autoriza, total congelado). Filename `Cotizacion-{obra}-{cliente}-Q{n}.xlsx`. El stack de costos interno (materiales/cantos/herrajes/MO/costo directo/margen) ya NO se escribe en el documento de cliente — nunca, ni para roles con visibilidad de costos |
| Export handlers (`useExportHandlers`) y botones del detalle | Migrado (#642 / 3): cada acción comercial recibe un `quoteRevisionId` EXACTO elegido en el menú "Comercial" del detalle (una sección `Q{n} · {estado}` por revisión, más nueva primero; reutiliza la lista ya cacheada de `listProjectQuoteRevisions`, sin query nueva) y resuelve fail-closed por estado (id desconocido / legacy sin snapshot / montos minoristas withhold por organización) con mensaje accionable; sin fallback a `Project`/`project.items`/`priceSnapshot`/catálogo vivo. El GATE de habilitación es el snapshot congelado de la revisión (`lines.length > 0`), NUNCA `Project.items`: una revisión con líneas sigue exportable aunque la obra editable se vacíe después. Sin revisiones exactas (sesión guest/local) no se ofrecen botones |
| Montos minoristas por organización (#642 / 3) | Migrado: `ListQuoteRevisionsByProject` aplica la MISMA política org que los commercial summaries — owner y sales organization leen el snapshot completo; una organización que sólo fabrica recibe identidad/líneas/unidades congeladas con los montos minoristas (`breakdown.salePrice` y `amounts.salePrice` por línea) CEROS y el flag `commercialAmountsWithheld: true`. El detalle muestra ausencia honesta ("No disponible para tu organización", nunca $0) y el export comercial falla cerrado — el precio de venta jamás cruza el wire hacia la fábrica |

### 16B. Proyección comercial no vinculante del Design (#677, primera entrega)

`GET /projects/{projectId}/designs/{designId}/commercial-projection` calcula una
	estimación sobre la `DesignWorkingCopy` exacta dentro de una transacción tenant
	`REPEATABLE READ`, conservando el acceso de lectura multi-organización. Reutiliza
`CalcProjectBreakdown`; SketchUp y Web sólo consumen el contrato generado
`granete.commercial-projection.v1` y nunca recalculan importes.

La respuesta identifica versión/huella del working copy, catálogo e input de
pricing, y compara contra la revisión aceptada (o la más nueva si no existe una
aceptada), conservando además la referencia publicada más reciente. Es
read-only: no crea ni modifica `QuoteRevision`. Datos incompletos y permisos
redactados se representan como ausencia explícita, nunca como cero inventado.

La etiqueta `current` exige dos pruebas a la vez: la huella exacta devuelta por
el backend y una generación local del mismo Project/Design sin cambios
pendientes. Esa generación se persiste en metadata del modelo SketchUp, no en
el ciclo de vida del HtmlDialog. Una sincronización parcial conserva cualquier
otro cambio local pendiente; sólo una sincronización completa comprobada puede
limpiarlo. La lectura toma la generación antes y después del request y descarta
el resultado si el modelo cambió durante el cálculo.
La ausencia del registro o del contexto se conserva como coincidencia no
confirmada: vincular Project/Design/baseRevision no demuestra igualdad del
contenido. Una sincronización parcial tampoco inicializa esa prueba; una
sincronización completa comprobada sí la persiste y permite lecturas posteriores
sin bloquearlas. Mientras el runtime compartido esté en `resolving` o
`applying_host_mutation`, no se inicia ni acepta una lectura etiquetable como
actual del modelo local.

Esa etiqueta comercial prueba la intención server-side, no la presencia física
en el archivo abierto. Antes de emitir Q1 o publicar, el callback Ruby deriva de
nuevo `HostReconciliation` para el binding exacto y exige que cada item del
Working Copy tenga exactamente una raíz local compatible; `missing_local`,
`pending_confirmation`, duplicados, identidades huérfanas/incompatibles y lecturas
desconocidas fallan cerrado antes de cualquier escritura.
| `Project.commercialStatus` CRM | Fuera: estado de oportunidad, no lifecycle de QuoteRevision |

---

## 16B. Legacy QuoteRevision recovery (#642)

Las revisiones pre-#642 sin `commercialSnapshot` no están "rotas": conservan
verdad persistida real y la UI la muestra. La política es fail-closed **por
campo**, nunca por revisión completa.

**Se conserva (mostrar read-only, exactamente persistido):**

```text
quote_revision_items: furnitureInstanceId · furnitureDefinitionId · definitionVersion
                      parameters (dimensiones derivadas de esos parámetros)
                      materialChoices (ids estables) · lifecycleStatus
revision: revisionNumber · status · createdAt/publishedAt/acceptedAt reales
lista: cantidad = ítems activos; isLegacy; saleTotal = null
```

**No puede reconstruirse (mostrar honestamente no disponible):** moneda
congelada, identidad comercial congelada, breakdown/montos por línea, precio
histórico total, labels customer-facing congelados de módulo/opción/material.
El precio histórico se muestra "No disponible con precisión" — nunca `0`, nunca
recalculado desde `Project`, catálogo actual o `priceSnapshot` legacy.

**Jamás debe inventarse:** backfill del snapshot (el trigger lo prohíbe y la
política también), labels actuales presentados como historia congelada (los
nombres actuales de catálogo pueden asistir como "etiqueta actual",
explícitamente marcados), unión por índice/nombre con `project.items` o con la
última DesignRevision.

**Modernización (Q1 legacy → Q2 moderna):** el comando
`POST /projects/{id}/quote-revisions` con `baseQuoteRevisionId` exacto crea la
SIGUIENTE revisión desde el estado comercial editable actual, congelando un
snapshot canónico nuevo y pineando la legacy como base. Reglas: la base debe
ser la última exacta y carecer de snapshot (`ErrQuoteRevisionNotLegacy` si ya
tiene autoridad moderna — requote es ese camino); sin gate de `Project.status`
(la autoridad comercial fluye por QuoteRevision, #673); la fila legacy queda
byte-idéntica. La revisión moderna sigue el lifecycle normal
draft → published → accepted; aceptarla suprime la baseline legacy aceptada
atómicamente.

## 17. Approval y ProductionRelease

Una revisión puede publicarse sin estar todavía aprobada.

Flujo recomendado:

```text
Working Copy
  ↓ Publish
DesignRevision R8 — published
  ↓ Reconciliation / review / authoritative preflight
DesignRevision R8 — approved
  ↓ Release
ProductionRelease PR-12
```

`ProductionRelease` debe conservar al menos:

```text
projectId
 designRevisionId
 quoteRevisionId? / commercial baseline reference
 manufacturing revision/fingerprint
 releasedBy
 releasedAt
```

### Gate mínimo

No liberar si existe cualquiera de estos blockers:

- diseño no aprobado cuando la política requiere aprobación;
- manifest/semantic identity inválido;
- authoritative manufacturing preflight blocked;
- el snapshot exacto de la revisión no puede resolverse para fabricación
  (`ResolveReleaseCollection` participa del MISMO gate que alimenta la
  aprobación y el preflight read-only — una revisión no puede presentarse
  como manufacturing-ready si el mismo snapshot fallaría al liberar; #727);
- `bomFingerprint` stale respecto al release candidate;
- reconciliation conflict comercial bloqueante;
- IDs duplicados/ambiguos.

### Autoridad de dimensiones en el release (#727)

Los presets de medida (`Module.Presets`, H09/#104) gobiernan la selección
comercial de tamaño en el flujo Quote/Project: ahí el `measurePresetId`
exacto sigue siendo obligatorio. Una `DesignRevision` publicada/aprobada es
el estado físico congelado: en la resolución para fabricación sus
`widthMm/heightMm/depthMm` explícitos (safe integer > 0) SON la autoridad y
no se requiere ni consulta ningún preset. Es una frontera explícita de
resolución (`ResolveBomForRelease` / `publishedDesignAuthority`) sobre el
mismo motor único de BOM — no un segundo engine ni una relajación de H09.

Producción anterior permanece fijada a su revisión incluso si aparece R9/R10 posteriormente.

### Autoridad del release: par exacto, nunca `Project.status` (#642)

El comando de release valida y congela SIEMPRE la pareja exacta:

```text
P1
├── quoteRevisionId = QN (status accepted, mismo proyecto)
└── designRevisionId = RN (status approved, mismo proyecto)
```

`Project.status` NO participa en la decisión: el golden path
`Q2 accepted + R2 approved → ProductionRelease(Q2,R2)` se ejecuta completo con
`Project.status = draft` (probado en storage con PostgreSQL real y en el E2E
`tests/organization/demo-golden-path.spec.ts`, que ya NO escribe un
`Project.status=accepted` auxiliar). Negative proof simétrica: un proyecto con
`Project.status=accepted` legado y una QuoteRevision publicada (no aceptada)
NUNCA autoriza un release — el guard de regresión vive en
`TestProductionRelease_AuthorityIsQuoteRevisionNotProjectStatus` y en el stage 10
del E2E golden.

La UI cuenta la misma historia (corrección de review del PR #673): la aceptación
comercial (`QuoteRevision.accepted`) es condición para CREAR un release, nunca un
sustituto de tenerlo. Las superficies de producción desde Cotizaciones
(`Abrir en Producción`, export de producción) se habilitan por
`releaseAuthorityOf(project)?.source === 'canonical'` — el ProductionRelease
exacto que el server resolvió — y NO por una QuoteRevision aceptada sin release.
Los statuses `accepted|produced` quedan compatibility-only para obras pre-DT
(sin revisiones de cotización del Digital Thread — la compatibilidad aplica sólo
cuando la autoridad de cotización está ausente o responde `empty`, es decir,
cuando se sabe positivamente que no hay QuoteRevision); en una obra moderna con
QuoteRevisions, un `Project.status=accepted` accidental no vuelve a autorizar
producción silenciosamente, y `loading`/`error` son UNKNOWN — no pre-DT — y
fallan cerrado (regla única `projectAllowsProductionChrome`). UI y backend
rechazan lo mismo.

```text
Aceptación comercial            → QuoteRevision.accepted
Aprobación técnica              → DesignRevision exacta + QuoteRevision compatible
Autoridad para fabricar/abrir Producción → ProductionRelease canónico (QN, RN)
Project.status accepted/produced → compatibility/operational legacy
```

---

## 18. Concurrencia y publicación

No implementar colaboración tipo Google Docs para `.skp` en el MVP.

Usar optimistic concurrency:

```text
Client working copy baseRevisionId = R7
Server current revision          = R7
→ publish R8 allowed
```

Si:

```text
Client base = R7
Server current = R8
```

el servidor responde conflicto (ej. HTTP 409 / domain error `DESIGN_REVISION_CONFLICT`). Nunca overwrite silencioso.

La UI puede ofrecer:

- abrir/descargar la revisión actual;
- comparar manifests semánticos;
- publicar una variante/branch lógica futura;
- descartar/reaplicar cambios manualmente.

No intentar merge binario automático de `.skp`.

---

## 19. Adopt existing SketchUp model

No es MVP inicial, pero la arquitectura debe soportarlo.

```text
Existing .skp
   ↓ Connect to Project/Design
Scan semantic entities
   ↓
Link existing FurnitureInstance / Create new FurnitureInstance / Ignore
   ↓
Publish first managed DesignRevision
```

Matching automático sólo puede ser sugerencia. Orden recomendado:

1. existing valid `furnitureInstanceId`;
2. explicit user mapping;
3. definition/parameters similarity as suggestion only;
4. create new identity.

Nunca fusionar dos entidades automáticamente basándose sólo en geometría, nombre o posición.

---

## 20. Diseño “limpio” vs decoración

Granete no debe requerir por arquitectura dos archivos (productivo vs render) sólo para proteger BOM.

Un mismo `.skp` puede contener:

```text
Architecture
Decoration
Appliances
Managed FurnitureInstances
Annotations
```

Sólo el subgrafo semántico gestionado por Granete entra al manifest productivo/authoring contract. La geometría no gestionada no contamina BOM.

Separar archivos puede seguir siendo una recomendación de rendimiento/organización para proyectos muy grandes, pero no un requisito para corrección productiva.

---

## 21. API surface objetivo

Los paths exactos pueden adaptarse a convenciones existentes; los casos de uso no son opcionales.

### Project furniture

```http
GET  /api/projects/{projectId}/furniture-instances
POST /api/projects/{projectId}/furniture-instances
POST /api/furniture-instances/{id}/duplicate
```

### Designs

```http
GET  /api/projects/{projectId}/designs
POST /api/projects/{projectId}/designs
GET  /api/designs/{designId}
PATCH /api/designs/{designId}
```

### Revisions

```http
GET  /api/designs/{designId}/revisions
GET  /api/designs/{designId}/revisions/{revisionId}
POST /api/designs/{designId}/revisions
```

### Publish artifacts

La implementación puede comenzar con multipart al backend o usar signed upload/object storage. Debe preservar la secuencia lógica:

```text
prepare upload / validate base revision
→ upload model + manifest + preview
→ finalize revision atomically
```

Una revisión no debe quedar `published` si faltan artefactos obligatorios o falla validación.

### Reconciliation

```http
POST /api/design-reconciliation
{
  "quoteRevisionId": "...",
  "designRevisionId": "..."
}
```

### Release

```http
POST /api/projects/{projectId}/production-releases
```

---

## 22. RBAC objetivo

Introducir permisos por capacidad, integrables con factory/store/distributor scopes:

```text
design:view
 design:create
 design:edit
 design:publish
 design:approve

quote:view
 quote:edit

production:release
```

Roles concretos pueden agrupar capacidades, pero no hardcodear en la lógica de Design una lista cerrada de nombres de rol.

Acciones sensibles (`publish`, `approve`, `release`, override) deben ser auditables.

---

## 23. Audit events mínimos

El event model debe poder representar al menos:

```text
furniture_instance_created
 furniture_instance_duplicated
 furniture_instance_removed

design_created
 design_revision_published
 design_revision_approved

design_reconciliation_detected
 production_release_created
```

No es obligatorio persistir un evento por cada interacción visual. Registrar hechos de negocio, no ruido de UI.

---

## 24. Web Project UX objetivo

Pestañas conceptuales:

```text
Overview | Quote | Furniture | Design 3D | Production | Installation | Files | History
```

### Furniture digital-thread matrix

Vista objetivo:

| Furniture | Quote | Design | Production |
|---|---|---|---|
| FI-001 Base 600 | Q4 ✓ | R8 ✓ | Released |
| FI-002 Drawer | Q4 ✓ | R8 ⚠ modified | Pending |
| FI-003 Oven Tower | Missing | R8 ✓ | — |

El objetivo es mostrar continuidad del mismo objeto, no duplicar listas desconectadas.

### Design 3D workspace

Debe mostrar:

- design(s) del Project;
- current published revision;
- approval/release state;
- source quote provenance;
- reconciliation summary;
- preview;
- revision history;
- acciones `Open/Connect in SketchUp`, `Publish`, `Compare`, `Approve` según permisos.

---

## 25. Flujos canónicos

### 25.1 Quote-first

```text
1. Create Project/Quote.
2. Quote line: Base Cabinet qty 1.
3. Quote line: Drawer Unit qty 1.
4. Materialize FI-001 and FI-002.
5. Create Design from QuoteRevision.
6. Open/connect SketchUp.
7. Project Furniture lists FI-001/FI-002 pending.
8. Place both existing instances.
9. Publish DesignRevision R1.
10. Reconcile QuoteRevision vs R1.
11. Approve R1.
12. Run authoritative manufacturing preflight.
13. Create ProductionRelease pinned to R1.
```

### 25.2 Design-first

```text
1. Create Project/Design.
2. Insert FurnitureDefinition from Catalog in SketchUp.
3. Backend creates FI-010 origin=design.
4. Plugin renders FI-010 and stores its ID.
5. User explicitly creates Q1 from the exact canonical working version + fingerprint.
6. Server creates/adopts canonical QuoteLines, preserves FI-010 and freezes Q1 through the same pricing/CommercialSnapshot/QuoteRevision writer as quote-first.
7. Q1 pins Design + working version + fingerprint; it does not publish or approve a DesignRevision.
8. Publish DesignRevision, reconcile explicitly and create later QuoteRevisions only through requote.
9. Reconciliation becomes clean; approve/release exact revisions.
```

The SketchUp-first entry (#718) realizes steps 1–7 without a Web-created
project prerequisite. `POST /projects:bootstrap-design` atomically creates an
optional new Customer plus the canonical Project, Design, and working copy,
then the existing #388 connector persists and reads back the exact binding.
The dialog reuses `Design CommercialProjection`; it never prices locally. Its
initial-quote action refetches that projection and calls the existing #711
Design-working Q1 command with the exact version and fingerprint. The result
is an ordinary draft QuoteRevision, so current React quote readers discover it
without a SketchUp-specific branch. Existing QuoteRevisions disable this Q1
action; requote/Q2 remains a separate explicit workflow.

Quote-first and design-first are two controlled inputs into ONE commercial
authority. They never create a parallel “SketchUp quote”: exact readers,
publish/accept, exports and history consume the same immutable QuoteRevision.
The working tokens pin authoring state; catalog price/configuration remains the
existing server authority evaluated at command time, so a legitimate catalog
change after a projection may change Q1 while never changing which Design
state was frozen.

### 25.3 Quantity > 1

```text
QuoteLine qty 3
→ FI-020, FI-021, FI-022

Design contains FI-020 and FI-021 only
→ FI-022 = quoted_not_modeled
```

### 25.4 Copy in SketchUp

```text
Copy FI-001
→ duplicate observer detects repeated business ID
→ backend creates FI-009 origin=duplicate
→ copied entity metadata rewritten to FI-009
→ original remains FI-001
```

### 25.5 Change after accepted quote

```text
Accepted Q4: FI-002 width 600
Design R3:   FI-002 width 650
→ reconciliation: changed
→ create Q5 / future ChangeOrder
→ never mutate Q4
```

### 25.6 Change after release

```text
ProductionRelease P1 → DesignRevision R3
New DesignRevision R4 published later
→ P1 still references R3
→ R4 may create a new release only after validation/approval
```

### 25.7 Demo happy-path UX contract (#642)

The Web reconciliation surface keeps the sophisticated internals but presents
the happy path as one plain verdict plus one action:

- A leading banner renders the verbatim server classification of the SELECTED
  pair: conflict → "El diseño tiene conflictos frente a QN"; commercial
  changes → "El cambio del diseño afecta el precio o la configuración
  comercial" with the single next action "Crear cotización actualizada";
  otherwise → synced (technical/spatial changes explicitly do not affect the
  quote). The detailed counters stay below for whoever needs them.
- Q→R selection follows exact data linkage: picking QN pins
  `QN.sourceDesignRevisionId` as the design revision when present (option
  labeled "origen de esta cotización"); an explicit user choice still wins.
- The approval button names the pair ("Aprobar R para Q") and is disabled
  pre-emptively with an honest hint when the pair classification is
  `requiresResolution` or `requiresRequote` — the same truth
  `EvaluateReleaseCommercialGate` enforces server-side. An unknown
  reconciliation never blocks (the server remains the fail-closed gate).
- A successful requote selects the newly created revision (publish/accept act
  on it next); a successful release offers the contextual "Abrir en
  Producción" exit to the factory order workspace.
- Cotizaciones chrome: the only production action is "Abrir en Producción",
  driven by the manufacturing authority (`releaseAuthorityOf`); the legacy
  "Marcar en producción" transition lives exclusively in the Production
  workspace (operational lifecycle), and the legacy OC-022 release modal is
  reachable only for projects positively known to be pre-Digital-Thread (no
  quote authority). The floor progress strip follows the same authority, not
  `Project.status`.
- The factory order workspace (`/orders/:id`) resolves access by the same
  manufacturing authority (`projectAllowsProductionOrder` /
  `filterProductionVisible`: canonical release first, legacy statuses as
  pre-DT compatibility), and the "Abrir en Producción" handoffs refresh the
  workspace read model so a release created moments earlier resolves without
  a manual reload.

### 25.8 Durable per-release Engineering state (#740 PR 1)

Engineering completion is its OWN authority — neither the ProductionRelease
nor `Project.status` records it, and it never implies material authorization
or physical work:

```text
QuoteRevision accepted    = commercial commitment
DesignRevision approved   = design decision
ProductionRelease         = exact technical content frozen
Engineering completed     = preparation of THAT release finished  ← NEW table
Material authorization    = separate authority (release-scoped stamp)
Physical execution        = separate gates (PR 2 of #740)
```

- `production_release_engineering` (migration 000134): one row per release
  (absent = pending), tenant-owned with owner-org RLS, identity + one-way
  completion enforced by trigger, `version` for optimistic concurrency.
- Commands (release-exact, server actor/timestamps, audit + lifecycle event
  in the same transaction): `engineering:start` (idempotent, first actor
  wins), `engineering:complete` (requires prior start + the release's frozen
  schema-v2 routing evidence + `If-Match`; final). Reads (`GET
  .../engineering`) never write.
- Projections: the project read model exposes `release_engineering` for the
  RESOLVED AUTHORITY (queue/dashboard chip via `engineeringEntryStatus`);
  the Engineering workspace reads the state of the release PINNED in its URL
  and offers the explicit CTAs ("Iniciar Ingeniería" / "Completar
  Ingeniería"). PDF/PTX preparation and downloads never complete anything.
- P2 never inherits P1: rows are keyed by exact `release_id`. The legacy
  project-global `engineeringLog` JSONB stays untouched (pre-DT
  compatibility, `unverified` in the #738 projection — never reinterpreted
  as completion of any release).
- Operational RED inverted by PR 2 (`engineering_physical_gate_red_test.go`
  now asserts the gated behavior; the scenario shape is preserved): part
  advance and the legacy item floor writers used to advance physical work
  without engineering/material authorization.

### 25.9 Operational physical work gate (#740 PR 2)

ONE shared authority decides whether physical work may start —
`storage/physical_work_gate.go` (`authorizePhysicalWork`), resolved INSIDE each
writer's transaction under the `projects` row `FOR UPDATE` lock (the same lock
the engineering and material commands take, so the decision and the mutation
share a frontier — no TOCTOU):

```text
allowed ⇔ authority.Source == canonical
          AND production_release_engineering.status == 'completed'  (exact release)
          AND material_planning.Requirements pins (release_id, manufacturing_fingerprint)
              AND MaterialPlanning.Release evidence exists           (exact release)
```

- Materials authorization is the OC-054 planning release: a regular release or
  an explicitly authorized, audited override both pass (actor/timestamp/scope
  preserved); the legacy `projects.materials_release` stamp column alone is
  NOT evidence (no release identity).
- Wired writers: part/unit advance, assembly override, part rework
  (`MutateProjectPartExecutions`), quality rework/unit QC/override
  (`MutateProjectQualityPhysical` — observation flows keep the ungated
  `MutateProjectQuality`), item floor-status PATCH + floor-scan
  (`SetProjectItemFloorStatusGated`: status + F092 event atomically), and the
  activity-finish floor effect (`FinishProductionActivityWithPhysicalEffect`:
  activity finish + floor status + F092 in ONE transaction under the project
  row lock — review fix, no preflight/mutation gap; any error rolls back
  everything, proven by a concurrent PostgreSQL TOCTOU regression).
- The aggregate project PUT is NOT a physical channel for canonical projects:
  client-sent `part_instances`/`module_units` were already frozen (#577); PR 2
  additionally preserves per-item `floor_status` and discards client
  `floor_events`.
- Work-release pinning: every advance verifies the execution's
  `ProductionRevision == authority.ReleaseID` — P1 evidence never authorizes
  P2 work, and fully re-prepared P2 evidence never advances P1 pieces.
- Blockers surface as 409 with actionable copy (domain sentinels
  `ErrPhysicalWorkEngineeringPending` / `ErrPhysicalWorkMaterialsPending` /
  `ErrPhysicalWorkReleaseMismatch`); React shows them verbatim.
- Pre-DT compatibility is explicit: no canonical release → no release identity
  to correlate → the legacy OC-022 chain keeps its own contract (the gate does
  not apply); any canonical release makes the authority canonical and the gate
  mandatory. Preparation stays open: planned-execution generation (incl.
  supervised `force` regeneration), engineering open/consult, frozen cut list,
  optimization, plan save, PDF/PTX downloads (#738/#739) and quality-issue
  observation never require the gate.

### 25.10 Work-release continuity (#741 PR 1)

`latest release != owner of existing work`; `a new release does not retarget
work in progress`. Every materialized execution already carries its release
identity (`ProductionRevision`, stamped by the canonical generation from the
exact frozen snapshot) — the shared guard `storage/release_continuity.go`
asks WHICH release owns the work before any technical guard or preparation
evidence, under the same `projects` row lock the #740 gate uses:

```text
allowed to consider preparation
⇔ authority is canonical
  AND (no executions yet
       OR all executions pin the authority
       OR — for regeneration only — the discontinuity is clean:
           untouched executions AND no material commitment for the older
           release)
```

- Every physical writer over materialized work (part advance/rework, unit
  advance/override via `MutateProjectPartExecutions`; physical quality via
  `MutateProjectQualityPhysical`; item floor-status PATCH + floor-scan via
  `SetProjectItemFloorStatusGated`; activity finish floor effect) fails with
  the continuity blocker (`ErrPhysicalWorkReleaseMismatch`, 409, actionable
  copy, zero mutations) when the whole execution set pins a release OLDER
  than the authority — the operator hears about the discontinuity, never
  about the new release's pending engineering. Quote-line items carry no
  release identity: their floor writes fail closed rather than correlating
  by position/index/date/latest. AMBIGUOUS provenance (mixed releases, or
  executions without a reliable ProductionRevision) blocks at the SAME
  pre-guard — the item-level writers have no per-target check, so this guard
  is their only frontier — and a present-but-undecodable execution payload is
  corrupt state that propagates the error and fails closed (never "no
  executions", never repaired here).
- Regeneration (`GenerateCanonicalPartExecutions`) applies the conservative
  policy BEFORE any force flag: physical progress on the older release's
  work blocks (supervisor force is NOT a continuity decision — no
  reconciliation exists that preserves completed operations/rework/QC/floor
  progress); an authorized material commitment for the older release blocks
  with `ErrPhysicalWorkMaterialsCommitted` (the substitution never orphans
  P1's commitment; #680 owns the compensations); a clean discontinuity
  (untouched + uncommitted) stays available as preparation, and the
  same-release supervised force contract of #577/#740 is unchanged
  (an explicit in-release redo, never a retarget).
- P1 stays fully readable (releases list, exact release read, frozen cutting
  demand #739, executions, progress, QC, events) and READ never EXECUTES:
  historical consultation leaves zero mutations. P2 is born clean:
  engineering `pending` (durable per-release state never carries over) and
  materials pending (the #740 gate demands planning pinned to P2's exact
  release+fingerprint; P2 appropriates nothing from P1's planning).
- Material derivation cannot orphan a commitment either: `HandleMaterialsDerive`
  keeps rejecting any re-derivation while a planning release exists
  ("el material de esta obra ya fue liberado").
- React only reflects: the Producción order hub shows an informative banner
  (`prod-release-continuity`: "Nueva revisión disponible — Hay trabajo de
  fabricación en curso sobre la versión anterior…", secondary detail
  `Liberación #N`) with NO automatic replacement action; the blocked commands
  surface the server copy verbatim (toast). Backend manda.
- Latest-consumer classification (enforced by review): A creation/new
  preparation keeps resolving latest; B existing materialized work resolves
  the work-owned release (this guard); C history/consult resolves the exact
  requested release.
- Work control: suspend/resume/cancel are append-only decisions on the
  release that owns the work (`production_release_work_decisions`, migration
  000209; the state is the last row). Suspend ≠ commercial cancel, cancel
  work ≠ revoke P, resume ≠ create a new P: the release row never changes.
  The guard is step 0 of the physical gate and also covers Engineering,
  executions generation, material planning and dispatch. Resume revalidates
  current conditions; cancel is final and answers 409 until the open
  commitments are acknowledged, compensating none of them (#680)
  except active reservations, a hold that it releases without moving stock. Rules and
  roles: `docs/project-lifecycle.md` §2.4.
- Labels and QR (#682) are an artifact of ONE exact release:
  - *Manifest and pin.* `GET …/production-releases/{releaseId}/labels` projects
    the private snapshot only: DesignRevision, FurnitureInstance, part, material,
    edge and machining facts, plus the label schema version. Names are frozen at
    release in the optional snapshot section `labels`; older releases fall back to
    the names of their pinned quote and, failing that, print the frozen code.
    Current Project/catalog never take part. A release without frozen routing
    answers 409.
  - *Identity.* One label per physical piece or unit; its id is the execution id
    derived from the release (`release:instance:part:pN`, `release:instance:u1`).
    A reprint creates no identity.
  - *QR v3* carries that id and the release number. v1/v2 labels parse forever.
    A QR identifies; it never authorizes production.
  - *Who.* Only the organization that manufactures the obra reads, prints and
    scans (#327); for any other one the release does not exist. When it is not
    the one that released it, the function `release_label_snapshot` is its only
    way into the private snapshot, and the API returns labels, never the payload.
  - *Receipt.* `POST …/labels/prints` appends to
    `production_release_label_prints` (migration 000210): who, when, format,
    label ids, content hash, how many were reprints and whether the release was
    already superseded. Clients deliver bytes only after the receipt.
  - *Supersession.* A superseded release stays printable as history, with a
    warning. Scanning it is refused by the writers and named by the read-only
    `GET …/label-scan/{labelId}`; its standing is resolved at scan time, never
    printed.
  - A modern obra without a release prints nothing. Only obras from before the
    digital thread keep labels of live data, named as such.

---

## 26. Anti-patterns — forbidden implementation shortcuts

1. **Do not create `SketchUpProject` as business aggregate.** Use `Design`.
2. **Do not use `QuoteLine.id` as physical furniture identity.** Quantity can be >1.
3. **Do not use SketchUp `persistent_id`, EntityID, definition name, coordinates or geometry hash as business identity.**
4. **Do not create a second entity equivalent to `FurnitureInstance`.**
5. **Do not overwrite published DesignRevision.**
6. **Do not edit accepted QuoteRevision in-place.**
7. **Do not release `latest` implicitly.** Pin an exact revision.
8. **Do not parse arbitrary SketchUp geometry server-side to infer the manufacturing model.** Publish semantic manifest.
9. **Do not calculate BOM/CNC/drilling in Ruby.** Use Granete domain/backend.
10. **Do not silently synchronize Quote ↔ Design.** Reconcile and require explicit action.
11. **Do not require a second “clean production SKP” merely to exclude decoration from BOM.** Use semantic ownership.
12. **Do not reuse deleted/cancelled FurnitureInstance IDs for replacement units.**
13. **Do not persist role-name checks throughout features.** Use permissions/capabilities.
14. **Do not introduce offline local productive IDs in the connected MVP without a documented sync protocol.**
15. **Do not mark a revision published before artifact + manifest validation completes.**

---

## 27. Implementation order / dependency graph

```mermaid
graph TD
    A[Architecture + ADR] --> B[Persist Project FurnitureInstance identity]
    B --> C[QuoteLine ↔ FurnitureInstance relation]
    B --> D[Design aggregate]
    D --> E[Immutable DesignRevision snapshots]
    D --> F[Bind SketchUp model to Project/Design]
    C --> G[Project Furniture panel]
    F --> G
    G --> H[Place existing FurnitureInstance]
    H --> I[Create FurnitureInstance from Catalog insertion]
    I --> J[Duplicate identity handling]
    E --> K[Publish revision + manifest/artifacts]
    F --> K
    C --> L[Quote ↔ Design reconciliation]
    K --> L
    L --> M[Semantic change classification]
    E --> N[Approval workflow]
    M --> N
    N --> O[ProductionRelease exact DesignRevision]
    K --> P[Optimistic concurrency]
    K --> Q[Adopt existing SKP]
```

---

## 28. Delivery slices

### Phase 0 — Architecture

- this document;
- ADR-0003;
- canonical cross-references;
- tracking issue and child issues.

### Phase 1 — Stable project furniture identity

- persist `FurnitureInstance` independently of authoring client;
- lifecycle/origin;
- project-scoped APIs;
- tests proving IDs survive revisions and do not depend on SketchUp.

### Phase 2 — Commercial link

- QuoteLine ↔ FurnitureInstance relation;
- qty materialization;
- draft increase/decrease rules;
- accepted revision immutability;
- tests for qty > 1.

### Phase 3 — Design domain

- `Design`;
- `DesignRevision`;
- `DesignRevisionItem` snapshots;
- immutable publish semantics;
- revision history.

### Phase 4 — SketchUp Project binding

- connect model to Project/Design;
- project-level attribute dictionary;
- align `instanceRef` with `furnitureInstanceId` authority;
- project furniture query.

### Phase 5 — Project Furniture authoring

- pending/placed list;
- place existing unit;
- catalog insertion creates Project `FurnitureInstance`;
- duplicate detection/resolution.

### Phase 6 — Revision publishing

- manifest v1;
- `.skp` + preview + manifest artifacts;
- hash/integrity metadata;
- atomic finalize;
- optimistic concurrency.

### Phase 7 — Reconciliation

- QuoteRevision vs DesignRevision by FurnitureInstance;
- structured statuses;
- later commercial/manufacturing/spatial fingerprints;
- explicit requote flow.

### Phase 8 — Approval and release

- design approval;
- authoritative preflight;
- ProductionRelease pins exact DesignRevision + manufacturing fingerprint;
- post-release staleness behavior.

### Phase 9 — Advanced onboarding/concurrency

- adopt existing `.skp`;
- alternate designs;
- richer semantic diff;
- change orders;
- optional editing presence/locks.

---

## 29. Global Definition of Done

El Epic se considera funcionalmente cerrado sólo cuando este escenario es demostrable end-to-end:

1. Crear un Project.
2. Crear una cotización con `Gabinete 1 puerta ×1` y `Cajonero 3 cajones ×1`.
3. Confirmar dos `FurnitureInstance.id` distintos.
4. Crear un `Design` desde esa `QuoteRevision`.
5. Conectar/abrir el Design en SketchUp.
6. Ver ambos FurnitureInstances como pendientes.
7. Colocar ambos sin crear identidades nuevas.
8. Cambiar el ancho del cajonero.
9. Publicar `DesignRevision R1` con manifest y artefacto.
10. Ver reconciliación: gabinete sincronizado, cajonero modificado.
11. Crear una nueva `QuoteRevision` explícita para absorber el cambio comercial.
12. Reconciliar sin blockers.
13. Aprobar R1.
14. Ejecutar authoritative manufacturing preflight.
15. Crear `ProductionRelease` apuntando exactamente a R1/fingerprint.
16. Modificar el diseño y publicar R2.
17. Confirmar que el ProductionRelease anterior continúa apuntando a R1.
18. Copiar un mueble gestionado en SketchUp y confirmar que la copia obtiene un nuevo `FurnitureInstance.id`.
19. Confirmar que decoración/arquitectura no gestionada nunca aparece en BOM.
20. Confirmar que una publicación desde base stale falla sin overwrite silencioso.

---

## 30. Required test matrix

### Domain

- quantity 1 → one FurnitureInstance;
- quantity N → N unique FurnitureInstances;
- same definition/parameters can coexist with different IDs;
- configuration change preserves identity;
- duplicate creates new identity with provenance;
- accepted QuoteRevision cannot mutate;
- published DesignRevision cannot mutate;
- reconciliation status cases;
- fingerprints deterministic when implemented;
- release remains pinned after newer revision.

### Backend/API/storage

- project ownership/authz;
- idempotent materialization/duplication commands;
- no cross-project FurnitureInstance linking;
- revision numbering race-safe;
- stale base revision → conflict;
- artifact finalize atomicity;
- invalid manifest fail-closed;
- hashes persisted/verified;
- ProductionRelease requires exact revision.

### SketchUp Ruby

- model binding roundtrip;
- furniture metadata roundtrip;
- place existing preserves `furnitureInstanceId`;
- catalog insertion receives/stores server identity;
- copy/paste duplicate detected;
- duplicate failure blocks publish or clearly marks invalid state;
- non-managed geometry ignored by manifest;
- reopened `.skp` restores binding;
- `persistent_id` changes do not change business identity.

### Web UI

- Project Furniture matrix statuses;
- Design revision history;
- pending placement/pending quote states;
- explicit reconciliation actions;
- accepted quote never silently changes;
- exact released revision visible;
- permission guards.

### Integration / smoke

- canonical Quote-first scenario;
- Design-first scenario;
- qty > 1 partial placement;
- duplicate scenario;
- stale concurrent publish;
- post-release new revision does not alter active release.

---

## 31. Agent execution rules

Todo issue hijo debe:

1. leer este documento y ADR-0003 antes de implementar;
2. identificar el bounded context propietario antes de agregar estado;
3. reutilizar `FurnitureInstance` en vez de crear identidades paralelas;
4. mantener variables, tipos, funciones y APIs técnicas en inglés;
5. mantener copy de UI en español;
6. agregar tests del caso positivo y del anti-pattern que el issue evita;
7. actualizar contrato/docs si descubre una contradicción real;
8. no ampliar scope a fases dependientes sin cumplir prerequisitos;
9. ejecutar gates del repo (`pnpm test`, `pnpm typecheck`, Go/Ruby gates aplicables) según área modificada;
10. registrar en PR qué invariantes I1–I14 toca y cómo se verifican.

Si una decisión de implementación no está fijada aquí (por ejemplo signed URL vs multipart inicial), el agente puede escoger el mecanismo más simple compatible con las invariantes. No puede cambiar ownership, identidad, inmutabilidad o release semantics como “implementation detail”.

---

## 32. Canonical references

Leer junto con:

- `domain-model.md` — entidades semánticas base;
- `parametric-furniture-library.md` — `FurnitureDefinition`/`FurnitureInstance` y composición paramétrica;
- `sketchup-interaction-model.md` — autoría/interaction y jerarquía semántica dentro de SketchUp;
- `manufacturing-feature-model.md` — maquinado semántico;
- `../sketchup-manufacturing-contract.md` — intercambio autoría ↔ manufacturing;
- `../adr/0001-sketchup-authoring-muebles-manufacturing-truth.md` — ownership SketchUp/Granete;
- `../adr/0002-parametric-furniture-library-architecture.md` — librería paramétrica;
- `../adr/0003-project-owned-furniture-identity-and-versioned-design.md` — decisión de identidad/revisiones;
- `../architecture.md` — bounded contexts y contrato global de calidad.

## Immutable revision presentation snapshot (#639)

Every revision published after migration `000129` freezes a versioned, human-readable
presentation snapshot in the same transaction as the technical DesignRevision item.
It contains the physical-unit label, furniture definition name/code, typed parameter
labels and units, material name/code/effective thickness and server-owned provenance,
and the exact site-survey room label when one exists. Publisher and approver display
names are frozen at their respective transitions. These fields are read-model evidence:
the UUIDs remain authoritative identity and remain available only as technical audit.

A null `presentation_snapshot` means `unavailable_legacy`. Readers MUST NOT join a
legacy revision to the current catalog, room, or user directory and present those
mutable labels as historical truth. Published snapshots cannot be updated or backfilled.
Material provenance is carried server-side from the working copy (`authored` or
`quoted`); absent legacy source evidence is `unresolved`, never guessed.
