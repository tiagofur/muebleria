import { expect, test, type Page } from '@playwright/test';
import ExcelJS from 'exceljs';
import { APIWorkspaceRepository, GraneteApiClient } from '@granete/storage';
import { allowLoggedOutSessionProbe, collectBrowserErrors } from './support/browserErrors';
import { GATE_MODULE_A_ID, moduleCreatePayload, putWorkingCopyCurrent, required } from './support/api';

// #1990 — the workshop reads the hardware its release bought: the gola of one
// furniture, the handle of the other, and never the handle the gola replaced.

const id = (n: number): string => `19900000-0000-4000-8000-00000000000${n}`;
const [PROJECT, LINE, CUSTOMER, BOARD, SIDE, DOOR, STRUCTURE, MODULE, HANDLE] = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(id) as [
  string, string, string, string, string, string, string, string, string,
];
const PROFILE = '19900000-0000-4000-8000-000000000010';
const BODY = 'CUERPO-1990';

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

test('1990: Ingeniería, Producción y el archivo muestran la gola liberada y no la jaladera que reemplaza', async ({ page }) => {
  test.setTimeout(180_000);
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
  const depth = template.externalDims?.depth || 590;
  const externalDims = { width: 600, height: 720, depth };
  // Other specs of the shard seed the same SKU: adopt the existing row.
  const golaBar = catalog.hardware.find((h) => h.code === '8006')?.id ?? '19900000-0000-4000-8000-000000000011';
  // Without JALADERA in the group nobody could choose the handle.
  const handles = catalog.optionGroups.find((g) => g.code === 'JALADERA');
  const component = (componentId: string, code: string, placement: 'puerta' | 'base', lengthMm: number) => ({
    id: componentId, code, name: code, placement, defaultEdges: [], optionRoles: [BODY], active: true,
    geometry: { kind: 'rectangular_board' as const, lengthMm, widthMm: 560, thicknessMm: 18 },
    ...(placement === 'base' ? { construction: { constructiveRole: 'lateral' as const } } : {}),
  });
  await repository.saveCatalog({
    ...catalog,
    materials: [...catalog.materials, {
      id: BOARD, code: 'TAB-1990', name: 'Tablero 1990', widthMm: 1830, lengthMm: 2440, thicknessMm: 18,
      grainDefault: false, boardPrice: 100, wastePercent: 0, costPerM2: 100, active: true,
    }],
    hardware: [...catalog.hardware.filter((h) => h.id !== golaBar),
      { id: golaBar, code: '8006', name: 'Perfil GOLA L 8006', unit: 'meter' as const, costPerUnit: 100, active: true },
      { id: HANDLE, code: 'JAL-1990', name: 'Jaladera barra 1990', unit: 'piece' as const, costPerUnit: 30, active: true }],
    optionGroups: [...catalog.optionGroups.filter((g) => g.code !== 'JALADERA'),
      { id: '19900000-0000-4000-8000-000000000012', code: BODY, name: 'Cuerpo 1990', kind: 'board' as const, required: true, optionIds: [BOARD] },
      handles
        ? { ...handles, optionIds: [...handles.optionIds, HANDLE] }
        : { id: '19900000-0000-4000-8000-000000000013', code: 'JALADERA', name: 'Jaladera', kind: 'hardware' as const, required: false, optionIds: [HANDLE] }],
    components: [...(catalog.components ?? []), component(SIDE, 'LAT-1990', 'base', 720), component(DOOR, 'PTA-1990', 'puerta', 716)],
    structures: [...(catalog.structures ?? []), {
      id: STRUCTURE, code: 'EST-1990', name: 'Cuerpo 1990', externalDims, active: true,
      components: [{ componentId: SIDE, quantity: 2 }, { componentId: DOOR, quantity: 1 }],
    }],
    modules: [...catalog.modules, {
      ...moduleCreatePayload(template), id: MODULE, code: 'MOD-1990', name: 'Bajo 1990', structureId: STRUCTURE,
      components: [], externalDims,
      hardwareLines: [{ id: '19900000-0000-4000-8000-000000000014', quantity: 1, optionRole: 'JALADERA' }],
    }],
    customers: [...(catalog.customers ?? []), { id: CUSTOMER, name: 'Cliente 1990', active: true }],
  });
  await client.request<unknown>('POST', '/catalog/opening-profiles', {
    token,
    body: {
      id: PROFILE, code: 'GOLA-1990', name: 'Gola 1990', grip_type: 'gola', cross_section_shape: 'L', material: 'aluminum',
      positions: ['top'], front_discount_top_mm: 40, profile_height_mm: 56.5, profile_depth_mm: 27.2,
      datasheet_status: 'verified', body_modifiers: [], active: true,
      bom_members: { profile: { hardware_id: golaBar, rule: 'interior_width', unit: 'meter' } },
    },
  });
  const style = (name: string, recipe: Record<string, string>) =>
    client.request<{ readonly id: string }>('POST', '/catalog/grip-styles', {
      token, body: { name, zone: 'lower', offered: true, isDefault: false, byFurnitureType: { inferior: recipe, alto: recipe } },
    });
  const gola = await style('Gola 1990', { mode: 'gola', topProfileId: PROFILE });
  const handle = await style('Jaladera 1990', { mode: 'handle' });

  const now = new Date().toISOString();
  const choices = { [BODY]: BOARD, JALADERA: HANDLE };
  await repository.saveProject({
    id: PROJECT, name: 'Obra Herrajes 1990', customerId: CUSTOMER, currency: 'MXN', marginFactor: 1.3, laborFixedCost: 0,
    status: 'draft' as const, createdAt: now, updatedAt: now,
    items: [{ id: LINE, moduleId: MODULE, quantity: 2, optionChoices: choices }],
  });
  const { instances } = await client.materializeQuoteLineFurniture(token, PROJECT, LINE, 'release-hardware-1990-line');
  type Grip = { readonly gripVersion: number };
  let grip = await client.request<Grip>('GET', `/projects/${PROJECT}/grip`, { token });
  grip = await client.request<Grip>('PUT', `/projects/${PROJECT}/grip`, { token, body: { gripStyleId: gola.id }, ifMatch: grip.gripVersion });
  await client.request<Grip>('PUT', `/projects/${PROJECT}/grip/furniture`, {
    token, ifMatch: grip.gripVersion,
    body: { overrides: [{ furnitureInstanceId: instances[1]!.furniture_instance_id, gripStyleId: handle.id }] },
  });
  const design = await client.createProjectDesign(token, PROJECT, { name: 'Cocina 1990' }, 'release-hardware-1990-design');
  await putWorkingCopyCurrent(client, token, design.id, {
    items: instances.map((unit) => ({
      furniture_instance_id: unit.furniture_instance_id, furniture_definition_id: MODULE,
      parameters: { widthMm: 600, heightMm: 720, depthMm: depth }, material_choices: choices,
    })),
  });
  const r1 = await client.publishDesignRevision(token, design.id, { source_type: 'manual', base_revision_id: null }, 'release-hardware-1990-r1');
  const q1 = await client.createInitialProjectQuoteRevision(token, PROJECT, { notes: 'Q1' }, 'release-hardware-1990-q1');
  await client.publishProjectQuoteRevision(token, PROJECT, q1.id, 'release-hardware-1990-q1-publish');
  await client.acceptProjectQuoteRevision(token, PROJECT, q1.id, {}, 'release-hardware-1990-q1-accept');
  await client.approveProjectDesignRevisionForProduction(token, PROJECT, design.id, r1.id, { quoteRevisionId: q1.id }, 'release-hardware-1990-approve');
  const release = await client.createProductionRelease(token, PROJECT, { design_revision_id: r1.id, quote_revision_id: q1.id }, 'release-hardware-1990-release');

  const errors = collectBrowserErrors(page, {
    allow: (message, url) => allowLoggedOutSessionProbe(message, url) || message.includes('Failed to load workspace: TypeError: Failed to fetch'),
  });
  await login(page);
  const expectReleasedHardware = async () => {
    const table = page.getByTestId('prod-herrajes-table');
    await expect(table.getByRole('row', { name: /8006/ })).toContainText('0.56', { timeout: 45_000 });
    // One of the two furniture kept its handle: exactly one, not two.
    await expect(table.getByRole('row', { name: /JAL-1990/ }).getByRole('cell').nth(2)).toHaveText('1');
  };
  await page.goto(`/engineering/${PROJECT}?release=${release.id}&tab=herrajes`);
  await expectReleasedHardware();
  await page.goto(`/orders/${PROJECT}/hardware`);
  await expectReleasedHardware();

  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('prod-herrajes-export').click()]);
  const book = new ExcelJS.Workbook();
  await book.xlsx.readFile(await download.path());
  const text = JSON.stringify(book.worksheets.map((sheet) => sheet.getSheetValues()));
  expect(text).toContain('8006');
  expect(text).toContain('JAL-1990');
  await errors.assertEmpty('released hardware list');
});
