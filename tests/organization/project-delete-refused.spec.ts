import { expect, test, type Page } from '@playwright/test';
import { APIWorkspaceRepository, GraneteApiClient } from '@granete/storage';
import { GATE_MODULE_A_ID, required } from './support/api';

/**
 * #1846 W3 browser proof: deleting a project the server refuses (it has an
 * accepted quote, #1834) keeps it in the list, shows the server's reason and
 * survives a reload. Real Go + disposable PostgreSQL; no route interception.
 */
const PROJECT_ID = '46000000-0000-4000-8000-000000001846';
const QUOTE_LINE_ID = '46000000-0000-4000-8000-000000001847';
const CUSTOMER_ID = '46000000-0000-4000-8000-000000001848';
const PROJECT_NAME = 'Obra con historia E2E';
const DRAFT_ID = '46000000-0000-4000-8000-000000001849';
const DRAFT_NAME = 'Obra sin historia E2E';

function apiBase(): string {
  return required('ORGANIZATION_API_BASE');
}

async function prepareProjectWithAcceptedQuote(): Promise<void> {
  const client = new GraneteApiClient(apiBase());
  const { token } = await client.login({
    email: required('ORGANIZATION_GATE_A_OWNER_EMAIL'),
    password: required('ORGANIZATION_GATE_PASSWORD'),
    transport: 'web',
    org: required('ORGANIZATION_GATE_ORG_A_SLUG'),
  });
  const repository = new APIWorkspaceRepository(apiBase(), { getAccessToken: () => token });
  const catalog = await repository.getCatalog();
  const module = catalog.modules.find((candidate) => candidate.id === GATE_MODULE_A_ID) ?? catalog.modules[0]!;
  await repository.saveCatalog({
    ...catalog,
    customers: [
      ...(catalog.customers ?? []).filter((customer) => customer.id !== CUSTOMER_ID),
      { id: CUSTOMER_ID, name: 'Cliente Historia E2E', active: true },
    ],
  });
  const now = new Date().toISOString();
  await repository.saveProject({
    id: PROJECT_ID,
    name: PROJECT_NAME,
    customerId: CUSTOMER_ID,
    currency: 'MXN',
    marginFactor: 1.3,
    laborFixedCost: 1000,
    status: 'draft',
    createdAt: now,
    updatedAt: now,
    items: [{ id: QUOTE_LINE_ID, moduleId: module.id, quantity: 1, optionChoices: {} }],
  });
  await client.materializeQuoteLineFurniture(token, PROJECT_ID, QUOTE_LINE_ID, 'gate-1846-materialize');
  const q1 = await client.createInitialProjectQuoteRevision(token, PROJECT_ID, { notes: 'Historia E2E' }, 'gate-1846-q1-create');
  await client.publishProjectQuoteRevision(token, PROJECT_ID, q1.id, 'gate-1846-q1-publish');
  await client.acceptProjectQuoteRevision(token, PROJECT_ID, q1.id, {}, 'gate-1846-q1-accept');
  await repository.saveProject({
    id: DRAFT_ID,
    name: DRAFT_NAME,
    customerId: CUSTOMER_ID,
    currency: 'MXN',
    marginFactor: 1.3,
    laborFixedCost: 0,
    status: 'draft',
    createdAt: now,
    updatedAt: now,
    items: [],
  });
}

async function loginToA(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Email').fill(required('ORGANIZATION_GATE_EMAIL'));
  await page.getByRole('textbox', { name: 'Contraseña', exact: true }).fill(required('ORGANIZATION_GATE_PASSWORD'));
  await page.getByRole('button', { name: 'Iniciar sesión' }).click();
  await expect(page.getByRole('heading', { name: '¿En qué taller vas a trabajar?' })).toBeVisible();
  await page.getByRole('button', { name: /Browser Gate A/ }).click();
  await expect(page.locator('.app-topbar__organization-text strong')).toHaveText('Browser Gate A');
  const welcomeTour = page.getByRole('dialog', { name: /Tour de Bienvenida/ });
  if (await welcomeTour.isVisible()) await welcomeTour.getByRole('button', { name: 'Omitir' }).click();
}

test.describe.serial('#1846 borrado rechazado por el servidor', () => {
  test.beforeAll(async () => {
    await prepareProjectWithAcceptedQuote();
  });

  test('una obra con cotización aceptada no se borra: queda, muestra el motivo y sigue tras recargar', async ({ page }) => {
    test.setTimeout(120_000);
    await loginToA(page);
    await page.goto(`/quotes/${PROJECT_ID}`);
    await expect(page.getByTestId('project-detail')).toBeVisible();

    const deleteResponse = page.waitForResponse(
      (response) => response.request().method() === 'DELETE'
        && new URL(response.url()).pathname.endsWith(`/projects/${PROJECT_ID}`),
    );
    await page.getByTestId('project-detail').getByRole('button', { name: 'Más', exact: true }).click();
    await page.getByRole('menu', { name: 'Más acciones de la cotización' }).getByRole('menuitem', { name: 'Eliminar' }).click();
    await page.getByRole('dialog', { name: 'Eliminar cotización' }).getByRole('button', { name: 'Eliminar' }).click();
    expect((await deleteResponse).status()).toBe(409);

    await expect(page.getByText(/cancelala en su lugar/i)).toBeVisible();
    await expect(page.getByText('Cotización eliminada')).toHaveCount(0);
    await expect(page.getByTestId('project-detail')).toBeVisible();

    await page.reload();
    await expect(page.getByTestId('project-detail')).toBeVisible();
    await page.goto('/quotes');
    await expect(page.getByText(PROJECT_NAME).first()).toBeVisible();
  });

  test('una obra sin historia sí se borra y sale de la lista', async ({ page }) => {
    test.setTimeout(120_000);
    await loginToA(page);
    await page.goto(`/quotes/${DRAFT_ID}`);
    await expect(page.getByTestId('project-detail')).toBeVisible();

    await page.getByTestId('project-detail').getByRole('button', { name: 'Más', exact: true }).click();
    await page.getByRole('menu', { name: 'Más acciones de la cotización' }).getByRole('menuitem', { name: 'Eliminar' }).click();
    await page.getByRole('dialog', { name: 'Eliminar cotización' }).getByRole('button', { name: 'Eliminar' }).click();

    await expect(page.getByText('Cotización eliminada')).toBeVisible();
    await expect(page.getByTestId('project-detail')).toHaveCount(0);
    await page.reload();
    await expect(page.getByText(DRAFT_NAME)).toHaveCount(0);
  });
});
