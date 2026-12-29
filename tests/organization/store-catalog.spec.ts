import { expect, test, type Page } from '@playwright/test';
import { GraneteApiClient } from '@granete/storage';
import { platformOwnerTotp, releaseFactoryOwner, required } from './support/api';
import { PUBLISHABLE, publishCatalog, seedPublishableProducts } from './support/publishedCatalog';

/**
 * #454 — la tienda empieza a usar el catálogo de su fábrica, ve qué cambia en
 * una versión nueva, la aplica y deja de usarlo. Servidor y base reales.
 */
const STORE_SLUG = 'tienda-catalogo-454';
const STORE_NAME = 'Tienda Catálogo 454';
const STORE_ADMIN = 'store-catalog-admin@example.test';
const FACTORY_NAME = 'Browser Gate A';

async function capture(page: Page, name: string): Promise<void> {
  for (const [width, height] of [[1280, 800], [768, 1024], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    // El menú lateral se corre con una animación al cambiar el ancho.
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: `test-results/454-tienda-${name}-${width}.png` });
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

test('#454 la tienda usa, actualiza y deja el catálogo de su fábrica', async ({ page }) => {
  test.setTimeout(180_000);
  const password = required('ORGANIZATION_GATE_PASSWORD');
  const api = new GraneteApiClient(required('ORGANIZATION_API_BASE'));
  const login = (email: string, org: string) => api.login({ email, password, transport: 'web', org });
  const owner = required('ORGANIZATION_GATE_A_OWNER_EMAIL');
  const factory = await login(owner, required('ORGANIZATION_GATE_ORG_A_SLUG'));
  // Antes de crear la tienda: arranca con una copia de estos muebles.
  await seedPublishableProducts(factory.token);
  await api.provisionOrganization(factory.token, { name: STORE_NAME, slug: STORE_SLUG, type: 'store', license_plan: 'none' });
  // La preparación común fija los límites de la plataforma, sin red de ventas.
  await api.requestMFAStepUp(factory.token, { scope: 'platform_admin', method: 'totp', code: await platformOwnerTotp().nextFresh() });
  const { version, max_active_members, manufacturing_enabled, sketchup_seats, advanced_audit_enabled } =
    await api.getOrganizationEntitlements(factory.token, factory.organization!.id);
  await api.updateOrganizationEntitlements(factory.token, factory.organization!.id, version, {
    max_active_members, manufacturing_enabled, sketchup_seats, advanced_audit_enabled, sales_network_enabled: true, max_sales_partners: 20,
  });
  const ownerInStore = await login(owner, STORE_SLUG);
  const invitation = await api.createInvitation(ownerInStore.token, { email: STORE_ADMIN, roles: ['admin'] }, 'store-454-invite');
  await api.acceptInvitation({ token: invitation.invitation_token, password, name: 'Administradora 454' }, 'store-454-accept');
  const store = await login(STORE_ADMIN, STORE_SLUG);
  await releaseFactoryOwner(store.token);
  const first = await publishCatalog(api, factory.token, [PUBLISHABLE[0].id]);
  const inUse = async () => (await api.listCatalogSubscriptions(store.token)).items.filter((item) => item.status !== 'ended').map((item) => item.catalog_version);

  await page.goto('/');
  await page.getByLabel('Email').fill(STORE_ADMIN);
  await page.getByRole('textbox', { name: 'Contraseña', exact: true }).fill(password);
  await page.getByRole('button', { name: 'Iniciar sesión' }).click();
  await expect(page.locator('.app-topbar__organization-text strong')).toHaveText(STORE_NAME);
  const tour = page.getByRole('dialog', { name: /Tour de Bienvenida/ });
  if (await tour.isVisible()) await tour.getByRole('button', { name: 'Omitir' }).click();
  const openSettings = async () => {
    await page.goto('/settings');
    await page.getByRole('tab', { name: 'Talleres vinculados' }).click();
  };
  await openSettings();
  const section = page.getByTestId('store-catalog');
  const card = section.getByRole('listitem', { name: `Catálogo de ${FACTORY_NAME}` });

  await test.step('empieza con la versión ofrecida', async () => {
    await expect(card.getByText('Disponible', { exact: true })).toBeVisible();
    await capture(page, 'oferta');
    await card.getByRole('button', { name: 'Empezar a usarlo' }).click();
    await capture(page, 'empezar');
    await page.getByRole('dialog').getByRole('button', { name: 'Empezar a usarlo' }).click();
    await expect(section.getByRole('status')).toContainText(`Ya usás la versión ${first}`);
    expect(await inUse()).toEqual([first]);
  });

  await test.step('ve los muebles y les pone sus datos', async () => {
    await card.getByRole('button', { name: 'Ver muebles' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText(PUBLISHABLE[0].name)).toBeVisible();
    await expect(dialog.getByText(PUBLISHABLE[1].name)).toHaveCount(0);
    await capture(page, 'muebles');
    await dialog.getByRole('button', { name: `Editar ${PUBLISHABLE[0].name}` }).click();
    await dialog.getByLabel('Nombre en tu tienda').fill('Bajo Clásico');
    await dialog.getByLabel(/Precio de referencia/).fill('2450.50');
    await dialog.getByLabel('Mostrarlo como no disponible por ahora').check();
    await capture(page, 'editar');
    await dialog.getByRole('button', { name: 'Guardar' }).click();
    await expect(dialog.getByText('Bajo Clásico', { exact: false }).first()).toBeVisible();
    await expect(dialog.getByText('No disponible', { exact: true })).toBeVisible();
    await expect(dialog.getByText(/2,450\.50/)).toBeVisible();
    await capture(page, 'editado');
    await dialog.getByRole('button', { name: 'Cerrar' }).last().click();
  });

  await test.step('dice cuáles de sus muebles son los de la fábrica', async () => {
    await card.getByRole('button', { name: 'Comparar con los míos' }).click();
    const dialog = page.getByRole('dialog');
    const same = dialog.getByLabel(`Qué es ${PUBLISHABLE[0].name}`);
    await expect(dialog.getByText(`Se fabrica igual que ${PUBLISHABLE[0].name}.`)).toBeVisible();
    await dialog.getByRole('button', { name: /^Marcar como de la fábrica/ }).click();
    await expect(same).toHaveValue('linked');
    await dialog.getByLabel(`Qué es ${PUBLISHABLE[1].name}`).selectOption({ label: 'Es propio de la tienda' });
    await capture(page, 'copias');
    await dialog.getByRole('button', { name: 'Guardar 2 decisiones' }).click();
    await expect(dialog.getByText('Guardaste 2 decisiones.')).toBeVisible();
    await dialog.getByLabel('Ver sólo los que faltan decidir').check();
    await expect(same).toHaveCount(0);
    const [subscription] = (await api.listCatalogSubscriptions(store.token)).items;
    expect((await api.listStoreCatalogCopies(store.token, subscription!.id)).summary).toMatchObject({ linked: 1, own: 1 });
    await dialog.getByRole('button', { name: 'Cerrar' }).last().click();
  });

  const second = await publishCatalog(api, factory.token, [PUBLISHABLE[1].id]);
  await test.step('revisa qué cambia y pasa a la versión nueva', async () => {
    expect(await inUse()).toEqual([first]);
    await openSettings();
    await expect(card.getByText(`Hay una versión ${second} con 1 mueble`)).toBeVisible();
    await capture(page, 'novedad');
    await card.getByRole('button', { name: 'Ver qué cambia' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('listitem').filter({ hasText: PUBLISHABLE[0].name })).toContainText('ya no se ofrece No es compatible con la anterior');
    await expect(dialog.getByRole('listitem').filter({ hasText: PUBLISHABLE[1].name })).toContainText('mueble nuevo');
    await expect(dialog.getByText(`Tienen datos propios de tu tienda, que se conservan: ${PUBLISHABLE[0].name}.`)).toBeVisible();
    await capture(page, 'cambios');
    await dialog.getByRole('button', { name: `Usar la versión ${second}` }).click();
    await expect(section.getByRole('status')).toContainText(`Ya usás la versión ${second}`);
    expect(await inUse()).toEqual([second]);
  });

  await test.step('deja de usarlo y puede volver', async () => {
    await card.getByRole('button', { name: 'Dejar de usarlo' }).click();
    await capture(page, 'dejar');
    await page.getByRole('dialog').getByRole('button', { name: 'Dejar de usarlo' }).click();
    await expect(section.getByRole('status')).toContainText('Dejaste de usar');
    await expect(card.getByText('Disponible', { exact: true })).toBeVisible();
    expect(await inUse()).toEqual([]);
  });
});
