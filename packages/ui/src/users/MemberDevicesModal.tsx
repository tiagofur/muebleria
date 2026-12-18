import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Smartphone } from 'lucide-react';
import { GraneteApiError, type GraneteApiClient, type MembershipDeviceView } from '@granete/storage';
import { Modal } from '../common';
import { deviceLifecycleDetail, deviceStatusLabel, formatDeviceDate } from '../settings/deviceStatus';

/** #1830 M3: an organization admin sees a member's SketchUp devices and
 * revokes one behind an organization_admin step-up. Revoking cuts the device
 * secret, not just a session: SketchUp must be paired again. The server
 * decides `revocable` (never a platform admin's device nor one that also
 * serves another organization) — the UI only reflects it. */

export interface MemberDevicesTarget {
  readonly membership_id: string;
  readonly label: string;
}

export interface MemberDevicesModalProps {
  readonly api: GraneteApiClient;
  readonly token: string;
  readonly member: MemberDevicesTarget | null;
  readonly runStepUp: <T>(actionLabel: string, action: (idempotencyKey: string) => Promise<T>) => Promise<T | null>;
  readonly onClose: () => void;
  readonly onRevoked: (deviceName: string) => void;
}

function revokeErrorMessage(error: unknown): string {
  if (error instanceof GraneteApiError) {
    if (error.status === 403) {
      return 'Este dispositivo también da acceso a otra organización o es de un administrador de la plataforma: solo la persona puede desvincularlo desde su perfil.';
    }
    if (error.status === 404) return 'El dispositivo ya no está disponible. Actualizá la lista.';
  }
  return 'No se pudo revocar el dispositivo. Revisá tu conexión e intentá de nuevo.';
}

export function MemberDevicesModal({ api, token, member, runStepUp, onClose, onRevoked }: MemberDevicesModalProps): ReactNode {
  const membershipId = member?.membership_id ?? null;
  const [devices, setDevices] = useState<readonly MembershipDeviceView[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<MembershipDeviceView | null>(null);
  const [reason, setReason] = useState('');
  const [revoking, setRevoking] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);

  const load = useCallback((signal?: AbortSignal) => {
    if (!membershipId) return;
    setLoadError(null);
    api.listMembershipDevices(token, membershipId, signal)
      .then((directory) => { if (!signal?.aborted) setDevices(directory.devices); })
      .catch(() => { if (!signal?.aborted) setLoadError('No se pudieron cargar los dispositivos. Reintentá en unos segundos.'); });
  }, [api, token, membershipId]);

  // Keyed by membership + token: a late response for another member or
  // session is dropped by the abort, never rendered here.
  useEffect(() => {
    setDevices(null);
    setConfirming(null);
    setRevokeError(null);
    if (!membershipId) return undefined;
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [membershipId, load]);

  const confirmRevoke = async () => {
    if (!membershipId || !confirming || !reason.trim()) return;
    setRevoking(true);
    setRevokeError(null);
    try {
      const result = await runStepUp('revocar el dispositivo de SketchUp', (key) =>
        api.revokeMembershipDevice(token, membershipId, confirming.id, { reason: reason.trim() }, key));
      if (result) {
        onRevoked(confirming.display_name);
        setConfirming(null);
        setReason('');
        load();
      }
    } catch (error) {
      setRevokeError(revokeErrorMessage(error));
    } finally {
      setRevoking(false);
    }
  };

  return (
    <Modal open={member !== null} onClose={onClose} title={member ? `Dispositivos de ${member.label}` : 'Dispositivos'} size="sm">
      <div className="users-modal-stack">
        {confirming ? (
          <>
            <p className="users-modal-copy">
              Vas a revocar <strong>{confirming.display_name}</strong>. SketchUp deja de funcionar en ese equipo hasta que la
              persona lo vincule de nuevo con un código. Indicá el motivo.
            </p>
            <div>
              <label className="label" htmlFor="revoke-device-reason">Motivo *</label>
              <textarea id="revoke-device-reason" className="input" required value={reason} onChange={(event) => setReason(event.target.value)} />
            </div>
            {revokeError ? <p role="alert" className="users-modal-copy">{revokeError}</p> : null}
            <div className="users-modal-actions users-modal-actions--flush">
              <button type="button" className="btn btn--secondary" onClick={() => { setConfirming(null); setRevokeError(null); }} disabled={revoking}>Volver</button>
              <button type="button" className="btn btn--primary" disabled={!reason.trim() || revoking} onClick={() => void confirmRevoke()}>
                {revoking ? 'Revocando…' : 'Revocar dispositivo'}
              </button>
            </div>
          </>
        ) : loadError ? (
          <>
            <p role="alert" className="users-modal-copy">{loadError}</p>
            <div className="users-modal-actions users-modal-actions--flush">
              <button type="button" className="btn btn--secondary" onClick={() => load()}>Reintentar</button>
            </div>
          </>
        ) : devices === null ? (
          <p role="status" className="users-modal-copy">Cargando dispositivos…</p>
        ) : devices.length === 0 ? (
          <p className="users-modal-copy">Esta persona no vinculó ningún equipo de SketchUp.</p>
        ) : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }} aria-label="Dispositivos de SketchUp">
            {devices.map((device) => {
              const statusLabel = deviceStatusLabel(device);
              return (
                <li key={device.id} style={{ padding: 12, border: '1px solid var(--border-subtle)', borderRadius: 4, display: 'flex', alignItems: 'center', gap: 12, opacity: device.status === 'active' ? 1 : 0.7 }}>
                  <Smartphone size={18} color={device.status === 'active' ? 'var(--brand-600)' : 'var(--text-muted)'} aria-hidden />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 500 }}>
                      {device.display_name}
                      {statusLabel ? <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}> · {statusLabel}</span> : null}
                    </div>
                    <div className="users-modal-copy">
                      Vinculado {formatDeviceDate(device.created_at)} · última actividad {formatDeviceDate(device.last_seen_at)}
                    </div>
                    <div className="users-modal-copy">{deviceLifecycleDetail(device)}</div>
                    {device.status !== 'revoked' && !device.revocable ? (
                      <div className="users-modal-copy">Solo la persona puede desvincularlo desde su perfil.</div>
                    ) : null}
                  </div>
                  {device.status !== 'revoked' && device.revocable ? (
                    <button
                      type="button"
                      className="btn btn--secondary btn--small"
                      onClick={() => { setConfirming(device); setReason(''); setRevokeError(null); }}
                      aria-label={`Revocar ${device.display_name}`}
                    >
                      Revocar
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Modal>
  );
}
