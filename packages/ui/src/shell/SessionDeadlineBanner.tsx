/**
 * SessionDeadlineBanner (#460) — avisa que la jornada de 18 horas está por
 * terminar, para guardar antes del corte. La hora del corte la fija el
 * servidor; esta banda sólo la muestra.
 */

import type { ReactNode } from 'react';
import { Clock } from 'lucide-react';

import '../common/buttons.css';
import './sessionDeadlineBanner.css';

export interface SessionDeadlineBannerProps {
  /** Fin de la jornada en ms epoch (reloj del servidor). */
  readonly endsAtMs: number;
  /** Últimos minutos: el aviso vuelve aunque se haya ocultado antes. */
  readonly imminent: boolean;
  readonly onDismiss: () => void;
}

export function SessionDeadlineBanner({
  endsAtMs,
  imminent,
  onDismiss,
}: SessionDeadlineBannerProps): ReactNode {
  // La hora nunca cierra la frase: «p.m.» ya trae punto.
  const time = new Date(endsAtMs).toLocaleTimeString('es-MX', {
    hour: '2-digit',
    minute: '2-digit',
  });
  return (
    <div className="session-deadline-banner" role="status" data-testid="session-deadline-banner">
      <Clock className="session-deadline-banner__icon" size={18} aria-hidden="true" />
      <p className="session-deadline-banner__text">
        <strong>
          {imminent
            ? `En unos minutos, a las ${time}, termina tu sesión.`
            : `A las ${time} termina tu sesión.`}
        </strong>{' '}
        Guardá tu trabajo. Para seguir sin cortes, usá Salir y volvé a iniciar sesión.
      </p>
      <button type="button" className="btn btn--ghost btn--small" onClick={onDismiss}>
        Ocultar aviso
      </button>
    </div>
  );
}
