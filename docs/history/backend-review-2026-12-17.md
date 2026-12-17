---
title: "Review integral del backend Go (auth, persistencia, dominio, handlers)"
record_type: "audit"
date: "2026-12-17"
status: "unverified"
target_commit: "c567f83b"
related_issues: [1830, 1831, 1832, 1833, 1834, 1835]
related_prs: []
related_commits: ["c567f83b"]
supersedes: []
superseded_by: []
---

# Review integral del backend Go — 2026-12-17

> **Aviso de autoridad:** Este documento es un registro histórico de punto en el tiempo
> (snapshot) sobre `main@c567f83b`. No es especificación vigente y no autoriza por sí
> mismo ningún cambio: cada corrección necesita su issue aprobada en GitHub. `status:
> unverified` significa que los hallazgos se verificaron leyendo el código, no con una
> prueba que los reproduzca.

## 1. Contexto y alcance

- **Pedido:** revisión completa del backend (`backend-go/`, ~134 mil líneas de Go de
  producción) buscando bugs, pérdida o fuga de datos y errores de lógica.
- **Método:** cuatro revisiones de solo lectura en paralelo (auth/tenant/RLS;
  persistencia; dominio; handlers y runtime), más análisis estático propio. El agente
  padre volvió a leer el código de cada hallazgo ALTO antes de anotarlo aquí.
- **Sin cubrir a fondo:** la mayor parte de `internal/domain/engine` (~23 mil líneas),
  pricing/catálogo, `plan_scene_*`, `authoring_*`, `seed.go`, la política RLS de cada
  tabla posterior a la 000120 y las down migrations en conjunto.

## 2. Evidencia automática

| Comando | Resultado |
| --- | --- |
| `go build ./...`, `go vet ./...` | PASS |
| `go test` (api, domain, auth, application, config, mail, cmd), sin DB | PASS |
| `bash scripts/backend-test.sh ./...` (PostgreSQL desechable) | todos los paquetes PASS salvo `internal/storage`, que corta por el timeout de 10 min |
| `bash scripts/backend-test.sh -timeout=60m ./internal/storage/...` | PASS (627 s) |
| `gofmt -l internal cmd` | **54 archivos sin formatear** (CI no ejecuta gofmt ni vet) |
| `golangci-lint run --tests=false` | 79 errcheck (casi todos `Close`/`Write`), 28 staticcheck (estilo), 23 funciones/constantes sin uso, 1 ineffassign |

Código muerto relevante: `extensionTokenMayPost` y `userHasSectorAccess` no se usan,
pero la comprobación existe en línea en otro lugar, así que no falta ninguna guarda. El
bucle sobre `ReworkActions` de `domain/quality.go:308` no hace nada (hallazgo D9).

## 3. Hallazgos — severidad ALTA

