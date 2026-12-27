/**
 * Control over the work of the obra's release (#741): suspend, resume and
 * cancel. The server owns the rules and the commitments; this surface shows
 * them and asks for an explicit decision. Nothing here touches the deal, the
 * release or the stock.
 */

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Ban, PauseCircle, Settings2 } from 'lucide-react';
import {
  RELEASE_WORK_REASON_MAX_LENGTH,
  RELEASE_WORK_STATUS_LABELS_ES,
  type ReleaseWorkAction,
  type ReleaseWorkState,
} from '@granete/domain';
import { DropdownMenu } from '../common/DropdownMenu';
import { InlineLoading } from '../common/InlineLoading';
import { Modal } from '../common/Modal';

export type ReleaseWorkCommitmentKind =
  | 'physical_progress'
  | 'materials_authorized'
  | 'reservations'
  | 'dispatched_lists'
  | 'purchase_orders'
  | 'open_activities'
  | 'external_manufacturing';

/** Something the work leaves behind if it is cancelled. */
export type ReleaseWorkCommitmentView = {
  readonly kind: ReleaseWorkCommitmentKind;
  readonly count: number;
  /** False when only the obra, not this release, is proven. */
  readonly releaseLinked: boolean;
};

export type ReleaseWorkDetailView = {
  readonly version: number;
  readonly commitments: readonly ReleaseWorkCommitmentView[];
};

export type ReleaseWorkDecisionInput = {
  readonly action: ReleaseWorkAction;
  readonly reason: string;
  readonly version: number;
  readonly acknowledgeCommitments: boolean;
};

export type ReleaseWorkControls = {
  readonly canSuspend: boolean;
  readonly canCancel: boolean;
  /** Fresh server state, read every time a decision is opened. */
  readonly loadDetail: () => Promise<ReleaseWorkDetailView>;
  /** Rejects with the server's message when the decision does not apply. */
  readonly decide: (input: ReleaseWorkDecisionInput) => Promise<void>;
};

function commitmentText({ kind, count }: ReleaseWorkCommitmentView): string {
  const n = (one: string, many: string): string => `${count} ${count === 1 ? one : many}`;
  switch (kind) {
    case 'physical_progress':
      return n('pieza o mueble con avance de piso', 'piezas o muebles con avance de piso');
    case 'materials_authorized':
      return 'Materiales autorizados para esta obra';
    case 'reservations':
      return n('reserva de material', 'reservas de material');
    case 'dispatched_lists':
      return n('lista ya despachada de Almacén', 'listas ya despachadas de Almacén');
    case 'purchase_orders':
      return n('orden de compra abierta', 'órdenes de compra abiertas');
    case 'open_activities':
      return n('actividad de taller en curso', 'actividades de taller en curso');
    case 'external_manufacturing':
      return 'Fabricación encargada a otro taller: sus listas y actividades no se ven desde acá';
  }
}

const ACTION_COPY: Readonly<
  Record<
    ReleaseWorkAction,
    { readonly title: string; readonly body: string; readonly confirm: string; readonly busy: string }
  >
> = {
  suspend: {
    title: 'Suspender trabajo',
    body: 'El piso, Almacén e Ingeniería no van a poder avanzar esta obra hasta que lo reanudes. Lo ya hecho se conserva y todo se puede seguir consultando.',
    confirm: 'Suspender trabajo',
    busy: 'Suspendiendo…',
  },
  resume: {
    title: 'Reanudar trabajo',
    body: 'El trabajo sigue desde donde quedó. Antes de reanudar se revisa que la liberación, Ingeniería y los materiales sigan vigentes.',
    confirm: 'Reanudar trabajo',
    busy: 'Reanudando…',
  },
  cancel: {
    title: 'Cancelar trabajo',
    body: 'Es definitivo: este trabajo no se puede reanudar. No cancela la venta ni borra lo ya fabricado.',
    confirm: 'Cancelar trabajo',
    busy: 'Cancelando…',
  },
};

function messageOf(err: unknown): string {
  return err instanceof Error && err.message
    ? err.message
    : 'No se pudo completar la acción. Intentá de nuevo.';
}

