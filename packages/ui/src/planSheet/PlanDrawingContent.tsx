/**
 * #1673 PS-10 — the plan's SVG content for one ambient: the single drawing
 * tree the screen (`<PlanSheet>`) and the PDF export (`renderPlanSheetSvgs`)
 * both render, so the printed plan is the plan on screen.
 */
import type { ReactNode } from 'react';
import type { PlanDrawnSpace, PlanIsland } from '@granete/domain';
import { DimensionChain, Footprint, IslandAxisMarker, Opening, UtilityMarker, Wall } from './PlanSheetPrimitives';

export interface PlanDrawingContentProps {
  readonly space: PlanDrawnSpace;
  readonly fontMm: number;
  readonly frontsLayer: 'simple' | 'full';
  readonly islands: readonly PlanIsland[];
  readonly selectedId?: string | null;
  readonly highlighted?: ReadonlySet<string>;
  readonly onSelect?: (id: string) => void;
}

export function PlanDrawingContent({ space, fontMm, frontsLayer, islands, selectedId = null, highlighted, onSelect }: PlanDrawingContentProps): ReactNode {
  return (
    <>
      {space.walls.map((wall) => (
        <Wall key={wall.wallId} wall={wall} />
      ))}
      {space.walls.flatMap((wall) =>
        wall.openings.map((opening) => <Opening key={opening.openingId} opening={opening} wall={wall} fontMm={fontMm} />),
      )}
      {space.footprints.map((footprint) => (
        <Footprint
          key={footprint.furnitureInstanceId}
          footprint={footprint}
          fontMm={fontMm}
          frontsLayer={frontsLayer}
          selected={selectedId === footprint.furnitureInstanceId}
          highlighted={highlighted?.has(footprint.furnitureInstanceId) ?? false}
          onSelect={onSelect}
        />
      ))}
      {space.walls.flatMap((wall) =>
        [...wall.chains].reverse().map((chain, index) => (
          <DimensionChain key={`${wall.wallId}-${chain.kind}`} chain={chain} wall={wall} ring={index} fontMm={fontMm} />
        )),
      )}
      {space.utilities.map((utility) => (
        <UtilityMarker key={utility.utilityId} utility={utility} fontMm={fontMm} />
      ))}
      {islands.flatMap((island) =>
        island.axes.map((marker) => <IslandAxisMarker key={`${island.islandId}-${marker.axis}`} marker={marker} islandId={island.islandId} fontMm={fontMm} />),
      )}
    </>
  );
}
