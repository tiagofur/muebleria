# backend-go — Mapa de navegación agent-first

**Léeme cuando** vayas a tocar cualquiera de las soluciones Go (`internal/api`,
`internal/storage`, `internal/domain`, `internal/auth`, `internal/application`,
`cmd/`). Este archivo es el mapa de entrada: te dice el dueño de cada dominio,
la prueba focal y qué leer según el tipo de trabajo. No duplica invariantes:
las de la raíz (`AGENTS.md` del repo) aplican todas aquí.

## Arranque mínimo

1. La issue aprobada manda; este mapa solo te lleva al dueño.
2. `python3 scripts/factory_preflight.py` (read-only, no autoriza nada).
3. Lee solo los archivos dueños de tu dominio (tabla de abajo) y su prueba focal.
4. Compila/testea con los comandos de §Verificación — verde por commit en
   refactors; ningún PASS sin la infraestructura real que la aceptación exija.

## Mapa dominio → dueño → prueba focal

Cada dominio tiene **un** archivo de rutas, **un** dueño de handlers, **un**
sub-interface de Store (`store_<dominio>.go` + su stub `stub_<dominio>_test.go`)
y storage por dominio (`internal/storage/<dominio>.go`). Los endpoints exactos
de cada dominio viven en su `routes_<dominio>.go` — greppalos ahí, no hay
catálogo duplicado a mano. Los DTOs del contrato vivo están generados en
`internal/api/openapi/generated/` (nunca editar a mano; ver §Invariantes).

