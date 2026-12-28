/**
 * webAuthClient — boundary central de las requests Web autenticadas y del
 * ciclo cookie bootstrap → refresh → logout (#460 SEC-4B).
 *
 * Responsabilidades (una sola estrategia canónica, auditable):
 * 1. obtener el access vigente desde webAuthRuntime (memoria);
 * 2. adjuntar Authorization SÓLO a URLs bajo el origin+base exacto de la API
 *    Granete — una URL externa jamás recibe el bearer;
 * 3. capturar generación/scope antes de salir y compararlos después;
 * 4. ejecutar la request;
 * 5. ante 401 en modo web: coordinated refresh (singleflight in-tab,
 *    serializado cross-tab por webSessionLock), validar MISMO scope y
 *    reintentar exactamente UNA vez;
 * 6. si el refresh cambió el scope/sesión: NO reintentar (la operación se
 *    preparó para otro tenant);
 * 7. refresh terminal → fin de sesión local;
 * 8. nunca loopear: un reintento por request, sin re-refresh.
 *
 * Errores diferenciados (sin confundir 5xx con REFRESH_REVOKED):
 * - terminal: REFRESH_INVALID/EXPIRED/REVOKED/REUSED → sesión muerta;
 * - network: sin conexión/timeout → el access actual puede seguir vigente,
 *   NO se cierra la sesión, reintento acotado con backoff;
 * - csrf: 403 del boundary CSRF → fail closed con error explícito, sin loop.
 */

import type { LoginResponse } from '@granete/storage';
import {
  applyWebCredential,
  clearCredential,
  getCredential,
  getAccessToken,
  absoluteSessionExpiresAtMs,
  type CredentialSnapshot,
  type WebCredentialSnapshot,
} from './webAuthRuntime';
import { broadcastWebSessionEvent } from './webSessionChannel';
import { withWebSessionMutation, WebSessionLockUnavailableError } from './webSessionLock';

/**
 * Plan de transición de sesión (#460 SEC-4B review, Blocker 2): la cookie pasó
 * a representar OTRA sesión/scope (nuevo login o select-org en otra pestaña).
 * El credential NUEVO NO está instalado: el transition owner debe purgar S1
 * ANTES de llamar `applyCredential` — nunca S1 visible + S2 activo.
 */
export interface WebSessionTransitionPlan {
  readonly kind: 'session-replaced' | 'scope-changed';
  readonly draft: WebAccessCredentialDraft;
  /** Instala el credential nuevo. Llamar SÓLO tras purgar S1. */
  applyCredential(): WebCredentialSnapshot;
}

export type WebSessionTransitionRunner = (plan: WebSessionTransitionPlan) => Promise<void>;

export interface WebAuthClientDeps {
  readonly baseUrl: string;
  readonly fetchImpl?: typeof fetch;
  /**
   * Transition owner del app (purga S1 → apply S2 → /auth/me autoritativo).
   * Default mínimo: invalidar S1 y aplicar S2, en ese orden.
   */
  readonly runSessionTransition?: WebSessionTransitionRunner;
  /**
   * #1447: THIS tab's session ended outside a business request (scheduled or
   * wake refresh came back terminal, or the absolute deadline passed). The
   * BroadcastChannel only reaches OTHER tabs, so without this hook the current
   * tab kept a dead session on screen until its next request failed.
   */
  readonly onSessionEnded?: (code: WebSessionEndCode) => void;
}

/** Why a web session ended, as reported to `onSessionEnded`. */
export type WebSessionEndCode = WebRefreshTerminalCode | 'SESSION_ENDED' | 'CSRF_DENIED' | 'ABSOLUTE_DEADLINE';

// --- Errores tipificados -------------------------------------------------------

/** Refresh terminal (o 401 sin credential): la sesión NO se puede renovar. */
export type WebRefreshTerminalCode =
  | 'REFRESH_INVALID'
  | 'REFRESH_EXPIRED'
  | 'REFRESH_REVOKED'
  | 'REFRESH_REUSED';

export class WebSessionEndedError extends Error {
  constructor(
    message: string,
    readonly terminalCode: WebRefreshTerminalCode | 'SESSION_ENDED' | 'CSRF_DENIED',
  ) {
    super(message);
    this.name = 'WebSessionEndedError';
  }
}

