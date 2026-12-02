// QQ business evidence only. No upstream error text, headers, tokens or payloads escape this module.
import { performance } from 'node:perf_hooks';

export const SEND_DEADLINE_MS = 7_000;
export const PROBE_DEADLINE_MS = 3_000;
export const MAX_RESPONSE_BYTES = 65_536;
const MAX_DEPTH = 16;
const MAX_VALUES = 4_096;
const MAX_STRING = 8_192;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const safeCode = value => Number.isSafeInteger(value) && value >= -2_147_483_648 && value <= 2_147_483_647 ? value : undefined;
const safeHttp = value => Number.isInteger(value) && value >= 100 && value <= 599 ? value : undefined;
const validMessageId = value => typeof value === 'number' ? Number.isSafeInteger(value) && value !== 0 :
  typeof value === 'string' && /^-?[1-9][0-9]{0,19}$/.test(value);

export function localResult(reason = 'ADAPTER_UNAVAILABLE', errorClass = 'unknown') {
  return { outcome: 'suppressed', dispatch: 'none', stage: 'local_admission', errorClass, reason };
}
export function unknownResult(errorClass = 'unknown', reason = 'UNKNOWN_RESULT', stage = 'onebot', codes = {}) {
  return { outcome: 'unknown', dispatch: 'maybe', stage, errorClass, reason, ...codes };
}

/** Validate before JSON.parse: bounded nesting/value count and no duplicate object keys. */
export function parseBoundedJson(text, maxBytes = MAX_RESPONSE_BYTES) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > maxBytes) throw Error('PROTOCOL_ERROR');
  let i = 0, values = 0;
  const whitespace = () => { while (/[ \t\r\n]/.test(text[i] ?? '') && i < text.length) i++; };
  const string = () => {
    const start = i++;
    while (i < text.length) {
      const c = text.charCodeAt(i++);
      if (c === 34) { const s = JSON.parse(text.slice(start, i)); if (s.length > MAX_STRING) throw Error('PROTOCOL_ERROR'); return s; }
      if (c < 32) throw Error('PROTOCOL_ERROR');
      if (c === 92) i++;
    }
    throw Error('PROTOCOL_ERROR');
  };
  const value = depth => {
    if (depth > MAX_DEPTH || ++values > MAX_VALUES) throw Error('PROTOCOL_ERROR');
    whitespace();
    if (text[i] === '"') { string(); return; }
    if (text[i] === '{' || text[i] === '[') {
      const map = text[i++] === '{', close = map ? '}' : ']', keys = new Set();
      whitespace(); if (text[i] === close) { i++; return; }
      for (;;) {
        if (map) { if (text[i] !== '"') throw Error('PROTOCOL_ERROR'); const key = string(); if (keys.has(key)) throw Error('PROTOCOL_ERROR'); keys.add(key); whitespace(); if (text[i++] !== ':') throw Error('PROTOCOL_ERROR'); }
        value(depth + 1); whitespace();
        if (text[i] === close) { i++; return; }
        if (text[i++] !== ',') throw Error('PROTOCOL_ERROR'); whitespace();
      }
    }
    const start = i; while (i < text.length && !/[\s,}\]]/.test(text[i])) i++;
    if (i === start) throw Error('PROTOCOL_ERROR');
    JSON.parse(text.slice(start, i));
  };
  value(0); whitespace(); if (i !== text.length) throw Error('PROTOCOL_ERROR');
  return JSON.parse(text);
}

/** Read only a bounded native response stream. Never fall back to unbounded response.json/text. */
export async function readBoundedJson(response) {
  const length = response?.headers?.get?.('content-length');
  if (length !== null && length !== undefined && (!/^[0-9]+$/.test(length) || Number(length) > MAX_RESPONSE_BYTES)) throw Error('PROTOCOL_ERROR');
  const reader = response?.body?.getReader?.();
  if (!reader) throw Error('PROTOCOL_ERROR');
  const chunks = []; let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      if (!(value instanceof Uint8Array) || (size += value.byteLength) > MAX_RESPONSE_BYTES) throw Error('PROTOCOL_ERROR');
      chunks.push(Buffer.from(value));
    }
    return parseBoundedJson(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)));
  } finally { void reader.cancel().catch(() => {}); reader.releaseLock(); }
}

function eventRet(text) {
  if (typeof text !== 'string' || text.length > MAX_STRING) return null;
  // Only an explicitly named EventRet JSON object is a kernel envelope, never an arbitrary w21 substring.
  const match = /^EventChecker Failed: NTEvent serviceAndMethod:NodeIKernelMsgService\/sendMsg ListenerName:NodeIKernelMsgListener\/onMsgInfoListUpdate EventRet:\s*(\{[\s\S]*\})\s*$/.exec(text);
  if (!match) return null;
  try {
    const value = parseBoundedJson(match[1], MAX_STRING);
    if (!object(value) || safeCode(value.result) === undefined) return null;
    const message = value.errMsg;
    if (typeof message !== 'string' || message.length > 512) return null;
    return { result: value.result, auth: value.result === -10003 && message === '身份验证失败，请你重新登录。(w21)' };
  } catch { return null; }
}

