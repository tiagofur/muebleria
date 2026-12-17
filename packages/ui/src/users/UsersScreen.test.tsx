// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { roleLabelEs } from '@granete/domain';
import { UsersScreen } from './UsersScreen';
import { MODAL_CLOSE_MS } from '../common/Modal';

const here = dirname(fileURLToPath(import.meta.url));

function renderUsers(orgType = 'factory', scope = 'organization-a') {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const root = ['organization', 'session', scope] as const;
  return render(
    <QueryClientProvider client={queryClient}>
      <UsersScreen
        baseUrl="http://api.test"
        token="t"
        orgType={orgType}
        queryKeys={{
          root,
          team: [...root, 'team'],
          invitations: [...root, 'invitations'],
        }}
      />
    </QueryClientProvider>,
  );
}

describe('UsersScreen (F194 membership lifecycle)', () => {
  it('uses the generated team client without a list fallback', () => {
    const src = readFileSync(join(here, 'UsersScreen.tsx'), 'utf8');

    expect(src).toContain('api.listMemberships');
    expect(src).not.toContain('/admin/users/');
    expect(src).toContain('api.changeMembershipRoles');
    expect(src).toContain('api.suspendMembership');
    expect(src).toContain('api.reactivateMembership');
    // Los roles ofrecidos los pinea el contrato (ASSIGNABLE_ROLES) y los
    // cubren los tests de comportamiento de abajo; aquí sólo vigilamos que
    // no vuelvan labels legacy hardcodeadas al source.
    expect(src).not.toContain("'disenador'");
    expect(src).not.toContain("'carpintero'");
  });

  it('uses design tokens in users.css (no hardcoded hex)', () => {
    const css = readFileSync(join(here, 'users.css'), 'utf8');
    expect(css).toContain('var(--surface-card)');
    // badge colors now live in common/statusBadge.css (semantic vocabulary)
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it('renders roles as neutral meta-chip, not semantic badge (§5.2)', () => {
    const src = readFileSync(join(here, 'UsersScreen.tsx'), 'utf8');
    expect(src).toContain('meta-chip');
    expect(src).not.toContain('users-role-badge');
    // users.css no longer defines the local role badge family
    const css = readFileSync(join(here, 'users.css'), 'utf8');
    expect(css).not.toContain('.users-role-badge');
  });

  it('uses PageLoading for async list load (issue #30)', () => {
    const src = readFileSync(join(here, 'UsersScreen.tsx'), 'utf8');
    expect(src).toContain('PageLoading');
    expect(src).toContain('users-loading');
    expect(src).not.toMatch(/style=\{\{[^}]*textAlign/);
  });
});

describe('UsersScreen (licencia por organización, ADR-0005)', () => {
  it('no muta licencias por usuario: la licencia vive en la organización', () => {
    const src = readFileSync(join(here, 'UsersScreen.tsx'), 'utf8');
    expect(src).not.toContain('/license');
    expect(src).not.toContain('license_plan');
    expect(src).not.toContain('LICENSE_PLANS');
    // El plan/trial/pro se gestiona desde la consola de plataforma (org).
  });
});

describe('UsersScreen (#326 roles por tipo de organización)', () => {
  it('filtra los roles asignables según el tipo de org activa', () => {
    const src = readFileSync(join(here, 'UsersScreen.tsx'), 'utf8');
    expect(src).toContain('allowedRolesForOrgType');
    expect(src).toContain('assignableRoles');
    expect(src).toContain('orgType');
  });
});

describe('UsersScreen (roles canónicos, contracts/roles.json)', () => {
  const contract = JSON.parse(
    readFileSync(join(here, '../../../..', 'contracts/roles.json'), 'utf8'),
  ) as { canonicalRoles: string[]; rejectedRoles: string[] };

  const member = {
    membership_id: '11111111-1111-4111-8111-111111111111',
    user_id: '22222222-2222-4222-8222-222222222222',
    name: 'Ana Pérez',
    email: 'ana@taller.com',
    roles: ['vendedor'],
    account_status: 'active',
    membership_status: 'active',
    joined_at: '2026-08-28T00:00:00Z',
    version: 1,
	sectors: [],
	offboarding_blocking_count: 0,
    last_activity: null,
    credential_version: 1,
    sessions_revoked_at: null,
  };

  const teamDirectory = (items: readonly unknown[], capabilities = [
    'team:invite:sales',
    'team:invite:production',
    'team:manage:all',
    'team:assign:admin',
    'team:revoke_sessions',
  ]) => ({
    items,
    summary: {
      active_members: items.filter((item: any) => item.membership_status === 'active').length,
      suspended_members: items.filter((item: any) => item.membership_status === 'suspended').length,
      left_members: items.filter((item: any) => item.membership_status === 'left').length,
      max_active_members: null,
      team_version: 1,
      entitlements_version: 1,
      capabilities,
    },
  });

  // Behavior (no source grep): la pantalla debe ofrecer exactamente lo que
  // el backend acepta — el contrato canónico filtrado por tipo de org.
  function stubTeamEndpoints() {
    const jsonOk = (body: unknown) =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/org/memberships')) return jsonOk(teamDirectory([member]));
        return jsonOk([]);
      }),
    );
  }

  async function openInviteModal(user: ReturnType<typeof userEvent.setup>) {
    // Header action comes first in the DOM; the empty-invitations state
    // renders another button with the same name.
    const buttons = await screen.findAllByRole('button', {
      name: /Invitar Miembro/i,
    });
    expect(buttons.length).toBeGreaterThan(0);
    await user.click(buttons[0]!);
  }

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('invitation modal offers exactly the canonical roles minus user (factory)', async () => {
    stubTeamEndpoints();
    const user = userEvent.setup();
    renderUsers('factory');

    await openInviteModal(user);

    // Invitar crea una membresía con puesto real: 'user' no se ofrece.
    const expected = contract.canonicalRoles.filter((r) => r !== 'user');
    expect(screen.getAllByRole('checkbox')).toHaveLength(expected.length);
    for (const r of expected) {
      expect(screen.getByRole('checkbox', { name: roleLabelEs(r) })).toBeTruthy();
    }
    for (const rejected of contract.rejectedRoles) {
      expect(screen.queryByText(rejected, { exact: false })).toBeNull();
    }
  });

  it('traps keyboard focus in the invitation modal and restores it on Escape', async () => {
    stubTeamEndpoints();
    const actor = userEvent.setup();
    renderUsers('factory');

    const trigger = (await screen.findAllByRole('button', { name: /Invitar Miembro/i }))[0]!;
    trigger.focus();
    await actor.keyboard('{Enter}');

    const dialog = await screen.findByRole('dialog', { name: 'Invitar miembro al taller' });
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    await actor.keyboard('{Escape}');
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it('invitation modal only offers the commercial roles a store may assign', async () => {
    stubTeamEndpoints();
    const user = userEvent.setup();
    renderUsers('store');

    await openInviteModal(user);

    expect(screen.getAllByRole('checkbox')).toHaveLength(3);
    for (const r of ['admin', 'vendedor', 'gerente_ventas']) {
      expect(screen.getByRole('checkbox', { name: roleLabelEs(r) })).toBeTruthy();
    }
    for (const r of ['gerente_produccion', 'ingeniero', 'produccion', 'almacen']) {
      expect(screen.queryByRole('checkbox', { name: roleLabelEs(r) })).toBeNull();
    }
  });

  it('member role editor offers the full canonical set including user (factory)', async () => {
    stubTeamEndpoints();
    const user = userEvent.setup();
    renderUsers('factory');

    await user.click(await screen.findByTitle('Modificar roles'));

    expect(screen.getAllByRole('checkbox')).toHaveLength(contract.canonicalRoles.length);
    for (const r of contract.canonicalRoles) {
      expect(screen.getByRole('checkbox', { name: roleLabelEs(r) })).toBeTruthy();
    }
    for (const rejected of contract.rejectedRoles) {
      expect(screen.queryByText(rejected, { exact: false })).toBeNull();
    }
    const preview = screen.getByRole('region', { name: 'Vista previa de permisos' });
    expect(within(preview).getByText('Permitido: Ver cotizaciones')).toBeTruthy();
    expect(within(preview).getByText('No permitido: Modificar catálogos y muebles')).toBeTruthy();
    expect(within(preview).getByText('No permitido: Ver costos internos')).toBeTruthy();
    await user.click(screen.getByRole('checkbox', { name: roleLabelEs('ingeniero') }));
    expect(within(preview).getByText('Permitido: Modificar catálogos y muebles')).toBeTruthy();
    expect(within(preview).getByText('Permitido: Ver costos internos')).toBeTruthy();
    expect(within(preview).getByRole('note').textContent).toContain('costos internos junto con cotizaciones');
  });

  it('renders friendly labels through the domain roleLabelEs (single source)', () => {
    const src = readFileSync(join(here, 'UsersScreen.tsx'), 'utf8');
    expect(src).toContain('roleLabelEs');
    expect(src).not.toContain('ROLE_LABELS');
  });

  it('renders account status separately from membership status', async () => {
    const jsonOk = (body: unknown) =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).includes('/org/memberships')) {
          return jsonOk(teamDirectory([{ ...member, account_status: 'disabled' }]));
        }
        return jsonOk([]);
      }),
    );

    renderUsers('factory');

    expect(await screen.findByText('Cuenta deshabilitada')).toBeTruthy();
    expect(screen.getByText('Membresía activa')).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Estado de cuenta' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Estado de membresía' })).toBeTruthy();
  });

  it('reactivates a suspended membership with the versioned membership command', async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    const jsonOk = (body: unknown) =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        requests.push({ url, init });
        if (url.includes('/org/memberships/11111111-1111-4111-8111-111111111111:reactivate')) {
          return jsonOk({
            membership_id: '11111111-1111-4111-8111-111111111111',
            user_id: '22222222-2222-4222-8222-222222222222',
            roles: ['vendedor'],
            status: 'active',
            version: 8,
          });
        }
        if (url.endsWith('/org/memberships')) {
          return jsonOk(teamDirectory([{ ...member, membership_status: 'suspended', version: 7 }]));
        }
        return jsonOk([]);
      }),
    );
    const user = userEvent.setup();
    renderUsers('factory');

    await user.click(await screen.findByRole('button', { name: /Membresías suspendidas/ }));
    await user.click(await screen.findByRole('button', { name: 'Reactivar membresía de Ana Pérez' }));

    await waitFor(() => {
      expect(requests.some(({ url }) => url.includes('/org/memberships/11111111-1111-4111-8111-111111111111:reactivate'))).toBe(true);
    });
    const mutation = requests.find(({ url }) => url.includes('/org/memberships/11111111-1111-4111-8111-111111111111:reactivate'))!;
    expect(mutation.url).not.toContain('/admin/users/');
    expect(mutation.init?.method).toBe('POST');
    expect(new Headers(mutation.init?.headers).get('If-Match')).toBe('"v7"');
    expect(mutation.init?.body).toBeUndefined();
  });

  it('explains the self-service path when the server refuses an admin reset (#1830)', async () => {
    const jsonOk = (body: unknown) =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes(':issue-password-reset')) {
          return new Response(
            JSON.stringify({ code: 'FORBIDDEN', message: 'fuera de alcance', fieldErrors: {}, requestId: 'req-1830', retryable: false, details: {} }),
            { status: 403, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/org/memberships')) return jsonOk(teamDirectory([member]));
        return jsonOk([]);
      }),
    );
    const user = userEvent.setup();
    renderUsers('factory');

    await user.click(await screen.findByRole('button', { name: 'Restablecer contraseña de Ana Pérez' }));

    expect(await screen.findByText(/Ana Pérez es administrador o tiene acceso fuera de este taller/)).toBeTruthy();
    expect(screen.getByText(/¿Olvidaste tu contraseña\?/)).toBeTruthy();
    expect(screen.queryByText(/Enlace de restablecimiento creado/)).toBeNull();
  });

  it('resends an expired invitation with version and idempotency, exposing only the rotated link', async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    const invitation = {
      id: '33333333-3333-4333-8333-333333333333',
      organization_id: '44444444-4444-4444-8444-444444444444',
      email: 'new@example.com',
      status: 'expired',
      roles: ['vendedor'],
      expires_at: '2026-08-28T00:00:00Z',
      created_at: '2026-08-20T00:00:00Z',
      invited_by: null,
      accepted_at: null,
      accepted_by: null,
      revoked_at: null,
      revoked_by: null,
      revoked_reason: null,
      version: 4,
    } as const;
    const jsonOk = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      requests.push({ url, init });
      if (url.endsWith('/org/memberships')) return jsonOk(teamDirectory([]));
      if (url.endsWith('/org/invitations')) return jsonOk([invitation]);
      if (url.endsWith(`/${invitation.id}:resend`)) return jsonOk({
        invitation: { ...invitation, status: 'pending', version: 5, expires_at: '2026-09-12T00:00:00Z' },
        invitation_token: 'rotated-secret',
        accept_url: '/accept-invitation?token=rotated-secret',
        email_delivery: 'not_configured',
      });
      return jsonOk([]);
    }));
    const actor = userEvent.setup();
    renderUsers('factory');

    await actor.click(await screen.findByRole('button', { name: /Invitaciones \(1\)/ }));
    expect(await screen.findByText('Vencida')).toBeTruthy();
    await actor.click(screen.getByRole('button', { name: 'Reenviar' }));

    expect(await screen.findByText(/rotated-secret/)).toBeTruthy();
    const mutation = requests.find(({ url }) => url.endsWith(`/${invitation.id}:resend`))!;
    expect(new Headers(mutation.init?.headers).get('If-Match')).toBe('"v4"');
    expect(new Headers(mutation.init?.headers).get('Idempotency-Key')).toBeTruthy();
  });

  it('requires a reason before revoking an open invitation', async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    const invitation = {
      id: '55555555-5555-4555-8555-555555555555', organization_id: '44444444-4444-4444-8444-444444444444',
      email: 'pending@example.com', status: 'pending', roles: ['vendedor'], expires_at: '2026-09-12T00:00:00Z', created_at: '2026-08-29T00:00:00Z',
      invited_by: null, accepted_at: null, accepted_by: null, revoked_at: null, revoked_by: null, revoked_reason: null, version: 2,
    } as const;
    const jsonOk = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input); requests.push({ url, init });
      if (url.endsWith('/org/memberships')) return jsonOk(teamDirectory([]));
      if (url.endsWith('/org/invitations')) return jsonOk([invitation]);
      if (url.endsWith(`/${invitation.id}:revoke`)) return jsonOk({ invitation: { ...invitation, status: 'revoked', revoked_at: '2026-08-29T01:00:00Z', revoked_reason: 'Duplicada', version: 3 } });
      return jsonOk([]);
    }));
    const actor = userEvent.setup();
    renderUsers('factory');
    await actor.click(await screen.findByRole('button', { name: /Invitaciones \(1\)/ }));
    await actor.click(await screen.findByRole('button', { name: 'Revocar' }));
    const confirm = screen.getByRole('button', { name: 'Revocar invitación' });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    await actor.type(screen.getByLabelText('Motivo *'), 'Duplicada');
    await actor.click(confirm);
    await waitFor(() => expect(requests.some(({ url }) => url.endsWith(`/${invitation.id}:revoke`))).toBe(true));
    const mutation = requests.find(({ url }) => url.endsWith(`/${invitation.id}:revoke`))!;
    expect(new Headers(mutation.init?.headers).get('If-Match')).toBe('"v2"');
    expect(new Headers(mutation.init?.headers).get('Idempotency-Key')).toBeTruthy();
    expect(mutation.init?.body).toBe(JSON.stringify({ reason: 'Duplicada' }));
  });
});

