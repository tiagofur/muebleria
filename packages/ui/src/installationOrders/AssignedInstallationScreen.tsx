/**
 * AssignedInstallationScreen — una instalación que otro taller nos encargó
 * (#457): aceptarla o devolverla y, a cargo, cargar visitas, incidencias,
 * pendientes, muebles instalados y conformidad. No muestra precios ni la obra.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { ArrowLeft, Hammer } from 'lucide-react';
import {
  cancelInstallationVisit, closePunchItem, completeInstallationVisit, openPunchItem, reportFieldIssue, scheduleInstallationVisit,
  startInstallationVisit, transitionFieldIssue, type InstallationJob, type Project,
} from '@granete/domain';
import { GraneteApiClient, GraneteApiError, installationJobRequest, type InstallationWork } from '@granete/storage';
import { PageHeader, PageLoading } from '../common';
import { orderError } from '../manufacturingOrders/manufacturingOrders';
import { InstallationJobPanel, type InstallationJobPanelHandlers } from '../production/InstallationJobPanel';
import { INSTALLATION_STEPS, InstallationDialog } from './InstallationDialog';
import { InstallationHistory, InstallationOrderFacts } from './InstallationOrderFacts';
import { INSTALLATION_ORDERS_REFRESH_MS, INSTALLATION_STATUS, installationWorkProject } from './installationOrders';
import '../manufacturingOrders/manufacturingOrders.css';

export interface AssignedInstallationScreenProps {
  readonly baseUrl: string;
  readonly token: string;
  readonly queryKey: QueryKey;
  readonly orderId: string;
  readonly organizationId: string;
  readonly canWork: boolean;
  readonly canSignOff: boolean;
  readonly onBack: () => void;
  /** Las obras que ya tenemos: su instalación se trabaja donde siempre. */
  readonly hasProject: (projectId: string) => boolean;
  readonly onOpenProject: (projectId: string) => void;
}

const UNIT_STATE = { not_ready: { label: 'Todavía no salió', tone: 'neutral' }, ready: { label: 'Para instalar', tone: 'warning' }, installed: { label: 'Instalado', tone: 'done' } } as const;

