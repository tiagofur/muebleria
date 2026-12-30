import { GraneteApiError, GraneteNetworkError, parseApiError } from './apiErrors';
import {
  type AuthoringResolveRequestV1,
  type AuthoringResolveResponseV1,
  parseAuthoringResolveResponse,
  FURNITURE_AUTHORING_PREVIEW_PATH,
  buildFurnitureAuthoringPreviewRequest,
  parseFurnitureAuthoringPreviewResponse,
  type FurnitureAuthoringPreviewRequest,
  type FurnitureAuthoringPreviewResponse,
  type FactoryConstructionPolicy,
  isConstructionPolicyOwnedKey,
  policyToOverlayOverrides,
} from '@granete/domain';
import {
  parseGenerated,
  parseGeneratedArray,
  type AuditCategory,
  type AuditExport,
  type AuditResourceType,
  type AuditTimeline,
  type HardwareAssetRepresentation,
  type HardwareAssetUploadStaged,
  type LibraryOverlayDetail,
  type OrganizationRelationshipPage,
  type PlanScene,
  type CatalogPublicationProductPage,
  type FactoryPriceBookPage,
  type PartnerPricePolicyPage,
  type StoreCatalogCopyPage,
  type StoreCatalogProductPage,
  type ManufacturingOrderPage,
  type InstallationOrderPage,
  type ProjectWithoutOrderPage,
  type ManufacturingOrderSide,
  type QuoteDiscountRequestPage,
  type StoreRetailPolicyPage,
} from './openapi/generated/types';
import { parsePlanScene } from './planSceneContract';
import { GeneratedGraneteApiClient, type GeneratedRequestOptions } from './openapi/generated/client';

type SchemaName = Parameters<typeof parseGenerated>[0];
export type RequestOptions = Omit<GeneratedRequestOptions, 'schema' | 'arrayOf' | 'schemaOrNull'> & {
  readonly schema?: SchemaName;
  readonly arrayOf?: SchemaName;
  /** Nullable-200 endpoints: the body may be a legitimate `null` (no error). */
  readonly schemaOrNull?: SchemaName;
};

function requestId(): string {
  const value = globalThis.crypto?.randomUUID?.().replaceAll('-', '');
  return value && value.length >= 8 ? value : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
}

export function newIdempotencyKey(): string {
  return `web:${requestId()}`;
}

function isAbortError(error: unknown): boolean {
  return typeof error === 'object'
    && error !== null
    && 'name' in error
    && error.name === 'AbortError';
}

/**
 * Mirrors JSON.stringify semantics for request-body validation: keys whose
 * value is undefined never reach the wire, so the schema validator must not
 * see them either. Without this, any mapper emitting an optional field as an
 * explicit undefined (e.g. componentInstanceToApi's placementOverride) fails
 * validation for a payload the wire would accept (#497 T8 browser-gate find).
 */
function pruneUndefinedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(pruneUndefinedKeys);
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (entry !== undefined) out[key] = pruneUndefinedKeys(entry);
    }
    return out;
  }
  return value;
}

async function readResponseJSON(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch (error) {
    if (isAbortError(error)) throw error;
    return undefined;
  }
}

/** Filters of the security trail; `from` is inclusive and `to` exclusive. */
export type AuditFilters = {
  readonly category?: AuditCategory;
  readonly actorUserId?: string;
  /** Always together. */
  readonly resourceType?: AuditResourceType;
  readonly resourceId?: string;
  readonly relationshipId?: string;
  readonly supportSessionId?: string;
  readonly from?: string;
  readonly to?: string;
};

export type AuditExportFormat = 'csv' | 'json';

function auditQuery(filters: AuditFilters, extra: Readonly<Record<string, string | null>> = {}): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries({ ...filters, ...extra })) {
    if (value) query.set(name, value);
  }
  const text = query.toString();
  return text ? `?${text}` : '';
}

export class GraneteApiClient extends GeneratedGraneteApiClient {
  constructor(
    readonly baseUrl: string,
    readonly fetchImpl: typeof fetch = globalThis.fetch,
  ) { super(); }

  protected createIdempotencyKey(): string { return newIdempotencyKey(); }