/**
 * La request NO puede repetirse bajo otra credential/scope (org switch o
 * session replacement durante la operación). El caller debe purgar y
 * transicionar — jamás reintentar la operación original.
 */
export class WebSessionTransitionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WebSessionTransitionError';
  }
}

/** Fallo de red/5xx durante refresh: la sesión local sigue siendo válida. */
export class WebRefreshNetworkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WebRefreshNetworkError';
  }
}

// --- Config --------------------------------------------------------------------

let deps: WebAuthClientDeps = { baseUrl: '/api' };
/** Test-only dependency injection (ver webAuthClient.test.ts). */
export function configureWebAuthClient(next: WebAuthClientDeps): void {
  deps = next;
}

/**
 * Runner por defecto sin wiring del app: garantiza el ordering mínimo del
 * invariante — S1 invalidado ANTES de que S2 quede activo.
 */
const defaultTransitionRunner: WebSessionTransitionRunner = async (plan) => {
  clearCredential();
  plan.applyCredential();
  scheduleWebAccessRefresh();
};

function transitionRunner(): WebSessionTransitionRunner {
  return deps.runSessionTransition ?? defaultTransitionRunner;
}

function fetchImpl(): typeof fetch {
  return deps.fetchImpl ?? globalThis.fetch;
}

function apiOrigin(): string {
  // Normaliza a un prefijo origin+path SIN slash final: la comparación de
  // "es API Granete" es por prefijo exacto de este string, nunca por
  // substring suelto de una URL arbitraria.
  return deps.baseUrl.replace(/\/+$/, '');
}

/**
 * True sólo si la URL cae bajo el origin+base exacto de la API. Relativas se
 * comparan contra el PATH del base (`/api`); absolutas exigen el MISMO origin
 * — nunca substring matching suelto.
 */
export function isGraneteApiUrl(url: string): boolean {
  try {
    const pageUrl = globalThis.location?.href ?? 'http://localhost';
    const base = new URL(apiOrigin(), pageUrl);
    const parsed = new URL(url, pageUrl);
    return (
      parsed.origin === base.origin &&
      (parsed.pathname === base.pathname || parsed.pathname.startsWith(`${base.pathname}/`))
    );
  } catch {
    return false;
  }
}

function isAuthEndpoint(url: string): boolean {
  return url.includes('/auth/');
}

// --- LoginResponse → credential -------------------------------------------------

export interface WebAccessCredentialDraft {
  readonly accessToken: string;
  readonly accessExpiresAt: string;
  readonly absoluteSessionExpiresAt: string;
  readonly sessionId: string;
  readonly userId: string;
  readonly organizationId: string | null;
}

/**
 * Extrae el credential del auth response del server. Requiere la metadata de
 * expiridad server-clock (SEC-4A): el scheduling NUNCA decodifica el JWT.
 */
export function credentialFromLoginResponse(response: LoginResponse): WebAccessCredentialDraft {
  if (
    !response.token ||
    !response.access_expires_at ||
    !response.absolute_session_expires_at ||
    !response.session_id
  ) {
    throw new Error('Respuesta de autenticación sin metadata de sesión completa');
  }
  return {
    accessToken: response.token,
    accessExpiresAt: response.access_expires_at,
    absoluteSessionExpiresAt: response.absolute_session_expires_at,
    sessionId: response.session_id,
    userId: response.user.id,
    organizationId: response.organization?.id ?? null,
  };
}

export function applyLoginResponse(response: LoginResponse): WebCredentialSnapshot {
  return applyWebCredential(credentialFromLoginResponse(response));
}

// --- Cookie bootstrap / coordinated refresh -------------------------------------

export type WebRefreshOutcome =
  | { readonly status: 'refreshed'; readonly credential: WebCredentialSnapshot; readonly response: LoginResponse }
  /**
   * La cookie pasó a representar OTRA sesión/scope: el transition owner purgó
   * S1 y SÓLO ENTONCES instaló S2 (credential puede ser null si el runner
   * decidió terminar en login). El caller NO reintenta operaciones de S1.
   */
  | {
      readonly status: 'transitioned';
      readonly kind: 'session-replaced' | 'scope-changed';
      readonly credential: WebCredentialSnapshot | null;
      readonly response: LoginResponse;
    }
  | { readonly status: 'terminal'; readonly code: WebRefreshTerminalCode | 'SESSION_ENDED' | 'CSRF_DENIED' }
  | { readonly status: 'stale' }
  | { readonly status: 'network' };

