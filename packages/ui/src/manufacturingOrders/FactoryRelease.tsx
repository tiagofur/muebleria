/**
 * FactoryRelease — la fábrica libera a producción la obra de una tienda (#456),
 * desde el pedido que aceptó. Libera el diseño que aprobó la tienda con las
 * recetas de la fábrica; decide el servidor.
 */
import { useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { useQuery, type QueryKey } from '@tanstack/react-query';
import { GraneteApiClient, GraneteApiError, type Design, type DesignRevision, type ManufacturingOrder } from '@granete/storage';
import { Modal, submitBusyLabel } from '../common';
import { MANUFACTURING_ORDERS_REFRESH_MS, orderDay, orderError } from './manufacturingOrders';

export interface FactoryReleaseProps {
  readonly baseUrl: string;
  readonly token: string;
  readonly queryKey: QueryKey;
  readonly order: ManufacturingOrder;
  /** Quien no libera igual ve si la obra está liberada. */
  readonly canRelease: boolean;
  readonly onOpenEngineering: (projectId: string, releaseId: string) => void;
  readonly onReleased: (message: string) => void;
}

interface Candidate {
  readonly design: Design;
  readonly revision: DesignRevision;
}

const RELEASABLE: readonly ManufacturingOrder['status'][] = ['accepted', 'scheduled', 'in_production'];

/** La última revisión aprobada de cada diseño. */
async function approvedDesigns(api: GraneteApiClient, token: string, projectId: string, signal: AbortSignal): Promise<readonly Candidate[]> {
  const designs = (await api.listProjectDesigns(token, projectId, signal)).filter((design) => design.status !== 'archived');
  const revisions = await Promise.all(designs.map((design) => api.listDesignRevisions(token, design.id, signal)));
  return designs.flatMap((design, index) => {
    const approved = revisions[index]!.filter((revision) => revision.status === 'approved').sort((a, b) => b.revision_number - a.revision_number)[0];
    return approved ? [{ design, revision: approved }] : [];
  });
}

const designLabel = ({ design, revision }: Candidate): string => `${design.name}, revisión ${revision.revision_number}`;

export function FactoryRelease({ baseUrl, token, queryKey, order, canRelease, onOpenEngineering, onReleased }: FactoryReleaseProps): ReactNode {
  const api = useMemo(() => new GraneteApiClient(baseUrl), [baseUrl]);
  const [open, setOpen] = useState(false);
  const query = useQuery({
    queryKey: [...queryKey, 'release', order.project_id],
    queryFn: async ({ signal }) => {
      const [releases, designs] = await Promise.all([api.listProjectProductionReleases(token, order.project_id, signal), approvedDesigns(api, token, order.project_id, signal)]);
      return { releases: [...releases].sort((a, b) => b.release_number - a.release_number), designs };
    },
    refetchInterval: MANUFACTURING_ORDERS_REFRESH_MS,
  });

  if (query.data === undefined) {
    return (
      <section className="factory-orders__item" aria-label="Liberación a producción">
        <h3 className="factory-orders__title">Liberación a producción</h3>
        {query.isPending ? <p aria-busy="true">Cargando…</p> : (
          <p role="alert" className="factory-order__error">
            {orderError(query.error)}{' '}
            <button type="button" className="btn btn--small" onClick={() => void query.refetch()}>Reintentar</button>
          </p>
        )}
      </section>
    );
  }

  const { releases, designs } = query.data;
  const mine = releases.filter((release) => release.organization_id === order.factory.id && release.status === 'active');
  const byStore = releases.some((release) => release.organization_id === order.store.id);
  const pending = designs.filter(({ revision }) => !mine.some((release) => release.design_revision_id === revision.id && release.quote_revision_id === order.current.quote_revision_id));
  const releasable = RELEASABLE.includes(order.status);

  return (
    <section className="factory-orders__item" aria-label="Liberación a producción">
      <h3 className="factory-orders__title">Liberación a producción</h3>
      {query.isError ? <p role="alert" className="factory-order__error">No se pudo actualizar: {orderError(query.error)}</p> : null}
      {mine.map((release) => (
        <div key={release.id} className="factory-orders__head">
          <p>Liberación {release.release_number}, del {orderDay(release.released_at)}, con la revisión {release.design_revision_number} del diseño.</p>
          <button type="button" className="btn btn--small" onClick={() => onOpenEngineering(order.project_id, release.id)}>Ver en Ingeniería</button>
        </div>
      ))}
      {byStore ? <p>La tienda también liberó esta obra por su cuenta. Lo que se fabrica es lo que liberás vos.</p> : null}
      {releasable && designs.length === 0 ? <p>Falta que la tienda publique y apruebe el diseño de la obra.</p> : null}
      {releasable && pending.length > 0 ? (
        <>
          <p>{mine.length > 0 ? 'La tienda aprobó otra revisión del diseño y todavía no está liberada.' : 'La tienda ya aprobó el diseño. Se libera con tus recetas y tus materiales.'}</p>
          {canRelease ? (
            <div className="factory-order__actions">
              <button type="button" className={`btn btn--small${order.status === 'accepted' ? '' : ' btn--primary'}`} onClick={() => setOpen(true)}>
                Liberar a producción
              </button>
            </div>
          ) : <p>La liberan administración, gerencia de producción o ingeniería.</p>}
        </>
      ) : null}
      {!releasable && mine.length === 0 ? <p>La obra no se liberó desde este pedido.</p> : null}
      {open ? (
        <ReleaseDialog api={api} token={token} order={order} designs={pending} again={mine.length > 0} onClose={() => setOpen(false)}
          onDone={(message) => {
            setOpen(false);
            onReleased(message);
          }} />
      ) : null}
    </section>
  );
}

/** Los motivos que dio el servidor, con el nombre del mueble cuando se sabe. */
function blockers(error: unknown, order: ManufacturingOrder): readonly string[] {
  if (!(error instanceof GraneteApiError)) return [];
  const name = (id: unknown) => order.current.items.find((item) => item.furniture_instance_id === id)?.product_name ?? 'Un mueble';
  const { details } = error.payload;
  if (typeof details['reason'] === 'string') return [`${name(details['furnitureInstanceId'])}: ${details['reason']}`];
  const issues: unknown = details['issues'];
  if (!Array.isArray(issues)) return [];
  return [...new Set(issues.map((issue: { furnitureInstanceId?: string; message?: string }) => `${name(issue.furnitureInstanceId)}: ${issue.message ?? 'no se puede fabricar así'}`))];
}

function ReleaseDialog({ api, token, order, designs, again, onClose, onDone }: {
  readonly api: GraneteApiClient;
  readonly token: string;
  readonly order: ManufacturingOrder;
  readonly designs: readonly Candidate[];
  readonly again: boolean;
  readonly onClose: () => void;
  readonly onDone: (message: string) => void;
}): ReactNode {
  const [revisionId, setRevisionId] = useState(designs.length === 1 ? designs[0]!.revision.id : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const reasons = blockers(error, order);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || revisionId === '') return;
    setBusy(true);
    setError(null);
    try {
      const release = await api.createProductionRelease(token, order.project_id, { design_revision_id: revisionId, quote_revision_id: order.current.quote_revision_id });
      onDone(`Liberaste la obra a producción. Es la liberación ${release.release_number}.`);
    } catch (cause) {
      setError(cause);
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={() => { if (!busy) onClose(); }} title="Liberar a producción" dataTestId="factory-release-dialog">
      <form className="factory-order-form" onSubmit={(event) => void submit(event)}>
        <p><strong>{order.project_name}</strong>, de {order.store.name}. Queda fija la foto de lo que se fabrica, con tus recetas de hoy, y la obra pasa a Ingeniería. No se puede deshacer.</p>
        {again ? <p>Ya hay una liberación anterior. Queda en el historial, y esta es otra.</p> : null}
        {designs.length === 1 ? <p>Diseño: {designLabel(designs[0]!)}.</p> : (
          <div className="catalog-form__field">
            <label htmlFor="factory-release-design">Diseño</label>
            <select id="factory-release-design" className="input" required value={revisionId} disabled={busy} onChange={(event) => setRevisionId(event.target.value)}>
              <option value="">Elegí uno</option>
              {designs.map((candidate) => <option key={candidate.revision.id} value={candidate.revision.id}>{designLabel(candidate)}</option>)}
            </select>
          </div>
        )}
        {error !== null ? (
          <div role="alert" className="factory-order__error">
            <p>{orderError(error)}</p>
            {reasons.length > 0 ? <ul>{reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul> : null}
          </div>
        ) : null}
        <div className="factory-order-form__buttons">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Volver</button>
          <button type="submit" className="btn btn--primary" disabled={busy || revisionId === ''}>{submitBusyLabel(busy, 'Liberar a producción', 'Liberando…')}</button>
        </div>
      </form>
    </Modal>
  );
}
