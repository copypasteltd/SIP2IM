import { ApiError, request, type Page } from './client';
export type Sim = { id: string; deviceId?: string; retired?: boolean; slot: number; number: string | null; carrier: string | null; state: string; numberSource: string | null; needsReview: boolean; lastSeenAt?: number | null };
type Observed<T> = { value: T | null; observedAt: number | null; stale: boolean };
export type Device = {
  id: string; name: string; online: boolean; lastSeenAt: number | null;
  enabled: boolean; paused: boolean; callEnabled: boolean; capabilityLevel: string | null;
  manufacturer: string | null; model: string | null; apiLevel: number | null; apkVersion: string | null;
  defaultSimId: string | null; sims: Sim[];
  status: {
    battery: Observed<number>; charging: Observed<boolean>; network: Observed<string>;
    signalDbm: Observed<number>; shizuku: Observed<string>;
  };
  inCall: boolean;
};
type DeviceEvent = { id: string; deviceId: string; type: string; deviceTs: number | null; receivedAt: number };
export type DeviceDetail = Device & {
  probes: Record<string, { result: string; probedAt: number | null; detail: string | null }>;
  permissions: { name: string; granted: boolean }[];
  recentEvents: DeviceEvent[];
  usbAutostart: { serial: string; lastResult: string; lastAt: number } | null;
};
export type DeviceFilters = { q?: string; online?: boolean };
export type SmsThread = {
  key: string; deviceId: string; simId: string | null; peer: string; lastBody: string; lastAt: number;
  lastDirection?: string;
  device?: { id: string; name: string; revoked: boolean } | null;
  sim?: { id: string; deviceId: string; slot: number; number: string | null; retired: boolean } | null;
};
export type TelegramNotificationState = 'pending' | 'sending' | 'accepted' | 'failed' | 'unknown' | 'suppressed';
export const smsForwardReasons = ['disabled', 'not_paired', 'not_ready', 'identity_changed', 'ownership_lost', 'reauth_required', 'auth_failed', 'unsupported', 'upstream_rejected', 'transport_unknown', 'commit_unknown', 'interrupted_before_handoff', 'interrupted_after_handoff', 'accepted', 'unknown'] as const;
export type SmsForwardReason = typeof smsForwardReasons[number];
export type SmsForwardProjection = {
  schemaVersion: 1; state: 'not_observed' | 'suppressed' | 'rejected' | 'unknown' | 'accepted';
  reason: SmsForwardReason | null; stage: 'admission' | 'handoff' | 'settled' | 'recovery' | null;
  settledAt: string | null; noRetry: true;
};
export function readSmsForwardProjection(value: unknown): SmsForwardProjection | null {
  if (value == null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) return { schemaVersion: 1, state: 'unknown', reason: 'unknown', stage: null, settledAt: null, noRetry: true };
  const row = value as Record<string, unknown>;
  if (row.schemaVersion !== 1 || row.noRetry !== true || typeof row.state !== 'string' || !['not_observed', 'suppressed', 'rejected', 'unknown', 'accepted'].includes(row.state)) {
    return { schemaVersion: 1, state: 'unknown', reason: 'unknown', stage: null, settledAt: null, noRetry: true };
  }
  return {
    schemaVersion: 1, state: row.state as SmsForwardProjection['state'],
    reason: row.reason === null ? null : smsForwardReasons.includes(row.reason as SmsForwardReason) ? row.reason as SmsForwardReason : 'unknown',
    stage: typeof row.stage === 'string' && ['admission', 'handoff', 'settled', 'recovery'].includes(row.stage) ? row.stage as SmsForwardProjection['stage'] : null,
    settledAt: typeof row.settledAt === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(row.settledAt) && Number.isFinite(Date.parse(row.settledAt)) ? row.settledAt : null,
    noRetry: true,
  };
}
export type SmsMessage = { id: string; direction: string; body: string; peer: string; occurredAt: number; task: { state: string; updatedAt: number } | null; telegramForwardState?: TelegramNotificationState | null; forwarding?: { qq: SmsForwardProjection | null; telegram: SmsForwardProjection | null } };
const page = async <T>(url: string, signal?: AbortSignal): Promise<Page<T>> => { const result = await request<T[]>(url, { signal }); return { data: result.data, nextCursor: result.nextCursor ?? null }; };
export const api = { login: (username: string, password: string) => request<{ token: string; expiresAt: number; admin: { username: string; locale: string } }>('/api/auth/login', { method: 'POST', body: { username, password }, auth: false }), logout: (signal?: AbortSignal) => request<object>('/api/auth/logout', { method: 'POST', signal }), devices: (cursor?: string, signal?: AbortSignal, filters: DeviceFilters = {}) => page<Device>('/api/devices?' + new URLSearchParams({ limit: '50', ...(filters.q ? { q: filters.q } : {}), ...(filters.online !== undefined ? { online: String(filters.online) } : {}), ...(cursor ? { cursor } : {}) }), signal), device: (id: string, signal?: AbortSignal) => request<DeviceDetail>('/api/devices/' + encodeURIComponent(id), { signal }), threads: (cursor?: string, signal?: AbortSignal) => page<SmsThread>('/api/sms/threads?limit=50' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), signal), smsThread: async (threadKey: string, signal?: AbortSignal) => {
  const {data} = await request<SmsThread>('/api/sms/thread?' + new URLSearchParams({threadKey}), {signal});
  if (!data || typeof data.deviceId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(data.deviceId) ||
      (data.simId !== null && (typeof data.simId !== 'string' || data.simId === 'null' || !/^[A-Za-z0-9_-]{1,128}$/.test(data.simId))) ||
      typeof data.peer !== 'string' || typeof data.lastBody !== 'string' ||
      data.key !== threadKey || [data.deviceId, data.simId, data.peer].join(':') !== threadKey) throw new ApiError('INVALID_RESPONSE', 200);
  return data;
}, messages: async (thread: SmsThread, cursor?: string, signal?: AbortSignal) => {
  const result = await page<SmsMessage & Pick<SmsThread, 'deviceId' | 'simId'>>('/api/sms?' + new URLSearchParams({deviceId:thread.deviceId, simId:thread.simId ?? 'null', peer:thread.peer, limit:'50', ...(cursor ? {cursor} : {})}), signal);
  if (!Array.isArray(result.data) || result.data.some(row => !row || typeof row.id !== 'string' ||
      row.deviceId !== thread.deviceId || row.simId !== thread.simId || row.peer !== thread.peer)) throw new ApiError('INVALID_RESPONSE', 200);
  return result;
} };
