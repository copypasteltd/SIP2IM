import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import { useSession } from '../../stores/session';
import { AccessPage } from './access';

const account = { id: 'acc_01M8Q0000000000000000000AA', name: 'erp', enabled: true, expiresAt: null, note: null,
  permissions: { smsSend: true, smsReceive: false, callOut: false, callIn: false, sipMessage: false },
  allSims: true, simIds: [], ipAllow: [], defaultSimId: null, longSmsMode: 'udh', credentials: { smpp: null, sip: null }, createdAt: 1, updatedAt: 1 };
const json = (data: unknown, status = 200) => new Response(JSON.stringify({ data }), { status });

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('creates an account and shows a newly issued SMPP password once', async () => {
  await i18n.changeLanguage('en');
  useSession.setState({ session: { token: 't', expiresAt: Date.now() + 60_000 } as never });
  let accounts: unknown[] = [];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/access/accounts' && init?.method === 'POST') { accounts = [account]; return json(account, 201); }
    if (url === '/api/access/accounts') return json(accounts);
    if (url === '/api/access/routes') return json([]);
    if (url.endsWith('/credentials/smpp/reset')) return json({ login: 'smabcdef', password: 'Pw3456789' });
    return json(null, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
  render(<QueryClientProvider client={new QueryClient()}><AccessPage/></QueryClientProvider>);
  expect(await screen.findByText('No access accounts yet.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'New account' }));
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'erp' } });
  fireEvent.click(screen.getByLabelText('Send SMS'));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByText('erp');
  const post = fetchMock.mock.calls.find(([u, i]) => u === '/api/access/accounts' && i?.method === 'POST');
  expect(JSON.parse(String(post?.[1]?.body))).toMatchObject({ name: 'erp', enabled: true, expiresAt: null, allSims: true, ipAllow: [],
    permissions: { smsSend: true, smsReceive: false, callOut: false, callIn: false, sipMessage: false } });
  fireEvent.click(screen.getAllByRole('button', { name: 'Issue password' })[0]!);
  expect(await screen.findByText('Pw3456789')).toBeInTheDocument();
  await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith('/credentials/smpp/reset'))).toBe(true));
});

it('switches to settings and rejects an out-of-range queue limit', async () => {
  await i18n.changeLanguage('en');
  useSession.setState({ session: { token: 't', expiresAt: Date.now() + 60_000 } as never });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url === '/api/access/settings'
    ? json({ smsQueueLimit: 10, recordRetentionDays: 90, recordingEnabled: false }) : json([])));
  render(<QueryClientProvider client={new QueryClient()}><AccessPage/></QueryClientProvider>);
  fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
  const input = await screen.findByLabelText('Access SMS queue limit per SIM');
  fireEvent.change(input, { target: { value: '0' } });
  expect(screen.getByText('Enter whole numbers in the allowed range.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
});
