/**
 * ConstructionSettingsSection tests (#875).
 * @vitest-environment jsdom
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState, type ReactNode } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConstructionSettingsSection } from './ConstructionSettingsSection';
import {
  DEFAULT_FACTORY_CONSTRUCTION_POLICY,
  DEFAULT_HINGE_DEMAND_POLICY,
  type FactoryConstructionPolicy,
} from '@granete/domain';
import type { LibraryReleaseSummary, LibraryOverlayConflictDetail } from '@granete/storage';

afterEach(() => cleanup());

describe('ConstructionSettingsSection (#875)', () => {
  it('renders default factory policy with Granete Standard provenance badges', () => {
    const onChange = vi.fn();
    render(
      <ConstructionSettingsSection
        policy={DEFAULT_FACTORY_CONSTRUCTION_POLICY}
        activeOverlay={null}
        onChange={onChange}
      />,
    );

    expect(screen.getByTestId('settings-section-construction')).toBeTruthy();
    expect(screen.getByTestId('overlay-active-badge').textContent).toContain('Estándar Granete (Heredado)');
    expect(screen.getByTestId('floor-provenance-badge').textContent).toBe('Estándar');
    expect(screen.getByTestId('top-provenance-badge').textContent).toBe('Estándar');
    expect(screen.getByTestId('shelf-provenance-badge').textContent).toBe('Estándar');
    expect(screen.getByTestId('back-provenance-badge').textContent).toBe('Estándar');

    // No restore button when already standard
    expect(screen.queryByTestId('restore-floor-inheritance')).toBeNull();
  });

  it('allows changing floor joinery system and stations count', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <ConstructionSettingsSection
        policy={DEFAULT_FACTORY_CONSTRUCTION_POLICY}
        activeOverlay={null}
        onChange={onChange}
      />,
    );

    const systemSelect = screen.getByTestId('floor-system-select');
    await user.selectOptions(systemSelect, 'screw-only');

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        floorToSide: expect.objectContaining({
          systemId: 'screw-only',
          provenance: 'factory',
        }),
      }),
    );
  });

  it('switches a family to spacing mode, edits the max spacing and previews the derived count (#1065)', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { rerender } = render(
      <ConstructionSettingsSection
        policy={DEFAULT_FACTORY_CONSTRUCTION_POLICY}
        activeOverlay={null}
        onChange={onChange}
      />,
    );

    await user.selectOptions(screen.getByTestId('floor-pattern-select'), 'spacing');

    const switchCall = onChange.mock.calls[0]![0] as FactoryConstructionPolicy;
    expect(switchCall.floorToSide.maxSpacingMm).toBe(250);
    expect(switchCall.floorToSide.stationsCount).toBe(0);

    rerender(
      <ConstructionSettingsSection
        policy={switchCall}
        activeOverlay={null}
        onChange={onChange}
      />,
    );

    const spacingInput = screen.getByTestId('floor-max-spacing-input') as HTMLInputElement;
    expect(spacingInput.value).toBe('250');
    // 490mm útiles − márgenes 50/50 = 390 → floor(390/250)+1 = 2 estaciones.
    expect(screen.getByTestId('floor-derived-count').textContent).toContain('2 estaciones');

    fireEvent.change(spacingInput, { target: { value: '120' } });
    const editCall = onChange.mock.calls[onChange.mock.calls.length - 1]![0] as FactoryConstructionPolicy;
    expect(editCall.floorToSide.maxSpacingMm).toBe(120);

    rerender(
      <ConstructionSettingsSection
        policy={editCall}
        activeOverlay={null}
        onChange={onChange}
      />,
    );
    // floor(390/120)+1 = 4.
    expect(screen.getByTestId('floor-derived-count').textContent).toContain('4 estaciones');
  });

  it('renders restore inheritance button when customized and triggers restore', async () => {
    const user = userEvent.setup();
    const customizedPolicy: FactoryConstructionPolicy = {
      ...DEFAULT_FACTORY_CONSTRUCTION_POLICY,
      floorToSide: {
        ...DEFAULT_FACTORY_CONSTRUCTION_POLICY.floorToSide,
        systemId: 'screw-only',
        stationsCount: 4,
        provenance: 'factory',
      },
    };

    const onChange = vi.fn();
    render(
      <ConstructionSettingsSection
        policy={customizedPolicy}
        activeOverlay={{
          id: '11111111-1111-1111-1111-111111111111',
          organizationId: '22222222-2222-2222-2222-222222222222',
          libraryId: '00000000-0000-0000-0000-000000000001',
          baseReleaseId: '33333333-3333-3333-3333-333333333333',
          status: 'active',
          overrides: {},
          customResourceIds: [],
          version: 1,
          createdAt: '2026-09-30T12:00:00Z',
          updatedAt: '2026-09-30T12:00:00Z',
        }}
        onChange={onChange}
      />,
    );

    expect(screen.getByTestId('floor-provenance-badge').textContent).toBe('Fábrica');
    const restoreBtn = screen.getByTestId('restore-floor-inheritance');
    expect(restoreBtn).toBeTruthy();

    await user.click(restoreBtn);

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        floorToSide: expect.objectContaining({
          provenance: 'library',
        }),
      }),
    );
  });

  it('displays validation alert when policy values violate constraints', () => {
    const invalidPolicy: FactoryConstructionPolicy = {
      ...DEFAULT_FACTORY_CONSTRUCTION_POLICY,
      floorToSide: {
        ...DEFAULT_FACTORY_CONSTRUCTION_POLICY.floorToSide,
        stationsCount: 0, // Invalid: < 1
        startMarginMm: 5, // Invalid: < 10
      },
    };

    render(
      <ConstructionSettingsSection
        policy={invalidPolicy}
        activeOverlay={null}
        onChange={vi.fn()}
      />,
    );

    const alert = screen.getByTestId('construction-validation-alert');
    expect(alert).toBeTruthy();
    expect(alert.textContent).toContain('floorToSide: stationsCount');
    expect(alert.textContent).toContain('floorToSide: startMarginMm');
  });

  it('renders upstream update banner when hasUpstreamUpdate is true and triggers onRebase (#944)', async () => {
    const user = userEvent.setup();
    const onRebase = vi.fn();
    const mockLatest: LibraryReleaseSummary = {
      id: 'rel-2',
      libraryId: 'lib-std',
      version: '1.2.0',
      schemaVersion: 1,
      status: 'published',
      changelog: 'Nuevos ensambles reforzados',
      publishedAt: '2026-09-30T10:00:00Z',
      createdAt: '2026-09-30T10:00:00Z',
      updatedAt: '2026-09-30T10:00:00Z',
    };

    render(
      <ConstructionSettingsSection
        policy={DEFAULT_FACTORY_CONSTRUCTION_POLICY}
        activeOverlay={{
          id: 'overlay-1',
          organizationId: 'org-1',
          libraryId: 'lib-std',
          baseReleaseId: 'rel-1',
          status: 'active',
          overrides: {},
          customResourceIds: [],
          version: 1,
          createdAt: '2026-09-01T00:00:00Z',
          updatedAt: '2026-09-01T00:00:00Z',
        }}
        hasUpstreamUpdate={true}
        latestRelease={mockLatest}
        onRebase={onRebase}
        onChange={vi.fn()}
      />,
    );

    const banner = screen.getByTestId('upstream-update-banner');
    expect(banner).toBeTruthy();
    expect(banner.textContent).toContain('Granete Estándar v1.2.0');
    expect(banner.textContent).toContain('Nuevos ensambles reforzados');

    const rebaseBtn = screen.getByTestId('rebase-library-btn');
    await user.click(rebaseBtn);
    expect(onRebase).toHaveBeenCalledWith('rel-2');
  });

  it('renders conflict resolution panel and triggers keep_custom or adopt_upstream (#944)', async () => {
    const user = userEvent.setup();
    const onResolveConflict = vi.fn();
    const mockConflict: LibraryOverlayConflictDetail = {
      id: 'conflict-xyz',
      overlayId: 'overlay-1',
      organizationId: 'org-1',
      oldBaseReleaseId: 'rel-1',
      newBaseReleaseId: 'rel-2',
      conflictType: 'same_field',
      path: 'joint.floorToSide.systemId',
      oldBaseValue: 'minifix-dowel',
      newBaseValue: 'dowel-only',
      customValue: 'screw-only',
      status: 'pending',
      resolutionAction: null,
      resolvedValue: null,
      resolvedBy: null,
      resolvedAt: null,
      createdAt: '2026-09-30T12:00:00Z',
    };

    render(
      <ConstructionSettingsSection
        policy={DEFAULT_FACTORY_CONSTRUCTION_POLICY}
        activeOverlay={{
          id: 'overlay-1',
          organizationId: 'org-1',
          libraryId: 'lib-std',
          baseReleaseId: 'rel-1',
          status: 'rebase_conflict',
          overrides: {},
          customResourceIds: [],
          version: 1,
          createdAt: '2026-09-01T00:00:00Z',
          updatedAt: '2026-09-01T00:00:00Z',
        }}
        conflicts={[mockConflict]}
        onResolveConflict={onResolveConflict}
        onChange={vi.fn()}
      />,
    );

    const panel = screen.getByTestId('rebase-conflicts-panel');
    expect(panel).toBeTruthy();
    expect(panel.textContent).toContain('joint.floorToSide.systemId');
    expect(panel.textContent).toContain('screw-only');
    expect(panel.textContent).toContain('dowel-only');

    const keepBtn = screen.getByTestId('btn-resolve-keep-conflict-xyz');
    await user.click(keepBtn);
    expect(onResolveConflict).toHaveBeenCalledWith('conflict-xyz', 'keep_custom');

    const adoptBtn = screen.getByTestId('btn-resolve-adopt-conflict-xyz');
    await user.click(adoptBtn);
    expect(onResolveConflict).toHaveBeenCalledWith('conflict-xyz', 'adopt_upstream');
  });

  it('renders releases history list with active badge and version switch buttons (#944)', async () => {
    const user = userEvent.setup();
    const onRebase = vi.fn();
    const releases: LibraryReleaseSummary[] = [
      {
        id: 'rel-2',
        libraryId: 'lib-std',
        version: '1.2.0',
        schemaVersion: 1,
        status: 'published',
        changelog: 'Versión actual',
        publishedAt: '2026-09-30T10:00:00Z',
        createdAt: '2026-09-30T10:00:00Z',
        updatedAt: '2026-09-30T10:00:00Z',
      },
      {
        id: 'rel-1',
        libraryId: 'lib-std',
        version: '1.1.0',
        schemaVersion: 1,
        status: 'published',
        changelog: 'Versión anterior',
        publishedAt: '2026-09-15T10:00:00Z',
        createdAt: '2026-09-15T10:00:00Z',
        updatedAt: '2026-09-15T10:00:00Z',
      },
    ];

    render(
      <ConstructionSettingsSection
        policy={DEFAULT_FACTORY_CONSTRUCTION_POLICY}
        activeOverlay={{
          id: 'overlay-1',
          organizationId: 'org-1',
          libraryId: 'lib-std',
          baseReleaseId: 'rel-1',
          status: 'active',
          overrides: {},
          customResourceIds: [],
          version: 1,
          createdAt: '2026-09-01T00:00:00Z',
          updatedAt: '2026-09-01T00:00:00Z',
        }}
        releases={releases}
        latestRelease={releases[0]}
        onRebase={onRebase}
        onChange={vi.fn()}
      />,
    );

    const historySection = screen.getByTestId('library-releases-history');
    expect(historySection).toBeTruthy();
    expect(historySection.textContent).toContain('v1.2.0');
    expect(historySection.textContent).toContain('v1.1.0');
    expect(screen.getByTestId('badge-active-1.1.0')).toBeTruthy();

    const switchBtn = screen.getByTestId('rebase-to-1.2.0-btn');
    await user.click(switchBtn);
    expect(onRebase).toHaveBeenCalledWith('rel-2');
  });
});

describe('ConstructionSettingsSection — Bisagras por altura (#1699)', () => {
  it('la familia hereda (Estándar) sin doorHingeDemand y la tabla sugerida la declara', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <ConstructionSettingsSection
        policy={DEFAULT_FACTORY_CONSTRUCTION_POLICY}
        activeOverlay={null}
        onChange={onChange}
        onSaveDraft={vi.fn()}
        onActivateDraft={vi.fn()}
      />,
    );

    expect(screen.getByTestId('hinge-demand-provenance-badge').textContent).toBe('Estándar');
    expect(screen.queryByTestId('restore-hinge-demand-inheritance')).toBeNull();

    await user.click(screen.getByTestId('construction-hinge-band-suggest'));
    const call = onChange.mock.calls[0]![0] as FactoryConstructionPolicy;
    expect(call.doorHingeDemand?.bands).toEqual(DEFAULT_HINGE_DEMAND_POLICY.bands);
    // Tri-state del recargo: vacío = hereda — la clave no viaja.
    expect(call.doorHingeDemand?.widthSurgeOverMm).toBeUndefined();
  });

  it('edita bandas y recargo; el badge pasa a Fábrica y «Restaurar herencia» borra la familia', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { rerender } = render(
      <ConstructionSettingsSection
        policy={DEFAULT_FACTORY_CONSTRUCTION_POLICY}
        activeOverlay={null}
        onChange={onChange}
      />,
    );

    await user.click(screen.getByTestId('construction-hinge-band-add'));
    await user.type(screen.getByTestId('construction-hinge-band-0-height'), '2200');
    await user.clear(screen.getByTestId('construction-hinge-band-0-hinges'));
    await user.type(screen.getByTestId('construction-hinge-band-0-hinges'), '3');
    await user.type(screen.getByTestId('construction-hinge-width-surge'), '600');

    const lastCall = onChange.mock.calls[onChange.mock.calls.length - 1]![0] as FactoryConstructionPolicy;
    expect(lastCall.doorHingeDemand).toEqual({
      bands: [{ upToHeightMm: 2200, hinges: 3 }],
      widthSurgeOverMm: 600,
    });

    rerender(
      <ConstructionSettingsSection
        policy={lastCall}
        activeOverlay={null}
        onChange={onChange}
      />,
    );
    expect(screen.getByTestId('hinge-demand-provenance-badge').textContent).toBe('Fábrica');

    await user.click(screen.getByTestId('restore-hinge-demand-inheritance'));
    const restored = onChange.mock.calls[onChange.mock.calls.length - 1]![0] as FactoryConstructionPolicy;
    expect(restored.doorHingeDemand).toBeUndefined();
  });

  it('rechaza en línea bandas descendentes y cantidad fuera de 2..5; bloquea Guardar borrador', async () => {
    const user = userEvent.setup();
    const onSaveDraft = vi.fn();
    render(
      <ConstructionSettingsSection
        policy={DEFAULT_FACTORY_CONSTRUCTION_POLICY}
        activeOverlay={null}
        onChange={vi.fn()}
        onSaveDraft={onSaveDraft}
        onActivateDraft={vi.fn()}
      />,
    );

    await user.click(screen.getByTestId('construction-hinge-band-add'));
    await user.type(screen.getByTestId('construction-hinge-band-0-height'), '900');
    await user.clear(screen.getByTestId('construction-hinge-band-0-hinges'));
    await user.type(screen.getByTestId('construction-hinge-band-0-hinges'), '6');

    const issues = screen.getByTestId('construction-hinge-band-issues');
    expect(issues.textContent).toContain('entre 2 y 5');
    expect((screen.getByTestId('construction-save-draft-btn') as HTMLButtonElement).disabled).toBe(true);

    // Descendentes: segunda banda más baja que la primera.
    await user.clear(screen.getByTestId('construction-hinge-band-0-hinges'));
    await user.type(screen.getByTestId('construction-hinge-band-0-hinges'), '3');
    await user.click(screen.getByTestId('construction-hinge-band-add'));
    await user.type(screen.getByTestId('construction-hinge-band-1-height'), '400');
    await user.clear(screen.getByTestId('construction-hinge-band-1-hinges'));
    await user.type(screen.getByTestId('construction-hinge-band-1-hinges'), '2');
    expect(screen.getByTestId('construction-hinge-band-issues').textContent).toContain('ascender');

    await user.click(screen.getByTestId('construction-save-draft-btn'));
    expect(onSaveDraft).not.toHaveBeenCalled();
  });

  it('el optionRole guardado del servidor viaja intacto al editar bandas', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const withRole: FactoryConstructionPolicy = {
      ...DEFAULT_FACTORY_CONSTRUCTION_POLICY,
      doorHingeDemand: {
        optionRole: 'BISAGRA_PREMIUM',
        bands: [{ upToHeightMm: 2000, hinges: 4 }],
        widthSurgeOverMm: null,
      },
    };
    const { rerender } = render(
      <ConstructionSettingsSection policy={withRole} activeOverlay={null} onChange={onChange} />,
    );

    await user.clear(screen.getByTestId('construction-hinge-band-0-height'));
    await user.type(screen.getByTestId('construction-hinge-band-0-height'), '2100');

    const lastCall = onChange.mock.calls[onChange.mock.calls.length - 1]![0] as FactoryConstructionPolicy;
    expect(lastCall.doorHingeDemand?.optionRole).toBe('BISAGRA_PREMIUM');
    // El recargo desactivado (null → «0») no se pierde al editar.
    expect(lastCall.doorHingeDemand?.widthSurgeOverMm).toBe(0);
    rerender(<ConstructionSettingsSection policy={lastCall} activeOverlay={null} onChange={onChange} />);
    expect((screen.getByTestId('construction-hinge-width-surge') as HTMLInputElement).value).toBe('0');
  });
});

describe('ConstructionSettingsSection — resync con padre controlado (revisión B, #1699)', () => {
  /** Espeja el wiring real: cada onChange ACTUALIZA el policy del padre. */
  function ControlledHarness({ onChange }: { readonly onChange?: (p: FactoryConstructionPolicy) => void }): ReactNode {
    const [policy, setPolicy] = useState<FactoryConstructionPolicy>(DEFAULT_FACTORY_CONSTRUCTION_POLICY);
    return (
      <ConstructionSettingsSection
        policy={policy}
        activeOverlay={null}
        onChange={(next) => {
          setPolicy(next);
          onChange?.(next);
        }}
        onSaveDraft={vi.fn()}
        onActivateDraft={vi.fn()}
      />
    );
  }

  it('añadir banda deja el alto vacío y limpiar/reescribir no rebota a «0»', async () => {
    const user = userEvent.setup();
    render(<ControlledHarness />);

    await user.click(screen.getByTestId('construction-hinge-band-add'));
    const height = screen.getByTestId('construction-hinge-band-0-height') as HTMLInputElement;
    expect(height.value).toBe('');

    await user.type(height, '2200');
    expect((screen.getByTestId('construction-hinge-band-0-height') as HTMLInputElement).value).toBe('2200');

    // Backspace total + reescritura: el resync no pisa el tecleo.
    await user.type(height, '{backspace}'.repeat(4));
    expect((screen.getByTestId('construction-hinge-band-0-height') as HTMLInputElement).value).toBe('');
    await user.type(height, '900');
    expect((screen.getByTestId('construction-hinge-band-0-height') as HTMLInputElement).value).toBe('900');

    // Editar OTRA familia no reprime ni reescribe las filas de bisagras.
    await user.selectOptions(screen.getByTestId('floor-system-select'), 'screw-only');
    expect((screen.getByTestId('construction-hinge-band-0-height') as HTMLInputElement).value).toBe('900');
  });

  it('un resync externo (policy nuevo con la misma familia) re-deriva las filas', async () => {
    const { rerender } = render(
      <ConstructionSettingsSection
        policy={DEFAULT_FACTORY_CONSTRUCTION_POLICY}
        activeOverlay={null}
        onChange={vi.fn()}
      />,
    );
    const externa: FactoryConstructionPolicy = {
      ...DEFAULT_FACTORY_CONSTRUCTION_POLICY,
      doorHingeDemand: { bands: [{ upToHeightMm: 2000, hinges: 4 }], widthSurgeOverMm: 0 },
    };
    rerender(
      <ConstructionSettingsSection
        policy={externa}
        activeOverlay={null}
        onChange={vi.fn()}
      />,
    );
    expect((screen.getByTestId('construction-hinge-band-0-height') as HTMLInputElement).value).toBe('2000');
    expect((screen.getByTestId('construction-hinge-width-surge') as HTMLInputElement).value).toBe('0');
  });
});

