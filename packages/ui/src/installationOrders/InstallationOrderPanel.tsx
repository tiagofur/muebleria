/**
 * InstallationOrderPanel — quién instala una obra que vendimos (#457), al lado de
 * la cotización. Deja encargarla, cambiarla, agendarla o cancelarla; qué se puede
 * hacer lo dice el servidor.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { Hammer } from 'lucide-react';
import { GraneteApiClient, type InstallationOrder } from '@granete/storage';
import { INSTALLATION_STEPS, InstallationDialog, useInstallationPartners, type InstallationStep } from './InstallationDialog';
import { InstallationHistory, InstallationOrderFacts } from './InstallationOrderFacts';
import { INSTALLATION_ORDERS_REFRESH_MS, INSTALLATION_STATUS } from './installationOrders';
import '../manufacturingOrders/manufacturingOrders.css';

export interface InstallationOrderPanelProps {
  readonly baseUrl: string;
  readonly token: string;
  readonly projectId: string;
  readonly organizationId: string;
  /** La obra la fabrica otro taller. */
  readonly factoryMakesIt: boolean;
  /** El cliente ya aceptó una cotización. */
  readonly sold: boolean;
  readonly queryKey: QueryKey;
}

export function InstallationOrderPanel({ baseUrl, token, projectId, organizationId, factoryMakesIt, sold, queryKey }: InstallationOrderPanelProps): ReactNode {
  const api = useMemo(() => new GraneteApiClient(baseUrl), [baseUrl]);
  const queryClient = useQueryClient();
  const [open, setOpen] = useState<InstallationStep | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const latest = useQuery({
    queryKey: [...queryKey, 'project', projectId],
    queryFn: async ({ signal }): Promise<InstallationOrder | null> => {
      const [last] = (await api.listInstallationOrdersPage(token, { side: 'assigner', project_id: projectId, limit: 1 }, signal)).items;
      return last ? api.getInstallationOrder(token, last.id, signal) : null;
    },
    refetchInterval: INSTALLATION_ORDERS_REFRESH_MS,
  });
  const order = latest.data ?? null;
  const partners = useInstallationPartners(api, token, organizationId, !factoryMakesIt && order === null && latest.isSuccess);
  // El taller que vende, fabrica e instala lo suyo no tiene nada que elegir.
  if (order === null && !factoryMakesIt && (partners.data ?? []).length === 0) return null;

  const done = (message: string) => { setOpen(null); setNotice(message); void queryClient.invalidateQueries({ queryKey }); };
  const free = latest.isSuccess && (order === null || order.status === 'cancelled');
  const actions = order?.actions ?? [];
  const status = order ? INSTALLATION_STATUS[order.status] : null;
  const labels = { assign: order?.status === 'planning' ? 'Elegir quién instala' : 'Cambiar quién instala', plan: 'Fecha y alcance', cancel: 'Cancelar instalación' } as const;

  return (
    <section className="pd-card pr-panel" data-testid="installation-order-panel" aria-labelledby="installation-order-title">
      <div className="pd-card__header">
        <div className="pd-card__title">
          <Hammer size={18} aria-hidden />
          <h3 id="installation-order-title">Quién instala</h3>
        </div>
        {latest.isSuccess ? <span className={`status-badge status-badge--${status?.tone ?? 'neutral'}`}>{status?.label ?? 'Sin elegir'}</span> : null}
      </div>
      {notice ? <p role="status" className="pr-panel__hint">{notice}</p> : null}
      {latest.isPending ? <p className="pr-panel__hint">Cargando la instalación…</p> : null}
      {latest.isError ? (
        <p role="alert" className="factory-order__error">
          No se pudo cargar quién instala.{' '}
          <button type="button" className="btn btn--ghost btn--small" onClick={() => void latest.refetch()}>Reintentar</button>
        </p>
      ) : null}
      {order ? (
        <>
          <InstallationOrderFacts order={order} />
          <details className="factory-order__history">
            <summary>Ver historial</summary>
            <InstallationHistory order={order} />
          </details>
        </>
      ) : null}
      {free ? (
        <p className="pr-panel__hint">
          {!sold ? 'Vas a poder elegir quién instala cuando el cliente acepte la cotización.'
            : factoryMakesIt ? 'Si no elegís a nadie, instala la fábrica. Podés elegir cuando acepte tu pedido.' : 'Si no elegís a nadie, instalamos nosotros.'}
        </p>
      ) : null}
      <div className="factory-order__actions">
        {free && sold ? <button type="button" className="btn btn--primary btn--small" onClick={() => setOpen('create')}>Elegir quién instala</button> : null}
        {(['assign', 'plan', 'cancel'] as const).filter((action) => actions.includes(action)).map((action) => (
          <button key={action} type="button" className={`btn btn--small${action === 'assign' && order?.status === 'planning' ? ' btn--primary' : ''}`}
            onClick={() => { setNotice(null); setOpen(action); }}>{labels[action]}</button>
        ))}
      </div>
      {open !== null ? (
        <InstallationDialog key={open} api={api} token={token} step={open} order={open === 'create' ? null : order} projectId={projectId} organizationId={organizationId}
          factoryMakesIt={factoryMakesIt} onClose={() => setOpen(null)} onStale={done} onDone={() => done(INSTALLATION_STEPS[open].done)} />
      ) : null}
    </section>
  );
}
