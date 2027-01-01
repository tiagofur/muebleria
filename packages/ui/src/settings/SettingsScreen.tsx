/**
 * Workshop settings — global defaults for new quotations and production engineering.
 * Presentation only; shell owns persistence.
 */

import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import {
  validateConstructionPolicy,
  type WorkshopSettings,
  type FactoryConstructionPolicy,
} from '@granete/domain';
import type { LibraryOverlayDetail, LibraryReleaseSummary } from '@granete/storage';
import type { GraneteApiClient } from '@granete/storage';
import { GripStylesSection } from './GripStylesSection';
import { DraftingCompass, Factory, Network, Settings, SlidersHorizontal } from 'lucide-react';
import { PageHeader, submitBusyLabel, WorkspaceTabs, type TabDefinition } from '../common';
import { SalesNetworkSection } from './SalesNetworkSection';
import { CatalogPublicationsSection, type CatalogPublicationsConfig } from './CatalogPublicationsSection';
import { FactoryPricesSection, type FactoryPricesConfig } from './FactoryPricesSection';
import { StorePricesSection } from './StorePricesSection';
import { NetworkSummarySection } from './NetworkSummarySection';
import { StoreSetupSection, type StoreDestination } from './StoreSetupSection';
import { StoreCatalogSection, type StoreCatalogConfig } from './StoreCatalogSection';
import { RelationshipsSection, type RelationshipsConfig } from './RelationshipsSection';
import '../catalogs/catalogs.css';
import './settings.css';
import {
  MachineOutputSelectionSection,
  type MachineOutputConfigProps,
} from './MachineOutputSelectionSection';
import { machineOutputOriginLabel } from './machineOutputLabels';
import { CustomerNoticesSettingsSection } from '../customerNotices';
import {
  ConstructionSettingsSection,
  type ConstructionSettingsSectionProps,
} from './ConstructionSettingsSection';

export type SettingsScreenProps = {
  /** #1533: the API handle + session token for the Agarres styles section. */
  readonly api?: GraneteApiClient | null;
  readonly token?: string | null;
  readonly settings: WorkshopSettings;
  readonly onSave: (settings: WorkshopSettings) => void | Promise<void>;
  readonly saving?: boolean;
  readonly onOpenOnboardingTour?: () => void;
  /**
   * Sales network of a factory org (#326). Provided only when the active
   * organization is a factory — renders the "Red de Ventas" tab.
   */
  readonly machineOutput?: MachineOutputConfigProps | null;
  readonly salesNetwork?: {
    readonly baseUrl: string;
    readonly token: string;
    readonly onEnterOrg: (orgId: string, orgName: string, destination?: StoreDestination) => void;
    /** Abre los pedidos que mandan las tiendas. */
    readonly onOpenOrders?: () => void;
  } | null;
  /** Vínculos con otros talleres (#459); null para quien no puede verlos. */
  readonly relationships?: RelationshipsConfig | null;
  /** Catálogo de la fábrica para sus tiendas (#454); null para quien no lo prepara. */
  readonly catalogPublications?: CatalogPublicationsConfig | null;
  /** Precios de la fábrica para sus tiendas (#455); null para quien no ve costos. */
  readonly factoryPrices?: Omit<FactoryPricesConfig, 'currency'> | null;
  /** Catálogo de la fábrica que usa la tienda (#454); null en una fábrica. */
  readonly storeCatalog?: Omit<StoreCatalogConfig, 'currency'> | null;
  /**
   * Factory construction policy overlay configuration (#875).
   */
  readonly constructionPolicyConfig?: ConstructionSettingsSectionProps | null;
};

type SettingsTabId = 'general' | 'diseno' | 'produccion' | 'red' | 'agarres';

