import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';
import { management, type Channel } from '../../api/management';
import { channelFeatures, channelFeatureStatus } from '../../api/channel-features';
import { ErrorMessage } from '../../components/ui/error-message';
import { Status } from '../../components/ui/status';
import { useConnection } from '../../realtime/use-admin-socket';
import { ChannelActions } from './channel-actions';
import { PairingCode } from './pairing-code';
import { PlatformAccounts } from './platform-accounts';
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

export function Channels() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const disconnected = useConnection(s => s.state !== 'connected');
  const query = useQuery({ queryKey: ['channels', 'readback'], queryFn: ({ signal }) => management.channels(signal), refetchInterval: 30_000 });
  const mutation = useMutation({ mutationFn: management.inbound, retry: false, networkMode: 'always', onSuccess: () => { void client.invalidateQueries({ queryKey: ['channels'] }); } });
  if (query.isPending) return <p role="status">{t('loading')}</p>;
  if (query.isError) return <p role="alert">{t('loadError')}</p>;
  return <><h1>{t('channels')}</h1>
    <p>{t('channelReadback.localOnly')}</p>
    {disconnected && <p role="status">{t('channelReadback.snapshot')}</p>}
    <fieldset className="panel"><legend>{t('incomingPlatform') }</legend>
      {query.data.data.map(channel => <label className="radio" key={channel.platform}><input type="radio" name="inbound" checked={channel.isInbound} disabled={mutation.isPending} onChange={() => mutation.mutate(channel.platform)}/> {channel.platform === 'qq' ? 'QQ' : 'Telegram'}</label>)}<ErrorMessage error={mutation.error}/>
    </fieldset>
    <div className="dashboard-grid">{query.data.data.map(channel => <section className="panel" key={channel.platform}>
      <h2>{channel.platform === 'qq' ? 'QQ' : 'Telegram'}</h2>
      <ChannelFeatureStatuses channel={channel} stale={disconnected || query.isFetching}/>
      {typeof channel.stateSince === 'number' && <p>{t('accountBanner.stateSince', { state: t('channelState.' + channel.state), time: new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'medium' }).format(channel.stateSince) })}{channel.stateDetail ? t('accountBanner.reason', { reason: channel.stateDetail }) : ''}</p>}
      <p>{t('channelReadback.pairingRecord')}: {channel.pairedUser?.displayName ?? t('unknown')}</p>
      <ChannelActions channel={channel} reading={query.isFetching}/>
      <PairingCode platform={channel.platform}/>
    </section>)}</div>
    <PlatformAccounts/>
  </>;
}
