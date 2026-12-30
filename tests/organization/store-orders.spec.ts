import { expect, test } from '@playwright/test';
import { GraneteApiClient } from '@granete/storage';
import { required } from './support/api';
import { captureWidths, signIn } from './support/browser';
import { openStoreProject } from './support/publishedCatalog';

/**
 * #456 — la tienda manda la cotización aceptada a la fábrica, le contesta y
 * sigue el pedido hasta la fecha comprometida. Servidor y base reales.
 */
const STORE = { name: 'Tienda Pedidos 456', slug: 'tienda-pedidos-456', admin: 'store-orders-admin@example.test' };

test('#456 la tienda manda su pedido, contesta y lo sigue', async ({ page }) => {
  test.setTimeout(240_000);
  const api = new GraneteApiClient(required('ORGANIZATION_API_BASE'));
  const { factory, admin, relationship, call, projectId } = await openStoreProject(api, STORE);
  await api.changeStoreRetailPolicy(admin.token, { relationship_id: relationship.id, expected_version: 0, currency: 'MXN', markup_percent: 100, products: [], promotions: [],
    rounding: 1, tax_percent: 0, tax_included: false, seller_discount_percent: 5, manager_discount_percent: 10 });
  const quote = await call('POST', `/projects/${projectId}/quote-revisions`, {}, 'store-orders-quote-0001') as { id: string };

  await signIn(page, STORE.admin, STORE.name);
  await page.goto(`/quotes/${projectId}/reconciliacion`);
  const panel = page.getByTestId('manufacturing-order-panel');
  await expect(panel).toContainText('Cuando el cliente acepte la cotización');
  await expect(panel.getByRole('button')).toHaveCount(0);
  await call('POST', `/projects/${projectId}/quote-revisions/${quote.id}:publish`, {}, 'store-orders-publish-0001');
  await call('POST', `/projects/${projectId}/quote-revisions/${quote.id}:accept`, {}, 'store-orders-accept-0001');
  await page.reload();

  // 2 × 1000 + 2000: lo que paga la tienda, sin su mano de obra.
  await panel.getByRole('button', { name: 'Enviar a la fábrica' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('3 muebles, $4,000.00 MXN de compra');
  await dialog.getByLabel('Para cuándo lo querés (opcional)').fill('2099-03-04');
  await dialog.getByLabel('Nota para la fábrica (opcional)').fill('Entrega en planta baja');
  await captureWidths(page, '456-tienda-enviar');
  await dialog.getByRole('button', { name: 'Enviar pedido' }).click();
  await expect(panel.getByRole('status')).toContainText('Pedido enviado a');
  await expect(panel.getByText('Enviado', { exact: true }).first()).toBeVisible();

  const [sent] = (await api.listManufacturingOrdersPage(factory.token, { side: 'factory', project_id: projectId })).items;
  await api.startManufacturingOrderReview(factory.token, sent!.id, 1, {});
  await api.requestManufacturingOrderClarification(factory.token, sent!.id, 2, { note: '¿El zócalo va en blanco?' });

  // La pregunta llega al Inicio y se contesta desde la obra.
  await page.goto('/');
  const inbox = page.getByTestId('store-orders-inbox');
  await expect(inbox).toContainText('¿El zócalo va en blanco?');
  await captureWidths(page, '456-tienda-inicio');
  await inbox.getByRole('button', { name: 'Responder' }).click();
  await expect(panel.getByText('Falta una aclaración').first()).toBeVisible();
  await panel.scrollIntoViewIfNeeded();
  await captureWidths(page, '456-tienda-pregunta');
  await panel.getByRole('button', { name: 'Responder' }).click();
  await dialog.getByLabel('Tu respuesta').fill('Sí, blanco');
  await dialog.getByRole('button', { name: 'Reenviar pedido' }).click();
  await expect(panel.getByText('Reenviado', { exact: true }).first()).toBeVisible();

  await api.startManufacturingOrderReview(factory.token, sent!.id, 4, {});
  await api.acceptManufacturingOrder(factory.token, sent!.id, 5, {});
  await api.scheduleManufacturingOrder(factory.token, sent!.id, 6, { committed_date: '2099-03-11' });
  await page.reload();
  await expect(panel.getByText('11/03/2099').first()).toBeVisible();
  await expect(panel.getByRole('button')).toHaveCount(0);
  await panel.getByText('Ver historial y muebles').click();
  await expect(panel.locator('ol > li')).toHaveCount(7);
  await panel.scrollIntoViewIfNeeded();
  await captureWidths(page, '456-tienda-programado');

  // La fábrica lo cancela antes de producir y la obra puede mandar otro.
  await api.cancelManufacturingOrder(factory.token, sent!.id, 7, { note: 'No llega el material' });
  await page.goto('/');
  await expect(inbox).toContainText('No llega el material');
  await inbox.getByRole('button', { name: 'Ver pedido' }).click();
  await panel.getByRole('button', { name: 'Enviar otro pedido' }).click();
  await dialog.getByRole('button', { name: 'Enviar pedido' }).click();
  await expect(panel.getByRole('status')).toContainText('Pedido enviado a');

  // Y la tienda lo cancela mientras la fábrica no lo aceptó.
  await panel.getByRole('button', { name: 'Cancelar pedido' }).click();
  await dialog.getByLabel('Por qué').fill('El cliente desistió');
  await dialog.getByRole('button', { name: 'Cancelar pedido' }).click();
  await expect(panel.getByRole('status')).toHaveText('Cancelaste el pedido.');
  await expect(panel.getByText('Cancelado', { exact: true }).first()).toBeVisible();
});
