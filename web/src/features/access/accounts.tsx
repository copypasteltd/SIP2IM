import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../api/client';
import { accessApi, permissionKeys, type AccessAccount, type AccountInput, type SimRoute } from './api';

type Draft = { name: string; enabled: boolean; expires: string; note: string; permissions: AccessAccount['permissions'];
  allSims: boolean; simIds: string[]; ipAllow: string; defaultSimId: string; longSmsMode: 'udh' | 'payload' };
const empty: Draft = { name: '', enabled: true, expires: '', note: '', allSims: true, simIds: [], ipAllow: '', defaultSimId: '', longSmsMode: 'udh',
  permissions: { smsSend: false, smsReceive: false, callOut: false, callIn: false, sipMessage: false } };
const pad = (n: number) => String(n).padStart(2, '0');
const local = (ms: number) => { const d = new Date(ms); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()); };
const toDraft = (a: AccessAccount): Draft => ({ name: a.name, enabled: a.enabled, expires: a.expiresAt ? local(a.expiresAt) : '', note: a.note ?? '',
  permissions: a.permissions, allSims: a.allSims, simIds: a.simIds, ipAllow: a.ipAllow.join('\n'), defaultSimId: a.defaultSimId ?? '', longSmsMode: a.longSmsMode });
const toInput = (d: Draft): AccountInput & { name: string } => ({ name: d.name.trim(), enabled: d.enabled, expiresAt: d.expires ? new Date(d.expires).getTime() : null,
  note: d.note.trim() || null, permissions: d.permissions, allSims: d.allSims, simIds: d.allSims ? [] : d.simIds,
  ipAllow: d.ipAllow.split(/[\s,]+/).map(s => s.trim()).filter(Boolean), defaultSimId: d.defaultSimId || null, longSmsMode: d.longSmsMode });
export const simLabel = (s: SimRoute) => s.deviceName + ' · ' + (s.slot + 1) + (s.number ? ' · ' + s.number : '');

function errorText(t: (k: string) => string, error: unknown) {
  if (!(error instanceof ApiError)) return t('accessPage.failed');
  return t(error.code === 'NAME_TAKEN' ? 'accessPage.nameTaken' : error.code === 'LOGIN_TAKEN' ? 'accessPage.loginTaken' : error.status === 400 ? 'accessPage.rejected' : 'accessPage.failed');
}

