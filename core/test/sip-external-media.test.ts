import dgram from 'node:dgram';
import { afterEach, expect, it } from 'vitest';
import type { MediaFrame } from '@voipgw/protocol';
import { ExternalMedia, ulawDecode, ulawEncode } from '../src/sip/external-media.js';
import { MediaLeg } from '../src/media/leg.js';

const sockets: dgram.Socket[] = [];
afterEach(() => { for (const s of sockets.splice(0)) s.close(); });

it('implements G.711 μ-law', () => {
  expect(ulawEncode(0)).toBe(0xff);
  expect(ulawDecode(0xff)).toBe(0);
  for (const v of [-32000, -8000, -100, 100, 8000, 32000]) expect(Math.abs(ulawDecode(ulawEncode(v)) - v)).toBeLessThan(Math.abs(v) * 0.07 + 8);
});

it('exchanges PCMU with Asterisk as 20 ms 8 kHz frames, regrouping packet sizes', async () => {
  const frames: MediaFrame[] = [];
  const media = new ExternalMedia((_c, f) => frames.push(f));
  await media.listen(0);
  const asterisk = dgram.createSocket('udp4'); sockets.push(asterisk);
  await new Promise<void>(r => asterisk.bind(0, '127.0.0.1', () => r()));
  const ch = media.allocate();
  media.attach(ch, '127.0.0.1', asterisk.address().port);
  const ulaw = Buffer.alloc(160); for (let i = 0; i < 160; i++) ulaw[i] = ulawEncode(Math.round(8000 * Math.sin(i / 3)));
  const head = Buffer.from([0x80, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 7]);
  asterisk.send(Buffer.concat([head, ulaw.subarray(0, 80)]), media.port, '127.0.0.1');
  asterisk.send(Buffer.concat([head, ulaw.subarray(80)]), media.port, '127.0.0.1');
  asterisk.send(Buffer.concat([Buffer.from([0x80, 118, 0, 2, 0, 0, 0, 0, 0, 0, 0, 7]), ulaw]), media.port, '127.0.0.1');
  await new Promise(r => setTimeout(r, 100));
  expect(frames).toHaveLength(1);
  expect(frames[0]!.format).toBe(1);
  expect(frames[0]!.pcm.length).toBe(320);
  expect(media.stats(ch)!.foreignPt).toBe(1);
  const got = new Promise<Buffer>(r => asterisk.once('message', m => r(m)));
  media.send(ch, frames[0]!);
  const out = await got;
  expect(out[1]! & 0x7f).toBe(0);
  expect(out.subarray(12)).toEqual(ulaw);
  media.close();
});

it('accepts 8 kHz frames on the SIP leg and resamples to the 16 kHz router', () => {
  const sent: MediaFrame[] = [];
  const leg = new MediaLeg('sip', f => sent.push(f));
  expect(leg.receiveFrame({ format: 1, flags: 0, seq: 0, captureTs: 0, pcm: new Uint8Array(320).fill(1) }, 0)).toBe(true);
  expect(leg.write(new Uint8Array(640), 0, 20)).toBe(true);
  expect(sent[0]!.format).toBe(1);
  expect(sent[0]!.pcm.length).toBe(320);
  expect(new MediaLeg('sip', () => {}).receiveFrame({ format: 2, flags: 0, seq: 0, captureTs: 0, pcm: new Uint8Array(640) }, 0)).toBe(false);
});
