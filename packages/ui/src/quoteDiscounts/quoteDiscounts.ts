/** Lo que comparten la cotización y el Inicio al hablar de un descuento (#455). */
import type { QueryKey } from '@tanstack/react-query';
import { GraneteApiError, type QuoteDiscountRequest } from '@granete/storage';

/** Todos los pedidos de una sesión; cada pantalla le agrega lo suyo. */
export const quoteDiscountsQueryKey = (scopeKey: readonly unknown[]): QueryKey => ['quote-discounts', ...scopeKey];

/** Mientras se mira la pantalla, otra persona puede pedir o decidir. */
export const QUOTE_DISCOUNTS_REFRESH_MS = 60_000;

const DECIDED_DAYS = 7;

export const percentLabel = (value: number) => `${value} %`;

export const discountError = (error: unknown): string =>
  error instanceof GraneteApiError ? error.payload.message : 'No se pudo completar. Revisá tu conexión y volvé a intentar.';

/** Lo que se ve ya no es lo que hay: otra persona decidió o la cotización cambió. */
export const discountIsStale = (error: unknown): boolean =>
  error instanceof GraneteApiError && (error.status === 404 || error.status === 409);

/** Lo que otra persona contestó hace poco: es la única noticia que le llega a quien pidió. */
export const answeredLately = (requests: readonly QuoteDiscountRequest[], now = Date.now()) =>
  requests.filter((item) => item.mine && (item.state === 'approved' || item.state === 'rejected')
    && item.decidedAt !== undefined && now - Date.parse(item.decidedAt) < DECIDED_DAYS * 86_400_000);
