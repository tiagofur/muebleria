import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { APIWorkspaceRepository, GraneteApiClient } from '@granete/storage';
import { allowLoggedOutSessionProbe, collectBrowserErrors } from './support/browserErrors';
import { GATE_MODULE_A_ID, putWorkingCopyCurrent, required, moduleCreatePayload } from './support/api';

/**
 * #682 — browser E2E of the labels of one exact release:
 *
 *   P1 imprime sus etiquetas → la obra y el catálogo cambian y aparece P2
 *   → reimprimir P1 da exactamente el mismo archivo, con su registro
 *   → escanear una etiqueta P1 avisa que fue reemplazada y no avanza nada.
 */

const PROJECT_ID = 'aaaae1c1-dddd-4e1e-9e1e-1e1e1e1e1e01';
const QUOTE_LINE_ID = 'aaaae2c2-dddd-4e2e-9e2e-2e2e2e2e2e02';
const CUSTOMER_ID = 'e1e1d0d0-0000-4000-8000-0000000000c3';
const LABEL_MAT = '7e0e0e0e-0000-4000-8000-0000000000c4';
const LABEL_MAT_CODE = 'PROD-682L-BOARD';
const LABEL_PANEL = '7e0e0e0e-0000-4000-8000-0000000000c5';
const LABEL_STRUCT = '7e0e0e0e-0000-4000-8000-0000000000c6';
const LABEL_MODULE = '7e0e0e0e-0000-4000-8000-0000000000c7';
const LABEL_BODY_ROLE = 'PROD-682L-BODY';
const LABEL_CHOICES: Record<string, string> = {};

interface SeededLabels {
  readonly token: string;
  readonly apiBase: string;
  readonly p1ReleaseId: string;
  /** Changes the obra and the catalog, then releases P2. */
  readonly supersede: () => Promise<void>;
}

let seeded!: SeededLabels;
/** The .zpl of P1 as it left the workshop before anything changed. */
let firstPrint = '';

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

function allowAbortedWorkspaceRefresh(message: string): boolean {
  return message.includes('Failed to load workspace: TypeError: Failed to fetch');
}

/** Obras of earlier specs may no longer price; never tolerated for this one. */
function allowOtherObraEstimate(message: string, resourceUrl: string): boolean {
  return message.includes('400') && resourceUrl.endsWith('/calculate') && !resourceUrl.includes(PROJECT_ID);
}

const allow = (message: string, resourceUrl: string): boolean =>
  allowLoggedOutSessionProbe(message, resourceUrl) ||
  allowAbortedWorkspaceRefresh(message) ||
  allowOtherObraEstimate(message, resourceUrl);

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`${seeded.apiBase}/projects/${PROJECT_ID}${path}`, { headers: authHeaders(seeded.token) });
  expect(res.status, path).toBe(200);
  return (await res.json()) as T;
}

async function downloadZpl(page: Page): Promise<string> {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('prod-labels-download-zpl').click(),
  ]);
  return readFile(await download.path(), 'utf-8');
}

/** QR content of every piece label of a .zpl file. */
function qrPayloads(zpl: string): string[] {
  return [...zpl.matchAll(/\^FDMM,A(\{.*?\})\^FS/g)].map((match) => match[1]!);
}

