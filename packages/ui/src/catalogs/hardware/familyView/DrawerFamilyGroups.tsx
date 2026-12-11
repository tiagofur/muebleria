/**
 * #1633 (UX Brief, supuesto 6): en la lista de Herrajes, los juegos e
 * insertos de una familia de cajón no van sueltos — la familia aparece como
 * una card que los agrupa y abre su detalle. Sólo la búsqueda los lista
 * planos (cada fila dice de qué familia es).
 */

import type { ReactNode } from 'react';
import type { DrawerFamilySummary } from '@granete/domain';
import { StatusChip } from './DrawerFamiliesView';

export interface DrawerFamilyGroup {
  readonly family: DrawerFamilySummary;
  /** Juegos de la familia que pasan el filtro de la lista. */
  readonly kits: number;
  /** Insertos de la familia que pasan el filtro de la lista. */
  readonly inserts: number;
}

export function DrawerFamilyGroups({
  groups,
  onOpenFamily,
}: {
  readonly groups: readonly DrawerFamilyGroup[];
  readonly onOpenFamily: (agregadoId: string) => void;
}): ReactNode {
  if (groups.length === 0) return null;
  return (
    <section className="drawer-family-groups" aria-labelledby="drawer-family-groups-title" data-testid="drawer-family-groups">
      <h3 id="drawer-family-groups-title" className="drawer-family-groups__title">
        Familias de cajón
      </h3>
      <ul className="drawer-family-groups__list">
        {groups.map(({ family, kits, inserts }) => {
          return (
            <li
              key={family.agregadoId}
              className="entity-card card-open-host drawer-family-groups__card"
              data-testid={`drawer-family-group-${family.code}`}
            >
              <h4 className="drawer-family-groups__name">
                <button
                  type="button"
                  className="card-open drawer-family__open"
                  onClick={() => onOpenFamily(family.agregadoId)}
                  aria-label={`Ver la familia ${family.name}`}
                >
                  {family.name}
                </button>
              </h4>
              <p className="drawer-family__meta">{[family.brand, family.line].filter(Boolean).join(' · ') || family.code}</p>
              <p className="drawer-family__counts">
                {kits} {kits === 1 ? 'juego' : 'juegos'} · {inserts} {inserts === 1 ? 'inserto' : 'insertos'} ·{' '}
                {family.heights.map((h) => h.label).join(' / ') || 'sin alturas'}
              </p>
              <StatusChip family={family} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}
