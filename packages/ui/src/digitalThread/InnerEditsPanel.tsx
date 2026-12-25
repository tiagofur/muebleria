import type { ReactNode } from 'react';
import type { DesignInnerEdits, DesignWorkingCopyItem, FurnitureInstance } from '@granete/storage';
import { describeInnerEdits, hasInnerEdits, type InnerEditsCatalog } from './innerEditsSummary';
import './innerEdits.css';

/** Lo editado dentro de un mueble; nada cuando sigue a su definición. */
export function InnerEditsList({ edits, catalog }: {
  readonly edits: DesignInnerEdits | undefined;
  readonly catalog?: InnerEditsCatalog;
}): ReactNode {
  if (!hasInnerEdits(edits)) return null;
  return (
    <ul className="inner-edits-list">
      {describeInnerEdits(edits, catalog).map((line, index) => <li key={index}>{line}</li>)}
    </ul>
  );
}

/**
 * #1863 — qué muebles del borrador fueron editados por dentro en SketchUp.
 * Sólo lectura: se editan en SketchUp y ningún guardado de la web los borra.
 */
export function WorkingInnerEditsPanel({ items, instances, catalog }: {
  readonly items: ReadonlyArray<DesignWorkingCopyItem>;
  readonly instances?: ReadonlyArray<FurnitureInstance>;
  readonly catalog?: InnerEditsCatalog;
}): ReactNode {
  const edited = items.flatMap((item, index) => (hasInnerEdits(item.inner_edits) ? [{ item, index }] : []));
  if (edited.length === 0) return null;
  return (
    <section className="inner-edits-panel" aria-labelledby="inner-edits-title" data-testid="working-inner-edits">
      <h4 id="inner-edits-title">Muebles editados por dentro ({edited.length})</h4>
      <p>Sus piezas o herrajes se cambiaron en SketchUp y así van al despiece. Se editan desde SketchUp.</p>
      {edited.map(({ item, index }) => (
        <div key={item.id}>
          <strong>
            {instances?.find((instance) => instance.id === item.furniture_instance_id)?.display?.name?.trim()
              || `Mueble ${index + 1}`}
          </strong>
          <InnerEditsList edits={item.inner_edits} catalog={catalog} />
        </div>
      ))}
    </section>
  );
}
