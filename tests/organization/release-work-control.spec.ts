import { expect, test, type Page } from '@playwright/test';
import { APIWorkspaceRepository, GraneteApiClient } from '@granete/storage';
import { allowLoggedOutSessionProbe, collectBrowserErrors } from './support/browserErrors';
import { GATE_MODULE_A_ID, putWorkingCopyCurrent, required, moduleCreatePayload } from './support/api';

/**
 * #741 — browser E2E of the control over the work of one release:
 *
 *   P1 en producción → suspender con motivo → la orden lo explica y el piso
 *   no avanza (tampoco por API) → recargar conserva → reanudar → el trabajo
 *   sigue → cancelar reconociendo los compromisos → definitivo, con lo ya
 *   hecho y la liberación intactos.
 */

const PROJECT_ID = 'aaaad1d1-dddd-4d1d-9d1d-1d1d1d1d1d01';
const QUOTE_LINE_ID = 'aaaad2d2-dddd-4d2d-9d2d-2d2d2d2d2d02';
const CUSTOMER_ID = 'd1d1d0d0-0000-4000-8000-0000000000d3';
const WORK_MAT = '7d0d0d0d-0000-4000-8000-0000000000d4';
const WORK_MAT_CODE = 'PROD-741W-BOARD';
const WORK_PANEL = '7d0d0d0d-0000-4000-8000-0000000000d5';
const WORK_STRUCT = '7d0d0d0d-0000-4000-8000-0000000000d6';
const WORK_MODULE = '7d0d0d0d-0000-4000-8000-0000000000d7';
const WORK_BODY_ROLE = 'PROD-741W-BODY';
const WORK_CHOICES: Record<string, string> = {};

interface SeededWork {
  readonly projectId: string;
  readonly p1ReleaseId: string;
  readonly token: string;
  readonly apiBase: string;
  readonly partIds: readonly string[];
}

let seeded!: SeededWork;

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

function authHeaders(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
}

/** The one refusal this spec provokes on purpose from the page. */
function allowUnacknowledgedCancel(message: string, resourceUrl: string): boolean {
  return message.includes('409') && resourceUrl.endsWith('/work/decisions');
}

/**
 * The projects list prices every quote-less obra of the shared gate
 * organization. Obras left by earlier specs may no longer resolve once another
 * spec republished their module (400). Never tolerated for this spec's obra.
 */
function allowOtherObraEstimate(message: string, resourceUrl: string): boolean {
  return message.includes('400') && resourceUrl.endsWith('/calculate') && !resourceUrl.includes(PROJECT_ID);
}

function allowAbortedWorkspaceRefresh(message: string): boolean {
  return message.includes('Failed to load workspace: TypeError: Failed to fetch');
}

/** Advances one piece's cut the way any client would: the server decides. */
async function advanceCut(partId: string): Promise<{ status: number; body: string }> {
  const res = await fetch(`${seeded.apiBase}/projects/${seeded.projectId}/parts/${partId}/advance`, {
    method: 'POST',
    headers: authHeaders(seeded.token),
    body: JSON.stringify({ operation_type: 'cut', operator_name: 'E2E 741' }),
  });
  return { status: res.status, body: await res.text() };
}

interface WorkFacts {
  readonly cuts: readonly string[];
  readonly releases: ReadonlyArray<{ id: string; status: string }>;
  readonly commercialStatus: string | undefined;
}

async function fetchWorkFacts(): Promise<WorkFacts> {
  const get = async (path: string): Promise<unknown> =>
    (await fetch(`${seeded.apiBase}/projects/${seeded.projectId}${path}`, { headers: authHeaders(seeded.token) })).json();
  const executions = (await get('/part-executions')) as {
    part_instances: Array<{ id: string; required_operations: Array<{ status: string }> }>;
  };
  const releases = (await get('/production-releases')) as Array<{ id: string; status: string }>;
  const project = (await get('')) as { commercial_status?: string };
  return {
    cuts: seeded.partIds.map(
      (id) => executions.part_instances.find((p) => p.id === id)?.required_operations[0]?.status ?? 'missing',
    ),
    releases: releases.map(({ id, status }) => ({ id, status })),
    commercialStatus: project.commercial_status,
  };
}

async function openDecision(page: Page, testId: string): Promise<void> {
  await page.getByTestId('prod-release-work-menu').click();
  await page.getByTestId(testId).click();
  await expect(page.getByTestId('release-work-modal')).toBeVisible();
}

