import { createHash, randomInt } from 'node:crypto';
import { BlockList, isIP } from 'node:net';

// No look-alike characters (0/O, 1/l/I).
const ALPHABET = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
// SMPP v3.4 password: max 9 octets including the terminating NUL, so 8 characters.
export const SMPP_PASSWORD_LENGTH = 8;
export const SIP_PASSWORD_LENGTH = 24;
export const SMPP_LOGIN = /^[A-Za-z0-9_.-]{1,15}$/; // system_id: max 16 octets including NUL
export const SIP_LOGIN = /^[A-Za-z0-9_.-]{1,32}$/;

export function randomSecret(length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) out += ALPHABET[randomInt(ALPHABET.length)];
  return out;
}

export function randomLogin(prefix: string): string {
  let out = prefix;
  for (let i = 0; i < 6; i++) out += 'abcdefghjkmnpqrstuvwxyz23456789'[randomInt(31)];
  return out;
}

/** RFC 3261 §22.4 / RFC 2617 HA1 for the MD5 algorithm: MD5(username:realm:password). */
export function sipHa1(login: string, realm: string, password: string): string {
  return createHash('md5').update(login + ':' + realm + ':' + password).digest('hex');
}

/** Normalizes "a.b.c.d", "a.b.c.d/n", IPv6 and IPv6/n; null when invalid. */
export function normalizeCidr(input: string): string | null {
  const [address, prefixText, extra] = input.trim().split('/');
  if (extra !== undefined || !address) return null;
  const family = isIP(address);
  if (!family) return null;
  const max = family === 4 ? 32 : 128;
  const prefix = prefixText === undefined ? max : Number(prefixText);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > max || (prefixText !== undefined && !/^\d{1,3}$/.test(prefixText))) return null;
  return address.toLowerCase() + '/' + prefix;
}

/** True when the list is empty or the address falls inside one of the entries. */
export function ipAllowed(address: string | null, cidrs: readonly string[]): boolean {
  if (cidrs.length === 0) return true;
  if (!address) return false;
  const plain = address.startsWith('::ffff:') && isIP(address.slice(7)) === 4 ? address.slice(7) : address;
  const family = isIP(plain);
  if (!family) return false;
  const list = new BlockList();
  for (const cidr of cidrs) {
    const [net, prefix] = cidr.split('/');
    const netFamily = isIP(net!);
    if (netFamily) list.addSubnet(net!, Number(prefix), netFamily === 4 ? 'ipv4' : 'ipv6');
  }
  return list.check(plain, family === 4 ? 'ipv4' : 'ipv6');
}
