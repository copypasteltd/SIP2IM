import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { request } from '../../api/client';
import { activeSession } from '../../stores/session';

type Recording = { id: string; kind: string; platform: string | null; peer: string | null; deviceName: string; startedAt: number;
  answeredAt: number | null; endedAt: number | null; bytes: number | null; complete: boolean | null; durationSec: number | null; apiAccount: string | null };

async function audioUrl(id: string): Promise<string> {
  const session = activeSession();
  const res = await fetch('/api/recordings/' + encodeURIComponent(id) + '/audio', { headers: session ? { Authorization: 'Bearer ' + session.token } : {}, cache: 'no-store' });
  if (!res.ok) throw new Error(String(res.status));
  return URL.createObjectURL(await res.blob());
}

/** Call recordings (D18, D25): play, download and delete; nothing is deleted automatically. */
export function RecordingsTab() {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [number, setNumber] = useState('');
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [playing, setPlaying] = useState<{ id: string; url: string } | null>(null);
  const cursor = cursors.at(-1) ?? null;
  const list = useQuery({ queryKey: ['recordings', filter, cursor], queryFn: async ({ signal }) => {
    const q = new URLSearchParams({ limit: '50' });
    if (filter) q.set('number', filter);
    if (cursor) q.set('cursor', cursor);
    return request<Recording[]>('/api/recordings?' + q.toString(), { signal, cache: 'no-store' });
  } });
  useEffect(() => () => { if (playing) URL.revokeObjectURL(playing.url); }, [playing]);
  const remove = useMutation({ retry: false, networkMode: 'always',
    mutationFn: async (ids: string[]) => (await request<{ deleted: number }>('/api/recordings/delete', { method: 'POST', body: { ids } })).data,
    onSuccess: () => { setSelected(new Set()); setPlaying(null); void client.invalidateQueries({ queryKey: ['recordings'] }); } });
  const play = async (id: string) => { try { setPlaying({ id, url: await audioUrl(id) }); } catch { window.alert(t('accessPage.failed')); } };
  const download = async (id: string) => {
    try { const url = await audioUrl(id); const a = document.createElement('a'); a.href = url; a.download = id + '.wav'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
    catch { window.alert(t('accessPage.failed')); }
  };
  const del = (ids: string[]) => { if (ids.length && window.confirm(t('accessPage.confirmDeleteRecordings', { count: ids.length }))) remove.mutate(ids); };
  const time = (ms: number) => new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short', timeStyle: 'medium' }).format(ms);
  const rows = list.data?.data ?? [];
  const toggle = (id: string) => { const next = new Set(selected); if (next.has(id)) next.delete(id); else next.add(id); setSelected(next); };
  return <>
    <p>{t('accessPage.recordingsHelp')}</p>
    <div className="action-row">
      <label>{t('accessPage.number')}<input value={number} maxLength={32} onChange={e => setNumber(e.target.value)}/></label>
      <button type="button" onClick={() => { setFilter(number.trim()); setCursors([null]); }}>{t('accessPage.filter')}</button>
      <button type="button" className="secondary danger" disabled={!selected.size || remove.isPending} onClick={() => del([...selected])}>
        {t('accessPage.deleteSelected', { count: selected.size })}</button>
    </div>
    {playing && <audio controls autoPlay src={playing.url} aria-label={t('accessPage.player')}><track kind="captions"/></audio>}
    {list.isPending ? <p role="status">{t('loading')}</p> : list.isError ? <p role="alert">{t('loadError')}</p> : rows.length === 0 ? <p>{t('accessPage.noRecordings')}</p> :
      <table className="table"><thead><tr><th><input type="checkbox" aria-label={t('accessPage.selectAll')} checked={rows.every(r => selected.has(r.id))}
        onChange={e => setSelected(e.target.checked ? new Set(rows.map(r => r.id)) : new Set())}/></th>
        <th>{t('accessPage.time')}</th><th>{t('accessPage.number')}</th><th>{t('accessPage.via')}</th><th>{t('accessPage.duration')}</th><th>{t('accessPage.actions')}</th></tr></thead>
        <tbody>{rows.map(r => <tr key={r.id}>
          <td><input type="checkbox" aria-label={t('accessPage.selectOne', { id: r.id })} checked={selected.has(r.id)} onChange={() => toggle(r.id)}/></td>
          <td>{time(r.startedAt)}</td><td>{r.peer ?? t('unknown')}</td>
          <td>{r.deviceName} · {r.kind === 'platform_in' ? '←' : '→'} {r.platform ?? ''}{r.apiAccount ? ' · ' + r.apiAccount : ''}</td>
          <td>{r.durationSec != null ? r.durationSec + 's' : '—'}{r.complete === false ? ' · ' + t('accessPage.incomplete') : ''}</td>
          <td><div className="action-row">
            <button type="button" className="secondary" onClick={() => void play(r.id)}>{t('accessPage.play')}</button>
            <button type="button" className="secondary" onClick={() => void download(r.id)}>{t('accessPage.download')}</button>
            <button type="button" className="secondary danger" disabled={remove.isPending} onClick={() => del([r.id])}>{t('accessPage.delete')}</button></div></td>
        </tr>)}</tbody></table>}
    {remove.isError && <p role="alert" className="form-error">{t('accessPage.failed')}</p>}
    <div className="action-row">
      <button type="button" className="secondary" disabled={cursors.length < 2} onClick={() => setCursors(cursors.slice(0, -1))}>{t('accessPage.prev')}</button>
      <button type="button" className="secondary" disabled={!list.data?.nextCursor} onClick={() => setCursors([...cursors, list.data!.nextCursor ?? null])}>{t('accessPage.next')}</button>
    </div>
  </>;
}
