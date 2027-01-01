/**
 * AuditTimeline (#461) — el historial de seguridad como lo lee una persona.
 *
 * El servidor redacta cada evento y decide qué se puede ver; esta pantalla
 * muestra esa frase, sus detalles y los filtros. Nunca muestra el código del
 * evento, un identificador interno ni el contenido sin traducir.
 */

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, Download, RefreshCw, X } from 'lucide-react';
import {
  GraneteApiError,
  type AuditCategory,
  type AuditExport,
  type AuditExportFormat,
  type AuditFilters,
  type AuditResourceType,
  type AuditTimeline as AuditTimelinePage,
  type AuditTimelineEvent,
} from '@granete/storage';
import { EmptyState, PageLoading } from '../common';
import './auditTimeline.css';

export type AuditPerson = { readonly id: string; readonly name: string };

export type AuditTimelineProps = {
  /** Cambia cuando cambia el origen (otro taller, otra sesión): recarga. */
  readonly scopeKey: string;
  readonly load: (filters: AuditFilters, cursor: string | null, signal: AbortSignal) => Promise<AuditTimelinePage>;
  readonly exportFile: (filters: AuditFilters, format: AuditExportFormat) => Promise<AuditExport>;
  /** Personas para filtrar; sin lista no se ofrece el filtro. */
  readonly people?: readonly AuditPerson[];
  readonly emptyDescription: string;
  /** Sólo lo de un vínculo entre talleres: todo es de la misma área, así que no se ofrece ese filtro. */
  readonly relationshipId?: string;
};

const CATEGORY_LABELS: Readonly<Record<AuditCategory, string>> = {
  access: 'Ingresos y cuentas',
  team: 'Equipo',
  organization: 'Taller',
  support: 'Soporte',
  devices: 'Dispositivos y SketchUp',
  catalog: 'Catálogo y precios',
  sales: 'Ventas',
  production: 'Diseño y producción',
  other: 'Otros',
};
const CATEGORIES = Object.keys(CATEGORY_LABELS) as readonly AuditCategory[];

/** `one` nombra el filtro en el evento; `some`, el filtro puesto. */
const RESOURCE_LABELS: Readonly<Record<AuditResourceType, { readonly one: string; readonly some: string }>> = {
  project: { one: 'Esta obra', some: 'Obra' },
  person: { one: 'Esta persona', some: 'Persona afectada' },
  invitation: { one: 'Esta invitación', some: 'Invitación' },
  device: { one: 'Este dispositivo', some: 'Un dispositivo' },
  design: { one: 'Este diseño', some: 'Un diseño' },
  quote_revision: { one: 'Esta cotización', some: 'Una revisión de cotización' },
  production_release: { one: 'Esta liberación', some: 'Una liberación a producción' },
  hardware_asset: { one: 'Este modelo 3D', some: 'Un modelo 3D de herraje' },
  grip_style: { one: 'Este estilo de jaladera', some: 'Un estilo de jaladera' },
};

/** Un filtro que se toma de un evento: nadie escribe un identificador. */
type AuditSubject = {
  readonly key: 'resource' | 'relationship' | 'support';
  readonly id: string;
  readonly one: string;
  readonly some: string;
  readonly filters: Pick<AuditFilters, 'resourceType' | 'resourceId' | 'relationshipId' | 'supportSessionId'>;
};

function subjectsOf(event: AuditTimelineEvent): readonly AuditSubject[] {
  const subjects: AuditSubject[] = (event.resources ?? []).map(({ type, id, name }) => ({
    key: 'resource', id, one: RESOURCE_LABELS[type].one,
    some: name ? `${RESOURCE_LABELS[type].some}: ${name}` : RESOURCE_LABELS[type].some,
    filters: { resourceType: type, resourceId: id },
  }));
  if (event.relationship_id) {
    subjects.push({
      key: 'relationship', id: event.relationship_id, one: 'Esta relación entre talleres', some: 'Una relación entre talleres',
      filters: { relationshipId: event.relationship_id },
    });
  }
  if (event.support_session_id) {
    subjects.push({
      key: 'support', id: event.support_session_id, one: 'Esta sesión de soporte', some: 'Una sesión de soporte',
      filters: { supportSessionId: event.support_session_id },
    });
  }
  return subjects;
}

