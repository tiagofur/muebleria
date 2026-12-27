/** Human labels for the configured machine output, shared by Ajustes and Ingeniería. */

export function machineOutputProfileHumanLabel(profileId: string, family: string): string {
  if (profileId === 'ptx-generic') return 'PTX (dialecto Granete)';
  if (profileId.startsWith('ptx-cadmatic-')) return `PTX · CADmatic ${profileId.slice(-1)}`;
  if (profileId === 'saw-homag') return `SAW (HOMAG) · ${family.toUpperCase()}`;
  if (profileId === 'mpr-woodwop') return 'MPR · woodWOP';
  if (profileId === 'kdt-flexdrill-1200') return 'KDT XML · Flexdrill 1200';
  return `${profileId} (${family})`;
}

/**
 * #1818: where a machine-pinned cutting parameter comes from, e.g.
 * «HOLZMA (HOMAG) HPP 250 · PTX · CADmatic 4». `profileLabel` is the
 * resolver's `<profileId>@<revision>`.
 */
export function machineOutputOriginLabel(
  machineLabel: string,
  profileLabel: string,
  family: string,
): string {
  const profileId = profileLabel.split('@')[0] ?? profileLabel;
  return `${machineLabel} · ${machineOutputProfileHumanLabel(profileId, family)}`;
}
