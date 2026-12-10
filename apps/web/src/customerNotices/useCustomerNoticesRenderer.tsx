/**
 * #1691 — wires «Avisos al cliente» into the project detail. Same authority
 * as sending the quote (#1650); the query key is scoped by the session so a
 * late response never crosses tenants, and the tab counter shares it with
 * the panel.
 */
import { useMemo, type ReactNode } from 'react';
import { roleCanAccessSettings } from '@granete/domain';
import { CustomerNoticesBadge, CustomerNoticesPanel } from '@granete/ui';
import { canSendQuotes } from '../quoteSend/useQuoteSendRenderer';
import { sessionScopeKey, type SessionScope } from '../shared/query/sessionScope';

export interface CustomerNoticesRendererInput {
  readonly session: 'guest' | 'auth' | null;
  readonly authToken: string | null;
  readonly sessionScope: SessionScope | null;
  readonly actorRoles: readonly string[];
  readonly baseUrl: string;
  /** Opens Ajustes; offered only to roles that may change the workshop's notices. */
  readonly onOpenSettings?: () => void;
}

export interface CustomerNoticesRenderers {
  readonly renderPanel?: (projectId: string) => ReactNode;
  readonly renderBadge?: (projectId: string) => ReactNode;
}

export function useCustomerNoticesRenderer(input: CustomerNoticesRendererInput): CustomerNoticesRenderers {
  const { session, authToken, sessionScope, actorRoles, baseUrl, onOpenSettings } = input;
  const enabled = session === 'auth' && Boolean(authToken) && sessionScope !== null && canSendQuotes(actorRoles);
  const canOpenSettings = actorRoles.some((role) => roleCanAccessSettings(role));
  return useMemo(() => {
    if (!enabled || !authToken || !sessionScope) return {};
    const root = sessionScopeKey(sessionScope);
    const keyOf = (projectId: string) => ['customer-notices', ...root, projectId];
    return {
      renderPanel: (projectId: string) => (
        <CustomerNoticesPanel
          key={`customer-notices-${projectId}`}
          baseUrl={baseUrl}
          token={authToken}
          projectId={projectId}
          queryKey={keyOf(projectId)}
          onOpenSettings={canOpenSettings ? onOpenSettings : undefined}
        />
      ),
      renderBadge: (projectId: string) => (
        <CustomerNoticesBadge baseUrl={baseUrl} token={authToken} projectId={projectId} queryKey={keyOf(projectId)} />
      ),
    };
  }, [enabled, authToken, sessionScope, baseUrl, canOpenSettings, onOpenSettings]);
}
