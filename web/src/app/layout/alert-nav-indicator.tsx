import { useId } from 'react';
import { Icon } from '../../components/ui/icon';
import { useQuery } from '@tanstack/react-query';
import { NavLink } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { alertReadbackMs, alertsKey } from '../../api/alerts';
import { ApiError, request } from '../../api/client';
import { useConnection } from '../../realtime/use-admin-socket';
import { hasStoredSession, useSession, type Session } from '../../stores/session';

type Reading = { count: number; overflow: boolean };

function readCount(data: unknown): Reading {
  if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).length !== 2 ||
      !Object.hasOwn(data, 'count') || !Object.hasOwn(data, 'overflow')) throw new ApiError('INVALID_RESPONSE', 200);
  const { count, overflow } = data as Record<string, unknown>;
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0 || count > 99 ||
      typeof overflow !== 'boolean' || (overflow && count !== 99)) throw new ApiError('INVALID_RESPONSE', 200);
  return { count, overflow };
}

export function AlertNavLink({ session, version, enabled }: { session: Session | null; version: number; enabled: boolean }) {
  const { t } = useTranslation();
  const descriptionId = useId();
  const connection = useConnection(current => current.state);
  const epoch = useConnection(current => current.connectedEpoch);
  const ownsRead = () => {
    const current = useSession.getState();
    const socket = useConnection.getState();
    return session !== null && current.session === session && current.version === version &&
      session.expiresAt > Date.now() && hasStoredSession(session) &&
      socket.state === 'connected' && socket.connectedEpoch === epoch;
  };
  const mayRead = enabled && connection === 'connected' && ownsRead();
  const query = useQuery({
    queryKey: [...alertsKey, 'open-count', version, epoch],
    enabled: mayRead,
    staleTime: alertReadbackMs + 10_000,
    gcTime: 60_000,
    refetchInterval: alertReadbackMs,
    refetchOnReconnect: 'always',
    retry: false,
    queryFn: async ({ signal }) => {
      if (!ownsRead()) throw new ApiError('STALE_ALERT_READ', 409);
      const { data } = await request<unknown>('/api/alerts/open-count', { signal, cache: 'no-store', expectedStatus: 200 });
      if (!ownsRead()) throw new ApiError('STALE_ALERT_READ', 409);
      return readCount(data);
    },
  });
  const confirmed = mayRead && query.isSuccess && !query.isStale && query.fetchStatus !== 'paused' ? query.data : undefined;
  const description = confirmed ? (confirmed.overflow ? t('alertNavigation.overflow')
    : t('alertNavigation.count', { total: confirmed.count })) : t('alertNavigation.unknown');

  return <>
    <NavLink className="nav-link" to="/alerts" aria-describedby={descriptionId}>
      <Icon name="alerts"/><span className="nav-text">{t('alerts')}</span>
      <span className="nav-alert-count" data-observed={Boolean(confirmed)} aria-hidden="true">
        {confirmed ? (confirmed.overflow ? '99+' : confirmed.count) : '—'}
      </span>
    </NavLink>
    <span className="nav-alert-reading" id={descriptionId}>{description}</span>
    {mayRead && <span className="nav-alert-reading" role="status" aria-atomic="true">{confirmed ? description : ''}</span>}
  </>;
}
