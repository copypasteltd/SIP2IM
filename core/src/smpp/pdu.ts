/** SMPP v3.4 PDU codec (subset needed by a message centre). Big-endian, C-Octet strings NUL-terminated. */

export const CMD = {
  generic_nack: 0x80000000,
  bind_receiver: 0x00000001, bind_receiver_resp: 0x80000001,
  bind_transmitter: 0x00000002, bind_transmitter_resp: 0x80000002,
  query_sm: 0x00000003, query_sm_resp: 0x80000003,
  submit_sm: 0x00000004, submit_sm_resp: 0x80000004,
  deliver_sm: 0x00000005, deliver_sm_resp: 0x80000005,
  unbind: 0x00000006, unbind_resp: 0x80000006,
  replace_sm: 0x00000007, replace_sm_resp: 0x80000007,
  cancel_sm: 0x00000008, cancel_sm_resp: 0x80000008,
  bind_transceiver: 0x00000009, bind_transceiver_resp: 0x80000009,
  outbind: 0x0000000b,
  enquire_link: 0x00000015, enquire_link_resp: 0x80000015,
  submit_multi: 0x00000021, submit_multi_resp: 0x80000021,
  alert_notification: 0x00000102,
  data_sm: 0x00000103, data_sm_resp: 0x80000103,
} as const;
export const CMD_NAME: Record<number, string> = Object.fromEntries(Object.entries(CMD).map(([k, v]) => [v, k]));

export const STATUS = {
  ESME_ROK: 0x00, ESME_RINVMSGLEN: 0x01, ESME_RINVCMDLEN: 0x02, ESME_RINVCMDID: 0x03, ESME_RINVBNDSTS: 0x04, ESME_RALYBND: 0x05,
  ESME_RSYSERR: 0x08, ESME_RINVSRCADR: 0x0a, ESME_RINVDSTADR: 0x0b, ESME_RINVMSGID: 0x0c, ESME_RBINDFAIL: 0x0d, ESME_RINVPASWD: 0x0e,
  ESME_RINVSYSID: 0x0f, ESME_RCANCELFAIL: 0x11, ESME_RREPLACEFAIL: 0x13, ESME_RMSGQFUL: 0x14, ESME_RINVNUMDESTS: 0x33,
  ESME_RINVDESTFLAG: 0x40, ESME_RINVESMCLASS: 0x43, ESME_RSUBMITFAIL: 0x45, ESME_RTHROTTLED: 0x58, ESME_RINVSCHED: 0x61,
  ESME_RINVEXPIRY: 0x62, ESME_RINVDCS: 0x104, ESME_RUNKNOWNERR: 0xff, ESME_RINVTLVSTREAM: 0xc0, ESME_RMISSINGTLV: 0xc3,
} as const;

export const TLV = {
  receipted_message_id: 0x001e, message_state: 0x0427, sar_msg_ref_num: 0x020c, sar_total_segments: 0x020e,
  sar_segment_seqnum: 0x020f, message_payload: 0x0424, network_error_code: 0x0423, sc_interface_version: 0x0210,
} as const;

export interface Pdu { command: number; status: number; sequence: number; body: Buffer }
export interface Address { ton: number; npi: number; addr: string }
export interface SubmitSm {
  serviceType: string; source: Address; dest: Address; esmClass: number; protocolId: number; priority: number;
  schedule: string; validity: string; registeredDelivery: number; replaceIfPresent: number; dataCoding: number;
  defaultMsgId: number; shortMessage: Buffer; tlvs: Map<number, Buffer>;
}

export class PduError extends Error {
  constructor(readonly status: number, message = 'PDU error') { super(message); this.name = 'PduError'; }
}

export const MAX_PDU = 64 * 1024;

/** Splits complete PDUs off a stream buffer. Returns the remainder. */
export function readPdus(buffer: Buffer, onPdu: (pdu: Pdu) => void): Buffer {
  let offset = 0;
  while (buffer.length - offset >= 16) {
    const length = buffer.readUInt32BE(offset);
    if (length < 16 || length > MAX_PDU) throw new PduError(STATUS.ESME_RINVCMDLEN, 'Invalid command_length');
    if (buffer.length - offset < length) break;
    onPdu({ command: buffer.readUInt32BE(offset + 4), status: buffer.readUInt32BE(offset + 8), sequence: buffer.readUInt32BE(offset + 12),
      body: buffer.subarray(offset + 16, offset + length) });
    offset += length;
  }
  return buffer.subarray(offset);
}

export function encodePdu(command: number, status: number, sequence: number, body: Buffer = Buffer.alloc(0)): Buffer {
  const head = Buffer.alloc(16);
  head.writeUInt32BE(16 + body.length, 0); head.writeUInt32BE(command >>> 0, 4); head.writeUInt32BE(status >>> 0, 8); head.writeUInt32BE(sequence >>> 0, 12);
  return Buffer.concat([head, body]);
}

export class Reader {
  offset = 0;
  constructor(readonly buf: Buffer) {}
  get remaining() { return this.buf.length - this.offset; }
  u8(): number { if (this.remaining < 1) throw new PduError(STATUS.ESME_RINVMSGLEN); return this.buf[this.offset++]!; }
  /** Reads a C-Octet string. Lenient by one octet: some ESMEs omit the NUL from the declared maximum. */
  cstr(max: number): string {
    const end = this.buf.indexOf(0, this.offset);
    if (end < 0 || end - this.offset > max) throw new PduError(STATUS.ESME_RINVMSGLEN, 'Invalid C-Octet string');
    const s = this.buf.subarray(this.offset, end).toString('latin1');
    this.offset = end + 1;
    return s;
  }
  bytes(n: number): Buffer { if (this.remaining < n) throw new PduError(STATUS.ESME_RINVMSGLEN); const b = this.buf.subarray(this.offset, this.offset + n); this.offset += n; return b; }
  address(max: number): Address { return { ton: this.u8(), npi: this.u8(), addr: this.cstr(max) }; }
  tlvs(): Map<number, Buffer> {
    const out = new Map<number, Buffer>();
    while (this.remaining > 0) {
      if (this.remaining < 4) throw new PduError(STATUS.ESME_RINVTLVSTREAM);
      const tag = this.buf.readUInt16BE(this.offset), len = this.buf.readUInt16BE(this.offset + 2);
      this.offset += 4;
      out.set(tag, Buffer.from(this.bytes(len)));
    }
    return out;
  }
}