type FilterForm = {
  readonly category: AuditCategory | '';
  readonly person: string;
  readonly from: string;
  readonly to: string;
  /** Uno por clase: elegir otra obra reemplaza la anterior. */
  readonly subjects: readonly AuditSubject[];
};
const NO_FILTERS: FilterForm = { category: '', person: '', from: '', to: '', subjects: [] };

/** El inicio de un día local; `days` corre la fecha para cerrar el período. */
function localDayStart(day: string, days = 0): string | undefined {
  const [year, month, date] = day.split('-').map(Number);
  if (!year || !month || !date) return undefined;
  return new Date(year, month - 1, date + days).toISOString();
}

function toFilters(form: FilterForm): AuditFilters {
  return {
    category: form.category || undefined,
    actorUserId: form.person || undefined,
    from: localDayStart(form.from),
    to: localDayStart(form.to, 1),
    ...Object.assign({}, ...form.subjects.map((subject) => subject.filters)),
  };
}

function formatMoment(iso: string): string {
  return new Date(iso).toLocaleString('es-MX', { dateStyle: 'medium', timeStyle: 'short' });
}

function dayLabel(iso: string): string {
  return new Date(iso).toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}

function groupByDay(events: readonly AuditTimelineEvent[]) {
  const days: { label: string; events: AuditTimelineEvent[] }[] = [];
  for (const event of events) {
    const label = dayLabel(event.occurred_at);
    const last = days[days.length - 1];
    if (last?.label === label) last.events.push(event);
    else days.push({ label, events: [event] });
  }
  return days;
}

