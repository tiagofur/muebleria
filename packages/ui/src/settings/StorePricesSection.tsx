/**
 * StorePricesSection — Ajustes › Talleres vinculados: lo que la tienda paga a
 * su fábrica y lo que cobra a sus clientes (#455).
 *
 * La fábrica decide lo primero y la administración de la tienda lo segundo.
 * Gerencia de ventas ve todo y prueba, sin guardar. El servidor calcula.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Tags } from 'lucide-react';
import {
  GraneteApiClient,
  GraneteApiError,
  type StoreCatalogSubscription,
  type StorePrice,
  type StorePriceSummary,
  type StoreRetailPolicy,
  type StoreRetailPolicyRequest,
  type StoreRetailPreview,
} from '@granete/storage';
import { EmptyState, InlineLoading, Modal, formatMoneyDisplay } from '../common';
import { dateLabel, errorMessage, furnitureCount } from './catalogChanges';
import { useLiveProjectPricesRefresh } from './liveProjectPrices';
import { RetailPrices, StoreRetailForm, requestOf } from './StoreRetailForm';
import './catalogPublications.css';
import './factoryPrices.css';

export type StorePricesConfig = {
  readonly baseUrl: string;
  readonly organizationId: string;
  readonly token: string;
  readonly currency: string;
  /** Sólo administración guarda los precios al público. */
  readonly canCommit: boolean;
  /** Algo que puede acercar a una tienda a su primera cotización (#459). */
  readonly onChanged?: () => void;
};

type FactoryRow = {
  readonly subscription: StoreCatalogSubscription;
  readonly bought: StorePriceSummary | null;
  readonly version: number;
  readonly current: StoreRetailPolicy | null;
  readonly next: StoreRetailPolicy | null;
};

type DialogState =
  | { readonly kind: 'edit'; readonly row: FactoryRow; readonly products: readonly StorePrice[]; readonly preview: StoreRetailPreview | null }
  | { readonly kind: 'prices'; readonly row: FactoryRow; readonly bought: readonly StorePrice[]; readonly retail: StoreRetailPreview | null };

function policyLabel(policy: StoreRetailPolicy): string {
  const running = policy.promotions.filter((item) => Date.parse(item.ends_at) > Date.now()).length;
  return [
    `${policy.markup_percent} % sobre lo que pagás`,
    policy.products.length > 0 ? `${furnitureCount(policy.products.length)} con aumento propio` : null,
    policy.tax_percent > 0 ? `${policy.tax_percent} % de impuesto ${policy.tax_included ? 'incluido' : 'aparte'}` : null,
    running > 0 ? (running === 1 ? '1 promoción' : `${running} promociones`) : null,
    `descuentos: ventas ${policy.seller_discount_percent} %, gerencia ${policy.manager_discount_percent} %`,
  ].filter(Boolean).join(' · ');
}