const SETTINGS_TABS: readonly TabDefinition<SettingsTabId>[] = [
  {
    id: 'general',
    label: 'General y Comercial',
    icon: <SlidersHorizontal size={14} aria-hidden style={{ marginRight: 6 }} />,
  },
  {
    id: 'diseno',
    label: 'Diseño e Ingeniería',
    icon: <DraftingCompass size={14} aria-hidden style={{ marginRight: 6 }} />,
  },
  {
    id: 'agarres',
    label: 'Agarres',
    icon: <DraftingCompass size={14} aria-hidden style={{ marginRight: 6 }} />,
  },
  {
    id: 'produccion',
    label: 'Producción y Máquinas',
    icon: <Factory size={14} aria-hidden style={{ marginRight: 6 }} />,
  },
  {
    id: 'red',
    label: 'Red de Ventas',
    icon: <Network size={14} aria-hidden style={{ marginRight: 6 }} />,
  },
];

/** #1648: common factory zones + the current value and the browser's zone. */
const COMMON_TIME_ZONES: ReadonlyArray<{ readonly value: string; readonly label: string }> = [
  { value: 'America/Mexico_City', label: 'México (Centro)' },
  { value: 'America/Monterrey', label: 'México (Monterrey)' },
  { value: 'America/Cancun', label: 'México (Quintana Roo)' },
  { value: 'America/Chihuahua', label: 'México (Chihuahua)' },
  { value: 'America/Hermosillo', label: 'México (Sonora)' },
  { value: 'America/Tijuana', label: 'México (Baja California)' },
  { value: 'America/Bogota', label: 'Colombia' },
  { value: 'America/Lima', label: 'Perú' },
  { value: 'America/Santiago', label: 'Chile' },
  { value: 'America/Argentina/Buenos_Aires', label: 'Argentina' },
  { value: 'America/Montevideo', label: 'Uruguay' },
  { value: 'Europe/Madrid', label: 'España' },
];

function timeZoneOptions(current: string): ReadonlyArray<{ readonly value: string; readonly label: string }> {
  const options = [...COMMON_TIME_ZONES];
  let browser: string | undefined;
  try {
    browser = Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    browser = undefined;
  }
  for (const zone of [current, browser]) {
    if (zone && !options.some((o) => o.value === zone)) options.push({ value: zone, label: zone });
  }
  return options;
}

