import type { CatalogPublication, GraneteApiClient } from '@granete/storage';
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

/**
 * La versión vigente con justo estos muebles. Dos versiones seguidas iguales no
 * se pueden publicar: si otra prueba ya dejó una, se usa esa.
 */
export async function ensureCatalog(api: GraneteApiClient, token: string, productIds: readonly string[]): Promise<CatalogPublication> {
  const newest = async () => (await api.listCatalogPublications(token)).items
    .filter((item) => item.version !== null).reduce<CatalogPublication | null>((last, item) => (last === null || item.version! > last.version! ? item : last), null);
  const current = await newest();
  if (current?.status === 'published' && current.product_ids.length === productIds.length && productIds.every((id) => current.product_ids.includes(id))) return current;
  await publishCatalog(api, token, productIds);
  return (await newest())!;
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

/**
 * Una tienda que ya compra a la fábrica (#455: $1,000 y $2,000) y tiene una obra
 * con dos y un mueble del catálogo publicado, más $300 de mano de obra fija.
 */
export async function openStoreProject(api: GraneteApiClient, store: { readonly name: string; readonly slug: string; readonly admin: string }) {
  const [low, high] = PUBLISHABLE;
  const { factory, admin } = await openLinkedStore(api, store);
  const catalog = await ensureCatalog(api, factory.token, [low.id, high.id]);
  const relationship = (await api.listOrganizationRelationships(factory.token)).items.find((item) => item.target.slug === store.slug)!;
  await api.createCatalogSubscription(admin.token, { relationship_id: relationship.id, publication_id: catalog.id });
  const { summary: draft } = await api.createFactoryPriceBookDraft(factory.token, { publication_id: catalog.id, name: 'Mayoreo', currency: 'MXN',
    lines: [{ product_id: low.id, price: 1000 }, { product_id: high.id, price: 2000 }] });
  const { basis_fingerprint } = await api.reviewFactoryPriceBook(factory.token, draft.id);
  await api.activateFactoryPriceBook(factory.token, draft.id, draft.revision, { basis_fingerprint });
  await api.assignPartnerPrices(factory.token, { relationship_id: relationship.id, expected_version: 0, price_book_id: draft.id, payment_terms: '50 % al pedir' });

  // Los muebles copiados de la tienda son los de la fábrica.
  const [subscription] = (await api.listCatalogSubscriptions(admin.token)).items;
  const report = await api.listStoreCatalogCopies(admin.token, subscription!.id);
  await api.decideStoreCatalogCopies(admin.token, subscription!.id, { publication_id: catalog.id,
    decisions: report.items.filter((copy) => copy.code === low.code || copy.code === high.code)
      .map((copy) => ({ module_id: copy.module_id, decision: 'linked' as const, expected_version: copy.version })) });
  const call = async (method: string, path: string, body?: unknown, key?: string) => {
    const response = await fetch(`${required('ORGANIZATION_API_BASE')}${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${admin.token}`, 'X-Request-ID': crypto.randomUUID(), ...(key ? { 'Idempotency-Key': key } : {}) } });
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
    return await response.json();
  };
  const boards = await call('GET', '/catalog/materials') as { id: string; code: string }[];
  const board = boards.find((item) => item.code === 'CAT-MEL')!.id;
  const customer = await call('POST', '/customers', { id: crypto.randomUUID(), name: 'Familia Ríos' }) as { id: string };
  const line = (code: string, quantity: number) => ({ id: crypto.randomUUID(), module_id: report.items.find((copy) => copy.code === code)!.module_id,
    quantity, option_choices: { 'CAT-CUERPO': board } });
  const projectId = crypto.randomUUID();
  await call('POST', '/projects', { id: projectId, name: 'Cocina Ríos', customer_id: customer.id, currency: 'MXN', margin_factor: 1.35, labor_fixed_cost: 300,
    status: 'draft', items: [line(low.code, 2), line(high.code, 1)] });
  return { factory, admin, relationship, call, projectId };
}
