import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { emailApi, type EmailReadback, type GeneratedEmailCommand } from '../../api/email';
import { api } from '../../api/endpoints';
import { ApiError } from '../../api/client';
import { useSession } from '../../stores/session';
import { validCommandBody, validCommandTarget } from './model';

export function EmailCommandGenerator({ readback, available, onReadback }: { readback: EmailReadback; available: boolean; onReadback: (value: EmailReadback) => void }) {
  const { t, i18n } = useTranslation(), version = useSession(s => s.version);
  const [deviceId, setDeviceId] = useState(''), [simId, setSimId] = useState(''), [to, setTo] = useState(''), [body, setBody] = useState(''), [expiry, setExpiry] = useState('300');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [invalid, setInvalid] = useState(false), [generated, setGenerated] = useState<GeneratedEmailCommand | null>(null), [copied, setCopied] = useState(false), [expired, setExpired] = useState(false);
  const controller = useRef<AbortController | null>(null), mounted = useRef(true), availableRef = useRef(available); availableRef.current = available;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; controller.current?.abort(); }; }, []);
  useEffect(() => { if (!available) { controller.current?.abort(); setGenerated(null); setCopied(false); } }, [available]);
  useEffect(() => {
    setExpired(false);
    if (!generated) return;
    const check = () => setExpired(Date.now() >= generated.expiresAt), timer = setTimeout(check, Math.max(1, generated.expiresAt - Date.now()));
    document.addEventListener('visibilitychange', check);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', check); };
  }, [generated]);
  const devices = useInfiniteQuery({ queryKey: ['email', version, 'devices'], queryFn: ({ pageParam, signal }) => api.devices(pageParam, signal), initialPageParam: undefined as string | undefined, getNextPageParam: page => page.nextCursor ?? undefined, enabled: available, retry: false, staleTime: 0, gcTime: 0 });
  const detail = useQuery({ queryKey: ['email', version, 'device', deviceId], queryFn: ({ signal }) => api.device(deviceId, signal), enabled: available && !!deviceId, retry: false, staleTime: 0, gcTime: 0 });
  const device = detail.data?.data, sims = device?.id === deviceId && device.enabled === true && device.paused === false && Array.isArray(device.sims) ? device.sims.filter(sim => sim.retired !== true && sim.state === 'ready' && (sim.deviceId === undefined || sim.deviceId === deviceId)) : [];
  const eligible = sims.some(sim => sim.id === simId) && !detail.isError && !detail.isFetching;
  const validTarget = validCommandTarget(to), validBody = validCommandBody(body), validExpiry = /^\d+$/u.test(expiry) && Number(expiry) >= 60 && Number(expiry) <= 600;
  function edit() { setGenerated(null); setCopied(false); setError(''); setInvalid(false); }
  async function submit(event: FormEvent) {
    event.preventDefault(); if (!available || busy) return;
    setInvalid(true); setGenerated(null); setCopied(false);
    if (!eligible || !validTarget || !validBody || !validExpiry) return;
    const session = useSession.getState(), epoch = readback.scope.epoch;
    if (!session.session || session.session.expiresAt <= Date.now()) return;
    const call = new AbortController(); controller.current = call; setBusy(true); setError('');
    try {
      const result = await emailApi.command({ deviceId, simId, to: to.trim(), body, expiresInSec: Number(expiry) }, call.signal);
      const latest = await emailApi.read(call.signal);
      if (!mounted.current || call.signal.aborted || useSession.getState().version !== session.version) return;
      onReadback(latest);
      if (!availableRef.current || latest.scope.epoch !== epoch || latest.scope.installationId !== readback.scope.installationId || latest.revision !== readback.revision || latest.health.mailbox.state !== 'ready' || !latest.config.enabled || !latest.config.smsCommandsEnabled || result.to !== latest.config.pop3.mailboxAddress || result.expiresAt <= Date.now()) { setError('emailPage.command.changed'); return; }
      setGenerated(result); setInvalid(false);
    } catch (failure) {
      if (mounted.current && !call.signal.aborted && useSession.getState().version === session.version) setError(failure instanceof ApiError && failure.status === 409 ? 'emailPage.command.changed' : 'emailPage.command.failed');
    } finally { if (mounted.current && controller.current === call) setBusy(false); }
  }
  async function copy() {
    if (!generated || !available || expired || Date.now() >= generated.expiresAt) return;
    try { await navigator.clipboard.writeText('To: ' + generated.to + '\nSubject: ' + generated.subject + '\n\n' + generated.body); if (mounted.current && availableRef.current) setCopied(true); }
    catch { setError('emailPage.command.copyFailed'); }
  }
  return <section className="panel" aria-labelledby="email-command-title"><h2 id="email-command-title">{t('emailPage.command.title')}</h2>
    <p>{t('emailPage.command.help')}</p><p className="field-hint">{t('emailPage.command.sensitive')}</p>
    {!available && <p role="status">{t('emailPage.command.gated')}</p>}
    <form onSubmit={event => { void submit(event); }} noValidate>
      <fieldset className="email-command-fields" disabled={!available || busy}>
        <div className="email-fields"><label className="field">{t('emailPage.command.device')}<select value={deviceId} onChange={event => { setDeviceId(event.target.value); setSimId(''); edit(); }}><option value="">{t('emailPage.command.chooseDevice')}</option>{devices.data?.pages.flatMap(page => page.data).filter(item => item.enabled === true && item.paused === false).map(item => <option key={item.id} value={item.id}>{item.name} · {item.id}</option>)}</select></label>
          <label className="field">{t('emailPage.command.sim')}<select value={simId} onChange={event => { setSimId(event.target.value); edit(); }}><option value="">{t('emailPage.command.chooseSim')}</option>{sims.map(sim => <option key={sim.id} value={sim.id}>{t('device.slot')} {sim.slot + 1} · {sim.number ?? t('unknown')} · {sim.id}</option>)}</select></label>
          <label className="field">{t('emailPage.command.to')}<input value={to} type="tel" maxLength={40} aria-invalid={invalid && !validTarget} onChange={event => { setTo(event.target.value); edit(); }}/>{invalid && !validTarget && <small className="form-error">{t('emailPage.command.invalidTarget')}</small>}</label>
          <label className="field">{t('emailPage.command.expiry')}<input type="number" min={60} max={600} value={expiry} aria-invalid={invalid && !validExpiry} onChange={event => { setExpiry(event.target.value); edit(); }}/>{invalid && !validExpiry && <small className="form-error">{t('emailPage.command.invalidExpiry')}</small>}</label></div>
        <label className="field">{t('emailPage.command.body')}<textarea value={body} maxLength={1000} rows={4} aria-invalid={invalid && !validBody} onChange={event => { setBody(event.target.value); edit(); }}/>{invalid && !validBody && <small className="form-error">{t('emailPage.command.invalidBody')}</small>}</label>
        {invalid && !eligible && <p role="alert">{t('emailPage.command.invalidSim')}</p>}
        {devices.isError || detail.isError ? <p role="alert">{t('emailPage.command.deviceFailed')}</p> : (devices.isFetching || detail.isFetching) && <p role="status">{t('loading')}</p>}
        {devices.hasNextPage && <button type="button" className="secondary" disabled={devices.isFetching} onClick={() => { void devices.fetchNextPage(); }}>{t('loadMore')}</button>}
        <button type="submit" className="secondary" disabled={!available || busy || !deviceId || !simId}>{t(busy ? 'emailPage.command.generating' : 'emailPage.command.generate')}</button>
      </fieldset>
    </form>
    {error && <p role="alert">{t(error)}</p>}
    {generated && available && <div className="email-generated"><p role="status">{t('emailPage.command.generated')}</p>
      <p>{t('emailPage.command.expiresAt')}: <time dateTime={new Date(generated.expiresAt).toISOString()}>{new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23' }).format(generated.expiresAt)}</time></p>
      <label className="field">{t('emailPage.command.mailTo')}<input readOnly value={generated.to}/></label><label className="field">{t('emailPage.command.subject')}<input readOnly value={generated.subject}/></label><label className="field">{t('emailPage.command.envelope')}<textarea readOnly rows={5} value={generated.body} spellCheck={false}/></label>
      {expired ? <p role="status">{t('emailPage.command.expired')}</p> : <button type="button" className="secondary" onClick={() => { void copy(); }}>{t('emailPage.command.copy')}</button>}{copied && <p role="status">{t('emailPage.command.copied')}</p>}
    </div>}
  </section>;
}
