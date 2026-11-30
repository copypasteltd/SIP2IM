import { useState } from 'react';
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, request } from '../../api/client';
import { useSession } from '../../stores/session';

export type Settings = {
  defaultDeviceId: string | null;
  inboundRingTimeoutSec: number;
  outboundUserAnswerTimeoutSec: number;
  outboundCalleeAnswerTimeoutSec: number;
  outboundCallbackRingTimeoutSec: number;
  alertPushIntervalSec: number;
  earlyMediaThresholdDbfs: number;
  smsForward: boolean;
  smsRatePerMin: number | null;
  heartbeatSec: number;
  offlineAfterSec: number;
  botLocale: 'zh-CN' | 'zh-HK' | 'en';
};
export type ConditionalPatch = { changes: Partial<Settings>; expected: Partial<Settings> };
export const settingsKey = ['settings'] as const;
const writeKey = ['settings-write-status'] as const;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const positiveInteger = (value: unknown): value is number => finite(value) && Number.isInteger(value) && value > 0;
// Validate the fields consumed by these forms; the DTO can carry other settings.
const settingsFields = {
  defaultDeviceId: value => value === null || (typeof value === 'string' && value.length === 30 && /^dev_[0-9A-HJKMNP-TV-Z]{26}$/.test(value)),
  inboundRingTimeoutSec: positiveInteger,
  outboundUserAnswerTimeoutSec: positiveInteger,
  outboundCalleeAnswerTimeoutSec: positiveInteger,
  outboundCallbackRingTimeoutSec: positiveInteger,
  alertPushIntervalSec: positiveInteger,
  earlyMediaThresholdDbfs: finite,
  smsForward: value => typeof value === 'boolean',
  smsRatePerMin: value => value === null || positiveInteger(value),
  heartbeatSec: value => positiveInteger(value) && value <= 86400,
  offlineAfterSec: positiveInteger,
  botLocale: value => value === 'zh-CN' || value === 'zh-HK' || value === 'en',
} satisfies Record<keyof Settings, (value: unknown) => boolean>;

function requireSettings(value: unknown): asserts value is Settings {
  const row = value as Record<string, unknown>;
  if (!row || typeof row !== 'object' || Array.isArray(row) ||
      !Object.entries(settingsFields).every(([field, valid]) => Object.hasOwn(row, field) && valid(row[field]))) {
    throw new ApiError('INVALID_RESPONSE', 200);
  }
}

function matchesChanges(snapshot: Settings, changes: Partial<Settings>) {
  // Compare only submitted fields, without coercion. Request serialization normalizes signed zero.
  return (Object.keys(changes) as (keyof Settings)[]).every(field =>
    Object.hasOwn(snapshot, field) && snapshot[field] === changes[field]);
}

export async function fetchSettings(signal?: AbortSignal) {
  const snapshot = await request<unknown>('/api/settings', { signal, cache: 'no-store', expectedStatus: 200 });
  const { data } = snapshot;
  requireSettings(data);
  return { ...snapshot, data };
}

export type SettingsGroup = 'basic' | 'advanced';
type RecoveryReason = 'conflict' | 'uncertain' | 'committed-effects' | 'confirm-commit';
type WriteStatus = { kind: 'idle' } | { kind: 'rejected' | 'unavailable' | 'review' | 'saved' | 'superseded'; group: SettingsGroup } |
  { kind: 'saving'; group: SettingsGroup; patch: ConditionalPatch } |
  { kind: 'recovery'; group: SettingsGroup; patch: ConditionalPatch; reason: RecoveryReason; read: 'not-checked' | 'checking' | 'checked' | 'failed' };
type Recovery = Extract<WriteStatus, { kind: 'recovery' }>;
const idle: WriteStatus = { kind: 'idle' };
const mayWrite = (status: WriteStatus) => status.kind !== 'saving' && status.kind !== 'recovery' && status.kind !== 'unavailable';

