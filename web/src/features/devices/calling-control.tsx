import { useId, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/endpoints';
import { management } from '../../api/management';
import { ErrorMessage } from '../../components/ui/error-message';
import { ApiError } from '../../api/client';
import { useSession } from '../../stores/session';

export function CallingControl({ deviceId, deviceName, enabled }: { deviceId: string; deviceName: string; enabled: boolean }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [unknown, setUnknown] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  async function reconcile() {
    setUnknown(true);
    setRefreshing(true);
    try {
      const result = await api.device(deviceId);
      if (result.data?.id !== deviceId || typeof result.data.callEnabled !== 'boolean') throw new ApiError('INVALID_RESPONSE', 200);
      client.setQueryData(['devices', deviceId], result);
      void client.invalidateQueries({ queryKey: ['devices'], refetchType: 'none' });
      setUnknown(false);
    } catch {
      // Keep the setting unknown until an authoritative read succeeds.
    } finally {
      setRefreshing(false);
    }
  }
  const mutation = useMutation({
    mutationFn: ({ next, version }: { next: boolean; version: number }) => {
      if (version !== useSession.getState().version) throw new ApiError('SESSION_CHANGED', 401);
      return management.updateDevice(deviceId, { callEnabled: next });
    },
    retry: false,
    onSettled: (_result, _error, { version }) => {
      if (version === useSession.getState().version) return reconcile();
    },
  });
  const titleId = useId();
  const descriptionId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const sessionVersion = useSession(s => s.version);
  const [confirmation, setConfirmation] = useState<{ version: number; attested: boolean } | null>(null);
  const busy = mutation.isPending || refreshing;
  const settingKnown = !unknown && typeof enabled === 'boolean';
  const canConfirm = confirmation?.attested === true && confirmation.version === sessionVersion && settingKnown && !enabled && !busy;

  function confirmEnable() {
    const modal = dialog.current;
    const version = useSession.getState().version;
    if (!modal?.open || !canConfirm || confirmation?.version !== version) return;
    modal.close();
    mutation.mutate({ next: true, version });
  }

  return <div>
    <p>{t('device.calling.explanation')}</p>
    {!settingKnown ? <p role="status">{t('device.callEnabled')}: {t('unknown')}</p> :
      <label><input type="checkbox" checked={enabled} disabled={busy} onChange={event => {
        if (busy) return;
        if (!event.target.checked) {
          if (enabled) mutation.mutate({ next: false, version: sessionVersion });
          return;
        }
        const modal = dialog.current;
        if (enabled || !modal || modal.open) return;
        setConfirmation({ version: useSession.getState().version, attested: false });
        modal.showModal();
      }}/> {t('device.callEnabled')}</label>}
    {busy && <p role="status">{t('loading')}</p>}
    <ErrorMessage error={mutation.error}/>
    {!settingKnown && !refreshing && <><p>{t('device.calling.readbackHelp')}</p><button type="button" className="secondary" onClick={() => void reconcile()}>{t('records.retry')}</button></>}
    <dialog ref={dialog} aria-labelledby={titleId} aria-describedby={descriptionId}
      onClose={event => { if (!event.currentTarget.open) setConfirmation(null); }}>
      <h2 id={titleId}>{t('device.calling.confirmTitle')}</h2>
      <p id={descriptionId}>{t('device.calling.confirmDescription', { name: deviceName })}</p>
      <label className="field"><span><input type="checkbox" checked={confirmation?.attested ?? false} onChange={event => {
        const attested = event.target.checked;
        setConfirmation(current => current && { ...current, attested });
      }}/> {t('device.calling.attest')}</span></label>
      <div className="action-row">
        <button type="button" className="secondary" onClick={() => dialog.current?.close()}>{t('action.cancel')}</button>
        <button type="button" className="button" disabled={!canConfirm} onClick={confirmEnable}>{t('device.calling.confirm')}</button>
      </div>
    </dialog>
  </div>;
}
