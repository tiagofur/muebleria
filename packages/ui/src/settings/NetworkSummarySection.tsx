/**
 * Resumen de la red de ventas (#459): qué espera algo de la fábrica y cómo
 * vienen los pedidos de sus tiendas. Los números los cuenta el servidor; lo que
 * no se sabe se dice, no se muestra como cero.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ChartColumn } from 'lucide-react';
import { GraneteApiClient, type SalesNetworkAmount, type SalesNetworkFigures, type SalesNetworkPartner, type SalesNetworkPartnerStatus, type SalesNetworkReadModel } from '@granete/storage';
import { EmptyState, InlineLoading, formatMoneyDisplay } from '../common';
import './catalogPublications.css';
import './networkSummary.css';

export type NetworkSummarySectionProps = {
  readonly baseUrl: string;
  readonly token: string;
  /** Cambia cuando otra parte de la pantalla movió algo de la red. */
  readonly refreshKey?: number;
  readonly onOpenOrders?: () => void;
  /** Abre los pasos que le faltan a una tienda para cotizar. */
  readonly onShowSteps?: (storeId: string) => void;
};

const STATUS: Record<SalesNetworkPartnerStatus, { readonly label: string; readonly tone: string }> = {
  invited: { label: 'Invitada', tone: 'info' },
  active: { label: 'Activa', tone: 'success' },
  suspended: { label: 'Suspendida', tone: 'warning' },
  expired: { label: 'Vínculo vencido', tone: 'warning' },
  terminated: { label: 'Vínculo terminado', tone: 'neutral' },
};

const count = (value: number, one: string, many: string) => `${value} ${value === 1 ? one : many}`;

function duration(hours: number): string {
  if (hours < 1) return 'menos de 1 hora';
  if (hours < 48) return count(Math.round(hours), 'hora', 'horas');
  return count(Math.round(hours / 24), 'día', 'días');
}

const money = (amount: SalesNetworkAmount) => `${formatMoneyDisplay(amount.total, { currency: amount.currency })}${amount.tax_included ? ' con impuestos' : ' más impuestos'}`;

/** Sin permiso para ver precios de compra el servidor no manda ni el total ni lo que le falta. */
function accepted(figures: SalesNetworkFigures): string | null {
  if (figures.orders_without_total === undefined) return null;
  const parts = (figures.amounts ?? []).map(money);
  if (figures.orders_without_total > 0) parts.push(count(figures.orders_without_total, 'pedido sin total', 'pedidos sin total'));
  return parts.length > 0 ? parts.join(' · ') : 'Ninguno todavía';
}

function decided(figures: SalesNetworkFigures): string {
  const total = figures.accepted + figures.rejected;
  return total === 0 ? 'Ninguno decidido todavía' : `${figures.accepted} de ${total} (${Math.round((figures.accepted / total) * 100)} %)`;
}

export function NetworkSummarySection({ baseUrl, token, refreshKey = 0, onOpenOrders, onShowSteps }: NetworkSummarySectionProps): ReactNode {
  const api = useMemo(() => new GraneteApiClient(baseUrl), [baseUrl]);
  const [network, setNetwork] = useState<SalesNetworkReadModel | null>(null);
  const [loadError, setLoadError] = useState(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const next = await api.getSalesNetwork(token, signal);
      if (signal?.aborted) return;
      setNetwork(next);
      setLoadError(false);
    } catch {
      if (!signal?.aborted) setLoadError(true);
    }
  }, [api, token]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    // Las tiendas mandan pedidos mientras la pantalla está abierta.
    const onFocus = () => void load(controller.signal);
    window.addEventListener('focus', onFocus);
    return () => {
      controller.abort();
      window.removeEventListener('focus', onFocus);
    };
  }, [load, refreshKey]);

  if (!loadError && network !== null && network.partners.length === 0) return null;
  const totals = network?.totals;
  const value = totals ? accepted(totals) : null;

  return (
    <section className="catalog-publications network-summary" aria-labelledby="network-summary-title" data-testid="network-summary">
      <header>
        <h2 id="network-summary-title" className="catalog-publications__title"><ChartColumn size={16} aria-hidden /> Resumen de la red</h2>
        <p className="settings-hint">Los pedidos que te mandan tus tiendas y lo que espera algo de vos.</p>
      </header>
      {loadError ? (
        // No se muestran números viejos como si fueran los de ahora.
        <EmptyState title="No se pudo cargar el resumen de la red" description="Revisá tu conexión y volvé a intentar." actionLabel="Reintentar" onAction={() => void load()} />
      ) : network === null || totals === undefined ? (
        <InlineLoading label="Cargando resumen…" />
      ) : (
        <>
          <h3 className="network-summary__heading">Ahora</h3>
          <dl className="network-summary__now">
            <Figure label="Esperan tu respuesta" value={totals.needs_answer} alert
              note={totals.oldest_unanswered_at ? `El más viejo, hace ${duration((Date.parse(network.as_of) - Date.parse(totals.oldest_unanswered_at)) / 3_600_000)}` : null} />
            <Figure label="Falta ponerles fecha" value={totals.needs_date} alert />
            <Figure label="Atrasados" value={totals.late} alert note={totals.late > 0 ? 'Pasó la fecha comprometida' : null} />
            <Figure label="Esperan a la tienda" value={totals.waits_store} />
            <Figure label="En marcha" value={totals.underway} />
          </dl>
          {onOpenOrders ? (
            <div><button type="button" className="btn btn--secondary btn--small" onClick={onOpenOrders}>Ver los pedidos</button></div>
          ) : null}
          <h3 className="network-summary__heading">Recibidos en los últimos {network.period_days} días</h3>
          <dl className="network-summary__period">
            <Row label="Pedidos">
              {totals.received === 0 ? 'Ninguno' : [
                String(totals.received),
                totals.pending > 0 ? count(totals.pending, 'sin resolver', 'sin resolver') : null,
                totals.cancelled > 0 ? count(totals.cancelled, 'cancelado', 'cancelados') : null,
              ].filter(Boolean).join(' · ')}
            </Row>
            <Row label="Aceptados">{decided(totals)}</Row>
            {value !== null ? <Row label="Valor de los aceptados">{value}</Row> : null}
            <Row label="Tu respuesta tarda en promedio">{totals.average_answer_hours === undefined ? 'Sin datos: no respondiste pedidos en este tiempo' : duration(totals.average_answer_hours)}</Row>
          </dl>
          {totals.installations_unassigned + totals.installations_unanswered + totals.installations_scheduled > 0 ? (
            <p className="catalog-publications__line"><strong>Instalaciones:</strong> {installations(totals)}.</p>
          ) : null}
          <details>
            <summary>Ver por tienda ({network.partners.length})</summary>
            <ul className="catalog-publications__list network-summary__stores">
              {network.partners.map((partner) => <Partner key={partner.store.id} partner={partner} onShowSteps={onShowSteps} />)}
            </ul>
          </details>
        </>
      )}
    </section>
  );
}

