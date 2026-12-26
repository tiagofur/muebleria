import { describe, expect, it } from 'vitest';
import { eulerXyzMatrix, kitPartDoorPlacement, type Hardware } from '@granete/domain';
import {
  kitPieceFurnitureDeltaX,
  kitPieceWorkshopDeltaToBoardLocal,
  kitPlateDeclaredPanelLocalX,
  kitPlatePanelLocalX,
  kitPlateWorldTargetX,
  resolveModuleHardwarePlacements,
} from './project3dPreview';
import parityFixture from '../../../../contracts/fixtures/kitPlateFaceParity.contract.json';

// #1592 — paridad TS↔Go de la placa fija (kit child body) de una bisagra de
// puerta: la placa se monta sobre la cara interior del costado del lado de
// la bisagra. El Go emite el absolute X (resolveHardwareOrKitToWorld); el TS
// compone el panel-local que la escena convierte al mismo world X a través
// del grupo volteado de la puerta (rotateY 180).
describe('kitPlateFaceParity (#1592)', () => {
  it.each(parityFixture.cases.map((c) => [c.id, c] as const))(
    '%s: la placa aterriza en la cara interior del costado',
    (_id, c) => {
      const world = kitPlateWorldTargetX(
        c.placementLocalXMm,
        c.board.widthMm,
        c.furnitureWidthMm,
        c.sideThicknessMm,
      );
      expect(world).toBeCloseTo(c.expectedWorldX, 6);

      const panelLocal = kitPlatePanelLocalX(c.board.x, c.board.widthMm, world);
      expect(panelLocal).toBeCloseTo(c.expectedPanelLocalX, 6);
    },
  );

  it('el branch de lado discrimina por la mitad del placement en el marco local', () => {
    // Mitad world-max (local pequeño) → cara interior del costado W − tSide.
    expect(kitPlateWorldTargetX(20.5, 397, 800, 15)).toBe(785);
    // Mitad world-min (local grande, receta PW−20.5 resuelta) → tSide.
    expect(kitPlateWorldTargetX(377, 397, 800, 15)).toBe(15);
    // Frontera exacta w/2 cae del lado world-max (determinístico, misma
    // dirección que el shift histórico).
    expect(kitPlateWorldTargetX(198.5, 397, 800, 15)).toBe(785);
  });
});

