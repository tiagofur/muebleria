/**
 * #1667 PS-4 — SVG primitives of the plan sheet: Wall, Opening, Footprint,
 * DimensionChain, UtilityMarker and the HTML TitleBlock. They draw the
 * model `projectToPlan` returns (plan mm, y up) — no geometry is computed
 * here beyond placing marks. Shared by the screen and, later, the PDF (PS-10).
 */
import type { ReactNode } from 'react';
import type { DimensionChain as DomainDimensionChain, PlanDrawnFootprint, PlanDrawnOpening, PlanDrawnUtility, PlanDrawnWall, PlanIslandAxisMarker } from '@granete/domain';
import { getCategoryTheme, getPlacementCategory } from '../projects/kitchenPlanHelpers';
import { elevationCopy, formatPlanMm, formatPlanNumber, frontsSummary, openingCopy, utilityCopy } from './planSheetFormat';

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

type PlanFront = PlanDrawnFootprint['fronts'][number];

/**
 * #1671 PS-8 — the front/plinth symbols of one footprint, drawn from the
 * server's fronts as they come (React never decides a door side or a drawer).
 * Unit frame: corners[0] origin, corners[1] +width, corners[3] +depth; the
 * front face is the +depth edge. Seen from the front (#414 / SketchUp
 * adapter), the viewer's LEFT is +X: a left-hinged door turns on its toMm
 * edge, a right-hinged one on its fromMm edge. In plan, leaves stacked at the
 * same width range (a drawer stack) share one symbol.
 */
export function FrontSymbols({
  footprint,
  fontMm,
  layer,
}: {
  readonly footprint: PlanDrawnFootprint;
  readonly fontMm: number;
  readonly layer: 'simple' | 'full';
}): ReactNode {
  const [o, x1, , y1] = footprint.corners as readonly (readonly [number, number])[];
  if (!o || !x1 || !y1) return null;
  const w = footprint.widthMm || 1;
  const d = footprint.depthMm || 1;
  const ux: Pt = [(x1[0] - o[0]) / w, (x1[1] - o[1]) / w];
  const n: Pt = [(y1[0] - o[0]) / d, (y1[1] - o[1]) / d];
  /** Plan point at `along` on the front face, `out` mm in front of it (negative = inside). */
  const at = (along: number, out = 0): [number, number] =>
    svgPoint([o[0] + ux[0] * along + n[0] * (d + out), o[1] + ux[1] * along + n[1] * (d + out)]);
  const line = (a: [number, number], b: [number, number], className: string, key: string): ReactNode => (
    <line key={key} className={className} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} />
  );

  const seen = new Set<string>();
  const leaves: PlanFront[] = [];
  for (const front of footprint.fronts) {
    const key = `${front.kind}:${front.fromMm}:${front.toMm}`;
    if (seen.has(key)) continue;
    seen.add(key);
    leaves.push(front);
  }
  const tick = fontMm * 0.35;
  const marks: ReactNode[] = [];
  for (const front of leaves) {
    const id = front.frontId;
    const leaf = front.toMm - front.fromMm;
    switch (front.kind) {
      case 'door_left':
      case 'door_right': {
        const hinge = front.kind === 'door_left' ? front.toMm : front.fromMm;
        const free = front.kind === 'door_left' ? front.fromMm : front.toMm;
        // Open leaf (90°) and the swing arc from its tip back to the closed edge.
        const steps = 16;
        const arc: string[] = [];
        for (let i = 0; i <= steps; i += 1) {
          const angle = (Math.PI / 2) * (i / steps);
          const along = hinge + (free - hinge) * Math.sin(angle);
          arc.push(at(along, leaf * Math.cos(angle)).join(','));
        }
        marks.push(
          <g key={id} className={`plan-sheet__front plan-sheet__front--door`} data-front-kind={front.kind}>
            {line(at(hinge), at(hinge, leaf), 'plan-sheet__front-leaf', 'leaf')}
            <polyline className="plan-sheet__front-arc" points={arc.join(' ')} />
          </g>,
        );
        break;
      }
      case 'door':
        marks.push(
          <g key={id} className="plan-sheet__front plan-sheet__front--door-undeclared" data-front-kind={front.kind}>
            {line(at(front.fromMm, tick), at(front.toMm, tick), 'plan-sheet__front-leaf', 'leaf')}
          </g>,
        );
        break;
      case 'drawer': {
        const mid = (front.fromMm + front.toMm) / 2;
        const head = Math.min(fontMm * 0.5, leaf / 4);
        marks.push(
          <g key={id} className="plan-sheet__front plan-sheet__front--drawer" data-front-kind={front.kind}>
            {line(at(front.fromMm, tick), at(front.toMm, tick), 'plan-sheet__front-leaf', 'leaf')}
            {line(at(mid, tick), at(mid, tick + fontMm * 1.1), 'plan-sheet__front-pull', 'pull')}
            <polyline
              className="plan-sheet__front-pull"
              points={[at(mid - head, tick + fontMm * 1.1 - head), at(mid, tick + fontMm * 1.1), at(mid + head, tick + fontMm * 1.1 - head)]
                .map((p) => p.join(','))
                .join(' ')}
            />
          </g>,
        );
        break;
      }
      case 'flap':
        marks.push(
          <g key={id} className="plan-sheet__front plan-sheet__front--flap" data-front-kind={front.kind}>
            <polyline
              className="plan-sheet__front-arc"
              points={[at(front.fromMm), at(front.fromMm, tick * 1.6), at(front.toMm, tick * 1.6), at(front.toMm)].map((p) => p.join(',')).join(' ')}
            />
          </g>,
        );
        break;
      default:
        break;
    }
  }
  // Plinth: a drawing convention (the recessed kick line just behind the
  // front), never a measured setback — its height is in the title/table.
  const plinth =
    layer === 'full' && footprint.elevation !== 'wall' && footprint.plinthMm !== null && footprint.plinthMm > 0
      ? line(at(0, -tick), at(footprint.widthMm, -tick), 'plan-sheet__plinth', 'plinth')
      : null;
  if (marks.length === 0 && !plinth) return null;
  return (
    <g className="plan-sheet__fronts" data-testid={`plan-fronts-${footprint.furnitureInstanceId}`} aria-hidden="true">
      {plinth}
      {marks}
    </g>
  );
}

