const baseLane = ['disabled', 'unsupported', 'unavailable', 'local_ready', 'unknown'] as const;
const pairedLane = [...baseLane, 'needs_pairing'] as const;
const values = {
  adapterReachability: ['disabled', 'reachable', 'unavailable', 'unknown'],
  accountLogin: ['disabled', 'unsupported', 'logged_out', 'login_pending', 'logged_in', 'offline', 'banned', 'error', 'unknown'],
  pairing: ['disabled', 'unsupported', 'paired', 'not_paired', 'unknown'],
  pairingIssue: baseLane,
  smsCommands: pairedLane,
  smsForwarding: [...pairedLane, 'consent_disabled', 'consent_required'],
  alertPush: [...pairedLane, 'invalid_cadence'],
  voice: ['disabled_unverified'],
} as const;

type Feature = keyof typeof values;
export type ChannelFeatureReadback = { [K in Feature]: (typeof values)[K][number] };
export const channelFeatures = Object.keys(values) as Feature[];
// These are local configuration/record checks, not business authentication evidence.
export const channelSupportingFeatures = ['pairing', 'pairingIssue', 'alertPush', 'voice'] as const;

type FeatureStatus = ChannelFeatureReadback[Feature] | 'unknown';

// Older Core responses and invalid/missing fields never imply readiness.
export function channelFeatureStatus(readback: unknown, feature: Feature): FeatureStatus {
  if (!readback || typeof readback !== 'object' || !Object.hasOwn(readback, feature)) return 'unknown';
  const value = (readback as Record<string, unknown>)[feature];
  return typeof value === 'string' && (values[feature] as readonly string[]).includes(value) ? value as FeatureStatus : 'unknown';
}
