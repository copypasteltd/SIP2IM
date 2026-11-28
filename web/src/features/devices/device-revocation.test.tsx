import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { useSession } from '../../stores/session';
import { useDeviceRevocation } from './use-device-revocation';

function Harness({ id, onConfirmed }: { id: string; onConfirmed: () => void }) {
  const revoke = useDeviceRevocation(id);
  return <>
    <button type="button" disabled={!revoke.canSubmit} onClick={() => revoke.submit(onConfirmed)}>Revoke</button>
    {revoke.unconfirmed && <p role="alert">Unconfirmed</p>}
    {revoke.error && <p role="alert">Rejected</p>}
  </>;
}

let client: QueryClient | undefined;
afterEach(() => { cleanup(); client?.clear(); client = undefined; useSession.getState().setSession(null); vi.unstubAllGlobals(); });
const signIn = () => useSession.getState().setSession({ token: 'fixture-revoke-token', username: 'operator', expiresAt: Date.now() + 60_000 });
const setup = () => client = new QueryClient({ defaultOptions: { mutations: { retry: 2 } } });
const mount = (cache: QueryClient, id: string, onConfirmed = vi.fn()) => render(
  <QueryClientProvider client={cache}><Harness id={id} onConfirmed={onConfirmed}/></QueryClientProvider>,
);

it('never replays an unconfirmed DELETE after leaving and revisiting the device', async () => {
  signIn();
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: { code: 'TIMEOUT_UNKNOWN' } }), { status: 503 }));
  vi.stubGlobal('fetch', fetchMock);
  const cache = setup();
  const confirmed = vi.fn();
  const view = mount(cache, 'dev_original', confirmed);
  const button = screen.getByRole('button', { name: 'Revoke' });
  fireEvent.click(button); fireEvent.click(button);
  expect(await screen.findByRole('alert')).toHaveTextContent('Unconfirmed');
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock).toHaveBeenCalledWith('/api/devices/dev_original', expect.objectContaining({ method: 'DELETE' }));
  expect(confirmed).not.toHaveBeenCalled();
  view.unmount();
  const returned = mount(cache, 'dev_original', confirmed);
  expect(screen.getByRole('alert')).toHaveTextContent('Unconfirmed');
  expect(screen.getByRole('button', { name: 'Revoke' })).toBeDisabled();
  returned.unmount();
  mount(cache, 'dev_other');
  expect(screen.getByRole('button', { name: 'Revoke' })).toBeEnabled();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('accepts an exact empty DELETE response once and does not resubmit on revisit', async () => {
  signIn();
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ data: {} }), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  const cache = setup();
  const confirmed = vi.fn();
  const view = mount(cache, 'dev_original', confirmed);
  fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
  await waitFor(() => expect(confirmed).toHaveBeenCalledTimes(1));
  expect(fetchMock).toHaveBeenCalledTimes(1);
  view.unmount();
  mount(cache, 'dev_original', confirmed);
  expect(screen.getByRole('button', { name: 'Revoke' })).toBeDisabled();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('does not attempt an anonymous revoke; after login an invalid success response remains unconfirmed', async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ data: { unexpected: true } }), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  const cache = setup();
  const anonymous = mount(cache, 'dev_original');
  expect(screen.getByRole('button', { name: 'Revoke' })).toBeDisabled();
  expect(fetchMock).not.toHaveBeenCalled();
  anonymous.unmount();
  signIn();
  const confirmed = vi.fn();
  mount(cache, 'dev_original', confirmed);
  fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Unconfirmed');
  expect(confirmed).not.toHaveBeenCalled();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
