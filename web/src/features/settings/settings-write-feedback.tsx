import { useTranslation } from 'react-i18next';
import { type SettingsGroup, type useSettingsWriter } from './settings-refresh';

export function SettingsWriteFeedback({ writer, group }: { writer: ReturnType<typeof useSettingsWriter>; group: SettingsGroup }) {
  const { t } = useTranslation();
  const { status } = writer;
  const active = status.kind !== 'idle' && status.group === group ? status : null;
  const recovery = active?.kind === 'recovery' ? active : null;
  let progress: string | undefined;
  let issue: string | undefined;
  let refreshError: string | undefined;
  let acknowledge: string | undefined;

  switch (active?.kind) {
    case 'saving': progress = t('settingsPage.saving'); break;
    case 'saved': progress = t('settingsPage.saveConfirmed'); break;
    case 'superseded': progress = t('settingsPage.saveSuperseded'); break;
    case 'review': progress = t('settingsPage.reviewRefreshed'); break;
    case 'unavailable': issue = t('settingsPage.conditionalUnavailable'); break;
    case 'rejected': issue = t(group === 'basic' ? 'settingsPage.saveRejected' : 'moreSettings.writeRejected'); break;
  }
  if (recovery) {
    const { reason, read } = recovery;
    if (reason === 'committed-effects') issue = t(group === 'basic' ? 'settingsPage.saveCommittedUncertain' : 'moreSettings.writeCommitted');
    if (reason === 'uncertain') issue = t(group === 'basic' ? 'settingsPage.saveUncertain' : 'moreSettings.writeUncertain');
    if (read === 'failed') refreshError = t(reason === 'confirm-commit' ? 'settingsPage.committedRefreshFailed'
      : reason === 'conflict' ? 'settingsPage.conflictRefreshFailed' : 'settingsPage.refreshFailed');
    if (read === 'checking') progress = t(reason === 'conflict' ? 'settingsPage.conflictRefreshPending' : 'settingsPage.readbackPending');
    if (read === 'checked' && reason === 'uncertain') {
      progress = t('settingsPage.uncertainExplanation');
      acknowledge = t('settingsPage.acknowledgeUncertain');
    }
    if (read === 'checked' && reason === 'committed-effects') {
      progress = t('settingsPage.effectsExplanation');
      acknowledge = t('settingsPage.acknowledgeEffects');
    }
  }

  return <div className={recovery ? 'notice' : undefined}>
    <div role="status" aria-atomic="true">{progress && <p>{progress}</p>}</div>
    <div role="alert" aria-atomic="true">{issue && <p>{issue}</p>}{refreshError && <p>{refreshError}</p>}</div>
    {recovery && recovery.read !== 'checking' && <button type="button" className="secondary" onClick={writer.checkCurrent}>{t(recovery.read === 'failed' ? 'settingsPage.conflictRetryRefresh' : 'settingsPage.refreshSnapshot')}</button>}
    {acknowledge && <button type="button" className="secondary" onClick={writer.acknowledge}>{acknowledge}</button>}
  </div>;
}
