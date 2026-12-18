import type { AuthDeviceView } from '@granete/storage';

/** #1830 M3: copy for a SketchUp device's lifecycle. The server owns the
 * status and the idle expiry (auth.DeviceIdleTTL); the UI only words them. */

export function formatDeviceDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('es-AR', { day: '2-digit', month: 'short', year: 'numeric' });
}

const REVOKE_REASONS: Readonly<Record<string, string>> = {
  owner_revoked: 'desde el perfil de la persona',
  session_revoked: 'al cerrar su sesión de SketchUp',
  membership_left: 'al dejar la organización',
};

/** Short state label shown next to the device name. */
export function deviceStatusLabel(device: Pick<AuthDeviceView, 'status'>): string | null {
  if (device.status === 'revoked') return 'revocado';
  if (device.status === 'expired') return 'vencido por inactividad';
  return null;
}

/** One line under the device name: why it ended, or when it will expire. */
export function deviceLifecycleDetail(device: Pick<AuthDeviceView, 'status' | 'revoked_at' | 'revoke_reason' | 'expires_at'>): string {
  if (device.status === 'revoked') {
    const reason = device.revoke_reason ? REVOKE_REASONS[device.revoke_reason] ?? `motivo: ${device.revoke_reason}` : null;
    return `Revocado el ${formatDeviceDate(device.revoked_at)}${reason ? ` · ${reason}` : ''}`;
  }
  if (device.status === 'expired') {
    return 'Pasó 90 días sin usarse: hay que vincularlo de nuevo desde SketchUp.';
  }
  return `Vence por inactividad el ${formatDeviceDate(device.expires_at)} si no se usa antes.`;
}
