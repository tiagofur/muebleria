/*
 * #1435 — prueba de navegador contra Go + PostgreSQL reales: un cajón ofrece
 * dos juegos de corredera desde su ficha, dos muebles iguales de la misma obra
 * montan juegos distintos y cada uno paga el suyo.
 */
import { expect, test, type Page } from '@playwright/test';
import { APIWorkspaceRepository, GraneteApiClient } from '@granete/storage';
import type { Hardware } from '@granete/domain';

import { GATE_MODULE_A_ID, moduleCreatePayload, required } from './support/api';

const id = (n: number) => `14350000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const KIT_A = id(1);
const KIT_B = id(2);
const DRAWER = id(5);
const MODULE = id(7);
const PROJECT = id(9);
const LINE_KEEP = id(10);
const LINE_SWAP = id(11);
const GROUP_CODE = 'MODELO-CAJ-1435';

async function login(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Email').fill(required('ORGANIZATION_GATE_A_OWNER_EMAIL'));
  await page.getByRole('textbox', { name: 'Contraseña', exact: true }).fill(required('ORGANIZATION_GATE_PASSWORD'));
  await page.getByRole('button', { name: 'Iniciar sesión' }).click();
  await expect(page.locator('.app-topbar__organization-text strong')).toHaveText('Browser Gate A');
  const tour = page.getByRole('dialog', { name: /Tour de Bienvenida/ });
  if (await tour.isVisible()) await tour.getByRole('button', { name: 'Omitir' }).click();
}

async function connect(): Promise<{ token: string; repository: APIWorkspaceRepository }> {
  const apiBase = required('ORGANIZATION_API_BASE');
  const client = new GraneteApiClient(apiBase);
  const { token } = await client.login({
    email: required('ORGANIZATION_GATE_EMAIL'),
    password: required('ORGANIZATION_GATE_PASSWORD'),
    transport: 'web',
    org: required('ORGANIZATION_GATE_ORG_A_SLUG'),
  });
  return { token, repository: new APIWorkspaceRepository(apiBase, { getAccessToken: () => token }) };
}

const hardware = (hwId: string, code: string, name: string, extra: Partial<Hardware>): Hardware =>
  ({ id: hwId, code, name, unit: 'piece', costPerUnit: 0, active: true, ...extra }) as Hardware;

/** El costo directo que calcula Go para la obra guardada. */
async function directCost(token: string): Promise<number> {
  const response = await fetch(`${required('ORGANIZATION_API_BASE')}/projects/${PROJECT}/calculate`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: '{}',
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { direct_cost: number }).direct_cost;
}

test('un cajón ofrece dos juegos y cada mueble elige y paga el suyo (#1435)', async ({ page }) => {
  test.setTimeout(180_000);
  const { token, repository } = await connect();
  const catalog = await repository.getCatalog();
  const template = catalog.modules.find((m) => m.id === GATE_MODULE_A_ID) ?? catalog.modules[0]!;
  const at = { ref: 'min' as const, offsetMm: 0 };
  await repository.saveCatalog({
    ...catalog,
    hardware: [
      ...catalog.hardware,
      hardware(KIT_A, 'JGO-A-1435', 'Corredera estándar', { unit: 'set', costPerUnit: 100 }),
      hardware(KIT_B, 'JGO-B-1435', 'Corredera cierre suave', { unit: 'set', costPerUnit: 250 }),
      hardware(id(3), 'JGO-A-1435-GUIA', 'Guía estándar', { kitHardwareId: KIT_A }),
      hardware(id(4), 'JGO-B-1435-GUIA', 'Guía cierre suave', { kitHardwareId: KIT_B }),
    ],
    agregados: [
      ...(catalog.agregados ?? []),
      {
        id: DRAWER, code: 'CAJ-1435', name: 'Cajón 1435', active: true,
        externalDims: { width: 500, height: 150, depth: 500 },
        commercialKitHardwareId: KIT_A,
        rigidMembers: [
          {
            memberId: 'guia', role: 'runner_left', source: { kind: 'fixed', fixed: { hardwareId: id(3) } },
            placement: { x: at, y: at, z: at }, bomRole: 'included_in_kit', actorMembership: 'body',
          },
        ],
      },
    ],
    structures: [
      ...(catalog.structures ?? []),
      {
        id: id(6), code: 'EST-1435', name: 'Cuerpo 1435', active: true,
        externalDims: { width: 600, height: 720, depth: 560 }, components: [],
        agregados: [{ id: id(8), agregadoId: DRAWER, quantity: 1 }],
      },
    ],
    modules: [
      ...catalog.modules,
      {
        ...moduleCreatePayload(template),
        id: MODULE, code: 'CAJONERA-1435', name: 'Cajonera 1435', structureId: id(6),
        components: [], agregados: [], hardwareLines: [], baseLaborCost: 0,
        externalDims: { width: 600, height: 720, depth: 560 },
      },
    ],
    customers: [...(catalog.customers ?? []), { id: id(12), name: 'Cliente 1435', active: true }],
  });
  const now = new Date().toISOString();
  await repository.saveProject({
    id: PROJECT, name: 'Obra 1435', customerId: id(12), currency: 'MXN', marginFactor: 1, laborFixedCost: 0,
    status: 'draft', createdAt: now, updatedAt: now,
    items: [
      { id: LINE_KEEP, moduleId: MODULE, quantity: 1, optionChoices: {} },
      { id: LINE_SWAP, moduleId: MODULE, quantity: 1, optionChoices: {} },
    ],
  });

  // La receta no declara ninguna parte de cajón: su juego no se cobra solo (#1969).
  expect(await directCost(token)).toBe(0);

  await login(page);
  await page.goto(`/add-ons/${DRAWER}`);
  await page.getByTestId('agregado-detail-kit-models').click();
  const modal = page.getByTestId('agregado-kit-models-modal');
  await expect(modal.getByText('Van a poder elegir: CAJONERA-1435.')).toBeVisible();
  await modal.getByRole('checkbox', { name: 'JGO-B-1435 Corredera cierre suave' }).check();
  await expect(modal.getByTestId('agregado-kit-models-charge')).toBeChecked();
  await modal.getByTestId('agregado-kit-models-submit').click();
  await expect(modal).toBeHidden({ timeout: 30_000 });

  // El servidor guardó el modelo, el grupo y la colocación juntos.
  const saved = await repository.getCatalog();
  const group = saved.optionGroups.find((g) => g.code === GROUP_CODE);
  const model = saved.agregados?.find((a) => a.code === 'CAJ-1435-JGO-B-1435');
  expect(group?.optionIds).toEqual([DRAWER, model?.id]);
  expect(model?.commercialKitHardwareId).toBe(KIT_B);
  expect(model?.rigidMembers?.map((m) => m.source.fixed?.hardwareId)).toEqual([id(4)]);
  expect(saved.structures?.find((s) => s.id === id(6))?.agregados?.[0]?.optionRole).toBe(GROUP_CODE);

  await page.goto(`/quotes/${PROJECT}`);
  expect(await directCost(token)).toBe(200);
  const choice = page.getByTestId(`item-choice-${LINE_SWAP}-${GROUP_CODE}`);
  await choice.selectOption(model!.id);
  await expect
    .poll(async () => {
      const project = (await repository.getProjects()).find((p) => p.id === PROJECT);
      return project?.items.map((i) => i.optionChoices[GROUP_CODE] ?? null);
    }, { timeout: 20_000 })
    .toEqual([null, model!.id]);

  expect(await directCost(token)).toBe(350);
});
