import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import { useSession } from '../../stores/session';
import { SettingsPage } from './settings';

const deviceId = 'dev_01ARZ3NDEKTSV4RRFFQ69G5FAV';
const base = { smsForward: false, smsRatePerMin: 10 as number | null, heartbeatSec: 30, offlineAfterSec: 90, botLocale: 'en', defaultDeviceId: deviceId as string | null, inboundRingTimeoutSec: 20, outboundUserAnswerTimeoutSec: 15, outboundCalleeAnswerTimeoutSec: 30, outboundCallbackRingTimeoutSec: 30, alertPushIntervalSec: 1800, earlyMediaThresholdDbfs: -50, inboundPlatform: 'telegram' };
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
const error = (code: string, status: number) => response({ error: { code, message: code, details: null } }, status);
let client: QueryClient;

const syntheticSession = (token = 'synthetic-settings-original') => ({ token, username: 'fixture', expiresAt: Date.now() + 60_000 });
beforeEach(() => { useSession.getState().setSession(syntheticSession()); });
afterEach(() => { cleanup(); client?.clear(); vi.unstubAllGlobals(); useSession.getState().setSession(null); });
function setup(get: () => Response | Promise<Response>, put: () => Response | Promise<Response>) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 }, mutations: { retry: 5 } } });
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.startsWith('/api/devices?') && init?.method === 'GET') return response({ data: [{ id: deviceId, name: 'Desk device' }], nextCursor: null });
    if (url === '/api/settings' && init?.method === 'GET') return get();
    if (url === '/api/settings/conditional' && init?.method === 'PUT') return put();
    return error('UNEXPECTED_TEST_ROUTE', 404);
  });
  vi.stubGlobal('fetch', fetcher);
  const component = () => <QueryClientProvider client={client}><SettingsPage/></QueryClientProvider>;
  const view = render(component());
  return { remount: () => { view.unmount(); render(component()); }, fetcher, writes: () => fetcher.mock.calls.filter(call => call[1]?.method === 'PUT'), reads: () => fetcher.mock.calls.filter(call => call[0] === '/api/settings') };
}
const save = (section: string) => within(screen.getByRole('heading', { name: section }).closest('form')!).getByRole('button', { name: 'Save' });
const heartbeat = () => screen.getByLabelText('Heartbeat interval (seconds)');

it('preserves scalar types and only compares exactly the changed nullable settings', async () => {
  await i18n.changeLanguage('en');
  let current = base;
  const { writes, reads } = setup(() => response({ data: current }), () => response({ data: current }));
  const rate = await screen.findByLabelText('Messages per minute (blank disables)');
  fireEvent.change(rate, { target: { value: '' } });
  current = { ...base, smsRatePerMin: null };
  fireEvent.click(save('Message settings'));
  await waitFor(() => { expect(reads()).toHaveLength(2); expect(rate).toBeEnabled(); expect(save('Message settings')).toBeDisabled(); });
  expect(JSON.parse(String(writes()[0][1]?.body))).toEqual({ changes: { smsRatePerMin: null }, expected: { smsRatePerMin: 10 } });
  fireEvent.change(rate, { target: { value: '12' } });
  current = { ...current, smsRatePerMin: 12 };
  fireEvent.click(save('Message settings'));
  await waitFor(() => { expect(reads()).toHaveLength(3); expect(rate).toBeEnabled(); expect(save('Message settings')).toBeDisabled(); });
  expect(writes()).toHaveLength(2);
  expect(JSON.parse(String(writes()[1][1]?.body))).toEqual({ changes: { smsRatePerMin: 12 }, expected: { smsRatePerMin: null } });
  const device = await screen.findByLabelText('Default device');
  await screen.findByRole('option', { name: 'Desk device' });
  fireEvent.change(device, { target: { value: '' } });
  current = { ...current, defaultDeviceId: null };
  fireEvent.click(save('Default device'));
  await waitFor(() => { expect(reads()).toHaveLength(4); expect(device).toBeEnabled(); expect(save('Default device')).toBeDisabled(); });
  expect(JSON.parse(String(writes()[2][1]?.body))).toEqual({ changes: { defaultDeviceId: null }, expected: { defaultDeviceId: deviceId } });
});