interface RefreshRun {
  readonly startedGeneration: number;
  readonly promise: Promise<WebRefreshOutcome>;
}

let inFlightRefresh: RefreshRun | null = null;

/**
 * Rotación de la cookie HttpOnly bajo el lock cross-tab (dos pestañas rotando
 * la misma cookie = replay = familia revocada; SEC-2A no se relaja). La
 * rotación viaja bodyless + credentials + CSRF header; el access NUEVO llega
 * en el JSON y vive sólo en memoria.
 *
 * Singleflight in-tab: 20 callers concurrentes comparten UNA rotación.
 */
export function coordinatedWebRefresh(): Promise<WebRefreshOutcome> {
  const run = inFlightRefresh;
  if (run !== null && run.startedGeneration === currentGeneration()) {
    return run.promise;
  }
  const promise = withWebSessionMutation(rotateCookie).then(
    (outcome) => outcome,
    (error) => outcomeFromError(error),
  );
  inFlightRefresh = { startedGeneration: currentGeneration(), promise };
  void promise.finally(() => {
    if (inFlightRefresh?.promise === promise) inFlightRefresh = null;
  });
  return promise;
}

function currentGeneration(): number {
  return getCredential()?.generation ?? 0;
}

function outcomeFromError(error: unknown): WebRefreshOutcome {
  if (error instanceof WebSessionEndedError) {
    return { status: 'terminal', code: error.terminalCode };
  }
  // LockUnavailable incluido: la rotación fue RECHAZADA (fail closed), no
  // ejecutada — el access local puede seguir vigente y la sesión server-side
  // está intacta. Se reporta como network: sin logout, sin loop.
  return { status: 'network' };
}

/** Identidad de sesión comparable: sid + user + org (no sólo sessionId). */
function isSameWebIdentity(
  previous: { sessionId: string; userId: string; organizationId: string | null },
  next: WebAccessCredentialDraft,
): boolean {
  return (
    previous.sessionId === next.sessionId &&
    previous.userId === next.userId &&
    (previous.organizationId ?? null) === (next.organizationId ?? null)
  );
}

async function rotateCookie(): Promise<WebRefreshOutcome> {
  const previous = getCredential();
  const response = await postCookieAuth('/auth/refresh');
  if (!response.ok) {
    throw refreshErrorFromStatus(response.status);
  }
  const body = (await response.json()) as LoginResponse;
  const draft = credentialFromLoginResponse(body);
  // A logout, org switch or another login may have changed the local slot
  // while the cookie response was in flight. Never let that old response
  // resurrect or replace the newer credential.
  if (getCredential()?.generation !== previous?.generation) {
    return { status: 'stale' };
  }
  if (previous === null || previous.kind !== 'web' || isSameWebIdentity(previous, draft)) {
    // Rotación normal de LA MISMA identidad: aplica directo (sin transición).
    const credential = applyWebCredential(draft);
    return { status: 'refreshed', credential, response: body };
  }
  // La cookie ya NO representa la sesión/scope que esta pestaña esperaba
  // (#460 §38 + review Blocker 2): NUEVO login en otra pestaña (sid distinto)
  // o select-org compartido (mismo sid, otro user/org). S2 NO se aplica aquí:
  // el transition owner purga S1 primero y sólo entonces instala S2 y pide
  // el snapshot autoritativo. La señal cross-tab (best-effort) no participa
  // del ordering.
  const kind: 'session-replaced' | 'scope-changed' =
    draft.sessionId !== previous.sessionId ? 'session-replaced' : 'scope-changed';
  await transitionRunner()({
    kind,
    draft,
    applyCredential: () => applyWebCredential(draft),
  });
  // El runner puede haber terminado en login (credential null): respetarlo.
  const applied = getCredential();
  broadcastWebSessionEvent({
    type: kind === 'session-replaced' ? 'session-replaced' : 'scope-changed',
  });
  return {
    status: 'transitioned',
    kind,
    credential: applied !== null && applied.kind === 'web' ? applied : null,
    response: body,
  };
}

