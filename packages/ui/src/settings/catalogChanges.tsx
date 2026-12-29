/**
 * Lo que comparten la fábrica y la tienda al hablar de una versión del
 * catálogo publicado (#454).
 */
import type { ReactNode } from 'react';
import { GraneteApiError, type CatalogPublicationArea, type CatalogPublicationChange } from '@granete/storage';

const AREA_LABELS: Record<CatalogPublicationArea, string> = {
  name: 'nombre',
  category: 'categoría',
  appearance: 'imagen o color',
  furniture_type: 'tipo de mueble',
  measures: 'medidas',
  base: 'base',
  parameters: 'parámetros',
  choices: 'opciones para elegir',
  thickness: 'espesor',
  manufacturing: 'fabricación',
};

export const areasLabel = (areas: readonly CatalogPublicationArea[]) => areas.map((area) => AREA_LABELS[area]).join(', ');

function changeLabel(change: CatalogPublicationChange): string {
  const areas = areasLabel(change.areas);
  switch (change.kind) {
    case 'product_added': return 'mueble nuevo';
    case 'product_removed': return 'ya no se ofrece';
    case 'product_changed': return `cambia: ${areas}`;
    case 'option_changed': return `cambia la opción: ${areas}`;
  }
}

export const furnitureCount = (count: number) => (count === 1 ? '1 mueble' : `${count} muebles`);
export const dateLabel = (iso: string | null) =>
  iso === null ? '' : new Date(iso).toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric' });

export function errorMessage(error: unknown): string {
  return error instanceof GraneteApiError ? error.payload.message : 'No se pudo completar. Revisá tu conexión y volvé a intentar.';
}

export function CatalogChanges({ changes }: { readonly changes: readonly CatalogPublicationChange[] }): ReactNode {
  return (
    <ul className="catalog-publication-form__changes">
      {changes.map((change) => (
        <li key={`${change.kind}:${change.id}`}>
          <strong>{change.name}</strong>, {changeLabel(change)}
          {change.breaking ? <> <span className="status-badge status-badge--warning">No es compatible con la anterior</span></> : null}
        </li>
      ))}
    </ul>
  );
}
