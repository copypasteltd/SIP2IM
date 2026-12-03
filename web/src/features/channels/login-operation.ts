export type TerminalOutcome = 'ack' | 'offline' | 'invalid' | 'retired_unknown';
export type LoginOperationStatus =
  | { status: 'idle'; operationId: null; outcome: null }
  | { status: 'pending'; operationId: string | null; outcome: null }
  | { status: 'unknown'; operationId: string; outcome: null }
  | { status: 'terminal'; operationId: string; outcome: TerminalOutcome };
export type TerminalOperation = Extract<LoginOperationStatus, { status: 'terminal' }>;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const outcomes = ['ack', 'offline', 'invalid', 'retired_unknown'] as const;
const record = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
export function parseOperationStatus(value: unknown): LoginOperationStatus | undefined {
  const row = record(value);
  if (!row) return undefined;
  const { status, operationId, outcome } = row;
  if (status === 'idle' && operationId === null && outcome === null) return { status, operationId, outcome };
  const id = typeof operationId === 'string' && operationId.length === 36 && uuid.test(operationId) ? operationId : null;
  if (status === 'pending' && (id !== null || operationId === null) && outcome === null) return { status, operationId: id, outcome };
  if (status === 'unknown' && id && outcome === null) return { status, operationId: id, outcome };
  if (status === 'terminal' && id && typeof outcome === 'string' && outcomes.includes(outcome as TerminalOutcome)) return { status, operationId: id, outcome: outcome as TerminalOutcome };
  return undefined;
}
/** Release evidence authorizes only the exact platform, operation and terminal outcome reviewed. */
export function matchesRecovery(value: unknown, platform: string, terminal: TerminalOperation): boolean {
  const row = record(value);
  return !!row && row.platform === platform && row.operationId === terminal.operationId && row.outcome === terminal.outcome &&
    typeof row.actor === 'string' && row.actor.length > 0 && typeof row.terminalAt === 'string' && Number.isFinite(Date.parse(row.terminalAt)) &&
    typeof row.recoveredAt === 'string' && Number.isFinite(Date.parse(row.recoveredAt));
}
export const loginTarget = (platform: string) => 'channel-login-' + platform;
export const loginButtonTarget = (platform: string) => loginTarget(platform) + '-button';
export const loginFocusEvent = 'sip2im:focus-channel-login';
export function focusChannelLogin(platform: string): boolean {
  const target = document.getElementById(loginTarget(platform));
  if (!target) return false;
  target.scrollIntoView?.({ block: 'center', behavior: 'auto' });
  const button = document.getElementById(loginButtonTarget(platform));
  (button instanceof HTMLButtonElement && !button.disabled ? button : target).focus({ preventScroll: true });
  window.dispatchEvent(new CustomEvent(loginFocusEvent, { detail: platform }));
  return true;
}
