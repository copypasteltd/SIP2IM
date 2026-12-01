import { useEffect, useRef, useState, type ReactNode } from 'react';

type Entry = { id: string; label: string };

/** Left-hand index of the panels in a long form page (Graphite design spec §9, settings). */
export function SectionIndex({ label, children }: { label: string; children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  useEffect(() => {
    const node = body.current;
    if (!node) return;
    const read = () => {
      const found: Entry[] = [];
      node.querySelectorAll<HTMLElement>(':scope > .panel, :scope > form.panel, :scope > section').forEach((panel, i) => {
        const heading = panel.querySelector('h2');
        if (!heading?.textContent) return;
        if (!panel.id) panel.id = 'section-' + (i + 1);
        found.push({ id: panel.id, label: heading.textContent });
      });
      setEntries(current => current.length === found.length && current.every((e, i) => e.id === found[i]!.id && e.label === found[i]!.label) ? current : found);
    };
    read();
    const observer = new MutationObserver(read);
    observer.observe(node, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, []);
  return <div className="section-layout">
    <nav className="section-index" aria-label={label}>{entries.length > 1 && <ul>{entries.map(e => <li key={e.id}><a href={'#' + e.id}
      onClick={event => { event.preventDefault(); document.getElementById(e.id)?.scrollIntoView({ block: 'start' }); }}>{e.label}</a></li>)}</ul>}</nav>
    <div className="section-body" ref={body}>{children}</div>
  </div>;
}
