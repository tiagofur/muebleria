import { expect, test } from '@playwright/test';
import { GraneteApiClient } from '@granete/storage';
import { required } from './support/api';
import { captureWidths, signIn } from './support/browser';
import { openStoreProject } from './support/publishedCatalog';

/**
 * #459 — el resumen de la red dice a la fábrica qué pedidos esperan algo de ella
 * y cómo viene cada tienda. Servidor y base reales.
 */
const STORE = { name: 'Tienda Resumen 459', slug: 'tienda-resumen-459', admin: 'network-summary-admin@example.test' };

test('#459 el resumen de la red sigue a los pedidos de las tiendas', async ({ page }) => {
  test.setTimeout(150_000);
  const api = new GraneteApiClient(required('ORGANIZATION_API_BASE'));
  const { factory, admin, relationship, call, projectId } = await openStoreProject(api, STORE);
  await api.changeStoreRetailPolicy(admin.token, { relationship_id: relationship.id, expected_version: 0, currency: 'MXN', markup_percent: 100, products: [], promotions: [],
    rounding: 1, tax_percent: 0, tax_included: false, seller_discount_percent: 0, manager_discount_percent: 0 });
  const quote = await call('POST', `/projects/${projectId}/quote-revisions`, {}, 'network-summary-quote-0001') as { id: string };
  await call('POST', `/projects/${projectId}/quote-revisions/${quote.id}:publish`, {}, 'network-summary-publish-0001');
  await call('POST', `/projects/${projectId}/quote-revisions/${quote.id}:accept`, {}, 'network-summary-accept-0001');
  const order = await api.submitManufacturingOrder(admin.token, { relationship_id: relationship.id, quote_revision_id: quote.id });

  await signIn(page, required('ORGANIZATION_GATE_A_OWNER_EMAIL'), 'Browser Gate A');
  const summary = page.getByTestId('network-summary');
  const store = summary.getByRole('listitem', { name: `Resumen de ${STORE.name}` });
  const open = async () => {
    await page.goto('/settings');
    await page.getByRole('tab', { name: 'Red de Ventas' }).click();
    await summary.getByText(/^Ver por tienda/).click();
  };
  await open();
  await expect(store).toContainText('Pedidos ahora: 1 espera tu respuesta');
  await expect(store).toContainText('1 recibido, 0 aceptados');
  await expect(store).toContainText('usa la versión');
  await captureWidths(page, '459-resumen-red');

  const reviewed = await api.startManufacturingOrderReview(factory.token, order.id, order.version, {});
  await api.acceptManufacturingOrder(factory.token, order.id, reviewed.version, {});
  await open();
  await expect(store).toContainText('Pedidos ahora: 1 sin fecha');
  await expect(store).toContainText('1 recibido, 1 aceptado · $4,000.00 MXN más impuestos');
  await expect(summary.getByText('menos de 1 hora')).toBeVisible();
  await summary.getByRole('button', { name: 'Ver los pedidos' }).click();
  await expect(page.getByTestId('factory-orders-screen')).toBeVisible();

  // La tienda no tiene red: el servidor tampoco le da la de la fábrica.
  expect((await api.getSalesNetwork(admin.token)).partners).toEqual([]);
});
