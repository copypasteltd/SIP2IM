import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, request } from '../../api/client';

type Telegram = { enabled: boolean; apiId: number | null; apiHashSet: boolean; accountId: number | null;
  textEnabled: boolean; smsCommandsEnabled: boolean; smsForwardEnabled: boolean; alertPushEnabled: boolean };
export type PlatformConfig = { telegram: Telegram; qq: { enabled: boolean; smsCommandsEnabled: boolean; smsForwardEnabled: boolean } };
type Draft = { enabled: boolean; apiId: string; apiHash: string; accountId: string; textEnabled: boolean;
  smsCommandsEnabled: boolean; smsForwardEnabled: boolean; alertPushEnabled: boolean; qqEnabled: boolean;
  qqSmsCommandsEnabled: boolean; qqSmsForwardEnabled: boolean };

const toDraft = (c: PlatformConfig): Draft => ({ enabled: c.telegram.enabled, apiId: c.telegram.apiId?.toString() ?? '',
  apiHash: '', accountId: c.telegram.accountId?.toString() ?? '', textEnabled: c.telegram.textEnabled,
  smsCommandsEnabled: c.telegram.smsCommandsEnabled, smsForwardEnabled: c.telegram.smsForwardEnabled,
  alertPushEnabled: c.telegram.alertPushEnabled, qqEnabled: c.qq.enabled,
  qqSmsCommandsEnabled: c.qq.smsCommandsEnabled, qqSmsForwardEnabled: c.qq.smsForwardEnabled });
const number = (value: string) => value.trim() === '' ? null : /^[1-9][0-9]{0,15}$/.test(value.trim()) ? Number(value.trim()) : NaN;

/** Admin-console platform account settings (D10). Saving restarts the services to apply them. */
export function PlatformAccounts() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const query = useQuery({ queryKey: ['platform-config'], queryFn: async ({ signal }) => (await request<PlatformConfig>('/api/platform-config', { signal, cache: 'no-store' })).data });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [invalid, setInvalid] = useState(false);
  useEffect(() => { if (query.data && draft === null) setDraft(toDraft(query.data)); }, [query.data, draft]);
  const save = useMutation({
    retry: false, networkMode: 'always',
    mutationFn: async (value: Draft) => (await request<PlatformConfig & { restarting: boolean }>('/api/platform-config', { method: 'PUT', body: {
      telegram: { enabled: value.enabled, apiId: number(value.apiId), ...(value.apiHash ? { apiHash: value.apiHash } : {}),
        accountId: number(value.accountId), textEnabled: value.textEnabled, smsCommandsEnabled: value.smsCommandsEnabled,
        smsForwardEnabled: value.smsForwardEnabled, alertPushEnabled: value.alertPushEnabled },
      qq: { enabled: value.qqEnabled, smsCommandsEnabled: value.qqSmsCommandsEnabled, smsForwardEnabled: value.qqSmsForwardEnabled },
    } })).data,
    onSuccess: data => { setDraft(toDraft(data)); void client.invalidateQueries({ queryKey: ['platform-config'] }); },
  });
  if (query.isPending || draft === null) return <section className="panel"><p role="status">{t('loading')}</p></section>;
  if (query.isError) return <section className="panel"><p role="alert">{t('loadError')}</p></section>;
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => { setDraft({ ...draft, [key]: value }); setInvalid(false); };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if ([number(draft.apiId), number(draft.accountId)].some(value => Number.isNaN(value))) { setInvalid(true); return; }
    save.mutate(draft);
  };
  const check = (key: 'enabled' | 'textEnabled' | 'smsCommandsEnabled' | 'smsForwardEnabled' | 'alertPushEnabled' | 'qqEnabled' | 'qqSmsCommandsEnabled' | 'qqSmsForwardEnabled') =>
    <label style={{ display: 'block' }}><input type="checkbox" checked={draft[key]} disabled={save.isPending} onChange={e => set(key, e.target.checked)}/> {t('platformAccounts.' + key)}</label>;
  const failed = save.error instanceof ApiError ? save.error : null;
  return <form className="panel" onSubmit={submit}>
    <h2>{t('platformAccounts.title')}</h2>
    <p>{t('platformAccounts.help')}</p>
    <h3>Telegram</h3>
    {check('enabled')}
    <label className="field">{t('platformAccounts.apiId')}<input inputMode="numeric" value={draft.apiId} disabled={save.isPending} onChange={e => set('apiId', e.target.value)}/></label>
    <label className="field">{t('platformAccounts.apiHash')}<input type="password" autoComplete="off" value={draft.apiHash}
      placeholder={query.data.telegram.apiHashSet ? t('platformAccounts.secretSet') : ''} disabled={save.isPending} onChange={e => set('apiHash', e.target.value)}/></label>
    <label className="field">{t('platformAccounts.accountId')}<input inputMode="numeric" value={draft.accountId} disabled={save.isPending} onChange={e => set('accountId', e.target.value)}/></label>
    <p>{t('platformAccounts.accountIdHelp')}</p>
    {check('textEnabled')}{check('smsCommandsEnabled')}{check('smsForwardEnabled')}{check('alertPushEnabled')}
    <h3>QQ</h3>
    {check('qqEnabled')}{check('qqSmsCommandsEnabled')}{check('qqSmsForwardEnabled')}
    {invalid && <p role="alert" className="form-error">{t('platformAccounts.invalidNumber')}</p>}
    {failed && <p role="alert" className="form-error">{t(failed.status === 400 ? 'platformAccounts.rejected' : 'platformAccounts.failed')}</p>}
    {save.isSuccess && <p role="status">{t('platformAccounts.saved')}</p>}
    <div className="action-row"><button type="submit" disabled={save.isPending}>{t('platformAccounts.save')}</button></div>
  </form>;
}
