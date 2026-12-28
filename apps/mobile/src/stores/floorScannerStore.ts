import { create } from 'zustand';
import * as Haptics from 'expo-haptics';
import {
  DomainError,
  parsePieceLabelScan,
  type ParsedPieceLabelScan,
  type ItemFloorStatus,
  normalizeItemFloorStatus,
  nextItemFloorStatus,
} from '@granete/domain';
import { apiClient } from '../services/apiClient';
import {
  loadActiveProjectId,
  loadItemStatuses,
  loadPendingScans,
  saveActiveProjectId,
  saveItemStatuses,
  savePendingScans,
} from '../services/offlineQueueStorage';

/**
 * Server-backed floor scanner (F089-RN parity).
 *
 * The QR payload carries projectId + moduleCode; the Go `/floor-scan`
 * endpoint resolves the line item (factory code −L2/−L3 aware) and advances
 * its status ATOMICALLY — one row, no project rewrite. Network failures are
 * queued and retried so the shop floor keeps working in dead zones.
 */

export interface FloorScanResolution {
  projectId: string;
  projectName: string;
  itemId: string;
  factoryCode: string;
  moduleCode: string;
  moduleName: string;
  statusBefore: ItemFloorStatus;
  statusAfter: ItemFloorStatus;
  nextStatus: ItemFloorStatus | null;
}

export interface ScannedPieceRecord {
  id: string;
  rawText: string;
  parsed: ParsedPieceLabelScan;
  scannedAt: string;
  /** Last known floor status (server truth when online, optimistic offline). */
  currentStatus: ItemFloorStatus;
  /** Server resolution when the scan reached the legacy item API. */
  resolution?: FloorScanResolution;
  /** Physical resolution (#301): the scan hit a PIECE or UNIT endpoint. */
  physical?: PhysicalScanResolution;
  /** Last error for this scan (offline, unknown module, forbidden…). */
  error?: string;
}

/**
 * Physical scan outcome (#301): the QR identified a piece instance
 * (pId — station advance of its current operation) or a module unit / bulto
 * (uId — unit advance through the assembly gate, server-side).
 */
export interface PhysicalScanResolution {
  kind: 'part' | 'unit';
  projectId: string;
  id: string;
  partCode?: string;
  unitIndex?: number;
  status: string;
  nextStatus?: string;
}

/** Where a parsed QR should be sent: the physical endpoints or legacy scan. */
type ScanTarget =
  | { kind: 'part'; projectId: string; partId: string }
  | { kind: 'unit'; projectId: string; unitId: string; packageCount?: number }
  | { kind: 'legacy'; projectId: string; moduleCode: string };

function scanTargetFor(parsed: ParsedPieceLabelScan, fallbackProjectId: string | null): ScanTarget | null {
  if (parsed.kind === 'payload' && parsed.fields.partInstanceId) {
    if (!parsed.fields.projectId) return null;
    return { kind: 'part', projectId: parsed.fields.projectId, partId: parsed.fields.partInstanceId };
  }
  if (parsed.kind === 'modulePayload' && parsed.fields.moduleUnitId) {
    if (!parsed.fields.projectId) return null;
    // A bulto QR (packageIndex) advances ITS unit; totalPackages rides along
    // so the server can stamp package_count when entering `packaged`.
    return {
      kind: 'unit',
      projectId: parsed.fields.projectId,
      unitId: parsed.fields.moduleUnitId,
      packageCount:
        parsed.target === 'package' ? parsed.fields.totalPackages : undefined,
    };
  }
  const projectId =
    parsed.kind === 'payload' || parsed.kind === 'modulePayload'
      ? parsed.fields.projectId
      : fallbackProjectId;
  const moduleCode =
    parsed.kind === 'payload'
      ? parsed.fields.moduleCode
      : parsed.kind === 'modulePayload'
        ? parsed.fields.factoryCode || parsed.fields.moduleCode
        : parsed.code;
  if (!projectId) return null;
  return { kind: 'legacy', projectId, moduleCode };
}

export interface PendingScan {
  rawText: string;
  advance: boolean;
  at: string;
  /** Direct target for module-label scans (Fase 3 target_status). */
  targetStatus?: ItemFloorStatus;
}

export interface FloorScannerState {
  history: ScannedPieceRecord[];
  activeScan: ScannedPieceRecord | null;
  itemStatuses: Record<string, ItemFloorStatus>;
  /** Scans waiting for connectivity (offline queue). */
  pendingScans: PendingScan[];
  /** Auto-advance scanned pieces to the next floor status (web parity). */
  autoAdvance: boolean;
  /** Active obra for plain-code scans (set from the production queue). */
  activeProjectId: string | null;
  syncing: boolean;
  /** Timestamp of the last processed scan for debounce protection. */
  lastScanTime: number;
  lastScannedText: string | null;

