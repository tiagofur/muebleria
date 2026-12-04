# 14 — Candidato r6: corte longitudinal primero y forma de registros de las muestras (#1769)

Estado: **NOT_TESTED / notClaimed**. r6 reemplaza a r5 como candidato de la
próxima prueba controlada de importación CADLink/CADmatic 4 en la HPP 250. No
declara compatibilidad: sólo el resultado de campo del dueño (`.RLT` + revisión
del operador, #348) puede promover el soporte.

## 1. Por qué r6 (revisión independiente del gate r5)

Antes de entregar el pack r5 una revisión independiente comparó los bytes r5 con
las muestras reales del cliente (`field/01`, `field/02`) y encontró:

| # | Hallazgo r5 | Resolución |
| --- | --- | --- |
| F1 | El optimizador podía emitir patrones `TYPE 4` (corte transversal primero, estrategia `best-fit-v`). Las muestras del cliente sólo usan `TYPE 0/1`. | r6: el plan exige corte longitudinal primero; un patrón que no lo cumple **bloquea** (`ptx_compile.pattern_crosscut_first_unsupported`). |
| F2 | Forma de registros distinta de las muestras: JOBS sin `STATUS`, celdas vacías de cola en CUTS, PARTS_UDI con ancho documentado completo. | r6: `fieldSampleShape = hpp250-samples-v1` (§3). |
| F3 | El descuento de canto L1/L2 se restaba del largo en lugar del ancho. | Issue y PR aparte: #1768 (PR #1770), anterior a r6. |
| F4 | El aviso "candidato, no validado en máquina" sólo aparecía en Configuración. | r6: aviso en el panel de optimización, en el toast de descarga del PTX y en el del pack de producción. |
| F5 | El fixture del gate usaba un id de proyecto que no tiene la forma de producción (UUID). Las muestras usan nombres libres (`MUESTRA-A`). | Fixture con id de proyecto con forma UUID, igual que en producción. |
| F6 | Las tildes se eliminaban (`COSTADO ÑANDÚ` → `COSTADO ANDU`) y la falta de códigos congelados mostraba un bloqueo genérico. | Normalización NFD antes del filtro ASCII (`COSTADO NANDU`); bloqueo `label_authority_missing` con el error real y la acción "Volvé a liberar la producción…". |

## 2. Identidad industrial

| Elemento | Identidad | Valor |
| --- | --- | --- |
| Profile | `ptx-cadmatic-4@r6` | digest `5542c4a3b998c3f35cdf327fbbed2fd688950f5e0f44f12c3d436ac6a5d66cb7` |
| Adapter | `granete-ptx@1.5.0` | implementationDigest `7354dd0ba0b6510bff8273c6ff1160b6fb92b5073a7290eb45a72b024a85b4df` |
| Receiver policy | `HPP250-CAD4-R5-CANDIDATE` | sin cambios respecto de r5 (BOOK=3, KERF 4.4/4.4, RULE 6/1/1/1, TRIM geometry, recut OMIT) |
| TITLE | `GRANETE-R6-FIELD-TEST` | 21 caracteres (límite documentado 25) |
| Soporte | `NOT_TESTED` / `notClaimed` | nunca promovido por serializar |

r1..r5 quedan como revisiones históricas inmutables. Una selección persistida en
r5/1.4.0 resuelve como `PROFILE_DIGEST_MISMATCH` (blocker stale accionable) y
**nunca** se retargetea a r6 automáticamente. La identidad 1.4.0 (`8c13f67b…`)
se conserva en `PTX_ADAPTER_1_4_0_HISTORICAL_IDENTITY`. Paridad TS ↔
`contracts/machineOutputCatalog.contract.json` ↔ Go
(`backend-go/internal/domain/machineoutputselection.go`).

## 3. Dimensiones nuevas (todas llegan a bytes o a un gate)

`PTX_COMPILER_R6_REQUIRED_DIMENSIONS` = las cuatro de r5 más:

```text
patternTypePolicy = longitudinal-rip-only → todo PATTERNS es TYPE 0; otro eje primero BLOQUEA
fieldSampleShape  = hpp250-samples-v1     → JOBS 8 celdas con STATUS=1
                                             CUTS 9 celdas (sin pieza o Xn) / 10 (con pieza)
                                             PARTS_UDI 7 celdas (4 INFO, INFO2..4 vacíos)
```

- **Optimizador** (`packages/domain/src/optimizer`): `requireLongitudinalRipFirst`
  restringe las estrategias a `best-fit-h` y `strip` (ambas cortan primero en Y).
  La UI lo activa sola cuando el destino configurado lo exige
  (`requiresLongitudinalRipFirst`), con aviso visible. Ninguna estrategia abre
  una hoja con una pieza que ocupe todo el ancho útil (el corte en Y sería
  exacto y no registraría pasada). Si una pieza sólo cabe así, el plan bloquea
  con `cut_plan.rip_first_full_width_piece` y el mensaje nombra la pieza
  (decisión de #1769: no se emite un "corte longitudinal" vacío).
  Red de seguridad: un candidato cuya primera pasada no sea Y se rechaza
  (`cut_plan.rip_first_violated`).
- **Compilador** (`packages/excel/src/ptx/compileCutPlan.ts`): segunda línea de
  defensa — un plan con corte transversal primero no produce bytes.
- **Readback** (`verifyCutPlanPtxReadback.ts`): verifica la forma de las muestras
  (UDI exacto, producción vacía en filas sin pieza) sobre los bytes finales, y
  por sí mismo, sin depender de la traza, `PATTERNS.TYPE = 0`
  (`patterns.type_policy`) y `JOBS.STATUS = 1` (`jobs.status`).

## 4. Pack de prueba de campo r6 (local, no versionado)

Generador: `packages/excel/src/ptx/r6ReviewFieldPack.generate.test.ts` (sólo corre
con `GRANETE_R6_REVIEW_PACK_DIR`; CI lo salta). Recorre la ruta productiva real:
fixture de release congelado → proyección de etiquetas → optimizador →
`generateSelectedCuttingOutput` r6 → parse + preflight + readback → field pack.

```bash
cd packages/excel && GRANETE_R6_REVIEW_PACK_DIR=$PWD/../../artifacts-local/ptx-r6-review pnpm exec vitest run src/ptx/r6ReviewFieldPack.generate.test.ts
```

Resultado (2026-12-03, dos corridas byte a byte idénticas):

| Archivo | SHA-256 |
| --- | --- |
| `G31D7FB0D3BAF.ptx` (2353 bytes) | `2886539578470b40fa4544ea3521cca63ed13cdb8cf71fb23291c09401f1752f` |
| `manifest.json` | `ef98ddcc29cc95ae64acaf769fbb48a0a6c67b99081cfebb3fc51fadeb39cc9c` |
| `expected_identity.json` | `810bd7e29654eaa9e9b59d55d611a27dec8def1ce5f60ad027043ce81ca67b7b` |
| `CHECKSUMS.sha256` | `8a678fd0df8eada514b6b550486be17c4d7ccf955b5682e67b655c7b1d15d290` |

Registros: 1 JOBS, 7 PARTS_REQ/INF/UDI, 3 BOARDS, 2 MATERIALS, 2 OFFCUTS,
3 PATTERNS (todos `TYPE 0`), 16 CUTS — 48 en total.

Comando de campo (README del pack, sólo importación/conversión, **no cortar**):

```text
cadlink.exe "G31D7FB0D3BAF.ptx" "<saw-output-dir>" /CAD4 /RESULT="<result-dir>" /UDI /INF
```

Éxito esperado: `.RLT` = `0/0/0`. Cualquier otro valor se diagnostica con el
catálogo de `12_cadlink_rlt_field_pack.md`.

## 5. Incógnitas que sólo resuelve el campo

- Si CADmatic 4 acepta `STATUS=1` en JOBS para un job importado (las muestras lo
  traen así; no hay documentación que lo exija).
- Si CADLink exige o tolera celdas vacías de cola en CUTS/PARTS_UDI distintas de
  las de las muestras.
- Si los patrones `TYPE 0` producidos por `best-fit-h`/`strip` aprovechan el
  tablero como espera el operador (merma aceptable).
- Comportamiento de `92 + Xn` (retazos) en esta instalación.
- Formas que r6 **no** iguala a las muestras (no se cambiaron sin evidencia de
  que CADLink las rechace):

  | Registro | Pack r6 | Muestras |
  | --- | --- | --- |
  | PARTS_INF | 33 celdas | 30 celdas |
  | BOARDS | 9 celdas | 11 celdas |
  | PATTERNS | 8 celdas | 9 (celda vacía de cola) |
  | PARTS_UDI INFO1 | vacío (sin autoridad de imagen) | referencia de imagen (p. ej. `ETQ-A1.png`) |

  Si el `.RLT` señala alguno de estos campos, es el próximo ajuste.

## 6. Reproducibilidad de r5

Desde #1769 el fixture del gate (`r5FieldCandidateFixture.ts`) y el generador
sirven a r6: el id de proyecto pasó a forma UUID y el plan exige corte
longitudinal primero. Además #1768 ya había cambiado las medidas (eje del
canto). Una selección r5/1.4.0 resuelve stale por diseño, así que los SHA del
pack r5 de `13_final_r5_candidate_gate.md` quedan como **registro histórico no
regenerable**: r5 nunca se envió al cliente.

El resultado de campo vuelve a #348; sólo el dueño lo aporta.
