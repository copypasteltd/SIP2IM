import type pg from 'pg';
import { expect, it, vi } from 'vitest';
import type { AdapterTextAttachment, TelegramNotificationKind } from '../src/channels/adapter-manager.js';
import { beginChannelFeatureReadback, beginChannelBusinessHealthReadback, type ChannelPolicyObservation, type ChannelReadbackOptions } from '../src/channels/feature-readback.js';
import { ChannelRepository } from '../src/channels/repo.js';
import { createServer, type HttpDeps } from '../src/http/server.js';

const policy: ChannelPolicyObservation = {
  pinnedChannelLoggedIn: true, scopedPair: true, forwardConsent: 'current', validAlertCadence: true,
};

function fixture() {
  const lanes = { pairing: true, smsCommands: true, sms: true, alert: true };
  let current = true;
  const send = vi.fn(async () => { throw new Error('Readback must not send'); });
  const options: ChannelReadbackOptions = {
    adapterEnabled: { qq: true, telegram: true },
    telegram: { accountId: '7', textEnabled: true, smsCommandsEnabled: true, smsForwardEnabled: true, alertPushEnabled: true },
    observeAdapter: () => ({ reachability: 'online', account: 'logged_in' }),
    captureTelegramText(requireSms = false, kind?: TelegramNotificationKind): AdapterTextAttachment | null {
      const lane = kind ?? (requireSms ? 'smsCommands' : 'pairing');
      return lanes[lane] ? { accountId: '7', isCurrent: () => current && lanes[lane], send } : null;
    },
  };
  return { lanes, options, send, retire: () => { current = false; } };
}

it('observes the exact four Telegram lanes and never grants voice', () => {
  const { options, lanes, send } = fixture();
  lanes.sms = false;
  const read = beginChannelFeatureReadback(options);
  expect(read('telegram', policy)).toEqual({ adapterReachability: 'reachable', accountLogin: 'logged_in', pairing: 'paired',
    pairingIssue: 'local_ready', smsCommands: 'local_ready', smsForwarding: 'unavailable', alertPush: 'local_ready', voice: 'disabled_unverified' });
  // QQ toggles omitted: login and pairing are reported, both text lanes stay off.
  expect(read('qq', policy)).toEqual({ adapterReachability: 'reachable', accountLogin: 'logged_in', pairing: 'paired',
    pairingIssue: 'unknown', smsCommands: 'disabled', smsForwarding: 'disabled', alertPush: 'unsupported', voice: 'disabled_unverified' });
  expect(send).not.toHaveBeenCalled();
});

it('distinguishes config, absent pair, consent, invalid cadence and missing observations', () => {
  const { options, retire } = fixture();
  options.telegram.smsCommandsEnabled = false;
  const read = beginChannelFeatureReadback(options);
  expect(read('telegram', {...policy, scopedPair: false, forwardConsent: 'required', validAlertCadence: false})).toMatchObject({
    pairing: 'not_paired', pairingIssue: 'local_ready', smsCommands: 'disabled', smsForwarding: 'consent_required', alertPush: 'invalid_cadence',
  });
  options.telegram.smsCommandsEnabled = true;
  const observe = beginChannelFeatureReadback(options);
  expect(observe('telegram', {...policy, scopedPair: false})).toMatchObject({ pairingIssue: 'local_ready', smsCommands: 'needs_pairing',
    smsForwarding: 'needs_pairing', alertPush: 'needs_pairing' });
  expect(observe('telegram', {...policy, forwardConsent: 'disabled'}).smsForwarding).toBe('consent_disabled');
  expect(observe('telegram', {...policy, validAlertCadence: null}).alertPush).toBe('unknown');
  expect(observe('telegram', {...policy, pinnedChannelLoggedIn: false}).pairingIssue).toBe('unavailable');
  retire();
  expect(observe('telegram', policy)).toMatchObject({ pairing: 'paired', pairingIssue: 'unknown', smsCommands: 'unknown',
    smsForwarding: 'unknown', alertPush: 'unknown' });
  options.observeAdapter = () => undefined;
  expect(observe('telegram', policy)).toMatchObject({ adapterReachability: 'unknown', accountLogin: 'unknown' });
});