| # | Área | Hallazgo | Dónde |
| --- | --- | --- | --- |
| A1 | Auth | **Toma de cuenta entre talleres.** El admin del taller A puede emitir un reset de contraseña (y recibir el token en bruto) para cualquier miembro activo de A. Ese usuario también puede ser admin del taller B o admin de plataforma: la contraseña es global y no se comprueba el alcance del objetivo. | `api/password_reset.go:123-169`, `migration/000158` |
| A2 | Auth | `POST /api/organizations` no exige step-up `platform_admin`, aunque el resto de las mutaciones de plataforma sí lo exigen. Un bearer robado de 15 min puede crear una org con admin propio y clonar el catálogo de otro tenant. | `api/routes_platform.go:36` |
| A3 | Datos | **Un vendedor sin permiso de costos borra margen y mano de obra.** El GET devuelve `margin_factor` y `labor_fixed_cost` en 0, el cliente los reenvía y el PUT los guarda tal cual: no restaura esos campos ocultos, como sí hace con manufactura. Con margen 0 se viola el CHECK y cada guardado da 500. En un proyecto cerrado también reescribe el snapshot con ceros. (Lo encontraron dos revisores por separado.) | `api/projects_handlers.go:261-460`, `storage/projects.go:1137`, `packages/storage/src/apiMappers.ts:2251` |
| A4 | Datos | El PUT de proyecto no tiene control de concurrencia: reescribe todo el agregado y gana el último en guardar. `existing` se lee sin lock antes del lock de la tx, así que puede reescribir un `floor_status` que el piso cambió en ese intervalo. | `storage/projects.go:1009-1225` |
| A5 | Datos | **La tx del request hace commit con cualquier respuesta 4xx.** Si un handler escribe y luego responde 409/412/400, lo escrito queda. Solo `ExecuteIdempotent` usa savepoint. Casos: `UpdateStructure` con 412, inserción parcial de `quote_revision`, `POST /api/seed` con 409. | `api/middleware.go:167-187`, `storage/postgres.go:40-50` |
| A6 | Datos | Al consolidar un rebase de overlay se reaplican los conflictos resueltos en rebases **anteriores** (se filtra solo por status). Pueden volver valores viejos o borrarse overrides vigentes. | `application/overlay_service.go:478-510`, `storage/overlay_store.go:379` |
| A7 | Ops | `admin clean-media --apply` busca los archivos en `MEDIA_DIR/<nombre>` y no en `MEDIA_DIR/<orgId>/<nombre>` (ADR-0004). Por eso cree que faltan todas las imágenes y las vacía en **todas** las organizaciones: corre con el rol de migración, sin RLS. `docs/deployment.md` recomendaba correrlo tras un restore; ese consejo ya se retiró. | `cmd/admin/main.go:540-590`, `api/media.go:49` |
| A8 | Seguridad | Cualquier miembro puede registrar una foto de proyecto o garantía con la URL de un archivo de la org (p. ej. una imagen del catálogo) y, al borrar la foto, se borra ese archivo del disco. El borrado ocurre antes del commit. | `api/photos.go:61-94,249-258`, `api/warranties.go:264-307,466`, `api/media.go:236` |
| A9 | RBAC | Fotos, garantías, mensajes internos y `PATCH technical-workflow` no comprueban rol. Cualquier rol puede marcar `technical_status:"completed"` con `force_release`, fijar `survey_completed_at` con una fecha inventada o borrar tickets de garantía sin auditoría. `PATCH/DELETE` de fotos ignoran el `{id}` del proyecto. | `api/photos.go`, `api/warranties.go`, `api/internal_messages.go` |
| A10 | Datos | `POST /api/projects` acepta el `domain.Project` completo: guarda el `commercial_status`, `approvals`, `production_release`, `part_instances`, `module_units`, etc. que mande el cliente. | `api/projects_handlers.go:45`, `storage/projects.go:903-915` |
| A11 | Planta | **Una pieza mandada a retrabajo queda bloqueada.** `TriggerPartRework` deja la operación en `rework`, pero `AdvancePartOperation` solo avanza desde `queued`/`in_progress`. La estación la muestra como pendiente y no la puede completar. El gemelo TS tiene el mismo bug. | `domain/partExecution.go:202,442`, `packages/domain/src/partExecution.ts:305` |
| A12 | Comercial | El estado comercial del proyecto no tiene grafo de transiciones: acepta `won→draft` y `lost→won` aun con release activo, `won` no exige cotización aceptada y repetir el mismo estado duplica el evento. *Puede ser una decisión de producto: confirmar.* | `api/project_commercial_commands.go:211-250`, `storage/project_commercial_commands.go:74` |
| A13 | Ops | `ReadTimeout: 10s` corta las subidas grandes (modelo `.skp` de hasta 256 MiB, assets de herrajes). El error se presenta como 413 "archivo demasiado grande". `WriteTimeout: 60s` corta las descargas grandes en redes lentas. | `cmd/server/main.go:172` |

## 4. Hallazgos — severidad MEDIA

