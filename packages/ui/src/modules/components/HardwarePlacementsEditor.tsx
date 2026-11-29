/**
 * Tabular editor for `hardwarePlacements` attached to a component instance
 * (handles, hinges anchored to a board face at X%/Y%). Stateless — the parent
 * owns the placements array and is notified via onChange.
 *
 * Each row picks its concrete hardware two ways (#1046): a hardware OPTION
 * GROUP (the concrete item — Blum vs Hafele vs económica — is chosen later as
 * a project choice) or a SPECIFIC catalog hardware. Group placements resolve
 * before drilling/machining/demand; here they only author intent.
 *
 * Precursor to F070 (interactive 3D gizmo): the placements authored here are
 * the data the CNC perforation pipeline will consume later, and what the 3D
 * viewer renders via HardwareMesh. Percentages are stored in [0,100] (the
 * resolver contract — not [0,1]).
 */

import type { ReactNode } from 'react';
import type { AnchorFace, Hardware, HardwarePlacement, OptionGroup } from '@granete/domain';
import { hardwarePlacementIdentityError } from '@granete/domain';
import { CatalogPicker } from '../../catalogs/CatalogPicker';
import { formatMoneyDisplay } from '../../common/formatMoneyDisplay';

export type HardwarePlacementsEditorProps = {
  readonly placements: readonly HardwarePlacement[];
  readonly catalogHardware: readonly Hardware[];
  /**
   * Hardware-kind option groups available for the "por grupo" mode (#1046).
   * Undefined/empty keeps the editor specific-only (backwards compatible).
   */
  readonly optionGroups?: readonly OptionGroup[];
  readonly onChange: (
    next: readonly HardwarePlacement[] | undefined,
  ) => void;
  readonly testIdSuffix?: string;
  /** #1451: pieza contenedora — el título nombra el contexto («Herraje 2 · en LAT»). */
  readonly containerLabel?: string;
  /**
   * #1579 PR2: la pieza es una PUERTA (placementOverride puerta) — los
   * herrajes de bisagra pueden declarar el patrón «cantidad por altura».
   * Ausente (piezas que no son puerta) el patrón no se ofrece.
   */
  readonly isDoor?: boolean;
  /**
   * #1452: copias de la fila (cantidad de la pieza). Con más de una, cada
   * herraje elige «Aplica a» (todas o una copia) y puede duplicarse espejado
   * hacia la otra copia. Ausente o 1: el editor queda como siempre.
   */
  readonly copies?: number;
};

/**
 * #1452: el herraje gemelo para la otra copia — un registro NUEVO e
 * independiente (nunca un espejo implícito del contrato). Cruza la cara
 * por el espesor del tablero (frente ↔ dorso): dos costados de la misma
 * fila comparten orientación, así que la cara interior de uno es la
 * opuesta del otro; X e Y sobre la cara no cambian. Con dos copias apunta
 * a la otra; con más, a la siguiente.
 */
export function mirroredPlacementForCopy(
  placement: HardwarePlacement,
  copies: number,
): HardwarePlacement {
  const face: AnchorFace =
    placement.anchorFace === 'front'
      ? 'back'
      : placement.anchorFace === 'back'
        ? 'front'
        : placement.anchorFace;
  const from = placement.copyIndex ?? 0;
  const target = copies > 1 ? (from + 1) % copies : undefined;
  const { copyIndex: _omit, ...rest } = placement;
  return {
    ...rest,
    anchorFace: face,
    relativePosition: { ...placement.relativePosition },
    ...(target !== undefined ? { copyIndex: target } : {}),
  };
}

const ANCHOR_FACE_OPTIONS: readonly { value: AnchorFace; label: string }[] = [
  { value: 'front', label: 'Frente' },
  { value: 'back', label: 'Fondo' },
  { value: 'left', label: 'Izquierda' },
  { value: 'right', label: 'Derecha' },
  { value: 'top', label: 'Arriba' },
  { value: 'bottom', label: 'Abajo' },
];

/**
 * Members of a hardware option group with their unit cost — the same hint
 * everywhere a group is picked (#1046): placements editor and the agregado's
 * "en cantidad" list. The choice happens later, at quote time; what the
 * author sees here is what each member costs.
 */
