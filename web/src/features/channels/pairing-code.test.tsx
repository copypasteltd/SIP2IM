import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AppProviders } from '../../app/providers';
import i18n from '../../i18n';
import { useConnection } from '../../realtime/use-admin-socket';
import { useSession } from '../../stores/session';
import { PairingCode } from './pairing-code';

vi.mock('../../realtime/admin-socket', () => ({ startAdminSocket: () => () => {} }));

const show = (platform: 'telegram' | 'qq' = 'telegram') => render(<AppProviders><PairingCode platform={platform}/></AppProviders>);
const session = (token = 'fixture-admin') => ({ token, username: 'offline fixture', expiresAt: Date.now() + 300_000 });
const response = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const issued = '01234567';
const launcher = () => screen.getByRole('button', { name: 'Pairing code' });
const generator = () => screen.getByRole('button', { name: 'Generate pairing code' });
const close = () => fireEvent.click(screen.getByRole('button', { name: 'Close' }));

function mockRequests(issue: () => Response | Promise<Response>) {
  const fetcher = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === '/api/channels/telegram/pairing-availability' && init?.method === 'GET') return response({ data: { available: true } });
    if (path === '/api/channels/telegram/pairing-code' && init?.method === 'POST') return issue();
    throw new Error('Unexpected pairing request');
  });
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}

async function open() {
  await waitFor(() => expect(launcher()).toBeEnabled());
  fireEvent.click(launcher());
}

beforeEach(async () => {
  await i18n.changeLanguage('en');
  useSession.getState().setSession(session());
  useConnection.getState().setState('connected');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useSession.getState().setSession(null);
  useConnection.getState().setState('disconnected');
});

it('reads availability without issuing, then shows and copies only one explicit issuance', async () => {
  let resolveIssue!: (value: Response) => void;
  const fetcher = mockRequests(() => new Promise(resolve => { resolveIssue = resolve; }));
  show();
  await open();
  expect(fetcher.mock.calls).toHaveLength(1);
  expect(fetcher.mock.calls[0][1]).toMatchObject({ method: 'GET', cache: 'no-store' });
  const button = generator();
  act(() => { fireEvent.click(button); fireEvent.click(button); });
  expect(button).toBeDisabled();
  expect(fetcher.mock.calls).toHaveLength(2);
  const [path, init] = fetcher.mock.calls[1];
  expect(path).toBe('/api/channels/telegram/pairing-code');
  expect(init).toMatchObject({ method: 'POST', cache: 'no-store', body: undefined });
  for (const [, options] of fetcher.mock.calls) expect(new Headers(options?.headers).get('Authorization')).toBe('Bearer fixture-admin');
  const expiresAt = Date.now() + 60_000;
  await act(async () => { resolveIssue(response({ data: { code: issued, expiresAt } })); });
  const code = screen.getByText(issued);
  expect(code).toBeInTheDocument();
  expect(code.closest('section')?.querySelector('time')).toHaveAttribute('datetime', new Date(expiresAt).toISOString());

  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Copy pairing code' }));
    expect(await screen.findByText('Pairing code copied.')).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledExactlyOnceWith(issued);
  } finally {
    if (original) Object.defineProperty(navigator, 'clipboard', original);
    else Reflect.deleteProperty(navigator, 'clipboard');
  }

  close();
  expect(screen.queryByText(issued)).not.toBeInTheDocument();
  await open();
  expect(screen.queryByText(issued)).not.toBeInTheDocument();
  expect(fetcher.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1);
});

it.each([
  ['qq', { data: { available: false } }, 'Pairing codes are not available for this channel right now.'],
  ['telegram', { data: { available: 'true' } }, 'Could not confirm pairing availability.'],
] as const)('keeps issuance shut when %s does not return boolean true', async (platform, payload, text) => {
  const fetcher = vi.fn(async (path: string, init?: RequestInit) => { expect(path).toBe('/api/channels/' + platform + '/pairing-availability'); expect(init?.method ?? 'GET').toBe('GET'); return response(payload); });
  vi.stubGlobal('fetch', fetcher);
  show(platform);
  expect(await screen.findByText(text)).toBeInTheDocument();
  expect(launcher()).toBeDisabled();
  fireEvent.click(launcher());
  expect(screen.queryByRole('button', { name: 'Generate pairing code' })).not.toBeInTheDocument();
  expect(fetcher).toHaveBeenCalledOnce();
  expect(fetcher.mock.calls[0][0]).toBe('/api/channels/' + platform + '/pairing-availability');
});

it.each([
  [{ error: { code: 'TIMEOUT_UNKNOWN' } }, 504],
  [{ data: { code: issued, expiresAt: 'invalid' } }, 200],
] as const)('does not display or retry an unconfirmed issuance', async (payload, status) => {
  const fetcher = mockRequests(() => response(payload, status));
  show();
  await open();
  fireEvent.click(generator());
  expect(await screen.findByRole('alert')).toHaveTextContent('outcome is unknown');
  expect(screen.queryByText(issued)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Copy pairing code' })).not.toBeInTheDocument();
  expect(fetcher.mock.calls.map(([, options]) => options?.method)).toEqual(['GET', 'POST']);
});

it.each(['close', 'disconnect', 'session replacement'] as const)('discards a late code on %s without replay', async boundary => {
  let resolveIssue!: (value: Response) => void;
  const fetcher = mockRequests(() => new Promise(resolve => { resolveIssue = resolve; }));
  show();
  await open();
  fireEvent.click(generator());
  const signal = fetcher.mock.calls[1][1]?.signal;
  if (boundary === 'close') { close(); await open(); }
  else if (boundary === 'disconnect') act(() => useConnection.getState().setState('disconnected'));
  else act(() => useSession.getState().setSession(session('replacement-fixture-admin')));
  expect(signal?.aborted).toBe(true);
  await act(async () => { resolveIssue(response({ data: { code: issued, expiresAt: Date.now() + 60_000 } })); });
  expect(screen.queryByText(issued)).not.toBeInTheDocument();
  expect(fetcher.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1);
});

it('does not show or copy a code already expired on receipt', async () => {
  mockRequests(() => response({ data: { code: issued, expiresAt: Date.now() - 1 } }));
  show();
  await open();
  fireEvent.click(generator());
  expect(await screen.findByText('The pairing code has expired.')).toBeInTheDocument();
  expect(screen.queryByText(issued)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Copy pairing code' })).not.toBeInTheDocument();
});