function refreshErrorFromStatus(status: number): Error {
  if (status === 403) {
    return new WebSessionEndedError('Boundary CSRF rechazó la renovación', 'CSRF_DENIED');
  }
  if (status === 401) {
    // La rotación devuelve 401 para todo estado público terminal; el código
    // exacto llega en el body y refineWebRefreshError lo extrae.
    return new WebSessionEndedError('La sesión no se puede renovar', 'REFRESH_INVALID');
  }
  if (status >= 500) {
    return new WebRefreshNetworkError('El servidor no pudo renovar la sesión');
  }
  return new WebRefreshNetworkError(`Renovación falló (${status})`);
}

async function postCookieAuth(path: string): Promise<Response> {
  let response: Response;
  try {
    response = await fetchImpl()(`${apiOrigin()}${path}`, {
      method: 'POST',
      // Bodyless + cookie HttpOnly + CSRF header exacto (SEC-4A). Sin
      // Authorization: el bootstrap jamás presenta un bearer.
      credentials: 'include',
      headers: { 'X-Granete-CSRF': '1' },
    });
  } catch (error) {
    throw new WebRefreshNetworkError(error instanceof Error ? error.message : 'network');
  }
  if (response.status === 401) {
    return refineWebRefreshError(response);
  }
  return response;
}

const TERMINAL_CODES: readonly WebRefreshTerminalCode[] = [
  'REFRESH_INVALID',
  'REFRESH_EXPIRED',
  'REFRESH_REVOKED',
  'REFRESH_REUSED',
];

async function refineWebRefreshError(response: Response): Promise<Response> {
  try {
    const body = (await response.clone().json()) as { code?: string };
    const code = body.code as WebRefreshTerminalCode;
    if (code && TERMINAL_CODES.includes(code)) {
      throw new WebSessionEndedError('La sesión no se puede renovar', code);
    }
  } catch (error) {
    if (error instanceof WebSessionEndedError) throw error;
    // body no-JSON: 401 genérico ya cubierto por refreshErrorFromStatus
  }
  return response;
}

// --- Logout ---------------------------------------------------------------------

export type WebLogoutOutcome =
  | { readonly status: 'revoked' }
  | { readonly status: 'pending-retry' };

/**
 * Web logout: POST /auth/logout con la cookie + CSRF, bajo el MISMO lock
 * cross-tab que el refresh (evita Tab A refresh || Tab B logout). Sólo tras
 * el commit server-side se purga el estado local; un 5xx preserva la cookie y
 * el resultado 'pending-retry' impide declarar el cierre completado.
 */
export async function webLogout(): Promise<WebLogoutOutcome> {
  try {
    const outcome = await withWebSessionMutation(async () => {
      const response = await postCookieAuth('/auth/logout');
      if (response.status === 401) {
        // Cookie muerta/desconocida: el server responde logout idempotente
        // 200 para logout sin credencial; un 401 aquí sólo aparece con cookie
        // corrupta — tratar como terminal-retry no aporta. La sesión server
        // no existe ⇒ cierre efectivo.
        return 'revoked' as const;
      }
      if (!response.ok) {
        return 'pending-retry' as const;
      }
      return 'revoked' as const;
    });
    if (outcome === 'revoked') {
      clearCredential();
      broadcastWebSessionEvent({ type: 'session-ended' });
    }
    return { status: outcome };
  } catch (error) {
    if (error instanceof WebSessionEndedError && error.terminalCode === 'CSRF_DENIED') {
      return { status: 'pending-retry' };
    }
    return { status: 'pending-retry' };
  }
}

// --- Refresh scheduler -----------------------------------------------------------

const REFRESH_LEAD_MS = 2 * 60 * 1000; // renueva ~2 min antes del vencimiento.
const REFRESH_MIN_DELAY_MS = 5_000;

let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let wakeListenersInstalled = false;

/**
 * Programa la renovación a partir del expiry REAL del server
 * (access_expires_at), nunca un setInterval fijo. Idempotente: cada apply
 * reprograma un único timer.
 */
export function scheduleWebAccessRefresh(): void {
  if (refreshTimer !== null) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
  const expiresIn = credentialExpiresIn();
  if (expiresIn === null) return; // anónimo/support: nada que renovar por cookie.
  // Último access de la jornada: rotar otra vez devolvería el mismo
  // vencimiento, así que el próximo despertar es el deadline, no un refresh.
  const finalAccess = isFinalAccessOfSession();
  const delay = finalAccess
    ? Math.max(expiresIn, 0)
    : Math.max(expiresIn - REFRESH_LEAD_MS, REFRESH_MIN_DELAY_MS);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    void maybeRefreshAfterWake();
  }, delay);
  installWakeListeners();
}

