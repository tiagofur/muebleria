import { describe, expect, it } from 'vitest';
import { defaultPoseForPlacement } from './spatialPlacement';

const dims = { PW: 600, PH: 720, PD: 560, T: 18 };

describe('defaultPoseForPlacement (min-corner anchors)', () => {
  it('places base and superior at back-left min corner (y=0)', () => {
    expect(defaultPoseForPlacement('base', dims, 0, 1)).toMatchObject({
      x: 18,
      y: 0,
      z: 0,
      rotateY: 90,
    });
    expect(defaultPoseForPlacement('superior', dims, 0, 1)).toMatchObject({
      x: 18,
      y: 0,
      z: 702,
      rotateY: 90,
    });
  });

  it('spreads laterals by copy index when quantity > 1', () => {
    const left0 = defaultPoseForPlacement('lateral_izquierdo', dims, 0, 2);
    const left1 = defaultPoseForPlacement('lateral_izquierdo', dims, 1, 2);
    expect(left0.x).toBe(0);
    expect(left0.rotateX).toBe(90);
    expect(left0.rotateY).toBe(180);
    expect(left0.rotateZ).toBe(90);
    expect(left1.x).toBe(582);

    const right0 = defaultPoseForPlacement('lateral_derecho', dims, 0, 2);
    const right1 = defaultPoseForPlacement('lateral_derecho', dims, 1, 2);
    expect(right0.x).toBe(582);
    expect(right1.x).toBe(0);
  });

  it('anchors single right lateral min corner at PW - T', () => {
    const right = defaultPoseForPlacement('lateral_derecho', dims, 0, 1);
    expect(right.x).toBe(582);
  });

  it('puts door min corner at front-left (x=2, y=PD) with [90,180,0]', () => {
    const door = defaultPoseForPlacement('puerta', dims, 0, 1);
    expect(door.x).toBe(2);
    expect(door.y).toBe(560);
    expect(door.z).toBe(2);
    expect(door.rotateX).toBe(90);
    expect(door.rotateY).toBe(180);
    expect(door.rotateZ).toBe(0);
  });

  it('#1806: centers the door in the face — PW-3 leaves 1.5 on each side, PW-4 leaves 2', () => {
    const d3 = defaultPoseForPlacement('puerta', { PW: 400, PH: 720, PD: 320, T: 15 }, 0, 1, { widthMm: 397, lengthMm: 717 });
    expect([d3.x, d3.y, d3.z]).toEqual([1.5, 320, 1.5]);
    const d4 = defaultPoseForPlacement('puerta', dims, 0, 1, { widthMm: dims.PW - 4, lengthMm: dims.PH - 4 });
    expect([d4.x, d4.z]).toEqual([2, 2]);
    // A door as big as the face (or no size known) keeps the legacy 2 mm.
    const full = defaultPoseForPlacement('puerta', dims, 0, 1, { widthMm: dims.PW, lengthMm: dims.PH });
    expect([full.x, full.z]).toEqual([2, 2]);
    // Drawer fronts keep their legacy pose.
    const front = defaultPoseForPlacement('frente_cajon', dims, 0, 1, { widthMm: dims.PW - 3, lengthMm: 200 });
    expect([front.x, front.z]).toEqual([2, 2]);
  });

  it('anchors trasera/frontal on the LEFT edge (min X)', () => {
    const back = defaultPoseForPlacement('trasera', dims, 0, 1);
    expect(back).toMatchObject({
      x: 18,
      y: 0,
      z: 18,
      rotateX: 90,
      rotateY: 180,
    });
    const front = defaultPoseForPlacement('frontal', dims, 0, 1);
    expect(front).toMatchObject({
      x: 18,
      y: 542,
      rotateX: 90,
      rotateY: 180,
    });
  });
});
