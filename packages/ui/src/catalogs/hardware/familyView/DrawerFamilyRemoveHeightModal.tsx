/**
 * #1633 «Quitar altura» — se elige la altura, el servidor dice si se puede
 * (UX Brief, estado «Blocked»: acción deshabilitada con razón accesible, no
 * un error después de intentar) y, si se puede, se confirma. Quitar borra el
 * juego de esa altura, sus partes de diseño y su selector de insertos; los
 * insertos sueltos se conservan.
 */

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Modal } from '../../../common';

export interface RemovableHeight {
  readonly kitHardwareId: string;
  readonly label: string;
  readonly khMinMm: number;
}

export type RemoveHeightOutcome =
  | { readonly status: 'removed' }
  | { readonly status: 'stale'; readonly message: string }
  | { readonly status: 'blocked'; readonly message: string };

export interface DrawerFamilyRemoveHeightModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly familyName: string;
  readonly heights: readonly RemovableHeight[];
  readonly onCheck: (kitHardwareId: string) => Promise<{ readonly removable: boolean; readonly reason?: string }>;
  readonly onRemove: (kitHardwareId: string) => Promise<RemoveHeightOutcome>;
  /** Trae la familia fresca del servidor. */
  readonly onReload: () => Promise<void>;
}

type Verdict =
  | { readonly state: 'idle' }
  | { readonly state: 'checking' }
  | { readonly state: 'ok' }
  | { readonly state: 'blocked'; readonly reason: string }
  | { readonly state: 'error' };

export function DrawerFamilyRemoveHeightModal({
  open,
  onClose,
  familyName,
  heights,
  onCheck,
  onRemove,
  onReload,
}: DrawerFamilyRemoveHeightModalProps): ReactNode {
  const ids = useId();
  const [selected, setSelected] = useState<string | null>(null);
  const [verdict, setVerdict] = useState<Verdict>({ state: 'idle' });
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);
  // Una respuesta tardía de otra altura no pisa el veredicto de la elegida.
  const request = useRef(0);

  useEffect(() => () => void (request.current += 1), []);

  const choose = (kitHardwareId: string) => {
    const mine = ++request.current;
    setSelected(kitHardwareId);
    setError(null);
    setVerdict({ state: 'checking' });
    onCheck(kitHardwareId).then(
      (v) => {
        if (request.current !== mine) return;
        setVerdict(v.removable ? { state: 'ok' } : { state: 'blocked', reason: v.reason ?? 'Esta altura no se puede quitar.' });
      },
      () => {
        if (request.current !== mine) return;
        setVerdict({ state: 'error' });
      },
    );
  };

  const remove = async () => {
    if (!selected || verdict.state !== 'ok' || removing) return;
    setRemoving(true);
    setError(null);
    try {
      const outcome = await onRemove(selected);
      if (outcome.status === 'removed') {
        onClose();
      } else if (outcome.status === 'stale') {
        setStale(outcome.message);
      } else {
        setVerdict({ state: 'blocked', reason: outcome.message });
      }
    } catch {
      setError('No se pudo quitar la altura. Revisá tu conexión e intentá de nuevo.');
    } finally {
      setRemoving(false);
    }
  };

  const reload = async () => {
    setReloading(true);
    try {
      await onReload();
      request.current += 1;
      setStale(null);
      setSelected(null);
      setVerdict({ state: 'idle' });
    } catch {
      setError('No se pudo recargar la familia. Intentá de nuevo.');
    } finally {
      setReloading(false);
    }
  };

  const reasonId = `${ids}-reason`;
  const blocked = verdict.state === 'blocked';
  const selectedLabel = heights.find((h) => h.kitHardwareId === selected)?.label;

  return (
    <Modal open={open} onClose={onClose} title={`Quitar altura — ${familyName}`} size="md" dataTestId="drawer-family-remove-height-modal">
      <form
        className="catalog-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void remove();
        }}
      >
        {stale ? (
          <div className="alert alert--warning" role="alert" data-testid="drawer-family-remove-height-stale">
            <span>{stale} Recargá para ver lo último.</span>
            <button type="button" className="btn btn--small" onClick={() => void reload()} disabled={reloading} data-testid="drawer-family-remove-height-reload">
              {reloading ? 'Recargando…' : 'Recargar'}
            </button>
          </div>
        ) : null}
        {error ? (
          <p className="catalog-form__error" role="alert" data-testid="drawer-family-remove-height-error">
            {error}
          </p>
        ) : null}

        <fieldset className="drawer-family-remove__heights" disabled={removing || stale !== null}>
          <legend className="catalog-form__section-title">¿Qué altura querés quitar?</legend>
          {heights.map((h) => (
            <label key={h.kitHardwareId} className="drawer-family-remove__option">
              <input
                type="radio"
                name={`${ids}-height`}
                checked={selected === h.kitHardwareId}
                onChange={() => choose(h.kitHardwareId)}
                aria-describedby={selected === h.kitHardwareId && blocked ? reasonId : undefined}
                data-testid={`drawer-family-remove-height-option-${h.label}`}
              />
              <span className="drawer-family__height-label">{h.label}</span>
              <span className="drawer-family__height-mm">{h.khMinMm} mm</span>
            </label>
          ))}
        </fieldset>

        <p className="catalog-form__hint">
          Se borran el juego de la altura, sus partes de diseño y su selector de insertos. Los insertos se conservan.
        </p>

        <div role="status" aria-live="polite" data-testid="drawer-family-remove-height-verdict">
          {verdict.state === 'checking' ? <p className="catalog-form__hint">Comprobando si se puede quitar…</p> : null}
          {verdict.state === 'error' ? (
            <p className="catalog-form__error-text">No se pudo comprobar la altura. Elegila de nuevo para reintentar.</p>
          ) : null}
          {blocked ? (
            <p id={reasonId} className="drawer-family__blocked-reason" data-testid="drawer-family-remove-height-blocked">
              {verdict.reason}
            </p>
          ) : null}
        </div>

        <div className="drawer-family-edit__actions">
          <button
            type="submit"
            className="btn btn--danger"
            disabled={verdict.state !== 'ok' || removing || stale !== null}
            aria-describedby={blocked ? reasonId : undefined}
            data-testid="drawer-family-remove-height-confirm"
          >
            {removing ? 'Quitando…' : selectedLabel ? `Quitar la altura ${selectedLabel}` : 'Quitar altura'}
          </button>
          <button type="button" className="btn" onClick={onClose} disabled={removing}>
            Cancelar
          </button>
        </div>
      </form>
    </Modal>
  );
}
