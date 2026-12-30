import { expect, type Page } from '@playwright/test';
import { required } from './api';

/** Entra a un taller y deja cerrado el recorrido de bienvenida. */
export async function signIn(page: Page, email: string, organization: string): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('textbox', { name: 'Contraseña', exact: true }).fill(required('ORGANIZATION_GATE_PASSWORD'));
  await page.getByRole('button', { name: 'Iniciar sesión' }).click();
  await expect(page.locator('.app-topbar__organization-text strong')).toHaveText(organization);
  const tour = page.getByRole('dialog', { name: /Tour de Bienvenida/ });
  if (await tour.isVisible()) await tour.getByRole('button', { name: 'Omitir' }).click();
}

/** La pantalla en los tres anchos, sin desborde horizontal. */
export async function captureWidths(page: Page, name: string): Promise<void> {
  for (const [width, height] of [[1280, 800], [768, 1024], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    // El menú lateral se corre con una animación al cambiar el ancho.
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: `test-results/${name}-${width}.png` });
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}
