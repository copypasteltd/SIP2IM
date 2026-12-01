import dgram from 'node:dgram';
import type { MediaFrame } from '@voipgw/protocol';
import { MEDIA_FLAGS } from '@voipgw/protocol';

const FRAME_BYTES = 640; // 20 ms of 16 kHz mono PCM
const DEFAULT_PT = 118; // Asterisk's static payload type for slin16

interface Stream { channel: number; peer: { address: string; port: number } | null; seq: number; ts: number; ssrc: number; pt: number; rxSeq: number; rxPackets: number; txPackets: number; rxPeak: number }
export interface ExternalMediaStats { rxPackets: number; txPackets: number; rxPeak: number; peer: string | null; pt: number }

/**
 * RTP endpoint for Asterisk external media channels (slin16, big-endian on the wire).
 * Each external media channel sends from its own Asterisk port, which identifies the stream.
 */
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
        this.byChannel.set(channel, { channel, peer: null, seq: Math.floor(Math.random() * 65535), ts: Math.floor(Math.random() * 2 ** 31), ssrc: Math.floor(Math.random() * 2 ** 31), pt: DEFAULT_PT, rxSeq: 0, rxPackets: 0, txPackets: 0, rxPeak: 0 });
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
    return s ? { rxPackets: s.rxPackets, txPackets: s.txPackets, rxPeak: s.rxPeak, peer: s.peer ? s.peer.address + ':' + s.peer.port : null, pt: s.pt } : null;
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
    const cc = msg[0]! & 0x0f, ext = (msg[0]! & 0x10) !== 0;
    let offset = 12 + cc * 4;
    if (ext) { if (msg.length < offset + 4) return; offset += 4 + msg.readUInt16BE(offset + 2) * 4; }
    s.pt = msg[1]! & 0x7f;
    s.rxPackets++;
    const payload = msg.subarray(offset);
    for (let i = 0; i + FRAME_BYTES <= payload.length; i += FRAME_BYTES) {
      const pcm = Buffer.from(payload.subarray(i, i + FRAME_BYTES));
      pcm.swap16(); // network order → little-endian
      for (let j = 0; j < pcm.length; j += 2) { const v = Math.abs(pcm.readInt16LE(j)); if (v > s.rxPeak) s.rxPeak = v; }
      this.onAudio(s.channel, { format: 2, flags: 0, seq: s.rxSeq, captureTs: Date.now() >>> 0, pcm: new Uint8Array(pcm) });
      s.rxSeq = (s.rxSeq + 1) >>> 0;
    }
  }

  send(channel: number, frame: MediaFrame): void {
    const s = this.byChannel.get(channel);
    if (!s?.peer || frame.format !== 2) return;
    const pcm = (frame.flags & MEDIA_FLAGS.silence) || frame.pcm.length !== FRAME_BYTES ? Buffer.alloc(FRAME_BYTES) : Buffer.from(frame.pcm);
    pcm.swap16();
    const head = Buffer.alloc(12);
    head[0] = 0x80; head[1] = s.pt & 0x7f;
    head.writeUInt16BE(s.seq, 2); head.writeUInt32BE(s.ts >>> 0, 4); head.writeUInt32BE(s.ssrc >>> 0, 8);
    s.seq = (s.seq + 1) & 0xffff; s.ts = (s.ts + FRAME_BYTES / 2) >>> 0; s.txPackets++;
    this.socket.send(Buffer.concat([head, pcm]), s.peer.port, s.peer.address);
  }
}