const installations = (figures: SalesNetworkFigures) => [
  figures.installations_scheduled > 0 ? count(figures.installations_scheduled, 'agendada', 'agendadas') : null,
  figures.installations_unanswered > 0 ? count(figures.installations_unanswered, 'espera al instalador', 'esperan al instalador') : null,
  figures.installations_unassigned > 0 ? count(figures.installations_unassigned, 'sin instalador', 'sin instalador') : null,
].filter(Boolean).join(' · ');

function Figure({ label, value, note = null, alert = false }: { readonly label: string; readonly value: number; readonly note?: string | null; readonly alert?: boolean }): ReactNode {
  return (
    <div className={alert && value > 0 ? 'network-summary__figure network-summary__figure--alert' : 'network-summary__figure'}>
      <dt>{label}</dt>
      <dd>{value}{note ? <span className="settings-hint">{note}</span> : null}</dd>
    </div>
  );
}

function Row({ label, children }: { readonly label: string; readonly children: ReactNode }): ReactNode {
  return <div><dt>{label}</dt><dd>{children}</dd></div>;
}

function Partner({ partner, onShowSteps }: { readonly partner: SalesNetworkPartner; readonly onShowSteps: ((storeId: string) => void) | undefined }): ReactNode {
  const { figures } = partner;
  const open = partner.status !== 'terminated';
  const now = [
    figures.needs_answer > 0 ? count(figures.needs_answer, 'espera tu respuesta', 'esperan tu respuesta') : null,
    figures.needs_date > 0 ? `${figures.needs_date} sin fecha` : null,
    figures.late > 0 ? count(figures.late, 'atrasado', 'atrasados') : null,
    figures.waits_store > 0 ? count(figures.waits_store, 'espera a la tienda', 'esperan a la tienda') : null,
    figures.underway > 0 ? `${figures.underway} en marcha` : null,
  ].filter(Boolean);
  const value = accepted(figures);
  return (
    <li className="catalog-publication" aria-label={`Resumen de ${partner.store.name}`}>
      <div className="catalog-publication__head">
        <strong>{partner.store.name}</strong>
        <span className={`status-badge status-badge--${STATUS[partner.status].tone}`}>{STATUS[partner.status].label}</span>
      </div>
      <p className="catalog-publications__line"><strong>Pedidos ahora:</strong> {now.length > 0 ? now.join(' · ') : 'ninguno abierto'}</p>
      <p className="catalog-publications__line">
        <strong>En el período:</strong> {figures.received === 0 ? 'ninguno recibido' : `${count(figures.received, 'recibido', 'recibidos')}, ${count(figures.accepted, 'aceptado', 'aceptados')}`}
        {value !== null && figures.accepted > 0 ? ` · ${value}` : ''}
      </p>
      {figures.installations_unassigned + figures.installations_unanswered + figures.installations_scheduled > 0 ? (
        <p className="catalog-publications__line"><strong>Instalaciones:</strong> {installations(figures)}</p>
      ) : null}
      {open ? (
        <p className="catalog-publications__line">
          <strong>Catálogo:</strong> {partner.catalog_version === undefined ? 'todavía no lo usa' : `usa la versión ${partner.catalog_version}${partner.catalog_behind ? ', y hay una más nueva' : ''}`}
        </p>
      ) : null}
      {figures.last_activity_at ? (
        <p className="catalog-publications__line"><strong>Último movimiento:</strong> {new Date(figures.last_activity_at).toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric' })}</p>
      ) : null}
      {open && !partner.ready && onShowSteps ? (
        <div>
          <button type="button" className="btn btn--secondary btn--small" aria-label={`Ver qué le falta a ${partner.store.name} para cotizar`} onClick={() => onShowSteps(partner.store.id)}>
            Ver qué le falta para cotizar
          </button>
        </div>
      ) : null}
    </li>
  );
}
