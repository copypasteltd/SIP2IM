import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { Icon, type IconName } from '../../components/ui/icon';
import { cycleTheme } from '../../lib/theme';

export type PaletteRoute = { route: string; icon: IconName; key: string };
type Item = { id: string; label: string; icon: IconName; hint?: string; run: () => void };

/** Ctrl/⌘ K command palette (Graphite design spec §8.7): jump to a page or run a common action. */
export function CommandPalette({ routes, open, onClose }: { routes: readonly PaletteRoute[]; open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const restore = useRef<Element | null>(null);
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const items = useMemo<Item[]>(() => [
    ...routes.map(r => ({ id: r.route, label: t(r.route), icon: r.icon, hint: 'G ' + r.key.toUpperCase(), run: () => navigate('/' + r.route) })),
    { id: 'send-sms', label: t('shell.sendSms'), icon: 'sms' as const, run: () => navigate('/sms') },
    { id: 'theme', label: t('shell.toggleTheme'), icon: 'sun' as const, run: () => { cycleTheme(); } },
  ], [routes, t, navigate]);
  const filtered = items.filter(item => !query.trim() || (item.label + ' ' + item.id).toLowerCase().includes(query.trim().toLowerCase()));

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (open && !node.open) {
      restore.current = document.activeElement;
      setQuery(''); setActive(0);
      if (typeof node.showModal === 'function') node.showModal(); else node.setAttribute('open', '');
      requestAnimationFrame(() => input.current?.focus());
    } else if (!open && node.open) {
      if (typeof node.close === 'function') node.close(); else node.removeAttribute('open');
      if (restore.current instanceof HTMLElement) restore.current.focus();
    }
  }, [open]);

  function run(item: Item | undefined) { if (!item) return; onClose(); item.run(); }

  return <dialog ref={dialog} className="palette" aria-label={t('shell.palette')} onCancel={event => { event.preventDefault(); onClose(); }}>
    {open && <div className="palette-body">
      <div className="palette-search"><Icon name="search"/>
        <input ref={input} value={query} placeholder={t('shell.paletteHint')} aria-label={t('shell.palette')} role="combobox" aria-expanded="true"
          aria-controls={listId} aria-activedescendant={filtered[active] ? listId + '-' + filtered[active]!.id : undefined}
          onChange={event => { setQuery(event.currentTarget.value); setActive(0); }}
          onKeyDown={event => {
            if (event.key === 'ArrowDown') { event.preventDefault(); setActive(i => Math.min(i + 1, filtered.length - 1)); }
            else if (event.key === 'ArrowUp') { event.preventDefault(); setActive(i => Math.max(i - 1, 0)); }
            else if (event.key === 'Enter') { event.preventDefault(); run(filtered[active]); }
          }}/>
        <kbd>Esc</kbd></div>
      <ul className="palette-list" id={listId} role="listbox">
        {filtered.map((item, index) => <li key={item.id} id={listId + '-' + item.id} role="option" aria-selected={index === active}
          tabIndex={-1} onMouseEnter={() => setActive(index)} onClick={() => run(item)} onKeyDown={event => { if (event.key === 'Enter') run(item); }}>
          <Icon name={item.icon}/><span>{item.label}</span>{item.hint && <kbd aria-hidden="true">{item.hint}</kbd>}
        </li>)}
        {filtered.length === 0 && <li className="palette-empty" role="presentation">{t('shell.paletteEmpty')}</li>}
      </ul>
    </div>}
  </dialog>;
}
