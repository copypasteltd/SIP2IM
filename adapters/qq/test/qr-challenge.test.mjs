import { test } from 'node:test';
import assert from 'node:assert/strict';
import { qrChallengeToPngBase64, MAX_QR_PAYLOAD_BYTES, MAX_QR_PNG_BYTES, MAX_QR_SIZE } from '../src/qr-challenge.mjs';

// A synthetic 1x1 PNG, not a QR code and not derived from any account.
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a9sAAAAASUVORK5CYII=', 'base64');
const encode = async () => png;
const rejectCode = (promise, code) => assert.rejects(promise, { name: 'QrChallengeError', code, message: code });

test('passes unchanged opaque scan content to encoder and returns bare PNG base64', async () => {
  const payload = 'https://synthetic.invalid/scan?value=中文&x=1';
  let seen;
  const value = await qrChallengeToPngBase64(payload, { size: 1, encoder: (text, options) => { seen = [text, options]; return png; } });
  assert.deepEqual(seen, [payload, { size: 1 }]);
  assert.equal(value, png.toString('base64'));
  assert.match(value, /^[A-Za-z0-9+/]+={0,2}$/);
  assert.deepEqual(Buffer.from(value, 'base64'), png);
});

test('bounds UTF-8 payload before calling encoder without normalizing it', async () => {
  let calls = 0;
  const encoder = () => { calls++; return png; };
  for (const value of ['', null, 123, 'a'.repeat(MAX_QR_PAYLOAD_BYTES + 1), '中'.repeat(Math.floor(MAX_QR_PAYLOAD_BYTES / 3) + 1)]) {
    await rejectCode(qrChallengeToPngBase64(value, { size: 1, encoder }), 'INVALID_PAYLOAD');
  }
  assert.equal(calls, 0);
  await qrChallengeToPngBase64('a'.repeat(MAX_QR_PAYLOAD_BYTES), { size: 1, encoder });
  assert.equal(calls, 1);
});

test('validates size and invalid injection before invocation', async () => {
  for (const size of [0, -1, 1.5, NaN, Infinity, MAX_QR_SIZE + 1, '1', null])
    await rejectCode(qrChallengeToPngBase64('payload', { size, encoder: encode }), 'INVALID_SIZE');
  await rejectCode(qrChallengeToPngBase64('payload', { size: 1, encoder: null }), 'INVALID_ENCODER');
  const header = Buffer.from(png); header.writeUInt32BE(MAX_QR_SIZE, 16); header.writeUInt32BE(MAX_QR_SIZE, 20);
  await qrChallengeToPngBase64('payload', { size: MAX_QR_SIZE, encoder: () => header });
});

test('rejects invalid output, header dimensions and overlarge output', async () => {
  const invalidSignature = Buffer.from(png); invalidSignature[0] = 0;
  const invalidIhdr = Buffer.from(png); invalidIhdr[12] = 0;
  const invalidLength = Buffer.from(png); invalidLength.writeUInt32BE(12, 8);
  for (const result of [null, 'data:image/png;base64,abc', Buffer.alloc(32), invalidSignature, invalidIhdr, invalidLength, Buffer.alloc(MAX_QR_PNG_BYTES + 1)])
    await rejectCode(qrChallengeToPngBase64('payload', { size: 1, encoder: () => result }), 'INVALID_PNG');
  await rejectCode(qrChallengeToPngBase64('payload', { size: 2, encoder: encode }), 'INVALID_PNG');
  const bounded = Buffer.alloc(MAX_QR_PNG_BYTES); png.copy(bounded);
  assert.equal((await qrChallengeToPngBase64('payload', { size: 1, encoder: () => bounded })).length, 4 * Math.ceil(MAX_QR_PNG_BYTES / 3));
  const backing = Buffer.concat([Buffer.alloc(5), png, Buffer.alloc(4)]);
  assert.equal(await qrChallengeToPngBase64('payload', { size: 1, encoder: () => new Uint8Array(backing.buffer, backing.byteOffset + 5, png.length) }), png.toString('base64'));
});

test('default encoder generates bounded PNGs and rejects inadequate size', async () => {
  const a = Buffer.from(await qrChallengeToPngBase64('https://synthetic.invalid/scan?value=123'), 'base64');
  const b = Buffer.from(await qrChallengeToPngBase64('https://synthetic.invalid/scan?value=456', { size: 512 }), 'base64');
  assert.equal(a.readUInt32BE(16), 256);
  assert.equal(a.readUInt32BE(20), 256);
  assert.equal(b.readUInt32BE(16), 512);
  assert.ok(a.length < MAX_QR_PNG_BYTES && b.length < MAX_QR_PNG_BYTES);
  assert.notDeepEqual(a, b);
  await rejectCode(qrChallengeToPngBase64('payload', { size: 1 }), 'INVALID_SIZE');
});

test('masks synchronous and asynchronous encoder errors', async () => {
  for (const encoder of [() => { throw Error('synthetic secret'); }, async () => { throw Error('synthetic secret'); }])
    await rejectCode(qrChallengeToPngBase64('synthetic secret', { size: 1, encoder }), 'ENCODER_FAILED');
});
