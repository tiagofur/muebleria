import { GraneteNetworkError, type GraneteApiClient } from '@granete/storage';
import {
  labelAuthorityOf,
  releaseModuleLabels,
  releasePieceLabels,
  type ModuleLabel,
  type PieceLabel,
  type Project,
} from '@granete/domain';
import { moduleLabelsPdfExport, pieceLabelsPdfExport } from '@granete/excel';
import {
  printedLabelIds,
  type ReleaseLabelsData,
  type ReleaseLabelsFile,
  type ReleaseLabelsSource,
} from '@granete/ui';
import { releaseCuttingDemandFromApi } from './engineeringCuttingDemand';
import { deliverExcelFile } from './exportOptimizer';
import { moduleLabelsFileName } from './exportModuleLabels';
import { pieceLabelsFileName } from './exportPieceLabels';

/**
 * #682 — labels of the exact releases of ONE obra through the generated
 * client. The content is what the release froze; the current project and
 * catalog never take part. Every print registers its receipt before the file
 * leaves the browser.
 */

/** The client's own errors are not in Spanish; the server's messages are. */
function readable(err: unknown): unknown {
  return err instanceof GraneteNetworkError
    ? new Error('No hay conexión con el servidor. Revisá la red y volvé a intentar.')
    : err;
}

function releaseFileName(fileName: string, content: ReleaseLabelsData): string {
  return fileName.replace(/\.pdf$/, `-lib-${content.demand.releaseNumber}.pdf`);
}

export function createReleaseLabelsSource(args: {
  readonly client: Pick<
    GraneteApiClient,
    'getProjectProductionReleaseLabels' | 'recordProjectProductionReleaseLabelPrint'
  >;
  readonly token: string;
  readonly project: Pick<Project, 'id' | 'name'>;
  readonly deliver?: (file: ReleaseLabelsFile) => Promise<void>;
}): ReleaseLabelsSource {
  const { client, token, project } = args;
  return {
    load: async (releaseId, signal) => {
      try {
        const raw = await client.getProjectProductionReleaseLabels(token, project.id, releaseId, signal);
        const demand = releaseCuttingDemandFromApi(raw.demand);
        if (demand.releaseId !== releaseId) {
          throw new Error('Las etiquetas recibidas no corresponden a la liberación solicitada');
        }
        return { ...raw, demand };
      } catch (err) {
        throw readable(err);
      }
    },
    recordPrint: async (releaseId, print) => {
      try {
        return await client.recordProjectProductionReleaseLabelPrint(token, project.id, releaseId, print);
      } catch (err) {
        throw readable(err);
      }
    },
    buildPiecesPdf: async (content, labels) => ({
      bytes: await pieceLabelsPdfExport({
        projectId: project.id,
        projectName: content.project_name ?? project.name,
        customerName: content.customer_name ?? undefined,
        labels,
      }),
      fileName: releaseFileName(pieceLabelsFileName(project.name), content),
    }),
    buildModulesPdf: async (content, labels) => ({
      bytes: await moduleLabelsPdfExport({
        projectId: project.id,
        projectName: content.project_name ?? project.name,
        customerName: content.customer_name ?? undefined,
        labels,
      }),
      fileName: releaseFileName(moduleLabelsFileName(project.name), content),
    }),
    deliver:
      args.deliver ??
      (async (file) => {
        await deliverExcelFile(file.bytes, file.fileName);
      }),
  };
}

/** Frozen labels the production pack carries, or why it goes without them. */
export type PackLabels =
  | {
      readonly kind: 'release';
      readonly releaseId: string;
      readonly projectName: string | undefined;
      readonly customerName: string | undefined;
      readonly pieces: readonly PieceLabel[];
      readonly modules: readonly ModuleLabel[];
      /** Kinds left out because their print could not be registered. */
      readonly unregistered?: readonly PackLabelKind[];
    }
  | { readonly kind: 'omitted'; readonly reason: string };

/**
 * Labels of the pack for the obra's authority. `undefined` keeps the labels
 * resolved from live data: only for the obras from before the releases.
 */
export async function loadPackLabels(
  project: Project,
  source: ReleaseLabelsSource | undefined,
): Promise<PackLabels | undefined> {
  const authority = labelAuthorityOf(project);
  if (authority.kind === 'live') return undefined;
  if (authority.kind === 'blocked') {
    return { kind: 'omitted', reason: 'etiquetas (la obra no tiene liberación)' };
  }
  if (authority.kind === 'external' || !source) {
    return { kind: 'omitted', reason: 'etiquetas (las imprime el taller que fabrica la obra)' };
  }
  try {
    const content = await source.load(authority.releaseId);
    return {
      kind: 'release',
      releaseId: authority.releaseId,
      projectName: content.project_name ?? undefined,
      customerName: content.customer_name ?? undefined,
      pieces: releasePieceLabels(content),
      modules: releaseModuleLabels(content, project.id),
    };
  } catch (err) {
    return {
      kind: 'omitted',
      reason: `etiquetas (${err instanceof Error ? err.message : 'no se pudieron leer'})`,
    };
  }
}

export type PackLabelKind = 'pieces' | 'modules';

/**
 * Receipts of a pack, one per kind of label that really travels in it. Answers
 * the kinds without a receipt: the pack must be rebuilt without them.
 */
export async function recordPackLabels(
  source: ReleaseLabelsSource,
  labels: Extract<PackLabels, { kind: 'release' }>,
  included: readonly PackLabelKind[],
): Promise<PackLabelKind[]> {
  const refused: PackLabelKind[] = [];
  for (const kind of included) {
    try {
      await source.recordPrint(labels.releaseId, {
        kind,
        format: 'pack',
        label_ids: printedLabelIds(labels[kind]),
      });
    } catch {
      refused.push(kind);
    }
  }
  return refused;
}
