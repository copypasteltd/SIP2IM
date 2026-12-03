import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AppProviders } from '../../app/providers';
import type { Channel } from '../../api/management';
import { ChannelActions } from './channel-actions';
import { useLoginSteps, type LoginStep } from '../../realtime/login-steps';
import { useConnection } from '../../realtime/use-admin-socket';
import { useSession } from '../../stores/session';
import i18n from '../../i18n';

vi.mock('../../realtime/admin-socket', () => ({ startAdminSocket: () => () => {} }));
const id = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const url = '/api/channels/qq/login/step';
const channel: Channel = { platform: 'qq', state: 'login_pending', alias: null, voiceVerified: false, isInbound: true, pairedUser: null,
  capabilities: { login: true, sendMessage: false, receiveMessage: false, dial: false, receiveAudio: false, sendAudio: false, maxConcurrentCalls: 0 } };
const session = (token = 'synthetic') => ({ token, username: 'fixture', expiresAt: Date.now() + 300_000 });
const qr = (hint: string | null = null, challengeId = id): LoginStep => ({ challengeId, step: 'qr', qrPngBase64: 'cG5n', hint });
const reply = (data: unknown) => Response.json({ data });
const show = (value = channel) => render(<AppProviders><ChannelActions channel={value}/></AppProviders>);
const tick = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
beforeEach(async () => {
  await i18n.changeLanguage('en');
  useSession.getState().setSession(session()); useConnection.getState().setState('connected');
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks();
  useSession.getState().setSession(null); useLoginSteps.getState().clearAll(); useConnection.getState().setState('disconnected');
});

it('automatically reads an unsolicited QQ prompt with authentication and stops when the QR is ready', async () => {
  const fetcher = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => reply(qr())); vi.stubGlobal('fetch', fetcher);
  act(() => useLoginSteps.getState().observeStep('qq', qr()));
  expect(useLoginSteps.getState().progress.qq?.phase).toBe('missed');
  show(); await tick();
  expect(screen.getByRole('img', { name: 'Sign-in QR code' })).toHaveAttribute('src', 'data:image/png;base64,cG5n');
  expect(screen.getByRole('heading', { name: 'Scan QR code' })).toBeInTheDocument();
  expect(fetcher.mock.calls[0][0]).toBe(url);
  expect(fetcher.mock.calls[0][1]).toMatchObject({ method: 'GET', cache: 'no-store', body: undefined });
  expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('Authorization')).toBe('Bearer synthetic');
  await tick(10_000); expect(fetcher).toHaveBeenCalledOnce();
});

it('polls progress and empty readbacks every two seconds until a QR with no hint is ready', async () => {
  const steps = [qr('QQ_SESSION_RESETTING'), qr('QQ_QR_PREPARING'), null, qr()];
  const fetcher = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => reply(steps.shift())); vi.stubGlobal('fetch', fetcher);
  show(); await tick();
  expect(screen.getByRole('heading', { name: 'Preparing QQ sign-in' })).toBeInTheDocument();
  expect(screen.queryByRole('img')).not.toBeInTheDocument(); expect(screen.queryByText(/No scannable QR/)).not.toBeInTheDocument();
  await tick(1_999); expect(fetcher).toHaveBeenCalledOnce();
  await tick(1); expect(fetcher).toHaveBeenCalledTimes(2); expect(screen.queryByRole('img')).not.toBeInTheDocument();
  await tick(2_000); expect(fetcher).toHaveBeenCalledTimes(3);
  await tick(2_000); expect(screen.getByRole('img', { name: 'Sign-in QR code' })).toBeInTheDocument();
  await tick(10_000); expect(fetcher).toHaveBeenCalledTimes(4);
  expect(fetcher.mock.calls.every(([path, init]) => path === url && init?.method === 'GET')).toBe(true);
});

it('drops an old shown QR on a new progress notification and automatically reads the new code', async () => {
  const fetcher = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => reply(qr(null, other))); vi.stubGlobal('fetch', fetcher);
  act(() => { const store = useLoginSteps.getState(); store.restoreStep('qq', store.versions.qq, qr()); });
  show(); await tick(); expect(fetcher).not.toHaveBeenCalled();
  act(() => useLoginSteps.getState().observeStep('qq', qr('QQ_SESSION_RESETTING', other)));
  expect(screen.queryByRole('img')).not.toBeInTheDocument(); await tick();
  expect(screen.getByRole('img', { name: 'Sign-in QR code' })).toBeInTheDocument();
  expect(useLoginSteps.getState().steps.qq?.challengeId).toBe(other); expect(fetcher).toHaveBeenCalledOnce();
});

it.each(['uncertain', 'unaccepted', 'missed operation', 'logout'] as const)('does not automatically read through an %s operation gate', async gate => {
  const store = useLoginSteps.getState(); const operation = { kind: gate === 'logout' ? 'logout' as const : 'start' as const };
  store.begin('qq', operation);
  if (gate === 'uncertain') store.reject('qq', operation, true);
  if (gate === 'missed operation') store.interrupted('qq');
  if (gate === 'logout') store.accept('qq', operation);
  // An in-progress logout before ACK is also not readable.
  if (gate === 'logout') store.begin('qq', operation);
  const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher); show(); await tick(6_000);
  expect(fetcher).not.toHaveBeenCalled(); expect(screen.queryByRole('img')).not.toBeInTheDocument();
});

