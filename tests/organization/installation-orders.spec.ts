import { expect, test } from '@playwright/test';
import { GraneteApiClient } from '@granete/storage';
import { Client } from 'pg';
import { releaseFactoryOwner, required } from './support/api';
import { captureWidths, signIn } from './support/browser';
import { openStoreProject } from './support/publishedCatalog';
import { secretFromProvisioningUri, TotpProvider } from './support/totp';

/**
 * #457 — la tienda encarga la instalación a un taller de afuera, que la acepta y
 * la trabaja sin ver la obra. Servidor y base reales.
 */
const STORE = { name: 'Tienda Instala 457', slug: 'tienda-instala-457', admin: 'installation-store@example.test' };
const PARTNER = { name: 'Montajes Sur 457', slug: 'montajes-sur-457', admin: 'installation-partner@example.test' };

async function sql(statement: string, projectId: string): Promise<void> {
  const database = new Client({ connectionString: required('ORGANIZATION_TEST_DATABASE_URL') });
  await database.connect();
  try {
    await database.query(statement, [projectId]);
  } finally {
    await database.end();
  }
}

test('#457 un taller de afuera instala la obra de una tienda', async ({ browser }) => {
  test.setTimeout(240_000);
  const api = new GraneteApiClient(required('ORGANIZATION_API_BASE'));
  const { factory, admin, relationship, call, projectId } = await openStoreProject(api, STORE);
  await api.changeStoreRetailPolicy(admin.token, { relationship_id: relationship.id, expected_version: 0, currency: 'MXN', markup_percent: 100, products: [], promotions: [],
    rounding: 1, tax_percent: 0, tax_included: false, seller_discount_percent: 5, manager_discount_percent: 10 });
  await sql("UPDATE customers SET address = 'Calle 8 #120', phone = '555-1234' WHERE id = (SELECT customer_id FROM projects WHERE id = $1)", projectId);

  // El instalador y su vínculo con la tienda.
  const password = required('ORGANIZATION_GATE_PASSWORD');
  const login = (email: string, org: string) => api.login({ email, password, transport: 'web', org });
  await api.provisionOrganization(factory.token, { name: PARTNER.name, slug: PARTNER.slug, type: 'store', license_plan: 'none' });
  const ownerThere = await login(required('ORGANIZATION_GATE_A_OWNER_EMAIL'), PARTNER.slug);
  const invitation = await api.createInvitation(ownerThere.token, { email: PARTNER.admin, roles: ['admin'] }, 'installer-457-invite');
  await api.acceptInvitation({ token: invitation.invitation_token, password, name: 'Administradora de Montajes' }, 'installer-457-accept');
  const installer = await login(PARTNER.admin, PARTNER.slug);
  // Las pruebas que siguen entran con esa cuenta y esperan un solo taller.
  await releaseFactoryOwner(installer.token);
  const confirm = async (token: string) => {
    const factor = await api.beginMFAEnrollment(token, {});
    const totp = new TotpProvider(secretFromProvisioningUri(factor.provisioning_uri));
    await api.verifyMFAEnrollment(token, factor.factor_id, { code: totp.next() });
    await api.requestMFAStepUp(token, { scope: 'organization_admin', method: 'totp', code: await totp.nextFresh() });
  };
  await confirm(admin.token);
  await confirm(installer.token);
  const link = await api.proposeOrganizationRelationship(admin.token, { type: 'installation_partner', counterparty_slug: PARTNER.slug,
    capabilities: ['installation_order:assign', 'installation_order:execute'] });
  await api.acceptOrganizationRelationship(installer.token, link.id, link.version, { terms_version: link.terms_version });

  const quote = await call('POST', `/projects/${projectId}/quote-revisions`, {}, 'installation-quote-0001') as { id: string };
  await call('POST', `/projects/${projectId}/quote-revisions/${quote.id}:publish`, {}, 'installation-publish-0001');
  await call('POST', `/projects/${projectId}/quote-revisions/${quote.id}:accept`, {}, 'installation-accept-0001');
  let sent = await api.submitManufacturingOrder(admin.token, { relationship_id: relationship.id, quote_revision_id: quote.id });

  const storePage = await (await browser.newContext()).newPage();
  await signIn(storePage, STORE.admin, STORE.name);
  await storePage.goto(`/quotes/${projectId}/reconciliacion?qrev=${quote.id}`);
  const card = storePage.getByTestId('installation-order-panel');
  const dialog = storePage.getByRole('dialog');
  await card.getByRole('button', { name: 'Elegir quién instala' }).click();
  await dialog.getByLabel('Quién instala').selectOption({ label: PARTNER.name });
  await dialog.getByLabel('Desde (opcional)').fill('2099-03-04');
  await dialog.getByLabel('Hasta (opcional)').fill('2099-03-05');
  await dialog.getByLabel('Qué incluye (opcional)').fill('Cocina completa, sin plomería');
  await captureWidths(storePage, '457-tienda-elegir');
  await dialog.getByRole('button', { name: 'Encargar instalación' }).click();
  await expect(dialog.getByRole('alert')).toContainText('falta que la fábrica acepte el pedido');
  sent = await api.startManufacturingOrderReview(factory.token, sent.id, sent.version, {});
  await api.acceptManufacturingOrder(factory.token, sent.id, sent.version, {});
  await dialog.getByRole('button', { name: 'Encargar instalación' }).click();
  await expect(card.getByRole('status')).toHaveText('Elegiste quién instala.');
  await expect(card).toContainText('Falta que acepte');
  await card.scrollIntoViewIfNeeded();
  await captureWidths(storePage, '457-tienda-encargada');

  const page = await (await browser.newContext()).newPage();
  await signIn(page, PARTNER.admin, PARTNER.name);
  await captureWidths(page, '457-instalador-inicio');
  await page.getByTestId('installation-orders-inbox').getByRole('button', { name: 'Ver y contestar' }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });

  // La devuelve, la tienda se entera en su Inicio y se la vuelve a encargar.
  const back = page.getByTestId('assigned-installation');
  await back.getByRole('button', { name: 'Devolver instalación' }).click();
  await page.getByRole('dialog').getByLabel('Por qué').fill('Esa semana no llegamos');
  await page.getByRole('dialog').getByRole('button', { name: 'Devolver instalación' }).click();
  await expect(page.getByText('Nada para instalar')).toBeVisible();
  await storePage.goto('/');
  const inbox = storePage.getByTestId('installation-orders-inbox');
  await expect(inbox).toContainText('Falta elegir quién instala');
  await captureWidths(storePage, '457-tienda-inicio');
  await inbox.getByRole('button', { name: 'Elegir quién instala' }).click();
  await card.getByText('Ver historial').click();
  await expect(card).toContainText('Esa semana no llegamos');
  await card.getByRole('button', { name: 'Elegir quién instala' }).click();
  await dialog.getByLabel('Quién instala').selectOption({ label: PARTNER.name });
  await dialog.getByRole('button', { name: 'Encargar instalación' }).click();
  await expect(card).toContainText('Falta que acepte');

  await page.goto('/');
  await page.getByRole('link', { name: 'Instalaciones' }).click();
  await captureWidths(page, '457-instalador-lista');
  await page.getByRole('listitem', { name: 'Instalación de Cocina Ríos' }).getByRole('button', { name: 'Ver instalación' }).click();
  const screen = page.getByTestId('assigned-installation');
  await expect(screen).toContainText('Los muebles y los datos del cliente aparecen cuando la aceptás.');
  await expect(screen.getByRole('alert')).toHaveCount(0);
  await expect(screen).not.toContainText('Calle 8');
  await captureWidths(page, '457-instalador-por-aceptar');
  await screen.getByRole('button', { name: 'Aceptar' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Aceptar' }).click();
  await expect(screen).toContainText('Calle 8 #120');
  await expect(screen).not.toContainText('$');

  await screen.getByRole('button', { name: 'Programar visita' }).click();
  await screen.getByLabel('Fecha de la visita').fill('2099-03-04');
  await screen.getByLabel('Crew de la visita').fill('Ana, Beto');
  await screen.getByRole('button', { name: 'Programar', exact: true }).click();
  await expect(screen.getByRole('status')).toHaveText('Programaste la visita.');
  await captureWidths(page, '457-instalador-a-cargo');

  // Con una visita abierta la tienda no le saca el trabajo.
  await storePage.reload();
  await expect(card).toContainText('Aceptada');
  await card.getByRole('button', { name: 'Cambiar quién instala' }).click();
  await dialog.getByLabel('Quién instala').selectOption({ label: 'Nosotros' });
  await dialog.getByLabel('Por qué cambia').fill('Vamos nosotros');
  await dialog.getByRole('button', { name: 'Cambiar', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('Hay visitas agendadas o en curso');
  await captureWidths(storePage, '457-tienda-cambiar');

  // Salen de la fábrica.
  await sql("UPDATE project_items SET floor_status = 'loaded' WHERE project_id = $1", projectId);
  await page.reload();
  await screen.getByRole('button', { name: 'Iniciar' }).click();
  await expect(screen.getByRole('status')).toHaveText('Empezó la visita.');
  await screen.getByRole('button', { name: 'Marcar todos instalados' }).click();
  await expect(screen.getByRole('status')).toHaveText('Marcaste 2 muebles instalados.');
  await screen.getByRole('button', { name: 'Completar', exact: true }).click();
  await screen.getByRole('button', { name: 'Guardar' }).click();
  await expect(screen.getByRole('status')).toHaveText('Completaste la visita.');
  await screen.getByRole('button', { name: 'Completar instalación' }).click();
  await expect(screen.getByRole('status')).toHaveText('Completaste la instalación.');
  await screen.getByLabel('Nombre de quien firma la conformidad').fill('Familia Ríos');
  await screen.getByRole('button', { name: 'Registrar conformidad' }).click();
  await expect(screen.getByRole('status')).toHaveText('Registraste la conformidad.');
  await expect(screen.getByRole('button', { name: 'Cerrar proyecto' })).toHaveCount(0);
  await captureWidths(page, '457-instalador-terminada');
});
