import { useEffect, useLayoutEffect, useMemo } from 'react';
import { useTexture } from '@react-three/drei';
import { RepeatWrapping, SRGBColorSpace, type Texture } from 'three';

/** Ajustes iguales para todos los usos: base y clones comparten textura GPU. */
function configureShared(map: Texture): void {
  if (map.wrapS === RepeatWrapping && map.colorSpace === SRGBColorSpace) return;
  map.wrapS = RepeatWrapping;
  map.wrapT = RepeatWrapping;
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = 4;
  map.needsUpdate = true;
}

/**
 * Foto de catálogo con su propia escala de repetición (#1851).
 *
 * `useTexture` cachea por URL: escribir `repeat` en esa textura cambia la veta
 * de todos los materiales que usan la misma foto. Cada uso recibe un clon, que
 * comparte la imagen y se libera al desmontar.
 */
export function useRepeatedTexture(url: string, u: number, v: number): Texture {
  const base = useTexture(url);
  const map = useMemo(() => {
    configureShared(base);
    return base.clone();
  }, [base]);
  useLayoutEffect(() => {
    // Sin `needsUpdate`: la escala es un uniform, no vuelve a subir la imagen.
    map.repeat.set(u, v);
  }, [map, u, v]);
  useEffect(() => () => map.dispose(), [map]);
  return map;
}
