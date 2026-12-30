/** Lo que comparten las pantallas del pedido de una tienda a su fábrica (#456). */
import type { QueryKey } from '@tanstack/react-query';
import { formatQuoteValidityDate } from '@granete/domain';
import { GraneteApiError, type ManufacturingOrder, type ManufacturingOrderStatus } from '@granete/storage';

/** Todos los pedidos de una sesión; cada pantalla le agrega lo suyo. */
export const manufacturingOrdersQueryKey = (scopeKey: readonly unknown[]): QueryKey => ['manufacturing-orders', ...scopeKey];

/** Mientras se mira la pantalla, el otro taller puede contestar. */
export const MANUFACTURING_ORDERS_REFRESH_MS = 60_000;

const NEWS_DAYS = 7;

export const ORDER_STATUS: Record<ManufacturingOrderStatus, { readonly label: string; readonly tone: 'neutral' | 'warning' | 'progress' | 'done' | 'danger' }> = {
  submitted: { label: 'Enviado', tone: 'neutral' },
  factory_review: { label: 'En revisión', tone: 'progress' },
  clarification_required: { label: 'Falta una aclaración', tone: 'warning' },
  resubmitted: { label: 'Reenviado', tone: 'neutral' },
  accepted: { label: 'Aceptado', tone: 'done' },
  rejected: { label: 'Rechazado', tone: 'danger' },
  cancelled: { label: 'Cancelado', tone: 'neutral' },
  scheduled: { label: 'Programado', tone: 'progress' },
  in_production: { label: 'En producción', tone: 'progress' },
  ready_to_ship: { label: 'Listo para entregar', tone: 'done' },
  completed: { label: 'Completado', tone: 'done' },
};

/** Un pedido que ya no ocupa el lugar de la obra: se puede mandar otro. */
export const orderIsOver = (order: ManufacturingOrder): boolean => order.status === 'rejected' || order.status === 'cancelled';

export const orderDay = (value: string): string => formatQuoteValidityDate(value.slice(0, 10));

export const orderError = (error: unknown): string =>
  error instanceof GraneteApiError ? error.payload.message : 'No se pudo completar. Revisá tu conexión y volvé a intentar.';

/** Lo que se ve ya no es lo que hay: alguien se adelantó. */
export const orderIsStale = (error: unknown): boolean =>
  error instanceof GraneteApiError && (error.status === 404
    || ['VERSION_CONFLICT', 'MANUFACTURING_ORDER_EXISTS', 'MANUFACTURING_ORDER_STATUS_CONFLICT'].includes(error.code));

const MISSING: Record<string, string> = {
  not_in_catalog: 'no está en el catálogo de la fábrica',
  no_purchase_price: 'no tiene precio de compra',
  needs_factory_quote: 'lleva medidas u opciones que la fábrica tiene que cotizar',
  other_currency: 'tiene el precio en otra moneda',
};

/** Los muebles que frenan el pedido, como los nombró el servidor. */
export function orderBlockers(error: unknown): readonly { readonly id: string; readonly text: string }[] {
  if (!(error instanceof GraneteApiError) || error.code !== 'MANUFACTURING_ORDER_QUOTE_INCOMPLETE') return [];
  const units: unknown = error.payload.details['units'];
  if (!Array.isArray(units)) return [];
  return units.map((unit: { furniture_instance_id?: string; name?: string; reason?: string }, index) => ({
    id: unit.furniture_instance_id ?? String(index),
    text: `${unit.name || 'Un mueble'}: ${MISSING[unit.reason ?? ''] ?? 'la fábrica no puede tomarlo así'}`,
  }));
}

/** Lo que la fábrica contestó hace poco, de lo más nuevo a lo más viejo. */
export const orderNews = (orders: readonly ManufacturingOrder[], now = Date.now()): readonly ManufacturingOrder[] =>
  orders.filter((order) => !['submitted', 'factory_review', 'clarification_required', 'resubmitted'].includes(order.status)
    && now - Date.parse(order.updated_at) < NEWS_DAYS * 86_400_000)
    .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));

const TO_REVIEW: readonly ManufacturingOrderStatus[] = ['submitted', 'resubmitted', 'factory_review'];

/** Lo que la fábrica tiene que hacer: contestar primero, ponerle fecha después. */
export const orderNeedsFactory = (order: ManufacturingOrder): 'review' | 'schedule' | null =>
  TO_REVIEW.includes(order.status) ? 'review' : order.status === 'accepted' ? 'schedule' : null;

/** Cómo se nombra cada taller para quien mira. */
export const orderPartyName = (order: ManufacturingOrder, side: ManufacturingOrder['side']): string =>
  side === order.side ? (side === 'store' ? 'Tu tienda' : 'Tu fábrica') : order[side].name;
