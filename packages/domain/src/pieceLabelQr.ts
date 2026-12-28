/**
 * Compact QR payload for workshop piece labels and module/package labels (#141 / Dispatch).
 * Offline-friendly JSON (not a URL) for scanner apps / future deep links.
 *
 * F091 deep links: `pieceLabelQrPayloadUrl` / `moduleLabelQrPayloadUrl` wraps this same JSON v2 in a URL
 * (`muebles://scan#<json>` by default, or `https://<host>/scan#<json>` when
 * the workshop registers a domain for universal/app links). Both forms parse
 * forever: plain JSON stays the default for printed labels (smaller QR), and
 * pre-F091 QRs never require reprinting — never change the JSON shape.
 *
 * #682 — v3 is the label of an exact release: the identity (`pId`/`uId`) names
 * the physical piece or unit and `rel` its release number. It drops what the
 * server already knows (sides, band, quantity) so the QR stays scannable next
 * to the longer identity. It is a reference: scanning it authorizes nothing.
 */

import { pieceLabelEdgeSides } from './pieceLabelEdges';
import type { ModuleLabel, PieceLabel } from './types';

export type PieceLabelQrFields = {
  readonly projectId: string;
  readonly moduleCode: string;
  readonly partCode?: string;
  /**
   * #1061 — release-unique workshop ID (`1-P01`, ≤10 chars, ≤10 chars):
   * the scanned barcode's piece key — the SAME id the despiece shows and
   * the CNC filenames carry. Optional: scans of pre-#1061 labels keep
   * resolving through the legacy partCode.
   */
  readonly workshopId?: string;
  readonly description: string;
  readonly materialCode: string;
  readonly lengthMm: number;
  readonly widthMm: number;
  /** Unique physical piece instance identifier (OC-030). */
  readonly partInstanceId?: string;
  /** Quote line of the piece's unit (v3). */
  readonly itemId?: string;
  /** Unit index (1..N) within the module item (OC-030). */
  readonly unitIndex?: number;
  /** Piece quantity (v2) — how many identical pieces share this label. */
  readonly quantity?: number;
  /** Edge-banded sides shorthand, e.g. "L1+W2" (v2). Empty = none. */
  readonly edgeSides?: string;
  /** Assigned edge band code (v2) — which band to load in the machine. */
  readonly edgeCode?: string;
  /** Production order revision, e.g. "2" (v2) — regenerations differ. */
  readonly revision?: string;
  /** Exact release number (v3): its presence selects the v3 payload. */
  readonly releaseNumber?: number;
};

export type ModuleLabelQrFields = {
  readonly projectId: string;
  readonly itemId: string;
  readonly factoryCode: string;
  readonly moduleCode: string;
  readonly moduleName: string;
  /** Specific module unit instance identifier (OC-033). */
  readonly moduleUnitId?: string;
  readonly packageIndex?: number;
  readonly totalPackages?: number;
  readonly unitIndex?: number;
  readonly unitQuantity?: number;
  readonly widthMm?: number | null;
  readonly heightMm?: number | null;
  readonly depthMm?: number | null;
  readonly revision?: string;
  /** Exact release number (v3): its presence selects the v3 payload. */
  readonly releaseNumber?: number;
};

/** QR content of a piece label: the same for the preview, the PDF and ZPL. */
export function pieceLabelQrFields(
  label: PieceLabel,
  projectId: string,
  revision?: string,
): PieceLabelQrFields {
  return {
    projectId,
    moduleCode: label.moduleCode,
    partCode: label.partCode,
    workshopId: label.workshopId,
    description: label.description,
    materialCode: label.materialCode,
    lengthMm: label.lengthMm,
    widthMm: label.widthMm,
    quantity: label.quantity,
    edgeSides: pieceLabelEdgeSides(label),
    edgeCode: label.edgeBandCode,
    revision,
    partInstanceId: label.partInstanceId,
    itemId: label.itemId,
    releaseNumber: label.release?.releaseNumber,
  };
}

/** QR content of a module/package label. */
export function moduleLabelQrFields(label: ModuleLabel, revision?: string): ModuleLabelQrFields {
  return {
    projectId: label.projectId,
    itemId: label.itemId,
    factoryCode: label.factoryCode,
    moduleCode: label.moduleCode,
    moduleName: label.moduleName,
    moduleUnitId: label.moduleUnitId,
    packageIndex: label.packageIndex,
    totalPackages: label.totalPackages,
    unitIndex: label.unitIndex,
    unitQuantity: label.unitQuantity,
    widthMm: label.widthMm,
    heightMm: label.heightMm,
    depthMm: label.depthMm,
    revision: revision ?? label.revision,
    releaseNumber: label.release?.releaseNumber,
  };
}

