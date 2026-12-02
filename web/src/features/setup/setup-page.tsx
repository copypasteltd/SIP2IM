import { useEffect, useId, useRef, useSyncExternalStore, type FormEvent, type InputHTMLAttributes } from 'react';
import { useTranslation } from 'react-i18next';
import { applyTheme, setThemePreference, subscribeTheme, themePreference, type ThemePreference } from '../../lib/theme';
import { setupCopy, setupLanguage, setupLanguages } from './setup-copy';
import type { SetupField } from './setup-model';
import type { SslMode } from './setup-api';
import { useSetup } from './use-setup';
import '../../styles/setup.css';

/** Mount under the existing AppProviders. Routing and setup gating belong to the app entry. */
export function SetupPage() {
  const { i18n } = useTranslation();
  const language = setupLanguage(i18n.resolvedLanguage ?? i18n.language);
  const copy = setupCopy[language];
  const theme = useSyncExternalStore(subscribeTheme, themePreference, () => 'system' as const);
  const setup = useSetup();
  const { draft, step, view, busy, errors } = setup;
  const prefix = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const errorSummary = useRef<HTMLDivElement>(null);
  const focusedValidation = useRef(-1);
  const fieldId = (field: SetupField) => prefix + '-' + field;
  const hasErrors = Object.values(errors).some(Boolean) || Boolean(setup.notice);
  useEffect(() => { applyTheme(); }, []);
  useEffect(() => { heading.current?.focus(); }, [step, view]);
  useEffect(() => {
    if (setup.validationRun === focusedValidation.current) return;
    focusedValidation.current = setup.validationRun;
    if (hasErrors) errorSummary.current?.focus();
  }, [setup.validationRun, hasErrors]);
  const field = (name: Exclude<SetupField, 'sslMode'>, options: InputHTMLAttributes<HTMLInputElement> = {}, help?: string) => {
    const error = errors[name];
    const id = fieldId(name);
    const described = [help ? id + '-help' : '', error ? id + '-error' : ''].filter(Boolean).join(' ') || undefined;
    return <div className="setup-field" key={name}>
      <label htmlFor={id}>{copy.labels[name]}</label>
      <input id={id} name={name} value={draft[name]} autoComplete="off" autoCapitalize="none" spellCheck={false}
        {...options} disabled={Boolean(busy)} aria-invalid={error ? true : undefined} aria-describedby={described}
        onChange={event => setup.update(name, event.target.value)} />
      {help && <p className="setup-help" id={id + '-help'}>{help}</p>}
      {error && <p className="setup-field-error" id={id + '-error'}>{copy.validation[error]}</p>}
    </div>;
  };
  const formSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    if (step === 3) void setup.submit(); else setup.go(step + 1);
  };
  const review = (fields: SetupField[]) => <dl className="setup-review">{fields.map(name => <div key={name}><dt>{copy.labels[name]}</dt><dd>{name === 'sslMode' ? copy.ssl[draft.sslMode] : draft[name]}</dd></div>)}</dl>;
  const done = view === 'complete';
  const stateTitle = done ? (setup.installedHere ? copy.completeTitle : copy.alreadyTitle) : view === 'unknown' ? copy.unknownTitle : view === 'blocked' ? copy.blockedTitle : view === 'waiting' ? copy.waitingTitle : copy.title;
  return <div className="setup-page" lang={language}>
    <a className="setup-skip" href={'#' + prefix + '-main'}>{copy.title}</a>
    <header className="setup-topbar">
      <div className="setup-brand"><img src="/sip2im-mark.png?v=soft-pillow-02" alt="" width="36" height="36" /><span>SIP2IM</span></div>
      <div className="setup-preferences">
        <label><span>{copy.language}</span><select value={language} onChange={event => { void i18n.changeLanguage(event.target.value); }}>
          {setupLanguages.map(value => <option key={value} value={value}>{({ 'zh-CN': '简体中文', 'zh-HK': '繁體中文（香港）', en: 'English', ru: 'Русский' })[value]}</option>)}
        </select></label>
        <label><span>{copy.appearance}</span><select value={theme} onChange={event => setThemePreference(event.target.value as ThemePreference)}>
          <option value="system">{copy.system}</option><option value="light">{copy.light}</option><option value="dark">{copy.dark}</option>
        </select></label>
      </div>
    </header>
    <main className="setup-main" id={prefix + '-main'}>
      {view === 'wizard' ? <>
        <div className="setup-intro"><p className="setup-eyebrow">{copy.firstRun}</p><h1>{copy.title}</h1><p>{copy.intro}</p></div>
        <div className="setup-layout">
          <nav className="setup-steps" aria-label={copy.title}><ol>{copy.steps.map((label, index) => <li key={label}>
            <button type="button" aria-current={index === step ? 'step' : undefined} disabled={Boolean(busy) || index > step} onClick={() => setup.go(index)}>
              <span className="setup-step-number" aria-hidden="true">{index < step ? '✓' : index + 1}</span><span><strong>{label}</strong><small>{copy.stepNotes[index]}</small></span>
            </button>
          </li>)}</ol><p className="setup-rail-note">{copy.postgresHelp}</p></nav>
          <section className="setup-panel" aria-labelledby={prefix + '-heading'} aria-busy={Boolean(busy)}>
            <div className="setup-panel-heading"><span className="setup-step-count">{step + 1} / 4</span><h2 id={prefix + '-heading'} tabIndex={-1} ref={heading}>{[copy.prepareTitle, copy.steps[1], copy.adminTitle, copy.reviewTitle][step]}</h2><p>{[copy.prepareIntro, copy.databaseHelp, copy.adminHelp, copy.reviewHelp][step]}</p></div>
            <form onSubmit={formSubmit} noValidate autoComplete="off">
              {hasErrors && <div className="setup-error-summary" role="alert" tabIndex={-1} ref={errorSummary}>
                <h3>{copy.errorTitle}</h3><ul>{Object.entries(errors).map(([name, error]) => error && <li key={name}><a href={'#' + fieldId(name as SetupField)} onClick={event => { event.preventDefault(); document.getElementById(fieldId(name as SetupField))?.focus(); }}>{copy.labels[name as SetupField]}: {copy.validation[error]}</a></li>)}</ul>
                {setup.notice && <p>{copy[setup.notice]}</p>}
              </div>}
              {setup.error && <p className="setup-message setup-message-error" role="alert">{copy.errors[setup.error]}</p>}
              <fieldset className="setup-fields" disabled={Boolean(busy)}>
                <legend className="setup-sr-only">{copy.steps[step]}</legend>
                {step === 0 && <>
                  <div className="setup-message"><span className="setup-message-symbol" aria-hidden="true">i</span><p>{copy.postgresHelp}</p></div>
                  {field('token', { type: 'password', maxLength: 4096, required: true }, copy.tokenHelp)}
                  <p className="setup-secret-note">{copy.secretsHelp}</p>
                </>}
                {step === 1 && <>
                  <div className="setup-field-pair">{field('host', { required: true, maxLength: 253 })}{field('databasePort', { inputMode: 'numeric', maxLength: 5, required: true })}</div>
                  <div className="setup-field-pair">{field('database', { required: true, maxLength: 63 })}{field('user', { required: true, maxLength: 63 })}</div>
                  {field('databasePassword', { type: 'password', required: true, maxLength: 4096 })}
                  <div className="setup-field"><label htmlFor={fieldId('sslMode')}>{copy.labels.sslMode}</label><select id={fieldId('sslMode')} value={draft.sslMode} onChange={event => setup.update('sslMode', event.target.value as SslMode)} aria-describedby={fieldId('sslMode') + '-help'}>
                    {(['disable', 'require', 'verify-full'] as const).map(value => <option key={value} value={value}>{copy.ssl[value]}</option>)}
                  </select><p className="setup-help" id={fieldId('sslMode') + '-help'}>{copy.sslHelp}</p></div>
                  <div className="setup-test"><button className="setup-button setup-button-secondary" type="button" onClick={() => void setup.test()} disabled={Boolean(busy)}>{busy === 'test' ? copy.testing : copy.test}</button><p role="status" className={setup.tested ? 'setup-test-ok' : 'setup-help'}>{setup.tested ? copy.tested : setup.testChanged ? copy.retest : copy.untested}</p></div>
                </>}
                {step === 2 && <>
                  {field('username', { autoComplete: 'username', required: true, maxLength: 128 })}
                  {field('password', { type: 'password', required: true, maxLength: 4096 }, copy.passwordHelp)}
                  {field('passwordConfirm', { type: 'password', required: true, maxLength: 4096 })}
                  <h3 className="setup-subheading">{copy.serverTitle}</h3>
                  {field('publicHost', { required: true, maxLength: 253 }, copy.publicHostHelp)}
                  <div className="setup-field-pair">{field('bindHost', { required: true, maxLength: 253, readOnly: true }, copy.listenerHelp)}{field('serverPort', { inputMode: 'numeric', required: true, maxLength: 5, readOnly: true }, copy.listenerHelp)}</div>
                  <p className="setup-help">{copy.bindHelp}</p>
                </>}
                {step === 3 && <>
                  <h3 className="setup-review-heading">{copy.steps[1]}</h3>{review(['host', 'databasePort', 'database', 'user', 'sslMode'])}
                  <p className="setup-test-ok" role="status">{setup.tested ? copy.tested : copy.testNeeded}</p>
                  <h3 className="setup-review-heading">{copy.steps[2]}</h3>{review(['username', 'publicHost', 'bindHost', 'serverPort'])}
                  <p className="setup-secret-note">{copy.credentialsHidden}</p>
                  <label className="setup-consent"><input type="checkbox" checked={setup.consent} onChange={event => setup.setConsent(event.target.checked)} /><span>{copy.consent}</span></label>
                  <p className="setup-message">{copy.handover}</p>
                </>}
              </fieldset>
              <div className="setup-actions">{step > 0 && <button className="setup-button setup-button-secondary" type="button" disabled={Boolean(busy)} onClick={() => setup.go(step - 1)}>{copy.back}</button>}
                <button className="setup-button setup-button-primary" type="submit" disabled={Boolean(busy) || (step === 1 && !setup.tested) || (step === 3 && (!setup.tested || !setup.consent))}>{busy === 'install' ? copy.submitting : step === 3 ? copy.install : copy.next}</button>
              </div>
            </form>
          </section>
        </div>
      </> : <section className="setup-panel setup-outcome" aria-busy={view === 'loading' || setup.reading || Boolean(busy)}>
        <img className="setup-outcome-mark" src="/sip2im-icon-192.png?v=soft-pillow-02" width="64" height="64" alt="" />
        <p className="setup-eyebrow">{copy.firstRun}</p><h1 tabIndex={-1} ref={heading}>{stateTitle}</h1>
        <p role={view === 'blocked' || view === 'error' ? 'alert' : 'status'}>{view === 'loading' ? copy.loading : view === 'error' ? copy.statusFailed : done ? (setup.installedHere ? copy.complete : copy.already) : view === 'unknown' ? copy.unknown : view === 'blocked' ? copy.blocked : copy.waiting}</p>
        {setup.error && !done && <p className="setup-message setup-message-error" role="alert">{copy.errors[setup.error]}</p>}
        {(view === 'waiting' || view === 'unknown') && <p className="setup-help">{copy.handover}</p>}
        <div className="setup-actions">{done ? <a className="setup-button setup-button-primary" href="/login">{copy.login}</a> : view !== 'loading' && <button className="setup-button setup-button-secondary" type="button" disabled={setup.reading || Boolean(busy)} onClick={() => void setup.refreshStatus()}>{copy.refresh}</button>}</div>
      </section>}
      <footer className="setup-footer"><span>SIP2IM</span><a href="/install-guide">{copy.guide}<span aria-hidden="true"> ↗</span></a></footer>
    </main>
  </div>;
}
