import { useEffect, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { applyTheme, setThemePreference, subscribeTheme, themePreference, type ThemePreference } from '../lib/theme';
import { guideCopy } from './setup/guide-copy';
import { setupCopy, setupLanguage, setupLanguages } from './setup/setup-copy';
import '../styles/setup.css';
/** Static instructions only. This page never reads a token, executes commands or calls setup APIs. */
export function InstallGuidePage() {
  const { i18n } = useTranslation();
  const language = setupLanguage(i18n.resolvedLanguage ?? i18n.language);
  const copy = guideCopy[language];
  const common = setupCopy[language];
  const theme = useSyncExternalStore(subscribeTheme, themePreference, () => 'system' as const);
  useEffect(() => { applyTheme(); }, []);
  const sections = [copy.prepare, copy.run, copy.tunnel, copy.token, copy.wizard, copy.finish, copy.backup];
  return <div className="setup-page" lang={language}>
    <a className="setup-skip" href="#install-guide-main">{copy.title}</a>
    <header className="setup-topbar"><div className="setup-brand"><img src="/sip2im-mark.png?v=soft-pillow-02" alt="" width="36" height="36" /><span>SIP2IM</span></div>
      <div className="setup-preferences"><label><span>{common.language}</span><select value={language} onChange={event => { void i18n.changeLanguage(event.target.value); }}>
        {setupLanguages.map(value => <option key={value} value={value}>{({ 'zh-CN': '简体中文', 'zh-HK': '繁體中文（香港）', en: 'English', ru: 'Русский' })[value]}</option>)}
      </select></label><label><span>{common.appearance}</span><select value={theme} onChange={event => setThemePreference(event.target.value as ThemePreference)}><option value="system">{common.system}</option><option value="light">{common.light}</option><option value="dark">{common.dark}</option></select></label></div>
    </header>
    <main className="setup-main setup-guide" id="install-guide-main"><div className="setup-intro"><p className="setup-eyebrow">SIP2IM / INSTALL</p><h1>{copy.title}</h1><p>{copy.intro}</p><div className="setup-guide-links"><a className="setup-button setup-button-primary" href="/setup">{copy.openSetup}</a><a className="setup-button setup-button-secondary" href="/login">{copy.login}</a></div></div>
      <div className="setup-guide-layout"><nav className="setup-guide-index" aria-label={copy.contents}><h2>{copy.contents}</h2><ol>{sections.map((title, index) => <li key={title}><a href={'#install-section-' + index}>{title}</a></li>)}</ol></nav>
        <article className="setup-panel setup-guide-article">
          <section id="install-section-0"><h2>{copy.prepare}</h2><p>{copy.prepareText}</p></section>
          <section id="install-section-1"><h2>{copy.run}</h2><p>{copy.runText}</p><p className="setup-help">{copy.commandNote}</p><h3>Linux</h3><pre><code>./sip2im serve --data-dir ./data</code></pre><h3>Windows PowerShell</h3><pre><code>{String.raw`.\sip2im.exe serve --data-dir .\data`}</code></pre></section>
          <section id="install-section-2"><h2>{copy.tunnel}</h2><p>{copy.tunnelText}</p><pre><code>ssh -L 47860:127.0.0.1:47860 user@server</code></pre></section>
          <section id="install-section-3"><h2>{copy.token}</h2><p>{copy.tokenText}</p></section>
          <section id="install-section-4"><h2>{copy.wizard}</h2><ol>{copy.wizardItems.map(item => <li key={item}>{item}</li>)}</ol></section>
          <section id="install-section-5"><h2>{copy.finish}</h2><p>{copy.finishText}</p></section>
          <section id="install-section-6"><h2>{copy.backup}</h2><p>{copy.backupText}</p></section>
          <a className="setup-guide-source" href="https://github.com/copypasteltd/SIP2IM/blob/main/docs/INSTALL.md" rel="noreferrer">{copy.fullGuide}<span aria-hidden="true"> ↗</span></a>
        </article>
      </div>
      <footer className="setup-footer"><span>SIP2IM</span><a href="/setup">{copy.openSetup}</a></footer>
    </main>
  </div>;
}
