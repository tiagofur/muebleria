import { expect, test, type Page } from '@playwright/test';
import { Pool } from 'pg';
import { APIWorkspaceRepository, GraneteApiClient, type Project } from '@granete/storage';
import { required } from './support/api';
import { mailboxFor, waitForMessage } from './support/mailpit';

/**
 * #1691 — avisos al cliente, navegador real sobre Go + PostgreSQL descartable
 * + buzón mailpit (sin interceptar rutas):
 *   - Ajustes: el taller enciende los avisos y cambia el asunto de
 *     «Instalación agendada»; la vista previa es el render del servidor.
 *   - Obra: agendar la instalación prepara un aviso pendiente (contador en la
 *     pestaña); «Enviar aviso» lo deja en cola y queda «Enviado» recién cuando
 *     el servidor SMTP lo aceptó; el email llega con la plantilla del taller.
 *   - Reagendar prepara un aviso nuevo con la nueva fecha; descartarlo pide
 *     confirmación y no envía nada.
 *   - Fase 2: «Preparar WhatsApp» arma el link wa.me con el mensaje del
 *     taller; sólo «Ya lo envié» lo deja enviado (quién y cuándo), sin email.
 */
const PROJECT_ID = '16911691-0000-4000-8000-000000000001';
const CUSTOMER_ID = '16911691-0000-4000-8000-000000000003';
const CUSTOMER_EMAIL = 'browser-gate-notices-1691@example.com';
const PROJECT_NAME = 'Obra Avisos E2E';

function apiBase(): string {
  return required('ORGANIZATION_API_BASE');
}

async function ownerRepository(): Promise<APIWorkspaceRepository> {
  const client = new GraneteApiClient(apiBase());
  const owner = await client.login({
    email: required('ORGANIZATION_GATE_A_OWNER_EMAIL'),
    password: required('ORGANIZATION_GATE_PASSWORD'),
    transport: 'web',
    org: required('ORGANIZATION_GATE_ORG_A_SLUG'),
  });
  return new APIWorkspaceRepository(apiBase(), { getAccessToken: () => owner.token });
}

async function scheduleInstallation(date: string): Promise<void> {
  const repository = await ownerRepository();
  const projects = await repository.getProjects();
  const project = projects.find((p: Project) => p.id === PROJECT_ID);
  if (!project) throw new Error('project not found');
  await repository.saveProject({ ...project, installationScheduledDate: date, updatedAt: new Date().toISOString() });
}

async function loginToA(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Email').fill(required('ORGANIZATION_GATE_A_OWNER_EMAIL'));
  await page.getByRole('textbox', { name: 'Contraseña', exact: true }).fill(required('ORGANIZATION_GATE_PASSWORD'));
  await page.getByRole('button', { name: 'Iniciar sesión' }).click();
  await expect(page.locator('.app-topbar__organization-text strong')).toHaveText('Browser Gate A');
  const welcomeTour = page.getByRole('dialog', { name: /Tour de Bienvenida/ });
  if (await welcomeTour.isVisible()) await welcomeTour.getByRole('button', { name: 'Omitir' }).click();
}

async function openNoticesTool(page: Page): Promise<void> {
  await page.goto(`/quotes/${PROJECT_ID}`);
  await expect(page.getByTestId('project-detail')).toBeVisible();
  const tab = page.getByTestId('project-tools-notices');
  if ((await tab.getAttribute('aria-pressed')) !== 'true') await tab.click();
  await expect(page.getByTestId('customer-notices-panel')).toBeVisible();
}

async function noticeRows(): Promise<{ status: string; installation_date: string | null; close_reason: string | null }[]> {
  const rows = await noticeDetails();
  return rows.map(({ status, installation_date, close_reason }) => ({ status, installation_date, close_reason }));
}

async function noticeDetails(): Promise<{ status: string; installation_date: string | null; close_reason: string | null; channel: string; recipient: string | null; confirmed: boolean; sent: boolean }[]> {
  const pool = new Pool({ connectionString: required('ORGANIZATION_TEST_DATABASE_URL') });
  try {
    const result = await pool.query(
      `SELECT status, to_char(installation_date, 'YYYY-MM-DD') AS installation_date, close_reason, channel, recipient,
              confirmed_by IS NOT NULL AS confirmed, sent_at IS NOT NULL AS sent
         FROM customer_notices WHERE project_id = $1 ORDER BY occurred_at, installation_date`,
      [PROJECT_ID],
    );
    return result.rows;
  } finally {
    await pool.end();
  }
}

