/**
 * Labels of one exact release (#682): what the server froze, which release it
 * is and whether it still governs, plus the history of prints. Every print
 * takes its receipt first; without a receipt nothing leaves the system.
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  RELEASE_WORK_STATUS_LABELS_ES,
  labelAuthorityOf,
  releaseModuleLabels,
  releasePieceLabels,
  type ModuleLabel,
  type PieceLabel,
  type Project,
  type ReleaseCuttingDemandView,
} from '@granete/domain';
import type {
  RecordReleaseLabelPrintRequest,
  ReleaseLabelPrint,
  ReleaseLabels,
} from '@granete/storage';
import { InlineLoading } from '../common/InlineLoading';
import {
  ProductionOrderLabelsPanel,
  type ProductionOrderLabelsPanelProps,
} from './ProductionOrderLabelsPanel';

type LabelKind = RecordReleaseLabelPrintRequest['kind'];
type LabelFormat = RecordReleaseLabelPrintRequest['format'];

/** Server read model with the demand already in domain shape. */
export type ReleaseLabelsData = Omit<ReleaseLabels, 'demand'> & {
  readonly demand: ReleaseCuttingDemandView;
};

/** Commands of the shell over the labels of one obra. */
export type ReleaseLabelsSource = {
  readonly load: (releaseId: string, signal?: AbortSignal) => Promise<ReleaseLabelsData>;
  /** Rejects with a readable message; the print must not continue then. */
  readonly recordPrint: (
    releaseId: string,
    print: RecordReleaseLabelPrintRequest,
  ) => Promise<ReleaseLabelPrint>;
  /** Builds the office PDF; the caller delivers it after the receipt. */
  readonly buildPiecesPdf: (
    content: ReleaseLabelsData,
    labels: readonly PieceLabel[],
  ) => Promise<ReleaseLabelsFile>;
  readonly buildModulesPdf: (
    content: ReleaseLabelsData,
    labels: readonly ModuleLabel[],
  ) => Promise<ReleaseLabelsFile>;
  readonly deliver: (file: ReleaseLabelsFile) => Promise<void>;
};

export type ReleaseLabelsFile = { readonly bytes: Uint8Array; readonly fileName: string };

const KIND_LABELS: Record<LabelKind, string> = { pieces: 'Piezas', modules: 'Muebles' };
const FORMAT_LABELS: Record<LabelFormat, string> = {
  pdf: 'PDF de oficina',
  zpl: 'Archivo .zpl',
  thermal: 'Impresora térmica',
  pack: 'Pack de producción',
};

const printedAtFormat = new Intl.DateTimeFormat('es-MX', {
  dateStyle: 'medium',
  timeStyle: 'short',
});

/** Physical identities behind the printed labels. */
export function printedLabelIds(labels: readonly (PieceLabel | ModuleLabel)[]): string[] {
  return labels
    .map((label) => ('partInstanceId' in label ? label.partInstanceId : (label as ModuleLabel).moduleUnitId))
    .filter((id): id is string => Boolean(id));
}

function messageOf(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

export type ReleaseLabelsPanelProps = {
  readonly project: Project;
  /** Release to open first: the authority of the obra, or the pinned one. */
  readonly releaseId: string;
  readonly source: ReleaseLabelsSource;
  /** Narrows the list to some quote lines (plant scope). */
  readonly itemIds?: ReadonlySet<string> | null;
  readonly exportBusy?: boolean;
  readonly onDownloadZpl?: ProductionOrderLabelsPanelProps['onDownloadZpl'];
};

type LoadState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'ready'; readonly content: ReleaseLabelsData };

