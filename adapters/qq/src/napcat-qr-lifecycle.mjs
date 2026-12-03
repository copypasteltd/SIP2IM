import { performance } from 'node:perf_hooks';

export const QR_RECOVERY_TIMEOUT_MS = 45_000;
const inFlight = new Map();
const failure = (code = 'QQ_RECOVERY_FAILED') => Object.assign(new Error(code), { code });
const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const hasExtensions = s => ['loginPhase', 'coreReady', 'qrLoginAccepted'].some(key => Object.hasOwn(s, key));

function validateStatus(s) {
  if (!s || typeof s.isLogin !== 'boolean' || typeof s.isOffline !== 'boolean' || (s.isLogin && s.isOffline) ||
      typeof s.qrcodeurl !== 'string' || typeof s.loginError !== 'string') throw failure();
  for (const key of ['coreReady', 'qrLoginAccepted']) if (Object.hasOwn(s, key) && typeof s[key] !== 'boolean') throw failure();
  if (Object.hasOwn(s, 'loginPhase') && typeof s.loginPhase !== 'string') throw failure();
  return s;
}

function waitingForQR(s) {
  if (s.isLogin || s.loginError.trim()) return false;
  if (hasExtensions(s)) return !s.isOffline && s.loginPhase === 'waiting_qrcode' && s.coreReady === false && s.qrLoginAccepted === false;
  // Old WebUI versions must provide explicit offline evidence; false/false remains unknown.
  return s.isOffline === true;
}

/** One public reset OR refresh, followed only by bounded read-only observations. */
export async function prepareQRCodeRecovery({ client, isCurrent, onProgress = () => {}, now = () => performance.now(),
  sleep = defaultSleep, timeoutMs = QR_RECOVERY_TIMEOUT_MS, scope = client } = {}) {
  if (!client || typeof client.getLoginStatus !== 'function' || typeof client.refreshQRCode !== 'function' ||
      typeof client.resetSession !== 'function' || typeof isCurrent !== 'function' || typeof onProgress !== 'function' ||
      typeof now !== 'function' || typeof sleep !== 'function' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > QR_RECOVERY_TIMEOUT_MS) throw new TypeError('invalid recovery dependency');
  if (inFlight.has(scope)) throw failure();
  const slot = {}; inFlight.set(scope, slot);
  const deadline = now() + timeoutMs, abort = new AbortController();
  let pending = 0, finished = false, stopReason;
  const release = () => { if (finished && pending === 0 && inFlight.get(scope) === slot) inFlight.delete(scope); };
  let rejectStopped;
  const stopped = new Promise((_, reject) => { rejectStopped = reject; });
  // Observe cancellation even if a transport ignores its abort signal. Its slot remains held until settlement.
  stopped.catch(() => {});
  const stop = code => {
    if (!stopReason) { stopReason = failure(code); abort.abort(); rejectStopped(stopReason); }
    return stopReason;
  };
  const guard = () => {
    if (stopReason) throw stopReason;
    if (!isCurrent()) throw stop('QQ_RECOVERY_FAILED');
    if (now() >= deadline) throw stop('QQ_RECOVERY_TIMEOUT');
  };
  const timer = setTimeout(() => stop('QQ_RECOVERY_TIMEOUT'), timeoutMs);
  const watcher = setInterval(() => { try { guard(); } catch { /* The awaited race observes the fixed error. */ } }, 100);
  const call = async fn => {
    guard(); pending++;
    const work = Promise.resolve().then(() => { guard(); return fn({ isCurrent: () => !stopReason && isCurrent() && now() < deadline, signal: abort.signal }); });
    const tracked = work.then(value => { pending--; release(); return value; }, error => { pending--; release(); throw error; });
    const result = await Promise.race([tracked, stopped]);
    guard(); return result;
  };
  const pause = async () => { guard(); await Promise.race([sleep(Math.min(500, deadline - now())), stopped]); guard(); };
  const progress = value => { guard(); onProgress(value); guard(); };
  try {
    let previous = validateStatus(await call(options => client.getLoginStatus(options)));
    const oldQRCode = previous.qrcodeurl;
    const resetPerformed = previous.isLogin || previous.loginPhase === 'reconnecting';
    if (resetPerformed) {
      progress('QQ_SESSION_RESETTING');
      await call(options => client.resetSession(options));
    } else {
      if (!previous.isOffline && previous.loginPhase !== 'waiting_qrcode') throw failure();
      progress('QQ_QR_PREPARING');
      // Neither null ACK nor a QR returned directly by refresh proves a fresh logged-out state.
      await call(options => client.refreshQRCode(options));
    }
    if (resetPerformed) progress('QQ_QR_PREPARING');
    for (;;) {
      try {
        previous = validateStatus(await call(options => client.getLoginStatus(options)));
      } catch (error) {
        guard();
        // Worker shutdown can interrupt reads. Never retry the mutating request.
        if (!['TRANSPORT_ERROR', 'HTTP_ERROR'].includes(error?.code)) throw error;
        await pause(); continue;
      }
      if (waitingForQR(previous) && previous.qrcodeurl && previous.qrcodeurl !== oldQRCode) {
        guard(); return { qrcode: previous.qrcodeurl, loggedOut: true, resetPerformed };
      }
      await pause();
    }
  } catch (error) {
    if (stopReason?.code === 'QQ_RECOVERY_TIMEOUT' || now() >= deadline) throw failure('QQ_RECOVERY_TIMEOUT');
    throw failure();
  } finally {
    clearTimeout(timer); clearInterval(watcher); finished = true; release();
  }
}
