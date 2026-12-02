import { useCallback, useEffect, useRef, useState } from 'react';
import { installSetup, readSetupStatus, setupErrorCode, testSetupDatabase, type SetupErrorCode, type SetupStatus } from './setup-api';
import { DATABASE_FIELDS, databasePayload, initialSetupDraft, installPayload, validateSetup, withoutSecrets, type FieldErrors, type SetupDraft, type SetupField } from './setup-model';
export type SetupView = 'loading' | 'error' | 'wizard' | 'waiting' | 'unknown' | 'blocked' | 'complete';
const POLL_MS = 2500;
const REQUEST_MS = 15000;
export function useSetup() {
  const [draft, setDraft] = useState(initialSetupDraft);
  const draftRef = useRef(draft);
  const [view, setView] = useState<SetupView>('loading');
  const [status, setStatus] = useState<SetupStatus>();
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState<'test' | 'install' | null>(null);
  const [reading, setReading] = useState(false);
  const [tested, setTested] = useState(false);
  const [testChanged, setTestChanged] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [validationRun, setValidationRun] = useState(0);
  const [error, setError] = useState<SetupErrorCode>();
  const [notice, setNotice] = useState<'testNeeded' | 'consentNeeded'>();
  const [consent, setConsent] = useState(false);
  const [installedHere, setInstalledHere] = useState(false);
  const runtime = useRef({ live: false, epoch: 0, busy: false, reading: false, attempted: false, watching: false, bootstrapped: false, revision: 0, testedRevision: -1, statusRun: 0,
    controllers: new Set<AbortController>(), timer: undefined as ReturnType<typeof setTimeout> | undefined });
  const clearSecrets = useCallback(() => {
    draftRef.current = withoutSecrets(draftRef.current);
    setDraft(draftRef.current);
    runtime.current.testedRevision = -1;
    setTested(false);
  }, []);
  const refreshStatus = useCallback(async function refreshStatus() {
    const state = runtime.current;
    if (!state.live || state.reading) return;
    if (state.timer !== undefined) clearTimeout(state.timer);
    state.reading = true;
    setReading(true);
    const run = ++state.statusRun;
    const controller = new AbortController();
    state.controllers.add(controller);
    const deadline = setTimeout(() => controller.abort(), REQUEST_MS);
    try {
      const result = await readSetupStatus(controller.signal);
      if (!state.live || run !== state.statusRun) return;
      if (controller.signal.aborted) throw new Error('SETUP_UNKNOWN');
      setStatus(result);
      if (!result.required) {
        state.watching = false;
        state.attempted = true;
        clearSecrets();
        setError(undefined);
        setView('complete');
      } else if (result.phase === 'blocked' || result.phase === 'complete') {
        // Contradictory or blocked states never reopen administrator creation.
        state.attempted = true;
        state.watching = false;
        clearSecrets();
        setView('blocked');
      } else if (result.phase === 'installing') {
        state.attempted = true;
        state.watching = true;
        clearSecrets();
        setView('waiting');
      } else if (state.attempted) {
        state.watching = true;
        setView('unknown');
      } else {
        if (!state.bootstrapped) {
          state.bootstrapped = true;
          draftRef.current = { ...draftRef.current,
            ...(result.serverPort !== undefined ? { serverPort: String(result.serverPort) } : {}),
            ...(result.bindHost !== undefined ? { bindHost: result.bindHost } : {}) };
          setDraft(draftRef.current);
        }
        state.watching = false;
        setError(undefined);
        setView('wizard');
      }
    } catch {
      if (!state.live || run !== state.statusRun) return;
      setView(state.attempted ? 'unknown' : 'error');
      state.watching = state.attempted;
    } finally {
      clearTimeout(deadline);
      state.controllers.delete(controller);
      if (state.live && run === state.statusRun) {
        state.reading = false;
        setReading(false);
        if (state.watching) state.timer = setTimeout(() => void refreshStatus(), POLL_MS);
      }
    }
  }, [clearSecrets]);
  useEffect(() => {
    const state = runtime.current;
    state.live = true;
    void refreshStatus();
    const retire = () => {
      state.live = false;
      state.epoch++;
      state.statusRun++;
      state.reading = false;
      state.busy = false;
      if (state.timer !== undefined) clearTimeout(state.timer);
      for (const controller of state.controllers) controller.abort();
      state.controllers.clear();
      draftRef.current = withoutSecrets(draftRef.current);
      state.revision++;
      state.testedRevision = -1;
    };
    const onPageHide = () => { retire(); setDraft(draftRef.current); setTested(false); setBusy(null); };
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      state.live = true;
      setView('loading');
      void refreshStatus();
    };
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    return () => { retire(); window.removeEventListener('pagehide', onPageHide); window.removeEventListener('pageshow', onPageShow); };
  }, [refreshStatus]);
  const update = <K extends SetupField>(field: K, value: SetupDraft[K]) => {
    const state = runtime.current;
    if (!state.live || state.busy || state.attempted || view !== 'wizard') return;
    if (field === 'serverPort' || field === 'bindHost' || draftRef.current[field] === value) return;
    draftRef.current = { ...draftRef.current, [field]: value };
    setDraft(draftRef.current);
    setErrors(previous => ({ ...previous, [field]: undefined }));
    setError(undefined);
    setNotice(undefined);
    setConsent(false);
    if (DATABASE_FIELDS.has(field)) {
      state.revision++;
      if (state.testedRevision >= 0) setTestChanged(true);
      state.testedRevision = -1;
      setTested(false);
    }
  };
  const validate = (through: number): boolean => {
    const next = validateSetup(draftRef.current, through);
    setValidationRun(value => value + 1);
    setErrors(next);
    setError(undefined);
    setNotice(undefined);
    return Object.keys(next).length === 0;
  };
  const go = (next: number) => {
    const state = runtime.current;
    if (!state.live || state.busy || state.attempted || view !== 'wizard' || next < 0 || next > 3) return;
    if (next > step) {
      if (!validate(next - 1)) return;
      if (next >= 2 && state.testedRevision !== state.revision) { setNotice('testNeeded'); return; }
    }
    setStep(next);
  };
  const test = async () => {
    const state = runtime.current;
    if (!state.live || state.busy || state.attempted || view !== 'wizard' || !validate(1)) return;
    state.busy = true;
    state.testedRevision = -1;
    setBusy('test'); setTested(false); setError(undefined);
    const revision = state.revision;
    const epoch = state.epoch;
    const controller = new AbortController();
    state.controllers.add(controller);
    const deadline = setTimeout(() => controller.abort(), REQUEST_MS);
    try {
      await testSetupDatabase(databasePayload(draftRef.current), draftRef.current.token, controller.signal);
      if (!state.live || epoch !== state.epoch || revision !== state.revision) return;
      if (controller.signal.aborted) throw new Error('SETUP_UNKNOWN');
      state.testedRevision = revision;
      setTested(true); setTestChanged(false);
    } catch (reason) {
      if (!state.live || epoch !== state.epoch || revision !== state.revision) return;
      const code = setupErrorCode(reason);
      setError(code);
      if (code === 'SETUP_BUSY' || code === 'SETUP_COMPLETE' || code === 'SETUP_BLOCKED') {
        state.attempted = true;
        state.watching = code !== 'SETUP_BLOCKED';
        setView(code === 'SETUP_BLOCKED' ? 'blocked' : 'waiting');
        clearSecrets();
        void refreshStatus();
      }
    } finally {
      clearTimeout(deadline);
      state.controllers.delete(controller);
      if (state.live && epoch === state.epoch) { state.busy = false; setBusy(null); }
    }
  };
  const submit = async () => {
    const state = runtime.current;
    if (!state.live || state.busy || state.attempted || view !== 'wizard' || step !== 3 || !validate(2)) return;
    if (state.testedRevision !== state.revision) { setNotice('testNeeded'); return; }
    if (!consent) { setNotice('consentNeeded'); return; }
    state.busy = true;
    setInstalledHere(true);
    state.attempted = true; // The latch is synchronous: neither double-clicks nor a late response can re-submit.
    state.watching = true;
    setBusy('install'); setError(undefined); setNotice(undefined);
    const epoch = state.epoch;
    const controller = new AbortController();
    state.controllers.add(controller);
    const deadline = setTimeout(() => controller.abort(), 60000);
    try {
      await installSetup(installPayload(draftRef.current), draftRef.current.token, controller.signal);
      if (!state.live || epoch !== state.epoch) return;
      if (controller.signal.aborted) throw new Error('SETUP_UNKNOWN');
      setView('waiting');
      clearSecrets();
    } catch (reason) {
      if (!state.live || epoch !== state.epoch) return;
      const code = setupErrorCode(reason);
      setError(code);
      const blocked = ['SETUP_BLOCKED', 'SETUP_FAILED', 'DATABASE_NOT_EMPTY', 'DATABASE_UNREACHABLE', 'SETUP_INVALID', 'SETUP_ORIGIN', 'SETUP_UNAUTHORIZED'].includes(code);
      state.watching = !blocked;
      setView(blocked ? 'blocked' : code === 'SETUP_BUSY' || code === 'SETUP_COMPLETE' ? 'waiting' : 'unknown');
      clearSecrets();
    } finally {
      clearTimeout(deadline);
      state.controllers.delete(controller);
      if (state.live && epoch === state.epoch) {
        state.busy = false;
        setBusy(null);
        void refreshStatus();
      }
    }
  };
  return { draft, view, status, step, busy, reading, tested, testChanged, errors, validationRun, error, notice, consent, installedHere,
    update, go, test, submit, refreshStatus, setConsent };
}
