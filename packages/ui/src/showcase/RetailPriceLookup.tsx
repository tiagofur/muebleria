/**
 * RetailPriceLookup — Vitrina › Precios: lo que la tienda cobra por cada mueble
 * del catálogo que usa (#455). Es para consultar mientras se atiende: no dice lo
 * que la tienda paga ni lo que gana, porque el servidor no lo manda.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { useQuery, type QueryKey } from '@tanstack/react-query';
import { GraneteApiClient, GraneteApiError, type StoreCatalogSubscription, type StoreRetailPrice, type StoreRetailPriceList } from '@granete/storage';
import { EmptyState, InlineLoading, PageToolbar, SearchInput, formatMoneyDisplay } from '../common';
import './retailPriceLookup.css';

export interface RetailPriceLookupProps {
  readonly baseUrl: string;
  readonly token: string;
  readonly queryKey: QueryKey;
}

type FactoryPrices = {
  readonly subscription: StoreCatalogSubscription;
  /** null: no hay precios que consultar, y `reason` dice por qué. */
  readonly list: StoreRetailPriceList | null;
  readonly reason: string | null;
};

async function readPrices(api: GraneteApiClient, token: string, signal: AbortSignal): Promise<readonly FactoryPrices[]> {
  const { items } = await api.listCatalogSubscriptions(token, signal);
  return Promise.all(items.filter((item) => item.status !== 'ended').map(async (subscription): Promise<FactoryPrices> => {
    if (subscription.status === 'suspended') return { subscription, list: null, reason: 'El vínculo con esta fábrica está en pausa: hoy no hay precios para cotizar.' };
    try {
      return { subscription, list: await api.getStoreRetailPrices(token, subscription.relationship_id, signal), reason: null };
    } catch (cause) {
      // Sin precios definidos o con el vínculo recién pausado no es una falla de carga.
      if (cause instanceof GraneteApiError && (cause.status === 404 || cause.status === 409)) return { subscription, list: null, reason: `${cause.payload.message}.` };
      throw cause;
    }
  }));
}

function taxLabel(list: StoreRetailPriceList): string {
  if (list.tax_percent === 0) return 'Los precios están sin impuesto';
  return list.tax_included ? `Los precios incluyen ${list.tax_percent} % de impuesto` : `A los precios se les suma ${list.tax_percent} % de impuesto`;
}

const discountLabel = (list: StoreRetailPriceList) =>
  list.max_discount_percent >= 100 ? 'No tenés límite de descuento.'
    : list.max_discount_percent > 0 ? `Podés dar hasta ${list.max_discount_percent} % de descuento sin pedir permiso.`
      : 'Para dar un descuento tenés que pedir aprobación.';

export function RetailPriceLookup({ baseUrl, token, queryKey }: RetailPriceLookupProps): ReactNode {
  const api = useMemo(() => new GraneteApiClient(baseUrl), [baseUrl]);
  const [search, setSearch] = useState('');
  // Una promoción empieza o termina sin que nadie toque nada.
  const query = useQuery({ queryKey, queryFn: ({ signal }) => readPrices(api, token, signal), refetchOnMount: 'always' });

  if (query.data === undefined) {
    return query.isError ? (
      <EmptyState title="No se pudieron cargar los precios" description="Revisá tu conexión y volvé a intentar." actionLabel="Reintentar" onAction={() => void query.refetch()} />
    ) : <InlineLoading label="Cargando precios…" />;
  }
  if (query.data.length === 0) {
    return <EmptyState title="Todavía no hay precios para consultar" description="Aparecen cuando la administración empieza a usar el catálogo de una fábrica, en Ajustes, Talleres vinculados." />;
  }

  const wanted = search.trim().toLocaleLowerCase('es');
  const matches = (product: StoreRetailPrice) => !product.hidden
    && (wanted === '' || `${product.product_code} ${product.product_name}`.toLocaleLowerCase('es').includes(wanted));
  return (
    <section className="retail-prices" aria-label="Precios al público" data-testid="retail-price-lookup">
      <PageToolbar ariaLabel="Buscar precios" search={<SearchInput value={search} onChange={setSearch} placeholder="Buscar mueble…" aria-label="Buscar un precio" />} />
      {query.isError ? <p role="status" className="retail-prices__note">No se pudieron actualizar los precios; estos son los últimos que se cargaron.</p> : null}
      {query.data.map(({ subscription, list, reason }) => {
        const products = list?.products.filter(matches) ?? [];
        return (
          <section key={subscription.id} className="retail-prices__factory" aria-label={`Precios de ${subscription.factory.name}`}>
            {query.data.length > 1 ? <h3 className="retail-prices__title">{subscription.factory.name}</h3> : null}
            {list === null ? <p className="retail-prices__note">{reason}</p> : (
              <>
                <p className="retail-prices__note">{taxLabel(list)}. Son para las medidas publicadas: con otras, el precio lo da la cotización. {discountLabel(list)}</p>
                {products.length === 0 ? <p className="retail-prices__note">{wanted === '' ? 'Este catálogo no tiene muebles para mostrar.' : 'Ningún mueble coincide con la búsqueda.'}</p> : (
                  <ul className="retail-prices__list">
                    {products.map((product) => <PriceRow key={product.product_id} product={product} currency={list.currency} />)}
                  </ul>
                )}
              </>
            )}
          </section>
        );
      })}
    </section>
  );
}

function PriceRow({ product, currency }: { readonly product: StoreRetailPrice; readonly currency: string }): ReactNode {
  const money = (value: number) => formatMoneyDisplay(value, { currency });
  return (
    <li className="retail-prices__item">
      <span className="retail-prices__name">
        {product.product_name} <span className="retail-prices__code">{product.product_code}</span>
        {product.promotion ? <span className="retail-prices__code"> · Promoción «{product.promotion}»</span> : null}
      </span>
      {product.unavailable ? <span className="status-badge status-badge--neutral">No disponible</span> : null}
      {product.price === null ? <span className="status-badge status-badge--warning">Sin precio</span> : (
        <span className="retail-prices__price">
          {product.promotion && product.list_price !== null ? <s aria-label={`Antes ${money(product.list_price)}`}>{money(product.list_price)}</s> : null}
          <strong>{money(product.price)}</strong>
        </span>
      )}
    </li>
  );
}
