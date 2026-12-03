import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AppProviders } from '../../app/providers';
import { ChannelActions } from './channel-actions';
import { useLoginSteps } from '../../realtime/login-steps';
import { useConnection } from '../../realtime/use-admin-socket';
import { useSession } from '../../stores/session';
import type { Channel } from '../../api/management';
import { matchesRecovery, parseOperationStatus } from './login-operation';
import i18n from '../../i18n';
vi.mock('../../realtime/admin-socket', () => ({ startAdminSocket: () => () => {} }));
const id = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const path = '/api/channels/qq/login';
const terminal = { status: 'terminal' as const, operationId: id, outcome: 'ack' as const };
const recovery = { platform: 'qq', operationId: id, outcome: 'ack', terminalAt: '2026-12-03T01:00:00Z', recoveredAt: '2026-12-03T01:01:00Z', actor: 'fixture' };
const channel: Channel = { platform: 'qq', state: 'logged_in', alias: null, voiceVerified: false, isInbound: true, pairedUser: null,
  capabilities: { login: true, sendMessage: false, receiveMessage: false, dial: false, receiveAudio: false, sendAudio: false, maxConcurrentCalls: 0 },
  businessHealth: { schemaVersion: 1, adapter: { transport: 'connected' }, account: { reportedState: 'reported_online', authentication: 'reauth_required' }, smsForwarding: { state: 'blocked', reason: 'QQ_AUTH_REQUIRED' }, smsCommands: { state: 'blocked', reason: 'QQ_AUTH_REQUIRED' }, evidence: { source: 'kernel_response', observedAt: Date.now(), receivedAt: Date.now(), expiresAt: Date.now() + 300_000, stale: false, reason: 'QQ_AUTH_REQUIRED', kernelResult: -10003 }, delivery: 'unobserved', recommendedAction: 'reauthenticate' } };
const response = (data: unknown) => Response.json({ data });
function uncertain() { act(() => { const op = { kind: 'start' as const }; useLoginSteps.getState().begin('qq', op); useLoginSteps.getState().reject('qq', op, true); }); }
const show = () => render(<AppProviders><ChannelActions channel={channel}/></AppProviders>);
const read = () => fireEvent.click(screen.getByRole('button', { name: 'Read login operation status' }));
async function release() {
  await screen.findByText('Confirmed outcome: the adapter acknowledged the operation. This does not prove account recovery.');
  const button = screen.getByRole('button', { name: 'Release this completed operation' });
  expect(button).toBeDisabled(); fireEvent.click(screen.getByRole('checkbox')); expect(button).toBeEnabled(); fireEvent.click(button);
}
beforeEach(async () => { await i18n.changeLanguage('en'); useSession.getState().setSession({ token: 'fixture', username: 'synthetic', expiresAt: Date.now() + 300_000 }); useConnection.getState().setState('connected'); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); useSession.getState().setSession(null); useLoginSteps.getState().clearAll(); useConnection.getState().setState('disconnected'); });

