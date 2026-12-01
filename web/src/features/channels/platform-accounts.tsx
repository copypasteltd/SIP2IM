import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, request } from '../../api/client';

type Telegram = { enabled: boolean; apiId: number | null; apiHashSet: boolean; accountId: number | null;
  textEnabled: boolean; smsCommandsEnabled: boolean; smsForwardEnabled: boolean; alertPushEnabled: boolean };
type Qq = { enabled: boolean; smsCommandsEnabled: boolean; smsForwardEnabled: boolean };
export type PlatformConfig = { telegram: Telegram; qq: Qq };
type TelegramDraft = { enabled: boolean; apiId: string; apiHash: string; accountId: string; textEnabled: boolean;
  smsCommandsEnabled: boolean; smsForwardEnabled: boolean; alertPushEnabled: boolean };

const number = (value: string) => value.trim() === '' ? null : /^[1-9][0-9]{0,15}$/.test(value.trim()) ? Number(value.trim()) : NaN;
const telegramDraft = (c: Telegram): TelegramDraft => ({ enabled: c.enabled, apiId: c.apiId?.toString() ?? '', apiHash: '',
  accountId: c.accountId?.toString() ?? '', textEnabled: c.textEnabled, smsCommandsEnabled: c.smsCommandsEnabled,
  smsForwardEnabled: c.smsForwardEnabled, alertPushEnabled: c.alertPushEnabled });
// The API takes both platforms at once; the platform not being edited is sent back exactly as the server reported it.
const telegramBody = (t: Telegram | TelegramDraft) => 'apiHashSet' in t
  ? { enabled: t.enabled, apiId: t.apiId, accountId: t.accountId, textEnabled: t.textEnabled, smsCommandsEnabled: t.smsCommandsEnabled, smsForwardEnabled: t.smsForwardEnabled, alertPushEnabled: t.alertPushEnabled }
  : { enabled: t.enabled, apiId: number(t.apiId), ...(t.apiHash ? { apiHash: t.apiHash } : {}), accountId: number(t.accountId), textEnabled: t.textEnabled,
    smsCommandsEnabled: t.smsCommandsEnabled, smsForwardEnabled: t.smsForwardEnabled, alertPushEnabled: t.alertPushEnabled };

function usePlatformConfig() {
  return useQuery({ queryKey: ['platform-config'], queryFn: async ({ signal }) => (await request<PlatformConfig>('/api/platform-config', { signal, cache: 'no-store' })).data });
}
function useSave() {
  const client = useQueryClient();
  return useMutation({
    retry: false, networkMode: 'always',
    mutationFn: async (body: { telegram: ReturnType<typeof telegramBody>; qq: Qq }) =>
      (await request<PlatformConfig & { restarting: boolean }>('/api/platform-config', { method: 'PUT', body })).data,
    onSuccess: data => { client.setQueryData(['platform-config'], data); void client.invalidateQueries({ queryKey: ['platform-config'] }); },
  });
}

function Toggle({ label, hint, checked, disabled, onChange }: { label: string; hint?: string; checked: boolean; disabled: boolean; onChange: (v: boolean) => void }) {
  const id = useId();
  return <div className="toggle-row">
    <input id={id} type="checkbox" role="switch" className="switch" checked={checked} disabled={disabled} aria-describedby={hint ? id + '-hint' : undefined} onChange={e => onChange(e.target.checked)}/>
    <label htmlFor={id}>{label}</label>
    {hint && <small id={id + '-hint'}>{hint}</small>}
  </div>;
}

function Outcome({ save, invalid }: { save: ReturnType<typeof useSave>; invalid?: boolean }) {
  const { t } = useTranslation();
  const failed = save.error instanceof ApiError ? save.error : null;
  return <>
    {invalid && <p role="alert" className="form-error">{t('platformAccounts.invalidNumber')}</p>}
    {failed && <p role="alert" className="form-error">{t(failed.status === 400 ? 'platformAccounts.rejected' : 'platformAccounts.failed')}</p>}
    {save.isSuccess && <p role="status" className="form-ok">{t('platformAccounts.saved')}</p>}
  </>;
}

