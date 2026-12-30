import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { expect, test, type Page, type Request } from '@playwright/test';
import { APIWorkspaceRepository, GraneteApiClient } from '@granete/storage';
import { putWorkingCopyCurrent, required } from './support/api';

/**
 * #1895 browser proof: an obra with a canonical release stays in Almacén after
 * its material is authorized, hands over exactly the frozen quantities list by
 * list and can be corrected afterwards. Real Go + disposable PostgreSQL; no
 * route interception.
 */
const id = (n: number) => `18950000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const PROJECT = id(1);
const [CUSTOMER, LINE, BOARD, EDGE, HARDWARE, GROUP, STRUCTURE, COMPONENT, MODULE] =
  [2, 3, 4, 5, 6, 7, 8, 9, 10].map(id) as [string, string, string, string, string, string, string, string, string];
const LISTS = [['herrajes', 'Herrajes', HARDWARE], ['tableros', 'Tableros', BOARD], ['cintillas', 'Cintillas', EDGE]] as const;
type Kind = (typeof LISTS)[number][0];

const apiBase = (): string => required('ORGANIZATION_API_BASE');
let token = '';
const repository = () => new APIWorkspaceRepository(apiBase(), { getAccessToken: () => token });

async function move(kind: Kind, materialId: string, type: 'entrada' | 'salida', quantity: number): Promise<void> {
  await repository().recordStockMovement({ kind, materialId, type, quantity, idempotencyKey: `gate-1895-${randomUUID()}` });
}
async function balance(materialId: string): Promise<number | undefined> {
  return (await repository().getStock()).find((row) => row.materialId === materialId)?.quantity;
}
async function sql(statement: string, values: unknown[]): Promise<void> {
  const { Pool } = await import('pg');
  const pool = new Pool({ connectionString: required('ORGANIZATION_TEST_DATABASE_URL') });
  try {
    expect((await pool.query(statement, values)).rowCount).toBe(1);
  } finally {
    await pool.end();
  }
}

/** Obra just released: nobody touched Engineering or its materials yet. */
async function prepareReleasedObra(): Promise<string> {
  const client = new GraneteApiClient(apiBase());
  token = (await client.login({
    email: required('ORGANIZATION_GATE_A_OWNER_EMAIL'),
    password: required('ORGANIZATION_GATE_PASSWORD'),
    transport: 'web',
    org: required('ORGANIZATION_GATE_ORG_A_SLUG'),
  })).token;
  const repo = repository();
  // The board points at its edge band, so the band is saved first.
  const initial = await repo.getCatalog();
  await repo.saveCatalog({
    ...initial,
    edges: [...initial.edges, { id: EDGE, code: 'E2E-1895-E', name: 'Canto blanco', thicknessMm: 1, costPerMl: 2, active: true }],
  });
  const catalog = await repo.getCatalog();
  const dims = { width: 600, height: 720, depth: 560 };
  await repo.saveCatalog({
    ...catalog,
    customers: [...(catalog.customers ?? []), { id: CUSTOMER, name: 'Cliente García', active: true }],
    hardware: [...catalog.hardware, { id: HARDWARE, code: 'E2E-1895-H', name: 'Bisagra cierre suave', unit: 'piece', costPerUnit: 10, active: true }],
    materials: [...catalog.materials, {
      id: BOARD, code: 'E2E-1895-T', name: 'MDF blanco 18 mm', widthMm: 1830, lengthMm: 2440, thicknessMm: 18,
      grainDefault: false, boardPrice: 100, wastePercent: 0, costPerM2: 100, defaultEdgeBandId: EDGE, active: true,
    }],
    optionGroups: [...catalog.optionGroups, { id: GROUP, code: 'INT1895', name: 'Interior', kind: 'board', required: true, optionIds: [BOARD] }],
    structures: [...(catalog.structures ?? []), { id: STRUCTURE, code: 'E2E-1895-S', name: 'Cuerpo', externalDims: dims, components: [{ componentId: COMPONENT, quantity: 2 }], active: true }],
    components: [...(catalog.components ?? []), {
      id: COMPONENT, code: 'E2E-1895-C', name: 'Panel', placement: 'interno',
      geometry: { kind: 'rectangular_board', lengthMm: 720, widthMm: 560, thicknessMm: 18 },
      defaultEdges: (['L1', 'L2', 'W1', 'W2'] as const).map((side) => ({ side, enabled: side === 'L1' })),
      optionRoles: ['INT1895'], active: true,
    }],
    modules: [...catalog.modules, {
      id: MODULE, code: 'E2E-1895', name: 'Mueble canónico', externalDims: dims, structureId: STRUCTURE, components: [],
      hardwareLines: [{ id: 'gate-1895-line', hardwareId: HARDWARE, quantity: 2, optionRole: '' }],
    }],
  });
  const choices = { INT1895: BOARD };
  const now = new Date().toISOString();
  await repo.saveProject({
    id: PROJECT, name: 'Cocina García', customerId: CUSTOMER, currency: 'MXN', marginFactor: 1.2, laborFixedCost: 0,
    status: 'draft', createdAt: now, updatedAt: now, items: [{ id: LINE, moduleId: MODULE, quantity: 2, optionChoices: choices }],
  });
  const units = await client.materializeQuoteLineFurniture(token, PROJECT, LINE, 'gate-1895-materialize');
  const draft = (await repo.getProjects()).find((p) => p.id === PROJECT)!;
  await repo.saveProject({ ...draft, status: 'accepted' });
  const design = await client.createProjectDesign(token, PROJECT, { name: 'Cocina' }, 'gate-1895-design');
  await putWorkingCopyCurrent(client, token, design.id, {
    items: units.instances.map((unit) => ({
      furniture_instance_id: unit.furniture_instance_id,
      furniture_definition_id: MODULE,
      parameters: { widthMm: 600, heightMm: 720, depthMm: 560 },
      material_choices: choices,
    })),
  });
  const revision = await client.publishDesignRevision(token, design.id, { source_type: 'manual', base_revision_id: null }, 'gate-1895-publish');
  await client.approveDesignRevision(token, design.id, revision.id, 'gate-1895-approve');
  const release = await client.createProductionRelease(token, PROJECT, { design_revision_id: revision.id }, 'gate-1895-release');
  return release.id;
}

/** What the server froze for the release, list by list. */
async function frozenQuantities(): Promise<Record<Kind, number>> {
  const lines = (await repository().getMaterialPlanning(PROJECT)).planning!.requirements!.lines;
  const of = (kind: Kind) => lines.filter((l) => l.kind === kind).reduce((sum, l) => sum + l.quantity, 0);
  return { herrajes: of('herrajes'), tableros: of('tableros'), cintillas: of('cintillas') };
}

async function login(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Email').fill(required('ORGANIZATION_GATE_EMAIL'));
  await page.getByRole('textbox', { name: 'Contraseña', exact: true }).fill(required('ORGANIZATION_GATE_PASSWORD'));
  await page.getByRole('button', { name: 'Iniciar sesión' }).click();
  await page.getByRole('button', { name: /Browser Gate A/ }).click();
  await expect(page.locator('.app-topbar__organization-text strong')).toHaveText('Browser Gate A');
  const tour = page.getByRole('dialog', { name: /Tour de Bienvenida/ });
  if (await tour.isVisible()) await tour.getByRole('button', { name: 'Omitir' }).click();
}

test('#1895 una obra con liberación canónica despacha lo congelado y sigue en Almacén hasta terminar', async ({ page }) => {
  test.setTimeout(180_000);
  const releaseId = await prepareReleasedObra();

  const dispatches: unknown[] = [];
  page.on('request', (request: Request) => {
    if (request.url().endsWith('/picking/dispatch')) dispatches.push(request.postDataJSON());
  });
  const card = page.getByTestId(`purch-project-${PROJECT}`);
  const tab = (label: string) => page.getByRole('tab', { name: new RegExp(`^${label}`) }).click();
  const status = (kind: Kind) => page.getByTestId(`purch-status-${PROJECT}-${kind}`);
  const mark = async (kind: Kind, action: 'mark' | 'unmark', code: number) => {
    const answer = page.waitForResponse((r) => r.url().endsWith(`/picking/${action === 'mark' ? 'dispatch' : 'revert'}`));
    await page.getByTestId(`purch-${action}-${PROJECT}-${kind}`).click();
    expect((await answer).status()).toBe(code);
  };
  const directory = process.env.WAREHOUSE_VISUAL_DIR;
  const shot = async (name: string) => {
    if (!directory) return;
    if (!isAbsolute(directory)) throw new Error('WAREHOUSE_VISUAL_DIR must be absolute');
    await mkdir(directory, { recursive: true });
    await expect(page.locator('.toast')).toHaveCount(0, { timeout: 15_000 });
    await page.evaluate(() => Promise.all(document.getAnimations()
      .filter((a) => a.effect?.getComputedTiming().endTime !== Infinity)
      .map((a) => a.finished.catch(() => undefined))));
    await page.screenshot({ path: join(directory, `${name}.png`), fullPage: true });
  };

  // #1965: from the release to the reservation using only the screen. The
  // first calculation is lost on the way: the obra waits in Almacén.
  await login(page);
  await page.goto('/warehouse');
  await expect(page.getByRole('tab', { name: /^Herrajes/ })).toBeVisible();
  await expect(page.getByText('Cocina García')).toHaveCount(0);
  await page.goto(`/engineering/${PROJECT}?release=${releaseId}`);
  await page.getByTestId('eng-start-engineering').click();
  await page.route('**/materials/derive', (route) => route.abort(), { times: 1 });
  await page.getByTestId('eng-complete-engineering').click();
  await expect(page.getByText('No hubo conexión con el servidor para calcular los materiales. La obra queda en Almacén para reintentar.')).toBeVisible();
  await page.goto('/warehouse');
  const missing = page.getByTestId(`purch-missing-${PROJECT}`);
  await expect(missing).toContainText('Falta calcular materiales');
  await shot('falta-calcular');
  await page.route('**/materials/derive', (route) => route.fulfill({
    status: 409, contentType: 'application/json',
    body: JSON.stringify({ code: 'CONFLICT', message: 'el contenido congelado no está disponible', fieldErrors: {}, requestId: '', retryable: false, details: {} }),
  }), { times: 1 });
  await page.getByTestId(`purch-missing-derive-${PROJECT}`).click();
  await expect(missing.getByRole('alert')).toContainText('el contenido congelado no está disponible');
  await shot('calculo-fallido');
  await page.getByTestId(`purch-missing-derive-${PROJECT}`).click();
  await expect(missing).toHaveCount(0);
  const frozen = await frozenQuantities();
  for (const [kind] of LISTS) expect(frozen[kind], kind).toBeGreaterThan(0);
  // Calculating again changes nothing: same lines, no duplicates.
  await repository().deriveMaterialRequirements(PROJECT, [], { productionReleaseId: releaseId });
  expect(await frozenQuantities()).toEqual(frozen);
  for (const [kind, , material] of LISTS) await move(kind, material, 'entrada', frozen[kind]);
  await page.reload();
  await expect(card).toContainText('Liberación #1 · Diseño R1');
  await expect(status('herrajes')).toHaveText('Pendiente');

  // Reserve and release through the evidence panel: nothing leaves yet.
  await page.getByTestId(`purch-release-${PROJECT}`).click();
  await page.getByTestId(`purch-plan-reserve-${PROJECT}`).click();
  await expect(page.getByTestId(`purch-plan-reserve-${PROJECT}`)).toHaveCount(0);
  await page.getByTestId(`purch-plan-release-${PROJECT}`).click();
  for (const [kind, label, material] of LISTS) {
    await tab(label);
    await expect(status(kind)).toHaveText('Liberada · falta despachar');
    expect(await balance(material)).toBe(frozen[kind]);
  }

  // Short by one: the reason stays on the card and nothing changed.
  await move('herrajes', HARDWARE, 'salida', 1);
  await page.reload();
  await mark('herrajes', 'mark', 409);
  await expect(card.getByRole('alert')).toContainText('stock insuficiente');
  await expect(status('herrajes')).toHaveText('Liberada · falta despachar');
  await shot('despacho-rechazado');
  await move('herrajes', HARDWARE, 'entrada', 1);

  for (const [kind, label] of LISTS) {
    await tab(label);
    await mark(kind, 'mark', 200);
    if (kind === 'herrajes') await expect(status(kind)).toHaveText('Despachado');
    if (kind === 'tableros') await shot('despacho-parcial');
  }
  for (const [, , material] of LISTS) expect(await balance(material)).toBe(0);
  expect((await repository().getMaterialPlanning(PROJECT)).planning!.reservations.every((r) => r.status === 'consumed')).toBe(true);
  // The client named the release and never sent a quantity.
  expect(dispatches).toHaveLength(4);
  for (const body of dispatches) expect(Object.keys(body as object).sort()).toEqual(['material', 'production_release_id', 'project_id']);
  expect((dispatches[0] as { production_release_id: string }).production_release_id).toBe(releaseId);

  // Out of the queue, still at hand to correct; a reload agrees.
  await page.reload();
  await tab('Tableros');
  const complete = page.getByTestId('purch-complete-tableros');
  await expect(complete.getByText('Despacho completo (1)')).toBeVisible();
  await expect(card).toBeHidden();
  await complete.locator('summary').focus();
  await page.keyboard.press('Enter');
  await expect(status('tableros')).toHaveText('Despachado');
  await shot('despacho-completo');
  await mark('tableros', 'unmark', 200);
  await expect(status('tableros')).toHaveText('Liberada · falta despachar');
  expect(await balance(BOARD)).toBe(frozen.tableros);
  await expect(page.getByTestId(`purch-release-${PROJECT}`)).toHaveText('Ver reservas y faltantes');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId(`purch-mark-${PROJECT}-tableros`)).toBeVisible();
  expect((await card.boundingBox())!.width).toBeLessThanOrEqual(390);
  await shot('despacho-movil');
  await page.setViewportSize({ width: 1280, height: 720 });

  // An obra released before the rule: no command creates one any more.
  await sql(
    `UPDATE projects SET material_planning = jsonb_set(material_planning, '{reservations}',
       (SELECT jsonb_agg(r || '{"status":"released"}') FROM jsonb_array_elements(material_planning->'reservations') r)) WHERE id = $1`,
    [PROJECT],
  );
  await page.reload();
  await tab('Tableros');
  await expect(status('tableros')).toHaveText('Liberada sin despacho registrado');
  expect(await balance(BOARD)).toBe(frozen.tableros);
  await shot('liberada-sin-despacho');

  // Lists that left for other requirements stay reachable to be unmarked.
  await sql(
    `UPDATE projects SET material_planning = jsonb_set(material_planning, '{requirements,release_id}', '"otra-liberacion"') WHERE id = $1`,
    [PROJECT],
  );
  await page.reload();
  await tab('Cintillas');
  await expect(card).toContainText('Esta lista salió con una planificación anterior');
  await mark('cintillas', 'unmark', 200);
  await expect(card).toHaveCount(0);
  expect(await balance(EDGE)).toBe(frozen.cintillas);
});