it('preserves legacy fields but only projects status enums from persistent policy inputs', async () => {
  const { options, send } = fixture();
  const legacy = { platform: 'telegram', state: 'logged_in', selfId: '7', alias: null, capabilities: {login: true},
    pairedUser: { id: 'synthetic-legacy-pair', platformUserId: '8' }, isInbound: false, busy: false, voiceVerified: false };
  const query = vi.fn(async (_sql: string, _params: unknown[]) => ({ rows: [{ ...legacy, ...policy, scopedPair: false }] }));
  const repo = new ChannelRepository({ query } as unknown as pg.Pool);
  const [row] = await repo.listWithFeatures(options);
  expect(row).toMatchObject({ ...legacy, businessHealth:{schemaVersion:1,delivery:'unobserved',evidence:{stale:true}}, featureReadback: { adapterReachability:'reachable', accountLogin:'logged_in', pairing:'not_paired',
    pairingIssue:'local_ready', smsCommands:'needs_pairing', smsForwarding:'needs_pairing', alertPush:'needs_pairing', voice:'disabled_unverified' } });
  const [sql, params] = query.mock.calls[0]!;
  expect(sql).toContain('scoped.account_id=$2::text');
  expect(sql).toContain('scoped.revoked_at IS NULL');
  expect(sql).toContain('telegram_forward_epoch IS NOT NULL');
  expect(sql).toContain('value::numeric=trunc(value::numeric)');
  expect(params[1]).toBe('7');
  expect(send).not.toHaveBeenCalled();
});

it('authenticates before reading and rechecks the original admin before returning no-store data', async () => {
  let actor: string | null = 'admin-one';
  const authenticate = vi.fn(async (token: string) => token === 'fixture-session' ? actor : null);
  const listChannels = vi.fn(async () => [{ platform: 'telegram' }]);
  const app = createServer({ authenticate, listChannels } as unknown as HttpDeps);
  const url = '/api/channels';
  const headers = { authorization: 'Bearer fixture-session' };
  try {
    expect((await app.inject({ url })).statusCode).toBe(401);
    expect(listChannels).not.toHaveBeenCalled();
    const ok = await app.inject({ url, headers });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['cache-control']).toBe('no-store');
    expect(ok.json()).toEqual({ data: [{ platform: 'telegram' }] });
    expect(authenticate.mock.calls).toEqual([['fixture-session'], ['fixture-session']]);
    listChannels.mockImplementationOnce(async () => { actor = 'admin-two'; return [{ platform: 'telegram' }]; });
    const rejected = await app.inject({ url, headers });
    expect(rejected.statusCode).toBe(401);
    expect(rejected.headers['cache-control']).toBe('no-store');
    expect(rejected.json()).toEqual({ error: { code: 'UNAUTHORIZED', message: 'UNAUTHORIZED', details: null } });
  } finally { await app.close(); }
});

it('reports the QQ account login and lane readiness from the adapter, pairing and toggles', () => {
  const { options } = fixture();
  options.qq = { smsCommandsEnabled: true, smsForwardEnabled: true };
  options.captureQqText=()=>({accountId:'42',authEpoch:null,scope:null,isCurrent:()=>true});
  options.observeAdapter = () => ({ reachability: 'online', account: 'logged_in' });
  const ready = beginChannelFeatureReadback(options)('qq', { ...policy, forwardConsent: 'current' });
  expect(ready).toMatchObject({ accountLogin: 'logged_in', pairing: 'paired', smsCommands: 'local_ready', smsForwarding: 'local_ready', alertPush: 'unsupported' });
  options.observeAdapter = () => ({ reachability: 'online', account: 'logged_out' });
  const out = beginChannelFeatureReadback(options)('qq', { ...policy, pinnedChannelLoggedIn: false, forwardConsent: 'current' });
  expect(out).toMatchObject({ accountLogin: 'logged_out', smsCommands: 'unavailable', smsForwarding: 'unavailable' });
  const unpaired = beginChannelFeatureReadback(options)('qq', { ...policy, scopedPair: false, forwardConsent: 'disabled' });
  expect(unpaired).toMatchObject({ pairing: 'not_paired', smsCommands: 'needs_pairing', smsForwarding: 'consent_disabled' });
});

it('does not claim QQ readiness when an account report or socket replacement crosses the DB read',()=>{
  const {options}=fixture();let current=true;
  options.qq={smsCommandsEnabled:true,smsForwardEnabled:true};
  options.captureQqText=()=>({accountId:'42',authEpoch:null,scope:null,isCurrent:()=>current});
  const features=beginChannelFeatureReadback(options),health=beginChannelBusinessHealthReadback(options);
  current=false;
  expect(features('qq',policy)).toMatchObject({smsCommands:'unknown',smsForwarding:'unknown'});
  expect(health('qq',policy,null)).toMatchObject({account:{authentication:'unknown',reportedState:'stale'},evidence:{stale:true},delivery:'unobserved'});
});
