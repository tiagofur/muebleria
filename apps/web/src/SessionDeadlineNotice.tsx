/**
 * SessionDeadlineNotice — conecta la banda de fin de jornada (#460) con la
 * credencial web de esta pestaña. Invitado y soporte no tienen deadline web:
 * no muestra nada.
 */

import { useEffect, useState, type ReactNode } from 'react';
import { SessionDeadlineBanner } from '@granete/ui';

import { sessionDeadlineNoticeKey, sessionDeadlineStage } from './sessionDeadline';
import { absoluteSessionExpiresAtMs } from './webAuthRuntime';

const CHECK_INTERVAL_MS = 15_000;

export function SessionDeadlineNotice(): ReactNode {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);

  useEffect(() => {
    const tick = () => setNowMs(Date.now());
    const interval = setInterval(tick, CHECK_INTERVAL_MS);
    // Una pestaña dormida pierde ticks: se pone al día al volver.
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);

  const endsAtMs = absoluteSessionExpiresAtMs();
  const stage = sessionDeadlineStage(endsAtMs, nowMs);
  if (endsAtMs === null || stage === 'none') return null;
  const key = sessionDeadlineNoticeKey(endsAtMs, stage);
  if (key === dismissedKey) return null;
  return (
    <SessionDeadlineBanner
      endsAtMs={endsAtMs}
      imminent={stage === 'imminent'}
      onDismiss={() => setDismissedKey(key)}
    />
  );
}