it('refreshes after a real conflict and ignores a late pre-conflict background read', async () => {
  await i18n.changeLanguage('en');
  let reads = 0;
  let finishOld!: (value: Response) => void;
  let finishFresh!: (value: Response) => void;
  const { writes, reads: gets } = setup(() => {
    if (++reads === 1) return response({ data: base });
    if (reads === 2) return new Promise<Response>(resolve => { finishOld = resolve; });
    if (reads === 3) return new Promise<Response>(resolve => { finishFresh = resolve; });
    return response({ data: { ...base, heartbeatSec: 40 } });
  }, () => writes().length === 1 ? error('SETTINGS_CONFLICT', 409) : response({ data: { ...base, heartbeatSec: 40 } }));
  fireEvent.change(await screen.findByLabelText('Heartbeat interval (seconds)'), { target: { value: '40' } });
  void client.invalidateQueries({ queryKey: ['settings'], exact: true });
  await waitFor(() => expect(reads).toBe(2));
  fireEvent.click(save('Timing settings'));
  await waitFor(() => expect(reads).toBe(3));
  expect(gets()[1][1]?.signal?.aborted).toBe(true);
  expect(gets()[2][1]?.cache).toBe('no-store');
  expect(save('Timing settings')).toBeDisabled();
  await act(async () => { finishFresh(response({ data: { ...base, heartbeatSec: 55, offlineAfterSec: 105 } })); });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Keep my edit' })).toBeEnabled());
  await act(async () => { finishOld(response({ data: base })); });
  expect(heartbeat()).toHaveValue(40);
  expect(screen.getByLabelText('Offline threshold (seconds)')).toHaveValue(105);
  expect(save('Timing settings')).toBeDisabled();
  expect(writes()).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Keep my edit' }));
  fireEvent.click(save('Timing settings'));
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(JSON.parse(String(writes()[1][1]?.body))).toEqual({ changes: { heartbeatSec: 40 }, expected: { heartbeatSec: 55 } });
});

it('blocks both settings groups after an unknown write and never replays it after a read', async () => {
  await i18n.changeLanguage('en');
  let latest = base;
  const { writes, reads, remount } = setup(() => response({ data: latest }), () => error('SETTINGS_WRITE_OUTCOME_UNKNOWN', 503));
  fireEvent.change(await screen.findByLabelText('Heartbeat interval (seconds)'), { target: { value: '40' } });
  fireEvent.change(screen.getByLabelText('Incoming ring timeout (seconds)'), { target: { value: '25' } });
  fireEvent.click(save('Timing settings'));
  await screen.findByText(/save result may be uncertain/i);
  expect(heartbeat()).toHaveValue(40);
  expect(save('Call and alert timing')).toBeDisabled();
  expect(reads()).toHaveLength(1);
  latest = { ...base, heartbeatSec: 50 };
  fireEvent.click(screen.getByRole('button', { name: 'Refresh settings' }));
  const acknowledge = await screen.findByRole('button', { name: /I have investigated/i });
  expect(heartbeat()).toHaveValue(40);
  expect(save('Timing settings')).toBeDisabled();
  expect(writes()).toHaveLength(1);
  remount();
  expect(heartbeat()).toHaveValue(40);
  expect(acknowledge).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /I have investigated/i }));
  expect(save('Timing settings')).toBeDisabled();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Keep my edit' })).toBeEnabled());
  expect(writes()).toHaveLength(1);
});

it('does not fall back to the unconditional writer when conditional support is missing', async () => {
  await i18n.changeLanguage('en');
  const { writes } = setup(() => response({ data: base }), () => error('NOT_FOUND', 404));
  fireEvent.change(await screen.findByLabelText('Heartbeat interval (seconds)'), { target: { value: '40' } });
  fireEvent.click(save('Timing settings'));
  await screen.findByText(/conditional saving is unavailable/i);
  expect(heartbeat()).toHaveValue(40);
  expect(writes().map(call => call[0])).toEqual(['/api/settings/conditional']);
});

const confirmation = 'Settings saved. The server confirmed your changes.';
const advancedTiming = 'Call and alert timing';

