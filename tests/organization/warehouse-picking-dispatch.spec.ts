import { randomUUID } from 'node:crypto';
import { expect, test, type Page, type Request } from '@playwright/test';
import { APIWorkspaceRepository, GraneteApiClient } from '@granete/storage';
import { GATE_MODULE_A_ID, required } from './support/api';

/**
 * #680 browser proof: «Marcar despachado» and «Desmarcar» are ONE request each.
 * A refused dispatch leaves the warehouse as it was, an accepted one survives a
 * reload with its reservation consumed. Real Go + disposable PostgreSQL; no
 * route interception.
 */
const PROJECT_ID = '68000000-0000-4000-8000-000000000001';
const CUSTOMER_ID = '68000000-0000-4000-8000-000000000002';
const MODULE_ID = '68000000-0000-4000-8000-000000000003';
const LINE_ID = '68000000-0000-4000-8000-000000000004';
const HW_A = '68000000-0000-4000-8000-00000000000a';
const HW_B = '68000000-0000-4000-8000-00000000000b';

const apiBase = (): string => required('ORGANIZATION_API_BASE');
let token = '';

function repository(): APIWorkspaceRepository {
  return new APIWorkspaceRepository(apiBase(), { getAccessToken: () => token });
}

async function receive(materialId: string, quantity: number): Promise<void> {
  await repository().recordStockMovement({ kind: 'herrajes', materialId, type: 'entrada', quantity, idempotencyKey: `gate-680-${randomUUID()}` });
}

async function balances(): Promise<[number | undefined, number | undefined]> {
  const rows = await repository().getStock();
  const of = (id: string) => rows.find((row) => row.materialId === id)?.quantity;
  return [of(HW_A), of(HW_B)];
}

async function reservation(): Promise<string | undefined> {
  return (await repository().getMaterialPlanning(PROJECT_ID)).planning?.reservations[0]?.status;
}

async function prepareWarehouse(): Promise<void> {
  const login = await new GraneteApiClient(apiBase()).login({
    email: required('ORGANIZATION_GATE_A_OWNER_EMAIL'),
    password: required('ORGANIZATION_GATE_PASSWORD'),
    transport: 'web',
    org: required('ORGANIZATION_GATE_ORG_A_SLUG'),
  });
  token = login.token;
  const repo = repository();
  const catalog = await repo.getCatalog();
  const template = catalog.modules.find((module) => module.id === GATE_MODULE_A_ID) ?? catalog.modules[0]!;
  await repo.saveCatalog({
    ...catalog,
    customers: [...(catalog.customers ?? []), { id: CUSTOMER_ID, name: 'Cliente Despacho E2E', active: true }],
    hardware: [
      ...catalog.hardware,
      { id: HW_A, code: 'E2E-680-A', name: 'Bisagra despacho', unit: 'piece', costPerUnit: 10, active: true },
      { id: HW_B, code: 'E2E-680-B', name: 'Corredera despacho', unit: 'piece', costPerUnit: 10, active: true },
    ],
    modules: [
      ...catalog.modules,
      {
        ...template,
        id: MODULE_ID,
        code: 'E2E-680',
        name: 'Mueble despacho',
        hardwareLines: [
          { id: 'gate-680-line-a', hardwareId: HW_A, quantity: 2, optionRole: '' },
          { id: 'gate-680-line-b', hardwareId: HW_B, quantity: 1, optionRole: '' },
        ],
      },
    ],
  });
  const now = new Date().toISOString();
  await repo.saveProject({
    id: PROJECT_ID,
    name: 'Obra despacho E2E',
    customerId: CUSTOMER_ID,
    currency: 'MXN',
    marginFactor: 1.3,
    laborFixedCost: 0,
    status: 'draft',
    createdAt: now,
    updatedAt: now,
    items: [{ id: LINE_ID, moduleId: MODULE_ID, quantity: 2, optionChoices: {} }],
  });
  // A pre-Digital-Thread obra already sent by engineering, with material
  // reserved: today's commands no longer create one, so the row is seeded.
  const { Pool } = await import('pg');
  const pool = new Pool({ connectionString: required('ORGANIZATION_TEST_DATABASE_URL') });
  try {
    const updated = await pool.query(
      `UPDATE projects SET status = 'accepted', engineering_log = $2::jsonb, material_planning = $3::jsonb WHERE id = $1`,
      [
        PROJECT_ID,
        JSON.stringify({ started_by: 'gate', started_at: now, sent_to_production_by: 'gate', sent_to_production_at: now, revision: 1 }),
        JSON.stringify({
          id: 'mp-gate-680',
          project_id: PROJECT_ID,
          reservations: [{ id: 'res-gate-680', kind: 'herrajes', material_id: HW_A, quantity: 4, status: 'active', reserved_at: now }],
          createdAt: now,
        }),
      ],
    );
    expect(updated.rowCount).toBe(1);
  } finally {
    await pool.end();
  }
  await receive(HW_A, 10);
  await receive(HW_B, 1);
}

