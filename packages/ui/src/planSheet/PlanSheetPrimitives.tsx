/**
 * #1667 PS-4 — SVG primitives of the plan sheet: Wall, Opening, Footprint,
 * DimensionChain, UtilityMarker and the HTML TitleBlock. They draw the
 * model `projectToPlan` returns (plan mm, y up) — no geometry is computed
 * here beyond placing marks. Shared by the screen and, later, the PDF (PS-10).
 */
import type { ReactNode } from 'react';
import type { DimensionChain as DomainDimensionChain, PlanDrawnFootprint, PlanDrawnOpening, PlanDrawnUtility, PlanDrawnWall } from '@granete/domain';
import { getCategoryTheme, getPlacementCategory } from '../projects/kitchenPlanHelpers';
import { elevationCopy, formatPlanNumber, openingCopy, utilityCopy } from './planSheetFormat';

type Pt = readonly [number, number];

/** Plan point → SVG point (y flipped). */
export const svgPoint = (p: Pt): [number, number] => [p[0], -p[1]];

/** Outward unit normal of a wall: away from the room face. */
function outwardNormal(wall: PlanDrawnWall): [number, number] {
  const dx = wall.end[0] - wall.start[0];
  const dy = wall.end[1] - wall.start[1];
  const length = Math.hypot(dx, dy) || 1;
  const [ux, uy] = [dx / length, dy / length];
  // Room on the left → outside on the right (and vice versa).
  return wall.faceSide === 'left' ? [uy, -ux] : [-uy, ux];
}

export function Wall({ wall }: { readonly wall: PlanDrawnWall }): ReactNode {
  const [nx, ny] = outwardNormal(wall);
  const t = wall.thicknessMm;
  const corners: Pt[] = [
    wall.start,
    wall.end,
    [wall.end[0] + nx * t, wall.end[1] + ny * t],
    [wall.start[0] + nx * t, wall.start[1] + ny * t],
  ];
  return (
    <polygon
      className="plan-sheet__wall"
      points={corners.map((c) => svgPoint(c).join(',')).join(' ')}
      data-testid={`plan-wall-${wall.wallId}`}
    />
  );
}

export function Opening({ opening, wall, fontMm }: { readonly opening: PlanDrawnOpening; readonly wall: PlanDrawnWall; readonly fontMm: number }): ReactNode {
  const [nx, ny] = outwardNormal(wall);
  const t = wall.thicknessMm;
  const [x1, y1] = svgPoint(opening.from);
  const [x2, y2] = svgPoint(opening.to);
  const [ox1, oy1] = svgPoint([opening.from[0] + nx * t, opening.from[1] + ny * t]);
  const [ox2, oy2] = svgPoint([opening.to[0] + nx * t, opening.to[1] + ny * t]);
  // The label sits just outside the wall, where furniture never covers it.
  const [mx, my] = svgPoint([
    (opening.from[0] + opening.to[0]) / 2 + nx * (t + fontMm * 0.6),
    (opening.from[1] + opening.to[1]) / 2 + ny * (t + fontMm * 0.6),
  ]);
  return (
    <g className={`plan-sheet__opening plan-sheet__opening--${opening.kind}`} data-testid={`plan-opening-${opening.openingId}`}>
      {/* The hole: the wall band is cleared with the canvas surface. */}
      <polygon className="plan-sheet__opening-hole" points={`${x1},${y1} ${x2},${y2} ${ox2},${oy2} ${ox1},${oy1}`} />
      {opening.kind === 'window' ? (
        <>
          <line className="plan-sheet__opening-line" x1={x1} y1={y1} x2={x2} y2={y2} />
          <line className="plan-sheet__opening-line" x1={ox1} y1={oy1} x2={ox2} y2={oy2} />
        </>
      ) : null}
      <text className="plan-sheet__opening-label" x={mx} y={my} fontSize={fontMm * 0.85} textAnchor="middle" dominantBaseline="middle">
        {openingCopy(opening.kind)}
      </text>
    </g>
  );
}

