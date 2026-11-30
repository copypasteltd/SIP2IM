import type { AdapterAccountReadback, AdapterPlatform, AdapterTextAttachment, TelegramNotificationKind } from './adapter-manager.js';

type LaneStatus = 'disabled' | 'unsupported' | 'unavailable' | 'local_ready' | 'unknown';
type PairedLaneStatus = LaneStatus | 'needs_pairing';

export interface ChannelFeatureReadback {
  adapterReachability: 'disabled' | 'reachable' | 'unavailable' | 'unknown';
  accountLogin: 'disabled' | AdapterAccountReadback;
  pairing: 'disabled' | 'unsupported' | 'paired' | 'not_paired' | 'unknown';
  pairingIssue: LaneStatus;
  smsCommands: PairedLaneStatus;
  smsForwarding: PairedLaneStatus | 'consent_disabled' | 'consent_required';
  alertPush: PairedLaneStatus | 'invalid_cadence';
  voice: 'disabled_unverified';
}

export interface ChannelReadbackOptions {
  adapterEnabled: Record<AdapterPlatform, boolean>;
  telegram: {
    accountId: string | null;
    textEnabled: boolean;
    smsCommandsEnabled: boolean;
    smsForwardEnabled: boolean;
    alertPushEnabled: boolean;
  };
  /** QQ private-text toggles (D05/D10). Omitted means both lanes are off. */
  qq?: { smsCommandsEnabled: boolean; smsForwardEnabled: boolean };
  observeAdapter(platform: AdapterPlatform): {
    reachability: 'online' | 'offline' | 'unknown';
    account: AdapterAccountReadback;
  } | undefined;
  captureTelegramText(requireSms?: boolean, notificationKind?: TelegramNotificationKind):
    Pick<AdapterTextAttachment, 'accountId' | 'isCurrent'> | null;
}

export interface ChannelPolicyObservation {
  pinnedChannelLoggedIn: boolean | null;
  scopedPair: boolean | null;
  forwardConsent: 'disabled' | 'required' | 'current' | 'unknown' | null;
  validAlertCadence: boolean | null;
}

type Lane = 'pairing' | 'smsCommands' | 'smsForwarding' | 'alertPush';

/** Project present local admission prerequisites, not an authorization or delivery result. */
export function beginChannelFeatureReadback(options: ChannelReadbackOptions) {
  const { telegram } = options;
  const textEnabled = options.adapterEnabled.telegram && telegram.textEnabled;
  const enabled: Record<Lane, boolean> = {
    pairing: textEnabled,
    smsCommands: textEnabled && telegram.smsCommandsEnabled,
    smsForwarding: textEnabled && telegram.smsForwardEnabled,
    alertPush: textEnabled && telegram.alertPushEnabled,
  };
  const capture = (lane: Lane) => options.captureTelegramText(lane === 'smsCommands',
    lane === 'smsForwarding' ? 'sms' : lane === 'alertPush' ? 'alert' : undefined);
  // Before the database snapshot, bind positive evidence to the same live attachment
  // and control revision. A replacement or report crossing the read cannot prove readiness.
  const before = (lane: Lane) => enabled[lane] && telegram.accountId !== null ? capture(lane) : null;
  const live = { pairing: before('pairing'), smsCommands: before('smsCommands'),
    smsForwarding: before('smsForwarding'), alertPush: before('alertPush') };

  return (platform: AdapterPlatform, policy: ChannelPolicyObservation): ChannelFeatureReadback => {
    const adapterEnabled = options.adapterEnabled[platform];
    const observation = adapterEnabled ? options.observeAdapter(platform) : undefined;
    const adapterReachability = !adapterEnabled ? 'disabled' : observation?.reachability === 'online' ? 'reachable' :
      observation?.reachability === 'offline' ? 'unavailable' : 'unknown';
    const accountLogin = !adapterEnabled ? 'disabled' : observation?.account ?? 'unknown';
    if (platform === 'qq') return qqReadback(options, adapterReachability, accountLogin, policy);

    const configuration = (name: Lane) => platform !== 'telegram' ? 'unsupported' : !enabled[name] ? 'disabled' :
      telegram.accountId === null ? 'unavailable' : undefined;
    const local = (name: Lane): LaneStatus => {
      if (adapterReachability === 'unknown') return 'unknown';
      const attachment = live[name];
      if (!attachment) return capture(name) === null ? 'unavailable' : 'unknown';
      if (attachment.accountId !== telegram.accountId || !attachment.isCurrent()) return 'unknown';
      if (policy.pinnedChannelLoggedIn !== true) return policy.pinnedChannelLoggedIn === false ? 'unavailable' : 'unknown';
      return adapterReachability === 'reachable' ? 'local_ready' : 'unavailable';
    };
    const pair = policy.scopedPair === true ? undefined : policy.scopedPair === false ? 'needs_pairing' : 'unknown';
    const consent = policy.forwardConsent === 'current' ? undefined : policy.forwardConsent === 'disabled' ? 'consent_disabled' :
      policy.forwardConsent === 'required' ? 'consent_required' : 'unknown';
    const cadence = policy.validAlertCadence === true ? undefined : policy.validAlertCadence === false ? 'invalid_cadence' : 'unknown';
    const pairing = platform !== 'telegram' ? 'unsupported' : !textEnabled ? 'disabled' :
      policy.scopedPair === true ? 'paired' : policy.scopedPair === false ? 'not_paired' : 'unknown';
    return {
      adapterReachability, accountLogin, pairing,
      pairingIssue: configuration('pairing') ?? local('pairing'),
      smsCommands: configuration('smsCommands') ?? pair ?? local('smsCommands'),
      smsForwarding: configuration('smsForwarding') ?? consent ?? pair ?? local('smsForwarding'),
      alertPush: configuration('alertPush') ?? cadence ?? pair ?? local('alertPush'),
      voice: 'disabled_unverified',
    };
  };
}

/** QQ private text needs no Telegram-style attachment capture: login, pairing and toggles decide readiness. */
function qqReadback(options: ChannelReadbackOptions, adapterReachability: ChannelFeatureReadback['adapterReachability'],
    accountLogin: ChannelFeatureReadback['accountLogin'], policy: ChannelPolicyObservation): ChannelFeatureReadback {
  const enabled = options.adapterEnabled.qq;
  const toggles = options.qq ?? { smsCommandsEnabled: false, smsForwardEnabled: false };
  const local: LaneStatus = adapterReachability === 'unknown' ? 'unknown'
    : adapterReachability === 'reachable' && accountLogin === 'logged_in' && policy.pinnedChannelLoggedIn === true ? 'local_ready' : 'unavailable';
  const pair = policy.scopedPair === true ? undefined : policy.scopedPair === false ? 'needs_pairing' as const : 'unknown' as const;
  const consent = policy.forwardConsent === 'current' ? undefined : policy.forwardConsent === 'disabled' ? 'consent_disabled' as const : 'unknown' as const;
  return {
    adapterReachability, accountLogin,
    pairing: !enabled ? 'disabled' : policy.scopedPair === true ? 'paired' : policy.scopedPair === false ? 'not_paired' : 'unknown',
    pairingIssue: !enabled ? 'disabled' : local,
    smsCommands: !enabled || !toggles.smsCommandsEnabled ? 'disabled' : pair ?? local,
    smsForwarding: !enabled || !toggles.smsForwardEnabled ? 'disabled' : consent ?? pair ?? local,
    alertPush: 'unsupported',
    voice: 'disabled_unverified',
  };
}
