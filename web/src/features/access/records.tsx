import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { activeSession } from '../../stores/session';
import { accessApi, type RecordFilter } from './api';

/** SIP / SMPP call records (D15): filter, page and export. */
export function RecordsTab() {
  const { t, i18n } = useTranslation();
  const [filter, setFilter] = useState<RecordFilter>({});
  const [draft, setDraft] = useState<RecordFilter>({});
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [exporting, setExporting] = useState(false);
  const cursor = cursors.at(-1) ?? null;
  const accounts = useQuery({ queryKey: ['access', 'accounts'], queryFn: ({ signal }) => accessApi.accounts(signal) });
  const records = useQuery({ queryKey: ['access', 'records', filter, cursor], queryFn: ({ signal }) => accessApi.records(filter, cursor, signal) });
  const apply = () => { setFilter(draft); setCursors([null]); };
  const exportCsv = async () => {
    setExporting(true);
    try {
      const q = new URLSearchParams(Object.entries(filter).filter(([, v]) => v) as [string, string][]);
      const session = activeSession();
      const res = await fetch('/api/access/records/export?' + q.toString(), { headers: session ? { Authorization: 'Bearer ' + session.token } : {} });
      if (!res.ok) throw new Error(String(res.status));
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a'); a.href = url; a.download = 'sip2im-api-records.csv'; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch { window.alert(t('accessPage.failed')); }
    finally { setExporting(false); }
  };
  const time = (ms: number) => new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short', timeStyle: 'medium' }).format(ms);
  return <>
    <div className="action-row">
      <label>{t('accessPage.protocol')}<select value={draft.protocol ?? ''} onChange={e => setDraft({ ...draft, protocol: e.target.value || undefined })}>
        <option value="">{t('accessPage.all')}</option><option value="smpp">SMPP</option><option value="sip">SIP</option></select></label>
      <label>{t('accessPage.result')}<select value={draft.result ?? ''} onChange={e => setDraft({ ...draft, result: e.target.value || undefined })}>
        <option value="">{t('accessPage.all')}</option><option value="ok">{t('accessPage.resultOk')}</option><option value="error">{t('accessPage.resultError')}</option></select></label>
      <label>{t('accessPage.name')}<select value={draft.accountId ?? ''} onChange={e => setDraft({ ...draft, accountId: e.target.value || undefined })}>
        <option value="">{t('accessPage.all')}</option>{(accounts.data ?? []).map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
      <label>{t('accessPage.number')}<input value={draft.number ?? ''} maxLength={32} onChange={e => setDraft({ ...draft, number: e.target.value || undefined })}/></label>
      <button type="button" onClick={apply}>{t('accessPage.filter')}</button>
      <button type="button" className="secondary" disabled={exporting} onClick={() => void exportCsv()}>{t('accessPage.exportCsv')}</button>
    </div>
    {records.isPending ? <p role="status">{t('loading')}</p> : records.isError ? <p role="alert">{t('loadError')}</p> : records.data.data.length === 0 ? <p>{t('accessPage.noRecords')}</p> :
      <table className="table"><thead><tr><th>{t('accessPage.time')}</th><th>{t('accessPage.protocol')}</th><th>{t('accessPage.operation')}</th>
        <th>{t('accessPage.name')}</th><th>{t('accessPage.remote')}</th><th>{t('accessPage.number')}</th><th>{t('accessPage.result')}</th><th>{t('accessPage.detail')}</th></tr></thead>
        <tbody>{records.data.data.map(r => <tr key={r.id}>
          <td>{time(r.occurredAt)}</td><td>{r.protocol.toUpperCase()}</td><td><code>{r.operation}</code> {r.direction === 'out' ? '→' : '←'}</td>
          <td>{r.accountName ?? (r.attemptedLogin ? t('accessPage.attempted', { login: r.attemptedLogin }) : t('accessPage.unknownAccount'))}</td>
          <td>{r.sourceIp ? r.sourceIp + (r.sourcePort ? ':' + r.sourcePort : '') : '—'}</td><td>{r.peerNumber ?? '—'}</td>
          <td>{t(r.result === 'ok' ? 'accessPage.resultOk' : 'accessPage.resultError')}{r.resultCode ? ' ' + r.resultCode : ''}</td>
          <td>{[r.detail, r.smsTaskId, r.callSessionId, r.durationMs != null ? Math.round(r.durationMs / 1000) + 's' : null].filter(Boolean).join(' · ')}</td>
        </tr>)}</tbody></table>}
    <div className="action-row">
      <button type="button" className="secondary" disabled={cursors.length < 2} onClick={() => setCursors(cursors.slice(0, -1))}>{t('accessPage.prev')}</button>
      <button type="button" className="secondary" disabled={!records.data?.nextCursor} onClick={() => setCursors([...cursors, records.data!.nextCursor ?? null])}>{t('accessPage.next')}</button>
    </div>
  </>;
}
