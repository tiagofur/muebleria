import { expect, test, type Page } from '@playwright/test';
import { calcProjectBreakdown } from '@granete/domain';
import { APIWorkspaceRepository, GraneteApiClient } from '@granete/storage';
import { GATE_MODULE_A_ID, moduleCreatePayload, putWorkingCopyCurrent, required } from './support/api';

/**
 * #1884 — a furniture designed with 4 shelves (its definition defaults to 1)
 * shows the SERVER price in the list, the detail and the presentation. The browser's
 * own calculation prices the default, so it must never reach the screen.
 */

const MATERIAL_ID = '18840000-0000-4000-8000-000000000001';
const GROUP_ID = '18840000-0000-4000-8000-000000000002';
const SHELF_ID = '18840000-0000-4000-8000-000000000003';
const STRUCTURE_ID = '18840000-0000-4000-8000-000000000004';
const MODULE_ID = '18840000-0000-4000-8000-000000000005';
const ROLE = 'PRECIO1884';

const money = (text: string | null) => Number((text ?? '').replace(/[^0-9.]/g, ''));

async function loginToOrganization(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Email').fill(required('ORGANIZATION_GATE_A_OWNER_EMAIL'));
  await page.getByRole('textbox', { name: 'Contraseña', exact: true }).fill(required('ORGANIZATION_GATE_PASSWORD'));
  await page.getByRole('button', { name: 'Iniciar sesión' }).click();
  await expect(page.locator('.app-topbar__organization-text strong')).toHaveText('Browser Gate A');
  const welcomeTour = page.getByRole('dialog', { name: /Tour de Bienvenida/ });
  if (await welcomeTour.isVisible()) await welcomeTour.getByRole('button', { name: 'Omitir' }).click();
}

