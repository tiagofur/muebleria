/**
 * CanonicalDispatchCard — one picking list of an obra with a canonical
 * ProductionRelease (#1895): frozen quantities, live balance and the dispatch.
 * Nothing is optimistic here: the state changes when the server confirms, and
 * a refusal stays written on the card.
 */

import { useState, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, CircleDashed, PackageCheck } from 'lucide-react';
import {
  PICKING_STATUS_LABELS_ES,
  stockUnitLabel,
  stockUnitPlural,
  type CanonicalDispatch,
  type CanonicalDispatchList,
  type MaterialStock,
  type PickingMaterial,
  type PickingStatus,
} from '@granete/domain';
import './purchasing.css';

export type CanonicalPickCommand = {
  readonly projectId: string;
  readonly material: PickingMaterial;
  readonly status: PickingStatus;
  /** Exact release whose frozen quantities leave; absent when unmarking. */
  readonly productionReleaseId?: string;
};

/** Resolves with the reason when the server refused, `undefined` when it went through. */
export type CanonicalPickHandler = (command: CanonicalPickCommand) => Promise<string | undefined>;

export type CanonicalDispatchCardProps = {
  readonly projectId: string;
  readonly projectName: string;
  readonly dispatch: CanonicalDispatch;
  readonly list: CanonicalDispatchList;
  readonly stock: readonly MaterialStock[] | null;
  /** `${kind}:${materialId}` → catalog label / hardware unit code. */
  readonly labels: Readonly<Record<string, string>>;
  readonly units: Readonly<Record<string, string>>;
  readonly canMark: boolean;
  readonly focused?: boolean;
  readonly onPick?: CanonicalPickHandler;
  /** Planning toggle: the primary action until the material is released. */
  readonly planning?: { readonly expanded: boolean; readonly onToggle: () => void; readonly panel: ReactNode };
};

const LIST_NAMES: Readonly<Record<PickingMaterial, string>> = {
  herrajes: 'herrajes',
  tableros: 'tableros',
  cintillas: 'cintillas',
};

const quantityFormat = new Intl.NumberFormat('es-MX', { maximumFractionDigits: 2 });

function provenance(dispatch: CanonicalDispatch): string {
  return [
    dispatch.releaseNumber !== undefined ? `Liberación #${dispatch.releaseNumber}` : 'Liberación de producción',
    dispatch.designRevisionNumber !== undefined ? `Diseño R${dispatch.designRevisionNumber}` : undefined,
  ].filter(Boolean).join(' · ');
}

export function CanonicalDispatchCard({
  projectId, projectName, dispatch, list, stock, labels, units, canMark, focused = false, onPick, planning,
}: CanonicalDispatchCardProps): ReactNode {
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | undefined>();
  const { material, status, lines } = list;
  const done = status === 'despachado';
  const superseded = dispatch.stage === 'superseded';
  const releasePending = dispatch.stage === 'pending' && !done;
  const mark = canMark && onPick !== undefined;

  const pick = async (next: PickingStatus): Promise<void> => {
    if (!onPick || busy) return;
    setBusy(true);
    setRefusal(undefined);
    try {
      setRefusal(await onPick({
        projectId, material, status: next,
        ...(next === 'despachado' ? { productionReleaseId: dispatch.releaseId } : {}),
      }));
    } finally {
      setBusy(false);
    }
  };

  const planningButton = planning ? (
    <button
      type="button"
      className={`btn ${dispatch.stage === 'preparing' ? 'btn--primary' : 'btn--secondary'} btn--small`}
      onClick={planning.onToggle}
      aria-expanded={planning.expanded}
      data-testid={`purch-release-${projectId}`}
    >
      {dispatch.stage === 'preparing' ? 'Planificar y liberar' : 'Ver reservas y faltantes'}
    </button>
  ) : null;

  return (
    <li
      className={focused ? 'purch-card purch-card--focus' : 'purch-card'}
      data-testid={`purch-project-${projectId}`}
      aria-busy={busy}
    >
      <div className="purch-card__header">
        <div className="purch-card__titles">
          <span className="purch-card__name">{projectName}</span>
          <span className="purch-card__sub">{provenance(dispatch)}</span>
        </div>
        <div className="purch-card__actions">
          <span
            className={`status-badge status-badge--${done ? 'done' : 'open'}`}
            data-testid={`purch-status-${projectId}-${material}`}
          >
            {done
              ? <CheckCircle2 size={12} strokeWidth={1.5} aria-hidden />
              : <CircleDashed size={12} strokeWidth={1.5} aria-hidden />}
            {releasePending
              ? dispatch.unrecorded ? 'Liberada sin despacho registrado' : 'Liberada · falta despachar'
              : PICKING_STATUS_LABELS_ES[status]}
          </span>
          {planningButton}
          {mark ? (
            <button
              type="button"
              className={`btn ${releasePending ? 'btn--primary' : 'btn--secondary'} btn--small`}
              onClick={() => void pick(done ? 'pendiente' : 'despachado')}
              disabled={busy}
              aria-label={`${done ? 'Desmarcar' : 'Marcar despachado'}: ${LIST_NAMES[material]} de ${projectName}`}
              data-testid={`purch-${done ? 'unmark' : 'mark'}-${projectId}-${material}`}
            >
              {done ? null : <PackageCheck size={14} strokeWidth={1.5} aria-hidden />}
              {busy ? 'Registrando…' : done ? 'Desmarcar' : 'Marcar despachado'}
            </button>
          ) : null}
        </div>
      </div>

      {refusal ? (
        <div className="purch-card__blocker" role="alert" data-testid={`purch-refusal-${projectId}-${material}`}>
          <AlertTriangle size={14} strokeWidth={1.5} aria-hidden />
          {refusal}
        </div>
      ) : null}

      {superseded ? (
        <p className="purch-plan__hint">
          Esta lista salió con una planificación anterior a la {provenance(dispatch)}. Desmarcala para devolver
          su material al saldo; después se pueden calcular los materiales de la liberación actual.
        </p>
      ) : null}
      {releasePending && dispatch.unrecorded ? (
        <p className="purch-plan__hint">
          El material se autorizó, pero su salida nunca se descontó del saldo. Al marcarla despachada se descuenta
          ahora. Si ya corregiste el saldo a mano, compensalo con un ajuste en Compras › Stock para no descontar
          dos veces.
        </p>
      ) : null}

      {lines.length > 0 ? (
        <ul className="purch-card__rows">
          {lines.map((line) => {
            const key = `${line.kind}:${line.materialId}`;
            const unit = stockUnitLabel(line.kind, units[key]);
            const balance = stock?.find((row) => row.kind === line.kind && row.materialId === line.materialId)?.quantity;
            const missing = done || balance === undefined ? 0 : Math.max(0, line.quantity - balance);
            return (
              <li key={key} className="purch-row">
                <span className="purch-row__name">{labels[key] ?? line.materialId}</span>
                <div className="purch-row__right">
                  <span className="purch-row__qty">
                    {quantityFormat.format(line.quantity)} {stockUnitPlural(unit, line.quantity)}
                  </span>
                  <span
                    className={`purch-stock-chip purch-stock-chip--${done || balance === undefined ? 'none' : missing > 0 ? 'agotado' : 'ok'}`}
                    data-testid={`purch-stock-chip-${line.kind}-${line.materialId}`}
                  >
                    {balance === undefined ? 'sin registro' : `stock ${quantityFormat.format(balance)}`}
                    {missing > 0 ? ` · falta ${quantityFormat.format(missing)}` : ''}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
      {planning?.expanded ? planning.panel : null}
    </li>
  );
}
