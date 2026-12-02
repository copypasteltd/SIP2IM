import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '../../app/providers';
import i18n from '../../i18n';
import { useSession } from '../../stores/session';
import { SetupPage } from './setup-page';
import { setupCopy, setupLanguages } from './setup-copy';
import { InstallGuidePage } from '../install-guide';
import { useSetup } from './use-setup';
import { readSetupStatus } from './setup-api';
const token = 'synthetic-setup-token';
const databasePassword = ' synthetic-db-password ';
const password = ' synthetic-admin-password ';
const ready = { required: true, phase: 'ready', tokenRequired: true };
// Exact post-handover response from the installed Core listener.
const complete = { required: false, phase: 'complete', tokenRequired: false };
const reply = (data: unknown, status = 200) => new Response(JSON.stringify({ data }), { status });
const fail = (code: string, message = 'sensitive server detail') => new Response(JSON.stringify({ error: { code, message, details: { password: databasePassword } } }), { status: 400 });
type Override = (url: string, init: RequestInit) => Response | Promise<Response> | undefined;
function harness(override: Override = () => undefined) {
  let installed = false;
  const fetcher = vi.fn((url: string, init: RequestInit) => {
    const custom = override(url, init);
    if (custom !== undefined) return Promise.resolve(custom);
    if (url === '/api/setup/status') return Promise.resolve(reply(installed ? complete : ready));
    if (url === '/api/setup/database/test') return Promise.resolve(reply({ ok: true }));
    if (url === '/api/setup/install') { installed = true; return Promise.resolve(reply({ phase: 'complete' })); }
    throw new Error('Unexpected URL');
  });
  vi.stubGlobal('fetch', fetcher);
  const view = render(<AppProviders><SetupPage /></AppProviders>);
  return { fetcher, view, posts: (path: string) => fetcher.mock.calls.filter(([url, init]) => url === path && init.method === 'POST') };
}
const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
const next = () => fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
async function databaseStep() {
  await screen.findByLabelText('Setup token');
  change('Setup token', token); next();
  change('Database password', databasePassword);
}
async function verifiedDatabase() {
  await databaseStep();
  fireEvent.click(screen.getByRole('button', { name: 'Test database connection' }));
  await screen.findByText('Connection tested successfully');
}
async function reviewStep() {
  await verifiedDatabase(); next();
  change('Administrator username', 'chosen-admin');
  change('Administrator password', password);
  change('Confirm administrator password', password);
  change('Public host', 'sip2im.example.test'); next();
  expect(screen.getByRole('heading', { name: 'Check before installing' })).toBeInTheDocument();
}
beforeEach(async () => { useSession.getState().setSession(null); localStorage.clear(); sessionStorage.clear(); await i18n.changeLanguage('en'); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
describe('first installation', () => {
  it('uses an unauthenticated, uncached status read and offers sign in when setup is not required', async () => {
    const { fetcher } = harness(url => url.endsWith('/status') ? reply(complete) : undefined);
    expect(await screen.findByRole('link', { name: 'Go to sign in' })).toHaveAttribute('href', '/login');
    expect(screen.getByRole('heading', { name: 'SIP2IM is already installed' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Setup token')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Administrator username')).not.toBeInTheDocument();
    const init = fetcher.mock.calls[0][1];
    expect(init).toMatchObject({ method: 'GET', cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
    expect(init.headers).toBeUndefined();
  });
  it.each([
    { ...complete, phase: 'ready' },
    { ...ready, phase: 'complete' },
    { ...ready, tokenRequired: false },
    { ...ready, phase: 'installing', tokenRequired: false },
    { ...ready, phase: 'blocked', tokenRequired: false },
    { ...complete, tokenRequired: 'false' },
    { ...complete, tokenRequired: null },
    { ...complete, tokenRequired: 0 },
    { required: false, phase: 'complete' },
  ])('rejects contradictory or malformed setup status %# without administrator creation', async status => {
    harness(url => url.endsWith('/status') ? reply(status) : undefined);
    expect(await screen.findByRole('alert')).toHaveTextContent('Unable to check installation status.');
    expect(screen.queryByRole('link', { name: 'Go to sign in' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Setup token')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Administrator username')).not.toBeInTheDocument();
  });
  it('accepts the setup listener legacy complete response that still requires a token', async () => {
    harness(url => url.endsWith('/status') ? reply({ ...complete, tokenRequired: true }) : undefined);
    expect(await screen.findByRole('link', { name: 'Go to sign in' })).toHaveAttribute('href', '/login');
  });
  it('clears in-memory secrets after submission and the real Core completion response', async () => {
    let installed = false;
    const fetcher = vi.fn((url: string) => {
      if (url.endsWith('/status')) return Promise.resolve(reply(installed ? complete : ready));
      if (url.endsWith('/database/test')) return Promise.resolve(reply({ ok: true }));
      if (url.endsWith('/install')) { installed = true; return Promise.resolve(reply({ phase: 'complete' })); }
      throw new Error('Unexpected URL');
    });
    vi.stubGlobal('fetch', fetcher);
    const { result } = renderHook(() => useSetup());
    await waitFor(() => expect(result.current.view).toBe('wizard'));
    act(() => { result.current.update('token', token); result.current.update('databasePassword', databasePassword); result.current.go(1); });
    await act(async () => { await result.current.test(); });
    act(() => { result.current.go(2); result.current.update('username', 'chosen-admin'); result.current.update('password', password); result.current.update('passwordConfirm', password); result.current.go(3); });
    act(() => result.current.setConsent(true));
    await act(async () => { await result.current.submit(); });
    await waitFor(() => expect(result.current.view).toBe('complete'));
    expect(result.current.status).toEqual(complete);
    expect(result.current.draft).toMatchObject({ token: '', databasePassword: '', password: '', passwordConfirm: '' });
    expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/install'))).toHaveLength(1);
  });
  it('uses the actual listener metadata as read-only fields and submits its custom port', async () => {
    const { posts } = harness(url => url.endsWith('/status') ? reply({ ...ready, serverPort: 57864, bindHost: '127.0.0.1' }) : undefined);
    await verifiedDatabase(); next();
    const port = screen.getByLabelText('Service port'); const bind = screen.getByLabelText('Bind host');
    expect(port).toHaveValue('57864'); expect(bind).toHaveValue('127.0.0.1');
    expect(port).toHaveAttribute('readonly'); expect(bind).toHaveAttribute('readonly');
    expect(port).not.toBeDisabled(); expect(bind).not.toBeDisabled();
    expect(port).toHaveAccessibleDescription(/First installation keeps the current listening address and port/);
    change('Service port', '47860'); change('Bind host', '0.0.0.0');
    expect(port).toHaveValue('57864'); expect(bind).toHaveValue('127.0.0.1');
    change('Administrator username', 'chosen-admin'); change('Administrator password', password); change('Confirm administrator password', password);
    const publicHost = screen.getByLabelText('Public host'); expect(publicHost).not.toHaveAttribute('readonly');
    change('Public host', 'phone-access.example.test'); next();
    expect(screen.getByText('57864')).toBeInTheDocument(); expect(screen.getByText('phone-access.example.test')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox')); fireEvent.click(screen.getByRole('button', { name: 'Install SIP2IM' }));
    await screen.findByRole('heading', { name: 'Installation result unknown' });
    expect(JSON.parse(String(posts('/api/setup/install')[0][1].body)).server).toEqual({ publicHost: 'phone-access.example.test', bindHost: '127.0.0.1', port: 57864 });
  });
  it('bootstraps listener fields once without overwriting draft values on later ready reads', async () => {
    let reads = 0;
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(reply({ ...ready, serverPort: ++reads === 1 ? 57864 : 57865, bindHost: reads === 1 ? '127.0.0.1' : '0.0.0.0' }))));
    const { result } = renderHook(() => useSetup());
    await waitFor(() => expect(result.current.view).toBe('wizard'));
    act(() => { result.current.update('token', token); result.current.update('publicHost', 'phone.example.test'); });
    await act(async () => { await result.current.refreshStatus(); });
    expect(result.current.status).toMatchObject({ serverPort: 57865, bindHost: '0.0.0.0' });
    expect(result.current.draft).toMatchObject({ serverPort: '57864', bindHost: '127.0.0.1', publicHost: 'phone.example.test', token });
  });
  it('validates optional listener metadata and keeps legacy responses compatible', async () => {
    const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
    for (const metadata of [{}, { serverPort: 1, bindHost: '127.0.0.1' }, { serverPort: 65535, bindHost: '0.0.0.0' }, { serverPort: 57864, bindHost: '::1' }]) {
      fetcher.mockResolvedValueOnce(reply({ ...ready, ...metadata }));
      await expect(readSetupStatus(new AbortController().signal)).resolves.toMatchObject({ ...ready, ...metadata });
    }
    for (const metadata of [{ serverPort: 0 }, { serverPort: 65536 }, { serverPort: 1.5 }, { serverPort: '57864' }, { serverPort: null }, { bindHost: 'localhost' }, { bindHost: '192.0.2.1' }, { bindHost: null }]) {
      fetcher.mockResolvedValueOnce(reply({ ...ready, ...metadata }));
      await expect(readSetupStatus(new AbortController().signal)).rejects.toMatchObject({ code: 'SETUP_UNKNOWN' });
    }
  });
  it('explains external PostgreSQL and links inline token validation to its masked input', async () => {
    harness(); await screen.findByLabelText('Setup token'); next();
    const summary = screen.getByRole('alert');
    expect(summary).toHaveFocus();
    fireEvent.click(within(summary).getByRole('link'));
    const input = screen.getByLabelText('Setup token');
    expect(input).toHaveFocus(); expect(input).toHaveAttribute('type', 'password'); expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getAllByText('PostgreSQL is external. SIP2IM does not include or install a database server.').length).toBeGreaterThan(0);
    expect(screen.getByRole('link', { name: /Installation guide/ })).toHaveAttribute('href', '/install-guide');
  });
  it('requires a fresh connection test after database or token edits, including edits restored to the old value', async () => {
    const { posts } = harness(); await verifiedDatabase();
    expect(screen.getByLabelText('Database host')).toHaveValue('127.0.0.1');
    expect(screen.getByLabelText('Database port')).toHaveValue('5432');
    expect(screen.getByLabelText('Database name')).toHaveValue('sip2im');
    expect(screen.getByLabelText('SSL mode')).toHaveValue('disable');
    change('Database host', 'db.example.test'); change('Database host', '127.0.0.1');
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('Database settings changed');
    fireEvent.click(screen.getByRole('button', { name: 'Test database connection' })); await screen.findByText('Connection tested successfully');
    next(); expect(screen.getByLabelText('Service port')).toHaveValue('47860');
    fireEvent.click(screen.getByRole('button', { name: 'Back' })); fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    change('Setup token', token + '-new'); next();
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
    expect(posts('/api/setup/database/test')).toHaveLength(2);
  });
  it('uses the exact test envelope, retains whitespace in passwords and never exposes server messages', async () => {
    const { posts } = harness(url => url.endsWith('/database/test') ? fail('DATABASE_UNREACHABLE', 'password=' + databasePassword) : undefined);
    await databaseStep(); fireEvent.click(screen.getByRole('button', { name: 'Test database connection' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The database connection failed.');
    const [url, init] = posts('/api/setup/database/test')[0];
    expect(url).toBe('/api/setup/database/test');
    expect(init.headers).toEqual({ 'Content-Type': 'application/json', 'X-SIP2IM-Setup-Token': token });
    expect(JSON.parse(String(init.body))).toEqual({ database: { host: '127.0.0.1', port: 5432, database: 'sip2im', user: 'sip2im', password: databasePassword, sslMode: 'disable' } });
    expect(document.body).not.toHaveTextContent(databasePassword); expect(document.body).not.toHaveTextContent('sensitive server detail');
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
  });
  it('does not accept an HTTP success without the explicit database test receipt', async () => {
    harness(url => url.endsWith('/database/test') ? reply({}) : undefined); await databaseStep();
    fireEvent.click(screen.getByRole('button', { name: 'Test database connection' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The request result could not be confirmed.');
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
  });
  it('disables fields and step controls during a test and aborts its late response on unmount', async () => {
    let resolve!: (value: Response) => void; let signal!: AbortSignal;
    const { view } = harness((url, init) => url.endsWith('/database/test') ? (signal = init.signal as AbortSignal, new Promise<Response>(done => { resolve = done; })) : undefined);
    await databaseStep(); fireEvent.click(screen.getByRole('button', { name: 'Test database connection' }));
    expect(screen.getByLabelText('Database host')).toBeDisabled();
    for (const button of within(screen.getByRole('navigation')).getAllByRole('button')) expect(button).toBeDisabled();
    view.unmount(); expect(signal.aborted).toBe(true);
    await act(async () => resolve(reply({ ok: true })));
    harness(); await databaseStep(); expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
  });
  it('validates administrator passwords and bare service hosts with accessible errors', async () => {
    harness(); await verifiedDatabase(); next();
    change('Administrator username', 'free-name'); change('Administrator password', 'short'); change('Confirm administrator password', 'different'); change('Public host', 'https://sip2im.test:47860/path'); next();
    expect(screen.getByLabelText('Administrator password')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Confirm administrator password')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Public host')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveFocus();
    expect(screen.getByLabelText('Administrator username')).toHaveValue('free-name');
  });
  it('counts administrator password length by Unicode code points and preserves a free username', async () => {
    const { posts } = harness(); await verifiedDatabase(); next();
    change('Administrator username', '  自选管理员  ');
    change('Administrator password', '🔒'.repeat(11)); change('Confirm administrator password', '🔒'.repeat(11)); next();
    expect(screen.getByLabelText('Administrator password')).toHaveAttribute('aria-invalid', 'true');
    const unicode = '🔒'.repeat(12); change('Administrator password', unicode); change('Confirm administrator password', unicode); next();
    expect(screen.getByRole('heading', { name: 'Check before installing' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox')); fireEvent.click(screen.getByRole('button', { name: 'Install SIP2IM' }));
    await screen.findByRole('link', { name: 'Go to sign in' });
    expect(JSON.parse(String(posts('/api/setup/install')[0][1].body)).admin).toEqual({ username: '  自选管理员  ', password: unicode, passwordConfirm: unicode });
  });
  it('renders the static installation guide in every language without making a request', async () => {
    const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
    render(<AppProviders><InstallGuidePage /></AppProviders>);
    expect(screen.getByText('./sip2im serve --data-dir ./data')).toBeInTheDocument();
    expect(screen.getByText(String.raw`.\sip2im.exe serve --data-dir .\data`)).toBeInTheDocument();
    expect(screen.getByText('ssh -L 47860:127.0.0.1:47860 user@server')).toBeInTheDocument();
    for (const language of setupLanguages) {
      await act(async () => { await i18n.changeLanguage(language); });
      expect(screen.getByLabelText(setupCopy[language].language)).toHaveValue(language);
      expect(screen.getAllByRole('link').some(link => link.getAttribute('href') === '/setup')).toBe(true);
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(screen.getByRole('link', { name: /GitHub/ })).toHaveAttribute('href', 'https://github.com/copypasteltd/SIP2IM/blob/main/docs/INSTALL.md');
  });
  it('requires confirmation, submits once and waits for authoritative status completion', async () => {
    let finish!: (value: Response) => void; let observedComplete = false;
    const { posts } = harness(url => url.endsWith('/install') ? new Promise<Response>(done => { finish = done; }) : url.endsWith('/status') ? reply(observedComplete ? complete : ready) : undefined);
    const storage = vi.spyOn(Storage.prototype, 'setItem');
    await reviewStep(); expect(screen.getByRole('button', { name: 'Install SIP2IM' })).toBeDisabled();
    expect(document.body).not.toHaveTextContent(token); expect(document.body).not.toHaveTextContent(password);
    fireEvent.click(screen.getByRole('checkbox')); const install = screen.getByRole('button', { name: 'Install SIP2IM' });
    fireEvent.click(install); fireEvent.click(install);
    expect(posts('/api/setup/install')).toHaveLength(1); expect(screen.getByRole('button', { name: 'Submitting installation…' })).toBeDisabled();
    const payload = JSON.parse(String(posts('/api/setup/install')[0][1].body));
    expect(payload.admin).toEqual({ username: 'chosen-admin', password, passwordConfirm: password });
    expect(payload.server).toEqual({ publicHost: 'sip2im.example.test', bindHost: '127.0.0.1', port: 47860 });
    expect(storage).not.toHaveBeenCalled(); expect(location.search).toBe(''); expect(location.hash).toBe('');
    await act(async () => finish(reply({ phase: 'complete' })));
    await screen.findByRole('heading', { name: 'Installation result unknown' });
    expect(screen.queryByRole('link', { name: 'Go to sign in' })).not.toBeInTheDocument();
    observedComplete = true; fireEvent.click(screen.getByRole('button', { name: 'Check status' }));
    await screen.findByRole('heading', { name: 'SIP2IM is ready' });
    expect(screen.getByRole('link', { name: 'Go to sign in' })).toHaveAttribute('href', '/login');
    expect(posts('/api/setup/install')).toHaveLength(1);
  });
  it('keeps an interrupted install unknown, polls only status and never re-submits', async () => {
    let finished = false;
    const { fetcher, posts, view } = harness(url => url.endsWith('/install') ? Promise.reject(new Error('synthetic transport failure ' + token)) : url.endsWith('/status') ? reply(finished ? complete : ready) : undefined);
    await reviewStep(); vi.useFakeTimers(); fireEvent.click(screen.getByRole('checkbox')); fireEvent.click(screen.getByRole('button', { name: 'Install SIP2IM' }));
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByRole('heading', { name: 'Installation result unknown' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Install SIP2IM' })).not.toBeInTheDocument();
    const calls = fetcher.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    expect(fetcher.mock.calls.length).toBeGreaterThan(calls); expect(posts('/api/setup/install')).toHaveLength(1);
    expect(fetcher.mock.calls.slice(calls).every(([url, init]) => url === '/api/setup/status' && init.method === 'GET')).toBe(true);
    finished = true; await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    expect(screen.getByRole('heading', { name: 'SIP2IM is ready' })).toBeInTheDocument();
    const afterComplete = fetcher.mock.calls.length; view.unmount(); await vi.advanceTimersByTimeAsync(5000);
    expect(fetcher.mock.calls).toHaveLength(afterComplete);
  });
  it('shows blocked installation without a new-admin form or an install action', async () => {
    harness(url => url.endsWith('/status') ? reply({ ...ready, phase: 'blocked' }) : undefined);
    await screen.findByRole('heading', { name: 'Installation needs attention' });
    expect(screen.queryByLabelText('Setup token')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Administrator username')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Install SIP2IM' })).not.toBeInTheDocument();
  });
  it('clears masked secrets on pagehide and ignores a late install reply across page restoration', async () => {
    let resolve!: (value: Response) => void; let signal!: AbortSignal;
    const { posts } = harness((url, init) => url.endsWith('/install') ? (signal = init.signal as AbortSignal, new Promise<Response>(done => { resolve = done; })) : undefined);
    await reviewStep(); fireEvent.click(screen.getByRole('checkbox')); fireEvent.click(screen.getByRole('button', { name: 'Install SIP2IM' }));
    fireEvent(window, new PageTransitionEvent('pagehide')); expect(signal.aborted).toBe(true);
    fireEvent(window, new PageTransitionEvent('pageshow', { persisted: true }));
    await screen.findByRole('heading', { name: 'Installation result unknown' });
    await act(async () => resolve(reply({ phase: 'complete' })));
    expect(screen.getByRole('heading', { name: 'Installation result unknown' })).toBeInTheDocument();
    expect(posts('/api/setup/install')).toHaveLength(1);
    expect(document.querySelector('input[type=password]')).toBeNull();
  });
  it('does not display raw status failures or permit unsafe progress', async () => {
    harness(url => url.endsWith('/status') ? Promise.reject(new Error('token=' + token)) : undefined);
    expect(await screen.findByRole('alert')).toHaveTextContent('Unable to check installation status.');
    expect(document.body).not.toHaveTextContent(token); expect(screen.queryByLabelText('Setup token')).not.toBeInTheDocument();
  });
  it('supports all four dictionaries under the existing Provider and all theme preferences', async () => {
    harness(); await screen.findByLabelText('Setup token');
    for (const language of setupLanguages) {
      await act(async () => { await i18n.changeLanguage(language); });
      const copy = setupCopy[language]; expect(screen.getByRole('heading', { level: 1, name: copy.title })).toBeInTheDocument();
      expect(screen.getByLabelText(copy.labels.token)).toHaveAttribute('type', 'password');
      expect(screen.getByLabelText(copy.language)).toHaveValue(language);
    }
    await act(async () => { await i18n.changeLanguage('en'); });
    change('Appearance', 'light'); expect(document.documentElement.dataset.theme).toBe('light');
    change('Appearance', 'dark'); expect(document.documentElement.dataset.theme).toBe('dark');
    change('Appearance', 'system'); expect(document.documentElement.dataset.theme).toBeUndefined();
  });
});