it('keeps the durable operation-review block even when an unsolicited prompt arrives', async () => {
  const fetcher = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => reply({ status: 'unknown', operationId: id, outcome: null })); vi.stubGlobal('fetch', fetcher);
  const view = show({ ...channel, state: 'logged_in' }); fireEvent.click(screen.getByRole('button', { name: 'Read login operation status' })); await tick();
  act(() => useLoginSteps.getState().observeStep('qq', qr()));
  view.rerender(<AppProviders><ChannelActions channel={channel}/></AppProviders>); await tick(6_000);
  expect(fetcher).toHaveBeenCalledOnce(); expect(screen.queryByRole('img')).not.toBeInTheDocument(); view.unmount();
});

it.each(['session replacement', 'same session new version', 'connection epoch', 'step version', 'unmount', 'channel finished'] as const)('aborts a delayed automatic read on %s and ignores its reply', async boundary => {
  let finish!: (response: Response) => void;
  const fetcher = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(() => new Promise<Response>(resolve => { finish = resolve; })); vi.stubGlobal('fetch', fetcher);
  const view = show(); await tick(); const signal = fetcher.mock.calls[0][1]?.signal;
  if (boundary === 'session replacement') act(() => useSession.getState().setSession(session('replacement')));
  if (boundary === 'same session new version') act(() => { const original = useSession.getState().session; useSession.getState().setSession(null); useSession.getState().setSession(original); });
  if (boundary === 'connection epoch') act(() => { useConnection.getState().setState('disconnected'); useConnection.getState().setState('connected'); });
  if (boundary === 'step version') act(() => useLoginSteps.getState().observeStep('qq', qr('QQ_QR_PREPARING', other)));
  if (boundary === 'unmount') view.unmount();
  if (boundary === 'channel finished') view.rerender(<AppProviders><ChannelActions channel={{ ...channel, state: 'error' }}/></AppProviders>);
  expect(signal?.aborted).toBe(true);
  await act(async () => { finish(reply(qr())); });
  expect(screen.queryByRole('img')).not.toBeInTheDocument(); expect(useLoginSteps.getState().steps.qq).toBeUndefined();
});

it('keeps one GET in flight and stops at its deadline without issuing any POST', async () => {
  let finish!: (response: Response) => void;
  const fetcher = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(() => new Promise<Response>(resolve => { finish = resolve; })); vi.stubGlobal('fetch', fetcher);
  show(); await tick(); fireEvent.click(screen.getByRole('button', { name: 'Read current login step' }));
  await tick(9_999); expect(fetcher).toHaveBeenCalledOnce(); expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(false);
  await tick(1); expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect(screen.getByRole('alert')).toHaveTextContent('QQ could not prepare a new sign-in.');
  await tick(6_000); expect(fetcher).toHaveBeenCalledOnce();
  await act(async () => { finish(reply(qr())); }); expect(screen.queryByRole('img')).not.toBeInTheDocument();
  expect(fetcher.mock.calls[0][1]?.method).toBe('GET');
});

it.each(['QQ_RECOVERY_FAILED', 'QQ_RECOVERY_TIMEOUT'])('renders a fixed %s reason without sign-out instructions and stops polling', async hint => {
  const fetcher = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => reply({ ...qr(hint), qrPngBase64: null })); vi.stubGlobal('fetch', fetcher);
  show(); await tick();
  expect(screen.getByRole('heading', { name: 'QQ sign-in could not be prepared' })).toBeInTheDocument();
  expect(screen.queryByText(hint)).not.toBeInTheDocument(); expect(screen.queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument();
  expect(screen.queryByRole('img')).not.toBeInTheDocument(); await tick(6_000); expect(fetcher).toHaveBeenCalledOnce();
});

it.each(['QQ_RECOVERY_FAILED', 'QQ_RECOVERY_TIMEOUT'])('shows fixed channel-state %s details after a login step is retired', async stateDetail => {
  const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher); show({ ...channel, state: 'error', stateDetail }); await tick();
  expect(screen.getByRole('alert')).toHaveTextContent(/QQ .*prepare a new sign-in|QQ took too long to prepare a new sign-in/); expect(screen.queryByText(stateDetail)).not.toBeInTheDocument(); expect(fetcher).not.toHaveBeenCalled();
});

it('starts the explicit reauthentication once without a confirmation or cleanup request', async () => {
  const confirm = vi.spyOn(window, 'confirm');
  const fetcher = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => reply({})); vi.stubGlobal('fetch', fetcher);
  show({ ...channel, state: 'error', stateDetail: 'QQ_RECOVERY_FAILED' }); fireEvent.click(screen.getByRole('button', { name: 'Sign in' })); await tick();
  expect(confirm).not.toHaveBeenCalled(); expect(fetcher.mock.calls.map(([path, init]) => [path, init?.method])).toEqual([['/api/channels/qq/login', 'POST']]);
});
