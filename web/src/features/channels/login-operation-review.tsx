import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { request } from '../../api/client';
import { activeSession, useSession } from '../../stores/session';
import { useConnection } from '../../realtime/use-admin-socket';
import { parseLoginStep, useLoginSteps, type Platform } from '../../realtime/login-steps';
import { matchesRecovery, parseOperationStatus, type LoginOperationStatus, type TerminalOperation } from './login-operation';

type Review = { status: LoginOperationStatus; version: number };
type Attempt = { controller: AbortController; timer?: ReturnType<typeof setTimeout> };
export function useLoginOperationReview(platform: Platform) {
  const session = useSession(s => s.session), sessionVersion = useSession(s => s.version);
  const connected = useConnection(s => s.state === 'connected'), epoch = useConnection(s => s.connectedEpoch);
  const [review, setReview] = useState<Review>();
  const [busy, setBusy] = useState(false), [blocked, setBlocked] = useState(false);
  const [notice, setNotice] = useState<'readFailed' | 'releaseUnknown' | 'released' | 'stepFailed'>();
  const [confirmed, setConfirmed] = useState(false);
  const attempt = useRef<Attempt | undefined>(undefined);
  const releaseAttempt = useRef<TerminalOperation | undefined>(undefined);
  const unknownSeen = useRef(false);
  const path = '/api/channels/' + platform + '/login/';
  const cancel = () => { const old = attempt.current; attempt.current = undefined; if (old) { clearTimeout(old.timer); old.controller.abort(); } };
  useEffect(() => {
    setReview(undefined); setBusy(false); setConfirmed(false); setNotice(undefined);
    return cancel;
  }, [session, sessionVersion, epoch, connected, platform]);
  useEffect(() => { releaseAttempt.current = undefined; unknownSeen.current = false; setBlocked(false); }, [session, sessionVersion, platform]);
  const currentVersion = useLoginSteps(s => s.versions[platform]);
  const available = !!session && connected;
  const terminal = review?.status.status === 'terminal' ? review.status : undefined;
  const canRelease = available && !busy && !releaseAttempt.current && !!terminal && review?.version === currentVersion && confirmed;

  async function run(release = false) {
    const owner = activeSession();
    if (!available || owner !== session || useSession.getState().version !== sessionVersion || useConnection.getState().state !== 'connected' ||
        useConnection.getState().connectedEpoch !== epoch || attempt.current || (release && !canRelease)) return;
    const expected = useLoginSteps.getState().versions[platform];
    if (release && review?.version !== expected) return;
    const controller = new AbortController(), own = { controller } as Attempt;
    let released = false;
    attempt.current = own; setBusy(true); setNotice(undefined); setConfirmed(false);
    const owns = () => attempt.current === own && !controller.signal.aborted && activeSession() === owner &&
      useSession.getState().version === sessionVersion && useConnection.getState().state === 'connected' && useConnection.getState().connectedEpoch === epoch;
    const unchanged = () => owns() && useLoginSteps.getState().versions[platform] === expected;
    own.timer = setTimeout(() => {
      if (!owns()) return;
      setNotice(released ? 'stepFailed' : releaseAttempt.current ? 'releaseUnknown' : 'readFailed'); cancel(); setBusy(false);
    }, 10_000);
    try {
      if (release && terminal) {
        // Capture the reviewed identity before the write. A lost reply is resolved by this exact audit only.
        releaseAttempt.current = terminal; setBlocked(true);
        await request(path + 'operation/release', { method: 'POST', body: { operationId: terminal.operationId, outcome: terminal.outcome }, signal: controller.signal });
      }
      const releasing = releaseAttempt.current;
      if (releasing) {
        const result = await request<unknown>(path + 'operation/recovery/' + encodeURIComponent(releasing.operationId), { signal: controller.signal, cache: 'no-store' });
        if (!unchanged()) return;
        if (!matchesRecovery(result.data, platform, releasing)) { setNotice('releaseUnknown'); return; }
        if (!useLoginSteps.getState().reconciled(platform, expected)) return;
        released = true; releaseAttempt.current = undefined; unknownSeen.current = false; setReview(undefined); setBlocked(false); setNotice('released');
        const clearedVersion = useLoginSteps.getState().versions[platform];
        useLoginSteps.getState().restoreStep(platform, clearedVersion, null);
        const restoredVersion = useLoginSteps.getState().versions[platform];
        try {
          const result = await request<unknown>(path + 'step', { signal: controller.signal, cache: 'no-store' });
          if (!owns()) return;
          const step = result.data === null ? null : parseLoginStep(result.data);
          if (step === undefined) { setNotice('stepFailed'); return; }
          useLoginSteps.getState().restoreStep(platform, restoredVersion, step);
        } catch { if (owns()) setNotice('stepFailed'); }
        return;
      }
      const result = await request<unknown>(path + 'operation', { signal: controller.signal, cache: 'no-store' });
      if (!unchanged()) return;
      const status = parseOperationStatus(result.data);
      if (!status) { setNotice('readFailed'); return; }
      setReview({ status, version: expected });
      // An idle read is not proof that an earlier unknown command did not execute.
      if (status.status === 'unknown') unknownSeen.current = true;
      setBlocked(status.status !== 'idle' || unknownSeen.current);
    } catch { if (owns()) setNotice(releaseAttempt.current ? 'releaseUnknown' : 'readFailed'); }
    finally { if (attempt.current === own) { clearTimeout(own.timer); attempt.current = undefined; setBusy(false); } }
  }
  return { review, busy, blocked, notice, confirmed, setConfirmed, available, canRelease, read: () => run(), release: () => run(true) };
}

export function LoginOperationReview({ value, disabled }: { value: ReturnType<typeof useLoginOperationReview>; disabled: boolean }) {
  const { t } = useTranslation(), status = value.review?.status;
  return <div>
    <button type="button" className="secondary" disabled={disabled || !value.available || value.busy} onClick={() => { void value.read(); }}>{t('channelAction.operation.read')}</button>
    {value.busy && <p role="status">{t('channelAction.operation.reading')}</p>}
    {status && <p role="status">{t('channelAction.operation.' + status.status)}{status.operationId && <> <code>{status.operationId}</code></>}</p>}
    {status?.status === 'terminal' && <>
      <p>{t('channelAction.operation.outcome.' + status.outcome)}</p>
      <p>{t('channelAction.operation.releaseHelp')}</p>
      <label className="field"><input type="checkbox" checked={value.confirmed} disabled={disabled || value.busy} onChange={event => value.setConfirmed(event.target.checked)}/>{t('channelAction.operation.confirm')}</label>
      <button type="button" className="secondary" disabled={disabled || !value.canRelease} onClick={() => { void value.release(); }}>{t('channelAction.operation.release')}</button>
    </>}
    {value.notice && <p role={value.notice === 'released' ? 'status' : 'alert'}>{t('channelAction.operation.' + value.notice)}</p>}
  </div>;
}
