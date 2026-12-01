import { MediaLeg } from './leg.js';
/** The owner calls tick every 20 ms and owns timer lifecycle. */
export class MediaRouter {
  /** tap receives each 20 ms pair of 16 kHz PCM frames (a side, b side), for optional call recording. */
  constructor(readonly a: MediaLeg, readonly b: MediaLeg, private readonly tap?: (a: Uint8Array, b: Uint8Array) => void) {}
  tick(now: number, receiverNow = now): void {
    const a = this.a.read(receiverNow), b = this.b.read(receiverNow);
    this.b.write(a.pcm, a.flags, now); this.a.write(b.pcm, b.flags, now);
    if (this.tap) { try { this.tap(a.pcm, b.pcm); } catch { /* recording never affects the call */ } }
  }
}
