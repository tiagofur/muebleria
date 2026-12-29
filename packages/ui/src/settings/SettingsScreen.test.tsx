/**
 * Settings screen (F031 / #37).
 * @vitest-environment jsdom
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SettingsScreen } from './SettingsScreen';
import {
  DEFAULT_FACTORY_CONSTRUCTION_POLICY,
  resolveWorkshopSettings,
  type FactoryConstructionPolicy,
  type WorkshopSettings,
} from '@granete/domain';

afterEach(() => cleanup());

const base: WorkshopSettings = {
  defaultMarginFactor: 1.35,
  defaultLaborFixedCost: 0,
  defaultCurrency: 'MXN',
  vendedorCanViewCosts: false,
  defaultSawKerfMm: 4.4,
  defaultTrimMargins: { topMm: 10, bottomMm: 10, leftMm: 10, rightMm: 10 },
  defaultDeductEdgeBand: true,
};

describe('SettingsScreen (#37 / F044)', () => {
  it('renders defaults and saves valid values', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    render(<SettingsScreen settings={base} onSave={onSave} />);

    expect(screen.getByRole('heading', { name: /Ajustes/i })).toBeTruthy();
    const margin = screen.getByLabelText(/Factor de margen/i) as HTMLInputElement;
    expect(margin.value).toBe('1.35');

    await user.clear(margin);
    await user.type(margin, '1.5');
    await user.clear(screen.getByLabelText(/Mano de obra fija/i));
    await user.type(screen.getByLabelText(/Mano de obra fija/i), '200');
    await user.click(screen.getByTestId('settings-vendedor-can-view-costs'));
    await user.click(screen.getByTestId('settings-save'));

    expect(onSave).toHaveBeenCalledWith({
      defaultMarginFactor: 1.5,
      defaultLaborFixedCost: 200,
      defaultCurrency: 'MXN',
      vendedorCanViewCosts: true,
      workshopName: undefined,
      defaultCutStrategy: 'saw-guillotine',
      defaultSawKerfMm: 4.4,
      defaultTrimMargins: { topMm: 10, bottomMm: 10, leftMm: 10, rightMm: 10 },
      defaultDeductEdgeBand: true,
      navMode: 'departmental',
      quoteValidityDays: 15,
      timeZone: 'America/Mexico_City',
    });
  });

  it('switches to the machines tab and saves production defaults', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    render(<SettingsScreen settings={base} onSave={onSave} />);

    // Click engineering tab
    await user.click(screen.getByTestId('settings-tab-tab-produccion'));

    expect(screen.getByTestId('settings-section-machines')).toBeTruthy();
    // El modo de empaquetado PTX ya no vive aquí: la elección explícita está en
    // Ingeniería → Optimización (un solo lugar, sin default divergente).
    expect(screen.queryByTestId('settings-ptx-mode-unified')).toBeNull();
    expect(screen.queryByTestId('settings-ptx-mode-by-material')).toBeNull();
    const kerfInput = screen.getByTestId('settings-saw-kerf') as HTMLInputElement;
    expect(kerfInput.value).toBe('4.4');

    await user.clear(kerfInput);
    await user.type(kerfInput, '4.0');

    // Change trim top
    const trimTopInput = screen.getByTestId('settings-trim-top');
    await user.clear(trimTopInput);
    await user.type(trimTopInput, '15');

    // Toggle deduct edgeband
    await user.click(screen.getByTestId('settings-deduct-edgeband'));

    await user.click(screen.getByTestId('settings-save'));

    expect(onSave).toHaveBeenCalledWith({
      defaultMarginFactor: 1.35,
      defaultLaborFixedCost: 0,
      defaultCurrency: 'MXN',
      vendedorCanViewCosts: false,
      workshopName: undefined,
      defaultCutStrategy: 'saw-guillotine',
      defaultSawKerfMm: 4.0,
      defaultTrimMargins: { topMm: 15, bottomMm: 10, leftMm: 10, rightMm: 10 },
      defaultDeductEdgeBand: false,
      navMode: 'departmental',
      quoteValidityDays: 15,
      timeZone: 'America/Mexico_City',
    });
  });

  it('lo que fija la salida de corte se ve bloqueado con su origen y no pisa el ajuste guardado (#1818)', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    const settings = { ...base, defaultSawKerfMm: 3.2 };
    render(
      <SettingsScreen
        settings={settings}
        onSave={onSave}
        machineOutput={{
          catalog: null,
          selections: {},
          resolved: {
            cutting: {
              status: 'CONFIGURED',
              operation: 'cutting',
              selection: {
                operation: 'cutting',
                machineProfileId: 'hpp',
                machineProfileRevisionId: 'r1',
                outputCompatibilityProfileId: 'ptx-cadmatic-4',
                outputCompatibilityProfileRevisionId: 'r6',
                outputCompatibilityProfileDigest: 'd',
                postprocessorAdapterId: 'granete-ptx',
                postprocessorAdapterVersion: '1.5.0',
                postprocessorImplementationDigest: 'x',
              },
              machineLabel: 'HOLZMA (HOMAG) HPP 250',
              profileLabel: 'ptx-cadmatic-4@r6',
              adapterLabel: 'granete-ptx',
              supportStatus: 'NOT_TESTED',
              sawKerfMm: 4.4,
              cutTrimMm: { topMm: 0, bottomMm: 10, leftMm: 10, rightMm: 0 },
              readiness: { ready: true, reasons: [] },
            },
          },
          onSave: vi.fn(),
        }}
      />,
    );
    await user.click(screen.getByTestId('settings-tab-tab-produccion'));
    const kerf = screen.getByTestId('settings-saw-kerf') as HTMLInputElement;
    expect(kerf.value).toBe('4.4');
    expect(kerf.readOnly).toBe(true);
    expect((screen.getByTestId('settings-trim-top') as HTMLInputElement).value).toBe('0');
    expect(screen.getByTestId('settings-saw-kerf-pinned').textContent).toContain('HPP 250 · PTX · CADmatic 4');

    await user.click(screen.getByTestId('settings-save'));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultSawKerfMm: 3.2,
        defaultTrimMargins: { topMm: 10, bottomMm: 10, leftMm: 10, rightMm: 10 },
      }),
    );
  });

  it('guarda el tipo de corte por defecto del taller (F133)', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    render(<SettingsScreen settings={base} onSave={onSave} />);

    await user.click(screen.getByTestId('settings-tab-tab-produccion'));
    expect(screen.getByTestId('settings-section-cut-strategy')).toBeTruthy();

    // El radio refleja el settings (sin default → sierra marcada).
    expect(
      (screen.getByTestId('settings-cut-strategy-saw') as HTMLInputElement)
        .checked,
    ).toBe(true);

    await user.click(screen.getByTestId('settings-cut-strategy-nesting'));
    await user.click(screen.getByTestId('settings-save'));

    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ defaultCutStrategy: 'cnc-nesting' }),
    );
  });

  it('rejects non-positive margin', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    render(<SettingsScreen settings={base} onSave={onSave} />);
    await user.clear(screen.getByLabelText(/Factor de margen/i));
    await user.type(screen.getByLabelText(/Factor de margen/i), '0');
    await user.click(screen.getByTestId('settings-save'));
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toMatch(/margen/i);
  });
});

describe('SettingsScreen — Red de Ventas (#326)', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('no muestra el tab de red de ventas sin salesNetwork (no-fábrica)', () => {
    render(<SettingsScreen settings={base} onSave={() => {}} />);
    expect(screen.queryByRole('tab', { name: /Red de Ventas/i })).toBeNull();
  });

  it('muestra el tab de red de ventas para fábricas y entra a la org conectada', async () => {
    const user = userEvent.setup();
    const onEnterOrg = vi.fn();
    const jsonOk = (body: unknown) =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/factory/organizations') && (!init || init.method === undefined)) {
        return jsonOk([]);
      }
      if (url.endsWith('/organizations') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            organization: {
              id: 'org-store-9', name: 'Tienda Monterrey', slug: 'tienda-monterrey',
              type: 'store', status: 'active', license_plan: 'none', license_expires_at: null,
              parent_organization_id: null, member_count: 1,
              created_at: '2026-08-28T00:00:00Z', updated_at: '2026-08-28T00:00:00Z', version: 1,
            },
            readiness: {
              organization_id: '11111111-1111-4111-8111-111111111111',
              organization_version: 1,
              ready: true,
              checks: [],
              checked_at: '2026-08-28T00:00:00Z',
            },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return jsonOk({});
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <SettingsScreen
        settings={base}
        onSave={() => {}}
        salesNetwork={{ baseUrl: 'http://test/api', token: 't', onEnterOrg }}
      />,
    );
    await user.click(screen.getByRole('tab', { name: /Red de Ventas/i }));
    expect(screen.getByTestId('sales-network')).toBeTruthy();
    expect(screen.getByTestId('sales-network-create')).toBeTruthy();

    // Crear una tienda conectada
    await user.type(await screen.findByLabelText(/Nombre/i), 'Tienda Monterrey');
    await user.click(screen.getByRole('button', { name: /Crear organización/i }));

    const created = await screen.findByTestId('sales-network-created');
    expect(created).toBeTruthy();
    const createCall = fetchMock.mock.calls.find(([url, init]) => String(url).endsWith('/organizations') && init?.method === 'POST');
    expect(String(createCall?.[0])).toBe('http://test/api/organizations');
    expect(new Headers(createCall?.[1]?.headers).get('Idempotency-Key')).toMatch(/^web:/);
    await user.click(screen.getByTestId('sales-network-enter'));
    expect(onEnterOrg).toHaveBeenCalledWith('org-store-9', 'Tienda Monterrey');
  });
});

describe('SettingsScreen — vigencia de cotizaciones (#1648)', () => {
  it('guarda los días de vigencia y rechaza valores fuera de 1..365', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<SettingsScreen settings={resolveWorkshopSettings({})} onSave={onSave} />);
    const input = screen.getByTestId('settings-quote-validity-days');
    expect((input as HTMLInputElement).value).toBe('15');

    await user.clear(input);
    await user.type(input, '400');
    await user.click(screen.getByRole('button', { name: /Guardar/i }));
    // Out of range never reaches the server (native min/max + our guard).
    expect(onSave).not.toHaveBeenCalled();

    await user.clear(input);
    await user.type(input, '30');
    await user.click(screen.getByRole('button', { name: /Guardar/i }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ quoteValidityDays: 30 }));
  });
});

describe('SettingsScreen — política de construcción (#1699)', () => {
  it('rechaza el guardado en línea cuando la política de construcción es inválida', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    const invalidPolicy: FactoryConstructionPolicy = {
      ...DEFAULT_FACTORY_CONSTRUCTION_POLICY,
      doorHingeDemand: { bands: [{ upToHeightMm: 900, hinges: 6 }] },
    };
    render(
      <SettingsScreen
        settings={base}
        onSave={onSave}
        constructionPolicyConfig={{ policy: invalidPolicy, activeOverlay: null, onChange: vi.fn() }}
      />,
    );

    await user.click(screen.getByTestId('settings-save'));
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('política de construcción tiene errores');
  });

  it('guarda cuando la política de construcción es válida', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    render(
      <SettingsScreen
        settings={base}
        onSave={onSave}
        constructionPolicyConfig={{ policy: DEFAULT_FACTORY_CONSTRUCTION_POLICY, activeOverlay: null, onChange: vi.fn() }}
      />,
    );

    await user.click(screen.getByTestId('settings-save'));
    expect(onSave).toHaveBeenCalled();
  });
});

describe('SettingsScreen — vínculos entre talleres (#459)', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('una tienda los ve en «Talleres vinculados», y enviar un cambio no guarda los ajustes', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    const fetchMock = vi.fn(async (_url: string | URL, init?: RequestInit) => (init?.method === 'POST'
      ? new Response(JSON.stringify({ code: 'NOT_FOUND', message: 'No encontramos un taller', fieldErrors: {}, requestId: 'r-459', retryable: false, details: {} }),
        { status: 404, headers: { 'Content-Type': 'application/json' } })
      : new Response(JSON.stringify({ items: [], next_cursor: null }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
    vi.stubGlobal('fetch', fetchMock);
    render(<SettingsScreen settings={base} onSave={onSave} relationships={{
      baseUrl: 'http://api', token: 'token', organization: { id: 'org', slug: 'tienda-sur', type: 'store' }, canManage: true,
    }} />);
    await user.click(screen.getByRole('tab', { name: 'Talleres vinculados' }));
    expect(screen.queryByTestId('settings-save')).toBeNull();
    await user.click(await screen.findByRole('button', { name: 'Proponer vínculo' }));
    await user.type(screen.getByLabelText('Identificador del otro taller'), 'nadie');
    await user.click(screen.getByRole('button', { name: 'Enviar propuesta' }));
    await screen.findByText('No encontramos un taller');
    expect(onSave).not.toHaveBeenCalled();
  });
});
