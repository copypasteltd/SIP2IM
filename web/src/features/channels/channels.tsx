import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';
import { management, type Channel } from '../../api/management';
import { channelSupportingFeatures, channelFeatureStatus } from '../../api/channel-features';
import { businessLaneSemantic, projectBusinessHealth, useBusinessChannels } from '../../api/business-health';
import { BusinessHealthEvidence } from '../../app/layout/account-banner';
import { ErrorMessage } from '../../components/ui/error-message';
import { Status } from '../../components/ui/status';
import { ChannelActions } from './channel-actions';
import { PairingCode } from './pairing-code';
import { QqSettings, TelegramSettings } from './platform-accounts';
import './channel-readback.css';

export function ChannelFeatureStatuses({ channel, stale }: { channel: Channel; stale: boolean }) {
  const { t } = useTranslation();
  const projection = projectBusinessHealth(channel, stale);
  return <>
    <dl className="channel-readback business-health-readback">
      <dt>{t('channelReadback.feature.adapterReachability')}</dt>
      <dd><Status semantic={projection.transport === 'connected' ? 'ok' : 'unk'}>{t('businessHealth.transport.' + projection.transport)}</Status></dd>
      <dt>{t('channelReadback.feature.accountLogin')}</dt>
      <dd><Status semantic="unk">{t('businessHealth.reportedState.' + projection.reportedState)}</Status></dd>
      <dt>{t('businessHealth.authentication')}</dt>
      <dd><Status semantic={projection.authentication === 'reauth_required' ? 'err' : projection.authentication === 'recently_accepted' ? 'ok' : 'unk'}>{t('businessHealth.authenticationState.' + projection.authentication)}</Status></dd>
      {(['smsForwarding', 'smsCommands'] as const).map(feature => <Fragment key={feature}>
        <dt>{t('channelReadback.feature.' + feature)}</dt>
        <dd><Status semantic={businessLaneSemantic(projection[feature].state)}>{t('businessHealth.lane.' + projection[feature].state)}</Status>
          {projection[feature].reason !== 'NONE' && <small className="business-health-reason">{t('businessHealth.reason.' + projection[feature].reason)}</small>}</dd>
      </Fragment>)}
      <dt>{t('businessHealth.delivery')}</dt><dd>{t('businessHealth.deliveryUnobserved')}</dd>
      {channelSupportingFeatures.map(feature => {
        const status = stale && feature !== 'voice' ? 'unknown' : channelFeatureStatus(channel.featureReadback, feature);
        const semantic = status === 'paired' || status === 'local_ready' ? 'ok' : status === 'invalid_cadence' || status === 'unavailable' ? 'warn' : 'unk';
        return <Fragment key={feature}><dt>{t('channelReadback.feature.' + feature)}</dt>
          <dd><Status semantic={semantic}>{t('channelReadback.state.' + status)}</Status></dd></Fragment>;
      })}
    </dl>
    <p className="field-hint"><BusinessHealthEvidence projection={projection}/></p>
    {projection.action !== 'none' && <p className="field-hint">{t('businessHealth.action.' + projection.action)}</p>}
  </>;
}

const name = (platform: string) => platform === 'qq' ? 'QQ' : 'Telegram';

/** Keep the existing Graphite/SoftPillow cards; only change the meaning of status readback. */
export function Channels() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const query = useBusinessChannels();
  const mutation = useMutation({ mutationFn: management.inbound, retry: false, networkMode: 'always', onSuccess: () => { void client.invalidateQueries({ queryKey: ['channels'] }); } });
  if (!query.rows.length && query.isPending && query.mayRead) return <p role="status">{t('loading')}</p>;
  if (!query.rows.length && query.isError) return <p role="alert">{t('loadError')}</p>;
  return <><h1>{t('channels')}</h1>
    <p className="page-note"><a href="/email">{t('emailPage.settingsLink')}</a> · {t('emailPage.independent')}</p>
    <p>{t('channelReadback.localOnly')}</p>
    {query.stale && <p role="status">{t('businessHealth.staleHelp')}</p>}
    {query.isError && <p role="alert">{t('businessHealth.refreshFailed')}</p>}
    <button type="button" className="secondary" disabled={!query.mayRead || query.isFetching} onClick={() => { void query.refetch(); }}>{t('businessHealth.refresh')}</button>
    <fieldset className="panel inbound-choice"><legend>{t('incomingPlatform')}</legend>
      <p className="field-hint">{t('channelsPage.inboundHelp')}</p>
      <div className="choice-cards">{query.rows.map(channel => <label className="choice-card" key={channel.platform}>
        <input type="radio" name="inbound" checked={channel.isInbound} disabled={mutation.isPending || query.stale} onChange={() => mutation.mutate(channel.platform)}/>
        <span className="choice-title">{name(channel.platform)}</span>
      </label>)}</div>
      <ErrorMessage error={mutation.error}/>
    </fieldset>
    {query.rows.map(channel => {
      const projection = projectBusinessHealth(channel, query.stale);
      return <section className="panel card platform-card" key={channel.platform} aria-labelledby={'platform-' + channel.platform}>
        <div className="card-header">
          <span className={'platform-badge platform-' + channel.platform} aria-hidden="true">{channel.platform === 'qq' ? 'QQ' : 'TG'}</span>
          <h2 id={'platform-' + channel.platform}>{name(channel.platform)}</h2>
          <Status semantic={projection.semantic}>{t('businessHealth.state.' + projection.state)}</Status>
          {channel.isInbound && <span className="tag tag-in">{t('channelsPage.inbound')}</span>}
        </div>
        <div className="platform-grid">
          <div className="platform-col">
            <h3>{t('channelsPage.status')}</h3>
            <ChannelFeatureStatuses channel={channel} stale={query.stale}/>
          </div>
          <div className="platform-col">
            <h3>{t('channelsPage.signIn')}</h3>
            <p className="paired-user"><span className="field-hint">{t('channelReadback.pairingRecord')}</span> <strong>{channel.pairedUser?.displayName ?? t('unknown')}</strong></p>
            <ChannelActions channel={channel} reading={query.stale}/>
            <p className="field-hint">{t('businessHealth.loginAckNotice')}</p>
            <div className="pairing-block"><PairingCode platform={channel.platform}/></div>
          </div>
          <div className="platform-col">
            <h3>{t('channelsPage.settings')}</h3>
            {channel.platform === 'telegram' ? <TelegramSettings/> : <QqSettings/>}
          </div>
        </div>
      </section>;
    })}
  </>;
}
