import { expect, test } from '@playwright/test';
import { GraneteApiClient } from '@granete/storage';
import { putWorkingCopyCurrent, required } from './support/api';
import { captureWidths, signIn } from './support/browser';
import { openStoreProject } from './support/publishedCatalog';

/**
 * #456 — la fábrica contesta el pedido de una tienda, le pone fecha y marca su
 * avance hasta completarlo; en el medio libera la obra con sus recetas. Servidor y base reales.
 */
const STORE = { name: 'Tienda Avance 456', slug: 'tienda-avance-456', admin: 'factory-orders-admin@example.test' };

test('#456 la fábrica atiende el pedido de una tienda', async ({ page }) => {
  test.setTimeout(240_000);
  const api = new GraneteApiClient(required('ORGANIZATION_API_BASE'));
  const { factory, admin, relationship, call, projectId } = await openStoreProject(api, STORE);
  await api.changeStoreRetailPolicy(admin.token, { relationship_id: relationship.id, expected_version: 0, currency: 'MXN', markup_percent: 100, products: [], promotions: [],
    rounding: 1, tax_percent: 0, tax_included: false, seller_discount_percent: 5, manager_discount_percent: 10 });
  const quote = await call('POST', `/projects/${projectId}/quote-revisions`, {}, 'factory-orders-quote-0001') as { id: string };
  await call('POST', `/projects/${projectId}/quote-revisions/${quote.id}:publish`, {}, 'factory-orders-publish-0001');
  await call('POST', `/projects/${projectId}/quote-revisions/${quote.id}:accept`, {}, 'factory-orders-accept-0001');

  // Vendida y sin pedido: el menú ya la muestra, y el informe dice qué falta.
  await signIn(page, required('ORGANIZATION_GATE_A_OWNER_EMAIL'), 'Browser Gate A');
  const screen = page.getByTestId('factory-orders-screen');
  await page.getByRole('link', { name: 'Pedidos de tiendas' }).click();
  await screen.getByRole('tab', { name: 'Obras sin pedido' }).click();
  await expect(screen.getByRole('listitem').filter({ hasText: STORE.name })).toContainText('Falta que la tienda te mande el pedido.');
  await captureWidths(page, '456-fabrica-sin-pedido');

  const sent = await api.submitManufacturingOrder(admin.token, { relationship_id: relationship.id, quote_revision_id: quote.id, requested_date: '2099-03-04', note: 'Entrega en planta baja' });

  await page.goto('/');
  const inbox = page.getByTestId('factory-orders-inbox');
  await expect(inbox.getByRole('listitem').filter({ hasText: STORE.name })).toContainText('3 muebles · $4,000.00 MXN');
  await captureWidths(page, '456-fabrica-inicio');
  await page.getByRole('link', { name: 'Pedidos de tiendas' }).click();
  await expect(screen.getByRole('region', { name: 'Esperan tu respuesta' }).getByRole('listitem').filter({ hasText: STORE.name })).toBeVisible();
  await captureWidths(page, '456-fabrica-lista');
  await screen.getByRole('listitem').filter({ hasText: STORE.name }).getByRole('button', { name: 'Ver pedido' }).click();
  await expect(screen.getByText(`${STORE.name}: Entrega en planta baja`)).toBeVisible();

  const dialog = page.getByRole('dialog');
  const step = async (button: string, done: string, fill?: () => Promise<void>) => {
    await screen.getByRole('button', { name: button }).click();
    await fill?.();
    await dialog.getByRole('button', { name: button }).click();
    await expect(screen.getByRole('status')).toHaveText(done);
  };
  await step('Empezar a revisar', 'Empezaste a revisar el pedido.');
  await captureWidths(page, '456-fabrica-pedido');
  await step('Pedir aclaración', 'Le preguntaste a la tienda.', () => dialog.getByLabel('Qué necesitás saber').fill('¿El zócalo va en blanco?'));
  await expect(screen.getByText('Falta que la tienda responda.')).toBeVisible();
  await api.respondManufacturingOrder(admin.token, sent.id, 3, { quote_revision_id: quote.id, requested_date: '2099-03-04', note: 'Sí, blanco' });
  // La dirección guarda el pedido abierto.
  await page.reload();
  await expect(screen.getByText(`${STORE.name}: Sí, blanco`)).toBeVisible();
  await step('Empezar a revisar', 'Empezaste a revisar el pedido.');
  await step('Aceptar', 'Aceptaste el pedido. Falta ponerle fecha.');

  // Sin el diseño aprobado de la tienda no hay qué liberar.
  const production = screen.getByRole('region', { name: 'Liberación a producción' });
  await expect(production).toContainText('Falta que la tienda publique y apruebe el diseño de la obra.');
  const items = (await api.listProjectQuoteRevisions(admin.token, projectId)).find((item) => item.id === quote.id)!.items;
  const design = await api.createProjectDesign(admin.token, projectId, { name: 'Cocina' });
  await putWorkingCopyCurrent(api, admin.token, design.id, { items: items.map((item) => ({ furniture_instance_id: item.furnitureInstanceId,
    furniture_definition_id: item.furnitureDefinitionId!, parameters: item.parameters, material_choices: item.materialChoices })) });
  const revision = await api.publishDesignRevision(admin.token, design.id, { source_type: 'manual', base_revision_id: null });
  await api.approveProjectDesignRevisionForProduction(admin.token, projectId, design.id, revision.id, { quoteRevisionId: quote.id });
  // La tienda aprueba su diseño, pero la libera la fábrica.
  await expect(api.createProductionRelease(admin.token, projectId, { design_revision_id: revision.id, quote_revision_id: quote.id }))
    .rejects.toThrow('La libera la fábrica que la hace, cuando acepta tu pedido');
  const storePage = await page.context().browser()!.newPage();
  await signIn(storePage, STORE.admin, STORE.name);
  await storePage.goto(`/quotes/${projectId}/reconciliacion?qrev=${quote.id}&design=${design.id}&rev=${revision.id}`);
  await expect(storePage.getByTestId('factory-release-panel')).toContainText('La libera la fábrica, cuando acepta tu pedido.');
  await expect(storePage.getByTestId('release-panel')).toHaveCount(0);
  await storePage.getByTestId('factory-release-panel').scrollIntoViewIfNeeded();
  await captureWidths(storePage, '456-tienda-no-libera');
  await storePage.close();
  await page.reload();
  await expect(production).toContainText('La tienda ya aprobó el diseño.');
  await captureWidths(page, '456-fabrica-por-liberar');
  await step('Liberar a producción', 'Liberaste la obra a producción. Es la liberación 1.', async () => {
    await expect(dialog).toContainText('Diseño: Cocina, revisión 1.');
    await captureWidths(page, '456-fabrica-liberar');
  });
  await captureWidths(page, '456-fabrica-liberada');
  await production.getByRole('button', { name: 'Ver en Ingeniería' }).click();
  await expect(page).toHaveURL(new RegExp(`/engineering/${projectId}\\?release=`));
  await page.getByRole('tab', { name: 'Despiece' }).click();
  await captureWidths(page, '456-fabrica-despiece');
  await page.goBack();
  const cutting = await api.getProjectProductionReleaseCuttingDemand(factory.token, projectId, (await api.listProjectProductionReleases(factory.token, projectId))[0]!.id);
  expect(cutting.units.map((unit) => unit.module_code).sort()).toEqual(['CAT-60', 'CAT-60', 'CAT-80']);
  // La tienda sabe que se liberó y no lee cómo se fabrica.
  const [release] = await api.listProjectProductionReleases(admin.token, projectId);
  expect(release!.organization_id).toBe(factory.organization!.id);
  await expect(api.getProjectProductionReleaseCuttingDemand(admin.token, projectId, release!.id)).rejects.toThrow();

  await step('Poner fecha', 'Le pusiste fecha al pedido.', async () => {
    await expect(dialog.getByLabel('Fecha comprometida')).toHaveValue('2099-03-04');
    await captureWidths(page, '456-fabrica-fecha');
  });
  await step('Cambiar fecha', 'Cambiaste la fecha.', async () => {
    await dialog.getByLabel('Fecha comprometida').fill('2099-03-11');
    await dialog.getByLabel('Por qué cambia').fill('Falta material');
  });
  await expect(screen.getByRole('button', { name: 'Cancelar pedido' })).toBeVisible();
  await step('Marcar en producción', 'El pedido está en producción.');
  await expect(screen.getByRole('button', { name: 'Cancelar pedido' })).toHaveCount(0);
  await step('Marcar listo', 'El pedido está listo para entregar.');
  await step('Completar', 'Completaste el pedido.');
  await captureWidths(page, '456-fabrica-completado');

  // La tienda leyó lo mismo.
  const seen = await api.getManufacturingOrder(admin.token, sent.id);
  expect([seen.status, seen.committed_date, seen.events!.length]).toEqual(['completed', '2099-03-11', 11]);
  await screen.getByRole('button', { name: 'Todos los pedidos' }).click();
  await screen.getByRole('tab', { name: 'Cerrados' }).click();
  await expect(screen.getByRole('listitem').filter({ hasText: STORE.name })).toContainText('Completado');
});
