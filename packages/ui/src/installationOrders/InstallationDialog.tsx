/** Un paso de quién instala una obra (#457): elegir, cambiar, agendar, contestar o cancelar. */
import { useState, type FormEvent, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { GraneteApiClient, InstallationInstaller, InstallationOrder, InstallationOrderAction } from '@granete/storage';
import { Modal, submitBusyLabel } from '../common';
import { orderError } from '../manufacturingOrders/manufacturingOrders';
import { allPages } from '../settings/factoryPrices';
import { installationIsStale } from './installationOrders';

export type InstallationStep = 'create' | InstallationOrderAction;

interface StepTexts {
  readonly title: string;
  readonly button: string;
  readonly busy: string;
  readonly hint: string;
  readonly note: string;
  readonly done: string;
}

export const INSTALLATION_STEPS: Record<InstallationStep, StepTexts> = {
  create: { title: 'Elegir quién instala', button: 'Encargar instalación', busy: 'Encargando…', hint: 'Si instala otro taller, tiene que aceptarlo.', note: 'Nota (opcional)', done: 'Elegiste quién instala.' },
  assign: { title: 'Cambiar quién instala', button: 'Cambiar', busy: 'Cambiando…', hint: 'El taller que la tenía deja de verla. No se puede con visitas agendadas o en curso.', note: 'Por qué cambia', done: 'Cambiaste quién instala.' },
  plan: { title: 'Fecha y alcance', button: 'Guardar', busy: 'Guardando…', hint: 'Lo lee el taller que instala.', note: 'Nota (opcional)', done: 'Guardaste la fecha y el alcance.' },
  cancel: { title: 'Cancelar la instalación', button: 'Cancelar instalación', busy: 'Cancelando…', hint: 'La obra queda sin taller asignado y vas a poder elegir otro. No se puede con visitas agendadas o en curso.', note: 'Por qué', done: 'Cancelaste la instalación.' },
  accept: { title: 'Aceptar la instalación', button: 'Aceptar', busy: 'Aceptando…', hint: 'Vas a ver los datos del cliente y a cargar visitas, incidencias y pendientes.', note: 'Nota (opcional)', done: 'Aceptaste la instalación.' },
  decline: { title: 'No hacer la instalación', button: 'Devolver instalación', busy: 'Devolviendo…', hint: 'Deja de estar a tu cargo y quien te la dio elige otro taller.', note: 'Por qué', done: 'Devolviste la instalación.' },
};

export function InstallationDialog({ api, token, step, order, projectId, organizationId, factoryMakesIt, onClose, onDone, onStale }: {
  readonly api: GraneteApiClient;
  readonly token: string;
  readonly step: InstallationStep;
  /** Sin ella se crea. */
  readonly order: InstallationOrder | null;
  readonly projectId: string;
  readonly organizationId: string;
  readonly factoryMakesIt: boolean;
  readonly onClose: () => void;
  readonly onDone: (message: string) => void;
  readonly onStale: (message: string) => void;
}): ReactNode {
  // Volver a encargar una que devolvieron se dice como la primera vez.
  const texts = INSTALLATION_STEPS[step === 'assign' && order?.status === 'planning' ? 'create' : step];
  const chooses = step === 'create' || step === 'assign';
  const plans = step === 'create' || step === 'plan';
  const needsNote = step === 'cancel' || step === 'decline' || (step === 'assign' && order?.status !== 'planning');
  // «seller», «manufacturer» o el vínculo con quien instala para nosotros.
  const [installer, setInstaller] = useState('');
  const [scope, setScope] = useState(plans ? order?.service_scope ?? '' : '');
  const [from, setFrom] = useState(plans ? order?.scheduled_from?.slice(0, 10) ?? '' : '');
  const [to, setTo] = useState(plans ? order?.scheduled_to?.slice(0, 10) ?? '' : '');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const partners = useInstallationPartners(api, token, organizationId, chooses);
  const incomplete = (chooses && installer === '') || (needsNote && note.trim() === '');

  const run = async (): Promise<unknown> => {
    const text = note.trim() === '' ? {} : { note: note.trim() };
    const chosen = installer === 'seller' || installer === 'manufacturer' ? { installer: installer as InstallationInstaller }
      : { installer: 'partner' as const, relationship_id: installer };
    const plan = { ...(scope.trim() === '' ? {} : { service_scope: scope.trim() }), ...(from === '' ? {} : { scheduled_from: from }), ...(to === '' ? {} : { scheduled_to: to }) };
    if (order === null || step === 'create') return api.createInstallationOrder(token, { project_id: projectId, ...chosen, ...plan, ...text });
    switch (step) {
      case 'assign': return api.assignInstallationOrder(token, order.id, order.version, { ...chosen, ...text });
      case 'plan': return api.planInstallationOrder(token, order.id, order.version, { ...plan, ...text });
      case 'cancel': return api.cancelInstallationOrder(token, order.id, order.version, text);
      case 'accept': return api.acceptInstallationOrder(token, order.id, order.version, text);
      case 'decline': return api.declineInstallationOrder(token, order.id, order.version, text);
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || incomplete) return;
    setBusy(true);
    setError(null);
    try {
      await run();
      onDone(texts.done);
    } catch (cause) {
      if (installationIsStale(cause)) onStale(orderError(cause));
      else {
        setError(orderError(cause));
        setBusy(false);
      }
    }
  };

  const current = order?.installer?.id;
  const others = (partners.data ?? []).filter((item) => step !== 'assign' || item.target.id !== current);
  return (
    <Modal open onClose={() => { if (!busy) onClose(); }} title={texts.title} dataTestId="installation-dialog">
      <form className="factory-order-form" onSubmit={(event) => void submit(event)}>
        <p>{texts.hint}</p>
        {chooses ? (
          <div className="catalog-form__field">
            <label htmlFor="installation-installer">Quién instala</label>
            <select id="installation-installer" className="input" required value={installer} disabled={busy} aria-describedby="installation-installer-hint"
              onChange={(event) => setInstaller(event.target.value)}>
              <option value="" disabled>Elegí un taller</option>
              {current === organizationId && step === 'assign' ? null : <option value="seller">Nosotros</option>}
              {factoryMakesIt && (order?.manufacturer === undefined || order.manufacturer.id !== current) ? <option value="manufacturer">{order?.manufacturer?.name ?? 'La fábrica que hace la obra'}</option> : null}
              {others.map((item) => <option key={item.id} value={item.id}>{item.target.name}</option>)}
            </select>
            <p id="installation-installer-hint" className="settings-hint">
              {partners.isPending ? 'Buscando los talleres que instalan para nosotros…'
                : partners.isError ? 'No pudimos leer los talleres que instalan para nosotros. Para encargársela a uno, la gerencia o la administración tiene que elegirlo.'
                  : 'Otros talleres aparecen cuando tienen un vínculo «Instala para nosotros», en Ajustes.'}
            </p>
          </div>
        ) : null}
        {plans ? (
          <>
            <div className="catalog-form__field">
              <label htmlFor="installation-from">Desde (opcional)</label>
              <input id="installation-from" className="input" type="date" value={from} max={to || undefined} disabled={busy} onChange={(event) => setFrom(event.target.value)} />
            </div>
            <div className="catalog-form__field">
              <label htmlFor="installation-to">Hasta (opcional)</label>
              <input id="installation-to" className="input" type="date" value={to} min={from || undefined} disabled={busy} onChange={(event) => setTo(event.target.value)} />
            </div>
            <div className="catalog-form__field">
              <label htmlFor="installation-scope">Qué incluye (opcional)</label>
              <textarea id="installation-scope" className="input" rows={3} maxLength={1000} value={scope} disabled={busy} onChange={(event) => setScope(event.target.value)} />
            </div>
          </>
        ) : null}
        <div className="catalog-form__field">
          <label htmlFor="installation-note">{texts.note}</label>
          <textarea id="installation-note" className="input" rows={2} maxLength={1000} required={needsNote} value={note} disabled={busy} onChange={(event) => setNote(event.target.value)} />
        </div>
        {error ? <p role="alert" className="factory-order__error">{error}</p> : null}
        <div className="factory-order-form__buttons">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Volver</button>
          <button type="submit" className="btn btn--primary" disabled={busy || incomplete}>{submitBusyLabel(busy, texts.button, texts.busy)}</button>
        </div>
      </form>
    </Modal>
  );
}

/** Los talleres con vínculo vigente para instalar lo que vende el nuestro. */
export function useInstallationPartners(api: GraneteApiClient, token: string, organizationId: string, enabled: boolean) {
  return useQuery({
    queryKey: ['installation-partners', organizationId, token],
    queryFn: async ({ signal }) => (await allPages((cursor) => api.listOrganizationRelationshipsPage(token, cursor, signal)))
      .filter((item) => item.type === 'installation_partner' && item.usable && item.source.id === organizationId
        && item.capabilities.includes('installation_order:assign') && item.capabilities.includes('installation_order:execute')),
    enabled,
    retry: false,
  });
}
