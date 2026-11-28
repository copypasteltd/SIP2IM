import {useState} from 'react';
import {useInfiniteQuery} from '@tanstack/react-query';
import {useTranslation} from 'react-i18next';
import {request} from '../../api/client';

type Platform='qq'|'telegram';
type HistoryItem={id:string;displayName:string|null;pairedAt:number;revokedAt:number|null;revokeReason:string|null};

export function PairingHistory({platform}:{platform:Platform}) {
  const {t}=useTranslation(),[open,setOpen]=useState(false);
  return <details onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>{t('pairingHistory.title')}</summary>
    {open&&<HistoryList platform={platform}/>}
  </details>;
}

function HistoryList({platform}:{platform:Platform}) {
  const {t,i18n}=useTranslation();
  const query=useInfiniteQuery({
    queryKey:['channels','pairing-history',platform],initialPageParam:undefined as string|undefined,
    queryFn:({pageParam,signal})=>request<HistoryItem[]>('/api/channels/'+platform+'/pairing-history?'+new URLSearchParams({limit:'25',...(pageParam?{cursor:pageParam}:{})}),{signal}),
    getNextPageParam:page=>page.nextCursor??undefined,
  });
  const format=new Intl.DateTimeFormat(i18n.language,{dateStyle:'short',timeStyle:'short'});
  const date=(value:number)=>Number.isFinite(value)&&value>=0&&value<=8_640_000_000_000_000?format.format(value):t('unknown');
  const rows=query.data?.pages.flatMap(page=>page.data)??[];
  const retry=()=>{if(query.isFetchNextPageError)void query.fetchNextPage();else void query.refetch();};
  return <>
    <p>{t('pairingHistory.help')}</p>
    {query.isPending&&<p role="status">{t('loading')}</p>}
    {query.isError&&<div role="alert"><p>{t('loadError')}</p><button type="button" className="secondary" disabled={query.isFetching} onClick={retry}>{t('records.retry')}</button></div>}
    {query.data&&(rows.length===0?<p>{t('pairingHistory.empty')}</p>:<ul className="slot-list">{rows.map(row=><li key={row.id}>
      <strong className="wrap-anywhere">{row.displayName||t('unknown')}</strong> · {t(row.revokedAt===null?'pairingHistory.active':'pairingHistory.revoked')}
      <div>{t('pairingHistory.pairedAt')}: {date(row.pairedAt)}</div>
      {row.revokedAt!==null&&<div>{t('pairingHistory.revokedAt')}: {date(row.revokedAt)} · {t(row.revokeReason==='replaced'?'pairingHistory.replaced':row.revokeReason==='admin'?'pairingHistory.removedByAdmin':'unknown')}</div>}
    </li>)}</ul>)}
    {query.hasNextPage&&!query.isFetchNextPageError&&<button type="button" className="secondary" disabled={query.isFetching} onClick={()=>{void query.fetchNextPage();}}>{t('loadMore')}</button>}
  </>;
}
