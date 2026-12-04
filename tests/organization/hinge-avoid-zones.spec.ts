/**
 * #1714 — las bisagras del patrón countRule esquivan entrepaños y cajones
 * internos: E2E navegador real (Chromium + Go + PostgreSQL, sin mocks).
 *
 * Escenario: puerta de 2100 (largo 2097) con patrón 90/90 y un entrepaño
 * fijo pegado al borde inferior (z 80). La bisagra de abajo es un EXTREMO:
 * nunca se mueve, así que el preview 3D del ítem muestra el aviso visible
 * «Bisagras que no encontraron hueco libre…» con el mueble y la puerta. La
 * aritmética de corrimiento (1047 → 998, cajón interno = un obstáculo, 2P,
 * gola) vive en contracts/hingeAvoidZones.contract.json y en los tests Go/TS
 * de paridad; acá se prueba lo que sólo el navegador demuestra: el aviso
 * llega a la pantalla y la holgura se edita en Configuración con validación
 * en línea.
 *
 * Ids propios (prefijo 67171714) y un rol de bisagra propio para no pisar
 * los grupos que otros specs del shard reescriben.
 */
import { expect, test, type Page } from '@playwright/test';
import { APIWorkspaceRepository, GraneteApiClient } from '@granete/storage';
import { ensurePublishedStandardRelease, required } from './support/api';

const HA_MATERIAL = '67171714-0001-4714-8714-000000000001';
const HA_HINGE = '67171714-0002-4714-8714-000000000002';
const HA_GROUP_FRENTES = '67171714-0003-4714-8714-000000000003';
const HA_GROUP_HINGE = '67171714-0004-4714-8714-000000000004';
const HA_DOOR_COMP = '67171714-0005-4714-8714-000000000005';
const HA_SHELF_COMP = '67171714-0006-4714-8714-000000000006';
const HA_AGR = '67171714-0007-4714-8714-000000000007';
const HA_STRUCT = '67171714-0008-4714-8714-000000000008';
const HA_MODULE = '67171714-0009-4714-8714-000000000009';
const HA_CUSTOMER = 'c7171714-0000-4000-8000-000000001714';
const HA_PROJECT = '67171714-000a-4714-8714-00000000000a';
const HA_ITEM = '67171714-000b-4714-8714-00000000000b';
const HA_ROLE = 'BISAGRA_1714';
const HA_FRENTES_ROLE = 'FRENTES_1714';

const NO_EDGES = [
  { side: 'L1' as const, enabled: false },
  { side: 'L2' as const, enabled: false },
  { side: 'W1' as const, enabled: false },
  { side: 'W2' as const, enabled: false },
];

