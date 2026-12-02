import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import { useConnection } from '../../realtime/use-admin-socket';
import { useSession } from '../../stores/session';
import { AppShell } from './app-shell';

function FixturePage() {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  return <>
    <h1>{pathname + search}</h1>
    <button type="button" onClick={() => navigate('/settings?fixture=1')}>Fixture route change</button>
    <button type="button" onClick={() => navigate(-1)}>Fixture back</button>
  </>;
}

let client: QueryClient | undefined;
function mount(narrow: boolean) {
  const media = Object.assign(new EventTarget(), { matches: narrow });
  vi.stubGlobal('matchMedia', vi.fn((query: string) => {
    // The theme toggle follows the system colour scheme; it never drives the navigation breakpoint.
    if (query === '(prefers-color-scheme: light)') return { matches: false, addEventListener: () => {}, removeEventListener: () => {} };
    expect(query).toBe('(max-width: 860px)');
    return media;
  }));
  const fetchFixture = vi.fn(async (url: string) => {
    if (url.endsWith('/api/health')) return Response.json({ data: {} });
    if (url.endsWith('/api/alerts/open-count')) return Response.json({ data: { count: 3, overflow: false } });
    throw new Error('Unexpected request in the navigation fixture');
  });
  vi.stubGlobal('fetch', fetchFixture);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { container } = render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/devices/fixture']}>
    <Routes><Route element={<AppShell/>}><Route path="*" element={<FixturePage/>}/></Route></Routes>
  </MemoryRouter></QueryClientProvider>);
  return {
    container,
    alertReads: () => fetchFixture.mock.calls.filter(([url]) => url.endsWith('/api/alerts/open-count')),
    resize: (matches: boolean) => act(() => {
      media.matches = matches;
      media.dispatchEvent(new Event('change'));
    }),
  };
}

const toggle = () => screen.getByRole('button', { name: 'Navigation' });
const navigation = () => screen.getByRole('navigation', { name: 'Main navigation' });

beforeEach(async () => {
  useSession.getState().setSession(null);
  useConnection.getState().setState('disconnected');
  await i18n.changeLanguage('en');
});
afterEach(() => {
  cleanup();
  client?.clear();
  useConnection.getState().setState('disconnected');
  useSession.getState().setSession(null);
  vi.unstubAllGlobals();
});

it('keeps the desktop sidebar, native route links, tab order and active subroute', () => {
  mount(false);
  expect(screen.queryByRole('button', { name: 'Navigation' })).not.toBeInTheDocument();
  const links = within(navigation());
  expect(links.getAllByRole('link').map(link => link.getAttribute('href'))).toEqual([
    '/dashboard', '/devices', '/sms', '/calls', '/channels', '/email', '/access', '/commands', '/alerts', '/settings',
  ]);
  expect(links.getByRole('link', { name: 'Devices' })).toHaveAttribute('aria-current', 'page');
  expect(links.getByRole('link', { name: 'Alerts' })).toHaveAttribute('href', '/alerts');
  expect(links.getByRole('link', { name: 'Email' })).toHaveAttribute('href', '/email');
  expect(links.getByRole('link', { name: 'Settings' }).tabIndex).toBe(0);
});

it('keeps one badge mounted through a named non-modal disclosure with Escape focus return', async () => {
  useSession.getState().setSession({ token: 'fixture-nav-token', username: 'fixture', expiresAt: Date.now() + 60_000 });
  useConnection.getState().setState('connected');
  const { container, alertReads } = mount(true);
  const button = toggle();
  const navId = button.getAttribute('aria-controls')!;
  const panel = document.getElementById(navId);
  const badge = container.querySelector('.nav-alert-count');
  expect(navId).toBeTruthy();
  expect(Array.from(container.querySelectorAll('[id]')).filter(element => element.id === navId)).toHaveLength(1);
  expect(panel).toBe(button.nextElementSibling);
  expect(button).toHaveAttribute('type', 'button');
  expect(button.tabIndex).toBe(0);
  expect(panel).toBe(screen.getByRole('navigation', { hidden: true }));
  expect(button).toHaveAttribute('aria-expanded', 'false');
  expect(panel).toHaveAttribute('hidden');
  expect(screen.queryByRole('link', { name: 'Devices' })).not.toBeInTheDocument();
  await waitFor(() => expect(badge).toHaveTextContent('3'));
  button.focus();
  expect(button).toHaveFocus();
  fireEvent.click(button);
  expect(button).toHaveAttribute('aria-expanded', 'true');
  expect(navigation()).toBe(panel);
  expect(within(navigation()).getByRole('link', { name: 'Devices' })).toHaveAttribute('aria-current', 'page');
  const outside = screen.getByRole('button', { name: 'Fixture route change' });
  outside.focus();
  fireEvent.keyDown(outside, { key: 'Escape' });
  expect(outside).toHaveFocus();
  expect(button).toHaveAttribute('aria-expanded', 'true');
  const alerts = within(navigation()).getByRole('link', { name: 'Alerts' });
  alerts.focus();
  expect(alerts).toHaveFocus();
  fireEvent.keyDown(alerts, { key: 'Escape' });
  expect(button).toHaveFocus();
  expect(button).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('link', { name: 'Alerts' })).not.toBeInTheDocument();
  fireEvent.click(button);
  alerts.focus();
  fireEvent.click(button);
  expect(button).toHaveFocus();
  expect(button).toHaveAttribute('aria-expanded', 'false');
  expect(container.querySelectorAll('.nav-alert-count')).toHaveLength(1);
  expect(container.querySelector('.nav-alert-count')).toBe(badge);
  expect(alertReads()).toHaveLength(1);
});

it('collapses on an Alerts selection, selection of the current link, programmatic changes and back', async () => {
  mount(true);
  const button = toggle();
  fireEvent.click(button);
  const alerts = within(navigation()).getByRole('link', { name: 'Alerts' });
  alerts.focus();
  fireEvent.click(alerts);
  await screen.findByRole('heading', { name: '/alerts' });
  expect(button).toHaveAttribute('aria-expanded', 'false');
  expect(button).toHaveFocus();

  fireEvent.click(button);
  const current = within(navigation()).getByRole('link', { name: 'Alerts', current: 'page' });
  fireEvent.click(current);
  await waitFor(() => expect(button).toHaveAttribute('aria-expanded', 'false'));

  fireEvent.click(button);
  const change = screen.getByRole('button', { name: 'Fixture route change' });
  change.focus();
  fireEvent.click(change);
  await screen.findByRole('heading', { name: '/settings?fixture=1' });
  expect(button).toHaveAttribute('aria-expanded', 'false');
  expect(change).toHaveFocus();
  fireEvent.click(button);
  expect(within(navigation()).getByRole('link', { name: 'Settings', current: 'page' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Fixture back' }));
  await screen.findByRole('heading', { name: '/alerts' });
  expect(button).toHaveAttribute('aria-expanded', 'false');

  fireEvent.click(button);
  fireEvent.click(within(navigation()).getByRole('link', { name: 'Devices' }));
  await screen.findByRole('heading', { name: '/devices' });
  expect(button).toHaveAttribute('aria-expanded', 'false');
});

it('does not carry an expanded state back across the desktop breakpoint', () => {
  const { resize } = mount(true);
  fireEvent.click(toggle());
  const panel = navigation();
  resize(false);
  expect(screen.queryByRole('button', { name: 'Navigation' })).not.toBeInTheDocument();
  expect(navigation()).toBe(panel);
  resize(true);
  expect(toggle()).toHaveAttribute('aria-expanded', 'false');
  expect(panel).toHaveAttribute('hidden');
  expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
});
