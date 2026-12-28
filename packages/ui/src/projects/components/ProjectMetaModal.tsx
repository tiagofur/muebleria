/**
 * Project create/edit metadata modal (F022 / #15). Extracted from
 * ProjectsScreen.tsx (F058a).
 *
 * Owns the in-session draft state (draft / newCustomerMode / error) so the
 * parent only tracks `open` + `editingId` + computes the `initialDraft`.
 * The modal resets its internal state every time it transitions from closed
 * to open, matching the previous "reset on open" semantics of the screen.
 */

import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import type { Customer, ProjectAuthoringSurface } from '@granete/domain';
import { CatalogPicker } from '../../catalogs/CatalogPicker';
import { Modal } from '../../common';
import {
  customersForProjectPicker,
  projectStatusLabel,
  validateProjectDraft,
  type ProjectDraft,
} from '../projectHelpers';
import {
  ProjectManufacturerField,
  useManufacturerChoice,
  type LoadManufacturers,
} from './ProjectManufacturerField';

export interface ProjectMetaModalProps {
  readonly open: boolean;
  /** Project id being edited; null = create flow (drives the modal title). */
  readonly editingId: string | null;
  /** #1610: create-from-duplicate — título propio y guardado asentado. */
  readonly duplicateMode?: boolean;
  /** Draft used to seed the form on open. Parent computes this from
   * workshopSettings (create) or projectToDraft (edit). */
  readonly initialDraft: ProjectDraft;
  readonly onClose: () => void;
  /** Receives the validated, normalized payload. Parent routes to
   * onCreate / onUpdate based on editingId, then closes the modal.
   * May return a promise (#1610): the modal locks its footer while the
   * save is in flight so a server rejection keeps the draft editable. */
  readonly onSubmit: (payload: ProjectDraft) => void | Promise<void>;
  readonly customers: readonly Customer[];
  /** F034: admin can pick portfolio owner on create/edit. */
  readonly canAssignOwner: boolean;
  readonly assignableOwners: readonly {
    readonly id: string;
    readonly name: string;
    readonly role?: string;
  }[];
  /** F039: hide margin/cost fields. */
  readonly showCosts: boolean;
  /**
   * #1832 — the installation date (and engineer) belong to the technical
   * workflow; other roles see them read-only (the server answers 403).
   */
  readonly canUpdateTechnicalWorkflow?: boolean;
  /** #453 — factories a store can choose; absent when it manufactures. */
  readonly loadManufacturers?: LoadManufacturers;
}