/** Versioned payload string for piece QR encoding. */
export function pieceLabelQrPayload(fields: PieceLabelQrFields): string {
  if (fields.releaseNumber && fields.partInstanceId) {
    return JSON.stringify({
      v: 3,
      projectId: fields.projectId,
      module: fields.moduleCode,
      piece: fields.workshopId ?? '',
      rel: fields.releaseNumber,
      desc: fields.description.slice(0, 30),
      material: fields.materialCode,
      L: fields.lengthMm,
      W: fields.widthMm,
      pId: fields.partInstanceId,
      ...(fields.itemId ? { item: fields.itemId } : {}),
    });
  }
  return JSON.stringify({
    v: 2,
    projectId: fields.projectId,
    module: fields.moduleCode,
    part: fields.partCode ?? '',
    ...(fields.workshopId ? { piece: fields.workshopId } : {}),
    desc: fields.description.slice(0, 80),
    material: fields.materialCode,
    L: fields.lengthMm,
    W: fields.widthMm,
    ...(fields.partInstanceId ? { pId: fields.partInstanceId } : {}),
    ...(fields.unitIndex ? { uIdx: fields.unitIndex } : {}),
    qty: fields.quantity ?? 1,
    edges: fields.edgeSides ?? '',
    edge: fields.edgeCode ?? '',
    rev: fields.revision ?? '',
  });
}

/** Versioned payload string for module/package QR encoding. */
export function moduleLabelQrPayload(fields: ModuleLabelQrFields): string {
  if (fields.releaseNumber && fields.moduleUnitId) {
    return JSON.stringify({
      v: 3,
      k: 'mod',
      projectId: fields.projectId,
      itemId: fields.itemId,
      uId: fields.moduleUnitId,
      fc: fields.factoryCode,
      mod: fields.moduleCode,
      name: fields.moduleName.slice(0, 30),
      bulto: fields.packageIndex ?? 1,
      tot: fields.totalPackages ?? 1,
      uIdx: fields.unitIndex ?? 1,
      uQty: fields.unitQuantity ?? 1,
      dims: [fields.widthMm ?? 0, fields.heightMm ?? 0, fields.depthMm ?? 0],
      rel: fields.releaseNumber,
    });
  }
  return JSON.stringify({
    v: 2,
    k: 'mod',
    projectId: fields.projectId,
    itemId: fields.itemId,
    ...(fields.moduleUnitId ? { uId: fields.moduleUnitId } : {}),
    fc: fields.factoryCode,
    mod: fields.moduleCode,
    name: fields.moduleName.slice(0, 60),
    bulto: fields.packageIndex ?? 1,
    tot: fields.totalPackages ?? 1,
    uIdx: fields.unitIndex ?? 1,
    uQty: fields.unitQuantity ?? 1,
    dims: [fields.widthMm ?? 0, fields.heightMm ?? 0, fields.depthMm ?? 0],
    rev: fields.revision ?? '',
  });
}

/** Deep-link scheme registered by the mobile app (F091). */
export const PIECE_LABEL_QR_SCHEME = 'muebles';

/**
 * URL variant of the piece payload (F091 / D7).
 */
export function pieceLabelQrPayloadUrl(
  fields: PieceLabelQrFields,
  opts: { readonly host?: string } = {},
): string {
  const base = opts.host
    ? `https://${opts.host.replace(/^https?:\/\//, '').replace(/\/+$/, '')}/scan`
    : `${PIECE_LABEL_QR_SCHEME}://scan`;
  return `${base}#${encodeURIComponent(pieceLabelQrPayload(fields))}`;
}

/**
 * URL variant of the module/package payload.
 */
export function moduleLabelQrPayloadUrl(
  fields: ModuleLabelQrFields,
  opts: { readonly host?: string } = {},
): string {
  const base = opts.host
    ? `https://${opts.host.replace(/^https?:\/\//, '').replace(/\/+$/, '')}/scan`
    : `${PIECE_LABEL_QR_SCHEME}://scan`;
  return `${base}#${encodeURIComponent(moduleLabelQrPayload(fields))}`;
}

const QR_URL_RE = /^(?:https?:\/\/|muebles:\/\/)\S+$/i;

/**
 * Extract the wrapped JSON payload from a deep-link URL, or null when the
 * text is not a QR URL form. Used by parsePieceLabelScan and by the mobile
 * app's link handler.
 */
export function unwrapPieceLabelQrUrl(text: string): string | null {
  const trimmed = text.trim();
  if (!QR_URL_RE.test(trimmed)) return null;
  const hashIdx = trimmed.indexOf('#');
  const fragment = hashIdx >= 0 ? trimmed.slice(hashIdx + 1) : '';
  if (!fragment) return null;
  try {
    return decodeURIComponent(fragment);
  } catch {
    return fragment;
  }
}

/**
 * Parsed scan input for the shop floor (F089 / #240 + Module Scanning).
 * - `payload`: structured piece label QR (v3 exact release, v2, v1 legacy).
 * - `modulePayload`: structured module / package label QR.
 * - `plainCode`: raw text — factory code (`GAB-01-L2`), module code, or piece ref.
 */
