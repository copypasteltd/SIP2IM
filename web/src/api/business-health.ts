import { useQuery } from '@tanstack/react-query';
import { ApiError } from './client';
import { management, type Channel } from './management';
import { useConnection } from '../realtime/use-admin-socket';
import { hasStoredSession, useSession } from '../stores/session';
import type { StatusSemantic } from '../lib/status-map';

export const businessReasons = [
  'NONE', 'STARTUP_UNVERIFIED', 'STATUS_UNVERIFIED', 'QQ_AUTH_REQUIRED', 'API_CREDENTIALS',
  'PERMISSION_DENIED', 'RECIPIENT_REJECTED', 'RATE_LIMITED', 'UNSUPPORTED', 'TRANSPORT_ERROR',
  'PROTOCOL_ERROR', 'UNKNOWN_RESULT', 'UPSTREAM_ACCEPTED', 'AUTHENTICATION_PENDING',
  'AUTHENTICATION_COMPLETED', 'ACCOUNT_CHANGED', 'SCOPE_CHANGED', 'AUTH_LATCHED',
  'ADAPTER_UNAVAILABLE', 'PERSISTENCE_UNCONFIRMED', 'LEGACY_UNVERIFIED', 'POLICY_DISABLED',
  'RECOVERY_UNCONFIRMED', 'DEADLINE_EXCEEDED', 'NEEDS_PAIRING', 'CONSENT_REQUIRED',
] as const;
export type BusinessReason = typeof businessReasons[number];
export type BusinessTransport = 'disabled' | 'disconnected' | 'handshaking' | 'connected' | 'unknown';
export type BusinessReportedState = 'reported_online' | 'logged_out' | 'login_pending' | 'unknown' | 'stale';
export type BusinessAuthentication = 'unknown' | 'reauth_required' | 'needs_revalidation' | 'recently_accepted' | 'unavailable';
export type BusinessLaneState = 'disabled' | 'unsupported' | 'blocked' | 'eligible_unverified' | 'observed_operational' | 'unknown' | 'stale';
export type BusinessAction = 'reauthenticate' | 'check_adapter' | 'check_api_credentials' | 'none';
export type BusinessSource = 'startup' | 'status_probe' | 'kernel_response' | 'reauthentication' | 'upstream_acceptance' | 'legacy' | 'none';
export type BusinessHealth = {
  schemaVersion: 1;
  adapter: { transport: BusinessTransport };
  account: { reportedState: BusinessReportedState; authentication: BusinessAuthentication };
  smsForwarding: { state: BusinessLaneState; reason: BusinessReason };
  smsCommands: { state: BusinessLaneState; reason: BusinessReason };
  evidence: { source: BusinessSource; observedAt: number | null; receivedAt: number | null; expiresAt: number | null; stale: boolean; kernelResult?: number; reason: BusinessReason };
  delivery: 'unobserved';
  recommendedAction: BusinessAction;
};
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const oneOf = <T extends string>(value: unknown, choices: readonly T[], fallback: T): T => typeof value === 'string' && choices.includes(value as T) ? value as T : fallback;
const timestamp = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000 ? value : null;
export const businessReason = (value: unknown): BusinessReason => oneOf(value, businessReasons, 'UNKNOWN_RESULT');

