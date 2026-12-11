/**
 * Hardware kit wizard store action (#1416).
 *
 * Executes the pure domain plan (planHardwareKit) against REAL catalog state:
 * the UI preview is a courtesy, this re-derivation is what decides create vs
 * reuse. One saveAndToast adds every new hardware AND the agregado in a single
 * catalog mutation so state and persistence stay coherent (the repository's
 * upsert path POSTs hardware/agregados with client ids and the server keeps
 * validating recipes fail-closed — nothing here bypasses server authority).
 */

import type {
  Agregado,
  AgregadoRigidMember,
  Hardware,
  HardwarePiece,
  HardwareKitCreateRequest,
  HardwareKitResult,
  HardwareVisualAssetBinding,
} from '@granete/domain';
import {
  effectiveVariantLabel,
  isDrawerSystemAgregado,
  heightCodeSlug,
  MAX_CATALOG_CODE_LENGTH,
  MAX_VARIANT_LABEL_LENGTH,
  KIT_TEMPLATE_DRAWER_HANDS_ID,
  planHardwareKit,
  planHardwareKitSystem,
  type HardwareKitSystemCreateRequest,
  type HardwareKitSystemEligibilityRequest,
  type HardwareKitTemplate,
  type OptionGroup,
} from '@granete/domain';

import type { CatalogStoreCtx, AddSystemHeightRequest } from './shared';
import type { Catalog } from '@granete/domain';

export type HardwareKitSlice = {
  readonly createHardwareKit: (req: HardwareKitCreateRequest) => Promise<HardwareKitResult>;
  /** #1546 M4: sistema generador — kits por altura + accesorios del E + agregado con variantes. */
  readonly createHardwareKitSystem: (req: HardwareKitSystemCreateRequest) => Promise<HardwareKitResult>;
  /** #1596 alcance 10: añadir una altura faltante a un sistema ya creado. */
  readonly addSystemHeight: (req: AddSystemHeightRequest) => Promise<{ readonly kitCode: string; readonly agregadoCode: string }>;
};

const DESIGN_NOTES = (kitCode: string): string =>
  `Parte de diseño del juego ${kitCode}: se dibuja y abre, no cotiza por sí sola (#1416).`;

