# Pilot Readiness — gate de coexistencia multi-org

> **Definition of Done:** Taller A y Taller B pueden coexistir en la misma
> instalación y un regression de aislamiento hace fallar el gate antes de
> desplegar.

Fuente canónica de la suite `backend-go/tests/pilotreadiness/` y del comando
`scripts/pilot-gate.sh`. Extiende ADR-0005 (multi-organization tenancy) y
`docs/verification.md`.

---

## 1. Qué demuestra

Contra **PostgreSQL real** (base efímera `muebles_pilot_readiness`, migraciones
completas 000001→actual) y **a través de las APIs HTTP reales** — sin mocks, sin
stubStore — la suite prueba que dos organizaciones independientes (los fixtures
conceptuales `pilot-a` y `pilot-b`, sin datos reales) pueden usar Granete sin
fuga de datos, y que las operaciones reales básicas siguen correctas.

El bootstrap replica el onboarding documentado de pilotos
(`docs/pilot-onboarding.md`): platform admin crea cada org con catálogo base
clonado, entra por sesión de soporte auditada, invita al owner, el owner acepta
y carga datos de taller por las APIs públicas (settings, cliente, tablero,
proyecto, media/foto, evento de ciclo de vida, problema de calidad). El acceso
directo a storage/SQL se limita a bootstrap sin API pública (platform admin,
seed del catálogo base) y assertions justificadas (columnas de ownership,
time-travel de expiración de soporte).

## 2. Cómo correrla

```bash
# Gate A completo: contratos + fresh/upgrade PostgreSQL/RLS/API + browser real
pnpm gate:foundation:a

# Forma obligatoria antes de deploy (skips prohibidos — sin DB falla):
scripts/pilot-gate.sh                      # usa DATABASE_URL o docker compose dev (localhost:5445)
scripts/pilot-gate.sh --dsn postgres://…   # DSN explícito (staging)
scripts/pilot-gate.sh --fresh-container    # postgres 16 efímero vía docker, cero setup local

# Forma developer (dentro del suite normal de backend; salta si no hay DB):
cd backend-go && go test ./tests/pilotreadiness/ -v
```

El job CI `Foundation Gate A` usa ese único entrypoint. La matriz ejecutable
34/34 y su mapeo a proofs reutilizados están en
`progress/gate_a_462_coverage.md`. Gate A está verde desde 2026-09-02; **#385
DT-1 may start**. Gate B, el de la red de talleres, tiene su propio comando (§6).

- La base de test es efímera (DROP/CREATE por corrida): nunca toca datos
  productivos ni la dev `muebles`.
- La pata de backup/restore usa `pg_dump`/`pg_restore`; sin
  `postgresql-client` en PATH se salta **con aviso explícito** (instalalo para
  el gate completo). Un gap de versión cliente/servidor se tolera como warning
  ambiental — las assertions de integridad siguen corriendo.
- CI: el job `backend-go` instala `postgresql-client` y corre `go test -v ./...`
  con `DATABASE_URL` apuntando al service container, así que la suite (gate
  incluido) corre en cada PR a main.
- `./init.sh` **no** fuerza el gate: añadirle docker sería una dependencia nueva
  al harness. La suite igual corre dentro de su `go test ./...` cuando hay DB
  alcanzable; el comando obligatorio pre-deploy es `scripts/pilot-gate.sh`.

### Aviso cuando falla en `main` (#1919)

`.github/workflows/pilot-gate-notice.yml` mira cada corrida de CI de `main` al
terminar. Si falló `Foundation PostgreSQL proofs`, `Sales Network Gate B` (§6) o
las pruebas de navegador, abre un issue asignado al dueño del repositorio con lo que falló y los
pasos a seguir. Cuando todas vuelven a pasar, lo comenta y lo cierra. GitHub
manda el correo de los dos avisos, según las notificaciones de esa cuenta.

- Mientras el aviso está abierto no se abre otro.
- Una corrida cancelada, o que no necesitó estas pruebas por lo que cambió, no
  avisa ni resuelve. GitHub cuenta como cancelado un job que agotó su tiempo.
