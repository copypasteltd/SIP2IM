import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { accessApi, type AccessSettings } from './api';
import { AccountsTab, simLabel } from './accounts';
import { RecordsTab } from './records';
import { RecordingsTab } from './recordings';

const tabs = ['accounts', 'sessions', 'records', 'recordings', 'routes', 'settings', 'info'] as const;
type Tab = typeof tabs[number];

function SessionsTab() {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const sessions = useQuery({ queryKey: ['access', 'sessions'], queryFn: ({ signal }) => accessApi.sessions(signal), refetchInterval: 10_000 });
  const accounts = useQuery({ queryKey: ['access', 'accounts'], queryFn: ({ signal }) => accessApi.accounts(signal) });
  const kick = useMutation({ retry: false, networkMode: 'always', mutationFn: (id: string) => accessApi.kick(id),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['access', 'sessions'] }) });
  if (sessions.isPending) return <p role="status">{t('loading')}</p>;
  if (sessions.isError) return <p role="alert">{t('loadError')}</p>;
  if (sessions.data.length === 0) return <p>{t('accessPage.noSessions')}</p>;
  const name = (id: string) => accounts.data?.find(a => a.id === id)?.name ?? id;
  return <table className="table"><thead><tr><th>{t('accessPage.name')}</th><th>{t('accessPage.protocol')}</th><th>{t('accessPage.remote')}</th>
    <th>{t('accessPage.detail')}</th><th>{t('accessPage.since')}</th><th>{t('accessPage.actions')}</th></tr></thead>
    <tbody>{sessions.data.map(s => <tr key={s.id}><td>{name(s.accountId)}</td><td>{s.protocol.toUpperCase()}</td><td>{s.remote ?? t('unknown')}</td>
      <td>{s.detail}</td><td>{new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short', timeStyle: 'medium' }).format(s.since)}</td>
      <td><button type="button" className="secondary danger" disabled={kick.isPending} onClick={() => kick.mutate(s.id)}>{t('accessPage.kick')}</button></td></tr>)}</tbody></table>;
}

function RoutesTab() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const routes = useQuery({ queryKey: ['access', 'routes'], queryFn: ({ signal }) => accessApi.routes(signal) });
  const accounts = useQuery({ queryKey: ['access', 'accounts'], queryFn: ({ signal }) => accessApi.accounts(signal) });
  const save = useMutation({ retry: false, networkMode: 'always', mutationFn: ({ simId, target }: { simId: string; target: string | null }) => accessApi.setRoute(simId, target),
    onSuccess: data => client.setQueryData(['access', 'routes'], data) });
  if (routes.isPending) return <p role="status">{t('loading')}</p>;
  if (routes.isError) return <p role="alert">{t('loadError')}</p>;
  const callers = (accounts.data ?? []).filter(a => a.permissions.callIn && a.credentials.sip);
  return <>
    <p>{t('accessPage.routesHelp')}</p>
    <table className="table"><thead><tr><th>{t('accessPage.sim')}</th><th>{t('accessPage.callTarget')}</th></tr></thead>
      <tbody>{routes.data.map(r => <tr key={r.simId}><td>{simLabel(r)}</td><td>
        <select aria-label={t('accessPage.callTargetFor', { sim: simLabel(r) })} value={r.callTargetAccountId ?? ''} disabled={save.isPending}
          onChange={e => save.mutate({ simId: r.simId, target: e.target.value || null })}>
          <option value="">{t('accessPage.voicePlatform')}</option>
          {callers.map(a => <option key={a.id} value={a.id}>{t('accessPage.sipAccount', { name: a.name, login: a.credentials.sip!.login })}</option>)}
        </select></td></tr>)}</tbody></table>
    {save.isError && <p role="alert" className="form-error">{t('accessPage.failed')}</p>}
  </>;
}

