/** @vitest-environment jsdom */
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Customer, ProjectTemplate } from '@granete/domain';
import { emptyProjectDraft } from '../projectHelpers';
import { ProjectMetaModal } from './ProjectMetaModal';
import { ProjectTemplatePickerModal } from './ProjectTemplatePickerModal';
import type { LoadManufacturers } from './ProjectManufacturerField';

const customers: Customer[] = [{ id: 'c1', name: 'Ana', active: true }];
const norte = { id: 'f1', name: 'Fábrica Norte' };
const sur = { id: 'f2', name: 'Fábrica Sur' };

function renderMeta(load?: LoadManufacturers, extra: { editingId?: string; factory?: string } = {}) {
  const onSubmit = vi.fn();
  render(
    <ProjectMetaModal
      open
      editingId={extra.editingId ?? null}
      initialDraft={{
        ...emptyProjectDraft(),
        name: 'Cocina',
        customerId: 'c1',
        ...(extra.factory ? { manufacturingOrganizationId: extra.factory } : {}),
      }}
      onClose={vi.fn()}
      onSubmit={onSubmit}
      customers={customers}
      canAssignOwner={false}
      assignableOwners={[]}
      showCosts={false}
      loadManufacturers={load}
    />,
  );
  return { onSubmit, save: () => userEvent.click(screen.getByRole('button', { name: 'Guardar' })) };
}

afterEach(cleanup);

describe('factory of a new project (#453)', () => {
  it('asks a store with several factories to choose one', async () => {
    const load = async () => [norte, sur];
    const { onSubmit, save } = renderMeta(load);
    const select = await screen.findByLabelText('Fábrica');
    select.removeAttribute('required');
    await save();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText('Elegí qué fábrica va a fabricar la obra.')).toBeTruthy();
    await userEvent.selectOptions(select, 'Fábrica Sur');
    await save();
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ manufacturingOrganizationId: 'f2' }));
  });

  it('takes the only factory, also when the copied project had another one', async () => {
    const load = async () => [norte];
    const { onSubmit, save } = renderMeta(load, { factory: 'gone' });
    expect(await screen.findByText('Fábrica Norte')).toBeTruthy();
    await save();
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ manufacturingOrganizationId: 'f1' }));
  });

  it('explains that there is no factory and does not create the project', async () => {
    const load = async () => [];
    const { onSubmit, save } = renderMeta(load);
    await screen.findByTestId('project-manufacturer-only');
    await save();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('leaves the decision to the server when the list cannot be read', async () => {
    const load = vi.fn(async () => {
      throw new Error('offline');
    });
    const { onSubmit, save } = renderMeta(load);
    await waitFor(() => expect(load).toHaveBeenCalled());
    await save();
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('shows nothing to a factory nor when editing', async () => {
    const load = vi.fn(async () => [norte, sur]);
    renderMeta(load, { editingId: 'p1' });
    expect(load).not.toHaveBeenCalled();
    expect(screen.queryByText('Fábrica')).toBeNull();
  });

  it('also chooses when starting from a template', async () => {
    const onConfirm = vi.fn();
    const load = async () => [norte, sur];
    const template = { id: 't1', name: 'Base', currency: 'MXN', marginFactor: 1.3, laborFixedCost: 0, items: [] } as unknown as ProjectTemplate;
    render(
      <ProjectTemplatePickerModal
        open
        templates={[template]}
        customers={customers}
        workshopSettings={null}
        onClose={vi.fn()}
        onConfirm={onConfirm}
        loadManufacturers={load}
      />,
    );
    await userEvent.click(screen.getByTestId('template-pick-t1'));
    await userEvent.selectOptions(screen.getByLabelText('Cliente'), 'c1');
    await userEvent.selectOptions(await screen.findByLabelText('Fábrica'), 'f1');
    await userEvent.click(screen.getByRole('button', { name: 'Crear cotización' }));
    expect(onConfirm.mock.calls[0]?.[0].draft.manufacturingOrganizationId).toBe('f1');
  });
});
