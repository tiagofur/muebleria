// @vitest-environment jsdom
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { FurniturePreviewItem, FurniturePreviewItemRequest } from '@granete/storage';
import { FurniturePreviewSourceProvider, useFurniturePreviews, type FurniturePreviewSource } from './furniturePreviewSource';

const ask = (id: string, choices: Record<string, string> = {}): FurniturePreviewItemRequest => ({
  furnitureDefinitionId: id, optionChoices: choices,
});
const answered = (id: string): FurniturePreviewItem => ({ error: `respuesta de ${id}` });

function setup(source: FurniturePreviewSource | undefined, initial: readonly FurniturePreviewItemRequest[]) {
  return renderHook(({ requests }) => useFurniturePreviews(requests), {
    initialProps: { requests: initial },
    wrapper: ({ children }: { children: ReactNode }) => (
      <FurniturePreviewSourceProvider source={source}>{children}</FurniturePreviewSourceProvider>
    ),
  });
}

describe('useFurniturePreviews (#454)', () => {
  it('pide sólo lo que falta y conserva lo que ya llegó', async () => {
    const source = vi.fn<FurniturePreviewSource>(async (items) => items.map((i) => answered(i.furnitureDefinitionId)));
    const a = ask('a', { x: '1', y: '2' });
    const view = setup(source, [a]);
    expect(view.result.current(a)).toBeUndefined();
    await waitFor(() => expect(view.result.current(a)).toEqual(answered('a')));

    const b = ask('b');
    view.rerender({ requests: [ask('a', { y: '2', x: '1' }), b] });
    expect(view.result.current(a)).toEqual(answered('a'));
    await waitFor(() => expect(view.result.current(b)).toEqual(answered('b')));
    expect(source.mock.calls.map(([items]) => items.map((i) => i.furnitureDefinitionId))).toEqual([['a'], ['b']]);
  });

  it('no pide nada para una lista vacía y al reabrir vuelve a leer', async () => {
    const source = vi.fn<FurniturePreviewSource>(async (items) => items.map((i) => answered(i.furnitureDefinitionId)));
    const view = setup(source, []);
    expect(source).not.toHaveBeenCalled();
    const a = ask('a');
    view.rerender({ requests: [a] });
    await waitFor(() => expect(view.result.current(a)).toBeDefined());
    view.rerender({ requests: [] });
    await waitFor(() => expect(view.result.current(a)).toBeUndefined());
    view.rerender({ requests: [a] });
    await waitFor(() => expect(view.result.current(a)).toBeDefined());
    expect(source).toHaveBeenCalledTimes(2);
  });

  it('parte los pedidos grandes y un fallo se dice, sin reintentar solo', async () => {
    const source = vi.fn<FurniturePreviewSource>(async (items) => {
      if (items.length < 200) throw new Error('sin red');
      return items.map((i) => answered(i.furnitureDefinitionId));
    });
    const requests = Array.from({ length: 201 }, (_, i) => ask(`m${i}`));
    const view = setup(source, requests);
    await waitFor(() => {
      expect(view.result.current(requests[0]!)).toEqual(answered('m0'));
      expect(view.result.current(requests[200]!)?.error).toMatch(/No se pudo cargar la vista 3D/);
    });
    expect(source).toHaveBeenCalledTimes(2);
  });

  it('sin sesión lo dice en vez de quedar cargando', async () => {
    const a = ask('a');
    const view = setup(undefined, [a]);
    await waitFor(() => expect(view.result.current(a)?.error).toBeTruthy());
  });
});
