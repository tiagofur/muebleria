/**
 * #1667 PS-4 — copy and number formatting of the plan sheet (español). No
 * business logic: codes come from the server/domain and are only named here.
 */

/** Millimetres without decimals, thousands with a narrow space: «3 000 mm». Missing → «—». */
export function formatPlanMm(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const rounded = Math.round(value);
  const digits = String(Math.abs(rounded)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${rounded < 0 ? '−' : ''}${digits} mm`;
}

/** Plain number (no unit) for labels drawn inside the plan. */
export function formatPlanNumber(value: number): string {
  return formatPlanMm(value).replace(/\s?mm$/, '');
}

const ISSUE_COPY: Readonly<Record<string, string>> = {
  DUPLICATE_ID: 'hay identificadores repetidos (por ejemplo, dos muros con el mismo id)',
  POINT_INVALID: 'hay un punto con coordenadas incompletas',
  WALL_DEGENERATE: 'hay un muro sin largo, espesor o alto',
  UNKNOWN_WALL: 'algo apunta a un muro que no existe',
  UNKNOWN_SPACE: 'un mueble apunta a un ambiente que no existe',
  OPENING_OUT_OF_WALL: 'un vano o un punto de servicio se sale de su muro',
  ANCHOR_AMBIGUOUS: 'un punto de servicio está a la vez sobre un muro y suelto (o en ninguno)',
  FOOTPRINT_INVALID: 'un mueble tiene medidas o colocación inválidas',
  REVISION_PIN_MISMATCH: 'el plano no coincide con la revisión fijada',
  FRONT_INVALID: 'un frente (puerta o cajón) queda fuera de su mueble',
};

/** Readable reason for a plan integrity issue code (PS-1). */
export function planIssueCopy(code: string): string {
  return ISSUE_COPY[code] ?? `motivo desconocido (${code})`;
}

const UTILITY_COPY: Readonly<Record<string, { readonly label: string; readonly short: string }>> = {
  water_cold: { label: 'Agua fría', short: 'AF' },
  water_hot: { label: 'Agua caliente', short: 'AC' },
  drain: { label: 'Desagüe', short: 'D' },
  power: { label: 'Luz', short: 'L' },
  gas: { label: 'Gas', short: 'G' },
  data: { label: 'Datos', short: 'R' },
};

export function utilityCopy(kind: string): { readonly label: string; readonly short: string } {
  return UTILITY_COPY[kind] ?? { label: kind, short: '•' };
}

const OPENING_COPY: Readonly<Record<string, string>> = { window: 'Ventana', door: 'Puerta', pass: 'Pasaje' };

export function openingCopy(kind: string): string {
  return OPENING_COPY[kind] ?? kind;
}

const ELEVATION_COPY: Readonly<Record<string, string>> = { floor: 'de piso', wall: 'alacena', tall: 'alto' };

export function elevationCopy(elevation: string): string {
  return ELEVATION_COPY[elevation] ?? elevation;
}

const FRONT_COPY: Readonly<Record<string, { readonly one: string; readonly many: string }>> = {
  door_left: { one: 'puerta bisagra izq.', many: 'puertas bisagra izq.' },
  door_right: { one: 'puerta bisagra der.', many: 'puertas bisagra der.' },
  door: { one: 'puerta sin apertura definida', many: 'puertas sin apertura definida' },
  drawer: { one: 'cajón', many: 'cajones' },
  flap: { one: 'abatible', many: 'abatibles' },
};

/**
 * #1671 PS-8 — «2 cajones · 1 puerta bisagra izq.» from the server's fronts
 * (counted in their own order, never reinterpreted). No fronts → «Sin frentes».
 */
export function frontsSummary(fronts: readonly { readonly kind: string }[]): string {
  if (fronts.length === 0) return 'Sin frentes';
  const counts = new Map<string, number>();
  for (const front of fronts) counts.set(front.kind, (counts.get(front.kind) ?? 0) + 1);
  return [...counts]
    .map(([kind, count]) => {
      const copy = FRONT_COPY[kind] ?? { one: kind, many: kind };
      return `${count} ${count === 1 ? copy.one : copy.many}`;
    })
    .join(' · ');
}
