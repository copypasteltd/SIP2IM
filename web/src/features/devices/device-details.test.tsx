import { cleanup, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import { useConnection } from '../../realtime/use-admin-socket';
import { DeviceDetails } from './devices';

const id = 'dev_fixture';
const response = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200 });
const panel = (heading: string) => within(screen.getByRole('heading', { name: heading }).closest('section')!);

beforeEach(async () => {
  await i18n.changeLanguage('en');
  useConnection.getState().setState('connected');
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useConnection.getState().setState('disconnected');
});

function setup(overrides: Record<string, unknown> = {}) {
  const now = Date.now();
  const sim = { id: 'sim_first', slot: 0, number: null, carrier: null, state: 'ready', numberSource: null,
    needsReview: false, lastSeenAt: now };
  const device = {
    id, name: 'Fixture gateway', manufacturer: 'Synthetic manufacturer', model: 'Fixture model',
    apiLevel: 33, apkVersion: '0.0.1-test', online: true, lastSeenAt: now, enabled: true, callEnabled: false,
    defaultSimId: 'sim_second', sims: [sim, { ...sim, id: 'sim_second', slot: 1 }],
    status: {
      battery: { value: 0, observedAt: now, stale: false }, charging: { value: false, observedAt: now, stale: false },
      signalDbm: { value: -75, observedAt: now, stale: true },
    },
    probes: { dial: { result: 'unsupported', probedAt: now, detail: 'CALL_TELECOM_NOT_VISIBLE' }, uplink: { result: 'unsupported', probedAt: now, detail: 'Fixture reason' } },
    permissions: [
      { name: 'android.permission.READ_PHONE_STATE', granted: true },
      { name: 'android.permission.RECEIVE_SMS', granted: false },
      { name: 'SEND_SMS', granted: false }, { name: 'android.permission.SEND_SMS', granted: true },
    ],
    recentEvents: [
      { id: 'evt_1', deviceId: id, type: 'sms.received', deviceTs: now - 1000, receivedAt: now, payload: { body: 'fixture private data' } },
      { id: 'evt_2', deviceId: 'dev_unrelated', type: 'unrelated fixture event', deviceTs: now, receivedAt: now },
    ],
    ...overrides,
  };
  const fetchMock = vi.fn(async () => response(device));
  vi.stubGlobal('fetch', fetchMock);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/devices/' + id]}>
    <Routes><Route path="/devices/:deviceId" element={<DeviceDetails/>}/></Routes>
  </MemoryRouter></QueryClientProvider>);
  return fetchMock;
}

it('shows device readback, the exact configured SIM, nuanced permission observations and scoped event metadata', async () => {
  const fetchMock = setup();
  await screen.findByRole('heading', { name: 'Fixture gateway' });
  expect(screen.getByText(/Synthetic manufacturer/)).toBeInTheDocument();
  expect(screen.getByText(/Android API level: 33/)).toBeInTheDocument();
  expect(screen.getByText('Configured default SIM: Slot 2')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Current default SIM' })).toBeDisabled();
  expect(panel('Heartbeat observations').getByText(/Battery: 0%/)).toBeInTheDocument();
  expect(panel('Heartbeat observations').getByText(/Charging: Not charging/)).toBeInTheDocument();
  expect(panel('Heartbeat observations').getByText(/Signal strength: Unknown/)).toBeInTheDocument();
  const diagnostics = panel('Capability checks');
  expect(diagnostics.getByText('Reported reason: Fixture reason')).toBeInTheDocument();
  expect(diagnostics.getByText('Reported reason: Telecom is not visible to this app.')).toBeInTheDocument();
  expect(diagnostics.getByText('READ_PHONE_STATE').closest('li')).toHaveTextContent(': Granted');
  expect(diagnostics.getByText('RECEIVE_SMS').closest('li')).toHaveTextContent(': Not granted');
  expect(diagnostics.getByText('SEND_SMS').closest('li')).toHaveTextContent(': Unknown');
  const events = panel('Recent device events');
  expect(events.getAllByRole('listitem')).toHaveLength(1);
  expect(events.getByText('sms.received')).toBeInTheDocument();
  expect(events.queryByText('fixture private data')).not.toBeInTheDocument();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('does not surface stale call prerequisites as current diagnostics', async () => {
  useConnection.getState().setState('disconnected');
  setup();
  await screen.findByRole('heading', { name: 'Fixture gateway' });
  const diagnostics = panel('Capability checks');
  expect(diagnostics.queryByText('Reported reason: Telecom is not visible to this app.')).not.toBeInTheDocument();
  expect(diagnostics.getByText('Dial').closest('li')).toHaveTextContent('Unknown');
});

it.each([
  [null, 'Not configured'],
  ['sim_unlisted', 'Configured SIM is not in the current active list'],
  [undefined, 'Unknown'],
] as const)('does not infer the default SIM from the slot order for %s', async (defaultSimId, expected) => {
  setup({ defaultSimId });
  await screen.findByRole('heading', { name: 'Fixture gateway' });
  expect(screen.getByText('Configured default SIM: ' + expected, { exact: defaultSimId !== 'sim_unlisted' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Current default SIM' })).not.toBeInTheDocument();
});