function SettingsTab() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const settings = useQuery({ queryKey: ['access', 'settings'], queryFn: ({ signal }) => accessApi.settings(signal) });
  const [draft, setDraft] = useState<{ smsQueueLimit: string; recordRetentionDays: string; recordingEnabled: boolean } | null>(null);
  useEffect(() => { if (settings.data && !draft) setDraft({ smsQueueLimit: String(settings.data.smsQueueLimit),
    recordRetentionDays: String(settings.data.recordRetentionDays), recordingEnabled: settings.data.recordingEnabled }); }, [settings.data, draft]);
  const save = useMutation({ retry: false, networkMode: 'always', mutationFn: (body: AccessSettings) => accessApi.saveSettings(body),
    onSuccess: data => client.setQueryData(['access', 'settings'], data) });
  if (settings.isPending || !draft) return <p role="status">{t('loading')}</p>;
  if (settings.isError) return <p role="alert">{t('loadError')}</p>;
  const limit = Number(draft.smsQueueLimit), days = Number(draft.recordRetentionDays);
  const valid = Number.isInteger(limit) && limit >= 1 && limit <= 10000 && Number.isInteger(days) && days >= 1 && days <= 3650;
  const submit = (e: FormEvent) => { e.preventDefault(); if (valid) save.mutate({ smsQueueLimit: limit, recordRetentionDays: days, recordingEnabled: draft.recordingEnabled }); };
  return <form onSubmit={submit}>
    <label className="field">{t('accessPage.smsQueueLimit')}<input inputMode="numeric" value={draft.smsQueueLimit} onChange={e => setDraft({ ...draft, smsQueueLimit: e.target.value })}/></label>
    <p>{t('accessPage.smsQueueLimitHelp')}</p>
    <label className="field">{t('accessPage.recordRetentionDays')}<input inputMode="numeric" value={draft.recordRetentionDays} onChange={e => setDraft({ ...draft, recordRetentionDays: e.target.value })}/></label>
    <label style={{ display: 'block' }}><input type="checkbox" checked={draft.recordingEnabled} onChange={e => setDraft({ ...draft, recordingEnabled: e.target.checked })}/> {t('accessPage.recordingEnabled')}</label>
    <p>{t('accessPage.recordingHelp')}</p>
    {!valid && <p role="alert" className="form-error">{t('accessPage.invalidNumber')}</p>}
    {save.isError && <p role="alert" className="form-error">{t('accessPage.failed')}</p>}
    {save.isSuccess && <p role="status">{t('accessPage.saved')}</p>}
    <div className="action-row"><button type="submit" disabled={save.isPending || !valid}>{t('accessPage.save')}</button></div>
  </form>;
}

function InfoTab() {
  const { t } = useTranslation();
  const info = useQuery({ queryKey: ['access', 'info'], queryFn: ({ signal }) => accessApi.info(signal) });
  if (info.isPending) return <p role="status">{t('loading')}</p>;
  if (info.isError) return <p role="alert">{t('loadError')}</p>;
  const i = info.data;
  const state = (on: boolean) => t(on ? 'accessPage.listening' : 'accessPage.notEnabled');
  return <dl className="channel-readback">
    <dt>{t('accessPage.host')}</dt><dd><code>{i.host}</code></dd>
    <dt>SMPP</dt><dd><code>{i.host}:{i.smppPort}</code>（TCP，v3.4，{state(i.smppEnabled)}）</dd>
    <dt>SIP</dt><dd><code>{i.host}:{i.sipPort}</code>（UDP / TCP，{state(i.sipEnabled)}）</dd>
    <dt>RTP</dt><dd>UDP {i.rtpStart}–{i.rtpEnd}</dd>
    <dt>{t('accessPage.realm')}</dt><dd><code>{i.realm}</code></dd>
    <dt>{t('accessPage.noTls')}</dt><dd>{t('accessPage.noTlsHelp')}</dd>
  </dl>;
}

/** External SIP / SMPP access management (docs/20261201 §5). */
export function AccessPage() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>('accounts');
  return <>
    <h1>{t('accessPage.title')}</h1>
    <p>{t('accessPage.help')}</p>
    <div className="action-row" role="tablist">{tabs.map(name => <button key={name} type="button" role="tab" aria-selected={tab === name}
      className={tab === name ? undefined : 'secondary'} onClick={() => setTab(name)}>{t('accessPage.tab.' + name)}</button>)}</div>
    <section className="panel" role="tabpanel">
      {tab === 'accounts' && <AccountsTab/>}
      {tab === 'sessions' && <SessionsTab/>}
      {tab === 'records' && <RecordsTab/>}
      {tab === 'recordings' && <RecordingsTab/>}
      {tab === 'routes' && <RoutesTab/>}
      {tab === 'settings' && <SettingsTab/>}
      {tab === 'info' && <InfoTab/>}
    </section>
  </>;
}
