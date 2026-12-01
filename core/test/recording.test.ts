import Fastify from 'fastify';
import { mkdtemp, readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { registerRecordingRoutes } from '../src/access/recordings.js';
import { CallRecorder, interleave, wavHeader } from '../src/media/recorder.js';

describe('call recording', () => {
  it('writes a valid stereo WAV and stores its path on the call', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rec-'));
    const query = vi.fn(async () => ({ rows: [], rowCount: 1 }));
    const rec = new CallRecorder({ query } as never, dir, async () => true);
    const h = await rec.open('cal_01M8Q00000000000000000000A');
    const a = new Uint8Array(640).fill(1), b = new Uint8Array(640).fill(2);
    h!.write(a, b); h!.write(a, b); h!.close();
    await vi.waitFor(() => expect(query).toHaveBeenCalled());
    const [, args] = query.mock.calls[0] as unknown as [string, unknown[]];
    expect(args[2]).toBe(44 + 2560);
    expect(args[3]).toBe(true);
    const wav = await readFile(args[1] as string);
    expect(wav.subarray(0, 4).toString()).toBe('RIFF');
    expect(wav.readUInt16LE(22)).toBe(2);
    expect(wav.readUInt32LE(40)).toBe(2560);
    expect([...wav.subarray(44, 48)]).toEqual([1, 1, 2, 2]);
    expect(await new CallRecorder({ query } as never, dir, async () => false).open('cal_x')).toBeNull();
  });

  it('interleaves and sizes the header', () => {
    expect([...interleave(new Uint8Array([1, 2]), new Uint8Array([3, 4]))]).toEqual([1, 2, 3, 4]);
    expect(wavHeader(100).readUInt32LE(4)).toBe(136);
  });

  it('lists, serves and deletes recordings only under the recordings directory', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'recs-'));
    await mkdir(join(dir, '202612'));
    const file = join(dir, '202612', 'a.wav');
    await writeFile(file, wavHeader(0));
    const id = 'ses_01M8Q00000000000000000000A';
    let path: string | null = file;
    const pool = { query: vi.fn(async (sql: string) => {
      if (sql.startsWith('SELECT recording_path')) return { rows: [{ p: path }] };
      if (sql.startsWith('UPDATE')) { path = null; return { rowCount: 1, rows: [] }; }
      return { rows: [{ id, kind: 'platform_out', bytes: '44', startedAt: '1', answeredAt: null, endedAt: null }] };
    }) };
    const app = Fastify();
    registerRecordingRoutes(app, { authenticate: async t => t === 'ok' ? 'a' : null, pool: pool as never, dir });
    const auth = { authorization: 'Bearer ok' };
    expect((await app.inject({ method: 'GET', url: '/api/recordings' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/recordings', headers: auth })).json().data[0].durationSec).toBe(0);
    const audio = await app.inject({ method: 'GET', url: '/api/recordings/' + id + '/audio', headers: auth });
    expect(audio.statusCode).toBe(200);
    expect(audio.headers['content-type']).toBe('audio/wav');
    expect((await app.inject({ method: 'POST', url: '/api/recordings/delete', headers: auth, payload: { ids: [id] } })).json().data.deleted).toBe(1);
    await expect(readFile(file)).rejects.toThrow();
    path = '/etc/passwd';
    expect((await app.inject({ method: 'GET', url: '/api/recordings/' + id + '/audio', headers: auth })).statusCode).toBe(404);
  }, 30000);
});