export function hardwareGroupMembersHint(
  group: Pick<OptionGroup, 'optionIds'>,
  catalogHardware: readonly Hardware[],
): string {
  const members = group.optionIds
    .map((id) => catalogHardware.find((h) => h.id === id))
    .filter((h): h is Hardware => Boolean(h));
  if (members.length === 0) return 'Sin miembros activos.';
  return members
    .map((h) => `${h.code} — ${h.name} (${formatMoneyDisplay(h.costPerUnit, { showCurrency: false })})`)
    .join(' · ');
}

export function HardwarePlacementsEditor({
  placements,
  catalogHardware,
  optionGroups,
  onChange,
  testIdSuffix,
  containerLabel,
  isDoor,
  copies,
}: HardwarePlacementsEditorProps): ReactNode {
  const suffix = testIdSuffix ? `-${testIdSuffix}` : '';
  const copyCount = copies && copies > 1 ? Math.floor(copies) : 1;
  const pickerItems = catalogHardware.map((h) => ({
    id: h.id,
    code: h.code,
    name: h.name,
    active: h.active,
  }));
  const hardwareGroups = (optionGroups ?? []).filter((g) => g.kind === 'hardware');

  const update = (idx: number, patch: Partial<HardwarePlacement>) => {
    onChange(
      placements.map((p, i) => (i === idx ? { ...p, ...patch } : p)),
    );
  };

  const duplicateMirrored = (idx: number) => {
    const current = placements[idx];
    if (!current) return;
    const next = [...placements];
    next.splice(idx + 1, 0, mirroredPlacementForCopy(current, copyCount));
    onChange(next);
  };

  const setCopy = (idx: number, value: string) => {
    const current = placements[idx];
    if (!current) return;
    const { copyIndex: _omit, ...rest } = current;
    const next = value === 'all' ? rest : { ...rest, copyIndex: Number(value) };
    onChange(placements.map((p, i) => (i === idx ? next : p)));
  };

  const remove = (idx: number) => {
    const next = placements.filter((_, i) => i !== idx);
    onChange(next.length > 0 ? next : undefined);
  };

  const add = () => {
    // #1460: sin default encubierto — la fila nace sin identidad y el error
    // visible obliga a elegir (mismo patrón #1451 de los otros dos niveles).
    onChange([
      ...placements,
      {
        hardwareId: '',
        anchorFace: 'front',
        relativePosition: { xMm: 50, yMm: 50 },
      },
    ]);
  };

  const updateRotation = (
    idx: number,
    axis: 'x' | 'y' | 'z',
    value: number,
  ) => {
    const current = placements[idx];
    if (!current) return;
    update(idx, {
      rotationDeg: { ...current.rotationDeg, [axis]: value },
    });
  };

  const membersHintFor = (group: OptionGroup): string =>
    hardwareGroupMembersHint(group, catalogHardware);

  /** Resolved catalog hardware of a row (undefined for group-mode rows). */
  const rowHardware = (p: HardwarePlacement): Hardware | undefined =>
    p.hardwareId ? catalogHardware.find((h) => h.id === p.hardwareId) : undefined;

  /**
   * #1453 F2: machining operations offered as `hole:<opId>` anchors — the
   * same ids the drilling resolver rotates into position.
   */
  const hardwareAnchorHoleOptions = (
    hw: Hardware | undefined,
  ): readonly { id: string; label?: string }[] => {
    const ops: { id: string; label?: string }[] = [];
    for (const part of hw?.machining?.parts ?? []) {
      for (const op of part.operations) {
        ops.push({ id: op.id, label: op.label });
      }
    }
    return ops;
  };

  return (
    <div
      className="instance-hardware-placements"
      data-testid={`instance-hardware-placements${suffix}`}
    >
      <div className="module-editor__section-header">
        <h5 className="module-part-card__title">
          Herrajes ({placements.length})
        </h5>
        <button
          type="button"
          className="btn btn--small"
          onClick={add}
          disabled={catalogHardware.length === 0}
          data-testid={`instance-hardware-placements${suffix}-add`}
        >
          Añadir herraje
        </button>
      </div>
      <p className="catalog-form__hint">
        Posición en mm o fórmula (ej. 50, W / 2, L - 80) desde la esquina de la
        cara. Es la base de las perforaciones.
      </p>
      {placements.length === 0 ? (
        <p className="catalog-empty">
          Sin herrajes posicionados en esta pieza.
        </p>
      ) : (
        <div className="module-part-list">
          {placements.map((p, idx) => {
            const mode =
              p.optionRole && !p.hardwareId ? 'grupo' : 'especifico';
            const identityError = hardwarePlacementIdentityError(p);
            const selectedGroup = hardwareGroups.find(
              (g) => g.code === p.optionRole,
            );
            return (
            <div
              key={idx}
              className="module-part-card"
              data-testid={`instance-hardware-placement-${idx}${suffix}`}
            >
              <div className="module-part-card__header">
                <span className="module-part-card__title">
                  {containerLabel
                    ? `Herraje ${idx + 1} · en ${containerLabel}`
                    : `Herraje ${idx + 1}`}
                </span>
                {copyCount > 1 ? (
                  <button
                    type="button"
                    className="btn btn--small"
                    onClick={() => duplicateMirrored(idx)}
                    title="Crea otro herraje, independiente, en la cara opuesta de la otra copia"
                    data-testid={`instance-hardware-placement-${idx}${suffix}-mirror`}
                  >
                    Duplicar espejada
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn btn--small btn--danger"
                  onClick={() => remove(idx)}
                  data-testid={`instance-hardware-placement-${idx}${suffix}-remove`}
                >
                  Quitar
                </button>
              </div>
              {identityError ? (
                <p
                  className="catalog-form__error"
                  role="alert"
                  data-testid={`instance-hardware-placement-${idx}${suffix}-identity-error`}
                >
                  <span className="badge badge--danger-subtle">Sin identidad</span>{' '}
                  Elegí un grupo de opciones o un herraje específico: sin uno de
                  los dos este herraje no resuelve y bloquea el guardado.
                </p>
              ) : null}
              {copyCount > 1 || p.copyIndex !== undefined ? (
                <div className="catalog-form__field">
                  <label htmlFor={`hw-placement-copy-${idx}${suffix}`}>Aplica a</label>
                  <select
                    id={`hw-placement-copy-${idx}${suffix}`}
                    value={p.copyIndex === undefined ? 'all' : String(p.copyIndex)}
                    onChange={(e) => setCopy(idx, e.target.value)}
                    data-testid={`instance-hardware-placement-${idx}${suffix}-copy`}
                  >
                    <option value="all">Todas las copias ({copyCount})</option>
                    {Array.from({ length: copyCount }, (_, c) => (
                      <option key={c} value={String(c)}>
                        Copia {c + 1}
                      </option>
                    ))}
                    {p.copyIndex !== undefined && p.copyIndex >= copyCount ? (
                      <option value={String(p.copyIndex)}>Copia {p.copyIndex + 1} (no existe)</option>
                    ) : null}
                  </select>
                  {p.copyIndex !== undefined && p.copyIndex >= copyCount ? (
                    <p
                      className="catalog-form__error"
                      role="alert"
                      data-testid={`instance-hardware-placement-${idx}${suffix}-copy-error`}
                    >
                      La pieza tiene {copyCount} copia(s): elegí una que exista o «Todas las copias».
                    </p>
                  ) : (
                    <p className="catalog-form__hint">
                      La copia 1 es la primera que arma la receta (la misma «i» de las fórmulas).
                    </p>
                  )}
                </div>
              ) : null}
              <div className="module-editor__grid">
                {hardwareGroups.length > 0 ? (
                  <div className="catalog-form__field">
                    <label htmlFor={`hw-placement-mode-${idx}${suffix}`}>
                      Modo
                    </label>
                    <select
                      id={`hw-placement-mode-${idx}${suffix}`}
                      value={mode}
                      onChange={(e) => {
                        if (e.target.value === 'grupo') {
                          update(idx, {
                            hardwareId: undefined,
                            optionRole:
                              hardwareGroups.find((g) => g.code === p.optionRole)?.code ??
                              hardwareGroups[0]?.code ??
                              '',
                          });
                        } else {
                          update(idx, {
                            hardwareId:
                              catalogHardware.find((h) => h.id === p.hardwareId)?.id ??
                              catalogHardware[0]?.id ??
                              '',
                            optionRole: undefined,
                          });
                        }
                      }}
                      data-testid={`instance-hardware-placement-${idx}${suffix}-mode`}
                    >
                      <option value="especifico">Herraje específico</option>
                      <option value="grupo">Grupo de opciones</option>
                    </select>
                  </div>
                ) : null}
                {mode === 'grupo' ? (
                  <div className="catalog-form__field">
                    <label htmlFor={`hw-placement-group-${idx}${suffix}`}>
                      Grupo de herrajes
                    </label>
                    <select
                      id={`hw-placement-group-${idx}${suffix}`}
                      value={p.optionRole ?? ''}
                      onChange={(e) => {
                        // #1147: an empty choice must never be WRITTEN — the
                        // transient "Seleccionar grupo…" state keeps the row
                        // invalid (visible badge) but never erases identity.
                        if (!e.target.value) return;
                        update(idx, { optionRole: e.target.value });
                      }}
                      data-testid={`instance-hardware-placement-${idx}${suffix}-group`}
                    >
                      {!p.optionRole ? <option value="">Seleccionar grupo…</option> : null}
                      {!hardwareGroups.some((g) => g.code === p.optionRole) && p.optionRole ? (
                        <option value={p.optionRole}>{p.optionRole} (guardado)</option>
                      ) : null}
                      {hardwareGroups.map((g) => (
                        <option key={g.id} value={g.code}>
                          {g.name} ({g.code})
                        </option>
                      ))}
                    </select>
                    {selectedGroup ? (
                      <p
                        className="catalog-form__hint"
                        data-testid={`instance-hardware-placement-${idx}${suffix}-members`}
                      >
                        Se elige al cotizar: {membersHintFor(selectedGroup)}
                      </p>
                    ) : null}
                  </div>
                ) : (
                  <CatalogPicker
                    id={`hw-placement-hw-${idx}${suffix}`}
                    label="Herraje"
                    placeholder="Seleccionar herraje…"
                    searchPlaceholder="Buscar herraje…"
                    value={p.hardwareId ?? ''}
                    onChange={(hardwareId) => update(idx, { hardwareId })}
                    items={pickerItems}
                    data-testid={`instance-hardware-placement-${idx}${suffix}-hw`}
                  />
                )}
                <div className="catalog-form__field">
                  <label htmlFor={`hw-placement-face-${idx}${suffix}`}>
                    Cara
                  </label>
                  <select
                    id={`hw-placement-face-${idx}${suffix}`}
                    value={p.anchorFace}
                    onChange={(e) =>
                      update(idx, { anchorFace: e.target.value as AnchorFace })
                    }
                    data-testid={`instance-hardware-placement-${idx}${suffix}-face`}
                  >
                    {ANCHOR_FACE_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="catalog-form__field">
                  <label htmlFor={`hw-placement-x-${idx}${suffix}`}>X (mm o fórmula)</label>
                  <input
                    id={`hw-placement-x-${idx}${suffix}`}
                    type="text"
                    className="catalog-form__input"
                    placeholder="ej: 50 ó W / 2"
                    value={p.relativePosition.xFormula ?? p.relativePosition.xMm}
                    onChange={(e) => {
                      const val = e.target.value;
                      const num = Number(val);
                      const isSimpleNum = !isNaN(num) && val.trim() !== '';
                      update(idx, {
                        relativePosition: {
                          ...p.relativePosition,
                          xMm: isSimpleNum ? num : (p.relativePosition.xMm ?? 0),
                          xFormula: isSimpleNum ? undefined : val,
                        },
                      });
                    }}
                    data-testid={`instance-hardware-placement-${idx}${suffix}-x`}
                  />
                </div>
                <div className="catalog-form__field">
                  <label htmlFor={`hw-placement-y-${idx}${suffix}`}>Y (mm o fórmula)</label>
                  {p.countRule ? (
                    <>
                      <input
                        id={`hw-placement-y-${idx}${suffix}`}
                        type="text"
                        className="catalog-form__input"
                        value="cantidad por altura de puerta"
                        disabled
                        data-testid={`instance-hardware-placement-${idx}${suffix}-y`}
                      />
                      <p className="catalog-form__hint">
                        La Y la deriva el motor por banda de altura (extremos según los offsets de abajo).
                      </p>
                    </>
                  ) : (
                    <input
                      id={`hw-placement-y-${idx}${suffix}`}
                      type="text"
                      className="catalog-form__input"
                      placeholder="ej: 50 ó L - 80"
                      value={p.relativePosition.yFormula ?? p.relativePosition.yMm}
                      onChange={(e) => {
                        const val = e.target.value;
                        const num = Number(val);
                        const isSimpleNum = !isNaN(num) && val.trim() !== '';
                        update(idx, {
                          relativePosition: {
                            ...p.relativePosition,
                            yMm: isSimpleNum ? num : (p.relativePosition.yMm ?? 0),
                            yFormula: isSimpleNum ? undefined : val,
                          },
                        });
                      }}
                      data-testid={`instance-hardware-placement-${idx}${suffix}-y`}
                    />
                  )}
                </div>
              </div>

              {/* #1579 PR2: patrón «cantidad por altura de puerta» — sólo en
                  puertas y con los offsets de extremos editables. El kind hoy
                  es único (hingeDemand); la Y arriba queda derivada. */}
              {isDoor ? (
                <div className="module-editor__grid module-editor__grid--rotations">
                  <div className="catalog-form__field catalog-form__field--narrow">
                    <label htmlFor={`hw-placement-countrule-${idx}${suffix}`}>Cantidad</label>
                    <select
                      id={`hw-placement-countrule-${idx}${suffix}`}
                      value={p.countRule ? 'hingeDemand' : ''}
                      onChange={(e) =>
                        update(idx, {
                          countRule:
                            e.target.value === 'hingeDemand'
                              ? {
                                  kind: 'hingeDemand',
                                  endOffsetBottomMm: p.countRule?.endOffsetBottomMm ?? 90,
                                  endOffsetTopMm: p.countRule?.endOffsetTopMm ?? 90,
                                }
                              : undefined,
                        })
                      }
                      data-testid={`instance-hardware-placement-${idx}${suffix}-countrule`}
                    >
                      <option value="">Fija (posición manual)</option>
                      <option value="hingeDemand">Por altura de puerta</option>
                    </select>
                  </div>
                  {p.countRule ? (
                    <>
                      <div className="catalog-form__field catalog-form__field--narrow">
                        <label htmlFor={`hw-placement-offset-bottom-${idx}${suffix}`}>Abajo desde (mm)</label>
                        <input
                          id={`hw-placement-offset-bottom-${idx}${suffix}`}
                          type="number"
                          min="0"
                          step="1"
                          value={p.countRule.endOffsetBottomMm}
                          onChange={(e) =>
                            update(idx, {
                              countRule: {
                                ...p.countRule!,
                                endOffsetBottomMm: Math.max(0, Number(e.target.value) || 0),
                              },
                            })
                          }
                          data-testid={`instance-hardware-placement-${idx}${suffix}-offset-bottom`}
                        />
                      </div>
                      <div className="catalog-form__field catalog-form__field--narrow">
                        <label htmlFor={`hw-placement-offset-top-${idx}${suffix}`}>Arriba desde (mm)</label>
                        <input
                          id={`hw-placement-offset-top-${idx}${suffix}`}
                          type="number"
                          min="0"
                          step="1"
                          value={p.countRule.endOffsetTopMm}
                          onChange={(e) =>
                            update(idx, {
                              countRule: {
                                ...p.countRule!,
                                endOffsetTopMm: Math.max(0, Number(e.target.value) || 0),
                              },
                            })
                          }
                          data-testid={`instance-hardware-placement-${idx}${suffix}-offset-top`}
                        />
                      </div>
                    </>
                  ) : null}
                </div>
              ) : null}

              {/* #1453 F2: panel-side references + hardware-side anchor. */}
              <div className="module-editor__grid module-editor__grid--rotations">
                <div className="catalog-form__field catalog-form__field--narrow">
                  <label htmlFor={`hw-placement-xref-${idx}${suffix}`}>X desde</label>
                  <select
                    id={`hw-placement-xref-${idx}${suffix}`}
                    value={p.relativePosition.xRef ?? 'min'}
                    onChange={(e) =>
                      update(idx, {
                        relativePosition: {
                          ...p.relativePosition,
                          xRef: e.target.value === 'min' ? undefined : (e.target.value as 'max' | 'center'),
                        },
                      })
                    }
                    data-testid={`instance-hardware-placement-${idx}${suffix}-xref`}
                  >
                    <option value="min">Borde origen</option>
                    <option value="center">Centro de la cara</option>
                    <option value="max">Borde opuesto</option>
                  </select>
                </div>
                <div className="catalog-form__field catalog-form__field--narrow">
                  <label htmlFor={`hw-placement-yref-${idx}${suffix}`}>Y desde</label>
                  <select
                    id={`hw-placement-yref-${idx}${suffix}`}
                    value={p.relativePosition.yRef ?? 'min'}
                    onChange={(e) =>
                      update(idx, {
                        relativePosition: {
                          ...p.relativePosition,
                          yRef: e.target.value === 'min' ? undefined : (e.target.value as 'max' | 'center'),
                        },
                      })
                    }
                    data-testid={`instance-hardware-placement-${idx}${suffix}-yref`}
                  >
                    <option value="min">Borde origen</option>
                    <option value="center">Centro de la cara</option>
                    <option value="max">Borde opuesto</option>
                  </select>
                </div>
                <div className="catalog-form__field catalog-form__field--narrow">
                  <label htmlFor={`hw-placement-anchor-${idx}${suffix}`}>Ancla del herraje</label>
                  <select
                    id={`hw-placement-anchor-${idx}${suffix}`}
                    value={p.hwAnchor ?? 'mount'}
                    onChange={(e) =>
                      update(idx, {
                        hwAnchor: e.target.value === 'mount' ? undefined : (e.target.value as NonNullable<HardwarePlacement['hwAnchor']>),
                      })
                    }
                    data-testid={`instance-hardware-placement-${idx}${suffix}-anchor`}
                  >
                    <option value="mount">Punto de montaje (origen)</option>
                    <option value="center">Centro del herraje</option>
                    {hardwareAnchorHoleOptions(rowHardware(p)).map((op) => (
                      <option key={op.id} value={`hole:${op.id}`}>
                        {op.label ? `Agujero ${op.id} · ${op.label}` : `Agujero ${op.id}`}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="catalog-form__field catalog-form__field--narrow">
                  <span aria-hidden="true" style={{ visibility: 'hidden' }}>—</span>
                  <div className="catalog-form__row">
                    <button
                      type="button"
                      className="btn btn--small"
                      title="Centra el herraje en la cara sin importar su tamaño (X desde centro + 0)"
                      onClick={() =>
                        update(idx, {
                          relativePosition: {
                            ...p.relativePosition,
                            xMm: 0,
                            xFormula: undefined,
                            xRef: 'center',
                          },
                          hwAnchor: 'mount',
                        })
                      }
                      data-testid={`instance-hardware-placement-${idx}${suffix}-preset-drawer`}
                    >
                      Cajón centrado
                    </button>
                    <button
                      type="button"
                      className="btn btn--small"
                      title="Ancla al borde opuesto y arriba con holgura editable (−40 / −50)"
                      onClick={() =>
                        update(idx, {
                          relativePosition: {
                            ...p.relativePosition,
                            xMm: -40,
                            xFormula: undefined,
                            xRef: 'max',
                            yMm: -50,
                            yFormula: undefined,
                            yRef: 'max',
                          },
                          hwAnchor: 'mount',
                        })
                      }
                      data-testid={`instance-hardware-placement-${idx}${suffix}-preset-door`}
                    >
                      Puerta borde
                    </button>
                  </div>
                </div>
              </div>

              <div className="module-editor__grid module-editor__grid--rotations">
                <div className="catalog-form__field catalog-form__field--narrow">
                  <label htmlFor={`hw-placement-rx-${idx}${suffix}`}>
                    Rot X (°)
                  </label>
                  <input
                    id={`hw-placement-rx-${idx}${suffix}`}
                    type="number"
                    value={p.rotationDeg?.x ?? 0}
                    onChange={(e) =>
                      updateRotation(idx, 'x', Number(e.target.value))
                    }
                    data-testid={`instance-hardware-placement-${idx}${suffix}-rx`}
                  />
                </div>
                <div className="catalog-form__field catalog-form__field--narrow">
                  <label htmlFor={`hw-placement-ry-${idx}${suffix}`}>
                    Rot Y (°)
                  </label>
                  <input
                    id={`hw-placement-ry-${idx}${suffix}`}
                    type="number"
                    value={p.rotationDeg?.y ?? 0}
                    onChange={(e) =>
                      updateRotation(idx, 'y', Number(e.target.value))
                    }
                    data-testid={`instance-hardware-placement-${idx}${suffix}-ry`}
                  />
                </div>
                <div className="catalog-form__field catalog-form__field--narrow">
                  <label htmlFor={`hw-placement-rz-${idx}${suffix}`}>
                    Rot Z (°)
                  </label>
                  <input
                    id={`hw-placement-rz-${idx}${suffix}`}
                    type="number"
                    value={p.rotationDeg?.z ?? 0}
                    onChange={(e) =>
                      updateRotation(idx, 'z', Number(e.target.value))
                    }
                    data-testid={`instance-hardware-placement-${idx}${suffix}-rz`}
                  />
                </div>
              </div>
            </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
