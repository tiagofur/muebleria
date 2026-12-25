/**
 * @vitest-environment jsdom
 * #1851 — recursos de GPU de Proyectar: se liberan y no se pisan entre sí.
 */
import { cleanup, renderHook } from '@testing-library/react';
import { StrictMode } from 'react';
import { RepeatWrapping, SRGBColorSpace, Texture, type Material } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DragGuide } from './dragGuides';

const cached = vi.hoisted(() => ({ byUrl: new Map<string, unknown>() }));
// Igual que drei: una única textura por URL.
vi.mock('@react-three/drei', () => ({
  Html: () => null,
  useTexture: (url: string) => cached.byUrl.get(url),
}));

import { useDragGuideLine } from './WallDragGuides';
import { useRepeatedTexture } from './useRepeatedTexture';

afterEach(() => {
  cleanup();
  cached.byUrl.clear();
});

const guide = (toX: number): DragGuide => ({ kind: 'x', fromX: 0, toX, atY: 10, gapMm: toX });

describe('guías de arrastre', () => {
  it('libera cada geometría al moverse y el material al terminar', () => {
    const { result, rerender, unmount } = renderHook(
      ({ g }: { g: DragGuide | null }) => useDragGuideLine(g),
      { initialProps: { g: guide(1) as DragGuide | null } },
    );
    const material = result.current!.material as Material;
    const materialGone = vi.fn();
    material.addEventListener('dispose', materialGone);

    const freed: ReturnType<typeof vi.fn>[] = [];
    const watch = () => {
      const spy = vi.fn();
      result.current!.geometry.addEventListener('dispose', spy);
      freed.push(spy);
    };
    watch();
    for (let x = 2; x <= 20; x++) {
      rerender({ g: guide(x) });
      expect(result.current!.material).toBe(material);
      watch();
    }
    expect(freed.slice(0, -1).every((s) => s.mock.calls.length === 1)).toBe(true);
    expect(freed.at(-1)).not.toHaveBeenCalled();

    rerender({ g: null });
    expect(result.current).toBeNull();
    expect(freed.at(-1)).toHaveBeenCalledOnce();
    expect(materialGone).not.toHaveBeenCalled();

    unmount();
    expect(materialGone).toHaveBeenCalledOnce();
  });
});

describe('fotos de catálogo compartidas', () => {
  it('cada material conserva su escala y comparte la imagen', () => {
    const base = new Texture();
    cached.byUrl.set('roble.png', base);
    const a = renderHook(() => useRepeatedTexture('roble.png', 1, 2)).result.current;
    const b = renderHook(() => useRepeatedTexture('roble.png', 3, 4)).result.current;

    expect(a.repeat.toArray()).toEqual([1, 2]);
    expect(b.repeat.toArray()).toEqual([3, 4]);
    expect(base.repeat.toArray()).toEqual([1, 1]);
    expect(a.source).toBe(base.source);
    expect(b.source).toBe(base.source);
    for (const t of [base, a, b]) {
      expect([t.wrapS, t.wrapT, t.colorSpace, t.anisotropy]).toEqual([
        RepeatWrapping, RepeatWrapping, SRGBColorSpace, 4,
      ]);
    }
  });

  it('cambiar la medida ajusta la escala sin crear ni volver a subir la textura', () => {
    cached.byUrl.set('roble.png', new Texture());
    const { result, rerender } = renderHook(({ u }) => useRepeatedTexture('roble.png', u, 1), {
      initialProps: { u: 1 },
    });
    const first = result.current;
    const version = first.version;
    rerender({ u: 5 });
    expect(result.current).toBe(first);
    expect(first.repeat.x).toBe(5);
    expect(first.version).toBe(version);
  });

  it('libera su clon, no la textura compartida, al cambiar de foto y al desmontar', () => {
    const roble = new Texture();
    cached.byUrl.set('roble.png', roble);
    cached.byUrl.set('nogal.png', new Texture());
    const shared = vi.fn();
    roble.addEventListener('dispose', shared);
    const { result, rerender, unmount } = renderHook(
      ({ url }) => useRepeatedTexture(url, 1, 1),
      { initialProps: { url: 'roble.png' } },
    );
    const first = vi.fn();
    result.current.addEventListener('dispose', first);
    rerender({ url: 'nogal.png' });
    expect(first).toHaveBeenCalledOnce();
    const second = vi.fn();
    result.current.addEventListener('dispose', second);
    unmount();
    expect(second).toHaveBeenCalledOnce();
    expect(shared).not.toHaveBeenCalled();
  });

  it('funciona con el doble montaje de StrictMode', () => {
    cached.byUrl.set('roble.png', new Texture());
    const { result } = renderHook(() => useRepeatedTexture('roble.png', 2, 3), {
      wrapper: StrictMode,
    });
    expect(result.current.repeat.toArray()).toEqual([2, 3]);
    expect(result.current.version).toBeGreaterThan(0);
  });
});
