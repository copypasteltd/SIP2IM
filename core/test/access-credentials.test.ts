import { describe, expect, it } from 'vitest';
import { ipAllowed, normalizeCidr, randomLogin, randomSecret, sipHa1, SMPP_LOGIN } from '../src/access/credentials.js';
import { AccessSessions } from '../src/access/sessions.js';

describe('access credentials', () => {
  it('generates secrets of the requested length without look-alike characters', () => {
    for (let i = 0; i < 50; i++) {
      const s = randomSecret(9);
      expect(s).toHaveLength(9);
      expect(s).not.toMatch(/[01lIO]/);
    }
    expect(randomLogin('sm')).toMatch(SMPP_LOGIN);
  });

  it('computes the RFC 2617 HA1 digest', () => {
    expect(sipHa1('Mufasa', 'testrealm@host.com', 'Circle Of Life')).toBe('939e7578ed9e3c518a452acee763bce9');
  });

  it('normalizes and matches IPv4 and IPv6 allow lists', () => {
    expect(normalizeCidr(' 10.0.0.0/8 ')).toBe('10.0.0.0/8');
    expect(normalizeCidr('203.0.113.7')).toBe('203.0.113.7/32');
    expect(normalizeCidr('2001:DB8::/32')).toBe('2001:db8::/32');
    for (const bad of ['10.0.0.0/33', '10.0.0/8', 'x', '1.2.3.4/8/1', '1.2.3.4/']) expect(normalizeCidr(bad)).toBeNull();
    expect(ipAllowed('1.2.3.4', [])).toBe(true);
    expect(ipAllowed('10.1.2.3', ['10.0.0.0/8'])).toBe(true);
    expect(ipAllowed('::ffff:10.1.2.3', ['10.0.0.0/8'])).toBe(true);
    expect(ipAllowed('11.1.2.3', ['10.0.0.0/8'])).toBe(false);
    expect(ipAllowed('2001:db8::5', ['2001:db8::/32'])).toBe(true);
    expect(ipAllowed(null, ['10.0.0.0/8'])).toBe(false);
  });
});

describe('access sessions', () => {
  it('lists, kicks and enforces account usability', () => {
    const sessions = new AccessSessions();
    const closed: string[] = [];
    const a = sessions.open({ accountId: 'acc_a', protocol: 'smpp', remote: '1.2.3.4', detail: 'transceiver', close: () => closed.push('a') });
    sessions.open({ accountId: 'acc_b', protocol: 'sip', remote: null, detail: 'sip:1001@x', close: () => closed.push('b') });
    expect(sessions.list()).toHaveLength(2);
    expect(sessions.countFor('acc_a', 'smpp')).toBe(1);
    expect(sessions.kick(a)).toBe(true);
    expect(sessions.kick(a)).toBe(false);
    expect(sessions.enforce(id => id !== 'acc_b')).toBe(1);
    expect(closed).toEqual(['a', 'b']);
    expect(sessions.list()).toEqual([]);
  });
});
