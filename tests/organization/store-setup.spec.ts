import { expect, test } from '@playwright/test';
import { GraneteApiClient } from '@granete/storage';
import { releaseFactoryOwner, required } from './support/api';
import { captureWidths, signIn } from './support/browser';
import { openStoreProject } from './support/publishedCatalog';

/**
 * #459 — la fábrica crea una tienda, ve qué le falta para cotizar y la lleva
 * hasta que está lista. Servidor y base reales.
 */
const STORE = { name: 'Tienda Guiada 459', slug: 'tienda-guiada-459', admin: 'store-setup-admin@example.test' };
const FRESH = 'Tienda Recién Creada 459';
const FRESH_ADMIN = 'store-setup-fresh@example.test';

test.use({ actionTimeout: 15_000 });

test('#459 los pasos llevan a una tienda hasta su primera cotización', async ({ page }) => {
  test.setTimeout(150_000);
  const api = new GraneteApiClient(required('ORGANIZATION_API_BASE'));
  // Le falta sólo definir lo que cobra.
  const { factory, admin, relationship } = await openStoreProject(api, STORE);

  await signIn(page, required('ORGANIZATION_GATE_A_OWNER_EMAIL'), 'Browser Gate A');
  const network = async () => {
    await page.goto('/settings');
    await page.getByRole('tab', { name: 'Red de Ventas' }).click();
  };
  const guided = page.getByRole('listitem', { name: `Puesta en marcha con ${STORE.name}` });
  const dialog = page.getByTestId('store-setup-dialog');
  await network();

  // Una tienda recién creada: los pasos se abren desde el aviso.
  await page.getByLabel('Nombre', { exact: true }).fill(FRESH);
  await page.getByRole('button', { name: 'Crear organización' }).click();
  await page.getByRole('button', { name: 'Ver qué le falta para cotizar' }).click();
  await expect(dialog.getByText('Hasta terminar no puede cotizar.')).toBeVisible();
  await expect(dialog.getByRole('listitem').filter({ hasText: 'Equipo de la tienda' })).toContainText('Todavía no entró nadie');
  await expect(dialog.getByRole('listitem').filter({ hasText: 'Muebles confirmados' })).toContainText('Primero hace falta: la tienda usa el catálogo.');
  await captureWidths(page, '459-pasos-tienda-nueva');
  await expect(dialog.getByRole('button', { name: /^Entrar e invitar/ })).toBeVisible();
  await dialog.getByRole('button', { name: 'Ir a Precios de compra' }).click();
  await expect(page.getByRole('heading', { name: 'Precios para tus tiendas' })).toBeFocused();

  // Entra su administradora y sale quien la creó, para no dejarle dos talleres a los demás specs.
  const password = required('ORGANIZATION_GATE_PASSWORD');
  const fresh = (await api.listFactoryOrganizations(factory.token)).find((organization) => organization.name === FRESH)!;
  const creator = await api.login({ email: required('ORGANIZATION_GATE_A_OWNER_EMAIL'), password, transport: 'web', org: fresh.slug });
  const invitation = await api.createInvitation(creator.token, { email: FRESH_ADMIN, roles: ['admin'] }, 'store-setup-fresh-invite');
  await api.acceptInvitation({ token: invitation.invitation_token, password, name: 'Administradora nueva' }, 'store-setup-fresh-accept');
  await releaseFactoryOwner((await api.login({ email: FRESH_ADMIN, password, transport: 'web', org: fresh.slug })).token);

  await expect(guided).toContainText('6 de 7 pasos · sigue: Precios al público');
  await guided.getByRole('button').click();
  // La dueña de la fábrica ya no es parte de esta tienda: el paso le toca a ella.
  await expect(dialog.getByRole('listitem').filter({ hasText: 'Precios al público' })).toContainText('Lo hace la tienda en Ajustes, Talleres vinculados.');

  // En la tienda, la misma guía lleva a sus precios.
  const switchTo = async (email: string, organization: string) => {
    await page.context().clearCookies();
    await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
    await signIn(page, email, organization);
  };
  await switchTo(STORE.admin, STORE.name);
  await page.goto('/settings');
  await page.getByRole('tab', { name: 'Talleres vinculados' }).click();
  await page.getByRole('button', { name: /^Ver los pasos con/ }).click();
  await dialog.getByRole('button', { name: 'Ir a Precios al público' }).click();
  await expect(page.getByRole('heading', { name: 'Precios de compra y de venta' })).toBeFocused();
  await captureWidths(page, '459-pasos-tienda');
  await api.changeStoreRetailPolicy(admin.token, { relationship_id: relationship.id, expected_version: 0, currency: 'MXN', markup_percent: 100, products: [], promotions: [],
    rounding: 1, tax_percent: 0, tax_included: false, seller_discount_percent: 0, manager_discount_percent: 0 });
  await page.reload();
  await page.getByRole('tab', { name: 'Talleres vinculados' }).click();
  await expect(page.getByTestId('store-catalog')).toContainText('Usás la versión');
  await expect(page.getByTestId('store-setup')).toHaveCount(0);

  await switchTo(required('ORGANIZATION_GATE_A_OWNER_EMAIL'), 'Browser Gate A');
  await network();
  await expect(guided).toContainText('Lista para cotizar');
});
