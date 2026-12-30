import { QueryClientContext } from '@tanstack/react-query';
import { useCallback, useContext } from 'react';

import { PROJECT_SERVER_ESTIMATES_QUERY_KEY } from '../digitalThread/ProjectReconciliationScreen';

/**
 * Lo que la tienda decide sobre sus precios cambia el total de las obras que
 * todavía no cotizó (#455), y ninguna de ellas cambió: hay que pedirlos de nuevo.
 */
export function useLiveProjectPricesRefresh(): () => void {
  const client = useContext(QueryClientContext);
  return useCallback(() => {
    void client?.invalidateQueries({ queryKey: PROJECT_SERVER_ESTIMATES_QUERY_KEY });
  }, [client]);
}