export function createHardwareKitActions(ctx: CatalogStoreCtx): HardwareKitSlice {
  return {
    createHardwareKit: async (req): Promise<HardwareKitResult> => {
      const catalog = ctx.get().catalog;
      if (!catalog) {
        throw new Error('El catálogo no está cargado.');
      }

      const hardwareList = catalog.hardware ?? [];
      // #1422 slice 2: las plantillas del taller participan de la
      // re-derivación — el plan NUNCA confía en el preview del cliente; una
      // plantilla custom inválida falla cerrado aquí igual que en la UI.
      const plan = planHardwareKit(
        req.input,
        {
          hardwareCodes: new Set(hardwareList.map((h) => h.code)),
          agregadoCodes: new Set((catalog.agregados ?? []).map((a) => a.code)),
        },
        ctx.get().kitTemplates,
      );
      if (plan.blockedCode) {
        throw new Error(
          `Ya existe un ensamble con el código «${plan.blockedCode}». Cambiá el código del ensamble para continuar.`,
        );
      }

      // Reuse resolves ids from the live catalog; new entries get fresh ids so
      // the recipe can reference them before anything is persisted. Ids are
      // decided EXACTLY ONCE per code (Map): a `?? ctx.newId()` inline would
      // mint a different id per call and leave the recipe referencing
      // hardware rows that were never created.
      const idByCode = new Map(hardwareList.map((h) => [h.code, h.id] as const));
      const idFor = (code: string): string => {
        const existingId = idByCode.get(code);
        if (existingId) return existingId;
        const fresh = ctx.newId();
        idByCode.set(code, fresh);
        return fresh;
      };
      // El id del kit se decide UNA vez antes de crear/vincular partes
      // (#1422 slice 1): el link de cada parte apunta aquí.
      const kitId = idFor(plan.kit.code);

      const createdCodes: string[] = [];
      const reusedCodes: string[] = [];
      const newHardware: Hardware[] = [];
      const updatedHardware: Hardware[] = [];

      if (plan.kit.exists) {
        reusedCodes.push(plan.kit.code);
      } else {
        newHardware.push({
          id: idFor(plan.kit.code),
          code: plan.kit.code,
          name: plan.kit.name,
          unit: 'set',
          costPerUnit: plan.kit.costPerUnit,
          active: true,
          notes: 'Juego comercial creado por el asistente de juego de herraje.',
        });
        createdCodes.push(plan.kit.code);
      }

      for (const design of plan.designs) {
        if (design.exists) {
          reusedCodes.push(design.code);
          // #1422 slice 1: un juego legacy (creado antes del link) se
          // vincula al RE-ejecutar el asistente — misma mutación, sin UI
          // extra. Solo si la parte aún no tiene kit.
          const existingPart = hardwareList.find((h) => h.code === design.code);
          if (existingPart && !existingPart.kitHardwareId) {
            updatedHardware.push({
              ...existingPart,
              kitHardwareId: kitId,
            });
          }
          continue;
        }
        const binding = req.designs?.[design.slot];
        // #1518 F1 (was #1512 S2b hands): un grupo multi-diseño crea UNA
        // fila con pieces — el SKP de cada slot del grupo se vincula como la
        // pieza de ese ancla. El ancla sin upload queda sin asset: cae al
        // visualAsset global (box preview hasta subir el SKP, honesto).
        if (design.handsParts) {
          const pieces: HardwarePiece[] = design.handsParts
            .map((part) => {
              const binding = req.designs?.[part.slot];
              return binding ? ({ anchor: part.hand, asset: binding } as HardwarePiece) : null;
            })
            .filter((pc): pc is HardwarePiece => pc !== null);
          newHardware.push({
            id: idFor(design.code),
            code: design.code,
            name: design.name,
            unit: 'piece',
            costPerUnit: 0,
            active: true,
            previewShape: 'slide',
            notes: DESIGN_NOTES(plan.kit.code),
            kitHardwareId: kitId,
            ...(pieces.length > 0 ? { pieces } : {}),
          });
          createdCodes.push(design.code);
          continue;
        }
        newHardware.push({
          id: idFor(design.code),
          code: design.code,
          name: design.name,
          unit: 'piece',
          costPerUnit: 0,
          active: true,
          previewShape: 'slide',
          notes: DESIGN_NOTES(plan.kit.code),
          kitHardwareId: kitId,
          ...(binding ? { visualAsset: binding } : {}),
        });
        createdCodes.push(design.code);
      }

      const presentationMotion = presentationMotionFor(plan.agregado.motion, plan.agregado.depthMm);
      const agregado: Agregado = {
        id: ctx.newId(),
        code: plan.agregado.code,
        name: plan.agregado.name,
        active: true,
        externalDims: {
          width: plan.agregado.widthMm,
          height: plan.agregado.heightMm,
          depth: plan.agregado.depthMm,
        },
        // Motion por plantilla (#1422 slice 2): translate (cajón), rotate
        // (bisagra/puerta) o none (jaladera). Mapeo tipado sin casts; el
        // switch cubre la unión y el default (none) omite el campo
        // (#1424 rev; cálculo único — #1428 rev S5).
        commercialKitHardwareId: idFor(plan.kit.code),
        // Motion por plantilla (#1422 slice 2): translate (cajón), rotate
        // (bisagra/puerta) o ausente (jaladera). Mapeo tipado sin casts;
        // cálculo único (#1428 rev S5) — el E2E del wizard lo assertiona
        // (presentation_motion {kind: translate} en el readback).
        ...(presentationMotion ? { presentationMotion } : {}),
        rigidMembers: plan.designs.flatMap((design): AgregadoRigidMember[] => {
          // #1512 S2b: un grupo multi-diseño genera un MIEMBRO POR MANO —
          // todos apuntando a la fila compartida; la ref X va vacía y el
          // default por mano (EffectivePlacement) deriva el anclaje.
          if (design.handsParts) {
            const sharedId = idFor(design.code);
            return design.handsParts.map((part) => ({
              memberId: part.memberId,
              role: part.role,
              source: { kind: 'fixed' as const, fixed: { hardwareId: sharedId } },
              placement: {
                x: { offsetMm: part.offsetMm },
                y: { ref: 'min' as const, offsetMm: 0 },
                z: { ref: 'min' as const, offsetMm: 0 },
              },
              bomRole: 'included_in_kit' as const,
              actorMembership: part.membership,
              hand: part.hand,
            }));
          }
          return [
            {
              memberId: design.memberId,
              role: design.role,
              source: { kind: 'fixed', fixed: { hardwareId: idFor(design.code) } },
              placement: design.placement,
              bomRole: 'included_in_kit',
              actorMembership: design.membership,
            },
          ];
        }),
      };

      await ctx.saveAndToast(
        (c) => ({
          ...c,
          hardware: [
            ...(c.hardware ?? []).map((h) => updatedHardware.find((u) => u.id === h.id) ?? h),
            ...newHardware,
          ],
          agregados: [...(c.agregados ?? []), agregado],
        }),
        `✓ Juego «${plan.kit.code}» creado`,
      );

      return {
        createdCodes,
        reusedCodes,
        agregadoCode: agregado.code,
        agregadoId: agregado.id,
      };
    },

    // #1546 M4 + #1553: sistema generador — ejecuta el plan del sistema: un
    // kit multi-diseño por altura, herrajes accesorios del E con piezas por
    // ancla, grupo de accesorios vinculado al kit E y UN agregado con
    // variantes de altura cuya receta NO lleva miembros de kit fijos (el
    // sync por bahía materializa las partes del kit efectivo — paridad #1493).
    //
    // Con sesión, la aplicación es SERVER-SIDE (#1553): el plan materializado
    // viaja al endpoint transaccional y el servidor lo aplica en UNA
    // transacción (409 tipado con los códigos en conflicto, rollback total
    // ante cualquier falla); el estado local se hace con los códigos y los
    // ids de variant set que el SERVIDOR confirma. En guest (sin backend)
    // queda el camino local de una sola mutación — mismo modelado, sin
    // transacción multi-entidad.
    createHardwareKitSystem: async (req): Promise<HardwareKitResult> => {
      const catalog = ctx.get().catalog;
      if (!catalog) {
        throw new Error('El catálogo no está cargado.');
      }
      const hardwareList = catalog.hardware ?? [];
      const existing = {
        hardwareCodes: new Set(hardwareList.map((h) => h.code)),
        agregadoCodes: new Set((catalog.agregados ?? []).map((a) => a.code)),
      };
      const plan = planHardwareKitSystem(req.input, existing);
      if (plan.blockedCode) {
        throw new Error(
          `Ya existe un ensamble con el código «${plan.blockedCode}». Cambiá el código del sistema para continuar.`,
        );
      }

      const idByCode = new Map(hardwareList.map((h) => [h.code, h.id] as const));
      const idFor = (code: string): string => {
        const existingId = idByCode.get(code);
        if (existingId) return existingId;
        const fresh = ctx.newId();
        idByCode.set(code, fresh);
        return fresh;
      };

      const createdCodes: string[] = [];
      const reusedCodes: string[] = [];
      const newHardware: Hardware[] = [];
      const systemKitIds = new Map<string, string>(); // kit code → kit id (#1633)

      // 1. Kit multi-diseño por altura (FIJ/MOV con pieces por ancla).
      for (const kit of plan.kits) {
        const kitId = idFor(kit.code);
        systemKitIds.set(kit.code, kitId);
        if (kit.exists) {
          reusedCodes.push(kit.code);
        } else {
          newHardware.push({
            id: kitId,
            code: kit.code,
            name: kit.name,
            unit: 'set',
            costPerUnit: kit.costPerUnit, // #1633: precio por altura
            active: true,
            notes: `Juego ${kit.heightCode} del sistema ${req.input.code.trim()} (M4).`,
          });
          createdCodes.push(kit.code);
        }
        // Filas multi-diseño del kit (FIJ/MOV): pieces desde los uploads.
        for (const design of kit.designs) {
          if (!design.handsParts) continue;
          if (design.exists) {
            reusedCodes.push(design.code);
            continue;
          }
          const pieces = design.handsParts
            .map((part) => {
              const binding = req.designs?.[`${kit.code}:${part.hand}:${design.code}`];
              return binding ? ({ anchor: part.hand, asset: binding } as HardwarePiece) : null;
            })
            .filter((pc): pc is HardwarePiece => pc !== null);
          newHardware.push({
            id: idFor(design.code),
            code: design.code,
            name: design.name,
            unit: 'piece',
            costPerUnit: 0,
            active: true,
            previewShape: 'slide',
            notes: DESIGN_NOTES(kit.code),
            kitHardwareId: kitId,
            ...(pieces.length > 0 ? { pieces } : {}),
          });
          createdCodes.push(design.code);
        }
      }

      // 2. Herrajes accesorios del E con piezas por ancla (F1). #1596: el
      // accesorio SIEMPRE declara sus piezas por ancla (con o sin SKP — el
      // lado queda con diseño pendiente, nunca invisible) con offsets
      // EXPLÍCITOS (decisión 2: dibuja en 0,0,0 y posiciona por offset) y la
      // declaración de movimiento que el motor ya lee (decisión 4: «Al
      // abrir» = actor:drawer por defecto, nunca inferido del nombre).
      for (const acc of plan.accessories) {
        const accId = idFor(acc.code);
        if (acc.exists) {
          reusedCodes.push(acc.code);
          continue;
        }
        const pieces = acc.anchors.map((anchor) => {
          const binding = req.designs?.[`${acc.code}:${anchor}`];
          const offset = acc.pieceOffsets?.[anchor] ?? { x: 0, y: 0, z: 0 };
          return {
            anchor,
            ...(binding ? { asset: binding } : {}),
            offsetMm: { x: offset.x, y: offset.y, z: offset.z },
          } as HardwarePiece;
        });
        const actorMembership = acc.actorMembership ?? 'actor:drawer';
        newHardware.push({
          id: accId,
          code: acc.code,
          name: acc.name,
          unit: 'piece',
          costPerUnit: acc.costPerUnit, // #1633: precio del inserto
          active: true,
          notes: `Inserto de la altura ${acc.heightCode} del sistema ${req.input.code.trim()} (#1519/#1633): se elige por mueble y el motor lo monta por cajón.`,
          pieces,
          designParts: [
            { componentName: acc.code, actorMembership, label: '', finishKey: '' },
          ],
        });
        createdCodes.push(acc.code);
      }

      // 3. Grupo de accesorios del kit E (#1519).
      // 4. UN agregado con variantes de altura — receta SIN miembros de kit
      // fijos: el sync por bahía (syncAgregadoRigidMembersFromCatalog con el
      // kit efectivo) materializa las partes de la altura elegida (#1493).
      const presentationMotion = presentationMotionFor(plan.agregado.motion, plan.agregado.depthMm);
      const baseKit = plan.kits[0]!;
      const variantSetId = ctx.newId(); // server-assigned en sesión; local en guest (#1553)
      const agregado: Agregado = {
        id: ctx.newId(),
        code: plan.agregado.code,
        name: plan.agregado.name,
        active: true,
        externalDims: {
          width: plan.agregado.widthMm,
          height: Math.max(...plan.agregado.variants.map((v) => v.khMinMm)),
          depth: plan.agregado.depthMm,
        },
        commercialKitHardwareId: idFor(baseKit.code),
        ...(presentationMotion ? { presentationMotion } : {}),
        variantSets: [
          {
            id: variantSetId,
            dimension: 'height',
            variants: plan.agregado.variants.map((v) => ({
              nominalDimensionMm: v.khMinMm,
              hardwareId: idFor(v.kitCode),
              commercialKitHardwareId: idFor(v.kitCode),
              label: v.label,
              ...(v.backHeightMm !== undefined ? { backHeightMm: v.backHeightMm } : {}),
            })),
          },
        ],
        drawerSystem: plan.agregado.drawerSystem,
      };

      // 5. #1633: un selector de insertos por altura con insertos (kind
      // hardware, vinculado a SU juego), opciones en el orden declarado.
      const accessoryGroupDrafts: OptionGroup[] = plan.accessoryGroups.map((g) => ({
        id: ctx.newId(),
        code: g.code,
        name: g.name,
        kind: 'hardware',
        required: g.required,
        optionIds: g.optionIds.map((code) => idFor(code)),
        kitHardwareId: systemKitIds.get(g.kitCode)!,
        ...(g.defaultChoice ? { defaultChoice: g.defaultChoice } : {}),
      }));

      const serverApply = ctx.deps.createHardwareKitSystem;
      const authed = ctx.deps.getSession() === 'auth';
      if (serverApply && authed) {
        // Camino transaccional (#1553): el servidor valida vocabulario y
        // referencias, re-chequea códigos bajo advisory locks y aplica TODO
        // en una tx — un fallo a mitad no deja sistema a medias.
        const created = await serverApply({
          expected_existing_codes: reusedCodes,
          hardware: newHardware.map(kitSystemHardwareRow),
          agregado: {
            id: agregado.id,
            code: agregado.code,
            name: agregado.name,
            active: agregado.active !== false,
            width_mm: agregado.externalDims?.width ?? 0,
            height_mm: agregado.externalDims?.height ?? 0,
            depth_mm: agregado.externalDims?.depth ?? 0,
            commercial_kit_hardware_id: agregado.commercialKitHardwareId ?? '',
            presentation_motion: (agregado.presentationMotion as unknown as Record<string, unknown>) ?? null,
            variant_sets: (agregado.variantSets ?? []).map((vs) => ({
              id: '', // el servidor lo asigna (fin del id derivado del nombre)
              dimension: vs.dimension,
              variants: vs.variants.map((v) => ({
                nominalDimensionMm: v.nominalDimensionMm,
                hardwareId: v.hardwareId,
                commercialKitHardwareId: v.commercialKitHardwareId ?? null,
                ...(v.label ? { label: v.label } : {}),
                ...(v.backHeightMm ? { backHeightMm: v.backHeightMm } : {}),
              })),
            })),
            ...(agregado.drawerSystem ? { drawer_system: agregado.drawerSystem } : {}),
          },
          option_groups: accessoryGroupDrafts.map((g) => ({
            id: g.id,
            code: g.code,
            name: g.name,
            kind: 'hardware' as const,
            required: g.required,
            option_ids: g.optionIds,
            kit_hardware_id: g.kitHardwareId ?? '',
            ...(g.defaultChoice === 'none' ? { default_choice: 'none' as const } : {}),
          })),
          // #1596 decisión 9: la elegibilidad se aplica en la MISMA
          // transacción del servidor.
          eligibility_group: req.eligibilityGroup
            ? req.eligibilityGroup.existingGroupId
              ? { existing_group_id: req.eligibilityGroup.existingGroupId }
              : {
                  id: req.eligibilityGroup.id ?? '',
                  code: req.eligibilityGroup.code ?? '',
                  name: req.eligibilityGroup.name ?? '',
                }
            : null,
        });

        // El estado local adopta la verdad del servidor: códigos creados/
        // reutilizados e ids de variant set asignados. Merge silencioso (la
        // persistencia ya ocurrió transaccionalmente).
        const serverAgregado: Agregado = {
          ...agregado,
          variantSets: (agregado.variantSets ?? []).map((vs, i) => ({
            ...vs,
            id: created.variant_set_ids[i] ?? vs.id,
          })),
        };
        // Review S7: el grupo de elegibilidad creado server-side se adopta
        // en el estado local (antes quedaba stale hasta el refetch).
        const eligibilityDraft =
          req.eligibilityGroup && !req.eligibilityGroup.existingGroupId
            ? {
                id: req.eligibilityGroup.id ?? ctx.newId(),
                code: req.eligibilityGroup.code ?? '',
                name: req.eligibilityGroup.name ?? '',
                kind: 'agregado' as const,
                required: false,
                optionIds: [created.agregado_id],
              }
            : null;
        const merged: Catalog = {
          ...catalog,
          hardware: [...(catalog.hardware ?? []), ...newHardware],
          agregados: [...(catalog.agregados ?? []), serverAgregado],
          ...(accessoryGroupDrafts.length > 0 || eligibilityDraft
            ? {
                optionGroups: [
                  ...(catalog.optionGroups ?? []),
                  ...accessoryGroupDrafts,
                  ...(eligibilityDraft ? [eligibilityDraft] : []),
                ],
              }
            : {}),
        };
        ctx.set({ catalog: merged });
        ctx.toast({ type: 'success', message: `✓ Sistema «${req.input.code.trim()}» creado (${plan.kits.length} alturas)` });
        return {
          createdCodes: [...created.created_codes],
          reusedCodes: [...created.reused_codes],
          agregadoCode: created.agregado_code,
          agregadoId: created.agregado_id,
        };
      }

      // Guest (sin backend): la elegibilidad se aplica en la MISMA mutación
      // local — sin éxito aparente: un grupo inexistente aborta todo antes
      // de escribir (#1596 decisión 9). El selector de insertos del E
      // (accessoryGroupDrafts, #1519/#1633) entran en la MISMA lista — review B1:
      // sin esto, guest creaba el sistema y perdía el selector.
      const guestOptionGroups = [...(catalog.optionGroups ?? []), ...accessoryGroupDrafts];
      if (req.eligibilityGroup) {
        if (req.eligibilityGroup.existingGroupId) {
          const target = guestOptionGroups.find(
            (g) => g.id === req.eligibilityGroup!.existingGroupId,
          );
          if (!target) {
            throw new Error('El grupo de elegibilidad elegido ya no existe. Volvé a abrir el asistente y elegilo de nuevo.');
          }
          if (!target.optionIds.includes(agregado.id)) {
            const idx = guestOptionGroups.findIndex((g) => g.id === target.id);
            guestOptionGroups[idx] = { ...target, optionIds: [...target.optionIds, agregado.id] };
          }
        } else {
          const code = req.eligibilityGroup.code ?? '';
          if (!code) {
            // S5 (review B): el servidor exige code; el camino guest falla igual.
            throw new Error('El grupo de elegibilidad nuevo necesita código.');
          }
          guestOptionGroups.push({
            id: req.eligibilityGroup.id ?? ctx.newId(),
            code,
            name: req.eligibilityGroup.name ?? '',
            kind: 'agregado',
            required: false,
            optionIds: [agregado.id],
          });
        }
      }

      await ctx.saveAndToast(
        (c) => ({
          ...c,
          hardware: [...(c.hardware ?? []), ...newHardware],
          agregados: [...(c.agregados ?? []), agregado],
          optionGroups:
            accessoryGroupDrafts.length > 0 || req.eligibilityGroup
              ? guestOptionGroups
              : c.optionGroups,
        }),
        `✓ Sistema «${req.input.code.trim()}» creado (${plan.kits.length} alturas)`,
      );

      return {
        createdCodes,
        reusedCodes,
        agregadoCode: agregado.code,
        agregadoId: agregado.id,
      };
    },

    /**
     * #1596 alcance 10: añadir una altura FALTANTE a un sistema ya creado
     * (decisión 8 — el escenario real: MERIVOBOX existe y el asistente se
     * bloquea). Crea el kit de la altura (misma estructura drawer-hands que
     * el sistema) y añade la variante al ensamble por la VÍA DE EDICIÓN
     * existente (un saveAndToast; el PUT de receta valida con If-Match).
     * Si el ensamble aún no está en ningún grupo kind:agregado, la
     * elegibilidad viaja en el mismo request (#1596 decisión 9).
     */
    addSystemHeight: async (req) => {
      const catalog = ctx.get().catalog;
      if (!catalog) throw new Error('El catálogo no está cargado.');
      const agregado = (catalog.agregados ?? []).find((a) => a.id === req.agregadoId);
      if (!agregado) throw new Error('El ensamble del sistema ya no existe.');
      // #1633: el sistema se reconoce por su marcador (o, en ensambles
      // previos, por el sufijo que les dio el asistente). El sufijo sólo
      // sigue sirviendo de PREFIJO para nombrar el juego nuevo.
      if (!isDrawerSystemAgregado(agregado)) {
        throw new Error(`«${agregado.code}» no es una familia de cajón.`);
      }
      const systemCode = agregado.code.replace(/-CAJON$/, '');
      // #1633: etiqueta libre y altura interior mínima como DATOS (la tabla
      // Blum es sólo un atajo de la UI). Mismas reglas que el alta.
      const label = req.heightCode.trim();
      if (!label) throw new Error('La altura nueva necesita una etiqueta.');
      if ([...label].length > MAX_VARIANT_LABEL_LENGTH) {
        throw new Error(`La etiqueta «${label}» supera ${MAX_VARIANT_LABEL_LENGTH} caracteres.`);
      }
      if (!Number.isFinite(req.khMinMm) || req.khMinMm <= 0) {
        throw new Error(`La altura ${label} necesita una altura interior mínima mayor que 0.`);
      }
      if (!Number.isFinite(req.kitCostPerUnit) || req.kitCostPerUnit < 0) {
        throw new Error(`El precio del juego ${label} no puede ser negativo.`);
      }
      if (req.backHeightMm !== undefined && !(Number.isFinite(req.backHeightMm) && req.backHeightMm > 0)) {
        throw new Error(`La altura de trasera de ${label} tiene que ser mayor que 0 mm.`);
      }
      const slug = heightCodeSlug(label);
      if (!slug) throw new Error(`La etiqueta «${label}» no deja un código de juego válido.`);
      const height = { code: label, khMinMm: req.khMinMm };

      const hardwareList = catalog.hardware ?? [];
      const kitCode = `${systemCode}-${slug}`;
      if ([...kitCode].length > MAX_CATALOG_CODE_LENGTH) {
        throw new Error(`El código ${kitCode} supera ${MAX_CATALOG_CODE_LENGTH} caracteres: acortá la etiqueta.`);
      }
      const existing = {
        hardwareCodes: new Set(hardwareList.map((h) => h.code)),
        agregadoCodes: new Set((catalog.agregados ?? []).map((a) => a.code)),
      };
      const heightVs = (agregado.variantSets ?? []).find((vs) => vs.dimension === 'height');
      if (
        heightVs?.variants.some(
          (v) =>
            v.nominalDimensionMm === height.khMinMm ||
            effectiveVariantLabel(v).toLowerCase() === label.toLowerCase(),
        )
      ) {
        throw new Error(`La familia ya tiene la altura ${label} o una de ${height.khMinMm} mm.`);
      }
      if (existing.hardwareCodes.has(kitCode)) {
        throw new Error(`El juego «${kitCode}» ya existe en el catálogo.`);
      }

      const systemName = agregado.name.replace(/^Cajón\s+/, '') || systemCode;
      const subPlan = planHardwareKit(
        {
          code: kitCode,
          name: `${systemName} ${label}`,
          kitCostPerUnit: req.kitCostPerUnit,
          widthMm: req.widthMm,
          heightMm: height.khMinMm,
          depthMm: req.depthMm,
          templateId: KIT_TEMPLATE_DRAWER_HANDS_ID,
        },
        existing,
      );

      const idByCode = new Map(hardwareList.map((h) => [h.code, h.id] as const));
      const idFor = (code: string): string => {
        const found = idByCode.get(code);
        if (found) return found;
        const fresh = ctx.newId();
        idByCode.set(code, fresh);
        return fresh;
      };
      const kitId = idFor(kitCode);

      const newHardware: Hardware[] = [
        {
          id: kitId,
          code: kitCode,
          name: `${systemName} ${label}`,
          unit: 'set',
          costPerUnit: req.kitCostPerUnit,
          active: true,
          notes: `Juego ${label} añadido a la familia ${systemCode} (#1596/#1633).`,
        },
      ];
      for (const design of subPlan.designs) {
        if (!design.handsParts) continue;
        // Review S6: un diseño preexistente se reutiliza, no se recrea —
        // recrearlo tiraría un 409 fail-closed sobre TODO el save.
        if (design.exists) {
          continue;
        }
        const pieces = design.handsParts
          .map((part) => {
            const binding = req.designs?.[`${kitCode}:${part.hand}:${design.code}`];
            return binding ? ({ anchor: part.hand, asset: binding } as HardwarePiece) : null;
          })
          .filter((pc): pc is HardwarePiece => pc !== null);
        newHardware.push({
          id: idFor(design.code),
          code: design.code,
          name: design.name,
          unit: 'piece',
          costPerUnit: 0,
          active: true,
          previewShape: 'slide',
          notes: DESIGN_NOTES(kitCode),
          kitHardwareId: kitId,
          ...(pieces.length > 0 ? { pieces } : {}),
        });
      }

      // #1625 → #1633: insertos de la altura nueva (cualquier altura) con
      // su selector vinculado al juego — misma forma que el asistente.
      const insertoIds: string[] = [];
      const insertoCodes = new Set<string>();
      for (const acc of req.insertos ?? []) {
        const code = `${systemCode}-${slug}-${acc.suffix}`;
        // Review #1637: tampoco puede pisar un perfil del juego («Fij I»).
        if (
          existing.hardwareCodes.has(code) ||
          insertoCodes.has(code) ||
          code === kitCode ||
          subPlan.designs.some((d) => d.code === code)
        ) {
          throw new Error(`El inserto «${code}» ya existe o se repite.`);
        }
        if ([...code].length > MAX_CATALOG_CODE_LENGTH) {
          throw new Error(`El código ${code} supera ${MAX_CATALOG_CODE_LENGTH} caracteres: acortá la etiqueta o el nombre.`);
        }
        const accPrice = acc.costPerUnit ?? 0;
        if (!Number.isFinite(accPrice) || accPrice < 0) {
          throw new Error(`El precio del inserto «${acc.name}» no puede ser negativo.`);
        }
        insertoCodes.add(code);
        const id = idFor(code);
        insertoIds.push(id);
        newHardware.push({
          id,
          code,
          name: `${systemName} ${label} — ${acc.name}`,
          unit: 'piece',
          costPerUnit: accPrice,
          active: true,
          notes: `Inserto de la altura ${label} de la familia ${systemCode} (#1625/#1633): se elige por mueble y el motor lo monta por cajón.`,
          pieces: acc.anchors.map((anchor) => {
            const binding = req.designs?.[`${code}:${anchor}`];
            const offset = acc.pieceOffsets?.[anchor] ?? { x: 0, y: 0, z: 0 };
            return {
              anchor,
              ...(binding ? { asset: binding } : {}),
              offsetMm: { x: offset.x, y: offset.y, z: offset.z },
            } as HardwarePiece;
          }),
          designParts: [
            { componentName: code, actorMembership: acc.actorMembership ?? 'actor:drawer', label: '', finishKey: '' },
          ],
        });
      }
      const insertoGroup: OptionGroup | null =
        insertoIds.length > 0
          ? {
              id: ctx.newId(),
              code: `${systemCode}_LATERAL_${slug}`,
              name: `Insertos ${label}`, // mismo nombre que el alta (#1633)
              kind: 'hardware',
              required: false,
              optionIds: insertoIds,
              kitHardwareId: kitId,
            }
          : null;
      if (insertoGroup && [...insertoGroup.code].length > MAX_CATALOG_CODE_LENGTH) {
        throw new Error(`El código de selector ${insertoGroup.code} supera ${MAX_CATALOG_CODE_LENGTH} caracteres: acortá la etiqueta.`);
      }
      if (insertoGroup && (catalog.optionGroups ?? []).some((g) => g.code === insertoGroup.code)) {
        throw new Error(`Ya existe un selector «${insertoGroup.code}»: renombralo antes de añadir los insertos.`);
      }

      const newVariant = {
        nominalDimensionMm: height.khMinMm,
        hardwareId: kitId,
        commercialKitHardwareId: kitId,
        label, // #1633: la etiqueta se persiste como dato
        ...(req.backHeightMm !== undefined ? { backHeightMm: req.backHeightMm } : {}),
      };
      // La variante nueva entra en el variant set height EXISTENTE; la
      // altura externa del ensamble sube al máximo de sus variantes.
      const withVariant = (variantSetId: string): Agregado['variantSets'] =>
        (agregado.variantSets ?? []).some((vs) => vs.dimension === 'height')
          ? (agregado.variantSets ?? []).map((vs) =>
              vs.dimension === 'height' ? { ...vs, variants: [...vs.variants, newVariant] } : vs,
            )
          : [...(agregado.variantSets ?? []), { id: variantSetId, dimension: 'height' as const, variants: [newVariant] }];

      const eligibilityDraft = (): OptionGroup | null =>
        req.eligibilityGroup && !req.eligibilityGroup.existingGroupId
          ? {
              id: req.eligibilityGroup.id ?? ctx.newId(),
              code: req.eligibilityGroup.code ?? '',
              name: req.eligibilityGroup.name ?? '',
              kind: 'agregado',
              required: false,
              optionIds: [agregado.id],
            }
          : null;
      const withEligibility = (groups: readonly OptionGroup[]): OptionGroup[] => {
        const next = [...groups];
        if (!req.eligibilityGroup) return next;
        if (req.eligibilityGroup.existingGroupId) {
          const idx = next.findIndex((g) => g.id === req.eligibilityGroup!.existingGroupId);
          const target = idx === -1 ? undefined : next[idx];
          if (!target) throw new Error('El grupo de elegibilidad elegido ya no existe.');
          if (!target.optionIds.includes(agregado.id)) {
            next[idx] = { ...target, optionIds: [...target.optionIds, agregado.id] };
          }
          return next;
        }
        const draft = eligibilityDraft();
        if (draft) next.push(draft);
        return next;
      };

      const serverApply = ctx.deps.addHardwareKitSystemHeight;
      if (serverApply && ctx.deps.getSession() === 'auth') {
        // #1625: camino transaccional — juego, diseños, variante, insertos y
        // elegibilidad en UNA transacción del servidor; un fallo no deja
        // nada a medias (antes: una petición por registro).
        const eligibility = req.eligibilityGroup;
        const added = await serverApply(agregado.id, {
          hardware: newHardware.map(kitSystemHardwareRow),
          variant: {
            nominalDimensionMm: height.khMinMm,
            kit_hardware_id: kitId,
            label,
            ...(req.backHeightMm !== undefined ? { backHeightMm: req.backHeightMm } : {}),
          },
          option_group: insertoGroup
            ? {
                id: insertoGroup.id,
                code: insertoGroup.code,
                name: insertoGroup.name,
                kind: 'hardware',
                required: insertoGroup.required,
                option_ids: [...insertoGroup.optionIds],
                kit_hardware_id: kitId,
              }
            : null,
          eligibility_group: eligibility
            ? eligibility.existingGroupId
              ? { existing_group_id: eligibility.existingGroupId }
              : { id: eligibility.id ?? '', code: eligibility.code ?? '', name: eligibility.name ?? '' }
            : null,
        });
        // El estado local adopta la verdad del servidor (persistencia ya
        // ocurrida): id del variant set y altura externa resultantes.
        const merged: Catalog = {
          ...catalog,
          hardware: [...hardwareList, ...newHardware],
          agregados: (catalog.agregados ?? []).map((a) =>
            a.id === agregado.id
              ? {
                  ...agregado,
                  externalDims: {
                    width: agregado.externalDims?.width ?? 0,
                    height: added.height_mm,
                    depth: agregado.externalDims?.depth ?? 0,
                  },
                  variantSets: withVariant(added.variant_set_id),
                }
              : a,
          ),
          optionGroups: withEligibility([
            ...(catalog.optionGroups ?? []),
            ...(insertoGroup ? [insertoGroup] : []),
          ]),
        };
        ctx.set({ catalog: merged });
        ctx.toast({ type: 'success', message: `✓ Altura ${label} añadida a ${systemCode} (${kitCode})` });
        return { kitCode, agregadoCode: agregado.code };
      }

      // Guest (sin servidor): la misma mutación, local.
      const nextVariantSets = withVariant(heightVs?.id ?? ctx.newId());
      const nextHeight = Math.max(
        ...(nextVariantSets ?? [])
          .find((vs) => vs.dimension === 'height')!
          .variants.map((v) => v.nominalDimensionMm),
      );
      const nextAgregado: Agregado = {
        ...agregado,
        externalDims: {
          width: agregado.externalDims?.width ?? 0,
          height: nextHeight,
          depth: agregado.externalDims?.depth ?? 0,
        },
        variantSets: nextVariantSets,
      };
      const nextOptionGroups = withEligibility([
        ...(catalog.optionGroups ?? []),
        ...(insertoGroup ? [insertoGroup] : []),
      ]);
      await ctx.saveAndToast(
        (c) => ({
          ...c,
          hardware: [...(c.hardware ?? []), ...newHardware],
          agregados: (c.agregados ?? []).map((a) => (a.id === nextAgregado.id ? nextAgregado : a)),
          optionGroups: req.eligibilityGroup || insertoGroup ? nextOptionGroups : c.optionGroups,
        }),
        `✓ Altura ${label} añadida a ${systemCode} (${kitCode})`,
      );
      return { kitCode, agregadoCode: agregado.code };
    },
  };
}

