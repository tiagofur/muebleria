import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { FurniturePreviewItem, FurniturePreviewItemRequest } from '@granete/storage';
import { furniturePreviewKey, type FurniturePreviewLookup } from './furniturePreview';

/** Asks the server for previews; answers ride in request order. */
export type FurniturePreviewSource = (
  items: readonly FurniturePreviewItemRequest[],
  signal: AbortSignal,
) => Promise<readonly FurniturePreviewItem[]>;

/** Server limit per request. */
const MAX_PER_REQUEST = 200;
const NOT_LOADED: FurniturePreviewItem = {
  error: 'No se pudo cargar la vista 3D. Cerrala y volvé a abrirla para intentar de nuevo.',
};

const FurniturePreviewSourceContext = createContext<FurniturePreviewSource | undefined>(undefined);

export function FurniturePreviewSourceProvider({ source, children }: {
  readonly source: FurniturePreviewSource | undefined;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <FurniturePreviewSourceContext.Provider value={source}>{children}</FurniturePreviewSourceContext.Provider>
  );
}

type Answers = ReadonlyMap<string, FurniturePreviewItem>;
const NO_ANSWERS: Answers = new Map();

/**
 * Loads the previews `requests` needs and keeps every answer while the view
 * is open, so changing one furniture never blanks the others. Asks nothing
 * for an empty list — a workshop with its own recipes never calls the server.
 */
export function useFurniturePreviews(requests: readonly FurniturePreviewItemRequest[]): FurniturePreviewLookup {
  const source = useContext(FurniturePreviewSourceContext);
  // Answers belong to one source (one session): another one starts empty.
  const [loaded, setLoaded] = useState<{ readonly source: FurniturePreviewSource | undefined; readonly answers: Answers }>(
    { source, answers: NO_ANSWERS },
  );
  const answers = loaded.source === source ? loaded.answers : NO_ANSWERS;
  const inFlight = useRef(new Set<string>());
  const controller = useRef<AbortController | null>(null);

  useEffect(() => {
    const pending = inFlight.current;
    return () => {
      controller.current?.abort();
      controller.current = null;
      pending.clear();
    };
  }, [source]);

  useEffect(() => {
    if (requests.length === 0) {
      // The view closed: opening it again reads the furniture of that moment.
      if (answers.size > 0) setLoaded({ source, answers: NO_ANSWERS });
      return;
    }
    const missing = new Map<string, FurniturePreviewItemRequest>();
    for (const request of requests) {
      const key = furniturePreviewKey(request);
      if (!answers.has(key) && !inFlight.current.has(key)) missing.set(key, request);
    }
    if (missing.size === 0) return;
    const merge = (entries: readonly (readonly [string, FurniturePreviewItem])[]) => {
      setLoaded((current) => ({
        source,
        answers: new Map([...(current.source === source ? current.answers : NO_ANSWERS), ...entries]),
      }));
    };
    const all = [...missing];
    controller.current ??= new AbortController();
    const { signal } = controller.current;
    if (!source) {
      merge(all.map(([key]) => [key, NOT_LOADED] as const));
      return;
    }
    for (let start = 0; start < all.length; start += MAX_PER_REQUEST) {
      const chunk = all.slice(start, start + MAX_PER_REQUEST);
      for (const [key] of chunk) inFlight.current.add(key);
      const settle = (items: readonly FurniturePreviewItem[]) => {
        if (signal.aborted) return;
        for (const [key] of chunk) inFlight.current.delete(key);
        merge(chunk.map(([key], i) => [key, items[i] ?? NOT_LOADED] as const));
      };
      source(chunk.map(([, request]) => request), signal).then(settle, () => settle([]));
    }
  }, [requests, answers, source]);

  return useMemo<FurniturePreviewLookup>(
    () => (request) => answers.get(furniturePreviewKey(request)),
    [answers],
  );
}
