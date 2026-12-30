import { expect, test } from '@playwright/test';
import { GraneteApiClient } from '@granete/storage';
import { required } from './support/api';
import { captureWidths, signIn } from './support/browser';
import { openStoreProject } from './support/publishedCatalog';

/**
 * #455 — una tienda nueva recibe el catálogo sin los costos de la fábrica: no
 * los ve en ningún lado y sólo cotiza con sus precios al público.
 */
const STORE = { name: 'Tienda Sin Costos 455', slug: 'tienda-sin-costos-455', admin: 'store-no-costs-admin@example.test' };

test('#455 una tienda nueva no recibe los costos y cotiza con sus precios', async ({ page }) => {
  test.setTimeout(240_000);
  const api = new GraneteApiClient(required('ORGANIZATION_API_BASE'));
  const { admin, relationship, call, projectId } = await openStoreProject(api, STORE);
  const boards = await call('GET', '/catalog/materials') as { code: string; board_price: number; cost_per_m2: number }[];
  expect(boards.length).toBeGreaterThan(0);
  expect(boards.filter((board) => board.board_price !== 0 || board.cost_per_m2 !== 0)).toEqual([]);

  // Sin precios al público no hay importe ni cotización, y dice por qué.
  await signIn(page, STORE.admin, STORE.name);
  await page.goto(`/quotes/${projectId}`);
  const missing = 'La tienda todavía no tiene precios al público para esta obra.';
  await expect(page.getByTestId('price-missing')).toContainText(missing);
  await captureWidths(page, '455-obra-sin-precio');
  await page.getByRole('button', { name: 'Crear nueva revisión' }).click();
  await page.getByRole('button', { name: 'Crear revisión de cotización (Q1)' }).click();
  await expect(page.getByText(missing).first()).toBeVisible();
  await captureWidths(page, '455-cotizar-sin-precio');
  await expect(call('POST', `/projects/${projectId}/quote-revisions`, {}, 'store-no-costs-quote-0001')).rejects.toThrow(missing);

  await page.goto('/materials');
  await expect(page.getByText('Melamina para tiendas').first()).toBeVisible();
  await expect(page.getByRole('columnheader', { name: /Costo|Precio/ })).toHaveCount(0);
  await captureWidths(page, '455-materiales-sin-costos');

  await api.changeStoreRetailPolicy(admin.token, { relationship_id: relationship.id, expected_version: 0, currency: 'MXN', markup_percent: 100, products: [], promotions: [],
    rounding: 1, tax_percent: 0, tax_included: false, seller_discount_percent: 0, manager_discount_percent: 0 });
  await call('POST', `/projects/${projectId}/quote-revisions`, {}, 'store-no-costs-quote-0002');
  await page.goto(`/quotes/${projectId}`);
  const totals = page.getByRole('complementary', { name: 'Totales de cotización' });
  // 2 × 2000 + 4000 + 300 de mano de obra, sin una lista de costos en cero.
  await expect(totals).toContainText('$8,300.00');
  await expect(totals).not.toContainText('Costo directo');
  await captureWidths(page, '455-obra-con-precio');
});
