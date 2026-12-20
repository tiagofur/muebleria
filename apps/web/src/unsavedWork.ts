/**
 * #1847 W7 — the browser asks before leaving while a change has not reached
 * the server: a catalog write in flight, or a project edit queued, in flight
 * or left pending by a transport failure (W2). Closing the tab in that window
 * used to drop the change with no trace.
 */

let inFlightWrites = 0;
const probes = new Set<() => boolean>();

/** Count a write as unsaved until it settles (either way). */
export function trackUnsavedWrite<T>(write: Promise<T>): Promise<T> {
  inFlightWrites += 1;
  const settle = () => {
    inFlightWrites -= 1;
  };
  write.then(settle, settle);
  return write;
}

/** Register a source of unsaved work; returns the unregister function. */
export function registerUnsavedProbe(probe: () => boolean): () => void {
  probes.add(probe);
  return () => probes.delete(probe);
}

export function hasUnsavedWork(): boolean {
  if (inFlightWrites > 0) return true;
  for (const probe of probes) {
    try {
      if (probe()) return true;
    } catch {
      // A probe that cannot answer (no session yet) has nothing unsaved.
    }
  }
  return false;
}

/** Install the beforeunload prompt; returns the uninstall function. */
export function installUnloadGuard(target: Pick<Window, 'addEventListener' | 'removeEventListener'> = window): () => void {
  const onBeforeUnload = (event: BeforeUnloadEvent) => {
    if (!hasUnsavedWork()) return;
    event.preventDefault();
    // Older browsers only prompt when returnValue is set.
    event.returnValue = '';
  };
  target.addEventListener('beforeunload', onBeforeUnload);
  return () => target.removeEventListener('beforeunload', onBeforeUnload);
}

export function __resetUnsavedWorkForTests(): void {
  inFlightWrites = 0;
  probes.clear();
}
