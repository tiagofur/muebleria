/**
 * HardwareCatalog behavior tests (F117: replaced the old source-grep tests
 * with real render + interaction flows).
 * @vitest-environment jsdom
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Hardware } from '@granete/domain';

import { HardwareCatalog } from './HardwareCatalog';

afterEach(cleanup);

const sampleHardware: Hardware = {
  id: 'hw-1',
  code: 'HER-JAL-INOX',
  name: 'Jaladera Acero Inox',
  unit: 'piece',
  costPerUnit: 45,
  active: true,
  previewShape: 'bar-pull',
  previewColor: '#c8ccd0',
  previewMetalness: 0.9,
  previewRoughness: 0.18,
  previewSizeMm: 128,
  previewDiameterMm: 12,
  previewProjectionMm: 28,
};

function setup(hardware: readonly Hardware[] = [sampleHardware]) {
  const onCreate = vi.fn();
  const onUpdate = vi.fn();
  render(
    <HardwareCatalog
      hardware={hardware}
      onCreate={onCreate}
      onUpdate={onUpdate}
      onDeactivate={vi.fn()}
      onReactivate={vi.fn()}
    />,
  );
  return { onCreate, onUpdate };
}

describe('HardwareCatalog — create flow', () => {
  it('#1643: los tabs de vista encabezan el toolbar (lead antes que la búsqueda)', () => {
    setup();
    const toolbar = screen.getByTestId('page-toolbar');
    const lead = toolbar.querySelector('.page-toolbar__lead');
    expect(lead).toBeTruthy();
    expect(lead?.querySelector('[role="tablist"]')).toBeTruthy();
    const search = toolbar.querySelector('.page-toolbar__search');
    expect(
      lead!.compareDocumentPosition(search!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('costo $0 se lee como estado «falta precio», no como $0.00 (#1641)', () => {
    render(
      <HardwareCatalog
        hardware={[
          { ...sampleHardware, id: 'hw-0', code: 'HER-SIN-PRECIO', costPerUnit: 0 },
          sampleHardware,
        ]}
        onCreate={vi.fn()}
        onUpdate={vi.fn()}
        onDeactivate={vi.fn()}
        onReactivate={vi.fn()}
      />,
    );

    const missing = screen.getByText('— falta precio');
    expect(missing.getAttribute('title')).toContain('HER-SIN-PRECIO');
    // La fila con precio muestra el monto, no el estado.
    expect(screen.getByText(/\$45/)).toBeTruthy();
    expect(screen.queryByText('$0.00')).toBeNull();
  });

  it('canMutate=false oculta las acciones de fila (Editar/Desactivar), no solo "Nuevo herraje" (#972)', () => {
    render(
      <HardwareCatalog
        hardware={[sampleHardware]}
        canMutate={false}
        onCreate={vi.fn()}
        onUpdate={vi.fn()}
        onDeactivate={vi.fn()}
        onReactivate={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('hardware-new-typed')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Editar /i })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Desactivar /i })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Reactivar /i })).toBeNull();
  });

  it('opens the create modal from the header button and submits the draft', async () => {
    const user = userEvent.setup();
    const { onCreate } = setup();

    await user.click(screen.getByTestId('hardware-new-typed'));
    await user.click(screen.getByTestId('hardware-type-pick-piece'));
    const modal = screen.getByTestId('hardware-form-modal');
    expect(modal).toBeTruthy();

    await user.type(screen.getByLabelText('Código'), 'HER-NUEVA');
    await user.type(screen.getByLabelText('Nombre'), 'Jaladera nueva');
    fireEvent.submit(modal.querySelector('form')!);

    expect(onCreate).toHaveBeenCalledTimes(1);
    const draft = onCreate.mock.calls[0]![0] as Record<string, unknown>;
    expect(draft.code).toBe('HER-NUEVA');
    expect(draft.name).toBe('Jaladera nueva');
  });

  it('rejects a duplicate code with a visible error (activos + inactivos)', async () => {
    const user = userEvent.setup();
    const { onCreate } = setup();

    await user.click(screen.getByTestId('hardware-new-typed'));
    await user.click(screen.getByTestId('hardware-type-pick-piece'));
    await user.type(screen.getByLabelText('Código'), sampleHardware.code);
    await user.type(screen.getByLabelText('Nombre'), 'Dup');
    // #1596 brief (Estados): el duplicado se ve EN LÍNEA al escribirlo.
    expect(screen.getByTestId('hardware-form-code-error')).toBeTruthy();
    fireEvent.submit(screen.getByTestId('hardware-form-modal').querySelector('form')!);

    expect(onCreate).not.toHaveBeenCalled();
    expect(screen.getAllByText(/Ya existe un ítem con el código/).length).toBeGreaterThan(0);
  });
});

describe('HardwareCatalog — desactivar (copy veraz #1215)', () => {
  it('el diálogo no promete una copia en los muebles y advierte el rechazo en uso', async () => {
    const user = userEvent.setup();
    setup();

    await user.click(screen.getByRole('button', { name: /^Desactivar /i }));
    const dialog = screen.getByTestId('hardware-deactivate-confirm');
    expect(dialog.textContent).toContain('rechaza la operación');
    expect(dialog.textContent).toContain('filtro de inactivos');
    // El copy histórico mentía: los diseños NO conservan una copia del
    // herraje — las líneas de módulo apuntan al herraje vivo del catálogo.
    expect(dialog.textContent).not.toContain('conservan su copia');
  });
});

describe('HardwareCatalog — Maquinado CNC (F127)', () => {
  const machinedHardware: Hardware = {
    ...sampleHardware,
    id: 'hw-bis',
    code: 'HER-BIS-CL',
    name: 'Bisagra Cierre Lento',
    machining: {
      parts: [
        {
          id: 'cup',
          role: 'cup',
          operations: [
            {
              id: 'cup-35',
              kind: 'blind_hole',
              diameterMm: 35,
              depthMm: 12.5,
              xMm: 0,
              yMm: 0,
              face: 'anchor',
              label: 'Taza 35 mm',
            },
          ],
        },
      ],
    },
  };

  async function openEdit(
    user: ReturnType<typeof userEvent.setup>,
    item: Hardware,
  ) {
    await user.click(screen.getByText(item.code));
    await user.click(screen.getByRole('button', { name: `Editar ${item.code}` }));
  }

  it('auto-abre el disclosure al editar un herraje con maquinado y muestra sus operaciones', async () => {
    const user = userEvent.setup();
    setup([machinedHardware]);
    await openEdit(user, machinedHardware);

    expect(screen.getByTestId('hardware-machining-body')).toBeTruthy();
    expect(
      (screen.getByTestId('hardware-machining-role-0') as HTMLInputElement).value,
    ).toBe('cup');
    expect(
      (screen.getByTestId('hardware-machining-diameter-0-0') as HTMLInputElement)
        .value,
    ).toBe('35');
  });

  it('agregar una parte desde cero la incluye en el draft al guardar', async () => {
    const user = userEvent.setup();
    const { onCreate } = setup([sampleHardware]);
    await user.click(screen.getByTestId('hardware-new-typed'));
    await user.click(screen.getByTestId('hardware-type-pick-piece'));
    await user.type(screen.getByLabelText('Código'), 'HER-NUEVA-2');
    await user.type(screen.getByLabelText('Nombre'), 'Otra pieza');

    await user.click(screen.getByTestId('hardware-machining-toggle'));
    await user.click(screen.getByTestId('hardware-machining-add-part'));
    await user.type(
      screen.getByTestId('hardware-machining-role-0'),
      'dowel',
    );
    fireEvent.submit(screen.getByTestId('hardware-form-modal').querySelector('form')!);

    expect(onCreate).toHaveBeenCalledTimes(1);
    const draft = onCreate.mock.calls[0]![0] as { machining?: unknown };
    expect(draft.machining).toMatchObject({
      parts: [
        {
          role: 'dowel',
          operations: [
            expect.objectContaining({ kind: 'blind_hole', diameterMm: 8 }),
          ],
        },
      ],
    });
  });

  it('bloquea el guardado con diámetro inválido y muestra el error del dominio', async () => {
    const user = userEvent.setup();
    const { onUpdate } = setup([machinedHardware]);
    await openEdit(user, machinedHardware);

    await user.clear(screen.getByTestId('hardware-machining-diameter-0-0'));
    await user.type(screen.getByTestId('hardware-machining-diameter-0-0'), '0');
    fireEvent.submit(screen.getByTestId('hardware-form-modal').querySelector('form')!);

    expect(onUpdate).not.toHaveBeenCalled();
    expect(screen.getByText(/diámetro mayor a 0/)).toBeTruthy();
  });

  it('quitar la última parte deja el herraje sin maquinado', async () => {
    const user = userEvent.setup();
    const { onUpdate } = setup([machinedHardware]);
    await openEdit(user, machinedHardware);

    await user.click(screen.getByRole('button', { name: /Quitar parte cup/i }));
    fireEvent.submit(screen.getByTestId('hardware-form-modal').querySelector('form')!);

    expect(onUpdate).toHaveBeenCalledTimes(1);
    const draft = onUpdate.mock.calls[0]![1] as { machining?: unknown };
    expect(draft.machining).toBeNull();
  });

  it('cambiar ciego→pasante no arrastra depthMm residual y el guardado pasa (#1047)', async () => {
    const user = userEvent.setup();
    const { onUpdate } = setup([machinedHardware]);
    await openEdit(user, machinedHardware);

    await user.selectOptions(
      screen.getByTestId('hardware-machining-kind-0-0'),
      'through_hole',
    );
    fireEvent.submit(screen.getByTestId('hardware-form-modal').querySelector('form')!);

    expect(onUpdate).toHaveBeenCalledTimes(1);
    const draft = onUpdate.mock.calls[0]![1] as {
      machining?: {
        parts: Array<{ operations: Array<Record<string, unknown>> }>;
      };
    };
    const op = draft.machining!.parts[0]!.operations[0]!;
    expect(op.kind).toBe('through_hole');
    expect(op.depthMm).toBeUndefined();
    expect(op.label).toBe('Taza 35 mm');
    expect(op.xMm).toBe(0);
    expect(op.face).toBe('anchor');
  });

  it('escareado→ciego no arrastra innerDiameterMm residual (#1047)', async () => {
    const user = userEvent.setup();
    const { onUpdate } = setup([machinedHardware]);
    await openEdit(user, machinedHardware);

    const kindSelect = screen.getByTestId('hardware-machining-kind-0-0');
    await user.selectOptions(kindSelect, 'counterbore');
    await user.selectOptions(kindSelect, 'blind_hole');
    fireEvent.submit(screen.getByTestId('hardware-form-modal').querySelector('form')!);

    expect(onUpdate).toHaveBeenCalledTimes(1);
    const draft = onUpdate.mock.calls[0]![1] as {
      machining?: {
        parts: Array<{ operations: Array<Record<string, unknown>> }>;
      };
    };
    const op = draft.machining!.parts[0]!.operations[0]!;
    expect(op.kind).toBe('blind_hole');
    expect(op.innerDiameterMm).toBeUndefined();
    expect(op.depthMm).toBe(15);
  });

  it('el detalle expandido muestra el resumen de maquinado', async () => {
    const user = userEvent.setup();
    setup([machinedHardware]);
    await user.click(screen.getByText(machinedHardware.code));

    expect(screen.getByText('1 parte · 1 perforación')).toBeTruthy();
  });
});

describe('HardwareCatalog — Vista 3D (F069/F080)', () => {
  async function openEditWithShape(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByText(sampleHardware.code));
    await user.click(
      screen.getByRole('button', { name: `Editar ${sampleHardware.code}` }),
    );
    // Disclosure auto-opens when the edited item has a configured shape.
    expect(screen.getByTestId('hardware-preview-3d-body')).toBeTruthy();
  }

  it('auto-opens the Vista 3D disclosure when editing an item with a shape (F117 reset fix)', async () => {
    const user = userEvent.setup();
    setup();
    await openEditWithShape(user);
    expect(
      (screen.getByTestId('hardware-form-shape') as HTMLSelectElement).value,
    ).toBe('bar-pull');
  });

  it('finish preset select is bound to the item values (chrome shows the matching preset)', async () => {
    const user = userEvent.setup();
    setup();
    await openEditWithShape(user);
    const finish = screen.getByTestId('hardware-form-finish') as HTMLSelectElement;
    // The sample values (#c8ccd0 + M.0.9/R 0.18, no clearcoat) do not match
    // any preset exactly → matchHardwareFinish correctly shows
    // "— Personalizado —" instead of a stale preset id.
    expect(finish.value).toBe('');
  });

  it('picking a preset applies its PBR values to the draft', async () => {
    const user = userEvent.setup();
    setup();
    await openEditWithShape(user);

    const finish = screen.getByTestId('hardware-form-finish') as HTMLSelectElement;
    await user.selectOptions(finish, 'black-matte');
    expect((screen.getByTestId('hardware-form-color') as HTMLInputElement).value)
      .toBe('#1a1a1a');
  });

  it('shows per-part finish selectors only for multi-part shapes (F080)', async () => {
    const user = userEvent.setup();
    setup();
    await openEditWithShape(user);

    // bar-pull has [grip, base] → both selectors render.
    expect(screen.getByTestId('hardware-form-part-finishes')).toBeTruthy();
    expect(screen.getByTestId('hardware-form-finish-grip')).toBeTruthy();
    expect(screen.getByTestId('hardware-form-finish-base')).toBeTruthy();
    expect(screen.queryByTestId('hardware-form-finish-body')).toBeNull();

    // Single-part shape (rail → [body]) hides the section entirely.
    await user.selectOptions(
      screen.getByTestId('hardware-form-shape') as HTMLSelectElement,
      'rail',
    );
    expect(screen.queryByTestId('hardware-form-part-finishes')).toBeNull();
  });

  it('exposes maxOpeningAngleDeg input when shape is hinge and saves it (#529)', async () => {
    const user = userEvent.setup();
    const { onUpdate } = setup();
    await openEditWithShape(user);

    const shapeSelect = screen.getByTestId('hardware-form-shape') as HTMLSelectElement;
    await user.selectOptions(shapeSelect, 'hinge');

    const angleInput = screen.getByTestId('hardware-form-max-opening-angle') as HTMLInputElement;
    expect(angleInput).toBeTruthy();
    await user.clear(angleInput);
    await user.type(angleInput, '110');
    expect(angleInput.value).toBe('110');

    await user.click(screen.getByRole('button', { name: /guardar/i }));
    expect(onUpdate).toHaveBeenCalledWith(
      'hw-1',
      expect.objectContaining({ maxOpeningAngleDeg: '110' }),
    );
  });
});

describe('HardwareCatalog — kit con partes anidadas (#1422 owner)', () => {
  const kit: Hardware = {
    id: 'kit-1',
    code: 'HER-BIS-QA',
    name: 'Bisagra QA',
    unit: 'set',
    costPerUnit: 89,
    active: true,
  };
  const copa: Hardware = {
    id: 'copa-1',
    code: 'HER-BIS-QA-COPA',
    name: 'Bisagra QA — Copa (fija al mueble)',
    unit: 'piece',
    costPerUnit: 0,
    active: true,
    kitHardwareId: 'kit-1',
  };
  const brazo: Hardware = {
    id: 'brazo-1',
    code: 'HER-BIS-QA-BRAZO',
    name: 'Bisagra QA — Brazo (móvil de la puerta)',
    unit: 'piece',
    costPerUnit: 0,
    active: true,
    kitHardwareId: 'kit-1',
  };
  const agregado = {
    id: 'agr-1',
    code: 'AGR-PUE-QA',
    name: 'Puerta QA',
    commercialKitHardwareId: 'kit-1',
    rigidMembers: [
      { memberId: 'hinge_cup', role: 'hinge_cup', source: { kind: 'fixed', fixed: { hardwareId: 'copa-1' } }, placement: {}, bomRole: 'included_in_kit', actorMembership: 'body' },
      { memberId: 'hinge_arm', role: 'hinge_arm', source: { kind: 'fixed', fixed: { hardwareId: 'brazo-1' } }, placement: {}, bomRole: 'included_in_kit', actorMembership: 'actor:door' },
    ],
  } as never;

  function kitSetup(extra: Record<string, unknown> = {}) {
    const onUpdate = vi.fn();
    render(
      <HardwareCatalog
        hardware={[kit, copa, brazo]}
        onCreate={vi.fn()}
        onUpdate={onUpdate}
        onDeactivate={vi.fn()}
        onReactivate={vi.fn()}
        agregados={[agregado]}
        {...extra}
      />,
    );
    return { onUpdate };
  }

  it('las partes NO aparecen como filas planas; el kit es una sola fila', () => {
    kitSetup();
    expect(screen.getByRole('row', { name: /HER-BIS-QA/ })).toBeDefined();
    expect(screen.queryByRole('row', { name: /HER-BIS-QA-COPA/ })).toBeNull();
    expect(screen.queryByRole('row', { name: /HER-BIS-QA-BRAZO/ })).toBeNull();
    expect(screen.queryByTestId('hardware-toggle-design-parts')).toBeNull();
  });

  it('expandir el kit muestra los cards de las partes con Editar y badge fija/móvil de la receta', async () => {
    const user = userEvent.setup();
    kitSetup();
    await user.click(screen.getByRole('row', { name: /HER-BIS-QA/ }));
    const copaCard = screen.getByTestId('hardware-kit-part-card-HER-BIS-QA-COPA');
    const brazoCard = screen.getByTestId('hardware-kit-part-card-HER-BIS-QA-BRAZO');
    expect(copaCard.textContent).toContain('Fija al mueble');
    expect(brazoCard.textContent).toContain('Móvil — abre con la puerta');
    expect(screen.getByRole('button', { name: /Editar HER-BIS-QA-COPA/ })).toBeDefined();
  });

  it('editar una parte anidada abre el formulario y preserva el link del kit', async () => {
    const user = userEvent.setup();
    const { onUpdate } = kitSetup();
    await user.click(screen.getByRole('row', { name: /HER-BIS-QA/ }));
    await user.click(screen.getByRole('button', { name: /Editar HER-BIS-QA-COPA/ }));
    // el form de la COPA está abierto: cambiar el nombre y guardar
    const nameInput = screen.getByLabelText('Nombre');
    await user.clear(nameInput);
    await user.type(nameInput, 'Copa renombrada');
    await user.click(screen.getByRole('button', { name: 'Guardar' }));
    await vi.waitFor(() => {
      expect(onUpdate).toHaveBeenCalled();
    });
    const [, draft] = onUpdate.mock.calls[0] as [string, { kitHardwareId?: string }];
    expect(draft.kitHardwareId).toBe('kit-1');
  });

  it('permite vincular un herraje existente al kit desde el modal del formulario (#1435/#1437)', async () => {
    const user = userEvent.setup();
    const herrajeSuelto: Hardware = {
      id: 'hw-suelto-1',
      code: 'HER-SUELTO',
      name: 'Herraje Libre',
      unit: 'piece',
      costPerUnit: 10,
      active: true,
    };
    const onUpdate = vi.fn();
    render(
      <HardwareCatalog
        hardware={[kit, copa, brazo, herrajeSuelto]}
        onCreate={vi.fn()}
        onUpdate={onUpdate}
        onDeactivate={vi.fn()}
        onReactivate={vi.fn()}
        agregados={[agregado]}
      />,
    );
    // Abrir edición del kit
    await user.click(screen.getByRole('row', { name: /^HER-BIS-QA\b/ }));
    await user.click(screen.getByRole('button', { name: /Editar HER-BIS-QA$/i }));
    // Seleccionar herraje existente en el select
    const linkSelect = screen.getByTestId('hardware-form-link-existing-part');
    expect(linkSelect).toBeDefined();
    await user.selectOptions(linkSelect, 'hw-suelto-1');

    await vi.waitFor(() => {
      expect(onUpdate).toHaveBeenCalledWith(
        'hw-suelto-1',
        expect.objectContaining({ kitHardwareId: 'kit-1' }),
      );
    });
  });

  it('al vincular o quitar una parte, sincroniza automáticamente la receta del agregado (#1435)', async () => {
    const user = userEvent.setup();
    const kitBisagra: Hardware = {
      id: 'kit-sync-1',
      code: 'HER-KIT-SYNC',
      name: 'Kit Bisagra Sync',
      unit: 'set',
      costPerUnit: 100,
      active: true,
    };
    const copaSync: Hardware = {
      id: 'copa-sync-1',
      code: 'HER-KIT-SYNC-COPA',
      name: 'Copa Sync',
      unit: 'piece',
      costPerUnit: 0,
      active: true,
      kitHardwareId: 'kit-sync-1',
    };
    const herrajeSuelto: Hardware = {
      id: 'hw-suelto-2',
      code: 'HER-BASE-SUELTA',
      name: 'Base Suelta',
      unit: 'piece',
      costPerUnit: 12,
      active: true,
      previewShape: 'hinge',
    };
    const agregadoSync = {
      id: 'agr-sync-1',
      code: 'AGR-PUE-SYNC',
      name: 'Puerta Sync',
      commercialKitHardwareId: 'kit-sync-1',
      rigidMembers: [
        { memberId: 'hinge_cup', role: 'hinge_cup', source: { kind: 'fixed', fixed: { hardwareId: 'copa-sync-1' } }, placement: {}, bomRole: 'included_in_kit', actorMembership: 'body' },
      ],
    } as never;

    const onUpdateAgregado = vi.fn();
    render(
      <HardwareCatalog
        hardware={[kitBisagra, copaSync, herrajeSuelto]}
        onCreate={vi.fn()}
        onUpdate={vi.fn()}
        onDeactivate={vi.fn()}
        onReactivate={vi.fn()}
        agregados={[agregadoSync]}
        onUpdateAgregado={onUpdateAgregado}
      />,
    );
    // Abrir edición del kit
    await user.click(screen.getByRole('row', { name: /HER-KIT-SYNC/ }));
    await user.click(screen.getByRole('button', { name: /Editar HER-KIT-SYNC$/i }));
    // Vincular herraje
    const linkSelect = screen.getByTestId('hardware-form-link-existing-part');
    await user.selectOptions(linkSelect, 'hw-suelto-2');

    await vi.waitFor(() => {
      expect(onUpdateAgregado).toHaveBeenCalled();
    });
    const synced = onUpdateAgregado.mock.calls[0]![0];
    expect(synced.rigidMembers.some((m: any) => m.source?.fixed?.hardwareId === 'hw-suelto-2')).toBe(true);
  });

  it('oculta Partes del diseño (opcional) en kits y partes de kit, y permite configurar apertura y posición por parte', async () => {
    const user = userEvent.setup();
    const onUpdate = vi.fn();
    const onUpdateAgregado = vi.fn();
    render(
      <HardwareCatalog
        hardware={[kit, copa, brazo]}
        onCreate={vi.fn()}
        onUpdate={onUpdate}
        onDeactivate={vi.fn()}
        onReactivate={vi.fn()}
        agregados={[agregado]}
        onUpdateAgregado={onUpdateAgregado}
      />,
    );
    await user.click(screen.getByRole('row', { name: /^HER-BIS-QA\b/ }));
    await user.click(screen.getByRole('button', { name: /Editar HER-BIS-QA$/i }));

    // En el kit NO debe aparecer la segunda sección "Partes del diseño (opcional)"
    expect(screen.queryByTestId('hardware-design-parts-section')).toBeNull();

    // Cada parte del juego muestra controles de apertura y lado/posición
    const actorSelect = screen.getByTestId('hardware-form-kit-part-actor-HER-BIS-QA-COPA');
    const xRefSelect = screen.getByTestId('hardware-form-kit-part-xref-HER-BIS-QA-COPA');
    expect((actorSelect as HTMLSelectElement).value).toBe('body');
    expect((xRefSelect as HTMLSelectElement).value).toBe('min');

    await user.selectOptions(xRefSelect, 'max');
    await vi.waitFor(() => {
      expect(onUpdate).toHaveBeenCalledWith(
        'copa-1',
        expect.objectContaining({
          designParts: [
            expect.objectContaining({
              actorMembership: 'body',
              label: 'pos:max:0:0:0', // #1613: sin defaults — el offset viene del registro
            }),
          ],
        }),
      );
      expect(onUpdateAgregado).toHaveBeenCalled();
    });

    // Al abrir la edición de una parte hija, muestra "Apertura y posición de esta parte" y oculta "Partes del diseño (opcional)"
    await user.click(screen.getByTestId('hardware-form-kit-part-edit-HER-BIS-QA-BRAZO'));
    expect(screen.getByTestId('hardware-part-kinematics-section')).toBeDefined();
    expect(screen.queryByTestId('hardware-design-parts-section')).toBeNull();
  });
});

describe('HardwareCatalog — Lado de la bisagra pos:hinge (#1734)', () => {
  const kit: Hardware = { id: 'kit-1', code: 'HER-BIS-QA', name: 'Bisagra QA', unit: 'set', costPerUnit: 89, active: true };
  const copa: Hardware = {
    id: 'copa-1',
    code: 'HER-BIS-QA-COPA',
    name: 'Bisagra QA — Copa (fija al mueble)',
    unit: 'piece',
    costPerUnit: 0,
    active: true,
    kitHardwareId: 'kit-1',
    designParts: [{ componentName: 'HER-BIS-QA-COPA', actorMembership: 'body', label: 'pos:hinge:0:-37:0' }],
  } as Hardware;
  const brazo: Hardware = {
    id: 'brazo-1',
    code: 'HER-BIS-QA-BRAZO',
    name: 'Bisagra QA — Brazo (móvil de la puerta)',
    unit: 'piece',
    costPerUnit: 0,
    active: true,
    kitHardwareId: 'kit-1',
  };
  const agregado = {
    id: 'agr-1',
    code: 'AGR-PUE-QA',
    name: 'Puerta QA',
    commercialKitHardwareId: 'kit-1',
    rigidMembers: [
      { memberId: 'hinge_cup', role: 'hinge_cup', source: { kind: 'fixed', fixed: { hardwareId: 'copa-1' } }, placement: { x: { ref: 'min', offsetMm: 0 }, y: { ref: 'min', offsetMm: 0 }, z: { ref: 'min', offsetMm: 0 } }, bomRole: 'included_in_kit', actorMembership: 'body' },
    ],
  } as never;

  async function openKit(copaPatch: Partial<Hardware> = {}) {
    const user = userEvent.setup();
    const onUpdate = vi.fn();
    const onUpdateAgregado = vi.fn();
    render(
      <HardwareCatalog
        hardware={[kit, { ...copa, ...copaPatch }, brazo]}
        onCreate={vi.fn()}
        onUpdate={onUpdate}
        onDeactivate={vi.fn()}
        onReactivate={vi.fn()}
        agregados={[agregado]}
        onUpdateAgregado={onUpdateAgregado}
      />,
    );
    await user.click(screen.getByRole('row', { name: /^HER-BIS-QA\b/ }));
    await user.click(screen.getByRole('button', { name: /Editar HER-BIS-QA$/i }));
    return { user, onUpdate, onUpdateAgregado };
  }

  it('muestra el Lado y los desfases que el motor usa (no Izquierda/0)', async () => {
    await openKit();
    expect((screen.getByTestId('hardware-form-kit-part-xref-HER-BIS-QA-COPA') as HTMLSelectElement).value).toBe('hinge');
    expect((screen.getByTestId('hardware-form-kit-part-yoffset-HER-BIS-QA-COPA') as HTMLInputElement).value).toBe('-37');
    expect(screen.getByTestId('hardware-form-kit-part-xref-hint-HER-BIS-QA-COPA').textContent).toMatch(/mano de la puerta/);
  });

  it('la parte móvil explica que sus offsets salen del punto de montaje (#1702)', async () => {
    await openKit();
    expect(screen.getByTestId('hardware-form-kit-part-position-hint-HER-BIS-QA-BRAZO').textContent).toMatch(/punto de montaje/);
    expect(screen.queryByTestId('hardware-form-kit-part-position-hint-HER-BIS-QA-COPA')).toBeNull();
  });

  it('editar otro campo conserva pos:hinge y la receta nunca recibe el ref hinge', async () => {
    const { user, onUpdate, onUpdateAgregado } = await openKit();
    await user.selectOptions(screen.getByTestId('hardware-form-kit-part-actor-HER-BIS-QA-COPA'), 'actor:door');
    await vi.waitFor(() => {
      expect(onUpdate).toHaveBeenCalledWith(
        'copa-1',
        expect.objectContaining({
          designParts: [expect.objectContaining({ actorMembership: 'actor:door', label: 'pos:hinge:0:-37:0' })],
        }),
      );
    });
    for (const [synced] of onUpdateAgregado.mock.calls as [{ rigidMembers: { placement?: { x?: { ref?: string } } }[] }][]) {
      for (const m of synced.rigidMembers) expect(m.placement?.x?.ref).not.toBe('hinge');
    }
  });

  it.each([
    ['puerta: conserva el Offset X (positivo = hacia adentro)', 'body', 'pos:max:5:-37:0'],
    ['cajón: lo niega (el ensamble mide sobre el eje)', 'actor:drawer', 'pos:max:-5:-37:0'],
  ])('al elegir Derecha en %s (#1702)', async (_name, actorMembership, label) => {
    const { user, onUpdate } = await openKit({
      designParts: [{ componentName: 'HER-BIS-QA-COPA', actorMembership, label: 'pos:min:5:-37:0' }],
    } as Partial<Hardware>);
    await user.selectOptions(screen.getByTestId('hardware-form-kit-part-xref-HER-BIS-QA-COPA'), 'max');
    await vi.waitFor(() => {
      expect(onUpdate).toHaveBeenCalledWith(
        'copa-1',
        expect.objectContaining({ designParts: [expect.objectContaining({ label })] }),
      );
    });
  });

  it('el taller puede elegir «Lado de la bisagra» y se persiste pos:hinge', async () => {
    const { user, onUpdate } = await openKit();
    const xRef = screen.getByTestId('hardware-form-kit-part-xref-HER-BIS-QA-BRAZO');
    await user.selectOptions(xRef, 'hinge');
    await vi.waitFor(() => {
      expect(onUpdate).toHaveBeenCalledWith(
        'brazo-1',
        expect.objectContaining({
          designParts: [expect.objectContaining({ label: 'pos:hinge:0:0:0' })],
        }),
      );
    });
  });
});

describe('HardwareCatalog — Dimensiones W×H×D (#1453 F1)', () => {
  const dimensionedHardware: Hardware = {
    ...sampleHardware,
    dimensions: { widthMm: 128, heightMm: 32, depthMm: 35 },
  };

  async function openDimensionsEdit(
    user: ReturnType<typeof userEvent.setup>,
    item: Hardware,
  ) {
    await user.click(screen.getByText(item.code));
    await user.click(screen.getByRole('button', { name: `Editar ${item.code}` }));
  }

  it('muestra las medidas del registro y «Cargar del diseño» deshabilitado sin GLB derivado', async () => {
    const user = userEvent.setup();
    setup([dimensionedHardware]);
    await openDimensionsEdit(user, dimensionedHardware);

    expect((screen.getByTestId('hardware-dim-width') as HTMLInputElement).value).toBe('128');
    expect((screen.getByTestId('hardware-dim-height') as HTMLInputElement).value).toBe('32');
    expect((screen.getByTestId('hardware-dim-depth') as HTMLInputElement).value).toBe('35');
    const load = screen.getByTestId('hardware-dim-load-from-design') as HTMLButtonElement;
    expect(load.disabled).toBe(true);
    expect(load.title).toMatch(/Vinculá un modelo de archivo/);
  });

  it('edita las medidas y el draft viaja completo al guardar', async () => {
    const user = userEvent.setup();
    const { onUpdate } = setup([dimensionedHardware]);
    await openDimensionsEdit(user, dimensionedHardware);

    await user.clear(screen.getByTestId('hardware-dim-width'));
    await user.type(screen.getByTestId('hardware-dim-width'), '160');
    fireEvent.submit(screen.getByTestId('hardware-form-modal').querySelector('form')!);

    expect(onUpdate).toHaveBeenCalledTimes(1);
    const draft = onUpdate.mock.calls[0]![1] as {
      dimensionWidthMm: string;
      dimensionHeightMm: string;
      dimensionDepthMm: string;
    };
    expect(draft.dimensionWidthMm).toBe('160');
    expect(draft.dimensionHeightMm).toBe('32');
    expect(draft.dimensionDepthMm).toBe('35');
  });

  it('dimensiones parciales bloquean el guardado con error visible', async () => {
    const user = userEvent.setup();
    const { onUpdate } = setup([dimensionedHardware]);
    await openDimensionsEdit(user, dimensionedHardware);

    await user.clear(screen.getByTestId('hardware-dim-height'));
    fireEvent.submit(screen.getByTestId('hardware-form-modal').querySelector('form')!);

    expect(onUpdate).not.toHaveBeenCalled();
    expect(screen.getByText(/van completas o vacías/)).toBeTruthy();
  });
});

describe('HardwareCatalog — pestaña «Familias de cajón» (#1633 s2c-2)', () => {
  it('muestra la familia en su pestaña y abre la ficha del juego desde la matriz', async () => {
    const user = userEvent.setup();
    const kit: Hardware = { id: 'kit-m', code: 'SYS-M', name: 'Sistema M', unit: 'set', costPerUnit: 420, active: true };
    render(
      <HardwareCatalog
        hardware={[sampleHardware, kit]}
        agregados={[
          {
            id: 'agr', code: 'SYS-CAJON', name: 'Cajón Sistema', active: true, drawerSystem: {},
            variantSets: [{ id: 'vs', dimension: 'height', variants: [{ nominalDimensionMm: 108, hardwareId: 'kit-m', label: 'M' }] }],
          } as never,
          // Ensamble común «…-CAJON» sin alturas: no es familia.
          { id: 'hf', code: '49402645-CAJON', name: 'Cajón Häfele', active: true } as never,
        ]}
        optionGroups={[]}
        onCreate={vi.fn()}
        onUpdate={vi.fn()}
        onDeactivate={vi.fn()}
        onReactivate={vi.fn()}
      />,
    );
    const tab = screen.getByTestId('hardware-view-tab-tab-families');
    expect(tab.textContent).toContain('1');
    await user.click(tab);
    expect(screen.getByTestId('drawer-family-card-SYS-CAJON')).toBeTruthy();
    expect(screen.queryByTestId('drawer-family-card-49402645-CAJON')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Ver la familia Cajón Sistema' }));
    await user.click(screen.getByRole('button', { name: 'Abrir el juego SYS-M' }));
    expect(screen.getByRole('dialog').textContent).toContain('SYS-M');
  });
});

describe('HardwareCatalog — familias agrupadas en la lista (#1633)', () => {
  const kit: Hardware = { id: 'kit-m', code: 'SYS-M', name: 'Sistema M', unit: 'set', costPerUnit: 420, active: true };
  const kitE: Hardware = { id: 'kit-e', code: 'SYS-E', name: 'Sistema E', unit: 'set', costPerUnit: 0, active: true };
  const gal: Hardware = { id: 'e-gal', code: 'SYS-E-GAL', name: 'Sistema E — Galería', unit: 'piece', costPerUnit: 90, active: true };
  const part: Hardware = { id: 'm-fij', code: 'SYS-M-FIJ', name: 'Perfil fijo', unit: 'piece', costPerUnit: 0, active: true, kitHardwareId: 'kit-m' };
  const renderList = () =>
    render(
      <HardwareCatalog
        hardware={[sampleHardware, kit, kitE, gal, part]}
        agregados={[
          {
            id: 'agr', code: 'SYS-CAJON', name: 'Cajón Sistema', active: true, drawerSystem: { brand: 'Blum' },
            variantSets: [{ id: 'vs', dimension: 'height', variants: [
              { nominalDimensionMm: 108, hardwareId: 'kit-m', label: 'M' },
              { nominalDimensionMm: 209, hardwareId: 'kit-e', label: 'E' },
            ] }],
          } as never,
        ]}
        optionGroups={[{ id: 'g', code: 'SYS_LATERAL_E', name: 'Insertos E', kind: 'hardware', required: false, optionIds: ['e-gal'], kitHardwareId: 'kit-e' } as never]}
        onCreate={vi.fn()}
        onUpdate={vi.fn()}
        onDeactivate={vi.fn()}
        onReactivate={vi.fn()}
      />,
    );

  it('juegos e insertos de la familia no van sueltos: una card los agrupa', () => {
    renderList();
    const card = screen.getByTestId('drawer-family-group-SYS-CAJON');
    expect(card.textContent).toContain('Blum');
    expect(card.textContent).toContain('2 juegos · 1 inserto · M / E');
    // Le falta el precio del juego E y los diseños del perfil fijo del M y de la galería.
    expect(card.textContent).toContain('Le falta: 2 diseño(s), 1 precio(s)');
    expect(screen.queryByText('SYS-M')).toBeNull();
    expect(screen.queryByText('SYS-E-GAL')).toBeNull();
    expect(screen.getByText(sampleHardware.code)).toBeTruthy();
  });

  it('la búsqueda los lista planos, cada uno con su familia', async () => {
    const user = userEvent.setup();
    renderList();
    await user.type(screen.getByRole('searchbox', { name: 'Buscar herrajes' }), 'SYS-');
    expect(await screen.findByText('SYS-E-GAL')).toBeTruthy();
    expect(screen.queryByTestId('drawer-family-groups')).toBeNull();
    expect(screen.getByTestId('hardware-family-badge-SYS-M').textContent).toBe('Familia Cajón Sistema');
    expect(screen.getByTestId('hardware-family-badge-SYS-E-GAL').textContent).toBe('Familia Cajón Sistema');
    // La parte de diseño dice su juego y la familia de ese juego.
    expect(screen.getByTestId('hardware-family-badge-SYS-M-FIJ').textContent).toBe('Familia Cajón Sistema');
  });

  it('la card abre el detalle de la familia en su pestaña, con el foco en el título', async () => {
    const user = userEvent.setup();
    renderList();
    await user.click(screen.getByRole('button', { name: 'Ver la familia Cajón Sistema' }));
    expect(screen.getByTestId('hardware-view-tab-tab-families').getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('drawer-family-detail')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Cajón Sistema' }));
    await user.click(screen.getByTestId('drawer-family-back'));
    expect(screen.getByTestId('drawer-family-card-SYS-CAJON')).toBeTruthy();
  });

  it('una familia con todos sus juegos fuera del filtro no aparece; sin nada que mostrar, «Sin resultados»', async () => {
    const user = userEvent.setup();
    renderList();
    await user.click(screen.getByRole('button', { name: 'Inactivos' }));
    expect(screen.queryByTestId('drawer-family-groups')).toBeNull();
    expect(screen.getByText('Sin resultados')).toBeTruthy();
  });
});

describe('HardwareCatalog — eliminar (#1615)', () => {
  const kit: Hardware = { ...sampleHardware, id: 'hw-kit', code: 'KIT-1615', name: 'Juego corredera' };
  const part: Hardware = { ...sampleHardware, id: 'hw-part', code: 'PART-1615', name: 'Riel izq', kitHardwareId: 'hw-kit' };

  function renderWithDelete(onDelete = vi.fn()) {
    render(
      <HardwareCatalog
        hardware={[kit, part]}
        onCreate={vi.fn()}
        onUpdate={vi.fn()}
        onDeactivate={vi.fn()}
        onReactivate={vi.fn()}
        onDelete={onDelete}
        optionGroups={[{ id: 'og-1', code: 'CORREDERA', name: 'Correderas', kind: 'hardware', required: true, optionIds: ['hw-kit'] }]}
      />,
    );
    return onDelete;
  }

  it('advierte que es irreversible, lista los grupos y ofrece eliminar las partes del juego', async () => {
    const user = userEvent.setup();
    const onDelete = renderWithDelete();
    await user.click(screen.getByTestId('hardware-delete-hw-kit'));
    const dialog = screen.getByTestId('hardware-delete-confirm');
    expect(dialog.textContent).toContain('no se puede deshacer');
    expect(screen.getByTestId('hardware-delete-groups').textContent).toContain('Correderas');
    await user.click(screen.getByTestId('hardware-delete-parts'));
    await user.click(screen.getByTestId('hardware-delete-confirm-confirm'));
    expect(onDelete).toHaveBeenCalledWith('hw-kit', { deleteParts: true });
  });

  it('sin marcar la casilla no pide cascada; sin permiso no hay botón', async () => {
    const user = userEvent.setup();
    const onDelete = renderWithDelete();
    await user.click(screen.getByTestId('hardware-delete-hw-kit'));
    await user.click(screen.getByTestId('hardware-delete-confirm-confirm'));
    expect(onDelete).toHaveBeenCalledWith('hw-kit', { deleteParts: false });
    cleanup();
    setup([kit]);
    expect(screen.queryByTestId('hardware-delete-hw-kit')).toBeNull();
  });
});
