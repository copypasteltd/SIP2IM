import {useState} from 'react';
import {useInfiniteQuery} from '@tanstack/react-query';
import {useTranslation} from 'react-i18next';
import {request} from '../../api/client';
import {Alerts} from './alerts';
import {useConnection} from '../../realtime/use-admin-socket';
type RecordItem={id:string;type?:string;subjectId?:string;severity?:string;state?:string;lastAt?:number;platform?:string;kind?:string;rawText?:string;fromNumber?:string|null;fromSimId?:string|null;toNumber?:string|null;toKind?:string|null;body?:string|null;rejectCode?:string|null;sessionId?:string|null;smsTaskId?:string|null;replies?:{text:string;ts:number}[];createdAt?:number;action?:string;targetType?:string|null;targetId?:string|null;detail?:unknown;ts?:number};
type RecordKind='commands'|'audit';
type AuditFields={action:string;targetType:string;targetId:string;since:string;until:string};
const emptyAudit:AuditFields={action:'',targetType:'',targetId:'',since:'',until:''};
function encodeAuditFilters(input:AuditFields):string|null {
  const query=new URLSearchParams();
  for(const key of ['action','targetType','targetId'] as const){
    const value=input[key].trim();
    if(value&&!/^[a-zA-Z0-9_.:-]+$/.test(value))return null;
    if(value)query.set(key,value);
  }
  let lower:number|undefined,upper:number|undefined;
  if(input.since)lower=new Date(input.since).getTime();
  if(input.until)upper=new Date(input.until).getTime();
  if([lower,upper].some(value=>value!==undefined&&(!Number.isSafeInteger(value)||value<0||value>253402300799999)) ||
    (lower!==undefined&&upper!==undefined&&lower>=upper))return null;
  if(lower!==undefined)query.set('since',String(lower));
  if(upper!==undefined)query.set('until',String(upper));
  return query.toString();
}
export function RecordsPage({kind}:{kind:RecordKind|'alerts'}) { return kind==='alerts'?<Alerts/>:<RecordsContent key={kind} kind={kind}/>; }
function RecordsContent({kind}:{kind:RecordKind}) {
 const {t,i18n}=useTranslation();
 const stale=useConnection(s=>s.state)!=='connected';
 const [filter,setFilter]=useState('');
 const [commandKind,setCommandKind]=useState('');
 const [requestDraft,setRequestDraft]=useState(''),[requestId,setRequestId]=useState(''),[requestError,setRequestError]=useState(false);
 const [auditDraft,setAuditDraft]=useState(emptyAudit),[auditFilters,setAuditFilters]=useState(''),[auditError,setAuditError]=useState(false);
 const putAudit=(key:keyof AuditFields,value:string)=>{setAuditDraft(current=>({...current,[key]:value}));setAuditError(false);};
 const path=kind==='audit'?'/api/audit-logs':'/api/'+kind;
 const query=useInfiniteQuery({queryKey:kind==='audit'?[kind,auditFilters]:[kind,filter,commandKind,requestId],initialPageParam:undefined as string|undefined,queryFn:({pageParam,signal})=>{
  const params=new URLSearchParams({limit:'50',...(kind==='commands'&&filter?{platform:filter}:{}),...(kind==='commands'&&commandKind?{kind:commandKind}:{}),...(kind==='commands'&&requestId?{requestId}:{}),...(pageParam?{cursor:pageParam}:{})});
  if(kind==='audit')new URLSearchParams(auditFilters).forEach((value,key)=>params.set(key,value));
  const search=params.toString();return request<RecordItem[]>(path+(search?'?'+search:''),{signal});
 },getNextPageParam:p=>p.nextCursor??undefined,refetchInterval:false});
 const rows=query.data?.pages.flatMap(p=>p.data)??[];
 const retry=()=>{if(query.isFetchNextPageError) void query.fetchNextPage();else void query.refetch();};
 return <><h1>{t(kind)}</h1>{stale&&<p role="status">{t('dashboardPage.staleHelp')}</p>}
 {kind!=='audit'&&<label className="field">{t('records.filter')}<select value={filter} onChange={e=>setFilter(e.target.value)}><option value="">{t('records.all')}</option>{['qq','telegram'].map(value=><option key={value} value={value}>{value.toUpperCase()}</option>)}</select></label>}
 {kind==='commands'&&<label className="field">{t('records.kindFilter')}<select value={commandKind} onChange={e=>setCommandKind(e.target.value)}><option value="">{t('records.all')}</option><option value="call">{t('records.callKind')}</option><option value="sms">{t('records.smsKind')}</option></select></label>}
 {kind==='commands'&&<form className="panel" onSubmit={event=>{
   event.preventDefault();const value=requestDraft.trim();
   if(value&&!/^req_[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(value)){setRequestError(true);return;}
   setRequestError(false);setRequestId(value);
   if(value){setFilter('');setCommandKind('');}
 }}>
   <label className="field">{t('records.requestId')}<input spellCheck={false} maxLength={80} value={requestDraft}
     aria-invalid={requestError} onChange={e=>{setRequestDraft(e.target.value);setRequestError(false);}}/></label>
   {requestError&&<p role="alert" className="form-error">{t('records.requestIdInvalid')}</p>}
   <div className="action-row"><button className="secondary" type="submit">{t('records.auditApply')}</button>
   <button className="secondary" type="button" onClick={()=>{setRequestDraft('');setRequestId('');setRequestError(false);}}>{t('records.auditClear')}</button></div>
 </form>}
 {kind==='audit'&&<form className="panel" onSubmit={event=>{
   event.preventDefault();const next=encodeAuditFilters(auditDraft);setAuditError(next===null);if(next!==null)setAuditFilters(next);
 }}>
   <label className="field">{t('records.auditActionFilter')}<input maxLength={100} value={auditDraft.action} onChange={e=>putAudit('action',e.target.value)}/></label>
   <label className="field">{t('records.auditTypeFilter')}<input maxLength={64} value={auditDraft.targetType} onChange={e=>putAudit('targetType',e.target.value)}/></label>
   <label className="field">{t('records.auditIdFilter')}<input maxLength={128} value={auditDraft.targetId} onChange={e=>putAudit('targetId',e.target.value)}/></label>
   <label className="field">{t('records.auditFrom')}<input type="datetime-local" value={auditDraft.since} onChange={e=>putAudit('since',e.target.value)}/></label>
   <label className="field">{t('records.auditUntil')}<input type="datetime-local" value={auditDraft.until} onChange={e=>putAudit('until',e.target.value)}/></label>
   {auditError&&<p role="alert" className="form-error">{t('records.auditBadFilter')}</p>}
   <div className="action-row"><button className="secondary" type="submit">{t('records.auditApply')}</button>
   <button className="secondary" type="button" onClick={()=>{setAuditDraft(emptyAudit);setAuditFilters('');setAuditError(false);}}>{t('records.auditClear')}</button></div>
 </form>}
 {query.isPending?<p role="status">{t('loading')}</p>:<>
 {query.isError&&<div role="alert"><p>{t(query.isFetchNextPageError?'records.nextPageError':'loadError')}</p><button className="secondary" disabled={query.isFetching} onClick={retry}>{t('records.retry')}</button></div>}
 {query.data&&<>{rows.length===0&&<p>{t('empty')}</p>}<div className="device-list">{rows.map(row=><article className="panel" key={row.id}>
 <h2>{row.type??row.action??row.platform??t('unknown')}</h2>
 {kind==='commands'?<><dl>
 <dt>{t('records.requestId')}</dt><dd><bdi className="mono">{row.id}</bdi></dd>
 <dt>{t('records.kind')}</dt><dd>{row.kind??t('unknown')}</dd>
 <dt>{t('records.state')}</dt><dd>{row.state??t('unknown')}</dd>
 <dt>{t('records.sim')}</dt><dd>{row.fromSimId??t('unknown')}</dd>
 <dt>{t('records.from')}</dt><dd>{row.fromNumber??t('unknown')}</dd>
 <dt>{t('records.to')}</dt><dd>{row.toNumber??t('unknown')}{row.toKind?' ('+row.toKind+')':''}</dd>
 {row.rejectCode!=null&&<><dt>{t('records.rejectReason')}</dt><dd>{row.rejectCode}</dd></>}
 {row.sessionId!=null&&<><dt>{t('records.sessionId')}</dt><dd>{row.sessionId}</dd></>}
 {row.smsTaskId!=null&&<><dt>{t('records.smsTaskId')}</dt><dd>{row.smsTaskId}</dd></>}
 {row.body!=null&&<><dt>{t('records.body')}</dt><dd style={{whiteSpace:'pre-wrap'}}>{row.body}</dd></>}
 </dl>{row.rawText!=null&&<p style={{whiteSpace:'pre-wrap'}}>{row.rawText}</p>}
 <details><summary>{t('records.replies')}</summary>{row.replies===undefined?<p>{t('records.repliesUnavailable')}</p>:row.replies.length===0?<p>{t('records.noReplies')}</p>:row.replies.map((reply,index)=><p key={index}><time dateTime={new Date(reply.ts).toISOString()}>{new Intl.DateTimeFormat(i18n.language,{dateStyle:'short',timeStyle:'medium',hourCycle:'h23'}).format(reply.ts)}</time> · {reply.text}</p>)}</details></>:<><p>{row.subjectId??row.targetId??''}{row.targetType?' · '+row.targetType:''}{row.severity||row.state?' · '+(row.severity??row.state):''}</p>{row.rawText&&<p>{row.rawText}</p>}</>}
 <p>{row.lastAt||row.createdAt||row.ts?new Intl.DateTimeFormat(i18n.language,{dateStyle:'short',timeStyle:'medium',hourCycle:'h23'}).format(row.lastAt??row.createdAt??row.ts):t('unknown')}</p>
 {row.detail!==undefined&&<details><summary>{t('records.details')}</summary><pre>{JSON.stringify(row.detail,null,2)}</pre></details>}
 </article>)}</div>
 {query.hasNextPage&&!query.isFetchNextPageError&&<button className="secondary" disabled={query.isFetching} onClick={()=>{void query.fetchNextPage();}}>{t('loadMore')}</button>}</>}
 </>}</>;
}