it('shows an unknown durable operation without replaying or clearing it from an idle read', async () => {
  let idle = false;
  const fetcher = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => response(idle ? { status: 'idle', operationId: null, outcome: null } : { status: 'unknown', operationId: id, outcome: null })); vi.stubGlobal('fetch', fetcher);
  uncertain(); show(); read();
  expect(await screen.findByText(/A previous login operation has no confirmed outcome/)).toHaveTextContent(id);
  expect(screen.getByRole('button', { name: 'Reauthenticate' })).toBeDisabled(); expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  idle = true; read(); await screen.findByText(/The server reports no reserved operation/);
  expect(useLoginSteps.getState().progress.qq?.phase).toBe('uncertain'); expect(screen.getByRole('button', { name: 'Reauthenticate' })).toBeDisabled();
  expect(fetcher.mock.calls.every(([, init]) => !init || (init as RequestInit).method === 'GET')).toBe(true);
});
it('allows read-only status checks while waiting for a prompt after a start ACK', async () => {
  const fetcher = vi.fn(async (url: string) => response(url.endsWith('/operation') ? { status: 'pending', operationId: id, outcome: null } : {})); vi.stubGlobal('fetch', fetcher);
  show(); fireEvent.click(screen.getByRole('button', { name: 'Reauthenticate' }));
  await screen.findByText('Waiting for a new login prompt or account update.'); read(); await screen.findByText(/A login operation is still running/);
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([path, path + '/operation']); expect(useLoginSteps.getState().progress.qq?.phase).toBe('waiting');
});
it('requires explicit exact-terminal release and audit before restoring a QR without another login', async () => {
  const fetcher = vi.fn(async (url: string) => response(url.endsWith('/operation') ? terminal : url.includes('/recovery/') ? recovery : url.endsWith('/step') ? { challengeId: other, step: 'qr', qrPngBase64: 'cG5n', hint: null } : {})); vi.stubGlobal('fetch', fetcher);
  uncertain(); show(); read(); await release();
  expect(await screen.findByRole('img', { name: 'Sign-in QR code' })).toHaveAttribute('src', 'data:image/png;base64,cG5n');
  expect(useLoginSteps.getState().progress.qq).toBeUndefined(); expect(channel.businessHealth?.account.authentication).toBe('reauth_required');
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([path + '/operation', path + '/operation/release', path + '/operation/recovery/' + id, path + '/step']);
  const request = fetcher.mock.calls[1] as unknown as [string, RequestInit]; expect(JSON.parse(String(request[1].body))).toEqual({ operationId: id, outcome: 'ack' });
});
it('keeps an unknown release blocked and checks exact audit evidence instead of repeating the write', async () => {
  let valid = false;
  const fetcher = vi.fn(async (url: string) => response(url.endsWith('/operation') ? terminal : url.includes('/recovery/') ? { ...recovery, operationId: valid ? id : other } : null)); vi.stubGlobal('fetch', fetcher);
  uncertain(); show(); read(); await release();
  await screen.findByText(/Release has not been confirmed/); expect(useLoginSteps.getState().progress.qq?.phase).toBe('uncertain');
  expect(screen.getByRole('button', { name: 'Release this completed operation' })).toBeDisabled(); valid = true; read();
  await screen.findByText(/The exact completed operation was released and confirmed/);
  expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/release'))).toHaveLength(1); expect(useLoginSteps.getState().progress.qq?.phase).toBe('missed');
});
it('resolves a lost release response only through exact durable audit evidence', async () => {
  const fetcher = vi.fn(async (url: string) => url.endsWith('/release') ? Response.json({ error: { code: 'TIMEOUT_UNKNOWN' } }, { status: 504 }) : response(url.endsWith('/operation') ? terminal : url.includes('/recovery/') ? recovery : null)); vi.stubGlobal('fetch', fetcher);
  uncertain(); show(); read(); await release(); await screen.findByText(/Release has not been confirmed/); read();
  await screen.findByText(/The exact completed operation was released and confirmed/); expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/release'))).toHaveLength(1);
});
it('invalidates a terminal release choice when a newer login observation arrives', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => response(terminal))); uncertain(); show(); read(); await screen.findByRole('checkbox'); fireEvent.click(screen.getByRole('checkbox'));
  act(() => useLoginSteps.getState().observeStep('qq', { challengeId: other, step: 'qr', qrPngBase64: 'cG5n', hint: null }));
  expect(screen.getByRole('button', { name: 'Release this completed operation' })).toBeDisabled(); expect(useLoginSteps.getState().progress.qq?.phase).toBe('uncertain');
});
it('fences a delayed status response after the connection epoch changes', async () => {
  let finish!: (r: Response) => void; const fetcher = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(() => new Promise<Response>(resolve => { finish = resolve; })); vi.stubGlobal('fetch', fetcher);
  uncertain(); show(); read(); act(() => { useConnection.getState().setState('disconnected'); useConnection.getState().setState('connected'); });
  await act(async () => { finish(response(terminal)); }); expect(screen.queryByRole('checkbox')).not.toBeInTheDocument(); expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true); expect(useLoginSteps.getState().progress.qq?.phase).toBe('uncertain');
});
it('ends a stalled read at ten seconds without accepting its late response', async () => {
  let finish!: (r: Response) => void; const fetcher = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(() => new Promise<Response>(resolve => { finish = resolve; })); vi.stubGlobal('fetch', fetcher);
  uncertain(); show(); vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); read();
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); }); expect(screen.getByText(/Could not read a valid login operation status/)).toBeInTheDocument();
  await act(async () => { finish(response(terminal)); }); expect(screen.queryByRole('checkbox')).not.toBeInTheDocument(); expect(useLoginSteps.getState().progress.qq?.phase).toBe('uncertain');
});
it('renders a fixed recovery reason and explains a QR prompt with no image', async () => {
  show(); act(() => { const op = { kind: 'start' as const }; useLoginSteps.getState().begin('qq', op); useLoginSteps.getState().accept('qq', op); useLoginSteps.getState().observeStep('qq', { challengeId: other, step: 'qr', qrPngBase64: null, hint: 'RECOVERY_UNCONFIRMED' }); });
  expect(screen.getByText('Recovery has not been confirmed')).toBeInTheDocument(); expect(screen.getByRole('heading', { name: 'Preparing QQ sign-in' })).toBeInTheDocument(); expect(screen.queryByText(/No scannable QR code is available/)).not.toBeInTheDocument(); expect(screen.queryByText('RECOVERY_UNCONFIRMED')).not.toBeInTheDocument();
});
it('rejects malformed status and mismatched recovery evidence', () => {
  for (const value of [null, {}, { status: 'idle', operationId: id, outcome: null }, { ...terminal, operationId: id + '\n' }, { ...terminal, outcome: 'unknown' }]) expect(parseOperationStatus(value)).toBeUndefined();
  expect(matchesRecovery({ ...recovery, platform: 'telegram' }, 'qq', terminal)).toBe(false); expect(matchesRecovery({ ...recovery, outcome: 'offline' }, 'qq', terminal)).toBe(false); expect(matchesRecovery(recovery, 'qq', terminal)).toBe(true);
});

