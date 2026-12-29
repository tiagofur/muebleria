import { APIWorkspaceRepository, GraneteApiClient } from '@granete/storage';
import type { DesignWorkingCopy, UpdateDesignWorkingCopyRequest } from '@granete/storage';
import { Pool } from 'pg';
import { TotpProvider, secretFromProvisioningUri } from './totp';

export const GATE_MODULE_A_ID = 'a1111111-1111-4111-8111-111111111111';
export const GATE_MODULE_B_ID = 'b2222222-2222-4222-8222-222222222222';
export const LIFECYCLE_SUBJECT_EMAIL = 'browser-gate-lifecycle@example.com';

// #460 SEC-3: canonical server media names — the gate writes these files into
// each organization's media partition, so the browser exercises the real
// signed-grant media flow (never a session JWT in the URL).
export const GATE_MEDIA_A_URL = '/api/media/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png';
export const GATE_MEDIA_B_URL = '/api/media/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.png';

// #810 — every working-copy write carries the canonical workingVersion token
// (the working-copy updated_at of the last authoritative read). Specs seed
// state through this helper so they follow the same conflict-safe frontier
// as the product writers.
export async function putWorkingCopyCurrent(
  client: GraneteApiClient,
  token: string,
  designId: string,
  body: Omit<UpdateDesignWorkingCopyRequest, 'expected_working_version'>,
): Promise<DesignWorkingCopy> {
  const current = await client.getDesignWorkingCopy(token, designId);
  return client.updateDesignWorkingCopy(token, designId, {
    ...body,
    expected_working_version: current.updated_at,
  });
}


export interface LifecycleSubject {
  readonly email: string;
  readonly organizationAId: string;
  readonly organizationBId: string;
  readonly membershipAId: string;
  readonly membershipBId: string;
  readonly membershipBVersion: number;
  readonly bOwnerToken: string;
}

