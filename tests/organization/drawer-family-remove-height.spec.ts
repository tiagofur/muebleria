/*
 * #1633 — «Quitar altura».
 *
 * Desde el detalle de una familia de cajón, «Quitar altura» abre un modal
 * donde se elige la altura; el servidor dice si se puede. Una altura cuyo
 * juego usa otro ensamble queda bloqueada con su razón (botón deshabilitado,
 * razón asociada); una que nadie usa se quita en un guardado transaccional
 * (variante, juego y partes); la única altura que queda no se quita.
 * Navegador real, Go y PostgreSQL; readback exacto por API.
 */
import { expect, test, type Page } from '@playwright/test';
import { required } from './support/api';

const CODE = 'AUT-RMV';

type Json = Record<string, unknown>;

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

async function heightLabels(token: string, code: string): Promise<string[]> {
  const res = await api(token, 'GET', '/catalog/agregados');
  expect(res.status).toBe(200);
  const agr = (res.body as Json[]).find((a) => a.code === code)!;
  const sets = (agr.variant_sets ?? []) as { dimension?: string; variants?: { label?: string }[] }[];
  return (sets.find((vs) => vs.dimension === 'height')?.variants ?? []).map((v) => v.label ?? '');
}

async function seedFamily(token: string, code: string, name: string, kits: Record<string, string>): Promise<void> {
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
          { nominalDimensionMm: 209, hardwareId: kits.E, commercialKitHardwareId: kits.E, label: 'E' },
        ],
      },
    ],
  });
  expect([200, 201], JSON.stringify(created.body)).toContain(created.status);
}

async function newKit(token: string, code: string, cost: number): Promise<string> {
  const res = await api(token, 'POST', '/catalog/hardware', { code, name: code, unit: 'set', cost_per_unit: cost });
  expect([200, 201], JSON.stringify(res.body)).toContain(res.status);
  return (res.body as Json).id as string;
}

test.describe.serial('#1633 «Quitar altura»', () => {
  test('bloquea la altura en uso con su razón, quita la libre y no deja quitar la última', async ({ page }) => {
    test.setTimeout(240_000);
    const token = await loginOwner(page);
    const kits = { M: await newKit(token, `${CODE}-M`, 420), E: await newKit(token, `${CODE}-E`, 510) };
    await seedFamily(token, CODE, 'Cajón Quitar QA', kits);
    // Otro ensamble usa el juego M: quitar M rompería esa familia.
    await seedFamily(token, `${CODE}-OTRA`, 'Cajón Otra QA', { M: kits.M, E: await newKit(token, `${CODE}-OE`, 1) });

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/hardware');
    await page.getByRole('tab', { name: /Familias de cajón/ }).click();
    await page.getByRole('button', { name: 'Ver la familia Cajón Quitar QA' }).click();
    const detail = page.getByTestId('drawer-family-detail');
    await detail.getByRole('button', { name: 'Quitar altura' }).click();

    const modal = page.getByTestId('drawer-family-remove-height-modal');
    await expect(modal).toBeVisible();
    const confirm = modal.getByTestId('drawer-family-remove-height-confirm');
    await expect(confirm).toBeDisabled();

    // Bloqueada: M la usa otro ensamble; la razón está asociada al botón.
    await modal.getByTestId('drawer-family-remove-height-option-M').check();
    const reason = modal.getByTestId('drawer-family-remove-height-blocked');
    await expect(reason).toContainText('agregado');
    await expect(reason).toContainText('desactivala en vez de borrarla');
    await expect(confirm).toBeDisabled();
    await expect(confirm).toHaveAttribute('aria-describedby', (await reason.getAttribute('id')) ?? '');
    await page.screenshot({ path: 'test-results/1633-remove-blocked-1280.png', fullPage: true });

    // E nadie la usa: se puede quitar.
    await modal.getByTestId('drawer-family-remove-height-option-E').check();
    await expect(confirm).toBeEnabled();
    await expect(confirm).toHaveText('Quitar la altura E');
    await page.screenshot({ path: 'test-results/1633-remove-ok-1280.png', fullPage: true });
    await confirm.click();
    await expect(modal).toBeHidden({ timeout: 30_000 });

    // Readback: la variante y el juego E ya no existen; M sigue.
    expect(await heightLabels(token, `${CODE}-CAJON`)).toEqual(['M']);
    expect((await api(token, 'GET', `/catalog/hardware/${kits.E}`)).status).toBe(404);
    expect((await api(token, 'GET', `/catalog/hardware/${kits.M}`)).status).toBe(200);
    await expect(detail.getByTestId('drawer-family-row-E')).toHaveCount(0);
    await expect(detail.getByTestId('drawer-family-row-M')).toBeVisible();
    await page.screenshot({ path: 'test-results/1633-remove-done-1280.png', fullPage: true });

    // La única altura que queda no se quita.
    await detail.getByRole('button', { name: 'Quitar altura' }).click();
    await modal.getByTestId('drawer-family-remove-height-option-M').check();
    await expect(modal.getByTestId('drawer-family-remove-height-blocked')).toContainText('única altura');
    await expect(confirm).toBeDisabled();
    await page.screenshot({ path: 'test-results/1633-remove-last-1280.png', fullPage: true });

    // Móvil.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: 'test-results/1633-remove-modal-390.png', fullPage: true });
    await modal.getByRole('button', { name: 'Cancelar' }).click();
    await expect(modal).toBeHidden();
  });
});