/** Read only the versioned, bounded evidence. Never promote raw logged_in/HTTP/IPC flags. */
export function readBusinessHealth(value: unknown): BusinessHealth | null {
  const row = record(value);
  if (row.schemaVersion !== 1) return null;
  const adapter = record(row.adapter), account = record(row.account), evidence = record(row.evidence);
  const lane = (value: unknown): BusinessHealth['smsForwarding'] => {
    const row = record(value);
    return { state: oneOf(row.state, ['disabled', 'unsupported', 'blocked', 'eligible_unverified', 'observed_operational', 'unknown', 'stale'], 'unknown'), reason: businessReason(row.reason) };
  };
  const health: BusinessHealth = {
    schemaVersion: 1,
    adapter: { transport: oneOf(adapter.transport, ['disabled', 'disconnected', 'handshaking', 'connected', 'unknown'], 'unknown') },
    account: {
      reportedState: oneOf(account.reportedState, ['reported_online', 'logged_out', 'login_pending', 'unknown', 'stale'], 'unknown'),
      authentication: oneOf(account.authentication, ['unknown', 'reauth_required', 'needs_revalidation', 'recently_accepted', 'unavailable'], 'unknown'),
    },
    smsForwarding: lane(row.smsForwarding), smsCommands: lane(row.smsCommands),
    evidence: {
      source: oneOf(evidence.source, ['startup', 'status_probe', 'kernel_response', 'reauthentication', 'upstream_acceptance', 'legacy', 'none'], 'none'),
      observedAt: timestamp(evidence.observedAt), receivedAt: timestamp(evidence.receivedAt), expiresAt: timestamp(evidence.expiresAt),
      stale: evidence.stale !== false, reason: businessReason(evidence.reason),
      ...(typeof evidence.kernelResult === 'number' && Number.isInteger(evidence.kernelResult) && evidence.kernelResult >= -2147483648 && evidence.kernelResult <= 2147483647 ? { kernelResult: evidence.kernelResult } : {}),
    },
    delivery: 'unobserved',
    recommendedAction: oneOf(row.recommendedAction, ['reauthenticate', 'check_adapter', 'check_api_credentials', 'none'], 'none'),
  };
  if (health.account.authentication === 'reauth_required' || health.recommendedAction === 'reauthenticate' || ['QQ_AUTH_REQUIRED', 'AUTH_LATCHED'].includes(health.evidence.reason)) {
    health.account.authentication = 'reauth_required';
    health.recommendedAction = 'reauthenticate';
    for (const lane of [health.smsForwarding, health.smsCommands]) if (!['disabled', 'unsupported'].includes(lane.state)) lane.state = 'blocked';
  }
  // Malformed positive claims cannot borrow online/IPC/local prerequisites as evidence.
  if (health.account.authentication === 'recently_accepted' && (row.delivery !== 'unobserved' || health.adapter.transport !== 'connected' || health.account.reportedState !== 'reported_online' || health.evidence.source !== 'upstream_acceptance' || health.evidence.reason !== 'UPSTREAM_ACCEPTED' || health.evidence.observedAt === null || health.evidence.receivedAt === null || health.evidence.expiresAt === null)) {
    health.account.authentication = 'unknown';
    for (const lane of [health.smsForwarding, health.smsCommands]) if (lane.state === 'observed_operational') lane.state = 'unknown';
  }
  return health;
}

export type BusinessProjection = {
  health: BusinessHealth | null; state: string; semantic: StatusSemantic; stale: boolean;
  transport: BusinessTransport; reportedState: BusinessReportedState; authentication: BusinessAuthentication;
  smsForwarding: BusinessHealth['smsForwarding']; smsCommands: BusinessHealth['smsCommands'];
  reason: BusinessReason; action: BusinessAction; observedAt: number | null; kernelResult?: number;
};

