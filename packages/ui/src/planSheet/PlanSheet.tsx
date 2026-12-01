/**
 * #1667 PS-4 (ADR-0011) — `<PlanSheet>`: the read-only plan every moment
 * renders (Venta, Ingeniería, Producción, Instalación). It draws what
 * `projectToPlan` returns; the variant only changes layers. Mounting on the
 * screens is PS-5/PS-7. UX brief: issue #1667 «UX Brief».
 */
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { planSpaceViews, projectToPlan, type PlanSceneInput, type PlanVariant } from '@granete/domain';
import { InlineLoading } from '../common/InlineLoading';
import { WorkspaceTabs } from '../common/Tabs';
import { DimensionChain, Footprint, IslandAxisMarker, Opening, TitleBlock, UtilityMarker, Wall } from './PlanSheetPrimitives';
import { PlanSideViews } from './PlanSideViews';
import { elevationCopy, formatPlanMm, frontsSummary, planIssueCopy, utilityCopy } from './planSheetFormat';
import { approximateScale, fitViewport, panViewport, viewBoxOf, zoomViewport, type PlanViewport } from './planSheetViewport';
import '../common/statusBadge.css';
import './planSheet.css';

export interface PlanSheetWarning {
  readonly code: string;
  readonly message: string;
}

/** What the host knows about the scene (the component never fetches). */
export type PlanSheetState =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly offline?: boolean; readonly onRetry?: () => void }
  | { readonly status: 'inconsistent'; readonly issues: readonly string[] }
  | {
      readonly status: 'ready';
      readonly scene: PlanSceneInput;
      readonly warnings?: readonly PlanSheetWarning[];
      /** A newer design revision exists (the plan still shows this one). */
      readonly stale?: boolean;
      /** Offline, showing the last loaded plan. */
      readonly offline?: boolean;
    };

export interface PlanSheetProps {
  readonly state: PlanSheetState;
  readonly variant: PlanVariant;
  /** Badge of a pinned scene, e.g. «Revisión 5» / «Liberación 2». */
  readonly pinnedLabel?: string;
  readonly selectedId?: string | null;
  readonly onSelect?: (furnitureInstanceId: string | null) => void;
  /** Furniture the host wants to point out (e.g. the installation task's unit). */
  readonly highlight?: readonly string[];
  /**
   * Controlled ambient (#1670): the host's own ambient tabs drive the plan
   * and the sheet hides its internal tabs. Unknown ids fall back to the
   * first ambient.
   */
  readonly spaceId?: string;
  readonly 'data-testid'?: string;
}

const ZOOM_STEP = 1.25;
const PAN_STEP = 0.1;
const DEFAULT_ASPECT = 1.6;

export function PlanSheet(props: PlanSheetProps): ReactNode {
  const testId = props['data-testid'] ?? 'plan-sheet';
  const { state } = props;
  if (state.status === 'loading') {
    return (
      <section className="plan-sheet plan-sheet--loading" data-testid={testId} aria-busy="true">
        <div className="plan-sheet__skeleton" aria-hidden="true" />
        <InlineLoading label="Cargando plano…" data-testid={`${testId}-loading`} />
      </section>
    );
  }
  if (state.status === 'error') {
    return (
      <section className="plan-sheet plan-sheet--error" data-testid={testId}>
        <div className="plan-sheet__message" role="alert" data-testid={`${testId}-error`}>
          <p className="plan-sheet__message-title">{state.offline ? 'Sin conexión' : 'No pudimos cargar el plano.'}</p>
          {state.offline ? <p>Revisá la conexión y volvé a intentar.</p> : null}
          {state.onRetry ? (
            <button type="button" className="btn" onClick={state.onRetry} data-testid={`${testId}-retry`}>
              Reintentar
            </button>
          ) : null}
        </div>
      </section>
    );
  }
  if (state.status === 'inconsistent') {
    return (
      <section className="plan-sheet plan-sheet--blocked" data-testid={testId}>
        <div className="plan-sheet__message" role="status" data-testid={`${testId}-inconsistent`}>
          <p className="plan-sheet__message-title">El plano guardado tiene datos inconsistentes.</p>
          <ul>
            {state.issues.map((code) => (
              <li key={code}>{planIssueCopy(code)}</li>
            ))}
          </ul>
        </div>
      </section>
    );
  }
  return <ReadyPlanSheet {...props} state={state} testId={testId} />;
}

