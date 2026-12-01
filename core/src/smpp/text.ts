import { STATUS, PduError, TLV } from './pdu.js';

// GSM 03.38 default alphabet and extension table (unpacked: one septet per octet, as SMPP carries it).
const BASIC = '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞ\u001bÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const EXT: Record<number, string> = { 0x0a: '\f', 0x14: '^', 0x28: '{', 0x29: '}', 0x2f: '\\', 0x3c: '[', 0x3d: '~', 0x3e: ']', 0x40: '|', 0x65: '€' };
const BASIC_REV = new Map([...BASIC].map((c, i) => [c, i] as const));
const EXT_REV = new Map(Object.entries(EXT).map(([k, v]) => [v, Number(k)] as const));

export function decodeGsm7(b: Buffer): string {
  let out = '';
  for (let i = 0; i < b.length; i++) {
    const c = b[i]! & 0x7f;
    if (c === 0x1b && i + 1 < b.length) { out += EXT[b[++i]! & 0x7f] ?? ' '; continue; }
    out += BASIC[c] ?? '?';
  }
  return out;
}

/** Encodes to unpacked GSM 7-bit; null when a character is outside the alphabet. */
export function encodeGsm7(s: string): Buffer | null {
  const out: number[] = [];
  for (const ch of s) {
    const basic = BASIC_REV.get(ch);
    if (basic !== undefined && ch !== '\u001b') { out.push(basic); continue; }
    const ext = EXT_REV.get(ch);
    if (ext === undefined) return null;
    out.push(0x1b, ext);
  }
  return Buffer.from(out);
}

export function septetLength(s: string): number | null { return encodeGsm7(s)?.length ?? null; }

function ucs2(b: Buffer): string {
  if (b.length % 2) throw new PduError(STATUS.ESME_RINVMSGLEN, 'Odd UCS-2 length');
  const swapped = Buffer.from(b);
  swapped.swap16();
  return swapped.toString('utf16le');
}

/** Decodes short_message text by data_coding (0 GSM default, 1 IA5, 3 Latin-1, 8 UCS-2). */
export function decodeText(dataCoding: number, b: Buffer): string {
  const scheme = dataCoding & 0xff;
  if (scheme === 0 || scheme === 0xf0) return decodeGsm7(b);
  if (scheme === 1) return b.toString('ascii');
  if (scheme === 3) return b.toString('latin1');
  if (scheme === 8) return ucs2(b);
  if (scheme === 4 || scheme === 2) throw new PduError(STATUS.ESME_RINVDCS, 'Binary messages are not supported');
  throw new PduError(STATUS.ESME_RINVDCS, 'Unsupported data_coding');
}

/** Splits user data into an optional concatenation header and the text payload. */
export function splitUdh(esmClass: number, b: Buffer, tlvs: Map<number, Buffer>): { data: Buffer; concat: { ref: number; total: number; seq: number } | null } {
  if (esmClass & 0x40) {
    const udhl = b[0];
    if (udhl === undefined || udhl + 1 > b.length) throw new PduError(STATUS.ESME_RINVESMCLASS, 'Invalid UDH');
    const udh = b.subarray(1, 1 + udhl);
    let concat: { ref: number; total: number; seq: number } | null = null;
    for (let i = 0; i + 1 < udh.length;) {
      const iei = udh[i]!, len = udh[i + 1]!;
      const v = udh.subarray(i + 2, i + 2 + len);
      if (iei === 0x00 && len === 3) concat = { ref: v[0]!, total: v[1]!, seq: v[2]! };
      if (iei === 0x08 && len === 4) concat = { ref: v.readUInt16BE(0), total: v[2]!, seq: v[3]! };
      i += 2 + len;
    }
    return { data: b.subarray(1 + udhl), concat };
  }
  const ref = tlvs.get(TLV.sar_msg_ref_num), total = tlvs.get(TLV.sar_total_segments), seq = tlvs.get(TLV.sar_segment_seqnum);
  if (ref && total && seq && ref.length === 2 && total.length === 1 && seq.length === 1) {
    return { data: b, concat: { ref: ref.readUInt16BE(0), total: total[0]!, seq: seq[0]! } };
  }
  return { data: b, concat: null };
}

/** Encodes text for deliver_sm: GSM 7-bit when possible, otherwise UCS-2. */
export function encodeText(s: string): { dataCoding: number; bytes: Buffer; unit: number; perSegment: number } {
  const gsm = encodeGsm7(s);
  if (gsm) return { dataCoding: 0, bytes: gsm, unit: 1, perSegment: 153 };
  const b = Buffer.from(s, 'utf16le'); b.swap16();
  return { dataCoding: 8, bytes: b, unit: 2, perSegment: 134 };
}

/** Splits encoded text into UDH segments (8-bit reference) when it exceeds one message. */
export function segment(enc: { bytes: Buffer; unit: number; dataCoding: number }, ref: number): Buffer[] {
  const single = enc.dataCoding === 0 ? 160 : 140;
  if (enc.bytes.length <= single) return [enc.bytes];
  const per = enc.dataCoding === 0 ? 153 : 134;
  const parts: Buffer[] = [];
  for (let i = 0; i < enc.bytes.length;) {
    let end = Math.min(i + per, enc.bytes.length);
    if (enc.dataCoding === 0 && end < enc.bytes.length && enc.bytes[end - 1] === 0x1b) end--; // keep escape pairs together
    if (enc.dataCoding === 8 && end < enc.bytes.length) {
      const unit = enc.bytes.readUInt16BE(end - 2);
      if (unit >= 0xd800 && unit <= 0xdbff) end -= 2; // keep surrogate pairs together
    }
    parts.push(enc.bytes.subarray(i, end));
    i = end;
  }
  if (parts.length > 255) throw new Error('Message too long');
  return parts.map((p, n) => Buffer.concat([Buffer.from([5, 0, 3, ref & 0xff, parts.length, n + 1]), p]));
}
