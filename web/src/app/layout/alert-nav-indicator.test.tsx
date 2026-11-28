import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import { syncEvent } from '../../realtime/admin-socket';
import { useConnection } from '../../realtime/use-admin-socket';
import { useSession } from '../../stores/session';
import { AlertNavLink } from './alert-nav-indicator';

const path = '/api/alerts/open-count';
const unknown = 'Open alert count is not confirmed.';
const summary = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200 });
const link = (description: string) => screen.getByRole('link', { name: 'Alerts', description });
const pending = () => {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>(set => { resolve = set; });
  return { promise, resolve };
};
let client: QueryClient | undefined;
function mount(fetch: ReturnType<typeof mockFetch>) {
  vi.stubGlobal('fetch', fetch);
  const { session, version } = useSession.getState();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter>
    <AlertNavLink session={session} version={version} enabled/>
  </MemoryRouter></QueryClientProvider>);
  return client;
}
const mockFetch = () => vi.fn<(_url: string, _init?: RequestInit) => Promise<Response>>();

beforeEach(async () => {
  useSession.getState().setSession({ token: 'fixture-alert-read-only', username: 'operator', expiresAt: Date.now() + 300_000 });
  useConnection.getState().setState('disconnected');
  await i18n.changeLanguage('en');
});
afterEach(() => {
  cleanup();
  client?.clear();
  useSession.getState().setSession(null);
  useConnection.getState().setState('disconnected');
  vi.unstubAllGlobals();
});

it('leaves the count unknown until a connected and authenticated no-store read returns zero', async () => {
  const request = mockFetch().mockResolvedValueOnce(summary({ count: 0, overflow: false }));
  mount(request);
  expect(link(unknown)).toHaveAttribute('href', '/alerts');
  expect(request).not.toHaveBeenCalled();
  act(() => useConnection.getState().setState('connected'));
  await screen.findByRole('link', { name: 'Alerts', description: 'Open alerts at last check: 0.' });
  expect(request).toHaveBeenCalledWith(path, expect.objectContaining({ method: 'GET', cache: 'no-store' }));
  expect(new Headers(request.mock.calls[0]?.[1]?.headers).get('Authorization')).toBe('Bearer fixture-alert-read-only');
  expect(screen.getByRole('status')).toHaveTextContent('Open alerts at last check: 0.');
});

it('treats a socket hint as invalidation, never as a count increment', async () => {
  const second = pending();
  const request = mockFetch().mockResolvedValueOnce(summary({ count: 4, overflow: false })).mockReturnValueOnce(second.promise);
  useConnection.getState().setState('connected');
  const cache = mount(request);
  await screen.findByRole('link', { name: 'Alerts', description: 'Open alerts at last check: 4.' });
  act(() => syncEvent(cache, 'alert.raised'));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  expect(link(unknown)).toBeInTheDocument();
  await act(async () => second.resolve(summary({ count: 99, overflow: true })));
  const overflow = await screen.findByRole('link', { name: 'Alerts', description: 'Open alerts at last check: 100 or more.' });
  expect(overflow).toHaveTextContent('99+');
});

it('masks a superseded connection response until fresh readback under the new connection', async () => {
  const old = pending(), fresh = pending();
  const request = mockFetch().mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
  useConnection.getState().setState('connected');
  mount(request);
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  act(() => {
    useConnection.getState().setState('disconnected');
    useConnection.getState().setState('connected');
  });
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  await act(async () => old.resolve(summary({ count: 6, overflow: false })));
  expect(link(unknown)).toBeInTheDocument();
  await act(async () => fresh.resolve(summary({ count: 2, overflow: false })));
  await screen.findByRole('link', { name: 'Alerts', description: 'Open alerts at last check: 2.' });
});

it('does not expose the retired session response', async () => {
  const old = pending();
  const request = mockFetch().mockReturnValueOnce(old.promise);
  useConnection.getState().setState('connected');
  mount(request);
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  act(() => useSession.getState().setSession({ token: 'fixture-replacement', username: 'replacement', expiresAt: Date.now() + 60_000 }));
  await act(async () => old.resolve(summary({ count: 8, overflow: false })));
  expect(link(unknown)).toBeInTheDocument();
  expect(request).toHaveBeenCalledTimes(1);
});

it('never displays an invalid summary as zero', async () => {
  const request = mockFetch().mockResolvedValueOnce(summary({ count: '0', overflow: false }));
  useConnection.getState().setState('connected');
  const cache = mount(request);
  const { version } = useSession.getState();
  const { connectedEpoch } = useConnection.getState();
  await waitFor(() => expect(cache.getQueryState(['alerts', 'open-count', version, connectedEpoch])?.status).toBe('error'));
  expect(link(unknown)).toHaveTextContent('—');
});
