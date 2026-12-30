import { Component, Suspense, type ReactNode } from 'react';
import { Environment } from '@react-three/drei';
import type { SceneLightingMode } from './sceneLighting';

/**
 * Environment maps served by Granete itself. drei's `preset` downloads them
 * from a third-party host, and a failed download took the whole 3D view down
 * (#1960).
 */
const WAREHOUSE_HDR = new URL('./environments/empty_warehouse_01_1k.hdr', import.meta.url).href;
const STUDIO_HDR = new URL('./environments/studio_small_03_1k.hdr', import.meta.url).href;

export function environmentMapUrl(mode: SceneLightingMode): string {
  return mode === 'catalog' ? STUDIO_HDR : WAREHOUSE_HDR;
}

/** The map only adds reflections: without it the furniture still renders. */
export class OptionalEnvironment extends Component<
  { readonly children: ReactNode },
  { readonly failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: Error): void {
    console.warn('[preview3d] environment map unavailable', error.message);
  }

  override render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

export function SceneEnvironment({
  mode,
  intensity,
}: {
  readonly mode: SceneLightingMode;
  readonly intensity: number;
}): ReactNode {
  return (
    <OptionalEnvironment key={mode}>
      <Suspense fallback={null}>
        <Environment files={environmentMapUrl(mode)} environmentIntensity={intensity} />
      </Suspense>
    </OptionalEnvironment>
  );
}
