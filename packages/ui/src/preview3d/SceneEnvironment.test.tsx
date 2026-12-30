// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const environment = vi.hoisted(() => vi.fn());
vi.mock('@react-three/drei', () => ({ Environment: environment }));

import { SceneEnvironment, environmentMapUrl } from './SceneEnvironment';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('SceneEnvironment (#1960)', () => {
  it.each(['present', 'catalog'] as const)('la luz %s sale de un archivo de Granete', (mode) => {
    environment.mockImplementation(() => <i data-testid="map" />);
    render(<SceneEnvironment mode={mode} intensity={0.2} />);
    const props = environment.mock.lastCall![0];
    expect(props.preset).toBeUndefined();
    expect(props.files).toBe(environmentMapUrl(mode));
    expect(props.files).toMatch(/\/environments\/\w+\.hdr$/);
    expect(props.files).not.toMatch(/^https:/);
  });

  it('si el mapa no carga, el resto de la escena sigue', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    environment.mockImplementation(() => {
      throw new Error('Could not load');
    });
    render(
      <>
        <p>mueble</p>
        <SceneEnvironment mode="present" intensity={0.2} />
      </>,
    );
    expect(screen.getByText('mueble')).toBeTruthy();
    expect(warn).toHaveBeenCalled();
  });
});
