import { expect, test } from '@playwright/test';
import { GraneteApiClient } from '@granete/storage';
import { required } from './support/api';
import { captureWidths, signIn } from './support/browser';
import { openStoreProject } from './support/publishedCatalog';

/**
 * #454 — una tienda nueva ve los muebles de su fábrica en 3D y los cotiza, sin
 * recibir la receta. Servidor y base reales.
 */
const STORE = { name: 'Tienda Sin Recetas 454', slug: 'tienda-sin-recetas-454', admin: 'store-no-recipes-admin@example.test' };

test('#454 la tienda ve el 3D y cotiza sin la receta de la fábrica', async ({ page }) => {
  test.setTimeout(240_000);
  const api = new GraneteApiClient(required('ORGANIZATION_API_BASE'));
  const { admin, relationship, call, projectId } = await openStoreProject(api, STORE);
  await api.changeStoreRetailPolicy(admin.token, { relationship_id: relationship.id, expected_version: 0, currency: 'MXN', markup_percent: 100, products: [], promotions: [],
    rounding: 1, tax_percent: 0, tax_included: false, seller_discount_percent: 0, manager_discount_percent: 0 });

  // Nada del catálogo trae la fórmula del lateral ni la lista de piezas.
  for (const path of ['modules', 'structures', 'components', 'agregados']) {
    expect(JSON.stringify(await call('GET', `/catalog/${path}`)), path).not.toMatch(/PH - 2|componentId|formula/);
  }
  const cabinet = (await call('GET', '/catalog/modules') as { code: string; recipe_withheld?: boolean; option_roles?: string[] }[]).find((m) => m.code === 'CAT-60')!;
  expect(cabinet).toMatchObject({ recipe_withheld: true, option_roles: ['CAT-CUERPO'] });

  const loaded: string[] = [];
  const written: string[] = [];
  page.on('response', (response) => {
    const { pathname } = new URL(response.url());
    if (pathname.endsWith('/furniture/previews')) loaded.push(String(response.status()));
    if (response.request().method() === 'PUT' && pathname.includes('/catalog/')) written.push(pathname);
  });
  await signIn(page, STORE.admin, STORE.name);
  await page.goto(`/quotes/${projectId}`);
  await expect(page.getByRole('button', { name: 'Vista 3D cotización' })).toBeEnabled();
  expect(loaded).toEqual([]);
  await page.getByRole('button', { name: 'Vista 3D cotización' }).click();
  const viewer = page.getByTestId('project-3d-modal-body');
  await expect(viewer.locator('canvas')).toBeVisible();
  await expect(page.getByTestId('project-3d-errors')).toHaveCount(0);
  await expect(page.getByTestId('project-3d-empty')).toHaveCount(0);
  // Las vistas cerradas no piden nada. En desarrollo React monta dos veces.
  expect(new Set(loaded)).toEqual(new Set(['200']));
  expect(loaded.length).toBeLessThanOrEqual(2);
  await page.waitForTimeout(1500);
  await captureWidths(page, '454-tienda-3d-sin-receta');
  await page.keyboard.press('Escape');

  // 2 × 2000 + 4000 + 300 de mano de obra: lo calcula el servidor.
  await call('POST', `/projects/${projectId}/quote-revisions`, {}, 'store-no-recipes-quote-0001');
  await page.goto(`/quotes/${projectId}`);
  await expect(page.getByRole('complementary', { name: 'Totales de cotización' })).toContainText('$8,300.00');

  // Lo que arma los muebles es de la fábrica.
  await page.goto('/modules');
  await expect(page.getByText(/Los muebles de tu catálogo son de tu fábrica|Tu taller usa la biblioteca estándar/)).toBeVisible();
  expect(written).toEqual([]);
});
