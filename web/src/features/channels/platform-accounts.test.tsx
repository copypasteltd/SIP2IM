import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import { useSession } from '../../stores/session';
import { PlatformAccounts } from './platform-accounts';

const empty = { telegram: { enabled: false, apiId: null, apiHashSet: false, accountId: null, textEnabled: false,
  smsCommandsEnabled: false, smsForwardEnabled: false, alertPushEnabled: false }, qq: { enabled: false, smsCommandsEnabled: false, smsForwardEnabled: false } };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('saves Telegram and QQ account settings and never sends an empty secret', async () => {
  await i18n.changeLanguage('en');
  useSession.setState({ session: { token: 't', expiresAt: Date.now() + 60_000 } as never });
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => new Response(JSON.stringify({ data:
    init?.method === 'PUT' ? { ...empty, telegram: { ...empty.telegram, enabled: true, apiId: 5, apiHashSet: true, accountId: 9 }, restarting: true } : empty }), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  render(<QueryClientProvider client={new QueryClient()}><PlatformAccounts/></QueryClientProvider>);
  fireEvent.click(await screen.findByLabelText('Enable Telegram'));
  fireEvent.change(screen.getByLabelText('API ID (from my.telegram.org)'), { target: { value: '5' } });
  fireEvent.change(screen.getByLabelText('API hash'), { target: { value: 'fixture-hash' } });
  fireEvent.change(screen.getByLabelText('Numeric Telegram ID of the bridge account'), { target: { value: '9' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save Telegram settings' }));
  await screen.findByText('Saved. The services are restarting to apply the settings.');
  const put = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT');
  expect(JSON.parse(String(put?.[1]?.body))).toEqual({ telegram: { enabled: true, apiId: 5, apiHash: 'fixture-hash', accountId: 9,
    textEnabled: false, smsCommandsEnabled: false, smsForwardEnabled: false, alertPushEnabled: false }, qq: { enabled: false, smsCommandsEnabled: false, smsForwardEnabled: false } });
  await waitFor(() => expect((screen.getByLabelText('API hash') as HTMLInputElement).value).toBe(''));
});

it('rejects a non-numeric ID before sending', async () => {
  await i18n.changeLanguage('en');
  useSession.setState({ session: { token: 't', expiresAt: Date.now() + 60_000 } as never });
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => { expect(init?.method ?? 'GET').toBe('GET'); expect(typeof _url).toBe('string'); return new Response(JSON.stringify({ data: empty }), { status: 200 }); });
  vi.stubGlobal('fetch', fetchMock);
  render(<QueryClientProvider client={new QueryClient()}><PlatformAccounts/></QueryClientProvider>);
  fireEvent.change(await screen.findByLabelText('API ID (from my.telegram.org)'), { target: { value: 'abc' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save Telegram settings' }));
  await screen.findByText('API ID and numeric ID must be positive integers.');
  expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
});

it('saves QQ switches alone and sends Telegram back exactly as stored, without a secret', async () => {
  await i18n.changeLanguage('en');
  useSession.setState({ session: { token: 't', expiresAt: Date.now() + 60_000 } as never });
  const stored = { ...empty, telegram: { ...empty.telegram, enabled: true, apiId: 5, apiHashSet: true, accountId: 9, textEnabled: true } };
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => new Response(JSON.stringify({ data: init?.method === 'PUT' ? { ...stored, qq: { enabled: true, smsCommandsEnabled: false, smsForwardEnabled: false }, restarting: true } : stored }), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  render(<QueryClientProvider client={new QueryClient()}><PlatformAccounts/></QueryClientProvider>);
  fireEvent.click(await screen.findByRole('switch', { name: 'Enable QQ' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save QQ settings' }));
  await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(true));
  const put = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT');
  expect(JSON.parse(String(put?.[1]?.body))).toEqual({ telegram: { enabled: true, apiId: 5, accountId: 9, textEnabled: true, smsCommandsEnabled: false,
    smsForwardEnabled: false, alertPushEnabled: false }, qq: { enabled: true, smsCommandsEnabled: false, smsForwardEnabled: false } });
});
