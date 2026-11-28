import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { I18nextProvider } from 'react-i18next';
import type { Channel } from '../../api/management';
import { channelFeatureStatus } from '../../api/channel-features';
import i18n from '../../i18n';
import { ChannelFeatureStatuses } from './channels';

const channel: Channel = {
  platform: 'telegram', state: 'logged_in', alias: null, voiceVerified: true, isInbound: false, pairedUser: null,
  featureReadback: { adapterReachability: 'reachable', accountLogin: 'logged_in', pairing: 'not_paired', pairingIssue: 'local_ready',
    smsCommands: 'needs_pairing', smsForwarding: 'consent_required', alertPush: 'invalid_cadence', voice: 'disabled_unverified' },
};

beforeEach(async () => { await i18n.changeLanguage('en'); });
afterEach(cleanup);
const panel = (row: Channel, stale = false) => <I18nextProvider i18n={i18n}><ChannelFeatureStatuses channel={row} stale={stale}/></I18nextProvider>;

it('separates local readiness, pair, consent, and cadence from reported login', () => {
  const { rerender } = render(panel(channel));
  for (const label of ['Reachable by Core', 'Reported signed in', 'No current scoped pairing', 'Local prerequisites met',
    'Requires a current pairing', 'Current forwarding consent required', 'Requires a valid alert interval', 'Disabled / unverified']) {
    expect(screen.getByText(label)).toBeInTheDocument();
  }
  rerender(panel(channel, true));
  expect(screen.queryByText('Local prerequisites met')).not.toBeInTheDocument();
  expect(screen.getAllByText('Not observed')).toHaveLength(7);
});

it('renders unknown rather than trusting legacy flags or out-of-vocabulary statuses', () => {
  render(panel({ ...channel, featureReadback: undefined }));
  expect(screen.getAllByText('Not observed')).toHaveLength(8);
  expect(channelFeatureStatus({ accountLogin: 'local_ready' }, 'accountLogin')).toBe('unknown');
  expect(channelFeatureStatus({ voice: 'local_ready' }, 'voice')).toBe('unknown');
});