  async request<T>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
    const body = options.bodySchema
      ? parseGenerated(options.bodySchema as SchemaName, pruneUndefinedKeys(options.body))
      : options.body;
    const headers = new Headers({ 'Content-Type': 'application/json', 'X-Request-ID': requestId() });
    if (options.token) headers.set('Authorization', `Bearer ${options.token}`);
    if (options.ifMatch !== undefined) headers.set('If-Match', `"v${options.ifMatch}"`);
    if (options.idempotencyKey) headers.set('Idempotency-Key', options.idempotencyKey);
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers,
        signal: options.signal,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch (error) {
      if (isAbortError(error)) throw error;
      if (error instanceof TypeError) throw new GraneteNetworkError(error);
      throw error;
    }
    const value = response.status === 204 ? undefined : await readResponseJSON(response);
    if (!response.ok) {
      let payload;
      try { payload = parseApiError(value); }
      catch {
        payload = {
          code: 'INTERNAL_ERROR' as const,
          message: `Invalid API error response (${response.status})`,
          fieldErrors: {},
          requestId: response.headers.get('X-Request-ID') ?? '',
          retryable: response.status >= 500,
          details: { invalidEnvelope: true },
        };
      }
      throw new GraneteApiError(response.status, payload);
    }
    if (options.arrayOf) return parseGeneratedArray<T>(options.arrayOf, value) as T;
    if (options.schemaOrNull) {
      // The contract marks this 200 as nullable: an absent body is a normal
      // "nothing yet" state, never an error the browser may log.
      if (value === null || value === undefined) return null as T;
      return parseGenerated<T>(options.schemaOrNull, value);
    }
    if (options.schema) return parseGenerated<T>(options.schema, value);
    return value as T;
  }

  /** Una página de los vínculos del taller (#459); el método generado no lleva cursor. */
  async listOrganizationRelationshipsPage(
    token: string,
    cursor: string | null,
    signal?: AbortSignal,
  ): Promise<OrganizationRelationshipPage> {
    const query = cursor === null ? '' : `?cursor=${encodeURIComponent(cursor)}`;
    return this.request<OrganizationRelationshipPage>('GET', `/organization-relationships${query}`, {
      schema: 'OrganizationRelationshipPage',
      token,
      signal,
    });
  }

  /** Una página de los muebles de una versión publicada (#454), para ponerles precio (#455). */
  async listCatalogPublicationProductsPage(token: string, publicationId: string, cursor: string | null, signal?: AbortSignal): Promise<CatalogPublicationProductPage> {
    const query = new URLSearchParams({ limit: '100' });
    if (cursor !== null) query.set('cursor', cursor);
    return this.request<CatalogPublicationProductPage>('GET', `/catalog-publications/${encodeURIComponent(publicationId)}/products?${query}`, {
      schema: 'CatalogPublicationProductPage',
      token,
      signal,
    });
  }

  /** Una página de las listas de precios de la fábrica (#455). */
  async listFactoryPriceBooksPage(token: string, cursor: string | null, signal?: AbortSignal): Promise<FactoryPriceBookPage> {
    const query = new URLSearchParams({ limit: '100' });
    if (cursor !== null) query.set('cursor', cursor);
    return this.request<FactoryPriceBookPage>('GET', `/factory-price-books?${query}`, { schema: 'FactoryPriceBookPage', token, signal });
  }

  /** Una página de las condiciones que la fábrica dio a sus tiendas (#455), de la más nueva a la más vieja. */
  async listPartnerPricesPage(token: string, cursor: string | null, signal?: AbortSignal): Promise<PartnerPricePolicyPage> {
    const query = new URLSearchParams({ limit: '100' });
    if (cursor !== null) query.set('cursor', cursor);
    return this.request<PartnerPricePolicyPage>('GET', `/partner-prices?${query}`, { schema: 'PartnerPricePolicyPage', token, signal });
  }

  /** Los últimos cambios de la tienda a sus precios al público con una fábrica (#455). */
  async listStoreRetailPoliciesOf(token: string, relationshipId: string, signal?: AbortSignal): Promise<StoreRetailPolicyPage> {
    const query = new URLSearchParams({ relationship_id: relationshipId, limit: '100' });
    return this.request<StoreRetailPolicyPage>('GET', `/store-retail-policies?${query}`, { schema: 'StoreRetailPolicyPage', token, signal });
  }

  /** Una página de los descuentos pedidos en la tienda (#455), del más nuevo al más viejo. */
  async listQuoteDiscountsPage(
    token: string,
    filter: { readonly state?: 'pending' | 'decided'; readonly projectId?: string; readonly cursor?: string | null },
    signal?: AbortSignal,
  ): Promise<QuoteDiscountRequestPage> {
    const query = new URLSearchParams({ limit: '100' });
    for (const [name, value] of Object.entries(filter)) if (value) query.set(name, value);
    return this.request<QuoteDiscountRequestPage>('GET', `/quote-discounts?${query}`, { schema: 'QuoteDiscountRequestPage', token, signal });
  }

  /** Una página de los pedidos entre una tienda y su fábrica (#456), del más nuevo al más viejo. */
  async listManufacturingOrdersPage(
    token: string,
    filter: { readonly side?: ManufacturingOrderSide; readonly state?: 'open' | 'closed'; readonly project_id?: string; readonly cursor?: string | null; readonly limit?: number },
    signal?: AbortSignal,
  ): Promise<ManufacturingOrderPage> {
    const { limit = 100, ...rest } = filter;
    const query = new URLSearchParams({ limit: String(limit) });
    for (const [name, value] of Object.entries(rest)) if (value) query.set(name, value);
    return this.request<ManufacturingOrderPage>('GET', `/manufacturing-orders?${query}`, { schema: 'ManufacturingOrderPage', token, signal });
  }

  /** Una página de las instalaciones que el taller encargó o le encargaron (#457), de la más nueva a la más vieja. */
  async listInstallationOrdersPage(
    token: string,
    filter: { readonly side?: 'assigner' | 'installer'; readonly state?: 'open' | 'closed'; readonly project_id?: string; readonly cursor?: string | null; readonly limit?: number },
    signal?: AbortSignal,
  ): Promise<InstallationOrderPage> {
    const { limit = 100, ...rest } = filter;
    const query = new URLSearchParams({ limit: String(limit) });
    for (const [name, value] of Object.entries(rest)) if (value) query.set(name, value);
    return this.request<InstallationOrderPage>('GET', `/installation-orders?${query}`, { schema: 'InstallationOrderPage', token, signal });
  }

  /** Obras que las tiendas vendieron o liberaron sin mandar un pedido (#456). Sólo para la fábrica. */
  async listProjectsWithoutOrderPage(
    token: string,
    filter: { readonly cursor?: string | null; readonly limit?: number },
    signal?: AbortSignal,
  ): Promise<ProjectWithoutOrderPage> {
    const query = new URLSearchParams({ limit: String(filter.limit ?? 100) });
    if (filter.cursor) query.set('cursor', filter.cursor);
    return this.request<ProjectWithoutOrderPage>('GET', `/manufacturing-orders/missing?${query}`, { schema: 'ProjectWithoutOrderPage', token, signal });
  }

  /** Una página de los muebles que usa la tienda (#454), con los que ella oculta. */
  async listStoreCatalogProductsPage(
    token: string,
    subscriptionId: string,
    publicationId: string,
    cursor: string | null,
    signal?: AbortSignal,
  ): Promise<StoreCatalogProductPage> {
    const query = new URLSearchParams({ publication_id: publicationId, include_hidden: 'true', limit: '100' });
    if (cursor !== null) query.set('cursor', cursor);
    return this.request<StoreCatalogProductPage>('GET', `/catalog-subscriptions/${encodeURIComponent(subscriptionId)}/products?${query}`, {
      schema: 'StoreCatalogProductPage',
      token,
      signal,
    });
  }

  /** Una página de los muebles propios de la tienda comparados con los publicados (#454). */
  async listStoreCatalogCopiesPage(token: string, subscriptionId: string, cursor: string | null, signal?: AbortSignal): Promise<StoreCatalogCopyPage> {
    const query = new URLSearchParams({ limit: '100' });
    if (cursor !== null) query.set('cursor', cursor);
    return this.request<StoreCatalogCopyPage>('GET', `/catalog-subscriptions/${encodeURIComponent(subscriptionId)}/copies?${query}`, {
      schema: 'StoreCatalogCopyPage',
      token,
      signal,
    });
  }

  /**
   * #1668 PS-5 (ADR-0011) — the plan scene pinned to an EXACT design revision
   * (null = the draft). The generated method cannot carry the query, so the
   * pin is added here; the payload passes the schema and then the PS-1
   * integrity guard (never rendered half-valid).
   */
  async getPinnedPlanScene(
    token: string,
    projectId: string,
    designRevisionId: string | null,
    signal?: AbortSignal,
  ): Promise<PlanScene> {
    const query = designRevisionId === null ? '' : `?designRevisionId=${encodeURIComponent(designRevisionId)}`;
    const scene = await this.request<PlanScene>('GET', `/projects/${encodeURIComponent(projectId)}/plan-scene${query}`, {
      schema: 'PlanScene',
      token,
      signal,
    });
    return parsePlanScene(scene);
  }

  async uploadHardwareAssetBytes(
    token: string,
    sessionId: string,
    representation: HardwareAssetRepresentation,
    file: Blob | File,
    filenameOrSignal?: string | AbortSignal,
    signal?: AbortSignal,
  ): Promise<HardwareAssetUploadStaged> {
    const filename = typeof filenameOrSignal === 'string' ? filenameOrSignal : undefined;
    const resolvedSignal = typeof filenameOrSignal === 'string' ? signal : filenameOrSignal;
    const formData = new FormData();
    if (filename) {
      formData.append('file', file, filename);
    } else {
      formData.append('file', file);
    }
    const headers = new Headers({ 'X-Request-ID': requestId() });
    if (token) headers.set('Authorization', `Bearer ${token}`);
    const path = `/hardware-assets/uploads/${encodeURIComponent(sessionId)}/bytes/${encodeURIComponent(representation)}`;
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: 'PUT',
        headers,
        body: formData,
        signal: resolvedSignal,
      });
    } catch (error) {
      if (isAbortError(error)) throw error;
      if (error instanceof TypeError) throw new GraneteNetworkError(error);
      throw error;
    }
    const value = response.status === 204 ? undefined : await readResponseJSON(response);
    if (!response.ok) {
      let payload;
      try { payload = parseApiError(value); }
      catch {
        payload = {
          code: 'INTERNAL_ERROR' as const,
          message: `Invalid API error response (${response.status})`,
          fieldErrors: {},
          requestId: response.headers.get('X-Request-ID') ?? '',
          retryable: response.status >= 500,
          details: { invalidEnvelope: true },
        };
      }
      throw new GraneteApiError(response.status, payload);
    }
    return parseGenerated<HardwareAssetUploadStaged>('HardwareAssetUploadStaged', value);
  }

  /**
   * #461 — the readable security trail. The generated methods cannot carry the
   * filters, so the query is added here.
   */
  listOrganizationAuditPage(token: string, filters: AuditFilters, cursor: string | null, signal?: AbortSignal): Promise<AuditTimeline> {
    return this.request('GET', `/org/audit${auditQuery(filters, { cursor })}`, { schema: 'AuditTimeline', token, signal });
  }

  exportOrganizationAuditFile(token: string, filters: AuditFilters, format: AuditExportFormat): Promise<AuditExport> {
    return this.request('GET', `/org/audit/export${auditQuery(filters, { format })}`, { schema: 'AuditExport', token });
  }

  /** Without an organization: the events that belong to no workshop. */
  listPlatformAuditPage(token: string, organizationId: string | null, filters: AuditFilters, cursor: string | null, signal?: AbortSignal): Promise<AuditTimeline> {
    return this.request('GET', `/platform/audit${auditQuery(filters, { organizationId, cursor })}`, { schema: 'AuditTimeline', token, signal });
  }

  exportPlatformAuditFile(token: string, organizationId: string | null, filters: AuditFilters, format: AuditExportFormat): Promise<AuditExport> {
    return this.request('GET', `/platform/audit/export${auditQuery(filters, { organizationId, format })}`, { schema: 'AuditExport', token });
  }

  /**
   * #875: content-addressed workshop catalog revision (the resolve request's
   * catalogRevision pin). Reads GET /api/furniture/definitions' revisionId.
   */
  async getFurnitureCatalogRevision(token: string, signal?: AbortSignal): Promise<string> {
    const value = await this.request<{ revisionId?: string }>('GET', '/furniture/definitions', {
      token,
      signal,
    });
    if (typeof value?.revisionId !== 'string' || value.revisionId.length === 0) {
      throw new GraneteApiError(502, {
        code: 'INTERNAL_ERROR' as const,
        message: 'Workshop catalog response carries no revisionId',
        fieldErrors: {},
        requestId: '',
        retryable: true,
        details: {},
      });
    }
    return value.revisionId;
  }

  /**
   * #497: POST the web editor's authoring preview (a DRAFT definition set +
   * sample values through the resolve engine, stateless). Like the resolve
   * below it is deliberately not OpenAPI-modeled — the resolved section is
   * golden-pinned by the domain contract, which parses the response
   * fail-closed before any screen sees it.
   */
  async previewFurnitureAuthoring(
    token: string,
    request: FurnitureAuthoringPreviewRequest,
    signal?: AbortSignal,
  ): Promise<FurnitureAuthoringPreviewResponse> {
    const value = await this.request<unknown>('POST', FURNITURE_AUTHORING_PREVIEW_PATH, {
      token,
      body: buildFurnitureAuthoringPreviewRequest(request),
      signal,
    });
    return parseFurnitureAuthoringPreviewResponse(value);
  }

  /**
   * #875: POST the canonical authoring resolve (the same endpoint the
   * SketchUp extension consumes; deliberately not OpenAPI-modeled — the
   * response is golden-pinned). The envelope is validated fail-closed via
   * the domain contract before it reaches any screen.
   */
  async resolveFurnitureAuthoring(
    token: string,
    request: AuthoringResolveRequestV1,
    signal?: AbortSignal,
  ): Promise<AuthoringResolveResponseV1> {
    const value = await this.request<unknown>('POST', '/furniture/authoring/resolve', {
      token,
      body: request,
      signal,
    });
    return parseAuthoringResolveResponse(value, request);
  }

  /**
   * #875: Fetch the organization's active overlay for Granete Standard,
   * falling back to null if no overlay exists yet (HTTP 404).
   */
  async getActiveStandardLibraryOverlay(
    token: string,
    signal?: AbortSignal,
  ): Promise<LibraryOverlayDetail | null> {
    try {
      return await this.getActiveLibraryOverlay(token, signal);
    } catch (error) {
      if (error instanceof GraneteApiError && error.status === 404) {
        return null;
      }
      throw error;
    }
  }

  /**
   * #875: Save factory construction policy into the organization's overlay overrides.
   * If an active overlay already exists, updates its overrides.
   * If not, fetches the current Standard release and creates a new active overlay.
   *
   * The save upserts ONLY the keys this policy owns (the four joint family
   * prefixes); every other overlay key — including foreign `joint.*`
   * overrides such as component-level exceptions — survives untouched
   * (#943 review: namespace-wide stripping silently destroyed unrelated
   * overrides, contradicting the preserve-exceptions acceptance).
   */
  async saveConstructionPolicy(
    token: string,
    policy: FactoryConstructionPolicy,
    activeOverlay: LibraryOverlayDetail | null,
    signal?: AbortSignal,
  ): Promise<LibraryOverlayDetail> {
    const policyOverrides = policyToOverlayOverrides(policy);
    if (activeOverlay) {
      const existingOverrides = (activeOverlay.overrides ?? {}) as Record<string, unknown>;
      const nextOverrides: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(existingOverrides)) {
        if (!isConstructionPolicyOwnedKey(k)) {
          nextOverrides[k] = v;
        }
      }
      Object.assign(nextOverrides, policyOverrides);
      return await this.updateLibraryOverlay(token, activeOverlay.id, activeOverlay.version, {
        overrides: nextOverrides,
      }, signal);
    }

    const currentRel = await this.getStandardCurrentRelease(token, signal);
    return await this.createLibraryOverlay(token, {
      baseReleaseId: currentRel.id,
      overrides: policyOverrides,
    }, signal);
  }

  /**
   * #875 slice 5: stage the construction policy DRAFT on the overlay — the
   * active policy keeps governing every resolve until the explicit
   * activation. Values are intentionally unvalidated server-side: an
   * incomplete draft persists; activation owns validation.
   */
  async savePolicyDraft(
    token: string,
    overlay: LibraryOverlayDetail,
    policy: FactoryConstructionPolicy,
    signal?: AbortSignal,
  ): Promise<LibraryOverlayDetail> {
    const policyOverrides = policyToOverlayOverrides(policy);
    const existingOverrides = (overlay.overrides ?? {}) as Record<string, unknown>;
    const draftOverrides: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(policyOverrides)) {
      if (isConstructionPolicyOwnedKey(k)) {
        draftOverrides[k] = v;
      }
    }
    // The draft carries the policy's own keys verbatim (the structured blob
    // + granular keys) — foreign overlay keys are NOT part of a draft.
    return await this.saveLibraryOverlayPolicyDraft(token, overlay.id, overlay.version, {
      overrides: draftOverrides,
    }, signal);
  }

  /** #875 slice 5: promote the staged draft to the active policy (atomic). */
  async activatePolicy(
    token: string,
    overlay: LibraryOverlayDetail,
    signal?: AbortSignal,
  ): Promise<LibraryOverlayDetail> {
    return await this.activateLibraryOverlayPolicy(token, overlay.id, overlay.version, signal);
  }
}