- No mira un `scripts/pilot-gate.sh` corrido a mano: ahí el resultado está en la
  terminal. Tampoco cambia qué se comprueba ni bloquea una fusión.

La decisión está en `scripts/ci_pilot_notice.py`, con sus pruebas.

## 3. Cobertura (requisito → test)

| Requisito | Test |
|---|---|
| Crear Organization A y B + onboarding completo | `TestPilotReadiness_FixtureSanity` (bootstrap del paquete) |
| Listar recursos nunca muestra la otra org | `TestPilotReadiness_CrossOrgIsolation` (ambas direcciones) |
| GET por ID ajeno falla cerrado | idem (customers, projects, materials, events, photos) |
| UPDATE por ID ajeno falla y no deja rastro | idem (+ verificación de fila intacta) |
| DELETE por ID ajeno falla y la fila sobrevive | idem |
| Media ajena no descargable | idem (`GET /api/media/{name}` → 404) |
| 404 indistinguible entre "ajeno" y "inexistente" | idem (`assertUniform404`, incl. rutas `mfgOnly`) |
| Catálogo ajeno no se mezcla | idem + `TestPilotReadiness_CatalogCloneIndependence` |
| Workshop settings ajenos no aparecen | idem (moneda propia; PUT no contamina) |
| Membresía A no obtiene B (select-org/login) | `TestPilotReadiness_MembershipSingleOrg` |
| Membresías A+B exigen contexto explícito | `TestPilotReadiness_MembershipExplicitContext` |
| Roles efectivos dependen de la membresía activa | idem (admin en A ≠ vendedor en B) |
| Desactivar membresía corta acceso (token vivo) | `TestPilotReadiness_MembershipDeactivationCutsAccess` |
| `roles[]` unión de capabilities | `TestPilotReadiness_MembershipRoleUnion` |
| Role change aplicado/revalidado en vivo | `TestPilotReadiness_RoleChangeRevalidatesTokens` |
| Platform admin administra orgs, sin datos de negocio | `TestPilotReadiness_PlatformAdminNoBusinessAccess` |
| Support session A no alcanza B + auditoría start/end | `TestPilotReadiness_SupportSessionScopedAndAudited` |
| Logout/expiración termina el contexto | idem + `TestPilotReadiness_SupportSessionExpiry` |
| Clonar catálogo para A y B; editar A; B intacto | `TestPilotReadiness_CatalogCloneIndependence` |
| Recursos nuevos reciben org del caller | `TestPilotReadiness_NewResourcesGetCallerOrg` |
| Payload público no elige `organization_id` | idem + `TestPilotReadiness_ProjectOwnershipCannotTargetForeignOrg` |
| Backup/restore conserva ownership e integridad | `TestPilotReadiness_BackupRestore` (pg_dump→pg_restore a base scratch + round-trip tar.gz de media) |

## 4. Regresiones reales que ya encontró (evidencia del valor del gate)

Al construir la suite (F179) detectó y quedaron cerrados con fixes:

1. `SeedCatalog` roto contra el esquema post-000083/000088 (INSERTs sin
   `organization_id`, `ON CONFLICT (code)` inexistente) + `project_templates.id`
   UUID recibiendo un slug de texto — el seed de una instalación fresca fallaba.
2. `jsonbRemapKey` convertía arrays JSONB vacíos en NULL → `CloneCatalog`
   explotaba con cualquier catálogo real (`agregados='[]'`).
3. Las TEMP TABLEs de `CloneCatalog` vivían por sesión → el segundo clone en una
   conexión pooled del servidor caía con "relation already exists".
4. `POST /api/projects/{id}/events` no verificaba la obra en scope → una org
   podía appendear eventos al lifecycle log de una obra ajena.
5. El audit de `support_session_ended` se guardaba sin organización → invisible
   en el visor de audit del taller.
6. `DELETE /api/catalog/materials/{id}` ajeno devolvía 500 en vez de 404.

## 5. Política y mantenimiento

