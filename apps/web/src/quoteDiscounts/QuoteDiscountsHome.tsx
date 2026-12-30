/**
 * #455 — los descuentos pedidos en la tienda, en su Inicio. La lista queda
 * atada a la sesión y, al aprobar, se pide de nuevo todo lo que muestra la
 * cotización de esa obra.
 */
import type { ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { roleCanDecideQuoteDiscounts } from '@granete/domain';
import { PROJECT_SERVER_ESTIMATES_QUERY_KEY, QuoteDiscountsInbox, projectReconciliationQueryKeys, quoteDiscountsQueryKey } from '@granete/ui';
import { sessionScopeKey, type SessionScope } from '../shared/query/sessionScope';

export function QuoteDiscountsHome({ baseUrl, token, sessionScope, actorRoles, onOpenQuote }: {
  readonly baseUrl: string;
  readonly token: string;
  readonly sessionScope: SessionScope;
  readonly actorRoles: readonly string[];
  readonly onOpenQuote: (projectId: string, quoteRevisionId: string) => void;
}): ReactNode {
  const queryClient = useQueryClient();
  const scope = sessionScopeKey(sessionScope);
  return (
    <QuoteDiscountsInbox
      key={JSON.stringify(scope)}
      baseUrl={baseUrl}
      token={token}
      queryKey={quoteDiscountsQueryKey(scope)}
      canDecide={actorRoles.some(roleCanDecideQuoteDiscounts)}
      onOpenQuote={onOpenQuote}
      onNewQuote={(projectId) => {
        const keys = projectReconciliationQueryKeys(scope, projectId);
        for (const queryKey of [keys.root, keys.quoteAuthority, keys.commercialSummaries, [...PROJECT_SERVER_ESTIMATES_QUERY_KEY, projectId]]) {
          void queryClient.invalidateQueries({ queryKey });
        }
      }}
    />
  );
}