test('1884: la web muestra el precio del servidor de un mueble con parámetros', async ({ page }) => {
  test.setTimeout(60_000);
  const apiBase = required('ORGANIZATION_API_BASE');
  const client = new GraneteApiClient(apiBase);
  const { token } = await client.login({
    email: required('ORGANIZATION_GATE_A_OWNER_EMAIL'),
    password: required('ORGANIZATION_GATE_PASSWORD'),
    transport: 'web',
    org: required('ORGANIZATION_GATE_ORG_A_SLUG'),
  });
  const repository = new APIWorkspaceRepository(apiBase, { getAccessToken: () => token });

  const catalog = await repository.getCatalog();
  const template = catalog.modules.find((m) => m.id === GATE_MODULE_A_ID) ?? catalog.modules[0]!;
  const depthMm = template.externalDims?.depth || 590;
  await repository.saveCatalog({
    ...catalog,
    materials: [
      ...catalog.materials,
      { id: MATERIAL_ID, code: 'P1884-MAT', name: 'Tablero precio 1884', widthMm: 1830, lengthMm: 2440, thicknessMm: 18, grainDefault: true, boardPrice: 1000, wastePercent: 0, costPerM2: 1000, active: true },
    ],
    optionGroups: [
      ...catalog.optionGroups,
      { id: GROUP_ID, code: ROLE, name: 'Cuerpo 1884', kind: 'board', required: true, optionIds: [MATERIAL_ID] },
    ],
    components: [
      ...(catalog.components ?? []),
      {
        id: SHELF_ID,
        code: 'P1884-SHELF',
        name: 'Estante 1884',
        placement: 'interno',
        geometry: { kind: 'rectangular_board', lengthMm: depthMm, widthMm: 600, thicknessMm: 18, lengthFormula: 'D', widthFormula: 'W' },
        defaultEdges: (['L1', 'L2', 'W1', 'W2'] as const).map((side) => ({ side, enabled: false })),
        optionRoles: [ROLE],
        active: true,
      },
    ],
    structures: [
      ...(catalog.structures ?? []),
      { id: STRUCTURE_ID, code: 'P1884-STRUCT', name: 'Cuerpo 1884', externalDims: { width: 600, height: 720, depth: depthMm }, components: [], active: true },
    ],
    modules: [
      ...catalog.modules,
      {
        ...moduleCreatePayload(template),
        id: MODULE_ID,
        code: 'P1884-MOD',
        name: 'Librero 1884',
        structureId: STRUCTURE_ID,
        components: [{ componentId: SHELF_ID, quantity: 1 }],
        hardwareLines: [],
        externalDims: { width: 600, height: 720, depth: depthMm },
        parameterDefinitions: [
          {
            name: 'shelfCount',
            label: 'Cantidad de estantes',
            type: 'number',
            defaultValue: 1,
            required: true,
            min: 0,
            max: 8,
            integer: true,
            unit: 'count',
            category: 'configuration',
            binding: { version: 1, kind: 'componentQuantity', componentId: SHELF_ID },
          },
        ],
      },
    ],
  });

  const boot = await client.bootstrapProjectDesign(token, {
    projectName: 'Obra precio 1884',
    designName: 'Diseño 1884',
    newCustomer: { name: 'Cliente 1884' },
  }, 'gate-1884-bootstrap');
  const projectId = boot.binding.project.id;
  const designId = boot.binding.design.id;
  const furniture = await client.createProjectFurnitureInstance(
    token, projectId, { furniture_definition_id: MODULE_ID }, 'gate-1884-furniture',
  );
  await putWorkingCopyCurrent(client, token, designId, {
    items: [{
      furniture_instance_id: furniture.id,
      furniture_definition_id: MODULE_ID,
      parameters: { widthMm: 600, heightMm: 720, depthMm, shelfCount: 4 },
      material_choices: { [ROLE]: MATERIAL_ID },
    }],
  });
  const projection = await client.getDesignCommercialProjection(token, projectId, designId);
  const quote = await client.createInitialDesignQuoteRevision(token, projectId, designId, {
    workingVersion: projection.workingVersion,
    workingFingerprint: projection.workingFingerprint,
  }, 'gate-1884-create-initial-quote');
  const quoted = quote.commercialSnapshot!.breakdown.salePrice;

  // The case is only meaningful while the browser alone would say otherwise.
  const project = (await repository.getProject(projectId))!;
  const localDefault = calcProjectBreakdown(project, await repository.getCatalog()).salePrice;
  expect(Math.abs(quoted - localDefault)).toBeGreaterThan(1);

  await loginToOrganization(page);
  await page.goto('/quotes');
  const cardPrice = page.getByTestId(`project-card-${projectId}`).locator('.project-card__price-value');
  await expect.poll(async () => money(await cardPrice.textContent())).toBeCloseTo(quoted, 2);

  await page.goto(`/quotes/${projectId}`);
  const chromeTotal = page.getByTestId('project-detail-total').locator('.workspace-chrome__total-value');
  await expect.poll(async () => money(await chromeTotal.textContent())).toBeCloseTo(quoted, 2);


  // Quote history unreachable: the live price still comes from the server…
  await page.route('**/quote-revisions**', (route) => route.fulfill({ status: 500, body: '{}' }));
  const presentedTotal = async () => {
    await page.goto(`/quotes/${projectId}`);
    await expect(page.getByTestId('breakdown-error')).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('project-chrome-actions').getByRole('button', { name: /^Más/ }).click();
    await page.getByRole('menuitem', { name: 'Presentar al cliente' }).click();
    return page.getByTestId('project-presentation-total');
  };
  const live = await presentedTotal();
  await expect.poll(async () => money(await live.textContent())).toBeCloseTo(quoted, 2);

  // …and without it there is no total, instead of the default one.
  await page.route('**/calculate', (route) => route.fulfill({ status: 500, body: '{}' }));
  const refused = page.waitForResponse((r) => r.url().endsWith(`/projects/${projectId}/calculate`));
  const none = await presentedTotal();
  await refused;
  await expect(none).toHaveText('—');
});
