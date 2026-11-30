import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { management, type Channel } from '../../api/management';
import { useConnection } from '../../realtime/use-admin-socket';

const down = new Set(['logged_out', 'login_pending', 'offline', 'banned', 'error']);

/** Problems the operator must act on, derived from the adapter heartbeat (account state) on every page. */
type Problem = { channel: Channel; kind: 'adapter' | 'account' };
export function accountProblems(channels: Channel[]): Problem[] {
  return channels.flatMap((channel): Problem[] => {
    const readback = channel.featureReadback;
    if (!readback || readback.adapterReachability === 'disabled') return [];
    if (readback.adapterReachability === 'unavailable') return [{ channel, kind: 'adapter' }];
    return readback.adapterReachability === 'reachable' && down.has(readback.accountLogin) ? [{ channel, kind: 'account' }] : [];
  });
}

export function AccountBanner() {
  const { t, i18n } = useTranslation();
  // Read only over a live admin connection, like the alert indicator; a stale page shows no banner.
  const connected = useConnection(s => s.state === 'connected');
  const query = useQuery({ queryKey: ['channels', 'readback'], queryFn: ({ signal }) => management.channels(signal), refetchInterval: 15_000, enabled: connected });
  // Ignore anything that is not a channel list (a partial or unexpected response must not break the shell).
  const problems = connected && Array.isArray(query.data?.data) ? accountProblems(query.data.data) : [];
  if (problems.length === 0) return null;
  const time = (ms: number) => new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short', timeStyle: 'medium' }).format(ms);
  return <div className="account-banner" role="alert">{problems.map(({ channel, kind }) => {
    const name = channel.platform === 'qq' ? 'QQ' : 'Telegram';
    const since = typeof channel.stateSince === 'number' ? t('accountBanner.since', { time: time(channel.stateSince) }) : '';
    const state = kind === 'adapter' ? t('accountBanner.adapter', { name })
      : t('accountBanner.account', { name, state: t('channelState.' + (channel.featureReadback?.accountLogin ?? channel.state)) });
    return <p key={channel.platform}>
      <strong>{state}</strong>{since}{kind === 'account' && channel.stateDetail ? t('accountBanner.reason', { reason: channel.stateDetail }) : ''}{' '}
      <Link to="/channels">{t('accountBanner.action')}</Link>
    </p>;
  })}</div>;
}
