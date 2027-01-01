import { expect, test } from '@playwright/test';
import { GraneteApiClient } from '@granete/storage';
import { Pool } from 'pg';
import { required } from './support/api';
import { captureWidths, signIn } from './support/browser';
import { openStoreProject } from './support/publishedCatalog';

/**
 * #455 — la fábrica quita sus costos a una tienda creada antes de que las
 * tiendas dejaran de recibirlos, y después le oculta sus recetas (#454). Servidor y base reales.
 */
const STORE = { name: 'Tienda Con Costos 455', slug: 'tienda-con-costos-455', admin: 'store-old-costs-admin@example.test' };

/** Deja la tienda como las de antes: con los costos y las recetas de la copia. */
async function giveCopyBack(storeId: string, factoryId: string): Promise<void> {
  const pool = new Pool({ connectionString: required('ORGANIZATION_TEST_DATABASE_URL') });
  const conn = await pool.connect();
  try {
    await conn.query('BEGIN');
    await conn.query('ALTER TABLE workshop_settings DISABLE TRIGGER guard_catalog_costs_withheld');
    await conn.query('ALTER TABLE workshop_settings DISABLE TRIGGER guard_catalog_recipes_withheld');
    await conn.query('UPDATE workshop_settings SET catalog_costs_withheld = FALSE, catalog_recipes_withheld = FALSE WHERE organization_id = $1', [storeId]);
    await conn.query('ALTER TABLE workshop_settings ENABLE TRIGGER guard_catalog_costs_withheld');
    await conn.query('ALTER TABLE workshop_settings ENABLE TRIGGER guard_catalog_recipes_withheld');
    await conn.query(`UPDATE material_boards mine SET board_price = theirs.board_price FROM material_boards theirs
      WHERE mine.organization_id = $1 AND theirs.organization_id = $2 AND theirs.code = mine.code`, [storeId, factoryId]);
    await conn.query('COMMIT');
  } finally {
    conn.release();
    await pool.end();
  }
}

test('#455 y #454 la fábrica quita sus costos y oculta sus recetas a una tienda que ya existía', async ({ page }) => {
  test.setTimeout(240_000);
  const api = new GraneteApiClient(required('ORGANIZATION_API_BASE'));
  const { factory, admin, relationship, call, projectId } = await openStoreProject(api, STORE);
  await giveCopyBack(relationship.target.id, factory.organization!.id);
  const boardPrice = async () => (await call('GET', '/catalog/materials') as { code: string; board_price: number }[]).find((board) => board.code === 'CAT-MEL')!.board_price;
  expect(await boardPrice()).toBe(1000);

  await signIn(page, required('ORGANIZATION_GATE_A_OWNER_EMAIL'), 'Browser Gate A');
  const review = async () => {
    await page.goto('/settings');
    await page.getByRole('tab', { name: 'Red de Ventas' }).click();
    await page.getByRole('button', { name: `Ver si ${STORE.name} tiene tus costos` }).click();
    return page.getByRole('dialog', { name: `Tus costos en ${STORE.name}` });
  };

  const modules = async () => await call('GET', '/catalog/modules') as { recipe_withheld?: boolean }[];
  const recipeReview = async (on: typeof page) => on.getByRole('button', { name: `Ver si ${STORE.name} ve tus recetas` }).click();
  expect((await modules()).some((module) => module.recipe_withheld === true)).toBe(false);
  await page.goto('/settings');
  await page.getByRole('tab', { name: 'Red de Ventas' }).click();
  await recipeReview(page);
  await expect(page.getByText(/Primero quitáselos/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ocultar las recetas' })).toHaveCount(0);

  // La tienda todavía no dijo cuánto cobra: sin costos no podría cotizar.
  let dialog = await review();
  await expect(dialog.getByText(/todavía no terminó de definir sus precios al público/)).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Quitar los costos' })).toHaveCount(0);
  await captureWidths(page, '455-quitar-costos-falta');

  await api.changeStoreRetailPolicy(admin.token, { relationship_id: relationship.id, expected_version: 0, currency: 'MXN', markup_percent: 100, products: [], promotions: [],
    rounding: 1, tax_percent: 0, tax_included: false, seller_discount_percent: 0, manager_discount_percent: 0 });
  dialog = await review();
  // La copia trae también los muebles de la fábrica que no se publicaron.
  await expect(dialog.getByText(/precio de compra: la tienda no va a poder/)).toBeVisible();
  const remove = dialog.getByRole('button', { name: 'Quitar los costos' });
  await expect(remove).toBeDisabled();
  await captureWidths(page, '455-quitar-costos-listo');
  await dialog.getByLabel('Entiendo que no se puede deshacer').check();
  await remove.click();
  await expect(page.getByText(`${STORE.name} ya no tiene tus costos.`)).toBeVisible();
  await expect((await review()).getByText(/Esta tienda no tiene tus costos/)).toBeVisible();
  await captureWidths(page, '455-quitar-costos-hecho');

  // La tienda ya no tiene el costo y su obra vale lo mismo: 2 × 2000 + 4000 + 300.
  expect(await boardPrice()).toBe(0);
  await call('POST', `/projects/${projectId}/quote-revisions`, {}, 'store-old-costs-quote-0001');
  await page.getByRole('dialog').getByRole('button', { name: 'Cerrar', exact: true }).last().click();

  // Sin los costos, la receta ya no le hace falta a la tienda para cotizar.
  await recipeReview(page);
  await expect(page.getByText(/ya no puede cambiar cómo se arman/)).toBeVisible();
  const hide = page.getByRole('button', { name: 'Ocultar las recetas' });
  await expect(hide).toBeDisabled();
  await captureWidths(page, '454-ocultar-recetas-listo');
  await page.getByLabel('Entiendo que no se puede deshacer').check();
  await hide.click();
  await expect(page.getByText(`${STORE.name} ya no ve tus recetas.`)).toBeVisible();
  await recipeReview(page);
  await expect(page.getByText(/Esta tienda no ve tus recetas/)).toBeVisible();
  expect((await modules()).every((module) => module.recipe_withheld === true)).toBe(true);
  await page.getByRole('dialog').getByRole('button', { name: 'Cerrar', exact: true }).last().click();
  await page.context().clearCookies();
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  await signIn(page, STORE.admin, STORE.name);
  await page.goto(`/quotes/${projectId}`);
  await expect(page.getByRole('complementary', { name: 'Totales de cotización' })).toContainText('$8,300.00');
});