/** Pure, conservative OneBot send classification. Accepted means upstream acceptance, NEVER delivery. */
export function normalizeOneBotResponse(httpStatus, body) {
  const codes = {}; const http = safeHttp(httpStatus); if (http !== undefined) codes.httpStatus = http;
  if (http === 401 || http === 403) return { outcome: 'rejected', dispatch: 'none', stage: 'http', errorClass: 'api_credentials', reason: 'API_CREDENTIALS', ...codes };
  if (http === undefined || http < 200 || http >= 300) return unknownResult('transport', 'TRANSPORT_ERROR', 'http', codes);
  if (!object(body) || safeCode(body.retcode) === undefined || !['ok', 'failed'].includes(body.status)) return unknownResult('protocol', 'PROTOCOL_ERROR', 'onebot', codes);
  codes.retcode = body.retcode;
  if (body.status === 'ok' && body.retcode === 0) {
    if ([body.message,body.wording].some(value=>value!==undefined && value!==null && value!=='')) return unknownResult('protocol','PROTOCOL_ERROR','onebot',codes);
    if (!object(body.data) || !validMessageId(body.data.message_id)) return unknownResult('protocol', 'PROTOCOL_ERROR', 'onebot', codes);
    return { outcome: 'accepted', dispatch: 'accepted', stage: 'upstream_acceptance', errorClass: 'none', reason: 'UPSTREAM_ACCEPTED', upstreamMessageId: String(body.data.message_id), ...codes };
  }
  if (body.status !== 'failed' || body.retcode === 0) return unknownResult('protocol', 'PROTOCOL_ERROR', 'onebot', codes);
  const texts = [body.message, body.wording].filter(value => value !== undefined && value !== '');
  if (texts.some(value => typeof value !== 'string') || new Set(texts.map(value => value.trim())).size > 1) return unknownResult('protocol', 'PROTOCOL_ERROR', 'onebot', codes);
  const kernels = texts.map(eventRet).filter(Boolean);
  if (kernels.length && kernels.every(k => k.result === kernels[0].result && k.auth === kernels[0].auth)) {
    codes.kernelResult = kernels[0].result;
    if (kernels[0].auth) return { outcome: 'rejected', dispatch: 'none', stage: 'kernel_response', errorClass: 'auth_required', reason: 'QQ_AUTH_REQUIRED', ...codes };
  }
  return unknownResult('unknown', 'UNKNOWN_RESULT', 'onebot', codes);
}

/** A total deadline includes fetch and body consumption; abort never implies a cancelled QQ send.
 * settled tracks actual work even when a nonconforming transport ignores AbortSignal.
 */
export function startJsonRequest({ fetchImpl, url, init, timeoutMs = SEND_DEADLINE_MS, now = () => performance.now() }) {
  const controller = new AbortController(), deadline = now() + timeoutMs;
  let timer;
  const work = (async () => {
    try {
      const response = await fetchImpl(url, { ...init, signal: controller.signal });
      if (now() >= deadline || controller.signal.aborted) return { errorClass: 'transport', reason: 'DEADLINE_EXCEEDED' };
      const httpStatus = safeHttp(response?.status);
      if (httpStatus === 401 || httpStatus === 403) { void response.body?.cancel?.().catch(() => {}); return { httpStatus, body: null }; }
      let body;
      try { body = await readBoundedJson(response); }
      catch { void response.body?.cancel?.().catch(() => {}); return { httpStatus, errorClass: 'protocol', reason: 'PROTOCOL_ERROR' }; }
      if (now() >= deadline || controller.signal.aborted) return { httpStatus, errorClass: 'transport', reason: 'DEADLINE_EXCEEDED' };
      return { httpStatus, body };
    } catch { return { errorClass: 'transport', reason: controller.signal.aborted ? 'DEADLINE_EXCEEDED' : 'TRANSPORT_ERROR' }; }
  })();
  const timeout = new Promise(resolve => {
    const check = () => {
      const remaining = deadline - now();
      if (remaining > 0) { timer = setTimeout(check, Math.ceil(remaining)); return; }
      controller.abort(); resolve({ errorClass: 'transport', reason: 'DEADLINE_EXCEEDED' });
    };
    timer = setTimeout(check, Math.ceil(timeoutMs));
  });
  return { result: Promise.race([work, timeout]).finally(() => clearTimeout(timer)), settled: work, abort: () => controller.abort() };
}
