import { describe, expect, it } from 'vitest';
import type { ProjectStatus } from '@granete/domain';
import {
  aggregatePortfolioByOwner,
  countActiveMaterials,
  countMonthlyUnpriced,
  countActiveProjects,
  countModules,
  formatDashboardMoney,
  selectRecentProjects,
  shouldShowGettingStarted,
  sumMonthlyQuotedTotal,
} from './dashboardHelpers';

function project(
  id: string,
  status: ProjectStatus,
  updatedAt: string,
  ownerUserId?: string,
): {
  id: string;
  status: ProjectStatus;
  updatedAt: string;
  ownerUserId?: string;
} {
  return { id, status, updatedAt, ownerUserId };
}

describe('dashboardHelpers (F023)', () => {
  it('countActiveProjects counts draft + quoted only', () => {
    const projects = [
      project('a', 'draft', '2026-07-01T00:00:00.000Z'),
      project('b', 'quoted', '2026-07-02T00:00:00.000Z'),
      project('c', 'accepted', '2026-07-03T00:00:00.000Z'),
      project('d', 'draft', '2026-07-04T00:00:00.000Z'),
    ];
    expect(countActiveProjects(projects)).toBe(3);
    expect(countActiveProjects([])).toBe(0);
  });

  it('countActiveMaterials counts active flags', () => {
    expect(
      countActiveMaterials([
        { active: true },
        { active: false },
        { active: true },
      ]),
    ).toBe(2);
    expect(countActiveMaterials([])).toBe(0);
  });

  it('countModules returns length', () => {
    expect(countModules([1, 2, 3])).toBe(3);
    expect(countModules([])).toBe(0);
  });

  it('shouldShowGettingStarted only when no modules and no projects', () => {
    expect(
      shouldShowGettingStarted({ modulesCount: 0, projectsCount: 0 }),
    ).toBe(true);
    expect(
      shouldShowGettingStarted({ modulesCount: 1, projectsCount: 0 }),
    ).toBe(false);
    expect(
      shouldShowGettingStarted({ modulesCount: 0, projectsCount: 2 }),
    ).toBe(false);
  });

  it('selectRecentProjects sorts by updatedAt desc and limits', () => {
    const projects = [
      project('old', 'draft', '2026-01-01T00:00:00.000Z'),
      project('mid', 'quoted', '2026-06-15T12:00:00.000Z'),
      project('new', 'accepted', '2026-07-10T08:00:00.000Z'),
      project('newer', 'draft', '2026-07-12T18:00:00.000Z'),
    ];
    const top2 = selectRecentProjects(projects, 2);
    expect(top2.map((p) => p.id)).toEqual(['newer', 'new']);

    const top5 = selectRecentProjects(projects, 5);
    expect(top5).toHaveLength(4);
    expect(top5.map((p) => p.id)).toEqual(['newer', 'new', 'mid', 'old']);

    expect(selectRecentProjects([], 5)).toEqual([]);
  });

  it('selectRecentProjects defaults limit to 5', () => {
    const many = Array.from({ length: 8 }, (_, i) =>
      project(`p${i}`, 'draft', `2026-07-${String(i + 1).padStart(2, '0')}T00:00:00.000Z`),
    );
    expect(selectRecentProjects(many)).toHaveLength(5);
    expect(selectRecentProjects(many).map((p) => p.id)).toEqual([
      'p7',
      'p6',
      'p5',
      'p4',
      'p3',
    ]);
  });

  it('sumMonthlyQuotedTotal sums quoted/accepted in current calendar month', () => {
    const now = new Date('2026-07-15T12:00:00.000Z');
    const projects = [
      project('q1', 'quoted', '2026-07-01T00:00:00.000Z'),
      project('q2', 'accepted', '2026-07-10T00:00:00.000Z'),
      project('q3', 'quoted', '2026-06-28T00:00:00.000Z'), // previous month
      project('d1', 'draft', '2026-07-05T00:00:00.000Z'), // draft ignored
      project('q4', 'quoted', '2026-07-12T00:00:00.000Z'), // null estimate
    ];
    const estimates = {
      q1: 100,
      q2: 250.5,
      q3: 999,
      d1: 50,
      q4: null as number | null,
    };
    expect(sumMonthlyQuotedTotal(projects, estimates, now)).toBe(350.5);
    // #1884: q4 belongs to the month and has no price; the rest do or don't count.
    expect(countMonthlyUnpriced(projects, estimates, now)).toBe(1);
  });

  it('formatDashboardMoney uses locale grouping, 2 decimals, and MXN', () => {
    expect(formatDashboardMoney(202.5)).toBe('$202.50 MXN');
    expect(formatDashboardMoney(1250.5)).toBe('$1,250.50 MXN');
    expect(formatDashboardMoney(0)).toBe('$0.00 MXN');
  });

  it('aggregatePortfolioByOwner groups by owner with name and role (F037)', () => {
    const now = new Date('2026-07-15T12:00:00.000Z');
    const projects = [
      project('p1', 'quoted', '2026-07-01T00:00:00.000Z', 'v1'),
      project('p2', 'accepted', '2026-07-10T00:00:00.000Z', 'v1'),
      project('p3', 'draft', '2026-07-05T00:00:00.000Z', 'v2'),
      project('p4', 'quoted', '2026-07-08T00:00:00.000Z', 'g1'),
    ];
    const estimates = { p1: 100, p2: 200, p3: 50, p4: 300 };
    const owners = [
      { id: 'v1', name: 'Ana Vendedora', role: 'vendedor' },
      { id: 'v2', name: 'Luis Vendedor', role: 'vendedor' },
      { id: 'g1', name: 'María Gerente', role: 'gerente_ventas' },
    ];
    const rows = aggregatePortfolioByOwner(
      projects,
      estimates,
      owners,
      (role) =>
        role === 'gerente_ventas'
          ? 'Gerente de ventas'
          : role === 'vendedor'
            ? 'Vendedor'
            : role ?? '—',
      now,
    );
    expect(rows).toHaveLength(3);
    // sorted by monthly total desc: g1 300, v1 300, v2 0 — tie g1 vs v1 by name
    const g1 = rows.find((r) => r.ownerUserId === 'g1')!;
    expect(g1.ownerName).toBe('María Gerente');
    expect(g1.ownerRoleLabel).toBe('Gerente de ventas');
    expect(g1.monthlyQuotedTotal).toBe(300);
    const v1 = rows.find((r) => r.ownerUserId === 'v1')!;
    expect(v1.monthlyQuotedTotal).toBe(300);
    expect(v1.activeProjects).toBe(1); // quoted only among active
    const v2 = rows.find((r) => r.ownerUserId === 'v2')!;
    expect(v2.activeProjects).toBe(1);
    expect(v2.monthlyQuotedTotal).toBe(0);
  });
});