/** El access ya está topado por el fin absoluto de la sesión (T0+18h). */
function isFinalAccessOfSession(): boolean {
  const credential = getCredential();
  const absolute = absoluteSessionExpiresAtMs();
  if (credential === null || credential.kind !== 'web' || absolute === null) return false;
  const accessExpiresAt = Date.parse(credential.accessExpiresAt);
  return Number.isFinite(accessExpiresAt) && accessExpiresAt >= absolute;
}

function credentialExpiresIn(): number | null {
  const credential = getCredential();
  if (credential === null || credential.kind !== 'web') return null;
  const expiresAtMs = Date.parse(credential.accessExpiresAt);
  if (!Number.isFinite(expiresAtMs)) return null;
  return expiresAtMs - Date.now();
}

/**
 * Tabs en background/sleep pierden timers: al volver a ser visibles (o al
 * recuperar conexión), si el access está vencido o por vencer, se dispara el
 * refresh coordinado — el singleflight evita storms.
 */
function maybeRefreshAfterWake(): void {
  const credential = getCredential();
  if (credential === null || credential.kind !== 'web') return;
  const absolute = absoluteSessionExpiresAtMs();
  if (absolute !== null && Date.now() >= absolute) {
    // Deadline absoluto alcanzado: refresh no puede mantener la sesión.
    endThisTabSession('ABSOLUTE_DEADLINE');
    return;
  }
  if (isFinalAccessOfSession()) {
    // El timer pudo adelantarse o dormirse: se reprograma hasta el deadline.
    scheduleWebAccessRefresh();
    return;
  }
  const expiresIn = credentialExpiresIn();
  if (expiresIn !== null && expiresIn <= REFRESH_LEAD_MS) {
    const generationBefore = credential.generation;
    void coordinatedWebRefresh().then((outcome) => {
      if (outcome.status === 'terminal') {
        // #1447: a terminal background refresh ends the session NOW and says
        // so, instead of leaving a silently dead session until the next
        // request. A newer credential (login/select-org meanwhile) wins.
        if (getCredential()?.generation === generationBefore) endThisTabSession(outcome.code);
        return;
      }
      if (outcome.status === 'network' || outcome.status === 'stale') return;
      if (outcome.credential !== null) {
        scheduleWebAccessRefresh();
      }
    });
  }
}

function endThisTabSession(code: WebSessionEndCode): void {
  clearCredential();
  broadcastWebSessionEvent({ type: 'session-ended' });
  deps.onSessionEnded?.(code);
}

function installWakeListeners(): void {
  if (wakeListenersInstalled || typeof globalThis.document === 'undefined') return;
  wakeListenersInstalled = true;
  const wake = () => maybeRefreshAfterWake();
  globalThis.document.addEventListener('visibilitychange', () => {
    if (globalThis.document.visibilityState === 'visible') wake();
  });
  globalThis.addEventListener('focus', wake);
  globalThis.addEventListener('online', wake);
}

// --- Authenticated fetch boundary -------------------------------------------------

export interface AuthenticatedFetchRequest {
  readonly method?: string;
  readonly headers?: HeadersInit;
  readonly body?: BodyInit | null;
  readonly signal?: AbortSignal | null;
}

function sameCredentialIdentity(left: CredentialSnapshot, right: CredentialSnapshot): boolean {
  if (left.kind !== right.kind || left.sessionId !== right.sessionId || left.organizationId !== right.organizationId) {
    return false;
  }
  return left.kind === 'support' || (right.kind === 'web' && left.userId === right.userId);
}

function requireCurrentScope(expected: CredentialSnapshot, current: CredentialSnapshot | null): asserts current is CredentialSnapshot {
  if (current === null || !sameCredentialIdentity(expected, current)) {
    throw new WebSessionTransitionError('La sesión cambió durante la operación');
  }
}

function throwIfAborted(signal: AbortSignal | null | undefined): void {
  signal?.throwIfAborted();
}

/**
 * fetch autenticado para la API Granete. Añade Authorization desde la
 * memoria SÓLO cuando la URL es API Granete (exact origin+base); ante 401 en
 * modo web coordina UN refresh, exige el MISMO scope y reintenta UNA vez.
 * Requests externas pasan intactas, sin bearer.
 */