export function AssignedInstallationScreen({ baseUrl, token, queryKey, orderId, organizationId, canWork, canSignOff, onBack, hasProject, onOpenProject }: AssignedInstallationScreenProps): ReactNode {
  const api = useMemo(() => new GraneteApiClient(baseUrl), [baseUrl]);
  const queryClient = useQueryClient();
  const [open, setOpen] = useState<'accept' | 'decline' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const query = useQuery({
    queryKey: [...queryKey, 'order', orderId],
    queryFn: ({ signal }) => api.getInstallationOrder(token, orderId, signal),
    refetchInterval: INSTALLATION_ORDERS_REFRESH_MS,
  });
  const order = query.data;
  const outside = order !== undefined && !hasProject(order.project_id);
  const workKey = [...queryKey, 'work', orderId];
  const work = useQuery({
    queryKey: workKey,
    queryFn: ({ signal }) => api.getInstallationWork(token, orderId, signal),
    // Hasta que se acepta, el servidor no muestra ni los muebles ni el cliente.
    enabled: canWork && outside && order?.installs === true && order.status === 'accepted',
  });
  const back = <button type="button" className="btn" onClick={onBack}><ArrowLeft size={16} aria-hidden /> Instalaciones</button>;
  const done = (message: string) => { setOpen(null); setNotice(message); void queryClient.invalidateQueries({ queryKey }); };

  if (order === undefined) {
    return (
      <div className="factory-orders" data-testid="assigned-installation">
        <PageHeader title="Instalación" secondaryActions={back} />
        {query.isPending ? <PageLoading label="Cargando la instalación…" /> : (
          <p role="alert" className="factory-order__error">
            {orderError(query.error)}{' '}
            <button type="button" className="btn btn--small" onClick={() => void query.refetch()}>Reintentar</button>
          </p>
        )}
      </div>
    );
  }

  /** Uno por vez: cada cambio manda el trabajo entero y se apoya en el anterior. */
  const save = async (message: string, change: () => Promise<InstallationWork>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      queryClient.setQueryData(workKey, await change());
      setNotice(message);
    } catch (cause) {
      setError(cause instanceof GraneteApiError || !(cause instanceof Error) || cause.name !== 'ValidationError' ? orderError(cause) : cause.message);
      void work.refetch();
    } finally {
      setBusy(false);
    }
  };

  const status = INSTALLATION_STATUS[order.status];
  return (
    <div className="factory-orders" data-testid="assigned-installation">
      <PageHeader title={order.project_name} subtitle={order.assigns ? 'Instalación de tu taller' : `Instalación para ${order.seller.name}`} icon={<Hammer size={20} />} secondaryActions={back}
        contextualControls={<span className={`status-badge status-badge--${status.tone}`}>{order.status === 'assigned' ? 'Falta tu respuesta' : status.label}</span>} />
      {notice ? <p role="status" className="pd-alert">{notice}</p> : null}
      {error ? <p role="alert" className="factory-order__error">{error}</p> : null}
      {query.isError ? <p role="alert" className="factory-order__error">No se pudo actualizar: {orderError(query.error)}</p> : null}
      <section className="factory-orders__item" aria-label="Encargo">
        <InstallationOrderFacts order={order} />
        {work.data && order.status === 'accepted' ? <Site work={work.data} /> : null}
        {order.status === 'assigned' ? <p>Los muebles y los datos del cliente aparecen cuando la aceptás.</p> : null}
        <div className="factory-order__actions">
          {order.actions.includes('accept') ? <button type="button" className="btn btn--primary btn--small" onClick={() => { setNotice(null); setOpen('accept'); }}>Aceptar</button> : null}
          {order.actions.includes('decline') ? <button type="button" className="btn btn--small" onClick={() => { setNotice(null); setOpen('decline'); }}>{INSTALLATION_STEPS.decline.button}</button> : null}
          {!outside && order.status === 'accepted' ? <button type="button" className="btn btn--primary btn--small" onClick={() => onOpenProject(order.project_id)}>Ver visitas y pendientes</button> : null}
        </div>
      </section>
      {work.isPending && work.isFetching ? <PageLoading label="Cargando el trabajo…" /> : null}
      {work.isError ? (
        <p role="alert" className="factory-order__error">
          {orderError(work.error)}{' '}
          <button type="button" className="btn btn--small" onClick={() => void work.refetch()}>Reintentar</button>
        </p>
      ) : null}
      {work.data && order.status === 'accepted' ? (
        <fieldset className="assigned-installation__work" disabled={busy} aria-label="Trabajo de instalación">
          <Units work={work.data} canInstall={canWork}
            onInstall={(ids) => void save(ids.length === 1 ? 'Marcaste un mueble instalado.' : `Marcaste ${ids.length} muebles instalados.`, () => api.installInstallationUnits(token, orderId, { unit_ids: ids }))} />
          <InstallationJobPanel project={installationWorkProject(work.data)} canManage={canWork && !work.data.installation?.closeout?.closed_at} canCloseout={canSignOff} canCloseProject={false}
            handlers={handlers(work.data, save, api, token, orderId)} />
        </fieldset>
      ) : null}
      <section className="factory-orders__item factory-order__history" aria-label="Historial">
        <h3 className="factory-orders__title">Historial</h3>
        <InstallationHistory order={order} />
      </section>
      {open !== null ? (
        <InstallationDialog key={open} api={api} token={token} step={open} order={order} projectId={order.project_id} organizationId={organizationId} factoryMakesIt={false}
          onClose={() => setOpen(null)} onStale={done}
          onDone={() => { if (open === 'decline') { void queryClient.invalidateQueries({ queryKey: [...queryKey, 'assigned'] }); onBack(); } else done(INSTALLATION_STEPS[open].done); }} />
      ) : null}
    </div>
  );
}

