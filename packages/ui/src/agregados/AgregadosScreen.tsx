/**
 * Agregados catalog screen — sub-assemblies management.
 * Full-page workspace editor (same pattern as ComponentsScreen / F059).
 */

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type FormEvent,
  type ReactNode,
  type SetStateAction,
} from 'react';
import type {
  Agregado,
  Component,
  EdgeBand,
  Hardware,
  MaterialBoard,
  Module,
  OfferAgregadoKitModelsRequest,
  OptionGroup,
  Structure,
} from '@granete/domain';
import {
  agregadoKitModelsBlocker,
  findHardwarePlacementsWithoutIdentity,
  validateAgregadoAssemblyDefinition,
} from '@granete/domain';
import {
  EntityEditorLayout,
  ConfirmDialog,
  draftSessionKey,
  registerDraftSessionBaseline,
  seedEditorDraftFromBaseline,
  useDebouncedValue,
  useEntityEditorState,
  useRoutableEntitySelection,
} from '../common';
import type { Module3DCatalogInput } from '../modules/module3dPreview';
import {
  createEmptyAgregadoDraft,
  agregadoToDraft,
  agregadoToDuplicateDraft,
  draftToAgregado,
  isAgregadoDraft,
  type AgregadoDraft,
} from './agregadoDraft';
import { AgregadoListView } from './editor/AgregadoListView';
import { AgregadoDetailView } from './editor/AgregadoDetailView';
import { AgregadoKitModelsModal } from './editor/AgregadoKitModelsModal';
import { AgregadoEditorForm, type AgregadoEditorTab } from './editor/AgregadoEditorForm';
import { Agregado3DModal } from './editor/Agregado3DModal';
import {
  RecipeChangeSimulationModal,
  type RecipeApplyResult,
  type RecipeSimRequest,
  type RecipeSimResult,
} from './editor/RecipeChangeSimulationModal';
import './agregados.css';

export interface AgregadosScreenProps {
  readonly agregados: readonly Agregado[];
  readonly catalogComponents: readonly Component[];
  readonly catalogHardware: readonly Hardware[];
  /** Save handlers settle before the editor closes (#1009 S3): a rejected
   * save keeps the editor open with the draft intact. */
  readonly onCreate: (agregado: Agregado) => void | Promise<void>;
  readonly onUpdate: (agregado: Agregado) => void | Promise<void>;
  readonly onDelete?: (id: string) => void;
  readonly canMutate?: boolean;
  readonly openAgregadoId?: string | null;
  readonly onSelectionChange?: (id: string | null) => void;
  /** Catalog slices required by the live 3D preview in the Piezas tab. When
   * omitted, the editor falls back to a single-column layout with no preview. */
  readonly optionGroups?: readonly OptionGroup[];
  readonly catalogMaterials?: readonly MaterialBoard[];
  readonly catalogEdges?: readonly EdgeBand[];
  readonly resolveImageUrl?: (url: string | undefined) => string | undefined;
  /** #1369: dry-run de cambio de receta. Ausente ⇒ «Simular cambio» oculto. */
  readonly onSimulateRecipe?: (req: RecipeSimRequest) => Promise<RecipeSimResult>;
  /** #1369: aplicar la candidata con If-Match (412 ⇒ re-simular). */
  readonly onApplyRecipe?: (req: {
    readonly id: string;
    readonly expectedVersion: number;
    readonly candidate: Agregado;
  }) => Promise<RecipeApplyResult>;
  /** #1460: abrir el juego comercial del agregado en Catálogos de herrajes. */
  readonly onEditKit?: (kitHardwareId: string) => void;
  /** #1435: ofrecer otros juegos, a elegir mueble por mueble. */
  readonly onOfferKitModels?: (req: OfferAgregadoKitModelsRequest) => Promise<void>;
  readonly catalogModules?: readonly Module[];
  readonly catalogStructures?: readonly Structure[];
}