  // Actions
  processScan: (rawText: string, force?: boolean) => Promise<ScannedPieceRecord | null>;
  advanceScan: (record: ScannedPieceRecord) => Promise<void>;
  patchItemFloorStatus: (projectId: string, itemId: string, status?: ItemFloorStatus) => Promise<ItemFloorStatus | null>;
  syncPending: () => Promise<void>;
  /** Restore the persisted offline queue/statuses (call once on app start). */
  hydrateFromStorage: () => Promise<void>;
  setAutoAdvance: (on: boolean) => void;
  setActiveProjectId: (projectId: string | null) => void;
  setActiveScan: (scan: ScannedPieceRecord | null) => void;
  clearHistory: () => void;
  getItemStatus: (itemId?: string) => ItemFloorStatus;
}

interface FloorScanApiResponse {
  project_id: string;
  project_name: string;
  item_id: string;
  factory_code: string;
  module_code: string;
  module_name: string;
  status_before: string;
  status_after: string;
  next_status: string;
}

function toResolution(raw: FloorScanApiResponse): FloorScanResolution {
  return {
    projectId: raw.project_id,
    projectName: raw.project_name,
    itemId: raw.item_id,
    factoryCode: raw.factory_code,
    moduleCode: raw.module_code,
    moduleName: raw.module_name,
    statusBefore: normalizeItemFloorStatus(raw.status_before),
    statusAfter: normalizeItemFloorStatus(raw.status_after),
    nextStatus: raw.next_status ? normalizeItemFloorStatus(raw.next_status) : null,
  };
}

async function haptic(kind: 'success' | 'error' | 'warning') {
  try {
    await Haptics.notificationAsync(
      kind === 'success'
        ? Haptics.NotificationFeedbackType.Success
        : kind === 'error'
          ? Haptics.NotificationFeedbackType.Error
          : Haptics.NotificationFeedbackType.Warning,
    );
  } catch {
    /* haptics unavailable (non-native) */
  }
}

/** Read-only answer about one printed label (#682): never moves work. */
interface LabelScanApiResponse {
  label_id: string;
  kind: 'pieces' | 'modules';
  execution_status?: string | null;
  /** Why the label must not advance work; empty when it may. */
  notice?: string | null;
}

/** #682 — a QR of an exact release: the server says whether it still governs. */
export function isReleaseLabel(parsed: ParsedPieceLabelScan): boolean {
  return parsed.kind !== 'plainCode' && parsed.version === 3;
}

/** A release label is usable only once the server confirmed it is current. */
export function labelAllowsManualStatus(record: ScannedPieceRecord): boolean {
  return !isReleaseLabel(record.parsed) || (record.physical !== undefined && !record.error);
}

function isNetworkError(err: unknown): boolean {
  return err instanceof Error && err.message.includes('Error de red');
}

/** The server did not decide about the scan: it stays queued for later. */
function isTemporaryError(err: unknown): boolean {
  if (isNetworkError(err)) return true;
  const status = err instanceof DomainError ? err.context?.status : undefined;
  return typeof status === 'number' && (status === 401 || status >= 500);
}

