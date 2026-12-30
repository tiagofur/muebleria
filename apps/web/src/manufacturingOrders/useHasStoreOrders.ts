/**
 * #456 — «Pedidos de tiendas» entra al menú de una fábrica cuando una tienda le
 * mandó un pedido o vendió una obra sin mandarlo: la mayoría de los talleres no
 * vende por tiendas.
 */
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { GraneteApiClient } from '@granete/storage';
import { manufacturingOrdersQueryKey } from '@granete/ui';
import { sessionScopeKey, type SessionScope } from '../shared/query/sessionScope';

const REFRESH_MS = 5 * 60_000;

export function useHasStoreOrders({ baseUrl, token, sessionScope, enabled }: {
  readonly baseUrl: string;
  readonly token: string | null;
  readonly sessionScope: SessionScope | null;
  readonly enabled: boolean;
}): boolean {
  const api = useMemo(() => new GraneteApiClient(baseUrl), [baseUrl]);
  const active = enabled && token !== null && sessionScope !== null;
  const any = useQuery({
    queryKey: [...manufacturingOrdersQueryKey(sessionScope ? sessionScopeKey(sessionScope) : ['no-session']), 'any-for-factory'],
    queryFn: async ({ signal }) =>
      (await api.listManufacturingOrdersPage(token!, { side: 'factory', limit: 1 }, signal)).items.length > 0 ||
      (await api.listProjectsWithoutOrderPage(token!, { limit: 1 }, signal)).items.length > 0,
    enabled: active,
    // Lo que ya apareció en el menú no se va mientras se trabaja.
    refetchInterval: (query) => (query.state.data === true ? false : REFRESH_MS),
  });
  return active && any.data === true;
}