export function ReleaseLabelsPanel({
  project,
  releaseId,
  source,
  itemIds = null,
  exportBusy = false,
  onDownloadZpl,
}: ReleaseLabelsPanelProps): ReactNode {
  const [selectedId, setSelectedId] = useState(releaseId);
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);

  useEffect(() => setSelectedId(releaseId), [releaseId]);

  useEffect(() => {
    const controller = new AbortController();
    setState({ kind: 'loading' });
    setPdfError(null);
    source
      .load(selectedId, controller.signal)
      .then((content) => {
        if (!controller.signal.aborted) setState({ kind: 'ready', content });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setState({ kind: 'error', message: messageOf(err, 'No se pudieron leer las etiquetas.') });
      });
    return () => controller.abort();
    // The source is rebuilt on every render of the shell; the obra and the
    // release are what decide a new read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id, selectedId, attempt]);

  const content = state.kind === 'ready' ? state.content : null;
  const labels = useMemo(() => {
    if (!content) return null;
    try {
      return {
        pieces: releasePieceLabels(content, { itemIds }),
        modules: releaseModuleLabels(content, project.id, { itemIds }),
      };
    } catch (err) {
      return { error: messageOf(err, 'No se pudieron resolver las etiquetas.') };
    }
  }, [content, project.id, itemIds]);

  const standing = content?.state;
  const record = useCallback(
    async (
      kind: LabelKind,
      format: LabelFormat,
      printed: readonly (PieceLabel | ModuleLabel)[],
    ): Promise<void> => {
      const receipt = await source.recordPrint(selectedId, {
        kind,
        format,
        label_ids: printedLabelIds(printed),
      });
      setState((prev) =>
        prev.kind === 'ready' && prev.content.demand.releaseId === selectedId
          ? { kind: 'ready', content: { ...prev.content, prints: [receipt, ...prev.content.prints] } }
          : prev,
      );
      // Another release took over since this list was read: read it again so
      // the panel says these labels are no longer the current ones.
      if (receipt.state !== standing) setAttempt((n) => n + 1);
    },
    [source, selectedId, standing],
  );

  const exportPdf = async (
    kind: LabelKind,
    printed: readonly (PieceLabel | ModuleLabel)[],
    build: () => Promise<ReleaseLabelsFile>,
  ): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setPdfError(null);
    try {
      const file = await build();
      await record(kind, 'pdf', printed);
      await source.deliver(file);
    } catch (err) {
      setPdfError(messageOf(err, 'No se pudo generar el PDF de etiquetas.'));
    } finally {
      setBusy(false);
    }
  };

  if (state.kind === 'loading') {
    return (
      <div className="prod-labels" data-testid="release-labels-loading">
        <InlineLoading label="Leyendo las etiquetas de la liberación…" />
      </div>
    );
  }
  if (state.kind === 'error' || !content || !labels || 'error' in labels) {
    const message =
      state.kind === 'error'
        ? state.message
        : labels && 'error' in labels
          ? labels.error
          : 'No se pudieron resolver las etiquetas.';
    return (
      <div className="prod-labels" data-testid="release-labels-error">
        <div className="alert alert--danger" role="alert">
          <span>{message}</span>
          <button
            type="button"
            className="btn btn--small"
            onClick={() => setAttempt((n) => n + 1)}
            data-testid="release-labels-retry"
          >
            Reintentar
          </button>
        </div>
      </div>
    );
  }

  const superseded = content.state === 'superseded';
  return (
    <div className="prod-labels" data-testid="release-labels">
      <div className="prod-labels__release">
        <label className="prod-labels__filter">
          <span className="prod-labels__filter-label">Liberación</span>
          <select
            className="prod-modulos__floor-select"
            value={selectedId}
            onChange={(e) => setSelectedId(e.target.value)}
            data-testid="release-labels-select"
          >
            {content.releases.map((ref) => (
              <option key={ref.release_id} value={ref.release_id}>
                {`#${ref.release_number}${
                  ref.release_number === content.current_release_number
                    ? ' (vigente)'
                    : ' (reemplazada)'
                }`}
              </option>
            ))}
          </select>
        </label>
        <p className="prod-labels__release-detail" data-testid="release-labels-detail">
          Diseño R{content.demand.designRevisionNumber}. Dicen lo que se congeló al liberar: los
          cambios posteriores de la obra o del catálogo no las modifican.
        </p>
      </div>

      {superseded ? (
        <div className="alert alert--warning" role="status" data-testid="release-labels-superseded">
          La liberación #{content.demand.releaseNumber} fue reemplazada por la #
          {content.current_release_number}. Podés reimprimir sus etiquetas para identificar piezas
          ya cortadas, pero al escanearlas avisan que no están vigentes.
        </div>
      ) : null}
      {content.work_status !== 'active' ? (
        <div className="alert alert--warning" role="status" data-testid="release-labels-stopped">
          {RELEASE_WORK_STATUS_LABELS_ES[content.work_status]}: las etiquetas se pueden imprimir,
          pero escanearlas no hace avanzar el trabajo.
        </div>
      ) : null}
      {pdfError ? (
        <div className="alert alert--danger" role="alert" data-testid="release-labels-pdf-error">
          {pdfError}
        </div>
      ) : null}

      <ProductionOrderLabelsPanel
        project={project}
        labels={labels.pieces}
        moduleLabels={labels.modules}
        onExportPdf={(printed) =>
          exportPdf('pieces', printed, () => source.buildPiecesPdf(content, printed))
        }
        onExportModulePdf={(printed) =>
          exportPdf('modules', printed, () => source.buildModulesPdf(content, printed))
        }
        exportBusy={exportBusy || busy}
        onDownloadZpl={onDownloadZpl}
        beforePrint={record}
      />

      <details className="prod-labels__history" data-testid="release-labels-history">
        <summary>
          {content.prints.length === 0
            ? 'Todavía no se imprimieron etiquetas de esta liberación'
            : `Impresiones de esta liberación (${content.prints.length})`}
        </summary>
        {content.prints.length > 0 ? (
          <div className="prod-modulos__table-wrap">
            <table className="prod-modulos__table">
              <thead>
                <tr>
                  <th scope="col">N.º</th>
                  <th scope="col">Fecha</th>
                  <th scope="col">Quién</th>
                  <th scope="col">Etiquetas</th>
                  <th scope="col">Salida</th>
                </tr>
              </thead>
              <tbody>
                {content.prints.map((print) => (
                  <tr key={print.print_number} data-testid={`release-labels-print-${print.print_number}`}>
                    <td>{print.print_number}</td>
                    <td>{printedAtFormat.format(new Date(print.printed_at))}</td>
                    <td>{print.printed_by_name || '—'}</td>
                    <td>
                      {KIND_LABELS[print.kind]}: {print.label_count}
                      {print.reprinted_count > 0 ? ` (${print.reprinted_count} reimpresas)` : ''}
                      {print.state === 'superseded' ? ' · ya reemplazada' : ''}
                    </td>
                    <td>{FORMAT_LABELS[print.format]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </details>
    </div>
  );
}

export type WorkshopLabelsTabProps = ProductionOrderLabelsPanelProps & {
  /** Release pinned by the surface; otherwise the authority of the obra. */
  readonly releaseId?: string | null;
  /** Absent when this organization cannot read the frozen release. */
  readonly releaseLabels?: ReleaseLabelsSource;
  readonly itemIds?: ReadonlySet<string> | null;
};

/**
 * The Etiquetas tab: an obra with a release prints only its frozen labels, a
 * modern obra without one has nothing to print yet, and only the obras from
 * before the digital thread keep their old labels, named as such.
 */
export function WorkshopLabelsTab({
  releaseId,
  releaseLabels,
  itemIds,
  ...live
}: WorkshopLabelsTabProps): ReactNode {
  const authority = labelAuthorityOf(live.project);
  const exactId = releaseId ?? (authority.kind === 'release' ? authority.releaseId : null);
  if (exactId) {
    return releaseLabels ? (
      <ReleaseLabelsPanel
        project={live.project}
        releaseId={exactId}
        source={releaseLabels}
        itemIds={itemIds}
        exportBusy={live.exportBusy}
        onDownloadZpl={live.onDownloadZpl}
      />
    ) : (
      <div className="prod-labels" data-testid="release-labels-unavailable">
        <p className="prod-hub__ready-banner prod-hub__ready-banner--blocked">
          Las etiquetas de esta liberación las imprime el taller que fabrica la obra, con un rol de
          producción o ingeniería.
        </p>
      </div>
    );
  }
  if (authority.kind === 'external') {
    return (
      <div className="prod-labels" data-testid="release-labels-external">
        <p className="prod-hub__ready-banner prod-hub__ready-banner--blocked">
          Otro taller fabrica esta obra: las etiquetas las imprime ese taller cuando la obra está
          liberada.
        </p>
      </div>
    );
  }
  if (authority.kind === 'blocked') {
    return (
      <div className="prod-labels" data-testid="release-labels-blocked">
        <p className="prod-hub__ready-banner prod-hub__ready-banner--blocked">
          Todavía no hay etiquetas: cada una identifica una pieza de una liberación exacta. Liberá
          la obra a fabricación para imprimirlas.
        </p>
      </div>
    );
  }
  return (
    <>
      <p className="prod-modulos__footnote" data-testid="release-labels-legacy">
        Obra anterior a las liberaciones: estas etiquetas salen de los datos actuales y no
        identifican una liberación exacta.
      </p>
      <ProductionOrderLabelsPanel {...live} />
    </>
  );
}
