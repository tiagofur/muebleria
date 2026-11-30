/**
 * #1452 — herraje distinto por copia en una pieza repetida: E2E navegador
 * real (Chromium + Go + PostgreSQL, sin mocks).
 *
 * Caso del owner: «costados × 2, uno izq y otro der — ¿cómo agrego un
 * herraje a cada costado?». En el editor de la estructura (donde viven los
 * costados), la jaladera del lateral × 2 se dirige a la Copia 1 y «Duplicar espejada» crea el gemelo
 * en la Copia 2 (cara opuesta, registro independiente). Se prueba:
 *   1. la autoría en el navegador real y el PUT de la estructura;
 *   2. el readback por API (copyIndex 0/front y 1/back) y tras recargar la
 *      pantalla («Aplica a» muestra cada copia);
 *   3. la resolución del SERVIDOR (preview de autoría contra el catálogo
 *      vivo): cada tablero copia lleva SÓLO su herraje — nunca los dos en
 *      los dos costados.
 */
import { expect, test, type Page } from '@playwright/test';
import { required } from './support/api';

const apiBase = required('ORGANIZATION_API_BASE');
const password = required('ORGANIZATION_GATE_PASSWORD');

const HW_ID = '09690000-0000-4000-8000-000000001452';
const HW_CODE = 'COPIA-JAL-1452';
const SIDE_ID = '09690000-0000-4000-8000-000000001453';
const SIDE_CODE = 'COPIA-LAT-1452';
const STRUCTURE_ID = '09690000-0000-4000-8000-000000001455';
const STRUCTURE_CODE = 'COPIA-CUERPO-1452';
const MODULE_ID = '09690000-0000-4000-8000-000000001454';
const MODULE_CODE = 'COPIA-MOD-1452';

type Json = Record<string, unknown>;

