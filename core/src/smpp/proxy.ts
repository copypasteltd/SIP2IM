/** Optional HAProxy PROXY protocol (v1 text or v2 binary) header at the start of a connection. */
const V2 = Buffer.from([0x0d, 0x0a, 0x0d, 0x0a, 0x00, 0x0d, 0x0a, 0x51, 0x55, 0x49, 0x54, 0x0a]);

export type ProxyResult = { kind: 'need-more' } | { kind: 'none' } | { kind: 'header'; length: number; ip: string | null; port: number | null } | { kind: 'invalid' };

export function parseProxy(buf: Buffer): ProxyResult {
  if (buf.length < 8) return V2.subarray(0, buf.length).equals(buf) || 'PROXY '.startsWith(buf.toString('latin1')) ? { kind: 'need-more' } : { kind: 'none' };
  if (buf.subarray(0, Math.min(12, buf.length)).equals(V2.subarray(0, Math.min(12, buf.length)))) {
    if (buf.length < 16) return { kind: 'need-more' };
    const verCmd = buf[12]!, fam = buf[13]!, len = buf.readUInt16BE(14);
    if (verCmd >> 4 !== 2) return { kind: 'invalid' };
    if (buf.length < 16 + len) return { kind: 'need-more' };
    const body = buf.subarray(16, 16 + len);
    if ((verCmd & 0x0f) === 0) return { kind: 'header', length: 16 + len, ip: null, port: null }; // LOCAL
    if (fam >> 4 === 1 && body.length >= 12) return { kind: 'header', length: 16 + len, ip: [...body.subarray(0, 4)].join('.'), port: body.readUInt16BE(8) };
    if (fam >> 4 === 2 && body.length >= 36) {
      const parts: string[] = [];
      for (let i = 0; i < 16; i += 2) parts.push(body.readUInt16BE(i).toString(16));
      return { kind: 'header', length: 16 + len, ip: parts.join(':').replace(/(^|:)0(:0)+(:|$)/, '::'), port: body.readUInt16BE(32) };
    }
    return { kind: 'header', length: 16 + len, ip: null, port: null };
  }
  if (buf.subarray(0, 6).toString('latin1') === 'PROXY ') {
    const end = buf.indexOf('\r\n');
    if (end < 0) return buf.length > 107 ? { kind: 'invalid' } : { kind: 'need-more' };
    const f = buf.subarray(0, end).toString('latin1').split(' ');
    if (f[1] === 'UNKNOWN') return { kind: 'header', length: end + 2, ip: null, port: null };
    if ((f[1] === 'TCP4' || f[1] === 'TCP6') && f.length === 6) return { kind: 'header', length: end + 2, ip: f[2]!, port: Number(f[4]) };
    return { kind: 'invalid' };
  }
  return { kind: 'none' };
}
