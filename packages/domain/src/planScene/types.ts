/**
 * #1666 PS-3 (ADR-0011) — the slice of the generated `PlanScene` DTO
 * (`@granete/storage`, OpenAPI) the plan domain reads. Structural and
 * read-only: the generated type is assignable to it (pinned by a type test in
 * packages/storage), so no DTO is redefined by hand here.
 */
export type PlanPoint = ReadonlyArray<number>;

export interface PlanSceneWallInput {
  readonly wallId: string;
  readonly start: PlanPoint;
  readonly end: PlanPoint;
  readonly thicknessMm: number;
  readonly heightMm: number;
  readonly faceSide: 'left' | 'right';
}

export interface PlanSceneOpeningInput {
  readonly openingId: string;
  readonly wallId: string;
  readonly kind: 'window' | 'door' | 'pass';
  readonly offsetMm: number;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly sillMm: number;
}

export interface PlanSceneUtilityInput {
  readonly utilityId: string;
  readonly kind: string;
  readonly wallId?: string | null;
  readonly offsetMm?: number | null;
  readonly positionMm?: PlanPoint | null;
  readonly heightMm: number;
  readonly label: string;
}

export interface PlanSceneSpaceInput {
  readonly spaceId: string;
  readonly name: string;
  readonly walls: readonly PlanSceneWallInput[];
  readonly openings: readonly PlanSceneOpeningInput[];
  readonly utilities: readonly PlanSceneUtilityInput[];
}

/** #1671 PS-8 — one front leaf on the unit's front face, as the server resolves it. */
export interface PlanSceneFrontInput {
  readonly frontId: string;
  readonly kind: 'door_left' | 'door_right' | 'door' | 'drawer' | 'flap';
  /** Along the width, from the unit origin. */
  readonly fromMm: number;
  readonly toMm: number;
  /** From the unit's bottom. */
  readonly bottomMm: number;
  readonly topMm: number;
}

export interface PlanSceneFootprintInput {
  readonly furnitureInstanceId: string;
  readonly commercialCode: string;
  readonly label: string;
  readonly spaceId: string;
  readonly wallId?: string | null;
  readonly placement: 'wall' | 'free';
  readonly footprintMm: { readonly widthMm: number; readonly depthMm: number; readonly heightMm: number };
  readonly transform: { readonly translationMm: PlanPoint; readonly yawDeg: number };
  readonly elevation: 'floor' | 'wall' | 'tall';
  readonly plinthMm?: number | null;
  readonly fronts?: readonly PlanSceneFrontInput[];
}

export interface PlanSceneInput {
  readonly isDraft: boolean;
  readonly designRevisionId?: string | null;
  readonly roomGeometry: {
    readonly spaces: readonly PlanSceneSpaceInput[];
    /** Measure confidence and capture moment (#1664), printed on the title block (#1673). */
    readonly provenance?: { readonly source?: string; readonly measureIntent: string; readonly capturedAt?: string };
  };
  readonly furniture: readonly PlanSceneFootprintInput[];
}

/** The four moments a plan sheet serves (ADR-0011). */
export type PlanVariant = 'sales' | 'engineering' | 'production' | 'installation';
