import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ApiError, request } from '../../api/client';
import type { Channel } from '../../api/management';
import { businessReasons, projectBusinessHealth } from '../../api/business-health';
import { canReadLoginStep, parseLoginStep, useLoginSteps, type LoginOperation, type LoginStep } from '../../realtime/login-steps';
import { useConnection } from '../../realtime/use-admin-socket';
import { activeSession, useSession } from '../../stores/session';
import { ErrorMessage } from '../../components/ui/error-message';
import { focusChannelLogin, loginButtonTarget, loginFocusEvent, loginTarget } from './login-operation';
import { LoginOperationReview, useLoginOperationReview } from './login-operation-review';

type StepRead = { controller: AbortController; timer?: ReturnType<typeof setTimeout> };
function retireRead(ref: { current: StepRead | undefined }) {
  const attempt = ref.current;
  ref.current = undefined;
  if (!attempt) return;
  clearTimeout(attempt.timer);
  attempt.controller.abort();
}

export function ChannelActions({ channel, reading = false }: { channel: Channel; reading?: boolean }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const platform = channel.platform;
  const path = '/api/channels/' + platform;
  const step = useLoginSteps(s => s.steps[platform]);
  const progress = useLoginSteps(s => s.progress[platform]);
  const connected = useConnection(s => s.state === 'connected');
  const session = useSession(s => s.session);
  const [input, setInput] = useState<{ step: LoginStep; value: string }>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const inFlight = useRef(false);
  const readRef = useRef<StepRead | undefined>(undefined);
  const [readingStep, setReadingStep] = useState(false);
  const [readFailed, setReadFailed] = useState(false);
  const value = input && input.step === step && connected ? input.value : '';
  const login = channel.capabilities?.login === true;
  const reauthenticate = projectBusinessHealth(channel).state === 'reauth_required';
  const phase = progress?.phase;
  const operationReview = useLoginOperationReview(platform);
  const [navigationHelp, setNavigationHelp] = useState(false);
  const operationBusy = operationReview.busy || operationReview.blocked;
  const missedPrompt = phase === 'missed' || (!step && !phase && channel.state === 'login_pending');
  const canRecover = !!session && connected && login && canReadLoginStep(progress) && (Boolean(step) || missedPrompt || phase === 'waiting');
  const startDisabled = pending || reading || readingStep || operationBusy || !session || !login || !connected || Boolean(step) || phase === 'waiting' || phase === 'uncertain' || Boolean(progress?.operation) || (!reauthenticate && !['logged_out', 'error', 'offline'].includes(channel.state));
  // A shown QR code (or a pending login whose code was missed) can always be replaced by a new one.
  const canRefreshQr = login && (step?.step === 'qr' || channel.state === 'login_pending') && !!session && connected &&
    !pending && !readingStep && !operationBusy && !progress?.operation && phase !== 'uncertain';
  useEffect(() => {
    setInput(undefined);
    if (step) { setReadFailed(false); setError(undefined); }
  }, [step, connected, session, platform]);
  useEffect(() => {
    setReadingStep(false); setReadFailed(false);
    const unsubscribe = useConnection.subscribe((next, previous) => {
      if (next.state === previous.state || next.state === 'connected') return;
      retireRead(readRef);
      setInput(undefined); setReadingStep(false); setReadFailed(false);
    });
    return () => { unsubscribe(); retireRead(readRef); };
  }, [session, platform, login]);

  useEffect(() => {
    const showHelp = (event: Event) => { if ((event as CustomEvent).detail === platform) setNavigationHelp(true); };
    const targetHash = '#' + loginTarget(platform);
    const navigate = () => { if (window.location.hash === targetHash) focusChannelLogin(platform); };
    window.addEventListener(loginFocusEvent, showHelp);
    window.addEventListener('hashchange', navigate);
    navigate();
    return () => { window.removeEventListener(loginFocusEvent, showHelp); window.removeEventListener('hashchange', navigate); };
  }, [platform]);

  async function readStep() {
    const owner = activeSession();
    const store = useLoginSteps.getState();
    if (!owner || owner !== session || !canRecover || !login || useConnection.getState().state !== 'connected' ||
        inFlight.current || readRef.current || operationReview.busy || operationReview.blocked || !canReadLoginStep(store.progress[platform])) return;
    const expected = store.versions[platform];
    const controller = new AbortController();
    const attempt: StepRead = { controller };
    readRef.current = attempt;
    const ownsRead = () => readRef.current === attempt && !controller.signal.aborted && activeSession() === owner &&
      useConnection.getState().state === 'connected';
    const unavailable = () => {
      if (ownsRead() && useLoginSteps.getState().restoreStep(platform, expected, null)) setReadFailed(true);
    };
    setInput(undefined); setError(undefined); setReadFailed(false); setReadingStep(true);
    attempt.timer = setTimeout(() => {
      if (readRef.current !== attempt) return;
      unavailable();
      retireRead(readRef);
      setReadingStep(false);
    }, 10_000);
    try {
      const result = await request<unknown>(path + '/login/step', { signal: controller.signal, cache: 'no-store' });
      if (!ownsRead()) return;
      const current = result.data === null ? null : parseLoginStep(result.data);
      if (current === undefined) { unavailable(); return; }
      useLoginSteps.getState().restoreStep(platform, expected, current);
    } catch { unavailable(); }
    finally {
      if (readRef.current === attempt) {
        clearTimeout(attempt.timer);
        readRef.current = undefined;
        setReadingStep(false);
      }
    }
  }

  async function run(kind: 'start' | 'refresh' | 'submit' | 'logout' | 'unpair', submitted?: { step: LoginStep; value: string }) {
    const owner = activeSession();
    if (!owner || owner !== session || inFlight.current || readRef.current || operationReview.busy || operationReview.blocked) return;
    const store = useLoginSteps.getState();
    const currentStep = store.steps[platform];
    const currentProgress = store.progress[platform];
    if (kind !== 'unpair' && (!login || useConnection.getState().state !== 'connected')) return;
    if (kind === 'start' && (startDisabled || currentStep || currentProgress?.operation || currentProgress?.phase === 'uncertain')) return;
    if (kind === 'refresh' && (!canRefreshQr || currentProgress?.operation || currentProgress?.phase === 'uncertain')) return;
    // Refreshing drops the displayed code first; the new one arrives through the normal start handoff.
    if (kind === 'refresh') store.finished(platform);
    if (kind === 'logout' && (currentProgress?.operation || currentProgress?.phase === 'uncertain')) return;
    if (kind === 'submit' && (!submitted || currentStep !== submitted.step || currentProgress !== undefined)) return;
    const version = useSession.getState().version;
    const ownsSession = () => useSession.getState().version === version && activeSession() === owner;
    const operation: LoginOperation | undefined = kind === 'unpair' ? undefined : { kind: kind === 'refresh' ? 'start' : kind };
    if (operation) store.begin(platform, operation);
    inFlight.current = true;
    setPending(true);
    setError(undefined); setReadFailed(false);
    const controller = new AbortController();
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => { deadlineTimer = setTimeout(() => { controller.abort(); reject(new ApiError('TIMEOUT_UNKNOWN', 504)); }, 10_000); });
    try {
      let sending: Promise<unknown>;
      if (kind === 'start' || kind === 'refresh') sending = request(path + '/login', { method: 'POST', signal: controller.signal });
      else if (kind === 'submit' && submitted) sending = request(path + '/login/submit', { method: 'POST', body: { step: submitted.step.step, challengeId: submitted.step.challengeId, value: submitted.value }, signal: controller.signal });
      else if (kind === 'logout') sending = request(path + '/logout', { method: 'POST', signal: controller.signal });
      else sending = request(path + '/paired-user', { method: 'DELETE', signal: controller.signal });
      await Promise.race([sending, deadline]);
      if (!ownsSession()) return;
      if (operation) useLoginSteps.getState().accept(platform, operation);
      void client.invalidateQueries({ queryKey: ['channels'] });
    } catch (cause) {
      if (!ownsSession()) return;
      const uncertain = !(cause instanceof ApiError) || cause.code === 'TIMEOUT_UNKNOWN' || cause.code === 'INVALID_RESPONSE' || cause.status >= 500;
      if (operation) useLoginSteps.getState().reject(platform, operation, uncertain);
      setError(cause);
    } finally {
      clearTimeout(deadlineTimer);
      inFlight.current = false;
      setPending(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (pending || readingStep || operationBusy || !login || !connected || phase || !step || step.step === 'qr' || !value.trim() || value.length > 4096) return;
    setInput(undefined);
    void run('submit', { step, value });
  }

  return <section id={loginTarget(platform)} tabIndex={-1} aria-busy={pending || readingStep || operationReview.busy} aria-label={t('channelAction.loginArea', { name: platform === 'qq' ? 'QQ' : 'Telegram' })}>
    {navigationHelp && <p role="status">{t('channelAction.navigationHelp')}</p>}
    <div className="action-row">
      <button id={loginButtonTarget(platform)} type="button" className="secondary" disabled={startDisabled} onClick={() => { void run('start'); }}>{t(reauthenticate ? 'businessHealth.action.reauthenticate' : 'channelAction.login')}</button>
      {(step?.step === 'qr' || channel.state === 'login_pending') && <button type="button" className="secondary" disabled={!canRefreshQr} onClick={() => { void run('refresh'); }}>{t('channelAction.refreshQr')}</button>}
      <button type="button" className="secondary danger" disabled={!session || pending || readingStep || operationBusy || !login || !connected || Boolean(progress?.operation) || phase === 'uncertain'} onClick={() => { if (window.confirm(t('channelAction.confirmLogout'))) void run('logout'); }}>{t('channelAction.logout')}</button>
      {channel.pairedUser && <button type="button" className="secondary danger" disabled={pending} onClick={() => { if (window.confirm(t('channelAction.confirmUnpair'))) void run('unpair'); }}>{t('channelAction.unpair')}</button>}
      <button type="button" className="secondary danger" disabled>{t(channel.voiceVerified ? 'channelAction.unverify' : 'channelAction.verify')}</button>
    </div>
    {login && <LoginOperationReview value={operationReview} disabled={pending || readingStep}/>}
    {pending && <p role="status">{t('channelAction.sending')}</p>}
    {!login && <p>{t('channelAction.loginUnavailable')}</p>}
    {login && !connected && <p role="status">{t('channelAction.socketRequired')}</p>}
    <p>{t('channelAction.voiceUnavailable')}</p>
    {phase === 'uncertain' ? <p role="alert" className="form-error">{t('channelAction.submitUnknown')}</p> : error instanceof ApiError && businessReasons.includes(error.code as typeof businessReasons[number]) ? <p role="alert" className="form-error">{t('businessHealth.reason.' + error.code)}</p> : <ErrorMessage error={error}/>}
    {reauthenticate && (phase === 'waiting' || phase === 'uncertain') && <p role="status">{t('businessHealth.reason.RECOVERY_UNCONFIRMED')}</p>}
    {missedPrompt && <p role="status">{t('channelAction.loginRecovery')}</p>}
    {phase === 'waiting' && <p role="status">{t('channelAction.waitingStep')}</p>}
    {canRecover && <button type="button" className="secondary" disabled={pending || readingStep || operationBusy} onClick={() => { void readStep(); }}>{t('channelAction.readStep')}</button>}
    {readingStep && <p role="status">{t('channelAction.readingStep')}</p>}
    {readFailed && <p role="alert">{t('channelAction.readStepFailed')}</p>}
    {login && connected && step && <section>
      <h3>{t('channelAction.step.' + step.step)}</h3>
      {step.hint && <p role="status">{['QQ_SESSION_STILL_ONLINE','QQ_SESSION_RECONNECTING'].includes(step.hint) ? t('channelAction.loginHint.' + step.hint) : businessReasons.includes(step.hint as typeof businessReasons[number]) ? t('businessHealth.reason.' + step.hint) : step.hint}</p>}
      {step.step === 'qr' && !phase && (!step.qrPngBase64 || !/^[A-Za-z0-9+/=]+$/.test(step.qrPngBase64)) && <p role="status">{t('channelAction.qrUnavailable')}</p>}
      {step.step === 'qr' && !phase && step.qrPngBase64 && /^[A-Za-z0-9+/=]+$/.test(step.qrPngBase64) && <><img alt={t('channelAction.qr')} src={'data:image/png;base64,' + step.qrPngBase64}/><p>{t('channelAction.qrHint')}</p></>}
      {step.step !== 'qr' && <form onSubmit={submit}>
        <label className="field">{t('channelAction.step.' + step.step)}<input required type={step.step === 'password' ? 'password' : 'text'} value={value} maxLength={4096} disabled={pending || readingStep || operationBusy || !!phase} onChange={event => setInput({ step, value: event.target.value })} autoComplete="off"/></label>
        <button className="secondary" disabled={pending || readingStep || operationBusy || !!phase}>{t('channelAction.submit')}</button>
      </form>}
    </section>}
  </section>;
}
