import type { GraneteApiClient } from '@granete/storage';
import { platformOwnerTotp, releaseFactoryOwner, required } from './api';

/** Muebles con composición: los del gate no la tienen y no se pueden publicar. */
export const PUBLISHABLE = [
  { id: 'c4540000-0000-4000-8000-000000000001', code: 'CAT-60', name: 'Bajo para tiendas' },
  { id: 'c4540000-0000-4000-8000-000000000005', code: 'CAT-80', name: 'Alacena para tiendas' },
] as const;
const STRUCTURE_ID = 'c4540000-0000-4000-8000-000000000002';
const SIDE_ID = 'c4540000-0000-4000-8000-000000000003';
const BOARD_ID = 'c4540000-0000-4000-8000-000000000004';

/** Los crea una vez por base: las pruebas del catálogo la comparten. */
export async function seedPublishableProducts(token: string): Promise<void> {
  const call = (path: string, init?: RequestInit) => fetch(`${required('ORGANIZATION_API_BASE')}${path}`, { ...init,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'X-Request-ID': crypto.randomUUID() } });
  if ((await call(`/catalog/modules/${PUBLISHABLE[1].id}`)).ok) return;
  const create = async (path: string, body: unknown) => {
    const response = await call(path, { method: 'POST', body: JSON.stringify(body) });
    if (!response.ok) throw new Error(`POST ${path}: ${response.status} ${await response.text()}`);
  };
  await create('/catalog/materials', { id: BOARD_ID, code: 'CAT-MEL', name: 'Melamina para tiendas', manufacturer: 'Fábrica Gate A',
    width_mm: 1830, length_mm: 2440, thickness_mm: 18, board_price: 1000, waste_percent: 10, active: true });
  await create('/catalog/option-groups', { code: 'CAT-CUERPO', name: 'Cuerpo para tiendas', kind: 'board', option_ids: [BOARD_ID] });
  await create('/catalog/components', { id: SIDE_ID, code: 'CAT-LAT', name: 'Lateral para tiendas', placement: 'lateral_izquierdo',
    geometry_kind: 'rectangular_board', thickness_mm: 18, length_mm: 684, width_mm: 560, length_formula: 'PH - 2*T', width_formula: 'PD',
    x_formula: '', y_formula: '', z_formula: '', rotate_x: null, rotate_y: null, rotate_z: null, option_roles: ['CAT-CUERPO'],
    // Los cuatro, como los guarda el editor: sin ellos la web no calcula la obra.
    default_edges: ['L1', 'L2', 'W1', 'W2'].map((side) => ({ side, enabled: false })),
    notes: '', active: true });
  await create('/catalog/structures', { id: STRUCTURE_ID, code: 'CAT-CUERPO', name: 'Cuerpo para tiendas', components: [{ componentId: SIDE_ID, quantity: 2 }] });
  for (const product of PUBLISHABLE) {
    await create('/catalog/modules', { ...product, base_labor_cost: 0, width_mm: 600, height_mm: 720, depth_mm: 560, categoryId: '',
      structure_id: STRUCTURE_ID, furniture_type: '', base_mode: '', base_clearance_mm: null, components: [], agregados: [], presets: [],
      image_url: '', notes: '', hardware_lines: [], parameter_definitions: [] });
  }
}

/** La fábrica publica estos muebles y devuelve el número de versión. */
export async function publishCatalog(api: GraneteApiClient, token: string, productIds: readonly string[]): Promise<number> {
  const draft = await api.createCatalogPublicationDraft(token, { product_ids: [...productIds], notes: '' });
  const { issues, source_fingerprint } = await api.reviewCatalogPublication(token, draft.id);
  if (issues.length > 0) throw new Error(`el catálogo no se puede publicar: ${JSON.stringify(issues)}`);
  return (await api.publishCatalogPublication(token, draft.id, draft.revision, { source_fingerprint })).version!;
}

/** Una tienda vinculada a la fábrica A, con su propia administradora. */
export async function openLinkedStore(api: GraneteApiClient, store: { readonly name: string; readonly slug: string; readonly admin: string }) {
  const password = required('ORGANIZATION_GATE_PASSWORD');
  const login = (email: string, org: string) => api.login({ email, password, transport: 'web', org });
  const owner = required('ORGANIZATION_GATE_A_OWNER_EMAIL');
  const factory = await login(owner, required('ORGANIZATION_GATE_ORG_A_SLUG'));
  // Antes de crear la tienda: arranca con una copia de estos muebles.
  await seedPublishableProducts(factory.token);
  await api.provisionOrganization(factory.token, { name: store.name, slug: store.slug, type: 'store', license_plan: 'none' });
  // La preparación común fija los límites de la plataforma, sin red de ventas.
  await api.requestMFAStepUp(factory.token, { scope: 'platform_admin', method: 'totp', code: await platformOwnerTotp().nextFresh() });
  const { version, max_active_members, manufacturing_enabled, sketchup_seats, advanced_audit_enabled } =
    await api.getOrganizationEntitlements(factory.token, factory.organization!.id);
  await api.updateOrganizationEntitlements(factory.token, factory.organization!.id, version, {
    max_active_members, manufacturing_enabled, sketchup_seats, advanced_audit_enabled, sales_network_enabled: true, max_sales_partners: 20,
  });
  const ownerInStore = await login(owner, store.slug);
  const invitation = await api.createInvitation(ownerInStore.token, { email: store.admin, roles: ['admin'] }, `${store.slug}-invite`);
  await api.acceptInvitation({ token: invitation.invitation_token, password, name: `Administradora de ${store.name}` }, `${store.slug}-accept`);
  const admin = await login(store.admin, store.slug);
  await releaseFactoryOwner(admin.token);
  return { factory, admin };
}
