import { defineConfig, devices } from '@playwright/test';
import { assertOrganizationTestDatabaseURL } from './tests/organization/support/databaseIsolation';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required by the organization browser gate`);
  return value;
}

// Fail-closed guard (#823): ensure browser organization gate runs strictly against
// an isolated test database, never against persistent dev or production databases.
const isolatedFlag = required('ORGANIZATION_TEST_ISOLATED');
if (isolatedFlag !== '1') {
  throw new Error('ORGANIZATION_TEST_ISOLATED=1 is required by the organization browser gate');
}
const testDBUrl = required('ORGANIZATION_TEST_DATABASE_URL');
assertOrganizationTestDatabaseURL(testDBUrl);

const webPort = required('ORGANIZATION_WEB_PORT');
const baseURL = `http://127.0.0.1:${webPort}`;

export default defineConfig({
  testDir: './tests/organization',
  outputDir: process.env.ORGANIZATION_TEST_OUTPUT ?? './test-results/organization',
  globalSetup: './tests/organization/support/globalSetup.ts',
  fullyParallel: false,
  forbidOnly: true,
  retries: 0,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL,
    trace: 'off',
    video: 'off',
    screenshot: 'off',
  },
  projects: [{
    name: 'chromium',
    use: {
      ...devices['Desktop Chrome'],
      launchOptions: {
        // index.html carga la tipografía desde Google Fonts y esa hoja bloquea
        // el arranque: si el servicio no responde, page.goto agota su tiempo.
        // El gate sólo usa servicios locales, así que ningún nombre externo se
        // resuelve y la carga falla al instante en vez de quedarse esperando.
        args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
      },
    },
  }],
  webServer: process.env.ORGANIZATION_GATE_EXTERNAL_WEB === '1' ? undefined : {
    command: `pnpm --filter @granete/web dev --host 127.0.0.1 --port ${webPort} --strictPort`,
    url: baseURL,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