function recordId(): string {
  return `${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
}

export const useFloorScannerStore = create<FloorScannerState>((set, get) => ({
  history: [],
  activeScan: null,
  itemStatuses: {},
  pendingScans: [],
  autoAdvance: true,
  activeProjectId: null,
  syncing: false,
  lastScanTime: 0,
  lastScannedText: null,

  getItemStatus: (itemId?: string) => {
    if (!itemId) return 'pending';
    return normalizeItemFloorStatus(get().itemStatuses[itemId]);
  },

  setAutoAdvance: (on) => set({ autoAdvance: on }),
  setActiveProjectId: (projectId) => {
    set({ activeProjectId: projectId });
    saveActiveProjectId(projectId);
  },
  setActiveScan: (scan) => set({ activeScan: scan }),
  clearHistory: () =>
    set({
      history: [],
      activeScan: null,
      pendingScans: [],
      lastScanTime: 0,
      lastScannedText: null,
    }),

  processScan: async (rawText, force = false) => {
    const trimmed = rawText.trim();
    if (!trimmed) return null;

    const now = Date.now();
    // Debounce protection: ignore exact duplicate scan received within 800ms (barcode gun / camera spam)
    if (!force && trimmed === get().lastScannedText && now - get().lastScanTime < 800) {
      return get().activeScan;
    }
    set({ lastScanTime: now, lastScannedText: trimmed });

    const parsed = parsePieceLabelScan(trimmed);
    if (!parsed) return null;

    const advance = get().autoAdvance;
    const target = scanTargetFor(parsed, get().activeProjectId);

    const record: ScannedPieceRecord = {
      id: recordId(),
      rawText: trimmed,
      parsed,
      scannedAt: new Date().toISOString(),
      currentStatus: 'pending',
    };
    set((s) => ({
      history: [record, ...s.history].slice(0, 50),
      activeScan: record,
    }));

    if (!target) {
      record.error =
        'Código sin obra: escaneá la etiqueta QR de una pieza (o fijá una obra activa desde la cola).';
      set((s) => ({
        history: s.history.map((r) => (r.id === record.id ? record : r)),
        activeScan: record,
      }));
      await haptic('warning');
      return record;
    }

    // #682: without auto-advance a release label is only consulted. An
    // identity of a replaced or stopped release answers with its notice.
    if (!advance && (target.kind === 'part' || target.kind === 'unit') && isReleaseLabel(parsed)) {
      const labelId = target.kind === 'part' ? target.partId : target.unitId;
      try {
        const scan = await apiClient.get<LabelScanApiResponse>(
          `/projects/${encodeURIComponent(target.projectId)}/label-scan/${encodeURIComponent(labelId)}`,
        );
        if (scan.notice) {
          record.error = scan.notice;
        } else {
          record.physical = {
            kind: target.kind,
            projectId: target.projectId,
            id: scan.label_id,
            partCode: parsed.kind === 'payload' ? parsed.fields.workshopId : undefined,
            status: scan.execution_status ?? '',
          };
        }
        await haptic(scan.notice ? 'warning' : 'success');
      } catch (err) {
        record.error = isNetworkError(err)
          ? 'Sin conexión: no se pudo consultar si la etiqueta está vigente. No se registró ningún avance.'
          : err instanceof Error
            ? err.message
            : 'No se pudo consultar la etiqueta.';
        await haptic('error');
      }
      set((s) => ({
        history: s.history.map((r) => (r.id === record.id ? { ...record } : r)),
        activeScan: s.activeScan?.id === record.id ? { ...record } : s.activeScan,
      }));
      return record;
    }

    // Physical routing (#301): piece QRs advance the piece's current
    // operation; unit/bulto QRs advance the unit through the server-side
    // assembly gate.
    if (target.kind === 'part' || target.kind === 'unit') {
      try {
        const raw = target.kind === 'part'
          ? await apiClient.post<Record<string, unknown>>(
              `/projects/${encodeURIComponent(target.projectId)}/parts/${encodeURIComponent(target.partId)}/advance`,
              { advance: true, source: 'scan' },
            )
          : await apiClient.post<Record<string, unknown>>(
              `/projects/${encodeURIComponent(target.projectId)}/units/${encodeURIComponent(target.unitId)}/advance`,
              { advance: true, source: 'scan', ...(target.packageCount ? { package_count: target.packageCount } : {}) },
            );
        const part = (raw.part ?? null) as Record<string, unknown> | null;
        const unit = (raw.unit ?? null) as Record<string, unknown> | null;
        record.physical = {
          kind: target.kind,
          projectId: target.projectId,
          id: String(part?.id ?? unit?.id ?? ''),
          partCode: part ? String(part.part_code ?? '') : undefined,
          unitIndex: Number(part?.unit_index ?? unit?.unit_index ?? 0) || undefined,
          status: String(part?.status ?? unit?.status ?? ''),
          nextStatus: raw.next_status ? String(raw.next_status) : undefined,
        };
        set((s) => ({
          history: s.history.map((r) => (r.id === record.id ? { ...record } : r)),
          activeScan: { ...record },
        }));
        await haptic('success');
        return record;
      } catch (err) {
        if (isNetworkError(err)) {
          record.error = 'Sin conexión — guardado para sincronizar.';
          set((s) => {
            const alreadyQueued = s.pendingScans.some((p) => p.rawText === trimmed);
            if (!alreadyQueued) {
              const queue = [
                ...s.pendingScans,
                { rawText: trimmed, advance: true, at: new Date().toISOString() },
              ];
              savePendingScans(queue);
              return {
                pendingScans: queue,
                history: s.history.map((r) => (r.id === record.id ? { ...record } : r)),
                activeScan: { ...record },
              };
            }
            return {
              history: s.history.map((r) => (r.id === record.id ? { ...record } : r)),
              activeScan: { ...record },
            };
          });
          await haptic('warning');
        } else {
          record.error = err instanceof Error ? err.message : 'No se pudo resolver el escaneo.';
          set((s) => ({
            history: s.history.map((r) => (r.id === record.id ? { ...record } : r)),
            activeScan: { ...record },
          }));
          await haptic('error');
        }
        return record;
      }
    }

    const projectId = target.projectId;
    const moduleCode = target.moduleCode;

    const apply = (resolution: FloorScanResolution) => {
      record.resolution = resolution;
      record.currentStatus = resolution.statusAfter;
      set((s) => ({
        itemStatuses: { ...s.itemStatuses, [resolution.itemId]: resolution.statusAfter },
        history: s.history.map((r) => (r.id === record.id ? { ...record } : r)),
        activeScan: { ...record },
      }));
    };

    try {
      const raw = await apiClient.post<FloorScanApiResponse>(
        `/projects/${encodeURIComponent(projectId)}/floor-scan`,
        { module: moduleCode, advance },
      );
      apply(toResolution(raw));
      await haptic(advance && raw.status_after !== raw.status_before ? 'success' : 'success');
      return record;
    } catch (err) {
      if (isNetworkError(err)) {
        // Optimistic local advance; queue for sync.
        record.error = 'Sin conexión — guardado para sincronizar.';
        const next = nextItemFloorStatus(record.currentStatus);
        if (advance && next) record.currentStatus = next;
        set((s) => {
          // Dedupe: same QR already queued offline → keep the first timestamp.
          const alreadyQueued = s.pendingScans.some((p) => p.rawText === trimmed);
          const nextStatuses = {
            ...s.itemStatuses,
            [moduleCode]: record.currentStatus,
          };
          saveItemStatuses(nextStatuses);
          if (!alreadyQueued) {
            const queue = [
              ...s.pendingScans,
              { rawText: trimmed, advance, at: new Date().toISOString() },
            ];
            savePendingScans(queue);
            return {
              itemStatuses: nextStatuses,
              pendingScans: queue,
              history: s.history.map((r) => (r.id === record.id ? { ...record } : r)),
              activeScan: { ...record },
            };
          }
          return {
            itemStatuses: nextStatuses,
            history: s.history.map((r) => (r.id === record.id ? { ...record } : r)),
            activeScan: { ...record },
          };
        });
        await haptic('warning');
      } else {
        record.error =
          err instanceof Error ? err.message : 'No se pudo resolver el escaneo.';
        set((s) => ({
          history: s.history.map((r) => (r.id === record.id ? { ...record } : r)),
          activeScan: { ...record },
        }));
        await haptic('error');
      }
      return record;
    }
  },

  advanceScan: async (record) => {
    const physical = record.physical;
    if (physical && !record.resolution) {
      const path =
        physical.kind === 'part'
          ? `/projects/${encodeURIComponent(physical.projectId)}/parts/${encodeURIComponent(physical.id)}/advance`
          : `/projects/${encodeURIComponent(physical.projectId)}/units/${encodeURIComponent(physical.id)}/advance`;
      try {
        const raw = await apiClient.post<Record<string, unknown>>(path, {
          advance: true,
          source: 'scan',
        });
        const part = (raw.part ?? null) as Record<string, unknown> | null;
        const unit = (raw.unit ?? null) as Record<string, unknown> | null;
        const next: PhysicalScanResolution = {
          ...physical,
          status: String(part?.status ?? unit?.status ?? physical.status),
          nextStatus: raw.next_status ? String(raw.next_status) : undefined,
        };
        set((s) => ({
          history: s.history.map((r) =>
            r.id === record.id ? { ...r, physical: next, error: undefined } : r,
          ),
          activeScan:
            s.activeScan?.id === record.id
              ? { ...s.activeScan, physical: next, error: undefined }
              : s.activeScan,
        }));
        await haptic('success');
      } catch (err) {
        const message = err instanceof Error ? err.message : 'error';
        set((s) => ({
          history: s.history.map((r) => (r.id === record.id ? { ...r, error: message } : r)),
          activeScan: s.activeScan?.id === record.id ? { ...s.activeScan, error: message } : s.activeScan,
        }));
        await haptic('error');
      }
      return;
    }
    const resolution = record.resolution;
    if (!resolution) return;
    try {
      const raw = await apiClient.post<FloorScanApiResponse>(
        `/projects/${encodeURIComponent(resolution.projectId)}/floor-scan`,
        { module: resolution.factoryCode, factory_code: resolution.factoryCode, advance: true },
      );
      const next = toResolution(raw);
      set((s) => ({
        itemStatuses: { ...s.itemStatuses, [next.itemId]: next.statusAfter },
        history: s.history.map((r) =>
          r.id === record.id ? { ...r, resolution: next, currentStatus: next.statusAfter, error: undefined } : r,
        ),
        activeScan:
          s.activeScan?.id === record.id
            ? { ...s.activeScan, resolution: next, currentStatus: next.statusAfter, error: undefined }
            : s.activeScan,
      }));
      await haptic('success');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'error';
      set((s) => ({
        history: s.history.map((r) => (r.id === record.id ? { ...r, error: message } : r)),
        activeScan: s.activeScan?.id === record.id ? { ...s.activeScan, error: message } : s.activeScan,
      }));
      await haptic('error');
    }
  },

  patchItemFloorStatus: async (projectId, itemId, status) => {
    try {
      const res = await apiClient.patch<{
        project_id: string;
        item_id: string;
        floor_status: string;
        next_status: string;
      }>(
        `/projects/${encodeURIComponent(projectId)}/items/${encodeURIComponent(itemId)}/floor-status`,
        status ? { status } : {}
      );
      const normalized = normalizeItemFloorStatus(res.floor_status);
      set((s) => ({
        itemStatuses: { ...s.itemStatuses, [itemId]: normalized },
      }));
      await haptic('success');
      return normalized;
    } catch (err) {
      await haptic('error');
      return null;
    }
  },

  hydrateFromStorage: async () => {
    const [pending, statuses, activeProjectId] = await Promise.all([
      loadPendingScans(),
      loadItemStatuses(),
      loadActiveProjectId(),
    ]);
    set((s) => ({
      pendingScans: pending.length > 0 ? pending : s.pendingScans,
      itemStatuses: Object.keys(statuses).length > 0 ? statuses : s.itemStatuses,
      activeProjectId: activeProjectId ?? s.activeProjectId,
    }));
  },

  syncPending: async () => {
    const { pendingScans, syncing } = get();
    if (syncing || pendingScans.length === 0) return;
    set({ syncing: true });
    // Each scan leaves the queue as soon as it is resolved, so whatever is
    // scanned while this runs (even the same label again) is kept.
    const settle = (done: PendingScan) => {
      const pendingScans = get().pendingScans.filter((scan) => scan !== done);
      savePendingScans(pendingScans);
      set({ pendingScans });
    };
    for (const pending of pendingScans) {
      const parsed = parsePieceLabelScan(pending.rawText);
      const target = parsed ? scanTargetFor(parsed, get().activeProjectId) : null;
      if (!target) {
        settle(pending); // unresolvable offline scan — drop silently
        continue;
      }
      try {
        if (target.kind === 'part') {
          await apiClient.post(
            `/projects/${encodeURIComponent(target.projectId)}/parts/${encodeURIComponent(target.partId)}/advance`,
            { advance: pending.advance, source: 'scan' },
          );
        } else if (target.kind === 'unit') {
          await apiClient.post(
            `/projects/${encodeURIComponent(target.projectId)}/units/${encodeURIComponent(target.unitId)}/advance`,
            {
              advance: pending.advance,
              source: 'scan',
              ...(target.packageCount ? { package_count: target.packageCount } : {}),
            },
          );
        } else {
          await apiClient.post(`/projects/${encodeURIComponent(target.projectId)}/floor-scan`, {
            module: target.moduleCode,
            advance: pending.advance,
            ...(pending.targetStatus
              ? { target_status: pending.targetStatus }
              : {}),
          });
        }
        settle(pending);
      } catch (err) {
        if (isTemporaryError(err)) continue;
        settle(pending);
        // #682: the server refused it (for example, the label belongs to a
        // replaced release). It leaves the queue, but never in silence.
        const reason = err instanceof Error ? err.message : 'el servidor lo rechazó';
        const refused: ScannedPieceRecord = {
          id: recordId(),
          rawText: pending.rawText,
          parsed: parsed as ParsedPieceLabelScan,
          scannedAt: pending.at,
          currentStatus: 'pending',
          error: `El escaneo guardado sin conexión no se registró: ${reason}`,
        };
        set((s) => ({
          history: [refused, ...s.history.filter((r) => r.rawText !== pending.rawText || !r.error)].slice(0, 50),
          activeScan: refused,
        }));
        await haptic('error');
      }
    }
    set({ syncing: false });
  },
}));
