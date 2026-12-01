/**
 * #1672 PS-9 (ADR-0011) — the side views of a plan sheet: the corner views of
 * each wall junction and the A/B/C/D views of each island, drawn from
 * `planSpaceViews` (pure domain). Read-only, no zoom: each view frames
 * itself. Fronts are drawn in elevation as the server sent them (PS-8).
 */
import { useId, useState, type ReactNode } from 'react';
import type { PlanSideView, PlanSideViewUnit, PlanSpaceViews } from '@granete/domain';
import { WorkspaceTabs } from '../common/Tabs';
import { getCategoryTheme, getPlacementCategory } from '../projects/kitchenPlanHelpers';
import { formatPlanMm, formatPlanNumber, frontsSummary, openingCopy } from './planSheetFormat';

const FONT_MM = 70;

function unitTheme(unit: PlanSideViewUnit): ReturnType<typeof getCategoryTheme> {
  return getCategoryTheme(
    getPlacementCategory({ isFree: false, elevation: unit.elevation === 'wall' ? 'wall' : 'floor', furnitureType: unit.elevation === 'tall' ? 'alto' : undefined }),
  );
}

/** Elevation symbol of one front leaf (SVG y = −z). */
function FrontLeaf({ front, unit }: { readonly front: PlanSideViewUnit['fronts'][number]; readonly unit: PlanSideViewUnit }): ReactNode {
  const x1 = front.xFromMm;
  const x2 = front.xToMm;
  const y1 = -(unit.bottomZMm + front.topMm);
  const y2 = -(unit.bottomZMm + front.bottomMm);
  const midY = (y1 + y2) / 2;
  const midX = (x1 + x2) / 2;
  // Door: the opening lines converge on the hinge side (seen from the front,
  // door_left hinges on the viewer's left = smaller x).
  let symbol: ReactNode = null;
  if (front.kind === 'door_left' || front.kind === 'door_right') {
    const hingeX = front.kind === 'door_left' ? x1 : x2;
    const freeX = front.kind === 'door_left' ? x2 : x1;
    symbol = <polyline className="plan-side__front-swing" points={`${freeX},${y1} ${hingeX},${midY} ${freeX},${y2}`} />;
  } else if (front.kind === 'flap') {
    // Lift-up flap: the lines converge on the top edge.
    symbol = <polyline className="plan-side__front-swing" points={`${x1},${y2} ${midX},${y1} ${x2},${y2}`} />;
  } else if (front.kind === 'drawer') {
    const pull = Math.min((x2 - x1) * 0.25, 160);
    symbol = <line className="plan-side__front-pull" x1={midX - pull / 2} y1={y1 + 50} x2={midX + pull / 2} y2={y1 + 50} />;
  }
  return (
    <g data-front-kind={front.kind}>
      <rect className="plan-side__front" x={x1} y={y1} width={Math.max(0, x2 - x1)} height={Math.max(0, y2 - y1)} />
      {symbol}
    </g>
  );
}

/** Margin around a side view (mm) for a given text size. */
export function sideViewMarginMm(fontMm: number): number {
  return fontMm * 3.2;
}