/** One projection for header, banner, dashboard and channel cards. Strong failures survive stale reads. */
export function projectBusinessHealth(channel: Pick<Channel, 'businessHealth'> | undefined, stale = false, now = Date.now()): BusinessProjection {
  const health = readBusinessHealth(channel?.businessHealth);
  const expired = stale || !health || health.evidence.stale || health.evidence.observedAt === null || health.evidence.observedAt > now + 5_000 || health.evidence.receivedAt === null || health.evidence.receivedAt > now || health.evidence.expiresAt === null || health.evidence.expiresAt <= now || health.evidence.expiresAt < health.evidence.receivedAt;
  const reason = health?.evidence.reason ?? 'LEGACY_UNVERIFIED';
  const auth = health?.account.authentication ?? 'unknown';
  const action = health?.recommendedAction ?? 'none';
  const needsReauth = auth === 'reauth_required' || action === 'reauthenticate' || reason === 'QQ_AUTH_REQUIRED' || reason === 'AUTH_LATCHED';
  const blocked = needsReauth || health?.smsForwarding.state === 'blocked' || health?.smsCommands.state === 'blocked' || action === 'check_api_credentials';
  const positive = health?.evidence.source === 'upstream_acceptance' && reason === 'UPSTREAM_ACCEPTED' && health.adapter.transport === 'connected' && health.account.reportedState === 'reported_online';
  const transport = health?.adapter.transport ?? 'unknown';
  const unavailable = auth === 'unavailable' || action === 'check_adapter' || transport === 'disconnected';
  let state = 'unknown', semantic: StatusSemantic = 'unk';
  if (needsReauth) { state = 'reauth_required'; semantic = 'err'; }
  else if (blocked) { state = 'blocked'; semantic = 'err'; }
  else if (transport === 'disabled') state = 'disabled';
  else if (unavailable) { state = 'unavailable'; semantic = 'warn'; }
  else if (expired) state = health ? 'stale' : 'unknown';
  else if (positive && auth === 'recently_accepted' && (health?.smsForwarding.state === 'observed_operational' || health?.smsCommands.state === 'observed_operational')) { state = 'recently_accepted'; semantic = 'ok'; }
  else if (auth === 'recently_accepted') { state = 'needs_revalidation'; semantic = 'warn'; }
  else if (auth === 'needs_revalidation') { state = 'needs_revalidation'; semantic = 'warn'; }
  const lane = (lane: BusinessHealth['smsForwarding'] | undefined): BusinessHealth['smsForwarding'] => !lane ? { state: 'unknown', reason: 'LEGACY_UNVERIFIED' }
    : needsReauth && !['disabled', 'unsupported'].includes(lane.state) ? { state: 'blocked', reason }
    : lane.state === 'observed_operational' && (!positive || auth !== 'recently_accepted' || lane.reason !== 'UPSTREAM_ACCEPTED') ? { state: 'unknown', reason: 'UNKNOWN_RESULT' }
    : expired && !['disabled', 'unsupported', 'blocked'].includes(lane.state) ? { ...lane, state: 'stale' } : lane;
  return {
    health, state, semantic, stale: expired,
    transport: expired && !['disabled', 'disconnected'].includes(transport) ? 'unknown' : transport,
    reportedState: expired && health ? 'stale' : health?.account.reportedState ?? 'unknown',
    authentication: needsReauth ? 'reauth_required' : expired && !['reauth_required', 'unavailable'].includes(auth) ? 'unknown' : auth === 'recently_accepted' && state !== 'recently_accepted' ? 'needs_revalidation' : auth,
    smsForwarding: lane(health?.smsForwarding), smsCommands: lane(health?.smsCommands), reason,
    action: needsReauth ? 'reauthenticate' : action, observedAt: health?.evidence.observedAt ?? null, kernelResult: health?.evidence.kernelResult,
  };
}

export function businessLaneSemantic(state: BusinessLaneState): StatusSemantic {
  return state === 'blocked' ? 'err' : state === 'observed_operational' ? 'ok' : state === 'eligible_unverified' ? 'warn' : 'unk';
}

// Session-scoped last successful snapshot, intentionally retained across socket epochs.
// Ownership checks run before and after every GET, so retired requests cannot fill it.
const snapshots = new WeakMap<object, { version: number; epoch: number; rows: Channel[] }>();
export function useBusinessChannels() {
  const session = useSession(s => s.session), version = useSession(s => s.version);
  const connection = useConnection(s => s.state), epoch = useConnection(s => s.connectedEpoch);
  const ownsSession = () => {
    const current = useSession.getState();
    return session !== null && current.session === session && current.version === version && session.expiresAt > Date.now() && hasStoredSession(session);
  };
  const ownsRead = () => ownsSession() && useConnection.getState().state === 'connected' && useConnection.getState().connectedEpoch === epoch;
  const mayRead = connection === 'connected' && ownsRead();
  const query = useQuery({
    queryKey: ['channels', 'readback', version, epoch], enabled: mayRead,
    staleTime: 15_000, gcTime: 60_000, refetchInterval: 15_000, refetchOnReconnect: 'always', retry: false,
    queryFn: async ({ signal }) => {
      if (signal.aborted || !ownsRead()) throw new ApiError('STALE_CHANNEL_READ', 409);
      const result = await management.channels(signal);
      if (signal.aborted || !ownsRead()) throw new ApiError('STALE_CHANNEL_READ', 409);
      if (!Array.isArray(result.data) || result.data.some(row => !row || !['qq', 'telegram'].includes(row.platform))) throw new ApiError('INVALID_RESPONSE', 200);
      const rows = result.data.map(row => ({ ...row, businessHealth: readBusinessHealth(row.businessHealth) ?? undefined }));
      snapshots.set(session!, { version, epoch, rows });
      return rows;
    },
  });
  const saved = session && ownsSession() ? snapshots.get(session) : undefined;
  const rows = saved?.version === version ? saved.rows : [];
  return { ...query, rows, stale: !mayRead || saved?.epoch !== epoch || query.isError || query.isFetching || query.isStale, mayRead };
}
