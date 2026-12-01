import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';
import { management, type Channel } from '../../api/management';
import { channelFeatures, channelFeatureStatus } from '../../api/channel-features';
import { ErrorMessage } from '../../components/ui/error-message';
import { Status } from '../../components/ui/status';
import { statusSemantic } from '../../lib/status-map';
import { useConnection } from '../../realtime/use-admin-socket';
import { ChannelActions } from './channel-actions';
import { PairingCode } from './pairing-code';
import { QqSettings, TelegramSettings } from './platform-accounts';
import './channel-readback.css';

export function ChannelFeatureStatuses({ channel, stale }: { channel: Channel; stale: boolean }) {
  const { t } = useTranslation();
  return <dl className="channel-readback">
    {channelFeatures.map(feature => {
      const status = stale && feature !== 'voice' ? 'unknown' : channelFeatureStatus(channel.featureReadback, feature);
      const semantic = status === 'local_ready' || status === 'reachable' || status === 'logged_in' || status === 'paired' ? 'ok' :
        status === 'unavailable' || status === 'invalid_cadence' || status === 'error' || status === 'banned' || status === 'offline' || status === 'logged_out' ? 'warn' : 'unk';
      const label = feature === 'adapterReachability' && status === 'unavailable' ? 'capability.adapterNotReachable' : 'channelReadback.state.' + status;
      return <Fragment key={feature}>
        <dt>{t('channelReadback.feature.' + feature)}</dt>
        <dd><Status semantic={semantic}>{t(label)}</Status></dd>
      </Fragment>;
    })}
  </dl>;
}

const name = (platform: string) => platform === 'qq' ? 'QQ' : 'Telegram';

/**
 * One card per platform (Graphite spec §9): status, then sign-in and pairing, then that platform's
 * own settings. The inbound-call platform choice sits above both cards.
 */
export function Channels() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const disconnected = useConnection(s => s.state !== 'connected');
  const query = useQuery({ queryKey: ['channels', 'readback'], queryFn: ({ signal }) => management.channels(signal), refetchInterval: 30_000 });
  const mutation = useMutation({ mutationFn: management.inbound, retry: false, networkMode: 'always', onSuccess: () => { void client.invalidateQueries({ queryKey: ['channels'] }); } });
  if (query.isPending) return <p role="status">{t('loading')}</p>;
  if (query.isError) return <p role="alert">{t('loadError')}</p>;
  const stale = disconnected || query.isFetching;
  return <><h1>{t('channels')}</h1>
    <p>{t('channelReadback.localOnly')}</p>
    {disconnected && <p role="status">{t('channelReadback.snapshot')}</p>}
    <fieldset className="panel inbound-choice"><legend>{t('incomingPlatform')}</legend>
      <p className="field-hint">{t('channelsPage.inboundHelp')}</p>
      <div className="choice-cards">{query.data.data.map(channel => <label className="choice-card" key={channel.platform}>
        <input type="radio" name="inbound" checked={channel.isInbound} disabled={mutation.isPending} onChange={() => mutation.mutate(channel.platform)}/>
        <span className="choice-title">{name(channel.platform)}</span>
      </label>)}</div>
      <ErrorMessage error={mutation.error}/>
    </fieldset>
    {query.data.data.map(channel => <section className="panel card platform-card" key={channel.platform} aria-labelledby={'platform-' + channel.platform}>
      <div className="card-header">
        <span className={'platform-badge platform-' + channel.platform} aria-hidden="true">{channel.platform === 'qq' ? 'QQ' : 'TG'}</span>
        <h2 id={'platform-' + channel.platform}>{name(channel.platform)}</h2>
        <Status semantic={stale ? 'unk' : statusSemantic('channel', channel.state)}>{stale ? t('unknown') : t('channelState.' + channel.state, { defaultValue: t('unknown') })}</Status>
        {channel.isInbound && <span className="tag tag-in">{t('channelsPage.inbound')}</span>}
      </div>
      <div className="platform-grid">
        <div className="platform-col">
          <h3>{t('channelsPage.status')}</h3>
          <ChannelFeatureStatuses channel={channel} stale={stale}/>
          {typeof channel.stateSince === 'number' && <p className="field-hint">{t('accountBanner.stateSince', { state: t('channelState.' + channel.state), time: new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'medium' }).format(channel.stateSince) })}{channel.stateDetail ? t('accountBanner.reason', { reason: channel.stateDetail }) : ''}</p>}
        </div>
        <div className="platform-col">
          <h3>{t('channelsPage.signIn')}</h3>
          <p className="paired-user"><span className="field-hint">{t('channelReadback.pairingRecord')}</span> <strong>{channel.pairedUser?.displayName ?? t('unknown')}</strong></p>
          <ChannelActions channel={channel} reading={query.isFetching}/>
          <div className="pairing-block"><PairingCode platform={channel.platform}/></div>
        </div>
        <div className="platform-col">
          <h3>{t('channelsPage.settings')}</h3>
          {channel.platform === 'telegram' ? <TelegramSettings/> : <QqSettings/>}
        </div>
      </div>
    </section>)}
  </>;
}