export function useSettingsWriter() {
  const client = useQueryClient();
  const version = useSession(state => state.version);
  const session = useSession(state => state.session);
  const sessionIsCurrent = () => {
    const current = useSession.getState();
    return session !== null && current.session === session && current.version === version && session.expiresAt > Date.now();
  };
  // One lock for both groups, retained across settings route remounts in this session.
  const { data: status = idle } = useQuery<WriteStatus>({ queryKey: writeKey, queryFn: skipToken, enabled: false, initialData: idle, gcTime: Infinity });
  const current = () => client.getQueryData<WriteStatus>(writeKey) ?? idle;
  const set = (next: WriteStatus) => client.setQueryData<WriteStatus>(writeKey, next);
  const owns = (attempt: WriteStatus | undefined) => sessionIsCurrent() && current() === attempt;

  async function check(recovery: Recovery) {
    const checking: Recovery = { ...recovery, read: 'checking' };
    const owned = set(checking);
    try {
      // Cancel pre-write reads and force a fresh GET through the same query.
      // Neither the PUT body nor a previously cached snapshot can confirm the save.
      await client.cancelQueries({ queryKey: settingsKey, exact: true });
      if (!owns(owned)) return;
      void client.invalidateQueries({ queryKey: settingsKey, exact: true, refetchType: 'none' });
      const { data } = await client.fetchQuery({
        queryKey: settingsKey,
        queryFn: ({ signal }) => {
          if (!sessionIsCurrent()) throw new ApiError('SESSION_CHANGED', 401);
          return fetchSettings(signal);
        },
        staleTime: 0,
        retry: false,
      });
      if (!owns(owned)) return;
      if (checking.reason === 'conflict') set({ kind: 'review', group: checking.group });
      else if (checking.reason === 'confirm-commit') {
        set({ kind: matchesChanges(data, checking.patch.changes) ? 'saved' : 'superseded', group: checking.group });
      } else set({ ...checking, read: 'checked' });
    } catch {
      if (owns(owned)) set({ ...checking, read: 'failed' });
    }
  }

  async function save(group: SettingsGroup, payload: ConditionalPatch) {
    if (!sessionIsCurrent() || !mayWrite(current()) || !Object.keys(payload.changes).length) return;
    const patch: ConditionalPatch = { changes: { ...payload.changes }, expected: { ...payload.expected } };
    const owned = set({ kind: 'saving', group, patch });
    try {
      // Never write optimistically or retry, including against a legacy endpoint.
      const { data } = await request<unknown>('/api/settings/conditional', { method: 'PUT', body: patch, expectedStatus: 200 });
      requireSettings(data);
      if (!matchesChanges(data, patch.changes)) throw new ApiError('INVALID_RESPONSE', 200);
    } catch (error) {
      if (!owns(owned)) return;
      if (error instanceof ApiError) {
        if (error.status === 409 && error.code === 'SETTINGS_CONFLICT') {
          await check({ kind: 'recovery', group, patch, reason: 'conflict', read: 'not-checked' });
          return;
        }
        if (error.status === 404 || error.status === 405) { set({ kind: 'unavailable', group }); return; }
        if (error.status === 400 || error.status === 401 || error.status === 403) { set({ kind: 'rejected', group }); return; }
        if (error.status === 503 && error.code === 'SETTINGS_WRITE_COMMITTED_EFFECTS_UNKNOWN') {
          set({ kind: 'recovery', group, patch, reason: 'committed-effects', read: 'not-checked' });
          return;
        }
      }
      set({ kind: 'recovery', group, patch, reason: 'uncertain', read: 'not-checked' });
      return;
    }
    if (owns(owned)) await check({ kind: 'recovery', group, patch, reason: 'confirm-commit', read: 'not-checked' });
  }
  function checkCurrent() {
    const next = current();
    if (sessionIsCurrent() && next.kind === 'recovery' && next.read !== 'checking') void check(next);
  }
  function acknowledge() {
    const next = current();
    if (sessionIsCurrent() && next.kind === 'recovery' && next.read === 'checked' &&
        (next.reason === 'uncertain' || next.reason === 'committed-effects')) set({ kind: 'review', group: next.group });
  }
  function restore<K extends keyof Settings>(key: K) {
    if (status.kind !== 'saving' && status.kind !== 'recovery') return;
    const value = status.patch.changes[key];
    const base = status.patch.expected[key];
    if (value !== undefined && base !== undefined) return { value, base };
  }
  return { status, blocked: !sessionIsCurrent() || !mayWrite(status), save, checkCurrent, acknowledge, restore };
}

// Keep the typed server baseline separately from the input representation.
export function useSettingDraft<T, Input>(source: T, format: (value: T) => Input, parse: (input: Input) => T | undefined, protect: boolean, recovered?: { value: T; base: T }) {
  const fresh = () => ({ value: format(source), base: source, seen: source });
  const [state, setState] = useState(() => recovered ? { value: format(recovered.value), base: recovered.base, seen: source } : fresh());
  let current = state;
  if (!Object.is(state.seen, source) || (!protect && !Object.is(state.base, source) && Object.is(parse(state.value), source))) {
    const clean = Object.is(state.value, format(state.base)) && Object.is(state.seen, state.base);
    current = clean || (!protect && Object.is(parse(state.value), source)) ? fresh() : { ...state, seen: source };
    setState(current);
  }
  const parsed = parse(current.value);
  return {
    value: current.value, expected: current.base, parsed,
    dirty: parsed !== undefined && !Object.is(parsed, source),
    conflict: !Object.is(current.base, source) && !Object.is(parsed, source),
    set: (value: Input) => setState(d => ({ ...d, value })),
    latest: () => setState(fresh()),
    keep: () => setState(d => ({ ...d, base: source, seen: source })),
  };
}

export const identity = <T>(value: T) => value;
export function numberInput(value: string, min = 1, max = Infinity): number | undefined {
  const number = Number(value);
  return Number.isInteger(number) && number >= min && number <= max ? number : undefined;
}
export function addSetting<K extends keyof Settings>(patch: ConditionalPatch, field: K, draft: { expected: Settings[K]; parsed: Settings[K] | undefined; dirty: boolean }) {
  if (draft.dirty && draft.parsed !== undefined) {
    patch.changes[field] = draft.parsed;
    patch.expected[field] = draft.expected;
  }
}