test.describe.serial('Suspender, reanudar y cancelar el trabajo de una liberación (#741)', () => {
  test.beforeAll(async () => {
    const apiBase = required('ORGANIZATION_API_BASE');
    const client = new GraneteApiClient(apiBase);
    const owner = await client.login({
      email: required('ORGANIZATION_GATE_A_OWNER_EMAIL'),
      password: required('ORGANIZATION_GATE_PASSWORD'),
      transport: 'web',
      org: required('ORGANIZATION_GATE_ORG_A_SLUG'),
    });

    const repository = new APIWorkspaceRepository(apiBase, { getAccessToken: () => owner.token });
    const catalog = await repository.getCatalog();
    const template = catalog.modules.find((m) => m.id === GATE_MODULE_A_ID) ?? catalog.modules[0]!;
    const depthMm = template.externalDims?.depth || 590;
    WORK_CHOICES[WORK_BODY_ROLE] = WORK_MAT;
    await repository.saveCatalog({
      ...catalog,
      materials: [
        ...catalog.materials.filter((m) => m.id !== WORK_MAT),
        {
          id: WORK_MAT,
          code: WORK_MAT_CODE,
          name: 'Tablero Control 741',
          widthMm: 1830,
          lengthMm: 2440,
          thicknessMm: 18,
          grainDefault: true,
          boardPrice: 100,
          wastePercent: 0,
          costPerM2: 100,
          active: true,
        },
      ],
      optionGroups: [
        ...catalog.optionGroups.filter((g) => g.code !== WORK_BODY_ROLE),
        { id: '7d0d0d0d-0000-4000-8000-0000000000d7', code: WORK_BODY_ROLE, name: 'Cuerpo 741 Control', kind: 'board' as const, required: true, optionIds: [WORK_MAT] },
      ],
      structures: [
        ...(catalog.structures ?? []).filter((s) => s.id !== WORK_STRUCT),
        {
          id: WORK_STRUCT,
          code: 'PROD-741W-STRUCT',
          name: 'Cuerpo Control',
          externalDims: { width: 600, height: 720, depth: depthMm },
          components: [{ componentId: WORK_PANEL, quantity: 1 }],
          active: true,
        },
      ],
      components: [
        ...(catalog.components ?? []).filter((c) => c.id !== WORK_PANEL),
        {
          id: WORK_PANEL,
          code: 'PROD-741W-PANEL',
          name: 'Panel Control',
          placement: 'interno' as const,
          geometry: {
            kind: 'rectangular_board' as const,
            lengthMm: depthMm,
            widthMm: 600,
            thicknessMm: 18,
            lengthFormula: 'D',
            widthFormula: 'W',
          },
          defaultEdges: [
            { side: 'L1' as const, enabled: false },
            { side: 'L2' as const, enabled: false },
            { side: 'W1' as const, enabled: false },
            { side: 'W2' as const, enabled: false },
          ],
          optionRoles: [WORK_BODY_ROLE],
          active: true,
        },
      ],
      modules: [
        // Keep the shared seed module untouched (same shard-isolation
        // contract as fabrication-flow-visibility): this spec quotes its own
        // CONT module, and later residents quote the seed with empty choices.
        ...catalog.modules,
        {
          ...moduleCreatePayload(template),
          id: WORK_MODULE,
          code: 'PROD-741W',
          name: 'Módulo Control 741W',
          structureId: WORK_STRUCT,
          components: [],
          hardwareLines: [],
          externalDims: { width: 600, height: 720, depth: depthMm },
        },
      ],
      customers: [
        ...(catalog.customers ?? []).filter((c) => c.id !== CUSTOMER_ID),
        { id: CUSTOMER_ID, name: 'Cliente Control E2E', active: true },
      ],
    });

    const now = new Date().toISOString();
    await repository.saveProject({
      id: PROJECT_ID,
      name: 'Obra Control del trabajo E2E',
      customerId: CUSTOMER_ID,
      currency: 'MXN',
      marginFactor: 1.3,
      laborFixedCost: 0,
      status: 'draft' as const,
      createdAt: now,
      updatedAt: now,
      items: [{ id: QUOTE_LINE_ID, moduleId: WORK_MODULE, quantity: 2, optionChoices: WORK_CHOICES }],
    });

    const mat = await client.materializeQuoteLineFurniture(
      owner.token,
      PROJECT_ID,
      QUOTE_LINE_ID,
      'work-741-materialize-line',
    );
    const instanceIds = mat.instances.map((i) => i.furniture_instance_id);

    const design = await client.createProjectDesign(
      owner.token,
      PROJECT_ID,
      { name: 'Cocina Control' },
      'work-741-create-design',
    );
    await putWorkingCopyCurrent(client, owner.token, design.id, {
      items: instanceIds.map((instanceId) => ({
        furniture_instance_id: instanceId,
        furniture_definition_id: WORK_MODULE,
        parameters: { widthMm: 600, heightMm: 720, depthMm },
        material_choices: { [WORK_BODY_ROLE]: WORK_MAT },
      })),
    });
    const r1 = await client.publishDesignRevision(owner.token, design.id, {
      source_type: 'manual',
      base_revision_id: null,
    }, 'work-741-publish-r1');

    const q1 = await client.createInitialProjectQuoteRevision(owner.token, PROJECT_ID, {
      notes: 'Control — revisión inicial',
    }, 'work-741-q1-create');
    await client.publishProjectQuoteRevision(owner.token, PROJECT_ID, q1.id, 'work-741-q1-publish');
    await client.acceptProjectQuoteRevision(owner.token, PROJECT_ID, q1.id, {}, 'work-741-q1-accept');

    const approved = await client.approveProjectDesignRevisionForProduction(
      owner.token,
      PROJECT_ID,
      design.id,
      r1.id,
      { quoteRevisionId: q1.id },
      'work-741-approve-r1-q1',
    );
    if (approved.status !== 'approved') throw new Error(`R1 not approved: ${approved.status}`);

    const p1 = await client.createProductionRelease(
      owner.token,
      PROJECT_ID,
      { design_revision_id: r1.id, quote_revision_id: q1.id },
      'work-741-release-p1',
    );

    // Preparation: planned executions, durable engineering completion and
    // the audited material authorization for the EXACT P1.
    const generation = await fetch(`${apiBase}/projects/${PROJECT_ID}/part-executions`, {
      method: 'PUT',
      headers: authHeaders(owner.token),
      body: JSON.stringify({}),
    });
    if (generation.status !== 200) throw new Error(`generation failed: ${await generation.text()}`);
    const generated = (await generation.json()) as { part_instances: Array<{ id: string }> };
    expect(generated.part_instances.length).toBeGreaterThan(0);
    const partId = generated.part_instances[0]!.id;

    const start = await fetch(`${apiBase}/projects/${PROJECT_ID}/production-releases/${p1.id}/engineering:start`, {
      method: 'POST',
      headers: { ...authHeaders(owner.token), 'Idempotency-Key': 'work-741-eng-start-0001' },
    });
    if (start.status !== 200) throw new Error(`engineering start failed: ${await start.text()}`);
    const complete = await fetch(`${apiBase}/projects/${PROJECT_ID}/production-releases/${p1.id}/engineering:complete`, {
      method: 'POST',
      headers: { ...authHeaders(owner.token), 'If-Match': '"v1"', 'Idempotency-Key': 'work-741-eng-complete-0001' },
    });
    if (complete.status !== 200) throw new Error(`engineering complete failed: ${await complete.text()}`);

    const derive = await fetch(`${apiBase}/projects/${PROJECT_ID}/materials/derive`, {
      method: 'POST',
      headers: authHeaders(owner.token),
      body: JSON.stringify({ production_release_id: p1.id, lines: [] }),
    });
    if (derive.status !== 200) throw new Error(`derive failed: ${await derive.text()}`);
    const releaseMaterials = await fetch(`${apiBase}/projects/${PROJECT_ID}/materials/release`, {
      method: 'POST',
      headers: authHeaders(owner.token),
      body: JSON.stringify({
        production_release_id: p1.id,
        override_reason: 'E2E 741: producción autorizada con faltantes registrados',
      }),
    });
    if (releaseMaterials.status !== 200) throw new Error(`materials release failed: ${await releaseMaterials.text()}`);

    // The P1 work starts: one piece is physically advanced (cut completed).
    const advance = await fetch(`${apiBase}/projects/${PROJECT_ID}/parts/${partId}/advance`, {
      method: 'POST',
      headers: authHeaders(owner.token),
      body: JSON.stringify({ operation_type: 'cut', operator_name: 'E2E 741' }),
    });
    if (advance.status !== 200) throw new Error(`P1 advance failed: ${await advance.text()}`);

    seeded = { projectId: PROJECT_ID, p1ReleaseId: p1.id, token: owner.token, apiBase, partIds: generated.part_instances.map((p) => p.id) };
  });

  test('Suspender explica y frena; recargar conserva; reanudar sigue', async ({ page }) => {
    test.setTimeout(150_000);
    const browserErrors = collectBrowserErrors(page, {
      allow: (message, resourceUrl) =>
        allowLoggedOutSessionProbe(message, resourceUrl) ||
        allowAbortedWorkspaceRefresh(message) ||
        allowOtherObraEstimate(message, resourceUrl),
    });
    await loginToA(page);
    const before = await fetchWorkFacts();

    await page.goto(`/orders/${PROJECT_ID}/floor`);
    await expect(page.getByTestId('prod-order-hub')).toBeVisible({ timeout: 45_000 });
    await expect(page.getByTestId('prod-release-work')).toHaveCount(0);
    await expect(page.getByTestId(`prod-piso-advance-${QUOTE_LINE_ID}`)).toBeVisible();

    await openDecision(page, 'prod-release-work-suspend');
    await expect(page.getByTestId('release-work-confirm')).toBeDisabled();
    await page.getByTestId('release-work-reason').fill('Falta definir la bacha con el cliente');
    await page.getByTestId('release-work-confirm').click();

    const banner = page.getByTestId('prod-release-work');
    await expect(banner).toContainText('Trabajo suspendido · Liberación #1');
    await expect(banner).toContainText('Falta definir la bacha con el cliente');
    await expect(page.getByTestId('release-work-modal')).toHaveCount(0);
    await expect(page.getByTestId(`prod-piso-advance-${QUOTE_LINE_ID}`)).toHaveCount(0);

    const blocked = await advanceCut(seeded.partIds[1]!);
    expect(blocked.status).toBe(409);
    expect(blocked.body).toContain('está suspendido');
    expect(await fetchWorkFacts()).toEqual(before);

    await page.reload();
    await expect(banner).toContainText('Trabajo suspendido', { timeout: 45_000 });

    await page.getByTestId('prod-release-work-resume').click();
    await page.getByTestId('release-work-confirm').click();
    await expect(banner).toHaveCount(0);
    await expect(page.getByTestId(`prod-piso-advance-${QUOTE_LINE_ID}`)).toBeVisible();
    expect((await advanceCut(seeded.partIds[1]!)).status).toBe(200);
    await browserErrors.assertEmpty('suspend, reload and resume');
  });

  test('Cancelar exige reconocer los compromisos y conserva lo hecho', async ({ page }) => {
    test.setTimeout(150_000);
    const browserErrors = collectBrowserErrors(page, {
      allow: (message, resourceUrl) =>
        allowLoggedOutSessionProbe(message, resourceUrl) ||
        allowAbortedWorkspaceRefresh(message) ||
        allowOtherObraEstimate(message, resourceUrl) ||
        allowUnacknowledgedCancel(message, resourceUrl),
    });
    await loginToA(page);
    const before = await fetchWorkFacts();

    await page.goto(`/orders/${PROJECT_ID}`);
    await expect(page.getByTestId('prod-order-hub')).toBeVisible({ timeout: 45_000 });
    await openDecision(page, 'prod-release-work-cancel');
    const commitments = page.getByTestId('release-work-commitments');
    await expect(commitments).toContainText('2 piezas o muebles con avance de piso');
    await expect(commitments).toContainText('Materiales autorizados');
    await page.getByTestId('release-work-reason').fill('El cliente rediseñó la cocina');

    // Somebody suspends meanwhile: the decision over the old state is refused
    // and the dialog stays open, with the reason typed, over the new one.
    const suspend = await fetch(
      `${seeded.apiBase}/projects/${PROJECT_ID}/production-releases/${seeded.p1ReleaseId}/work/decisions`,
      {
        method: 'POST',
        headers: { ...authHeaders(seeded.token), 'If-Match': '"v3"', 'Idempotency-Key': 'work-741-meanwhile-0001' },
        body: JSON.stringify({ action: 'suspend', reason: 'Pausa de otra persona' }),
      },
    );
    expect(suspend.status).toBe(200);
    await page.getByTestId('release-work-acknowledge').check();
    await page.getByTestId('release-work-confirm').click();
    await expect(page.getByTestId('release-work-error')).toContainText('El estado del trabajo cambió');
    await expect(page.getByTestId('release-work-reason')).toHaveValue('El cliente rediseñó la cocina');
    await expect(page.getByTestId('release-work-confirm')).toBeDisabled();

    await page.getByTestId('release-work-acknowledge').check();
    await page.getByTestId('release-work-confirm').click();
    const banner = page.getByTestId('prod-release-work');
    await expect(banner).toContainText('Trabajo cancelado · Liberación #1');
    await expect(page.getByTestId('prod-release-work-resume')).toHaveCount(0);
    await expect(page.getByTestId('prod-release-work-menu')).toHaveCount(0);

    const blocked = await advanceCut(seeded.partIds[0]!);
    expect(blocked.status).toBe(409);
    expect(blocked.body).toContain('fue cancelado');
    // Pieces, release and deal are exactly what they were.
    expect(await fetchWorkFacts()).toEqual(before);

    await page.reload();
    await expect(banner).toContainText('Trabajo cancelado', { timeout: 45_000 });
    await browserErrors.assertEmpty('cancel with acknowledged commitments');
  });
});
