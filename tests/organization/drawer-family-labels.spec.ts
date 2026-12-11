/*
 * #1633 — Familias de cajón: «Confirmar etiquetas» y trasera.
 *
 * Una familia guardada antes de que la etiqueta fuera un dato (ensamble
 * «-CAJON» sin marcador, alturas 108/209 sin etiqueta) muestra la letra
 * deducida. «Confirmar etiquetas» la persiste como dato (y el marcador de
 * familia), sin tocar medidas ni la trasera. «Añadir altura» acepta una
 * trasera opcional que llega a la receta y se ve en la matriz. En la lista
 * de Herrajes, los juegos de la familia no van sueltos: una card los agrupa
 * y abre su detalle; la búsqueda los lista planos con su familia.
 * Navegador real, Go y PostgreSQL; readback exacto por API.
 */
import { expect, test, type Page } from '@playwright/test';
import { required } from './support/api';

const CODE = 'AUT-LBL';

type Json = Record<string, unknown>;
interface Variant {
  nominalDimensionMm?: number;
  label?: string;
  backHeightMm?: number;
}

async function api(token: string, method: string, path: string, body?: Json): Promise<{ status: number; body: unknown }> {
  const res = await fetch(required('ORGANIZATION_API_BASE') + path, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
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
  await page.getByRole('textbox', { name: 'Contraseña', exact: true }).fill(required('ORGANIZATION_GATE_PASSWORD'));
  await page.getByRole('button', { name: 'Iniciar sesión' }).click();
  await expect(page.locator('.app-topbar__organization-text strong')).toHaveText('Browser Gate A');
  const welcomeTour = page.getByRole('dialog', { name: /Tour de Bienvenida/ });
  if (await welcomeTour.isVisible()) await welcomeTour.getByRole('button', { name: 'Omitir' }).click();
  expect(browserToken, 'browser session token').toBeTruthy();
  return browserToken ?? '';
}

async function heightVariants(token: string): Promise<{ variants: Variant[]; drawerSystem: unknown }> {
  const res = await api(token, 'GET', '/catalog/agregados');
  expect(res.status).toBe(200);
  const agr = (res.body as Json[]).find((a) => a.code === `${CODE}-CAJON`)!;
  const sets = (agr.variant_sets ?? []) as { dimension?: string; variants?: Variant[] }[];
  return { variants: sets.find((vs) => vs.dimension === 'height')?.variants ?? [], drawerSystem: agr.drawer_system };
}

test.describe.serial('#1633 familias de cajón — etiquetas y trasera', () => {
  test('confirmar etiquetas deducidas y añadir una altura con trasera', async ({ page }) => {
    test.setTimeout(180_000);
    const token = await loginOwner(page);

    // Seed legado: dos juegos y el ensamble «-CAJON» sin marcador ni etiquetas.
    const kits: Record<string, string> = {};
    for (const [suffix, cost] of [['M', 420], ['E', 510]] as const) {
      const res = await api(token, 'POST', '/catalog/hardware', {
        code: `${CODE}-${suffix}`, name: `Legado ${suffix}`, unit: 'set', cost_per_unit: cost,
      });
      expect([200, 201], JSON.stringify(res.body)).toContain(res.status);
      kits[suffix] = (res.body as Json).id as string;
    }
    const created = await api(token, 'POST', '/catalog/agregados', {
      id: crypto.randomUUID(),
      code: `${CODE}-CAJON`,
      name: 'Cajón Legado QA',
      width_mm: 570,
      height_mm: 209,
      depth_mm: 530,
      commercial_kit_hardware_id: kits.M,
      variant_sets: [
        {
          id: crypto.randomUUID(),
          dimension: 'height',
          variants: [
            { nominalDimensionMm: 108, hardwareId: kits.M, commercialKitHardwareId: kits.M },
            { nominalDimensionMm: 209, hardwareId: kits.E, commercialKitHardwareId: kits.E, backHeightMm: 167 },
          ],
        },
      ],
    });
    expect([200, 201], JSON.stringify(created.body)).toContain(created.status);
    expect((await heightVariants(token)).variants.map((v) => v.label)).toEqual([undefined, undefined]);

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/hardware');
    await page.getByRole('tab', { name: /Familias de cajón/ }).click();
    await page.getByRole('button', { name: 'Ver la familia Cajón Legado QA' }).click();
    const detail = page.getByTestId('drawer-family-detail');
    await expect(detail.getByTestId('drawer-family-derived-M')).toHaveText('Etiqueta deducida');
    await expect(detail.getByTestId('drawer-family-derived-E')).toHaveText('Etiqueta deducida');
    await expect(detail.getByTestId('drawer-family-back-E')).toHaveText('Trasera 167 mm');
    await expect(detail.getByTestId('drawer-family-labels')).toContainText(
      'Las alturas M, E muestran etiquetas deducidas de su medida Blum.',
    );
    await page.screenshot({ path: 'test-results/1633-labels-legacy-1280.png', fullPage: true });

    await detail.getByRole('button', { name: 'Confirmar etiquetas' }).click();
    await expect(detail.getByRole('status')).toHaveText('Etiquetas guardadas como dato: M, E.');
    await expect(detail.getByRole('heading', { name: 'Cajón Legado QA' })).toBeFocused();
    await expect(detail.getByTestId('drawer-family-derived-M')).toHaveCount(0);
    await expect(detail.getByRole('button', { name: 'Confirmar etiquetas' })).toHaveCount(0);

    // Readback: etiquetas y marcador como dato; medidas y trasera intactas.
    let saved = await heightVariants(token);
    expect(saved.variants).toEqual([
      expect.objectContaining({ nominalDimensionMm: 108, label: 'M' }),
      expect.objectContaining({ nominalDimensionMm: 209, label: 'E', backHeightMm: 167 }),
    ]);
    expect(saved.variants[0]!.backHeightMm).toBeUndefined();
    expect(saved.drawerSystem).toEqual({});
    await page.screenshot({ path: 'test-results/1633-labels-confirmed-1280.png', fullPage: true });

    // «Añadir altura» con trasera.
    await detail.getByTestId('drawer-family-add-height').click();
    await page.getByTestId('hardware-system-height-label').fill('Alta 250');
    await page.getByTestId('hardware-system-height-kh').fill('250');
    await page.getByTestId('hardware-system-height-back').fill('0');
    await expect(page.getByTestId('hardware-system-height-back')).toHaveAttribute('aria-invalid', 'true');
    await page.getByTestId('hardware-system-height-back').fill('228');
    await page.getByTestId('hardware-system-height-cost').fill('640');
    await page.screenshot({ path: 'test-results/1633-add-height-back-1280.png', fullPage: true });
    await page.getByTestId('hardware-system-height-submit').click();
    await expect(page.getByTestId('drawer-family-back-Alta 250')).toHaveText('Trasera 228 mm', { timeout: 30_000 });

    saved = await heightVariants(token);
    expect(saved.variants.at(-1)).toEqual(
      expect.objectContaining({ nominalDimensionMm: 250, label: 'Alta 250', backHeightMm: 228 }),
    );
    expect(saved.variants).toHaveLength(3);

    const modal = page.getByRole('dialog', { name: /Añadir altura/ });
    if (await modal.isVisible()) await modal.getByRole('button', { name: 'Cancelar' }).click();
    await expect(modal).toBeHidden();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/hardware');
    await page.getByRole('tab', { name: /Familias de cajón/ }).click();
    await page.getByRole('button', { name: 'Ver la familia Cajón Legado QA' }).click();
    await expect(page.getByTestId('drawer-family-back-Alta 250')).toHaveText('Trasera 228 mm');
    await page.screenshot({ path: 'test-results/1633-labels-back-390.png', fullPage: true });
  });

  test('la lista de Herrajes agrupa los juegos de la familia en una card', async ({ page }) => {
    test.setTimeout(120_000);
    await loginOwner(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/hardware');

    const group = page.getByTestId(`drawer-family-group-${CODE}-CAJON`);
    await expect(group).toContainText('Cajón Legado QA');
    await expect(group).toContainText('3 juegos · 0 insertos · M / E / Alta 250');
    // Sueltos no: ni los juegos ni las partes de diseño del juego nuevo.
    await expect(page.getByRole('row', { name: new RegExp(`${CODE}-M\\b`) })).toHaveCount(0);
    await page.screenshot({ path: 'test-results/1633-groups-list-1280.png', fullPage: true });

    // La búsqueda los lista planos, cada uno con su familia.
    await page.getByRole('searchbox', { name: 'Buscar herrajes' }).fill(CODE);
    await expect(page.getByTestId(`hardware-family-badge-${CODE}-M`)).toHaveText('Familia Cajón Legado QA');
    await expect(page.getByTestId(`hardware-family-badge-${CODE}-ALTA-250`)).toHaveText('Familia Cajón Legado QA');
    await expect(page.getByTestId('drawer-family-groups')).toHaveCount(0);
    await page.screenshot({ path: 'test-results/1633-groups-search-1280.png', fullPage: true });
    await page.getByRole('searchbox', { name: 'Buscar herrajes' }).fill('');

    // La card abre el detalle en su pestaña, con el foco en el título.
    await group.getByRole('button', { name: 'Ver la familia Cajón Legado QA' }).click();
    await expect(page.getByRole('tab', { name: /Familias de cajón/ })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('heading', { name: 'Cajón Legado QA' })).toBeFocused();
    await page.getByTestId('drawer-family-back').click();
    await expect(page.getByTestId(`drawer-family-card-${CODE}-CAJON`)).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/hardware');
    await expect(page.getByTestId(`drawer-family-group-${CODE}-CAJON`)).toBeVisible();
    await page.getByTestId(`drawer-family-group-${CODE}-CAJON`).scrollIntoViewIfNeeded();
    await page.screenshot({ path: 'test-results/1633-groups-list-390.png', fullPage: true });
  });
});
