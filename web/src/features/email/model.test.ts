import { expect, it } from 'vitest';
import { emptySecrets, makeWrite, toDraft, validCommandBody, validCommandTarget, validMailbox, validateDraft } from './model';
import { emailFixture, enabledEmailFixture } from './fixtures.test-support';
it('uses omission for blank passwords, null only for explicit clearing, and exact replacement text', () => {
  const secrets = emptySecrets(), draft = toDraft(emailFixture().config);
  secrets.smtpPassword.mode = 'replace';
  expect(makeWrite(1, draft, secrets)).not.toHaveProperty('secrets');
  secrets.smtpPassword = { mode: 'replace', value: ' synthetic-not-trimmed ' }; secrets.pop3Password.mode = 'clear';
  expect(makeWrite(1, draft, secrets).secrets).toEqual({ smtpPassword: ' synthetic-not-trimmed ', pop3Password: null });
});
it('validates optional sections, enabled prerequisites, limits and canonical key encoding', () => {
  expect(validateDraft(toDraft(emailFixture().config), emptySecrets())).toEqual([]);
  const draft = toDraft(enabledEmailFixture().config), secrets = emptySecrets();
  expect(validateDraft(draft, secrets)).toEqual([]);
  draft.smtp.recipients = 'same@example.test, SAME@example.test'; draft.pop3.pollIntervalSec = '29'; draft.alerts.reminderIntervalSec = '86401';
  secrets.commandKey = { mode: 'replace', value: 'A'.repeat(42) + 'B' };
  expect(validateDraft(draft, secrets).map(error => error.field)).toEqual(['smtp.recipients', 'pop3.pollIntervalSec', 'alerts.reminderIntervalSec', 'commandKey']);
});
it.each(['display <one@example.test>', 'a@example.test\r\nBcc:x@y.test', '.a@example.test', 'a.@example.test', 'a@example..test', 'a@-example.test', 'a@example-.test', 'a'.repeat(65) + '@example.test'])('rejects ambiguous mailbox %s', value => { expect(validMailbox(value)).toBe(false); });
it.each(['one@example.test', 'first.last+tag@example.test', 'a_b@localhost'])('allows strict ASCII mailbox %s', value => { expect(validMailbox(value)).toBe(true); });
it.each(['110', '112', '119', '120', '122', '999', '+12025550123', 'not-a-number', '\r\n10086'])('rejects unsupported or emergency target %s', value => { expect(validCommandTarget(value)).toBe(false); });
it.each(['10086', '13800138000', '+8613800138000', '+85223456789', '0085223456789', '23456789'])('allows plausible existing CN/HK target %s for server revalidation', value => { expect(validCommandTarget(value)).toBe(true); });
it('bounds exact UTF-16 body and rejects invalid Unicode and NUL', () => {
  expect(validCommandBody('Synthetic 😀')).toBe(true); expect(validCommandBody('a'.repeat(1000))).toBe(true);
  for (const body of ['', ' ', 'a'.repeat(1001), '\u0000', '\ud800', '\udc00', '\ud800x']) expect(validCommandBody(body)).toBe(false);
});
