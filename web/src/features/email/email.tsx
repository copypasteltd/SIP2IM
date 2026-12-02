import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../api/client';
import { emailApi, type EmailReadback } from '../../api/email';
import { useSession } from '../../stores/session';
import { EmailConfigForm } from './config-form';
import { EmailHealthPanel } from './health';
import { EmailCommandGenerator } from './command';
import { emptySecrets, makeWrite, secretsDirty, toDraft, validateDraft, type FieldError } from './model';
import '../channels/channel-readback.css';
import './email.css';

export const emailKey = ['email', 'current'] as const;
export function EmailPage() {
  const { t } = useTranslation(), version = useSession(s => s.version), session = useSession(s => s.session);
  if (!session || session.expiresAt <= Date.now()) return <p role="alert">{t('emailPage.sessionExpired')}</p>;
  return <EmailWorkspace key={version} version={version}/>;
}
function EmailWorkspace({ version }: { version: number }) {
  const { t } = useTranslation(), client = useQueryClient();
  const [operation, setOperation] = useState<'save' | 'check' | null>(null), [feedback, setFeedback] = useState(''), [recovery, setRecovery] = useState(false), [conflict, setConflict] = useState(false);
  const [draftState, setDraftState] = useState<{ base: EmailReadback; draft: ReturnType<typeof toDraft> } | null>(null), [secrets, setSecrets] = useState(emptySecrets), [errors, setErrors] = useState<FieldError[]>([]);
  const controller = useRef<AbortController | null>(null), mounted = useRef(true), action = useRef(false), latestRef = useRef<EmailReadback | null>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; controller.current?.abort(); }; }, []);
  const key = [...emailKey, version];
  const query = useQuery({ queryKey: key, queryFn: ({ signal }) => emailApi.read(signal), retry: false, staleTime: 0, gcTime: 0, refetchOnMount: 'always', refetchInterval: operation ? false : 15_000, enabled: !operation });
  const latest = query.data; latestRef.current = latest ?? null;
  const dirty = !!draftState && (JSON.stringify(draftState.draft) !== JSON.stringify(toDraft(draftState.base.config)) || secretsDirty(secrets));
  useEffect(() => {
    if (!latest) return;
    if (!draftState) { setDraftState({ base: latest, draft: toDraft(latest.config) }); return; }
    if (latest.revision === draftState.base.revision && latest.scope.epoch === draftState.base.scope.epoch && latest.scope.installationId === draftState.base.scope.installationId) return;
    if (dirty) setConflict(true);
    else { setDraftState({ base: latest, draft: toDraft(latest.config) }); setConflict(false); }
  }, [latest, draftState, dirty]);
  function publish(value: EmailReadback) {
    const current = latestRef.current;
    if (current && value.scope.installationId === current.scope.installationId && value.revision < current.revision) return;
    client.setQueryData(key, value); latestRef.current = value;
  }
  async function refresh() {
    if (action.current) return;
    const result = await query.refetch();
    if (result.isSuccess) { setRecovery(false); setFeedback(''); }
  }
  async function run(kind: 'save' | 'check') {
    if (action.current || !latest || !draftState || conflict || recovery || query.isError || query.isFetching) return;
    if (kind === 'save') {
      const issues = validateDraft(draftState.draft, secrets); setErrors(issues);
      if (issues.length) { requestAnimationFrame(() => document.querySelector<HTMLElement>('.email-config [role="alert"][tabindex]')?.focus()); return; }
    }
    const session = useSession.getState(); if (!session.session || session.version !== version || session.session.expiresAt <= Date.now()) return;
    action.current = true; setOperation(kind); setFeedback(''); const call = new AbortController(); controller.current = call;
    try {
      await client.cancelQueries({ queryKey: key });
      const result = kind === 'save' ? await emailApi.save(makeWrite(draftState.base.revision, draftState.draft, secrets), call.signal) : await emailApi.check(latest.revision, call.signal);
      if (!mounted.current || call.signal.aborted || useSession.getState().version !== version) return;
      if (kind === 'save' && (result.revision <= draftState.base.revision || result.scope.epoch === draftState.base.scope.epoch || result.scope.installationId !== draftState.base.scope.installationId)) throw new ApiError('INVALID_RESPONSE', 200);
      if (kind === 'check' && (result.revision !== latest.revision || result.scope.epoch !== latest.scope.epoch)) { setConflict(true); publish(result); setFeedback('emailPage.changed'); return; }
      publish(result);
      if (kind === 'save') { setDraftState({ base: result, draft: toDraft(result.config) }); setSecrets(emptySecrets()); setErrors([]); setConflict(false); }
      setFeedback(kind === 'save' ? 'emailPage.saved' : 'emailPage.checked');
    } catch (failure) {
      if (!mounted.current || call.signal.aborted || useSession.getState().version !== version) return;
      if (failure instanceof ApiError && failure.status === 409) { setConflict(true); setRecovery(true); setFeedback('emailPage.conflictRead'); }
      else if (kind === 'save' && (!(failure instanceof ApiError) || failure.status >= 500 || failure.code === 'INVALID_RESPONSE')) { setRecovery(true); setConflict(true); setSecrets(emptySecrets()); setFeedback('emailPage.writeUnknown'); }
      else setFeedback(kind === 'save' ? 'emailPage.saveFailed' : 'emailPage.checkFailed');
    } finally { if (mounted.current && controller.current === call) { action.current = false; setOperation(null); } }
  }
  function useLatest() {
    if (!latest || operation || recovery || query.isError || query.isFetching) return;
    setDraftState({ base: latest, draft: toDraft(latest.config) }); setSecrets(emptySecrets()); setErrors([]); setConflict(false); setFeedback('');
  }
  function keepDraft() {
    if (!latest || !draftState || operation || recovery || query.isError || query.isFetching) return;
    setDraftState({ ...draftState, base: latest }); setConflict(false); setErrors([]); setFeedback('emailPage.reviewDraft');
  }
  const blocked = !!operation || query.isFetching || query.isError || recovery;
  const generatorReady = !!latest && !!draftState && latest.config.enabled && latest.config.smsCommandsEnabled && latest.secrets.commandKeySet && latest.health.mailbox.state === 'ready' && !operation && !query.isError && !recovery && !conflict && !dirty;
  return <><h1>{t('email')}</h1><p className="page-note">{t('emailPage.intro')}</p>
    <aside className="notice"><p>{t('emailPage.securityNote')}</p></aside>
    {feedback && <p role={['emailPage.saved', 'emailPage.checked', 'emailPage.reviewDraft'].includes(feedback) ? 'status' : 'alert'}>{t(feedback)}</p>}
    {query.isError && <p role="alert">{t('emailPage.loadFailed')}</p>}
    {!latest || !draftState ? <>{query.isPending ? <p role="status">{t('loading')}</p> : <button type="button" className="secondary" onClick={() => { void refresh(); }}>{t('emailPage.refresh')}</button>}</> : <div className="email-page">
      <EmailHealthPanel readback={latest} stale={query.isError || recovery} checking={operation === 'check'} checkBlocked={conflict || recovery || query.isError} blocked={!!operation || query.isFetching} onCheck={() => { void run('check'); }} onRefresh={() => { void refresh(); }}/>
      {recovery && <p role="alert">{t('emailPage.recoveryHelp')}</p>}
      <EmailConfigForm draft={draftState.draft} setDraft={draft => { setDraftState({ ...draftState, draft }); setErrors([]); setFeedback(''); }} secrets={secrets} setSecrets={value => { setSecrets(value); setErrors([]); setFeedback(''); }} readback={latest} blocked={blocked} dirty={dirty} conflict={conflict} saving={operation === 'save'} errors={errors} onSave={() => { void run('save'); }} onUseLatest={useLatest} onKeepDraft={keepDraft}/>
      <EmailCommandGenerator key={latest.scope.installationId + ':' + latest.scope.epoch} readback={latest} available={generatorReady} onReadback={publish}/>
    </div>}
  </>;
}
