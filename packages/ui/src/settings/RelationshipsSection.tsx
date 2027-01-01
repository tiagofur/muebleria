/**
 * RelationshipsSection — Ajustes › vínculos entre talleres (#459, sobre #453).
 *
 * El servidor decide qué puede hacer cada taller y devuelve `actions`; acá se
 * explica qué concede cada vínculo y se confirma cada paso. Vive fuera del
 * formulario de preferencias: sus propios envíos no deben guardar los ajustes.
 */
import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Handshake, Plus } from 'lucide-react';
import {
  GraneteApiClient,
  GraneteApiError,
  type OrganizationRelationship,
  type OrganizationRelationshipAction,
  type OrganizationRelationshipCapability,
  type OrganizationRelationshipType,
} from '@granete/storage';
import { relationshipCapabilities, relationshipTermsWithin, type RelationshipParty } from '@granete/domain';
import { EmptyState, InlineLoading, Modal, submitBusyLabel } from '../common';
import { AuditTimeline, MFAEnrollmentHint, useStepUp } from '../security';
import './relationships.css';

export type RelationshipsConfig = {
  readonly baseUrl: string;
  readonly token: string;
  readonly organization: { readonly id: string; readonly slug: string; readonly type: string };
  /** Sólo administración propone y cambia; ventas consulta. */
  readonly canManage: boolean;
};

export type RelationshipsSectionProps = RelationshipsConfig & {
  /** Cambia cuando otra parte de la pantalla creó un vínculo. */
  readonly refreshKey?: number;
  readonly onChanged?: () => void;
};

const CAPABILITY_LABELS: Record<OrganizationRelationshipCapability, string> = {
  'catalog:consume': 'Vender con el catálogo de la fábrica',
  'catalog:receive_updates': 'Recibir actualizaciones del catálogo',
  'quote:submit': 'Enviar cotizaciones a la fábrica',
  'quote:view': 'Ver las cotizaciones que recibe',
  'manufacturing_order:create': 'Encargar obras a la fábrica',
  'manufacturing_order:view_status': 'Ver el avance de sus obras',
  'manufacturing_order:review': 'Revisar las obras que recibe',
  'commercial_status:share': 'Compartir el estado comercial',
  'installation_order:assign': 'Encargar instalaciones',
  'installation_order:execute': 'Hacer las instalaciones',
};

const PROPOSAL_TYPES: ReadonlyArray<{ readonly type: OrganizationRelationshipType; readonly label: string; readonly factoryOnly?: boolean }> = [
  { type: 'sales_channel', label: 'Vende lo que fabricamos', factoryOnly: true },
  { type: 'manufacturer', label: 'Fabrica para nosotros' },
  { type: 'installation_partner', label: 'Instala para nosotros' },
];

function roleLabel(relationship: OrganizationRelationship, party: RelationshipParty): string {
  switch (relationship.type) {
    case 'sales_channel': return party === 'source' ? 'Vende lo que fabricamos' : 'Fabrica para nosotros';
    case 'manufacturer': return party === 'source' ? 'Fabrica para nosotros' : 'Vende lo que fabricamos';
    case 'installation_partner': return party === 'source' ? 'Instala para nosotros' : 'Nos encarga instalaciones';
    case 'service_partner': return 'Servicio';
  }
}