export function Footprint({
  footprint,
  fontMm,
  frontsLayer = 'full',
  selected,
  highlighted,
  onSelect,
}: {
  readonly footprint: PlanDrawnFootprint;
  readonly fontMm: number;
  readonly frontsLayer?: 'simple' | 'full';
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
      <title>
        {[
          `${footprint.label} (${elevationCopy(footprint.elevation)}) · ${formatPlanNumber(footprint.widthMm)} × ${formatPlanNumber(footprint.depthMm)} mm`,
          footprint.fronts.length > 0 ? frontsSummary(footprint.fronts) : null,
          footprint.plinthMm !== null && footprint.plinthMm > 0 ? `zoclo ${formatPlanMm(footprint.plinthMm)}` : null,
        ]
          .filter(Boolean)
          .join(' · ')}
      </title>
      <polygon
        className="plan-sheet__footprint-box"
        points={points.map((p) => p.join(',')).join(' ')}
        fill={theme.fillColor}
        stroke={theme.strokeColor}
        strokeDasharray={theme.isDashed ? '6 4' : undefined}
      />
      <FrontSymbols footprint={footprint} fontMm={fontMm} layer={frontsLayer} />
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
  action,
}: {
  readonly title: string;
  readonly badge: string;
  readonly badgeTone: 'draft' | 'pinned';
  readonly scale: number | null;
  /** A secondary host action (e.g. «Descargar PDF»), at the end of the row. */
  readonly action?: ReactNode;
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
      {action ? <span className="plan-sheet__title-action">{action}</span> : null}
    </header>
  );
}

/**
 * #1672 PS-9 — an island view axis on the plan: the letter where the viewer
 * stands and an arrow toward the island (the direction it looks).
 */
export function IslandAxisMarker({ marker, islandId, fontMm }: { readonly marker: PlanIslandAxisMarker; readonly islandId: string; readonly fontMm: number }): ReactNode {
  const [x, y] = svgPoint(marker.pointMm);
  const [lx, ly] = [marker.lookMm[0], -marker.lookMm[1]];
  const r = fontMm * 0.75;
  const tipX = x + lx * r * 2.4;
  const tipY = y + ly * r * 2.4;
  const head = r * 0.6;
  // Arrow head: two strokes back from the tip, ±45° off the look direction.
  const back = (angle: number): string => {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const bx = -(lx * c - ly * s);
    const by = -(lx * s + ly * c);
    return `${tipX + bx * head},${tipY + by * head}`;
  };
  return (
    <g className="plan-sheet__axis" data-testid={`plan-axis-${islandId}-${marker.axis}`} aria-hidden="true">
      <line x1={x + lx * r} y1={y + ly * r} x2={tipX} y2={tipY} />
      <polyline points={`${back(Math.PI / 4)} ${tipX},${tipY} ${back(-Math.PI / 4)}`} />
      <circle cx={x} cy={y} r={r} />
      <text x={x} y={y} fontSize={fontMm * 0.9} textAnchor="middle" dominantBaseline="central">
        {marker.axis}
      </text>
    </g>
  );
}
