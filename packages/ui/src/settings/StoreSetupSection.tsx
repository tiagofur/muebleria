/**
 * Puesta en marcha de las tiendas (#459): qué le falta a cada tienda para
 * cotizar con el catálogo y los precios de la fábrica, y dónde se hace. El
 * servidor dice en qué está cada paso; acá no se guarda nada, así que se puede
 * dejar y seguir otro día.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ArrowRight, CheckCircle2, Circle, Clock, ListChecks } from 'lucide-react';
import { GraneteApiClient, type StoreSetup, type StoreSetupStep, type StoreSetupStepKey } from '@granete/storage';
import { EmptyState, InlineLoading, Modal } from '../common';
import './catalogPublications.css';
import './storeSetup.css';

export type StoreDestination = 'users' | 'settings';

export type StoreSetupSectionProps = {
  readonly baseUrl: string;
  readonly token: string;
  readonly organizationId: string;
  /** Sólo administración actúa; gerencia de ventas consulta. */
  readonly canManage: boolean;
  /** El título de la sección de esta pantalla donde se hace cada paso. */
  readonly places: Partial<Record<StoreSetupStepKey, string>>;
  readonly onEnterStore?: (storeId: string, storeName: string, destination: StoreDestination) => void;
  /** Cambia cuando otra parte de la pantalla movió un paso. */
  readonly refreshKey?: number;
  /** La tienda cuyos pasos hay que abrir. */
  readonly openStoreId?: string | null;
  readonly onClose?: () => void;
};

const LABELS: Record<StoreSetupStepKey, string> = {
  relationship: 'Vínculo entre la fábrica y la tienda',
  team: 'Equipo de la tienda',
  catalog_published: 'Catálogo publicado',
  catalog_in_use: 'La tienda usa el catálogo',
  furniture_confirmed: 'Muebles confirmados',
  purchase_prices: 'Precios de compra',
  retail_prices: 'Precios al público',
};

const TODO: Record<StoreSetupStepKey, string> = {
  relationship: 'El vínculo no está activo o no incluye vender con el catálogo de la fábrica.',
  team: 'Todavía no entró nadie del equipo de la tienda.',
  catalog_published: 'La fábrica elige qué muebles ofrece y los publica.',
  catalog_in_use: 'La tienda empieza a usar la versión publicada.',
  furniture_confirmed: 'La tienda confirma cuáles de sus muebles son los de la fábrica.',
  purchase_prices: 'La fábrica le asigna una lista de precios hecha sobre la versión que usa la tienda.',
  retail_prices: 'La tienda define cuánto cobra por encima de lo que paga.',
};

const WAITING: Partial<Record<StoreSetupStepKey, string>> = {
  relationship: 'La propuesta espera respuesta.',
  team: 'Hay una invitación enviada que todavía no aceptaron.',
  purchase_prices: 'Hay precios con fecha futura: todavía no rigen.',
  retail_prices: 'Hay precios con fecha futura: todavía no rigen.',
};

/** Sin el paso previo, el lugar donde se hace todavía no lo ofrece. */
const NEEDS: Partial<Record<StoreSetupStepKey, StoreSetupStepKey>> = {
  catalog_in_use: 'catalog_published',
  furniture_confirmed: 'catalog_in_use',
  purchase_prices: 'catalog_published',
  retail_prices: 'catalog_in_use',
};

const STATUS: Record<StoreSetupStep['status'], string> = { done: 'Listo', waiting: 'En espera', todo: 'Falta' };

const isDone = (setup: StoreSetup, key: StoreSetupStepKey) => setup.steps.some((step) => step.key === key && step.status === 'done');
/** Lo primero que se puede hacer: un paso en espera no frena a los demás. */
const nextStep = (setup: StoreSetup) => setup.steps.find((step) => step.status === 'todo') ?? setup.steps.find((step) => step.status === 'waiting') ?? null;

function summaryOf(setup: StoreSetup): string {
  if (setup.ready) {
    return setup.sellable_count < setup.product_count
      ? `Puede cotizar ${setup.sellable_count} de los ${setup.product_count} muebles que ofrece la fábrica.`
      : 'Puede cotizar todos los muebles que ofrece la fábrica.';
  }
  if (nextStep(setup) === null) return 'Ninguno de los muebles confirmados tiene precio de compra.';
  return setup.own_costs ? 'Mientras tanto puede cotizar con los costos de su propio catálogo.' : 'Hasta terminar no puede cotizar.';
}