function dateLabel(iso: string): string {
  return new Date(iso).toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** El día local de un instante, como lo pide `<input type="date">`. */
function dayOf(iso: string | null): string {
  if (iso === null) return '';
  const date = new Date(iso);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** El último día vale entero. Un día sin cambios conserva el instante exacto. */
function endOfDay(day: string, current: string | null = null): string | null {
  if (!day) return null;
  if (current !== null && dayOf(current) === day) return current;
  return new Date(`${day}T23:59:59`).toISOString();
}

function statusOf(relationship: OrganizationRelationship, party: RelationshipParty): { readonly label: string; readonly tone: string } {
  switch (relationship.status) {
    case 'draft': return { label: 'Borrador', tone: 'neutral' };
    case 'invited': return party === 'source'
      ? { label: 'Espera su respuesta', tone: 'info' }
      : { label: 'Espera tu respuesta', tone: 'warning' };
    case 'suspended': return { label: 'Suspendido', tone: 'warning' };
    case 'terminated': return { label: 'Terminado', tone: 'neutral' };
    case 'active':
      if (relationship.usable) return { label: 'Activo', tone: 'success' };
      if (relationship.valid_to !== null && Date.parse(relationship.valid_to) <= Date.now()) return { label: 'Plazo vencido', tone: 'warning' };
      if (Date.parse(relationship.valid_from) > Date.now()) return { label: `Empieza el ${dateLabel(relationship.valid_from)}`, tone: 'info' };
      return { label: 'Sin efecto: un taller no está habilitado', tone: 'warning' };
  }
}

function openWorkLabel(count: number): string {
  if (count === 0) return 'No hay obras abiertas entre los dos talleres.';
  return count === 1
    ? 'Hay 1 obra abierta entre los dos talleres. Sigue igual.'
    : `Hay ${count} obras abiertas entre los dos talleres. Siguen igual.`;
}

function errorMessage(error: unknown): string {
  return error instanceof GraneteApiError ? error.payload.message : 'No se pudo completar. Revisá tu conexión y volvé a intentar.';
}

function CapabilityGroups({ type, party, counterparty, granted, onToggle }: {
  readonly type: OrganizationRelationshipType;
  readonly party: RelationshipParty;
  readonly counterparty: string;
  readonly granted: readonly string[];
  readonly onToggle?: (capability: OrganizationRelationshipCapability) => void;
}): ReactNode {
  const entries = relationshipCapabilities(type).filter((entry) => onToggle || granted.includes(entry.capability));
  const groups = [
    { title: 'Tu taller puede', items: entries.filter((entry) => entry.holder === party) },
    { title: `${counterparty} puede`, items: entries.filter((entry) => entry.holder !== party) },
  ].filter((group) => group.items.length > 0);
  return (
    <div className="relationship-permissions">
      {groups.map((group) => (
        <div key={group.title} role="group" aria-label={group.title}>
          <p className="relationship-permissions__title">{group.title}</p>
          <ul className="relationship-permissions__list">
            {group.items.map((entry) => {
              const capability = entry.capability as OrganizationRelationshipCapability;
              return (
                <li key={capability}>
                  {onToggle ? (
                    <label className="relationship-permissions__option">
                      <input type="checkbox" checked={granted.includes(capability)} onChange={() => onToggle(capability)} />
                      {CAPABILITY_LABELS[capability]}
                    </label>
                  ) : CAPABILITY_LABELS[capability]}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}

type DialogKind = 'accept' | 'suspend' | 'terminate' | 'update_terms' | 'accept_terms';
type DialogState = { readonly kind: DialogKind; readonly relationship: OrganizationRelationship } | { readonly kind: 'propose' };

const ACTION_LABELS: Record<OrganizationRelationshipAction, string> = {
  accept: 'Revisar y aceptar',
  suspend: 'Suspender',
  reactivate: 'Reactivar',
  terminate: 'Terminar',
  update_terms: 'Cambiar permisos',
  accept_terms: 'Revisar el cambio',
  decline_terms: 'Rechazar el cambio',
};

function actionLabel(action: OrganizationRelationshipAction, relationship: OrganizationRelationship, organizationId: string): string {
  if (action === 'decline_terms' && relationship.pending_terms?.proposed_by_organization_id === organizationId) return 'Retirar tu propuesta';
  if (action === 'terminate' && relationship.status === 'invited') {
    return relationship.source.id === organizationId ? 'Retirar la propuesta' : 'Rechazar';
  }
  return ACTION_LABELS[action];
}

export function RelationshipsSection({ baseUrl, token, organization, canManage, refreshKey = 0, onChanged }: RelationshipsSectionProps): ReactNode {
  const api = useMemo(() => new GraneteApiClient(baseUrl), [baseUrl]);
  const stepUp = useStepUp({ baseUrl, token });
  const [items, setItems] = useState<readonly OrganizationRelationship[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [history, setHistory] = useState<{ readonly id: string; readonly name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoadError(false);
    try {
      const page = await api.listOrganizationRelationshipsPage(token, null, signal);
      if (signal?.aborted) return;
      setItems(page.items);
      setCursor(page.next_cursor);
    } catch {
      if (!signal?.aborted) setLoadError(true);
    }
  }, [api, token]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, refreshKey]);

  const loadMore = async () => {
    if (cursor === null) return;
    setLoadingMore(true);
    try {
      const page = await api.listOrganizationRelationshipsPage(token, cursor);
      setItems((current) => {
        const known = new Set((current ?? []).map((item) => item.id));
        return [...(current ?? []), ...page.items.filter((item) => !known.has(item.id))];
      });
      setCursor(page.next_cursor);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setLoadingMore(false);
    }
  };

  const openDialog = (next: DialogState) => {
    setError(null);
    setNotice(null);
    stepUp.dismissEnrollmentHint();
    setDialog(next);
  };

  /** Corre un paso confirmado; si el vínculo cambió, trae lo vigente antes de reintentar. */
  const run = async (label: string, done: string, command: (key: string) => Promise<OrganizationRelationship>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    stepUp.dismissEnrollmentHint();
    try {
      const result = await stepUp.run('organization_admin', label, command);
      if (!result) return;
      setItems((current) => {
        const rest = current ?? [];
        return rest.some((item) => item.id === result.id)
          ? rest.map((item) => (item.id === result.id ? result : item))
          : [result, ...rest];
      });
      setNotice(done);
      setDialog(null);
      onChanged?.();
    } catch (cause) {
      setError(errorMessage(cause));
      if (cause instanceof GraneteApiError && cause.status === 409 && dialog && dialog.kind !== 'propose') {
        await refresh(dialog.relationship.id);
      } else if (cause instanceof GraneteApiError && cause.status === 409) {
        await load();
      }
    } finally {
      setBusy(false);
    }
  };

  const refresh = async (id: string) => {
    try {
      const current = await api.getOrganizationRelationship(token, id);
      setItems((list) => (list ?? []).map((item) => (item.id === id ? current : item)));
      setDialog((open) => {
        if (!open || open.kind === 'propose') return open;
        // Lo que se iba a confirmar ya no se puede hacer: el aviso queda en la lista.
        return current.actions.includes(open.kind) ? { kind: open.kind, relationship: current } : null;
      });
    } catch {
      setDialog(null);
      await load();
    }
  };

  const act = (action: OrganizationRelationshipAction, relationship: OrganizationRelationship) => {
    if (action === 'reactivate') {
      setDialog(null);
      void run('reactivar el vínculo', 'El vínculo está activo otra vez.', (key) =>
        api.reactivateOrganizationRelationship(token, relationship.id, relationship.version, key));
    } else if (action === 'decline_terms') {
      setDialog(null);
      void run('responder al cambio de permisos', 'El cambio no se aplicó. Siguen los permisos de siempre.', (key) =>
        api.declineOrganizationRelationshipTerms(token, relationship.id, relationship.version, key));
    } else {
      openDialog({ kind: action, relationship });
    }
  };

  const partyOf = (relationship: OrganizationRelationship): RelationshipParty =>
    relationship.source.id === organization.id ? 'source' : 'target';
  const open = (items ?? []).filter((item) => item.status !== 'terminated');
  const ended = (items ?? []).filter((item) => item.status === 'terminated');

  const card = (relationship: OrganizationRelationship) => {
    const party = partyOf(relationship);
    const other = party === 'source' ? relationship.target : relationship.source;
    const status = statusOf(relationship, party);
    const pending = relationship.pending_terms;
    return (
      <li key={relationship.id} className="relationship-card" aria-label={`Vínculo con ${other.name}`}>
        <div className="relationship-card__head">
          <div className="relationship-card__name">
            <strong>{other.name}</strong>
            <span className="settings-hint">{roleLabel(relationship, party)} · {other.slug}</span>
          </div>
          <span className={`status-badge status-badge--${status.tone}`}>{status.label}</span>
        </div>
        {relationship.status_reason ? <p className="relationship-card__line">Motivo: {relationship.status_reason}</p> : null}
        {relationship.status !== 'terminated' && relationship.valid_to !== null ? (
          <p className="relationship-card__line">Vale hasta el {dateLabel(relationship.valid_to)}.</p>
        ) : null}
        {pending ? (
          <p className="relationship-card__line relationship-card__line--pending">
            {pending.proposed_by_organization_id === organization.id
              ? `Propusiste cambiar los permisos. Espera la respuesta de ${other.name}; mientras tanto siguen los de ahora.`
              : `${other.name} propuso cambiar los permisos. Mientras no respondas siguen los de ahora.`}
          </p>
        ) : null}
        <details className="relationship-card__details">
          <summary>Qué puede hacer cada taller</summary>
          <CapabilityGroups type={relationship.type} party={party} counterparty={other.name} granted={relationship.capabilities} />
        </details>
        {canManage ? (
          <div className="relationship-card__actions">
            {relationship.actions.map((action) => (
              <button
                key={action}
                type="button"
                className={`btn btn--small ${action === 'accept' || action === 'accept_terms' ? 'btn--primary' : 'btn--secondary'}`}
                disabled={busy}
                onClick={() => act(action, relationship)}
              >
                {actionLabel(action, relationship, organization.id)}
              </button>
            ))}
            <button type="button" className="btn btn--small btn--ghost" aria-label={`Ver el historial con ${other.name}`} onClick={() => setHistory({ id: relationship.id, name: other.name })}>
              Ver historial
            </button>
          </div>
        ) : null}
      </li>
    );
  };

  return (
    <section className="relationships" aria-labelledby="relationships-title" data-testid="relationships">
      <header className="relationships__head">
        <div>
          <h2 id="relationships-title" className="relationships__title">
            <Handshake size={16} aria-hidden /> Vínculos con otros talleres
          </h2>
          <p className="settings-hint">
            Un vínculo dice qué puede hacer cada taller con el otro, sin sumar personas al equipo ajeno. Identificador de tu
            taller: <strong className="relationships__slug">{organization.slug}</strong>
          </p>
        </div>
        {canManage && items !== null ? (
          <button type="button" className="btn btn--primary" onClick={() => openDialog({ kind: 'propose' })}>
            <Plus size={14} aria-hidden /> Proponer vínculo
          </button>
        ) : null}
      </header>

      {notice ? <p role="status" className="settings-saved">{notice}</p> : null}
      {error && dialog === null ? <p role="alert" className="relationships__error">{error}</p> : null}
      {stepUp.enrollmentRequired && dialog === null ? <MFAEnrollmentHint /> : null}

      {loadError ? (
        <EmptyState
          title="No se pudieron cargar los vínculos"
          description="Revisá tu conexión y volvé a intentar."
          actionLabel="Reintentar"
          onAction={() => void load()}
        />
      ) : items === null ? (
        <InlineLoading label="Cargando vínculos…" />
      ) : (
        <>
          {open.length === 0 ? <p className="settings-hint">Tu taller no tiene vínculos abiertos.</p> : <ul className="relationships__list">{open.map(card)}</ul>}
          {ended.length > 0 ? (
            <details>
              <summary>Terminados ({ended.length})</summary>
              <ul className="relationships__list">{ended.map(card)}</ul>
            </details>
          ) : null}
          {cursor !== null ? (
            <button type="button" className="btn btn--secondary" disabled={loadingMore} onClick={() => void loadMore()}>
              {submitBusyLabel(loadingMore, 'Cargar más', 'Cargando…')}
            </button>
          ) : null}
        </>
      )}

      {dialog ? (
        <RelationshipDialog
          // Un vínculo que cambió se vuelve a leer: nada de lo escrito se confirma sobre otra versión.
          key={dialog.kind === 'propose' ? 'propose' : `${dialog.kind}:${dialog.relationship.id}:${dialog.relationship.version}:${dialog.relationship.open_work_count}`}
          dialog={dialog}
          organization={organization}
          busy={busy}
          error={error}
          enrollmentRequired={stepUp.enrollmentRequired}
          onClose={() => { if (!busy) { setDialog(null); setError(null); } }}
          onRun={run}
          api={api}
          token={token}
        />
      ) : null}
      {history ? (
        <Modal open onClose={() => setHistory(null)} title={`Historial con ${history.name}`} size="lg" dataTestId="relationship-history">
          <AuditTimeline
            scopeKey={`${token}:${history.id}`}
            relationshipId={history.id}
            load={(filters, after, signal) => api.listOrganizationAuditPage(token, filters, after, signal)}
            exportFile={(filters, format) => api.exportOrganizationAuditFile(token, filters, format)}
            emptyDescription="Acá vas a ver los cambios del vínculo, del catálogo y de los precios, y los pedidos entre los dos talleres."
          />
        </Modal>
      ) : null}
      {stepUp.modal}
    </section>
  );
}

function RelationshipDialog({ dialog, organization, busy, error, enrollmentRequired, onClose, onRun, api, token }: {
  readonly dialog: DialogState;
  readonly organization: RelationshipsConfig['organization'];
  readonly busy: boolean;
  readonly error: string | null;
  readonly enrollmentRequired: boolean;
  readonly onClose: () => void;
  readonly onRun: (label: string, done: string, command: (key: string) => Promise<OrganizationRelationship>) => Promise<void>;
  readonly api: GraneteApiClient;
  readonly token: string;
}): ReactNode {
  const relationship = dialog.kind === 'propose' ? null : dialog.relationship;
  const party: RelationshipParty = relationship === null || relationship.source.id === organization.id ? 'source' : 'target';
  const other = relationship === null ? null : party === 'source' ? relationship.target : relationship.source;
  const types = PROPOSAL_TYPES.filter((option) => !option.factoryOnly || organization.type === 'factory');
  const allOf = (value: OrganizationRelationshipType) =>
    relationshipCapabilities(value).map((entry) => entry.capability as OrganizationRelationshipCapability);

  // Quien propuso retoma su propuesta donde la dejó.
  const base = relationship?.pending_terms ?? relationship;
  const [type, setType] = useState<OrganizationRelationshipType>(relationship?.type ?? types[0]!.type);
  const [slug, setSlug] = useState('');
  const [reason, setReason] = useState('');
  const [capabilities, setCapabilities] = useState<readonly OrganizationRelationshipCapability[]>(base?.capabilities ?? allOf(type));
  const [until, setUntil] = useState(dayOf(base?.valid_to ?? null));

  const toggle = (capability: OrganizationRelationshipCapability) =>
    setCapabilities((current) => current.includes(capability) ? current.filter((item) => item !== capability) : [...current, capability]);
  // Una propuesta sólo conserva un instante que ya estaba escrito.
  const validTo = endOfDay(until, base?.valid_to ?? null);
  const now = relationship === null ? null : { capabilities: relationship.capabilities, validTo: relationship.valid_to };
  const next = { capabilities, validTo };
  const unchanged = now !== null && relationshipTermsWithin(next, now) && relationshipTermsWithin(now, next);
  const immediate = now !== null && relationshipTermsWithin(next, now);
  const past = validTo !== null && Date.parse(validTo) <= Date.now();
  const otherName = other?.name ?? 'El otro taller';

  const views: Record<DialogState['kind'], { readonly title: string; readonly submit: string; readonly ready: boolean; readonly body: ReactNode; readonly send: () => Promise<void> }> = {
    propose: {
      title: 'Proponer un vínculo',
      submit: 'Enviar propuesta',
      ready: slug.trim() !== '' && capabilities.length > 0 && !past,
      send: () => onRun('proponer el vínculo', 'Propuesta enviada. El vínculo empieza cuando el otro taller la acepte.', (key) =>
        api.proposeOrganizationRelationship(token, {
          type, counterparty_slug: slug.trim(), capabilities, ...(validTo === null ? {} : { valid_to: validTo }),
        }, key)),
      body: (
        <>
          <div className="catalog-form__field">
            <label htmlFor="relationship-type">El otro taller</label>
            <select id="relationship-type" className="input" value={type} onChange={(event) => {
              const value = event.target.value as OrganizationRelationshipType;
              setType(value);
              setCapabilities(allOf(value));
            }}>
              {types.map((option) => <option key={option.type} value={option.type}>{option.label}</option>)}
            </select>
          </div>
          <div className="catalog-form__field">
            <label htmlFor="relationship-slug">Identificador del otro taller</label>
            <input id="relationship-slug" className="input" value={slug} autoComplete="off" autoCapitalize="none" spellCheck={false}
              onChange={(event) => setSlug(event.target.value)} aria-describedby="relationship-slug-hint" />
            <p id="relationship-slug-hint" className="settings-hint">Pedíselo a su administrador: lo ve en Ajustes, en esta misma sección.</p>
          </div>
        </>
      ),
    },
    accept: {
      title: `Aceptar el vínculo con ${otherName}`,
      submit: 'Aceptar vínculo',
      ready: true,
      send: () => onRun('aceptar el vínculo', `El vínculo con ${otherName} está activo.`, (key) =>
        api.acceptOrganizationRelationship(token, relationship!.id, relationship!.version, { terms_version: relationship!.terms_version }, key)),
      body: relationship ? (
        <>
          <CapabilityGroups type={relationship.type} party={party} counterparty={otherName} granted={relationship.capabilities} />
          <p className="settings-hint">{relationship.valid_to === null ? 'No tiene fecha de fin.' : `Vale hasta el ${dateLabel(relationship.valid_to)}.`}</p>
        </>
      ) : null,
    },
    accept_terms: {
      title: `Cambio que propuso ${otherName}`,
      submit: 'Aceptar cambio',
      ready: true,
      send: () => onRun('aceptar el cambio de permisos', 'Los permisos nuevos ya valen.', (key) =>
        api.acceptOrganizationRelationshipTerms(token, relationship!.id, relationship!.version, { terms_version: relationship!.pending_terms!.terms_version }, key)),
      body: relationship?.pending_terms ? <TermsDifference relationship={relationship} party={party} counterparty={otherName} /> : null,
    },
    update_terms: {
      title: `Permisos con ${otherName}`,
      submit: immediate ? 'Aplicar cambio' : 'Enviar propuesta',
      ready: capabilities.length > 0 && !unchanged && !past,
      send: () => onRun('cambiar los permisos del vínculo', immediate
        ? 'El cambio ya vale.'
        : `Propuesta enviada. Los permisos cambian cuando ${otherName} la acepte.`, (key) =>
        api.updateOrganizationRelationshipTerms(token, relationship!.id, relationship!.version, { capabilities, valid_to: validTo }, key)),
      body: null,
    },
    suspend: {
      title: `Suspender el vínculo con ${otherName}`,
      submit: 'Suspender',
      ready: reason.trim() !== '',
      send: () => onRun('suspender el vínculo', 'El vínculo está suspendido.', (key) =>
        api.suspendOrganizationRelationship(token, relationship!.id, relationship!.version, { reason: reason.trim() }, key)),
      body: <p>Nadie puede empezar nada nuevo con este vínculo hasta que tu taller lo reactive. {openWorkLabel(relationship?.open_work_count ?? 0)}</p>,
    },
    terminate: {
      title: relationship?.status === 'invited' ? `Descartar la propuesta con ${otherName}` : `Terminar el vínculo con ${otherName}`,
      submit: relationship?.status === 'invited' ? 'Descartar propuesta' : 'Terminar vínculo',
      ready: reason.trim() !== '',
      send: () => onRun('terminar el vínculo', relationship?.status === 'invited' ? 'La propuesta quedó descartada.' : 'El vínculo terminó.', (key) =>
        api.terminateOrganizationRelationship(token, relationship!.id, relationship!.version, { reason: reason.trim(), open_work_count: relationship!.open_work_count }, key)),
      body: relationship?.status === 'invited'
        ? <p>Para vincularse después hay que proponerlo de nuevo.</p>
        : <p>No se puede deshacer: para volver a trabajar juntos hay que proponer otro vínculo. {openWorkLabel(relationship?.open_work_count ?? 0)}</p>,
    },
  };
  const view = views[dialog.kind];
  const editsTerms = dialog.kind === 'propose' || dialog.kind === 'update_terms';
  const asksReason = dialog.kind === 'suspend' || dialog.kind === 'terminate';

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (view.ready && !busy) void view.send();
  };

  return (
    <Modal open onClose={onClose} title={view.title} size="md" dataTestId="relationship-dialog">
      <form className="relationship-form" onSubmit={submit}>
        {view.body}
        {editsTerms ? (
          <>
            <CapabilityGroups type={type} party={party} counterparty={otherName} granted={capabilities} onToggle={toggle} />
            <p className="settings-hint">
              Hoy el permiso que ya cambia lo que se puede hacer es «{CAPABILITY_LABELS['manufacturing_order:create']}». Los demás
              quedan acordados y empiezan a valer cuando esa parte esté disponible.
            </p>
            <div className="catalog-form__field">
              <label htmlFor="relationship-until">Último día (opcional)</label>
              <input id="relationship-until" type="date" className="input" value={until} onChange={(event) => setUntil(event.target.value)} />
              {past ? <p role="alert" className="relationships__error">Elegí un día que no haya pasado.</p> : null}
            </div>
          </>
        ) : null}
        {dialog.kind === 'update_terms' && !unchanged && capabilities.length > 0 && !past ? (
          <p role="status" className="relationship-form__effect">
            {immediate
              ? 'Estás quitando permisos o tiempo: vale al instante, sin esperar respuesta.'
              : `Estás sumando permisos o tiempo: ${otherName} tiene que aceptarlo. Hasta entonces siguen los de ahora.`}
            {' '}Las obras que ya existen no cambian.
          </p>
        ) : null}
        {editsTerms && capabilities.length === 0 ? (
          <p role="alert" className="relationships__error">Dejá al menos un permiso. Para cortar todo, terminá o suspendé el vínculo.</p>
        ) : null}
        {asksReason ? (
          <div className="catalog-form__field">
            <label htmlFor="relationship-reason">Motivo</label>
            <textarea id="relationship-reason" className="input" rows={3} value={reason} onChange={(event) => setReason(event.target.value)}
              aria-describedby="relationship-reason-hint" />
            <p id="relationship-reason-hint" className="settings-hint">El otro taller lo va a leer.</p>
          </div>
        ) : null}
        {error ? <p role="alert" className="relationships__error">{error}</p> : null}
        {enrollmentRequired ? <MFAEnrollmentHint /> : null}
        <div className="relationship-form__actions">
          <button type="button" className="btn btn--secondary" onClick={onClose} disabled={busy}>Cancelar</button>
          <button type="submit" className={`btn ${dialog.kind === 'terminate' ? 'btn--danger' : 'btn--primary'}`} disabled={busy || !view.ready}>
            {submitBusyLabel(busy, view.submit, 'Enviando…')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function TermsDifference({ relationship, party, counterparty }: {
  readonly relationship: OrganizationRelationship;
  readonly party: RelationshipParty;
  readonly counterparty: string;
}): ReactNode {
  const pending = relationship.pending_terms;
  if (!pending) return null;
  const added = pending.capabilities.filter((capability) => !relationship.capabilities.includes(capability));
  const removed = relationship.capabilities.filter((capability) => !pending.capabilities.includes(capability));
  const until = (value: string | null) => (value === null ? 'sin fecha de fin' : `hasta el ${dateLabel(value)}`);
  return (
    <>
      {added.length > 0 ? (
        <div>
          <p><strong>Se suma</strong></p>
          <CapabilityGroups type={relationship.type} party={party} counterparty={counterparty} granted={added} />
        </div>
      ) : null}
      {removed.length > 0 ? (
        <div>
          <p><strong>Se quita</strong></p>
          <CapabilityGroups type={relationship.type} party={party} counterparty={counterparty} granted={removed} />
        </div>
      ) : null}
      {pending.valid_to !== relationship.valid_to ? <p>Plazo: ahora {until(relationship.valid_to)}; pasa a {until(pending.valid_to)}.</p> : null}
      <p className="settings-hint">Las obras que ya existen no cambian.</p>
    </>
  );
}
