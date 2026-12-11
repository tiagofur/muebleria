/**
 * Vista «Familias de cajón» (#1633 s2c-2, UX Brief; #1641 vista dedicada):
 * cada familia es una card con su estado (completa / qué le falta); el
 * detalle inline muestra la matriz Alturas × Insertos con el estado de cada
 * celda (precio, diseño, por defecto). La vista tiene encabezado propio con
 * contador y creación directa. Lectura: editar abre la ficha del juego;
 * «Añadir altura» reusa el flujo transaccional existente.
 */

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, Box, Check, CircleAlert, Star } from 'lucide-react';
import type { DrawerFamilySummary } from '@granete/domain';
import { EmptyState } from '../../../common';
import './drawerFamiliesView.css';

const money = (n: number): string =>
  new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(n);

/** Qué le falta a la familia, en palabras de taller (vacío = completa). */
export function familyMissingText(f: DrawerFamilySummary): string {
  const parts: string[] = [];
  if (f.heights.length === 0) parts.push('sin alturas');
  if (f.missing.kits > 0) parts.push(`${f.missing.kits} juego(s) inexistente(s) o inactivo(s)`);
  if (f.missing.designs > 0) parts.push(`${f.missing.designs} diseño(s)`);
  if (f.missing.prices > 0) parts.push(`${f.missing.prices} precio(s)`);
  return parts.join(', ');
}

export function StatusChip({ family }: { readonly family: DrawerFamilySummary }): ReactNode {
  const missing = familyMissingText(family);
  return missing ? (
    <span className="drawer-family__status drawer-family__status--missing" data-testid={`drawer-family-status-${family.code}`}>
      <CircleAlert size={14} aria-hidden /> Le falta: {missing}
    </span>
  ) : (
    <span className="drawer-family__status drawer-family__status--complete" data-testid={`drawer-family-status-${family.code}`}>
      <Check size={14} aria-hidden /> Completa
    </span>
  );
}