describe('UsersScreen (#451 safe team boundary)', () => {
  const member = {
    membership_id: '11111111-1111-4111-8111-111111111111', user_id: '22222222-2222-4222-8222-222222222222',
	name: 'Ana Pérez', email: 'ana@taller.com', roles: ['vendedor'], account_status: 'active', membership_status: 'active', joined_at: '2026-08-28T00:00:00Z', version: 1, sectors: [], offboarding_blocking_count: 0, last_activity: null, credential_version: 1, sessions_revoked_at: null,
  } as const;
  const directory = (capabilities: string[], maxActiveMembers: number | null) => ({
    items: [member], summary: { active_members: 1, suspended_members: 0, left_members: 0, max_active_members: maxActiveMembers, team_version: 4, entitlements_version: 2, capabilities },
  });

  afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('shows the authoritative seat summary, including an explicit unlimited limit', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => String(input).endsWith('/org/memberships')
      ? new Response(JSON.stringify(directory(['team:view'], null)), { status: 200 })
      : new Response(JSON.stringify([]), { status: 200 })));
    renderUsers('factory');
    await screen.findByText('Ana Pérez');
    expect(screen.getByLabelText('Resumen del equipo').textContent).toContain('1 activos');
    expect(screen.getByLabelText('Resumen del equipo').textContent).toContain('Sin límite de miembros');
  });

  it('does not render mutation controls when the server grants only team:view', async () => {
    const requests: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requests.push(url);
      return url.endsWith('/org/memberships')
        ? new Response(JSON.stringify(directory(['team:view'], 5)), { status: 200 })
        : new Response(JSON.stringify({ code: 'FORBIDDEN' }), { status: 403 });
    }));
    renderUsers('factory');
    await screen.findByText('Ana Pérez');
    expect(screen.queryByRole('button', { name: /Invitar miembro/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Modificar roles/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Suspender membresía/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Revocar sesiones/i })).toBeNull();
    expect(requests.some((url) => url.endsWith('/org/invitations'))).toBe(false);
  });

  it('fails closed before editing or sending a non-canonical Team role', async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    const invalidMember = { ...member, roles: ['vendedor', 'unknown_role'] };
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      requests.push({ url, init });
      return url.endsWith('/org/memberships')
        ? new Response(JSON.stringify({
          ...directory(['team:view', 'team:manage:all'], 5), items: [invalidMember],
        }), { status: 200 })
        : new Response(JSON.stringify([]), { status: 200 });
    }));

    renderUsers('factory');
    await screen.findByText('Ana Pérez');

    expect(screen.queryByRole('button', { name: /Modificar roles/i })).toBeNull();
    expect(requests.some(({ url }) => url.includes(':change-roles'))).toBe(false);
  });

  it('keeps the Team directory available when invitations return forbidden', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/org/memberships')) {
        return new Response(JSON.stringify(directory([
          'team:view',
          'team:invite:sales',
          'team:manage:sales',
        ], 5)), { status: 200 });
      }
      return new Response(JSON.stringify({ code: 'FORBIDDEN' }), { status: 403 });
    }));

    const actor = userEvent.setup();
    renderUsers('factory');

    expect(await screen.findByText('Ana Pérez')).toBeTruthy();
    expect(screen.queryByText('No se pudo cargar el equipo')).toBeNull();
    await actor.click(screen.getByRole('button', { name: 'Invitaciones (0)' }));
    expect(screen.getByText('No se pudieron cargar las invitaciones')).toBeTruthy();
  });

  it('limits sales-manager invitation and member controls to sales targets', async () => {
    const productionMember = {
      ...member,
      membership_id: '33333333-3333-4333-8333-333333333333',
      user_id: '44444444-4444-4444-8444-444444444444',
      name: 'Bruno Producción',
      email: 'bruno@taller.com',
      roles: ['produccion'],
    } as const;
    const capabilities = ['team:view', 'team:invite:sales', 'team:manage:sales'];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => String(input).endsWith('/org/memberships')
      ? new Response(JSON.stringify({ ...directory(capabilities, 5), items: [member, productionMember] }), { status: 200 })
      : new Response(JSON.stringify([]), { status: 200 })));
    const actor = userEvent.setup();
    renderUsers('factory');

    expect(await screen.findByRole('button', { name: 'Modificar roles de Ana Pérez' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Modificar roles de Bruno Producción' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Suspender membresía de Ana Pérez' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Suspender membresía de Bruno Producción' })).toBeNull();

    await actor.click(screen.getByRole('button', { name: 'Invitar miembro' }));
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
    expect(screen.getByRole('checkbox', { name: roleLabelEs('vendedor') })).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: roleLabelEs('admin') })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Invitar miembro al taller' })).toBeTruthy();
  });

  it('limits production-manager controls to production and warehouse targets', async () => {
    const productionMember = {
      ...member,
      membership_id: '33333333-3333-4333-8333-333333333333',
      user_id: '44444444-4444-4444-8444-444444444444',
      name: 'Bruno Producción',
      email: 'bruno@taller.com',
      roles: ['produccion'],
    } as const;
    const warehouseMember = {
      ...member,
      membership_id: '55555555-5555-4555-8555-555555555555',
      user_id: '66666666-6666-4666-8666-666666666666',
      name: 'Carla Almacén',
      email: 'carla@taller.com',
      roles: ['almacen'],
    } as const;
    const capabilities = ['team:view', 'team:invite:production', 'team:manage:production'];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => String(input).endsWith('/org/memberships')
      ? new Response(JSON.stringify({ ...directory(capabilities, 5), items: [member, productionMember, warehouseMember] }), { status: 200 })
      : new Response(JSON.stringify([]), { status: 200 })));
    renderUsers('factory');

    await screen.findByText('Bruno Producción');
    expect(screen.queryByRole('button', { name: 'Modificar roles de Ana Pérez' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Modificar roles de Bruno Producción' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Modificar roles de Carla Almacén' })).toBeTruthy();
  });

  it('uses sentence case for Team action and dialog labels', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => String(input).endsWith('/org/memberships')
      ? new Response(JSON.stringify(directory([
        'team:view',
        'team:invite:sales',
        'team:manage:all',
        'team:assign:admin',
      ], 5)), { status: 200 })
      : new Response(JSON.stringify([]), { status: 200 })));
    const actor = userEvent.setup();
    renderUsers('factory');

    await actor.click(await screen.findByRole('button', { name: 'Modificar roles de Ana Pérez' }));
    expect(screen.getByRole('button', { name: 'Guardar roles' })).toBeTruthy();
    await actor.click(screen.getByRole('button', { name: 'Cancelar' }));
    await actor.click(screen.getByRole('button', { name: 'Invitar miembro' }));
    expect(screen.getByRole('dialog', { name: 'Invitar miembro al taller' })).toBeTruthy();
  });
});

