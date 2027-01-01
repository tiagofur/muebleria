import { expect, test, type Page } from '@playwright/test';
import { GraneteApiClient } from '@granete/storage';
import { platformOwnerTotp, releaseFactoryOwner, required } from './support/api';
import { secretFromProvisioningUri, TotpProvider } from './support/totp';

/**
 * #459 — los dos talleres manejan su vínculo desde Ajustes. Servidor y base
 * reales; cada comando confirma la identidad de quien administra.
 */
const STORE_SLUG = 'tienda-vinculos-459';
const STORE_NAME = 'Tienda Vínculos 459';
const STORE_ADMIN = 'store-relationships-admin@example.test';
const FACTORY_NAME = 'Browser Gate A';

async function openRelationships(page: Page, email: string, organization: string, tab: string): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('textbox', { name: 'Contraseña', exact: true }).fill(required('ORGANIZATION_GATE_PASSWORD'));
  await page.getByRole('button', { name: 'Iniciar sesión' }).click();
  const current = page.locator('.app-topbar__organization-text strong');
  const choice = page.getByRole('button', { name: new RegExp(organization) });
  await expect(current.or(choice).first()).toBeVisible();
  if (await choice.isVisible()) await choice.click();
  await expect(current).toHaveText(organization);
  const tour = page.getByRole('dialog', { name: /Tour de Bienvenida/ });
  if (await tour.isVisible()) await tour.getByRole('button', { name: 'Omitir' }).click();
  await page.goto('/settings');
  await page.getByRole('tab', { name: tab }).click();
  await expect(page.getByRole('heading', { name: 'Vínculos con otros talleres' })).toBeVisible();
}

/** La primera acción de cada sesión pide el código; las siguientes, no. */
async function confirmIdentity(page: Page, totp: TotpProvider): Promise<void> {
  await page.getByTestId('step-up-code-input').fill(await totp.nextFresh());
  await page.getByRole('button', { name: 'Verificar' }).click();
}

