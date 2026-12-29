import type { GraneteApiClient } from '@granete/storage';
import { required } from './api';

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
    x_formula: '', y_formula: '', z_formula: '', rotate_x: null, rotate_y: null, rotate_z: null, default_edges: [], option_roles: ['CAT-CUERPO'],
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
