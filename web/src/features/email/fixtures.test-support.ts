import type { EmailReadback } from '../../api/email';
export function emailFixture(enabled = false, revision = 1): EmailReadback {
  return { schemaVersion: 1, revision, scope: { installationId: '00000000-0000-4000-8000-000000000001', epoch: '00000000-0000-4000-8000-' + String(revision).padStart(12, '0'), keyId: '00000000-0000-4000-8000-000000000002', revision },
    config: { enabled, smsForwardEnabled: enabled, smsCommandsEnabled: enabled, alertsEnabled: enabled,
      smtp: { host: '', port: 465, security: 'tls', username: '', from: '', recipients: [] }, pop3: { host: '', port: 995, security: 'tls', username: '', mailboxAddress: '', allowedSenders: [], pollIntervalSec: 60 }, alerts: { minSeverity: 'warning', reminderIntervalSec: 1800 } },
    secrets: { smtpPasswordSet: enabled, pop3PasswordSet: enabled, commandKeySet: enabled },
    health: { smtp: { state: enabled ? 'unknown' : 'disabled', reason: enabled ? 'NOT_OBSERVED' : 'DISABLED', observedAt: null }, pop3: { state: enabled ? 'unknown' : 'disabled', reason: enabled ? 'NOT_OBSERVED' : 'DISABLED', observedAt: null }, mailbox: { state: 'uninitialized', reason: 'BASELINE_REQUIRED', observedAt: null }, delivery: 'unobserved' } };
}
export function enabledEmailFixture(revision = 1): EmailReadback {
  const result = emailFixture(true, revision);
  result.config.smtp = { host: 'smtp.example.test', port: 465, security: 'tls', username: 'fixture-smtp', from: 'sender@example.test', recipients: ['recipient@example.test'] };
  result.config.pop3 = { host: 'pop.example.test', port: 995, security: 'tls', username: 'fixture-pop', mailboxAddress: 'commands@example.test', allowedSenders: ['admin@example.test'], pollIntervalSec: 60 };
  return result;
}
export const signedFixture = () => ({ requestId: '00000000-0000-4000-8000-000000000003', expiresAt: Date.now() + 300_000, to: 'commands@example.test', subject: 'SIP2IM SMS command', body: 'SIP2IM-SMS/1\nWzFd\n' + 'a'.repeat(64) });
export const deviceFixture = { id: 'device-fixture', name: 'Fixture device', enabled: true, paused: false, sims: [{ id: 'sim-fixture', deviceId: 'device-fixture', slot: 0, number: null, carrier: null, state: 'ready', numberSource: null, needsReview: false }] };
