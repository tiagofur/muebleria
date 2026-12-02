# Plan Sheets & Room Geometry — planos de planta/montaje en los 4 momentos

> **Estado:** CANÓNICO — **target** (no implementado todavía; se entrega por fases bajo la épica #1677)\
> **Fecha:** 2026-11-21 (decisiones del owner: 2026-11-30)\
> **ADR:** [ADR-0011](../adr/0011-room-geometry-and-plan-sheets.md) (issue PS-0, #1663)\
> **Ámbito:** SketchUp (autoría de muros) → backend (revisión fijada) → `PlanScene` DTO → `<PlanSheet>` React en Venta, Ingeniería, Producción e Instalación  
> **Invariante central:** **una sola geometría de recinto, una sola proyección de plano, un solo componente; las vistas sólo cambian capas y la revisión que fijan.**

---

## 1. Por qué no es greenfield (inventario real, 2026-11-21)

La propuesta original por fases supone empezar de cero. El repo ya tiene:

| Pieza ya existente | Dónde | Cubre parte de |
| --- | --- | --- |
| `KitchenWall` (muro recto, `angleDeg`, encadenado) + `KitchenSpace` multi-ambiente | `packages/domain/src/types.ts`, `kitchenLayout.ts` (1253 líneas) | Fase 1 (muros) — en Web/Proyectar, no en SketchUp |
| `WallOpening` (ventana / puerta / pasaje, offset, sill, alto) | `types.ts` | Fase 3 (vanos) — ya modelado, "presentation-only" |
| `ProjectItemPlacement` (muro+offset o libre/isla, zoclo por unidad) | `types.ts` | Fase 1 (posiciones) |
| `SiteSurvey` con elementos `opening / obstacle / utility` y `measureIntent` preliminary→field→approved→fabrication | `packages/domain/src/siteSurvey.ts`, `backend-go/internal/domain/siteSurvey.go` | Fase 3 (puntos hidro/eléctricos) y estado de confianza de la medida |
| Elevaciones por muro con códigos + PDF (pdf-lib) | `productionElevations.ts`, `packages/excel/src/wallElevationsPdfExport.ts` | Fase 2 (vistas, PDF) |
| Planta/isla read-only en Producción | `ProductionOrderViewsPanel.tsx`, `ProductionIslandPreview.tsx`, `ProductionElevationPreview.tsx` | Fase 1/2 (visor) |
| Planta editable en Proyectar | `KitchenPlanPanel.tsx`, `PresentationKitchenPlanSlide.tsx` | Venta |
| Snap a caras de muro en SketchUp | `tools/placement_snap_engine.rb` | Fase 1 (SketchUp) |

**Riesgo principal:** crear un tercer modelo de muros (Web, Survey, SketchUp) y un cuarto visor. Este plan converge en uno.

## 2. Restricciones de arquitectura que la propuesta original no considera

1. **El manifest de publicación de SketchUp excluye muros por contrato** (`contracts/sketchupPublishManifest.schema.json`, DT-8 negative proof B): arquitectura no gestionada nunca puede volverse BOM/maquinado. Los muros entran por un **canal separado y explícitamente no-manufactura** (`roomGeometry`), nunca como items del manifest.
2. **Producción nunca consume `latest`** (digital thread I6). El plano de Producción/Instalación se fija a la `DesignRevision` exacta liberada; Venta puede mostrar el borrador vigente marcado como tal.
3. **Server authority.** Las huellas (footprints) de los muebles salen de dimensiones resueltas por el backend + `transform` de la revisión, **no** de bounding boxes crudos de SketchUp (incluyen tiradores, herrajes, geometría auxiliar y dependen del host). SketchUp aporta transform y geometría de recinto; Granete resuelve qué mide cada mueble.
4. **Dos fuentes legítimas de recinto** según el momento: Proyectar/Survey en Venta (a menudo aún no hay SketchUp) y SketchUp en Diseño/Ingeniería. El DTO declara `source` y nunca mezcla en silencio.

## 3. Modelo objetivo

```text
Fuentes                         Backend (autoridad)                    UI (pura)
─────────                       ───────────────────                    ─────────
Proyectar KitchenSpace ─┐
SiteSurvey (medidas) ───┼──► RoomGeometry (por revisión/ambiente) ──┐
SketchUp roomGeometry ──┘                                           ├─► PlanScene DTO ──► planScene (TS puro: cotas, capas)
DesignRevisionItem.transform + dims resueltas ─► FurnitureFootprint ┘                    └─► <PlanSheet variant=…/>  ─► PDF
```

### 3.1 `RoomGeometry` (contrato, mm, plano XY, Z arriba)

- `spaces[]`: `{ spaceId, name, walls[], openings[], utilities[], obstacles[] }`
- `wall`: `{ wallId, start:[x,y], end:[x,y], thicknessMm, heightMm, faceSide: 'left'|'right' }` — recto en v1; IDs estables generados en la fuente, nunca derivados de geometría.
- `opening`: `{ openingId, wallId, kind, offsetMm, widthMm, heightMm, sillMm }` (reutiliza `WallOpeningKind`).
- `utility`: `{ utilityId, wallId|null, kind: 'water_cold'|'water_hot'|'drain'|'power'|'gas'|'data', offsetMm, heightMm, label }`.
- `provenance`: `{ source: 'proyectar'|'site_survey'|'sketchup', measureIntent, capturedAt, revisionRef }`.
- Garantía: ningún campo de `RoomGeometry` es input de BOM/pricing/maquinado (test negativo explícito, como DT-8).

### 3.2 `PlanScene` DTO (generado en OpenAPI)

`{ projectId, designRevisionId|null, isDraft, roomGeometry, furniture: FurnitureFootprint[], warnings[] }`

- `FurnitureFootprint`: `{ furnitureInstanceId, commercialCode, label, spaceId, wallId|null, placement: 'wall'|'free', footprintMm: {w,d,h}, transform: {translationMm, yawDeg}, elevation: 'floor'|'wall'|'tall', fronts?: FrontSymbol[], plinthMm? }`
- `fronts` (PS-8, §3.11): derivado en servidor del resolve gobernado (`door_left|door_right|door|drawer|flap`), nunca recalculado en React.
- `warnings`: p. ej. medida SketchUp vs Survey fuera de tolerancia, mueble sin colocar, revisión stale.

### 3.3 Capa de dominio TS (`packages/domain/src/planScene/`)

Pura, sin React: `projectToPlan(scene, variant)`, `dimensionChains(wall)` (total del muro, por módulo, huecos/rellenos), `layerSet(variant)`, `elevationOf(wall)`. Es **presentación derivada del DTO** (no resolve ni pricing). `productionElevations.ts` y `resolveWallFrames` se migran detrás de esta API, no se duplican.

### 3.4 Componente UI (`packages/ui/src/planSheet/`)

```tsx
<PlanSheet scene={planScene} variant="sales" | "engineering" | "production" | "installation"
           view="plan" | "elevation" | "corner" | "island"
           spaceId? highlight?={furnitureInstanceId[]} onSelect? />
```

Primitivas SVG compartidas (`Wall`, `Opening`, `Footprint`, `DimensionChain`, `FrontSymbol`, `UtilityMarker`, `TitleBlock`). Mismo árbol SVG alimenta pantalla y PDF.

| Capa \ variant | sales | engineering | production | installation |
| --- | --- | --- | --- | --- |
| Muros + vanos | ✓ | ✓ | ✓ | ✓ |
| Código comercial / ID de mueble | nombre | código + ID | código + ID + bulto | código + ID + orden de montaje |
| Cotas | totales | completas | completas | completas + a ejes de instalación |
| Simbología frentes/zoclo | simple | ✓ | ✓ | ✓ |
| Puntos hidro/eléctricos | — | ✓ | — | ✓ destacado |
| Precio | opcional | — | — | — |
| Revisión fijada | borrador permitido (marcado) | revisión exacta | release exacto | release exacto |
| Estados | loading / error / stale / offline / blocked distintos en todas |

### 3.5 Contrato implementado (PS-1, #1664)

- **Esquemas OpenAPI** en `contracts/openapi/granete-api.v1.yaml`, todavía sin endpoints (llegan con PS-2):
  - `RoomGeometry`: `spaces[]` y `provenance` (`RoomGeometrySource`, `RoomMeasureIntent`, `capturedAt`, `revisionRef`).
  - `RoomSpace`, `RoomWall` (`start`/`end` `[x, y]` en la cara interior del muro; el recinto queda del lado `faceSide`), `RoomWallOpening`, `RoomUtility` y `RoomObstacle`.
  - `PlanScene`, `PlanFurnitureFootprint` (`footprintMm`, `transform {translationMm, yawDeg}`, `elevation`, `plinthMm`) y `PlanSceneWarning` (`MEASURE_MISMATCH`, `SOURCE_CONFLICT`, `FURNITURE_UNPLACED`, `REVISION_STALE`).
  - Los tipos Go y TS son generados; ninguno se escribe a mano.
- **Puntos de servicio y obstáculos:** van sobre un muro (`wallId` + `offsetMm`) o libres en planta (`positionMm [x, y]`, por ejemplo el desagüe de una isla). Siempre exactamente uno de los dos.
- **Reglas de integridad**, además del esquema: IDs únicos, referencias a muros y ambientes existentes, vanos dentro de su muro, ancla única, footprints positivos con `placement` coherente con `wallId`, y fijación de revisión (borrador ⇔ sin revisión; fuente `sketchup` ⇔ `revisionRef` = revisión fijada).
  - Go: `api.PlanSceneIssues`, el guard que usará PS-2.
  - TS: `planSceneIssues` / `parsePlanScene` en `@granete/storage`.
  - Un error reporta sólo su causa raíz, nunca una cascada.
- **Fixture `contracts/fixtures/planScene.contract.json`:** 4 escenas golden (lineal; L; U; L con isla, vanos, servicios, obstáculo y dos ambientes) y casos inválidos con su código exacto. Go y TS los corren igual.
  - Desde #1665 el endpoint las reproduce exactas (`TestPlanSceneEndpointReproducesTheGoldenScenes`): cada golden se convierte en las entradas reales (plano de Proyectar o muros congelados de SketchUp, unidades con medidas, frentes y transforms, servicios y largos de muro del relevamiento).
  - Para eso se alinearon con decisiones posteriores a PS-1: los borradores usan los muros de presentación de Proyectar (100 / 2400 mm, fuente `proyectar`, medida `preliminary`; ya no hay golden `site_survey`, porque ningún camino arma muros desde el relevamiento); los servicios detrás de la tarja y de la estufa llevan su `UTILITY_CLASH` (PS-12); el aviso de medida usa el texto y los valores de PS-13; el mueble del lavado estaba girado 180° fuera de su muro y quedó a 0°.
- **Prueba negativa del contrato:** ningún esquema de cotización, BOM, ítems de diseño, orden de producción o snapshot de manufactura alcanza `Room*`/`Plan*`, y el manifest de publicación de SketchUp sigue cerrado (DT-8). La prueba en runtime (cambiar un muro no cambia BOM, precio ni fingerprint) llega con la persistencia de PS-2/PS-6.

### 3.6 Proyección implementada (PS-2, #1665)

- **Endpoint:** `GET /api/projects/{projectId}/plan-scene[?designRevisionId=]` (`getProjectPlanScene`).
  - Requiere auth y `RoleCanAccessProjects`, y se lee bajo RLS.
  - Un proyecto invisible para la organización responde 404, igual que uno inexistente. La organización fabricante sí lo ve.
  - Una revisión desconocida o de otro proyecto responde 404 explícito, nunca `latest` ni el borrador.
  - Antes de servir corre el guard de integridad de PS-1. Un plano guardado inconsistente responde 409 con sus códigos.
- **Borrador** (sin `designRevisionId`, `isDraft = true`):
  - Muros y vanos salen de `projects.kitchen_layout` (Proyectar). Los planos sin `spaces` se convierten en `space-main` «Cocina».
  - Las reglas espejan las de `kitchenLayout.ts`: encadenado de muros, yaw cardinal, origen sobre el muro, zócalo y altura de alacena.
  - Proyectar no modela espesor ni alto de muro, así que se dibujan con 100 / 2400 mm (presentación, `measureIntent = preliminary`).
  - **Muebles:** cada colocación `itemId#instanceIndex` corresponde a la unidad física de esa línea en orden de vínculo, la misma convención que el pricing del diseño. La caja sale de `engine.PlanFootprintDims` (medida a medida → preset → módulo → estructura).
  - Una colocación sin unidad física no se dibuja. Una unidad sin colocar genera el aviso `FURNITURE_UNPLACED`.
  - `capturedAt` es la última actualización del proyecto: no existe un timestamp propio del plano.
- **Revisión fijada** (`isDraft = false`):
  - Los ítems exactos de la revisión, con su `transform` y las medidas de sus parámetros.
  - Con muros de SketchUp, un mueble se apoya en un muro sólo por la regla explícita de la enmienda 1 de ADR-0011 (#1665, `plan_scene_wall_attach.go`): orientación ±0,5°, fondo sobre la cara ±5 mm, ancho dentro del muro, y un único muro que cumpla. Si no, queda libre. El zócalo de piso/columna es la z de su transform.
  - Hasta PS-6 el recinto declara la fuente `proyectar`. Los muros de SketchUp mandarán cuando la publicación los traiga.
- **Pendiente:**
  - las medidas y servicios del Survey sobre muros (PS-12) y la conciliación con la obra (PS-13);
  - el `roomGeometry` de SketchUp (PS-6);
  - la simbología de frentes (PS-8).

### 3.7 Dominio implementado (PS-3, #1666)

`packages/domain/src/planScene/` es TS puro, sin React. Lee un subconjunto estructural del `PlanScene` generado; un test en `@granete/storage` fija que el DTO generado entra sin conversión.

- `chainWallSegments`: la única regla de encadenado de muros. `resolveWallFrames` delega aquí.
- `dimensionChains`: arma las cadenas `total`, `base` (piso/alto), `upper` (alacenas) y `openings` de cada muro. Cada cadena son diferencias de una sola lista ordenada de límites, así que suma exactamente el largo del muro (resolución de 0,1 mm), y un solapamiento nunca la alarga.
- `layerSet(variant)`: la tabla de capas de §3.4. `projectToPlan(scene, variant)` arma el modelo dibujable: muros con cadenas, esquinas de cada footprint (T + R·caja), servicios según la capa y bounds. Ingeniería, producción e instalación devuelven `draft_not_allowed` ante un borrador.
- `elevationOf`: la vista frontal de un muro. `elevationBottomZ` / `orderElevationUnits` son las reglas que también usa `buildProductionElevations`.
- **Migración sin cambio de salida:** `productionElevations.snapshot.test.ts` congela la salida de `buildProductionElevations` y `resolveWallFrames`, capturada antes de la migración.

### 3.8 Componente implementado (PS-4, #1667)

`packages/ui/src/planSheet/` implementa el brief UX publicado en #1667.

- **`<PlanSheet state variant pinnedLabel selectedId onSelect highlight>`:** dibuja lo que devuelve `projectToPlan`. Sólo lee; la pantalla anfitriona trae los datos y la acción primaria.
- **Primitivas SVG:** `Wall`, `Opening`, `Footprint`, `DimensionChain`, `UtilityMarker` y `TitleBlock`, reutilizables por el PDF (PS-10).
- **Estados distintos:** `loading`, `error` (con «Sin conexión» y Reintentar), `inconsistent` (409 de PS-2, con motivos legibles), borrador bloqueado en momentos técnicos, vacío, y banners de desactualizado / sin conexión sobre el plano.
- **Vista:** zoom con rueda, botones y teclado (`+`/`-`/`0`), paneo con arrastre o flechas, y «Ajustar» como encuadre inicial con la proporción real del lienzo.
- **Selección por `furnitureInstanceId`:** clic en el mueble o en su fila, y `Esc` la quita. `highlight` resalta lo que pase el anfitrión.
- **Accesibilidad:**
  - el SVG es `role="img"` con un resumen;
  - «Tabla de cotas» en `<details>` con muros, cadenas, muebles y servicios;
  - botones de 44 × 44 con `aria-label`;
  - foco visible.
- **Visual:** sólo tokens, con las alacenas translúcidas y punteadas.

### 3.9 Montaje en Producción e Ingeniería (PS-5, #1668)

- **Shell web:** `useEngineeringPlanScene` (`apps/web/src/engineeringPlanScene.ts`).
  - Pide `getPinnedPlanScene(projectId, release.design_revision_id)` sólo cuando el contexto de liberación está verificado. La clave de caché es sesión + proyecto + revisión exacta.
  - Traduce cada fallo a su estado de `<PlanSheet>`: sin conexión, `inconsistent` desde `details.planSceneIssues` del 409, y error con reintento.
  - Marca desactualizado cuando `staleness.current_design_revision_id` difiere de la revisión fijada.
- **Ingeniería › Vistas:** `<PlanSheet variant="production">` con «Liberación N» reemplaza la planta viva (`PresentationKitchenPlanSlide`) y las fichas de isla (`ProductionIslandPreview`, borrado). Las fichas de isla siguen en el PDF de elevaciones hasta PS-10.
- **Ingeniería › Plano:** pestaña nueva con `<PlanSheet variant="engineering">` y «Revisión N». Es contenido fijado, sin el aviso de «vista provisional».
- **Sin liberación fijada:** no se dibuja un plano desde el proyecto vivo; se muestra un aviso que lo explica.
- **Contrato:** el 409 de un plano inconsistente lleva `details.planSceneIssues`. El cliente agrega la revisión por query, porque el cliente generado no soporta parámetros de query.

### 3.10 Montaje en Venta e Instalación (PS-7, #1670)

- **`PlanSceneSourceProvider`** (`packages/ui/src/planSheet/planSceneSourceContext.tsx`): la app aporta un único hook de plano por sesión, `makeUsePlanScene` en `apps/web/src/engineeringPlanScene.ts`.
  - La clave de caché es sesión + proyecto + `draft` o la revisión exacta.
  - `<ConnectedPlanSheet>` le pide el borrador o la revisión. Sin provider muestra «El plano no está disponible acá»; la UI nunca hace fetch.
- **Venta:** el modo presentación muestra `<ConnectedPlanSheet variant="sales" designRevisionId={null}>`, con el badge «Borrador». Las pestañas de ambiente de la presentación controlan el plano (`spaceId` controlado), así que se ocultan las del plano.
- **Instalación:** `InstalacionesProjectDetail` muestra «Plano de instalación» con `variant="installation"`, fijado a `resolvedProductionRelease.designRevisionId` (fuente canónica) y con el badge «Liberación N». Sin liberación se muestra un aviso, nunca el plano vivo.
- **Un solo visor de planta de sólo lectura:** se borró `PresentationKitchenPlanSlide` junto con sus tests y su CSS. Quedan sólo los editores de Proyectar (`KitchenPlanPanel`, `ProjectSpatialStudio`), cuya edición está excluida.

### 3.11 Simbología de frentes y zoclo (PS-8, #1671)

- **Contrato:** `PlanFurnitureFootprint.fronts[]` (`PlanFootprintFront`: `frontId`, `kind`, `fromMm`/`toMm` a lo ancho desde el origen del mueble, `bottomMm`/`topMm` desde su base) sobre la cara frontal (y = fondo, la del lado opuesto al muro). `PlanFrontKind`: `door_left | door_right | door | drawer | flap`.
  - `door` es una hoja con bisagra cuya apertura la definición no declara (sin parámetro `doorSwing`): se dibuja sin arco, nunca con un lado adivinado.
  - `fixed` del borrador se retiró: ningún origen del servidor lo produce todavía.
  - Nuevo código de integridad `FRONT_INVALID` (frente fuera de la caja o invertido); los ids de frente repetidos son `DUPLICATE_ID`. Nuevo aviso `FRONTS_UNRESOLVED`.
- **Origen (servidor):** `engine.ResolvePlanFronts` corre el mismo resolve gobernado por defecto de definición que usa el routing de la liberación (`ResolveAuthoringLayout`), con las medidas, elecciones de material y parámetros exactos de la unidad.
  - Los frentes son las tablas publicadas de los slots `puerta` / `frente_cajon` (nunca las tiras de apertura).
  - El lado de bisagra es el `pivotSide` del movimiento que el resolve deriva de `doorSwing`.
  - En borrador, la línea de cotización no guarda parámetros: se usan los defaults de la definición. En revisión fijada se usan los `parameters` del ítem.
  - Si no resuelve, el mueble queda sin `fronts` y el plano avisa (`FRONTS_UNRESOLVED`).
  - Es presentación: no alimenta BOM, pricing, maquinado ni fingerprint.
- **Convención de lado:** vista de frente, la izquierda del observador es +X (#414, `presentation_motion_adapter.rb`). Una puerta `door_left` gira sobre su canto `toMm` y una `door_right` sobre `fromMm`.
- **Dibujo (`FrontSymbols` en `PlanSheetPrimitives`):**
  - Puerta: hoja abierta a 90° más el arco de giro (punteado).
  - Cajón: línea de frente y una flecha de tiro. En planta, los cajones apilados del mismo ancho comparten un símbolo.
  - Abatible: un trazo punteado delante del frente.
  - Zoclo: una línea punteada justo detrás del frente. Es una convención de dibujo, no un retiro medido: no existe un dato de retranqueo. La altura del zoclo va en el tooltip y en la columna «Zoclo» de la tabla.
  - Capas: Venta dibuja la simbología `simple` (puertas, cajones y abatibles, sin zoclo); Ingeniería, Producción e Instalación usan `full`.
  - La tabla de muebles agrega las columnas «Frentes» («3 cajones», «1 puerta bisagra izq.») y «Zoclo».
- **Elevación:** `elevationOf` lleva `fronts` y `plinthMm` de cada unidad. Las vistas de esquina e isla los dibujan en elevación (PS-9, §3.12); la hoja de elevación por muro llega con el PDF (PS-10).
- **Pendiente del owner:** el engine no tiene concepto de abatible (`doorSwing` sólo admite left / right / pair). `flap` existe en el contrato y en el dibujo (cubierto por fixture), pero el servidor todavía no lo emite.

### 3.12 Vistas de esquina y ejes de isla (PS-9, #1672)

- **Dominio puro:** `planSpaceViews(scene, spaceId)` en `packages/domain/src/planScene/views.ts`, sin React ni resolve. Devuelve `corners`, `islands` e `islandViews`.
  - Convención de pantalla: x crece hacia la derecha del observador y z sube desde el piso.
  - Los frentes se ubican en x con la geometría del mueble, tal como los manda el servidor (PS-8); nunca se decide un lado de bisagra.
- **Vista de esquina** (`corner:<muroEntrante>:<muroSaliente>`): en cada encuentro de dos muros no colineales, lo que ve alguien parado en el ambiente mirando a lo largo del muro entrante hacia la esquina.
  - Los muebles del muro del fondo se ven de frente, con sus frentes.
  - Los del muro entrante se ven de costado, como perfil punteado.
  - Alcance: `CORNER_REACH_MM` (1200) desde el encuentro en cada muro.
  - La cara del muro entrante es una línea vertical. Sirve para revisar el esquinero, el ajuste y el tramo perpendicular.
- **Islas:** se agrupan los muebles libres que se tocan (`ISLAND_CONTACT_MM`, 5).
  - El id de la isla es el `furnitureInstanceId` más bajo del grupo (el ancla), un id de origen.
  - A es el lado al que mira el frente del ancla; B, C y D siguen en sentido horario visto desde arriba.
  - Cada eje tiene su vista. Cada mueble se ve de frente, de costado o de espaldas según su orientación; los frentes sólo aparecen de frente.
  - Los ejes son estables: la misma revisión da los mismos ids, letras y vistas en cada render y con cualquier orden de muebles (test).
- **UI:**
  - `<PlanSheet>` dibuja en la planta los marcadores A/B/C/D de cada isla (`IslandAxisMarker`): la letra donde se para el observador y una flecha hacia la isla. «Ajustar» los incluye.
  - Debajo de la planta, el bloque «Vistas» (`PlanSideViews`) tiene una pestaña por esquina y una por isla. Las 4 vistas de isla se ven en grilla 2 × 2, o en una columna en el teléfono.
  - Cada vista (`SideViewDrawing`) se encuadra sola, sin zoom, y es `role="img"` con resumen.
  - Símbolos de elevación: la puerta converge hacia la bisagra; el abatible converge arriba; el cajón lleva una línea de tirador; el zoclo es una banda bajo la caja.
- **Fixtures PS-1:** los muebles de piso ahora están apoyados sobre su zoclo (z = `plinthMm`), igual que la proyección del servidor en borrador. Antes estaban en z = 0 con zoclo 100, lo que era incoherente.

### 3.13 PDF del plano con pie de plano (PS-10, #1673)

- **Un solo dibujo:** `PlanDrawingContent` (planta) y `SideViewSvg` (vistas laterales) son el árbol SVG que renderizan tanto la pantalla como el PDF.
  - `renderPlanPrintSheets(scene, variant)` (`packages/ui/src/planSheet/planPrintSheets.tsx`) los serializa con `renderToStaticMarkup`, una hoja por planta, muro, esquina y vista de isla, ambiente por ambiente.
  - Un momento que exige revisión fijada no imprime un borrador.
- **Escala real:** `planPrintScale` (`packages/domain/src/planScene/print.ts`) elige la escala estándar más fina (1:10 … 1:1000) en la que la hoja entra en el área de dibujo A4 apaisada (273 × 150 mm).
  - El renderer dimensiona textos y márgenes para que se impriman a 2,2 mm.
  - El builder dibuja exactamente a esa escala, centrado en el área. Si ni la escala más gruesa entra, la hoja se reduce y el pie dice «Reducida (sin escala)».
- **PDF (`planSheetPdfExport` en `@granete/excel`):** un parser mínimo del markup propio y su traducción a pdf-lib.
  - `line` usa `drawLine` (coordenadas absolutas: la cota medida en el PDF verifica la escala). `polygon`/`polyline` usan `drawSvgPath`; `rect`, `circle` y `text` tienen su llamada directa.
  - Una tabla de estilos de impresión traduce las clases del CSS de pantalla. Los colores por categoría salen del hex de reserva de `var(--token, #hex)`.
  - Los textos pasan por `pdfSafeText` (WinAnsi; «→» se imprime como «->»).
- **Pie de plano:** Proyecto · Cliente (sólo el nombre) · Fijado a («Liberación N», o «Liberación N · Revisión M» en Ingeniería) · Liberada dd/mm/aaaa · Escala 1:n · Medidas (`provenance.measureIntent`) · Hoja n/N.
  - La fecha es sólo el `releasedAt` de la liberación exacta a la que está fijada la hoja. Si falta, dice «Sin fecha»: nunca se usa otra fecha (ni `createdAt` ni `capturedAt`).
  - El borrador de Venta se marca «BORRADOR - no válido para fabricación ni instalación».
- **Acción:** `<PlanSheet onExportPdf>` muestra «Descargar PDF» (secundaria, en el título; «Generando PDF…» mientras corre).
  - Ingeniería y Producción la reciben con su prop `plan`. `ConnectedPlanSheet` (Venta, Instalación) la recibe del `PlanSceneSourceProvider` (`exportPlanPdf`).
  - La web arma el PDF con `downloadPlanSheetPdf` (`apps/web/src/exportPlanSheet.ts`).
- **Elevaciones por muro:** `planSpaceViews` agrega `walls`: cada muro visto desde el ambiente, con su dirección corriendo hacia la izquierda del observador, sus vanos y sus frentes. Se muestran también en «Vistas».
- **Consolidación (decisión del owner, 2026-12-01):** se borró `wallElevationsPdfExport` (excel) junto con `exportWallElevations` (web).
  - El documento «Plano y elevaciones (PDF)» (Ingeniería y Producción) y el `plano_<obra>.pdf` del pack de producción son este mismo PDF. Se arman con la escena de la **liberación canónica** (`releasedPlanFetcher` → `getPinnedPlanScene` con su `designRevisionId` exacto) y su `releasedAt`.
  - Sin liberación canónica (o en modo local) no hay plano. El export lo dice («El plano y las elevaciones se imprimen desde una liberación…») y el pack lo lista como omisión («plano y elevaciones (sin liberación)»). Nunca se redibuja desde el proyecto vivo.
  - En Vistas de producción hay una sola acción de PDF: «Descargar plano (PDF)» en el encabezado. Se habilita sólo con un plano fijado; la hoja embebida no repite el botón.
  - Con plano fijado, la sección heredada «Elevaciones por muro» (proyecto vivo) desaparece: las elevaciones de la liberación están en «Vistas» del plano. Sólo queda para obras sin liberación.

### 3.14 Muros de SketchUp en la publicación (PS-6, #1669) — slice 1 backend

- **Canal separado:** `PrepareDesignPublishRequest.room_geometry` (`RoomGeometry` | null) viaja junto al `manifest`, nunca dentro de él. Si se omite, la publicación sigue igual que antes, sin muros.
- **Validación antes de preparar** (`RoomGeometryPublishIssues`, `internal/api/room_geometry_publish.go`):
  - corren las mismas reglas de integridad del plano (`PlanSceneIssues`) sobre la geometría, como la revisión fijada que va a ser;
  - además se exige `provenance.source = sketchup` (`ROOM_GEOMETRY_SOURCE`) y que no traiga `revisionRef` (`ROOM_GEOMETRY_REVISION_REF`): la revisión todavía no existe;
  - si falla, responde `400 BAD_REQUEST` con `details.roomGeometryIssues` y no se prepara nada.
- **Persistencia** (migración 000197): `design_publish_sessions.room_geometry` y `design_revisions.room_geometry` (JSONB nullable, sólo objeto).
  - El finalize copia la geometría de esa misma sesión al INSERT de la revisión (`insertDesignRevisionAndItems`).
  - El trigger de inmutabilidad la incluye: ningún UPDATE la cambia, tampoco la transición published→approved.
  - Una revisión publicada sin muros queda en NULL, nunca hereda los muros de la anterior.
- **Plano:** con revisión fijada y `room_geometry`, `ProjectPlanScene` usa esos muros en lugar del plano de Proyectar (ADR-0011: gana la revisión publicada).
  - Estampa `provenance.revisionRef` con la revisión exacta de la que se leyó y `source = sketchup`, así que no puede divergir.
  - Los muebles de la revisión conservan sus transforms, que comparten el marco de SketchUp, y se asignan por `room_id` a los ambientes de la geometría.
  - El borrador nunca usa muros de una revisión.
- **Frontera negativa:** `TestRoomGeometryNeverReachesManufacturingCode` falla si `room_geometry`/`RoomGeometry` aparece fuera de la lista de archivos de publicación, inserción de la revisión y plano. Los tests de storage prueban que los muros no entran al manifest ni crean ítems de revisión ni `FurnitureInstance`.
- **Slice 2 (SketchUp, extensión 0.1.133):** «Granete: dibujar muros» (menú Extensiones).
  - `Tools::RoomWallTool` adapta mouse, teclado y vista a la lógica pura de `Tools::RoomWallChain`.
  - Los muros se dibujan a clics sobre el piso y se encadenan. Clic en el primer punto cierra el ambiente; Enter o Esc termina el tramo; un segundo Esc sale de la herramienta.
  - En el VCB se escribe «largo», «largo;espesor» o «largo;espesor;alto» en mm; «;espesor;alto» sólo cambia las medidas de los muros siguientes.
- **Muro (`RoomWalls`, `model/room_walls.rb`):**
  - Es un Group nativo en la **raíz** del modelo, nunca un `FurnitureInstance` ni parte del manifest.
  - Lleva el diccionario `granete_room` con el `wall_id` (UUID v4 generado al crearlo, nunca derivado de nombre ni geometría; sin `SecureRandom`, que pasa por OpenSSL y puede congelar SketchUp en Windows), el ambiente, los extremos locales, el espesor y el alto.
  - El espesor crece a la derecha del trazo, así que la habitación queda a la izquierda (`faceSide: left`): se dibuja en sentido antihorario.
  - El modelo guarda un único ambiente SketchUp en v1, con id estable.
- **Undo y fallos:** cada muro es una operación, así que un undo quita un muro. Si falla la construcción, se aborta la operación y el punto se olvida: nunca queda medio muro.
- **Serialización:** se leen los extremos locales a través de la transformación **actual** del grupo; moverlo o rotarlo conserva la identidad.
  - Sin muros, `room_geometry` es nil y la publicación sigue igual.
  - Dos grupos con el mismo `wall_id` (una copia) bloquean la publicación con `room_walls_duplicated` antes de cualquier HTTP.
  - La huella de los muros (sin `capturedAt`) entra en la clave de idempotencia del prepare.
- **Publicación:** `Publisher` lee los muros sin modificarlos y los envía en `room_geometry`, junto al manifest. Un fallo de publicación nunca toca la geometría.

### 3.15 Vanos en la herramienta de muros (PS-11, #1674) — extensión 0.1.134

- **Menú:** «Granete: agregar ventana / puerta / pasaje» (`Tools::RoomOpeningTool`).
  - Clic sobre un muro de «Granete: dibujar muros»: el vano se centra en el clic y queda dentro del muro.
  - En el VCB se escribe «ancho», «ancho;alto» o «ancho;alto;antepecho» en mm, para los vanos siguientes.
  - Valores por defecto (los mismos altos y antepechos que usa el plano): ventana 1200 × 1200 / 900, puerta 900 × 2100 / 0, pasaje 900 × 900 / 1050.
- **Guardado (`RoomWalls::Openings`):** el vano pertenece a su muro.
  - Se guarda en el diccionario `granete_room` del grupo (`openings_json`) con un `opening_id` estable, generado al crearlo.
  - El `offset_mm` se mide desde el **inicio** del muro: es rígido ante moverlo o rotarlo.
  - Antes de escribir nada se rechazan los vanos más anchos o altos que el muro y los que se superponen (`DoesNotFitError`).
- **Geometría:** el muro se reconstruye con bloques sólidos alrededor de los vanos: entre vanos a altura completa, bajo el antepecho y sobre el dintel. Cada bloque es un sub-grupo; no hay cortes booleanos sobre la geometría del host.
- **Undo y fallos:** cada vano es una operación (un undo). Un vano que no entra aborta la operación y lo dice; el muro queda igual.
- **Serialización:** `openings[]` de cada ambiente (`openingId`, `wallId`, `kind`, `offsetMm`, `widthMm`, `heightMm`, `sillMm`), por el canal `room_geometry` de PS-6.
  - El backend ya los valida (`OPENING_OUT_OF_WALL`, `DUPLICATE_ID`) y el plano los dibuja.
  - Nunca entran al manifest.
- **Fixture PS-1:** «L con isla…» suma una puerta (`open-b1`, `wall-b`) y un pasaje (`open-l1`, `wall-l1`) a la ventana existente. Así el golden cubre los tres tipos.

### 3.16 Servicios del relevamiento sobre los muros (PS-12, #1675)

- **Modelo:** un `SurveyElement` de tipo `utility` puede llevar `placement` (Go `SurveyUtilityPlacement`; TS `SurveyUtilityPlacement`; en JSONB snake_case). Sus campos:
  - `utility_kind`: el mismo vocabulario que `RoomUtilityKind`;
  - `wall_source`: `proyectar` o `sketchup`;
  - `plan_space_id` y `plan_wall_id`;
  - `offset_mm`: a lo largo del muro desde su inicio;
  - `mount_height_mm`: desde el piso.
- **Contrato y validación:** `contracts/siteSurvey.json` fija el vocabulario para Go y TS. Se valida al guardar el espacio y en la validación de forma; sólo un servicio puede llevar ubicación.
- **Datos existentes:** los servicios anteriores no tienen `placement` y conservan todos sus campos (`distance_mm`, `height_mm`, `notes`; test de ida y vuelta). No hay migración de esquema porque el relevamiento es JSONB; tampoco se infiere un muro de textos ni de distancias viejas.
- **Plano (servidor, `plan_scene_utilities.go`):**
  - Cada servicio ubicado se dibuja en la escena sólo si su muro es del mismo origen que los muros del plano: Proyectar en el borrador y en revisiones sin muros de SketchUp, SketchUp cuando la revisión los trae. Además ese muro tiene que seguir existiendo.
  - Si no se puede dibujar, aparece el aviso `UTILITY_UNPLACED` con el motivo: el otro origen, el muro que ya no existe o la distancia fuera del muro.
  - `UTILITY_CLASH` avisa cuando el punto queda dentro de la huella de un mueble: entre su fondo (con 50 mm de holgura de muro) y su frente, dentro de su ancho y entre su base y su tope. Se calcula con las medidas y los transforms que resolvió el servidor.
  - Los avisos llevan `utilityId`.
  - La capa de servicios ya era visible en Ingeniería e Instalación.
- **Captura (Relevamiento):** en cada espacio, «Servicios en muros» permite ubicar, editar y quitar servicios (`SurveyUtilitiesEditor`). Se elige el tipo, la etiqueta, el muro, la distancia y la altura.
  - El muro se elige entre los del plano de Proyectar y los muros de SketchUp de la liberación canónica (revisión exacta, leída por el `PlanSceneSourceProvider`).
  - Para el layout de un solo ambiente se usa el mismo id por defecto que el servidor (`space-main`).
  - Guarda la lista completa de elementos del espacio y conserva las notas.
- **Frontera:** `plan_scene_utilities.go` entra en la lista de `TestRoomGeometryNeverReachesManufacturingCode` porque es presentación del plano. Los servicios nunca alimentan el BOM, el precio ni el maquinado.

### 3.17 Conciliación de la medida de obra con el diseño (PS-13, #1676)

- **Decisiones del owner (2026-12-02):** el relevamiento no tenía medidas por muro, sólo ancho × alto × fondo por ambiente. Se agrega la medida de largo por muro de SketchUp, y la tolerancia es de **5 mm**.
- **Modelo:** `SpaceMeasures.wall_lengths[]` (Go `SurveyWallLength`; TS `SurveyWallLength`): `wall_source` (sólo `sketchup`, fijado en `contracts/siteSurvey.json`), `plan_space_id`, `plan_wall_id` y `length_mm > 0`. Un muro tiene a lo sumo una medida.
  - Vive en las medidas del ambiente, así que hereda su `intent`. Guardarla re-captura el ambiente (vuelve a `field`) y hay que aprobarlo de nuevo. Un ambiente congelado para fabricación no se edita en la UI.
  - Relevamientos anteriores no tienen la clave y no pierden nada (JSONB, sin migración).
- **Plano (servidor, `plan_scene_measures.go`):** sólo cuando los muros de la escena vienen de SketchUp. Se compara cada largo de un ambiente `approved` o `fabrication` con el largo dibujado de ese muro.
  - Si la diferencia supera 5 mm, aparece `MEASURE_MISMATCH` con `wallId`, `designMm`, `measuredMm` y `toleranceMm`, y un mensaje con las dos medidas, la diferencia, la tolerancia y el estado de la medida.
  - El plano sigue dibujando el muro del diseño: nunca se mezclan las fuentes.
  - Una medida de un muro que la escena ya no tiene no se compara. Las medidas `preliminary` y `field` tampoco.
- **No bloquea:** ninguna regla de lifecycle ni gate de liberación lee el aviso. Bloquear la liberación queda para una issue de lifecycle explícita.
- **Captura (Relevamiento):** `SurveyWallLengthsEditor`, en cada espacio con muros de SketchUp de la liberación canónica, permite medir, editar y quitar largos. Guarda por `captureSurveyMeasures` con el resto de las medidas intacto. React no calcula diferencias ni tolerancias.
- **Frontera:** `plan_scene_measures.go` entra en la lista de `TestRoomGeometryNeverReachesManufacturingCode`. Las medidas por muro nunca alimentan el BOM, el precio ni el maquinado.

## 4. Montaje en los 4 momentos

| Momento | Superficie existente donde se monta | Fuente / revisión |
| --- | --- | --- |
| Venta | Detalle de proyecto + modo presentación (`PresentationKitchenPlanSlide`) | Proyectar/Survey, borrador marcado |
| Ingeniería | `EngineeringResumenTab` (pestaña "Plano") | `DesignRevision` exacta |
| Producción | `ProductionOrderViewsPanel` (reemplaza Island/Elevation preview) | `ProductionRelease` exacto |
| Instalación | `InstalacionesProjectDetail` + `InstallationChecklistPanel` (y móvil después) | `ProductionRelease` exacto |

## 5. Fases revisadas e issues

Fases de la propuesta original, reordenadas para entregar valor sin duplicar. Cada issue es una unidad con un escritor; dependencias explícitas.

### Fase 0 — Decisión y contrato

**PS-0 · [ARCH] ADR-0011 Room geometry & plan sheets** — `type:docs`, `architecture`, size:s  
Decide: modelo único `RoomGeometry`, canal no-manufactura separado del manifest, fijación por revisión, fuentes y precedencia, migración de `KitchenWall`/`WallOpening`/`SurveyElement`. Aceptación: ADR aceptado, este documento pasa a CANÓNICO, `AGENTS.md` enruta al dominio.  
Exclusiones: código.

**PS-1 · [Contract] `RoomGeometry` + `PlanScene` en OpenAPI y fixtures** — `type:feature`, `architecture`, size:m — dep PS-0  
Schemas JSON + OpenAPI + cliente generado; 4 fixtures golden (lineal, L, U, L+isla con vanos y utilities). Test negativo: `RoomGeometry` no altera BOM/precio/fingerprint de manufactura.  
Aceptación: fixtures validan en Go y TS; cliente generado sin tipos a mano.

### Fase 1 — MVP (valida precisión, ya es útil en taller)

**PS-2 · [Backend] Proyección `PlanScene` desde Proyectar/Survey** — backend, size:m — dep PS-1  
`GET /projects/{id}/plan-scene?designRevisionId=` ; sin revisión → borrador desde `KitchenSpace` (+ medidas Survey), `isDraft=true`. Footprints desde dims resueltas. Auth + capability + RLS; preferir artefacto de revisión antes que tabla nueva (si hay tabla: checklist completo de AGENTS).  
Aceptación: golden fixtures reproducidas; tenant cruzado → 404; revisión inexistente → error explícito, nunca fallback a latest.

**PS-3 · [Domain] `planScene` TS puro + migración de elevaciones** — domain, size:m — dep PS-1  
`projectToPlan`, `dimensionChains`, `layerSet`; `productionElevations` reimplementado encima sin cambio de salida (snapshot tests).  
Aceptación: tests de cotas en fixtures (suma de cadena = largo de muro ± 0 mm); sin importar React.

**PS-4 · [UI] `<PlanSheet>` planta v1** — frontend, `ux:shape`, size:m — dep PS-3  
Muros, vanos (ya existen en web), footprints con código/ID, cotas totales y por módulo, zoom/pan/fit, selección, tokens, a11y (rol img + tabla alternativa de cotas), 5 estados.  
Aceptación: browser real; mismas fixtures; brief UX publicado antes de código.

**PS-5 · [Web] Montaje en Producción e Ingeniería** — frontend, size:s — dep PS-2, PS-4  
Reemplaza `ProductionIslandPreview`/vista planta en `ProductionOrderViewsPanel`; pestaña Plano en Ingeniería; fija release/revisión exacta, banner stale.  
Aceptación: misma orden muestra mismo plano tras republicar diseño (no latest).

**PS-6 · [SketchUp] Herramienta de muros rectos + `roomGeometry` en publicación** — sketchup, size:l — dep PS-1  
Tool clic-clic con VCB (largo, espesor, alto), encadenado y cierre, grupos nativos con diccionario `granete_room` (nunca FurnitureInstance), undo atómico, IDs estables. Publicación envía `roomGeometry` en canal separado; manifest intacto. Backend lo persiste con la `DesignRevision` y PS-2 lo prioriza sobre Proyectar cuando hay revisión.  
Aceptación: TestUp; fixture L generada desde SketchUp = golden ± 0.5 mm; publicar sin muros sigue funcionando; muros nunca aparecen en manifest (test negativo).

**PS-7 · [Web] Montaje en Venta e Instalación** — frontend, size:s — dep PS-5  
Detalle de proyecto/presentación (variant sales, borrador marcado) e Instalaciones (variant installation). Retira la vista planta duplicada de Proyectar sólo lectura.  
Aceptación: un único componente renderiza los 4 momentos (grep: sin otro visor de planta).

### Fase 2 — Plano técnico de montaje

**PS-8 · [Backend+UI] Simbología de frentes y zoclos** — size:m — dep PS-5  
`fronts[]` y `plinthMm` en footprint desde opening-front system (servidor); símbolos de abatimiento/cajón/zoclo en `<PlanSheet>` y elevación.  
**PS-9 · [UI] Vistas de esquina y ejes de isla** — size:m — dep PS-8  
`view="corner"` (vista lateral en encuentros de muros) y `view="island"` (ejes A/B/C/D auto-asignados, estables por revisión).  
**PS-10 · [Export] PDF de plano con pie de plano** — size:m — dep PS-8  
Mismo SVG → pdf-lib; pie: proyecto, cliente (sin PII extra), revisión/release exactos, fecha real del release, escala, estado de medida, hoja n/N. Consolida `wallElevationsPdfExport`.  
Aceptación: PDF de fixture con readback de textos del pie; escala verificada.

*Criterio para "reemplaza LayOut":* se valida con 2 talleres piloto (#306) sobre un proyecto real; no se promete antes.

### Fase 3 — Obra / ejecutivo

**PS-11 · [SketchUp] Vanos en la herramienta de muros** — size:m — dep PS-6  
Ventana/puerta/pasaje sobre muro (el modelo web ya existe; aquí sólo autoría SketchUp → `openings[]`).  
**PS-12 · [Survey+UI] Puntos hidrosanitarios/eléctricos posicionados** — size:m — dep PS-2  
Promueve `SurveyElement.utility` a `utilities[]` con muro, offset y altura; capa en engineering/installation; aviso de choque utility↔mueble (servidor).  
**PS-13 · [Backend] Conciliación medida campo vs diseño** — size:s (creció a m: medida por muro en el relevamiento, §3.17) — dep PS-6  
Warning cuando muro SketchUp difiere de medida Survey `approved/fabrication` por encima de tolerancia; bloquea liberación sólo si la issue de lifecycle lo decide.

### Grafo

```text
PS-0 → PS-1 ─┬─ PS-2 ─┐
             ├─ PS-3 → PS-4 ─┴─ PS-5 ─┬─ PS-7
             │                        └─ PS-8 ─┬─ PS-9
             └─ PS-6 ─┬─ PS-11                 └─ PS-10
                      └─ PS-13       PS-2 → PS-12
```

Paralelizable tras PS-1: {PS-2}, {PS-3→PS-4}, {PS-6} — sin archivos compartidos.

## 6. Decisiones del owner (2026-11-30)

Las cuatro preguntas abiertas quedaron resueltas (registradas en ADR-0011):

1. **Plano en Venta: sólo lectura.** Proyectar sigue siendo el único editor de muros y posiciones; `<PlanSheet>` es de sólo lectura en los cuatro momentos.
2. **Precedencia: manda la revisión publicada.** Con una `DesignRevision` publicada que trae `roomGeometry` de SketchUp, esos muros son la autoridad. Proyectar queda como borrador histórico, y si las fuentes difieren por encima de la tolerancia se avisa en `PlanScene.warnings`.
3. **Muros sólo rectos en v1**, con cualquier ángulo en planta. Los curvos quedan para cuando un cliente los pida.
4. **Instalación en móvil: después de PS-7**, como issue aparte, fuera de esta épica.
