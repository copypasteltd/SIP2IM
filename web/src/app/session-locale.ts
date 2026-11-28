import { useTranslation } from 'react-i18next';
import { create } from 'zustand';
import { ApiError, request } from '../api/client';
import i18n, { languages, type Language } from '../i18n';
import { hasStoredSession, useSession, type Session } from '../stores/session';

type Authority = { session: Session; version: number };
type Attempt = { id: number; version: number };
type Failure = 'notSent' | 'rejected' | 'uncertain' | 'applyFailed';
type LocaleState = {
  lastId: number;
  pending: Attempt | null;
  failure: { version: number; kind: Failure } | null;
  signingOutVersion: number | null;
};

// Both surfaces share this synchronous admission gate. Keep pending work in
// the lane until it settles, even if a different session has since mounted.
const useLocaleWrites = create<LocaleState>(() => ({
  lastId: 0, pending: null, failure: null, signingOutVersion: null,
}));

function isCurrent({ session, version }: Authority) {
  const current = useSession.getState();
  return current.session === session && current.version === version && session.expiresAt > Date.now();
}

function asLanguage(value: unknown): Language | undefined {
  return languages.find(language => language === value);
}

export function retireLocaleForSignOut(session: Session, version: number) {
  if (!isCurrent({ session, version }) || useLocaleWrites.getState().signingOutVersion === version) return false;
  useLocaleWrites.setState({ signingOutVersion: version });
  return true;
}

function saveLocale(authority: Authority | null, writeId: number, value: unknown) {
  if (!authority || !isCurrent(authority)) return false;
  const { version, session } = authority;
  const { lastId, pending, failure, signingOutVersion } = useLocaleWrites.getState();
  if (lastId !== writeId || pending || signingOutVersion === version || (failure?.version === version &&
      (failure.kind === 'uncertain' || failure.kind === 'applyFailed'))) return false;

  const locale = asLanguage(value);
  if (!locale || !Number.isSafeInteger(lastId + 1) || !hasStoredSession(session)) {
    useLocaleWrites.setState({ failure: { version, kind: 'notSent' } });
    return false;
  }
  const attempt = { id: lastId + 1, version };
  useLocaleWrites.setState({ lastId: attempt.id, pending: attempt, failure: null });
  void persistLocale(authority, attempt, locale);
  return true;
}

async function persistLocale(authority: Authority, attempt: Attempt, locale: Language) {
  const ownsAttempt = () => {
    const current = useLocaleWrites.getState();
    return current.pending === attempt && current.lastId === attempt.id &&
      current.signingOutVersion !== attempt.version && isCurrent(authority);
  };
  let failure: Failure | null = null;
  try {
    if (!ownsAttempt()) return;
    if (!hasStoredSession(authority.session)) { failure = 'notSent'; return; }
    let accepted: Language | undefined;
    try {
      const { data } = await request<unknown>('/api/auth/locale', { method: 'PUT', body: { locale }, expectedStatus: 200 });
      accepted = data && typeof data === 'object' && 'locale' in data ? asLanguage(data.locale) : undefined;
    } catch (error) {
      // Core BAD_REQUEST at these statuses is a rejection before the write.
      // A transport failure, server error or invalid success can hide a commit.
      failure = error instanceof ApiError && error.code === 'BAD_REQUEST' && [400, 413, 415].includes(error.status)
        ? 'rejected' : 'uncertain';
      return;
    }
    if (!ownsAttempt() || !hasStoredSession(authority.session)) return;
    if (!accepted) { failure = 'uncertain'; return; }
    try {
      // All supported languages are bundled (no asynchronous backend); make
      // the i18n change in the same turn as the final session/attempt check.
      if (!i18n.isInitialized || !i18n.hasResourceBundle(accepted, 'common')) { failure = 'applyFailed'; return; }
      await i18n.changeLanguage(accepted);
    } catch {
      failure = 'applyFailed';
    }
  } finally {
    const current = useLocaleWrites.getState();
    if (current.pending === attempt) {
      const visible = ownsAttempt() && (failure === 'notSent' || hasStoredSession(authority.session));
      useLocaleWrites.setState({ pending: null, failure: visible && failure ? { version: attempt.version, kind: failure } : null });
    }
  }
}

export function useSessionLocale() {
  const { i18n: ui } = useTranslation();
  const session = useSession(state => state.session);
  const version = useSession(state => state.version);
  const { lastId, pending, failure, signingOutVersion } = useLocaleWrites();
  const signingOut = signingOutVersion === version;
  const problem = session && !signingOut && failure?.version === version ? failure.kind : null;
  const feedback = problem ? ({ notSent: 'localeSave.notSent', rejected: 'localeSave.rejected',
    uncertain: 'localeSave.uncertain', applyFailed: 'localeSave.applyFailed' } as const)[problem] :
    session && !signingOut && pending ? (pending.version === version ? 'localeSave.saving' : 'localeSave.waiting') : null;
  const disabled = !session || signingOut || pending !== null || problem === 'uncertain' || problem === 'applyFailed';
  return {
    session, version, signingOut, feedback, error: problem !== null, writeId: lastId,
    language: asLanguage(ui.language) ?? languages[0],
    disabled,
    save: (value: unknown) => !disabled && saveLocale(session ? { session, version } : null, lastId, value),
  };
}
