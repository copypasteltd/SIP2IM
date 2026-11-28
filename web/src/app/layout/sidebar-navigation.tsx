import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router-dom';

// Keep in step with the shell layout breakpoint in styles/index.css.
const narrowQuery = '(max-width: 860px)';

function subscribeToViewport(onChange: () => void) {
  const media = window.matchMedia?.(narrowQuery);
  media?.addEventListener('change', onChange);
  return () => media?.removeEventListener('change', onChange);
}

function isNarrowViewport() {
  return window.matchMedia?.(narrowQuery).matches ?? false;
}

export function SidebarNavigation({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const location = useLocation();
  const narrow = useSyncExternalStore(subscribeToViewport, isNarrowViewport);
  const [expanded, setExpanded] = useState(false);
  const open = narrow && expanded;
  const navId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const nav = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    // Close on committed navigation (including same-route selections and history)
    // or a breakpoint change. Move focus only if it would be hidden by closing.
    if (narrow && nav.current?.contains(document.activeElement)) trigger.current?.focus();
    setExpanded(false);
  }, [location, narrow]);

  useEffect(() => {
    if (!open) return;
    function dismiss(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      // The disclosure is non-modal: leave keys in unrelated controls alone.
      const target = event.target;
      if (target !== trigger.current && !(target instanceof Node && nav.current?.contains(target))) return;
      event.preventDefault();
      trigger.current?.focus();
      setExpanded(false);
    }
    document.addEventListener('keydown', dismiss);
    return () => document.removeEventListener('keydown', dismiss);
  }, [open]);

  return <>
    <button type="button" className="sidebar-nav-toggle" ref={trigger} hidden={!narrow}
      aria-expanded={open} aria-controls={navId} onClick={event => {
        if (open && nav.current?.contains(document.activeElement)) event.currentTarget.focus();
        setExpanded(current => !current);
      }}>
      {t('navigationToggle')}
      <svg aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor">
        <path d="m4 6 4 4 4-4" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
      </svg>
    </button>
    <nav id={navId} className="sidebar-navigation" ref={nav} aria-label={t('navigation')} hidden={narrow && !open}>
      <div className="nav-label">{t('workspace')}</div>
      <div className="nav-list">{children}</div>
    </nav>
  </>;
}