| # | Hallazgo | Dónde |
| --- | --- | --- |
| M1 | El bearer SketchUp de 15 min se renueva con `/api/auth/refresh` hasta 30 días, y el login por contraseña con `transport=sketchup` se salta la aprobación de dispositivo. El puente de ADR-0007 debía cerrarse con SEC-6. | `api/auth_session_handlers.go:192,597-697`, `api/middleware.go:758` |
| M2 | `api_idempotency_receipts` guarda en claro durante 24 h el JWT de soporte (`platform.start-support-session` no está en la lista de operaciones sensibles) y los headers, incluido el `Set-Cookie` del refresh web al aceptar una invitación. | `api/idempotency.go:24-34`, `storage/idempotency.go:162-176` |
| M3 | Revocar sesiones SketchUp no corta el dispositivo: el siguiente `/auth/devices/token` crea una sesión nueva. El secreto del dispositivo no expira y el admin no puede ver ni revocar los dispositivos de un miembro. | `storage/devices.go:418-457` |
| M4 | Las escrituras de overlay (`UpdateOverlayBaseRelease`/`Status`) no suben la versión, y `ExecuteRebase` lee sin lock: un cliente con la versión anterior al rebase puede pisar los overrides fusionados. | `storage/overlay_store.go:249-294`, `application/overlay_service.go:333,422` |
| M5 | La fusión de 3 vías del rebase aplana todos los recursos en un solo mapa sin id de recurso, y descarta en silencio los errores de blob/unmarshal: si fallan, los overrides quedan como `{}`. | `application/overlay_service.go:376,521-566` |
| M6 | El stock se suma en float64 sobre columnas NUMERIC: con 0.3 − 0.1 − 0.2 sale "stock insuficiente: faltan 0.00". Lo mismo pasa con `received_quantity` de las OC. | `storage/stock.go:119-165` |
| M7 | Cobros: se puede cobrar más de lo debido (saldo negativo), en obras perdidas o canceladas, sin cotización aceptada y sin idempotencia (un doble clic cobra dos veces). Los montos de 1e12 o 0.004 pasan la validación y dan 500 en la base. | `storage/project_payments.go:104-170`, `domain/projectCommercialCommands.go:19,66` |
| M8 | El acabado de herraje (`OptionFinishes`) no entra en la reconciliación ni en el fingerprint de manufactura: cambiar cromo por negro no pide recotizar ni marca el release como stale. | `domain/reconciliation.go:~330`, `domain/production_release.go:78-84` |
| M9 | El PUT de instalación es un reemplazo completo: se pueden reescribir visitas ya completadas e incidencias, y el `CreatedAt` lo pone el cliente. | `domain/installation.go:311-400`, `api/installation.go:182` |
| M10 | Fechas de hechos grabadas antes de que ocurran: `QCPassedAt` se graba al entrar en `module_qc` y `AssembledAt` al empezar el armado. | `domain/partExecution.go` (`AdvanceModuleUnitStatus`) |
| M11 | Fugas de costo: `GET /api/catalog/modules` devuelve `base_labor_cost` a todos los roles, y las plantillas de proyecto devuelven `margin_factor`/`labor_fixed_cost` sin redactar. | `api/modules_handlers.go:84-89`, `api/workspace_handlers.go:161-230` |
| M12 | `POST /api/seed` se puede llamar en producción y, con un 409, deja un seed a medias (A5). `admin seed` asigna dueño a proyectos reales con dueño NULL. `clean-demo-data` borra cualquier proyecto cuyo cliente se llame "Cliente Demo". | `api/workspace_handlers.go:19`, `cmd/admin/main.go:467-495`, `storage/clean_demo.go:113-139` |
| M13 | Una request autenticada retiene una conexión y una tx durante todo el handler, también mientras lee la subida (pool `MaxConns=10`). Las respuestas se bufferizan en memoria y no hay listas paginadas. | `api/middleware.go:163`, `storage/postgres.go:69` |
| M14 | Bodies JSON sin `MaxBytesReader` en reconciliation, furniture_workspace, overlays, preflight, `hardware-assets:validate` y projectEvents. | ver informe de handlers |
| M15 | Movimientos de stock y recepción de OC sin idempotencia. | `api/routes_operations.go:19,34` |
| M16 | Borrar un proyecto destruye en cascada cotizaciones aceptadas, releases y ejecuciones; solo lo frenan los cobros. La org vendedora puede borrar el proyecto de la fábrica que ya está en producción. | `migration/000187` (`delete_project_tree`) |
| M17 | Migraciones: sin lock entre procesos, sin guarda contra versiones duplicadas (en una base existente la segunda se salta para siempre) y 30 s en total para aplicarlas al arrancar. | `storage/migrations.go`, `db/embed.go`, `cmd/server/main.go:54` |

