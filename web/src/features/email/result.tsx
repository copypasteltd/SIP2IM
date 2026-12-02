import { useTranslation } from 'react-i18next';
import { readEmailForwardProjection } from '../../api/email';
import { Status } from '../../components/ui/status';

/** Email has its own reason vocabulary; never pass it through QQ/TG validation. */
export function EmailResult({ value }: { value: unknown }) {
  const { t, i18n } = useTranslation();
  const projection = readEmailForwardProjection(value), state = projection?.state ?? 'not_observed';
  return <>
    <Status semantic={state === 'rejected' ? 'err' : state === 'accepted' || state === 'suppressed' ? 'warn' : 'unk'}>{t('emailPage.result.' + state)}</Status>
    {projection?.reason && <small className="business-health-reason">{t('emailPage.reason.' + projection.reason)}</small>}
    {projection?.stage && <small className="business-health-reason">{t('smsForwarding.stageLabel')}: {t('smsForwarding.stage.' + projection.stage)}</small>}
    {projection?.settledAt && <small className="business-health-reason">{t('smsForwarding.observedAt')}: <time dateTime={projection.settledAt}>{new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23' }).format(Date.parse(projection.settledAt))}</time></small>}
    {projection && <small className="business-health-reason">{t('smsForwarding.noRetry')}</small>}
  </>;
}
