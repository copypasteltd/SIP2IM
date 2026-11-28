import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AccountSettings } from '../features/settings/account-settings';
import { Login } from '../features/auth/login';
import i18n from '../i18n';
import { useSession } from '../stores/session';
import { AppShell } from './layout/app-shell';
import { AppProviders } from './providers';

const session = (token = 'fixture-locale-session') => ({ token, expiresAt: Date.now() + 60_000, username: 'fixture' });
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
const saved = (locale: string, status = 200) => json({ data: { locale } }, status);

function consoleWithAccount() {
  render(<AppProviders><MemoryRouter initialEntries={['/settings']}><Routes>
    <Route element={<AppShell/>}><Route path="/settings" element={<AccountSettings/>}/></Route>
  </Routes></MemoryRouter></AppProviders>);
}
const headerLanguage = () => within(screen.getByRole('banner')).getByRole('combobox');
const accountLanguage = () => within(screen.getByRole('main')).getAllByRole('combobox')[0];
const changeLanguage = (control: HTMLElement, value: string) => fireEvent.change(control, { target: { value } });
const submitAccountLocale = () => fireEvent.submit(accountLanguage().closest('form')!);

function holdLocale() {
  const replies: { resolve: (value: Response) => void; reject: (error: Error) => void }[] = [];
  const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(url => url === '/api/auth/locale'
    ? new Promise<Response>((resolve, reject) => { replies.push({ resolve, reject }); })
    : Promise.resolve(json({ data: {} })));
  vi.stubGlobal('fetch', fetchMock);
  const calls = () => fetchMock.mock.calls.filter(([url]) => url === '/api/auth/locale');
  return { replies, calls };
}

