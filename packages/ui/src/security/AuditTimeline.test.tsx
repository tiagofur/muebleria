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

function setup(load: AuditTimelineProps['load'], exportCsv: AuditTimelineProps['exportCsv'] = vi.fn()) {
  return render(
    <AuditTimeline scopeKey="a" load={load} exportCsv={exportCsv} people={[{ id: 'u1', name: 'Ana' }]} emptyDescription="Nada aún." />,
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

  it('ignores a slow answer of the previous origin', async () => {
    let answerOld: (value: Page) => void = () => undefined;
    const load = vi.fn<AuditTimelineProps['load']>()
      .mockImplementationOnce(() => new Promise((resolve) => { answerOld = resolve; }))
      .mockResolvedValueOnce(page([event('nuevo')]));
    const view = setup(load);
    view.rerender(<AuditTimeline scopeKey="b" load={load} exportCsv={vi.fn()} emptyDescription="Nada aún." />);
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
    else view.rerender(<AuditTimeline scopeKey="b" load={load} exportCsv={vi.fn()} emptyDescription="Nada aún." />);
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
