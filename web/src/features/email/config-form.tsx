import { useId, useRef, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { type EmailDraft, type FieldError, type SecretDrafts, type SecretName } from './model';
import type { EmailReadback } from '../../api/email';

type Props = { draft: EmailDraft; setDraft: (value: EmailDraft) => void; secrets: SecretDrafts; setSecrets: (value: SecretDrafts) => void; readback: EmailReadback; blocked: boolean; dirty: boolean; conflict: boolean; saving: boolean; errors: FieldError[]; onSave: () => void; onUseLatest: () => void; onKeepDraft: () => void };
export function EmailConfigForm({ draft, setDraft, secrets, setSecrets, readback, blocked, dirty, conflict, saving, errors, onSave, onUseLatest, onKeepDraft }: Props) {
  const { t } = useTranslation(), prefix = useId(), summary = useRef<HTMLDivElement>(null);
  const id = (field: string) => prefix + '-' + field;
  function error(field: string) { const issue = errors.find(item => item.field === field); return issue && <small className="form-error" id={id(field) + '-error'}>{t('emailPage.validation.' + issue.message)}</small>; }
  function input(field: string, value: string, onChange: (value: string) => void, options: { type?: string; min?: number; max?: number; required?: boolean; maxLength?: number; multiline?: boolean } = {}) {
    const props = { id: id(field), value, disabled: blocked, onChange: (event: { target: { value: string } }) => onChange(event.target.value), 'aria-invalid': errors.some(item => item.field === field), 'aria-describedby': errors.some(item => item.field === field) ? id(field) + '-error' : undefined, maxLength: options.maxLength, required: options.required };
    return <div className="field"><label htmlFor={id(field)}>{t('emailPage.field.' + field)}</label>{options.multiline ? <textarea {...props} rows={3} spellCheck={false}/> : <input {...props} type={options.type ?? 'text'} min={options.min} max={options.max} spellCheck={false} autoComplete="off"/>}{error(field)}</div>;
  }
  function secret(name: SecretName, isSet: boolean) {
    const item = secrets[name];
    return <div className="email-secret">
      <label className="field" htmlFor={id(name) + '-mode'}>{t('emailPage.field.' + name)} · {t(isSet ? 'emailPage.secret.set' : 'emailPage.secret.unset')}
        <select id={id(name) + '-mode'} disabled={blocked} value={item.mode} onChange={event => setSecrets({ ...secrets, [name]: { mode: event.target.value as typeof item.mode, value: '' } })}>
          <option value="preserve">{t('emailPage.secret.preserve')}</option><option value="replace">{t('emailPage.secret.replace')}</option><option value="clear">{t('emailPage.secret.clear')}</option>
        </select>
      </label>
      {item.mode === 'replace' && <div className="field"><label htmlFor={id(name)}>{t('emailPage.secret.newValue', { field: t('emailPage.field.' + name) })}</label><input id={id(name)} type="password" autoComplete="new-password" spellCheck={false} maxLength={name === 'commandKey' ? 43 : 1024} disabled={blocked} value={item.value} aria-invalid={errors.some(issue => issue.field === name)} aria-describedby={id(name) + '-help'} onChange={event => setSecrets({ ...secrets, [name]: { ...item, value: event.target.value } })}/><small id={id(name) + '-help'} className="field-hint">{t('emailPage.secret.blankPreserves')}</small>{error(name)}</div>}
      {item.mode === 'clear' && <p className="field-hint">{t('emailPage.secret.clearHelp')}</p>}
    </div>;
  }
  function submit(event: FormEvent) { event.preventDefault(); onSave(); if (errors.length) summary.current?.focus(); }
  const smtpRequired = draft.enabled && (draft.smsForwardEnabled || draft.alertsEnabled), pop3Required = draft.enabled && draft.smsCommandsEnabled;
  return <form className="email-config" onSubmit={submit} noValidate>
    <section className="panel" aria-labelledby="email-features-title"><h2 id="email-features-title">{t('emailPage.features')}</h2>
      <p>{t('emailPage.defaultOff')}</p>
      {(['enabled', 'smsForwardEnabled', 'smsCommandsEnabled', 'alertsEnabled'] as const).map(name => <label className="email-toggle" key={name}><input type="checkbox" disabled={blocked} checked={draft[name]} onChange={event => setDraft({ ...draft, [name]: event.target.checked })}/>{t('emailPage.field.' + name)}</label>)}
    </section>
    <section className="panel" aria-labelledby="email-smtp-title"><h2 id="email-smtp-title">{t('emailPage.smtp')}</h2>
      <div className="email-fields">{input('smtp.host', draft.smtp.host, host => setDraft({ ...draft, smtp: { ...draft.smtp, host } }), { required: smtpRequired, maxLength: 253 })}
        {input('smtp.port', draft.smtp.port, port => setDraft({ ...draft, smtp: { ...draft.smtp, port } }), { type: 'number', min: 1, max: 65535 })}
        <label className="field">{t('emailPage.field.security')}<select disabled={blocked} value={draft.smtp.security} onChange={event => setDraft({ ...draft, smtp: { ...draft.smtp, security: event.target.value as 'tls' | 'starttls' } })}><option value="tls">{t('emailPage.tls')}</option><option value="starttls">{t('emailPage.starttls')}</option></select></label>
        {input('smtp.username', draft.smtp.username, username => setDraft({ ...draft, smtp: { ...draft.smtp, username } }), { required: smtpRequired, maxLength: 256 })}
        {input('smtp.from', draft.smtp.from, from => setDraft({ ...draft, smtp: { ...draft.smtp, from } }), { required: smtpRequired, maxLength: 256 })}
        {input('smtp.recipients', draft.smtp.recipients, recipients => setDraft({ ...draft, smtp: { ...draft.smtp, recipients } }), { required: smtpRequired, maxLength: 2050, multiline: true })}
      </div><p className="field-hint">{t('emailPage.addressHelp')}</p>{secret('smtpPassword', readback.secrets.smtpPasswordSet)}
    </section>
    <section className="panel" aria-labelledby="email-pop3-title"><h2 id="email-pop3-title">{t('emailPage.pop3')}</h2>
      <p>{t('emailPage.senderNotAuth')}</p><p className="field-hint">{t('emailPage.baselineHelp')}</p>
      <div className="email-fields">{input('pop3.host', draft.pop3.host, host => setDraft({ ...draft, pop3: { ...draft.pop3, host } }), { required: pop3Required, maxLength: 253 })}
        {input('pop3.port', draft.pop3.port, port => setDraft({ ...draft, pop3: { ...draft.pop3, port } }), { type: 'number', min: 1, max: 65535 })}
        <label className="field">{t('emailPage.field.security')}<select disabled={blocked} value={draft.pop3.security} onChange={event => setDraft({ ...draft, pop3: { ...draft.pop3, security: event.target.value as 'tls' | 'starttls' } })}><option value="tls">{t('emailPage.tls')}</option><option value="starttls">{t('emailPage.starttls')}</option></select></label>
        {input('pop3.username', draft.pop3.username, username => setDraft({ ...draft, pop3: { ...draft.pop3, username } }), { required: pop3Required, maxLength: 256 })}
        {input('pop3.mailboxAddress', draft.pop3.mailboxAddress, mailboxAddress => setDraft({ ...draft, pop3: { ...draft.pop3, mailboxAddress } }), { required: pop3Required, maxLength: 256 })}
        {input('pop3.pollIntervalSec', draft.pop3.pollIntervalSec, pollIntervalSec => setDraft({ ...draft, pop3: { ...draft.pop3, pollIntervalSec } }), { type: 'number', min: 30, max: 3600 })}
        {input('pop3.allowedSenders', draft.pop3.allowedSenders, allowedSenders => setDraft({ ...draft, pop3: { ...draft.pop3, allowedSenders } }), { required: pop3Required, maxLength: 8200, multiline: true })}
      </div><p className="field-hint">{t('emailPage.addressHelp')}</p>{secret('pop3Password', readback.secrets.pop3PasswordSet)}{secret('commandKey', readback.secrets.commandKeySet)}<p className="field-hint">{t('emailPage.keyHelp')}</p><p className="field-hint">{t('emailPage.credentialHelp')}</p>
    </section>
    <section className="panel" aria-labelledby="email-alert-title"><h2 id="email-alert-title">{t('emailPage.alerts')}</h2>
      <p>{t('emailPage.alertHelp')}</p><div className="email-fields"><label className="field">{t('emailPage.field.minSeverity')}<select disabled={blocked} value={draft.alerts.minSeverity} onChange={event => setDraft({ ...draft, alerts: { ...draft.alerts, minSeverity: event.target.value as 'warning' | 'critical' } })}><option value="warning">{t('emailPage.warning')}</option><option value="critical">{t('emailPage.critical')}</option></select></label>
        {input('alerts.reminderIntervalSec', draft.alerts.reminderIntervalSec, reminderIntervalSec => setDraft({ ...draft, alerts: { ...draft.alerts, reminderIntervalSec } }), { type: 'number', min: 300, max: 86400 })}</div>
    </section>
    <section className="panel" aria-labelledby="email-save-title"><h2 id="email-save-title">{t('emailPage.saveTitle')}</h2><p>{t('emailPage.saveHelp')}</p>
      <p className="field-hint">{t('emailPage.revision', { revision: readback.revision })}</p>
      {conflict && <div role="alert"><p>{t('emailPage.conflict')}</p><div className="action-row"><button type="button" className="secondary" disabled={blocked} onClick={onUseLatest}>{t('emailPage.useLatest')}</button><button type="button" className="secondary" disabled={blocked} onClick={onKeepDraft}>{t('emailPage.keepDraft')}</button></div></div>}
      {errors.length > 0 && <div role="alert" tabIndex={-1} ref={summary}><p>{t('emailPage.validation.title')}</p><ul>{errors.map(issue => <li key={issue.field}><a href={'#' + id(issue.field)}>{t('emailPage.field.' + issue.field)}: {t('emailPage.validation.' + issue.message)}</a></li>)}</ul></div>}
      <button type="submit" className="button" disabled={blocked || conflict || !dirty}>{t(saving ? 'emailPage.saving' : 'emailPage.save')}</button>
    </section>
  </form>;
}
