/**
 * Hardware catalog ABM — list + search + chips + modal SM (F020).
 * F117 split: form lives in HardwareFormModal; actions unified on row hover.
 */

import {
  useId,
  useMemo,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import type {
  Agregado,
  Hardware,
  OptionGroup,
  HardwareCategoryNode,
  HardwareKitCreateRequest,
  HardwareKitResult,
  KitPartPlacementConfig,
  DrawerFamilySummary,
} from '@granete/domain';
import {
  accessoryKitMemberHardwareIds,
  confirmDrawerFamilyLabels,
  drawerFamilyEditDraft,
  drawerFamilies,
  drawerFamilyMemberHardwareIds,
  UNCATEGORIZED_FILTER,
  effectiveVariantLabel,
  isDrawerSystemAgregado,
  ValidationError,
  countMachiningOperations,
  ensureAgregadoKitParts,
  filterHardwareByCategory,
  formatKitPartPlacementLabel,
  isHardwareKitPart,
  validateMachiningProfile,
  validateHingeDemandTable,
  suggestDuplicateCode,
  syncAgregadoWithKitParts,
} from '@granete/domain';
import type { HardwareAssetService, WorkshopKitTemplateRow } from '@granete/storage';
import type { CategoryDraft } from '../../modules/moduleHelpers';
import { CategoryTree } from '../ambient/AmbientCategoryTree';
import { HardwareCategoryModals } from './HardwareCategoryModals';
import { Copy, Eye, EyeOff, PackagePlus, Pencil, Plus, SearchX, Settings2, Trash2 } from 'lucide-react';
import {
  ConfirmDialog,
  CatalogImage,
  EmptyState,
  formatMoneyDisplay,
  Modal,
  PageHeader,
  PageToolbar,
  SearchInput,
  StatusChips,
  useDebouncedValue,
  useRoutableEntitySelection,
  WorkspaceTabs,
} from '../../common';
import { DrawerFamiliesView } from './familyView/DrawerFamiliesView';
import { DrawerFamilyGroups, type DrawerFamilyGroup } from './familyView/DrawerFamilyGroups';
import {
  filterCatalogItems,
  type CatalogStatusFilter,
  validateNonNegativeNumber,
  validateRequiredName,
  validateUniqueCode,
} from '../catalogHelpers';
import { HardwareTypePickerModal, type HardwareCreateType } from './HardwareTypePickerModal';
import { HardwareSystemHeightAddModal } from './HardwareSystemHeightAddModal';
import { DrawerFamilyEditModal, type DrawerFamilyEditOutcome } from './familyView/DrawerFamilyEditModal';
import { DrawerFamilyRemoveHeightModal, type RemoveHeightOutcome } from './familyView/DrawerFamilyRemoveHeightModal';
import { ActiveBadge, CatalogTable, type CatalogColumn } from '../CatalogTable';
import { HardwareFormModal } from './HardwareFormModal';
import { HardwareKitWizardModal } from './HardwareKitWizardModal';
import { HardwareKitSystemWizardModal } from './HardwareKitSystemWizardModal';
import { uploadHardwareAssetBinding } from '@granete/storage';
import { KitTemplateEditorModal } from './KitTemplateEditorModal';
import { kitPartDraftWithModel } from './kitPartModel';
import {
  UNIT_LABELS,
  type HardwareDraft,
  emptyDraft,
  hingeDemandFromDraft,
  toDraft,
} from './hardwareDraft';

export type { HardwareDraft };

import '../catalogs.css';

export interface HardwareCatalogProps {
  readonly hardware: readonly Hardware[];
  readonly onCreate: (draft: HardwareDraft) => void | Promise<void>;
  readonly onUpdate: (id: string, draft: HardwareDraft) => void | Promise<void>;
  readonly onDeactivate: (id: string) => void | Promise<void>;
  readonly onReactivate: (id: string) => void | Promise<void>;
  /** #1615: physical delete; omitted when the role cannot mutate the catalog. */
  readonly onDelete?: (id: string, options: { readonly deleteParts: boolean }) => void | Promise<void>;
  readonly openEntityId?: string | null;
  readonly onSelectionChange?: (id: string | null) => void;
  /** F035: hide ABM when false. */
  readonly canMutate?: boolean;
  readonly showCosts?: boolean;
  /** #667 M2: 3D asset service for uploads, listings and retirements */
  readonly assetService?: HardwareAssetService;
  /** Optional callback to reload catalog on readback failure */
  readonly onReload?: () => Promise<void>;
  /** F042: upload catalog image. */
  readonly onUploadImage?: (file: File) => Promise<string>;
  /** #1416: kit wizard — creates kit + design parts + drawer agregado. */
  readonly onCreateKit?: (req: HardwareKitCreateRequest) => Promise<HardwareKitResult>;
  /** #1416: agregado codes for the wizard's fail-closed collision check. */
  readonly agregadoCodes?: readonly string[];
  /** #1422 slice 2: plantillas de juego del taller para el asistente. */
  readonly kitTemplates?: readonly WorkshopKitTemplateRow[];
  readonly kitTemplatesStatus?: { readonly loading: boolean; readonly notice: string | null };
  readonly onSaveKitTemplate?: (row: WorkshopKitTemplateRow) => Promise<WorkshopKitTemplateRow>;
  readonly onDeleteKitTemplate?: (id: string, expectedVersion: number) => Promise<void>;
  readonly onReloadKitTemplates?: () => Promise<void>;
  /** #1418 restante (perfección): catálogo de agregados para el link kit→diseño. */
  readonly agregados?: readonly Agregado[];
  /** Actualiza la receta del agregado asociado al kit cuando cambian sus partes (#1422 / #1435). */
  readonly onUpdateAgregado?: (agregado: Agregado) => void | Promise<void>;
  readonly resolveImageUrl?: (url: string | undefined) => string | undefined;
  /** #1507: árbol de subgrupos de herrajes + su ABM (mismo patrón que tableros F142). */
  readonly hardwareCategories?: readonly HardwareCategoryNode[];
  readonly onCreateCategory?: (draft: CategoryDraft) => void;
  readonly onUpdateCategory?: (id: string, draft: CategoryDraft) => void;
  readonly onDeleteCategory?: (id: string) => void;
  /** #1519 F2: accesorios del juego — grupos vinculados al kit + su ABM inline. */
  readonly optionGroups?: readonly OptionGroup[];
  readonly onCreateOptionGroup?: (draft: { code: string; name: string; required: boolean; kitHardwareId: string }) => void;
  readonly onUpdateOptionGroup?: (id: string, draft: { code: string; name: string; required: boolean; optionIds: string[]; kitHardwareId: string }) => void;
  readonly onDeleteOptionGroup?: (id: string) => Promise<void> | void;
  /** #1546 M4: sistema generador — asistente + acción del store. */
  readonly onCreateKitSystem?: (
    req: import('@granete/domain').HardwareKitSystemCreateRequest,
  ) => Promise<import('@granete/domain').HardwareKitResult>;
  /** #1596 alcance 3: alta de inserto para un juego — una mutación con el selector. */
  readonly onCreateInserto?: (
    draft: HardwareDraft,
    kitId: string,
    selectorName?: string,
  ) => Promise<string>;
  /** #1596 alcance 10: añadir altura faltante a un sistema existente. */
  readonly onAddSystemHeight?: (req: {
    readonly agregadoId: string;
    readonly heightCode: string; // #1633: etiqueta de altura
    /** #1633: altura interior mínima de la altura nueva (dato, no la tabla Blum). */
    readonly khMinMm: number;
    readonly backHeightMm?: number;
    readonly kitCostPerUnit: number;
    readonly widthMm: number;
    readonly depthMm: number;
    readonly designs?: Record<string, import('@granete/domain').HardwareVisualAssetBinding>;
    readonly eligibilityGroup?: import('@granete/domain').HardwareKitSystemEligibilityRequest;
    /** #1625: insertos de la altura E. */
    readonly insertos?: readonly import('@granete/domain').HardwareKitSystemAccessory[];
  }) => Promise<unknown>;
  /** #1633 «Editar familia»: guardado transaccional; 'stale' ante un 412. */
  readonly onEditDrawerFamily?: (edit: import('@granete/domain').DrawerFamilyEdit) => Promise<DrawerFamilyEditOutcome>;
  /** #1633: trae la familia fresca del servidor («Recargar» del 412). */
  readonly onRefreshDrawerFamily?: (agregadoId: string) => Promise<void>;
  /** #1633 «Quitar altura»: ¿se puede? (el servidor dice la razón si no). */
  readonly onCheckDrawerFamilyHeightRemoval?: (
    agregadoId: string,
    kitHardwareId: string,
  ) => Promise<{ readonly removable: boolean; readonly reason?: string }>;
  /** #1633 «Quitar altura»: variante, juego y selector, en una transacción. */
  readonly onRemoveDrawerFamilyHeight?: (agregadoId: string, kitHardwareId: string) => Promise<RemoveHeightOutcome>;
  /** #1651: «Actualizar precios» (server-backed, rendered by the shell). */
  readonly priceUpdateAction?: ReactNode;
}

// K4 #1032: same workshop-facing labels as the form's shape select — the
// internal enum value never reaches the user.
const PREVIEW_SHAPE_LABELS_ES: Readonly<Record<string, string>> = {
  knob: 'Tirador (perilla)',
  'bar-pull': 'Tirador (barra)',
  'cup-pull': 'Tirador (copa)',
  hinge: 'Bisagra',
  slide: 'Corredera',
  rail: 'Riel',
  leg: 'Pata',
};

export function HardwareCatalog({
  hardware,
  onCreate,
  onUpdate,
  onDeactivate,
  onReactivate,
  onDelete,
  openEntityId = null,
  onSelectionChange,
  canMutate = true,
  priceUpdateAction,
  showCosts = true,
  assetService,
  onReload,
  onUploadImage,
  onCreateKit,
  agregadoCodes = [],
  agregados = [],
  onUpdateAgregado,
  kitTemplates = [],
  kitTemplatesStatus,
  onSaveKitTemplate,
  onDeleteKitTemplate,
  onReloadKitTemplates,
  resolveImageUrl = (u) => u,
  hardwareCategories = [],
  onCreateCategory,
  onUpdateCategory,
  onDeleteCategory,
  optionGroups,
  onCreateOptionGroup,
  onUpdateOptionGroup,
  onDeleteOptionGroup,
  onCreateKitSystem,
  onCreateInserto,
  onAddSystemHeight,
  onEditDrawerFamily,
  onRefreshDrawerFamily,
  onCheckDrawerFamilyHeightRemoval,
  onRemoveDrawerFamilyHeight,
}: HardwareCatalogProps): ReactNode {
  const formId = useId();
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search);
  const [status, setStatus] = useState<CatalogStatusFilter>('active');
  // #1633 s2c-2: vista par «Familias de cajón» (UX Brief): las familias con
  // su matriz alturas × insertos, sin tocar la lista de herrajes.
  const [view, setView] = useState<'hardware' | 'families'>('hardware');
  // #1507: filtro por subgrupo de herrajes (null = todas).
  const [categoryFilter, setCategoryFilter] = useState<string | null>(null);
  const [manageCategoriesOpen, setManageCategoriesOpen] = useState(false);
  const hardwareIds = useMemo(() => hardware.map((h) => h.id), [hardware]);
  const { selectedId: expandedId, toggleSelectedId } =
    useRoutableEntitySelection({
      openEntityId,
      onSelectionChange,
      knownIds: hardwareIds,
    });
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<HardwareDraft>(emptyDraft);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // K2 #1032: destructive actions ask first; the row button only requests.
  const [confirmDeactivate, setConfirmDeactivate] = useState<Hardware | null>(null);
  // #1615: physical delete confirmation (kit parts cascade is explicit).
  const [confirmDelete, setConfirmDelete] = useState<Hardware | null>(null);
  const [deleteParts, setDeleteParts] = useState(false);
  // K4 #1032: saved identity for the modal title (stable while fields change).
  const editingHardware = editingId
    ? (hardware.find((h) => h.id === editingId) ?? null)
    : null;
  // #1633 s2c-2: familias de cajón para la vista «Familias de cajón».
  const families = useMemo(
    () => drawerFamilies(agregados, { hardware, optionGroups: optionGroups ?? [] }),
    [agregados, hardware, optionGroups],
  );
  // #1596 alcance 10: el sistema (ensamble -CAJON con variantes) al que
  // pertenece el kit en edición, si lo hay.
  const editingKitSystem = useMemo(() => {
    if (!editingHardware) return null;
    for (const a of agregados) {
      // #1633: el sistema es un dato (marcador) y la altura su etiqueta;
      // editar el número ya no hace «desaparecer» la altura.
      if (!isDrawerSystemAgregado(a)) continue;
      for (const vs of a.variantSets ?? []) {
        const variant = vs.variants.find(
          (v) =>
            v.hardwareId === editingHardware.id ||
            v.commercialKitHardwareId === editingHardware.id,
        );
        if (!variant) continue;
        const heights = vs.variants.map(effectiveVariantLabel).filter(Boolean);
        return { agregado: a, heights, ownHeight: effectiveVariantLabel(variant) };
      }
    }
    return null;
  }, [editingHardware, agregados]);
  const [readbackError, setReadbackError] = useState<string | null>(null);
  // #1416: kit wizard («Juego de herraje»).
  const [kitWizardOpen, setKitWizardOpen] = useState(false);
  // #1546 M4: asistente del sistema generador (absorbido por el picker #1596).
  const [systemWizardOpen, setSystemWizardOpen] = useState(false);
  // #1596 alcance 1: el alta empieza por el tipo — un solo «Nuevo».
  const [typePickerOpen, setTypePickerOpen] = useState(false);
  // #1596 alcance 10: sistema al que se le añade una altura.
  const [systemHeightFor, setSystemHeightFor] = useState<Agregado | null>(null);
  // #1633 «Editar familia»: el borrador se arma del catálogo ACTUAL en cada
  // render (tras «Recargar» el modal lo adopta sin perder lo escrito).
  const [editFamilyId, setEditFamilyId] = useState<string | null>(null);
  const [removeHeightFamilyId, setRemoveHeightFamilyId] = useState<string | null>(null);
  const editFamilyDraft = useMemo(() => {
    if (!editFamilyId) return null;
    const agr = agregados.find((a) => a.id === editFamilyId);
    if (!agr) return null;
    const r = drawerFamilyEditDraft(agr, hardware);
    return 'draft' in r ? r.draft : null;
  }, [editFamilyId, agregados, hardware]);
  // #1422 slice 2: editor de plantillas del taller (desde el asistente).
  const [templateEditorOpen, setTemplateEditorOpen] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState<WorkshopKitTemplateRow | null>(null);
  // #1422 slice 1 revisión owner: las partes de diseño NUNCA son filas sueltas
  // — viven anidadas dentro del card expandido de su kit (como un XML:
  // <kit><parte/><parte/></kit>). Sólo la búsqueda las lista planas para poder
  // encontrarlas; el chip anterior se elimina.
  const partsByKit = useMemo(() => {
    const map = new Map<string, Hardware[]>();
    for (const h of hardware) {
      if (!h.kitHardwareId) continue;
      const list = map.get(h.kitHardwareId) ?? [];
      list.push(h);
      map.set(h.kitHardwareId, list);
    }
    return map;
  }, [hardware]);
  const kitById = useMemo(() => new Map(hardware.map((h) => [h.id, h] as const)), [hardware]);
  // #1418 restante: kit → agregado de diseño (la receta cuyo kit es este herraje).
  const designByKit = useMemo(() => {
    const map = new Map<string, Agregado>();
    for (const a of agregados) {
      if (a.commercialKitHardwareId && !map.has(a.commercialKitHardwareId)) {
        map.set(a.commercialKitHardwareId, a);
      }
    }
    for (const a of agregados) {
      for (const rm of a.rigidMembers ?? []) {
        const hwId = rm.source.fixed?.hardwareId;
        if (!hwId) continue;
        const part = kitById.get(hwId);
        if (part?.kitHardwareId && !map.has(part.kitHardwareId)) {
          map.set(part.kitHardwareId, a);
        }
      }
    }
    // #1493: kits declarados por VARIANTE (una altura Blum MERIVOBOX = un kit)
    // también ligan la receta al kit.
    for (const a of agregados) {
      for (const vs of a.variantSets ?? []) {
        for (const v of vs.variants ?? []) {
          if (v.commercialKitHardwareId && !map.has(v.commercialKitHardwareId)) {
            map.set(v.commercialKitHardwareId, a);
          }
        }
      }
    }
    return map;
  }, [agregados, kitById]);

  /** #1422 owner: badge fija/móvil de una parte, leído de la receta del kit o de la parte. */
  const membershipBadgeOf = (part: Hardware): string | null => {
    const recipe = part.kitHardwareId ? designByKit.get(part.kitHardwareId) : undefined;
    const member = recipe?.rigidMembers?.find(
      (m) => m.source.fixed?.hardwareId === part.id,
    );
    const actor = part.designParts?.[0]?.actorMembership || member?.actorMembership;
    if (!actor) return null;
    if (actor === 'body') return 'Fija al mueble';
    if (actor === 'actor:drawer') return 'Móvil — sale con el cajón';
    return 'Móvil — abre con la puerta';
  };

  // #1507: counts del árbol por subgrupo (nodo + descendientes) + sin categoría.
  const categoryFilterCounts = useMemo(() => {
    const byCategoryId = new Map<string, number>();
    for (const cat of hardwareCategories) {
      byCategoryId.set(
        cat.id,
        filterHardwareByCategory(hardware, cat.id, hardwareCategories).length,
      );
    }
    return {
      all: hardware.length,
      uncategorized: filterHardwareByCategory(
        hardware,
        UNCATEGORIZED_FILTER,
        hardwareCategories,
      ).length,
      byCategoryId,
    };
  }, [hardware, hardwareCategories]);

  const searching = debouncedSearch.trim() !== '';
  const filteredRows = useMemo(
    () =>
      filterCatalogItems(
        filterHardwareByCategory(hardware, categoryFilter, hardwareCategories),
        {
          status,
          query: debouncedSearch,
        },
      ).filter((h) => !isHardwareKitPart(h) || debouncedSearch.trim() !== ''),
    [hardware, categoryFilter, hardwareCategories, status, debouncedSearch],
  );
  // #1633 (Brief, supuesto 6): juegos e insertos de una familia de cajón no
  // van sueltos — la familia los agrupa en una card. La búsqueda los lista
  // planos, cada uno con su familia.
  const familyByMember = useMemo(() => {
    const map = new Map<string, DrawerFamilySummary>();
    for (const f of families) {
      for (const id of drawerFamilyMemberHardwareIds(f)) if (!map.has(id)) map.set(id, f);
    }
    return map;
  }, [families]);
  const rows = useMemo(
    () => (searching ? filteredRows : filteredRows.filter((h) => !familyByMember.has(h.id))),
    [searching, filteredRows, familyByMember],
  );
  const familyGroups = useMemo((): DrawerFamilyGroup[] => {
    if (searching) return [];
    const counts = new Map<string, { kits: number; inserts: number }>();
    for (const h of filteredRows) {
      const f = familyByMember.get(h.id);
      if (!f) continue;
      const c = counts.get(f.agregadoId) ?? { kits: 0, inserts: 0 };
      if (f.heights.some((x) => x.kit?.id === h.id)) c.kits += 1;
      else c.inserts += 1;
      counts.set(f.agregadoId, c);
    }
    return families.flatMap((family) => {
      const c = counts.get(family.agregadoId);
      return c ? [{ family, ...c }] : [];
    });
  }, [searching, filteredRows, familyByMember, families]);
  const [selectedFamilyId, setSelectedFamilyId] = useState<string | null>(null);

  const closeModal = () => {
    setModalOpen(false);
    setEditingId(null);
    setDraft(emptyDraft());
    setError(null);
  };

  const startCreate = () => {
    setEditingId(null);
    setDraft(emptyDraft());
    setError(null);
    setTypePickerOpen(true);
  };

  /**
   * #1596 alcance 1: el picker por tipo abre la forma correspondiente. El
   * tipo «Juego» se abre en sus dos variantes internas (asistentes absorbidos
   * — decisión 6/7); par/inserto prefiguran el draft (unidad pieza fija).
   */
  const startCreateOfType = (
    type: HardwareCreateType,
    opts?: { readonly insertoKitId?: string; readonly variant?: 'system' | 'simple' },
  ) => {
    setTypePickerOpen(false);
    if (type === 'kit') {
      setError(null);
      if (opts?.variant === 'system') {
        setSystemWizardOpen(true);
      } else {
        onReloadKitTemplates?.();
        setKitWizardOpen(true);
      }
      return;
    }
    const next = emptyDraft();
    next.itemType = type;
    if (type === 'pair' || type === 'inserto') {
      next.unit = 'piece';
      if (type === 'inserto' && opts?.insertoKitId) {
        next.insertoKitId = opts.insertoKitId;
        const kit = hardware.find((h) => h.id === opts.insertoKitId);
        if (kit) {
          const group = (optionGroups ?? []).find(
            (og) => og.kind === 'hardware' && og.kitHardwareId === kit.id,
          );
          if (!group) next.insertoSelectorName = `Insertos de ${kit.name}`;
        }
      }
    }
    setEditingId(null);
    setDraft(next);
    setError(null);
    setModalOpen(true);
  };

  const startEdit = (item: Hardware) => {
    setEditingId(item.id);
    setDraft(toDraft(item));
    setError(null);
    setModalOpen(true);
  };

  // K2 #1032: duplicate via the create flow — prefilled, disambiguated code.
  const startDuplicate = (item: Hardware) => {
    const next = toDraft(item);
    next.code = suggestDuplicateCode(item.code, hardware.map((h) => h.code));
    next.name = `${item.name} (copia)`;
    setEditingId(null);
    setDraft(next);
    setError(null);
    setModalOpen(true);
  };

  const syncKitAgregado = (kitId: string, updatedParts: readonly Hardware[]) => {
    if (!onUpdateAgregado) return;
    const recipe = designByKit.get(kitId);
    if (!recipe) return;
    // #1493: kit ligado por variante ⇒ sync ADITIVO. Review #1494 slice 2:
    // el mismo guard mixto del store — si la receta TAMBIÉN declara kits por
    // variante, el espejo destructivo del kit a nivel agregado borraría en
    // silencio las partes de los otros kits; en esa combinación manda el
    // sync aditivo.
    const declaresAnyVariantKit = (recipe.variantSets ?? []).some((vs) =>
      (vs.variants ?? []).some((v) => (v.commercialKitHardwareId ?? '').trim() !== ''),
    );
    // #1613: los miembros de grupos accesorios linkeados al kit (Galería/
    // Boxcap/Boxcover) son elecciones consumibles — el sync de guardado
    // jamás los persiste como partes fijas de la receta.
    const excluded = accessoryKitMemberHardwareIds(hardware, optionGroups, kitId);
    const synced =
      recipe.commercialKitHardwareId === kitId && !declaresAnyVariantKit
        ? syncAgregadoWithKitParts(recipe, updatedParts, excluded)
        : ensureAgregadoKitParts(recipe, updatedParts, excluded);
    void onUpdateAgregado(synced);
  };

  // #1422 owner: edición del kit → partes indentadas dentro del formulario.
  const openKitPart = (part: Hardware) => {
    closeModal();
    startEdit(part);
  };
  const removeKitPart = (part: Hardware) => {
    const draft = toDraft(part);
    delete draft.kitHardwareId;
    void onUpdate(part.id, draft);
    if (part.kitHardwareId) {
      const remaining = (partsByKit.get(part.kitHardwareId) ?? []).filter((p) => p.id !== part.id);
      syncKitAgregado(part.kitHardwareId, remaining);
    }
  };
  const linkExistingPartToKit = (kit: Hardware, partId: string) => {
    const targetPart = hardware.find((h) => h.id === partId);
    if (!targetPart) return;
    const draft = toDraft(targetPart);
    draft.kitHardwareId = kit.id;
    void onUpdate(targetPart.id, draft);
    const currentParts = partsByKit.get(kit.id) ?? [];
    if (!currentParts.some((p) => p.id === targetPart.id)) {
      syncKitAgregado(kit.id, [...currentParts, { ...targetPart, kitHardwareId: kit.id }]);
    }
  };
  const changeKitPartModel = async (part: Hardware, model: Hardware) => {
    await onUpdate(part.id, kitPartDraftWithModel(part, model));
  };
  const addKitPart = (kit: Hardware) => {
    const existing = new Set(hardware.map((h) => h.code));
    let n = (partsByKit.get(kit.id)?.length ?? 0) + 1;
    while (existing.has(`${kit.code}-P${n}`)) n += 1;
    const next = emptyDraft();
    next.code = `${kit.code}-P${n}`;
    next.name = `${kit.name} — Parte ${n}`;
    next.unit = 'piece';
    next.costPerUnit = 0;
    next.kitHardwareId = kit.id;
    closeModal();
    setEditingId(null);
    setDraft(next);
    setError(null);
    setModalOpen(true);
  };

  const updateKitPartConfig = (part: Hardware, nextCfg: KitPartPlacementConfig) => {
    const nextDesignParts = [
      {
        componentName: part.code,
        actorMembership: nextCfg.actorMembership,
        label: formatKitPartPlacementLabel(nextCfg),
        finishKey: '',
      },
    ];
    const partDraft = toDraft(part);
    partDraft.designParts = nextDesignParts;
    void onUpdate(part.id, partDraft);
    if (part.kitHardwareId) {
      const currentParts = partsByKit.get(part.kitHardwareId) ?? [];
      const updatedParts = currentParts.map((p) =>
        p.id === part.id
          ? {
              ...p,
              designParts: [
                {
                  componentName: part.code,
                  actorMembership: nextCfg.actorMembership,
                  label: formatKitPartPlacementLabel(nextCfg),
                },
              ],
            }
          : p,
      );
      syncKitAgregado(part.kitHardwareId, updatedParts);
    }
  };

  const validate = (): string | null => {
    const codeErr = validateUniqueCode(
      draft.code,
      hardware,
      editingId ?? undefined,
    );
    if (codeErr) return codeErr;
    const nameErr = validateRequiredName(draft.name);
    if (nameErr) return nameErr;
    const costErr = validateNonNegativeNumber(draft.costPerUnit, 'Costo unitario');
    if (costErr) return costErr;
    // #1453 F1: the canonical bounding box travels complete or empty.
    const dimFilled = [
      draft.dimensionWidthMm,
      draft.dimensionHeightMm,
      draft.dimensionDepthMm,
    ].filter((v) => v.trim() !== '').length;
    if (dimFilled !== 0 && dimFilled !== 3) {
      return 'Las dimensiones W×H×D van completas o vacías — completá las tres o dejá las tres en blanco';
    }
    if (dimFilled === 3) {
      const nums = [
        Number(draft.dimensionWidthMm),
        Number(draft.dimensionHeightMm),
        Number(draft.dimensionDepthMm),
      ];
      if (nums.some((n) => !Number.isFinite(n) || n <= 0)) {
        return 'Las dimensiones W×H×D deben ser mayores a 0 mm';
      }
    }
    if (draft.machining && draft.machining.parts.length > 0) {
      try {
        validateMachiningProfile(draft.machining);
      } catch (err) {
        if (err instanceof ValidationError) return err.message;
        throw err;
      }
    }
    // #1579: la tabla de bisagras por altura — filas completas y la misma
    // validación que el servidor (nunca un ida y vuelta para un error obvio).
    if ((draft.hingeDemandRows ?? []).length > 0) {
      const emptyBand = draft.hingeDemandRows!.findIndex(
        (row) => row.upToHeightMm.trim() === '' || row.hinges.trim() === '',
      );
      if (emptyBand >= 0) {
        return `Completá el alto y la cantidad de la banda ${emptyBand + 1} de la tabla de bisagras, o quitá la fila`;
      }
      const tableError = validateHingeDemandTable(hingeDemandFromDraft(draft));
      if (tableError) return `${tableError.charAt(0).toUpperCase()}${tableError.slice(1)}`;
    }
    return null;
  };

  /**
   * #1596: el payload del alta lleva el componentName de la fila 0 de
   * designParts normalizado al código (el placeholder del mount no viaja).
   * El store re-normaliza al persistir — acá es para que lo que el caller
   * recibe ya sea el registro final.
   */
  const normalizeTypedDraft = (d: HardwareDraft): HardwareDraft => {
    if (
      (d.itemType === 'pair' || d.itemType === 'inserto') &&
      d.designParts &&
      d.designParts.length > 0
    ) {
      const code = d.code.trim();
      const first = d.designParts[0]!;
      if (code && (first.componentName === 'par' || first.componentName.trim() === '')) {
        return {
          ...d,
          designParts: [{ ...first, componentName: code }, ...d.designParts.slice(1)],
        };
      }
    }
    return d;
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const err = validate();
    if (err) {
      setError(err);
      return;
    }
    setError(null);
    setSaving(true);
    setReadbackError(null);
    const payload = normalizeTypedDraft(draft);
    try {
      if (editingId) {
        await onUpdate(editingId, payload);
      } else if (payload.itemType === 'inserto' && payload.insertoKitId) {
        // #1596 alcance 3: herraje + selector del juego en UNA mutación —
        // si el vínculo falla, nada queda a medias y el error es visible.
        if (!onCreateInserto) {
          throw new Error('No podés modificar el catálogo en esta sesión.');
        }
        // Review B2: identidad del inserto decidida UNA vez — reintentos
        // reutilizan el id (convergen con lo ya persistido a mitad).
        if (!payload.insertoPendingId) {
          payload.insertoPendingId = crypto.randomUUID();
          setDraft(payload);
        }
        await onCreateInserto(payload, payload.insertoKitId, payload.insertoSelectorName || undefined);
      } else {
        await onCreate(payload);
      }
      closeModal();
    } catch (err: unknown) {
      // Keep modal open, keep draft and previous binding intact (prompt §5.3)
      const msg = err instanceof Error ? err.message : 'Error al guardar los cambios';
      setError(msg);
    } finally {
      setSaving(false);
    }
  };

  const columns: CatalogColumn<Hardware>[] = useMemo(
    () => [
      {
        key: 'image',
        header: 'Foto',
        render: (r) => (
          <CatalogImage
            src={resolveImageUrl(r.imageUrl)}
            alt={r.name}
            size="sm"
          />
        ),
      },
      {
        key: 'code',
        header: 'Código',
        render: (r) => <span className="catalog-hw-code">{r.code}</span>,
      },
      {
        key: 'name',
        header: 'Nombre',
        render: (r) => {
          const parts = partsByKit.get(r.id);
          const kit = r.kitHardwareId ? kitById.get(r.kitHardwareId) : undefined;
          const family = familyByMember.get(r.id) ?? (kit ? familyByMember.get(kit.id) : undefined);
          return (
            <span className="catalog-hw-name">
              {r.name}
              {family ? (
                <span className="catalog-badge catalog-badge--part" data-testid={`hardware-family-badge-${r.code}`}>
                  Familia {family.name}
                </span>
              ) : null}
              {parts && parts.length > 0 ? (
                <span
                  className="catalog-badge catalog-badge--kit"
                  data-testid={`hardware-kit-parts-badge-${r.code}`}
                >
                  {parts.length} {parts.length === 1 ? 'parte' : 'partes'} de diseño
                </span>
              ) : null}
              {kit ? (
                <span className="catalog-badge catalog-badge--part">
                  Parte de {kit.code}
                </span>
              ) : null}
              {r.pieces && r.pieces.length > 0 ? (
                <span
                  className="catalog-badge catalog-badge--kit"
                  data-testid={`hardware-pieces-badge-${r.code}`}
                >
                  {r.pieces.length} pieza{r.pieces.length === 1 ? '' : 's'} D/I/C
                </span>
              ) : null}
            </span>
          );
        },
      },
      {
        key: 'unit',
        header: 'Unidad',
        render: (r) => UNIT_LABELS[r.unit],
      },
      {
        key: 'cost',
        header: 'Costo unit.',
        numeric: true,
        // #1641: $0 se lee como error de datos — el estado real es «aún no
        // tiene precio», y se dice; el título lleva el detalle completo.
        render: (r) =>
          r.costPerUnit > 0 ? (
            formatMoneyDisplay(r.costPerUnit)
          ) : (
            <span
              className="catalog-hw-price-missing"
              title={`${r.code}: todavía no tiene precio`}
            >
              — falta precio
            </span>
          ),
      },
      {
        key: 'status',
        header: 'Estado',
        render: (r) => <ActiveBadge active={r.active} />,
      },
    ],
    [resolveImageUrl, partsByKit, kitById, familyByMember],
  );
  const visibleColumns = useMemo(
    () => (showCosts ? columns : columns.filter((c) => c.key !== 'cost')),
    [columns, showCosts],
  );

  const isTrulyEmpty = hardware.length === 0;
  const isFilterEmpty = !isTrulyEmpty && rows.length === 0 && familyGroups.length === 0;
  // #1507: el sidebar de categorías aparece cuando hay árbol o se puede crear.
  const showCategorySidebar =
    hardwareCategories.length > 0 || Boolean(onCreateCategory);

  return (
    <section className="catalog-page" aria-label="Catálogo de herrajes">
      <PageHeader
        title="Herrajes"
        subtitle="Bisagras, correderas y demás del catálogo"
        icon={<Settings2 size={16} strokeWidth={1.5} />}
        secondaryActions={canMutate && !isTrulyEmpty ? priceUpdateAction : undefined}
        primaryAction={
          // #1596 alcance 1: UN «Nuevo» que pregunta el tipo de ítem — los
          // botones «Juego de herraje» y «Nuevo sistema» quedan absorbidos
          // (decisión 6: sin capa encima, se retira lo reemplazado).
          canMutate && !isTrulyEmpty ? (
            <button
              type="button"
              className="btn btn--primary"
              onClick={startCreate}
              data-testid="hardware-new-typed"
            >
              <Plus size={16} strokeWidth={1.5} aria-hidden />
              Nuevo
            </button>
          ) : undefined
        }
      />

      {!isTrulyEmpty ? (
        <PageToolbar
          ariaLabel="Buscar y filtrar herrajes"
          // #1643: los tabs de vista son la decisión primaria — encabezan la
          // fila; búsqueda y filtro de estado quedan como refinamiento a la
          // derecha.
          lead={
            <WorkspaceTabs
              tabs={[
                { id: 'hardware', label: 'Herrajes' },
                { id: 'families', label: 'Familias de cajón', count: families.length },
              ]}
              activeTab={view}
              onTabChange={setView}
              ariaLabel="Vistas del catálogo de herrajes"
              idPrefix="hardware-view"
              testIdPrefix="hardware-view-tab"
            />
          }
          search={view === 'families' ? undefined : (
            <SearchInput
              value={search}
              onChange={setSearch}
              placeholder="Buscar herrajes…"
              aria-label="Buscar herrajes"
            />
          )}
          filters={
            view === 'families' ? undefined : (
              <>
                <StatusChips value={status} onChange={setStatus} />
              </>
            )
          }
        />
      ) : null}

      {view === 'families' && !isTrulyEmpty ? (
        <div id="hardware-view-panel-families" role="tabpanel" aria-labelledby="hardware-view-tab-families">
          <DrawerFamiliesView
            families={families}
            selectedId={selectedFamilyId}
            onSelectedIdChange={setSelectedFamilyId}
            onOpenHardware={(id) => {
              const target = hardware.find((h) => h.id === id);
              if (target) startEdit(target);
            }}
            onAddHeight={
              canMutate && onAddSystemHeight
                ? (agregadoId) => {
                    const agr = agregados.find((a) => a.id === agregadoId);
                    if (agr) setSystemHeightFor(agr);
                  }
                : undefined
            }
            onConfirmLabels={
              canMutate && onUpdateAgregado
                ? async (agregadoId) => {
                    const agr = agregados.find((a) => a.id === agregadoId);
                    const next = agr ? confirmDrawerFamilyLabels(agr).agregado : null;
                    if (!next) return;
                    await onUpdateAgregado(next);
                  }
                : undefined
            }
            onEditFamily={canMutate && onEditDrawerFamily ? (agregadoId) => setEditFamilyId(agregadoId) : undefined}
            onRemoveHeight={
              canMutate && onRemoveDrawerFamilyHeight && onCheckDrawerFamilyHeightRemoval
                ? (agregadoId) => setRemoveHeightFamilyId(agregadoId)
                : undefined
            }
            editBlockedReason={(agregadoId) => {
              const agr = agregados.find((a) => a.id === agregadoId);
              if (!agr) return 'La familia ya no está en el catálogo.';
              const r = drawerFamilyEditDraft(agr, hardware);
              return 'blocked' in r ? r.blocked : null;
            }}
            onCreateFamily={canMutate ? () => startCreateOfType('kit', { variant: 'system' }) : undefined}
          />
        </div>
      ) : (
      <div
        className={showCategorySidebar ? 'module-list-layout' : 'catalog-layout'}
        {...(!isTrulyEmpty
          ? { id: 'hardware-view-panel-hardware', role: 'tabpanel', 'aria-labelledby': 'hardware-view-tab-hardware' }
          : {})}
      >
        {showCategorySidebar ? (
          <aside
            className="module-category-tree"
            aria-label="Filtro por categorías"
            data-testid="hardware-category-filter-panel"
          >
            <div className="module-category-tree__header">
              <h3 className="module-category-tree__title">Categorías</h3>
              {canMutate && onCreateCategory ? (
                <button
                  type="button"
                  className="btn btn--ghost btn--small"
                  onClick={() => setManageCategoriesOpen(true)}
                  aria-label="Editar categorías"
                  data-testid="hardware-category-filter-edit"
                >
                  <Pencil size={14} strokeWidth={1.5} aria-hidden />
                </button>
              ) : null}
            </div>
            <button
              type="button"
              className={
                categoryFilter === null
                  ? 'module-category-tree__item module-category-tree__item--active'
                  : 'module-category-tree__item'
              }
              onClick={() => setCategoryFilter(null)}
              data-testid="hardware-category-filter-all"
            >
              <span className="module-category-tree__label">Todas</span>
              <span
                className="module-category-tree__count"
                data-testid="hardware-category-filter-count-all"
              >
                {categoryFilterCounts.all}
              </span>
            </button>
            <button
              type="button"
              className={
                categoryFilter === UNCATEGORIZED_FILTER
                  ? 'module-category-tree__item module-category-tree__item--active'
                  : 'module-category-tree__item'
              }
              onClick={() => setCategoryFilter(UNCATEGORIZED_FILTER)}
              data-testid="hardware-category-filter-uncategorized"
            >
              <span className="module-category-tree__label">Sin categoría</span>
              <span
                className="module-category-tree__count"
                data-testid="hardware-category-filter-count-uncategorized"
              >
                {categoryFilterCounts.uncategorized}
              </span>
            </button>
            {hardwareCategories.length === 0 ? (
              <p className="module-category-tree__empty">
                Sin categorías. Usá «Editar categorías» para crear la jerarquía de herrajes.
              </p>
            ) : (
              <CategoryTree
                categories={hardwareCategories}
                parentId={undefined}
                depth={0}
                categoryFilter={categoryFilter}
                setCategoryFilter={setCategoryFilter}
                counts={categoryFilterCounts.byCategoryId}
              />
            )}
          </aside>
        ) : null}
        {isTrulyEmpty ? (
          <EmptyState
            icon={Settings2}
            title="No hay herrajes"
            description="Agregá el primer herraje del catálogo o cargá la semilla del workspace."
            actionLabel="Agregar herraje"
            // #1596: sin permiso de mutación el alta no se ofrece (el
            // testid compartido con el header hace visible el bug latente:
            // el CTA ignoraba canMutate).
            onAction={canMutate ? startCreate : undefined}
            actionTestId="hardware-new-typed"
          />
        ) : isFilterEmpty ? (
          <EmptyState
            variant="no-results"
            icon={SearchX}
            title="Sin resultados"
            description="No hay herrajes que coincidan con la búsqueda o el filtro."
            actionLabel="Limpiar filtros"
            onAction={() => {
              setSearch('');
              setStatus('active');
            }}
          />
        ) : (
          <div className="hardware-list-main">
          <DrawerFamilyGroups
            groups={familyGroups}
            onOpenFamily={(agregadoId) => {
              setSelectedFamilyId(agregadoId);
              setView('families');
            }}
          />
          {rows.length > 0 ? (
          <CatalogTable
            columns={visibleColumns}
            rows={rows}
            expandedId={expandedId}
            isInactive={(r) => !r.active}
            onRowClick={(row) => toggleSelectedId(row.id)}
            renderExpandedDetail={(row) => (
              <>
                {(partsByKit.get(row.id)?.length ?? 0) > 0 ? (
                  <div
                    className="catalog-row-detail__field catalog-row-detail__field--full"
                    data-testid={`hardware-kit-parts-${row.code}`}
                  >
                    <span className="catalog-row-detail__label">
                      Partes de este juego
                    </span>
                    <div className="catalog-kit-parts">
                      {partsByKit.get(row.id)!.map((part) => {
                        const badge = membershipBadgeOf(part);
                        return (
                          <div
                            key={part.id}
                            className="catalog-kit-part-card"
                            data-testid={`hardware-kit-part-card-${part.code}`}
                          >
                            <div className="catalog-kit-part-card__photo">
                              <CatalogImage
                                src={resolveImageUrl(part.imageUrl)}
                                alt={part.name}
                                size="md"
                              />
                            </div>
                            <div className="catalog-kit-part-card__fields">
                              <div className="catalog-row-detail__field">
                                <span className="catalog-row-detail__label">Código</span>
                                <span className="catalog-row-detail__value catalog-row-detail__value--mono">
                                  {part.code}
                                </span>
                              </div>
                              <div className="catalog-row-detail__field">
                                <span className="catalog-row-detail__label">Nombre</span>
                                <span className="catalog-row-detail__value">
                                  {part.name}
                                  {badge ? (
                                    <span
                                      className="status-badge status-badge--info"
                                      style={{ marginLeft: '0.4rem' }}
                                      data-testid={`hardware-kit-part-membership-${part.code}`}
                                    >
                                      {badge}
                                    </span>
                                  ) : null}
                                </span>
                              </div>
                              <div className="catalog-row-detail__field">
                                <span className="catalog-row-detail__label">Unidad</span>
                                <span className="catalog-row-detail__value">
                                  {UNIT_LABELS[part.unit]}
                                </span>
                              </div>
                              <div className="catalog-row-detail__field">
                                <span className="catalog-row-detail__label">Costo unitario</span>
                                <span className="catalog-row-detail__value">
                                  {formatMoneyDisplay(part.costPerUnit)}
                                </span>
                              </div>
                              <div className="catalog-row-detail__field">
                                <span className="catalog-row-detail__label">Estado</span>
                                <span className="catalog-row-detail__value">
                                  <ActiveBadge active={part.active} />
                                </span>
                              </div>
                            </div>
                            {canMutate ? (
                              <div className="catalog-kit-part-card__actions">
                                <button
                                  type="button"
                                  className="btn btn--small btn--ghost"
                                  aria-label={`Editar ${part.code}`}
                                  onClick={() => startEdit(part)}
                                >
                                  <Pencil size={14} strokeWidth={1.5} aria-hidden />
                                  Editar
                                </button>
                                <button
                                  type="button"
                                  className="btn btn--small btn--ghost"
                                  aria-label={`Duplicar ${part.code}`}
                                  onClick={() => startDuplicate(part)}
                                >
                                  <Copy size={14} strokeWidth={1.5} aria-hidden />
                                  Duplicar
                                </button>
                                {part.active ? (
                                  <button
                                    type="button"
                                    className="btn btn--small btn--ghost btn--danger"
                                    aria-label={`Desactivar ${part.code}`}
                                    onClick={() => setConfirmDeactivate(part)}
                                  >
                                    <EyeOff size={14} strokeWidth={1.5} aria-hidden />
                                    Desactivar
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    className="btn btn--small btn--ghost"
                                    aria-label={`Reactivar ${part.code}`}
                                    onClick={() => onReactivate(part.id)}
                                  >
                                    Reactivar
                                  </button>
                                )}
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : null}
                {designByKit.get(row.id) ? (
                  <div
                    className="catalog-row-detail__field catalog-row-detail__field--full"
                    data-testid={`hardware-kit-design-${row.code}`}
                  >
                    <span className="catalog-row-detail__label">Diseño (receta)</span>
                    <span className="catalog-row-detail__value">
                      {designByKit.get(row.id)!.code} — {designByKit.get(row.id)!.name}
                    </span>
                  </div>
                ) : null}
                <div className="catalog-row-detail__field">
                  <span className="catalog-row-detail__label">Foto</span>
                  <CatalogImage
                    src={resolveImageUrl(row.imageUrl)}
                    alt={row.name}
                    size="md"
                  />
                </div>
                <div className="catalog-row-detail__field">
                  <span className="catalog-row-detail__label">Código</span>
                  <span className="catalog-row-detail__value catalog-row-detail__value--mono">
                    {row.code}
                  </span>
                </div>
                <div className="catalog-row-detail__field">
                  <span className="catalog-row-detail__label">Nombre</span>
                  <span className="catalog-row-detail__value">{row.name}</span>
                </div>
                <div className="catalog-row-detail__field">
                  <span className="catalog-row-detail__label">Unidad</span>
                  <span className="catalog-row-detail__value">
                    {UNIT_LABELS[row.unit]}
                  </span>
                </div>
                <div className="catalog-row-detail__field">
                  <span className="catalog-row-detail__label">Costo unitario</span>
                  <span className="catalog-row-detail__value">
                    {formatMoneyDisplay(row.costPerUnit)}
                  </span>
                </div>
                {row.packageSize !== undefined ? (
                  <div className="catalog-row-detail__field">
                    <span className="catalog-row-detail__label">Empaque</span>
                    <span className="catalog-row-detail__value">
                      {row.packageSize} {UNIT_LABELS[row.unit].toLowerCase()}
                      {row.unit === 'meter' ? ' / barra' : ''}
                    </span>
                  </div>
                ) : null}
                <div className="catalog-row-detail__field">
                  <span className="catalog-row-detail__label">Estado</span>
                  <span className="catalog-row-detail__value">
                    <ActiveBadge active={row.active} />
                  </span>
                </div>
                {row.machining ? (
                  <div className="catalog-row-detail__field">
                    <span className="catalog-row-detail__label">Maquinado CNC</span>
                    <span className="catalog-row-detail__value">
                      {row.machining.parts.length}{' '}
                      {row.machining.parts.length === 1 ? 'parte' : 'partes'} ·{' '}
                      {countMachiningOperations(row.machining)}{' '}
                      {countMachiningOperations(row.machining) === 1
                        ? 'perforación'
                        : 'perforaciones'}
                    </span>
                  </div>
                ) : null}
                <div className="catalog-row-detail__field" data-testid="hardware-detail-3d">
                  <span className="catalog-row-detail__label">Modelo 3D y montaje</span>
                  <span className="catalog-row-detail__value">
                    {row.visualAsset ? (
                      <>
                        <span className="status-badge status-badge--info" style={{ marginRight: '0.25rem' }}>
                          {(row.visualAsset.representation ?? 'skp').toUpperCase()}
                        </span>
                        <span className="status-badge status-badge--neutral" style={{ marginRight: '0.25rem' }}>
                          {row.visualAsset.validationState === 'validated'
                            ? 'Validado'
                            : row.visualAsset.validationState === 'failed'
                            ? 'Falló validación'
                            : 'Pendiente de validación'}
                        </span>
                        <span className="catalog-row-detail__value--mono">
                          {row.visualAsset.sha256 ? `${row.visualAsset.sha256.slice(0, 12)}...` : ''}
                        </span>
                      </>
                    ) : row.previewShape ? (
                      `Forma genérica: ${PREVIEW_SHAPE_LABELS_ES[row.previewShape] ?? row.previewShape}`
                    ) : (
                      'Sin modelo de archivo asociado'
                    )}
                  </span>
                </div>
                {row.notes ? (
                  <div className="catalog-row-detail__field">
                    <span className="catalog-row-detail__label">Notas</span>
                    <span className="catalog-row-detail__value">{row.notes}</span>
                  </div>
                ) : null}
              </>
            )}
            getRowActions={
              canMutate
                ? (row) => (
                  <>
                    <button
                      type="button"
                      className="btn btn--small btn--ghost"
                      aria-label={`Editar ${row.code}`}
                      onClick={() => startEdit(row)}
                    >
                      <Pencil size={14} strokeWidth={1.5} aria-hidden />
                      Editar
                    </button>
                    <button
                      type="button"
                      className="btn btn--small btn--ghost"
                      aria-label={`Duplicar ${row.code}`}
                      onClick={() => startDuplicate(row)}
                    >
                      <Copy size={14} strokeWidth={1.5} aria-hidden />
                      Duplicar
                    </button>
                    {row.active ? (
                      <button
                        type="button"
                        className="btn btn--small btn--ghost btn--danger"
                        aria-label={`Desactivar ${row.code}`}
                        onClick={() => setConfirmDeactivate(row)}
                      >
                        <EyeOff size={14} strokeWidth={1.5} aria-hidden />
                        Desactivar
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn--small btn--ghost"
                        aria-label={`Reactivar ${row.code}`}
                        onClick={() => onReactivate(row.id)}
                      >
                        <Eye size={14} strokeWidth={1.5} aria-hidden />
                        Reactivar
                      </button>
                    )}
                    {onDelete ? (
                      <button
                        type="button"
                        className="btn btn--small btn--ghost btn--danger"
                        aria-label={`Eliminar ${row.code}`}
                        title="Eliminar del catálogo"
                        data-testid={`hardware-delete-${row.id}`}
                        onClick={() => {
                          setDeleteParts(false);
                          setConfirmDelete(row);
                        }}
                      >
                        {/* Icon-only: the row already carries Editar/Duplicar/
                            Desactivar; a fourth labelled button overflowed. */}
                        <Trash2 size={14} strokeWidth={1.5} aria-hidden />
                      </button>
                    ) : null}
                  </>
                )
                : undefined
            }
          />
          ) : null}
          </div>
        )}
      </div>
      )}

      <HardwareCategoryModals
        open={manageCategoriesOpen}
        onClose={() => setManageCategoriesOpen(false)}
        categories={hardwareCategories}
        onCreateCategory={onCreateCategory}
        onUpdateCategory={onUpdateCategory}
        onDeleteCategory={onDeleteCategory}
        onAfterDelete={(deletedId) => {
          if (categoryFilter === deletedId) {
            setCategoryFilter(null);
          }
        }}
      />

      <HardwareFormModal
        open={modalOpen}
        identity={editingHardware ? { code: editingHardware.code, name: editingHardware.name } : undefined}
        editingId={editingId}
        formId={formId}
        draft={draft}
        setDraft={setDraft}
        hardwareCategories={hardwareCategories}
        optionGroups={optionGroups}
        onCreateOptionGroup={onCreateOptionGroup}
        onUpdateOptionGroup={onUpdateOptionGroup}
        onDeleteOptionGroup={onDeleteOptionGroup}
        error={error}
        canMutate={canMutate}
        saving={saving}
        assetService={assetService}
        onUploadImage={onUploadImage}
        resolveImageUrl={resolveImageUrl}
        onSubmit={handleSubmit}
        onClose={closeModal}
        kitParts={editingHardware ? partsByKit.get(editingHardware.id) : undefined}
        kitRecipe={
          editingHardware
            ? designByKit.get(editingHardware.id) ??
              (draft.kitHardwareId ? designByKit.get(draft.kitHardwareId) : undefined)
            : draft.kitHardwareId
              ? designByKit.get(draft.kitHardwareId)
              : undefined
        }
        availableHardware={hardware}
        onEditKitPart={canMutate ? openKitPart : undefined}
        onRemoveKitPart={canMutate ? removeKitPart : undefined}
        onAddKitPart={canMutate && editingHardware ? () => addKitPart(editingHardware) : undefined}
        onLinkExistingPart={
          canMutate && editingHardware
            ? (partId) => linkExistingPartToKit(editingHardware, partId)
            : undefined
        }
        onChangeKitPartModel={canMutate ? changeKitPartModel : undefined}
        onUpdateKitPartConfig={canMutate ? updateKitPartConfig : undefined}
        onAddInserto={
          canMutate && editingHardware
            ? () => startCreateOfType('inserto', { insertoKitId: editingHardware.id })
            : undefined
        }
        systemMembership={
          editingKitSystem
            ? {
                agregadoCode: editingKitSystem.agregado.code,
                ownHeight: editingKitSystem.ownHeight,
                heights: editingKitSystem.heights,
              }
            : undefined
        }
        onAddSystemHeight={
          editingKitSystem && onAddSystemHeight
            ? () => setSystemHeightFor(editingKitSystem.agregado)
            : undefined
        }
      />

      {canMutate ? (
        <HardwareTypePickerModal
          open={typePickerOpen}
          onClose={() => setTypePickerOpen(false)}
          onStart={startCreateOfType}
        />
      ) : null}

      {editFamilyId && editFamilyDraft && onEditDrawerFamily ? (
        <DrawerFamilyEditModal
          key={editFamilyId}
          open
          onClose={() => setEditFamilyId(null)}
          currentDraft={editFamilyDraft}
          onSave={onEditDrawerFamily}
          onReload={() => (onRefreshDrawerFamily ? onRefreshDrawerFamily(editFamilyId) : Promise.resolve())}
        />
      ) : null}

      {removeHeightFamilyId && onRemoveDrawerFamilyHeight && onCheckDrawerFamilyHeightRemoval ? (
        <DrawerFamilyRemoveHeightModal
          key={removeHeightFamilyId}
          open
          onClose={() => setRemoveHeightFamilyId(null)}
          familyName={families.find((f) => f.agregadoId === removeHeightFamilyId)?.name ?? ''}
          heights={(families.find((f) => f.agregadoId === removeHeightFamilyId)?.heights ?? []).flatMap((h) =>
            h.kit ? [{ kitHardwareId: h.kit.id, label: h.label, khMinMm: h.khMinMm }] : [],
          )}
          onCheck={(kitId) => onCheckDrawerFamilyHeightRemoval(removeHeightFamilyId, kitId)}
          onRemove={(kitId) => onRemoveDrawerFamilyHeight(removeHeightFamilyId, kitId)}
          onReload={() => (onRefreshDrawerFamily ? onRefreshDrawerFamily(removeHeightFamilyId) : Promise.resolve())}
        />
      ) : null}

      {systemHeightFor && onAddSystemHeight ? (
        <HardwareSystemHeightAddModal
          open={systemHeightFor !== null}
          onClose={() => setSystemHeightFor(null)}
          agregado={systemHeightFor}
          existingHardwareCodes={new Set(hardware.map((h) => h.code))}
          existingGroupCodes={new Set((optionGroups ?? []).map((og) => og.code))}
          eligibilityGroups={(optionGroups ?? [])
            .filter((og) => og.kind === 'agregado')
            .map((og) => ({ id: og.id, code: og.code, name: og.name }))}
          hasEligibilityGroup={(optionGroups ?? []).some(
            (og) => og.kind === 'agregado' && og.optionIds.includes(systemHeightFor.id),
          )}
          uploadDesign={
            assetService
              ? (file, displayName) =>
                  uploadHardwareAssetBinding(assetService, { file, displayName })
              : undefined
          }
          onSubmit={onAddSystemHeight}
        />
      ) : null}

      {onCreateKitSystem ? (
        <HardwareKitSystemWizardModal
          open={systemWizardOpen}
          onClose={() => setSystemWizardOpen(false)}
          existingHardwareCodes={new Set(hardware.map((h) => h.code))}
          existingAgregadoCodes={new Set(agregadoCodes)}
          eligibilityGroups={(optionGroups ?? [])
            .filter((og) => og.kind === 'agregado')
            .map((og) => ({ id: og.id, code: og.code, name: og.name }))}
          uploadDesign={
            assetService
              ? (file, displayName) =>
                  uploadHardwareAssetBinding(assetService, { file, displayName })
              : undefined
          }
          onSubmit={onCreateKitSystem}
        />
      ) : null}

      {onCreateKit ? (
        <HardwareKitWizardModal
          open={kitWizardOpen}
          onClose={() => setKitWizardOpen(false)}
          hardware={hardware}
          agregadoCodes={agregadoCodes}
          onCreateKit={onCreateKit}
          assetService={assetService}
          customTemplates={kitTemplates}
          templatesStatus={kitTemplatesStatus}
          onEditTemplates={
            onSaveKitTemplate
              ? () => {
                  setEditingTemplate(null);
                  setKitWizardOpen(false);
                  setTemplateEditorOpen(true);
                }
              : undefined
          }
          onEditTemplate={
            onSaveKitTemplate && onDeleteKitTemplate
              ? (row) => {
                  setEditingTemplate(row);
                  setKitWizardOpen(false);
                  setTemplateEditorOpen(true);
                }
              : undefined
          }
        />
      ) : null}

      {onSaveKitTemplate ? (
        <KitTemplateEditorModal
          open={templateEditorOpen}
          onClose={() => setTemplateEditorOpen(false)}
          editing={editingTemplate}
          onSave={onSaveKitTemplate}
          onDelete={onDeleteKitTemplate}
        />
      ) : null}

      {confirmDelete ? (
        <HardwareDeleteDialog
          target={confirmDelete}
          parts={hardware.filter((h) => h.kitHardwareId === confirmDelete.id)}
          groups={(optionGroups ?? []).filter((g) => g.optionIds.includes(confirmDelete.id))}
          deleteParts={deleteParts}
          onDeletePartsChange={setDeleteParts}
          onClose={() => setConfirmDelete(null)}
          onConfirm={() => {
            const target = confirmDelete;
            setConfirmDelete(null);
            void onDelete?.(target.id, { deleteParts });
          }}
        />
      ) : null}

      <ConfirmDialog
        open={confirmDeactivate != null}
        onClose={() => setConfirmDeactivate(null)}
        title="Desactivar herraje"
        message={
          confirmDeactivate
            ? `¿Seguro que querés desactivar "${confirmDeactivate.code} — ${confirmDeactivate.name}"? Deja de ofrecerse para nuevos usos y podés reactivarlo desde el filtro de inactivos. Si algún mueble plantilla u obra lo usa, el servidor rechaza la operación.`
            : ''
        }
        confirmLabel="Desactivar"
        dataTestId="hardware-deactivate-confirm"
        onConfirm={() => {
          if (confirmDeactivate) onDeactivate(confirmDeactivate.id);
        }}
      />
    </section>
  );
}

/**
 * #1615 — physical delete confirmation: irreversible, lists the option groups
 * it will be removed from and, for a kit, offers the explicit cascade of its
 * linked design parts (unchecked: the server refuses and lists them).
 */
function HardwareDeleteDialog({
  target,
  parts,
  groups,
  deleteParts,
  onDeletePartsChange,
  onClose,
  onConfirm,
}: {
  readonly target: Hardware;
  readonly parts: readonly Hardware[];
  readonly groups: readonly OptionGroup[];
  readonly deleteParts: boolean;
  readonly onDeletePartsChange: (next: boolean) => void;
  readonly onClose: () => void;
  readonly onConfirm: () => void;
}): ReactNode {
  return (
    <Modal
      open
      onClose={onClose}
      title="Eliminar herraje"
      size="sm"
      dataTestId="hardware-delete-confirm"
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button
            type="button"
            className="btn btn--danger"
            data-testid="hardware-delete-confirm-confirm"
            onClick={onConfirm}
          >
            Eliminar definitivamente
          </button>
        </>
      }
    >
      <p>
        Vas a eliminar <strong>{target.code} — {target.name}</strong> del catálogo. Esta acción no se puede
        deshacer. Si querés poder recuperarlo, usá Desactivar.
      </p>
      {groups.length > 0 ? (
        <p data-testid="hardware-delete-groups">
          Se quitará de {groups.length === 1 ? '1 grupo de opciones' : `${groups.length} grupos de opciones`}:{' '}
          {groups.map((g) => g.name || g.code).join(', ')}.
        </p>
      ) : null}
      {parts.length > 0 ? (
        <label style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'flex-start' }}>
          <input
            type="checkbox"
            checked={deleteParts}
            onChange={(e) => onDeletePartsChange(e.target.checked)}
            data-testid="hardware-delete-parts"
          />
          <span>
            Eliminar también {parts.length === 1 ? 'su parte de diseño vinculada' : `sus ${parts.length} partes de diseño vinculadas`}{' '}
            ({parts.map((p) => p.code).join(', ')})
          </span>
        </label>
      ) : null}
      <p className="settings-hint">Si está en uso en muebles, obras, agregados o perfiles, el servidor lo rechaza y te dice dónde.</p>
    </Modal>
  );
}
