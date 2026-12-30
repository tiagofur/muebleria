/** Lo que comparten las pantallas de quién instala cada obra (#457). */
import type { QueryKey } from '@tanstack/react-query';
import type { InstallationWork, InstallationOrder, InstallationOrderEvent, InstallationOrderStatus } from '@granete/storage';
import { GraneteApiError, installationJobFromApi } from '@granete/storage';
import type { ModuleUnitExecution, Project } from '@granete/domain';
import { orderDay } from '../manufacturingOrders/manufacturingOrders';

/** Todas las instalaciones entre talleres de una sesión; cada pantalla le agrega lo suyo. */
export const installationOrdersQueryKey = (scopeKey: readonly unknown[]): QueryKey => ['installation-orders', ...scopeKey];

/** Mientras se mira la pantalla, el otro taller puede contestar. */
export const INSTALLATION_ORDERS_REFRESH_MS = 60_000;

export const INSTALLATION_STATUS: Record<InstallationOrderStatus, { readonly label: string; readonly tone: 'neutral' | 'warning' | 'done' }> = {
  planning: { label: 'Falta elegir quién instala', tone: 'warning' },
  assigned: { label: 'Falta que acepte', tone: 'warning' },
  accepted: { label: 'Aceptada', tone: 'done' },
  cancelled: { label: 'Cancelada', tone: 'neutral' },
};

export const INSTALLATION_EVENT: Record<InstallationOrderEvent['action'], string> = {
  create: 'Se eligió quién instala',
  assign: 'Cambió quién instala',
  accept: 'Aceptó instalar',
  decline: 'Devolvió la instalación',
  plan: 'Cambió la fecha o el alcance',
  cancel: 'Se canceló',
  backfill: 'Ya instalaba esta obra',
};

/** Lo que se ve ya no es lo que hay: alguien se adelantó. */
export const installationIsStale = (error: unknown): boolean =>
  error instanceof GraneteApiError && (error.status === 404
    || ['VERSION_CONFLICT', 'INSTALLATION_ORDER_EXISTS', 'INSTALLATION_ORDER_STATUS_CONFLICT'].includes(error.code));

/** Los días acordados, si hay alguno. */
export function installationDays(order: InstallationOrder): string | null {
  const from = order.scheduled_from;
  const to = order.scheduled_to;
  if (from && to) return from === to ? orderDay(from) : `del ${orderDay(from)} al ${orderDay(to)}`;
  if (from) return `desde el ${orderDay(from)}`;
  return to ? `hasta el ${orderDay(to)}` : null;
}

/**
 * La obra tal como la necesita el panel de instalación. Al instalador de afuera no
 * le llega la obra: sólo sus muebles, si están instalados y el trabajo.
 */
export function installationWorkProject(work: InstallationWork): Project {
  const { project_id: projectId, project_name: name } = work.order;
  return {
    id: projectId, name, items: [], installation: installationJobFromApi(work.installation),
    moduleUnits: work.units.map((unit) => ({ id: unit.id, status: unit.state === 'installed' ? 'installed' : 'loaded' }) as ModuleUnitExecution),
    events: work.job_status === 'completed' ? [{ id: 'completed', projectId, type: 'installation_completed', at: work.order.updated_at }] : [],
  } as unknown as Project;
}