describe('UsersScreen (#458 tenant-safe query integrity)', () => {
  const member = (name: string) => ({
    membership_id: '11111111-1111-4111-8111-111111111111', user_id: '22222222-2222-4222-8222-222222222222',
    name, email: `${name.toLowerCase()}@test.com`, roles: ['vendedor'], account_status: 'active', membership_status: 'active', joined_at: '2026-08-28T00:00:00Z', version: 1, sectors: [], offboarding_blocking_count: 0, last_activity: null, credential_version: 1, sessions_revoked_at: null,
  });
  const directory = (name: string, capabilities: string[] = ['team:view']) => ({
    items: [member(name)], summary: { active_members: 1, suspended_members: 0, left_members: 0, max_active_members: null, team_version: 1, entitlements_version: 1, capabilities },
  });
  const invitation = {
    id: '33333333-3333-4333-8333-333333333333', organization_id: '44444444-4444-4444-8444-444444444444', email: 'new@test.com', status: 'expired', roles: ['vendedor'], expires_at: '2026-08-28T00:00:00Z', created_at: '2026-08-20T00:00:00Z', invited_by: null, accepted_at: null, accepted_by: null, revoked_at: null, revoked_by: null, revoked_reason: null, version: 4,
  } as const;
  const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const conflict = () => response({ code: 'VERSION_CONFLICT', message: 'stale', fieldErrors: {}, requestId: 'request-1', retryable: false, details: {} }, 409);

  afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('never announces clipboard success when browser permission is denied', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/org/memberships')) return response(directory('Ana', ['team:view', 'team:invite:sales', 'team:manage:sales']));
      if (url.endsWith('/org/invitations') && init?.method === 'POST') return response({ invitation: { ...invitation, status: 'pending' }, invitation_token: 'secret', accept_url: '/accept-invitation?token=secret', email_delivery: 'not_configured' });
      return response([]);
    }));
    const actor = userEvent.setup();
    renderUsers();
    await actor.click(await screen.findByRole('button', { name: 'Invitar miembro' }));
    await actor.type(screen.getByLabelText('Email del colaborador *'), 'new@test.com');
    await actor.click(screen.getByRole('button', { name: 'Generar Invitación' }));
    await screen.findByText(/token=secret/);
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new DOMException('Denied', 'NotAllowedError'));
    await actor.click(screen.getByRole('button', { name: 'Copiar enlace para WhatsApp' }));
    expect((await screen.findByRole('alert')).textContent).toContain('copialo manualmente');
    expect(screen.queryByText('✓ Enlace copiado al portapapeles')).toBeNull();
  });

  it('tells the admin the invitation was emailed and keeps the link as fallback (#1646)', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/org/memberships')) return response(directory('Ana', ['team:view', 'team:invite:sales', 'team:manage:sales']));
      if (url.endsWith('/org/invitations') && init?.method === 'POST') return response({ invitation: { ...invitation, status: 'pending' }, invitation_token: 'secret', accept_url: '/accept-invitation?token=secret', email_delivery: 'queued' });
      return response([]);
    }));
    const actor = userEvent.setup();
    renderUsers();
    await actor.click(await screen.findByRole('button', { name: 'Invitar miembro' }));
    await actor.type(screen.getByLabelText('Email del colaborador *'), 'new@test.com');
    await actor.click(screen.getByRole('button', { name: 'Generar Invitación' }));
    expect((await screen.findByText(/Le estamos enviando un email a new@test.com/)).textContent).toContain('con el enlace');
    expect(screen.getByText(/Si no le llega en unos minutos/)).toBeTruthy();
    expect(screen.getByText(/token=secret/)).toBeTruthy();
  });

  it('shows an actionable stale-invitation conflict without false success', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/org/memberships')) return response(directory('Ana', ['team:view', 'team:invite:sales', 'team:manage:sales']));
      if (url.endsWith('/org/invitations')) return response([invitation]);
      if (url.endsWith(`/${invitation.id}:resend`)) return conflict();
      return response([]);
    }));
    const actor = userEvent.setup();
    renderUsers();
    await actor.click(await screen.findByRole('button', { name: 'Invitaciones (1)' }));
    await actor.click(screen.getByRole('button', { name: 'Reenviar' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Actualizá la lista');
    expect(screen.queryByText(/Enlace rotado/)).toBeNull();
  });

  it('renders Team 500 as an error and never requests the legacy endpoint', async () => {
    const requests: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      requests.push(String(input));
      return response({ code: 'INTERNAL_ERROR', message: 'failed', fieldErrors: {}, requestId: 'request-1', retryable: false, details: {} }, 500);
    }));
    renderUsers();
    expect(await screen.findByText('No se pudo cargar el equipo')).toBeTruthy();
    expect(requests).toEqual(['http://api.test/org/memberships']);
    expect(requests.some((url) => url.includes('/admin/users'))).toBe(false);
  });

  it('does not render a late organization A response after switching to B', async () => {
    let resolveA!: (value: Response) => void;
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (new Headers(init?.headers).get('Authorization') === 'Bearer token-a') return new Promise<Response>((resolve) => { resolveA = resolve; });
      return response(directory('Bruno'));
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (scope: string, token: string) => {
      const root = ['organization', 'session', scope] as const;
      return <QueryClientProvider client={client}><UsersScreen baseUrl="http://api.test" token={token} queryKeys={{ root, team: [...root, 'team'], invitations: [...root, 'invitations'] }} /></QueryClientProvider>;
    };
    const rendered = render(view('a', 'token-a'));
    await waitFor(() => expect(resolveA).toBeTypeOf('function'));
    rendered.rerender(view('b', 'token-b'));
    expect(await screen.findByText('Bruno')).toBeTruthy();
    resolveA(response(directory('Ana')));
    await waitFor(() => expect(screen.queryByText('Ana')).toBeNull());
  });

  it('remounts tenant-local invitation state when the organization scope changes', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const tenantA = new Headers(init?.headers).get('Authorization') === 'Bearer token-a';
      if (url.endsWith('/org/memberships')) return response(directory(tenantA ? 'Ana' : 'Bruno', tenantA ? ['team:view', 'team:invite:sales', 'team:manage:sales'] : ['team:view']));
      if (url.endsWith(`/${invitation.id}:resend`)) return response({ invitation: { ...invitation, status: 'pending', version: 5 }, invitation_token: 'secret-a', accept_url: '/accept-invitation?token=secret-a', email_delivery: 'queued' });
      if (url.endsWith('/org/invitations')) return response(tenantA ? [invitation] : []);
      return response([]);
    }));
    const actor = userEvent.setup();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (scope: string, token: string) => {
      const root = ['organization', 'session', scope] as const;
      return <QueryClientProvider client={client}><UsersScreen key={JSON.stringify(root)} baseUrl="http://api.test" token={token} queryKeys={{ root, team: [...root, 'team'], invitations: [...root, 'invitations'] }} /></QueryClientProvider>;
    };
    const rendered = render(view('a', 'token-a'));
    await actor.click(await screen.findByRole('button', { name: 'Invitaciones (1)' }));
    await actor.click(screen.getByRole('button', { name: 'Reenviar' }));
    expect(await screen.findByText(/token=secret-a/)).toBeTruthy();

    rendered.rerender(view('b', 'token-b'));
    expect(await screen.findByText('Bruno')).toBeTruthy();
    expect(screen.queryByText(/secret-a/)).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'Invitar miembro al taller' })).toBeNull();
  });
});