function saveExport(file: AuditExport, format: AuditExportFormat): void {
  const blob = format === 'json'
    ? new Blob([JSON.stringify(file.events ?? [], null, 2)], { type: 'application/json' })
    : new Blob([file.csv ?? ''], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.file_name;
  link.click();
  URL.revokeObjectURL(url);
}

export function AuditTimeline({ scopeKey, load, exportFile, people, emptyDescription, relationshipId }: AuditTimelineProps): ReactNode {
  const [form, setForm] = useState<FilterForm>(NO_FILTERS);
  const [events, setEvents] = useState<readonly AuditTimelineEvent[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [status, setStatus] = useState<'loading' | 'more' | 'ready' | 'failed'>('loading');
  const [notice, setNotice] = useState<string | null>(null);
  const [exporting, setExporting] = useState<AuditExportFormat | null>(null);
  const id = useId();
  // The callbacks may be new on every render of the parent; only the scope and
  // the filters start a new reading.
  const loadRef = useRef(load);
  loadRef.current = load;
  const filtersRef = useRef((filters: FilterForm): AuditFilters => toFilters(filters));
  filtersRef.current = (filters) => ({ ...toFilters(filters), ...(relationshipId ? { relationshipId } : {}) });
  const request = useRef<AbortController | null>(null);
  const scopeRef = useRef<string | null>(scopeKey);
  useEffect(() => {
    scopeRef.current = scopeKey;
    // Lo tomado de un evento es de ese origen: en otro no encuentra nada.
    setForm((current) => (current.subjects.length > 0 ? { ...current, subjects: [] } : current));
    return () => { scopeRef.current = null; };
  }, [scopeKey]);

  const read = useCallback(async (filters: FilterForm, after: string | null) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setStatus(after ? 'more' : 'loading');
    setNotice(null);
    try {
      const page = await loadRef.current(filtersRef.current(filters), after, controller.signal);
      if (controller.signal.aborted) return;
      setEvents((current) => (after ? [...current, ...page.items] : page.items));
      setCursor(page.next_cursor);
      setStatus('ready');
    } catch {
      if (controller.signal.aborted) return;
      if (after) {
        setNotice('No se pudieron cargar más eventos. Revisá tu conexión y volvé a intentar.');
        setStatus('ready');
      } else {
        setEvents([]);
        setStatus('failed');
      }
    }
  }, []);

  useEffect(() => {
    void read(form, null);
    return () => request.current?.abort();
  }, [form, read, scopeKey]);

  const update = (change: Partial<FilterForm>) => setForm((current) => ({ ...current, ...change }));
  const filtered = form.category !== '' || form.person !== '' || form.from !== '' || form.to !== '' || form.subjects.length > 0;
  const addSubject = (subject: AuditSubject) => update({
    subjects: [...form.subjects.filter((current) => current.key !== subject.key), subject],
  });

  const handleExport = async (format: AuditExportFormat) => {
    setExporting(format);
    setNotice(null);
    try {
      const file = await exportFile(filtersRef.current(form), format);
      // Another origin is on screen: its reader did not ask for this file.
      if (scopeRef.current === scopeKey) saveExport(file, format);
    } catch (error) {
      if (scopeRef.current !== scopeKey) return;
      setNotice(error instanceof GraneteApiError && error.status === 422
        ? error.message
        : 'No se pudo exportar el historial. Revisá tu conexión y volvé a intentar.');
    } finally {
      setExporting(null);
    }
  };

  return (
    <section className="audit-timeline" aria-label={relationshipId ? 'Historial del vínculo' : 'Historial de seguridad'}>
      <div className="audit-timeline__toolbar">
        {relationshipId ? null : (
          <label className="audit-timeline__field" htmlFor={`${id}-category`}>
            Área
            <select id={`${id}-category`} value={form.category} onChange={(e) => update({ category: e.target.value as FilterForm['category'] })}>
              <option value="">Todas</option>
              {CATEGORIES.map((category) => <option key={category} value={category}>{CATEGORY_LABELS[category]}</option>)}
            </select>
          </label>
        )}
        {people && (
          <label className="audit-timeline__field" htmlFor={`${id}-person`}>
            Persona
            <select id={`${id}-person`} value={form.person} onChange={(e) => update({ person: e.target.value })}>
              <option value="">Todas</option>
              {people.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
            </select>
          </label>
        )}
        <label className="audit-timeline__field" htmlFor={`${id}-from`}>
          Desde
          <input id={`${id}-from`} type="date" value={form.from} max={form.to || undefined} onChange={(e) => update({ from: e.target.value })} />
        </label>
        <label className="audit-timeline__field" htmlFor={`${id}-to`}>
          Hasta
          <input id={`${id}-to`} type="date" value={form.to} min={form.from || undefined} onChange={(e) => update({ to: e.target.value })} />
        </label>
        <div className="audit-timeline__actions">
          <button type="button" className="btn btn--secondary btn--small" onClick={() => void read(form, null)} disabled={status === 'loading'}>
            <RefreshCw size={14} strokeWidth={1.5} aria-hidden="true" /> Actualizar historial
          </button>
          {(['csv', 'json'] as const).map((format) => (
            <button key={format} type="button" className="btn btn--secondary btn--small" onClick={() => void handleExport(format)} disabled={exporting !== null || status !== 'ready' || events.length === 0}>
              <Download size={14} strokeWidth={1.5} aria-hidden="true" /> {exporting === format ? 'Exportando…' : `Exportar ${format.toUpperCase()}`}
            </button>
          ))}
        </div>
      </div>

      {form.subjects.length > 0 && (
        <ul className="audit-timeline__subjects" aria-label="Filtros tomados de un evento">
          {form.subjects.map((subject) => (
            <li key={subject.key} className="meta-chip audit-timeline__subject">
              {subject.some}
              <button
                type="button"
                className="audit-timeline__remove"
                aria-label={`Quitar filtro ${subject.some}`}
                onClick={() => update({ subjects: form.subjects.filter((current) => current !== subject) })}
              >
                <X size={12} strokeWidth={1.5} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}

      {notice && <p className="audit-timeline__notice" role="alert">{notice}</p>}

      {status === 'loading' ? (
        <PageLoading label={relationshipId ? 'Cargando el historial del vínculo...' : 'Cargando el historial de seguridad...'} />
      ) : status === 'failed' ? (
        <EmptyState
          title="No se pudo cargar el historial"
          description="Revisá tu conexión y volvé a intentar."
          actionLabel="Reintentar"
          onAction={() => void read(form, null)}
        />
      ) : events.length === 0 ? (
        <EmptyState
          title={filtered ? 'Ningún evento coincide con los filtros' : 'Todavía no hay eventos'}
          description={filtered ? relationshipId ? 'Probá con un período más amplio.' : 'Probá con otra área, un período más amplio o menos filtros.' : emptyDescription}
          actionLabel={filtered ? 'Quitar filtros' : undefined}
          onAction={filtered ? () => setForm(NO_FILTERS) : undefined}
        />
      ) : (
        <>
          {groupByDay(events).map((day) => (
            <div key={day.label}>
              <h3 className="audit-timeline__day">{day.label}</h3>
              <ol className="audit-timeline__list">
                {day.events.map((event) => <AuditEntry key={event.id} event={event} active={form.subjects} relationshipId={relationshipId} onFilter={addSubject} />)}
              </ol>
            </div>
          ))}
          {cursor && (
            <button type="button" className="btn btn--secondary audit-timeline__more" onClick={() => void read(form, cursor)} disabled={status === 'more'}>
              {status === 'more' ? 'Cargando…' : 'Ver eventos anteriores'}
            </button>
          )}
        </>
      )}
    </section>
  );
}

function AuditEntry({ event, active, relationshipId, onFilter }: {
  readonly relationshipId: string | undefined;
  readonly event: AuditTimelineEvent;
  readonly active: readonly AuditSubject[];
  readonly onFilter: (subject: AuditSubject) => void;
}): ReactNode {
  // Filtrar otra vez por lo que ya está puesto no cambia nada.
  const subjects = subjectsOf(event).filter((subject) => subject.id !== relationshipId && !active.some((current) => current.key === subject.key && current.id === subject.id));
  return (
    <li className="audit-timeline__entry">
      <time className="audit-timeline__time" dateTime={event.occurred_at} title={formatMoment(event.occurred_at)}>
        {new Date(event.occurred_at).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })}
      </time>
      <div className="audit-timeline__body">
        <p className="audit-timeline__sentence">{event.sentence}</p>
        <div className="audit-timeline__chips">
          <span className="meta-chip">{CATEGORY_LABELS[event.category]}</span>
          {event.attention && (
            <span className="meta-chip audit-timeline__attention">
              <AlertTriangle size={12} strokeWidth={1.5} aria-hidden="true" /> Para revisar
            </span>
          )}
        </div>
        {event.details.length > 0 && (
          <dl className="audit-timeline__details">
            {event.details.map((detail) => (
              <div key={detail.key}>
                <dt>{detail.label}</dt>
                <dd>{detail.format === 'datetime' ? formatMoment(detail.value) : detail.value}</dd>
              </div>
            ))}
          </dl>
        )}
        {subjects.length > 0 && (
          <div className="audit-timeline__follow" role="group" aria-label="Ver solo lo relacionado">
            <span>Ver solo:</span>
            {subjects.map((subject) => (
              <button key={subject.one} type="button" className="audit-timeline__link" onClick={() => onFilter(subject)}>{subject.one}</button>
            ))}
          </div>
        )}
        {(event.ip || event.request_id) && (
          <p className="audit-timeline__trace">
            {event.ip && <span>IP {event.ip}</span>}
            {event.request_id && <span>Código de seguimiento {event.request_id}</span>}
          </p>
        )}
      </div>
    </li>
  );
}
