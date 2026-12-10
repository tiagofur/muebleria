/**
 * #1691 — the «Avisos al cliente» tab counter: pending notices of the project.
 * Same query as the panel, so the counter and the cards never disagree; the
 * number is announced as text, never conveyed by color alone.
 */
import { useMemo, type ReactNode } from 'react';
import type { QueryKey } from '@tanstack/react-query';
import { GraneteApiClient } from '@granete/storage';
import { useCustomerNoticesQuery } from './customerNoticesQuery';

export interface CustomerNoticesBadgeProps {
  readonly baseUrl: string;
  readonly token: string;
  readonly projectId: string;
  readonly queryKey: QueryKey;
}

export function CustomerNoticesBadge({ baseUrl, token, projectId, queryKey }: CustomerNoticesBadgeProps): ReactNode {
  const api = useMemo(() => new GraneteApiClient(baseUrl), [baseUrl]);
  const query = useCustomerNoticesQuery(api, token, projectId, queryKey);
  const count = query.data?.items.filter((n) => n.status === 'pending').length ?? 0;
  if (count === 0) return null;
  const label = count === 1 ? '1 aviso pendiente' : `${count} avisos pendientes`;
  return (
    <>
      <span className="project-detail__tools-badge" aria-hidden="true" title={label} data-testid="customer-notices-badge">
        {count}
      </span>
      <span className="customer-notices__sr">{`, ${label}`}</span>
    </>
  );
}
