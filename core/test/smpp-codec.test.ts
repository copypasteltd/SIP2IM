import { describe, expect, it } from 'vitest';
import { CMD, decodeBind, decodeSubmit, encodePdu, readPdus, STATUS, Writer, PduError } from '../src/smpp/pdu.js';
import { parseProxy } from '../src/smpp/proxy.js';
import { decodeGsm7, decodeText, encodeGsm7, encodeText, segment, splitUdh } from '../src/smpp/text.js';
import { parseSmppTime, receiptTime } from '../src/smpp/time.js';
import { normalizeDestination } from '../src/access/numbers.js';
import { messageState, receiptText } from '../src/smpp/server.js';

describe('SMPP PDU framing', () => {
  it('splits complete PDUs and keeps the remainder', () => {
    const a = encodePdu(CMD.enquire_link, 0, 1), b = encodePdu(CMD.unbind, 0, 2);
    const seen: number[] = [];
    const rest = readPdus(Buffer.concat([a, b.subarray(0, 10)]), p => seen.push(p.sequence));
    expect(seen).toEqual([1]);
    expect(rest).toHaveLength(10);
    expect(() => readPdus(Buffer.from([0, 0, 0, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), () => {})).toThrow(PduError);
  });

  it('decodes bind and submit_sm fields', () => {
    const bind = new Writer().cstr('sm123').cstr('pass1234').cstr('VMA').u8(0x34).u8(0).u8(0).cstr('').done();
    expect(decodeBind(bind)).toMatchObject({ systemId: 'sm123', password: 'pass1234', systemType: 'VMA', interfaceVersion: 0x34 });
    expect(() => decodeBind(new Writer().cstr('x'.repeat(17)).cstr('p').cstr('').u8(0x34).u8(0).u8(0).cstr('').done())).toThrow(PduError);
    const body = Buffer.from([0x4f, 0x60]);
    const submit = new Writer().cstr('').u8(1).u8(1).cstr('8613800000000').u8(1).u8(1).cstr('8613900000000').u8(0).u8(0).u8(0)
      .cstr('').cstr('').u8(1).u8(0).u8(8).u8(0).u8(body.length).bytes(body).done();
    const m = decodeSubmit(submit);
    expect(m.dest.addr).toBe('8613900000000');
    expect(decodeText(m.dataCoding, m.shortMessage)).toBe('你');
  });
});

describe('SMPP text', () => {
  it('round-trips the GSM 7-bit alphabet with extensions', () => {
    const enc = encodeGsm7('Hello {€} @£')!;
    expect(decodeGsm7(enc)).toBe('Hello {€} @£');
    expect(encodeGsm7('你好')).toBeNull();
    expect(decodeText(3, Buffer.from('café', 'latin1'))).toBe('café');
    expect(() => decodeText(4, Buffer.from([1]))).toThrow(PduError);
  });

  it('reads UDH and SAR concatenation', () => {
    const udh = Buffer.from([5, 0, 3, 7, 2, 1, 0x41]);
    expect(splitUdh(0x40, udh, new Map())).toEqual({ data: Buffer.from([0x41]), concat: { ref: 7, total: 2, seq: 1 } });
    const sar = new Map([[0x020c, Buffer.from([0, 9])], [0x020e, Buffer.from([3])], [0x020f, Buffer.from([2])]]);
    expect(splitUdh(0, Buffer.from('x'), sar).concat).toEqual({ ref: 9, total: 3, seq: 2 });
  });

  it('segments long UCS-2 text without splitting surrogate pairs', () => {
    const enc = encodeText('测'.repeat(66) + '😀' + '试'.repeat(10));
    const parts = segment(enc, 5);
    expect(parts.length).toBe(2);
    const joined = Buffer.concat(parts.map(p => p.subarray(6)));
    expect(decodeText(8, joined)).toBe('测'.repeat(66) + '😀' + '试'.repeat(10));
    expect(segment(encodeText('short'), 1)).toHaveLength(1);
  });
});

describe('SMPP time and numbers', () => {
  it('parses absolute and relative times', () => {
    expect(parseSmppTime('', 0)).toBeNull();
    expect(parseSmppTime('261201120000032+', 0)).toBe(Date.UTC(2026, 11, 1, 12, 0, 0) - 8 * 3600_000);
    expect(parseSmppTime('000000010000000R', Date.UTC(2026, 0, 1))).toBe(Date.UTC(2026, 0, 1, 1));
    expect(() => parseSmppTime('2612011200', 0)).toThrow(PduError);
    expect(() => parseSmppTime('261301120000032+', 0)).toThrow(PduError);
    expect(receiptTime(Date.UTC(2026, 11, 1, 4, 5))).toBe('2612010405');
  });

  it('accepts any destination except emergency numbers', () => {
    expect(normalizeDestination('8613800138000', 1)).toEqual({ number: '+8613800138000', kind: 'e164' });
    expect(normalizeDestination('13800138000')).toEqual({ number: '+8613800138000', kind: 'e164' });
    expect(normalizeDestination('+14155552671')?.number).toBe('+14155552671');
    expect(normalizeDestination('10086')).toEqual({ number: '10086', kind: 'short' });
    for (const bad of ['110', '112', '999', 'abc', '+1']) expect(normalizeDestination(bad)).toBeNull();
  });

  it('maps task states to message states and receipt text', () => {
    expect(messageState({ state: 'queued', errorCode: null })).toBe(1);
    expect(messageState({ state: 'failed', errorCode: 'CANCELLED' })).toBe(4);
    expect(messageState({ state: 'failed', errorCode: 'EXPIRED' })).toBe(3);
    expect(messageState({ state: 'unknown', errorCode: null })).toBe(7);
    expect(receiptText({ id: 'tsk_X', state: 'delivered', errorCode: null, body: 'hello', createdAt: 0, updatedAt: 0 }))
      .toBe('id:tsk_X sub:001 dlvrd:001 submit date:7001010000 done date:7001010000 stat:DELIVRD err:000 text:hello');
  });
});

describe('PROXY protocol', () => {
  it('parses v1 and v2 headers and passes plain SMPP through', () => {
    const v1 = Buffer.from('PROXY TCP4 203.0.113.7 10.0.0.1 51234 47870\r\n');
    expect(parseProxy(v1)).toEqual({ kind: 'header', length: v1.length, ip: '203.0.113.7', port: 51234 });
    const v2 = Buffer.concat([Buffer.from([0x0d, 0x0a, 0x0d, 0x0a, 0x00, 0x0d, 0x0a, 0x51, 0x55, 0x49, 0x54, 0x0a, 0x21, 0x11, 0, 12]),
      Buffer.from([198, 51, 100, 9, 10, 0, 0, 1, 0x30, 0x39, 0xbb, 0x1e])]);
    expect(parseProxy(v2)).toEqual({ kind: 'header', length: 28, ip: '198.51.100.9', port: 12345 });
    expect(parseProxy(v2.subarray(0, 10)).kind).toBe('need-more');
    expect(parseProxy(encodePdu(CMD.enquire_link, 0, 1)).kind).toBe('none');
    void STATUS;
  });
});