- **404, nunca 403 que confirme existencia** (ADR-0005 §1). Cualquier respuesta
  cross-org debe ser byte-a-byte indistinguishable de "no existe" — usa
  `assertUniform404` como patrón.
- **Sin mocks en el core de aislamiento**: la suite arranca el router real
  (`api.RegisterRoutes` + `httptest`) sobre `storage.PostgresStore` con
  migraciones completas.
- **Skips prohibidos en gate mode** (`PILOT_READINESS_GATE=1`): sin DB el gate
  falla. Un verde falso no puede habilitar un deploy.
- Al agregar una **tabla/consulta con scope de organización**, agregá el caso
  correspondiente a `crossorg_test.go` (list + GET + UPDATE + DELETE + uniforme
  404). El gate existe para que el próximo refactor de scoping no abra una fuga.
- Media restore productiva (volumen docker + chown) vive en `scripts/restore.sh`
  y se ejercita según `docs/deployment.md` §6; la suite valida el invariante que
  importa para pilotos (ningún restore mezcla ni reasigna organizaciones).

## 6. Gate B: la red de talleres (#462)

Obligatorio antes de que una fábrica y una tienda reales trabajen juntas en
Granete. Se suma al de las secciones anteriores, no lo reemplaza.

```bash
scripts/sales-network-gate-b.sh                    # todo
scripts/sales-network-gate-b.sh --stage postgres   # base y API, unos 3 minutos
scripts/sales-network-gate-b.sh --stage browser    # sólo las pantallas
```

En la CI es el job `Sales Network Gate B`, y `Foundation Gate A` no pasa sin él.
Las pantallas corren ahí en los mismos grupos que el resto del navegador.

Las pruebas exigidas están, una por una, en
`scripts/sales_network_gate_proofs.json`. Una que se borre, cambie de nombre o se
saltee hace fallar el gate: `go test` solo daría verde.

### El recorrido

`TestSalesNetworkGate` (`backend-go/tests/pilotreadiness/sales_network_gate_test.go`)
va de punta a punta por HTTP, con PostgreSQL real y el rol de la aplicación. Cada
paso usa lo que dejó el anterior.

| Paso | Qué demuestra |
|---|---|
| `FactoryProvisionsAConnectedStore` | La fábrica crea la tienda ya vinculada; su gente entra por invitación y no pertenece a la fábrica |
| `FactoryPublishesCatalogAndPrices` | Catálogo v1, lista de precios, condiciones para la tienda y precio al público |
| `SellerQuotesWithThePinnedVersion` | La vendedora cotiza un mueble publicado y la obra queda con esa fábrica |
| `OnlyARelatedFactoryReceivesTheOrder` | Saber el id de una fábrica no alcanza: se rechaza y no queda nada guardado |
| `DoubleClickCreatesOneOrder` | Doce envíos a la vez dejan un pedido, un envío, un hecho y una anotación por taller |
| `FactoryAsksAndAccepts` | Aclaración, respuesta, aceptación y fecha; la fábrica no recibe al cliente ni el precio al público |
| `NewVersionsDoNotTouchWhatWasSent` | Con catálogo y precios v2 en vigencia, el pedido y la cotización son iguales byte por byte |
| `StoreReadsNothingPrivateOfTheFactory` | Ni costos, ni listas, ni despiece, ni notas internas |
| `PartnerInstallsOnlyWhatItWasGiven` | El instalador ve sólo su trabajo, y nada desde que pasa a otro |
| `StrangerFindsNothing` | Un taller ajeno recibe 404 en cada recurso compartido y no aparece nada en sus listas |
| `DatabaseAloneKeepsWorkshopsApart` | Lo mismo con SQL directo, sin los filtros de la aplicación |
| `SuspendedRelationshipStopsNewWorkAndKeepsHistory` | Con el vínculo suspendido no entran pedidos ni se aceptan; lo hecho se sigue leyendo |
| `SuspendedOrganizationStopsAtOnce` | Las sesiones de una tienda suspendida dejan de servir en el momento y sus pedidos siguen |
| `TwoFactoriesRequireAChoice` | Con dos fábricas hay que elegir, y cada una ve sólo lo suyo |
| `GenericSaveKeepsTheFactoryAndTheOrder` | Guardar la obra desde su formulario no cambia quién la fabrica ni su pedido |
| `ListsDoNotSlowDownWithTheRows` | Con 2.000 pedidos, talleres y personas más, las listas hacen las mismas consultas y contestan a tiempo |