export type ParsedPieceLabelScan =
  | { readonly kind: 'payload'; readonly version: 1 | 2 | 3; readonly fields: PieceLabelQrFields; readonly target?: 'piece' }
  | { readonly kind: 'modulePayload'; readonly version: 2 | 3; readonly fields: ModuleLabelQrFields; readonly target: 'module' | 'package' }
  | { readonly kind: 'plainCode'; readonly code: string };

function scanString(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : '';
}

function scanNumber(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Parse a scanned string into a piece/module label payload or plain code.
 * Returns null only for blank input, or JSON that parses but is not a
 * label payload. Broken JSON falls back to plainCode.
 */
export function parsePieceLabelScan(text: string): ParsedPieceLabelScan | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  // Deep-link form first (F091): unwrap the URL, then parse the JSON inside.
  const unwrapped = unwrapPieceLabelQrUrl(trimmed);
  const jsonText = unwrapped ?? trimmed;
  if (!jsonText.startsWith('{')) {
    return { kind: 'plainCode', code: trimmed };
  }
  let parsed: Record<string, unknown>;
  try {
    const value = JSON.parse(jsonText) as unknown;
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { kind: 'plainCode', code: trimmed };
    }
    parsed = value as Record<string, unknown>;
  } catch {
    return { kind: 'plainCode', code: trimmed };
  }

  // 1. Check for Module / Package Label QR (k: 'mod' or fc + itemId)
  if (parsed.k === 'mod' || (parsed.fc && parsed.itemId)) {
    const factoryCode = scanString(parsed.fc);
    const moduleCode = scanString(parsed.mod) || factoryCode;
    const itemId = scanString(parsed.itemId || parsed.item);
    if (!moduleCode && !factoryCode) return null;

    const dims = Array.isArray(parsed.dims) ? parsed.dims : [];
    // A module label whose unit splits into several bultos identifies ONE
    // package of it (production rule: Packaging/Shipping work unidad/bulto).
    // Labels always carry bulto/tot (default 1/1) — multiplicity is the
    // honest discriminator between "the unit" and "one of its bultos".
    const packageIndex = scanNumber(parsed.bulto || parsed.idx) || undefined;
    const totalPackages = scanNumber(parsed.tot || parsed.total) || undefined;
    const isPackage = (totalPackages ?? 1) > 1 || (packageIndex ?? 1) > 1;
    return {
      kind: 'modulePayload',
      version: parsed.v === 3 ? 3 : 2,
      target: isPackage ? 'package' : 'module',
      fields: {
        projectId: scanString(parsed.projectId || parsed.proj),
        itemId,
        factoryCode: factoryCode || moduleCode,
        moduleCode,
        moduleName: scanString(parsed.name || parsed.moduleName),
        moduleUnitId: scanString(parsed.uId) || undefined,
        packageIndex,
        totalPackages,
        unitIndex: scanNumber(parsed.uIdx) || undefined,
        unitQuantity: scanNumber(parsed.uQty) || undefined,
        widthMm: dims[0] ? scanNumber(dims[0]) : null,
        heightMm: dims[1] ? scanNumber(dims[1]) : null,
        depthMm: dims[2] ? scanNumber(dims[2]) : null,
        revision: scanString(parsed.rev) || undefined,
        releaseNumber: scanNumber(parsed.rel) || undefined,
      },
    };
  }

  // 2. Check for Piece Label QR
  const moduleCode = scanString(parsed.module);
  if (!moduleCode) return null;
  const version = parsed.v === 3 ? 3 : parsed.v === 2 ? 2 : 1;
  return {
    kind: 'payload',
    version,
    target: 'piece',
    fields: {
      projectId: scanString(parsed.projectId),
      moduleCode,
      partCode: scanString(parsed.part) || undefined,
      workshopId: scanString(parsed.piece) || undefined,
      description: scanString(parsed.desc),
      materialCode: scanString(parsed.material),
      lengthMm: scanNumber(parsed.L),
      widthMm: scanNumber(parsed.W),
      partInstanceId: scanString(parsed.pId) || undefined,
      itemId: version === 3 ? scanString(parsed.item) || undefined : undefined,
      unitIndex: scanNumber(parsed.uIdx) || undefined,
      quantity: version === 1 ? undefined : Math.max(1, scanNumber(parsed.qty) || 1),
      edgeSides: version === 2 ? scanString(parsed.edges) || undefined : undefined,
      edgeCode: version === 2 ? scanString(parsed.edge) || undefined : undefined,
      revision: version === 2 ? scanString(parsed.rev) || undefined : undefined,
      releaseNumber: version === 3 ? scanNumber(parsed.rel) || undefined : undefined,
    },
  };
}
