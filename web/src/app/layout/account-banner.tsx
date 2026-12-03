import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { Channel } from '../../api/management';
import { projectBusinessHealth, useBusinessChannels, type BusinessProjection } from '../../api/business-health';
import { Status } from '../../components/ui/status';
import { focusChannelLogin, loginTarget } from '../../features/channels/login-operation';

/** Only versioned evidence can establish a business problem; legacy flags remain unknown. */
type Problem = { channel: Channel; kind: 'adapter' | 'account' };
export function accountProblems(channels: Channel[]): Problem[] {
  return channels.flatMap((channel): Problem[] => {
    const projection = projectBusinessHealth(channel);
    if (projection.semantic === 'err') return [{ channel, kind: 'account' }];
    if (projection.state === 'unavailable') return [{ channel, kind: 'adapter' }];
    return [];
  });
}

/** Fixed reasons and safe numeric codes only: never render adapter exception text. */
export function BusinessHealthEvidence({ projection }: { projection: BusinessProjection }) {
  const { t, i18n } = useTranslation();
  const at = projection.observedAt;
  return <span className="business-health-evidence">
    {projection.reason !== 'NONE' && <span>{t('businessHealth.reason.' + projection.reason)}</span>}
    {projection.kernelResult !== undefined && <span>{t('businessHealth.kernelCode', { code: projection.kernelResult })}</span>}
    {at !== null && <span>{t('businessHealth.observedAt')}: <time dateTime={new Date(at).toISOString()}>{new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23' }).format(at)}</time></span>}
    {projection.stale && <span>{t('businessHealth.staleHelp')}</span>}
  </span>;
}

export function AccountBanner() {
  const { t } = useTranslation();
  const query = useBusinessChannels();
  const problems = accountProblems(query.rows);
  if (problems.length === 0) return null;
  return <div className="account-banner" role="alert">{problems.map(({ channel }) => {
    const projection = projectBusinessHealth(channel, query.stale);
    const name = channel.platform === 'qq' ? 'QQ' : 'Telegram';
    return <p key={channel.platform}>
      <strong>{name}: <Status semantic={projection.semantic}>{t('businessHealth.state.' + projection.state)}</Status></strong>{' '}
      <BusinessHealthEvidence projection={projection}/>{' '}
      <Link to={'/channels#' + loginTarget(channel.platform)} onClick={() => { focusChannelLogin(channel.platform); }}>{t(projection.action === 'reauthenticate' ? 'channelAction.goToReauthenticate' : 'channelAction.goToSettings', { name })}</Link>
    </p>;
  })}</div>;
}