async function openWarehouse(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Email').fill(required('ORGANIZATION_GATE_EMAIL'));
  await page.getByRole('textbox', { name: 'Contraseña', exact: true }).fill(required('ORGANIZATION_GATE_PASSWORD'));
  await page.getByRole('button', { name: 'Iniciar sesión' }).click();
  await expect(page.getByRole('heading', { name: '¿En qué taller vas a trabajar?' })).toBeVisible();
  await page.getByRole('button', { name: /Browser Gate A/ }).click();
  await expect(page.locator('.app-topbar__organization-text strong')).toHaveText('Browser Gate A');
  const welcomeTour = page.getByRole('dialog', { name: /Tour de Bienvenida/ });
  if (await welcomeTour.isVisible()) await welcomeTour.getByRole('button', { name: 'Omitir' }).click();
  await page.goto('/warehouse');
  await expect(page.getByTestId(`purch-project-${PROJECT_ID}`)).toBeVisible();
}

test('#680 el despacho de una lista es una sola operación: entera o nada', async ({ page }) => {
  test.setTimeout(120_000);
  await prepareWarehouse();
  const writes: string[] = [];
  page.on('request', (request: Request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() !== 'GET' && /\/(picking|stock|materials)(\/|$)/.test(path)) writes.push(path.replace(/^.*\/api/, ''));
  });
  const status = page.getByTestId(`purch-status-${PROJECT_ID}-herrajes`);
  const answer = (action: string) => page.waitForResponse((response) => response.url().endsWith(`/picking/${action}`));
  await openWarehouse(page);

  // The second line is short: nothing leaves, the screen says why.
  let response = answer('dispatch');
  await page.getByTestId(`purch-mark-${PROJECT_ID}-herrajes`).click();
  expect((await response).status()).toBe(409);
  await expect(page.getByText('stock insuficiente: faltan 1')).toBeVisible();
  await expect(status).toContainText('Pendiente');
  expect(await balances()).toEqual([10, 1]);
  expect(await reservation()).toBe('active');

  await receive(HW_B, 5);
  response = answer('dispatch');
  await page.getByTestId(`purch-mark-${PROJECT_ID}-herrajes`).click();
  expect((await response).status()).toBe(200);
  await expect(status).toContainText('Despachado');
  await expect(page.getByTestId(`purch-stock-chip-herrajes-${HW_A}`)).toContainText('stock 6');
  expect(await balances()).toEqual([6, 4]);
  expect(await reservation()).toBe('consumed');
  await page.reload();
  await expect(status).toContainText('Despachado');

  response = answer('revert');
  await page.getByTestId(`purch-unmark-${PROJECT_ID}-herrajes`).click();
  expect((await response).status()).toBe(200);
  await expect(status).toContainText('Pendiente');
  expect(await balances()).toEqual([10, 6]);
  await page.reload();
  await expect(status).toContainText('Pendiente');

  expect(writes).toEqual(['/picking/dispatch', '/picking/dispatch', '/picking/revert']);
});