test.describe.serial('Etiquetas y QR de la liberación exacta (#682)', () => {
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
    LABEL_CHOICES[LABEL_BODY_ROLE] = LABEL_MAT;
    await repository.saveCatalog({
      ...catalog,
      materials: [
        ...catalog.materials.filter((m) => m.id !== LABEL_MAT),
        {
          id: LABEL_MAT,
          code: LABEL_MAT_CODE,
          name: 'Tablero Etiquetas',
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
        ...catalog.optionGroups.filter((g) => g.code !== LABEL_BODY_ROLE),
        { id: '7e0e0e0e-0000-4000-8000-0000000000c7', code: LABEL_BODY_ROLE, name: 'Cuerpo Etiquetas', kind: 'board' as const, required: true, optionIds: [LABEL_MAT] },
      ],
      structures: [
        ...(catalog.structures ?? []).filter((s) => s.id !== LABEL_STRUCT),
        {
          id: LABEL_STRUCT,
          code: 'PROD-682L-STRUCT',
          name: 'Cuerpo Etiquetas',
          externalDims: { width: 600, height: 720, depth: depthMm },
          components: [{ componentId: LABEL_PANEL, quantity: 1 }],
          active: true,
        },
      ],
      components: [
        ...(catalog.components ?? []).filter((c) => c.id !== LABEL_PANEL),
        {
          id: LABEL_PANEL,
          code: 'PROD-682L-PANEL',
          name: 'Panel Etiquetas',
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
          optionRoles: [LABEL_BODY_ROLE],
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
          id: LABEL_MODULE,
          code: 'PROD-682L',
          name: 'Módulo Etiquetas',
          structureId: LABEL_STRUCT,
          components: [],
          hardwareLines: [],
          externalDims: { width: 600, height: 720, depth: depthMm },
        },
      ],
      customers: [
        ...(catalog.customers ?? []).filter((c) => c.id !== CUSTOMER_ID),
        { id: CUSTOMER_ID, name: 'Cliente Etiquetas E2E', active: true },
      ],
    });

    const now = new Date().toISOString();
    await repository.saveProject({
      id: PROJECT_ID,
      name: 'Obra Etiquetas E2E',
      customerId: CUSTOMER_ID,
      currency: 'MXN',
      marginFactor: 1.3,
      laborFixedCost: 0,
      status: 'draft' as const,
      createdAt: now,
      updatedAt: now,
      items: [{ id: QUOTE_LINE_ID, moduleId: LABEL_MODULE, quantity: 2, optionChoices: LABEL_CHOICES }],
    });

    const mat = await client.materializeQuoteLineFurniture(
      owner.token,
      PROJECT_ID,
      QUOTE_LINE_ID,
      'labels-682-materialize-line',
    );
    const instanceIds = mat.instances.map((i) => i.furniture_instance_id);

    const design = await client.createProjectDesign(
      owner.token,
      PROJECT_ID,
      { name: 'Cocina Etiquetas' },
      'labels-682-create-design',
    );
    await putWorkingCopyCurrent(client, owner.token, design.id, {
      items: instanceIds.map((instanceId) => ({
        furniture_instance_id: instanceId,
        furniture_definition_id: LABEL_MODULE,
        parameters: { widthMm: 600, heightMm: 720, depthMm },
        material_choices: { [LABEL_BODY_ROLE]: LABEL_MAT },
      })),
    });
    const r1 = await client.publishDesignRevision(owner.token, design.id, {
      source_type: 'manual',
      base_revision_id: null,
    }, 'labels-682-publish-r1');

    const q1 = await client.createInitialProjectQuoteRevision(owner.token, PROJECT_ID, {
      notes: 'Etiquetas — revisión inicial',
    }, 'labels-682-q1-create');
    await client.publishProjectQuoteRevision(owner.token, PROJECT_ID, q1.id, 'labels-682-q1-publish');
    await client.acceptProjectQuoteRevision(owner.token, PROJECT_ID, q1.id, {}, 'labels-682-q1-accept');

    const approved = await client.approveProjectDesignRevisionForProduction(
      owner.token,
      PROJECT_ID,
      design.id,
      r1.id,
      { quoteRevisionId: q1.id },
      'labels-682-approve-r1-q1',
    );
    if (approved.status !== 'approved') throw new Error(`R1 not approved: ${approved.status}`);

    const p1 = await client.createProductionRelease(
      owner.token,
      PROJECT_ID,
      { design_revision_id: r1.id, quote_revision_id: q1.id },
      'labels-682-release-p1',
    );

    const generation = await fetch(`${apiBase}/projects/${PROJECT_ID}/part-executions`, {
      method: 'PUT',
      headers: authHeaders(owner.token),
      body: JSON.stringify({}),
    });
    if (generation.status !== 200) throw new Error(`generation failed: ${await generation.text()}`);

    const supersede = async (): Promise<void> => {
      // What the printed labels say changes in the catalog and in the obra.
      const live = await repository.getCatalog();
      await repository.saveCatalog({
        ...live,
        materials: live.materials.map((m) =>
          m.id === LABEL_MAT ? { ...m, code: 'PROD-682L-OTRO', name: 'Tablero cambiado' } : m,
        ),
      });
      // P2 with a REAL manufacturing difference: both units 600 mm → 650 mm,
      // explicit requote Q2 (commercial change, #678), approved R2, exact pair.
      await putWorkingCopyCurrent(client, owner.token, design.id, {
        items: instanceIds.map((instanceId) => ({
          furniture_instance_id: instanceId,
          furniture_definition_id: LABEL_MODULE,
          parameters: { widthMm: 650, heightMm: 720, depthMm },
          material_choices: { [LABEL_BODY_ROLE]: LABEL_MAT },
        })),
      });
      const r2 = await client.publishDesignRevision(owner.token, design.id, {
        source_type: 'manual',
        base_revision_id: r1.id,
      }, 'labels-682-publish-r2');
      const requote = await client.requoteProjectQuote(owner.token, PROJECT_ID, {
        baseQuoteRevisionId: q1.id,
        designRevisionId: r2.id,
        includeFurnitureInstanceIds: instanceIds,
      }, 'labels-682-requote-q2');
      await client.publishProjectQuoteRevision(owner.token, PROJECT_ID, requote.quoteRevision.id, 'labels-682-q2-publish');
      await client.acceptProjectQuoteRevision(owner.token, PROJECT_ID, requote.quoteRevision.id, {}, 'labels-682-q2-accept');
      const approvedR2 = await client.approveProjectDesignRevisionForProduction(
        owner.token,
        PROJECT_ID,
        design.id,
        r2.id,
        { quoteRevisionId: requote.quoteRevision.id },
        'labels-682-approve-r2-q2',
      );
      if (approvedR2.status !== 'approved') throw new Error(`R2 not approved: ${approvedR2.status}`);
      const p2 = await client.createProductionRelease(
        owner.token,
        PROJECT_ID,
        { design_revision_id: r2.id, quote_revision_id: requote.quoteRevision.id },
        'labels-682-release-p2',
      );
      if (p2.manufacturing_fingerprint === p1.manufacturing_fingerprint) {
        throw new Error('P2 must differ in manufacturing content from P1');
      }
    };

    seeded = { token: owner.token, apiBase, p1ReleaseId: p1.id, supersede };
  });

  test('P1 imprime una etiqueta por pieza física, con su registro', async ({ page }) => {
    test.setTimeout(150_000);
    const browserErrors = collectBrowserErrors(page, { allow });
    await loginToA(page);
    await page.goto(`/orders/${PROJECT_ID}/labels`);
    await expect(page.getByTestId('release-labels')).toBeVisible({ timeout: 45_000 });
    await expect(page.getByTestId('release-labels-superseded')).toHaveCount(0);
    await expect(page.getByTestId('prod-labels-lineage')).toContainText('Lib. #1');

    firstPrint = await downloadZpl(page);
    const { part_instances: parts } = await getJson<{ part_instances: Array<{ id: string }> }>('/part-executions');
    const printed = qrPayloads(firstPrint).map((raw) => JSON.parse(raw) as { v: number; pId: string; rel: number });
    expect(printed.map((qr) => qr.pId).sort()).toEqual(parts.map((part) => part.id).sort());
    expect(printed.every((qr) => qr.v === 3 && qr.rel === 1)).toBe(true);
    expect(firstPrint).toContain('Tablero Etiquetas');

    await page.getByTestId('release-labels-history').locator('summary').click();
    await expect(page.getByTestId('release-labels-print-1')).toContainText(`Piezas: ${parts.length}`);
    await browserErrors.assertEmpty('first print of P1');
  });

  test('Con P2 vigente, P1 se reimprime idéntica y queda registrada', async ({ page }) => {
    test.setTimeout(150_000);
    await seeded.supersede();
    const before = await getJson<{ part_instances: unknown[] }>('/part-executions');
    const browserErrors = collectBrowserErrors(page, { allow });
    await loginToA(page);
    await page.goto(`/orders/${PROJECT_ID}/labels`);
    await expect(page.getByTestId('release-labels')).toBeVisible({ timeout: 45_000 });
    await expect(page.getByTestId('prod-labels-lineage')).toContainText('Lib. #2');

    await page.getByTestId('release-labels-select').selectOption(seeded.p1ReleaseId);
    await expect(page.getByTestId('release-labels-superseded')).toContainText('reemplazada por la #2');
    expect(await downloadZpl(page)).toBe(firstPrint);
    await page.getByTestId('release-labels-history').locator('summary').click();
    await expect(page.getByTestId('release-labels-print-2')).toContainText('reimpresas');
    await expect(page.getByTestId('release-labels-print-2')).toContainText('ya reemplazada');

    // A reprint creates no work and no new identity.
    expect(await getJson('/part-executions')).toEqual(before);
    await browserErrors.assertEmpty('reprint of the superseded P1');
  });

  test('Escanear una etiqueta P1 avisa que no está vigente y no avanza nada', async ({ page }) => {
    test.setTimeout(150_000);
    const before = await getJson('/part-executions');
    const browserErrors = collectBrowserErrors(page, { allow });
    await loginToA(page);
    await page.goto(`/orders/${PROJECT_ID}/floor`);
    const [payload] = qrPayloads(firstPrint);
    await page.getByTestId('prod-piso-scan-input').fill(payload!);
    await page.getByTestId('prod-piso-scan-submit').click();
    await expect(page.getByTestId('prod-piso-scan-refused')).toContainText('reemplazada por la liberación #2');

    const labelId = (JSON.parse(payload!) as { pId: string }).pId;
    const scan = await getJson<{ notice?: string; state: string }>(`/label-scan/${encodeURIComponent(labelId)}`);
    expect(scan.state).toBe('superseded');
    expect(scan.notice).toContain('reemplazada por la liberación #2');
    const advance = await fetch(
      `${seeded.apiBase}/projects/${PROJECT_ID}/parts/${encodeURIComponent(labelId)}/advance`,
      { method: 'POST', headers: authHeaders(seeded.token), body: JSON.stringify({ advance: true, source: 'scan' }) },
    );
    expect(advance.status).toBe(409);
    expect(await getJson('/part-executions')).toEqual(before);
    await browserErrors.assertEmpty('scan of a superseded label');
  });
});