async function capture(page: Page, name: string): Promise<void> {
  for (const [width, height] of [[1280, 800], [768, 1024], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    // El menú lateral se corre con una animación al cambiar el ancho.
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: `test-results/459-${name}-${width}.png` });
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

test('#459 la tienda y la fábrica acuerdan, cambian y cortan su vínculo', async ({ browser }) => {
  test.setTimeout(240_000);
  const api = new GraneteApiClient(required('ORGANIZATION_API_BASE'));
  const login = (email: string, org: string) => api.login({ email, password: required('ORGANIZATION_GATE_PASSWORD'), transport: 'web', org });
  const owner = required('ORGANIZATION_GATE_A_OWNER_EMAIL');
  const factorySlug = required('ORGANIZATION_GATE_ORG_A_SLUG');
  const factory = await login(owner, factorySlug);
  await api.provisionOrganization(factory.token, { name: STORE_NAME, slug: STORE_SLUG, type: 'store', license_plan: 'none' });
  // La preparación común fija los límites de la plataforma, sin red de ventas.
  await api.requestMFAStepUp(factory.token, { scope: 'platform_admin', method: 'totp', code: await platformOwnerTotp().nextFresh() });
  const { version, max_active_members, manufacturing_enabled, sketchup_seats, advanced_audit_enabled } =
    await api.getOrganizationEntitlements(factory.token, factory.organization!.id);
  await api.updateOrganizationEntitlements(factory.token, factory.organization!.id, version, {
    max_active_members, manufacturing_enabled, sketchup_seats, advanced_audit_enabled, sales_network_enabled: true, max_sales_partners: 20,
  });
  const ownerInStore = await login(owner, STORE_SLUG);
  const invitation = await api.createInvitation(ownerInStore.token, { email: STORE_ADMIN, roles: ['admin'] }, 'store-459-invite');
  await api.acceptInvitation({ token: invitation.invitation_token, password: required('ORGANIZATION_GATE_PASSWORD'), name: 'Administradora 459' }, 'store-459-accept');
  const storeAdmin = await login(STORE_ADMIN, STORE_SLUG);
  await releaseFactoryOwner(storeAdmin.token);
  const factor = await api.beginMFAEnrollment(storeAdmin.token, {});
  const storeTotp = new TotpProvider(secretFromProvisioningUri(factor.provisioning_uri));
  await api.verifyMFAEnrollment(storeAdmin.token, factor.factor_id, { code: storeTotp.next() });
  const manufacturers = async () => (await api.listManufacturers(storeAdmin.token)).map((item) => item.name);
  expect(await manufacturers()).toEqual([FACTORY_NAME]);

  const storePage = await (await browser.newContext()).newPage();
  await openRelationships(storePage, STORE_ADMIN, STORE_NAME, 'Talleres vinculados');
  const storeCard = storePage.getByRole('listitem', { name: `Vínculo con ${FACTORY_NAME}` });
  await expect(storeCard.getByText('Activo', { exact: true })).toBeVisible();

  await test.step('quitar un permiso vale al instante', async () => {
    await storeCard.getByRole('button', { name: 'Cambiar permisos' }).click();
    await storePage.getByLabel('Encargar obras a la fábrica').uncheck();
    await expect(storePage.getByText(/vale al instante/)).toBeVisible();
    await capture(storePage, 'permisos');
    await storePage.getByRole('button', { name: 'Aplicar cambio' }).click();
    await confirmIdentity(storePage, storeTotp);
    await expect(storePage.getByText('El cambio ya vale.')).toBeVisible();
    expect(await manufacturers()).toEqual([]);
  });

  await test.step('sumarlo espera a la fábrica', async () => {
    await storeCard.getByRole('button', { name: 'Cambiar permisos' }).click();
    await storePage.getByLabel('Encargar obras a la fábrica').check();
    await storePage.getByRole('button', { name: 'Enviar propuesta' }).click();
    await expect(storeCard.getByText(/Espera la respuesta de/)).toBeVisible();
    expect(await manufacturers()).toEqual([]);
  });

  const factoryPage = await (await browser.newContext()).newPage();
  await openRelationships(factoryPage, owner, FACTORY_NAME, 'Red de Ventas');
  const factoryCard = factoryPage.getByRole('listitem', { name: `Vínculo con ${STORE_NAME}` });
  await test.step('la fábrica revisa y acepta', async () => {
    await factoryCard.getByRole('button', { name: 'Revisar el cambio' }).click();
    await expect(factoryPage.getByRole('dialog').getByText('Encargar obras a la fábrica')).toBeVisible();
    await capture(factoryPage, 'aceptar-cambio');
    await factoryPage.getByRole('button', { name: 'Aceptar cambio' }).click();
    await confirmIdentity(factoryPage, platformOwnerTotp());
    await expect(factoryPage.getByText('Los permisos nuevos ya valen.')).toBeVisible();
    expect(await manufacturers()).toEqual([FACTORY_NAME]);
  });

  await test.step('terminar y volver a vincularse por propuesta', async () => {
    await factoryCard.getByRole('button', { name: 'Terminar' }).click();
    await factoryPage.getByLabel('Motivo').fill('Cambio de condiciones');
    await capture(factoryPage, 'terminar');
    await factoryPage.getByRole('button', { name: 'Terminar vínculo' }).click();
    await expect(factoryPage.getByText('El vínculo terminó.')).toBeVisible();
    expect(await manufacturers()).toEqual([]);

    await storePage.reload();
    await storePage.getByRole('tab', { name: 'Talleres vinculados' }).click();
    await storePage.getByRole('button', { name: 'Proponer vínculo' }).click();
    await storePage.getByLabel('Identificador del otro taller').fill(factorySlug);
    await capture(storePage, 'proponer');
    await storePage.getByRole('button', { name: 'Enviar propuesta' }).click();
    await expect(storeCard.getByText('Espera su respuesta').first()).toBeVisible();

    await factoryPage.reload();
    await factoryPage.getByRole('tab', { name: 'Red de Ventas' }).click();
    await factoryCard.getByRole('button', { name: 'Revisar y aceptar' }).click();
    await factoryPage.getByRole('button', { name: 'Aceptar vínculo' }).click();
    await expect(factoryCard.getByText('Activo', { exact: true })).toBeVisible();
    await factoryPage.getByTestId('relationships').scrollIntoViewIfNeeded();
    await capture(factoryPage, 'fabrica');
    expect(await manufacturers()).toEqual([FACTORY_NAME]);
  });

  await test.step('sólo reactiva quien suspendió', async () => {
    await factoryCard.getByRole('button', { name: 'Suspender' }).click();
    await factoryPage.getByLabel('Motivo').fill('Vacaciones');
    await factoryPage.getByRole('dialog').getByRole('button', { name: 'Suspender' }).click();
    await expect(factoryCard.getByRole('button', { name: 'Reactivar' })).toBeVisible();
    await storePage.reload();
    await storePage.getByRole('tab', { name: 'Talleres vinculados' }).click();
    await expect(storePage.getByText('Motivo: Vacaciones')).toBeVisible();
    await expect(storePage.getByRole('button', { name: 'Reactivar' })).toHaveCount(0);
    await capture(storePage, 'tienda');
    expect(await manufacturers()).toEqual([]);
  });

  await test.step('cada taller lee el historial del vínculo, y sólo nombra a quien conoce', async () => {
    const storeHistory = storePage.getByTestId('relationship-history');
    await storeCard.getByRole('button', { name: /Ver el historial/ }).first().click();
    // Quien creó la tienda fue parte de su equipo: la tienda la conoce por su nombre.
    await expect(storeHistory.getByText('Browser Gate A Owner suspendió el vínculo entre los talleres.')).toBeVisible();
    await expect(storeHistory).toContainText('Vacaciones');
    await expect(storeHistory.getByText('Administradora 459 propuso un vínculo entre dos talleres.')).toBeVisible();
    // Lo del vínculo anterior, que terminó, no se mezcla.
    await expect(storeHistory.getByText(/terminó el vínculo/)).toHaveCount(0);
    await capture(storePage, 'historial');
    await factoryCard.getByRole('button', { name: /Ver el historial/ }).first().click();
    await expect(factoryPage.getByTestId('relationship-history').getByText('Una persona de otro taller propuso un vínculo entre dos talleres.')).toBeVisible();
  });
});