export function ProjectMetaModal({
  open,
  editingId,
  duplicateMode = false,
  initialDraft,
  onClose,
  onSubmit,
  customers,
  canAssignOwner,
  assignableOwners,
  showCosts,
  canUpdateTechnicalWorkflow = false,
  loadManufacturers,
}: ProjectMetaModalProps): ReactNode {
  const formId = useId();
  const [draft, setDraft] = useState<ProjectDraft>(initialDraft);
  /** When true, meta form uses free-text name to create a customer on submit. */
  const [newCustomerMode, setNewCustomerMode] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** #1610: save in flight — footer locked until the parent settles it. */
  const [saving, setSaving] = useState(false);

  // Reset internal state only on the closed → open transition so the user's
  // in-progress edits are never clobbered by a parent re-render.
  const prevOpen = useRef(open);
  useEffect(() => {
    if (!prevOpen.current && open) {
      setDraft(initialDraft);
      setNewCustomerMode(false);
      setError(null);
    }
    prevOpen.current = open;
  }, [open, initialDraft]);

  // The factory of an existing project never changes.
  const manufacturer = useManufacturerChoice(
    open && !editingId,
    initialDraft.manufacturingOrganizationId ?? '',
    loadManufacturers,
  );

  const pickerCustomers = customersForProjectPicker(
    customers,
    draft.customerId,
  );

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    const base: ProjectDraft = manufacturer.options
      ? { ...draft, manufacturingOrganizationId: manufacturer.value }
      : draft;
    const payload: ProjectDraft = newCustomerMode
      ? {
          ...base,
          customerId: '',
          customerName: (draft.customerName ?? '').trim(),
        }
      : {
          ...base,
          customerId: draft.customerId.trim(),
          customerName: '',
        };
    const err = validateProjectDraft(payload) ?? manufacturer.problem;
    if (err) {
      setError(err);
      return;
    }
    setError(null);
    // #1610: the parent settles the save (await) — on rejection the modal
    // stays open with the draft intact and the footer unlocks for a retry.
    setSaving(true);
    try {
      await onSubmit(payload);
    } finally {
      setSaving(false);
    }
  }

  const modalTitle = editingId
    ? 'Editar cotización'
    : duplicateMode
      ? 'Duplicar cotización'
      : 'Nueva cotización';

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={modalTitle}
      size="md"
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={saving}>
            Cancelar
          </button>
          <button
            type="submit"
            className="btn btn--primary"
            form={formId}
            disabled={saving}
          >
            {saving ? 'Guardando…' : 'Guardar'}
          </button>
        </>
      }
    >
      <form
        id={formId}
        className="catalog-form catalog-form--wide project-meta-form"
        onSubmit={handleSubmit}
      >
        {error ? <p className="catalog-form__error">{error}</p> : null}
        <div className="project-editor__grid">
          <div className="catalog-form__field">
            <label htmlFor="prj-name">Nombre</label>
            <input
              id="prj-name"
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              required
              autoComplete="off"
            />
          </div>
          <div className="catalog-form__field">
            {newCustomerMode ? (
              <>
                <label htmlFor="prj-client">Cliente</label>
                <input
                  id="prj-client"
                  value={draft.customerName ?? ''}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      customerId: '',
                      customerName: e.target.value,
                    })
                  }
                  placeholder="Nombre del nuevo cliente"
                  autoComplete="organization"
                />
              </>
            ) : (
              <CatalogPicker
                id="prj-client"
                label="Cliente"
                placeholder="Seleccionar cliente…"
                searchPlaceholder="Buscar cliente…"
                value={draft.customerId}
                onChange={(customerId) =>
                  setDraft({
                    ...draft,
                    customerId,
                    customerName: '',
                  })
                }
                items={pickerCustomers.map((c) => ({
                  id: c.id,
                  code: '',
                  name: c.name,
                  active: c.active,
                  subtitle: c.email || undefined,
                }))}
                data-testid="project-customer-picker"
              />
            )}
            <div className="catalog-form__field catalog-form__row-check">
              <input
                id="prj-new-client"
                type="checkbox"
                checked={newCustomerMode}
                onChange={(e) => {
                  const next = e.target.checked;
                  setNewCustomerMode(next);
                  setDraft({
                    ...draft,
                    customerId: next ? '' : draft.customerId,
                    customerName: next ? (draft.customerName ?? '') : '',
                  });
                }}
              />
              <label htmlFor="prj-new-client">Nuevo cliente</label>
            </div>
          </div>
          <ProjectManufacturerField id="prj-manufacturer" choice={manufacturer} />
          <div className="catalog-form__field">
            <label htmlFor="prj-currency">Moneda</label>
            <input
              id="prj-currency"
              value={draft.currency}
              onChange={(e) => setDraft({ ...draft, currency: e.target.value })}
              required
            />
          </div>
          <div className="catalog-form__field">
            <label htmlFor="prj-authoring-surface">Superficie de autoría</label>
            <select
              id="prj-authoring-surface"
              data-testid="project-authoring-surface"
              value={draft.authoringSurface ?? 'sketchup'}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  authoringSurface: e.target.value as ProjectAuthoringSurface,
                })
              }
            >
              <option value="sketchup">SketchUp (taller / plugin)</option>
              <option value="proyectar">Proyectar (diseño 3D web)</option>
            </select>
            <span className="catalog-form__hint">
              {draft.authoringSurface === 'proyectar'
                ? 'La autoría se realiza en Proyectar (web). SketchUp abrirá en modo visor de sólo lectura.'
                : 'La autoría se realiza en SketchUp. Proyectar abrirá en modo visor.'}
            </span>
          </div>
          {showCosts ? (
            <>
              <div className="catalog-form__field">
                <label htmlFor="prj-margin">Factor de margen</label>
                <input
                  id="prj-margin"
                  type="number"
                  min={0.01}
                  step="any"
                  value={draft.marginFactor}
                  onChange={(e) =>
                    setDraft({ ...draft, marginFactor: e.target.value })
                  }
                  required
                />
              </div>
              <div className="catalog-form__field">
                <label htmlFor="prj-labor">Mano de obra fija</label>
                <input
                  id="prj-labor"
                  type="number"
                  min={0}
                  step="any"
                  value={draft.laborFixedCost}
                  onChange={(e) =>
                    setDraft({ ...draft, laborFixedCost: e.target.value })
                  }
                  required
                />
              </div>
            </>
          ) : null}
          {/* #257: status is never edited here — workflow chrome + confirm. */}
          <div className="catalog-form__field">
            <span className="catalog-form__label-text">Estado</span>
            <p
              className="catalog-form__readonly"
              data-testid="project-meta-status-readonly"
            >
              {projectStatusLabel(draft.status)}
              {editingId ? (
                <span className="catalog-form__hint">
                  {' '}
                  — el estado comercial se gestiona en la revisión de cotización
                </span>
              ) : null}
            </p>
          </div>
        </div>
        {assignableOwners.length > 0 ? (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
              gap: 'var(--space-3)',
              marginTop: 'var(--space-3)',
            }}
          >
            {canAssignOwner ? (
              <div className="catalog-form__field">
                <label htmlFor="prj-owner">Responsable Comercial (Ventas)</label>
                <select
                  id="prj-owner"
                  value={draft.ownerUserId}
                  onChange={(e) =>
                    setDraft({ ...draft, ownerUserId: e.target.value })
                  }
                  data-testid="project-owner-select"
                >
                  {assignableOwners.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                      {u.role ? ` (${u.role})` : ''}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
            <div className="catalog-form__field">
              <label htmlFor="prj-engineer">Responsable Técnico / Ingeniero</label>
              <select
                id="prj-engineer"
                value={draft.assignedEngineerId ?? ''}
                onChange={(e) =>
                  setDraft({ ...draft, assignedEngineerId: e.target.value })
                }
                data-testid="project-engineer-select"
              >
                <option value="">-- Sin asignar --</option>
                {assignableOwners.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                    {u.role ? ` (${u.role})` : ''}
                  </option>
                ))}
              </select>
            </div>
          </div>
        ) : null}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
            gap: 'var(--space-3)',
            marginTop: 'var(--space-3)',
          }}
        >
          <div className="catalog-form__field">
            <label htmlFor="prj-install-date">Fecha de Instalación en Obra</label>
            <input
              id="prj-install-date"
              type="date"
              value={draft.installationScheduledDate ?? ''}
              disabled={!canUpdateTechnicalWorkflow}
              aria-describedby={canUpdateTechnicalWorkflow ? undefined : 'prj-install-date-hint'}
              onChange={(e) =>
                setDraft({ ...draft, installationScheduledDate: e.target.value })
              }
            />
            {canUpdateTechnicalWorkflow ? null : (
              <span id="prj-install-date-hint" className="catalog-form__hint">
                La fija ingeniería, producción o gerencia.
              </span>
            )}
          </div>
        </div>
        <div className="catalog-form__field" style={{ marginTop: 'var(--space-3)' }}>
          <label htmlFor="prj-notes">Notas</label>
          <input
            id="prj-notes"
            value={draft.notes}
            onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
          />
        </div>

      </form>
    </Modal>
  );
}
