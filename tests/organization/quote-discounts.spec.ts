import { expect, test } from '@playwright/test';
import { GraneteApiClient } from '@granete/storage';
import { required } from './support/api';
import { captureWidths, signIn } from './support/browser';
import { PUBLISHABLE, openStoreProject } from './support/publishedCatalog';

/**
 * #455 — quien vende da descuento hasta su límite y pide lo que pasa; la
 * administración lo decide desde su Inicio. Servidor y base reales.
 */
const STORE = { name: 'Tienda Descuentos 455', slug: 'tienda-descuentos-455', admin: 'store-discounts-admin@example.test' };
const [LOW, HIGH] = PUBLISHABLE;
const SELLER = 'store-discounts-seller@example.test';

test('#455 un descuento se da, se pide, se rechaza y se aprueba', async ({ page, browser }) => {
  test.setTimeout(240_000);
  const api = new GraneteApiClient(required('ORGANIZATION_API_BASE'));
  const { admin, relationship, call, projectId } = await openStoreProject(api, STORE);
  // El doble de lo que paga: 2 × 2000 + 4000 + 300 de mano de obra.
  await api.changeStoreRetailPolicy(admin.token, { relationship_id: relationship.id, expected_version: 0, currency: 'MXN', markup_percent: 100, products: [], promotions: [],
    rounding: 1, tax_percent: 0, tax_included: false, seller_discount_percent: 5, manager_discount_percent: 10 });
  await call('POST', `/projects/${projectId}/quote-revisions`, {}, 'quote-discounts-quote-0001');
  const invitation = await api.createInvitation(admin.token, { email: SELLER, roles: ['vendedor'] }, 'discounts-455-invite');
  await api.acceptInvitation({ token: invitation.invitation_token, password: required('ORGANIZATION_GATE_PASSWORD'), name: 'Vera Ventas' }, 'discounts-455-accept');
  const total = async () => {
    const quotes = await call('GET', `/projects/${projectId}/quote-revisions`) as { revisionNumber: number; commercialSnapshot: { breakdown: { salePrice: number } } }[];
    const last = quotes.reduce((a, b) => (b.revisionNumber > a.revisionNumber ? b : a));
    return [last.revisionNumber, last.commercialSnapshot.breakdown.salePrice];
  };
  expect(await total()).toEqual([1, 8300]);

  // La vendedora da 5 %, que es su límite: 8000 × 0.95 + 300.
  await signIn(page, SELLER, STORE.name);
  await expect(page.getByTestId('quote-discounts-inbox')).toHaveCount(0);
  // Lo que se cobra, sin lo que se paga.
  await page.goto('/showcase');
  await page.getByRole('tab', { name: 'Precios' }).click();
  const prices = page.getByTestId('retail-price-lookup');
  await expect(prices.getByRole('listitem').filter({ hasText: LOW.name })).toContainText('$2,000.00 MXN');
  await expect(prices).toContainText('Podés dar hasta 5 % de descuento sin pedir permiso.');
  await expect(prices).not.toContainText('$1,000.00');
  await captureWidths(page, '455-precios-vendedora');
  await prices.getByLabel('Buscar un precio').fill(HIGH.code);
  await expect(prices.getByRole('listitem')).toHaveText(new RegExp(`${HIGH.name}.*4,000`));
  await page.goto(`/quotes/${projectId}/reconciliacion`);
  const panel = page.getByTestId('quote-discount-panel');
  await panel.getByRole('button', { name: 'Dar descuento' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Descuento sobre los muebles (%)').fill('5');
  await dialog.getByRole('button', { name: 'Calcular' }).click();
  await expect(dialog.getByTestId('quote-discount-terms')).toContainText('$7,900.00 MXN');
  await dialog.getByRole('button', { name: 'Aplicar descuento' }).click();
  await expect(page.getByText('Revisión Q2 creada en borrador con 5 % de descuento.', { exact: false })).toBeVisible();
  await expect(panel).toContainText('$400.00 MXN menos');
  expect(await total()).toEqual([2, 7900]);

  // 20 % pasa su límite: queda pedido y la cotización no cambia.
  const ask = async (percent: string, reason: string) => {
    await panel.getByRole('button', { name: 'Cambiar descuento' }).click();
    await dialog.getByLabel('Descuento sobre los muebles (%)').fill(percent);
    await dialog.getByRole('button', { name: 'Calcular' }).click();
    await dialog.getByLabel('Motivo').fill(reason);
  };
  await ask('20', 'Cierra hoy si llegamos a su precio');
  await expect(dialog.getByRole('status')).toContainText('hasta 5 % sin pedir permiso');
  await captureWidths(page, '455-descuento-pedir');
  await dialog.getByRole('button', { name: 'Pedir aprobación' }).click();
  await expect(panel.getByText('Esperando aprobación')).toBeVisible();
  await panel.scrollIntoViewIfNeeded();
  await captureWidths(page, '455-descuento-esperando');
  expect(await total()).toEqual([2, 7900]);

  // La administración lo ve al entrar y lo rechaza con un motivo.
  const other = await browser.newContext();
  const boss = await other.newPage();
  await signIn(boss, STORE.admin, STORE.name);
  const inbox = boss.getByTestId('quote-discounts-inbox');
  await expect(inbox.getByRole('heading', { name: /Descuentos por aprobar\s*1/ })).toBeVisible();
  await expect(inbox).toContainText('Vera Ventas pide 20 % en Q2: de $7,900.00 MXN a $6,700.00 MXN');
  await captureWidths(boss, '455-descuento-inicio');
  await inbox.getByRole('button', { name: 'Rechazar' }).click();
  await boss.getByRole('dialog').getByLabel('Por qué no').fill('Hasta 15 % sí');
  await boss.getByRole('dialog').getByRole('button', { name: 'Rechazar' }).click();
  await expect(inbox.getByRole('status')).toHaveText('Rechazaste el descuento de Cocina Ríos.');

  // La vendedora se entera en su Inicio, y pide otro.
  await page.goto('/');
  const own = page.getByTestId('quote-discounts-inbox');
  await expect(own).toContainText('No aprobado');
  await expect(own).toContainText('Hasta 15 % sí');
  await captureWidths(page, '455-descuento-respuesta');
  await own.getByRole('button', { name: 'Ver cotización' }).click();
  await ask('15', 'Como hablamos');
  await dialog.getByRole('button', { name: 'Pedir aprobación' }).click();
  await expect(panel.getByText('Esperando aprobación')).toBeVisible();

  await boss.reload();
  await inbox.getByRole('button', { name: 'Aprobar' }).click();
  await boss.getByRole('dialog').getByRole('button', { name: 'Aprobar' }).click();
  await expect(inbox.getByRole('status')).toContainText('Aprobaste el descuento de Cocina Ríos');
  // 8000 × 0.85 + 300: reemplaza al 5 %, no se suma.
  expect(await total()).toEqual([3, 7100]);

  await page.goto('/');
  await expect(own).toContainText('Aprobado');
  await own.getByRole('listitem').filter({ hasText: 'Como hablamos' }).getByRole('button', { name: 'Ver cotización' }).click();
  await expect(panel).toContainText('$1,200.00 MXN menos');
  await panel.getByRole('button', { name: 'Quitar descuento' }).click();
  await expect(dialog.getByTestId('quote-discount-terms')).toContainText('$8,300.00 MXN');
  await dialog.getByRole('button', { name: 'Quitar descuento' }).click();
  await expect(panel.getByText('Sin descuento')).toBeVisible();
  expect(await total()).toEqual([4, 8300]);
  await other.close();
});
