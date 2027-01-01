// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GraneteApiError, type AuditTimeline as Page, type AuditTimelineEvent } from '@granete/storage';
import { AuditTimeline, type AuditTimelineProps } from './AuditTimeline';

function event(id: string, change: Partial<AuditTimelineEvent> = {}): AuditTimelineEvent {
  return {
    id, event_type: 'membership_suspended', category: 'team', known: true, attention: false, restricted: false,
    occurred_at: '2026-03-10T18:30:00Z', actor_kind: 'person', actor_name: 'Ana', actor_user_id: null,
    sentence: `Evento ${id}.`, details: [], ip: null, request_id: null, ...change,
  };
}

const page = (items: AuditTimelineEvent[], next_cursor: string | null = null): Page => ({ items, next_cursor });

function setup(load: AuditTimelineProps['load'], exportFile: AuditTimelineProps['exportFile'] = vi.fn()) {
  return render(
    <AuditTimeline scopeKey="a" load={load} exportFile={exportFile} people={[{ id: 'u1', name: 'Ana' }]} emptyDescription="Nada aún." />,
  );
}

describe('AuditTimeline', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('reads like a sentence and never shows codes', async () => {
    setup(async () => page([event('1', {
      sentence: 'Ana suspendió a Luis.', attention: true, ip: '10.0.0.1', request_id: 'request-461',
      details: [
        { key: 'reason', label: 'Motivo', value: 'Vacaciones', format: 'text' },
        { key: 'expires_at', label: 'Vence', value: '2026-03-11T18:30:00Z', format: 'datetime' },
      ],
    })]));
    const entry = (await screen.findByText('Ana suspendió a Luis.')).closest('li')!;
    expect(within(entry).getByText('Vacaciones')).toBeTruthy();
    expect(within(entry).getByText('Equipo')).toBeTruthy();
    expect(within(entry).getByText('Para revisar')).toBeTruthy();
    expect(within(entry).getByText('Código de seguimiento request-461')).toBeTruthy();
    expect(entry.textContent).not.toMatch(/membership_suspended|expires_at|T18:30/);
  });

  it('continues from the cursor and keeps the page when the next one fails', async () => {
    const load = vi.fn<AuditTimelineProps['load']>()
      .mockResolvedValueOnce(page([event('1')], 'c1'))
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(page([event('2')]));
    const user = userEvent.setup();
    setup(load);
    await user.click(await screen.findByRole('button', { name: 'Ver eventos anteriores' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/No se pudieron cargar más eventos/);
    expect(screen.getByText('Evento 1.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Ver eventos anteriores' }));
    expect(await screen.findByText('Evento 2.')).toBeTruthy();
    expect(screen.getByText('Evento 1.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Ver eventos anteriores' })).toBeNull();
    expect(load.mock.calls[2]![1]).toBe('c1');
  });

  it('filters whole local days and offers to clear an empty result', async () => {
    const load = vi.fn<AuditTimelineProps['load']>().mockResolvedValue(page([]));
    const user = userEvent.setup();
    setup(load);
    expect(await screen.findByText('Nada aún.')).toBeTruthy();
    await user.selectOptions(screen.getByLabelText('Área'), 'Ventas');
    await user.selectOptions(screen.getByLabelText('Persona'), 'Ana');
    await user.type(screen.getByLabelText('Desde'), '2026-03-10');
    await user.type(screen.getByLabelText('Hasta'), '2026-03-10');
    await waitFor(() => expect(load.mock.lastCall![0]).toEqual({
      category: 'sales', actorUserId: 'u1',
      from: new Date(2026, 2, 10).toISOString(), to: new Date(2026, 2, 11).toISOString(),
    }));
    await user.click(await screen.findByRole('button', { name: 'Quitar filtros' }));
    await waitFor(() => expect(load.mock.lastCall![0]).toEqual({}));
  });

  it('keeps to one relationship in every reading and in the file, without offering what repeats it', async () => {
    const load = vi.fn<AuditTimelineProps['load']>().mockResolvedValue(page([event('1', { category: 'organization', relationship_id: 'r1' })]));
    const exportFile = vi.fn<AuditTimelineProps['exportFile']>().mockRejectedValue(new TypeError('offline'));
    const user = userEvent.setup();
    render(<AuditTimeline scopeKey="a" relationshipId="r1" load={load} exportFile={exportFile} emptyDescription="Nada aún." />);
    await screen.findByText('Evento 1.');
    expect(screen.queryByLabelText('Área')).toBeNull();
    expect(screen.queryByRole('button', { name: /Esta relación entre talleres/ })).toBeNull();
    await user.type(screen.getByLabelText('Desde'), '2026-03-10');
    await waitFor(() => expect(load.mock.lastCall![0]).toEqual({ relationshipId: 'r1', from: new Date(2026, 2, 10).toISOString() }));
    expect(load.mock.calls.every(([filters]) => filters.relationshipId === 'r1')).toBe(true);
    await user.click(await screen.findByRole('button', { name: 'Exportar CSV' }));
    expect(exportFile.mock.lastCall![0].relationshipId).toBe('r1');
  });

  it('filters by what an event is about, without codes, and drops it with another origin', async () => {
    const load = vi.fn<AuditTimelineProps['load']>().mockResolvedValue(page([event('1', {
      resources: [{ type: 'project', id: 'obra-1', name: 'Casa Luna' }, { type: 'design', id: 'diseño-1', name: null }],
      relationship_id: 'relación-1', support_session_id: 'soporte-1',
    })]));
    const user = userEvent.setup();
    const view = setup(load);
    const entry = (await screen.findByText('Evento 1.')).closest('li')!;
    expect(entry.textContent).not.toMatch(/obra-1|diseño-1|relación-1|soporte-1/);

    await user.click(screen.getByRole('button', { name: 'Esta obra' }));
    await waitFor(() => expect(load.mock.lastCall![0]).toEqual({ resourceType: 'project', resourceId: 'obra-1' }));
    expect(screen.getByText('Obra: Casa Luna')).toBeTruthy();
    await screen.findByText('Evento 1.');
    expect(screen.queryByRole('button', { name: 'Esta obra' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Esta sesión de soporte' }));
    await user.click(await screen.findByRole('button', { name: 'Esta relación entre talleres' }));
    // Another resource replaces the first; the rest stays.
    await user.click(await screen.findByRole('button', { name: 'Este diseño' }));
    await waitFor(() => expect(load.mock.lastCall![0]).toEqual({
      resourceType: 'design', resourceId: 'diseño-1', relationshipId: 'relación-1', supportSessionId: 'soporte-1',
    }));
    await user.click(screen.getByRole('button', { name: 'Quitar filtro Un diseño' }));
    await waitFor(() => expect(load.mock.lastCall![0]).toEqual({ relationshipId: 'relación-1', supportSessionId: 'soporte-1' }));

    view.rerender(<AuditTimeline scopeKey="b" load={load} exportFile={vi.fn()} emptyDescription="Nada aún." />);
    await waitFor(() => expect(load.mock.lastCall![0]).toEqual({}));
  });

  it('exports JSON with the same filters', async () => {
    let saved: Blob | undefined;
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (blob: Blob) => { saved = blob; return 'blob:x'; }, revokeObjectURL: vi.fn() }));
    const exportFile = vi.fn<AuditTimelineProps['exportFile']>().mockResolvedValue({ file_name: 'a.json', events: [event('1')], row_count: 1 });
    const user = userEvent.setup();
    setup(async () => page([event('1')]), exportFile);
    await screen.findByText('Evento 1.');
    await user.selectOptions(screen.getByLabelText('Área'), 'Equipo');
    await screen.findByText('Evento 1.');
    await user.click(screen.getByRole('button', { name: 'Exportar JSON' }));
    await waitFor(() => expect(saved?.type).toBe('application/json'));
    expect(exportFile).toHaveBeenCalledWith({ category: 'team' }, 'json');
    expect(saved!.size).toBeGreaterThan(50);
  });

  it('ignores a slow answer of the previous origin', async () => {
    let answerOld: (value: Page) => void = () => undefined;
    const load = vi.fn<AuditTimelineProps['load']>()
      .mockImplementationOnce(() => new Promise((resolve) => { answerOld = resolve; }))
      .mockResolvedValueOnce(page([event('nuevo')]));
    const view = setup(load);
    view.rerender(<AuditTimeline scopeKey="b" load={load} exportFile={vi.fn()} emptyDescription="Nada aún." />);
    expect(await screen.findByText('Evento nuevo.')).toBeTruthy();
    answerOld(page([event('viejo')]));
    await Promise.resolve();
    expect(screen.queryByText('Evento viejo.')).toBeNull();
  });

  it.each(['another origin', 'unmounted'])('does not download an export asked from the previous origin (%s)', async (change) => {
    let answer: (file: { file_name: string; csv: string; row_count: number }) => void = () => undefined;
    const createUrl = vi.fn(() => 'blob:x');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: createUrl, revokeObjectURL: vi.fn() }));
    const load = async () => page([event('1')]);
    const user = userEvent.setup();
    const view = setup(load, () => new Promise((resolve) => { answer = resolve; }));
    await screen.findByText('Evento 1.');
    await user.click(screen.getByRole('button', { name: 'Exportar CSV' }));
    if (change === 'unmounted') view.unmount();
    else view.rerender(<AuditTimeline scopeKey="b" load={load} exportFile={vi.fn()} emptyDescription="Nada aún." />);
    answer({ file_name: 'a.csv', csv: 'x', row_count: 1 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(createUrl).not.toHaveBeenCalled();
  });

  it('explains why an export was refused', async () => {
    const refused = new GraneteApiError(422, {
      code: 'BAD_REQUEST', message: 'Hay más de 10000 eventos. Elegí un período más corto para exportar.',
      fieldErrors: {}, requestId: '', retryable: false, details: {},
    });
    const user = userEvent.setup();
    setup(async () => page([event('1')]), vi.fn().mockRejectedValue(refused));
    await screen.findByText('Evento 1.');
    await user.click(screen.getByRole('button', { name: 'Exportar CSV' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/período más corto/);
  });
});