it('bounds a stalled login request and ignores a later ACK without replay', async () => {
 let finish!: (r: Response) => void;
 const fetcher=vi.fn<(url:string,init?:RequestInit)=>Promise<Response>>(()=>new Promise<Response>(resolve=>{finish=resolve;}));vi.stubGlobal('fetch',fetcher);
 show();vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});fireEvent.click(screen.getByRole('button',{name:'Reauthenticate'}));
 expect(screen.getByText('Sending the sign-in operation. Waiting for the server reply…')).toBeInTheDocument();
 await act(async()=>{await vi.advanceTimersByTimeAsync(10_000);});
 expect(screen.getByText(/Submission outcome is unknown/)).toBeInTheDocument();expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
 await act(async()=>{finish(response({}));});expect(useLoginSteps.getState().progress.qq?.phase).toBe('uncertain');expect(fetcher).toHaveBeenCalledOnce();
 expect(screen.getByRole('button',{name:'Read login operation status'})).toBeEnabled();
});

it('releases only an explicitly confirmed retired-unknown reservation while keeping authentication blocked',async()=>{
 const retired={...terminal,outcome:'retired_unknown' as const};
 const fetcher=vi.fn<(url:string,init?:RequestInit)=>Promise<Response>>(async url=>response(url.endsWith('/operation')?retired:url.includes('/recovery/')?{...recovery,outcome:'retired_unknown'}:null));vi.stubGlobal('fetch',fetcher);
 uncertain();show();read();expect(await screen.findByText('The old connection was retired. The original outcome is still unknown; releasing its reservation does not mean sign-in succeeded.')).toBeInTheDocument();
 const button=screen.getByRole('button',{name:'Release this completed operation'});expect(button).toBeDisabled();fireEvent.click(screen.getByRole('checkbox'));fireEvent.click(button);
 await screen.findByText(/The exact completed operation was released and confirmed/);
 expect(JSON.parse(String(fetcher.mock.calls[1][1]?.body))).toEqual({operationId:id,outcome:'retired_unknown'});expect(useLoginSteps.getState().progress.qq?.phase).toBe('missed');expect(channel.businessHealth?.account.authentication).toBe('reauth_required');
 expect(fetcher.mock.calls.filter(([url])=>url===path)).toHaveLength(0);
});
