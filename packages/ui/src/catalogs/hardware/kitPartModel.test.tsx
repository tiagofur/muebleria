// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Hardware, OptionGroup } from '@granete/domain';

import { HardwareCatalog } from './HardwareCatalog';
import { canTakeModelFrom, kitPartDraftWithModel, kitPartModelCandidates } from './kitPartModel';

const kit: Hardware = {
  id: 'kit-1', code: 'HER-BIS', name: 'Bisagra', unit: 'set', costPerUnit: 89, active: true,
};
const copa: Hardware = {
  id: 'copa-1', code: 'HER-BIS-COPA', name: 'Bisagra — Copa', unit: 'piece', costPerUnit: 0, active: true,
  kitHardwareId: 'kit-1',
  imageUrl: '/media/copa.jpg',
  notes: 'Nota del taller',
  previewShape: 'hinge',
  previewSizeMm: 26,
  designParts: [{ componentName: 'HER-BIS-COPA', actorMembership: 'body', label: 'pos:max:-3:0:0' }],
};
const blum: Hardware = {
  id: 'blum-1', code: 'BIS-BLUM-110', name: 'Blum 110', unit: 'piece', costPerUnit: 60, active: true,
  brand: 'Blum',
  imageUrl: '/media/blum.jpg',
  previewShape: 'hinge',
  previewSizeMm: 35,
  dimensions: { widthMm: 40, heightMm: 60, depthMm: 20 },
  visualAsset: { assetId: 'asset-1', assetRevisionId: 'rev-1' },
};
const jaladera: Hardware = {
  id: 'jal-1', code: 'JAL-1', name: 'Jaladera', unit: 'piece', costPerUnit: 10, active: true,
};
const bisagras: OptionGroup = {
  id: 'og-1', code: 'BISAGRA', name: 'Bisagras', kind: 'hardware', required: false,
  optionIds: ['blum-1', 'copa-1'],
};

afterEach(cleanup);

describe('kitPartModel (#1435)', () => {
  it('sólo ofrece herrajes activos, sueltos y con los mismos lados', () => {
    expect(canTakeModelFrom(copa, blum)).toBe(true);
    expect(canTakeModelFrom(copa, copa)).toBe(false);
    expect(canTakeModelFrom(copa, kit)).toBe(false);
    expect(canTakeModelFrom(copa, { ...blum, active: false })).toBe(false);
    expect(canTakeModelFrom(copa, { ...blum, kitHardwareId: 'otro-kit' })).toBe(false);
    expect(canTakeModelFrom(copa, { ...blum, pieces: [{ anchor: 'left' }, { anchor: 'right' }] })).toBe(false);
  });

  it('agrupa por grupo de opciones y deja fuera los accesorios de un juego', () => {
    const accesorios: OptionGroup = { ...bisagras, id: 'og-2', kitHardwareId: 'kit-1', optionIds: ['jal-1'] };
    const result = kitPartModelCandidates(copa, [kit, copa, blum, jaladera], [accesorios, bisagras]);
    expect(result.grouped.map((g) => [g.group.id, g.models.map((m) => m.id)])).toEqual([['og-1', ['blum-1']]]);
    expect(result.others.map((h) => h.id)).toEqual(['jal-1']);
  });

  it('copia el diseño y conserva identidad, juego, posición, costo y foto', () => {
    const draft = kitPartDraftWithModel(copa, blum);
    expect(draft).toMatchObject({
      code: 'HER-BIS-COPA', name: 'Bisagra — Copa', costPerUnit: 0, kitHardwareId: 'kit-1',
      imageUrl: '/media/copa.jpg',
      previewSizeMm: '35', dimensionWidthMm: '40', brand: 'Blum',
      visualAsset: { assetId: 'asset-1', assetRevisionId: 'rev-1' },
      notes: 'Nota del taller\nModelo tomado de BIS-BLUM-110 — Blum 110',
    });
    expect(draft.designParts?.[0]?.label).toBe('pos:max:-3:0:0');
  });

  it('un segundo cambio reemplaza la nota del modelo anterior', () => {
    const once = { ...copa, notes: kitPartDraftWithModel(copa, blum).notes };
    expect(kitPartDraftWithModel(once, jaladera).notes).toBe(
      'Nota del taller\nModelo tomado de JAL-1 — Jaladera',
    );
  });

  it('en un herraje por lados cambia el diseño de cada lado y conserva sus desfases', () => {
    const par: Hardware = { ...copa, pieces: [{ anchor: 'left', offsetMm: { x: 5, y: 0, z: 0 } }, { anchor: 'right' }] };
    const modelo: Hardware = {
      ...blum,
      pieces: [
        { anchor: 'left', asset: { assetId: 'izq', assetRevisionId: 'r' }, offsetMm: { x: 99, y: 0, z: 0 } },
        { anchor: 'right', asset: { assetId: 'der', assetRevisionId: 'r' }, offsetMm: { x: 99, y: 0, z: 0 } },
      ],
    };
    expect(kitPartDraftWithModel(par, modelo).pieces).toEqual([
      { anchor: 'left', asset: { assetId: 'izq', assetRevisionId: 'r' }, offsetMm: { x: 5, y: 0, z: 0 } },
      { anchor: 'right', asset: { assetId: 'der', assetRevisionId: 'r' } },
    ]);
  });
});

describe('«Cambiar modelo» en el editor del juego (#1435)', () => {
  async function openSwap(onUpdate: (id: string, draft: unknown) => Promise<void>) {
    const user = userEvent.setup();
    render(
      <HardwareCatalog
        hardware={[kit, copa, blum]}
        optionGroups={[bisagras]}
        onCreate={vi.fn()}
        onUpdate={onUpdate}
        onDeactivate={vi.fn()}
        onReactivate={vi.fn()}
      />,
    );
    await user.click(screen.getByRole('row', { name: /^HER-BIS\b/ }));
    await user.click(screen.getByRole('button', { name: /Editar HER-BIS$/i }));
    await user.click(screen.getByRole('button', { name: 'Cambiar modelo de HER-BIS-COPA' }));
    await user.selectOptions(screen.getByLabelText('Modelo nuevo para HER-BIS-COPA'), 'blum-1');
    return user;
  }

  it('no guarda hasta confirmar y actualiza la misma parte', async () => {
    const onUpdate = vi.fn().mockResolvedValue(undefined);
    const user = await openSwap(onUpdate);
    expect(onUpdate).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Usar este modelo' }));
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onUpdate).toHaveBeenCalledWith('copa-1', expect.objectContaining({ kitHardwareId: 'kit-1', previewSizeMm: '35' }));
    expect(await screen.findByText(/Ahora usa el modelo BIS-BLUM-110/)).toBeTruthy();
  });

  it('si el guardado falla lo dice y no anuncia el cambio', async () => {
    const user = await openSwap(vi.fn().mockRejectedValue(new Error('Sin conexión')));
    await user.click(screen.getByRole('button', { name: 'Usar este modelo' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Sin conexión');
    expect(screen.queryByText(/Ahora usa el modelo/)).toBeNull();
  });
});