describe('ConstructionSettingsSection — holgura de bisagras (#1714)', () => {
  function ControlledHarness({ onChange }: { readonly onChange: (p: FactoryConstructionPolicy) => void }): ReactNode {
    const [policy, setPolicy] = useState<FactoryConstructionPolicy>(DEFAULT_FACTORY_CONSTRUCTION_POLICY);
    return (
      <ConstructionSettingsSection
        policy={policy}
        activeOverlay={null}
        onChange={(next) => {
          setPolicy(next);
          onChange(next);
        }}
      />
    );
  }

  it('vacío hereda el estándar; escribir fija la decisión de fábrica; limpiar vuelve a heredar', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<ControlledHarness onChange={onChange} />);
    const input = screen.getByLabelText(/Holgura de bisagras/) as HTMLInputElement;
    expect(input.value).toBe('');
    expect(input.placeholder).toContain('40');

    await user.type(input, '25');
    expect(input.value).toBe('25');
    let last = onChange.mock.calls[onChange.mock.calls.length - 1]![0] as FactoryConstructionPolicy;
    expect(last.doorHingeAvoidClearanceMm).toBe(25);

    await user.clear(input);
    expect(input.value).toBe('');
    last = onChange.mock.calls[onChange.mock.calls.length - 1]![0] as FactoryConstructionPolicy;
    expect(last.doorHingeAvoidClearanceMm).toBeUndefined();
  });

  it('un valor fuera de 0..300 se avisa en línea', async () => {
    const user = userEvent.setup();
    render(<ControlledHarness onChange={vi.fn()} />);
    const input = screen.getByLabelText(/Holgura de bisagras/);
    await user.type(input, '400');
    expect(screen.getByTestId('construction-hinge-avoid-clearance-error').textContent).toContain('de 0 a 300 mm');
    // La validación de la sección también lo marca (bloquea guardar el borrador).
    expect(screen.getByTestId('construction-validation-alert').textContent).toContain('doorHingeAvoidClearanceMm');
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });

  it('«Restaurar todo» también devuelve la holgura al estándar', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<ControlledHarness onChange={onChange} />);
    await user.type(screen.getByLabelText(/Holgura de bisagras/), '0');
    expect((onChange.mock.calls.at(-1)![0] as FactoryConstructionPolicy).doorHingeAvoidClearanceMm).toBe(0);
    await user.click(screen.getByTestId('restore-all-construction-inheritance'));
    expect((onChange.mock.calls.at(-1)![0] as FactoryConstructionPolicy).doorHingeAvoidClearanceMm).toBeUndefined();
    expect((screen.getByLabelText(/Holgura de bisagras/) as HTMLInputElement).value).toBe('');
  });
});
