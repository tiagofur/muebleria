/**
 * Fin de la jornada de 18 horas (#460): cuándo mostrar el aviso en la web. El
 * deadline viene del servidor (webAuthRuntime); acá no se decide ni se extiende
 * nada. Lo consume SessionDeadlineNotice.
 */

export const SESSION_DEADLINE_NOTICE_MS = 30 * 60_000;
export const SESSION_DEADLINE_IMMINENT_MS = 5 * 60_000;

export type SessionDeadlineStage = 'none' | 'soon' | 'imminent';

export function sessionDeadlineStage(endsAtMs: number | null, nowMs: number): SessionDeadlineStage {
  if (endsAtMs === null) return 'none';
  const remaining = endsAtMs - nowMs;
  if (remaining <= 0 || remaining > SESSION_DEADLINE_NOTICE_MS) return 'none';
  return remaining <= SESSION_DEADLINE_IMMINENT_MS ? 'imminent' : 'soon';
}

/** Identifica un aviso: ocultar «soon» no oculta «imminent» ni otra sesión. */
export function sessionDeadlineNoticeKey(endsAtMs: number, stage: SessionDeadlineStage): string {
  return `${endsAtMs}:${stage}`;
}