async function loginOwner(): Promise<{ token: string }> {
  return new GraneteApiClient(required('ORGANIZATION_API_BASE')).login({
    email: required('ORGANIZATION_GATE_A_OWNER_EMAIL'),
    password: required('ORGANIZATION_GATE_PASSWORD'),
    transport: 'web',
    org: required('ORGANIZATION_GATE_ORG_A_SLUG'),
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

test.describe.serial('#1714 — bisagras que esquivan entrepaños y cajones internos', () => {
  let owner!: { token: string };

  test.beforeAll(async () => {
    owner = await loginOwner();
  });

  test('el preview 3D avisa la bisagra extrema sobre un entrepaño; la holgura se edita en Configuración', async ({ page }) => {
    test.setTimeout(240_000);
    await ensurePublishedStandardRelease();
    const repository = new APIWorkspaceRepository(required('ORGANIZATION_API_BASE'), {
      getAccessToken: () => owner.token,
    });
    const catalog = await repository.getCatalog();
    const ours = (id: string) => id.startsWith('67171714-');

    await repository.saveCatalog({
      ...catalog,
      materials: [
        ...(catalog.materials ?? []).filter((m) => !ours(m.id)),
        {
          id: HA_MATERIAL, code: 'MEL-1714', name: 'Melamina 1714', widthMm: 2750, lengthMm: 1850,
          thicknessMm: 18, grainDefault: false, boardPrice: 480, wastePercent: 10, costPerM2: 132, active: true,
        },
      ],
      hardware: [
        ...(catalog.hardware ?? []).filter((h) => !ours(h.id)),
        {
          id: HA_HINGE, code: 'BIS-1714', name: 'Bisagra 1714', unit: 'piece' as const, costPerUnit: 12,
          active: true, previewShape: 'hinge',
          hingeDemand: {
            bands: [
              { upToHeightMm: 900, hinges: 2 },
              { upToHeightMm: 1600, hinges: 3 },
              { upToHeightMm: 2000, hinges: 4 },
              { upToHeightMm: 2400, hinges: 5 },
            ],
            widthSurgeOverMm: 0,
          },
        } as (typeof catalog.hardware)[number],
      ],
      optionGroups: [
        ...((catalog.optionGroups ?? []).filter((g) => !ours(g.id)) as (typeof catalog.optionGroups)[number][]),
        { id: HA_GROUP_FRENTES, code: HA_FRENTES_ROLE, name: 'Frentes 1714', kind: 'board' as const, required: true, optionIds: [HA_MATERIAL] },
        { id: HA_GROUP_HINGE, code: HA_ROLE, name: 'Bisagras 1714', kind: 'hardware' as const, required: true, optionIds: [HA_HINGE] },
      ],
      customers: [
        ...(catalog.customers ?? []).filter((c) => c.id !== HA_CUSTOMER),
        { id: HA_CUSTOMER, name: 'Cliente 1714 E2E', active: true },
      ],
      components: [
        ...(catalog.components ?? []).filter((c) => !ours(c.id)),
        {
          id: HA_DOOR_COMP, code: 'PUE-1714', name: 'Puerta 1714', placement: 'puerta' as const,
          geometry: { kind: 'rectangular_board' as const, lengthMm: 2100, widthMm: 600, thicknessMm: 18, lengthFormula: 'PH - 3', widthFormula: 'PW - 3' },
          defaultEdges: NO_EDGES, optionRoles: [HA_FRENTES_ROLE], active: true,
        },
        {
          id: HA_SHELF_COMP, code: 'ENT-1714', name: 'Entrepaño 1714', placement: 'interno' as const,
          geometry: { kind: 'rectangular_board' as const, lengthMm: 540, widthMm: 564, thicknessMm: 18, lengthFormula: 'PD - 20', widthFormula: 'PW - 36' },
          defaultEdges: NO_EDGES, optionRoles: [HA_FRENTES_ROLE], active: true,
        },
      ],
      agregados: [
        ...(catalog.agregados ?? []).filter((a) => !ours(a.id)),
        {
          id: HA_AGR, code: 'AGR-PUE-1714', name: 'Puerta patrón 1714', active: true,
          components: [
            {
              componentId: HA_DOOR_COMP, quantity: 1, placementOverride: 'puerta' as const,
              overrides: {
                hardwarePlacements: [
                  {
                    optionRole: HA_ROLE, anchorFace: 'back' as const,
                    countRule: { kind: 'hingeDemand' as const, endOffsetBottomMm: 90, endOffsetTopMm: 90 },
                    relativePosition: { xMm: 20.5, yMm: 90, xFormula: 'PW-20.5' },
                  },
                ],
              },
            },
          ],
          hardwareLines: [],
        } as unknown as (typeof catalog.agregados)[number],
      ],
      structures: [
        ...(catalog.structures ?? []).filter((s) => !ours(s.id)),
        {
          id: HA_STRUCT, code: 'EST-1714', name: 'Cuerpo 1714',
          // Entrepaño pegado al borde inferior: cubre la bisagra de 90 mm.
          components: [{ componentId: HA_SHELF_COMP, quantity: 1, overrides: { zFormula: '80' } }],
          agregados: [{ id: 'inst-puerta-1714', agregadoId: HA_AGR, quantity: 1 }],
          active: true,
        } as (typeof catalog.structures)[number],
      ],
      modules: [
        ...catalog.modules.filter((m) => !ours(m.id)),
        {
          id: HA_MODULE, code: 'MOD-1714', name: 'Despensa entrepaño bajo', structureId: HA_STRUCT,
          externalDims: { width: 600, height: 2100, depth: 560 }, components: [], hardwareLines: [],
        },
      ],
    });

    const now = new Date().toISOString();
    await repository.saveProject({
      id: HA_PROJECT, name: 'Obra 1714 bisagras', customerId: HA_CUSTOMER, currency: 'MXN',
      marginFactor: 1, laborFixedCost: 0, status: 'draft', createdAt: now, updatedAt: now,
      items: [{ id: HA_ITEM, moduleId: HA_MODULE, quantity: 1, optionChoices: { [HA_FRENTES_ROLE]: HA_MATERIAL, [HA_ROLE]: HA_HINGE } }],
    } as Parameters<typeof repository.saveProject>[0]);

    await loginToA(page);
    await page.goto(`/quotes/${HA_PROJECT}`);
    await page.getByTestId(`view-3d-btn-${HA_ITEM}`).click({ timeout: 30_000 });
    const notices = page.getByTestId('project-3d-hinge-notices');
    await expect(notices).toBeVisible({ timeout: 30_000 });
    await expect(notices).toContainText('no encontraron hueco libre');
    await expect(notices).toContainText('MOD-1714 — Despensa entrepaño bajo');
    await expect(notices).toContainText('a 90 mm del borde inferior');
    await expect(notices).toContainText('se conserva su posición nominal');
    await page.screenshot({ path: test.info().outputPath('1714-preview-notice.png'), fullPage: false });
    await page.keyboard.press('Escape');

    // La holgura de fábrica: vacío = estándar 40; fuera de rango se avisa en
    // línea y bloquea guardar el borrador (no se activa nada: el shard sigue
    // con la política estándar).
    await page.goto('/settings');
    // Mismo acceso que #1699 (rol, no testid): esperar la pestaña Diseño.
    await page.getByRole('tab', { name: /Diseño e Ingeniería/ }).click({ timeout: 30_000 });
    await expect(page.getByTestId('construction-family-hinge-demand')).toBeVisible({ timeout: 20_000 });
    const clearance = page.getByLabel(/Holgura de bisagras frente a entrepaños y cajones internos/);
    await expect(clearance).toBeVisible({ timeout: 20_000 });
    await expect(clearance).toHaveValue('');
    await expect(clearance).toHaveAttribute('placeholder', /40/);
    await clearance.fill('400');
    await expect(page.getByTestId('construction-hinge-avoid-clearance-error')).toContainText('de 0 a 300 mm');
    await expect(clearance).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByTestId('construction-save-draft-btn')).toBeDisabled();
    await clearance.fill('25');
    await expect(page.getByTestId('construction-hinge-avoid-clearance-error')).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath('1714-settings-clearance.png'), fullPage: false });
  });
});
