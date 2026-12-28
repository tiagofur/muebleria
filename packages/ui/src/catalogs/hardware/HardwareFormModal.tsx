/**
 * Create/edit hardware modal (LG) — #1641: Identidad y Compra siempre
 * visibles arriba; el resto en secciones con estado: Partes del juego
 * (disclosure abierto por defecto, tarjetas de 2 filas), Vista 3D
 * disclosure (F069 shape + finish preset; F080 per-part finishes), diseño
 * por lado, Insertos del juego (disclosure cerrado por defecto) y bloque
 * Avanzado (F127 drilling footprint + componentes internos).
 * Owns the preview disclosure state; resets it every time the modal opens
 * (F117 fix: it used to stay open between edit sessions).
 */

import {
  type Dispatch,
  type FormEvent,
  type ReactNode,
  type SetStateAction,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { ChevronDown, ChevronRight, Trash2 } from 'lucide-react';
import {
  childrenOf,
  formatKitPartPlacementLabel,
  isDoorKitPart,
  isHardwareKitPart,
  resolveKitPartConfig,
  type Agregado,
  type Hardware,
  type OptionGroup,
  type HardwareCategoryNode,
  type HardwareUnit,
  type KitPartPlacementConfig,
} from '@granete/domain';
import type { HardwareAssetService } from '@granete/storage';
import { CatalogImage, Modal } from '../../common';
import { Hardware3DSection } from './Hardware3DSection';
import { HardwareKitAccessoriesSection } from './HardwareKitAccessoriesSection';
import { KitPartModelSwap } from './KitPartModelSwap';
import { HardwarePiecesSection } from './HardwarePiecesSection';
import { HardwareHingeDemandSection } from './HardwareHingeDemandSection';
import { HardwareMachiningSection } from './HardwareMachiningSection';
import { HardwareDesignPartsSection } from './HardwareDesignPartsSection';
import { UNIT_LABELS, type HardwareDraft, type HardwareItemType } from './hardwareDraft';
import { validateUniqueCode } from '../catalogHelpers';

const KIT_PART_ACTOR_OPTIONS = [
  { value: 'body', label: 'Fija al mueble (no se mueve)' },
  { value: 'actor:drawer', label: 'Móvil — sale con el cajón' },
  { value: 'actor:door', label: 'Móvil — abre con la puerta' },
] as const;

const KIT_PART_XREF_OPTIONS = [
  { value: 'min', label: 'Izquierda' },
  { value: 'max', label: 'Derecha' },
  { value: 'center', label: 'Centro' },
  // #1734 (#1715): la pieza va al costado de la bisagra — sirve a las dos manos.
  { value: 'hinge', label: 'Lado de la bisagra (puerta)' },
] as const;

type KitPartXRef = (typeof KIT_PART_XREF_OPTIONS)[number]['value'];

/**
 * #1734: Offset X al cambiar de Lado — centro vuelve a 0 y, en ensambles,
 * derecha niega. #1702: en puerta positivo es hacia adentro en los dos
 * costados, así que el valor se conserva.
 */
function offsetForXRef(nextRef: KitPartXRef, currentOffsetMm: number, onDoor: boolean): number {
  if (onDoor && nextRef !== 'center') return currentOffsetMm;
  const absOff = Math.abs(currentOffsetMm);
  if (nextRef === 'max') return -absOff;
  if (nextRef === 'center') return 0;
  return absOff;
}

const KIT_PART_RIGHT_HINT =
  'Offset X hacia adentro del mueble: positivo si la pieza va en una puerta, negativo si va en un cajón.';

const KIT_PART_HINGE_HINT =
  'Sigue la mano de la puerta: costado derecho en puerta derecha, izquierdo en puerta izquierda. Sólo aplica a piezas montadas en puerta; en ensambles (cajones) se ignora.';

/**
 * #1702: de dónde sale la posición de una parte de kit montada en puerta,
 * cuando no es el Lado/Offset que se ve acá. null = manda lo que se ve.
 */
function kitPartDoorPositionHint(
  part: Pick<HardwareDraft, 'pieces'>,
  actorMembership: string,
): string | null {
  if (part.pieces?.some((piece) => piece.offsetMm)) {
    return 'Esta parte tiene desfases por lado en su ficha, sección «Diseño — un SKP por lado». Esos mandan sobre el Lado y los offsets de acá; en puerta se usa el lado de la bisagra.';
  }
  if (actorMembership === 'actor:door') {
    return 'Se mueve con la puerta: los offsets se miden desde su punto de montaje en la puerta (0 = no se corre). El Lado sólo define hacia dónde suma el Offset X.';
  }
  return null;
}

export interface HardwareFormModalProps {
  /** K4 #1032: saved identity of the edited item, shown in the title. */
  readonly identity?: { readonly code: string; readonly name: string };
  readonly open: boolean;
  readonly editingId: string | null;
  readonly formId: string;
  readonly draft: HardwareDraft;
  readonly setDraft: Dispatch<SetStateAction<HardwareDraft>>;
  readonly error: string | null;
  readonly canMutate: boolean;
  readonly saving?: boolean;
  readonly assetService?: HardwareAssetService;
  readonly onUploadImage?: (file: File) => Promise<string>;
  readonly resolveImageUrl: (url: string | undefined) => string | undefined;
  readonly onSubmit: (e: FormEvent) => void;
  readonly onClose: () => void;
  /** #1422 owner: partes de diseño del kit en edición — indentadas dentro del formulario. */
  readonly kitParts?: readonly Hardware[];
  /** Receta (Agregado) vinculada al kit actual o al kit padre de la parte en edición. */
  readonly kitRecipe?: Agregado;
  /** Catálogo completo disponible para vincular partes existentes (#1435 / #1437). */
  readonly availableHardware?: readonly Hardware[];
  /** Abre la edición de una parte (el padre cierra este modal y abre la de la parte). */
  readonly onEditKitPart?: (part: Hardware) => void;
  /** Quita la parte del juego (borra el link kit↔parte; la parte sigue existiendo). */
  readonly onRemoveKitPart?: (part: Hardware) => void;
  /** Agrega una parte nueva precargada con este kit. */
  readonly onAddKitPart?: () => void;
  /** Vincula un herraje existente del catálogo como parte de este juego (#1435 / #1437). */
  readonly onLinkExistingPart?: (hardwareId: string) => void;
  /** Cambia el modelo de una parte por el de otro herraje del catálogo (#1435). */
  readonly onChangeKitPartModel?: (part: Hardware, model: Hardware) => Promise<void>;
  /** Actualiza la apertura y posición de una parte directamente desde el modal del kit. */
  readonly onUpdateKitPartConfig?: (part: Hardware, next: KitPartPlacementConfig) => void;
  /** #1507: árbol de subgrupos de herrajes para el select de categoría. */
  readonly hardwareCategories?: readonly HardwareCategoryNode[];
  /** #1519 F2: accesorios del juego — grupos vinculados al kit + su ABM inline. */
  readonly optionGroups?: readonly OptionGroup[];
  readonly onCreateOptionGroup?: (draft: { code: string; name: string; required: boolean; kitHardwareId: string }) => void;
  readonly onUpdateOptionGroup?: (id: string, draft: { code: string; name: string; required: boolean; optionIds: string[]; kitHardwareId: string }) => void;
  readonly onDeleteOptionGroup?: (id: string) => Promise<void> | void;
  /** #1596 alcance 3: abre el alta de inserto para ESTE juego (callback cerrado). */
  readonly onAddInserto?: () => void;
  /** #1596 alcance 10: este juego pertenece a un sistema por variantes. */
  readonly systemMembership?: {
    readonly agregadoCode: string;
    /** #1633: etiqueta de ESTE juego («E»). */
    readonly ownHeight: string;
    /** Etiquetas de todas las alturas del sistema, en orden. */
    readonly heights: readonly string[];
  };
  /** #1596 alcance 10: abre «Añadir altura» del sistema. */
  readonly onAddSystemHeight?: () => void;
}

export function HardwareFormModal({
  open,
  editingId,
  formId,
  draft,
  setDraft,
  error,
  canMutate,
  saving = false,
  assetService,
  onUploadImage,
  resolveImageUrl,
  onSubmit,
  onClose,
  identity,
  kitParts,
  kitRecipe,
  availableHardware,
  onEditKitPart,
  onRemoveKitPart,
  onAddKitPart,
  onLinkExistingPart,
  onChangeKitPartModel,
  onUpdateKitPartConfig,
  hardwareCategories = [],
  optionGroups,
  onCreateOptionGroup,
  onUpdateOptionGroup,
  onDeleteOptionGroup,
  onAddInserto,
  systemMembership,
  onAddSystemHeight,
}: HardwareFormModalProps): ReactNode {
  const isKit = draft.unit === 'set' || Boolean(kitParts && kitParts.length > 0);
  const itemType: HardwareItemType = draft.itemType ?? 'piece';
  const isPairLike = itemType === 'pair' || itemType === 'inserto';
  const insertoKit = itemType === 'inserto' && availableHardware
    ? availableHardware.find((h) => h.id === draft.insertoKitId)
    : undefined;
  const isKitChildPart = Boolean(draft.kitHardwareId);
  // #1641: «Partes de este juego» es un disclosure abierto por defecto (el
  // núcleo del kit) que se reinicia en cada apertura del modal (F117).
  const [kitPartsOpen, setKitPartsOpen] = useState(true);
  useEffect(() => {
    if (open) setKitPartsOpen(true);
  }, [open, editingId]);
  const childPartConfig = isKitChildPart
    ? resolveKitPartConfig(
        {
          id: editingId ?? undefined,
          code: draft.code,
          name: draft.name,
          previewShape: draft.previewShape || undefined,
          designParts: draft.designParts,
        },
        kitRecipe,
      )
    : null;

  const childPositionHint = childPartConfig
    ? kitPartDoorPositionHint(draft, childPartConfig.actorMembership)
    : null;

  const updateChildPartConfig = (patch: Partial<KitPartPlacementConfig>) => {
    if (!childPartConfig) return;
    const next: KitPartPlacementConfig = { ...childPartConfig, ...patch };
    const compName = draft.code.trim() || 'part';
    setDraft((prev) => ({
      ...prev,
      designParts: [
        {
          componentName: prev.code.trim() || compName,
          actorMembership: next.actorMembership,
          label: formatKitPartPlacementLabel(next),
          finishKey: '',
        },
      ],
    }));
  };

  /** #1507: opciones planas del árbol con sangría por nivel (padre→hijo). */
  const categoryOptions = useMemo(() => {
    const opts: { id: string; name: string }[] = [];
    const walk = (parentId: string | undefined, depth: number) => {
      for (const c of childrenOf(hardwareCategories, parentId)) {
        const indent = depth > 0 ? `${'—'.repeat(depth)} ` : '';
        opts.push({ id: c.id, name: `${indent}${c.name}` });
        walk(c.id, depth + 1);
      }
    };
    walk(undefined, 0);
    return opts;
  }, [hardwareCategories]);

  // #1596 brief (Estados): el código duplicado se ve EN LÍNEA al escribirlo,
  // no recién al enviar — mismo patrón que el wizard de sistema (blockedCode
  // con role=alert). Sin cambios de contrato ni de store.
  const liveCodeError = useMemo(() => {
    if (!draft.code.trim()) return null;
    return validateUniqueCode(draft.code, availableHardware ?? [], editingId ?? undefined);
  }, [draft.code, availableHardware, editingId]);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={
        identity
          ? `Editar herraje — ${identity.code} · ${identity.name}`
          : itemType === 'pair'
            ? 'Nuevo par izquierda/derecha'
            : itemType === 'inserto'
              ? 'Nuevo inserto para un juego'
              : itemType === 'kit'
                ? 'Nuevo juego'
                : 'Nuevo herraje'
      }
      size="lg"
      dataTestId="hardware-form-modal"
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={saving}>
            Cancelar
          </button>
          <button
            type="submit"
            className="btn btn--primary"
            form={formId}
            disabled={saving}
            data-testid="hardware-form-submit-btn"
          >
            {saving ? 'Guardando...' : 'Guardar'}
          </button>
        </>
      }
    >
      <form id={formId} className="catalog-form" onSubmit={onSubmit}>
        {error ? <p className="catalog-form__error" role="alert">{error}</p> : null}

        <fieldset
          className="catalog-form__section"
          data-testid="hardware-form-identity"
        >
          <legend className="catalog-form__section-title">Identidad</legend>
          <div className="catalog-form__field">
            <label htmlFor="hw-code">Código</label>
            <input
              id="hw-code"
              value={draft.code}
              onChange={(e) => setDraft({ ...draft, code: e.target.value })}
              autoComplete="off"
              required
              aria-invalid={liveCodeError ? true : undefined}
            />
            {liveCodeError ? (
              <p className="catalog-form__error" role="alert" data-testid="hardware-form-code-error">
                {liveCodeError}
              </p>
            ) : null}
          </div>
          <div className="catalog-form__field">
            <label htmlFor="hw-name">Nombre</label>
            <input
              id="hw-name"
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              required
            />
          </div>
          {hardwareCategories.length > 0 ? (
            <div className="catalog-form__field">
              <label htmlFor="hw-category">Categoría (opcional)</label>
              <select
                id="hw-category"
                value={draft.categoryId ?? ''}
                onChange={(e) => setDraft({ ...draft, categoryId: e.target.value })}
                data-testid="hardware-form-category"
              >
                <option value="">Sin categoría</option>
                {categoryOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.name}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          <div className="catalog-form__field">
            <label htmlFor="hw-brand">Marca / serie (opcional)</label>
            <input
              id="hw-brand"
              value={draft.brand ?? ''}
              onChange={(e) => setDraft({ ...draft, brand: e.target.value })}
              placeholder="Ej. Blum, Hettich…"
              autoComplete="off"
              data-testid="hardware-form-brand"
            />
          </div>
          {itemType === 'inserto' ? (
            <p className="catalog-form__hint" data-testid="hardware-form-inserto-hint">
              {insertoKit
                ? `Al guardar queda como opción del selector de ${insertoKit.code} — ${insertoKit.name}.`
                : 'Elegí el juego al que queda añadido este inserto.'}
            </p>
          ) : null}
          <div
            className="catalog-form__field"
            data-testid="hardware-image-field"
          >
            <label htmlFor="hw-image">Foto</label>
            <div className="catalog-form__image-row">
              <CatalogImage
                src={resolveImageUrl(draft.imageUrl || undefined)}
                alt={draft.name || 'Herraje'}
                size="md"
              />
              {canMutate && onUploadImage ? (
                <div className="catalog-hw-photo__controls">
                  <input
                    id="hw-image"
                    className="visually-hidden"
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      void onUploadImage(file)
                        .then((url) => setDraft({ ...draft, imageUrl: url }))
                        .catch(() => {
                          /* shell toasts */
                        });
                      e.target.value = '';
                    }}
                  />
                  <label htmlFor="hw-image" className="btn btn--small">
                    {draft.imageUrl ? 'Cambiar foto' : 'Añadir foto'}
                  </label>
                  {draft.imageUrl ? (
                    <button
                      type="button"
                      className="btn btn--small btn--ghost"
                      onClick={() => setDraft({ ...draft, imageUrl: '' })}
                    >
                      Quitar foto
                    </button>
                  ) : null}
                </div>
              ) : (
                <p className="catalog-form__hint">
                  {draft.imageUrl ? 'Foto cargada' : 'Sin foto'}
                </p>
              )}
            </div>
          </div>
        </fieldset>

        <fieldset
          className="catalog-form__section"
          data-testid="hardware-form-purchase"
        >
          <legend className="catalog-form__section-title">Compra</legend>
          {isPairLike ? (
            // #1596: el par se vende como un registro — unidad fija pieza,
            // el precio es del PAR (los dos lados).
            <>
              <input type="hidden" value="piece" />
              <div className="catalog-form__field">
                <label htmlFor="hw-cost">Precio del par</label>
                <input
                  id="hw-cost"
                  type="number"
                  min={0}
                  step="any"
                  value={draft.costPerUnit}
                  onChange={(e) =>
                    setDraft({ ...draft, costPerUnit: Number(e.target.value) })
                  }
                  required
                />
              </div>
            </>
          ) : (
            <>
              <div className="catalog-form__field">
                <label htmlFor="hw-unit">Unidad</label>
                <select
                  id="hw-unit"
                  value={draft.unit}
                  onChange={(e) =>
                    setDraft({ ...draft, unit: e.target.value as HardwareUnit })
                  }
                >
                  <option value="piece">{UNIT_LABELS.piece}</option>
                  <option value="set">{UNIT_LABELS.set}</option>
                  <option value="meter">{UNIT_LABELS.meter}</option>
                </select>
              </div>
              <div className="catalog-form__field">
                <label htmlFor="hw-cost">Costo unitario</label>
                <input
                  id="hw-cost"
                  type="number"
                  min={0}
                  step="any"
                  value={draft.costPerUnit}
                  onChange={(e) =>
                    setDraft({ ...draft, costPerUnit: Number(e.target.value) })
                  }
                  required
                />
              </div>
            </>
          )}
          <div className="catalog-form__field">
            <label htmlFor="hw-package">
              Empaque (misma unidad)
            </label>
            <input
              id="hw-package"
              type="number"
              min={0}
              step="any"
              value={draft.packageSize}
              onChange={(e) =>
                setDraft({ ...draft, packageSize: e.target.value })
              }
              placeholder={
                draft.unit === 'meter'
                  ? 'ej. 4 (barra de 4 m)'
                  : 'Opcional'
              }
              data-testid="hardware-package-size"
            />
            <p className="catalog-form__hint">
              La lista de compra redondea el consumo hacia arriba a paquetes
              (ej. zoclo en barras de 4 m).
            </p>
          </div>
          <div className="catalog-form__field">
            <label htmlFor="hw-notes">Notas</label>
            <textarea
              id="hw-notes"
              value={draft.notes}
              onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
            />
          </div>
        </fieldset>

        {editingId && isKit && onEditKitPart ? (
          <div className="catalog-form__disclosure" data-testid="hardware-form-kit-parts">
            <button
              type="button"
              className="catalog-form__disclosure-header"
              aria-expanded={kitPartsOpen}
              onClick={() => setKitPartsOpen((o) => !o)}
              data-testid="hardware-form-kit-parts-toggle"
            >
              {kitPartsOpen ? (
                <ChevronDown size={16} strokeWidth={1.5} aria-hidden />
              ) : (
                <ChevronRight size={16} strokeWidth={1.5} aria-hidden />
              )}
              <span className="catalog-form__disclosure-title">Partes de este juego</span>
              <span className="catalog-form__disclosure-summary">
                {(kitParts ?? []).length} {(kitParts ?? []).length === 1 ? 'parte' : 'partes'} · crear, vincular y posición
              </span>
            </button>
            {kitPartsOpen ? (
          <div className="catalog-form__disclosure-body">
          <fieldset className="catalog-form__section">
            <legend className="catalog-form__section-title">
              Partes de este juego ({(kitParts ?? []).length})
            </legend>
            {(kitParts ?? []).length === 0 ? (
              <p className="catalog-form__hint" data-testid="hardware-form-kit-parts-empty">
                Este juego todavía no tiene partes vinculadas. Podés agregar una parte nueva o vincular una existente.
              </p>
            ) : null}
            {(kitParts ?? []).map((part) => {
              const partConfig = resolveKitPartConfig(
                {
                  id: part.id,
                  code: part.code,
                  name: part.name,
                  previewShape: part.previewShape,
                  designParts: part.designParts,
                },
                kitRecipe,
              );
              const positionHint = kitPartDoorPositionHint(part, partConfig.actorMembership);
              return (
                <div
                  key={part.id}
                  className="catalog-hw-part"
                  data-testid={`hardware-form-kit-part-${part.code}`}
                >
                  <div className="catalog-hw-part__head">
                    <span className="catalog-kit-part-row__code">{part.code}</span>
                    <span className="catalog-kit-part-row__name">{part.name}</span>
                    <div className="catalog-hw-part__actions">
                      <button
                        type="button"
                        className="btn btn--small"
                        onClick={() => onEditKitPart(part)}
                        data-testid={`hardware-form-kit-part-edit-${part.code}`}
                      >
                        Editar
                      </button>
                      {onRemoveKitPart ? (
                        <button
                          type="button"
                          className="btn btn--small btn--danger"
                          aria-label={`Quitar ${part.code} del juego`}
                          title="Quitar del juego"
                          onClick={() => onRemoveKitPart(part)}
                          data-testid={`hardware-form-kit-part-remove-${part.code}`}
                        >
                          <Trash2 size={14} strokeWidth={1.5} aria-hidden />
                          Quitar
                        </button>
                      ) : null}
                    </div>
                  </div>

                  {onUpdateKitPartConfig ? (
                    <div className="catalog-form__row catalog-hw-part__config">
                      <label className="catalog-form__field catalog-hw-part__field--actor">
                        <span>Al abrir</span>
                        <select
                          className="select select--sm"
                          value={partConfig.actorMembership}
                          onChange={(e) =>
                            onUpdateKitPartConfig(part, {
                              ...partConfig,
                              actorMembership: e.target.value,
                            })
                          }
                          data-testid={`hardware-form-kit-part-actor-${part.code}`}
                        >
                          {KIT_PART_ACTOR_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="catalog-form__field">
                        <span>Lado (Eje X)</span>
                        <select
                          className="select select--sm"
                          value={partConfig.xRef}
                          onChange={(e) => {
                            const nextRef = e.target.value as KitPartXRef;
                            onUpdateKitPartConfig(part, {
                              ...partConfig,
                              xRef: nextRef,
                              xOffsetMm: offsetForXRef(nextRef, partConfig.xOffsetMm, isDoorKitPart(part, partConfig, kitRecipe?.code)),
                            });
                          }}
                          data-testid={`hardware-form-kit-part-xref-${part.code}`}
                        >
                          {KIT_PART_XREF_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                        {partConfig.xRef === 'hinge' ? (
                          <span className="catalog-form__hint" data-testid={`hardware-form-kit-part-xref-hint-${part.code}`}>
                            {KIT_PART_HINGE_HINT}
                          </span>
                        ) : partConfig.xRef === 'max' ? (
                          <span className="catalog-form__hint" data-testid={`hardware-form-kit-part-xref-hint-${part.code}`}>
                            {KIT_PART_RIGHT_HINT}
                          </span>
                        ) : null}
                      </label>

                      <label className="catalog-form__field">
                        <span>Offset X (mm)</span>
                        <input
                          type="number"
                          step="any"
                          value={partConfig.xOffsetMm}
                          onChange={(e) =>
                            onUpdateKitPartConfig(part, {
                              ...partConfig,
                              xOffsetMm: Number(e.target.value) || 0,
                            })
                          }
                          data-testid={`hardware-form-kit-part-xoffset-${part.code}`}
                        />
                      </label>

                      <label className="catalog-form__field">
                        <span>Offset Y (Prof)</span>
                        <input
                          type="number"
                          step="any"
                          value={partConfig.yOffsetMm}
                          onChange={(e) =>
                            onUpdateKitPartConfig(part, {
                              ...partConfig,
                              yOffsetMm: Number(e.target.value) || 0,
                            })
                          }
                          data-testid={`hardware-form-kit-part-yoffset-${part.code}`}
                        />
                      </label>

                      <label className="catalog-form__field">
                        <span>Offset Z (Alto)</span>
                        <input
                          type="number"
                          step="any"
                          value={partConfig.zOffsetMm}
                          onChange={(e) =>
                            onUpdateKitPartConfig(part, {
                              ...partConfig,
                              zOffsetMm: Number(e.target.value) || 0,
                            })
                          }
                          data-testid={`hardware-form-kit-part-zoffset-${part.code}`}
                        />
                      </label>
                    </div>
                  ) : null}
                  {onChangeKitPartModel && availableHardware ? (
                    <KitPartModelSwap
                      part={part}
                      hardware={availableHardware}
                      optionGroups={optionGroups}
                      onChangeModel={onChangeKitPartModel}
                    />
                  ) : null}
                  {onUpdateKitPartConfig && positionHint ? (
                    <p className="catalog-form__hint" data-testid={`hardware-form-kit-part-position-hint-${part.code}`}>
                      {positionHint}
                    </p>
                  ) : null}
                </div>
              );
            })}
            <div className="catalog-form__inline-actions">
              {onAddKitPart ? (
                <button
                  type="button"
                  className="btn btn--small"
                  onClick={onAddKitPart}
                  data-testid="hardware-form-kit-part-add"
                >
                  Crear parte nueva
                </button>
              ) : null}
              {onLinkExistingPart && availableHardware && availableHardware.length > 0 ? (
                <>
                  <label htmlFor="link-existing-part-select" className="visually-hidden">
                    Vincular parte existente
                  </label>
                  <select
                    id="link-existing-part-select"
                    className="select select--sm"
                    defaultValue=""
                    onChange={(e) => {
                      if (e.target.value) {
                        onLinkExistingPart(e.target.value);
                        e.target.value = '';
                      }
                    }}
                    data-testid="hardware-form-link-existing-part"
                  >
                    <option value="" disabled>
                      + Vincular herraje existente…
                    </option>
                    {availableHardware
                      .filter((h) => h.id !== editingId && !isHardwareKitPart(h) && h.unit !== 'set')
                      .map((h) => (
                        <option key={h.id} value={h.id}>
                          {h.code} — {h.name}
                        </option>
                      ))}
                  </select>
                </>
              ) : null}
            </div>
          </fieldset>
          </div>
            ) : null}
          </div>
        ) : null}

        {isKitChildPart && childPartConfig ? (
          <fieldset
            className="catalog-form__section"
            data-testid="hardware-part-kinematics-section"
          >
            <legend className="catalog-form__section-title">
              Apertura y posición de esta parte
            </legend>
            <p className="catalog-form__hint">
              Configurá si esta pieza queda fija al mueble o se mueve al abrir, y en qué lado y posición se ubica.
            </p>
            <div className="catalog-form__row">
              <label className="catalog-form__field">
                <span>Al abrir</span>
                <select
                  value={childPartConfig.actorMembership}
                  onChange={(e) => updateChildPartConfig({ actorMembership: e.target.value })}
                  data-testid="hardware-part-kinematics-actor"
                >
                  {KIT_PART_ACTOR_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="catalog-form__field">
                <span>Lado (Eje X)</span>
                <select
                  value={childPartConfig.xRef}
                  onChange={(e) => {
                    const nextRef = e.target.value as KitPartXRef;
                    updateChildPartConfig({
                      xRef: nextRef,
                      xOffsetMm: offsetForXRef(
                        nextRef,
                        childPartConfig.xOffsetMm,
                        isDoorKitPart(
                          { code: draft.code, name: draft.name, previewShape: draft.previewShape || undefined },
                          childPartConfig,
                          kitRecipe?.code,
                        ),
                      ),
                    });
                  }}
                  data-testid="hardware-part-kinematics-xref"
                >
                  {KIT_PART_XREF_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                {childPartConfig.xRef === 'hinge' ? (
                  <span className="catalog-form__hint" data-testid="hardware-part-kinematics-xref-hint">
                    {KIT_PART_HINGE_HINT}
                  </span>
                ) : childPartConfig.xRef === 'max' ? (
                  <span className="catalog-form__hint" data-testid="hardware-part-kinematics-xref-hint">
                    {KIT_PART_RIGHT_HINT}
                  </span>
                ) : null}
              </label>
            </div>
            <div className="catalog-form__row">
              <label className="catalog-form__field">
                <span>Offset X (mm)</span>
                <input
                  type="number"
                  step="any"
                  value={childPartConfig.xOffsetMm}
                  onChange={(e) =>
                    updateChildPartConfig({ xOffsetMm: Number(e.target.value) || 0 })
                  }
                  data-testid="hardware-part-kinematics-xoffset"
                />
              </label>
              <label className="catalog-form__field">
                <span>Offset Y — Profundidad (mm)</span>
                <input
                  type="number"
                  step="any"
                  value={childPartConfig.yOffsetMm}
                  onChange={(e) =>
                    updateChildPartConfig({ yOffsetMm: Number(e.target.value) || 0 })
                  }
                  data-testid="hardware-part-kinematics-yoffset"
                />
              </label>
              <label className="catalog-form__field">
                <span>Offset Z — Altura (mm)</span>
                <input
                  type="number"
                  step="any"
                  value={childPartConfig.zOffsetMm}
                  onChange={(e) =>
                    updateChildPartConfig({ zOffsetMm: Number(e.target.value) || 0 })
                  }
                  data-testid="hardware-part-kinematics-zoffset"
                />
              </label>
            </div>
            {childPositionHint ? (
              <p className="catalog-form__hint" data-testid="hardware-part-kinematics-position-hint">
                {childPositionHint}
              </p>
            ) : null}
          </fieldset>
        ) : null}


        {/* #667 M2: 3D model & mounting + generic procedural preview. #1596:
            en par/inserto baja al avanzado — el diseño del par son sus
            piezas por lado, no el modelo único del herraje. */}
        {isPairLike ? null : (
          <Hardware3DSection
            draft={draft}
            setDraft={setDraft}
            canMutate={canMutate}
            assetService={assetService}
          />
        )}

        {/* #1518 F1 → rework #1596: piezas de diseño (izq/der) — la sección
            de diseño del par/inserto, abierta y fija. Un kit no lleva piezas. */}
        {!isKit ? (
          <HardwarePiecesSection
            draft={draft}
            setDraft={setDraft}
            canMutate={canMutate}
            assetService={assetService}
            itemType={isPairLike ? itemType : undefined}
          />
        ) : null}

        {/* #1579: la tabla «bisagras por altura de puerta» que este herraje
            declara para sí. Una parte de juego no declara tabla (la declara
            el juego). */}
        {!isKitChildPart ? (
          <HardwareHingeDemandSection
            draft={draft}
            setDraft={setDraft}
            canMutate={canMutate}
            suggestOnCreate={!editingId}
          />
        ) : null}

        {/* #1596 alcance 10: el juego pertenece a un sistema por variantes. */}
        {isKit && editingId && systemMembership && onAddSystemHeight ? (
          <fieldset className="catalog-form__section" data-testid="hardware-form-system">
            <legend className="catalog-form__section-title">Familia de cajón</legend>
            <p className="catalog-form__hint">
              {systemMembership.ownHeight
                ? <>Este juego es la altura <strong>{systemMembership.ownHeight}</strong> de la familia </>
                : <>Este juego pertenece a la familia </>}
              <strong>{systemMembership.agregadoCode}</strong>
              {systemMembership.heights.length > 0
                ? ` (alturas: ${systemMembership.heights.join(' / ')})`
                : ''}
              . Las otras alturas se añaden desde cualquier juego de la familia; los
              muebles eligen la altura por bahía.
            </p>
            <button
              type="button"
              className="btn btn--small"
              onClick={onAddSystemHeight}
              data-testid="hardware-form-add-system-height"
            >
              Añadir altura a la familia
            </button>
          </fieldset>
        ) : null}

        {/* #1519 F2: accesorios del juego (galería/boxcap/boxcover…) — SOLO
            kits: se declaran aquí y el mueble elige por cajón. #1641:
            cerrado por defecto (gestión de cola larga); el resumen del
            header dice cuántos selectores hay. */}
        {isKit && editingId ? (
          <HardwareKitAccessoriesSection
            kitId={editingId}
            kitCode={draft.code}
            optionGroups={optionGroups}
            hardware={availableHardware ?? []}
            canMutate={canMutate}
            onCreateGroup={onCreateOptionGroup}
            onUpdateGroup={onUpdateOptionGroup}
            onDeleteGroup={onDeleteOptionGroup}
            onAddInserto={onAddInserto}
            defaultOpen={false}
          />
        ) : null}

        {/* #1596 alcance 6: un solo bloque avanzado cerrado — componentes
            internos del SKP, acabado por parte, forma genérica y mecanizado.
            Chevron affordance §4.2 (rota al abrir vía CSS). El <details> va
            SIN la clase section (display:flex sobre details rompe el
            ocultamiento del UA → layout thrash); el contenido vive en un
            div interior. */}
        <details className="catalog-form-advanced" data-testid="hardware-form-advanced">
          <summary style={{ cursor: 'pointer' }}>
            <ChevronRight size={14} strokeWidth={1.5} aria-hidden className="catalog-advanced-chevron" />
            Avanzado
          </summary>
          <div className="catalog-form__section">
          {isPairLike ? (
            <Hardware3DSection
              draft={draft}
              setDraft={setDraft}
              canMutate={canMutate}
              assetService={assetService}
            />
          ) : null}
          {/* F127: CNC machining footprint (parts + drilling operations). */}
          <HardwareMachiningSection
            modalOpen={open}
            draft={draft}
            setDraft={setDraft}
          />
          {/* #1417: internal design parts (by SKP component name) — only for standalone non-kit hardware. */}
          {!isKit && !isKitChildPart ? (
            <HardwareDesignPartsSection draft={draft} setDraft={setDraft} />
          ) : null}
          </div>
        </details>
      </form>
    </Modal>
  );
}
