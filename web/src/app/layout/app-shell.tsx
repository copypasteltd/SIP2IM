import { useEffect, useId, useState, useSyncExternalStore } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Status } from '../../components/ui/status';
import { useConnection } from '../../realtime/use-admin-socket';
import { ApiError } from '../../api/client';
import { projectBusinessHealth, useBusinessChannels } from '../../api/business-health';
import '../../features/channels/channel-readback.css';
import { api } from '../../api/endpoints';
import { clearSession, useSession } from '../../stores/session';
import { retireLocaleForSignOut, useSessionLocale } from '../session-locale';
import { AlertNavLink } from './alert-nav-indicator';
import { SidebarNavigation } from './sidebar-navigation';
import { AccountBanner } from './account-banner';
import { Icon, type IconName } from '../../components/ui/icon';
import { CommandPalette, type PaletteRoute } from './command-palette';
import { cycleTheme, resolvedTheme, subscribeTheme, themePreference } from '../../lib/theme';

const routes = ['dashboard','devices','sms','calls','channels','email','access','commands','alerts','settings'] as const;
// Icons and "G <key>" shortcuts (Graphite design spec §8.6).
const navMeta: Record<typeof routes[number], { icon: IconName; key: string }> = {
  dashboard: { icon: 'dashboard', key: 'd' }, devices: { icon: 'devices', key: 'v' }, sms: { icon: 'sms', key: 's' }, calls: { icon: 'calls', key: 'c' },
  channels: { icon: 'channels', key: 'p' }, email: { icon: 'mail', key: 'e' }, access: { icon: 'access', key: 'a' }, commands: { icon: 'commands', key: 'm' }, alerts: { icon: 'alerts', key: 'l' },
  settings: { icon: 'settings', key: ',' },
};
const paletteRoutes: PaletteRoute[] = routes.map(route => ({ route, ...navMeta[route] }));
const typing = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