function handlers(work: InstallationWork, save: (message: string, change: () => Promise<InstallationWork>) => Promise<void>, api: GraneteApiClient, token: string, orderId: string): InstallationJobPanelHandlers {
  const project = installationWorkProject(work);
  // La regla se revisa acá para contestar enseguida, y otra vez en el servidor.
  const job = (message: string, action: (project: Project) => { readonly job: InstallationJob }) =>
    void save(message, async () => api.saveInstallationWork(token, orderId, installationJobRequest(action(project).job)));
  return {
    onScheduleVisit: (_id, params) => job('Programaste la visita.', (p) => scheduleInstallationVisit(p, params)),
    onStartVisit: (_id, visit) => job('Empezó la visita.', (p) => startInstallationVisit(p, visit, {})),
    onCompleteVisit: (_id, visit, params) => job('Completaste la visita.', (p) => completeInstallationVisit(p, visit, params)),
    onCancelVisit: (_id, visit) => job('Cancelaste la visita.', (p) => cancelInstallationVisit(p, visit, {})),
    onReportIssue: (_id, params) => job('Reportaste la incidencia.', (p) => reportFieldIssue(p, params)),
    onTransitionIssue: (_id, issue, to) => job('Actualizaste la incidencia.', (p) => transitionFieldIssue(p, issue, to, {})),
    onOpenPunch: (_id, params) => job('Abriste el pendiente.', (p) => openPunchItem(p, params)),
    onClosePunch: (_id, punch, params) => job('Cerraste el pendiente.', (p) => closePunchItem(p, punch, params)),
    onCompleteInstallation: () => void save('Completaste la instalación.', () => api.closeoutInstallationWork(token, orderId, { action: 'complete_installation' })),
    onSignOff: (_id, params) => void save('Registraste la conformidad.', () => api.closeoutInstallationWork(token, orderId, { action: 'sign_off', signed_off_by: params.signedOffBy })),
  };
}

function Site({ work }: { readonly work: InstallationWork }): ReactNode {
  if (!work.customer_name && !work.customer_phone && !work.site_address) return null;
  return (
    <dl className="factory-order__facts">
      {work.customer_name ? <div><dt>Cliente</dt><dd>{work.customer_name}</dd></div> : null}
      {work.customer_phone ? <div><dt>Teléfono</dt><dd><a href={`tel:${work.customer_phone}`}>{work.customer_phone}</a></dd></div> : null}
      {work.site_address ? <div><dt>Dirección</dt><dd>{work.site_address}</dd></div> : null}
    </dl>
  );
}

function Units({ work, canInstall, onInstall }: { readonly work: InstallationWork; readonly canInstall: boolean; readonly onInstall: (ids: readonly string[]) => void }): ReactNode {
  const ready = work.units.filter((unit) => unit.state === 'ready');
  return (
    <section className="factory-orders__item" aria-label="Muebles">
      <div className="factory-orders__head">
        <h3 className="factory-orders__title">Muebles</h3>
        {canInstall && ready.length > 1 ? <button type="button" className="btn btn--small" onClick={() => onInstall(ready.map((unit) => unit.id))}>Marcar todos instalados</button> : null}
      </div>
      {work.units.length === 0 ? <p>Todavía no hay muebles: aparecen cuando la obra entra a producción.</p> : null}
      <ul className="factory-orders__list">
        {work.units.map((unit) => (
          <li key={unit.id} className="factory-orders__head">
            <span>{unit.name}{unit.quantity > 1 ? ` · ${unit.quantity} unidades` : ''}</span>
            <span className="factory-order__actions">
              <span className={`status-badge status-badge--${UNIT_STATE[unit.state].tone}`}>{UNIT_STATE[unit.state].label}</span>
              {canInstall && unit.state === 'ready' ? <button type="button" className="btn btn--small" aria-label={`Marcar instalado ${unit.name}`} onClick={() => onInstall([unit.id])}>Marcar instalado</button> : null}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
