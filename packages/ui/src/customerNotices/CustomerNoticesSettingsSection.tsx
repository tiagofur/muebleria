/**
 * #1691 — Ajustes › General y Comercial › «Avisos al cliente».
 *
 * The workshop decides once whether it notifies its customers and with which
 * words. Templates are plain text with the server's closed variables; the
 * server validates and renders (the preview is the server's render with
 * example data), so this screen never re-implements the template rules.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  GraneteApiError,
  type CustomerNoticeSettings,
  type CustomerNoticeTemplate,
  type GraneteApiClient,
} from '@granete/storage';
import './customerNotices.css';

type Milestone = 'order_ready' | 'installation_scheduled';
type TemplateKey = 'orderReady' | 'installation';

const BLOCKS: ReadonlyArray<{ readonly key: TemplateKey; readonly milestone: Milestone; readonly title: string; readonly variables: readonly string[] }> = [
  { key: 'orderReady', milestone: 'order_ready', title: 'Pedido listo para entregar', variables: ['cliente', 'obra', 'taller'] },
  { key: 'installation', milestone: 'installation_scheduled', title: 'Instalación agendada', variables: ['cliente', 'obra', 'fecha', 'taller'] },
];

export interface CustomerNoticesSettingsSectionProps {
  readonly api: GraneteApiClient;
  readonly token: string;
}

type LoadState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly forbidden: boolean }
  | { readonly kind: 'ready'; readonly settings: CustomerNoticeSettings };

interface Draft {
  enabled: boolean;
  orderReady: CustomerNoticeTemplate;
  installation: CustomerNoticeTemplate;
}

function draftOf(s: CustomerNoticeSettings): Draft {
  return { enabled: s.enabled, orderReady: { ...s.orderReady }, installation: { ...s.installation } };
}

function sameDraft(a: Draft, b: Draft): boolean {
  return (
    a.enabled === b.enabled &&
    a.orderReady.subject === b.orderReady.subject &&
    a.orderReady.body === b.orderReady.body &&
    a.installation.subject === b.installation.subject &&
    a.installation.body === b.installation.body
  );
}

interface TemplateBlockProps {
  readonly api: GraneteApiClient;
  readonly token: string;
  readonly block: (typeof BLOCKS)[number];
  readonly value: CustomerNoticeTemplate;
  readonly defaults: CustomerNoticeTemplate;
  readonly disabled: boolean;
  readonly fieldError: { readonly field: 'subject' | 'body'; readonly message: string } | null;
  readonly onChange: (next: CustomerNoticeTemplate) => void;
}

function TemplateBlock({ api, token, block, value, defaults, disabled, fieldError, onChange }: TemplateBlockProps): ReactNode {
  const baseId = useId();
  const subjectId = `${baseId}-subject`;
  const bodyId = `${baseId}-body`;
  const subjectRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const lastFocused = useRef<'subject' | 'body'>('body');
  const pendingCaret = useRef<{ el: HTMLInputElement | HTMLTextAreaElement | null; pos: number } | null>(null);
  const [preview, setPreview] = useState<{ subject: string; body: string } | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);

  // The preview is the server's render with example data (debounced).
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api
        .previewCustomerNoticeTemplate(token, { milestone: block.milestone, subject: value.subject, body: value.body }, controller.signal)
        .then((rendered) => {
          setPreview(rendered);
          setPreviewError(null);
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted) return;
          setPreviewError(
            err instanceof GraneteApiError && err.status === 422
              ? `${err.message} Corregilo para ver la vista previa.`
              : 'No se pudo generar la vista previa.',
          );
        });
    }, 350);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [api, token, block.milestone, value.subject, value.body]);

  const insertVariable = (name: string) => {
    const text = `{${name}}`;
    const target = lastFocused.current;
    const el = target === 'subject' ? subjectRef.current : bodyRef.current;
    const current = target === 'subject' ? value.subject : value.body;
    const start = el?.selectionStart ?? current.length;
    const end = el?.selectionEnd ?? current.length;
    const next = current.slice(0, start) + text + current.slice(end);
    pendingCaret.current = { el, pos: start + text.length };
    onChange(target === 'subject' ? { ...value, subject: next } : { ...value, body: next });
  };

  // Place the caret right after the inserted variable as soon as the new
  // value is committed (before any further keystroke can land).
  useLayoutEffect(() => {
    const caret = pendingCaret.current;
    if (!caret?.el) return;
    pendingCaret.current = null;
    caret.el.focus();
    caret.el.setSelectionRange(caret.pos, caret.pos);
  }, [value.subject, value.body]);

  const isDefault = value.subject === defaults.subject && value.body === defaults.body;
  const subjectErrorId = fieldError?.field === 'subject' ? `${subjectId}-error` : undefined;
  const bodyErrorId = fieldError?.field === 'body' ? `${bodyId}-error` : undefined;

  return (
    <fieldset className="customer-notices__block" disabled={disabled} data-testid={`customer-notice-template-${block.key}`}>
      <legend className="customer-notices__block-title">{block.title}</legend>
      <div className="customer-notices__editor">
        <div className="customer-notices__fields">
          <div className="catalog-form__field customer-notices__field">
            <label htmlFor={subjectId}>
              Asunto
            </label>
            <input
              ref={subjectRef}
              id={subjectId}
              value={value.subject}
              maxLength={150}
              aria-invalid={subjectErrorId ? true : undefined}
              aria-describedby={subjectErrorId}
              onFocus={() => (lastFocused.current = 'subject')}
              onChange={(e) => onChange({ ...value, subject: e.target.value })}
            />
            {subjectErrorId ? (
              <p id={subjectErrorId} className="customer-notices__error" role="alert">
                {fieldError!.message}
              </p>
            ) : null}
          </div>
          <div className="catalog-form__field customer-notices__field">
            <label htmlFor={bodyId}>
              Mensaje
            </label>
            <textarea
              ref={bodyRef}
              id={bodyId}
              className="customer-notices__body"
              rows={7}
              value={value.body}
              maxLength={2000}
              aria-invalid={bodyErrorId ? true : undefined}
              aria-describedby={[`${bodyId}-vars`, bodyErrorId].filter(Boolean).join(' ')}
              onFocus={() => (lastFocused.current = 'body')}
              onChange={(e) => onChange({ ...value, body: e.target.value })}
            />
            {bodyErrorId ? (
              <p id={bodyErrorId} className="customer-notices__error" role="alert">
                {fieldError!.message}
              </p>
            ) : null}
          </div>
          <div className="customer-notices__vars" id={`${bodyId}-vars`}>
            <span className="customer-notices__muted">Variables:</span>
            {block.variables.map((name) => (
              <button
                key={name}
                type="button"
                className="customer-notices__chip"
                aria-label={`Insertar variable ${name}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => insertVariable(name)}
              >
                {`{${name}}`}
              </button>
            ))}
          </div>
          <div>
            <button
              type="button"
              className="btn btn--ghost btn--small"
              disabled={isDefault}
              onClick={() => onChange({ ...defaults })}
            >
              Restaurar el texto por defecto
            </button>
          </div>
        </div>
        <div className="customer-notices__preview" aria-live="polite" data-testid={`customer-notice-preview-${block.key}`}>
          <p className="customer-notices__muted">Vista previa con datos de ejemplo</p>
          {previewError ? (
            <p className="customer-notices__muted">{previewError}</p>
          ) : preview ? (
            <div className="customer-notices__email">
              <p className="customer-notices__email-subject">{preview.subject}</p>
              <p className="customer-notices__email-body">{preview.body}</p>
            </div>
          ) : (
            <p className="customer-notices__muted">Generando vista previa…</p>
          )}
        </div>
      </div>
    </fieldset>
  );
}

export function CustomerNoticesSettingsSection({ api, token }: CustomerNoticesSettingsSectionProps): ReactNode {
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ readonly key: TemplateKey | null; readonly field: 'subject' | 'body' | null; readonly message: string } | null>(null);
  const [conflict, setConflict] = useState(false);
  const [saved, setSaved] = useState(false);
  const switchId = useId();

  const load = useCallback(() => {
    const controller = new AbortController();
    setState({ kind: 'loading' });
    api
      .getCustomerNoticeSettings(token, controller.signal)
      .then((settings) => {
        setState({ kind: 'ready', settings });
        setDraft(draftOf(settings));
        setConflict(false);
        setError(null);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setState({ kind: 'error', forbidden: err instanceof GraneteApiError && err.status === 403 });
      });
    return () => controller.abort();
  }, [api, token]);

  useEffect(() => load(), [load]);

  if (state.kind === 'loading') {
    return (
      <section className="customer-notices customer-notices--settings" aria-busy="true" data-testid="customer-notices-settings">
        <h3 className="customer-notices__title">Avisos al cliente</h3>
        <div className="customer-notices__skeleton" />
        <div className="customer-notices__skeleton" />
      </section>
    );
  }
  if (state.kind === 'error') {
    return (
      <section className="customer-notices customer-notices--settings" data-testid="customer-notices-settings">
        <h3 className="customer-notices__title">Avisos al cliente</h3>
        <p className="customer-notices__error" role="alert">
          {state.forbidden
            ? 'Tu rol puede ver Ajustes pero no los avisos al cliente. Pedile a quien administra el taller que los configure.'
            : 'No se pudieron cargar los avisos al cliente.'}
        </p>
        {!state.forbidden ? (
          <button type="button" className="btn btn--ghost btn--small" onClick={() => load()}>
            Reintentar
          </button>
        ) : null}
      </section>
    );
  }

  const settings = state.settings;
  const current = draft ?? draftOf(settings);
  const dirty = !sameDraft(current, draftOf(settings));
  const update = (next: Draft) => {
    setDraft(next);
    setSaved(false);
  };

  const save = async () => {
    setSaving(true);
    setSaved(false);
    setError(null);
    try {
      const next = await api.saveCustomerNoticeSettings(token, {
        enabled: current.enabled,
        expectedVersion: settings.version,
        orderReady: current.orderReady,
        installation: current.installation,
      });
      setState({ kind: 'ready', settings: next });
      setDraft(draftOf(next));
      setSaved(true);
    } catch (err) {
      if (err instanceof GraneteApiError && err.status === 409) {
        setConflict(true);
      } else if (err instanceof GraneteApiError && err.status === 422) {
        const field = String(err.payload.details?.field ?? '');
        const [key, part] = field.split('.') as [TemplateKey | undefined, 'subject' | 'body' | undefined];
        setError({ key: key ?? null, field: part ?? null, message: err.message });
      } else {
        setError({ key: null, field: null, message: 'No se pudieron guardar los avisos. Revisá tu conexión e intentá de nuevo.' });
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      className="customer-notices customer-notices--settings"
      aria-labelledby={`${switchId}-title`}
      data-testid="customer-notices-settings"
    >
      <h3 id={`${switchId}-title`} className="customer-notices__title">
        Avisos al cliente
      </h3>
      <p className="settings-lead settings-lead--inline">
        Cuando todas las unidades de un pedido quedan embaladas o se agenda la instalación, la obra muestra un aviso
        listo para enviar por email. Nada se envía solo: el vendedor lo envía con un clic.
      </p>
      {!settings.emailDeliveryAvailable ? (
        <p className="customer-notices__info" role="status" data-testid="customer-notices-no-smtp">
          Este servidor todavía no envía correos: podés dejar listas las plantillas, pero los avisos no se van a poder
          enviar.
        </p>
      ) : null}
      {conflict ? (
        <div className="customer-notices__warning" role="alert" data-testid="customer-notices-conflict">
          <span>Otra persona cambió estos avisos. Recargá para ver la versión actual.</span>
          <button type="button" className="btn btn--ghost btn--small" onClick={() => load()}>
            Recargar
          </button>
        </div>
      ) : null}

      <label className="customer-notices__switch" htmlFor={switchId}>
        <input
          id={switchId}
          type="checkbox"
          role="switch"
          checked={current.enabled}
          aria-checked={current.enabled}
          data-testid="customer-notices-enabled"
          onChange={(e) => update({ ...current, enabled: e.target.checked })}
        />
        <span>Avisar a los clientes de los hitos de su pedido</span>
      </label>
      {!current.enabled ? (
        <p className="customer-notices__muted" data-testid="customer-notices-off-note">
          Mientras esté apagado no se prepara ningún aviso.
        </p>
      ) : null}

      <div className={current.enabled ? undefined : 'customer-notices__dimmed'}>
        {BLOCKS.map((block) => (
          <TemplateBlock
            key={block.key}
            api={api}
            token={token}
            block={block}
            value={current[block.key]}
            defaults={settings.defaults[block.key]}
            disabled={saving}
            fieldError={error && error.key === block.key && error.field ? { field: error.field, message: error.message } : null}
            onChange={(next) => update({ ...current, [block.key]: next })}
          />
        ))}
      </div>

      {error && (!error.key || !error.field) ? (
        <p className="customer-notices__error" role="alert" data-testid="customer-notices-save-error">
          {error.message}
        </p>
      ) : null}
      {saved ? (
        <p className="customer-notices__notice" role="status" data-testid="customer-notices-saved">
          Avisos guardados.
        </p>
      ) : null}
      <div className="customer-notices__actions">
        <button
          type="button"
          className="btn btn--primary"
          disabled={!dirty || saving || conflict}
          onClick={() => void save()}
          data-testid="customer-notices-save"
        >
          {saving ? 'Guardando…' : 'Guardar avisos'}
        </button>
      </div>
    </section>
  );
}