it('announces a More settings save only after a fresh matching GET, not its PUT response or cache', async () => {
  await i18n.changeLanguage('en');
  const changed = { ...base, inboundRingTimeoutSec: 25 };
  let getCount = 0;
  let finishWrite!: (value: Response) => void;
  let finishRead!: (value: Response) => void;
  const { reads, writes } = setup(() => ++getCount === 1
    ? response({ data: base })
    : new Promise<Response>(resolve => { finishRead = resolve; }),
  () => new Promise<Response>(resolve => { finishWrite = resolve; }));
  const input = await screen.findByLabelText('Incoming ring timeout (seconds)');
  fireEvent.change(input, { target: { value: '25' } });
  fireEvent.click(save(advancedTiming));
  act(() => { client.setQueryData(['settings'], { data: changed }); });
  expect(screen.queryByText(confirmation)).not.toBeInTheDocument();
  expect(reads()).toHaveLength(1);
  await act(async () => { finishWrite(response({ data: changed })); });
  const live = await screen.findByText('Reading the latest settings from the server…');
  const region = live.closest('[role="status"]');
  expect(region).not.toBeNull();
  expect(screen.queryByText(confirmation)).not.toBeInTheDocument();
  expect(save(advancedTiming)).toBeDisabled();
  expect(reads()).toHaveLength(2);
  expect(reads()[1][1]?.cache).toBe('no-store');
  expect(writes()).toHaveLength(1);
  await act(async () => { finishRead(response({ data: { ...changed, heartbeatSec: 47 } })); });
  expect((await screen.findByText(confirmation)).closest('[role="status"]')).toBe(region);
  expect(input).toBeEnabled();
  expect(heartbeat()).toHaveValue(47);
  expect(save(advancedTiming)).toBeDisabled();
  await act(async () => { await i18n.changeLanguage('zh-CN'); });
  expect((await screen.findByText('设置已保存。服务器已确认您的修改。')).closest('[role="status"]')).toBe(region);
  await act(async () => { await i18n.changeLanguage('zh-HK'); });
  expect((await screen.findByText('設定已儲存。伺服器已確認你的修改。')).closest('[role="status"]')).toBe(region);
  expect(writes()).toHaveLength(1);
});

it('reports a commit followed by different values without calling it a failure or resending', async () => {
  await i18n.changeLanguage('en');
  const changed = { ...base, heartbeatSec: 40, offlineAfterSec: 105 };
  let getCount = 0;
  const { reads, writes } = setup(() => response({ data: ++getCount === 1 ? base : { ...changed, offlineAfterSec: 120 } }),
    () => response({ data: changed }));
  const offline = await screen.findByLabelText('Offline threshold (seconds)');
  fireEvent.change(heartbeat(), { target: { value: '40' } });
  fireEvent.change(offline, { target: { value: '105' } });
  fireEvent.click(save('Timing settings'));
  const notice = await screen.findByText(/server committed your changes, but some values have since changed/i);
  expect(notice.closest('[role="status"]')).not.toBeNull();
  expect(screen.queryByText(confirmation)).not.toBeInTheDocument();
  expect(screen.queryByText(/could not be verified|server rejected the save|save result may be uncertain/i)).not.toBeInTheDocument();
  expect(offline).toHaveValue(105);
  expect(save('Timing settings')).toBeDisabled();
  const latest = screen.getByRole('button', { name: 'Use latest' });
  expect(latest).toBeEnabled();
  fireEvent.click(latest);
  expect(offline).toHaveValue(120);
  expect(save('Timing settings')).toBeDisabled();
  expect(reads()).toHaveLength(2);
  expect(writes()).toHaveLength(1);
  expect(JSON.parse(String(writes()[0][1]?.body))).toEqual({ changes: { heartbeatSec: 40, offlineAfterSec: 105 }, expected: { heartbeatSec: 30, offlineAfterSec: 90 } });
});

it.each(['malformed DTO', 'network failure'])('keeps a known commit separate from a %s and retries only the GET', async failure => {
  await i18n.changeLanguage('en');
  const changed = { ...base, heartbeatSec: 40 };
  let getCount = 0;
  const { reads, writes } = setup(() => {
    switch (++getCount) {
      case 1: return response({ data: base });
      case 2: return failure === 'network failure'
        ? Promise.reject(new TypeError('synthetic read failure'))
        : response({ data: { ...changed, heartbeatSec: '40' } });
      default: return response({ data: changed });
    }
  }, () => response({ data: changed }));
  fireEvent.change(await screen.findByLabelText('Heartbeat interval (seconds)'), { target: { value: '40' } });
  fireEvent.change(screen.getByLabelText('Incoming ring timeout (seconds)'), { target: { value: '25' } });
  fireEvent.click(save('Timing settings'));
  const warning = await screen.findByText(/server committed your changes, but the latest settings could not be verified/i);
  expect(warning.closest('[role="alert"]')).not.toBeNull();
  expect(screen.queryByText(confirmation)).not.toBeInTheDocument();
  expect(screen.queryByText(/some values have since changed|save result may be uncertain/i)).not.toBeInTheDocument();
  expect(heartbeat()).toHaveValue(40);
  expect(save(advancedTiming)).toBeDisabled();
  expect(reads()).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', { name: 'Retry refresh' }));
  expect((await screen.findByText(confirmation)).closest('[role="status"]')).not.toBeNull();
  expect(save(advancedTiming)).toBeEnabled();
  expect(reads()).toHaveLength(3);
  expect(writes()).toHaveLength(1);
});

