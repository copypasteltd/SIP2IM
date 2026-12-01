import { request } from '../../api/client';

export type Permissions = { smsSend: boolean; smsReceive: boolean; callOut: boolean; callIn: boolean; sipMessage: boolean };
export type AccessAccount = {
  id: string; name: string; enabled: boolean; expiresAt: number | null; note: string | null;
  permissions: Permissions; allSims: boolean; simIds: string[]; ipAllow: string[];
  defaultSimId: string | null; longSmsMode: 'udh' | 'payload';
  credentials: { smpp: { login: string; createdAt: number } | null; sip: { login: string; realm: string; createdAt: number } | null };
  createdAt: number; updatedAt: number;
};
export type AccountInput = Partial<Omit<AccessAccount, 'id' | 'credentials' | 'createdAt' | 'updatedAt'>>;
export type AccessSession = { id: string; accountId: string; protocol: 'smpp' | 'sip'; remote: string | null; detail: string; since: number };
export type SimRoute = { simId: string; deviceId: string; deviceName: string; slot: number; number: string | null; callTargetAccountId: string | null };
export type AccessSettings = { smsQueueLimit: number; recordRetentionDays: number; recordingEnabled: boolean };
export type AccessInfo = { host: string; smppPort: number; sipPort: number; rtpStart: number; rtpEnd: number; realm: string; smppEnabled: boolean; sipEnabled: boolean };
export type ApiRecord = { id: string; occurredAt: number; accountId: string | null; accountName: string | null; attemptedLogin: string | null;
  protocol: 'smpp' | 'sip'; operation: string; direction: 'in' | 'out'; sourceIp: string | null; sourcePort: number | null; peerNumber: string | null;
  simId: string | null; result: 'ok' | 'error'; resultCode: string | null; smsTaskId: string | null; smsMessageId: string | null; callSessionId: string | null;
  durationMs: number | null; detail: string | null };
export type RecordFilter = { protocol?: string; result?: string; accountId?: string; number?: string; operation?: string };
export const permissionKeys = ['smsSend', 'smsReceive', 'callOut', 'callIn', 'sipMessage'] as const;

const get = async <T>(path: string, signal?: AbortSignal) => (await request<T>(path, { signal, cache: 'no-store' })).data;
export const accessApi = {
  accounts: (signal?: AbortSignal) => get<AccessAccount[]>('/api/access/accounts', signal),
  create: async (body: AccountInput & { name: string }) => (await request<AccessAccount>('/api/access/accounts', { method: 'POST', body })).data,
  update: async (id: string, body: AccountInput) => (await request<AccessAccount>('/api/access/accounts/' + encodeURIComponent(id), { method: 'PATCH', body })).data,
  remove: async (id: string) => (await request<{ deleted: true }>('/api/access/accounts/' + encodeURIComponent(id), { method: 'DELETE' })).data,
  reset: async (id: string, kind: 'smpp' | 'sip', login?: string) =>
    (await request<{ login: string; password: string }>('/api/access/accounts/' + encodeURIComponent(id) + '/credentials/' + kind + '/reset',
      { method: 'POST', body: login ? { login } : {} })).data,
  revoke: async (id: string, kind: 'smpp' | 'sip') =>
    (await request<{ revoked: true }>('/api/access/accounts/' + encodeURIComponent(id) + '/credentials/' + kind, { method: 'DELETE' })).data,
  sessions: (signal?: AbortSignal) => get<AccessSession[]>('/api/access/sessions', signal),
  kick: async (id: string) => (await request<{ kicked: true }>('/api/access/sessions/' + encodeURIComponent(id) + '/kick', { method: 'POST', body: {} })).data,
  routes: (signal?: AbortSignal) => get<SimRoute[]>('/api/access/routes', signal),
  setRoute: async (simId: string, callTargetAccountId: string | null) =>
    (await request<SimRoute[]>('/api/access/routes/' + encodeURIComponent(simId), { method: 'PUT', body: { callTargetAccountId } })).data,
  settings: (signal?: AbortSignal) => get<AccessSettings>('/api/access/settings', signal),
  saveSettings: async (body: Partial<AccessSettings>) => (await request<AccessSettings>('/api/access/settings', { method: 'PUT', body })).data,
  info: (signal?: AbortSignal) => get<AccessInfo>('/api/access/info', signal),
  records: async (filter: RecordFilter, cursor: string | null, signal?: AbortSignal) => {
    const q = new URLSearchParams(Object.entries(filter).filter(([, v]) => v) as [string, string][]);
    if (cursor) q.set('cursor', cursor);
    q.set('limit', '50');
    return request<ApiRecord[]>('/api/access/records?' + q.toString(), { signal, cache: 'no-store' });
  },
};