/** The SVG of one side view — shared by the screen and the PDF export. */
export function SideViewSvg({ view, title, fontMm = FONT_MM }: { readonly view: PlanSideView; readonly title: string; readonly fontMm?: number }): ReactNode {
  const fontLocal = fontMm;
  const MARGIN_MM = sideViewMarginMm(fontMm);
  const width = Math.max(view.widthMm, 1);
  const height = Math.max(view.heightMm, 1);
  const x0 = -MARGIN_MM;
  const y0 = -(height + MARGIN_MM);
  const w = width + MARGIN_MM * 2;
  const h = height + MARGIN_MM * 2 + fontLocal * 2;
  const summary = `${title}: ${view.units.length} ${view.units.length === 1 ? 'mueble' : 'muebles'}, ${formatPlanMm(view.widthMm)} de ancho`;
  return (
      <svg className="plan-side__svg" role="img" aria-label={summary} viewBox={`${x0} ${y0} ${w} ${h}`} preserveAspectRatio="xMidYMid meet" data-view-id={view.viewId}>
        {view.units.map((unit) => {
          const theme = unitTheme(unit);
          const top = -(unit.bottomZMm + unit.heightMm);
          const label = unit.commercialCode || unit.label;
          const labelMm = Math.min(fontLocal, ((unit.xToMm - unit.xFromMm) * 0.85) / (Math.max(label.length, 1) * 0.6));
          return (
            <g
              key={unit.furnitureInstanceId}
              className={`plan-side__unit plan-side__unit--${unit.facing}`}
              data-testid={`plan-side-unit-${view.viewId}-${unit.furnitureInstanceId}`}
              data-facing={unit.facing}
            >
              <title>
                {[unit.label, unit.facing === 'front' ? null : unit.facing === 'side' ? 'de costado' : 'de espaldas', unit.facing === 'front' ? frontsSummary(unit.fronts) : null]
                  .filter(Boolean)
                  .join(' · ')}
              </title>
              {/* The plinth band fills what lies under the box (its bottom), never more than the declared plinth. */}
              {unit.plinthMm !== null && unit.plinthMm > 0 && unit.elevation !== 'wall' && unit.bottomZMm > 0 ? (
                <rect
                  className="plan-side__plinth"
                  data-testid={`plan-side-plinth-${unit.furnitureInstanceId}`}
                  x={unit.xFromMm}
                  y={-unit.bottomZMm}
                  width={unit.xToMm - unit.xFromMm}
                  height={Math.min(unit.plinthMm, unit.bottomZMm)}
                />
              ) : null}
              <rect
                className="plan-side__box"
                x={unit.xFromMm}
                y={top}
                width={unit.xToMm - unit.xFromMm}
                height={unit.heightMm}
                fill={theme.fillColor}
                stroke={theme.strokeColor}
              />
              {unit.fronts.map((front) => (
                <FrontLeaf key={front.frontId} front={front} unit={unit} />
              ))}
              <text className="plan-side__label" x={(unit.xFromMm + unit.xToMm) / 2} y={top + unit.heightMm / 2} fontSize={labelMm} textAnchor="middle" dominantBaseline="middle">
                {label}
              </text>
            </g>
          );
        })}
        {(view.openings ?? []).map((opening) => (
          <g key={opening.openingId} className={`plan-side__opening plan-side__opening--${opening.kind}`} data-testid={`plan-side-opening-${opening.openingId}`}>
            <rect x={opening.xFromMm} y={-(opening.sillMm + opening.heightMm)} width={opening.xToMm - opening.xFromMm} height={opening.heightMm} />
            <text
              x={(opening.xFromMm + opening.xToMm) / 2}
              y={-(opening.sillMm + opening.heightMm / 2)}
              fontSize={fontLocal * 0.9}
              textAnchor="middle"
              dominantBaseline="middle"
            >
              {openingCopy(opening.kind)}
            </text>
          </g>
        ))}
        {view.wallLineXMm !== null ? (
          <line className="plan-side__wall" x1={view.wallLineXMm} y1={0} x2={view.wallLineXMm} y2={y0 + MARGIN_MM / 2} />
        ) : null}
        <line className="plan-side__floor" x1={x0 + MARGIN_MM / 2} y1={0} x2={width + MARGIN_MM / 2} y2={0} />
        <g className="plan-side__dimension">
          <line x1={0} y1={fontLocal * 1.2} x2={width} y2={fontLocal * 1.2} />
          <line x1={0} y1={fontLocal * 0.8} x2={0} y2={fontLocal * 1.6} />
          <line x1={width} y1={fontLocal * 0.8} x2={width} y2={fontLocal * 1.6} />
          <text x={width / 2} y={fontLocal * 2.4} fontSize={fontLocal * 0.9} textAnchor="middle">
            {formatPlanNumber(view.widthMm)}
          </text>
        </g>
      </svg>
  );
}

export function SideViewDrawing({ view, title }: { readonly view: PlanSideView; readonly title: string }): ReactNode {
  return (
    <figure className="plan-side" data-testid={`plan-side-${view.viewId}`} data-kind={view.kind}>
      <figcaption className="plan-side__title">{title}</figcaption>
      <SideViewSvg view={view} title={title} />
    </figure>
  );
}

export function wallTitle(view: PlanSideView): string {
  return `Muro ${view.wallId ?? ''}`;
}

export function cornerTitle(view: PlanSideView): string {
  return `Esquina ${view.wallInId ?? ''} → ${view.wallOutId ?? ''}`;
}

export function islandTitle(index: number, total: number): string {
  return total > 1 ? `Isla ${index + 1}` : 'Isla';
}

/** The «Vistas» block under the plan: corners and islands of the ambient. */
export function PlanSideViews({ views, testId }: { readonly views: PlanSpaceViews; readonly testId: string }): ReactNode {
  const idPrefix = useId().replace(/:/g, '');
  const tabs = [
    ...views.walls.map((view) => ({ id: view.viewId, label: wallTitle(view) })),
    ...views.corners.map((view) => ({ id: view.viewId, label: cornerTitle(view) })),
    ...views.islands.map((island, index) => ({ id: `island:${island.islandId}`, label: islandTitle(index, views.islands.length) })),
  ];
  const [active, setActive] = useState<string>(tabs[0]?.id ?? '');
  if (tabs.length === 0) return null;
  const current = tabs.some((t) => t.id === active) ? active : tabs[0]!.id;
  const panelId = `${idPrefix}-side-panel`;
  const corner = views.corners.find((v) => v.viewId === current) ?? views.walls.find((v) => v.viewId === current);
  const island = views.islands.find((i) => `island:${i.islandId}` === current);
  return (
    <section className="plan-sheet__views" aria-label="Vistas laterales" data-testid={`${testId}-views`}>
      <h4 className="plan-sheet__views-title">Vistas</h4>
      <WorkspaceTabs
        tabs={tabs}
        activeTab={current}
        onTabChange={setActive}
        ariaLabel="Vistas laterales del plano"
        idPrefix={`${idPrefix}-view`}
        testIdPrefix={`${testId}-view`}
        ariaControlsPanelId={panelId}
      />
      <div id={panelId} className={island ? 'plan-sheet__views-grid' : undefined}>
        {corner ? <SideViewDrawing view={corner} title={corner.kind === 'wall' ? wallTitle(corner) : cornerTitle(corner)} /> : null}
        {island
          ? views.islandViews
              .filter((v) => v.islandId === island.islandId)
              .map((v) => <SideViewDrawing key={v.viewId} view={v} title={`Vista ${v.axis}`} />)
          : null}
      </div>
    </section>
  );
}