test.describe.serial('#1691 avisos al cliente', () => {
  test.beforeAll(async () => {
    const repository = await ownerRepository();
    const catalog = await repository.getCatalog();
    await repository.saveCatalog({
      ...catalog,
      customers: [
        ...(catalog.customers ?? []).filter((c) => c.id !== CUSTOMER_ID),
        { id: CUSTOMER_ID, name: 'Ana Avisos', email: CUSTOMER_EMAIL, phone: '+52 55 1234 5678', active: true },
      ],
    });
    const now = new Date().toISOString();
    await repository.saveProject({
      id: PROJECT_ID, name: PROJECT_NAME, customerId: CUSTOMER_ID, currency: 'MXN', marginFactor: 1.3,
      laborFixedCost: 0, status: 'draft', createdAt: now, updatedAt: now, items: [],
    });
  });

  test('Ajustes: encender los avisos y personalizar el asunto', async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginToA(page);
    await page.goto('/settings');
    const section = page.getByTestId('customer-notices-settings');
    await expect(section.getByTestId('customer-notices-off-note')).toBeVisible({ timeout: 15_000 });
    await section.getByRole('switch', { name: 'Avisar a los clientes de los hitos de su pedido' }).check();

    const block = section.getByTestId('customer-notice-template-installation');
    const subject = block.getByLabel('Asunto');
    await subject.fill('Agendamos ');
    await block.getByRole('button', { name: 'Insertar variable obra' }).click();
    await subject.press('End');
    await subject.pressSequentially(' para el ');
    await block.getByRole('button', { name: 'Insertar variable fecha' }).click();
    await expect(subject).toHaveValue('Agendamos {obra} para el {fecha}');
    // The preview is the server's render with example data.
    await expect(section.getByTestId('customer-notice-preview-installation')).toContainText(/Agendamos .+ para el \d+ de \w+ de \d{4}/);

    await section.getByTestId('customer-notices-save').click();
    await expect(section.getByTestId('customer-notices-saved')).toBeVisible();
    await section.scrollIntoViewIfNeeded();
    await page.screenshot({ path: 'test-results/1691-settings-1280.png', fullPage: true });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(page.getByTestId('customer-notices-settings').getByRole('switch', { name: /Avisar a los clientes/ })).toBeChecked({ timeout: 15_000 });
    await expect(page.getByTestId('customer-notice-preview-installation')).toContainText(/Agendamos .+ para el \d+ de/);
    await page.getByTestId('customer-notices-settings').scrollIntoViewIfNeeded();
    await page.screenshot({ path: 'test-results/1691-settings-390.png', fullPage: true });
  });

  test('Obra: agendar prepara el aviso; enviarlo llega al buzón con la plantilla del taller', async ({ page }) => {
    test.setTimeout(150_000);
    await scheduleInstallation('2026-12-18');
    expect(await noticeRows()).toEqual([{ status: 'pending', installation_date: '2026-12-18', close_reason: null }]);

    await page.setViewportSize({ width: 1280, height: 900 });
    await loginToA(page);
    await page.goto(`/quotes/${PROJECT_ID}`);
    const tab = page.getByTestId('project-tools-notices');
    await expect(tab.getByTestId('customer-notices-badge')).toHaveText('1');
    await expect(tab).toHaveAccessibleName(/Avisos al cliente.*1 aviso pendiente/);
    await openNoticesTool(page);

    const panel = page.getByTestId('customer-notices-panel');
    const card = panel.getByTestId('customer-notice-pending-installation_scheduled');
    await expect(card).toContainText('Instalación agendada para el 18 dic 2026');
    await card.getByRole('button', { name: 'Ver el mensaje' }).click();
    await expect(card.getByTestId('customer-notice-email')).toContainText(`Agendamos ${PROJECT_NAME} para el 18 de diciembre de 2026`);
    await page.screenshot({ path: 'test-results/1691-project-pending-1280.png', fullPage: true });

    await card.getByRole('button', { name: 'Enviar por email' }).click();
    await expect(panel.getByTestId('customer-notices-status')).toContainText(`en cola para ${CUSTOMER_EMAIL}`);

    const message = await waitForMessage(CUSTOMER_EMAIL, new RegExp(`^Agendamos ${PROJECT_NAME} para el 18 de diciembre de 2026$`));
    expect(message.Text).toContain('Ana Avisos');
    await expect(panel.getByTestId('customer-notice-sent')).toBeVisible({ timeout: 20_000 });
    await expect(panel.getByTestId('customer-notice-sent')).toContainText(`Enviado · Email a ${CUSTOMER_EMAIL}`);
    await expect(tab.getByTestId('customer-notices-badge')).toHaveCount(0);
    await page.screenshot({ path: 'test-results/1691-project-sent-1280.png', fullPage: true });
    expect(await noticeRows()).toEqual([{ status: 'sent', installation_date: '2026-12-18', close_reason: null }]);
  });

  test('Obra: reagendar prepara un aviso nuevo; descartarlo no envía nada', async ({ page }) => {
    test.setTimeout(120_000);
    await scheduleInstallation('2026-12-22');

    await page.setViewportSize({ width: 390, height: 844 });
    await loginToA(page);
    await openNoticesTool(page);
    const panel = page.getByTestId('customer-notices-panel');
    const card = panel.getByTestId('customer-notice-pending-installation_scheduled');
    await expect(card).toContainText('Instalación agendada para el 22 dic 2026');
    await page.screenshot({ path: 'test-results/1691-project-pending-390.png', fullPage: true });

    await card.getByTestId('customer-notice-dismiss').click();
    await expect(card).toContainText('¿Descartar este aviso? No se va a enviar.');
    await card.getByRole('button', { name: 'Descartar aviso' }).click();
    await expect(panel.getByTestId('customer-notice-dismissed')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Avisos', exact: true })).toBeFocused();
    await page.screenshot({ path: 'test-results/1691-project-history-390.png', fullPage: true });

    expect(await noticeRows()).toEqual([
      { status: 'sent', installation_date: '2026-12-18', close_reason: null },
      { status: 'dismissed', installation_date: '2026-12-22', close_reason: 'dismissed' },
    ]);
    expect((await mailboxFor(CUSTOMER_EMAIL)).length).toBe(1);
  });

  test('Obra: WhatsApp prellenado; sólo «Ya lo envié» lo deja enviado', async ({ page }) => {
    test.setTimeout(120_000);
    await scheduleInstallation('2026-12-29');

    await page.setViewportSize({ width: 1280, height: 900 });
    await loginToA(page);
    await openNoticesTool(page);
    const panel = page.getByTestId('customer-notices-panel');
    const card = panel.getByTestId('customer-notice-pending-installation_scheduled');
    await expect(card).toContainText('Instalación agendada para el 29 dic 2026');
    await card.getByRole('button', { name: 'Preparar WhatsApp' }).click();

    const prepared = card.getByTestId('customer-notice-whatsapp');
    await expect(prepared).toContainText('preparado para +525512345678');
    await expect(prepared).toContainText('Ana Avisos');
    const open = card.getByRole('link', { name: 'Abrir WhatsApp' });
    const href = new URL((await open.getAttribute('href'))!);
    expect(href.host).toBe('wa.me');
    expect(href.pathname).toBe('/525512345678');
    expect(href.searchParams.get('text')).toContain('29 de diciembre de 2026');
    await expect(open).toHaveAttribute('target', '_blank');
    await expect(card.getByRole('button', { name: 'Ya lo envié' })).toBeFocused();
    await expect(card.getByRole('button', { name: 'Ya lo envié' })).toBeEnabled();
    // Let the .btn color transition settle before the capture.
    await expect(card.getByRole('button', { name: 'Ya lo envié' })).toHaveCSS('color', 'rgb(255, 255, 255)');
    await page.screenshot({ path: 'test-results/1691-whatsapp-prepared-1280.png', fullPage: true });

    // Prepared is not sent: nothing counts until the seller confirms.
    let rows = await noticeDetails();
    expect(rows.at(-1)).toMatchObject({ status: 'prepared', channel: 'whatsapp', recipient: '+525512345678', confirmed: false, sent: false });
    await expect(page.getByTestId('project-tools-notices').getByTestId('customer-notices-badge')).toHaveText('1');

    await card.getByRole('button', { name: 'Ya lo envié' }).click();
    const row = panel.getByTestId('customer-notice-sent').filter({ hasText: 'WhatsApp' });
    await expect(row).toContainText('Enviado por WhatsApp (confirmado) · WhatsApp a +525512345678');
    await expect(page.getByTestId('project-tools-notices').getByTestId('customer-notices-badge')).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await openNoticesTool(page);
    await panel.getByTestId('customer-notices-history').scrollIntoViewIfNeeded();
    await page.screenshot({ path: 'test-results/1691-whatsapp-sent-390.png', fullPage: true });

    rows = await noticeDetails();
    expect(rows.at(-1)).toMatchObject({ status: 'sent', channel: 'whatsapp', confirmed: true, sent: true });
    // WhatsApp never emails the customer.
    expect((await mailboxFor(CUSTOMER_EMAIL)).length).toBe(1);
  });
});
