import { expect, test, type Page } from '@playwright/test';
import { GraneteApiClient } from '@granete/storage';
import { required } from './support/api';
import { PUBLISHABLE, openLinkedStore, publishCatalog } from './support/publishedCatalog';

/**
 * #455 — la tienda ve lo que paga a su fábrica y define lo que cobra, desde
 * Ajustes. Servidor y base reales.
 */
const STORE = { name: 'Tienda Público 455', slug: 'tienda-publico-455', admin: 'store-retail-admin@example.test' };
const [LOW, HIGH] = PUBLISHABLE;

async function capture(page: Page, name: string): Promise<void> {
  for (const [width, height] of [[1280, 800], [768, 1024], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    // El menú lateral se corre con una animación al cambiar el ancho.
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: `test-results/455-tienda-${name}-${width}.png` });
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

test('#455 la tienda ve lo que paga y define lo que cobra', async ({ page }) => {
  test.setTimeout(180_000);
  const api = new GraneteApiClient(required('ORGANIZATION_API_BASE'));
  const { factory, admin } = await openLinkedStore(api, STORE);
  const version = await publishCatalog(api, factory.token, [LOW.id, HIGH.id]);
  const catalog = (await api.listCatalogPublications(factory.token)).items.find((item) => item.version === version)!;
  const relationship = (await api.listOrganizationRelationships(factory.token)).items.find((item) => item.target.slug === STORE.slug)!;
  await api.createCatalogSubscription(admin.token, { relationship_id: relationship.id, publication_id: catalog.id });
  const { summary: draft } = await api.createFactoryPriceBookDraft(factory.token, { publication_id: catalog.id, name: 'Mayoreo', currency: 'MXN',
    lines: [{ product_id: LOW.id, price: 1000 }, { product_id: HIGH.id, price: 2000 }] });
  const { basis_fingerprint } = await api.reviewFactoryPriceBook(factory.token, draft.id);
  await api.activateFactoryPriceBook(factory.token, draft.id, draft.revision, { basis_fingerprint });
  await api.assignPartnerPrices(factory.token, { relationship_id: relationship.id, expected_version: 0, price_book_id: draft.id, payment_terms: '50 % al pedir' });

  // Una obra de la tienda con sus muebles copiados, que son los de la fábrica.
  const [subscription] = (await api.listCatalogSubscriptions(admin.token)).items;
  const report = await api.listStoreCatalogCopies(admin.token, subscription!.id);
  await api.decideStoreCatalogCopies(admin.token, subscription!.id, { publication_id: catalog.id,
    decisions: report.items.filter((copy) => copy.code === LOW.code || copy.code === HIGH.code)
      .map((copy) => ({ module_id: copy.module_id, decision: 'linked' as const, expected_version: copy.version })) });
  const call = async (method: string, path: string, body?: unknown, key?: string) => {
    const response = await fetch(`${required('ORGANIZATION_API_BASE')}${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${admin.token}`, 'X-Request-ID': crypto.randomUUID(), ...(key ? { 'Idempotency-Key': key } : {}) } });
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
    return await response.json();
  };
  const boards = await call('GET', '/catalog/materials') as { id: string; code: string }[];
  const board = boards.find((item) => item.code === 'CAT-MEL')!.id;
  const customer = await call('POST', '/customers', { id: crypto.randomUUID(), name: 'Familia Ríos' }) as { id: string };
  const line = (code: string, quantity: number) => ({ id: crypto.randomUUID(), module_id: report.items.find((copy) => copy.code === code)!.module_id,
    quantity, option_choices: { 'CAT-CUERPO': board } });
  const projectId = crypto.randomUUID();
  await call('POST', '/projects', { id: projectId, name: 'Cocina Ríos', customer_id: customer.id, currency: 'MXN', margin_factor: 1.35, labor_fixed_cost: 300,
    status: 'draft', items: [line(LOW.code, 2), line(HIGH.code, 1)] });
  const live = async () => await call('POST', `/projects/${projectId}/calculate`) as { sale_price: number; retail_lines?: Record<string, number> };
  expect((await live()).retail_lines).toBeUndefined();

  await page.goto('/');
  await page.getByLabel('Email').fill(STORE.admin);
  await page.getByRole('textbox', { name: 'Contraseña', exact: true }).fill(required('ORGANIZATION_GATE_PASSWORD'));
  await page.getByRole('button', { name: 'Iniciar sesión' }).click();
  await expect(page.locator('.app-topbar__organization-text strong')).toHaveText(STORE.name);
  const tour = page.getByRole('dialog', { name: /Tour de Bienvenida/ });
  if (await tour.isVisible()) await tour.getByRole('button', { name: 'Omitir' }).click();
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
