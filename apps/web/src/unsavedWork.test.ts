import { afterEach, describe, expect, it } from 'vitest';
import {
  __resetUnsavedWorkForTests,
  hasUnsavedWork,
  installUnloadGuard,
  registerUnsavedProbe,
  trackUnsavedWrite,
} from './unsavedWork';

// #1847 W7 — leaving the page while a change has not reached the server asks
// first; with nothing pending it does not.

function fireBeforeUnload(target: EventTarget): Event {
  const event = new Event('beforeunload', { cancelable: true });
  target.dispatchEvent(event);
  return event;
}

afterEach(() => __resetUnsavedWorkForTests());

describe('unload guard (#1847 W7)', () => {
  it('asks while a save is in flight and stops once it settles', async () => {
    const target = new EventTarget() as unknown as Window;
    const uninstall = installUnloadGuard(target);
    let finish!: () => void;
    const write = trackUnsavedWrite(new Promise<void>((resolve) => { finish = resolve; }));

    expect(fireBeforeUnload(target).defaultPrevented).toBe(true);

    finish();
    await write;
    expect(fireBeforeUnload(target).defaultPrevented).toBe(false);
    uninstall();
  });

  it('a failed save also stops counting as in flight', async () => {
    await trackUnsavedWrite(Promise.reject(new Error('boom'))).catch(() => undefined);
    expect(hasUnsavedWork()).toBe(false);
  });

  it('asks while a probe reports pending project saves', () => {
    const target = new EventTarget() as unknown as Window;
    installUnloadGuard(target);
    let pending = true;
    registerUnsavedProbe(() => pending);
    expect(fireBeforeUnload(target).defaultPrevented).toBe(true);
    pending = false;
    expect(fireBeforeUnload(target).defaultPrevented).toBe(false);
  });

  it('does not ask with nothing pending', () => {
    const target = new EventTarget() as unknown as Window;
    installUnloadGuard(target);
    expect(fireBeforeUnload(target).defaultPrevented).toBe(false);
  });
});