/** Telegram bridge account: API credentials, account ID and private-chat features (D10). Saving restarts the services. */
export function TelegramSettings() {
  const { t } = useTranslation();
  const query = usePlatformConfig();
  const save = useSave();
  const [draft, setDraft] = useState<TelegramDraft | null>(null);
  const [invalid, setInvalid] = useState(false);
  useEffect(() => { if (query.data && draft === null) setDraft(telegramDraft(query.data.telegram)); }, [query.data, draft]);
  useEffect(() => { if (save.data) setDraft(telegramDraft(save.data.telegram)); }, [save.data]);
  if (query.isError) return <p role="alert">{t('loadError')}</p>;
  if (query.isPending || draft === null) return <p role="status">{t('loading')}</p>;
  const set = <K extends keyof TelegramDraft>(key: K, value: TelegramDraft[K]) => { setDraft({ ...draft, [key]: value }); setInvalid(false); };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if ([number(draft.apiId), number(draft.accountId)].some(value => Number.isNaN(value))) { setInvalid(true); return; }
    save.mutate({ telegram: telegramBody(draft), qq: query.data.qq });
  };
  const busy = save.isPending;
  return <form className="platform-form" onSubmit={submit} aria-label={t('platformAccounts.telegramTitle')}>
    <Toggle label={t('platformAccounts.enabled')} checked={draft.enabled} disabled={busy} onChange={v => set('enabled', v)}/>
    <fieldset className="form-group" disabled={busy}>
      <legend>{t('platformAccounts.credentials')}</legend>
      <div className="form-grid">
        <label className="field">{t('platformAccounts.apiId')}<input inputMode="numeric" value={draft.apiId} onChange={e => set('apiId', e.target.value)}/></label>
        <label className="field">{t('platformAccounts.apiHash')}<input type="password" autoComplete="off" value={draft.apiHash}
          placeholder={query.data.telegram.apiHashSet ? t('platformAccounts.secretSet') : ''} onChange={e => set('apiHash', e.target.value)}/></label>
      </div>
      <label className="field">{t('platformAccounts.accountId')}<input inputMode="numeric" value={draft.accountId} aria-describedby="tg-account-help" onChange={e => set('accountId', e.target.value)}/></label>
      <small className="field-hint" id="tg-account-help">{t('platformAccounts.accountIdHelp')}</small>
    </fieldset>
    <fieldset className="form-group">
      <legend>{t('platformAccounts.features')}</legend>
      <Toggle label={t('platformAccounts.textEnabled')} checked={draft.textEnabled} disabled={busy} onChange={v => set('textEnabled', v)}/>
      <Toggle label={t('platformAccounts.smsCommandsEnabled')} checked={draft.smsCommandsEnabled} disabled={busy} onChange={v => set('smsCommandsEnabled', v)}/>
      <Toggle label={t('platformAccounts.smsForwardEnabled')} checked={draft.smsForwardEnabled} disabled={busy} onChange={v => set('smsForwardEnabled', v)}/>
      <Toggle label={t('platformAccounts.alertPushEnabled')} checked={draft.alertPushEnabled} disabled={busy} onChange={v => set('alertPushEnabled', v)}/>
    </fieldset>
    <Outcome save={save} invalid={invalid}/>
    <div className="form-actions"><span className="field-hint">{t('platformAccounts.restartNote')}</span>
      <button type="submit" className="button" disabled={busy}>{t('platformAccounts.saveTelegram')}</button></div>
  </form>;
}

/** QQ bridge switches. QQ itself signs in by QR code with the Login button. */
export function QqSettings() {
  const { t } = useTranslation();
  const query = usePlatformConfig();
  const save = useSave();
  const [draft, setDraft] = useState<Qq | null>(null);
  useEffect(() => { if (query.data && draft === null) setDraft({ ...query.data.qq }); }, [query.data, draft]);
  useEffect(() => { if (save.data) setDraft({ ...save.data.qq }); }, [save.data]);
  if (query.isError) return <p role="alert">{t('loadError')}</p>;
  if (query.isPending || draft === null) return <p role="status">{t('loading')}</p>;
  const busy = save.isPending;
  const set = (key: keyof Qq, value: boolean) => setDraft({ ...draft, [key]: value });
  return <form className="platform-form" aria-label={t('platformAccounts.qqTitle')} onSubmit={event => { event.preventDefault(); save.mutate({ telegram: telegramBody(query.data.telegram), qq: draft }); }}>
    <Toggle label={t('platformAccounts.qqEnabled')} hint={t('platformAccounts.qqLoginHint')} checked={draft.enabled} disabled={busy} onChange={v => set('enabled', v)}/>
    <fieldset className="form-group">
      <legend>{t('platformAccounts.features')}</legend>
      <Toggle label={t('platformAccounts.qqSmsCommandsEnabled')} checked={draft.smsCommandsEnabled} disabled={busy} onChange={v => set('smsCommandsEnabled', v)}/>
      <Toggle label={t('platformAccounts.qqSmsForwardEnabled')} checked={draft.smsForwardEnabled} disabled={busy} onChange={v => set('smsForwardEnabled', v)}/>
    </fieldset>
    <Outcome save={save}/>
    <div className="form-actions"><span className="field-hint">{t('platformAccounts.restartNote')}</span>
      <button type="submit" className="button" disabled={busy}>{t('platformAccounts.saveQq')}</button></div>
  </form>;
}

/** Both platform forms, used where a single settings view is wanted. */
export function PlatformAccounts() {
  return <><TelegramSettings/><QqSettings/></>;
}
