import { useTranslation } from 'react-i18next';
import type { EmailReadback } from '../../api/email';
import { Status } from '../../components/ui/status';

export function EmailHealthPanel({ readback, stale, checking, blocked, checkBlocked, onCheck, onRefresh }: {
  readback: EmailReadback; stale: boolean; checking: boolean; blocked: boolean; checkBlocked: boolean; onCheck: () => void; onRefresh: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { health, config } = readback;
  return <section className="panel" aria-labelledby="email-health-title">
    <h2 id="email-health-title">{t('emailPage.health')}</h2>
    <p>{t('emailPage.healthHelp')}</p>
    {stale && <p role="status">{t('emailPage.stale')}</p>}
    <dl className="channel-readback business-health-readback">
      {(['smtp', 'pop3'] as const).map(lane => {
        const item = health[lane], enabled = config.enabled && (lane === 'smtp' ? config.smsForwardEnabled || config.alertsEnabled : config.smsCommandsEnabled);
        const state = !enabled ? 'disabled' : stale && item.state === 'ready' ? 'unknown' : item.state;
        return <div className="email-health-result" key={lane}>
          <dt>{t('emailPage.' + lane + 'Health')}</dt><dd>
            <Status semantic={state === 'auth_failed' || state === 'tls_failed' ? 'err' : state === 'ready' || state === 'unavailable' ? 'warn' : 'unk'}>{t('emailPage.observation.' + state)}</Status>
            <small className="business-health-reason">{t('emailPage.reason.' + item.reason)}</small>
            {item.observedAt !== null && <small className="business-health-reason">{t('smsForwarding.observedAt')}: <time dateTime={new Date(item.observedAt).toISOString()}>{new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23' }).format(item.observedAt)}</time></small>}
          </dd>
        </div>;
      })}
      <dt>{t('emailPage.baseline')}</dt><dd><Status semantic={health.mailbox.state === 'blocked' ? 'err' : 'unk'}>{t('emailPage.mailbox.' + health.mailbox.state)}</Status><small className="business-health-reason">{t('emailPage.reason.' + health.mailbox.reason)}</small></dd>
      <dt>{t('businessHealth.delivery')}</dt><dd>{t('emailPage.delivery')}</dd>
    </dl>
    <p className="field-hint">{t('emailPage.baselineHelp')}</p>
    <p className="field-hint">{t('emailPage.checkHelp')}</p>
    <div className="action-row"><button type="button" className="secondary" disabled={blocked} onClick={onRefresh}>{t('emailPage.refresh')}</button>
      <button type="button" className="secondary" disabled={blocked || checkBlocked || !config.enabled} onClick={onCheck}>{t(checking ? 'emailPage.checking' : 'emailPage.check')}</button></div>
  </section>;
}