function FamilyDetail({
  family,
  onBack,
  onOpenHardware,
  onAddHeight,
  onConfirmLabels,
  onEditFamily,
  onRemoveHeight,
  editBlockedReason,
}: {
  readonly family: DrawerFamilySummary;
  readonly onBack: () => void;
  readonly onOpenHardware: (hardwareId: string) => void;
  readonly onAddHeight?: () => void;
  readonly onConfirmLabels?: () => Promise<void>;
  readonly onEditFamily?: () => void;
  /** #1633 «Quitar altura»: secundaria discreta (destructiva, nunca la primaria). */
  readonly onRemoveHeight?: () => void;
  /** Estado bloqueado: la razón por la que no se puede editar (o null). */
  readonly editBlockedReason?: string | null;
}): ReactNode {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [confirming, setConfirming] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [confirmedNote, setConfirmedNote] = useState<string | null>(null);
  const toConfirm = family.heights.filter((h) => h.labelDerived && !h.needsLabel).map((h) => h.label);
  const unnamed = family.heights.filter((h) => h.needsLabel).length;
  // Al abrir el detalle (desde su card o desde la lista de Herrajes) el foco
  // va al título: el botón que lo abrió ya no existe.
  useEffect(() => {
    titleRef.current?.focus();
  }, [family.agregadoId]);

  const confirmLabels = async () => {
    if (!onConfirmLabels) return;
    setConfirming(true);
    setConfirmError(null);
    try {
      await onConfirmLabels();
      setConfirmedNote(`Etiquetas guardadas como dato: ${toConfirm.join(', ')}.`);
      // El botón desaparece al confirmar: el foco no se pierde en el body.
      titleRef.current?.focus();
    } catch {
      setConfirmError('No se pudieron guardar las etiquetas. Revisá tu conexión e intentá de nuevo.');
    } finally {
      setConfirming(false);
    }
  };

  return (
    <section className="drawer-family__detail" aria-labelledby="drawer-family-detail-title" data-testid="drawer-family-detail">
      {/* #1643: ficha densa — el back-link convive con el bloque de identidad
          y «Disponible en» es una línea del encabezado, no una sección al
          pie; el estado+acción siguen anclados sobre la matriz (#1641). */}
      <div className="drawer-family__detail-header">
        <button type="button" className="btn btn--ghost btn--small" onClick={onBack} data-testid="drawer-family-back">
          <ArrowLeft size={14} aria-hidden /> Familias
        </button>
        <div className="drawer-family__identity">
          <h3 id="drawer-family-detail-title" className="drawer-family__title" ref={titleRef} tabIndex={-1}>
            {family.name}
          </h3>
          <p className="drawer-family__meta">
            {[family.brand, family.line, family.code].filter(Boolean).join(' · ')}
          </p>
          {family.guideWidthMm || family.guideDepthMm ? (
            <p className="drawer-family__meta" data-testid="drawer-family-guide">
              Guía: Ancho {family.guideWidthMm ?? '—'} mm × Fondo {family.guideDepthMm ?? '—'} mm
            </p>
          ) : null}
          <p
            className={
              family.availableIn.length > 0
                ? 'drawer-family__meta'
                : 'drawer-family__meta drawer-family__warn'
            }
            data-testid="drawer-family-available"
          >
            {family.availableIn.length > 0
              ? `Disponible en: ${family.availableIn.map((g) => g.name || g.code).join(', ')}`
              : 'Ningún grupo: los muebles todavía no pueden elegir esta familia.'}
          </p>
        </div>
      </div>

      {/* #1641: el estado de la familia y «Añadir altura» viven pegados a la
          matriz que describen — antes flotaban en el encabezado, lejos de su
          contenido, y el resumen «Le falta» quedaba ambiguo. */}
      <div className="drawer-family__matrix-head">
        <StatusChip family={family} />
        {onEditFamily || onAddHeight || onRemoveHeight ? (
          <div className="drawer-family__matrix-actions">
            {/* #1633 UX Brief: una primaria contextual («Editar familia»);
                «Añadir altura» es secundaria visible. */}
            {onEditFamily ? (
              <button
                type="button"
                className="btn btn--primary btn--small"
                onClick={onEditFamily}
                disabled={Boolean(editBlockedReason)}
                aria-describedby={editBlockedReason ? 'drawer-family-edit-blocked' : undefined}
                data-testid="drawer-family-edit"
              >
                Editar familia
              </button>
            ) : null}
            {onAddHeight ? (
              <button type="button" className="btn btn--small" onClick={onAddHeight} data-testid="drawer-family-add-height">
                Añadir altura
              </button>
            ) : null}
            {onRemoveHeight ? (
              <button type="button" className="btn btn--ghost btn--small" onClick={onRemoveHeight} data-testid="drawer-family-remove-height">
                Quitar altura
              </button>
            ) : null}
            {onEditFamily && editBlockedReason ? (
              <p id="drawer-family-edit-blocked" className="drawer-family__blocked-reason" data-testid="drawer-family-edit-blocked">
                {editBlockedReason}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>

      {toConfirm.length > 0 || unnamed > 0 || confirmError || confirmedNote ? (
        <div className="drawer-family__labels" data-testid="drawer-family-labels">
          {toConfirm.length > 0 ? (
            <>
              <p className="drawer-family__labels-text">
                {toConfirm.length === 1
                  ? `La altura ${toConfirm[0]} muestra una etiqueta deducida de su medida Blum.`
                  : `Las alturas ${toConfirm.join(', ')} muestran etiquetas deducidas de su medida Blum.`}{' '}
                Confirmalas para guardarlas como dato: así no dependen de la medida.
              </p>
              {onConfirmLabels ? (
                <button
                  type="button"
                  className="btn btn--small"
                  onClick={() => void confirmLabels()}
                  disabled={confirming}
                  data-testid="drawer-family-confirm-labels"
                >
                  {confirming ? 'Guardando…' : 'Confirmar etiquetas'}
                </button>
              ) : null}
            </>
          ) : null}
          {unnamed > 0 ? (
            <p className="drawer-family__labels-text drawer-family__warn" data-testid="drawer-family-unnamed">
              {unnamed === 1 ? 'Una altura no tiene etiqueta' : `${unnamed} alturas no tienen etiqueta`}: se muestra su
              medida. Nombrala desde la ficha de su juego.
            </p>
          ) : null}
          {confirmError ? (
            <p className="drawer-family__labels-text drawer-family__error" role="alert" data-testid="drawer-family-confirm-error">
              {confirmError}
            </p>
          ) : null}
          <p className="drawer-family__labels-text" role="status" data-testid="drawer-family-confirmed">
            {confirmedNote ?? ''}
          </p>
        </div>
      ) : null}

      <div className="drawer-family__matrix-wrap">
        <table className="drawer-family__matrix" data-testid="drawer-family-matrix">
          <caption className="visually-hidden">Alturas e insertos de {family.name}</caption>
          <colgroup>
            {/* #1641: alturas compactas, el juego protagoniza y los insertos
                reparten el resto a partes iguales (antes todo colapsaba a la
                izquierda y moría el ancho a la derecha). */}
            <col className="drawer-family__col-height" />
            <col className="drawer-family__col-kit" />
            {family.inserts.map((ins) => (
              <col key={ins.key} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th scope="col">Altura</th>
              <th scope="col">Juego</th>
              {family.inserts.map((ins) => (
                <th scope="col" key={ins.key}>{ins.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {family.heights.map((h, i) => (
              <tr key={`${h.label}-${i}`} data-testid={`drawer-family-row-${h.label}`}>
                <th scope="row">
                  <span className="drawer-family__height-label">{h.label}</span>
                  <span className="drawer-family__height-mm">{h.khMinMm} mm</span>
                  {h.backHeightMm ? (
                    <span className="drawer-family__height-mm" data-testid={`drawer-family-back-${h.label}`}>
                      Trasera {h.backHeightMm} mm
                    </span>
                  ) : null}
                  {h.needsLabel ? (
                    <span
                      className="drawer-family__derived"
                      title="Esta altura no tiene etiqueta y su medida no es una altura Blum conocida."
                      data-testid={`drawer-family-unlabeled-${h.label}`}
                    >
                      Sin etiqueta
                    </span>
                  ) : h.labelDerived ? (
                    <span
                      className="drawer-family__derived"
                      title="Esta altura se guardó antes de que la etiqueta fuera un dato: la letra se deduce de la medida Blum."
                      data-testid={`drawer-family-derived-${h.label}`}
                    >
                      Etiqueta deducida
                    </span>
                  ) : null}
                </th>
                <td>
                  {h.kit ? (
                    <div className="drawer-family__cell">
                      <button
                        type="button"
                        className="drawer-family__link"
                        onClick={() => onOpenHardware(h.kit!.id)}
                        aria-label={`Abrir el juego ${h.kit.code}`}
                      >
                        {h.kit.code}
                      </button>
                      {!h.kit.active ? <span className="drawer-family__warn">Juego inactivo</span> : null}
                      {h.kit.costPerUnit > 0 ? (
                        <span>{money(h.kit.costPerUnit)}</span>
                      ) : (
                        <span className="drawer-family__warn" title={`${h.kit.code}: todavía no tiene precio`}>
                          Falta precio
                        </span>
                      )}
                      {h.kit.designsMissing > 0 ? (
                        <span className="drawer-family__warn">Faltan {h.kit.designsMissing} diseño(s)</span>
                      ) : (
                        <span className="drawer-family__ok"><Check size={12} aria-hidden /> Diseños</span>
                      )}
                    </div>
                  ) : (
                    <span className="drawer-family__warn">Juego inexistente</span>
                  )}
                </td>
                {family.inserts.map((ins) => {
                  const cell = family.cells[i]?.[ins.key];
                  if (!cell) {
                    return (
                      <td key={ins.key} className="drawer-family__na">
                        <span aria-hidden>—</span>
                        <span className="visually-hidden">No aplica</span>
                      </td>
                    );
                  }
                  return (
                    <td key={ins.key}>
                      <div className="drawer-family__cell" data-testid={`drawer-family-cell-${h.label}-${ins.key}`}>
                        <button
                          type="button"
                          className="drawer-family__link"
                          onClick={() => onOpenHardware(cell.hardwareId)}
                          aria-label={`Abrir el inserto ${cell.code}`}
                        >
                          {cell.active ? 'Disponible' : 'Inactivo'}
                        </button>
                        {cell.isDefault ? (
                          <span className="drawer-family__default"><Star size={12} aria-hidden /> Por defecto</span>
                        ) : null}
                        {cell.active ? (
                          <>
                            {cell.costPerUnit > 0 ? (
                              <span>{money(cell.costPerUnit)}</span>
                            ) : (
                              <span className="drawer-family__warn" title={`${cell.code}: todavía no tiene precio`}>
                                Falta precio
                              </span>
                            )}
                            {cell.designMissing ? <span className="drawer-family__warn">Falta diseño</span> : null}
                          </>
                        ) : null}
                      </div>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {family.inserts.length === 0 ? (
        <p className="catalog-form__hint" data-testid="drawer-family-no-inserts">
          Esta familia no tiene insertos. Se añaden desde «Añadir altura» o desde la ficha de cada juego.
        </p>
      ) : null}
    </section>
  );
}

export function DrawerFamiliesView({
  families,
  onOpenHardware,
  onAddHeight,
  onConfirmLabels,
  onEditFamily,
  onRemoveHeight,
  editBlockedReason,
  onCreateFamily,
  selectedId: controlledId,
  onSelectedIdChange,
}: {
  readonly families: readonly DrawerFamilySummary[];
  /** Selección controlada (p. ej. abrir una familia desde la lista de Herrajes). */
  readonly selectedId?: string | null;
  readonly onSelectedIdChange?: (agregadoId: string | null) => void;
  readonly onOpenHardware: (hardwareId: string) => void;
  /** Ausente sin permiso de edición: la acción se oculta. */
  readonly onAddHeight?: (agregadoId: string) => void;
  /** #1633: persiste las etiquetas deducidas; rechaza si no se guardó. */
  readonly onConfirmLabels?: (agregadoId: string) => Promise<void>;
  /** #1633 «Editar familia»; ausente sin permiso de edición. */
  readonly onEditFamily?: (agregadoId: string) => void;
  /** #1633 «Quitar altura»; ausente sin permiso de edición. */
  readonly onRemoveHeight?: (agregadoId: string) => void;
  /** Razón por la que una familia no se puede editar (estado bloqueado), o null. */
  readonly editBlockedReason?: (agregadoId: string) => string | null;
  readonly onCreateFamily?: () => void;
}): ReactNode {
  const [ownId, setOwnId] = useState<string | null>(null);
  const selectedId = controlledId !== undefined ? controlledId : ownId;
  const setSelectedId = (id: string | null) => {
    setOwnId(id);
    onSelectedIdChange?.(id);
  };
  const selected = families.find((f) => f.agregadoId === selectedId) ?? null;

  if (selected) {
    return (
      <FamilyDetail
        family={selected}
        onBack={() => setSelectedId(null)}
        onOpenHardware={onOpenHardware}
        onAddHeight={onAddHeight ? () => onAddHeight(selected.agregadoId) : undefined}
        onConfirmLabels={onConfirmLabels ? () => onConfirmLabels(selected.agregadoId) : undefined}
        onEditFamily={onEditFamily ? () => onEditFamily(selected.agregadoId) : undefined}
        onRemoveHeight={onRemoveHeight ? () => onRemoveHeight(selected.agregadoId) : undefined}
        editBlockedReason={editBlockedReason?.(selected.agregadoId) ?? null}
      />
    );
  }

  if (families.length === 0) {
    return (
      <EmptyState
        icon={Box}
        title="Todavía no hay familias de cajón"
        description="Una familia reúne las alturas de un modelo de cajón (Blum Merivobox, Legrabox, Hettich…) con sus insertos y precios. El asistente trae la plantilla Blum para empezar."
        actionLabel={onCreateFamily ? 'Nueva familia de cajón' : undefined}
        onAction={onCreateFamily}
        actionTestId="drawer-families-create"
      />
    );
  }

  return (
    <div className="drawer-families">
      {/* #1641: vista dedicada — encabezado propio con contador y creación
          directa (secundaria: «Nuevo» de la página sigue siendo la única
          acción primaria de la pantalla). */}
      <div className="drawer-families__header">
        <div>
          <h3 className="drawer-families__title">Familias de cajón</h3>
          <p className="drawer-families__subtitle">
            {families.length} {families.length === 1 ? 'familia' : 'familias'} · alturas libres,
            insertos por altura y un juego con precio por altura.
          </p>
        </div>
        {onCreateFamily ? (
          <button
            type="button"
            className="btn"
            onClick={onCreateFamily}
            data-testid="drawer-families-new"
          >
            Nueva familia
          </button>
        ) : null}
      </div>
      <ul className="drawer-family__list" data-testid="drawer-families-list">
        {families.map((f) => (
          <li key={f.agregadoId} className="entity-card card-open-host drawer-family__card" data-testid={`drawer-family-card-${f.code}`}>
            <h3 className="drawer-family__title">
              <button
                type="button"
                className="card-open drawer-family__open"
                onClick={() => setSelectedId(f.agregadoId)}
                aria-label={`Ver la familia ${f.name}`}
              >
                {f.name}
              </button>
            </h3>
            <p className="drawer-family__meta">{[f.brand, f.line, f.code].filter(Boolean).join(' · ')}</p>
            <p className="drawer-family__counts">
              {f.heights.length} altura(s): {f.heights.map((h) => h.label).join(' / ') || '—'} · {f.inserts.length} inserto(s)
            </p>
            <StatusChip family={f} />
          </li>
        ))}
      </ul>
    </div>
  );
}