async function api(
  token: string,
  method: string,
  path: string,
  body?: Json,
): Promise<{ status: number; body: unknown }> {
  const res = await fetch(apiBase + path, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function loginOwner(page: Page): Promise<string> {
  let browserToken: string | null = null;
  page.on('request', (req) => {
    const auth = req.headers().authorization;
    if (auth?.startsWith('Bearer ')) browserToken = auth.slice('Bearer '.length);
  });
  await page.goto('/');
  await page.getByLabel('Email').fill(required('ORGANIZATION_GATE_A_OWNER_EMAIL'));
  await page.getByRole('textbox', { name: 'Contraseña', exact: true }).fill(password);
  await page.getByRole('button', { name: 'Iniciar sesión' }).click();
  await expect(page.locator('.app-topbar__organization-text strong')).toHaveText('Browser Gate A');
  const welcomeTour = page.getByRole('dialog', { name: /Tour de Bienvenida/ });
  if (await welcomeTour.isVisible()) await welcomeTour.getByRole('button', { name: 'Omitir' }).click();
  expect(browserToken, 'browser session token').toBeTruthy();
  return browserToken ?? '';
}

async function pickCombobox(page: Page, testId: string, label: RegExp): Promise<void> {
  const picker = page.getByTestId(testId);
  await picker.getByRole('button').click();
  await picker.getByRole('option', { name: label }).click();
  await expect(picker.getByRole('option', { name: label })).toHaveCount(0);
}

/** Fixture autocontenida: la jaladera, el lateral, una estructura con el lateral × 2 y el módulo que la usa. */
async function seed(token: string): Promise<void> {
  const hw = await api(token, 'POST', '/catalog/hardware', {
    id: HW_ID, code: HW_CODE, name: 'Jaladera por copia', unit: 'piece', cost_per_unit: 10, active: true,
    preview_shape: 'knob', preview_diameter_mm: 32, preview_projection_mm: 25,
  });
  expect([201, 409], `create hardware: ${JSON.stringify(hw.body)}`).toContain(hw.status);

  const side = await api(token, 'POST', '/catalog/components', {
    id: SIDE_ID, code: SIDE_CODE, name: 'Lateral por copia', placement: 'lateral_izquierdo',
    geometry_kind: 'rectangular_board', thickness_mm: 18,
    length_mm: 684, width_mm: 560, length_formula: 'PH - 2*T', width_formula: 'PD',
    x_formula: '', y_formula: '', z_formula: '',
    rotate_x: null, rotate_y: null, rotate_z: null,
    default_edges: [], option_roles: ['LATERAL'], notes: '', active: true,
  });
  expect([201, 409], `create component: ${JSON.stringify(side.body)}`).toContain(side.status);

  const structure = await api(token, 'POST', '/catalog/structures', {
    id: STRUCTURE_ID, code: STRUCTURE_CODE, name: 'Cuerpo costados × 2',
    components: [{ componentId: SIDE_ID, quantity: 2 }],
  });
  expect([201, 409], `create structure: ${JSON.stringify(structure.body)}`).toContain(structure.status);

  const mod = await api(token, 'POST', '/catalog/modules', {
    id: MODULE_ID, code: MODULE_CODE, name: 'Gabinete costados × 2',
    base_labor_cost: 0, width_mm: 600, height_mm: 720, depth_mm: 560,
    categoryId: '', structure_id: STRUCTURE_ID, furniture_type: '', base_mode: '',
    base_clearance_mm: null,
    components: [],
    agregados: [], presets: [], image_url: '', notes: '', hardware_lines: [], parameter_definitions: [],
  });
  expect([201, 409], `create module: ${JSON.stringify(mod.body)}`).toContain(mod.status);
}

type Placement = { hardwareId?: string; anchorFace?: string; copyIndex?: number };

async function readPlacements(token: string): Promise<Placement[]> {
  const res = await api(token, 'GET', `/catalog/structures/${STRUCTURE_ID}`);
  expect(res.status, `GET structure: ${JSON.stringify(res.body)}`).toBe(200);
  const components = ((res.body as Json).components ?? []) as Json[];
  const overrides = (components[0]?.overrides ?? {}) as Json;
  return ((overrides.hardwarePlacements ?? overrides.hardware_placements ?? []) as Placement[]);
}

test.describe.serial('Herraje por copia en pieza repetida (#1452)', () => {
  test('lateral × 2: jaladera en la Copia 1, espejada en la Copia 2 — autoría, readback y servidor', async ({ page }) => {
    test.setTimeout(150_000);
    const token = await loginOwner(page);
    await seed(token);

    // 1. Autoría en el navegador real.
    await page.goto(`/structures/${STRUCTURE_ID}/edit`);
    await page.getByTestId('structure-editor-tab-components').click();
    await page.getByTestId('instance-hardware-placements-0-add').click();
    await pickCombobox(page, 'instance-hardware-placement-0-0-hw', new RegExp(HW_CODE));

    const copy0 = page.getByTestId('instance-hardware-placement-0-0-copy');
    await expect(copy0).toHaveValue('all'); // default honesto: «Todas las copias»
    await expect(copy0).toContainText('Todas las copias (2)');
    await copy0.selectOption('0');
    await page.getByTestId('instance-hardware-placement-0-0-mirror').click();
    await expect(page.getByTestId('instance-hardware-placement-1-0-copy')).toHaveValue('1');
    await expect(page.getByTestId('instance-hardware-placement-1-0-face')).toHaveValue('back');

    const saved = page
      .waitForResponse(
        (res) => res.request().method() === 'PUT' && res.url().includes(`/catalog/structures/${STRUCTURE_ID}`),
        { timeout: 20_000 },
      )
      .then((res) => res.status());
    await page.getByTestId('save-btn').click();
    expect(await saved, 'PUT de la estructura').toBeLessThan(300);

    // 2. Readback: dos registros independientes, cada uno con su copia.
    await expect.poll(async () => (await readPlacements(token)).length, { timeout: 15_000 }).toBe(2);
    const placements = await readPlacements(token);
    expect(placements.map((p) => [p.hardwareId, p.anchorFace, p.copyIndex])).toEqual([
      [HW_ID, 'front', 0],
      [HW_ID, 'back', 1],
    ]);

    // …y tras recargar, «Aplica a» muestra la copia de cada uno.
    await page.goto(`/structures/${STRUCTURE_ID}/edit`);
    await page.getByTestId('structure-editor-tab-components').click();
    await expect(page.getByTestId('instance-hardware-placement-0-0-copy')).toHaveValue('0');
    await expect(page.getByTestId('instance-hardware-placement-1-0-copy')).toHaveValue('1');

    // 3. El servidor resuelve cada tablero copia con SÓLO su herraje.
    const preview = await api(token, 'POST', '/furniture/authoring/preview', {
      moduleId: MODULE_ID,
      parameterDefinitions: [],
    });
    expect(preview.status, `authoring preview: ${JSON.stringify(preview.body)}`).toBe(200);
    const layoutHardware = ((((preview.body as Json).resolved as Json | undefined)?.layout as Json | undefined)
      ?.hardware ?? []) as { hardwareId: string; hostComponentInstanceId?: string; anchorFace?: string }[];
    const hosts = layoutHardware
      .filter((hw) => hw.hardwareId === HW_ID)
      .map((hw) => `${hw.hostComponentInstanceId}:${hw.anchorFace}`)
      .sort();
    expect(hosts, `layout hardware: ${JSON.stringify(layoutHardware)}`).toEqual([
      `st-${SIDE_ID}-copy-0:front`,
      `st-${SIDE_ID}-copy-1:back`,
    ]);
  });
});