export function SettingsScreen({
  settings,
  onSave,
  saving = false,
  onOpenOnboardingTour,
  salesNetwork = null,
  relationships = null,
  storeCatalog = null,
  catalogPublications = null,
  factoryPrices = null,
  machineOutput = null,
  constructionPolicyConfig = null,
  api = null,
  token = null,
}: SettingsScreenProps): ReactNode {
  const [activeTab, setActiveTab] = useState<SettingsTabId>('general');
  const showsNetwork = Boolean(salesNetwork || relationships || catalogPublications || factoryPrices || storeCatalog);
  const [networkRefresh, setNetworkRefresh] = useState(0);
  const [catalogRefresh, setCatalogRefresh] = useState(0);
  const [setupRefresh, setSetupRefresh] = useState(0);
  const [setupStoreId, setSetupStoreId] = useState<string | null>(null);
  const setupChanged = () => setSetupRefresh((value) => value + 1);
  // Una tienda no tiene red de ventas propia: ve los talleres con los que trabaja.
  const tabs = SETTINGS_TABS.filter((tab) => tab.id !== 'red' || showsNetwork)
    .map((tab) => (tab.id === 'red' && !salesNetwork ? { ...tab, label: 'Talleres vinculados' } : tab));

  // F178 N10: never strand the user on the sales-network tab when it disappears.
  useEffect(() => {
    if (!showsNetwork && activeTab === 'red') {
      setActiveTab('general');
    }
  }, [showsNetwork, activeTab]);

  // Commercial / General state
  const [margin, setMargin] = useState(String(settings.defaultMarginFactor));
  const [labor, setLabor] = useState(String(settings.defaultLaborFixedCost));
  const [currency, setCurrency] = useState(settings.defaultCurrency);
  // #1648: default validity of a sent quote (days).
  const [quoteValidityDays, setQuoteValidityDays] = useState(
    String(settings.quoteValidityDays ?? 15),
  );
  const [timeZone, setTimeZone] = useState(settings.timeZone ?? 'America/Mexico_City');
  const [vendedorCanViewCosts, setVendedorCanViewCosts] = useState(
    settings.vendedorCanViewCosts,
  );
  const [workshopName, setWorkshopName] = useState(
    settings.workshopName ?? '',
  );

  // Engineering / Production state
  const [cutStrategy, setCutStrategy] = useState<'saw-guillotine' | 'cnc-nesting'>(
    settings.defaultCutStrategy ?? 'saw-guillotine',
  );
  const [sawKerf, setSawKerf] = useState(String(settings.defaultSawKerfMm ?? 4.4));
  const [trimTop, setTrimTop] = useState(String(settings.defaultTrimMargins?.topMm ?? 10));
  const [trimBottom, setTrimBottom] = useState(String(settings.defaultTrimMargins?.bottomMm ?? 10));
  const [trimLeft, setTrimLeft] = useState(String(settings.defaultTrimMargins?.leftMm ?? 10));
  const [trimRight, setTrimRight] = useState(String(settings.defaultTrimMargins?.rightMm ?? 10));
  const [deductEdgeBand, setDeductEdgeBand] = useState<boolean>(
    settings.defaultDeductEdgeBand ?? true,
  );
  const [navMode, setNavMode] = useState<'simplified' | 'departmental'>(
    settings.navMode ?? 'departmental',
  );

  // #1818: what the selected cutting output's receiver pins is shown locked,
  // with its origin; the workshop's own values stay stored for other outputs.
  const cuttingTarget = machineOutput?.resolved.cutting;
  const cuttingPinned = cuttingTarget?.status === 'CONFIGURED' ? cuttingTarget : null;
  const cuttingOrigin = cuttingPinned
    ? machineOutputOriginLabel(cuttingPinned.machineLabel, cuttingPinned.profileLabel, 'ptx')
    : '';

  const [error, setError] = useState<string | null>(null);
  const [savedFlash, setSavedFlash] = useState(false);

  useEffect(() => {
    setMargin(String(settings.defaultMarginFactor));
    setLabor(String(settings.defaultLaborFixedCost));
    setCurrency(settings.defaultCurrency);
    setQuoteValidityDays(String(settings.quoteValidityDays ?? 15));
    setTimeZone(settings.timeZone ?? 'America/Mexico_City');
    setVendedorCanViewCosts(settings.vendedorCanViewCosts);
    setWorkshopName(settings.workshopName ?? '');
    setCutStrategy(settings.defaultCutStrategy ?? 'saw-guillotine');
    setSawKerf(String(settings.defaultSawKerfMm ?? 4.4));
    setTrimTop(String(settings.defaultTrimMargins?.topMm ?? 10));
    setTrimBottom(String(settings.defaultTrimMargins?.bottomMm ?? 10));
    setTrimLeft(String(settings.defaultTrimMargins?.leftMm ?? 10));
    setTrimRight(String(settings.defaultTrimMargins?.rightMm ?? 10));
    setDeductEdgeBand(settings.defaultDeductEdgeBand ?? true);
    setNavMode(settings.navMode ?? 'departmental');
  }, [settings]);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const marginFactor = Number(margin);
    const laborFixedCost = Number(labor);
    const cur = currency.trim().toUpperCase();
    const kerfVal = Number(sawKerf);
    const topVal = Number(trimTop);
    const botVal = Number(trimBottom);
    const leftVal = Number(trimLeft);
    const rightVal = Number(trimRight);

    // #1699: guardar preferencias también guarda la política de construcción
    // (el shell re-proyecta el overlay) — una política inválida se rechaza en
    // línea, antes de tocar nada; el servidor revalida al activar.
    if (constructionPolicyConfig && !validateConstructionPolicy(constructionPolicyConfig.policy).valid) {
      setError('La política de construcción tiene errores: corregilos en la pestaña «Diseño e Ingeniería» antes de guardar.');
      return;
    }

    if (!Number.isFinite(marginFactor) || marginFactor <= 0) {
      setError('El factor de margen debe ser un número mayor que 0.');
      return;
    }
    if (!Number.isFinite(laborFixedCost) || laborFixedCost < 0) {
      setError('La mano de obra fija debe ser un número mayor o igual a 0.');
      return;
    }
    if (!cur || cur.length > 8) {
      setError('Indicá una moneda válida (ej. MXN).');
      return;
    }
    const validityDays = Number(quoteValidityDays);
    if (!Number.isInteger(validityDays) || validityDays < 1 || validityDays > 365) {
      setError('La vigencia de las cotizaciones debe ser un número entero de días entre 1 y 365.');
      return;
    }
    if (!Number.isFinite(kerfVal) || kerfVal < 0 || kerfVal > 20) {
      setError('El espesor del disco (kerf) debe ser un número entre 0 y 20 mm.');
      return;
    }
    if ([topVal, botVal, leftVal, rightVal].some((v) => !Number.isFinite(v) || v < 0 || v > 100)) {
      setError('Los márgenes de refile deben ser números entre 0 y 100 mm.');
      return;
    }

    setError(null);
    try {
      await onSave({
        defaultMarginFactor: marginFactor,
        defaultLaborFixedCost: laborFixedCost,
        defaultCurrency: cur,
        quoteValidityDays: validityDays,
        timeZone,
        vendedorCanViewCosts,
        workshopName: workshopName.trim() || undefined,
        defaultCutStrategy: cutStrategy,
        defaultSawKerfMm: kerfVal,
        defaultTrimMargins: {
          topMm: topVal,
          bottomMm: botVal,
          leftMm: leftVal,
          rightMm: rightVal,
        },
        defaultDeductEdgeBand: deductEdgeBand,
        navMode,
      });
      setSavedFlash(true);
      window.setTimeout(() => setSavedFlash(false), 2000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al guardar los ajustes.');
    }
  };

  return (
    <section className="catalog-page" aria-label="Ajustes del taller">
      <PageHeader
        title="Ajustes"
        subtitle="Configuración global del taller para cotizaciones y producción"
        icon={<Settings size={16} strokeWidth={1.5} />}
      />

      <div style={{ marginBottom: 16 }}>
        <WorkspaceTabs
          tabs={tabs}
          activeTab={activeTab}
          onTabChange={setActiveTab}
          ariaLabel="Secciones de ajustes del taller"
          idPrefix="settings"
          testIdPrefix="settings-tab"
        />
      </div>

      <form
        className="catalog-form settings-form"
        onSubmit={onSubmit}
        data-testid="settings-form"
        // Una tienda no tiene nada para guardar en la pestaña de vínculos.
        hidden={activeTab === 'red' && !salesNetwork}
        style={{ maxWidth: '40rem' }}
      >
        {error ? (
          <p className="catalog-form__error" role="alert">
            {error}
          </p>
        ) : null}
        {savedFlash ? (
          <p className="settings-saved" role="status" data-testid="settings-saved">
            Preferencias guardadas exitosamente
          </p>
        ) : null}

        {/* TAB 1: GENERAL Y COMERCIAL */}
        {activeTab === 'general' ? (
          <>
            <fieldset className="catalog-form__section">
              <legend className="catalog-form__section-title">
                Cotización por defecto
              </legend>
              <p className="settings-lead settings-lead--inline">
                Solo afecta <strong>cotizaciones nuevas</strong>. Las ya creadas no
                cambian.
              </p>
              <div className="catalog-form__field">
                <label htmlFor="settings-margin">Factor de margen</label>
                <input
                  id="settings-margin"
                  type="number"
                  step="0.01"
                  value={margin}
                  onChange={(e) => setMargin(e.target.value)}
                  required
                />
                <span className="settings-hint">
                  Ejemplo: 1.35 multiplica el costo directo para el precio de venta.
                </span>
              </div>
              <div className="catalog-form__field">
                <label htmlFor="settings-labor">Mano de obra fija</label>
                <input
                  id="settings-labor"
                  type="number"
                  min={0}
                  step="any"
                  value={labor}
                  onChange={(e) => setLabor(e.target.value)}
                  required
                />
                <span className="settings-hint">
                  Monto fijo sumado al costo en cada cotización nueva.
                </span>
              </div>
              <div className="catalog-form__field">
                <label htmlFor="settings-currency">Moneda</label>
                <input
                  id="settings-currency"
                  type="text"
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value)}
                  maxLength={8}
                  required
                  autoComplete="off"
                />
                <span className="settings-hint">Código de moneda (ej. MXN).</span>
              </div>
              <div className="catalog-form__field">
                <label htmlFor="settings-quote-validity">Vigencia de las cotizaciones (días)</label>
                <input
                  id="settings-quote-validity"
                  type="number"
                  min={1}
                  max={365}
                  step={1}
                  value={quoteValidityDays}
                  onChange={(e) => setQuoteValidityDays(e.target.value)}
                  required
                  data-testid="settings-quote-validity-days"
                />
                <span className="settings-hint">
                  Al publicar una cotización queda «válida hasta» hoy más estos días. Si vence, se puede
                  aceptar igual con una confirmación que queda registrada, o re-cotizar.
                </span>
              </div>
              <div className="catalog-form__field">
                <label htmlFor="settings-time-zone">Zona horaria del taller</label>
                <select
                  id="settings-time-zone"
                  className="input"
                  value={timeZone}
                  onChange={(e) => setTimeZone(e.target.value)}
                  data-testid="settings-time-zone"
                >
                  {timeZoneOptions(timeZone).map((zone) => (
                    <option key={zone.value} value={zone.value}>
                      {zone.label}
                    </option>
                  ))}
                </select>
                <span className="settings-hint">
                  Define qué día es «hoy» para la vigencia de las cotizaciones. Si la cambiás, las
                  cotizaciones ya publicadas pueden vencer un día antes o después.
                </span>
              </div>
            </fieldset>

            <fieldset className="catalog-form__section">
              <legend className="catalog-form__section-title">Identidad</legend>
              <div className="catalog-form__field">
                <label htmlFor="settings-workshop-name">Nombre del taller</label>
                <input
                  id="settings-workshop-name"
                  type="text"
                  value={workshopName}
                  onChange={(e) => setWorkshopName(e.target.value)}
                  maxLength={80}
                  autoComplete="off"
                  placeholder="Ej. Carpintería Los Pinos"
                  data-testid="settings-workshop-name"
                />
                <span className="settings-hint">
                  Aparece en el pie de página de los PDFs exportados.
                </span>
              </div>
            </fieldset>

            <fieldset className="catalog-form__section">
              <legend className="catalog-form__section-title">Permisos</legend>
              <div className="catalog-form__field settings-form__checkbox">
                <label
                  htmlFor="settings-vendedor-costs"
                  className="settings-checkbox"
                >
                  <input
                    id="settings-vendedor-costs"
                    type="checkbox"
                    checked={vendedorCanViewCosts}
                    onChange={(e) => setVendedorCanViewCosts(e.target.checked)}
                    data-testid="settings-vendedor-can-view-costs"
                  />
                  <span>Vendedor puede ver costos del taller</span>
                </label>
                <span className="settings-hint">
                  Por defecto el vendedor solo ve precio de venta. Activá esto si
                  querés que vea unitarios, margen y desglose.
                </span>
              </div>
            </fieldset>

            <fieldset className="catalog-form__section" data-testid="settings-section-nav-mode">
              <legend className="catalog-form__section-title">Navegación</legend>
              <div className="catalog-form__field">
                <label>Tamaño del taller</label>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 'var(--text-sm)' }}>
                    <input
                      type="radio"
                      name="navMode"
                      value="simplified"
                      checked={navMode === 'simplified'}
                      onChange={() => setNavMode('simplified')}
                      data-testid="settings-nav-mode-simplified"
                    />
                    <span><strong>Taller pequeño:</strong> menú simplificado — Inicio, Cotizaciones, Órdenes, Almacén e Instalaciones. Todo lo avanzado vive dentro de cada obra.</span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 'var(--text-sm)' }}>
                    <input
                      type="radio"
                      name="navMode"
                      value="departmental"
                      checked={navMode === 'departmental'}
                      onChange={() => setNavMode('departmental')}
                      data-testid="settings-nav-mode-departmental"
                    />
                    <span><strong>Empresa mediana:</strong> navegación por departamentos (Ventas, Ingeniería, Producción, Compras/Almacén).</span>
                  </label>
                </div>
                <span className="settings-hint" style={{ marginTop: 6 }}>
                  Solo cambia el menú visible; los permisos por rol se mantienen igual.
                </span>
              </div>
            </fieldset>

            {onOpenOnboardingTour ? (
              <fieldset className="catalog-form__section">
                <legend className="catalog-form__section-title">Ayuda & Tour</legend>
                <div className="catalog-form__field">
                  <p className="settings-lead settings-lead--inline">
                    Revive las novedades del catálogo LatAm, despiece 3D y exportaciones a taller.
                  </p>
                  <div>
                    <button
                      type="button"
                      className="btn btn--secondary"
                      onClick={onOpenOnboardingTour}
                      data-testid="settings-open-onboarding-tour"
                    >
                      Ver tour de bienvenida
                    </button>
                  </div>
                </div>
              </fieldset>
            ) : null}
          </>
        ) : null}

        {/* TAB 3: RED DE VENTAS (solo fábricas, #326) */}
        {activeTab === 'agarres' && api ? (
          <div className="catalog-form__section" data-testid="settings-grip-styles">
            <GripStylesSection api={api} token={token} />
          </div>
        ) : null}
        {activeTab === 'red' && salesNetwork && relationships ? (
          <NetworkSummarySection
            key={`summary:${relationships.organization.id}`}
            baseUrl={salesNetwork.baseUrl}
            token={salesNetwork.token}
            refreshKey={setupRefresh}
            onOpenOrders={salesNetwork.onOpenOrders}
            onShowSteps={setSetupStoreId}
          />
        ) : null}
        {activeTab === 'red' && salesNetwork ? (
          <SalesNetworkSection
            baseUrl={salesNetwork.baseUrl}
            token={salesNetwork.token}
            onEnterOrg={salesNetwork.onEnterOrg}
            onCreated={() => { setNetworkRefresh((value) => value + 1); setupChanged(); }}
            onShowSteps={relationships ? setSetupStoreId : undefined}
          />
        ) : null}

        {/* TAB: PRODUCCIÓN Y MÁQUINAS — cómo corta el taller (#1325 IA) */}
        {activeTab === 'produccion' ? (
          <>
            <fieldset className="catalog-form__section" data-testid="settings-section-cut-strategy">
              <legend className="catalog-form__section-title">
                Tipo de corte
              </legend>
              <div className="catalog-form__field">
                <label>Tipo de corte por defecto</label>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 'var(--text-sm)' }}>
                    <input
                      type="radio"
                      name="cutStrategy"
                      value="saw-guillotine"
                      checked={cutStrategy === 'saw-guillotine'}
                      onChange={() => setCutStrategy('saw-guillotine')}
                      data-testid="settings-cut-strategy-saw"
                    />
                    <span><strong>Sierra (guillotina):</strong> cortes rectos de borde a borde, con kerf y secuencia paso a paso.</span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 'var(--text-sm)' }}>
                    <input
                      type="radio"
                      name="cutStrategy"
                      value="cnc-nesting"
                      checked={cutStrategy === 'cnc-nesting'}
                      onChange={() => setCutStrategy('cnc-nesting')}
                      data-testid="settings-cut-strategy-nesting"
                    />
                    <span><strong>CNC nesting:</strong> piezas anidadas libremente con espaciado de fresa; el plan se exporta en DXF.</span>
                  </label>
                </div>
                <span className="settings-hint" style={{ marginTop: 6 }}>
                  Se aplica a las obras que aún no generan un plan. Cada obra puede cambiarlo en Ingeniería → Optimización.
                </span>
              </div>
            </fieldset>

            <fieldset className="catalog-form__section" data-testid="settings-section-machines">
              <legend className="catalog-form__section-title">
                Seccionadoras de Corte (PTX)
              </legend>
              <p className="settings-lead settings-lead--inline">
                Estándares de taller para seccionadoras CNC (SCM Gabbiani/Sigma, HOMAG/Holzma, Biesse Selco, etc.).
              </p>
              {machineOutput ? <MachineOutputSelectionSection {...machineOutput} /> : null}

              <div className="catalog-form__field">
                <label htmlFor="settings-saw-kerf">Espesor de disco de corte / Kerf (mm)</label>
                <input
                  id="settings-saw-kerf"
                  type="number"
                  step="0.1"
                  min="0"
                  max="20"
                  value={cuttingPinned?.sawKerfMm ?? sawKerf}
                  readOnly={cuttingPinned?.sawKerfMm !== undefined}
                  onChange={(e) => setSawKerf(e.target.value)}
                  required
                  data-testid="settings-saw-kerf"
                />
                <span className="settings-hint">
                  Grosor del corte del disco montado en la máquina (típicamente 4.4 mm en seccionadoras de vigas o 3.2 mm en escuadradoras). Los planes de corte nuevos arrancan con este valor.
                </span>
                {cuttingPinned?.sawKerfMm !== undefined ? (
                  <span className="settings-hint" data-testid="settings-saw-kerf-pinned">
                    Fijado por <strong>{cuttingOrigin}</strong>. Elegí otra salida de corte para poder cambiarlo.
                  </span>
                ) : null}
              </div>

              <div className="catalog-form__field settings-form__checkbox">
                <label
                  htmlFor="settings-deduct-edgeband"
                  className="settings-checkbox"
                >
                  <input
                    id="settings-deduct-edgeband"
                    type="checkbox"
                    checked={deductEdgeBand}
                    onChange={(e) => setDeductEdgeBand(e.target.checked)}
                    data-testid="settings-deduct-edgeband"
                  />
                  <span>Descontar espesor de tapacantos en cortes en crudo</span>
                </label>
                <span className="settings-hint">
                  Activar si la enchapadora de cantos no realiza pre-fresado (tupí) y requiere cortar las piezas reduciendo el grosor de la cinta para alcanzar la cota terminada.
                </span>
              </div>
            </fieldset>

            <fieldset className="catalog-form__section">
              <legend className="catalog-form__section-title">
                Refiles Perimetrales por Defecto (Tablero)
              </legend>
              <p className="settings-lead settings-lead--inline">
                Márgenes (mm) que se recortan en los 4 bordes del tablero bruto para sanear cantos antes de trozar piezas.
              </p>
              {cuttingPinned?.cutTrimMm ? (
                <p className="settings-hint" data-testid="settings-trim-pinned">
                  Fijado por <strong>{cuttingOrigin}</strong>. Elegí otra salida de corte para poder cambiarlos.
                </p>
              ) : null}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
                  gap: 12,
                }}
              >
                <div className="catalog-form__field">
                  <label htmlFor="settings-trim-top">Superior (mm)</label>
                  <input
                    id="settings-trim-top"
                    type="number"
                    min="0"
                    step="1"
                    max="100"
                    value={cuttingPinned?.cutTrimMm ? cuttingPinned.cutTrimMm.topMm : trimTop}
                    readOnly={cuttingPinned?.cutTrimMm !== undefined}
                    onChange={(e) => setTrimTop(e.target.value)}
                    required
                    data-testid="settings-trim-top"
                  />
                </div>
                <div className="catalog-form__field">
                  <label htmlFor="settings-trim-bottom">Inferior (mm)</label>
                  <input
                    id="settings-trim-bottom"
                    type="number"
                    min="0"
                    step="1"
                    max="100"
                    value={cuttingPinned?.cutTrimMm ? cuttingPinned.cutTrimMm.bottomMm : trimBottom}
                    readOnly={cuttingPinned?.cutTrimMm !== undefined}
                    onChange={(e) => setTrimBottom(e.target.value)}
                    required
                    data-testid="settings-trim-bottom"
                  />
                </div>
                <div className="catalog-form__field">
                  <label htmlFor="settings-trim-left">Izquierdo (mm)</label>
                  <input
                    id="settings-trim-left"
                    type="number"
                    min="0"
                    step="1"
                    max="100"
                    value={cuttingPinned?.cutTrimMm ? cuttingPinned.cutTrimMm.leftMm : trimLeft}
                    readOnly={cuttingPinned?.cutTrimMm !== undefined}
                    onChange={(e) => setTrimLeft(e.target.value)}
                    required
                    data-testid="settings-trim-left"
                  />
                </div>
                <div className="catalog-form__field">
                  <label htmlFor="settings-trim-right">Derecho (mm)</label>
                  <input
                    id="settings-trim-right"
                    type="number"
                    min="0"
                    step="1"
                    max="100"
                    value={cuttingPinned?.cutTrimMm ? cuttingPinned.cutTrimMm.rightMm : trimRight}
                    readOnly={cuttingPinned?.cutTrimMm !== undefined}
                    onChange={(e) => setTrimRight(e.target.value)}
                    required
                    data-testid="settings-trim-right"
                  />
                </div>
              </div>
            </fieldset>

          </>
        ) : null}

        {/* TAB: DISEÑO E INGENIERÍA — cómo se construye lo que se diseña (#1325 IA) */}
        {activeTab === 'diseno' ? (
          <>
            {constructionPolicyConfig ? (
              <ConstructionSettingsSection {...constructionPolicyConfig} />
            ) : null}


          </>
        ) : null}

        {activeTab === 'red' ? null : (
          <div className="settings-actions">
            <button
              type="submit"
              className="btn btn--primary"
              disabled={saving}
              data-testid="settings-save"
            >
              {submitBusyLabel(saving, 'Guardar preferencias')}
            </button>
          </div>
        )}
      </form>
      {/* #1691: its own save, outside the preferences form (one primary each). */}
      {activeTab === 'general' && api && token ? (
        <CustomerNoticesSettingsSection key={token} api={api} token={token} />
      ) : null}
      {activeTab === 'red' && relationships ? (
        <StoreSetupSection
          key={`setup:${relationships.organization.id}`}
          baseUrl={relationships.baseUrl}
          token={relationships.token}
          organizationId={relationships.organization.id}
          canManage={relationships.canManage}
          places={{
            relationship: 'relationships-title',
            ...(catalogPublications ? { catalog_published: 'catalog-publications-title' } : {}),
            ...(factoryPrices ? { purchase_prices: 'factory-prices-title' } : {}),
            ...(storeCatalog ? { catalog_in_use: 'store-catalog-title', furniture_confirmed: 'store-catalog-title', retail_prices: 'store-prices-title' } : {}),
          }}
          onEnterStore={salesNetwork?.onEnterOrg}
          refreshKey={setupRefresh}
          openStoreId={setupStoreId}
          onClose={() => setSetupStoreId(null)}
        />
      ) : null}
      {activeTab === 'red' && catalogPublications ? (
        // Una sesión renovada no debe perder lo elegido; otro taller, sí. Con la misma
        // clave que otra sección, React las vuelve a montar y se pierde el aviso.
        <CatalogPublicationsSection key={`publications:${catalogPublications.organizationId}`} {...catalogPublications} onChanged={setupChanged} />
      ) : null}
      {activeTab === 'red' && factoryPrices ? (
        <FactoryPricesSection key={`prices:${factoryPrices.organizationId}`} {...factoryPrices} currency={settings.defaultCurrency} onChanged={setupChanged} />
      ) : null}
      {activeTab === 'red' && storeCatalog ? (
        <>
          <StoreCatalogSection key={storeCatalog.organizationId} {...storeCatalog} currency={settings.defaultCurrency}
            onChanged={() => { setCatalogRefresh((value) => value + 1); setupChanged(); }} />
          <StorePricesSection key={`${storeCatalog.organizationId}:${catalogRefresh}`} baseUrl={storeCatalog.baseUrl} token={storeCatalog.token}
            canCommit={storeCatalog.canManage} currency={settings.defaultCurrency} onChanged={setupChanged} />
        </>
      ) : null}
      {activeTab === 'red' && relationships ? (
        <RelationshipsSection key={relationships.token} {...relationships} refreshKey={networkRefresh} onChanged={setupChanged} />
      ) : null}
    </section>
  );
}
