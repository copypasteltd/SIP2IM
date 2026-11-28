import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ApiError, request } from '../../api/client';
import type { Channel } from '../../api/management';
import { useConnection } from '../../realtime/use-admin-socket';
import { useSession, type Session } from '../../stores/session';

type Platform = Channel['platform'];
type Issue = { kind: 'closed' | 'ready' | 'pending' | 'unavailable' | 'rejected' | 'unknown' | 'expired' }
  | { kind: 'issued'; code: string; expiresAt: number };
type Attempt = { controller: AbortController; timer?: ReturnType<typeof setTimeout> };
const availabilityKey = (platform: Platform, version: number) => ['channels', 'pairing-availability', platform, version] as const;
const issueTimeoutMs = 15_000;

export function PairingCode({ platform }: { platform: Platform }) {
  const { t } = useTranslation();
  const owner = useSession(state => state.session);
  const version = useSession(state => state.version);
  const connected = useConnection(state => state.state === 'connected');
  if (!owner || !connected) return <>
    <button type="button" className="secondary" disabled>{t('pairingCode.title')}</button>
    <p role="status">{t('pairingCode.connectionRequired')}</p>
  </>;
  return <PairingCodeControl key={platform + ':' + version} platform={platform} owner={owner} version={version}/>;
}

function PairingCodeControl({ platform, owner, version }: { platform: Platform; owner: Session; version: number }) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const panelId = useId();
  const opener = useRef<HTMLButtonElement>(null);
  const attempt = useRef<Attempt | undefined>(undefined);
  const [issue, setIssue] = useState<Issue>({ kind: 'closed' });
  const [copyState, setCopyState] = useState<'copied' | 'failed'>();
  const key = availabilityKey(platform, version);
  const path = '/api/channels/' + platform;

  function ownsSession() {
    const current = useSession.getState();
    return current.version === version && current.session === owner && owner.expiresAt > Date.now() &&
      useConnection.getState().state === 'connected';
  }

  const availability = useQuery({
    queryKey: key, staleTime: 0, retry: false, networkMode: 'always',
    queryFn: async ({ signal }) => {
      if (!ownsSession()) throw new ApiError('SESSION_CHANGED', 401);
      const { data } = await request<unknown>(path + '/pairing-availability', { signal, cache: 'no-store' });
      if (!data || typeof data !== 'object' || !('available' in data) || typeof data.available !== 'boolean') {
        throw new ApiError('INVALID_RESPONSE', 200);
      }
      return data.available;
    },
  });
  const available = availability.isSuccess && !availability.isFetching && availability.data === true;
  const open = issue.kind !== 'closed';
  const code = issue.kind === 'issued' && issue.expiresAt > Date.now() ? issue : null;

  const retire = useCallback(() => {
    const current = attempt.current;
    attempt.current = undefined;
    if (!current) return;
    clearTimeout(current.timer);
    current.controller.abort();
  }, []);

  useEffect(() => {
    const unsubscribe = useConnection.subscribe((next, previous) => {
      if (previous.state !== 'connected' || next.state === 'connected') return;
      retire();
      setIssue({ kind: 'closed' });
      setCopyState(undefined);
      const filter = { queryKey: availabilityKey(platform, version), exact: true };
      void client.cancelQueries(filter);
      void client.invalidateQueries({ ...filter, refetchType: 'none' });
    });
    return () => { unsubscribe(); retire(); };
  }, [client, platform, retire, version]);

  useEffect(() => {
    if (issue.kind !== 'issued') return;
    const expiresAt = issue.expiresAt;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function checkExpiry() {
      clearTimeout(timer);
      const remaining = expiresAt - Date.now();
      if (remaining > 0) timer = setTimeout(checkExpiry, Math.min(remaining, 2_147_483_647));
      else setIssue(current => current === issue ? { kind: 'expired' } : current);
    }
    checkExpiry();
    document.addEventListener('visibilitychange', checkExpiry);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', checkExpiry); };
  }, [issue]);

  function canIssue() {
    const current = client.getQueryState<boolean>(key);
    return ownsSession() && current?.status === 'success' && current.data === true &&
      !current.isInvalidated && current.fetchStatus === 'idle';
  }

  function close() {
    retire();
    setIssue({ kind: 'closed' });
    setCopyState(undefined);
    opener.current?.focus();
  }

  async function generate() {
    if (issue.kind !== 'ready' || attempt.current || !canIssue()) return;
    const controller = new AbortController();
    const current: Attempt = { controller };
    const deadline = performance.now() + issueTimeoutMs;
    const ownsAttempt = () => attempt.current === current && !controller.signal.aborted && ownsSession();
    const settle = (result: Issue) => {
      if (!ownsAttempt()) return;
      clearTimeout(current.timer);
      setIssue(performance.now() < deadline ? result : { kind: 'unknown' });
    };
    // The attempt is latched until the panel closes, including after a failure.
    attempt.current = current;
    current.timer = setTimeout(() => {
      if (ownsAttempt()) setIssue({ kind: 'unknown' });
      controller.abort();
    }, issueTimeoutMs);
    setIssue({ kind: 'pending' });
    try {
      const { data } = await request<unknown>(path + '/pairing-code', { method: 'POST', signal: controller.signal, cache: 'no-store' });
      if (!data || typeof data !== 'object' || !('code' in data) || typeof data.code !== 'string' || !data.code.trim() ||
          !('expiresAt' in data) || typeof data.expiresAt !== 'number' || !Number.isSafeInteger(data.expiresAt) ||
          data.expiresAt < 0 || data.expiresAt > 8.64e15) {
        settle({ kind: 'unknown' });
      } else if (data.expiresAt <= Date.now()) {
        settle({ kind: 'expired' });
      } else {
        settle({ kind: 'issued', code: data.code, expiresAt: data.expiresAt });
      }
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === 'CAPABILITY_UNSUPPORTED' && cause.status === 409) {
        settle({ kind: 'unavailable' });
      } else if (cause instanceof ApiError && cause.code === 'BAD_REQUEST' && cause.status === 400) {
        settle({ kind: 'rejected' });
      } else {
        settle({ kind: 'unknown' });
      }
    }
  }

  async function copy() {
    const current = attempt.current;
    if (!code || !current || code.expiresAt <= Date.now() || !ownsSession()) return;
    setCopyState(undefined);
    const report = (state: 'copied' | 'failed') => {
      if (attempt.current === current && ownsSession() && code.expiresAt > Date.now()) setCopyState(state);
    };
    try {
      await navigator.clipboard.writeText(code.code);
      report('copied');
    } catch { report('failed'); }
  }

  return <>
    <button type="button" ref={opener} className="secondary" disabled={!open && !available}
      aria-expanded={open} aria-controls={open ? panelId : undefined}
      onClick={() => { if (open) close(); else if (canIssue()) setIssue({ kind: 'ready' }); }}>{t('pairingCode.title')}</button>
    {availability.isFetching ? <p role="status">{t('pairingCode.checking')}</p> : availability.isError ? <>
      <p role="status">{t('pairingCode.checkFailed')}</p>
      <button type="button" className="secondary" onClick={() => { if (ownsSession()) void availability.refetch(); }}>{t('pairingCode.checkAgain')}</button>
    </> : availability.isSuccess && !availability.data && <p role="status">{t('pairingCode.unavailable')}</p>}
    {open && <section id={panelId} className="panel" aria-labelledby={panelId + '-title'}>
      <h3 id={panelId + '-title'}>{t('pairingCode.title')}</h3>
      <p>{t('pairingCode.help')}</p>
      {issue.kind === 'pending' && <p role="status">{t('pairingCode.generating')}</p>}
      {issue.kind === 'unavailable' && <p role="alert" className="form-error">{t('pairingCode.issueUnavailable')}</p>}
      {issue.kind === 'rejected' && <p role="alert" className="form-error">{t('pairingCode.rejected')}</p>}
      {issue.kind === 'unknown' && <p role="alert" className="form-error">{t('pairingCode.unknown')}</p>}
      {(issue.kind === 'expired' || (issue.kind === 'issued' && !code)) && <p role="status">{t('pairingCode.expired')}</p>}
      {code && <>
        <p className="binding-code mono"><code>{code.code}</code></p>
        <p>{t('action.expires')}: <time dateTime={new Date(code.expiresAt).toISOString()}>{new Intl.DateTimeFormat(i18n.language, {
          dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23',
        }).format(code.expiresAt)}</time></p>
      </>}
      <div className="action-row">
        {(issue.kind === 'ready' || issue.kind === 'pending') && <button type="button" className="secondary"
          disabled={issue.kind === 'pending' || !available} onClick={() => { void generate(); }}>{t('channelAction.pair')}</button>}
        {code && <button type="button" className="secondary" onClick={() => { void copy(); }}>{t('countdown.copy')}</button>}
        <button type="button" className="secondary" onClick={close}>{t('action.close')}</button>
      </div>
      {code && copyState === 'copied' && <p role="status">{t('pairingCode.copied')}</p>}
      {code && copyState === 'failed' && <p role="status">{t('pairingCode.copyFailed')}</p>}
    </section>}
  </>;
}
