/**
 * #1633 «Editar familia» — identidad (nombre, marca, línea) y las alturas
 * existentes (etiqueta, altura interior mínima, trasera, precio del juego y
 * orden) en un solo guardado transaccional.
 *
 * Estados (UX Brief): stale — otro guardó la familia (412): banner «La
 * familia cambió mientras editabas» + «Recargar», sin perder lo escrito;
 * cambio de mínimo — confirmación que explica que la selección automática de
 * muebles nuevos puede cambiar (los congelados no). El estado bloqueado
 * (familia con una altura sin juego) se decide antes de abrir: el botón
 * «Editar familia» queda deshabilitado con su razón.
 */

import { useEffect, useId, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import {
  drawerFamilyChangedMinimums,
  drawerFamilyEditFromDraft,
  rebaseDrawerFamilyEditDraft,
  validateDrawerFamilyEdit,
  type DrawerFamilyEdit,
  type DrawerFamilyEditDraft,
  type DrawerFamilyHeightDraft,
} from '@granete/domain';
import { Modal } from '../../../common';

export type DrawerFamilyEditOutcome = { readonly status: 'saved' } | { readonly status: 'stale'; readonly message: string };

export interface DrawerFamilyEditModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  /** Borrador armado del catálogo ACTUAL (se recalcula tras «Recargar»). */
  readonly currentDraft: DrawerFamilyEditDraft;
  readonly onSave: (edit: DrawerFamilyEdit) => Promise<DrawerFamilyEditOutcome>;
  /** Trae la familia fresca del servidor. */
  readonly onReload: () => Promise<void>;
}

type HeightField = 'label' | 'khMinMm' | 'backHeightMm' | 'kitCostPerUnit';

