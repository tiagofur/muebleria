/**
 * Lo que comparten las pantallas de precios de la fábrica (#455): leer todas
 * las páginas, escribir números y decir en palabras lo que da el servidor.
 */
import type {
  FactoryPriceBookSummary,
  FactoryPriceIssue,
  OrganizationRelationship,
  PartnerPricePolicy,
} from '@granete/storage';
import { dateLabel, furnitureCount } from './catalogChanges';

export async function allPages<T>(
  read: (cursor: string | null) => Promise<{ readonly items: readonly T[]; readonly next_cursor: string | null }>,
): Promise<readonly T[]> {
  const items: T[] = [];
  let cursor: string | null = null;
  do {
    const page: { readonly items: readonly T[]; readonly next_cursor: string | null } = await read(cursor);
    items.push(...page.items);
    cursor = page.next_cursor;
  } while (cursor !== null);
  return items;
}

/** Un campo vacío no es cero. */
export const numberOf = (text: string): number | null => {
  const value = Number(text.replace(',', '.'));
  return text.trim() === '' || !Number.isFinite(value) ? null : value;
};
export const textOf = (value: number | null | undefined) => (value === null || value === undefined ? '' : String(value));

/** El comienzo de un día en la hora local, como lo escribe `<input type="date">`. */
export const startOfDay = (day: string): string | undefined => (day === '' ? undefined : new Date(`${day}T00:00:00`).toISOString());
/** El último día vale entero. */
export const endOfDay = (day: string): string | undefined => (day === '' ? undefined : new Date(`${day}T23:59:59`).toISOString());
export function dayOf(iso: string | null): string {
  if (iso === null) return '';
  const date = new Date(iso);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
export function tomorrow(): string {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  return dayOf(date.toISOString());
}

export function priceIssueLabel(issue: FactoryPriceIssue): string {
  const product = issue.product_name ?? 'Un mueble';
  switch (issue.code) {
    case 'catalog_not_offered': return 'La versión del catálogo se retiró. Elegí otra.';
    case 'product_changed': return `${product}: ya no se fabrica como se publicó. Publicá otra versión del catálogo.`;
    case 'option_missing': return `${product}: ya no tenés la opción ${issue.option_name ?? 'que se publicó'}.`;
    case 'no_rule': return `${product}: le falta el precio. Poné uno o un factor general.`;
    case 'not_in_catalog': return `${product}: tiene precio y no está en esa versión del catálogo.`;
    case 'not_calculable': return `${product}: no se puede calcular su costo. Revisalo en el catálogo.`;
    case 'zero_price': return `${product}: su costo da cero. Revisá los precios de sus materiales.`;
    case 'validity_over': return 'El último día de la lista ya pasó.';
  }
}

/** Una lista activa deja de valer si pasó su último día. */
export const priceBookInForce = (book: FactoryPriceBookSummary) =>
  book.status === 'active' && (book.effective_to === null || Date.parse(book.effective_to) > Date.now());

export type StorePrices = {
  readonly relationship: OrganizationRelationship;
  readonly store: OrganizationRelationship['source'];
  /** El número del último cambio, para no pisar el de otra persona. */
  readonly version: number;
  readonly current: PartnerPricePolicy | null;
  readonly next: PartnerPricePolicy | null;
  /** El vínculo está activo y deja vender con el catálogo. */
  readonly open: boolean;
};

/** Las tiendas a las que esta fábrica les fabrica, con lo que rige y lo que viene. */
export function storesWithPrices(
  organizationId: string,
  relationships: readonly OrganizationRelationship[],
  policies: readonly PartnerPricePolicy[],
): readonly StorePrices[] {
  return relationships.flatMap((relationship) => {
    const factory = relationship.type === 'sales_channel' ? relationship.source : relationship.type === 'manufacturer' ? relationship.target : null;
    if (factory?.id !== organizationId || (relationship.status !== 'active' && relationship.status !== 'suspended')) return [];
    const own = policies.filter((policy) => policy.relationship_id === relationship.id);
    const latest = (state: PartnerPricePolicy['state']) =>
      own.filter((policy) => policy.state === state).reduce<PartnerPricePolicy | null>((last, policy) => (last === null || policy.version > last.version ? policy : last), null);
    return [{
      relationship,
      store: relationship.type === 'sales_channel' ? relationship.target : relationship.source,
      version: Math.max(0, ...own.map((policy) => policy.version)),
      current: latest('in_force'),
      next: latest('scheduled'),
      open: relationship.usable && relationship.capabilities.includes('catalog:consume'),
    }];
  }).sort((a, b) => a.store.name.localeCompare(b.store.name, 'es'));
}

export function policyLabel(policy: PartnerPricePolicy): string {
  if (policy.price_book_id === null) return 'sin precios';
  return [
    `lista ${policy.price_book_version ?? ''} «${policy.price_book_name ?? ''}»`,
    furnitureCount(policy.product_count),
    policy.discount_percent > 0 ? `${policy.discount_percent} % de descuento` : null,
    policy.minimum_markup_percent !== null ? `nunca menos del costo más ${policy.minimum_markup_percent} %` : null,
    policy.tax_included ? 'impuestos incluidos' : 'más impuestos',
    policy.visible_to_sellers ? 'los ven sus vendedores' : null,
  ].filter(Boolean).join(' · ');
}

export const validityLabel = (book: FactoryPriceBookSummary) => [
  book.effective_from ? `desde el ${dateLabel(book.effective_from)}` : null,
  book.effective_to ? `hasta el ${dateLabel(book.effective_to)}` : null,
].filter(Boolean).join(' ');
