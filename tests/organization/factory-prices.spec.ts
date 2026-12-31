import { expect, test, type Page } from '@playwright/test';
import { GraneteApiClient } from '@granete/storage';
import { required } from './support/api';
import { PUBLISHABLE, ensureCatalog, openLinkedStore } from './support/publishedCatalog';

/**
 * #455 — la fábrica arma una lista de precios, la activa, se la asigna a una
 * tienda y la retira desde Ajustes. Servidor y base reales.
 */
const STORE = { name: 'Tienda Precios 455', slug: 'tienda-precios-455', admin: 'store-prices-admin@example.test' };
const FACTORY_NAME = 'Browser Gate A';
const [LOW, HIGH] = PUBLISHABLE;

async function capture(page: Page, name: string): Promise<void> {
  for (const [width, height] of [[1280, 800], [768, 1024], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    // El menú lateral se corre con una animación al cambiar el ancho.
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: `test-results/455-fabrica-${name}-${width}.png` });
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

test('#455 la fábrica pone precios a sus tiendas', async ({ page }) => {
  test.setTimeout(180_000);
  const api = new GraneteApiClient(required('ORGANIZATION_API_BASE'));
  const { factory, admin } = await openLinkedStore(api, STORE);
  const offer = await ensureCatalog(api, factory.token, [LOW.id, HIGH.id]);
  const relationship = (await api.listOrganizationRelationships(factory.token)).items.find((item) => item.target.slug === STORE.slug)!;
  // La tienda ve precios de los muebles de la versión que usa.
  await api.createCatalogSubscription(admin.token, { relationship_id: relationship.id, publication_id: offer.id });
  const paid = async () => Object.fromEntries((await api.getStorePrices(admin.token, relationship.id)).products.map((item) => [item.product_id, item.price]));

  await page.goto('/');
  await page.getByLabel('Email').fill(required('ORGANIZATION_GATE_A_OWNER_EMAIL'));
  await page.getByRole('textbox', { name: 'Contraseña', exact: true }).fill(required('ORGANIZATION_GATE_PASSWORD'));
  await page.getByRole('button', { name: 'Iniciar sesión' }).click();
  await expect(page.locator('.app-topbar__organization-text strong')).toHaveText(FACTORY_NAME);
  const tour = page.getByRole('dialog', { name: /Tour de Bienvenida/ });
  if (await tour.isVisible()) await tour.getByRole('button', { name: 'Omitir' }).click();
  await page.goto('/settings');
  await page.getByRole('tab', { name: 'Red de Ventas' }).click();
  const section = page.getByTestId('factory-prices');
  const store = section.getByRole('listitem', { name: `Precios de ${STORE.name}` });
  await expect(store.getByText('No tiene precios.')).toBeVisible();

  await test.step('arma y activa una lista', async () => {
    await section.getByRole('button', { name: 'Preparar una lista' }).click();
    const form = page.getByRole('dialog', { name: 'Lista de precios para tus tiendas' });
    await form.getByLabel('Nombre de la lista').fill('Mayoreo 2027');
    await form.getByLabel(`Cómo se cobra ${LOW.name}`).selectOption({ label: 'Factor propio' });
    await form.getByLabel(`Factor de ${LOW.name}`).fill('2');
    // Si otra prueba ya dejó una lista, el formulario arranca con esos precios.
    await form.getByLabel('Factor general sobre el costo').fill('');
    await form.getByLabel(`Cómo se cobra ${HIGH.name}`).selectOption({ label: 'Factor general' });
    await capture(page, 'armar');
    await form.getByRole('button', { name: 'Guardar y revisar' }).click();
    const review = page.getByRole('dialog', { name: 'Revisar la lista de precios' });
    await expect(review.getByText(`${HIGH.name}: le falta el precio. Poné uno o un factor general.`)).toBeVisible();
    await expect(review.getByRole('button', { name: 'Activar lista' })).toBeDisabled();
    await capture(page, 'falta');
    await review.getByRole('button', { name: 'Volver a la lista' }).click();
    await expect(form.getByLabel(`Factor de ${LOW.name}`)).toHaveValue('2');
    await form.getByLabel(`Cómo se cobra ${HIGH.name}`).selectOption({ label: 'Precio fijo' });
    await form.getByLabel(`Precio de ${HIGH.name}`).fill('1000');
    await form.getByRole('button', { name: 'Guardar y revisar' }).click();
    await expect(review.getByText('$1,000.00 MXN')).toBeVisible();
    await capture(page, 'revisar');
    await review.getByRole('button', { name: 'Activar lista' }).click();
    await expect(section.getByRole('status')).toContainText('está activa');
  });

  await test.step('se la asigna a la tienda con un descuento', async () => {
    await store.getByRole('button', { name: `Elegir precios de ${STORE.name}` }).click();
    const dialog = page.getByRole('dialog', { name: `Precios para ${STORE.name}` });
    await dialog.getByLabel('Descuento sobre la lista (%)').fill('10');
    await dialog.getByLabel('Condiciones de pago (opcional)').fill('50 % al pedir y 50 % al entregar');
    await capture(page, 'asignar');
    await dialog.getByRole('button', { name: 'Ver cuánto paga' }).click();
    await expect(dialog.getByText('$900.00 MXN')).toBeVisible();
    await capture(page, 'vista-previa');
    await dialog.getByRole('button', { name: 'Guardar precios' }).click();
    await expect(store.getByText('Con precios', { exact: true })).toBeVisible();
    await section.scrollIntoViewIfNeeded();
    await capture(page, 'seccion');
    expect((await paid())[HIGH.id]).toBe(900);
  });

  await test.step('al retirarla la tienda queda sin precios', async () => {
    // La más nueva va primero.
    await section.getByRole('button', { name: 'Retirar', exact: true }).first().click();
    await expect(page.getByText(`Se quedan sin precios hasta que les asignes otra: ${STORE.name}.`, { exact: false })).toBeVisible();
    await page.getByLabel('Motivo').fill('Subieron los tableros');
    await capture(page, 'retirar');
    await page.getByRole('button', { name: 'Retirar lista' }).click();
    await expect(store.getByText('Sin precios', { exact: true })).toBeVisible();
    await expect(store.getByText(/Esa lista se retiró o venció/)).toBeVisible();
    await expect(api.getStorePrices(admin.token, relationship.id)).rejects.toMatchObject({ status: 404 });
  });
});
