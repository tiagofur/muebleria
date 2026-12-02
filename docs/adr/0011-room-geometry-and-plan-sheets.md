# ADR-0011 — Room geometry & plan sheets: un solo modelo de recinto y un solo plano en los 4 momentos

- Status: **Accepted target** (decisiones del owner del 2026-11-30; implementación incremental bajo la épica [#1677](https://github.com/tiagofur/muebleria/issues/1677))
- Date: 2026-11-30
- Decision owners: Granete architecture + owner
- Canonical detail: [`docs/architecture/plan-sheets-room-geometry.md`](../architecture/plan-sheets-room-geometry.md)
- Issue: [#1663](https://github.com/tiagofur/muebleria/issues/1663) (PS-0)

## Context

El taller necesita planos de planta y de montaje en cuatro momentos: **Venta**, **Ingeniería**, **Producción** e **Instalación**. Hoy reemplazan LayOut. El repo ya tiene piezas parciales que no comparten modelo:

- **Muros y vanos de Proyectar** (web): `KitchenWall`, `KitchenSpace` y `WallOpening` en `packages/domain/src/types.ts`.
- **Medidas de obra:** `SiteSurvey` (`packages/domain/src/siteSurvey.ts`, `backend-go/internal/domain/siteSurvey.go`), con vanos, obstáculos, puntos de servicio y la confianza de la medida (`measureIntent`: preliminary → field → approved → fabrication).
- **Vistas de taller:** elevaciones por muro (`productionElevations.ts`), su PDF (`packages/excel/src/wallElevationsPdfExport.ts`) y vistas de planta e isla en Producción.
- **SketchUp:** el snap a caras de muro existe, pero los muros no viajan al servidor. El manifest de publicación los excluye por contrato (`contracts/sketchupPublishManifest.schema.json`, prueba negativa DT-8 B): la arquitectura no gestionada nunca puede volverse BOM o maquinado.

El riesgo es sumar un tercer modelo de muros y un cuarto visor.

## Decision

1. **Un solo modelo de recinto, `RoomGeometry`.** Lo publica el servidor por ambiente: muros rectos, vanos, puntos de servicio y obstáculos. Usa mm, plano XY y Z arriba. Declara su `provenance`: fuente (`proyectar` | `site_survey` | `sketchup`), `measureIntent`, fecha de captura y revisión.
   - Los IDs (`wallId`, `openingId`, `utilityId`) se generan en la fuente y son estables.
   - Nunca se derivan de nombres ni de geometría.
2. **`RoomGeometry` es presentación de obra, nunca manufactura.**
   - Ningún campo suyo entra en BOM, pricing, maquinado ni en el fingerprint de manufactura. Una prueba negativa lo demuestra, igual que DT-8.
   - Desde SketchUp los muros viajan por un **canal `roomGeometry` separado** de la publicación. El manifest sigue excluyéndolos: un muro nunca es un ítem del manifest ni una `FurnitureInstance`.
3. **Una sola proyección, `PlanScene`.** Es un DTO generado desde OpenAPI: `RoomGeometry` más los footprints de los muebles.
   - Los footprints salen de las **dimensiones resueltas por el backend** y del `transform` de la revisión. Nunca salen de los bounding boxes del host, que incluyen tiradores, herrajes y geometría auxiliar.
   - La simbología de frentes la deriva el servidor desde el opening-front system (ADR-0009). React nunca la recalcula.
4. **Un solo componente, `<PlanSheet>`.** Es de **sólo lectura** en los cuatro momentos (owner, 2026-11-30): Proyectar sigue siendo el único editor de muros y posiciones en la web. Las variantes (`sales` | `engineering` | `production` | `installation`) sólo cambian:
   - qué capas se muestran;
   - qué revisión se fija.

   El mismo árbol SVG sirve para la pantalla y para el PDF. La capa TS `packages/domain/src/planScene/` es pura (cotas, capas y elevaciones), y `productionElevations` se migra detrás de ella sin duplicarse.
5. **Fijación por revisión, nunca `latest`.**
   - **Venta** puede mostrar el borrador vigente, marcado como borrador.
   - **Ingeniería** fija la `DesignRevision` exacta.
   - **Producción e Instalación** fijan el `ProductionRelease` exacto.
   - Una revisión inexistente es un error explícito, nunca un fallback.
6. **Precedencia de fuentes: manda la revisión publicada** (owner, 2026-11-30).
   - Con una `DesignRevision` publicada que trae `roomGeometry` de SketchUp, esos muros son la autoridad.
   - Los muros de Proyectar quedan como borrador histórico.
   - Si las fuentes difieren por encima de la tolerancia, `PlanScene.warnings` lo avisa. Nunca se mezclan en silencio.
   - Sin revisión publicada, la fuente es Proyectar con las medidas del Survey, con `isDraft = true`.
7. **Muros rectos en v1** (owner, 2026-11-30): cualquier ángulo en planta, sin arcos. Los muros curvos son una decisión futura, cuando un cliente los pida.
8. **Migración, no duplicación.**
   - `KitchenWall` y `WallOpening` alimentan el `RoomGeometry` de origen `proyectar`.
   - `SurveyElement` (opening / obstacle / utility) alimenta los vanos, obstáculos y `utilities[]` posicionados.
   - Los tipos web existentes se proyectan; no se mantienen modelos paralelos.
9. **Fuera de esta épica: el plano en la app móvil** (`apps/mobile`, owner, 2026-11-30). Se planifica como issue aparte cuando `<PlanSheet>` esté estable en los cuatro momentos web, después de PS-7.

### Enmienda 1 — Muro de un mueble liberado (owner, 2026-12-02, #1665)

Una revisión fijada dice dónde está cada mueble (su transform) pero no contra qué muro se apoya. Dejarlos libres dejaba los planos liberados sin cadenas por módulo, sin elevaciones ni vistas de esquina, y trataba cada mueble como isla. Con los muros que SketchUp congeló con esa revisión, el servidor apoya un mueble en un muro **sólo con esta regla explícita**, nunca por cercanía:

- su orientación corre en la dirección del muro (±0,5°, mismo sentido: el fondo queda sobre el muro);
- su esquina trasera izquierda está sobre la línea de la cara interior del muro (±5 mm);
- su ancho cabe dentro del muro (±5 mm en cada extremo).

Si coincide exactamente un muro, el mueble queda `placement = wall` con ese `wallId`. Si no coincide ninguno, o coinciden varios, queda libre. El zócalo de un mueble de piso o columna es la altura a la que la revisión apoya su caja (z del transform), la misma regla que el borrador usa para la holgura. La regla reemplaza, para este caso, el «nunca un muro adivinado por geometría» de PS-2: es determinista, tiene tolerancias fijas y está probada por casos límite (`plan_scene_wall_attach_test.go`).

## Consequences

- **Venta, Ingeniería, Producción e Instalación ven el mismo plano.** Sólo cambian las capas y la revisión fijada. Un cambio de muro se corrige en un único lugar.
- **SketchUp gana una herramienta de muros (PS-6)** sin tocar el contrato de manufactura: el canal `roomGeometry` es aditivo y publicar sin muros sigue funcionando.
- **Los planos de producción no cambian solos:** una orden muestra el mismo plano aunque el diseño se republique después.
- **Una tabla nueva, si hace falta, sigue el checklist completo de `AGENTS.md`:** ownership, RLS, fresh + upgrade, rol runtime, API generada y pruebas de carrera y rollback. Se prefiere un artefacto de revisión antes que una tabla.
- **El reemplazo de LayOut no se promete:** se valida con dos talleres piloto sobre un proyecto real (Fase 2).

## Rejected alternatives

- **Un plano editable en Venta:** sería un segundo editor de muros, duplicando Proyectar.
- **Muros de SketchUp como ítems del manifest de publicación:** rompe DT-8. Un muro podría terminar en BOM o maquinado.
- **Footprints desde los bounding boxes de SketchUp:** dependen del host y miden tiradores y herrajes. El servidor ya conoce la dimensión resuelta de cada mueble.
- **Un visor por momento** (las vistas actuales de Producción, Proyectar e Instalación por separado): es la duplicación que esta épica elimina.
- **Muros curvos desde v1:** complejidad en cotas y en SketchUp sin un cliente que lo pida.