export function StoreSetupSection({ baseUrl, token, organizationId, canManage, places, onEnterStore, refreshKey = 0, openStoreId = null, onClose }: StoreSetupSectionProps): ReactNode {
  const api = useMemo(() => new GraneteApiClient(baseUrl), [baseUrl]);
  const [setups, setSetups] = useState<readonly StoreSetup[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [opened, setOpened] = useState<string | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const next = await api.listStoreSetups(token, signal);
      if (signal?.aborted) return;
      setSetups(next);
      setLoadError(false);
    } catch {
      if (!signal?.aborted) setLoadError(true);
    }
  }, [api, token]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    // El otro taller avanza por su lado.
    const onFocus = () => void load(controller.signal);
    window.addEventListener('focus', onFocus);
    return () => {
      controller.abort();
      window.removeEventListener('focus', onFocus);
    };
  }, [load, refreshKey]);

  const shown = setups?.find((setup) => setup.relationship_id === opened) ?? setups?.find((setup) => openStoreId !== null && setup.store.id === openStoreId) ?? null;
  const close = () => {
    setOpened(null);
    onClose?.();
  };
  const goTo = (titleId: string) => {
    close();
    // Después de que el diálogo devuelva el foco.
    window.setTimeout(() => {
      const title = document.getElementById(titleId);
      if (!title) return;
      title.tabIndex = -1;
      title.focus({ preventScroll: true });
      title.scrollIntoView?.({ block: 'start' });
    }, 0);
  };

  const isStore = (setup: StoreSetup) => setup.store.id === organizationId;
  const visible = (setups ?? []).filter((setup) => !isStore(setup) || !setup.ready || nextStep(setup) !== null);
  if (!loadError && setups !== null && visible.length === 0) return null;

  return (
    <section className="catalog-publications" aria-labelledby="store-setup-title" data-testid="store-setup">
      <header>
        <h2 id="store-setup-title" className="catalog-publications__title"><ListChecks size={16} aria-hidden /> Puesta en marcha</h2>
        <p className="settings-hint">Los pasos para cotizar con el catálogo y los precios de la fábrica. Podés dejarlo y seguir cuando quieras.</p>
      </header>
      {loadError ? (
        <EmptyState title="No se pudo cargar la puesta en marcha" description="Revisá tu conexión y volvé a intentar." actionLabel="Reintentar" onAction={() => void load()} />
      ) : setups === null ? (
        <InlineLoading label="Cargando pasos…" />
      ) : (
        <ul className="catalog-publications__list">
          {visible.map((setup) => {
            const other = isStore(setup) ? setup.factory : setup.store;
            const next = nextStep(setup);
            const done = setup.steps.filter((step) => step.status === 'done').length;
            return (
              <li key={setup.relationship_id} className="catalog-publication" aria-label={`Puesta en marcha con ${other.name}`}>
                <div className="catalog-publication__head">
                  <div className="catalog-publication__name">
                    <strong>{other.name}</strong>
                    <span className="settings-hint">{done} de {setup.steps.length} pasos{next ? ` · sigue: ${LABELS[next.key]}` : ''}</span>
                  </div>
                  <span className={`status-badge status-badge--${setup.ready ? 'success' : 'warning'}`}>{setup.ready ? 'Lista para cotizar' : 'En preparación'}</span>
                </div>
                <div>
                  <button type="button" className="btn btn--secondary btn--small" aria-label={`Ver los pasos con ${other.name}`} onClick={() => { setOpened(setup.relationship_id); void load(); }}>
                    Ver los pasos
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {shown ? (
        <Modal open onClose={close} title={`Puesta en marcha con ${isStore(shown) ? shown.factory.name : shown.store.name}`} size="md" dataTestId="store-setup-dialog">
          <div className="catalog-publication-form">
            <p role="status">{summaryOf(shown)}</p>
            <ol className="store-setup__steps">
              {shown.steps.map((step) => (
                <StepRow key={step.key} step={step} setup={shown} side={isStore(shown) ? 'store' : 'factory'} canManage={canManage} place={places[step.key]} onGo={goTo}
                  onEnter={onEnterStore && shown.can_enter_store && !isStore(shown) ? (destination) => onEnterStore(shown.store.id, shown.store.name, destination) : undefined} />
              ))}
            </ol>
            <div className="catalog-publication-form__actions">
              <button type="button" className="btn btn--secondary" onClick={close}>Cerrar</button>
            </div>
          </div>
        </Modal>
      ) : null}
    </section>
  );
}

function StepRow({ step, setup, side, canManage, place, onGo, onEnter }: {
  readonly step: StoreSetupStep;
  readonly setup: StoreSetup;
  readonly side: 'factory' | 'store';
  readonly canManage: boolean;
  readonly place: string | undefined;
  readonly onGo: (titleId: string) => void;
  readonly onEnter: ((destination: StoreDestination) => void) | undefined;
}): ReactNode {
  const needs = NEEDS[step.key];
  const blocked = needs !== undefined && !isDone(setup, needs) ? needs : null;
  const mine = step.owner === 'either' || step.owner === side;
  const pending = step.status !== 'done';
  let action: ReactNode = null;
  if (pending && canManage && blocked === null) {
    if (mine && place) {
      action = <button type="button" className="btn btn--secondary btn--small" aria-label={`Ir a ${LABELS[step.key]}`} onClick={() => onGo(place)}>Ir <ArrowRight size={13} aria-hidden /></button>;
    } else if (!mine && onEnter) {
      const label = step.key === 'team' ? 'Entrar e invitar' : 'Entrar a la tienda';
      action = <button type="button" className="btn btn--secondary btn--small" aria-label={`${label}: ${LABELS[step.key]}`} onClick={() => onEnter(step.key === 'team' ? 'users' : 'settings')}>{label}</button>;
    }
  }
  const who = mine ? null : side === 'factory'
    ? step.key === 'team' ? 'Lo hace la administración de la tienda, en Usuarios.' : 'Lo hace la tienda en Ajustes, Talleres vinculados.'
    : `Lo hace ${setup.factory.name}.`;
  const Icon = step.status === 'done' ? CheckCircle2 : step.status === 'waiting' ? Clock : Circle;
  return (
    <li className={`store-setup__step store-setup__step--${step.status}`}>
      <Icon size={16} aria-hidden />
      <div>
        <p className="store-setup__name"><strong>{LABELS[step.key]}</strong> <span className="settings-hint">{STATUS[step.status]}</span></p>
        {pending ? (
          <p className="catalog-publications__line">
            {(step.status === 'waiting' ? WAITING[step.key] : null) ?? TODO[step.key]}
            {blocked ? ` Primero hace falta: ${LABELS[blocked].toLowerCase()}.` : who ? ` ${who}` : step.key === 'team' ? ' Invitá a tu equipo en Usuarios.' : ''}
          </p>
        ) : null}
        {action}
      </div>
    </li>
  );
}
