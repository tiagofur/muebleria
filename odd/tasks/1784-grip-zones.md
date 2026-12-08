# #1784 — Agarre inferior y superior independientes

Base `b22c10e9`, rama `feat/1784-grip-zones`. Alcance y aceptación: la issue.

## Diseño

- `grip_styles.zone` = `lower` (`inferior`, `alto`) | `upper` (`superior`). Un estilo declara sólo los tipos de su zona. La zona superior no admite `gola`. Un predeterminado por organización **y zona**; nombre único por zona.
- El proyecto guarda `grip_style_id` (inferior) y `upper_grip_style_id`. El snapshot sigue siendo **una** copia con receta por tipo: aplicar un estilo reemplaza sólo los tipos de su zona. Motor, cotización y release no cambian.
- `PUT /projects/{id}/grip` no cambia de forma: la zona la dice el estilo.
- La excepción por mueble exige un estilo de la zona del mueble (`GRIP_STYLE_ZONE_MISMATCH`).
- Proyectos existentes: snapshot intacto, `upper_grip_style_id` NULL. Proyectos nuevos: se congelan los dos predeterminados al crearlos (hoy no reciben ninguno).
- Migración 000198: estilos existentes pasan a `lower`; sus recetas superiores `handle`/`bottom_overhang` originan estilos `upper`; las `gola` superiores se retiran (quedan en `migration_report`). Predeterminado superior: «Puerta rebasada» (20 mm o el número del taller).

## Tareas

- [x] ADR-0009 enmienda 3 + opening-front-system §16
- [x] Dominio, migración, storage, API, OpenAPI
- [x] Web Ajustes › Agarres
- [x] SketchUp (dos selectores, excepción por zona, versión)
- [x] Guía de uso
- [ ] Verificación (falta la comprobación en SketchUp real)

## Decisiones tomadas al verificar

- Los estilos superiores no cuentan como decisión de apertura del taller: si contaran, la «Puerta rebasada» sembrada deshabilitaría la gola en talleres que sólo tienen jaladera.
- Los muebles altos siguen al agarre inferior.

## Evidencia

- `domain`, `engine`, `api`, `storage`, `tests/pilotreadiness`: PASS; `go build ./...` PASS.
- `pnpm typecheck`, `pnpm test`, `pnpm openapi:check`: PASS.
- `scripts/test_ci_*.py` (95) y `test_factory_*.py` (47): PASS.
- Extensión: `bundle exec rake verify` PASS (1602 pruebas); harness JS de agarre 17 PASS.
- Gate de navegador desechable, 7 specs de agarre: 6 PASS en la corrida conjunta; `opening-profile-members-picker` chocó ahí con un código de herraje sembrado por otro spec y pasa solo.
- Capturas: `docs/demo/evidence/1784/`.
- Cotización: una alacena no compra la gola de los bajos (`TestDesignQuoteChargesNoGolaToWallCabinets`): PASS.
- Release de ese caso mixto: sin prueba propia.
- SketchUp real: NOT_RUN.
