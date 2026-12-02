import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../api/client';
import { api, readSmsForwardProjection, type SmsMessage, type SmsThread } from '../../api/endpoints';
import { Status } from '../../components/ui/status';
import { EmailResult } from '../email/result';
import { statusSemantic } from '../../lib/status-map';
import { SendSms } from './send-sms';
import { PendingSms } from './pending-sms';
import { ComposeSms } from './compose-sms';
import { SearchSms } from './search-sms';
import { UnassignedReply } from './unassigned-reply';
import { useConnection } from '../../realtime/use-admin-socket';
import '../channels/channel-readback.css';

function decodeThreadSegment(pathname: string) {
  // Decode the original segment once so an escaped slash and a literal %2F in the peer stay distinct.
  const segment = pathname.match(/\/([^/]+)\/*$/)?.[1];
  try { return segment === undefined ? null : decodeURIComponent(segment); } catch { return null; }
}

function RecordedTime({ value }: { value: number }) {
  const { t, i18n } = useTranslation();
  if (!Number.isSafeInteger(value) || Math.abs(value) > 8_640_000_000_000_000) return <span>{t('smsPage.timeUnknown')}</span>;
  return <time dateTime={new Date(value).toISOString()}>{new Intl.DateTimeFormat(i18n.language, { dateStyle:'short', timeStyle:'medium', hourCycle:'h23' }).format(value)}</time>;
}

function directionKey(direction: string | undefined) {
  return direction === 'in' ? 'smsPage.inbound' : direction === 'out' ? 'smsPage.outbound' : 'smsPage.directionUnknown';
}

function historyDevice(thread: SmsThread) {
  return thread.device?.id === thread.deviceId ? thread.device : null;
}

function historySim(thread: SmsThread) {
  return thread.sim && thread.sim.id === thread.simId && thread.sim.deviceId === thread.deviceId ? thread.sim : null;
}

function RecordedAttribution({ thread }: { thread: SmsThread }) {
  const { t } = useTranslation();
  const device = historyDevice(thread);
  const sim = historySim(thread);
  const slot = sim && Number.isSafeInteger(sim.slot) && sim.slot >= 0 ? sim.slot + 1 : null;
  return <small className="sms-history-meta">
    <span>{t('smsSearch.device')}: {typeof device?.name === 'string' && device.name.trim() ? device.name : t('smsPage.deviceUnknown')} · <bdi className="mono">{thread.deviceId}</bdi>{device?.revoked === true && <> · {t('smsSearch.revoked')}</>}</span>
    <span>{t('smsSearch.sim')}: {sim ? <>{slot !== null ? t('smsPage.slot', {slot}) : t('smsPage.slotUnknown')} · <bdi>{typeof sim.number === 'string' && sim.number ? sim.number : t('smsPage.numberUnknown')}</bdi> · <bdi className="mono">{sim.id}</bdi>{sim.retired === true && <> · {t('smsSearch.retired')}</>}</> : <>{t('smsPage.simUnknown')}{thread.simId !== null && <> · {t('smsSearch.simId')}: <bdi className="mono">{thread.simId}</bdi></>}</>}</span>
  </small>;
}

/** Incoming records only; NULL is not a queue item, and acceptance never means delivery. */
export function SmsForwardingStatus({ forwarding }: { forwarding: (NonNullable<SmsMessage['forwarding']> & { email?: unknown }) | undefined }) {
  const { t, i18n } = useTranslation();
  return <details className="sms-forwarding-details"><summary>{t('smsForwarding.title')}</summary>
    <dl className="channel-readback business-health-readback">{(['qq', 'telegram'] as const).map(platform => {
      const projection = readSmsForwardProjection(forwarding?.[platform]);
      const state = projection?.state ?? 'not_observed';
      return <div className="sms-forwarding-result" key={platform}>
        <dt>{platform === 'qq' ? 'QQ' : 'Telegram'}</dt>
        <dd><Status semantic={state === 'rejected' ? 'err' : state === 'accepted' || state === 'suppressed' ? 'warn' : 'unk'}>{t('smsForwarding.state.' + state)}</Status>
          {projection?.reason && <small className="business-health-reason">{t('smsForwarding.reason.' + projection.reason)}</small>}
          {projection?.stage && <small className="business-health-reason">{t('smsForwarding.stageLabel')}: {t('smsForwarding.stage.' + projection.stage)}</small>}
          {projection?.settledAt && <small className="business-health-reason">{t('smsForwarding.observedAt')}: <time dateTime={projection.settledAt}>{new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23' }).format(Date.parse(projection.settledAt))}</time></small>}
          {projection && <small className="business-health-reason">{t('smsForwarding.noRetry')}</small>}
        </dd>
      </div>;
    })}<div className="sms-forwarding-result"><dt>{t('email')}</dt><dd><EmailResult value={forwarding?.email}/></dd></div></dl>
  </details>;
}

function Messages({ thread, verified }: { thread: SmsThread; verified: boolean }) {
  const { t } = useTranslation();
  const stale = useConnection(s => s.state) !== 'connected';
  const retainedDevice = historyDevice(thread);
  const retainedSim = historySim(thread);
  const historyOnly = retainedDevice?.revoked === true || retainedSim?.retired === true ||
    (thread.device !== undefined && !retainedDevice) ||
    (thread.simId !== null && thread.sim !== undefined && !retainedSim);
  const eligibility = useQuery({
    queryKey:['devices','sms-eligibility',thread.deviceId],
    queryFn:({signal})=>api.device(thread.deviceId,signal),
    enabled:thread.simId !== null && !historyOnly,
    refetchOnMount:'always',
  });
  const device = eligibility.data?.data;
  const currentSim = device?.id === thread.deviceId && Array.isArray(device.sims) ? device.sims.find(sim => sim?.id === thread.simId && (sim.deviceId === undefined || sim.deviceId === thread.deviceId) && sim.retired !== true) : undefined;
  const canSend = verified && !!thread.peer.trim() && !historyOnly && eligibility.isSuccess && device?.id === thread.deviceId && device.enabled === true && device.paused === false && currentSim?.state === 'ready';
  const lastSeenAt = currentSim?.lastSeenAt;
  const simUncertain = stale || lastSeenAt == null || !Number.isFinite(lastSeenAt) || lastSeenAt > Date.now() || Date.now() - lastSeenAt > 2 * 60 * 60 * 1000;
  const query = useInfiniteQuery({
    queryKey:['sms','thread',thread.key],
    queryFn:({pageParam,signal})=>api.messages(thread,pageParam,signal),
    initialPageParam:undefined as string | undefined,
    getNextPageParam:page=>page.nextCursor ?? undefined,
  });
  const messages = query.data?.pages.flatMap(page => page.data) ?? [];
  return <>
    <header className="sms-thread-header">
      <h2 className="mono"><bdi>{thread.peer || t('smsPage.peerUnknown')}</bdi></h2>
      <RecordedAttribution thread={thread}/>
      <p className="sms-history-meta">{t('smsPage.attributionHelp')}</p>
    </header>
    {query.isPending && <p role="status">{t('loading')}</p>}
    {query.isError && <p role="alert">{t('loadError')}</p>}
    {query.isSuccess && !messages.length && <p>{t('empty')}</p>}
    {messages.length > 0 && <ol className="message-list sms-messages" aria-label={t('smsPage.newestFirst')}>
      {messages.map(message => <li className={'message sms-message sms-message--' + (message.direction === 'in' || message.direction === 'out' ? message.direction : 'unknown')} key={message.id}>
        <header className="sms-message-header"><strong>{t(directionKey(message.direction))}</strong> <RecordedTime value={message.occurredAt}/></header>
        <p>{message.body}</p>
        {message.direction === 'in' && <SmsForwardingStatus forwarding={message.forwarding}/>}
        {message.direction === 'out' && <Status semantic={statusSemantic('sms',message.task?.state ?? 'unknown',stale)}>{stale?t('unknown'):t('smsPage.states.' + (message.task?.state ?? 'unknown'),{defaultValue:t('unknown')})}</Status>}
      </li>)}
    </ol>}
    {query.hasNextPage && <button type="button" className="secondary" disabled={query.isFetchingNextPage} onClick={()=>{void query.fetchNextPage();}}>{t('loadMore')}</button>}
    {messages.length > 0 && (thread.simId !== null ? <>
      {canSend && simUncertain && <p role="status">{t('smsSearch.simUncertain')}</p>}
      {!canSend && <p>{t('smsSearch.sendUnavailable')}</p>}
      <SendSms key={thread.key} simId={thread.simId} peer={thread.peer} disabled={!canSend || eligibility.isFetching}/>
    </> : historyOnly ? <p>{t('smsSearch.sendUnavailable')}</p> : <UnassignedReply key={thread.key} deviceId={thread.deviceId} peer={thread.peer} disabled={!verified || !thread.peer.trim()}/>)}
  </>;
}

function SelectedThread({ threadKey }: { threadKey: string }) {
  const { t } = useTranslation();
  const query = useQuery({queryKey:['sms','thread-summary',threadKey], queryFn:({signal})=>api.smsThread(threadKey,signal), retry:false, refetchOnMount:'always'});
  const unavailable = query.error instanceof ApiError && ((query.error.status === 404 && query.error.code === 'NOT_FOUND') || query.error.status === 400);
  if (!query.data) {
    if (query.isPending) return <p role="status">{t('loading')}</p>;
    if (unavailable) return <p role="status">{t('smsPage.threadUnavailable')}</p>;
    return <p role="alert">{t('loadError')}</p>;
  }
  return <>{query.isError && <p role="alert">{unavailable ? t('smsPage.threadUnavailable') : t('loadError')}</p>}<Messages thread={query.data} verified={query.isSuccess && !query.isFetching}/></>;
}

export function SmsPage() {
  const { t } = useTranslation();
  const [composing,setComposing] = useState(false);
  const [searching,setSearching] = useState(false);
  const { threadKey: matchedThread } = useParams();
  const { pathname } = useLocation();
  const threadKey = matchedThread === undefined ? undefined : decodeThreadSegment(pathname);
  const query = useInfiniteQuery({queryKey:['sms','threads'],queryFn:({pageParam,signal})=>api.threads(pageParam,signal),initialPageParam:undefined as string | undefined,getNextPageParam:page=>page.nextCursor ?? undefined});
  const threads = query.data?.pages.flatMap(page=>page.data) ?? [];
  return <>
    <h1>{t('sms')}</h1>
    <PendingSms/>
    <button className="secondary" onClick={()=>setComposing(!composing)}>{t(composing?'action.close':'compose.title')}</button>
    {composing&&<ComposeSms/>}
    <button className="secondary" onClick={()=>setSearching(!searching)}>{t(searching?'action.close':'smsSearch.title')}</button>
    {searching&&<SearchSms/>}
    <div className="dashboard-grid sms-conversations">
      <section className="panel">
        <h2>{t('smsPage.threads')}</h2>
        {query.isPending && <p role="status">{t('loading')}</p>}
        {query.isError && <p role="alert">{t('loadError')}</p>}
        {!query.isPending && !query.isError && !threads.length && <p>{t('empty')}</p>}
        <ul className="thread-list">{threads.map(thread => <li key={thread.key}>
          <Link to={'/sms/' + encodeURIComponent(thread.key)} aria-current={threadKey === thread.key ? 'page' : undefined}>
            <strong className="mono"><bdi>{thread.peer || t('smsPage.peerUnknown')}</bdi></strong>
            <RecordedAttribution thread={thread}/>
            <span className="sms-history-preview">{thread.lastBody}</span>
            <small className="sms-history-meta"><span>{t(directionKey(thread.lastDirection))}</span><RecordedTime value={thread.lastAt}/></small>
          </Link>
        </li>)}</ul>
        {query.hasNextPage && <button type="button" className="secondary" onClick={()=>{void query.fetchNextPage();}} disabled={query.isFetchingNextPage}>{t('loadMore')}</button>}
      </section>
      <section className="panel">
        {threadKey === undefined ? <p>{t('smsPage.selectThread')}</p> : !threadKey ? <p role="status">{t('smsPage.threadUnavailable')}</p> : <SelectedThread key={threadKey} threadKey={threadKey}/>}
      </section>
    </div>
  </>;
}