| Dominio | Rutas | Handlers | Store | Storage | Prueba focal |
| --- | --- | --- | --- | --- | --- |
| Auth/sesiones (SEC-1/2/6/7) | `routes_auth.go` | `auth_session_handlers.go`, `server.go`, `dto_user.go`, `audit.go` | `AuthStore` | `auth*.go`, `session_registry*` | `login_org_test.go`, `session_registry_test.go`, `mfa_test.go` |
| Dispositivos SketchUp (SEC-6, #1830 M3) | `routes_auth.go`, `routes_org.go` | `devices.go`, `membership_devices.go` | `AuthStore` | `devices.go`, `device_directory.go`; migración 000203 (triggers de revocación) | `devices_test.go`, `storage/device_lifecycle_test.go`, `pilotreadiness/sketchup_bridge_test.go` |
| Platform/orgs/soporte | `routes_platform.go` | `platform.go` | `OrgStore` | `organizations.go`, `support_sessions.go`, `security_audit.go` | `platform_test.go`, `organization_lifecycle_test.go` |
| Org team/invitaciones | `routes_org.go` | `orgteam.go` | `OrgStore` | `org_team.go`, `memberships.go` | `orgteam_capabilities_test.go` |
| Biblioteca/librerías mfg | `routes_library.go` | `manufacturing_library*.go`, `overlay_handlers.go` | `ManufacturingLibraryStore` | `manufacturing_library*.go`, `library_overlay*` | `manufacturing_library_test.go`, `overlay_handlers_test.go`, `application/overlay_rebase_1833_test.go` |
| Catálogo comercial | `routes_catalog.go` | `catalog_handlers.go`, `hardware_assets.go` (api) | `CatalogStore`, `HardwareAssetStore` | `catalog_full.go`, `hardware_assets.go`, `hardware_asset_*` | `hardware_assets_test.go`, `media_test.go` |
| Módulos/paramétrica | `routes_catalog.go` | `modules_handlers.go` | `ModuleStore` | `modules.go` | `module_concurrency_test.go`, `furniture_test.go` |
| Proyectos/cotizaciones | `routes_projects.go` | `projects_handlers.go`; campos que fija el servidor en alta/guardado en `project_server_owned.go` (#1832) | `ProjectStore`, `FurnitureStore` | `projects.go` (`aggregate_revision`, `LockProjectAggregate`, migración 000205), `project_items` (en projects.go), `quote_line_furniture_instances.go` | `projects_handlers_test.go`, `project_save_integrity_1832_test.go`, `storage/project_aggregate_revision_test.go`, `pilotreadiness/project_revision_http_test.go` |
| Diseño/working copy | `routes_design.go` | `designs.go`, `design_publish*.go` (api) | `DesignStore`, `DesignAuthoringStore` | `designs.go`, `design_revisions.go`, `design_working_copy.go` | `designs_test.go`, `working_copy_contract_test.go` |
| Comercial (quotes) | `routes_commercial.go` | `quote*.go` (api) | `QuoteReleaseStore` | `quote*.go`, `reconciliation` | `quote_lifecycle_test.go`, `quote_requote_test.go` |
| Releases/ingeniería | `routes_production.go` | `production_release*.go` (api) | `QuoteReleaseStore` | `production_release*.go` | `production_release_test.go`, `production_release_authority_test.go` |
| Planta (piso/ejecución/MP/calidad/instalación/costing/survey) | `routes_production.go` (`registerManufacturingRoutes`) | `partExecutions.go`, `materialPlanning*`, `jobCosting.go`, etc. | `ProductionActivityStore`, `OperationsStore` | `part_executions*`, `material_planning*`, … | `partExecutions_test.go`, `materialPlanningQuality_test.go`, `jobCosting_test.go` |
| Compras/almacén/CRM | `routes_operations.go` | `photos.go`, `photo_upload.go`, `internal_messages*`, `warranties*`, `purchaseOrders*`, `stock*`, `projectPicking*` + `storage/picking_dispatch.go`; puerta rol + obra + cartera en `project_access.go` (#1831) | `OperationsStore`, `ProjectWorkflowStore` | archivos homónimos; migración 000204 (`media_file`) | `purchaseOrders_test.go`, `stock_test.go`, `projectPicking_test.go`, `storage/picking_dispatch_680_test.go`, `pilotreadiness/picking_dispatch_http_test.go`, `warranties_test.go`, `after_sales_access_test.go`, `storage/photo_media_ownership_test.go`, `pilotreadiness/photo_media_ownership_http_test.go` |
| Utilidades (plantillas/settings/seed/media) | `routes_workspace.go`, `routes_media.go` | `workspace_handlers.go`, `media*.go` | `SeedSettingsStore` | `workshop_settings*`, `media*`, `seed.go` | `workspace_handlers_test.go`, `media_test.go`, `seed_production_1833_test.go`, `storage/clean_demo_test.go` |

PTX/máquinas (receiver adapters) y export de packs viven fuera de este mapa
dominial: `internal/api` (endpoints), `packages/excel` (adapters) y los docs de
`docs/machines/`. Consúltalos solo si tu issue los nombra.

### Paquetes transversales (fuera de la tabla dominial)

| Paquete | Qué contiene | Cuándo leerlo |
| --- | --- | --- |
| `internal/auth` | JWT (keyring HS256 con `kid`, audiencias por cliente), refresh credentials, TOTP/MFA keyring | Tokens, sesiones, MFA |
| `internal/application` | Servicios de aplicación: compilador de librerías, releases Standard (build/diff/validate/references), overlays, provisión de organizaciones y demo, migraciones de datos (`opening_grip_*`, `hardware_kit_link_*`) | Comandos de varios pasos que no son un handler ni una query |
| `internal/config` | `LoadConfig`: todas las variables de entorno, validadas fail-closed al arrancar | Nueva variable de entorno (documentarla también en `docs/deployment.md` §8) |
| `internal/mail`, `internal/emailoutbox` | Transporte SMTP/log y worker del outbox durable de email | Emails de reset/invitación |
| `cmd/server` | Arranque: migraciones con `MIGRATION_DATABASE_URL`, cierre de ese pool, readiness RLS, servidor HTTP con el rol runtime | Orden de arranque, shutdown |
| `cmd/admin` | CLI operativa (`create`, `reset-password`, `create-platform-admin`, `grant-membership`, `create-org`, `seed`, `clean-media`, `clean-demo-data`, migraciones de datos) | Operaciones manuales; nunca desde código de request |
| `db/migration` | SQL embebido en el binario (`db/embed.go`), aplicado por `storage.RunMigrations` | Ver §Migraciones |

## Migraciones

- Nombre `NNNNNN_descripcion.up.sql` (6 dígitos, el siguiente libre). Sólo los
  `.up.sql` se embeben y se aplican; el `.down.sql` es para rollback manual
  con el rol de migración (ver `docs/postgresql-rls-operations.md`).
- Cada migración corre en **su propia transacción** junto con su fila en
  `schema_migrations`; si falla, el backend no arranca y no queda nada a medias.
- Nunca edites una migración ya publicada en `main`: una versión aplicada no
  se vuelve a ejecutar, así que el cambio no llegaría a ninguna base existente.
- **Choque de número**: dos archivos con la misma versión hacen fallar
  `db.EmbeddedMigrations` y el backend no arranca (#1835). Si dos ramas crean
  `000202_*`, la segunda en mergear debe rebasar sobre `origin/main` y
  renumerar.
- `RunMigrations` toma un `pg_advisory_lock` de sesión: si dos backends
  arrancan a la vez, el segundo espera y luego encuentra todo aplicado.
- El arranque da **5 min** en total para esperar el lock y aplicar las
  migraciones pendientes (`GRANETE_MIGRATION_TIMEOUT`, de `10s` a `1h`). Una
  migración de datos pesada igual debe ir por lotes o como comando de
  `cmd/admin`.
- Toda tabla nueva: fila en `rls_policy_inventory`, `ENABLE`/`FORCE ROW LEVEL
  SECURITY`, policies e índice organization-first. La readiness de arranque
  falla si falta algo (`internal/storage/rls_readiness.go`).

## Presupuestos y reglas de estructura

- ~500 líneas soft por archivo de producción (fuera de `generated/`); un
  dominio = un handler + un storage. Excepciones vigentes: `engine/layout.go`,
  `engine/authoring_*.go` (motor puro, un solo dominio cada uno),
  `storage/projects.go` (single-domain: sus helpers de ítems están
  entretejidos con las transacciones), `storage/seed.go` (no-goal del plan
  #1017) y `api/hardware_assets.go`. Cualquier otro archivo sobre presupuesto
  (hoy ~35, p. ej. `storage/hardware_assets.go`, `storage/production_releases.go`,
  `api/furniture_catalog.go`, `api/catalog_handlers.go`, `api/middleware.go`)
  **no** es excepción: le aplica la extracción al tocar. Lista viva:
  `find internal -name '*.go' -not -name '*_test.go' -not -path '*generated*' | xargs wc -l | sort -rn | awk '$1>500' | head -40`.
- **Lo nuevo no entra a monolitos**: una función/handler/ruta nueva nace
  directamente en el archivo dueño de su dominio.
- **Extracción al tocar** (regla operativa local ratificada para este ámbito en
  el [issue #924](https://github.com/tiagofur/muebleria/issues/924) y [PR #925](https://github.com/tiagofur/muebleria/pull/925)
  el 2026-09-29 / 2026-09-30; ver `docs/agent-first-methodology.md` §8.1): si tu
  diff toca un bloque de un archivo sobre presupuesto, ese bloque emigra a su
  archivo dueño — máx. una extracción por PR, commit separado
  `refactor(<dominio>): extraer <cosa> de <monolito>`, verde por commit. Esta
  autorización operativa local rige exclusivamente para la extracción incremental
  y la regla complementaria ("lo nuevo no entra a monolitos"); no constituye una
  ratificación en bloque de la metodología global Agent-First ni de sus umbrales
  teóricos.
- Headers de contrato: todo archivo nuevo abre con 1-3 líneas (qué expone,
  quién lo consume).
- Moves mecánicos o nada: sin cambios de firmas/rutas/payloads/mensajes
  disfrazados de refactor; las mejoras de lógica son otra issue.

## Verificación (proporcional, un comando por nivel)

```bash
# Por commit (rápido, sin DB):
cd backend-go && gofmt -l internal/ && go vet ./... && go build ./... && go test ./internal/api/ ./internal/domain/...
# Por fase / cuando tocas storage (PostgreSQL desechable, NUNCA la DB persistente).
# internal/storage tarda más que el timeout por defecto de go test (10 min):
# sin -timeout el paquete muere con "test timed out" aunque nada falle.
bash scripts/backend-test.sh -timeout=60m ./...
# Sólo un dominio de storage (lo habitual):
bash scripts/backend-test.sh -timeout=30m -run 'TestStock|TestPurchaseOrder' ./internal/storage
# Como CI (4 shards, uno por invocación, índice desde 1):
scripts/backend-test-storage-shard.sh 4 1 lpt backend-go/testdata/storage-2026-10-03.timings
# Impacto conservador antes de publicar:
python3 scripts/verify_affected.py --base origin/main --plan
```

CI no ejecuta `gofmt` ni `go vet` sobre el backend: el primer comando de la
lista es tu responsabilidad, y con `gofmt -l` limpia sólo los archivos que tocas
(no reformatees archivos ajenos en un PR de dominio). `golangci-lint run
--tests=false ./...` sirve como revisión opcional (errcheck/unused/staticcheck).

`internal/api` testea con stub (`stub_<dominio>_test.go`) sin DB. La suite de
`internal/storage` exige PostgreSQL real en contenedor desechable
(`GRANETE_TEST_DATABASE=1`); infra ausente = `BLOCKED`/`NOT_RUN`, jamás PASS.

## Trampas conocidas del runtime

- El servidor corta a los 10 s de lectura y 60 s de escritura. Un handler que
  recibe o sirve archivos llama a `extendUploadDeadline` / `extendDownloadDeadline`
  (`api/body_deadlines.go`) con su tope de bytes antes de leer o servir, y
  responde el error de `ParseMultipartForm` con `respondMultipartParseError`:
  413 sólo si se pasó del tope, 408 si se cortó por tiempo (#1835). Un wrapper
  nuevo del `ResponseWriter` necesita `Unwrap()` o el plazo no se extiende.
- Un 4xx revierte todo lo que escribió el handler (savepoint del request, #1833).
  Lo que debe sobrevivir a un rechazo (auditoría de un intento fallido) va por
  `storage.RecordFailureEvidence`; un comando idempotente conserva su recibo con
  `storage.KeepRequestWrites` (`docs/architecture.md` §9, "Transacción por request").
- Overlays de librería (#1833): el rebase y la resolución de conflictos leen el
  overlay con `LockOverlayForUpdate`; toda escritura del overlay sube `version`;
  la consolidación aplica sólo el lote de conflictos de ESE rebase
  (`ListResolvedConflictBatch`), y un blob, definición u overrides ilegible falla
  el rebase en vez de fusionar contra `{}`.
- Demo (#1833): `POST /api/seed` responde 403 con `GRANETE_ENV=production`; `admin
  seed` y `clean-demo-data` tocan la obra, los clientes y la plantilla demo por su
  id sembrado (`DemoSeedProjectIDs`, `DemoSeedCustomerIDs`), nunca por nombre.
- I/O irreversible (archivos, emails) sólo tras el commit: `storage.OnCommit` o el
  outbox, nunca dentro del handler antes de responder.
- Un archivo de medios se borra sólo por la columna que lo declara propio
  (`media_file` de las fotos, `storage_key` de artefactos), nunca derivando la
  ruta de una URL que el cliente pudo mandar (#1831).
- El PUT de proyecto reescribe el agregado entero (#1832): toma el lock
  (`LockProjectAggregate`) antes de leer la fila que restaura, compara
  `expected_aggregate_revision` (412 `VERSION_CONFLICT`) y restaura todo lo
  que tiene comando propio. Un escritor nuevo de líneas u opciones de la
  cotización sube `aggregate_revision`; un comando con columnas propias no.
- Un handler que decodifica JSON con su propio mapeo de errores llama a
  `limitJSONBody` antes y a `bodyTooLarge` en el error (413); `decodeJSONBody`
  ya lo hace solo.
- Cantidades y dinero se suman en PostgreSQL (`NUMERIC`), no en `float64` (#1834):
  el saldo de stock y lo recibido de una OC se calculan en el `UPDATE … RETURNING`
  y viajan como texto decimal (`numericText`). Un cobro se valida bajo el lock de
  la obra: dos decimales, moneda de la obra, obra no perdida/vencida/cancelada,
  cotización aceptada para un pago, y nunca por encima del saldo. Movimientos
  de stock y recepción de OC exigen `Idempotency-Key`.
- Despacho de almacén (#680): `DispatchPicking`/`RevertPicking` son la única vía
  que escribe un movimiento `despacho` o el estado de una lista. Orden de locks,
  igual que en planificación: obra → todos los saldos por `(kind, material_id)`.
  Sólo despacha el taller que fabrica. El cliente manda la lista completa y el
  servidor decide qué material tiene saldo; lo que un despacho interrumpido ya
  descontó no se descuenta otra vez. Desmarcar no revive reservas consumidas, y
  despachar no respeta reservas de otras obras: no hay comando para soltarlas.
- Material entregado (#1895): `project_picking` es la única autoridad; se proyecta
  en `MaterialPlanning.DispatchedKinds` al leer y nunca se persiste ahí. Con
  liberación canónica el despacho exige `production_release_id` y rechaza líneas
  del cliente. Liberar no toca el estado de la reserva: sigue `active` hasta el
  despacho (`domain/material_delivery.go`, casos en `contracts/materialPlanning.json`).
- Estado comercial (#1834): sólo cambia por el grafo de
  `domain.CanTransitionCommercialStatus` (fixture
  `contracts/commercialStatusTransitions.contract.json`); `won` exige una
  QuoteRevision aceptada y no se sale de `won` con una liberación activa. Repetir
  el estado vigente es no-op y devuelve el evento que lo registró.
- Borrar una obra (#1834, migración 000206): sólo la organización dueña y sólo
  sin historia (cotización aceptada, liberación, ejecución en taller o cobros);
  si no, 409 con `details.reason` y el mensaje de cancelarla.
- Instalación (#1834): una visita completada/cancelada o una incidencia
  resuelta/verificada sólo admite fotos nuevas; `created_at`/`reported_at` los
  fija el servidor.
- Campos que se ocultan en un GET (costos redactados, manufactura) deben
  restaurarse desde `existing` en el PUT; si no, el round-trip los pisa.
- Snapshot de deuda abierta: [`docs/history/backend-review-2026-12-17.md`](../docs/history/backend-review-2026-12-17.md).
  No autoriza cambios; cada corrección va por su issue.

## Invariantes que aquí no se relajan

Server authority, RLS/roles split, audit/outbox con la mutación, APIs/DTOs
generados, fixtures de paridad TS↔Go, sesiones Web≠SketchUp, releases
inmutables sin `latest` implícito, DB de test desechable — todo eso vive en
`AGENTS.md` de la raíz y aplica literal a este árbol. Al tocar cualquiera de
esas áreas, su lectura obligatoria de la raíz (Users/Auth → ADR-0005/0006;
librerías → ADR-0008; project/design → ADR-0003; test DB →
`docs/architecture/test-database-isolation.md`) es previa al primer edit.
