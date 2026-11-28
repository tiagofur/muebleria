# ODD — #1699 [P2][Web] Pantalla para la política de fábrica de bisagras por altura (doorHingeDemand)

Estado: IMPLEMENTED_PENDING_REVIEW (actualizar al cerrar cada fase).
Base: origin/main al iniciar (ver `Base exacto` abajo). Rama: `feat/1699-factory-hinge-policy-screen`.
Topología: Delegated Direct (trabajo multi-archivo, contexto pesado: dominio Go+TS, contratos, UI, spec navegador).

## Alcance autorizado (issue + decisiones owner 28-11-2026, comment 7243288723)

1. Familia «Bisagras por altura» en Ajustes → Config de fábrica (Construcción y
   uniones): mismo editor de bandas (alto máximo → cantidad) y recargo por
   ancho que la ficha del herraje, ciclo borrador → activar existente,
   historial intacto.
2. Excepciones por componente: NO en esta pantalla (viven en la ficha del
   componente) — sólo preservarlas intactas en el ciclo leer→escribir del blob.
3. Cantidad por banda de la política de fábrica acotada a **2..5** (igual que
   la tabla de la bisagra). Parser Go (`parseFactoryHingeDemand`) y validación
   TS (`validateConstructionPolicy`) rechazan fuera de rango. Fixture de
   paridad en `contracts/`.
4. Orden de resolución (confirmado, sin cambios): excepción del componente →
   tabla de la bisagra → política de fábrica → escalera de librería.
5. Ficha de bisagra sin tabla: mostrar «hereda de la política de fábrica».
6. Validación en línea antes de guardar (bandas descendentes, cantidad fuera
   de rango); el servidor sigue siendo la autoridad (activación valida con el
   parser del motor).
7. Entrada en `docs/guia-de-uso.md` §8b.

## Exclusiones