export function Footprint({
  footprint,
  fontMm,
  selected,
  highlighted,
  onSelect,
}: {
  readonly footprint: PlanDrawnFootprint;
  readonly fontMm: number;
  readonly selected: boolean;
  readonly highlighted: boolean;
  readonly onSelect?: (id: string) => void;
}): ReactNode {
  const theme = getCategoryTheme(
    getPlacementCategory({ isFree: footprint.placement === 'free', elevation: footprint.elevation === 'wall' ? 'wall' : 'floor', furnitureType: footprint.elevation === 'tall' ? 'alto' : undefined }),
  );
  const points = footprint.corners.map((c) => svgPoint(c));
  const cx = points.reduce((s, p) => s + p[0], 0) / points.length;
  const cy = points.reduce((s, p) => s + p[1], 0) / points.length;
  // The label fits inside the box: never wider than ~85% of the box's long
  // side nor taller than half its short side (≈0.6 em per character).
  const longSide = Math.max(footprint.widthMm, footprint.depthMm);
  const shortSide = Math.min(footprint.widthMm, footprint.depthMm);
  const labelMm = Math.min(fontMm, (longSide * 0.85) / (Math.max(footprint.label.length, 1) * 0.6), shortSide * 0.5);
  const className = ['plan-sheet__footprint', selected ? 'plan-sheet__footprint--selected' : '', highlighted ? 'plan-sheet__footprint--highlighted' : '']
    .filter(Boolean)
    .join(' ');
  return (
    <g
      className={className}
      data-testid={`plan-footprint-${footprint.furnitureInstanceId}`}
      data-selected={selected ? 'true' : undefined}
      data-elevation={footprint.elevation}
      onClick={onSelect ? () => onSelect(footprint.furnitureInstanceId) : undefined}
    >
      <title>{`${footprint.label} (${elevationCopy(footprint.elevation)}) · ${formatPlanNumber(footprint.widthMm)} × ${formatPlanNumber(footprint.depthMm)} mm`}</title>
      <polygon
        className="plan-sheet__footprint-box"
        points={points.map((p) => p.join(',')).join(' ')}
        fill={theme.fillColor}
        stroke={theme.strokeColor}
        strokeDasharray={theme.isDashed ? '6 4' : undefined}
      />
      <text className="plan-sheet__footprint-label" x={cx} y={cy + labelMm * 0.35} fontSize={labelMm} textAnchor="middle">
        {footprint.label}
      </text>
    </g>
  );
}

const CHAIN_GAP_MM = 260;

export function DimensionChain({
  chain,
  wall,
  ring,
  fontMm,
}: {
  readonly chain: DomainDimensionChain;
  readonly wall: PlanDrawnWall;
  /** 0 = the chain closest to the wall. */
  readonly ring: number;
  readonly fontMm: number;
}): ReactNode {
  const [nx, ny] = outwardNormal(wall);
  const dx = wall.end[0] - wall.start[0];
  const dy = wall.end[1] - wall.start[1];
  const length = Math.hypot(dx, dy) || 1;
  const [ux, uy] = [dx / length, dy / length];
  const offset = wall.thicknessMm + CHAIN_GAP_MM * (ring + 1);
  const at = (alongMm: number, out = offset): [number, number] =>
    svgPoint([wall.start[0] + ux * alongMm + nx * out, wall.start[1] + uy * alongMm + ny * out]);
  const tick = fontMm * 0.5;
  return (
    <g className={`plan-sheet__chain plan-sheet__chain--${chain.kind}`} data-testid={`plan-chain-${wall.wallId}-${chain.kind}`}>
      {chain.segments.map((segment) => {
        const [x1, y1] = at(segment.fromMm);
        const [x2, y2] = at(segment.toMm);
        const [mx, my] = at((segment.fromMm + segment.toMm) / 2, offset + fontMm * 0.6);
        const [tx1, ty1] = at(segment.fromMm, offset - tick);
        const [tx2, ty2] = at(segment.fromMm, offset + tick);
        return (
          <g key={`${segment.fromMm}-${segment.kind}`} className={`plan-sheet__chain-segment plan-sheet__chain-segment--${segment.kind}`}>
            <line x1={x1} y1={y1} x2={x2} y2={y2} />
            <line x1={tx1} y1={ty1} x2={tx2} y2={ty2} />
            <text x={mx} y={my} fontSize={fontMm * 0.8} textAnchor="middle" dominantBaseline="middle">
              {formatPlanNumber(segment.lengthMm)}
            </text>
          </g>
        );
      })}
      {(() => {
        const [ex1, ey1] = at(chain.totalMm, offset - tick);
        const [ex2, ey2] = at(chain.totalMm, offset + tick);
        return <line className="plan-sheet__chain-end" x1={ex1} y1={ey1} x2={ex2} y2={ey2} />;
      })()}
    </g>
  );
}

export function UtilityMarker({ utility, fontMm }: { readonly utility: PlanDrawnUtility; readonly fontMm: number }): ReactNode {
  if (!utility.point) return null;
  const [x, y] = svgPoint(utility.point);
  const copy = utilityCopy(utility.kind);
  return (
    <g className={`plan-sheet__utility plan-sheet__utility--${utility.kind}`} data-testid={`plan-utility-${utility.utilityId}`}>
      <title>{`${copy.label}: ${utility.label}`}</title>
      <circle cx={x} cy={y} r={fontMm * 0.9} />
      <text x={x} y={y} fontSize={fontMm * 0.75} textAnchor="middle" dominantBaseline="central">
        {copy.short}
      </text>
    </g>
  );
}

export function TitleBlock({
  title,
  badge,
  badgeTone,
  scale,
}: {
  readonly title: string;
  readonly badge: string;
  readonly badgeTone: 'draft' | 'pinned';
  readonly scale: number | null;
}): ReactNode {
  return (
    <header className="plan-sheet__title-block" data-testid="plan-title-block">
      <h3 className="plan-sheet__title">{title}</h3>
      <span className={`status-badge status-badge--${badgeTone === 'draft' ? 'draft' : 'open'}`} data-testid="plan-badge">
        <span className="status-badge__dot" aria-hidden="true">
          ●
        </span>
        {badge}
      </span>
      {scale ? <span className="plan-sheet__scale">Escala aprox. 1:{scale}</span> : null}
    </header>
  );
}
