/*
 * #1633 — «Editar familia».
 *
 * Desde el detalle de una familia de cajón, «Editar familia» (la primaria
 * contextual) edita en un solo guardado transaccional el nombre, la marca,
 * las etiquetas, los mínimos, la trasera, el precio de cada juego y el orden
 * de las alturas; cambiar un mínimo pide confirmación. Si otro guardó la
 * familia mientras se editaba (412), el modal muestra «La familia cambió
 * mientras editabas» con «Recargar», y recargar conserva lo escrito. Una
 * familia con una altura sin juego no se puede editar: el botón queda
 * deshabilitado con su razón.
 * Navegador real, Go y PostgreSQL; readback exacto por API.
 */
import { expect, test, type Page } from '@playwright/test';
import { required } from './support/api';

const CODE = 'AUT-EDT';

type Json = Record<string, unknown>;
interface Variant {
  nominalDimensionMm?: number;
  label?: string;
  backHeightMm?: number;
  hardwareId?: string;
  commercialKitHardwareId?: string;
}

async function api(
  token: string,
  method: string,
  path: string,
  body?: Json,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: unknown }> {
  const res = await fetch(required('ORGANIZATION_API_BASE') + path, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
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

async function family(token: string, code: string): Promise<{ id: string; version: number; name: string; drawerSystem: unknown; heightMm: number; variants: Variant[] }> {
  const res = await api(token, 'GET', '/catalog/agregados');
  expect(res.status).toBe(200);
  const agr = (res.body as Json[]).find((a) => a.code === code)!;
  const sets = (agr.variant_sets ?? []) as { dimension?: string; variants?: Variant[] }[];
  return {
    id: agr.id as string,
    version: agr.version as number,
    name: agr.name as string,
    drawerSystem: agr.drawer_system,
    heightMm: agr.height_mm as number,
    variants: sets.find((vs) => vs.dimension === 'height')?.variants ?? [],
  };
}

async function kitCost(token: string, id: string): Promise<number> {
  const res = await api(token, 'GET', `/catalog/hardware/${id}`);
  expect(res.status).toBe(200);
  return (res.body as Json).cost_per_unit as number;
}

async function seedFamily(token: string, code: string, name: string, kitIds?: Record<string, string>): Promise<Record<string, string>> {
  const kits: Record<string, string> = { ...kitIds };
  if (!kitIds) {
    for (const [suffix, cost] of [['M', 420], ['E', 510]] as const) {
      const res = await api(token, 'POST', '/catalog/hardware', {
        code: `${code}-${suffix}`, name: `Juego ${suffix}`, unit: 'set', cost_per_unit: cost,
      });
      expect([200, 201], JSON.stringify(res.body)).toContain(res.status);
      kits[suffix] = (res.body as Json).id as string;
    }
  }
  const created = await api(token, 'POST', '/catalog/agregados', {
    id: crypto.randomUUID(),
    code: `${code}-CAJON`,
    name,
    width_mm: 570,
    height_mm: 209,
    depth_mm: 530,
    commercial_kit_hardware_id: kits.M,
    drawer_system: { brand: 'Blum' },
    variant_sets: [
      {
        id: crypto.randomUUID(),
        dimension: 'height',
        variants: [
          { nominalDimensionMm: 108, hardwareId: kits.M, commercialKitHardwareId: kits.M, label: 'M' },
          { nominalDimensionMm: 209, hardwareId: kits.E, commercialKitHardwareId: kits.E, label: 'E', backHeightMm: 167 },
        ],
      },
    ],
  });
  expect([200, 201], JSON.stringify(created.body)).toContain(created.status);
  return kits;
}

async function openFamily(page: Page, name: string) {
  await page.goto('/hardware');
  await page.getByRole('tab', { name: /Familias de cajón/ }).click();
  await page.getByRole('button', { name: `Ver la familia ${name}` }).click();
  return page.getByTestId('drawer-family-detail');
}

test.describe.serial('#1633 «Editar familia»', () => {
  test('edita identidad, alturas y orden en un guardado; stale con «Recargar»; bloqueada con razón', async ({ page }) => {
    test.setTimeout(240_000);
    const token = await loginOwner(page);
    const kits = await seedFamily(token, CODE, 'Cajón Edición QA');

    await page.setViewportSize({ width: 1280, height: 900 });
    const detail = await openFamily(page, 'Cajón Edición QA');
    const editButton = detail.getByRole('button', { name: 'Editar familia' });
    await expect(editButton).toHaveClass(/btn--primary/);
    await expect(editButton).toBeEnabled();
    await editButton.click();

    const modal = page.getByTestId('drawer-family-edit-modal');
    await expect(modal).toBeVisible();
    await modal.getByTestId('drawer-family-edit-name').fill('Legrabox QA');
    await modal.getByTestId('drawer-family-edit-line').fill('Legrabox');
    await modal.getByTestId('drawer-family-edit-label-1').fill('E alta');
    await modal.getByTestId('drawer-family-edit-backHeightMm-1').fill('185');
    await modal.getByTestId('drawer-family-edit-kitCostPerUnit-0').fill('455');
    await modal.getByTestId('drawer-family-edit-khMinMm-0').fill('106');
    await modal.getByRole('button', { name: 'Subir la altura E alta' }).click();
    // Validación por campo: una etiqueta repetida marca el campo y no guarda.
    await modal.getByTestId('drawer-family-edit-label-1').fill('e alta');
    await modal.getByRole('button', { name: 'Guardar' }).click();
    await expect(modal.getByTestId('drawer-family-edit-label-1')).toHaveAttribute('aria-invalid', 'true');
    await expect(modal.getByTestId('drawer-family-edit-label-1-error')).toHaveText('Otra altura ya se llama «e alta».');
    await page.screenshot({ path: 'test-results/1633-edit-invalid-1280.png', fullPage: true });
    await modal.getByTestId('drawer-family-edit-label-1').fill('M');

    await modal.getByRole('button', { name: 'Guardar' }).click();
    await expect(modal.getByTestId('drawer-family-edit-confirm-minimums')).toContainText('Cambiás el mínimo de M');
    await page.screenshot({ path: 'test-results/1633-edit-confirm-minimum-1280.png', fullPage: true });
    await modal.getByRole('button', { name: 'Guardar igual' }).click();
    await expect(modal).toBeHidden({ timeout: 30_000 });
    await expect(detail.getByRole('heading', { name: 'Legrabox QA' })).toBeVisible();

    // Readback: un solo guardado con todo; altura externa al mínimo mayor.
    let saved = await family(token, `${CODE}-CAJON`);
    expect(saved.name).toBe('Legrabox QA');
    expect(saved.drawerSystem).toEqual({ brand: 'Blum', line: 'Legrabox' });
    expect(saved.variants.map((v) => [v.commercialKitHardwareId, v.label, v.nominalDimensionMm, v.backHeightMm])).toEqual([
      [kits.E, 'E alta', 209, 185],
      [kits.M, 'M', 106, undefined],
    ]);
    expect(saved.heightMm).toBe(209);
    expect(await kitCost(token, kits.M!)).toBe(455);
    expect(await kitCost(token, kits.E!)).toBe(510);
    await page.screenshot({ path: 'test-results/1633-edit-saved-1280.png', fullPage: true });

    // Stale: otro guarda la familia mientras el modal está abierto.
    await detail.getByRole('button', { name: 'Editar familia' }).click();
    await expect(modal).toBeVisible();
    await modal.getByTestId('drawer-family-edit-name').fill('Nombre mío');
    const other = await api(
      token,
      'PUT',
      `/catalog/hardware-kit-systems/${saved.id}`,
      {
        name: 'Nombre de otro',
        drawer_system: { brand: 'Blum', line: 'Legrabox' },
        heights: [
          { kit_hardware_id: kits.E, label: 'E alta', nominalDimensionMm: 209, backHeightMm: 185, cost_per_unit: 510 },
          { kit_hardware_id: kits.M, label: 'M', nominalDimensionMm: 106, cost_per_unit: 470 },
        ],
      },
      { 'If-Match': `"v${saved.version}"` },
    );
    expect(other.status, JSON.stringify(other.body)).toBe(200);

    await modal.getByRole('button', { name: 'Guardar' }).click();
    await expect(modal.getByTestId('drawer-family-edit-stale')).toContainText('La familia cambió mientras editabas.');
    await expect(modal.getByRole('button', { name: 'Guardar' })).toBeDisabled();
    expect((await family(token, `${CODE}-CAJON`)).name).toBe('Nombre de otro');
    await page.screenshot({ path: 'test-results/1633-edit-stale-1280.png', fullPage: true });

    await modal.getByRole('button', { name: 'Recargar' }).click();
    await expect(modal.getByTestId('drawer-family-edit-reloaded')).toContainText('Tus cambios siguen acá');
    await expect(modal.getByTestId('drawer-family-edit-name')).toHaveValue('Nombre mío');
    // Lo que no tocaste toma lo fresco: el precio de M que guardó el otro
    // (470) no se pisa con el que había al abrir (455).
    await expect(modal.getByTestId('drawer-family-edit-kitCostPerUnit-1')).toHaveValue('470');
    await modal.getByRole('button', { name: 'Guardar' }).click();
    await expect(modal).toBeHidden({ timeout: 30_000 });
    saved = await family(token, `${CODE}-CAJON`);
    expect(saved.name).toBe('Nombre mío');
    expect(await kitCost(token, kits.M!)).toBe(470);

    // Bloqueada: una familia con una altura cuyo juego no está en el catálogo.
    await seedFamily(token, `${CODE}-ROTA`, 'Cajón Roto QA', { M: kits.M!, E: crypto.randomUUID() });
    const broken = await openFamily(page, 'Cajón Roto QA');
    const blockedButton = broken.getByRole('button', { name: 'Editar familia' });
    await expect(blockedButton).toBeDisabled();
    await expect(broken.getByTestId('drawer-family-edit-blocked')).toContainText('apunta a un juego que ya no está en el catálogo');
    await expect(blockedButton).toHaveAttribute('aria-describedby', 'drawer-family-edit-blocked');
    await page.screenshot({ path: 'test-results/1633-edit-blocked-1280.png', fullPage: true });

    // Móvil: el modal en 390 px.
    await page.setViewportSize({ width: 390, height: 844 });
    const mobile = await openFamily(page, 'Nombre mío');
    await mobile.getByRole('button', { name: 'Editar familia' }).click();
    await expect(modal).toBeVisible();
    await page.screenshot({ path: 'test-results/1633-edit-modal-390.png', fullPage: true });
    await modal.getByRole('button', { name: 'Cancelar' }).click();
    await expect(modal).toBeHidden();
  });
});
