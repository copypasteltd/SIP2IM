import { useId, useState } from 'react';
import './call-detail.css';
import { useInfiniteQuery, useQuery, type InfiniteData } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ApiError, request } from '../../api/client';
import { useConnection } from '../../realtime/use-admin-socket';

type Leg = {id:string;type:string|null;state:string|null;connectedAt:number|null;endedAt:number|null;endCause:string|null};
type CallSummary = {
  peer:string|null; kind:string|null; state:string|null; deviceId:string|null; simId:string|null; platform:string|null;
  startedAt:number|null; answeredAt:number|null; endedAt:number|null; endCause:string|null;
  promptPlayed:boolean|null; earlyMediaForwarded:boolean|null; legs:Leg[]|null;
};
type CallEvent = {id:string;event:string;ts:number;sessionId?:string;legId?:string|null};
type LegLink = {anchor:string;label:string};
const asObject=(value:unknown):value is Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const asText=(value:unknown):string|null=>typeof value==='string'&&value.trim()?value:null;
const asFlag=(value:unknown):boolean|null=>typeof value==='boolean'?value:null;
const asTime=(value:unknown):number|null=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&value<=8_640_000_000_000_000?value:null;
const types=new Set(['cellular','platform','browser']);
const kinds=new Set(['web_out','platform_in','platform_out']);
const states=new Set(['cell_ringing','notifying','platform_dialing','answering','bridged','rejecting','ending','ended','unknown','reserving','cell_dialing','waiting_user','waiting_callee','awaiting_browser']);
const legStates=new Set(['created','dialing','ringing','connected','ended','failed','unknown']);
const causes=new Set(['remote_hangup','local_hangup','rejected','busy','no_answer','unreachable','network_error','local_answered','privacy_blocked','not_friend','timeout','cancelled','unknown']);
const keyFor=(set:ReadonlySet<string>,value:string|null)=>value&&set.has(value)?value:'unknown';

function parseLegs(input:unknown):Leg[]|null {
  if(!Array.isArray(input))return null;
  const seen=new Set<string>(),legs:Leg[]=[];
  for(const row of input){
    if(!asObject(row))return null;
    const id=asText(row.id);
    if(!id || id.length>128 || seen.has(id))return null;
    seen.add(id);
    legs.push({id,type:asText(row.type),state:asText(row.state),connectedAt:asTime(row.connectedAt),endedAt:asTime(row.endedAt),endCause:asText(row.endCause)});
  }
  return legs.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
}

function parseSummary(value:unknown,sessionId:string):CallSummary {
  if(!asObject(value)||!sessionId||value.id!==sessionId)throw new ApiError('INVALID_RESPONSE',200);
  return {
    peer:asText(value.peer),kind:asText(value.kind),state:asText(value.state),deviceId:asText(value.deviceId),simId:asText(value.simId),platform:asText(value.platform),
    startedAt:asTime(value.startedAt),answeredAt:asTime(value.answeredAt),endedAt:asTime(value.endedAt),endCause:asText(value.endCause),
    promptPlayed:asFlag(value.promptPlayed),earlyMediaForwarded:asFlag(value.earlyMediaForwarded),legs:parseLegs(value.legs),
  };
}

function RecordTime({value,language,missing}:{value:number|null;language:string;missing:string}) {
  if(value===null)return <>{missing}</>;
  const date=new Date(value);
  return <time dateTime={date.toISOString()}>{new Intl.DateTimeFormat(language,{dateStyle:'medium',timeStyle:'medium',hourCycle:'h23'}).format(date)}</time>;
}
const unavailable = (error: unknown) => error instanceof ApiError && (error.status === 404 || error.status === 405);

let nextGeneration = 0;

