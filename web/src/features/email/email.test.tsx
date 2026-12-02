import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EmailPage } from './email';
import { EmailCommandGenerator } from './command';
import { EmailResult } from './result';
import { SmsForwardingStatus } from '../sms/sms';
import { Alerts } from '../records/alerts';
import { useSession } from '../../stores/session';
import i18n from '../../i18n';
import { deviceFixture, emailFixture, enabledEmailFixture, signedFixture } from './fixtures.test-support';
import type { EmailReadback } from '../../api/email';

let client: QueryClient;
beforeEach(async () => {
  await i18n.changeLanguage('en');
  useSession.getState().setSession({ token: 'synthetic-email-ui', username: 'fixture', expiresAt: Date.now() + 600_000 });
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
});
afterEach(() => { cleanup(); client.clear(); useSession.getState().setSession(null); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
function mount(node = <EmailPage/>) { return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>); }
const saveButton = () => screen.getByRole('button', { name: 'Save email configuration' });
const refreshButton = () => screen.getByRole('button', { name: 'Refresh email configuration and state' });
const json = (data: unknown) => Response.json({ data });
it('defaults off without test-mail actions, green states, secret readback or device requests', async () => {
  const fixture = emailFixture(), fetcher = vi.fn(async () => json({ ...fixture, secrets: { ...fixture.secrets, smtpPassword: 'MUST-NOT-READ-BACK' } })); vi.stubGlobal('fetch', fetcher);
  const storage = vi.spyOn(Storage.prototype, 'setItem');
  const { container } = mount();
  expect(await screen.findByRole('heading', { name: 'Features' })).toBeInTheDocument();
  for (const checkbox of screen.getAllByRole('checkbox')) expect(checkbox).not.toBeChecked();
  expect(screen.getAllByText('Disabled', { selector: '.status' })).toHaveLength(2);
  expect(container.querySelector('.status-ok')).toBeNull(); expect(container.textContent).not.toContain('MUST-NOT-READ-BACK');
  expect(container.querySelector('input[type=password]')).toBeNull();
  expect(screen.getByRole('button', { name: 'Check authentication only' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Generate signed text only' })).toBeDisabled();
  expect(screen.queryByRole('button', { name: /send|test mail|send email/i })).not.toBeInTheDocument();
  expect(fetcher).toHaveBeenCalledTimes(1); expect(storage).not.toHaveBeenCalled();
});
it('saves exact current revision, never returns a secret and clears secret inputs after confirmed save', async () => {
  let current = emailFixture();
  const fetcher = vi.fn(async (_url: string, options?: RequestInit) => {
    if (options?.method === 'PUT') { const body = JSON.parse(String(options.body)); current = { ...emailFixture(false, 2), config: body.config, secrets: { smtpPasswordSet: true, pop3PasswordSet: false, commandKeySet: false } }; }
    return json(current);
  }); vi.stubGlobal('fetch', fetcher); const storage = vi.spyOn(Storage.prototype, 'setItem'); mount();
  await screen.findByRole('heading', { name: 'Features' });
  fireEvent.change(screen.getByLabelText(/SMTP password \/ app password ·/), { target: { value: 'replace' } });
  const secret = screen.getByLabelText('New SMTP password / app password');
  expect(secret).toHaveAttribute('type', 'password'); expect(secret).toHaveValue('');
  fireEvent.change(secret, { target: { value: 'synthetic-password-only' } }); fireEvent.click(saveButton());
  expect(await screen.findByText('Configuration saved. No test email was sent.')).toBeInTheDocument();
  const writes = fetcher.mock.calls.filter(([, options]) => options?.method === 'PUT');
  expect(writes).toHaveLength(1); expect(JSON.parse(String(writes[0][1]!.body))).toEqual({ expectedRevision: 1, config: emailFixture().config, secrets: { smtpPassword: 'synthetic-password-only' } });
  expect(screen.queryByLabelText('New SMTP password / app password')).not.toBeInTheDocument();
  expect(storage).not.toHaveBeenCalled(); expect(document.body.textContent).not.toContain('synthetic-password-only');
});
it('blank replacement preserves the stored secret, while explicit clear sends null', async () => {
  let current = emailFixture(); current.secrets.smtpPasswordSet = true;
  const fetcher = vi.fn(async (_url: string, options?: RequestInit) => {
    if (options?.method === 'PUT') { const body = JSON.parse(String(options.body)); current = { ...emailFixture(false, current.revision + 1), config: body.config }; }
    return json(current);
  }); vi.stubGlobal('fetch', fetcher); mount(); await screen.findByRole('heading', { name: 'Features' });
  fireEvent.change(screen.getByLabelText(/SMTP password \/ app password ·/), { target: { value: 'replace' } });
  fireEvent.change(screen.getByLabelText('SMTP host'), { target: { value: 'smtp.example.test' } }); fireEvent.click(saveButton());
  await screen.findByText('Configuration saved. No test email was sent.');
  let writes = fetcher.mock.calls.filter(([, options]) => options?.method === 'PUT'); expect(JSON.parse(String(writes[0][1]!.body))).not.toHaveProperty('secrets');
  await waitFor(() => expect(screen.getByLabelText(/SMTP password \/ app password ·/)).toBeEnabled());
  fireEvent.change(screen.getByLabelText(/SMTP password \/ app password ·/), { target: { value: 'clear' } }); fireEvent.click(saveButton());
  await waitFor(() => expect(fetcher.mock.calls.filter(([, options]) => options?.method === 'PUT')).toHaveLength(2));
  writes = fetcher.mock.calls.filter(([, options]) => options?.method === 'PUT'); expect(JSON.parse(String(writes[1][1]!.body))).toHaveProperty('secrets', { smtpPassword: null });
});
it('retains CAS-conflicted draft, reads back latest and requires explicit review without auto-save', async () => {
  let current = emailFixture(), writes = 0;
  const fetcher = vi.fn(async (_url: string, options?: RequestInit) => {
    if (options?.method === 'PUT') { writes++; current = emailFixture(false, 2); current.config.smtp.host = 'other.example.test'; return Response.json({ error: { code: 'EMAIL_CONFIG_CONFLICT' } }, { status: 409 }); }
    return json(current);
  }); vi.stubGlobal('fetch', fetcher); mount(); await screen.findByRole('heading', { name: 'Features' });
  fireEvent.change(screen.getByLabelText('SMTP host'), { target: { value: 'draft.example.test' } }); fireEvent.click(saveButton());
  await screen.findByText(/Save or check conflicted/); expect(screen.getByLabelText('SMTP host')).toHaveValue('draft.example.test'); expect(writes).toBe(1);
  await waitFor(() => expect(refreshButton()).toBeEnabled()); fireEvent.click(refreshButton());
  await waitFor(() => expect(screen.getByRole('button', { name: 'Review retained draft with latest revision' })).toBeEnabled());
  expect(saveButton()).toBeDisabled(); expect(screen.getByLabelText('SMTP host')).toHaveValue('draft.example.test');
  fireEvent.click(screen.getByRole('button', { name: 'Review retained draft with latest revision' }));
  expect(saveButton()).toBeEnabled(); expect(screen.getByLabelText('SMTP host')).toHaveValue('draft.example.test'); expect(writes).toBe(1);
  expect(screen.getByText('Current revision: 2')).toBeInTheDocument();
});
it('does not replay an unknown save; clears secret draft but retains non-secret edits', async () => {
  const fetcher = vi.fn(async (_url: string, options?: RequestInit) => options?.method === 'PUT' ? Response.json({ error: { code: 'EMAIL_CONFIG_UNKNOWN' } }, { status: 503 }) : json(emailFixture())); vi.stubGlobal('fetch', fetcher); mount();
  await screen.findByRole('heading', { name: 'Features' });
  fireEvent.change(screen.getByLabelText('SMTP host'), { target: { value: 'draft.example.test' } });
  fireEvent.change(screen.getByLabelText(/SMTP password \/ app password ·/), { target: { value: 'replace' } }); fireEvent.change(screen.getByLabelText('New SMTP password / app password'), { target: { value: 'synthetic-unknown-secret' } }); fireEvent.click(saveButton());
  expect(await screen.findByText(/Save outcome is unknown/)).toBeInTheDocument(); expect(screen.getByLabelText('SMTP host')).toHaveValue('draft.example.test'); expect(screen.queryByLabelText('New SMTP password / app password')).not.toBeInTheDocument();
  expect(saveButton()).toBeDisabled(); expect(fetcher.mock.calls.filter(([, options]) => options?.method === 'PUT')).toHaveLength(1);
});
it('checks only saved authentication with expectedRevision and keeps SMTP separate from POP3 and delivery', async () => {
  let current = enabledEmailFixture();
  const fetcher = vi.fn(async (url: string) => { if (url === '/api/email/check') { current = structuredClone(current); current.health.smtp = { state: 'ready', reason: 'READY', observedAt: Date.now() }; current.health.pop3 = { state: 'auth_failed', reason: 'AUTH_FAILED', observedAt: Date.now() }; } return json(current); }); vi.stubGlobal('fetch', fetcher);
  const { container } = mount(); await screen.findByRole('heading', { name: 'Features' }); fireEvent.click(screen.getByRole('button', { name: 'Check authentication only' }));
  expect(await screen.findByText('Authentication / capabilities observed only')).not.toHaveClass('status-ok'); expect(screen.getByText('Authentication failed')).toHaveClass('status-err'); expect(container.querySelector('.status-ok')).toBeNull();
  const calls = fetcher.mock.calls as unknown as [string, RequestInit][]; const check = calls.find(([url]) => url === '/api/email/check')!;
  expect(JSON.parse(String(check[1].body))).toEqual({ expectedRevision: 1 }); expect(calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1);
  expect(screen.getByText('Email / SMS delivery not observed')).toBeInTheDocument(); expect(screen.getByRole('button', { name: 'Generate signed text only' })).toBeDisabled();
});
it('fails closed for unavailable backend and retires the page on 401', async () => {
  const fetcher = vi.fn(async () => Response.json({ error: { code: 'UNAUTHORIZED' } }, { status: 401 })); vi.stubGlobal('fetch', fetcher); mount();
  expect(await screen.findByText('Administrator session expired. Sign in again before reading email configuration.')).toBeInTheDocument();
  expect(screen.queryByLabelText('SMTP host')).not.toBeInTheDocument(); expect(useSession.getState().session).toBeNull();
});
it('discards a late save and all secret drafts when the administrator session changes', async () => {
  let complete!: (value: Response) => void;
  const fetcher = vi.fn(async (_url: string, options?: RequestInit) => options?.method === 'PUT' ? await new Promise<Response>(done => { complete = done; }) : json(emailFixture())); vi.stubGlobal('fetch', fetcher); mount(); await screen.findByRole('heading', { name: 'Features' });
  fireEvent.change(screen.getByLabelText('SMTP host'), { target: { value: 'retired.example.test' } }); fireEvent.click(saveButton());
  await waitFor(() => expect(complete).toBeTypeOf('function'));
  await act(async () => { useSession.getState().setSession({ token: 'synthetic-replacement', username: 'other', expiresAt: Date.now() + 60_000 }); });
  await waitFor(() => expect(screen.getByLabelText('SMTP host')).toHaveValue(''));
  await act(async () => { const late = emailFixture(false, 2); late.config.smtp.host = 'retired.example.test'; complete(json(late)); });
  expect(screen.getByLabelText('SMTP host')).toHaveValue(''); expect(screen.queryByText('Configuration saved. No test email was sent.')).not.toBeInTheDocument();
});
async function generatorFixture(onReadback = vi.fn(), replacement?: EmailReadback) {
  const current = enabledEmailFixture(); current.health.mailbox = { state: 'ready', reason: 'READY', observedAt: Date.now() };
  const generated = signedFixture();
  const fetcher = vi.fn(async (url: string, options?: RequestInit) => { void options; return url.startsWith('/api/devices?') ? Response.json({ data: [deviceFixture], nextCursor: null }) : url === '/api/devices/device-fixture' ? json(deviceFixture) : url === '/api/email/command' ? json(generated) : json(replacement ?? current); }); vi.stubGlobal('fetch', fetcher);
  const view = mount(<EmailCommandGenerator readback={current} available onReadback={onReadback}/>);
  await screen.findByRole('option', { name: /Fixture device/ }); fireEvent.change(screen.getByLabelText('Device'), { target: { value: 'device-fixture' } });
  await screen.findByRole('option', { name: /sim-fixture/ }); fireEvent.change(screen.getByLabelText('SIM (explicit target)'), { target: { value: 'sim-fixture' } });
  fireEvent.change(screen.getByLabelText('SMS recipient (CN / HK or non-emergency short code)'), { target: { value: '10086' } }); fireEvent.change(screen.getByLabelText('SMS body'), { target: { value: 'Synthetic SMS only' } });
  return { view, current, generated, fetcher, onReadback };
}
it('generates exact copyable To/Subject/three lines, verifies current epoch and never submits SMS or mail', async () => {
  const { generated, fetcher } = await generatorFixture();
  const clipboard = { writeText: vi.fn(async () => {}) }; vi.stubGlobal('navigator', { ...navigator, clipboard });
  fireEvent.click(screen.getByRole('button', { name: 'Generate signed text only' }));
  expect(await screen.findByText('Signed text generated only; no email or SMS sent.')).toBeInTheDocument();
  expect(screen.getByLabelText('Exact three-line plain-text body')).toHaveValue(generated.body);
  fireEvent.click(screen.getByRole('button', { name: 'Copy To, Subject and body' })); await screen.findByText('Copied. Nothing was sent automatically.');
  expect(clipboard.writeText).toHaveBeenCalledWith('To: ' + generated.to + '\nSubject: ' + generated.subject + '\n\n' + generated.body);
  const posts = fetcher.mock.calls.filter(([, options]) => (options as RequestInit | undefined)?.method === 'POST');
  expect(posts).toHaveLength(1); expect(posts[0][0]).toBe('/api/email/command'); expect(JSON.parse(String((posts[0][1] as RequestInit).body))).toEqual({ deviceId: 'device-fixture', simId: 'sim-fixture', to: '10086', body: 'Synthetic SMS only', expiresInSec: 300 });
});
it('discards generated text when readback reports a new config epoch', async () => {
  const next = enabledEmailFixture(2); next.health.mailbox = { state: 'ready', reason: 'READY', observedAt: Date.now() };
  const { onReadback } = await generatorFixture(vi.fn(), next); fireEvent.click(screen.getByRole('button', { name: 'Generate signed text only' }));
  expect(await screen.findByText(/Previous generated text was discarded/)).toBeInTheDocument(); expect(screen.queryByLabelText('Exact three-line plain-text body')).not.toBeInTheDocument(); expect(onReadback).toHaveBeenCalledWith(next);
});
it('shows independent email projections in SMS and current alerts without claiming delivery or enabling retry', async () => {
  const accepted = { schemaVersion: 1, state: 'accepted', reason: 'UPSTREAM_ACCEPTED', stage: 'settled', settledAt: '2026-12-03T00:00:00.000Z', noRetry: true };
  const view = mount(<SmsForwardingStatus forwarding={{ qq: null, telegram: null, email: accepted }}/>);
  expect(screen.getByText('SMTP accepted; delivery unconfirmed')).not.toHaveClass('status-ok'); expect(screen.getByText('Upstream accepted, not delivered proof')).toBeInTheDocument();
  view.unmount(); vi.stubGlobal('fetch', vi.fn(async () => Response.json({ data: [{ id: 'alert-fixture', type: 'fixture', subjectId: 'safe-id', severity: 'warning', state: 'open', lastAt: 1, emailPushState: accepted }], nextCursor: null })));
  mount(<Alerts/>); expect(await screen.findByText('SMTP accepted; delivery unconfirmed')).not.toHaveClass('status-ok'); expect(screen.getByText('Email · current alert result')).toBeInTheDocument();
});
it.each(['zh-CN', 'zh-HK', 'en', 'ru'])('renders full translated controls, reasons and safe legacy results in %s', async language => {
  await i18n.changeLanguage(language); vi.stubGlobal('fetch', vi.fn(async () => json(emailFixture()))); const { container } = mount(); await screen.findByRole('heading', { name: i18n.t('emailPage.features') });
  expect(container.textContent).not.toContain('emailPage.');
  const result = render(<EmailResult value={{ schemaVersion: 1, state: 'unknown', noRetry: true, reason: 'COMMIT_UNKNOWN', stage: 'recovery', settledAt: null }}/>);
  expect(result.container.textContent).not.toContain('emailPage.'); expect(within(result.container).getByText(i18n.t('emailPage.reason.COMMIT_UNKNOWN'))).toBeInTheDocument();
});