export function DrawerFamilyEditModal({ open, onClose, currentDraft, onSave, onReload }: DrawerFamilyEditModalProps): ReactNode {
  const ids = useId();
  const [draft, setDraft] = useState<DrawerFamilyEditDraft>(currentDraft);
  // Lo que había en el servidor al abrir (o al último «Recargar»): contra
  // esto se decide qué escribió el usuario.
  const [base, setBase] = useState<DrawerFamilyEditDraft>(currentDraft);
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);
  const [rebasePending, setRebasePending] = useState(false);
  const [reloadedNote, setReloadedNote] = useState(false);
  const [confirmMinimums, setConfirmMinimums] = useState<readonly string[] | null>(null);

  // «Recargar»: cuando el catálogo fresco llega como prop, el borrador lo
  // adopta sin perder lo escrito (lo no tocado toma el valor fresco).
  useEffect(() => {
    if (!rebasePending) return;
    setDraft((mine) => rebaseDrawerFamilyEditDraft(mine, base, currentDraft));
    setBase(currentDraft);
    setRebasePending(false);
    setReloadedNote(true);
  }, [rebasePending, currentDraft, base]);

  const validation = validateDrawerFamilyEdit(draft);
  const showProblems = touched;

  const setHeight = (index: number, field: HeightField, value: string) => {
    setConfirmMinimums(null);
    setDraft((d) => ({
      ...d,
      heights: d.heights.map((h, i) => (i === index ? { ...h, [field]: value } : h)),
    }));
  };
  const move = (index: number, delta: -1 | 1) => {
    setDraft((d) => {
      const target = index + delta;
      if (target < 0 || target >= d.heights.length) return d;
      const heights = [...d.heights];
      [heights[index], heights[target]] = [heights[target]!, heights[index]!];
      return { ...d, heights };
    });
  };

  const save = async (confirmed: boolean) => {
    setTouched(true);
    setError(null);
    const edit = drawerFamilyEditFromDraft(draft);
    if (!edit) return;
    const changed = drawerFamilyChangedMinimums(draft);
    if (changed.length > 0 && !confirmed) {
      setConfirmMinimums(changed);
      return;
    }
    setSaving(true);
    try {
      const outcome = await onSave(edit);
      if (outcome.status === 'stale') {
        setStale(outcome.message);
        setReloadedNote(false);
        setConfirmMinimums(null);
        return;
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'No se pudo guardar la familia. Revisá tu conexión e intentá de nuevo.');
    } finally {
      setSaving(false);
    }
  };

  const reload = async () => {
    setReloading(true);
    setError(null);
    try {
      await onReload();
      setStale(null);
      setRebasePending(true);
    } catch {
      setError('No se pudo recargar la familia. Revisá tu conexión e intentá de nuevo.');
    } finally {
      setReloading(false);
    }
  };

  const fieldError = (index: number, field: HeightField): string | undefined =>
    showProblems ? validation.heights[index]?.[field] : undefined;

  const heightInput = (h: DrawerFamilyHeightDraft, index: number, field: HeightField, label: string, numeric: boolean) => {
    const problem = fieldError(index, field);
    const inputId = `${ids}-${index}-${field}`;
    return (
      <label className="catalog-form__field" htmlFor={inputId}>
        <span>{label}</span>
        <input
          id={inputId}
          value={h[field]}
          inputMode={numeric ? 'decimal' : undefined}
          maxLength={field === 'label' ? 40 : undefined}
          onChange={(e) => setHeight(index, field, e.target.value)}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? `${inputId}-error` : undefined}
          data-testid={`drawer-family-edit-${field}-${index}`}
        />
        {problem ? (
          <span id={`${inputId}-error`} className="catalog-form__error-text" data-testid={`drawer-family-edit-${field}-${index}-error`}>
            {problem}
          </span>
        ) : null}
      </label>
    );
  };

  return (
    <Modal open={open} onClose={onClose} title={`Editar familia — ${currentDraft.name}`} size="md" dataTestId="drawer-family-edit-modal">
      <form
        className="catalog-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save(confirmMinimums !== null);
        }}
      >
        {stale ? (
          <div className="alert alert--warning" role="alert" data-testid="drawer-family-edit-stale">
            <span>{stale} Recargá para ver lo último; lo que escribiste se conserva.</span>
            <button type="button" className="btn btn--small" onClick={() => void reload()} disabled={reloading} data-testid="drawer-family-edit-reload">
              {reloading ? 'Recargando…' : 'Recargar'}
            </button>
          </div>
        ) : null}
        {reloadedNote && !stale ? (
          <p className="catalog-form__hint" role="status" data-testid="drawer-family-edit-reloaded">
            Familia recargada. Tus cambios siguen acá: revisalos y guardá.
          </p>
        ) : null}
        {error ? (
          <p className="catalog-form__error" role="alert" data-testid="drawer-family-edit-error">
            {error}
          </p>
        ) : null}

        <div className="catalog-form__row">
          <label className="catalog-form__field" htmlFor={`${ids}-name`}>
            <span>Nombre de la familia</span>
            <input
              id={`${ids}-name`}
              value={draft.name}
              maxLength={200}
              onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
              aria-invalid={showProblems && validation.name ? true : undefined}
              aria-describedby={showProblems && validation.name ? `${ids}-name-error` : undefined}
              data-testid="drawer-family-edit-name"
            />
            {showProblems && validation.name ? (
              <span id={`${ids}-name-error`} className="catalog-form__error-text">
                {validation.name}
              </span>
            ) : null}
          </label>
          <label className="catalog-form__field" htmlFor={`${ids}-brand`}>
            <span>Marca</span>
            <input id={`${ids}-brand`} value={draft.brand} onChange={(e) => setDraft((d) => ({ ...d, brand: e.target.value }))} data-testid="drawer-family-edit-brand" />
          </label>
          <label className="catalog-form__field" htmlFor={`${ids}-line`}>
            <span>Línea</span>
            <input id={`${ids}-line`} value={draft.line} onChange={(e) => setDraft((d) => ({ ...d, line: e.target.value }))} data-testid="drawer-family-edit-line" />
          </label>
        </div>

        <fieldset className="drawer-family-edit__heights">
          <legend className="catalog-form__section-title">Alturas</legend>
          <p className="catalog-form__hint">
            El orden es el de la familia. Para sumar una altura usá «Añadir altura».
          </p>
          <ol className="drawer-family-edit__list">
            {draft.heights.map((h, index) => (
              <li key={h.kitHardwareId} className="drawer-family-edit__height" data-testid={`drawer-family-edit-height-${index}`}>
                <div className="drawer-family-edit__height-head">
                  <strong>{h.label.trim() || h.kitCode}</strong>
                  <span className="drawer-family__meta">Juego {h.kitCode}</span>
                  <span className="drawer-family-edit__order">
                    <button
                      type="button"
                      className="btn btn--ghost btn--small"
                      onClick={() => move(index, -1)}
                      disabled={index === 0}
                      aria-label={`Subir la altura ${h.label.trim() || h.kitCode}`}
                      data-testid={`drawer-family-edit-up-${index}`}
                    >
                      <ArrowUp size={14} aria-hidden />
                    </button>
                    <button
                      type="button"
                      className="btn btn--ghost btn--small"
                      onClick={() => move(index, 1)}
                      disabled={index === draft.heights.length - 1}
                      aria-label={`Bajar la altura ${h.label.trim() || h.kitCode}`}
                      data-testid={`drawer-family-edit-down-${index}`}
                    >
                      <ArrowDown size={14} aria-hidden />
                    </button>
                  </span>
                </div>
                <div className="catalog-form__row">
                  {heightInput(h, index, 'label', 'Etiqueta', false)}
                  {heightInput(h, index, 'khMinMm', 'Altura interior mínima (mm)', true)}
                  {heightInput(h, index, 'backHeightMm', 'Trasera (mm, opcional)', true)}
                  {heightInput(h, index, 'kitCostPerUnit', 'Precio del juego', true)}
                </div>
              </li>
            ))}
          </ol>
        </fieldset>

        {confirmMinimums ? (
          <div className="alert alert--warning" role="alert" data-testid="drawer-family-edit-confirm-minimums">
            <span>
              Cambiás el mínimo de {confirmMinimums.join(', ')}: la selección automática de altura de los muebles nuevos
              puede cambiar. Las cotizaciones y diseños ya congelados no cambian.
            </span>
          </div>
        ) : null}

        <div className="drawer-family-edit__actions">
          <button
            type="submit"
            className="btn btn--primary"
            disabled={saving || reloading || stale !== null || (touched && validation.invalid)}
            data-testid="drawer-family-edit-save"
          >
            {saving ? 'Guardando…' : confirmMinimums ? 'Guardar igual' : 'Guardar'}
          </button>
          <button type="button" className="btn" onClick={onClose} disabled={saving}>
            Cancelar
          </button>
        </div>
      </form>
    </Modal>
  );
}
