/**
 * Status badge of a project (draft/quoted/accepted/produced, or its release).
 * Extracted from ProjectsScreen.tsx (F058a).
 */

import type { ReactNode } from 'react';
import { projectBadge } from '../helpers/projectDraftTransforms';

export function StatusBadge({
  project,
}: {
  readonly project: Parameters<typeof projectBadge>[0];
}): ReactNode {
  const badge = projectBadge(project);
  return (
    <span className={`status-badge ${badge.className}`}>
      <span className="status-badge__dot" aria-hidden>
        ●
      </span>
      {badge.label}
    </span>
  );
}
