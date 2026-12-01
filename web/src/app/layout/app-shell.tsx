import { useId } from 'react';
import { useQuery } from '@tanstack/react-query';
import { NavLink, Outlet } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Status } from '../../components/ui/status';
import { useConnection } from '../../realtime/use-admin-socket';
import { ApiError, request } from '../../api/client';
import { api } from '../../api/endpoints';
import { clearSession, useSession } from '../../stores/session';
import { retireLocaleForSignOut, useSessionLocale } from '../session-locale';
import { AlertNavLink } from './alert-nav-indicator';
import { SidebarNavigation } from './sidebar-navigation';
import { AccountBanner } from './account-banner';

const routes = ['dashboard','devices','sms','calls','channels','access','commands','alerts','settings'] as const;
const adapters = ['qq', 'telegram'] as const;
type Health = { adapters?: Partial<Record<typeof adapters[number], string>> };

export function AppShell() {
  const { t } = useTranslation();
  const connection = useConnection(state => state.state);
  const locale = useSessionLocale();
  const { session, version, signingOut, feedback } = locale;
  const feedbackId = useId();
  const health = useQuery({ queryKey: ['health'], queryFn: ({ signal }) => request<Health>('/api/health', { auth: false, signal }), refetchInterval: 30_000 });

  async function signOut() {
    if (!session || !retireLocaleForSignOut(session, version)) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    let confirmed = false;
    try {
      if (useSession.getState().version !== version) return;
      await api.logout(controller.signal);
      confirmed = true;
    } catch (error) {
      // HTTP 401 means this token is already invalid. Other failures cannot
      // prove server-side revocation, even though we can sign out locally.
      confirmed = error instanceof ApiError && error.status === 401;
    } finally {
      clearTimeout(timeout);
      if (useSession.getState().version === version) clearSession(session, confirmed ? undefined : 'logout-unconfirmed');
    }
  }
  return <div className="shell"><a className="skip" href="#main">{t('skip')}</a>
    <aside className="sidebar"><div className="brand"><span className="brand-mark" aria-hidden="true"/><div><strong>{t('brand')}</strong><small>{t('subtitle')}</small></div></div>
      <SidebarNavigation>{routes.map(route => route === 'alerts'
        ? <AlertNavLink key={route} session={session} version={version} enabled={!signingOut}/>
        : <NavLink className="nav-link" key={route} to={'/' + route}>{t(route)}</NavLink>)}</SidebarNavigation>
    </aside>
    <div className="workspace"><header className="status-bar"><div className="status-items">
      {adapters.map(platform => {
        const reported = health.isError ? undefined : health.data?.data?.adapters?.[platform];
        return <span key={platform}>{platform === 'qq' ? 'QQ' : 'Telegram'} <Status semantic={reported === 'online' ? 'ok' : 'unk'}>{t(reported === 'online' ? 'capability.adapterReachable' : reported === 'offline' ? 'capability.adapterNotReachable' : 'capability.adapterNotObserved')}</Status></span>;
      })}
      <span className="connection"><Status semantic={connection === 'connected' ? 'ok' : 'warn'}>{t(connection === 'connected' ? 'connectionEstablished' : connection === 'connecting' ? 'capability.connecting' : 'disconnected')}</Status></span>
    </div><div><div className="action-row">
      <label className="language"><span>{t('language')}</span>
        <select value={locale.language} disabled={locale.disabled} aria-describedby={feedback ? feedbackId : undefined}
          onChange={event => { locale.save(event.currentTarget.value); }}>
          <option value="zh-CN" lang="zh-CN">简体中文</option><option value="zh-HK" lang="zh-HK">繁體中文（香港）</option><option value="en" lang="en">English</option>
        </select>
      </label><button type="button" className="secondary" disabled={signingOut} onClick={() => { void signOut(); }}>{t(signingOut ? 'auth.signingOut' : 'auth.logout')}</button>
    </div>{feedback && <p id={feedbackId} className={locale.error ? 'form-error' : undefined} role={locale.error ? 'alert' : 'status'}>{t(feedback)}</p>}</div></header>
    <AccountBanner/><main id="main" tabIndex={-1}><Outlet/></main></div>
  </div>;
}
