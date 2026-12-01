import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { accessApi } from '../access/api';
import { Status } from '../../components/ui/status';

/** SIP registrations and SMPP binds currently connected (docs/20261201 access). */
export function DashboardAccess({ stale }: { stale: boolean }) {
  const { t } = useTranslation();
  const sessions = useQuery({ queryKey: ['access', 'sessions', 'dashboard'], queryFn: ({ signal }) => accessApi.sessions(signal), refetchInterval: 30_000 });
  const info = useQuery({ queryKey: ['access', 'info'], queryFn: ({ signal }) => accessApi.info(signal) });
  const count = (protocol: 'sip' | 'smpp') => sessions.data?.filter(s => s.protocol === protocol).length;
  const row = (protocol: 'sip' | 'smpp', enabled: boolean | undefined) => {
    const n = count(protocol);
    const known = !stale && !sessions.isError && n !== undefined;
    return <div className="channel-row" key={protocol}><strong>{protocol.toUpperCase()}</strong>
      <Status semantic={!known || enabled === undefined ? 'unk' : !enabled ? 'unk' : n! > 0 ? 'ok' : 'warn'}>
        {!known || enabled === undefined ? t('unknown') : !enabled ? t('dashboardAccess.disabled') : t('dashboardAccess.connected', { count: n })}</Status>
      <span>{protocol === 'sip' ? t('dashboardAccess.sipHint') : t('dashboardAccess.smppHint')}</span></div>;
  };
  return <section className="panel"><div className="panel-heading"><h2>{t('dashboardAccess.title')}</h2><Link to="/access">{t('access')} →</Link></div>
    <div className="channel-list">{row('sip', info.data?.sipEnabled)}{row('smpp', info.data?.smppEnabled)}</div></section>;
}