function AccountForm({ account, sims, onDone }: { account: AccessAccount | null; sims: SimRoute[]; onDone: () => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [draft, setDraft] = useState<Draft>(account ? toDraft(account) : empty);
  const save = useMutation({ retry: false, networkMode: 'always',
    mutationFn: (d: Draft) => account ? accessApi.update(account.id, toInput(d)) : accessApi.create(toInput(d)),
    onSuccess: () => { void client.invalidateQueries({ queryKey: ['access'] }); onDone(); } });
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft({ ...draft, [k]: v });
  const submit = (e: FormEvent) => { e.preventDefault(); if (draft.name.trim()) save.mutate(draft); };
  return <form className="panel" onSubmit={submit} aria-label={t(account ? 'accessPage.editAccount' : 'accessPage.newAccount')}>
    <h3>{t(account ? 'accessPage.editAccount' : 'accessPage.newAccount')}</h3>
    <label className="field">{t('accessPage.name')}<input value={draft.name} maxLength={64} required onChange={e => set('name', e.target.value)}/></label>
    <label style={{ display: 'block' }}><input type="checkbox" checked={draft.enabled} onChange={e => set('enabled', e.target.checked)}/> {t('accessPage.enabled')}</label>
    <label className="field">{t('accessPage.expires')}<input type="datetime-local" value={draft.expires} onChange={e => set('expires', e.target.value)}/></label>
    <fieldset><legend>{t('accessPage.permissions')}</legend>
      {permissionKeys.map(k => <label key={k} style={{ display: 'block' }}><input type="checkbox" checked={draft.permissions[k]}
        onChange={e => set('permissions', { ...draft.permissions, [k]: e.target.checked })}/> {t('accessPage.perm.' + k)}</label>)}
    </fieldset>
    <fieldset><legend>{t('accessPage.sims')}</legend>
      <label style={{ display: 'block' }}><input type="checkbox" checked={draft.allSims} onChange={e => set('allSims', e.target.checked)}/> {t('accessPage.allSims')}</label>
      {!draft.allSims && sims.map(s => <label key={s.simId} style={{ display: 'block' }}><input type="checkbox" checked={draft.simIds.includes(s.simId)}
        onChange={e => set('simIds', e.target.checked ? [...draft.simIds, s.simId] : draft.simIds.filter(x => x !== s.simId))}/> {simLabel(s)}</label>)}
      <label className="field">{t('accessPage.defaultSim')}<select value={draft.defaultSimId} onChange={e => set('defaultSimId', e.target.value)}>
        <option value="">{t('accessPage.deviceDefaultSim')}</option>
        {sims.map(s => <option key={s.simId} value={s.simId}>{simLabel(s)}</option>)}
      </select></label>
    </fieldset>
    <label className="field">{t('accessPage.ipAllow')}<textarea rows={3} value={draft.ipAllow} placeholder="203.0.113.7&#10;10.0.0.0/8" onChange={e => set('ipAllow', e.target.value)}/></label>
    <p>{t('accessPage.ipAllowHelp')}</p>
    <label className="field">{t('accessPage.longSmsMode')}<select value={draft.longSmsMode} onChange={e => set('longSmsMode', e.target.value as Draft['longSmsMode'])}>
      <option value="udh">{t('accessPage.longSms.udh')}</option><option value="payload">{t('accessPage.longSms.payload')}</option></select></label>
    <label className="field">{t('accessPage.note')}<textarea rows={2} maxLength={500} value={draft.note} onChange={e => set('note', e.target.value)}/></label>
    {save.isError && <p role="alert" className="form-error">{errorText(t, save.error)}</p>}
    <div className="action-row"><button type="submit" disabled={save.isPending}>{t('accessPage.save')}</button>
      <button type="button" className="secondary" onClick={onDone}>{t('accessPage.cancel')}</button></div>
  </form>;
}

function Credentials({ account }: { account: AccessAccount }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [login, setLogin] = useState<Record<'smpp' | 'sip', string>>({ smpp: '', sip: '' });
  const [shown, setShown] = useState<{ kind: 'smpp' | 'sip'; login: string; password: string } | null>(null);
  const reset = useMutation({ retry: false, networkMode: 'always',
    mutationFn: ({ kind }: { kind: 'smpp' | 'sip' }) => accessApi.reset(account.id, kind, login[kind].trim() || undefined),
    onSuccess: (data, { kind }) => { setShown({ kind, ...data }); void client.invalidateQueries({ queryKey: ['access'] }); } });
  const revoke = useMutation({ retry: false, networkMode: 'always', mutationFn: (kind: 'smpp' | 'sip') => accessApi.revoke(account.id, kind),
    onSuccess: () => { setShown(null); void client.invalidateQueries({ queryKey: ['access'] }); } });
  return <div>
    {(['smpp', 'sip'] as const).map(kind => {
      const current = account.credentials[kind];
      return <div key={kind} className="action-row">
        <strong>{kind.toUpperCase()}</strong>
        <span>{current ? t('accessPage.login') + ': ' + current.login : t('accessPage.noCredential')}</span>
        <input aria-label={t('accessPage.loginFor', { kind: kind.toUpperCase() })} placeholder={current?.login ?? t('accessPage.loginAuto')} value={login[kind]}
          onChange={e => setLogin({ ...login, [kind]: e.target.value })} maxLength={kind === 'smpp' ? 16 : 32}/>
        <button type="button" className="secondary" disabled={reset.isPending}
          onClick={() => { if (!current || window.confirm(t('accessPage.confirmReset'))) reset.mutate({ kind }); }}>{t(current ? 'accessPage.resetSecret' : 'accessPage.issueSecret')}</button>
        {current && <button type="button" className="secondary danger" disabled={revoke.isPending}
          onClick={() => { if (window.confirm(t('accessPage.confirmRevoke'))) revoke.mutate(kind); }}>{t('accessPage.revoke')}</button>}
      </div>;
    })}
    {shown && <p role="status" className="notice">{t('accessPage.secretOnce', { kind: shown.kind.toUpperCase(), login: shown.login })} <code>{shown.password}</code></p>}
    {(reset.isError || revoke.isError) && <p role="alert" className="form-error">{errorText(t, reset.error ?? revoke.error)}</p>}
  </div>;
}

export function AccountsTab() {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const accounts = useQuery({ queryKey: ['access', 'accounts'], queryFn: ({ signal }) => accessApi.accounts(signal) });
  const sims = useQuery({ queryKey: ['access', 'routes'], queryFn: ({ signal }) => accessApi.routes(signal) });
  const [editing, setEditing] = useState<AccessAccount | 'new' | null>(null);
  const remove = useMutation({ retry: false, networkMode: 'always', mutationFn: (id: string) => accessApi.remove(id),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['access'] }) });
  if (accounts.isPending) return <p role="status">{t('loading')}</p>;
  if (accounts.isError) return <p role="alert">{t('loadError')}</p>;
  const date = (ms: number | null) => ms ? new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short', timeStyle: 'short' }).format(ms) : t('accessPage.never');
  return <>
    <div className="action-row"><button type="button" onClick={() => setEditing('new')}>{t('accessPage.newAccount')}</button></div>
    {editing && <AccountForm key={editing === 'new' ? 'new' : editing.id} account={editing === 'new' ? null : editing} sims={sims.data ?? []} onDone={() => setEditing(null)}/>}
    {accounts.data.length === 0 ? <p>{t('accessPage.noAccounts')}</p> :
      <table className="table"><thead><tr><th>{t('accessPage.name')}</th><th>{t('accessPage.status')}</th><th>{t('accessPage.permissions')}</th>
        <th>{t('accessPage.expires')}</th><th>{t('accessPage.credentials')}</th><th>{t('accessPage.actions')}</th></tr></thead>
        <tbody>{accounts.data.map(a => <tr key={a.id}>
          <td>{a.name}{a.note ? <><br/><small>{a.note}</small></> : null}</td>
          <td>{t(a.enabled ? 'accessPage.enabled' : 'accessPage.disabled')}</td>
          <td>{permissionKeys.filter(k => a.permissions[k]).map(k => t('accessPage.perm.' + k)).join('、') || t('accessPage.none')}</td>
          <td>{date(a.expiresAt)}</td>
          <td><Credentials account={a}/></td>
          <td><div className="action-row"><button type="button" className="secondary" onClick={() => setEditing(a)}>{t('accessPage.edit')}</button>
            <button type="button" className="secondary danger" disabled={remove.isPending}
              onClick={() => { if (window.confirm(t('accessPage.confirmDelete', { name: a.name }))) remove.mutate(a.id); }}>{t('accessPage.delete')}</button></div></td>
        </tr>)}</tbody></table>}
  </>;
}
