/** Theme preference (Graphite design spec §2): system | light | dark, stored in localStorage. */
export type ThemePreference = 'system' | 'light' | 'dark';
const KEY = 'voip.theme';
const listeners = new Set<() => void>();

export function themePreference(): ThemePreference {
  try {
    const saved = localStorage.getItem(KEY);
    return saved === 'light' || saved === 'dark' ? saved : 'system';
  } catch { return 'system'; }
}

function systemDark(): boolean {
  return typeof window !== 'undefined' && (window.matchMedia?.('(prefers-color-scheme: light)').matches ? false : true);
}

/** The theme actually shown. With no system preference the brand default is dark. */
export function resolvedTheme(preference = themePreference()): 'light' | 'dark' {
  return preference === 'system' ? (systemDark() ? 'dark' : 'light') : preference;
}

export function applyTheme(preference = themePreference()): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (preference === 'system') delete root.dataset.theme; else root.dataset.theme = preference;
  let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) { meta = document.createElement('meta'); meta.name = 'theme-color'; document.head.appendChild(meta); }
  meta.content = resolvedTheme(preference) === 'dark' ? '#0F1013' : '#F6F7F8';
}

export function setThemePreference(preference: ThemePreference): void {
  try { if (preference === 'system') localStorage.removeItem(KEY); else localStorage.setItem(KEY, preference); } catch { /* private mode */ }
  applyTheme(preference);
  for (const listener of listeners) listener();
}

/** system → light → dark → system */
export function cycleTheme(): ThemePreference {
  const order: ThemePreference[] = ['system', 'light', 'dark'];
  const next = order[(order.indexOf(themePreference()) + 1) % order.length]!;
  setThemePreference(next);
  return next;
}

export function subscribeTheme(listener: () => void): () => void {
  listeners.add(listener);
  const media = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-color-scheme: light)') : undefined;
  const onSystem = () => { if (themePreference() === 'system') { applyTheme('system'); listener(); } };
  media?.addEventListener?.('change', onSystem);
  return () => { listeners.delete(listener); media?.removeEventListener?.('change', onSystem); };
}