- F129 server-side en Go (#1218 ítem 3).
- Lo entregado por #1579: tabla por bisagra y aplicación a puertas-agregado.
- No hay endpoint nuevo: la escritura viaja por los endpoints de overlay
  existentes (PUT policy-draft / activación); NO toca OpenAPI → sin
  regeneración de DTOs.

## Diseño (evidencia en fuentes)

- La política viaja en el blob estructurado `joint.constructionPolicy` del
  overlay (`engine/factory_construction_policy.go` ParseFactoryConstructionPolicy;
  `factoryConstructionPolicy.ts` policyToOverlayOverrides / overlayOverridesToPolicy).
  Hoy el blob NO incluye doorHingeDemand en TS: añadirla al tipo
  `FactoryConstructionPolicy` + proyección + lectura + restoreInheritance.
- El ciclo borrador→activar ya es genérico sobre overrides
  (`apiClient.savePolicyDraft`/`activatePolicy`); la activación valida con
  `ParseFactoryConstructionPolicy` (`application/overlay_service.go:285`) — el
  bound nuevo da 422 en activación inválida.
- El catálogo ya hornea `construction_policy` (#1218): preview web (bom.ts) y
  cotización servidor comparten bandas tras activar — sin cambios.
- TRAMPA de datos: un guardado web destruiría un doorHingeDemand / excepción
  hingeDemand-only si la lectura TS no los devuelve (`#943`, misma clase).
  Fix: overlayOverridesToPolicy lee doorHingeDemand;
  pickStoredComponentOverrides conserva entradas con hingeDemand (paridad Go).

## Tareas

- [x] T1 Go: bound 2..5 en parseFactoryHingeDemand (mensaje con constantes
      domain.HingeDemandTable{Min,Max}Hinges); comentario de hinge_demand.go
      (1..20 → 2..5 #1699).
- [x] T2 Go tests: re-trabajar overlays con hinges 6 (1200→2/2400→6 → 2400→5 o 4,
      expectativas recomputadas) en engine/hinge_demand_test.go (3 tests);
      añadir casos 1 y 6 a TestHingeBandInvalidFactoryPolicyFailsClosed.
- [x] T3 contracts/hingeDemandBands.contract.json: overrideCases[0].policy y
      ladder.factoryPolicy a bandas ≤5 con expectativas recomputadas;
      nueva sección factoryPolicyValidationCases (rechazo 1/6/descendentes,
      válido pasa) consumida por vitest + go test.
- [x] T4 contracts/factoryConstructionPolicyParity.contract.json: casos
      doorHingeDemand pasa-through + excepción hingeDemand-only pasa-through;
      harnesses TS+Go comparan doorHingeDemand / hingeDemand.
- [x] T5 TS factoryConstructionPolicy.ts: tipo + lectura + proyección +
      restore + validación (2..5, ascendentes, surge ≥ 0) + pickStoredComponentOverrides.
- [x] T6 TS parity test: comparar doorHingeDemand; rechazo de bounds vía
      validateConstructionPolicy.
- [x] T7 UI: extraer HingeBandsEditor (filas string + surge tri-state,
      sugerencia) usado por la ficha y por la tarjeta nueva
      (construction-family-hinge-demand); badges Fábrica/Estándar + Restaurar
      herencia; validación en línea en español; gate de Guardar borrador y del
      submit de Ajustes cuando la política es inválida.
- [x] T8 Ficha: badge «Hereda de la política de fábrica» cuando no hay tabla.
- [x] T9 Guía §8b (para qué, cuándo, pasos, cómo saber que quedó bien).
- [x] T10 Spec navegador (4º test serial de hinge-demand-bands.spec.ts, con
      limpieza joint.* y del módulo en finally): editar por UI → Guardar
      borrador → Activar → navegación SPA al mueble (sin recargar) → preview
      de costo refleja el cambio → cotización del servidor coincide; camino
      negativo (cantidad fuera de 2..5) rechazado en línea; las bandas
      descendentes se fijan en jsdom + fixtures de contratos.
      Limpieza espeja clearConstructionPolicy.

## Verificación (evidencia observada)

- V0: gofmt limpio en los 5 archivos Go editados (drift preexistente de main
  NO tocado); `pnpm typecheck` workspace 0; drift OpenAPI 0 (sin cambios de
  contrato HTTP); preflight inicial OK.
- V1: vitest workspace PASS (domain 2335 incl. paridad 22 casos; ui
  settings/ficha con los casos nuevos; web; isolation 16); suite Go completa
  `scripts/backend-test.sh ./...` contra PostgreSQL desechable: 16 paquetes
  ok y `internal/storage` TIMEOUT 600s SOLO por contención (corrió en
  paralelo con el gate completo); re-run solo del paquete: ok 596.9s exit 0.
- V2: gate de organización — corrida completa local SIN sharding: 201 ok /
  6 fallos, todos interferencia cross-spec de la corrida unsharded (409 de
  códigos duplicados entre specs que siembran los mismos códigos; el CI
  parte el suite en 3 shards y no cruza esos specs). Re-run focal con los
  3 specs que tocan el overlay: factory-construction-settings 4/4 ok,
  policy-draft-lifecycle 4/4 ok, hinge-demand-bands 3/4 con el test #1699
  fallando (2 defectos del PROPIO spec corregidos: acceso a la pestaña por
  rol + bulk del mismo herraje para el default del preview). Re-run solo en
  curso.
- Ruby/proyectar-visual: cero archivos Ruby en el diff; CI cubre rake verify
  y visual en el HEAD exacto.

## Ronda de corrección (juicio dual)

- Revisor A (APPROVED condicional tras delta): P1 loop componentOverrides
  restaurado + regresión; P2 harness Go compara optionRole/surge.
- Revisor B (CHANGES sobre 6b81681a): P0 = P1 de A (ya corregido); P1 resync
  pisaba tecleo → lastEmittedRef + deps [policy.doorHingeDemand] + test de
  padre controlado; P1 catálogo stale tras activar en SPA → ShellView
  recarga el workspace tras activar/guardar + spec navega in-app; P1
  harness (ya corregido). Resto: entry.hingeDemand valida el mismo bound en
  el loop de excepciones + regresión; pickStored dropea hingeDemand null
  como el Go; harness parse-once + guard de sección vacía;
  ensurePublishedStandardRelease en el spec; stub del handler 6→5; guía
  fusiona «Cómo saber que quedó bien» y nombra la pestaña correcta.
  Veredictos: A APPROVED mantenido para 8f4c7a77; B APPROVED en 8f4c7a77
  (condicionados a gate verde + CI en el HEAD exacto).

## Ronda 3 (causa raíz del preview, hallada con el diagnóstico del spec)

- Los gates r8/r9 mostraron el preview bloqueado y luego con la ESCALERA DE
  LIBRERÍA ($200 = 5×$40) a pesar de la política activada. Causa raíz: bug
  de la entrega de #1218 — apiWorkspaceRepository.getCatalog pasaba al
  mapper la RESPUESTA envuelta ({"construction_policy": …}) y
  constructionPolicyFromApi espera la política directa: el catálogo del
  cliente JAMÁS llevó doorHingeDemand (los tests del mapper usaban la forma
  directa; la lectura y la cotización del servidor nunca dependieron de
  esto, por eso #1078/#1579 quedaron verdes).
- Fix: desenvolver 'construction_policy' en el fetch del repo
  (packages/storage/src/apiWorkspaceRepository.ts) + 2 regresiones (wrapper
  mapea, null sin overlay no inventa política). El gate r10 es la prueba V2
  de la cadena completa (activar → catálogo fresco en SPA → preview →
  cotización).

## Entrega

- PR con línea 1 `Closes #1699`, línea 2 `Delivery: complete`, label
  `type:feature`; `scripts/check_pr_metadata.py` verde.
- Revisión independiente en contexto limpio (factory_review_bundle.py);
  DOBLE revisión ciega (cambia contrato + parser).
- Sin merge: CI verde en el HEAD exacto y orden del owner.
