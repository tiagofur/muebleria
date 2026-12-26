/**
 * @vitest-environment jsdom
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { compareRoleScenario } from '@granete/domain';
import { createSeedWorkspace } from '@granete/storage/seed';

import { QuoteScenarioCompare } from './QuoteScenarioCompare';

const { catalog, projects } = createSeedWorkspace();
const group = catalog.optionGroups.find((g) => g.code === 'INTERIOR')!;
const choiceB = group.optionIds[0]!;
const project = projects.find((p) => compareRoleScenario(p, catalog, group.code, choiceB).ok)!;
const compared = compareRoleScenario(project, catalog, group.code, choiceB);
const saleA = compared.ok ? compared.saleA : NaN;

function compareWith(serverSalePrice: number | null | undefined) {
  render(
    <QuoteScenarioCompare
      project={project}
      catalog={catalog}
      optionGroups={[group]}
      canApply
      currency="MXN"
      serverSalePrice={serverSalePrice}
      onApplyB={vi.fn()}
      onExportScenarioPdf={vi.fn()}
    />,
  );
  fireEvent.change(screen.getByTestId('scenario-choice-b'), { target: { value: choiceB } });
}

describe('QuoteScenarioCompare against the server price (#1884)', () => {
  afterEach(cleanup);

  it.each([
    ['the server price is the same', saleA],
    ['there is no server price to check', undefined],
  ])('compares when %s', (_, price) => {
    compareWith(price);
    expect(screen.getByTestId('scenario-results')).toBeTruthy();
    expect(screen.getByTestId('scenario-export-pdf')).toBeTruthy();
  });

  it.each([
    ['differs', saleA + 50],
    ['is missing', null],
  ])('shows no totals and no PDF when the server price %s', (_, price) => {
    compareWith(price);
    expect(screen.getByTestId('scenario-error').textContent).toContain('No se puede comparar');
    expect(screen.queryByTestId('scenario-results')).toBeNull();
    expect(screen.queryByTestId('scenario-export-pdf')).toBeNull();
  });
});