export async function authenticatedApiFetch(
  url: string,
  request: AuthenticatedFetchRequest = {},
  intendedCredential?: CredentialSnapshot,
): Promise<Response> {
  const isApi = isGraneteApiUrl(url);
  const credentialBefore = getCredential();
  if (intendedCredential) {
    if (!isApi) throw new WebSessionTransitionError('La request no pertenece al API autorizado');
    requireCurrentScope(intendedCredential, credentialBefore);
  }
  throwIfAborted(request.signal);
  const headers = new Headers(request.headers ?? {});
  if (intendedCredential && headers.has('Authorization')) {
    const provided = headers.get('Authorization');
    if (provided !== `Bearer ${intendedCredential.accessToken}` && provided !== `Bearer ${credentialBefore?.accessToken}`) {
      throw new WebSessionTransitionError('El bearer no pertenece a la sesión capturada');
    }
  }
  if (isApi && credentialBefore !== null && (intendedCredential || !headers.has('Authorization'))) {
    headers.set('Authorization', `Bearer ${credentialBefore.accessToken}`);
  }
  let response: Response;
  try {
    response = await fetchImpl()(url, {
      method: request.method,
      headers,
      body: request.body ?? undefined,
      signal: request.signal ?? undefined,
    });
  } catch (error) {
    if (error instanceof WebSessionEndedError || error instanceof WebSessionTransitionError) throw error;
    throw error;
  }
  if (intendedCredential) requireCurrentScope(intendedCredential, getCredential());
  throwIfAborted(request.signal);
  if (response.status !== 401 || !isApi || isAuthEndpoint(url)) {
    return response;
  }
  // 401 en endpoint de negocio: credential web → refresh coordinado.
  const active = getCredential();
  if (active === null || active.kind !== 'web' || credentialBefore?.kind !== 'web') {
    return response;
  }
  if (!sameCredentialIdentity(credentialBefore, active)) {
    throw new WebSessionTransitionError('La sesión cambió durante la operación');
  }
  let replayCredential: WebCredentialSnapshot;
  if (active.generation !== credentialBefore.generation) {
    // Another same-identity request already rotated the access while this 401
    // was in flight. Reuse it; a second cookie rotation risks replay revocation.
    replayCredential = active;
  } else {
    const outcome = await coordinatedWebRefresh();
    throwIfAborted(request.signal);
    if (outcome.status === 'network') {
      return response; // el 401 original: la sesión local sigue siendo válida.
    }
    if (outcome.status === 'stale') {
      throw new WebSessionTransitionError('La sesión cambió durante la operación');
    }
    if (outcome.status === 'terminal') {
      if (getCredential()?.generation !== credentialBefore.generation) {
        throw new WebSessionTransitionError('La sesión cambió durante la operación');
      }
      clearCredential();
      broadcastWebSessionEvent({ type: 'session-ended' });
      throw new WebSessionEndedError('La sesión expiró', outcome.code);
    }
    if (outcome.status === 'transitioned' || outcome.credential === null) {
      throw new WebSessionTransitionError('La sesión cambió durante la operación');
    }
    replayCredential = outcome.credential;
  }
  const stillSame =
    credentialBefore !== null &&
    credentialBefore.kind === 'web' &&
    sameCredentialIdentity(credentialBefore, replayCredential) &&
    getCredential()?.generation === replayCredential.generation;
  if (!stillSame) {
    // Defense-in-depth: la identidad volvió a moverse entre el refresh y el
    // retry — no reintentar.
    throw new WebSessionTransitionError('La sesión cambió durante la operación');
  }
  throwIfAborted(request.signal);
  // Mismo scope con access nuevo: exactamente UN reintento.
  const retryHeaders = new Headers(request.headers ?? {});
  retryHeaders.set('Authorization', `Bearer ${replayCredential.accessToken}`);
  return fetchImpl()(url, {
    method: request.method,
    headers: retryHeaders,
    body: request.body ?? undefined,
    signal: request.signal ?? undefined,
  });
}

/** Test-only: reset de singletons del módulo. */
export function __resetWebAuthClientForTests(): void {
  inFlightRefresh = null;
  if (refreshTimer !== null) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
}
