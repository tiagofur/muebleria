/**
 * Obras que las tiendas vendieron o liberaron sin mandar un pedido (#456), también
 * las de antes de que hubiera pedidos. Dice lo que está registrado; no crea nada.
 */
import { useMemo, type ReactNode } from 'react';
import { useInfiniteQuery, type QueryKey } from '@tanstack/react-query';
import { Inbox } from 'lucide-react';
import { GraneteApiClient, type ProjectWithoutOrder } from '@granete/storage';
import { EmptyState, PageLoading } from '../common';
import { orderError } from './manufacturingOrders';

const day = (value: string): string => new Date(value).toLocaleDateString('es');

const EVIDENCE: Record<ProjectWithoutOrder['evidence'], { readonly label: string; readonly tone: string; readonly missing: string }> = {
  released: { label: 'En producción', tone: 'info', missing: 'Se liberó sin pedido y sigue su curso.' },
  ready_to_send: { label: 'Vendida', tone: 'warning', missing: 'Falta que la tienda te mande el pedido.' },
  quote_without_catalog: { label: 'Vendida', tone: 'warning', missing: 'La cotización no usa tu catálogo publicado: para mandarte el pedido, la tienda tiene que cotizarla de nuevo.' },
  sold_without_quote: { label: 'Vendida', tone: 'warning', missing: 'Está marcada como vendida y no tiene una cotización aceptada.' },
};

export function ProjectsWithoutOrder({ baseUrl, token, queryKey }: {
  readonly baseUrl: string;
  readonly token: string;
  readonly queryKey: QueryKey;
}): ReactNode {
  const api = useMemo(() => new GraneteApiClient(baseUrl), [baseUrl]);
  const projects = useInfiniteQuery({
    queryKey: [...queryKey, 'missing'],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => api.listProjectsWithoutOrderPage(token, { cursor: pageParam }, signal),
    getNextPageParam: (page) => page.next_cursor ?? null,
  });
  const items = projects.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <>
      <p className="settings-hint">Obras que las tiendas vendieron o liberaron sin mandarte un pedido. Es un informe: no crea pedidos ni frena nada.</p>
      {projects.isPending ? <PageLoading label="Cargando obras…" /> : null}
      {projects.isError ? (
        <p role="alert" className="factory-order__error">
          {orderError(projects.error)}{' '}
          <button type="button" className="btn btn--small" onClick={() => void projects.refetch()}>Reintentar</button>
        </p>
      ) : null}
      {projects.isSuccess && items.length === 0 ? (
        <EmptyState icon={Inbox} title="Ninguna obra sin pedido" description="Todo lo que vendieron tus tiendas tiene su pedido." />
      ) : null}
      {items.length > 0 ? (
        <ul className="factory-orders__list">
          {items.map((project) => {
            const evidence = EVIDENCE[project.evidence];
            return (
              <li key={project.project_id} className="factory-orders__item" aria-label={`Obra ${project.project_name}`}>
                <div className="factory-orders__head">
                  <strong>{project.project_name}</strong>
                  <span className={`status-badge status-badge--${evidence.tone}`}>{evidence.label}</span>
                </div>
                <p>
                  {project.store.name} · creada el {day(project.created_at)}
                  {project.quote_revision_number !== undefined ? ` · Q${project.quote_revision_number} aceptada` : ''}
                </p>
                <p>{project.released_at ? `Liberada a producción el ${day(project.released_at)}. ` : ''}{evidence.missing}</p>
              </li>
            );
          })}
        </ul>
      ) : null}
      {projects.hasNextPage ? (
        <button type="button" className="btn" disabled={projects.isFetchingNextPage} onClick={() => void projects.fetchNextPage()}>
          {projects.isFetchingNextPage ? 'Cargando…' : 'Ver más'}
        </button>
      ) : null}
    </>
  );
}
