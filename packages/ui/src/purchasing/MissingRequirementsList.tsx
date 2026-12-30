import type { ReactNode } from 'react';
import { AlertTriangle, ClipboardCheck } from 'lucide-react';

/** Obra whose engineering ended without its frozen material list (#1965). */
export type MissingRequirementsProject = {
  readonly projectId: string;
  readonly projectName: string;
  readonly releaseNumber?: number;
  readonly designRevisionNumber?: number;
  readonly busy?: boolean;
  /** Why the last attempt failed. */
  readonly error?: string;
};

export function MissingRequirementsList({ projects, canManage, onDerive }: {
  readonly projects: readonly MissingRequirementsProject[];
  readonly canManage: boolean;
  readonly onDerive?: (projectId: string) => void | Promise<void>;
}): ReactNode {
  if (projects.length === 0) return null;
  return (
    <ul className="purch-project-list purch-missing" aria-label="Obras sin materiales calculados">
      {projects.map((p) => (
        <li key={p.projectId} className="purch-card" aria-busy={p.busy} data-testid={`purch-missing-${p.projectId}`}>
          <div className="purch-card__header">
            <div className="purch-card__titles">
              <span className="purch-card__name">{p.projectName}</span>
              <span className="purch-card__sub">
                {p.releaseNumber !== undefined ? `Liberación #${p.releaseNumber}` : 'Liberación de producción'}
                {p.designRevisionNumber !== undefined ? ` · Diseño R${p.designRevisionNumber}` : ''}
              </span>
            </div>
            <div className="purch-card__actions">
              <span className="status-badge status-badge--open">Falta calcular materiales</span>
              {canManage && onDerive ? (
                <button
                  type="button"
                  className="btn btn--primary btn--small"
                  onClick={() => void onDerive(p.projectId)}
                  disabled={p.busy}
                  aria-label={`${p.error ? 'Reintentar el cálculo de' : 'Calcular'} materiales de ${p.projectName}`}
                  data-testid={`purch-missing-derive-${p.projectId}`}
                >
                  <ClipboardCheck size={14} strokeWidth={1.5} aria-hidden />
                  {p.busy ? 'Calculando…' : p.error ? 'Reintentar' : 'Calcular materiales'}
                </button>
              ) : null}
            </div>
          </div>
          {p.error ? (
            <div className="purch-card__blocker" role="alert">
              <AlertTriangle size={14} strokeWidth={1.5} aria-hidden />
              {p.error}
            </div>
          ) : (
            <p className="purch-plan__hint">
              Ingeniería terminó. {canManage
                ? 'Calculá los materiales de la liberación para poder reservarlos y despacharlos.'
                : 'Almacén tiene que calcular los materiales de la liberación para poder reservarlos.'}
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}
