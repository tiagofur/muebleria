/** #682 — two identical units of one release, as the server freezes them. */
import type { ReleaseLabelsContentView } from '../releaseLabels';

export const RELEASE_LABELS_RELEASE_ID = '11111111-1111-4111-8111-111111111111';
export const RELEASE_LABELS_PROJECT_ID = '22222222-2222-4222-8222-222222222222';

const UNIT_IDS = [
  '33333333-3333-4333-8333-333333333331',
  '33333333-3333-4333-8333-333333333332',
] as const;

const UNBANDED = { l1: 0, l2: 0, w1: 0, w2: 0 } as const;

/** Each unit has two equal sides (banded, machined) and one back. */
export function releaseLabelsFixture(
  over: { readonly releaseId?: string; readonly releaseNumber?: number } = {},
): ReleaseLabelsContentView {
  const releaseId = over.releaseId ?? RELEASE_LABELS_RELEASE_ID;
  return {
    project_name: 'Cocina Ana',
    customer_name: 'Ana',
    demand: {
      schemaVersion: 1,
      releaseId,
      releaseNumber: over.releaseNumber ?? 1,
      designRevisionId: '44444444-4444-4444-8444-444444444444',
      designRevisionNumber: 3,
      manufacturingFingerprint: 'sha256-x',
      units: UNIT_IDS.map((furnitureInstanceId, index) => ({
        furnitureInstanceId,
        furnitureDefinitionId: '55555555-5555-4555-8555-555555555555',
        workshopOccurrenceOrdinal: index + 1,
        frozenModuleCode: 'GAB-01',
        frozenModuleName: 'Gabinete base',
        frozenModuleWidthMm: 600,
        frozenModuleHeightMm: 720,
        frozenModuleDepthMm: 560,
        pieces: [
          {
            ...UNBANDED,
            partId: 'a-costado',
            partCode: 'COS',
            description: 'Costado',
            quantity: 2,
            lengthMm: 720,
            widthMm: 560,
            thicknessMm: 18,
            materialId: 'mat-1',
            edgeBandId: 'edge-1',
            grain: 1,
            l1: 1,
            frozenMaterialCode: 'TAB-1',
            frozenEdgeBandCode: 'CAN-1',
          },
          {
            ...UNBANDED,
            partId: 'b-fondo',
            partCode: 'FON',
            description: 'Fondo',
            quantity: 1,
            lengthMm: 700,
            widthMm: 580,
            thicknessMm: 6,
            materialId: 'mat-2',
            grain: 0,
            frozenMaterialCode: 'TAB-2',
          },
        ],
      })),
    },
    units: UNIT_IDS.map((furnitureInstanceId, index) => ({
      furniture_instance_id: furnitureInstanceId,
      unit_id: `${releaseId}:${furnitureInstanceId}:u1`,
      hardware_count: 4,
      project_item_id: `item-${index + 1}`,
      space_name: 'Cocina',
      wall_name: 'Muro A',
      pieces: [
        {
          part_id: 'a-costado',
          part_instance_ids: [1, 2].map(
            (n) => `${releaseId}:${furnitureInstanceId}:a-costado:p${n}`,
          ),
          cnc_required: true,
          material_name: 'Melamina blanca',
          edge_band_name: 'ABS blanco',
          edge_band_thickness_mm: 1,
        },
        {
          part_id: 'b-fondo',
          part_instance_ids: [`${releaseId}:${furnitureInstanceId}:b-fondo:p1`],
          cnc_required: false,
          material_name: 'MDF 6',
        },
      ],
    })),
  };
}