it.each([
  { label: 'a valid DTO with the wrong changed value', body: base, status: 200 },
  { label: 'a non-200 response with matching values', body: { ...base, heartbeatSec: 40 }, status: 202 },
])('retains an unknown result for $label even when a later GET matches', async ({ body, status }) => {
  await i18n.changeLanguage('en');
  let getCount = 0;
  const { reads, writes } = setup(() => response({ data: ++getCount === 1 ? base : { ...base, heartbeatSec: 40 } }),
    () => response({ data: body }, status));
  fireEvent.change(await screen.findByLabelText('Heartbeat interval (seconds)'), { target: { value: '40' } });
  fireEvent.click(save('Timing settings'));
  expect((await screen.findByText(/save result may be uncertain/i)).closest('[role="alert"]')).not.toBeNull();
  expect(reads()).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Refresh settings' }));
  expect(await screen.findByRole('button', { name: /I have investigated/i })).toBeEnabled();
  expect(screen.queryByText(confirmation)).not.toBeInTheDocument();
  expect(save('Timing settings')).toBeDisabled();
  expect(reads()).toHaveLength(2);
  expect(writes()).toHaveLength(1);
});

it('does not turn a confirmed commit with unknown effects into a plain save after a matching GET', async () => {
  await i18n.changeLanguage('en');
  let getCount = 0;
  const { reads, writes } = setup(() => response({ data: ++getCount === 1 ? base : { ...base, heartbeatSec: 40 } }),
    () => error('SETTINGS_WRITE_COMMITTED_EFFECTS_UNKNOWN', 503));
  fireEvent.change(await screen.findByLabelText('Heartbeat interval (seconds)'), { target: { value: '40' } });
  fireEvent.click(save('Timing settings'));
  expect((await screen.findByText(/server committed the changes, but follow-up effects could not be confirmed/i)).closest('[role="alert"]')).not.toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh settings' }));
  expect(await screen.findByRole('button', { name: /I have reviewed the follow-up effects/i })).toBeEnabled();
  expect(screen.queryByText(confirmation)).not.toBeInTheDocument();
  expect(reads()).toHaveLength(2);
  expect(writes()).toHaveLength(1);
});

it('will not submit a write without an active session even if a form is mounted with settings', async () => {
  await i18n.changeLanguage('en');
  useSession.getState().setSession(null);
  const { writes } = setup(() => response({ data: base }), () => response({ data: { ...base, heartbeatSec: 40 } }));
  const input = await screen.findByLabelText('Heartbeat interval (seconds)');
  expect(input).toBeDisabled();
  fireEvent.submit(input.closest('form')!);
  expect(writes()).toHaveLength(0);
  expect(screen.queryByText(confirmation)).not.toBeInTheDocument();
});

it('does not start a post-write GET under a new session while the old read is being cancelled', async () => {
  await i18n.changeLanguage('en');
  const { reads, writes } = setup(() => response({ data: base }), () => response({ data: { ...base, heartbeatSec: 40 } }));
  const input = await screen.findByLabelText('Heartbeat interval (seconds)');
  let finishCancel!: () => void;
  const cancel = vi.spyOn(client, 'cancelQueries').mockImplementationOnce(() => new Promise<void>(resolve => { finishCancel = () => resolve(); }));
  fireEvent.change(input, { target: { value: '40' } });
  fireEvent.click(save('Timing settings'));
  await waitFor(() => expect(cancel).toHaveBeenCalledOnce());
  await act(async () => {
    useSession.getState().setSession(syntheticSession('synthetic-settings-replacement'));
    cleanup();
    client.clear();
    finishCancel();
  });
  expect(reads()).toHaveLength(1);
  expect(writes()).toHaveLength(1);
  cancel.mockRestore();
});

it('discards a late readback when the original settings session is retired', async () => {
  await i18n.changeLanguage('en');
  const changed = { ...base, heartbeatSec: 40 };
  let getCount = 0;
  let finishRead!: (value: Response) => void;
  const { reads, writes } = setup(() => ++getCount === 1
    ? response({ data: base })
    : new Promise<Response>(resolve => { finishRead = resolve; }), () => response({ data: changed }));
  fireEvent.change(await screen.findByLabelText('Heartbeat interval (seconds)'), { target: { value: '40' } });
  fireEvent.click(save('Timing settings'));
  await screen.findByText('Reading the latest settings from the server…');
  expect(reads()).toHaveLength(2);
  await act(async () => {
    // Match the app provider's retirement: discard the original session's query cache.
    useSession.getState().setSession(null);
    cleanup();
    client.clear();
    finishRead(response({ data: changed }));
  });
  expect(reads()[1][1]?.signal?.aborted).toBe(true);
  expect(client.getQueryData(['settings'])).toBeUndefined();
  expect(client.getQueryData(['settings-write-status'])).toBeUndefined();
  expect(writes()).toHaveLength(1);
});
