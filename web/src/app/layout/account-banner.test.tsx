import { describe, expect, it } from 'vitest';
import { accountProblems } from './account-banner';
import type { Channel } from '../../api/management';

const base = (platform: 'qq' | 'telegram', adapterReachability: string, accountLogin: string): Channel => ({
  platform, state: accountLogin, alias: null, voiceVerified: false, isInbound: platform === 'qq', pairedUser: null,
  featureReadback: { adapterReachability, accountLogin, pairing: 'paired', pairingIssue: 'local_ready', smsCommands: 'local_ready',
    smsForwarding: 'local_ready', alertPush: 'unsupported', voice: 'disabled_unverified' } as Channel['featureReadback'],
});

describe('account banner', () => {
  it('flags a logged-out account and an unreachable adapter, but not disabled or healthy channels', () => {
    expect(accountProblems([base('qq', 'reachable', 'logged_out'), base('telegram', 'disabled', 'disabled')]))
      .toEqual([{ channel: expect.objectContaining({ platform: 'qq' }), kind: 'account' }]);
    expect(accountProblems([base('qq', 'unavailable', 'unknown')])).toEqual([{ channel: expect.objectContaining({ platform: 'qq' }), kind: 'adapter' }]);
    expect(accountProblems([base('qq', 'reachable', 'logged_in'), base('telegram', 'reachable', 'unknown')])).toEqual([]);
  });
});