describe('UsersScreen (#458 last-admin transfer)', () => {
  const source = {
    membership_id: '11111111-1111-4111-8111-111111111111', user_id: '21111111-1111-4111-8111-111111111111', name: 'Ana Admin', email: 'ana@test.com', roles: ['admin'], account_status: 'active', membership_status: 'active', joined_at: '2026-08-28T00:00:00Z', version: 4, sectors: [], offboarding_blocking_count: 0, last_activity: null, credential_version: 1, sessions_revoked_at: null,
  } as const;
  const target = {
    ...source, membership_id: '33333333-3333-4333-8333-333333333333', user_id: '43333333-3333-4333-8333-333333333333', name: 'Bruno Operador', email: 'bruno@test.com', roles: ['vendedor'], version: 7,
  } as const;
  const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const apiError = (code: string) => response({ code, message: code, fieldErrors: {}, requestId: 'request-1', retryable: false, details: {} }, 409);
  const directory = (canTransfer: boolean) => ({
    items: [source, target], summary: { active_members: 2, suspended_members: 0, left_members: 0, max_active_members: null, team_version: 1, entitlements_version: 1, capabilities: ['team:view', 'team:manage:all', 'team:assign:admin', ...(canTransfer ? ['team:transfer_admin'] : [])] },
  });
  const transferResult = { source: { membership_id: source.membership_id, user_id: source.user_id, status: 'active', roles: ['admin'], version: 5 }, target: { membership_id: target.membership_id, user_id: target.user_id, status: 'active', roles: ['vendedor', 'admin'], version: 8 } };

  afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  async function requestAdminRemoval(actor: ReturnType<typeof userEvent.setup>) {
    await actor.click(await screen.findByRole('button', { name: 'Modificar roles de Ana Admin' }));
    await actor.click(screen.getByRole('checkbox', { name: roleLabelEs('vendedor') }));
    await actor.click(screen.getByRole('checkbox', { name: roleLabelEs('admin') }));
    await actor.click(screen.getByRole('button', { name: 'Guardar roles' }));
  }

  function stubTransfer(canTransfer: boolean, transfer: () => Promise<Response> | Response) {
    return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/org/memberships')) return response(directory(canTransfer));
      if (url.includes(':change-roles') || url.includes(':suspend')) return apiError('LAST_ADMIN');
      if (url.includes(':transfer-admin')) return transfer();
      return response([]);
    });
  }

  it('does not expose transfer without the authoritative capability', async () => {
    vi.stubGlobal('fetch', stubTransfer(false, () => response(transferResult)));
    const actor = userEvent.setup();
    renderUsers();
    await requestAdminRemoval(actor);
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', expect.stringContaining('Transferí ese rol'));
    expect(screen.queryByRole('dialog', { name: 'Transferir administración' })).toBeNull();
  });

  function captureCloseTimers() {
    const timers = new Map<number, () => void>();
    let nextId = -1;
    const browserTimers: {
      setTimeout: (callback: TimerHandler, delay?: number, ...args: unknown[]) => number;
      clearTimeout: (id?: number) => void;
    } = window;
    const setTimeout = browserTimers.setTimeout.bind(window);
    const clearTimeout = browserTimers.clearTimeout.bind(window);
    vi.spyOn(browserTimers, 'setTimeout').mockImplementation((callback, delay, ...args) => {
      if (delay !== MODAL_CLOSE_MS) return setTimeout(callback, delay, ...args);
      const id = nextId--;
      timers.set(id, () => { if (typeof callback === 'function') callback(...args); });
      return id;
    });
    vi.spyOn(browserTimers, 'clearTimeout').mockImplementation((id) => {
      if (id !== undefined && timers.delete(id)) return;
      clearTimeout(id);
    });
    return timers;
  }

  it.each(['roles', 'suspension'])('finishes %s teardown before transfer mounts', async (entry) => {
    const timers = captureCloseTimers();
    vi.stubGlobal('fetch', stubTransfer(true, () => response(transferResult)));
    document.body.style.overflow = 'auto';
    const actor = userEvent.setup();
    renderUsers();
    const trigger = await screen.findByRole('button', {
      name: entry === 'roles' ? 'Modificar roles de Ana Admin' : 'Suspender membresía de Ana Admin',
    });
    if (entry === 'roles') await requestAdminRemoval(actor);
    else {
      await actor.click(trigger);
      await actor.type(screen.getByLabelText('Motivo *'), 'Cambio de responsable');
      await actor.click(screen.getByRole('button', { name: 'Suspender membresía' }));
    }
    await waitFor(() => expect(timers.size).toBeGreaterThan(0));
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.queryByRole('dialog', { name: 'Transferir administración' })).toBeNull();
    // Execute equal-deadline callbacks separately: batching them hides the race.
    while (timers.size > 0) {
      const [id, callback] = timers.entries().next().value!;
      timers.delete(id);
      await act(async () => callback());
      expect(screen.queryAllByRole('dialog').length).toBeLessThanOrEqual(1);
    }
    const dialog = screen.getByRole('dialog', { name: 'Transferir administración' });
    expect(document.body.style.overflow).toBe('hidden');
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    await actor.keyboard('{Escape}');
    for (const callback of [...timers.values()]) await act(async () => callback());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.body.style.overflow).toBe('auto');
    expect(document.activeElement).toBe(trigger);
  });

  it.each(['unmount', 'organization', 'session'])('cancels pending handoff on %s change', async (change) => {
    const timers = captureCloseTimers();
    vi.stubGlobal('fetch', stubTransfer(true, () => response(transferResult)));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (scope: string, token: string) => (
      <QueryClientProvider client={client}>
        <UsersScreen baseUrl="http://api.test" token={token} queryKeys={{
          root: [scope], team: [scope, 'team'], invitations: [scope, 'invitations'],
        }} />
      </QueryClientProvider>
    );
    const rendered = render(view('organization-a', 'session-a'));
    await requestAdminRemoval(userEvent.setup());
    await waitFor(() => expect(timers.size).toBeGreaterThan(0));
    if (change === 'unmount') rendered.unmount();
    else rendered.rerender(view(change === 'organization' ? 'organization-b' : 'organization-a', change === 'session' ? 'session-b' : 'session-a'));
    for (const callback of [...timers.values()]) await act(async () => callback());
    expect(screen.queryByRole('dialog', { name: 'Transferir administración' })).toBeNull();
    expect(screen.queryByText(/Administración transferida/)).toBeNull();
  });

  it.each(['organization', 'session', 'cancel', 'unmount'])('ignores a late LAST_ADMIN after %s change', async (change) => {
    const timers = captureCloseTimers();
    let rejectRequest!: (response: Response) => void;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes(':change-roles')) return new Promise<Response>((resolve) => { rejectRequest = resolve; });
      return response(directory(true));
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (scope: string, token: string) => (
      <QueryClientProvider client={client}>
        <UsersScreen baseUrl="http://api.test" token={token} queryKeys={{
          root: [scope], team: [scope, 'team'], invitations: [scope, 'invitations'],
        }} />
      </QueryClientProvider>
    );
    const rendered = render(view('organization-a', 'session-a'));
    const actor = userEvent.setup();
    await requestAdminRemoval(actor);
    expect(rejectRequest).toBeTypeOf('function');
    if (change === 'unmount') rendered.unmount();
    else if (change === 'cancel') await actor.keyboard('{Escape}');
    else rendered.rerender(view(change === 'organization' ? 'organization-b' : 'organization-a', change === 'session' ? 'session-b' : 'session-a'));
    await act(async () => rejectRequest(apiError('LAST_ADMIN')));
    for (const callback of [...timers.values()]) await act(async () => callback());
    expect(screen.queryByRole('dialog', { name: 'Transferir administración' })).toBeNull();
  });

  it('opens the accessible transfer flow and announces success only after the response', async () => {
    let resolveTransfer!: (response: Response) => void;
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    const fetchMock = stubTransfer(true, () => new Promise<Response>((resolve) => { resolveTransfer = resolve; }));
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ url: String(input), init });
      return fetchMock(input, init);
    }));
    const actor = userEvent.setup();
    renderUsers();
    await requestAdminRemoval(actor);
    const dialog = await screen.findByRole('dialog', { name: 'Transferir administración' });
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    await actor.selectOptions(within(dialog).getByLabelText('Nueva persona administradora *'), target.membership_id);
    await actor.type(within(dialog).getByLabelText('Motivo *'), 'Cambio de responsable');
    await actor.click(within(dialog).getByRole('button', { name: 'Transferir administración' }));
    expect(screen.queryByText(/Administración transferida/)).toBeNull();
    resolveTransfer(response(transferResult));
    expect(await screen.findByText(/Administración transferida/)).toBeTruthy();
    const request = requests.find(({ url }) => url.includes(':transfer-admin'))!;
    expect(new Headers(request.init?.headers).get('If-Match')).toBe('"v4"');
    expect(new Headers(request.init?.headers).get('Idempotency-Key')).toBeTruthy();
    expect(JSON.parse(String(request.init?.body))).toMatchObject({ target_membership_id: target.membership_id, target_version: 7, demote_source: false, reason: 'Cambio de responsable' });
  });

  it('reloads stale source and target snapshots before retrying a transfer', async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    let directoryRequests = 0;
    let transferAttempts = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      requests.push({ url, init });
      if (url.endsWith('/org/memberships')) {
        directoryRequests += 1;
        if (directoryRequests === 2) return response({ message: 'down' }, 500);
        const items = directoryRequests > 2 ? [{ ...source, version: 6 }, { ...target, version: 9 }] : [source, target];
        return response({ ...directory(true), items });
      }
      if (url.includes(':change-roles')) return apiError('LAST_ADMIN');
      if (url.includes(':transfer-admin')) return ++transferAttempts === 1 ? apiError('MEMBERSHIP_VERSION_CONFLICT') : response(transferResult);
      return response([]);
    }));
    const actor = userEvent.setup();
    renderUsers();
    await requestAdminRemoval(actor);
    const dialog = await screen.findByRole('dialog', { name: 'Transferir administración' });
    await actor.selectOptions(within(dialog).getByLabelText('Nueva persona administradora *'), target.membership_id);
    await actor.type(within(dialog).getByLabelText('Motivo *'), 'Cambio de responsable');
    await actor.click(within(dialog).getByRole('button', { name: 'Transferir administración' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('Actualizá la lista');
    await actor.click(within(dialog).getByRole('button', { name: 'Actualizar equipo' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('No se pudo actualizar');
    expect(within(dialog).getByRole('button', { name: 'Transferir administración' })).toHaveProperty('disabled', true);
    expect(transferAttempts).toBe(1);
    await actor.click(within(dialog).getByRole('button', { name: 'Actualizar equipo' }));
    await waitFor(() => expect(within(dialog).queryByRole('alert')).toBeNull());
    await actor.click(within(dialog).getByRole('button', { name: 'Transferir administración' }));
    expect(await screen.findByText(/Administración transferida/)).toBeTruthy();
    const transfers = requests.filter(({ url }) => url.includes(':transfer-admin'));
    expect(new Headers(transfers[1]!.init?.headers).get('If-Match')).toBe('"v6"');
    expect(JSON.parse(String(transfers[1]!.init?.body)).target_version).toBe(9);
  });
});

describe('UsersScreen (#458 authoritative offboarding)', () => {
  const source = {
    membership_id: '11111111-1111-4111-8111-111111111111', user_id: '21111111-1111-4111-8111-111111111111', name: 'Ana Ventas', email: 'ana@test.com', roles: ['vendedor'], account_status: 'active', membership_status: 'active', joined_at: '2026-08-28T00:00:00Z', version: 4, sectors: [], offboarding_blocking_count: 0, last_activity: null, credential_version: 1, sessions_revoked_at: null,
  } as const;
  const target = { ...source, membership_id: '33333333-3333-4333-8333-333333333333', user_id: '43333333-3333-4333-8333-333333333333', name: 'Bruno Admin', email: 'bruno@test.com', roles: ['admin'], version: 7 } as const;
  const ineligible = { ...source, membership_id: '55555555-5555-4555-8555-555555555555', user_id: '65555555-5555-4555-8555-555555555555', name: 'Caro Sin puesto', email: 'caro@test.com', roles: ['user'], version: 2 } as const;
  const inventory = { customer_ownership_count: 1, sales_project_ownership_count: 2, engineer_assignment_count: 3, open_warranty_assignment_count: 4, active_production_claim_count: 0, transfer_required_count: 10, blocking_count: 0 };
  const preview = { membership_id: source.membership_id, membership_version: 4, impact_version: 'a'.repeat(64), inventory };
  const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const directory = (capabilities: string[], left = false) => ({ items: [{ ...source, membership_status: left ? 'left' : 'active', version: left ? 5 : 4 }, target, ineligible], summary: { active_members: left ? 2 : 3, suspended_members: 0, left_members: left ? 1 : 0, max_active_members: null, team_version: 1, entitlements_version: 1, capabilities } });
  const apiError = (code: string) => response({ code, message: code, fieldErrors: {}, requestId: 'request-1', retryable: false, details: {} }, 409);

  afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('does not expose offboarding without an authoritative management capability', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response(directory(['team:view']))));
    renderUsers();
    await screen.findByText('Ana Ventas');
    expect(screen.queryByRole('button', { name: 'Finalizar acceso de Ana Ventas' })).toBeNull();
  });

  it('requires every authoritative reassignment and announces success only after commit', async () => {
    let left = false;
    let resolveOffboard!: (value: Response) => void;
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input); requests.push({ url, init });
      if (url.endsWith('/org/memberships')) return response(directory(['team:view', 'team:manage:all'], left));
      if (url.includes(':offboarding-preview')) return response(preview);
      if (url.includes(':offboard')) return new Promise<Response>((resolve) => { resolveOffboard = (value) => { left = true; resolve(value); }; });
      return response([]);
    }));
    const actor = userEvent.setup(); renderUsers();
    await actor.click(await screen.findByRole('button', { name: 'Finalizar acceso de Ana Ventas' }));
    const dialog = await screen.findByRole('dialog', { name: 'Finalizar acceso al taller' });
    expect(within(dialog).getByRole('region', { name: 'Impacto de la finalización' }).textContent).toContain('a'.repeat(64));
    const confirm = within(dialog).getByRole('button', { name: 'Finalizar acceso' });
    expect(confirm).toHaveProperty('disabled', true);
    for (const select of within(dialog).getAllByRole('combobox')) {
      expect(within(select).queryByRole('option', { name: 'Caro Sin puesto' })).toBeNull();
      await actor.selectOptions(select, target.membership_id);
    }
    await actor.type(within(dialog).getByLabelText('Motivo *'), 'Terminó la relación laboral');
    await actor.click(confirm);
    expect(screen.queryByText('Membresía finalizada', { selector: '.users-toast' })).toBeNull();
    resolveOffboard(response({ member: { membership_id: source.membership_id, user_id: source.user_id, status: 'left', roles: ['vendedor'], version: 5 }, inventory }));
    expect(await screen.findByText('Membresía finalizada', { selector: '.users-toast' })).toBeTruthy();
    expect(within((await screen.findByText('Ana Ventas')).closest('tr')!).getByText('Membresía finalizada')).toBeTruthy();
    const previewRequest = requests.find(({ url }) => url.includes(':offboarding-preview'))!;
    expect(new Headers(previewRequest.init?.headers).get('If-Match')).toBe('"v4"');
    expect(new Headers(previewRequest.init?.headers).get('Idempotency-Key')).toBeTruthy();
    const request = requests.find(({ url }) => url.endsWith(':offboard'))!;
    expect(new Headers(request.init?.headers).get('If-Match')).toBe('"v4"');
    expect(new Headers(request.init?.headers).get('Idempotency-Key')).toBeTruthy();
    expect(JSON.parse(String(request.init?.body))).toMatchObject({ impact_version: 'a'.repeat(64), reason: 'Terminó la relación laboral', reassignment: { customer_owner_membership_id: target.membership_id, sales_project_owner_membership_id: target.membership_id, engineer_membership_id: target.membership_id, warranty_technician_membership_id: target.membership_id } });
  });

  it.each(['IMPACT_VERSION_CONFLICT', 'REASSIGNMENT_REQUIRED', 'OFFBOARDING_BLOCKED'])('clears stale preview and makes %s refetch actionable', async (code) => {
    let previews = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/org/memberships')) return response(directory(['team:view', 'team:manage:all']));
      if (url.includes(':offboarding-preview')) { previews += 1; return response({ ...preview, inventory: { ...inventory, customer_ownership_count: 0, sales_project_ownership_count: 0, engineer_assignment_count: 0, open_warranty_assignment_count: 0, transfer_required_count: 0, blocking_count: code === 'OFFBOARDING_BLOCKED' && previews > 1 ? 1 : 0 } }); }
      if (url.includes(':offboard')) return apiError(code);
      return response([]);
    }));
    const actor = userEvent.setup(); renderUsers();
    await actor.click(await screen.findByRole('button', { name: 'Finalizar acceso de Ana Ventas' }));
    const dialog = await screen.findByRole('dialog', { name: 'Finalizar acceso al taller' });
    await actor.type(await within(dialog).findByLabelText('Motivo *'), 'Cambio confirmado');
    await actor.click(within(dialog).getByRole('button', { name: 'Finalizar acceso' }));
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    expect(within(dialog).queryByRole('region', { name: 'Impacto de la finalización' })).toBeNull();
    expect(screen.queryByText('Membresía finalizada', { selector: '.users-toast' })).toBeNull();
    await actor.click(within(dialog).getByRole('button', { name: 'Actualizar impacto' }));
    expect(await within(dialog).findByRole('region', { name: 'Impacto de la finalización' })).toBeTruthy();
    expect(previews).toBe(2);
  });

  it('keeps recovery fail-closed, then rebinds versions and drops an ineligible target', async () => {
    let directoryRequests = 0; let offboardRequests = 0;
    const previewRequests: RequestInit[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/org/memberships')) {
        directoryRequests += 1;
        if (directoryRequests === 2) return response({ message: 'down' }, 500);
        const data = directory(['team:view', 'team:manage:all']);
        return response(directoryRequests > 2 ? { ...data, items: [{ ...source, version: 6 }, { ...target, roles: ['user'], version: 9 }, ineligible] } : data);
      }
      if (url.includes(':offboarding-preview')) { previewRequests.push(init ?? {}); return response({ ...preview, membership_version: directoryRequests > 2 ? 6 : 4, inventory: { ...inventory, sales_project_ownership_count: 0, engineer_assignment_count: 0, open_warranty_assignment_count: 0, transfer_required_count: 1 } }); }
      if (url.endsWith(':offboard')) { offboardRequests += 1; return apiError('MEMBERSHIP_VERSION_CONFLICT'); }
      return response([]);
    }));
    const actor = userEvent.setup(); renderUsers();
    await actor.click(await screen.findByRole('button', { name: 'Finalizar acceso de Ana Ventas' }));
    const dialog = await screen.findByRole('dialog', { name: 'Finalizar acceso al taller' });
    await actor.selectOptions(await within(dialog).findByRole('combobox'), target.membership_id);
    await actor.type(within(dialog).getByLabelText('Motivo *'), 'Cambio confirmado');
    await actor.click(within(dialog).getByRole('button', { name: 'Finalizar acceso' }));
    await actor.click(await within(dialog).findByRole('button', { name: 'Actualizar impacto' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('No se pudo actualizar');
    expect(within(dialog).getByRole('button', { name: 'Finalizar acceso' })).toHaveProperty('disabled', true);
    expect(offboardRequests).toBe(1);
    await actor.click(within(dialog).getByRole('button', { name: 'Actualizar impacto' }));
    const select = await within(dialog).findByRole('combobox');
    expect(within(select).queryByRole('option', { name: 'Bruno Admin' })).toBeNull();
    expect(new Headers(previewRequests[1]?.headers).get('If-Match')).toBe('"v6"');
    expect(within(dialog).getByRole('button', { name: 'Finalizar acceso' })).toHaveProperty('disabled', true);
    expect(offboardRequests).toBe(1);
  });
});
