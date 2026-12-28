import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { GraneteApiClient } from '@granete/storage';
import { required } from './support/api';

/**
 * #461 — historial de seguridad sobre Go + PostgreSQL descartable: el
 * administrador lee en español qué pasó en su taller, filtra y exporta; otro
 * taller no lo ve y la plataforma no abre el contenido comercial.
 */
const MEMBER_EMAIL = 'audit-timeline-member@example.test';
const MEMBER_NAME = 'Lucía Historial';
const REASON = 'Vacaciones de prueba 461';

async function login(page: Page, email: string, orgSlug: string, orgName: string): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('textbox', { name: 'Contraseña', exact: true }).fill(required('ORGANIZATION_GATE_PASSWORD'));
  await page.getByRole('button', { name: 'Iniciar sesión' }).click();
  const chooser = page.getByRole('heading', { name: '¿En qué taller vas a trabajar?' });
  const topbar = page.locator('.app-topbar__organization-text strong');
  await expect(chooser.or(topbar).first()).toBeVisible();
  if (await chooser.isVisible()) await page.getByRole('button', { name: new RegExp(orgName) }).click();
  await expect(topbar, orgSlug).toHaveText(orgName);
  const tour = page.getByRole('dialog', { name: /Tour de Bienvenida/ });
  if (await tour.isVisible()) await tour.getByRole('button', { name: 'Omitir' }).click();
}

test.describe.serial('#461 historial de seguridad', () => {
  test.beforeAll(async () => {
    const api = new GraneteApiClient(required('ORGANIZATION_API_BASE'));
    const owner = await api.login({
      email: required('ORGANIZATION_GATE_A_OWNER_EMAIL'),
      password: required('ORGANIZATION_GATE_PASSWORD'),
      transport: 'web',
      org: required('ORGANIZATION_GATE_ORG_A_SLUG'),
    });
    const invitation = await api.createInvitation(owner.token, { email: MEMBER_EMAIL, roles: ['vendedor'] }, 'audit-461-invite');
    const accepted = await api.acceptInvitation({
      token: invitation.invitation_token, password: required('ORGANIZATION_GATE_PASSWORD'), name: MEMBER_NAME,
    }, 'audit-461-accept');
    const membership = accepted.memberships[0]!;
    await api.suspendMembership(owner.token, membership.id, membership.version, { reason: REASON }, 'audit-461-suspend');
  });

  test('el administrador lee, filtra y exporta el historial de su taller', async ({ page }) => {
    await login(page, required('ORGANIZATION_GATE_A_OWNER_EMAIL'), required('ORGANIZATION_GATE_ORG_A_SLUG'), 'Browser Gate A');
    await page.goto('/users');
    await page.getByRole('button', { name: 'Historial de seguridad' }).click();
    const timeline = page.getByRole('region', { name: 'Historial de seguridad' });
    const suspension = timeline.getByRole('listitem').filter({ hasText: `suspendió a ${MEMBER_NAME}.` });
    await expect(suspension).toContainText(REASON);
    await expect(suspension).toContainText('Código de seguimiento');
    await expect(timeline).not.toContainText('membership_suspended');

    await timeline.getByLabel('Área').selectOption({ label: 'Equipo' });
    await expect(timeline.getByText(`invitó a ${MEMBER_EMAIL} al taller.`)).toBeVisible();
    await expect(timeline.getByText('inició sesión.')).toHaveCount(0);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.screenshot({ path: 'test-results/461-historial-taller-1280.png' });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole('link', { name: 'Usuarios' })).not.toBeInViewport();
    await page.screenshot({ path: 'test-results/461-historial-taller-390.png' });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.setViewportSize({ width: 1280, height: 800 });

    const download = page.waitForEvent('download');
    await timeline.getByRole('button', { name: 'Exportar CSV' }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/^historial-de-seguridad-.*\.csv$/);
    const csv = readFileSync((await file.path())!, 'utf8');
    expect(csv).toContain(REASON);

    // #1917: de un evento a todo lo que pasó con esa persona, y en JSON.
    await suspension.getByRole('button', { name: 'Esta persona' }).click();
    await expect(timeline.getByText(`Persona afectada: ${MEMBER_NAME}`)).toBeVisible();
    await expect(timeline.getByText(`invitó a ${MEMBER_EMAIL} al taller.`)).toHaveCount(0);
    await expect(suspension).toBeVisible();
    await page.screenshot({ path: 'test-results/1917-persona-1280.png' });
    for (const [width, height] of [[768, 1024], [390, 844]] as const) {
      await page.setViewportSize({ width, height });
      await expect(page.getByRole('link', { name: 'Usuarios' })).not.toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: `test-results/1917-persona-${width}.png` });
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    const jsonDownload = page.waitForEvent('download');
    await timeline.getByRole('button', { name: 'Exportar JSON' }).click();
    const jsonFile = await jsonDownload;
    expect(jsonFile.suggestedFilename()).toMatch(/^historial-de-seguridad-.*\.json$/);
    const exported = JSON.parse(readFileSync((await jsonFile.path())!, 'utf8')) as { sentence: string; resources: { name: string }[] }[];
    expect(exported.length).toBeGreaterThan(0);
    expect(exported.every((event) => event.resources.some((resource) => resource.name === MEMBER_NAME))).toBe(true);
    await timeline.getByRole('button', { name: `Quitar filtro Persona afectada: ${MEMBER_NAME}` }).click();

    await timeline.getByLabel('Área').selectOption({ label: 'Ingresos y cuentas' });
    await expect(timeline.getByText('exportó el historial de seguridad.').first()).toBeVisible();
  });

  test('otro taller no ve esos eventos', async ({ page }) => {
    await login(page, required('ORGANIZATION_GATE_B_OWNER_EMAIL'), required('ORGANIZATION_GATE_ORG_B_SLUG'), 'Browser Gate B');
    await page.goto('/users');
    await page.getByRole('button', { name: 'Historial de seguridad' }).click();
    const timeline = page.getByRole('region', { name: 'Historial de seguridad' });
    await expect(timeline.getByRole('listitem').first()).toBeVisible();
    await expect(timeline).not.toContainText(MEMBER_NAME);
    await expect(timeline).not.toContainText(REASON);
  });

  test('la consola de plataforma elige el origen y lee frases', async ({ page }) => {
    await login(page, required('ORGANIZATION_GATE_A_OWNER_EMAIL'), required('ORGANIZATION_GATE_ORG_A_SLUG'), 'Browser Gate A');
    await page.goto('/platform');
    await page.getByRole('tab', { name: /Auditoría de Seguridad/ }).click();
    const timeline = page.getByRole('region', { name: 'Historial de seguridad' });
    await page.getByLabel('Origen:').selectOption({ label: `Browser Gate A (${required('ORGANIZATION_GATE_ORG_A_SLUG')})` });
    await expect(timeline.getByRole('listitem').filter({ hasText: `suspendió a ${MEMBER_NAME}.` })).toBeVisible();
    await page.screenshot({ path: 'test-results/461-historial-plataforma-1280.png' });
  });
});