export function AgregadosScreen({
  agregados,
  catalogComponents,
  catalogHardware,
  onCreate,
  onUpdate,
  onDelete,
  canMutate = true,
  openAgregadoId = null,
  onSelectionChange,
  optionGroups,
  catalogMaterials,
  catalogEdges,
  resolveImageUrl,
  onSimulateRecipe,
  onApplyRecipe,
  onEditKit,
  onOfferKitModels,
  catalogModules,
  catalogStructures,
}: AgregadosScreenProps): ReactNode {
  const formId = useId();
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search);
  const seededEditIdRef = useRef<string | null>(null);
  const pendingDuplicateDraftRef = useRef<AgregadoDraft | null>(null);
  const closeAfterCreateRef = useRef(false);
  const [creatingDraftMode, setCreatingDraftMode] = useState(false);

  const agregadoIds = useMemo(() => agregados.map((a) => a.id), [agregados]);

  const { selectedId: expandedId, setSelectedId } = useRoutableEntitySelection({
    openEntityId: openAgregadoId,
    onSelectionChange,
    knownIds: agregadoIds,
  });

  const draftKey = draftSessionKey(
    'agregado',
    creatingDraftMode ? 'new' : (expandedId ?? 'new'),
  );
  const {
    modalOpen,
    setModalOpen,
    editingId,
    setEditingId,
    draft,
    setDraft,
    initialDraft,
    setInitialDraft,
    confirmDiscard,
    editorTab,
    error,
    setEditorTab,
    setError,
    setConfirmDiscard,
    forceCloseEditor,
    closeModal,
  } = useEntityEditorState<AgregadoDraft, AgregadoEditorTab>({
    draftKey,
    emptyDraft: createEmptyAgregadoDraft,
    draftValidator: isAgregadoDraft,
    defaultTab: 'general',
    onEditorClose: (restoreId) => {
      setCreatingDraftMode(false);
      if (closeAfterCreateRef.current) {
        closeAfterCreateRef.current = false;
        setSelectedId(null);
        return;
      }
      onSelectionChange?.(restoreId);
    },
    currentSelectionId: expandedId,
  });

  useEffect(() => {
    if (!modalOpen || !creatingDraftMode) return;
    const pendingDup = pendingDuplicateDraftRef.current;
    if (!pendingDup) return;
    pendingDuplicateDraftRef.current = null;
    registerDraftSessionBaseline(draftKey, pendingDup, isAgregadoDraft);
    setInitialDraft(pendingDup);
    setDraft(pendingDup);
  }, [modalOpen, creatingDraftMode, draftKey, setDraft, setInitialDraft]);

  const rows = useMemo(() => {
    const q = debouncedSearch.trim().toLowerCase();
    if (!q) return agregados;
    return agregados.filter(
      (a) =>
        a.code.toLowerCase().includes(q) ||
        a.name.toLowerCase().includes(q) ||
        (a.description ?? '').toLowerCase().includes(q),
    );
  }, [agregados, debouncedSearch]);

  // Full catalog slice for the live 3D preview in the Piezas tab. Undefined
  // when the shell didn't provide finishes → editor degrades to 1 column.
  const catalogInput = useMemo<Module3DCatalogInput | undefined>(() => {
    if (!optionGroups || !catalogMaterials || !catalogEdges) return undefined;
    return {
      modules: [],
      structures: [],
      components: catalogComponents,
      materials: catalogMaterials,
      edges: catalogEdges,
      hardware: catalogHardware,
      optionGroups,
      agregados,
    };
  }, [
    optionGroups,
    catalogMaterials,
    catalogEdges,
    catalogComponents,
    catalogHardware,
    agregados,
  ]);

  const handleCreateNew = () => {
    const fresh = createEmptyAgregadoDraft();
    pendingDuplicateDraftRef.current = null;
    setCreatingDraftMode(true);
    seedEditorDraftFromBaseline(draftKey, fresh, setDraft, setInitialDraft, isAgregadoDraft);
    setEditingId(null);
    setEditorTab('general');
    setError(null);
    setSaveFailed(false);
    setModalOpen(true);
    seededEditIdRef.current = 'new';
  };

  const handleEdit = (item: Agregado) => {
    const fresh = agregadoToDraft(item);
    pendingDuplicateDraftRef.current = null;
    setCreatingDraftMode(false);
    seedEditorDraftFromBaseline(draftKey, fresh, setDraft, setInitialDraft, isAgregadoDraft);
    setEditingId(item.id);
    setEditorTab('general');
    setError(null);
    setSaveFailed(false);
    setModalOpen(true);
    seededEditIdRef.current = item.id;
  };

  const handleDuplicate = (item: Agregado) => {
    pendingDuplicateDraftRef.current = agregadoToDuplicateDraft(
      item,
      agregados.map((a) => a.code),
    );
    setCreatingDraftMode(true);
    setEditingId(null);
    setEditorTab('general');
    setError(null);
    setSaveFailed(false);
    setModalOpen(true);
    seededEditIdRef.current = 'new';
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setError(null);
    setSaveFailed(false);

    if (!draft.code.trim()) {
      setError('El código es obligatorio.');
      setEditorTab('general');
      return;
    }
    if (!draft.name.trim()) {
      setError('El nombre es obligatorio.');
      setEditorTab('general');
      return;
    }
    // Code uniqueness check
    const codeConflict = agregados.find(
      (a) => a.code.trim().toLowerCase() === draft.code.trim().toLowerCase() && a.id !== editingId,
    );
    if (codeConflict) {
      setError(`El código "${draft.code.trim()}" ya está en uso.`);
      setEditorTab('general');
      return;
    }

    // #1147: a placement without identity (ni hardwareId ni optionRole) nunca
    // resuelve — guardarla en silencio fue cómo AGR-PUE-IZQ quedó rota. El
    // guardado bloquea con la pieza señalada y el tab Herrajes a la vista.
    const identityIssues = findHardwarePlacementsWithoutIdentity(draft.components);
    if (identityIssues.length > 0) {
      const first = draft.components[identityIssues[0]!.componentIndex];
      const info = catalogComponents.find((c) => c.id === first?.componentId);
      const piece = info ? `${info.code} — ${info.name}` : `pieza ${identityIssues[0]!.componentIndex + 1}`;
      setError(
        `Herrajes posicionados sin identidad en ${piece}: elegí grupo de opciones o herraje específico.`,
      );
      setEditorTab('hardware');
      return;
    }

    // #1412: mismo validador fail-closed del dominio que exige el servidor —
    // una receta inválida se bloquea acá con la pestaña Receta a la vista,
    // antes de intentar una revisión que el PUT rechazaría con 422.
    try {
      validateAgregadoAssemblyDefinition(
        draftToAgregado(editingId ?? 'borrador', draft),
      );
    } catch (e) {
      setError(
        `Receta inválida: ${e instanceof Error ? e.message : 'revisá los miembros y sets de variantes.'}`,
      );
      setEditorTab('recipe');
      return;
    }

    // #1009 S3: the save settles BEFORE the editor closes — a rejected save
    // keeps the editor open with the draft intact (parity with Muebles #497).
    setSaving(true);
    void (async () => {
      try {
        if (editingId) {
          await onUpdate(draftToAgregado(editingId, draft));
        } else {
          const newId =
            typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
              ? crypto.randomUUID()
              : `agr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          await onCreate(draftToAgregado(newId, draft));
          closeAfterCreateRef.current = true;
        }
        setSaving(false);
        forceCloseEditor();
      } catch {
        setSaving(false);
        setSaveFailed(true);
      }
    })();
  };

  const [view3dItem, setView3dItem] = useState<Agregado | null>(null);
  const [recipeSimOpen, setRecipeSimOpen] = useState(false);
  const [kitModelsOpen, setKitModelsOpen] = useState(false);
  // #1369: el modal de simulación opera sobre la ENTIDAD guardada (expandedId).
  // S1 #1009: delete is destructive on a shared library asset — it only runs
  // after the ConfirmDialog; the detail view just requests it.
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const deleteTarget = confirmDeleteId
    ? (agregados.find((a) => a.id === confirmDeleteId) ?? null)
    : null;
  // S3 #1009: save-in-flight feedback + rejected-save surface.
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);

  const inlineEditMode = modalOpen;

  const selectedAgregado = expandedId
    ? (agregados.find((a) => a.id === expandedId) ?? null)
    : null;

  // Saved identity for the editor header — stable while the user edits the
  // code/name fields (#1009 S2).
  const editingAgregado = editingId
    ? (agregados.find((a) => a.id === editingId) ?? null)
    : null;

  return (
    <>
      <EntityEditorLayout
        dataTestId="agregados-screen"
        editorPageTestId="agregado-editor-page"
        editorBackTestId="agregado-editor-back"
        discardConfirmTestId="agregado-editor-discard-confirm"
        modalTestId="agregado-modal"
        entityTitle="agregado"
        createTitle="Nuevo agregado"
        editTitle="Editar agregado"
        draftCode={editingAgregado?.code}
        draftName={editingAgregado?.name}
        formId={formId}
        modalOpen={modalOpen}
        confirmDiscard={confirmDiscard}
        editingId={editingId}
        inlineEditMode={inlineEditMode}
        isSelected={!!selectedAgregado}
        closeModal={closeModal}
        setConfirmDiscard={setConfirmDiscard}
        forceCloseEditor={forceCloseEditor}
        headerActions={
          <>
            <button
              type="button"
              className="btn"
              onClick={closeModal}
              disabled={saving}
              data-testid="agregado-editor-cancel"
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="btn btn--primary"
              form={formId}
              disabled={saving}
              data-testid="agregado-save-btn"
            >
              {saving ? 'Guardando…' : 'Guardar'}
            </button>
          </>
        }
        renderListView={() => (
          <AgregadoListView
            rows={rows}
            search={search}
            setSearch={setSearch}
            canMutate={canMutate}
            onCreate={handleCreateNew}
            onOpenDetail={(item) => setSelectedId(item.id)}
          />
        )}
        renderDetailView={
          selectedAgregado
            ? () => (
                <AgregadoDetailView
                  agregado={selectedAgregado}
                  catalogComponents={catalogComponents}
                  catalogHardware={catalogHardware}
                  onBack={() => setSelectedId(null)}
                  onEdit={handleEdit}
                  onView3D={catalogInput ? (item) => setView3dItem(item) : undefined}
                  onSimulateChange={
                    canMutate && onSimulateRecipe && onApplyRecipe
                      ? () => setRecipeSimOpen(true)
                      : undefined
                  }
                  onOfferKitModels={
                    onOfferKitModels && !agregadoKitModelsBlocker(selectedAgregado)
                      ? () => setKitModelsOpen(true)
                      : undefined
                  }
                  onDelete={canMutate && onDelete ? (id) => setConfirmDeleteId(id) : undefined}
                  onDuplicate={canMutate ? () => handleDuplicate(selectedAgregado) : undefined}
                  canMutate={canMutate}
                  optionGroups={optionGroups}
                />
              )
            : undefined
        }
        renderEditorForm={() => (
          <AgregadoEditorForm
            formId={formId}
            recipeAgregado={editingId ? (agregados.find((a) => a.id === editingId) ?? null) : null}
            onSimulateChange={
              canMutate && onSimulateRecipe && onApplyRecipe ? () => setRecipeSimOpen(true) : undefined
            }
            error={error}
            saveFailed={saveFailed}
            onSubmit={onSubmit}
            editorTab={editorTab as AgregadoEditorTab}
            setEditorTab={setEditorTab as Dispatch<SetStateAction<AgregadoEditorTab>>}
            draft={draft}
            setDraft={setDraft}
            editingId={editingId}
            catalogComponents={catalogComponents}
            catalogHardware={catalogHardware}
            catalogInput={catalogInput}
            optionGroups={optionGroups}
            resolveImageUrl={resolveImageUrl}
            onEditKit={onEditKit}
          />
        )}
      />

      {catalogInput ? (
        <Agregado3DModal
          open={Boolean(view3dItem)}
          agregado={view3dItem}
          catalog={catalogInput}
          onClose={() => setView3dItem(null)}
          resolveMediaUrl={resolveImageUrl}
        />
      ) : null}

      {(() => {
        // #1369: el modal opera sobre la entidad guardada del detalle actual.
        const saved = agregados.find((a) => a.id === expandedId) ?? null;
        if (!recipeSimOpen || !saved || !onSimulateRecipe || !onApplyRecipe) return null;
        return (
          <RecipeChangeSimulationModal
            open
            agregado={saved}
            agregados={agregados}
            catalogHardware={catalogHardware}
            // #1369: el store ya persistió el PUT y actualizó el catálogo —
            // re-llamar onUpdate re-salvaría todo y duplicaría el toast.
            onSimulate={(req) => onSimulateRecipe({ ...req, id: saved.id })}
            onApply={onApplyRecipe}
            onApplied={() => undefined}
            onClose={() => setRecipeSimOpen(false)}
          />
        );
      })()}

      {kitModelsOpen && selectedAgregado && onOfferKitModels ? (
        <AgregadoKitModelsModal
          agregado={selectedAgregado}
          catalog={{
            agregados,
            hardware: catalogHardware,
            modules: catalogModules ?? [],
            structures: catalogStructures ?? [],
            optionGroups: optionGroups ?? [],
          }}
          onSubmit={onOfferKitModels}
          onClose={() => setKitModelsOpen(false)}
        />
      ) : null}

      <ConfirmDialog
        open={deleteTarget != null}
        onClose={() => setConfirmDeleteId(null)}
        title="Eliminar agregado"
        message={
          deleteTarget
            ? `¿Seguro que querés eliminar "${deleteTarget.code} — ${deleteTarget.name}"? Los muebles que lo usen dejarán de resolverlo. Esta acción no se puede deshacer.`
            : ''
        }
        confirmLabel="Eliminar"
        dataTestId="agregado-delete-confirm"
        onConfirm={() => {
          if (confirmDeleteId) onDelete?.(confirmDeleteId);
          if (confirmDeleteId === expandedId) setSelectedId(null);
        }}
      />
    </>
  );
}
