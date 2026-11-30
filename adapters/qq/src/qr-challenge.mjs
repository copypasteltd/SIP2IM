// Standalone conversion boundary for NapCat b253fd82: qrcode is QR content,
// not an image URL. This does not provide transport, login, logging or IPC.
import QRCode from 'qrcode';
export const MAX_QR_PAYLOAD_BYTES = 2048;
export const MAX_QR_PNG_BYTES = 256 * 1024;
export const MAX_QR_SIZE = 1024;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export class QrChallengeError extends Error {
  constructor(code) { super(code); this.name = 'QrChallengeError'; this.code = code; }
}

// Require at least two pixels per module including the four-module quiet zone.
async function defaultEncoder(payload, { size }) {
  const qr = QRCode.create(payload, { errorCorrectionLevel: 'M' });
  if (size < (qr.modules.size + 8) * 2) throw new QrChallengeError('INVALID_SIZE');
  return QRCode.toBuffer(payload, { type: 'png', width: size, margin: 4, errorCorrectionLevel: 'M' });
}

// encoder(payload, { size }) must return PNG bytes (Uint8Array or Buffer),
// synchronously or asynchronously. It is trusted to encode the exact payload.
// The result is the bare base64 value for IPC's qrPngBase64, not a data URL.
export async function qrChallengeToPngBase64(qrcode, { encoder = defaultEncoder, size = 256 } = {}) {
  if (typeof qrcode !== 'string' || !qrcode.length || Buffer.byteLength(qrcode, 'utf8') > MAX_QR_PAYLOAD_BYTES) {
    throw new QrChallengeError('INVALID_PAYLOAD');
  }
  if (!Number.isInteger(size) || size < 1 || size > MAX_QR_SIZE) throw new QrChallengeError('INVALID_SIZE');
  if (typeof encoder !== 'function') throw new QrChallengeError('INVALID_ENCODER');
  let png;
  try { png = await encoder(qrcode, { size }); }
  catch (error) {
    if (encoder === defaultEncoder && error instanceof QrChallengeError && error.code === 'INVALID_SIZE') throw error;
    throw new QrChallengeError('ENCODER_FAILED');
  }
  if (!(png instanceof Uint8Array) || png.byteLength < 33 || png.byteLength > MAX_QR_PNG_BYTES) {
    throw new QrChallengeError('INVALID_PNG');
  }
  // Honor typed-array offsets and copy to prevent later mutation of encoder output.
  const bytes = Buffer.from(png);
  if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE) || bytes.readUInt32BE(8) !== 13 ||
      bytes.toString('ascii', 12, 16) !== 'IHDR' ||
      bytes.readUInt32BE(16) !== size || bytes.readUInt32BE(20) !== size) {
    throw new QrChallengeError('INVALID_PNG');
  }
  return bytes.toString('base64');
}
