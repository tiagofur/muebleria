import { parseGenerated, type ApiError } from './openapi/generated/types';

export class GraneteApiError extends Error {
  constructor(
    readonly status: number,
    readonly payload: ApiError,
  ) {
    super(payload.message);
    this.name = 'GraneteApiError';
  }
  get code(): ApiError['code'] { return this.payload.code; }
  get requestId(): string { return this.payload.requestId; }
  get retryable(): boolean { return this.payload.retryable; }
}

export class GraneteNetworkError extends Error {
  constructor(override readonly cause: TypeError) {
    super('Network request failed', { cause });
    this.name = 'GraneteNetworkError';
  }
}

/**
 * #497: a module save was refused BEFORE the wire because this session has no
 * server version for the module (legacy backend without the version field, or
 * a lost cache entry). Fail-closed — a blind write could clobber a concurrent
 * authoring change. Recovery: reload the catalog.
 */
export class ModuleVersionUnknownError extends Error {
  constructor(readonly moduleId: string) {
    super(
      `No se conoce la versión del mueble ${moduleId} en esta sesión; recargá el catálogo antes de volver a guardar.`,
    );
    this.name = 'ModuleVersionUnknownError';
  }
}

/**
 * #1832 (A4): the project was saved by someone else (another tab, another
 * person, SketchUp adding lines) after this session read it. The server
 * refused the save with 412 and wrote nothing. Recovery: reload the project
 * and repeat the last change — never resend the stale aggregate.
 */
export class ProjectRevisionConflictError extends Error {
  constructor(readonly projectId: string) {
    super(
      'La cotización cambió en el servidor (otra pestaña, otra persona o SketchUp). Se cargó la versión actual: repetí tu último cambio.',
    );
    this.name = 'ProjectRevisionConflictError';
  }
}

/**
 * #1084 (#443 slice 1): a hardware save was refused BEFORE the wire because
 * this session has no server version for the herraje. Fail-closed — a blind
 * write could clobber a concurrent catalog change. Recovery: reload the
 * catalog.
 */
export class HardwareVersionUnknownError extends Error {
  constructor(readonly hardwareId: string) {
    super(
      `No se conoce la versión del herraje ${hardwareId} en esta sesión; recargá el catálogo antes de volver a guardar.`,
    );
    this.name = 'HardwareVersionUnknownError';
  }
}

export function parseApiError(value: unknown): ApiError {
  return parseGenerated<ApiError>('ApiError', value);
}


/**
 * #1091 (#443 slice 2): a simple-catalog-family save was refused BEFORE the
 * wire because this session has no server version for the entity. Fail-closed
 * — a blind write could clobber a concurrent catalog change. Recovery:
 * reload the catalog.
 */
export class CatalogEntityVersionUnknownError extends Error {
  constructor(readonly family: string, readonly entityId: string) {
    super(
      `No se conoce la versión de ${family} ${entityId} en esta sesión; recargá el catálogo antes de volver a guardar.`,
    );
    this.name = 'CatalogEntityVersionUnknownError';
  }
}
/**
 * #1847 W1: a catalog entity this session edits answered 404 — another
 * session deleted it. The edit is refused (never silently recreated); the
 * user reloads and decides.
 */
export class CatalogEntityDeletedError extends Error {
  constructor(readonly family: string, readonly entityId: string) {
    super('Este elemento se borró en otra sesión. Recargá el catálogo; el cambio no se guardó.');
    this.name = 'CatalogEntityDeletedError';
  }
}
