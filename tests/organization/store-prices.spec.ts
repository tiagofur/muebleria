import { expect, test, type Page } from '@playwright/test';
import { GraneteApiClient } from '@granete/storage';
import { required } from './support/api';
import { captureWidths, signIn } from './support/browser';
import { PUBLISHABLE, openStoreProject } from './support/publishedCatalog';

/**
 * #455 — la tienda ve lo que paga a su fábrica y define lo que cobra, desde
 * Ajustes. Servidor y base reales.
 */
const STORE = { name: 'Tienda Público 455', slug: 'tienda-publico-455', admin: 'store-retail-admin@example.test' };
const [LOW, HIGH] = PUBLISHABLE;

const capture = (page: Page, name: string) => captureWidths(page, `455-tienda-${name}`);

test('#455 la tienda ve lo que paga y define lo que cobra', async ({ page }) => {
  test.setTimeout(180_000);
  const api = new GraneteApiClient(required('ORGANIZATION_API_BASE'));
  const { admin, relationship, call, projectId } = await openStoreProject(api, STORE);
  const live = async () => await call('POST', `/projects/${projectId}/calculate`) as { sale_price: number; retail_lines?: Record<string, number> };
  expect((await live()).retail_lines).toBeUndefined();

  await signIn(page, STORE.admin, STORE.name);
  await page.goto('/settings');
  await page.getByRole('tab', { name: 'Talleres vinculados' }).click();
  const section = page.getByTestId('store-prices');
  await expect(section.getByText('Condiciones de pago: 50 % al pedir')).toBeVisible();

  await section.getByRole('button', { name: 'Definir lo que cobrás' }).click();
  const dialog = page.getByRole('dialog', { name: 'Tus precios al público' });
  await dialog.getByLabel('Aumento sobre lo que pagás (%)').fill('40');
  await dialog.getByLabel(`Aumento de ${HIGH.name}`).fill('25');
  await dialog.getByLabel('Descuento que da gerencia (%)').fill('10');
  await dialog.getByRole('button', { name: 'Agregar promoción' }).click();
  await dialog.getByLabel('Nombre').fill('Apertura');
  await dialog.getByLabel('Rebaja (%)').fill('10');
  await dialog.getByLabel('Primer día').fill('2020-01-01');
  await dialog.getByLabel('Último día').fill('2090-01-01');
  await dialog.getByLabel('Sólo para algunos muebles').check();
  await dialog.getByRole('group', { name: 'Muebles de la promoción' }).getByLabel(LOW.name).check();
  await capture(page, 'promocion');
  await dialog.getByLabel('Aumento sobre lo que pagás (%)').scrollIntoViewIfNeeded();
  await capture(page, 'definir');
  await dialog.getByRole('button', { name: 'Calcular precios' }).click();
  await expect(dialog.getByText('$1,260.00 MXN')).toBeVisible();
  await expect(dialog.getByText('$2,500.00 MXN')).toBeVisible();
  await capture(page, 'precios');
  await dialog.getByRole('button', { name: 'Guardar precios' }).click();
  await expect(section.getByRole('status')).toContainText('Guardaste tus precios al público');
  await expect(section.getByText('Con precios', { exact: true })).toBeVisible();
  await section.scrollIntoViewIfNeeded();
  await capture(page, 'seccion');
  const charged = await api.getStoreRetailPrices(admin.token, relationship.id);
  expect(Object.fromEntries(charged.products.map((item) => [item.product_id, item.price]))).toEqual({ [LOW.id]: 1260, [HIGH.id]: 2500 });

  // El total de la obra sin cotizar es el que va a tener su cotización: 2 × 1260 + 2500 + 300.
  expect((await live()).sale_price).toBe(5320);
  await page.goto(`/quotes/${projectId}`);
  await page.getByTestId('project-detail').getByRole('button', { name: 'Más', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Presentar al cliente' }).click();
  await expect(page.getByTestId('project-presentation-total')).toHaveText('$5,320.00 MXN');
  await page.getByText('1. Resumen').click();
  await capture(page, 'obra');
  await page.getByTestId('project-presentation-close').click();
  await call('POST', `/projects/${projectId}/quote-revisions`, {}, 'store-prices-quote-0001');
  const [quote] = await call('GET', `/projects/${projectId}/quote-revisions`);
  expect(quote.commercialSnapshot.breakdown.salePrice).toBe(5320);

  // Al cerrarla queda ese precio, aunque el navegador mande otro.
  const { aggregate_revision, ...stored } = await call('GET', `/projects/${projectId}`);
  const closed = await call('PUT', `/projects/${projectId}`, { ...stored, status: 'quoted', expected_aggregate_revision: aggregate_revision,
    price_snapshot: { captured_at: new Date().toISOString(), breakdown: { sale_price: 1, margin_factor: 1 } } });
  expect(closed.price_snapshot.breakdown.sale_price).toBe(5320);
});