export function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required by the organization browser gate`);
  return value;
}

async function login(email: string, organizationSlug: string) {
  return new GraneteApiClient(required('ORGANIZATION_API_BASE')).login({
    email, password: required('ORGANIZATION_GATE_PASSWORD'), transport: 'web', org: organizationSlug,
  });
}

async function seedDistinctModule(token: string, id: string, tenant: 'A' | 'B'): Promise<void> {
  // #460 SEC-4B: el repository recibe el access por dependencia de memoria;
  // el mock de localStorage ya no existe (never storage).
  const repository = new APIWorkspaceRepository(required('ORGANIZATION_API_BASE'), {
    getAccessToken: () => token,
  });
  const catalog = await repository.getCatalog();
  const template = catalog.modules[0];
  await repository.saveCatalog({ ...catalog, modules: [{
    // #1398: the template is cloned through moduleCreatePayload — child row
    // ids (presets/hardware lines/board parts) are never dragged, so a
    // preset-carrying module sorting first cannot collide on create.
    ...(template ? moduleCreatePayload(template) : { hardwareLines: [] }),
    id, code: `GATE-${tenant}`, name: `Mueble real ${tenant}`,
    imageUrl: tenant === 'A' ? GATE_MEDIA_A_URL : GATE_MEDIA_B_URL,
    // #1096/#443: the shared gate module must be a WELL-FORMED commercial
    // entity — explicit valid dimensions, never inherited from whichever
    // module sorts first (catalog order changes across shards, and a
    // dimensionless module makes every later materialize/quote freeze fail
    // closed, which is the server behaving correctly).
    externalDims: { width: 600, height: 720, depth: 560 },
  }] });
}

/** Walks the real MFA enrollment HTTP flow and returns a code provider. */
async function enrollMFA(client: GraneteApiClient, token: string): Promise<{ provider: TotpProvider; secret: string }> {
  const begun = await client.beginMFAEnrollment(token, {});
  const secret = secretFromProvisioningUri(begun.provisioning_uri);
  const provider = new TotpProvider(secret);
  await client.verifyMFAEnrollment(token, begun.factor_id, { code: provider.next() });
  return { provider, secret };
}

/**
 * Quita al dueño de la fábrica A del equipo de una tienda que creó un spec.
 * Quien crea una tienda queda como su admin, y con dos talleres el login de los
 * specs siguientes cae en «¿En qué taller vas a trabajar?». Lo hace otra
 * administración de la tienda, por la API, así el último admin nunca falta.
 */
export async function releaseFactoryOwner(storeAdminToken: string): Promise<void> {
  const client = new GraneteApiClient(required('ORGANIZATION_API_BASE'));
  const email = required('ORGANIZATION_GATE_A_OWNER_EMAIL');
  const owner = (await client.listMemberships(storeAdminToken)).items.find((member) => member.email === email);
  if (!owner) throw new Error('the factory owner is not in the store team');
  await client.suspendMembership(storeAdminToken, owner.membership_id, owner.version, { reason: 'Browser gate: tienda lista' });
}

/**
 * #1830 A2: specs that provision organizations from the platform console must
 * answer the platform_admin step-up of owner A. The global setup enrolled the
 * factor; this resumes its code provider past the counters already spent.
 */
let gateOwnerDeviceSecret: string | undefined;

/**
 * #1830: SketchUp has no password login. Specs that act as the extension get
 * their bearer the way the extension does: owner A approves a device
 * enrollment from a stepped-up web session, the device secret is exchanged
 * once per worker, and every call mints a fresh short-lived bearer from it.
 */
export async function gateOwnerSketchupToken(): Promise<{ token: string }> {
  const client = new GraneteApiClient(required('ORGANIZATION_API_BASE'));
  if (!gateOwnerDeviceSecret) {
    const owner = await login(required('ORGANIZATION_GATE_A_OWNER_EMAIL'), required('ORGANIZATION_GATE_ORG_A_SLUG'));
    const enrolled = await client.enrollDevice({ client_type: 'sketchup', display_name: 'Browser gate SketchUp' });
    await client.requestMFAStepUp(owner.token, {
      scope: 'device_enrollment', method: 'totp', code: await platformOwnerTotp().nextFresh(),
    });
    await client.approveDeviceEnrollment(owner.token, { code: enrolled.code });
    const exchanged = await client.exchangeDeviceEnrollment({ enrollment_id: enrolled.id });
    gateOwnerDeviceSecret = exchanged.device_secret;
  }
  const minted = await client.requestDeviceToken({ device_secret: gateOwnerDeviceSecret });
  return { token: minted.access_token };
}

let sharedPlatformOwnerTotp: TotpProvider | undefined;

export function platformOwnerTotp(): TotpProvider {
  // One provider per worker (the organization config runs a single worker):
  // specs sharing it never replay a counter the server already accepted.
  sharedPlatformOwnerTotp ??= new TotpProvider(
    required('ORGANIZATION_GATE_PLATFORM_TOTP_SECRET'),
    Number(required('ORGANIZATION_GATE_PLATFORM_TOTP_LAST')),
  );
  return sharedPlatformOwnerTotp;
}

export async function prepareAuthoritativeOrganizations(): Promise<void> {
  const email = required('ORGANIZATION_GATE_EMAIL');
  const aOwner = await login(required('ORGANIZATION_GATE_A_OWNER_EMAIL'), required('ORGANIZATION_GATE_ORG_A_SLUG'));
  const bOwner = await login(required('ORGANIZATION_GATE_B_OWNER_EMAIL'), required('ORGANIZATION_GATE_ORG_B_SLUG'));
  const client = new GraneteApiClient(required('ORGANIZATION_API_BASE'));
  if (!aOwner.organization || !bOwner.organization) throw new Error('gate owner organization is missing');
  // #460 SEC-7: entitlement updates are platform_admin step-up gated. The
  // platform owner enrolls MFA once here and verifies a fresh code for the
  // scope; nothing sensitive runs on the plain session.
  const { provider: platformTotp, secret: platformTotpSecret } = await enrollMFA(client, aOwner.token);
  await client.requestMFAStepUp(aOwner.token, { scope: 'platform_admin', method: 'totp', code: platformTotp.next() });
  // Playwright hands globalSetup's process.env to every worker.
  process.env.ORGANIZATION_GATE_PLATFORM_TOTP_SECRET = platformTotpSecret;
  process.env.ORGANIZATION_GATE_PLATFORM_TOTP_LAST = String(platformTotp.lastCounter);
  for (const [token, organizationId] of [
    [aOwner.token, aOwner.organization.id],
    [aOwner.token, bOwner.organization.id],
  ] as const) {
    const current = await client.getOrganizationEntitlements(token, organizationId);
    await client.updateOrganizationEntitlements(token, organizationId, current.version, {
      max_active_members: 3,
      max_sales_partners: current.max_sales_partners,
      manufacturing_enabled: current.manufacturing_enabled,
      sales_network_enabled: current.sales_network_enabled,
      sketchup_seats: current.sketchup_seats,
      advanced_audit_enabled: current.advanced_audit_enabled,
    });
  }
  const invitationA = await client.createInvitation(aOwner.token, { email, roles: ['admin'] }, 'browser-gate-a-invite');
  const a = await client.acceptInvitation({
    token: invitationA.invitation_token, password: required('ORGANIZATION_GATE_PASSWORD'), name: 'Browser Gate Subject',
  }, 'browser-gate-a-accept');
  const invitationB = await client.createInvitation(bOwner.token, { email, roles: ['vendedor'] }, 'browser-gate-b-invite');
  const b = await client.acceptInvitation({
    token: invitationB.invitation_token, password: required('ORGANIZATION_GATE_PASSWORD'),
  }, 'browser-gate-b-accept');
  const [snapshotA, snapshotB] = await Promise.all([client.getSession(a.token), client.getSession(b.token)]);
  const membershipSlugs = snapshotA.memberships.map(({ organization }) => organization.slug).sort();
  if (
    !a.organization || !b.organization
    || snapshotA.user.id !== snapshotB.user.id
    || !snapshotA.roles.includes('admin')
    || snapshotB.roles.length !== 1 || snapshotB.roles[0] !== 'vendedor'
    || snapshotA.session_scope.organization_id !== a.organization.id
    || snapshotB.session_scope.organization_id !== b.organization.id
    || membershipSlugs.join(',') !== 'browser-gate-a,browser-gate-b'
  ) throw new Error('real gate subject is not authoritative A admin / B vendedor');
  await seedDistinctModule(aOwner.token, GATE_MODULE_A_ID, 'A');
  await seedDistinctModule(bOwner.token, GATE_MODULE_B_ID, 'B');
  await ensurePublishedStandardRelease();
}

export async function ensurePublishedStandardRelease(): Promise<void> {
  const dbUrl = process.env.ORGANIZATION_TEST_DATABASE_URL;
  if (!dbUrl) return;
  const pool = new Pool({ connectionString: dbUrl });
  try {
    await pool.query(`
      UPDATE library_releases
      SET status = 'published',
          manifest_hash = COALESCE(manifest_hash, 'sha256:0000000000000000000000000000000000000000000000000000000000000001'),
          published_at = COALESCE(published_at, NOW()),
          updated_at = NOW()
      WHERE id = '00000000-0000-0000-0002-000000000001'
    `);
  } finally {
    await pool.end();
  }
}

export async function assertAuthoritativeSession(): Promise<void> {
  const a = await login(required('ORGANIZATION_GATE_EMAIL'), required('ORGANIZATION_GATE_ORG_A_SLUG'));
  const snapshot = await new GraneteApiClient(required('ORGANIZATION_API_BASE')).getSession(a.token);
  if (!a.organization || snapshot.session_scope.organization_id !== a.organization.id) {
    throw new Error('authoritative /auth/me snapshot does not match organization A');
  }
}

export async function prepareLifecycleSubject(): Promise<LifecycleSubject> {
  const password = required('ORGANIZATION_GATE_PASSWORD');
  const client = new GraneteApiClient(required('ORGANIZATION_API_BASE'));
  const aOwner = await login(required('ORGANIZATION_GATE_A_OWNER_EMAIL'), required('ORGANIZATION_GATE_ORG_A_SLUG'));
  const bOwner = await login(required('ORGANIZATION_GATE_B_OWNER_EMAIL'), required('ORGANIZATION_GATE_ORG_B_SLUG'));
  const invitationA = await client.createInvitation(aOwner.token, {
    email: LIFECYCLE_SUBJECT_EMAIL, roles: ['admin'],
  }, 'browser-gate-lifecycle-a-invite');
  await client.acceptInvitation({
    token: invitationA.invitation_token, password, name: 'Browser Gate Lifecycle',
  }, 'browser-gate-lifecycle-a-accept');
  const invitationB = await client.createInvitation(bOwner.token, {
    email: LIFECYCLE_SUBJECT_EMAIL, roles: ['vendedor'],
  }, 'browser-gate-lifecycle-b-invite');
  await client.acceptInvitation({
    token: invitationB.invitation_token, password,
  }, 'browser-gate-lifecycle-b-accept');

  const [a, b, teamA, teamB] = await Promise.all([
    login(LIFECYCLE_SUBJECT_EMAIL, required('ORGANIZATION_GATE_ORG_A_SLUG')),
    login(LIFECYCLE_SUBJECT_EMAIL, required('ORGANIZATION_GATE_ORG_B_SLUG')),
    client.listMemberships(aOwner.token),
    client.listMemberships(bOwner.token),
  ]);
  const memberA = teamA.items.find(({ email }) => email === LIFECYCLE_SUBJECT_EMAIL);
  const memberB = teamB.items.find(({ email }) => email === LIFECYCLE_SUBJECT_EMAIL);
  if (
    !a.organization || !b.organization || !memberA || !memberB
    || memberA.membership_status !== 'active' || memberA.roles.join(',') !== 'admin'
    || memberB.membership_status !== 'active' || memberB.roles.join(',') !== 'vendedor'
    || a.memberships.map(({ organization }) => organization.slug).sort().join(',') !== 'browser-gate-a,browser-gate-b'
  ) throw new Error('lifecycle subject is not authoritative A admin / B vendedor');
  return {
    email: LIFECYCLE_SUBJECT_EMAIL,
    organizationAId: a.organization.id,
    organizationBId: b.organization.id,
    membershipAId: memberA.membership_id,
    membershipBId: memberB.membership_id,
    membershipBVersion: memberB.version,
    bOwnerToken: bOwner.token,
  };
}

/**
 * Clones a catalog module as a CREATE payload base WITHOUT dragging child row
 * ids (#1398): presets / board parts / hardware line ids are server identity —
 * the server generates them on create, and a template clone that kept the
 * source module's ids used to collide on module_presets and surface as a
 * generic 500 instead of a typed conflict.
 *
 * Parameter definitions do NOT travel with the clone (#1415): their bindings
 * point at the template module's composition rows, and cloning them onto a
 * module that lacks those rows persists an orphaned binding — which poisons
 * GET /furniture/definitions (422) for the whole org. A spec that needs
 * parameters declares its own on the clone.
 */
export function moduleCreatePayload<
  M extends {
    presets?: readonly { id: string }[];
    hardwareLines?: readonly { id: string }[];
    boardParts?: readonly { id: string }[];
  },
>(template: M): M {
  const { parameterDefinitions: _templateParameters, ...rest } = template as M & {
    parameterDefinitions?: unknown;
  };
  void _templateParameters;
  return {
    ...rest,
    parameterDefinitions: [],
    presets: template.presets?.map((preset) => ({ ...preset, id: '' })),
    hardwareLines: template.hardwareLines?.map((line) => ({ ...line, id: '' })),
    boardParts: template.boardParts?.map((part) => ({ ...part, id: '' })),
  };
}
