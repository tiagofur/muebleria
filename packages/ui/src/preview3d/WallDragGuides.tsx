import { useMemo, type ReactNode } from 'react';
import { Html } from '@react-three/drei';
import * as THREE from 'three';
import { planBoxForModule, resolveDragGuide } from './dragGuides';
import type { FurnitureScene3DProps, FurnitureSceneModule } from './FurnitureScene3D';

/**
 * F143 — guía temporal de distancia durante el drag de un mueble: gap al
 * vecino o extremo de muro más cercano. Cálculo puro en dragGuides.ts; este
 * componente sólo dibuja la línea + etiqueta. Nada se persiste.
 */
export function WallDragGuides({
  modules,
  draggedKey,
  wallDragByKey,
}: {
  readonly modules: readonly FurnitureSceneModule[];
  readonly draggedKey: string;
  readonly wallDragByKey?: FurnitureScene3DProps['wallDragByKey'];
}): ReactNode | null {
  const guide = useMemo(() => {
    const dragged = modules.find((m) => m.key === draggedKey);
    if (!dragged) return null;
    const peers = modules
      .filter((m) => m.key !== draggedKey)
      .map((m) => planBoxForModule(m));
    const frame = wallDragByKey?.[draggedKey];
    if (frame) {
      // Extremos del muro como pares sintéticos de ancho cero.
      const a = ((frame.angleDeg % 360) + 360) % 360;
      const dirX = a > 45 && a < 135 ? 0 : a >= 135 && a <= 225 ? -1 : a > 225 && a < 315 ? 0 : 1;
      const dirY = a > 45 && a < 135 ? 1 : a >= 135 && a <= 225 ? 0 : a > 225 && a < 315 ? -1 : 0;
      for (const t of [0, frame.lengthMm]) {
        const x = frame.originXMm + dirX * t;
        const y = frame.originYMm + dirY * t;
        peers.push({
          minX: x,
          maxX: x,
          minY: y - 600,
          maxY: y + 600,
        });
      }
    }
    return resolveDragGuide(planBoxForModule(dragged), peers);
  }, [modules, draggedKey, wallDragByKey]);

  const lineObject = useMemo(() => {
    if (!guide) return null;
    const geometry =
      guide.kind === 'x'
        ? new THREE.BufferGeometry().setFromPoints([
            new THREE.Vector3(guide.fromX, 30, guide.atY),
            new THREE.Vector3(guide.toX, 30, guide.atY),
          ])
        : new THREE.BufferGeometry().setFromPoints([
            new THREE.Vector3(guide.atX, 30, guide.fromY),
            new THREE.Vector3(guide.atX, 30, guide.toY),
          ]);
    const material = new THREE.LineBasicMaterial({
      color: 0xf5c542,
      transparent: true,
      opacity: 0.9,
    });
    return new THREE.Line(geometry, material);
  }, [guide]);

  if (!guide || !lineObject) return null;
  const mid =
    guide.kind === 'x'
      ? ([guide.fromX + (guide.toX - guide.fromX) / 2, 40, guide.atY] as const)
      : ([guide.atX, 40, guide.fromY + (guide.toY - guide.fromY) / 2] as const);
  return (
    <group>
      <primitive object={lineObject} />
      <Html position={mid} center zIndexRange={[10, 0]}>
        <span className="module-scene-3d__drag-guide-label">
          {guide.gapMm} mm
        </span>
      </Html>
    </group>
  );
}
