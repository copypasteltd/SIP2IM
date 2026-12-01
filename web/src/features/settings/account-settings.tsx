import { useId, useState, type FormEvent } from 'react';
import { useSyncExternalStore } from 'react';
import { setThemePreference, subscribeTheme, themePreference, type ThemePreference } from '../../lib/theme';
import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { request } from '../../api/client';
import { useSessionLocale } from '../../app/session-locale';
import { ErrorMessage } from '../../components/ui/error-message';
import { activeSession, clearSession } from '../../stores/session';

function AccountLocaleSettings() {
  const { t } = useTranslation();
  const locale = useSessionLocale();
  const [draft, setDraft] = useState<{ version: number; writeId: number; value: string } | null>(null);
  const feedbackId = useId();
  const value = draft?.version === locale.version && draft.writeId === locale.writeId ? draft.value : locale.language;
  return <form className="panel" onSubmit={event => { event.preventDefault(); locale.save(value); }}>
    <h2>{t('account.interface')}</h2>
    <label className="field">{t('language')}
      <select value={value} disabled={locale.disabled} aria-describedby={locale.feedback ? feedbackId : undefined}
        onChange={event => setDraft({ version: locale.version, writeId: locale.writeId, value: event.currentTarget.value })}>
        <option value="zh-CN" lang="zh-CN">简体中文</option><option value="zh-HK" lang="zh-HK">繁體中文（香港）</option><option value="en" lang="en">English</option><option value="ru" lang="ru">Русский</option>
      </select>
    </label>
    <button type="submit" className="secondary" disabled={locale.disabled}>{t('action.save')}</button>
    {locale.feedback && <p id={feedbackId} className={locale.error ? 'form-error' : undefined}>{t(locale.feedback)}</p>}
  </form>;
}

export function AccountSettings() {
  const { t } = useTranslation();
  const [oldPassword, setOld] = useState('');
  const [newPassword, setNew] = useState('');
  const theme = useSyncExternalStore(subscribeTheme, themePreference, () => 'system' as const);
  const password = useMutation({ retry: false, networkMode: 'always', mutationFn: async () => {
    const session = activeSession();
    await request('/api/auth/password', { method: 'PUT', body: { oldPassword, newPassword } });
    setOld(''); setNew('');
    if (session) clearSession(session, 'password-changed');
  } });
  function savePassword(event: FormEvent) { event.preventDefault(); password.mutate(); }
  return <><AccountLocaleSettings/>
    <section className="panel"><h2>{t('account.theme')}</h2>
      <label className="field">{t('account.theme')}<select value={theme} onChange={event => { setThemePreference(event.currentTarget.value as ThemePreference); }}>
        <option value="system">{t('account.system')}</option><option value="light">{t('account.light')}</option><option value="dark">{t('account.dark')}</option>
      </select></label>
    </section>
    <form className="panel" onSubmit={savePassword}><h2>{t('account.changePassword')}</h2>
      <label className="field">{t('account.oldPassword')}<input type="password" autoComplete="current-password" required value={oldPassword} onChange={event => setOld(event.currentTarget.value)}/></label>
      <label className="field">{t('account.newPassword')}<input type="password" autoComplete="new-password" minLength={10} required value={newPassword} onChange={event => setNew(event.currentTarget.value)}/></label>
      <button className="secondary" disabled={password.isPending}>{t('action.save')}</button><ErrorMessage error={password.error}/>
      {password.isSuccess && <p role="status">{t('account.saved')}</p>}
    </form>
  </>;
}