// #1719 — paridad TS↔Go de la pieza fija que DECLARA su ancla (etiqueta
// pos:<ref>:<x>:<y>:<z> del editor de piezas, #1702/#1715). Mismos casos que
// TestKitPlateDeclaredParityFixture (Go). El preview monta el herraje en el
// marco local del tablero: X = panel-local del marco volteado y los deltas
// Y/Z (marco del mueble) pasan a local con la inversa de la rotación.
describe('kitPlateFaceParity declarada (#1719)', () => {
  const g = parityFixture.declaredGeometry;

  /** Delta local del tablero → marco del mueble (render = M·local, workshop = swap Y/Z). */
  const localDeltaToWorkshop = (d: readonly [number, number, number]) => {
    const m = eulerXyzMatrix(g.boardRotation.rotateX, g.boardRotation.rotateY, g.boardRotation.rotateZ);
    const r = [
      m[0]! * d[0] + m[1]! * d[1] + m[2]! * d[2],
      m[3]! * d[0] + m[4]! * d[1] + m[5]! * d[2],
      m[6]! * d[0] + m[7]! * d[1] + m[8]! * d[2],
    ];
    return { width: r[0]!, depth: r[2]!, height: r[1]! };
  };

  type DoorCase = {
    readonly id: string;
    readonly label?: string;
    readonly pieces?: Hardware['pieces'];
    readonly board: { readonly x: number; readonly widthMm: number };
    readonly placementLocalXMm: number;
    readonly xFormula?: string;
  };
  type FixedCase = DoorCase & { readonly expectedWorldX: number; readonly expectedDepthDeltaMm: number; readonly expectedHeightDeltaMm: number };
  type MovingCase = DoorCase & { readonly expectedWidthDeltaMm: number; readonly expectedDepthDeltaMm: number; readonly expectedHeightDeltaMm: number };
  const fixedCases = [...parityFixture.declaredCases, ...parityFixture.piecesCases] as unknown as readonly FixedCase[];
  const movingCases = parityFixture.movingCases as unknown as readonly MovingCase[];
  const declarationOf = (c: DoorCase) =>
    kitPartDoorPlacement(
      { pieces: c.pieces, designParts: [{ label: c.label }] },
      c.placementLocalXMm <= c.board.widthMm / 2,
    );

  it.each(fixedCases.map((c) => [c.id, c] as const))(
    '%s: X del lado declarado y deltas Y/Z verbatim',
    (_id, c) => {
      const declared = declarationOf(c);
      expect(declared).not.toBeNull();
      const panelLocal = kitPlateDeclaredPanelLocalX(
        declared!,
        c.placementLocalXMm,
        c.board.x,
        c.board.widthMm,
        g.furnitureWidthMm,
        g.sideThicknessMm,
      );
      expect(c.board.x + c.board.widthMm - panelLocal).toBeCloseTo(c.expectedWorldX, 6);

      const local = kitPieceWorkshopDeltaToBoardLocal(
        declared!.yOffsetMm,
        declared!.zOffsetMm,
        g.boardRotation,
      );
      const back = localDeltaToWorkshop(local);
      expect(back.depth).toBeCloseTo(c.expectedDepthDeltaMm, 6);
      expect(back.height).toBeCloseTo(c.expectedHeightDeltaMm, 6);
    },
  );

  it.each(movingCases.map((c) => [c.id, c] as const))(
    'móvil %s: corre desde su punto de montaje',
    (_id, c) => {
      const declared = declarationOf(c)!;
      const back = localDeltaToWorkshop(
        kitPieceWorkshopDeltaToBoardLocal(
          declared.yOffsetMm,
          declared.zOffsetMm,
          g.boardRotation,
          kitPieceFurnitureDeltaX(declared, c.placementLocalXMm <= c.board.widthMm / 2),
        ),
      );
      expect(back.width).toBeCloseTo(c.expectedWidthDeltaMm, 6);
      expect(back.depth).toBeCloseTo(c.expectedDepthDeltaMm, 6);
      expect(back.height).toBeCloseTo(c.expectedHeightDeltaMm, 6);
    },
  );

  // Extremo a extremo por resolveModuleHardwarePlacements: la base del kit QA
  // (dueño: pos:hinge:0:-37:0) en ambas manos — costado correcto y 37 mm
  // hacia atrás del plano de la puerta respecto a la misma pieza sin etiqueta.
  const parentId = 'hw-bis-qa1031';
  const catalog = (copaLabel?: string): Hardware[] =>
    [
      { id: parentId, code: 'HER-BIS-QA1031', name: 'Bisagra QA' },
      {
        id: 'hw-brazo',
        code: 'HER-BIS-QA1031-BRAZO',
        name: 'Bisagra QA — Brazo (móvil)',
        kitHardwareId: parentId,
        designParts: [{ componentName: 'BRAZO', actorMembership: 'actor:door' }],
      },
      {
        id: 'hw-copa',
        code: 'HER-BIS-QA1031-COPA',
        name: 'Bisagra QA — Copa (fija al mueble)',
        kitHardwareId: parentId,
        designParts: [
          { componentName: 'COPA', actorMembership: 'body', ...(copaLabel ? { label: copaLabel } : {}) },
        ],
      },
    ].map((h) => ({ ...h, unit: 'piece', costPerUnit: 0, active: true, previewShape: 'hinge', previewSizeMm: 35 })) as unknown as Hardware[];

  const copaFor = (
    doorX: number,
    xFormula: string | undefined,
    copaLabel?: string,
    patch: Readonly<Record<string, Partial<Hardware>>> = {},
    placement = 'puerta',
  ) => {
    const door = {
      id: 'mod-comp-door-copy-0',
      componentPlacement: placement,
      optionRole: 'FRENTE',
      widthMm: 397,
      thicknessMm: 18,
      lengthMm: 716,
      x: doorX,
      y: 320,
      z: 2,
      rotateX: 90,
      rotateY: 180,
      rotateZ: 0,
    };
    const side = { id: 'mod-comp-side-copy-0', componentPlacement: 'lateral_izquierdo', widthMm: 320, thicknessMm: 15, lengthMm: 720 };
    const module = {
      structureId: 'st',
      widthMm: 800,
      components: [
        {
          componentId: 'comp-door',
          quantity: 1,
          overrides: {
            hardwarePlacements: [
              {
                hardwareId: parentId,
                anchorFace: 'back',
                rotationDeg: { y: 180 },
                relativePosition: { xMm: 20.5, yMm: 90, ...(xFormula ? { xFormula } : {}) },
              },
            ],
          },
        },
      ],
    } as unknown as Parameters<typeof resolveModuleHardwarePlacements>[0];
    const rows = resolveModuleHardwarePlacements(
      module,
      [door, side] as unknown as Parameters<typeof resolveModuleHardwarePlacements>[1],
      catalog(copaLabel).map((h) => ({ ...h, ...patch[h.id] })),
    );
    const copa = rows.find((r) => r.hardwareId === 'hw-copa');
    expect(copa).toBeDefined();
    return { copa: copa!, brazo: rows.find((r) => r.hardwareId === 'hw-brazo')!, door };
  };

  it.each([
    ['derecha', 402, undefined, 785],
    ['izquierda', 2, 'PW-20.5', 15],
  ] as const)('puerta %s: la base va al costado de bisagra y 37 mm atrás', (_hand, doorX, xFormula, worldX) => {
    const { copa, door } = copaFor(doorX, xFormula, 'pos:hinge:0:-37:0');
    const { copa: base } = copaFor(doorX, xFormula);
    expect(door.x + door.widthMm - copa.localPosition[0]).toBeCloseTo(worldX, 6);
    const d = [0, 1, 2].map((i) => copa.localPosition[i]! - base.localPosition[i]!) as [number, number, number];
    const back = localDeltaToWorkshop(d);
    expect(back.depth).toBeCloseTo(-37, 6);
    expect(back.height).toBeCloseTo(0, 6);
  });

  it('0/0/0 no desplaza nada (sin defaults ocultos)', () => {
    const { copa } = copaFor(402, undefined, 'pos:hinge:0:0:0');
    const { copa: base } = copaFor(402, undefined);
    expect(copa.localPosition).toEqual(base.localPosition);
  });

  const offset = (anchor: 'left' | 'right', x: number, y: number, z: number) => ({ anchor, offsetMm: { x, y, z } });
  const deltaOf = (a: { localPosition: readonly number[] }, b: { localPosition: readonly number[] }) =>
    localDeltaToWorkshop([0, 1, 2].map((i) => a.localPosition[i]! - b.localPosition[i]!) as [number, number, number]);

  it.each([
    ['derecha', 402, undefined, 777, -30],
    ['izquierda', 2, 'PW-20.5', 20, -37],
  ] as const)('puerta %s: manda la pieza del lado de la bisagra (#1702)', (_hand, doorX, xFormula, worldX, depth) => {
    const pieces = [offset('left', 5, -37, 0), offset('right', 8, -30, 0)];
    const { copa, door } = copaFor(doorX, xFormula, 'pos:min:0:0:0', { 'hw-copa': { pieces } });
    const { copa: base } = copaFor(doorX, xFormula);
    expect(door.x + door.widthMm - copa.localPosition[0]).toBeCloseTo(worldX, 6);
    expect(deltaOf(copa, base).depth).toBeCloseTo(depth, 6);
  });

  it('el brazo móvil corre desde su montaje en la puerta, y no en un frente de cajón (#1702)', () => {
    const patch = {
      'hw-brazo': { designParts: [{ componentName: 'BRAZO', actorMembership: 'actor:door', label: 'pos:min:6:-37:5' }] },
    } as unknown as Readonly<Record<string, Partial<Hardware>>>;
    const moved = deltaOf(copaFor(402, undefined, undefined, patch).brazo, copaFor(402, undefined).brazo);
    expect(moved.width).toBeCloseTo(6, 6);
    expect(moved.depth).toBeCloseTo(-37, 6);
    expect(moved.height).toBeCloseTo(5, 6);
    expect(copaFor(402, undefined, undefined, patch, 'frente_cajon').brazo.localPosition).toEqual(
      copaFor(402, undefined, undefined, {}, 'frente_cajon').brazo.localPosition,
    );
  });
});
