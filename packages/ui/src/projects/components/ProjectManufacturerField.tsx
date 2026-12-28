/**
 * #453 — which factory manufactures a store's project. A workshop that
 * manufactures its own work passes no loader and sees nothing. With one factory
 * the server takes it; with several the person chooses.
 */
import { useEffect, useState, type ReactNode } from 'react';
import type { Manufacturer } from '@granete/storage';

export type LoadManufacturers = () => Promise<readonly Manufacturer[]>;

export interface ManufacturerChoice {
  /** Factories to choose from, or null while unknown: the server decides. */
  readonly options: readonly Manufacturer[] | null;
  readonly value: string;
  readonly setValue: (id: string) => void;
  /** Why the project cannot be created yet, or null. */
  readonly problem: string | null;
}

/** Reads the factories each time the form opens: relationships change. */
export function useManufacturerChoice(
  open: boolean,
  initialValue: string,
  load?: LoadManufacturers,
): ManufacturerChoice {
  const [options, setOptions] = useState<readonly Manufacturer[] | null>(null);
  const [picked, setPicked] = useState('');

  useEffect(() => {
    if (!open || !load) {
      setOptions(null);
      return undefined;
    }
    let current = true;
    setOptions(null);
    setPicked(initialValue);
    load().then(
      (items) => {
        if (current) setOptions(items);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [open, load, initialValue]);

  const only = options?.length === 1 ? options[0]?.id : undefined;
  const value = only ?? (options?.some((o) => o.id === picked) ? picked : '');
  let problem: string | null = null;
  if (options?.length === 0) {
    problem =
      'Tu tienda no tiene una fábrica vinculada. Pedile a la administración que la vincule antes de cotizar.';
  } else if (options && !value) {
    problem = 'Elegí qué fábrica va a fabricar la obra.';
  }
  return { options, value, setValue: setPicked, problem };
}

export function ProjectManufacturerField({
  id,
  choice,
}: {
  readonly id: string;
  readonly choice: ManufacturerChoice;
}): ReactNode {
  if (!choice.options) return null;
  if (choice.options.length < 2) {
    return (
      <div className="catalog-form__field">
        <span className="catalog-form__label-text">Fábrica</span>
        <p className="catalog-form__readonly" data-testid="project-manufacturer-only">
          {choice.options[0]?.name ?? choice.problem}
        </p>
      </div>
    );
  }
  return (
    <div className="catalog-form__field">
      <label htmlFor={id}>Fábrica</label>
      <select
        id={id}
        value={choice.value}
        onChange={(e) => choice.setValue(e.target.value)}
        required
        data-testid="project-manufacturer-select"
      >
        <option value="">Elegí una fábrica…</option>
        {choice.options.map((factory) => (
          <option key={factory.id} value={factory.id}>
            {factory.name}
          </option>
        ))}
      </select>
    </div>
  );
}