/**
 * #1553/#1625: fila de herraje del contrato de los endpoints transaccionales
 * del sistema de cajones (alta del sistema y añadir altura). El vocabulario
 * de «Al abrir» está cerrado en el contrato: un valor fuera de él aborta
 * (fail-loud), nunca viaja ni se silencia.
 */
function isKitSystemActor(actor: string): actor is 'body' | 'actor:drawer' | 'actor:door' {
  return actor === 'body' || actor === 'actor:drawer' || actor === 'actor:door';
}

function kitSystemHardwareRow(h: Hardware) {
  return {
    id: h.id,
    code: h.code,
    name: h.name,
    unit: h.unit === 'set' ? ('set' as const) : ('piece' as const),
    cost_per_unit: h.costPerUnit,
    active: h.active !== false,
    preview_shape: h.previewShape ?? null,
    notes: h.notes ?? null,
    kit_hardware_id: h.kitHardwareId ?? null,
    pieces: h.pieces?.map((p) => ({
      anchor: p.anchor,
      asset: p.asset
        ? { assetId: p.asset.assetId, assetRevisionId: p.asset.assetRevisionId }
        : undefined,
      // #1596: offsets explícitos — lo mostrado es lo que se guarda.
      offsetMm: p.offsetMm
        ? { x: p.offsetMm.x, y: p.offsetMm.y, z: p.offsetMm.z }
        : undefined,
    })),
    // #1596: la declaración de movimiento que el motor ya lee. El
    // vocabulario está cerrado en el contrato — un valor fuera de él
    // aborta el alta (fail-loud), nunca viaja ni se silencia.
    design_parts: h.designParts?.length
      ? h.designParts.map((dp) => {
          const actor = dp.actorMembership;
          if (!isKitSystemActor(actor)) {
            throw new Error(
              `«${h.code}» declara «Al abrir» inválido (${actor}): el alta usa Fija al mueble, viaja con el cajón o viaja con la puerta.`,
            );
          }
          return {
            component_name: dp.componentName,
            actor_membership: actor,
            label: dp.label || null,
            finish_key: dp.finishKey || null,
          };
        })
      : undefined,
  };
}

/**
 * #1422 slice 2 (#1424 rev): motion de la plantilla → presentationMotion del
 * agregado, con la MISMA convención del editor (agregadoDraft.draftToAgregado).
 * Tipo de retorno sin casts — el shape lo verifica tsc.
 */
function presentationMotionFor(
  motion: HardwareKitTemplate['motion'],
  depthMm: number,
): Agregado['presentationMotion'] {
  switch (motion) {
    case 'translate':
      return {
        kind: 'translate',
        axis: { x: 0, y: 1, z: 0 },
        distanceMm: Math.round(depthMm * 0.8),
      };
    case 'rotate_left':
      return {
        kind: 'rotate',
        pivot: 'left',
        axis: { x: 0, y: 0, z: 1 },
        openAngleDeg: 110,
      };
    case 'rotate_right':
      return {
        kind: 'rotate',
        pivot: 'right',
        axis: { x: 0, y: 0, z: -1 },
        openAngleDeg: 110,
      };
    default:
      return undefined;
  }
}
