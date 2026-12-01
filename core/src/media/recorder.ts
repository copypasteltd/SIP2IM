import { createWriteStream, type WriteStream } from 'node:fs';
import { mkdir, open, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type pg from 'pg';
import type { CallRecordingHandle } from '../calls/call-bridge.js';

const RATE = 16000, CHANNELS = 2, BITS = 16;

export function wavHeader(dataBytes: number): Buffer {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + dataBytes, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(CHANNELS, 22);
  h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * CHANNELS * BITS / 8, 28); h.writeUInt16LE(CHANNELS * BITS / 8, 32); h.writeUInt16LE(BITS, 34);
  h.write('data', 36); h.writeUInt32LE(dataBytes, 40);
  return h;
}

/** Interleaves two 20 ms mono frames (left = cellular side, right = other side). */
export function interleave(left: Uint8Array, right: Uint8Array): Buffer {
  const out = Buffer.alloc(left.length * 2);
  for (let i = 0; i + 1 < left.length; i += 2) {
    out[i * 2] = left[i]!; out[i * 2 + 1] = left[i + 1]!;
    out[i * 2 + 2] = right[i] ?? 0; out[i * 2 + 3] = right[i + 1] ?? 0;
  }
  return out;
}

/** Call recording (D18): WAV, 16 kHz, stereo. Disabled unless the access setting is on. */
export class CallRecorder {
  constructor(private readonly pool: Pick<pg.Pool, 'query'>, private readonly dir: string, private readonly enabled: () => Promise<boolean>) {}

  async open(callId: string): Promise<CallRecordingHandle | null> {
    if (!/^[A-Za-z0-9_]{1,64}$/.test(callId) || !await this.enabled()) return null;
    const d = new Date();
    const folder = join(this.dir, d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0'));
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const path = join(folder, callId + '.wav');
    const stream: WriteStream = createWriteStream(path, { mode: 0o600, flags: 'wx' });
    let failed = false, bytes = 0, closed = false;
    stream.on('error', () => { failed = true; });
    stream.write(wavHeader(0));
    const finish = async () => {
      await new Promise<void>(resolve => stream.end(() => resolve()));
      try {
        const fh = await open(path, 'r+');
        try { await fh.write(wavHeader(bytes), 0, 44, 0); } finally { await fh.close(); }
      } catch { failed = true; }
      const size = await stat(path).then(s => s.size, () => null);
      await this.pool.query(
        `UPDATE call_session SET recording_path=$2,recording_bytes=$3,recording_complete=$4,updated_at=now()
          WHERE id=(SELECT l.session_id FROM call_leg l WHERE l.type='cellular' AND l.ref_id=$1 ORDER BY l.created_at DESC LIMIT 1)`,
        [callId, size === null ? null : path, size, !failed && size === bytes + 44]).catch(() => {});
    };
    return {
      write: (cell, other) => {
        if (closed || failed) return;
        const chunk = interleave(cell, other);
        bytes += chunk.length;
        stream.write(chunk);
      },
      close: () => { if (closed) return; closed = true; void finish(); },
    };
  }
}