function ReadyPlanSheet({
  state,
  variant,
  pinnedLabel,
  selectedId,
  onSelect,
  highlight,
  spaceId: controlledSpaceId,
  testId,
}: PlanSheetProps & { readonly state: Extract<PlanSheetState, { status: 'ready' }>; readonly testId: string }): ReactNode {
  const drawing = useMemo(() => projectToPlan(state.scene, variant), [state.scene, variant]);
  const idPrefix = useId().replace(/:/g, '');
  const spaces = drawing.status === 'ready' ? drawing.spaces : [];
  const [spaceId, setSpaceId] = useState<string>(spaces[0]?.spaceId ?? '');
  const space = spaces.find((s) => s.spaceId === (controlledSpaceId ?? spaceId)) ?? spaces[0];
  // #1672 PS-9: corner and island views of the ambient (pure domain).
  const sideViews = useMemo(() => (space ? planSpaceViews(state.scene, space.spaceId) : null), [state.scene, space]);

  const canvasRef = useRef<HTMLDivElement | null>(null);
  const [pixelWidth, setPixelWidth] = useState(0);
  const [aspect, setAspect] = useState(DEFAULT_ASPECT);
  // The first real measurement re-frames the plan (fit with the true aspect).
  const measured = pixelWidth > 0;
  const bounds = useMemo(() => {
    if (!space) return null;
    const points = [
      ...space.walls.flatMap((w) => [w.start, w.end]),
      ...space.footprints.flatMap((f) => f.corners),
      ...(sideViews?.islands.flatMap((island) => island.axes.map((a) => a.pointMm)) ?? []),
    ];
    if (points.length === 0) return null;
    const xs = points.map((p) => p[0]);
    const ys = points.map((p) => p[1]);
    return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
  }, [space, sideViews]);
  const [view, setView] = useState<PlanViewport | null>(null);
  const fit = (): void => {
    if (bounds) setView(fitViewport(bounds, aspect));
  };
  // Initial framing, on space change and once the canvas is measured: fit
  // the whole ambient with the canvas' real aspect.
  useEffect(() => {
    if (bounds) setView(fitViewport(bounds, aspect));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bounds, measured]);

  useEffect(() => {
    const node = canvasRef.current;
    if (!node) return undefined;
    const measure = (): void => {
      const rect = node.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setPixelWidth(rect.width);
        setAspect(rect.width / rect.height);
      }
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // Wheel zoom needs a non-passive listener to keep the page from scrolling.
  useEffect(() => {
    const node = canvasRef.current;
    if (!node) return undefined;
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      setView((current) => (current ? zoomViewport(current, event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP) : current));
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, []);

  const drag = useRef<{ x: number; y: number } | null>(null);
  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    drag.current = { x: event.clientX, y: event.clientY };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    if (!drag.current || !view || pixelWidth <= 0) return;
    const mmPerPixel = view.widthMm / pixelWidth;
    const dx = event.clientX - drag.current.x;
    const dy = event.clientY - drag.current.y;
    drag.current = { x: event.clientX, y: event.clientY };
    setView(panViewport(view, -dx * mmPerPixel, dy * mmPerPixel));
  };
  const endDrag = (): void => {
    drag.current = null;
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (!view) return;
    const step = view.widthMm * PAN_STEP;
    const actions: Record<string, () => void> = {
      '+': () => setView(zoomViewport(view, ZOOM_STEP)),
      '=': () => setView(zoomViewport(view, ZOOM_STEP)),
      '-': () => setView(zoomViewport(view, 1 / ZOOM_STEP)),
      '0': fit,
      ArrowLeft: () => setView(panViewport(view, -step, 0)),
      ArrowRight: () => setView(panViewport(view, step, 0)),
      ArrowUp: () => setView(panViewport(view, 0, step)),
      ArrowDown: () => setView(panViewport(view, 0, -step)),
      Escape: () => onSelect?.(null),
    };
    const action = actions[event.key];
    if (action) {
      event.preventDefault();
      action();
    }
  };

  if (drawing.status === 'draft_not_allowed') {
    return (
      <section className="plan-sheet plan-sheet--blocked" data-testid={testId}>
        <div className="plan-sheet__message" role="status" data-testid={`${testId}-draft-blocked`}>
          <p className="plan-sheet__message-title">Este plano es un borrador.</p>
          <p>Ingeniería, Producción e Instalación necesitan una revisión fijada del diseño.</p>
        </div>
      </section>
    );
  }

  const isEmpty = !space || (space.walls.length === 0 && space.footprints.length === 0);
  const badge = drawing.isDraft ? 'Borrador' : pinnedLabel ?? 'Revisión fijada';
  const highlighted = new Set(highlight ?? []);
  const box = view ? viewBoxOf(view, aspect) : null;
  const fontMm = view ? Math.max(40, view.widthMm / 60) : 80;
  const summary = space
    ? `Plano de ${space.name}: ${space.walls.length} ${space.walls.length === 1 ? 'muro' : 'muros'}, ${space.footprints.length} ${space.footprints.length === 1 ? 'mueble' : 'muebles'}, ${badge.toLowerCase()}`
    : 'Plano sin ambientes';
  const panelId = `${idPrefix}-plan-panel`;

  return (
    <section className="plan-sheet" data-testid={testId} data-variant={variant}>
      <TitleBlock
        title={space?.name ?? 'Plano'}
        badge={badge}
        badgeTone={drawing.isDraft ? 'draft' : 'pinned'}
        scale={view ? approximateScale(view, pixelWidth) : null}
      />
      {spaces.length > 1 && controlledSpaceId === undefined ? (
        <WorkspaceTabs
          tabs={spaces.map((s) => ({ id: s.spaceId, label: s.name, count: s.footprints.length }))}
          activeTab={space?.spaceId ?? ''}
          onTabChange={setSpaceId}
          ariaLabel="Ambientes del plano"
          idPrefix={`${idPrefix}-space`}
          testIdPrefix={`${testId}-space`}
          ariaControlsPanelId={panelId}
        />
      ) : null}
      {state.stale ? (
        <p className="plan-sheet__banner plan-sheet__banner--stale" role="status" data-testid={`${testId}-stale`}>
          Hay una revisión más nueva del diseño. Este plano es de la {badge.toLowerCase()}.
        </p>
      ) : null}
      {state.offline ? (
        <p className="plan-sheet__banner plan-sheet__banner--offline" role="status" data-testid={`${testId}-offline`}>
          Sin conexión: mostrando el último plano cargado.
        </p>
      ) : null}

      <div id={panelId} className="plan-sheet__panel">
        {isEmpty ? (
          <div className="plan-sheet__message" data-testid={`${testId}-empty`}>
            <p className="plan-sheet__message-title">Este proyecto todavía no tiene plano.</p>
            {variant === 'sales' ? <p>Dibujá los muros en Proyectar para verlo acá.</p> : null}
          </div>
        ) : (
          <>
            <div className="plan-sheet__toolbar" role="toolbar" aria-label="Vista del plano">
              <button type="button" className="btn btn--ghost plan-sheet__tool" aria-label="Alejar" onClick={() => view && setView(zoomViewport(view, 1 / ZOOM_STEP))} data-testid={`${testId}-zoom-out`}>
                −
              </button>
              <button type="button" className="btn btn--ghost plan-sheet__tool" aria-label="Acercar" onClick={() => view && setView(zoomViewport(view, ZOOM_STEP))} data-testid={`${testId}-zoom-in`}>
                +
              </button>
              <button type="button" className="btn btn--ghost plan-sheet__tool plan-sheet__tool--fit" aria-label="Ajustar el plano a la vista" onClick={fit} data-testid={`${testId}-fit`}>
                Ajustar
              </button>
            </div>
            <div
              ref={canvasRef}
              className="plan-sheet__canvas"
              tabIndex={0}
              aria-label="Lienzo del plano: + y − acercan y alejan, 0 ajusta, flechas desplazan, Esc quita la selección"
              onKeyDown={onKeyDown}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={endDrag}
              onPointerLeave={endDrag}
              data-testid={`${testId}-canvas`}
            >
              {box && space ? (
                <svg
                  className="plan-sheet__svg"
                  role="img"
                  aria-label={summary}
                  viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`}
                  preserveAspectRatio="xMidYMid meet"
                  data-testid={`${testId}-svg`}
                  data-viewbox-width={Math.round(box.w)}
                >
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
                      frontsLayer={drawing.layers.fronts}
                      selected={selectedId === footprint.furnitureInstanceId}
                      highlighted={highlighted.has(footprint.furnitureInstanceId)}
                      onSelect={onSelect ? (id) => onSelect(id) : undefined}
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
                  {sideViews?.islands.flatMap((island) =>
                    island.axes.map((marker) => <IslandAxisMarker key={`${island.islandId}-${marker.axis}`} marker={marker} islandId={island.islandId} fontMm={fontMm} />),
                  )}
                </svg>
              ) : null}
            </div>
          </>
        )}
      </div>

      {state.warnings && state.warnings.length > 0 ? (
        <ul className="plan-sheet__warnings" aria-live="polite" data-testid={`${testId}-warnings`}>
          {state.warnings.map((warning, index) => (
            <li key={`${warning.code}-${index}`}>{warning.message}</li>
          ))}
        </ul>
      ) : null}

      {sideViews && !isEmpty ? <PlanSideViews key={space?.spaceId} views={sideViews} testId={testId} /> : null}

      {space && !isEmpty ? (
        <details className="plan-sheet__table" data-testid={`${testId}-table`}>
          <summary>Tabla de cotas</summary>
          <table>
            <caption>Muros de {space.name}</caption>
            <thead>
              <tr>
                <th scope="col">Muro</th>
                <th scope="col">Largo</th>
                <th scope="col">Cadenas de cotas</th>
              </tr>
            </thead>
            <tbody>
              {space.walls.map((wall) => (
                <tr key={wall.wallId} data-testid={`${testId}-row-wall-${wall.wallId}`}>
                  <th scope="row">{wall.wallId}</th>
                  <td>{formatPlanMm(wall.lengthMm)}</td>
                  <td>
                    {wall.chains
                      .filter((chain) => chain.kind !== 'total')
                      .map((chain) => `${chainCopy(chain.kind)}: ${chain.segments.map((s) => formatPlanMm(s.lengthMm)).join(' + ')}`)
                      .join(' · ') || '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <table>
            <caption>Muebles de {space.name}</caption>
            <thead>
              <tr>
                <th scope="col">Código</th>
                <th scope="col">Nombre</th>
                <th scope="col">Ancho × fondo × alto</th>
                <th scope="col">Muro</th>
                <th scope="col">Frentes</th>
                <th scope="col">Zoclo</th>
              </tr>
            </thead>
            <tbody>
              {space.footprints.map((footprint) => (
                <tr
                  key={footprint.furnitureInstanceId}
                  data-selected={selectedId === footprint.furnitureInstanceId ? 'true' : undefined}
                  data-testid={`${testId}-row-${footprint.furnitureInstanceId}`}
                >
                  <th scope="row">
                    {onSelect ? (
                      <button
                        type="button"
                        className="btn btn--ghost btn--small plan-sheet__row-select"
                        aria-pressed={selectedId === footprint.furnitureInstanceId}
                        onClick={() => onSelect(footprint.furnitureInstanceId)}
                      >
                        {footprint.commercialCode || '—'}
                      </button>
                    ) : (
                      footprint.commercialCode || '—'
                    )}
                  </th>
                  <td>
                    {footprint.name} ({elevationCopy(footprint.elevation)})
                  </td>
                  <td>
                    {formatPlanMm(footprint.widthMm)} × {formatPlanMm(footprint.depthMm)} × {formatPlanMm(footprint.heightMm)}
                  </td>
                  <td>{footprint.wallId ?? 'Libre'}</td>
                  <td>{frontsSummary(footprint.fronts)}</td>
                  <td>{footprint.plinthMm === null ? '—' : formatPlanMm(footprint.plinthMm)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {space.utilities.length > 0 ? (
            <table>
              <caption>Puntos de servicio de {space.name}</caption>
              <thead>
                <tr>
                  <th scope="col">Tipo</th>
                  <th scope="col">Detalle</th>
                  <th scope="col">Altura</th>
                </tr>
              </thead>
              <tbody>
                {space.utilities.map((utility) => (
                  <tr key={utility.utilityId}>
                    <th scope="row">{utilityCopy(utility.kind).label}</th>
                    <td>{utility.label}</td>
                    <td>{formatPlanMm(utility.heightMm)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
        </details>
      ) : null}
    </section>
  );
}

function chainCopy(kind: string): string {
  switch (kind) {
    case 'base':
      return 'Muebles de piso';
    case 'upper':
      return 'Alacenas';
    case 'openings':
      return 'Vanos';
    default:
      return 'Total';
  }
}