beforeEach(async () => {
  vi.stubGlobal('WebSocket', class { close() {} });
  useSession.getState().setSession(session());
  await i18n.changeLanguage('en');
});
afterEach(() => {
  cleanup();
  useSession.getState().setSession(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('admits only one write from the two controls and applies the returned, not requested, locale', async () => {
  const { replies, calls } = holdLocale();
  consoleWithAccount();
  const header = headerLanguage();
  expect(header).toHaveAccessibleName('Interface language');
  expect(accountLanguage()).toHaveAccessibleName('Interface language');
  changeLanguage(accountLanguage(), 'zh-CN');
  expect(calls()).toHaveLength(0);
  act(() => {
    submitAccountLocale();
    changeLanguage(header, 'zh-HK');
    submitAccountLocale();
  });
  expect(calls()).toHaveLength(1);
  const init = calls()[0][1];
  expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer fixture-locale-session');
  expect(init?.method).toBe('PUT');
  expect(JSON.parse(String(init?.body))).toEqual({ locale: 'zh-CN' });
  expect(header).toBeDisabled();
  expect(accountLanguage()).toBeDisabled();
  expect(within(screen.getByRole('banner')).getByRole('status')).toHaveTextContent('Saving language');
  expect(document.documentElement.lang).toBe('en');
  await act(async () => { replies[0].resolve(saved('zh-HK')); });
  expect(headerLanguage()).toHaveValue('zh-HK');
  expect(accountLanguage()).toHaveValue('zh-HK');
  expect(document.documentElement.lang).toBe('zh-HK');
  expect(localStorage.getItem('voip.locale')).toBe('zh-HK');
  expect(headerLanguage()).toBeEnabled();
});

it.each(['network', 'internal', 'invalid locale', 'not confirmed'] as const)('blocks further writes after an uncertain %s result', async scenario => {
  const { replies, calls } = holdLocale();
  consoleWithAccount();
  changeLanguage(headerLanguage(), 'zh-CN');
  await act(async () => {
    if (scenario === 'network') replies[0].reject(new TypeError('fixture connection lost'));
    if (scenario === 'internal') replies[0].resolve(json({ error: { code: 'INTERNAL' } }, 500));
    if (scenario === 'invalid locale') replies[0].resolve(saved('fr'));
    if (scenario === 'not confirmed') replies[0].resolve(saved('zh-CN', 202));
  });
  const feedback = within(screen.getByRole('banner')).getByRole('alert');
  expect(feedback).toHaveTextContent(/may have saved.*sign out and sign back in/i);
  expect(headerLanguage()).toHaveAccessibleDescription(feedback.textContent ?? '');
  expect(headerLanguage()).toHaveValue('en');
  expect(headerLanguage()).toBeDisabled();
  submitAccountLocale();
  expect(calls()).toHaveLength(1);
});

it('distinguishes a proved rejection from an uncertain commit and permits only a new explicit write', async () => {
  const { replies, calls } = holdLocale();
  consoleWithAccount();
  changeLanguage(headerLanguage(), 'zh-CN');
  await act(async () => { replies[0].resolve(json({ error: { code: 'BAD_REQUEST' } }, 400)); });
  expect(within(screen.getByRole('banner')).getByRole('alert')).toHaveTextContent('rejected the language change');
  expect(headerLanguage()).toHaveValue('en');
  expect(headerLanguage()).toBeEnabled();
  expect(calls()).toHaveLength(1);
  changeLanguage(headerLanguage(), 'zh-HK');
  expect(calls()).toHaveLength(2);
  await act(async () => { replies[1].resolve(saved('zh-HK')); });
  expect(headerLanguage()).toHaveValue('zh-HK');
});

it('distinguishes a confirmed save that fails to apply locally and does not send it again', async () => {
  const { replies, calls } = holdLocale();
  consoleWithAccount();
  vi.spyOn(i18n, 'changeLanguage').mockRejectedValueOnce(new Error('fixture local apply failure'));
  changeLanguage(headerLanguage(), 'zh-CN');
  await act(async () => { replies[0].resolve(saved('zh-CN')); });
  expect(within(screen.getByRole('banner')).getByRole('alert')).toHaveTextContent('The language was saved, but the console could not apply it.');
  expect(headerLanguage()).toHaveValue('en');
  expect(headerLanguage()).toBeDisabled();
  submitAccountLocale();
  expect(calls()).toHaveLength(1);
});

it.each([200, 401])('ignores a late %s from before a switch, even when the exact session object returns', async status => {
  const { replies, calls } = holdLocale();
  consoleWithAccount();
  const original = useSession.getState().session!;
  changeLanguage(headerLanguage(), 'zh-CN');
  act(() => {
    useSession.getState().setSession(session('fixture-replacement'));
    useSession.getState().setSession(original);
  });
  expect(headerLanguage()).toBeDisabled();
  expect(within(screen.getByRole('banner')).getByRole('status')).toHaveTextContent('previous language request');
  submitAccountLocale();
  expect(calls()).toHaveLength(1);
  await act(async () => { replies[0].resolve(status === 200 ? saved('zh-CN') : json({ error: { code: 'UNAUTHORIZED' } }, 401)); });
  expect(useSession.getState().session).toBe(original);
  expect(headerLanguage()).toHaveValue('en');
  expect(headerLanguage()).toBeEnabled();
  expect(within(screen.getByRole('banner')).queryByRole('alert')).toBeNull();
});

it.each([false, true])('fails closed on a cross-tab credential replacement before the storage event (in flight: %s)', async inFlight => {
  const { replies, calls } = holdLocale();
  consoleWithAccount();
  if (inFlight) changeLanguage(headerLanguage(), 'zh-CN');
  localStorage.setItem('voip.session', JSON.stringify(session('fixture-cross-tab')));
  if (inFlight) await act(async () => { replies[0].resolve(saved('zh-CN')); });
  else changeLanguage(headerLanguage(), 'zh-CN');
  expect(calls()).toHaveLength(inFlight ? 1 : 0);
  expect(headerLanguage()).toHaveValue('en');
  if (!inFlight) expect(within(screen.getByRole('banner')).getByRole('alert')).toHaveTextContent('No language change was sent');
});

it('retires the in-flight response immediately on sign-out, before the server replies', async () => {
  let finishSave!: (value: Response) => void, finishLogout!: (value: Response) => void;
  vi.stubGlobal('fetch', vi.fn((url: string) => {
    if (url === '/api/auth/locale') return new Promise<Response>(resolve => { finishSave = resolve; });
    if (url === '/api/auth/logout') return new Promise<Response>(resolve => { finishLogout = resolve; });
    return Promise.resolve(json({ data: {} }));
  }));
  consoleWithAccount();
  changeLanguage(headerLanguage(), 'zh-CN');
  fireEvent.click(screen.getByRole('button', { name: 'Sign out of console' }));
  await act(async () => { finishSave(saved('zh-CN')); });
  expect(i18n.language).toBe('en');
  expect(headerLanguage()).toBeDisabled();
  await act(async () => { finishLogout(json({ data: {} })); });
  expect(useSession.getState().session).toBeNull();
});

it('retains sign-in as authenticated readback and applies the server locale over the local choice', async () => {
  useSession.getState().setSession(null);
  const fetchMock = vi.fn(() => Promise.resolve(json({ data: {
    token: 'fixture-new-login', expiresAt: Date.now() + 60_000, admin: { username: 'fixture', locale: 'zh-HK' },
  } })));
  vi.stubGlobal('fetch', fetchMock);
  render(<MemoryRouter initialEntries={['/login']}><Routes><Route path="/login" element={<Login/>}/><Route path="/dashboard" element={<p>Console fixture</p>}/></Routes></MemoryRouter>);
  fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'fixture' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'fixture-password' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  await screen.findByText('Console fixture');
  await waitFor(() => expect(document.documentElement.lang).toBe('zh-HK'));
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(fetchMock).toHaveBeenCalledWith('/api/auth/login', expect.objectContaining({ method: 'POST' }));
});