export class Writer {
  private parts: Buffer[] = [];
  u8(v: number) { this.parts.push(Buffer.from([v & 0xff])); return this; }
  cstr(s: string) { this.parts.push(Buffer.from(s, 'latin1'), Buffer.from([0])); return this; }
  bytes(b: Buffer) { this.parts.push(b); return this; }
  address(a: Address) { return this.u8(a.ton).u8(a.npi).cstr(a.addr); }
  tlv(tag: number, value: Buffer) {
    const h = Buffer.alloc(4); h.writeUInt16BE(tag, 0); h.writeUInt16BE(value.length, 2);
    this.parts.push(h, value); return this;
  }
  done(): Buffer { return Buffer.concat(this.parts); }
}

export function decodeBind(body: Buffer) {
  const r = new Reader(body);
  return { systemId: r.cstr(16), password: r.cstr(9), systemType: r.cstr(13), interfaceVersion: r.u8(), range: r.address(41) };
}

export function decodeSubmit(body: Buffer): SubmitSm {
  const r = new Reader(body);
  const serviceType = r.cstr(6), source = r.address(21), dest = r.address(21);
  const esmClass = r.u8(), protocolId = r.u8(), priority = r.u8(), schedule = r.cstr(17), validity = r.cstr(17);
  const registeredDelivery = r.u8(), replaceIfPresent = r.u8(), dataCoding = r.u8(), defaultMsgId = r.u8();
  const length = r.u8();
  const shortMessage = Buffer.from(r.bytes(length));
  return { serviceType, source, dest, esmClass, protocolId, priority, schedule, validity, registeredDelivery, replaceIfPresent,
    dataCoding, defaultMsgId, shortMessage, tlvs: r.tlvs() };
}

export interface SubmitMulti extends Omit<SubmitSm, 'dest'> { dests: Address[] }
export function decodeSubmitMulti(body: Buffer): SubmitMulti {
  const r = new Reader(body);
  const serviceType = r.cstr(6), source = r.address(21);
  const count = r.u8();
  if (count < 1 || count > 254) throw new PduError(STATUS.ESME_RINVNUMDESTS);
  const dests: Address[] = [];
  for (let i = 0; i < count; i++) {
    const flag = r.u8();
    if (flag === 1) dests.push(r.address(21));
    else if (flag === 2) { r.cstr(21); throw new PduError(STATUS.ESME_RINVDESTFLAG, 'Distribution lists are not supported'); }
    else throw new PduError(STATUS.ESME_RINVDESTFLAG);
  }
  const esmClass = r.u8(), protocolId = r.u8(), priority = r.u8(), schedule = r.cstr(17), validity = r.cstr(17);
  const registeredDelivery = r.u8(), replaceIfPresent = r.u8(), dataCoding = r.u8(), defaultMsgId = r.u8();
  const shortMessage = Buffer.from(r.bytes(r.u8()));
  return { serviceType, source, dests, esmClass, protocolId, priority, schedule, validity, registeredDelivery, replaceIfPresent,
    dataCoding, defaultMsgId, shortMessage, tlvs: r.tlvs() };
}

export function decodeDataSm(body: Buffer): SubmitSm {
  const r = new Reader(body);
  const serviceType = r.cstr(6), source = r.address(65), dest = r.address(65);
  const esmClass = r.u8(), registeredDelivery = r.u8(), dataCoding = r.u8();
  const tlvs = r.tlvs();
  return { serviceType, source, dest, esmClass, protocolId: 0, priority: 0, schedule: '', validity: '', registeredDelivery,
    replaceIfPresent: 0, dataCoding, defaultMsgId: 0, shortMessage: Buffer.alloc(0), tlvs };
}

export function decodeQuery(body: Buffer) { const r = new Reader(body); return { messageId: r.cstr(65), source: r.address(21) }; }
export function decodeCancel(body: Buffer) {
  const r = new Reader(body);
  return { serviceType: r.cstr(6), messageId: r.cstr(65), source: r.address(21), dest: r.address(21) };
}
export function decodeReplace(body: Buffer) {
  const r = new Reader(body);
  const messageId = r.cstr(65), source = r.address(21), schedule = r.cstr(17), validity = r.cstr(17);
  const registeredDelivery = r.u8(), defaultMsgId = r.u8();
  return { messageId, source, schedule, validity, registeredDelivery, defaultMsgId, shortMessage: Buffer.from(r.bytes(r.u8())) };
}

export function encodeDeliver(m: { source: Address; dest: Address; esmClass: number; dataCoding: number; shortMessage: Buffer; tlvs?: [number, Buffer][] }): Buffer {
  const w = new Writer().cstr('').address(m.source).address(m.dest).u8(m.esmClass).u8(0).u8(0).cstr('').cstr('').u8(0).u8(0).u8(m.dataCoding).u8(0)
    .u8(m.shortMessage.length).bytes(m.shortMessage);
  for (const [tag, value] of m.tlvs ?? []) w.tlv(tag, value);
  return w.done();
}
