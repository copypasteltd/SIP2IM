import { useTranslation } from 'react-i18next';
import type { DeviceDetail } from '../../api/endpoints';
import { Status } from '../../components/ui/status';
import { statusMap, statusSemantic } from '../../lib/status-map';

function timestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15;
}

export function DeviceTime({ value, seconds = false }: { value: number | null | undefined; seconds?: boolean }) {
  const { t, i18n } = useTranslation();
  if (!timestamp(value)) return <>{t('unknown')}</>;
  return <time dateTime={new Date(value).toISOString()}>{new Intl.DateTimeFormat(i18n.language, {
    dateStyle: 'medium', timeStyle: seconds ? 'medium' : 'short', hourCycle: 'h23',
  }).format(value)}</time>;
}

export function DeviceHealth({ status, stale }: { status: DeviceDetail['status']; stale: boolean }) {
  const { t } = useTranslation();
  const unknown = t('unknown');
  const items = [
    ['battery', status?.battery, (value: unknown) => typeof value === 'number' && Number.isFinite(value)
      && value >= 0 && value <= 100 ? t('device.detail.batteryValue', { value }) : unknown],
    ['charging', status?.charging, (value: unknown) => typeof value === 'boolean'
      ? t(value ? 'device.detail.chargingYes' : 'device.detail.chargingNo') : unknown],
    ['network', status?.network, (value: unknown) => typeof value === 'string'
      ? t('device.detail.networkStates.' + value, { defaultValue: unknown }) : unknown],
    ['signalDbm', status?.signalDbm, (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value)
      ? t('device.detail.signalValue', { value }) : unknown],
    ['shizuku', status?.shizuku, (value: unknown) => typeof value === 'string'
      ? t('device.detail.shizukuStates.' + value, { defaultValue: unknown }) : unknown],
  ] as const;
  return <section className="panel">
    <h2>{t('device.detail.health')}</h2>
    <ul className="slot-list">{items.map(([key, observation, format]) => {
      const observedAt = observation?.observedAt;
      return <li key={key}>
        {t('device.detail.' + key)}: {stale || !observation || observation.stale !== false || !timestamp(observedAt)
          ? unknown : format(observation.value)}
        {timestamp(observedAt) && <> · {t('device.usbAutostart.observedAt')}: <DeviceTime value={observedAt}/></>}
      </li>;
    })}</ul>
  </section>;
}

function permissionObservations(permissions: DeviceDetail['permissions']): Map<string, boolean | null> {
  const observations = new Map<string, boolean | null>();
  if (!Array.isArray(permissions)) return observations;
  for (const entry of permissions) {
    if (typeof entry?.name !== 'string' || !entry.name.trim()) continue;
    const name = entry.name.replace(/^android[.]permission[.]/, '');
    if (!name) continue;
    const value = typeof entry.granted === 'boolean' ? entry.granted : null;
    const previous = observations.get(name);
    observations.set(name, previous === undefined || previous === value ? value : null);
  }
  return observations;
}

const callPrerequisiteReasons = new Set([
  'CALL_VOICE_PREREQUISITE_MISSING',
  'CALL_TELECOM_NOT_VISIBLE',
  'CALL_TELECOM_OBSERVATION_UNAVAILABLE',
  'CALL_VOICE_OBSERVATION_UNAVAILABLE',
  'CALL_DIALER_ROLE_UNKNOWN',
  'CALL_DIALER_ROLE_UNAVAILABLE',
  'CALL_DIALER_ROLE_NOT_HELD',
  'CALL_PROBE_UNAVAILABLE',
]);

export function DeviceDiagnostics({ device, stale }: { device: DeviceDetail; stale: boolean }) {
  const { t } = useTranslation();
  const probes = Object.entries(device.probes ?? {});
  const permissions = [...permissionObservations(device.permissions)];
  return <section className="panel">
    <h2>{t('device.probes')}</h2>
    <p>{t('capability.observedProbe')}</p>
    {probes.length === 0 ? <p>{t('unknown')}</p> : <ul className="slot-list">
      {probes.map(([name, probe]) => {
        const result = typeof probe?.result === 'string' && Object.hasOwn(statusMap.probe, probe.result) ? probe.result : null;
        const reason = !stale && result !== null && typeof probe?.detail === 'string' && probe.detail.trim() ? probe.detail : null;
        const explained = reason && callPrerequisiteReasons.has(reason)
          ? t('device.detail.callPrerequisiteReasons.' + reason, { defaultValue: reason }) : reason;
        return <li key={name}>
          <strong>{t('device.detail.probeNames.' + name, { defaultValue: name })}</strong>: <Status semantic={result === null ? 'unk' : statusSemantic('probe', result, stale)}>
            {stale || result === null ? t('unknown') : t('device.probeStates.' + result, { defaultValue: t('unknown') })}
          </Status> · {t('device.detail.probedAt')}: <DeviceTime value={probe?.probedAt === 0 ? null : probe?.probedAt}/>
          {explained && <div className="wrap-anywhere">{t('device.detail.probeReason')}: {explained}</div>}
        </li>;
      })}
    </ul>}
    <h3>{t('device.detail.permissions')}</h3>
    <p>{t('device.detail.permissionsHelp')}</p>
    {permissions.length === 0 ? <p>{t('unknown')}</p> : <ul className="slot-list">
      {permissions.map(([name, granted]) => <li key={name} className="wrap-anywhere">
        <span className="mono">{name}</span>: <Status semantic={stale || granted === null ? 'unk' : granted ? 'ok' : 'err'}>
          {stale || granted === null ? t('unknown') : t(granted ? 'device.detail.granted' : 'device.detail.notGranted')}
        </Status>
      </li>)}
    </ul>}
  </section>;
}

export function DeviceEvents({ events, deviceId }: { events: DeviceDetail['recentEvents']; deviceId: string }) {
  const { t } = useTranslation();
  // Show the scoped metadata from Core in readback order; event payloads can contain message bodies or phone numbers.
  const rows = Array.isArray(events) ? events.filter(event => event?.deviceId === deviceId
    && typeof event.id === 'string' && !!event.id && typeof event.type === 'string' && !!event.type).slice(0, 50) : null;
  return <section className="panel">
    <h2>{t('device.detail.recentEvents')}</h2>
    {rows === null ? <p>{t('unknown')}</p> : !rows.length ? <p>{t('device.detail.noEvents')}</p> : <ol className="slot-list">
      {rows.map(event => <li key={event.id} className="wrap-anywhere">
        <strong className="mono">{event.type}</strong> · {t('device.detail.eventReceivedAt')}: <DeviceTime value={event.receivedAt} seconds/>
        {' · '}{t('device.detail.eventDeviceTime')}: <DeviceTime value={event.deviceTs} seconds/>
      </li>)}
    </ol>}
  </section>;
}
