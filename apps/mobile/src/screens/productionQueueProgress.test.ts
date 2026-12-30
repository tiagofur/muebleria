import { describe, expect, it } from 'vitest';
import { isQueueProjectInPlant, physicalProgress, queueStatusLabel } from './productionQueueProgress';

describe('obras en la cola del celular (#1966)', () => {
  const released = {
    status: 'draft',
    has_digital_thread_context: true,
    resolved_production_release: { source: 'canonical' as const, release_id: 'p1' },
  };

  it('entra la liberada aunque siga en draft, y no dice su estado antiguo', () => {
    expect(isQueueProjectInPlant(released)).toBe(true);
    expect(queueStatusLabel(released)).toBe('Liberada');
  });

  it('no entra la aceptada sin liberar ni la cancelada', () => {
    expect(isQueueProjectInPlant({ status: 'accepted', has_digital_thread_context: true })).toBe(false);
    expect(isQueueProjectInPlant({ ...released, commercial_status: 'cancelled' })).toBe(false);
  });

  it('la obra anterior conserva su comportamiento', () => {
    const legacy = { status: 'accepted', has_digital_thread_context: false };
    expect(isQueueProjectInPlant(legacy)).toBe(true);
    expect(queueStatusLabel(legacy)).toBe('Aceptada');
  });
});

describe('physicalProgress — conteo físico para la cola de producción (#301)', () => {
  it('cuenta piezas listas y unidades instaladas de la ejecución física', () => {
    const progress = physicalProgress({
      part_instances: [
        { status: 'ready_for_assembly' },
        { status: 'ready_for_assembly' },
        { status: 'in_progress' },
        { status: 'assembled' },
      ],
      module_units: [{ status: 'installed' }, { status: 'assembly' }, { status: 'packaged' }],
    });
    expect(progress).toEqual({
      partsReady: 3, // ready_for_assembly ×2 + assembled
      partsTotal: 4,
      unitsInstalled: 1,
      unitsTotal: 3,
    });
  });

  it('obra sin ejecución física (flujo legacy) → null, sin línea física', () => {
    expect(physicalProgress({ part_instances: [], module_units: [] })).toBeNull();
    expect(physicalProgress(null)).toBeNull();
    expect(physicalProgress(undefined)).toBeNull();
  });

  it('payload parcial (piezas sin unidades aún) → null hasta que ambas existan', () => {
    expect(
      physicalProgress({ part_instances: [{ status: 'pending' }], module_units: [] }),
    ).toBeNull();
  });
});