function Events({sessionId,links}:{sessionId:string;links:ReadonlyMap<string,LegLink>}) {
  const { t, i18n } = useTranslation();
  const [generation, setGeneration] = useState(() => ++nextGeneration);
  const [previous, setPrevious] = useState<InfiniteData<{ data: CallEvent[]; nextCursor?: string | null }>>();
  const query = useInfiniteQuery({
    queryKey: ['calls', sessionId, 'events', generation],
    queryFn:async({pageParam,signal})=>{
      const page=await request<CallEvent[]>('/api/calls/'+encodeURIComponent(sessionId)+'/events?'+new URLSearchParams({limit:'50',...(pageParam?{cursor:pageParam}:{})}),{signal});
      if(!Array.isArray(page.data)||page.data.some(row=>!asObject(row)||!asText(row.id)||typeof row.event!=='string'||(row.sessionId!==undefined&&row.sessionId!==sessionId)))
        throw new ApiError('INVALID_RESPONSE',200);
      return page;
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.nextCursor ?? undefined,
    staleTime: 'static', gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false, refetchOnMount: false, retry: false,
  });
  const shownData = query.data ?? previous;
  const seen = new Set<string>();
  const events = (shownData?.pages.flatMap(page => page.data) ?? []).filter(event => {
    if (seen.has(event.id)) return false;
    seen.add(event.id); return true;
  });
  const errorText = unavailable(query.error) ? t('callDetail.unavailable') : query.error instanceof ApiError && query.error.code === 'EVENT_TOO_LARGE' ? t('callDetail.tooLarge') : t('loadError');
  return <section className="panel" aria-busy={query.isFetching}>
    <h2>{t('settingsPage.events')}</h2>
    <p>{t('callDetail.liveNotice')}</p>
    <button className="secondary" disabled={query.isFetching} onClick={() => { setPrevious(query.data ?? previous); setGeneration(++nextGeneration); }}>{t('callDetail.refresh')}</button>
    {query.isPending && <p role="status">{t('loading')}</p>}
    {query.isError && <p role="alert">{previous && !query.data ? t('callDetail.staleEvents') + ' ' : ''}{errorText}</p>}
    {shownData && events.length === 0 && <p>{t('empty')}</p>}
    <ol className="call-event-records">{events.map(event=>{
      const legId=asText(event.legId),link=legId&&event.sessionId===sessionId?links.get(legId):undefined;
      return <li key={event.id}>
        <RecordTime value={asTime(event.ts)} language={i18n.language} missing={t('callRecord.notRecorded')}/> · <bdi>{event.event}</bdi>
        <small>{link?<a href={'#'+link.anchor}>{link.label}</a>:legId?<>{t('callRecord.unmatchedLeg')} <bdi className="mono">{legId}</bdi></>:
          t(event.legId===null?'callRecord.sessionEvent':'callRecord.associationUnknown')}</small>
      </li>;
    })}</ol>
    {query.hasNextPage && <button className="secondary" disabled={query.isFetching} onClick={() => { void query.fetchNextPage(); }}>{t(query.isFetchingNextPage ? 'loading' : query.isFetchNextPageError ? 'callDetail.retryPage' : 'loadMore')}</button>}
    {query.isLoadingError && (!unavailable(query.error) || previous) && <button className="secondary" onClick={() => { void query.refetch(); }}>{t('callDetail.retry')}</button>}
  </section>;
}

function StoredSummary({record,sessionId,links}:{record:CallSummary;sessionId:string;links:ReadonlyMap<string,LegLink>}) {
  const {t,i18n}=useTranslation();
  const missing=t('callRecord.notRecorded');
  const time=(value:number|null)=><RecordTime value={value} language={i18n.language} missing={missing}/>;
  const identifier=(value:string|null)=>value===null?missing:<bdi className="mono">{value}</bdi>;
  const flag=(value:boolean|null)=>value===null?missing:t(value?'callRecord.yes':'callRecord.no');
  const cause=(value:string|null)=>value===null?missing:t('callRecord.causes.'+keyFor(causes,value));
  return <><h1><bdi>{record.peer??t('unknown')}</bdi></h1>
    <p>{t('capability.callRecordNotice')}</p><p>{t('browserCall.detailNotice')}</p>
    <section className="panel" aria-label={t('callRecord.summary')}>
      <h2>{t('callRecord.summary')}</h2>
      {(record.state==='unknown'||record.state==='rejecting')&&<p>{t('capability.bridgeUnconfirmed')}</p>}
      <dl className="call-record-fields">
        <dt>{t('callRecord.sessionId')}</dt><dd>{identifier(sessionId)}</dd>
        <dt>{t('callRecord.direction')}</dt><dd>{t('callRecord.kinds.'+keyFor(kinds,record.kind))}</dd>
        <dt>{t('action.callState')}</dt><dd>{t('callRecord.states.'+keyFor(states,record.state))}</dd>
        <dt>{t('callRecord.deviceId')}</dt><dd>{identifier(record.deviceId)}</dd>
        <dt>{t('callRecord.simId')}</dt><dd>{identifier(record.simId)}</dd>
        <dt>{t('callRecord.platform')}</dt><dd>{record.platform==='qq'?'QQ':record.platform==='telegram'?'Telegram':missing}</dd>
        <dt>{t('callRecord.startedAt')}</dt><dd>{time(record.startedAt)}</dd>
        <dt>{t('callRecord.answeredAt')}</dt><dd>{time(record.answeredAt)}</dd>
        <dt>{t('callRecord.endedAt')}</dt><dd>{time(record.endedAt)}</dd>
        <dt>{t('callRecord.endCause')}</dt><dd>{cause(record.endCause)}</dd>
        <dt>{t('callRecord.prompt')}</dt><dd>{flag(record.promptPlayed)}</dd>
        <dt>{t('callRecord.earlyMedia')}</dt><dd>{flag(record.earlyMediaForwarded)}</dd>
      </dl>
    </section>
    <section className="panel" aria-label={t('callRecord.legs')}>
      <h2>{t('callRecord.legs')}</h2>
      {record.legs===null?<p>{t('callRecord.legsUnavailable')}</p>:record.legs.length===0?<p>{t('callRecord.noLegs')}</p>:
        <ul className="call-leg-records">{record.legs.map(leg=>{
          const link=links.get(leg.id);
          return <li key={leg.id} className="panel call-leg-record" id={link?.anchor} tabIndex={-1}>
            <h3>{link?.label??t('callRecord.legTypes.unknown')}</h3>
            <dl className="call-record-fields">
              <dt>{t('callRecord.legId')}</dt><dd>{identifier(leg.id)}</dd>
              <dt>{t('action.callState')}</dt><dd>{t('callRecord.legStates.'+keyFor(legStates,leg.state))}</dd>
              <dt>{t('callRecord.connectedAt')}</dt><dd>{time(leg.connectedAt)}</dd>
              <dt>{t('callRecord.endedAt')}</dt><dd>{time(leg.endedAt)}</dd>
              <dt>{t('callRecord.endCause')}</dt><dd>{cause(leg.endCause)}</dd>
            </dl>
          </li>;
        })}</ul>}
    </section>
  </>;
}

export function CallDetailPage() {
  const { t, i18n } = useTranslation();
  const disconnected = useConnection(state => state.state !== 'connected');
  const { sessionId = '' } = useParams();
  const anchorPrefix='call-leg-'+useId().replace(/[^a-zA-Z0-9_-]/g,'');
  const query=useQuery({queryKey:['calls',sessionId,'summary'],queryFn:async({signal})=>{
    const result=await request<unknown>('/api/calls/'+encodeURIComponent(sessionId)+'/summary',{signal,cache:'no-store'});
    return parseSummary(result.data,sessionId);
  },retry:false,refetchInterval:30_000});
  const links=new Map<string,LegLink>((query.data?.legs??[]).map((leg):[string,LegLink]=>{
    // Code-unit encoding is injective and leaves a stable fragment when another leg appears.
    const suffix=leg.id.split('').map(unit=>unit.charCodeAt(0).toString(16).padStart(4,'0')).join('');
    const label=t('callRecord.legTypes.'+keyFor(types,leg.type));
    return [leg.id,{anchor:anchorPrefix+'-'+suffix,label}];
  }));
  return <><Link to="/calls">← {t('calls')}</Link>
    {query.isPending ? <p role="status">{t('loading')}</p> : query.isError && !query.data ? <p role="alert">{unavailable(query.error)?t('callDetail.unavailable'):t('loadError')}</p> : query.data && <StoredSummary record={query.data} sessionId={sessionId} links={links}/>}
    {query.data && <><p>{t('callSnapshot.summaryTime')}: <time dateTime={new Date(query.dataUpdatedAt).toISOString()}>{new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'medium', hourCycle: 'h23' }).format(query.dataUpdatedAt)}</time></p><p>{t('callSnapshot.summaryNotice')}</p>{disconnected && <p role="status">{t('callSnapshot.disconnected')}</p>}</>}
    <button type="button" className="secondary" disabled={query.isFetching} onClick={() => { void query.refetch(); }}>{t('callSnapshot.refreshSummary')}</button>
    {query.isError && query.data && <p role="alert">{t('callDetail.staleSummary')}</p>}
    <Events key={sessionId} sessionId={sessionId} links={links}/>
  </>;
}