export function StorePricesSection({ baseUrl, token, currency, canCommit, onChanged }: Omit<StorePricesConfig, 'organizationId'>): ReactNode {
  const api = useMemo(() => new GraneteApiClient(baseUrl), [baseUrl]);
  const [rows, setRows] = useState<readonly FactoryRow[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoadError(false);
    try {
      const [subscriptions, bought] = await Promise.all([api.listCatalogSubscriptions(token, signal), api.listStorePrices(token, signal)]);
      const next = await Promise.all(subscriptions.items.filter((item) => item.status !== 'ended').map(async (subscription): Promise<FactoryRow> => {
        const { items } = await api.listStoreRetailPoliciesOf(token, subscription.relationship_id, signal);
        const latest = (state: StoreRetailPolicy['state']) =>
          items.filter((item) => item.state === state).reduce<StoreRetailPolicy | null>((last, item) => (last === null || item.version > last.version ? item : last), null);
        return {
          subscription,
          bought: bought.items.find((item) => item.relationship_id === subscription.relationship_id) ?? null,
          version: Math.max(0, ...items.map((item) => item.version)),
          current: latest('in_force'),
          next: latest('scheduled'),
        };
      }));
      if (!signal?.aborted) setRows(next);
    } catch {
      if (!signal?.aborted) setLoadError(true);
    }
  }, [api, token]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const close = () => {
    if (busy) return;
    setDialog(null);
    setError(null);
  };
  const run = async (command: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await command();
    } catch (cause) {
      setError(errorMessage(cause));
      // La fábrica u otra persona se adelantó: lo que se ve ya no es lo vigente.
      if (cause instanceof GraneteApiError && (cause.status === 403 || cause.status === 404 || cause.status === 409)) {
        setDialog(null);
        await load();
      }
    } finally {
      setBusy(false);
    }
  };

  /** Sin precios de la fábrica no hay lista, y eso no es un error. */
  const boughtOf = async (row: FactoryRow) =>
    (row.bought === null ? [] : (await api.getStorePrices(token, row.subscription.relationship_id)).products);

  const edit = (row: FactoryRow) => run(async () => setDialog({ kind: 'edit', row, products: await boughtOf(row), preview: null }));
  const show = (row: FactoryRow) => run(async () => {
    const [bought, retail] = await Promise.all([
      boughtOf(row),
      row.current ? api.previewStoreRetailPolicy(token, requestOf(row.subscription.relationship_id, row.version, row.current)) : null,
    ]);
    setDialog({ kind: 'prices', row, bought, retail });
  });
  const previewRetail = (state: Extract<DialogState, { kind: 'edit' }>, body: StoreRetailPolicyRequest) => run(async () => {
    setDialog({ ...state, preview: await api.previewStoreRetailPolicy(token, body) });
  });
  const refreshProjects = useLiveProjectPricesRefresh();
  const save = (row: FactoryRow, body: StoreRetailPolicyRequest) => run(async () => {
    const saved = await api.changeStoreRetailPolicy(token, body);
    setDialog(null);
    setNotice(`Guardaste tus precios al público. Rigen ${saved.state === 'scheduled' ? `desde el ${dateLabel(saved.effective_from)}` : 'desde ahora'}.`);
    refreshProjects();
    onChanged?.();
    await load();
  });

  // Sin un catálogo en uso no hay a qué ponerle precio: lo explica la sección de arriba.
  if (rows !== null && rows.length === 0 && !loadError) return null;

  return (
    <section className="catalog-publications" aria-labelledby="store-prices-title" data-testid="store-prices">
      <header>
        <h2 id="store-prices-title" className="catalog-publications__title"><Tags size={16} aria-hidden /> Precios de compra y de venta</h2>
        <p className="settings-hint">Lo que pagás lo decide la fábrica. Lo que cobrás lo decidís vos, y la fábrica no lo ve.</p>
      </header>
      {notice ? <p role="status" className="settings-saved">{notice}</p> : null}
      {error && dialog === null ? <p role="alert" className="catalog-publications__error">{error}</p> : null}
      {loadError ? (
        <EmptyState title="No se pudieron cargar los precios" description="Revisá tu conexión y volvé a intentar." actionLabel="Reintentar" onAction={() => void load()} />
      ) : rows === null ? <InlineLoading label="Cargando precios…" /> : (
        <ul className="catalog-publications__list">
          {rows.map((row) => {
            const { subscription, bought, current, next } = row;
            const paused = subscription.status === 'suspended';
            return (
              <li key={subscription.id} className="catalog-publication" aria-label={`Precios con ${subscription.factory.name}`}>
                <div className="catalog-publication__head">
                  <div className="catalog-publication__name"><strong>{subscription.factory.name}</strong></div>
                  <span className={`status-badge status-badge--${!paused && current && bought ? 'success' : 'neutral'}`}>
                    {paused ? 'En pausa' : current && bought ? 'Con precios' : 'Falta definir'}
                  </span>
                </div>
                {paused ? <p className="catalog-publications__line">El vínculo no está activo: hoy no hay precios para cotizar.</p> : (
                  <>
                    <p className="catalog-publications__line">
                      <strong>Pagás:</strong> {bought === null ? 'la fábrica todavía no te dio precios.'
                        : `${furnitureCount(bought.product_count)} con precio en ${bought.currency}, ${bought.tax_included ? 'impuestos incluidos' : 'más impuestos'}, desde el ${dateLabel(bought.effective_from)}${bought.valid_to ? ` hasta el ${dateLabel(bought.valid_to)}` : ''}.`}
                    </p>
                    {bought?.payment_terms ? <p className="catalog-publications__line">Condiciones de pago: {bought.payment_terms}</p> : null}
                    <p className="catalog-publications__line"><strong>Cobrás:</strong> {current ? policyLabel(current) : 'todavía no definiste tus precios al público.'}</p>
                    {next ? <p className="catalog-publications__line">Desde el {dateLabel(next.effective_from)}: {policyLabel(next)}</p> : null}
                    <div className="catalog-publication__actions">
                      {bought || current ? (
                        <button type="button" className="btn btn--secondary btn--small" disabled={busy} onClick={() => void show(row)}>Ver precios</button>
                      ) : null}
                      <button type="button" className="btn btn--secondary btn--small" disabled={busy} onClick={() => void edit(row)}>
                        {current || next ? 'Cambiar lo que cobrás' : 'Definir lo que cobrás'}
                      </button>
                    </div>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {dialog?.kind === 'edit' ? (
        <StoreRetailForm
          relationshipId={dialog.row.subscription.relationship_id}
          factoryName={dialog.row.subscription.factory.name}
          version={dialog.row.version}
          policy={dialog.row.next ?? dialog.row.current}
          scheduledFrom={dialog.row.next?.effective_from ?? null}
          products={dialog.products}
          currency={currency}
          canCommit={canCommit}
          busy={busy}
          error={error}
          preview={dialog.preview}
          onBack={() => { setError(null); setDialog({ ...dialog, preview: null }); }}
          onClose={close}
          onPreview={(body) => void previewRetail(dialog, body)}
          onSave={(body) => void save(dialog.row, body)}
        />
      ) : null}
      {dialog?.kind === 'prices' ? (
        <Modal open onClose={close} title={`Precios con ${dialog.row.subscription.factory.name}`} size="lg" dataTestId="store-prices-dialog">
          <div className="catalog-publication-form">
            {dialog.retail && dialog.row.current ? <RetailPrices preview={dialog.retail} taxIncluded={dialog.row.current.tax_included} /> : (
              <div>
                <p className="catalog-publication-form__category">Lo que pagás, con las medidas publicadas</p>
                <ul className="factory-price-examples">
                  {dialog.bought.map((product) => (
                    <li key={product.product_id} className="factory-price-example">
                      <span className="factory-price-rule__name">{product.product_name} <span className="settings-hint">{product.product_code}</span></span>
                      <strong>{formatMoneyDisplay(product.price, { currency: dialog.row.bought?.currency })}</strong>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="catalog-publication-form__actions">
              <button type="button" className="btn btn--primary" onClick={close}>Listo</button>
            </div>
          </div>
        </Modal>
      ) : null}
    </section>
  );
}