function ReleaseWorkDecisionModal({
  action,
  releaseNumber,
  controls,
  onClose,
}: {
  readonly action: ReleaseWorkAction;
  readonly releaseNumber: number;
  readonly controls: ReleaseWorkControls;
  readonly onClose: () => void;
}): ReactNode {
  const formId = useId();
  const [detail, setDetail] = useState<ReleaseWorkDetailView | null>(null);
  const [reason, setReason] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The shell rebuilds `controls` on every render; the modal reads the state
  // once per opening (and after a rejection), not on each of them.
  const controlsRef = useRef(controls);
  controlsRef.current = controls;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(async (): Promise<void> => {
    try {
      const next = await controlsRef.current.loadDetail();
      if (!mounted.current) return;
      setDetail(next);
      setAcknowledged(false);
    } catch (err) {
      if (mounted.current) setError((current) => current ?? messageOf(err));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const copy = ACTION_COPY[action];
  const reasonRequired = action !== 'resume';
  const commitments = action === 'cancel' ? (detail?.commitments ?? []) : [];
  // The server refuses to cancel while material is reserved (#741): only
  // dispatching its list frees it, and a cancelled work dispatches nothing.
  const reserved = commitments.some(({ kind }) => kind === 'reservations');
  const blocksNewRelease = commitments.some(
    ({ kind }) =>
      kind === 'physical_progress' || kind === 'materials_authorized' || kind === 'dispatched_lists',
  );
  const ready =
    detail !== null &&
    !reserved &&
    !busy &&
    (!reasonRequired || reason.trim() !== '') &&
    (commitments.length === 0 || acknowledged);

  const close = (): void => {
    if (!busy) onClose();
  };
  const submit = async (): Promise<void> => {
    if (!ready || !detail) return;
    setBusy(true);
    setError(null);
    try {
      await controls.decide({
        action,
        reason: reason.trim(),
        version: detail.version,
        acknowledgeCommitments: commitments.length > 0 && acknowledged,
      });
      if (mounted.current) onClose();
    } catch (err) {
      if (!mounted.current) return;
      setError(messageOf(err));
      setBusy(false);
      // Somebody may have decided or advanced meanwhile: show what is true
      // now and let the person confirm again.
      void load();
    }
  };

  return (
    <Modal
      open
      onClose={close}
      title={copy.title}
      size="sm"
      dataTestId="release-work-modal"
      footer={
        <>
          <button type="button" className="btn" onClick={close} disabled={busy}>
            Volver
          </button>
          <button
            type="submit"
            form={formId}
            className={`btn ${action === 'cancel' ? 'btn--danger' : 'btn--primary'}`}
            disabled={!ready}
            data-testid="release-work-confirm"
          >
            {busy ? copy.busy : copy.confirm}
          </button>
        </>
      }
    >
      <form
        id={formId}
        className="release-work-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <p>
          <strong>Liberación #{releaseNumber}.</strong> {copy.body}
        </p>
        {detail === null && error === null ? <InlineLoading label="Consultando el trabajo…" /> : null}
        {commitments.length > 0 ? (
          <div className="alert alert--warning" data-testid="release-work-commitments">
            <div className="release-work-form__commitments">
              <strong>Queda pendiente de resolver:</strong>
              <ul>
                {commitments.map((commitment) => (
                  <li key={commitment.kind} data-testid={`release-work-commitment-${commitment.kind}`}>
                    {commitmentText(commitment)}
                    {commitment.releaseLinked ? '' : ' (de la obra; no consta de qué liberación)'}
                  </li>
                ))}
              </ul>
              <p>Cancelar no devuelve material ni anula compras: cada cosa se resuelve en su pantalla.</p>
              {blocksNewRelease ? (
                <p data-testid="release-work-progress-warning">
                  Con piezas avanzadas o materiales ya autorizados, una liberación nueva de esta obra tampoco va a poder generar las suyas.
                  Si pensás seguir fabricándola, suspendé en lugar de cancelar.
                </p>
              ) : null}
            </div>
          </div>
        ) : null}
        {reserved ? (
          <div className="alert alert--danger" data-testid="release-work-reservations">
            <span>
              No se puede cancelar con material reservado: quedaría bloqueado para siempre. En Almacén, marcá
              despachadas sus listas y desmarcalas para devolverlo al stock. Si no, suspendé el trabajo.
            </span>
          </div>
        ) : null}
        <div className="catalog-form__field">
          <label htmlFor={`${formId}-reason`}>{reasonRequired ? 'Motivo' : 'Nota (opcional)'}</label>
          <textarea
            id={`${formId}-reason`}
            rows={3}
            value={reason}
            maxLength={RELEASE_WORK_REASON_MAX_LENGTH}
            required={reasonRequired}
            disabled={busy}
            onChange={(event) => setReason(event.target.value)}
            data-testid="release-work-reason"
          />
        </div>
        {commitments.length > 0 && !reserved ? (
          <label className="release-work-form__ack">
            <input
              type="checkbox"
              checked={acknowledged}
              disabled={busy}
              onChange={(event) => setAcknowledged(event.target.checked)}
              data-testid="release-work-acknowledge"
            />
            Entiendo que estos pendientes no se resuelven solos.
          </label>
        ) : null}
        {error ? (
          <div className="alert alert--danger" role="alert" data-testid="release-work-error">
            {error}
          </div>
        ) : null}
      </form>
    </Modal>
  );
}

function decidedLine(work: ReleaseWorkState): string | null {
  const decision = work.lastDecision;
  if (!decision) return null;
  const at = new Date(decision.decidedAt);
  const when = Number.isNaN(at.getTime())
    ? ''
    : new Intl.DateTimeFormat('es-AR', { dateStyle: 'medium', timeStyle: 'short' }).format(at);
  return [decision.decidedByName, when].filter(Boolean).join(' · ') || null;
}

/** Banner of a stopped work: what happened, why, who, and the way out. */
export function ReleaseWorkBanner({
  work,
  superseded = false,
  controls,
}: {
  readonly work: ReleaseWorkState;
  /** A newer release is the authority: the server will not resume this work. */
  readonly superseded?: boolean;
  readonly controls?: ReleaseWorkControls;
}): ReactNode {
  const [resuming, setResuming] = useState(false);
  if (work.status === 'active') return null;
  const suspended = work.status === 'suspended';
  const decided = decidedLine(work);
  return (
    <aside className="prod-hub__stale-warning" role="status" aria-live="polite" data-testid="prod-release-work">
      <strong>
        {RELEASE_WORK_STATUS_LABELS_ES[work.status]} · Liberación #{work.releaseNumber}
      </strong>
      {work.lastDecision?.reason ? (
        <p className="prod-hub__continuity-detail" data-testid="prod-release-work-reason">
          Motivo: {work.lastDecision.reason}
        </p>
      ) : null}
      {decided ? <p className="prod-hub__continuity-detail">{decided}</p> : null}
      <p className="prod-hub__continuity-detail">
        {suspended && superseded
          ? 'Este trabajo no se puede reanudar: hay una liberación más nueva. Lo ya hecho se conserva y nada se reemplaza solo.'
          : suspended
          ? 'No se puede avanzar la obra hasta reanudar. Lo ya hecho se conserva.'
          : 'Este trabajo ya no admite avances. Lo ya hecho se conserva como historial y la venta no se canceló.'}
      </p>
      {suspended && !superseded && controls?.canSuspend ? (
        <div className="prod-hub__continuity-actions">
          <button
            type="button"
            className="btn btn--primary btn--small prod-hub__continuity-action"
            onClick={() => setResuming(true)}
            data-testid="prod-release-work-resume"
          >
            Reanudar trabajo
          </button>
        </div>
      ) : null}
      {resuming && controls ? (
        <ReleaseWorkDecisionModal
          action="resume"
          releaseNumber={work.releaseNumber}
          controls={controls}
          onClose={() => setResuming(false)}
        />
      ) : null}
    </aside>
  );
}

/** Secondary menu of the order header with the decisions that apply now. */
export function ReleaseWorkMenu({
  work,
  controls,
}: {
  readonly work: ReleaseWorkState;
  readonly controls: ReleaseWorkControls;
}): ReactNode {
  const [action, setAction] = useState<ReleaseWorkAction | null>(null);
  const items = [
    ...(work.status === 'active' && controls.canSuspend
      ? [
          {
            id: 'suspend',
            label: 'Suspender trabajo',
            hint: 'Se puede reanudar después',
            icon: <PauseCircle size={16} strokeWidth={1.5} aria-hidden />,
            onSelect: () => setAction('suspend'),
            testId: 'prod-release-work-suspend',
          },
        ]
      : []),
    ...(work.status !== 'cancelled' && controls.canCancel
      ? [
          {
            id: 'cancel',
            label: 'Cancelar trabajo',
            hint: 'Definitivo; no cancela la venta',
            icon: <Ban size={16} strokeWidth={1.5} aria-hidden />,
            onSelect: () => setAction('cancel'),
            testId: 'prod-release-work-cancel',
          },
        ]
      : []),
  ];
  return (
    <>
      {items.length > 0 ? (
        <DropdownMenu
          ariaLabel="Control del trabajo"
          triggerLabel="Control del trabajo"
          triggerIcon={<Settings2 size={16} strokeWidth={1.5} aria-hidden />}
          triggerClassName="btn btn--ghost"
          triggerTestId="prod-release-work-menu"
          sections={[{ id: 'main', items }]}
        />
      ) : null}
      {action ? (
        <ReleaseWorkDecisionModal
          action={action}
          releaseNumber={work.releaseNumber}
          controls={controls}
          onClose={() => setAction(null)}
        />
      ) : null}
    </>
  );
}
