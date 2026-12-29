import { expect, test, type Page } from '@playwright/test';
import { GraneteApiClient } from '@granete/storage';
import { required } from './support/api';
import { PUBLISHABLE, seedPublishableProducts } from './support/publishedCatalog';

/**
 * #454 — la fábrica arma, revisa, publica y retira el catálogo de sus tiendas
 * desde Ajustes. Servidor y base reales.
 */
const FACTORY_NAME = 'Browser Gate A';
const [PRODUCT] = PUBLISHABLE;

async function openNetwork(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Email').fill(required('ORGANIZATION_GATE_A_OWNER_EMAIL'));
  await page.getByRole('textbox', { name: 'Contraseña', exact: true }).fill(required('ORGANIZATION_GATE_PASSWORD'));
  await page.getByRole('button', { name: 'Iniciar sesión' }).click();
  const current = page.locator('.app-topbar__organization-text strong');
  const choice = page.getByRole('button', { name: new RegExp(FACTORY_NAME) });
  await expect(current.or(choice).first()).toBeVisible();
  if (await choice.isVisible()) await choice.click();
  await expect(current).toHaveText(FACTORY_NAME);
  const tour = page.getByRole('dialog', { name: /Tour de Bienvenida/ });
  if (await tour.isVisible()) await tour.getByRole('button', { name: 'Omitir' }).click();
  await page.goto('/settings');
  await page.getByRole('tab', { name: 'Red de Ventas' }).click();
  await expect(page.getByRole('heading', { name: 'Catálogo para tus tiendas' })).toBeVisible();
}

async function capture(page: Page, name: string): Promise<void> {
  for (const [width, height] of [[1280, 800], [768, 1024], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    // El menú lateral se corre con una animación al cambiar el ancho.
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: `test-results/454-${name}-${width}.png` });
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

test('#454 la fábrica publica y retira el catálogo de sus tiendas', async ({ page }) => {
  test.setTimeout(180_000);
  const api = new GraneteApiClient(required('ORGANIZATION_API_BASE'));
  const { token } = await api.login({ email: required('ORGANIZATION_GATE_A_OWNER_EMAIL'), password: required('ORGANIZATION_GATE_PASSWORD'),
    transport: 'web', org: required('ORGANIZATION_GATE_ORG_A_SLUG') });
  // Otra prueba puede haber publicado antes: cuenta desde ahí.
  const versions = async () => (await api.listCatalogPublications(token)).items;
  await seedPublishableProducts(token);
  const before = Math.max(0, ...(await versions()).map((item) => item.version ?? 0));

  await openNetwork(page);
  const section = page.getByTestId('catalog-publications');
  await section.getByRole('button', { name: 'Preparar una versión' }).click();
  const editor = page.getByRole('dialog', { name: 'Muebles que ofrecés a tus tiendas' });
  await editor.getByRole('button', { name: 'Elegir los que se ven' }).click();
  await editor.getByLabel(/Notas de la versión/).fill('Temporada 2027');
  await capture(page, 'elegir');
  await editor.getByRole('button', { name: 'Guardar y revisar' }).click();
  const review = page.getByRole('dialog', { name: 'Revisar antes de publicar' });
  await expect(review).toBeVisible();
  // El mueble del gate no tiene composición: lo dice y no deja publicar.
  await expect(review.getByText('Mueble real A: le falta parte de su composición. Revisalo en el catálogo.')).toBeVisible();
  await expect(review.getByRole('button', { name: 'Publicar versión' })).toBeDisabled();
  await capture(page, 'falta');
  await review.getByRole('button', { name: 'Volver a elegir' }).click();
  await editor.getByRole('button', { name: 'Quitar los que se ven' }).click();
  await editor.getByLabel(new RegExp(PRODUCT.name)).check();
  await editor.getByRole('button', { name: 'Guardar y revisar' }).click();
  await expect(review.getByText('Falta resolver')).toHaveCount(0);
  await capture(page, 'revisar');
  await review.getByRole('button', { name: 'Publicar versión' }).click();
  await expect(section.getByRole('status')).toContainText(`La versión ${before + 1} está en oferta`);
  const card = section.getByRole('listitem', { name: `Versión ${before + 1}` });
  await expect(card.getByText('En oferta', { exact: true })).toBeVisible();
  await section.scrollIntoViewIfNeeded();
  await capture(page, 'version');
  const published = (await versions()).find((item) => item.version === before + 1);
  expect(published).toMatchObject({ status: 'published', notes: 'Temporada 2027' });
  expect(published!.product_ids).toEqual([PRODUCT.id]);

  await card.getByRole('button', { name: 'Retirar' }).click();
  await page.getByLabel('Motivo').fill('Fin de temporada');
  await capture(page, 'retirar');
  await page.getByRole('button', { name: 'Retirar versión' }).click();
  await expect(card.getByText('Retirada', { exact: true })).toBeVisible();
  await expect(card.getByText('Motivo del retiro: Fin de temporada')).toBeVisible();
  expect((await versions()).find((item) => item.id === published!.id)?.status).toBe('retired');
});
