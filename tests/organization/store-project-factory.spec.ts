import { expect, test, type Page } from '@playwright/test';
import { GraneteApiClient } from '@granete/storage';
import { releaseFactoryOwner, required } from './support/api';

/**
 * #453 — el vínculo decide qué fábrica hace la obra de una tienda. La vendedora
 * es sólo del equipo de la tienda: nunca entra al de la fábrica.
 */
const STORE_SLUG = 'tienda-vinculada-453';
const STORE_NAME = 'Tienda Vinculada 453';
const SELLER_EMAIL = 'store-factory-seller@example.test';
const ADMIN_EMAIL = 'store-factory-admin@example.test';

async function login(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Email').fill(SELLER_EMAIL);
  await page.getByRole('textbox', { name: 'Contraseña', exact: true }).fill(required('ORGANIZATION_GATE_PASSWORD'));
  await page.getByRole('button', { name: 'Iniciar sesión' }).click();
  await expect(page.locator('.app-topbar__organization-text strong')).toHaveText(STORE_NAME);
  const tour = page.getByRole('dialog', { name: /Tour de Bienvenida/ });
  if (await tour.isVisible()) await tour.getByRole('button', { name: 'Omitir' }).click();
}

async function openNewQuote(page: Page, name: string) {
  await page.goto('/quotes');
  await page.getByRole('button', { name: /Nueva cotización/i }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Nueva cotización' });
  await dialog.getByLabel('Nombre', { exact: true }).fill(name);
  await dialog.getByLabel('Nuevo cliente').check();
  await dialog.getByPlaceholder('Nombre del nuevo cliente').fill(`Cliente ${name}`);
  return dialog;
}

test.describe.serial('#453 la fábrica de una tienda', () => {
  let factoryId = '';
  let factoryToken = '';
  const api = new GraneteApiClient(required('ORGANIZATION_API_BASE'));

  test.beforeAll(async () => {
    const ownerLogin = (org: string) => api.login({
      email: required('ORGANIZATION_GATE_A_OWNER_EMAIL'),
      password: required('ORGANIZATION_GATE_PASSWORD'),
      transport: 'web',
      org,
    });
    const factory = await ownerLogin(required('ORGANIZATION_GATE_ORG_A_SLUG'));
    factoryToken = factory.token;
    await api.provisionOrganization(factoryToken, { name: STORE_NAME, slug: STORE_SLUG, type: 'store', license_plan: 'none' });
    const store = await ownerLogin(STORE_SLUG);
    const invitation = await api.createInvitation(store.token, { email: SELLER_EMAIL, roles: ['vendedor'] }, 'store-453-invite');
    await api.acceptInvitation({
      token: invitation.invitation_token, password: required('ORGANIZATION_GATE_PASSWORD'), name: 'Vendedora 453',
    }, 'store-453-accept');
    factoryId = (await api.listManufacturers(store.token))[0]!.id;
    const adminInvitation = await api.createInvitation(store.token, { email: ADMIN_EMAIL, roles: ['admin'] }, 'store-453-admin-invite');
    const admin = await api.acceptInvitation({
      token: adminInvitation.invitation_token, password: required('ORGANIZATION_GATE_PASSWORD'), name: 'Administradora 453',
    }, 'store-453-admin-accept');
    await releaseFactoryOwner(admin.token);
  });

  test('la única fábrica vinculada queda puesta y recibe la obra', async ({ page }) => {
    await login(page);
    const dialog = await openNewQuote(page, 'Obra Vinculada 453');
    await expect(dialog.getByTestId('project-manufacturer-only')).toHaveText('Browser Gate A');
    await page.screenshot({ path: 'test-results/453-una-fabrica-1280.png' });
    await dialog.getByRole('button', { name: 'Guardar' }).click();
    await expect(page.locator('.project-card__name', { hasText: 'Obra Vinculada 453' })).toBeVisible();

    const response = await fetch(`${required('ORGANIZATION_API_BASE')}/projects`, { headers: { Authorization: `Bearer ${factoryToken}` } });
    const received = (await response.json() as { name: string; manufacturing_organization_id: string }[])
      .filter((project) => project.name === 'Obra Vinculada 453');
    expect(received).toHaveLength(1);
    expect(received[0]!.manufacturing_organization_id).toBe(factoryId);
  });

  test('con varias se elige, y el servidor rechaza la que no está vinculada', async ({ page }) => {
    // La segunda sólo existe en la pantalla: así llega un identificador ajeno.
    await page.route('**/api/manufacturers', async (route) => {
      const response = await route.fetch();
      const items = await response.json() as unknown[];
      await route.fulfill({ response, json: [...items, { id: '99999999-9999-4999-8999-999999999999', name: 'Fábrica sin vínculo' }] });
    });
    await login(page);
    const dialog = await openNewQuote(page, 'Obra Rechazada 453');
    const select = dialog.getByLabel('Fábrica');
    await select.selectOption({ label: 'Fábrica sin vínculo' });
    for (const [width, height] of [[1280, 800], [768, 1024], [390, 844]] as const) {
      await page.setViewportSize({ width, height });
      await select.scrollIntoViewIfNeeded();
      await expect(select).toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: `test-results/453-varias-fabricas-${width}.png` });
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await dialog.getByRole('button', { name: 'Guardar' }).click();
    await expect(page.getByText('Tu taller no tiene un vínculo activo con una fábrica que pueda fabricar esta obra')).toBeVisible();
    await page.screenshot({ path: 'test-results/453-rechazo-1280.png' });
    await page.goto('/quotes');
    await expect(page.locator('.project-card__name', { hasText: 'Obra Vinculada 453' })).toBeVisible();
    await expect(page.locator('.project-card__name', { hasText: 'Obra Rechazada 453' })).toHaveCount(0);
  });
});