function useShortcuts(openPalette: () => void) {
  const navigate = useNavigate();
  useEffect(() => {
    let pendingG = 0;
    function onKey(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k') { event.preventDefault(); openPalette(); return; }
      if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented || typing(event.target)) return;
      if (event.key === 'g' || event.key === 'G') { pendingG = performance.now(); return; }
      if (pendingG && performance.now() - pendingG < 1200) {
        pendingG = 0;
        const match = routes.find(route => navMeta[route].key === event.key.toLowerCase());
        if (match) { event.preventDefault(); navigate('/' + match); }
      }
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [navigate, openPalette]);
}

function ThemeToggle() {
  const { t } = useTranslation();
  const preference = useSyncExternalStore(subscribeTheme, themePreference, () => 'system' as const);
  const shown = resolvedTheme(preference);
  const label = t('shell.theme.' + preference);
  return <button type="button" className="icon-button" onClick={() => { cycleTheme(); }}
    aria-label={t('shell.toggleTheme') + ': ' + label} title={t('shell.toggleTheme') + ': ' + label}>
    <Icon name={preference === 'system' ? 'system' : shown === 'dark' ? 'moon' : 'sun'}/>
  </button>;
}
/** Top bar title: the section name, or a breadcrumb back to the section on detail pages (design spec §7). */
function TopbarTitle() {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const [section, detail] = pathname.split('/').filter(Boolean);
  const known = routes.find(route => route === section);
  if (!known) return <span className="topbar-title"/>;
  return detail
    ? <div className="topbar-title breadcrumb"><Link to={'/' + known} aria-label={t('shell.backTo', { section: t(known) })}>{t(known)}</Link><span aria-hidden="true">/</span><span className="crumb-current">{t('shell.detail')}</span></div>
    : <span className="topbar-title" aria-hidden="true">{t(known)}</span>;
}

function useDepth() {
  const { pathname } = useLocation();
  return pathname.split('/').filter(Boolean).length > 1 ? 'detail' : 'top';
}

const adapters = ['qq', 'telegram'] as const;

export function AppShell() {
  const { t } = useTranslation();
  const connection = useConnection(state => state.state);
  const locale = useSessionLocale();
  const { session, version, signingOut, feedback } = locale;
  const feedbackId = useId();
  const [palette, setPalette] = useState(false);
  const depth = useDepth();
  useShortcuts(() => setPalette(true));
  const health = useBusinessChannels();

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
    <aside className="sidebar"><div className="brand"><img className="brand-mark" src="/sip2im-mark.png?v=soft-pillow-02" alt="" width="28" height="28"/><div><strong>{t('brand')}</strong><small>{t('subtitle')}</small></div></div>
      <SidebarNavigation>{routes.map(route => route === 'alerts'
        ? <AlertNavLink key={route} session={session} version={version} enabled={!signingOut}/>
        : <NavLink className="nav-link" key={route} to={'/' + route}><Icon name={navMeta[route].icon}/><span className="nav-text">{t(route)}</span>
          <kbd className="nav-kbd" aria-hidden="true">G {navMeta[route].key.toUpperCase()}</kbd></NavLink>)}</SidebarNavigation>
      <div className="sidebar-footer">
        <div className="sidebar-account"><span className="avatar" aria-hidden="true">{(session?.username ?? '?').slice(0, 1).toUpperCase()}</span>
          <span className="sidebar-user">{session?.username}</span><ThemeToggle/>
          <button type="button" className="icon-button" disabled={signingOut} aria-label={t(signingOut ? 'auth.signingOut' : 'auth.logout')}
            title={t(signingOut ? 'auth.signingOut' : 'auth.logout')} onClick={() => { void signOut(); }}><Icon name="logout"/></button></div>
      </div>
    </aside>
    <div className="workspace" data-depth={depth}><header className="status-bar business-health-bar">
      <TopbarTitle/>
      <button type="button" className="palette-trigger" onClick={() => setPalette(true)} aria-keyshortcuts="Control+K Meta+K" aria-label={t('shell.palette')}>
        <Icon name="search"/><span>{t('shell.paletteHint')}</span><kbd aria-hidden="true">Ctrl K</kbd></button>
      <div className="status-items">
      {adapters.map(platform => {
        const projection = projectBusinessHealth(health.rows.find(row => row.platform === platform), health.stale);
        const name = platform === 'qq' ? 'QQ' : 'Telegram';
        return <span key={platform} className="adapter-chip business-health-chip" role="group" aria-label={t('businessHealth.platformStatus', { name })}>
          <span className="adapter-name">{name}</span>
          <Status semantic={projection.transport === 'connected' ? 'ok' : 'unk'}>{t('businessHealth.transport.' + projection.transport)}</Status>
          <Status semantic={projection.semantic}>{t('businessHealth.state.' + projection.state)}</Status>
          {projection.health && projection.stale && <span>{t('businessHealth.staleShort')}</span>}
        </span>;
      })}
      <span className={'connection live-pill' + (connection === 'connected' ? ' is-live' : '')}><Status semantic={connection === 'connected' ? 'ok' : 'warn'}>{t(connection === 'connected' ? 'connectionEstablished' : connection === 'connecting' ? 'capability.connecting' : 'disconnected')}</Status></span>
      </div>
      <div className="topbar-locale">        <label className="language"><Icon name="globe"/><span className="sr-only">{t('language')}</span>
          <select value={locale.language} disabled={locale.disabled} aria-describedby={feedback ? feedbackId : undefined}
            onChange={event => { locale.save(event.currentTarget.value); }}>
            <option value="zh-CN" lang="zh-CN">简体中文</option><option value="zh-HK" lang="zh-HK">繁體中文（香港）</option><option value="en" lang="en">English</option><option value="ru" lang="ru">Русский</option>
          </select>
        </label>
        {feedback && <p id={feedbackId} className={locale.error ? 'form-error' : 'metric-caption'} role={locale.error ? 'alert' : 'status'}>{t(feedback)}</p>}
      </div>
      <Link className="button topbar-action" to="/sms"><Icon name="sms"/><span>{t('shell.sendSms')}</span></Link>
    </header>
    <AccountBanner/><main id="main" tabIndex={-1}><Outlet/></main></div>
    <CommandPalette routes={paletteRoutes} open={palette} onClose={() => setPalette(false)}/>
  </div>;
}