## 5. Hallazgos — severidad BAJA (resumen)

- `rows.Err()` sin revisar en ~15 listados. `projects.go:384-410` hace N+1 consultas y
  descarta errores de Scan, y un PUT posterior puede borrar las elecciones que no se
  leyeron.
- Working copy: `json.Unmarshal` ignorados y sin `rows.Err()`, lo que puede perder
  provenance o parámetros en silencio (`storage/design_working_copy.go:280-306`).
- Los tokens ver4 (sin `sid`, imposibles de revocar) todavía se aceptan
  (`auth/auth.go:654`).
- El rate limit es solo por IP y con un único bucket para todos los endpoints de auth.
  La rama del 429 consume reservas sin `Cancel`.
- El comentario de `auth.go:299` dice que soporte es "read-only", pero el middleware le
  da rol admin.
- `ValidateQualityJobTransition` permite omitir un `UnitQC` o editar costos de
  retrabajo. Hoy no es explotable porque el servidor construye `next`.
- Drift de paridad: `roundCost` (Go redondea half-away-from-zero, TS half-up) y
  `materialPlanning` (TS sobrescribe duplicados, Go los suma).
- El orden de `RunManufacturingPreflight` no es determinista (itera un mapa).
- El número de OC sale de 6 caracteres hex de un id del cliente, con riesgo de
  colisión.
- No hay middleware de `recover`. Si la sniff de contenido falla, el tipo de media se
  acepta solo por la extensión. La descarga de assets vuelve a hashear 256 MiB en cada
  request.
- `config.LoadConfig` cae a credenciales de dev aunque `GRANETE_ENV=production` (compose
  lo mitiga).
- `000187` down pierde los cobros que no son depósitos, aunque el comentario dice lo
  contrario.

## 6. Verificación de la suite con PostgreSQL

`internal/storage` pasa completo en 627 s, por encima del timeout por defecto de
`go test` (600 s). Ninguna prueba existente cubre los hallazgos ALTOS: la suite en
verde no los contradice.

## 7. Issues abiertas y orden sugerido

| Issue | Prioridad | Hallazgos |
| --- | --- | --- |
| [#1830](https://github.com/tiagofur/muebleria/issues/1830) | P0 seguridad | A1, A2, M1, M2, M3 |
| [#1831](https://github.com/tiagofur/muebleria/issues/1831) | P0 seguridad | A8, A9, M11, M14 |
| [#1832](https://github.com/tiagofur/muebleria/issues/1832) | P0 datos | A3, A4, A10 |
| [#1833](https://github.com/tiagofur/muebleria/issues/1833) | P1 datos | A5, A6, M4, M5, M12 |
| [#1834](https://github.com/tiagofur/muebleria/issues/1834) | P1 planta/comercial | A11, A12, M6–M10, M15, M16 |
| [#1835](https://github.com/tiagofur/muebleria/issues/1835) | P2 operación | A7, A13, M13, M17, gofmt/CI |

Ninguna está aprobada (`status:approved`) al crearse; A12 y M16 esperan una decisión
de producto.

## 8. Fuentes canónicas

- [`backend-go/AGENTS.md`](../../backend-go/AGENTS.md)
- [`docs/architecture.md`](../architecture.md) §8–§9
- [`docs/postgresql-rls-operations.md`](../postgresql-rls-operations.md)
- ADR-0004 (media particionada), ADR-0005/0006 (tenancy), ADR-0007 (sesiones)