Las variantes (concurrencia, fallas a mitad de camino, permisos de la base y
migraciones con datos de antes) son las pruebas de `internal/storage` del archivo
de pruebas exigidas.

### Lo que no puede volver

`TestNetworkLegacyPathsStayGone` busca cada camino viejo donde vivía:

- Las rutas `/api/admin/users`, `/api/org/team`, `/api/org/members` y el registro
  público no existen, tampoco para la plataforma, y ninguna pantalla las llama.
- El vínculo con el taller que creó la tienda (`parent_organization_id`) sólo se
  anota. Una función o política nueva que lo use para decidir hace fallar el gate.
- Toda tabla con datos de un taller tiene su política. Las tres excepciones están
  en la prueba con su motivo.
- La sesión no viaja en la dirección de un archivo, y sólo un ingreso rechazado
  sigue adelante si no se puede anotar en el historial.

`TestSalesNetworkUpgrade` lleva una base anterior a la red, con una fábrica, su
tienda y otro taller, por todas las migraciones: no cambia ningún dato de antes,
la tienda queda vinculada y cada taller sigue viendo sólo lo suyo.

### Tiempos medidos

Medidos el 2026-12-31 con 2.000 filas de más de cada cosa, 40 pedidos seguidos a
cada lista, con la base y el servidor en la misma máquina de desarrollo:

| Qué | Consultas | p50 | p95 |
|---|---:|---:|---:|
| Cambiar de taller | 16 | 5 ms | 6 ms |
| Equipo (2.000 personas) | 14 | 151 ms | 152 ms |
| Talleres de la plataforma | 11 | 18 ms | 19 ms |
| Tiendas de la fábrica | 12 | 16 ms | 17 ms |
| Vínculos | 12 | 10 ms | 10 ms |
| Pedidos, vistos por la fábrica | 14 | 15 ms | 20 ms |
| Pedidos, vistos por la tienda | 14 | 12 ms | 13 ms |
| Instalaciones | 12 | 8 ms | 8 ms |

El gate falla si una lista hace más consultas con muchas filas que con pocas, o si
el p95 pasa de un segundo. El límite es holgado porque las máquinas de la CI son
más lentas; lo estricto es la cantidad de consultas.

### Qué cubre cada criterio de #462

| Criterio | Dónde se prueba |
|---|---|
| Gate A completo | §1 y `progress/gate_a_462_coverage.md` (34 de 34) |
| Recorrido de la red y variantes maliciosas | `TestSalesNetworkGate`; descuentos en `TestQuoteDiscount*`; vínculo cortado en cada etapa en `TestManufacturingOrderWithAStoppedRelationship` y `TestInstallationOrder*` |
| PostgreSQL, permisos, API, navegador y correos reales | Las dos etapas del gate; correos en `TestEmailOutbox*` y `TestCustomerNoticeSendIsQueuedOnce*` |
| Actualización con datos de antes | `TestSalesNetworkUpgrade` y las pruebas `*Migration*` |
| Nada salteado | `scripts/ci_sales_network_gate.py verify` |
| Caminos viejos | `TestNetworkLegacyPathsStayGone` |
| Fallas a mitad de camino | `*FailsWhole`, `*RollsBack` y `*ConcurrencyAndRollback` |
| Diagnóstico sin secretos | El log de cada job. El navegador de la red no guarda trazas ni capturas en la CI, porque llevarían sesiones |
| Bloquea la fusión y el despliegue | `Foundation Gate A` depende de `Sales Network Gate B`; `docs/deployment.md` §5.3 |
