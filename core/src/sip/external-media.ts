import dgram from 'node:dgram';
import type { MediaFrame } from '@voipgw/protocol';
import { MEDIA_FLAGS } from '@voipgw/protocol';

/**
 * Asterisk 18.10 external media is exchanged as G.711 μ-law (payload type 0): slin16 packets sent to
 * Asterisk are dropped, and a "slin" channel is in fact carried as μ-law. μ-law at 8 kHz is the
 * deterministic choice; SIP clients use G.711 anyway. The gateway converts to 8 kHz PCM frames.
 */
export const EXTERNAL_MEDIA_FORMAT = 'ulaw';
const SAMPLES = 160; // 20 ms at 8 kHz
const FRAME_BYTES = SAMPLES * 2; // PCM bytes per frame
const MEDIA_FORMAT = 1 as const; // MediaFrame format for 8 kHz PCM
const PCMU = 0;

export function ulawDecode(byte: number): number {
  const u = ~byte & 0xff;
  const t = (((u & 0x0f) << 3) + 0x84) << ((u & 0x70) >> 4);
  return u & 0x80 ? 0x84 - t : t - 0x84;
}

export function ulawEncode(sample: number): number {
  const sign = sample < 0 ? 0x80 : 0;
  let x = Math.min(Math.abs(sample), 32635) + 0x84;
  let exponent = 7;
  for (let mask = 0x4000; (x & mask) === 0 && exponent > 0; mask >>= 1) exponent--;
  const mantissa = (x >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}

interface Stream {
  channel: number; peer: { address: string; port: number } | null; seq: number; ts: number; ssrc: number; rxSeq: number;
  rxPackets: number; txPackets: number; rxPeak: number; pending: number[]; rxBytes: number; foreignPt: number;
}
export interface ExternalMediaStats { rxPackets: number; rxBytes: number; txPackets: number; rxPeak: number; peer: string | null; foreignPt: number }

/** RTP endpoint for Asterisk external media channels (PCMU). Each channel sends from its own Asterisk port. */
export class ExternalMedia {
  private readonly socket = dgram.createSocket('udp4');
  private readonly byChannel = new Map<number, Stream>();
  private readonly byPeerPort = new Map<number, Stream>();
  private nextChannel = 0;
  constructor(private readonly onAudio: (channel: number, frame: MediaFrame) => void) {
    this.socket.on('message', (msg, rinfo) => this.receive(msg, rinfo));
    this.socket.on('error', () => {});
  }

  listen(port: number): Promise<void> {
    return new Promise((resolve, reject) => { this.socket.once('error', reject); this.socket.bind(port, '127.0.0.1', () => { this.socket.off('error', reject); resolve(); }); });
  }
  close(): void { try { this.socket.close(); } catch { /* closed */ } }
  get port(): number { return this.socket.address().port; }

  allocate(): number {
    for (let i = 0; i < 256; i++) {
      const channel = this.nextChannel; this.nextChannel = (this.nextChannel + 1) % 256;
      if (!this.byChannel.has(channel)) {
        this.byChannel.set(channel, { channel, peer: null, seq: Math.floor(Math.random() * 65535), ts: Math.floor(Math.random() * 2 ** 31),
          ssrc: Math.floor(Math.random() * 2 ** 31), rxSeq: 0, rxPackets: 0, txPackets: 0, rxPeak: 0, pending: [], rxBytes: 0, foreignPt: 0 });
        return channel;
      }
    }
    throw new RangeError('no free external media channels');
  }

  /** Binds a channel to the Asterisk side address reported by UNICASTRTP_LOCAL_ADDRESS/PORT. */
  attach(channel: number, address: string, port: number): void {
    const s = this.byChannel.get(channel);
    if (!s) return;
    if (s.peer) this.byPeerPort.delete(s.peer.port);
    s.peer = { address, port };
    this.byPeerPort.set(port, s);
  }

  /** In-memory packet counters for diagnostics (never written anywhere). */
  stats(channel: number): ExternalMediaStats | null {
    const s = this.byChannel.get(channel);
    return s ? { rxPackets: s.rxPackets, rxBytes: s.rxBytes, txPackets: s.txPackets, rxPeak: s.rxPeak,
      peer: s.peer ? s.peer.address + ':' + s.peer.port : null, foreignPt: s.foreignPt } : null;
  }

  release(channel: number): void {
    const s = this.byChannel.get(channel);
    if (!s) return;
    this.byChannel.delete(channel);
    if (s.peer) this.byPeerPort.delete(s.peer.port);
  }

  private receive(msg: Buffer, rinfo: dgram.RemoteInfo): void {
    if (rinfo.address !== '127.0.0.1' || msg.length < 12 || (msg[0]! >> 6) !== 2) return;
    const s = this.byPeerPort.get(rinfo.port);
    if (!s) return;
    if ((msg[1]! & 0x7f) !== PCMU) { s.foreignPt++; return; }
    const cc = msg[0]! & 0x0f, ext = (msg[0]! & 0x10) !== 0;
    let offset = 12 + cc * 4;
    if (ext) { if (msg.length < offset + 4) return; offset += 4 + msg.readUInt16BE(offset + 2) * 4; }
    s.rxPackets++;
    const payload = msg.subarray(offset);
    s.rxBytes += payload.length;
    for (const byte of payload) s.pending.push(ulawDecode(byte));
    if (s.pending.length > SAMPLES * 10) s.pending.splice(0, s.pending.length - SAMPLES * 10);
    while (s.pending.length >= SAMPLES) {
      const pcm = Buffer.alloc(FRAME_BYTES);
      for (let i = 0; i < SAMPLES; i++) {
        const v = s.pending[i]!;
        pcm.writeInt16LE(v, i * 2);
        if (Math.abs(v) > s.rxPeak) s.rxPeak = Math.abs(v);
      }
      s.pending.splice(0, SAMPLES);
      this.onAudio(s.channel, { format: MEDIA_FORMAT, flags: 0, seq: s.rxSeq, captureTs: Date.now() >>> 0, pcm: new Uint8Array(pcm) });
      s.rxSeq = (s.rxSeq + 1) >>> 0;
    }
  }

  send(channel: number, frame: MediaFrame): void {
    const s = this.byChannel.get(channel);
    if (!s?.peer || frame.format !== MEDIA_FORMAT) return;
    const silent = (frame.flags & MEDIA_FLAGS.silence) !== 0 || frame.pcm.length !== FRAME_BYTES;
    const pcm = Buffer.from(frame.pcm.buffer, frame.pcm.byteOffset, frame.pcm.byteLength);
    const payload = Buffer.alloc(SAMPLES);
    for (let i = 0; i < SAMPLES; i++) payload[i] = ulawEncode(silent ? 0 : pcm.readInt16LE(i * 2));
    const head = Buffer.alloc(12);
    head[0] = 0x80; head[1] = PCMU;
    head.writeUInt16BE(s.seq, 2); head.writeUInt32BE(s.ts >>> 0, 4); head.writeUInt32BE(s.ssrc >>> 0, 8);
    s.seq = (s.seq + 1) & 0xffff; s.ts = (s.ts + SAMPLES) >>> 0; s.txPackets++;
    this.socket.send(Buffer.concat([head, payload]), s.peer.port, s.peer.address);
  }
}
