import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parse } from 'smol-toml';

/**
 * Platform account settings are edited in the admin console (D10) and kept in a private
 * TOML overlay next to the main configuration. The overlay only supplies [adapters.*]
 * fields; sockets and everything else stay in the main file.
 */
export type TelegramAccountSettings = {
  enabled: boolean; apiId: number | null; apiHashSet: boolean; accountId: number | null;
  textEnabled: boolean; smsCommandsEnabled: boolean; smsForwardEnabled: boolean; alertPushEnabled: boolean;
};
export type QqAccountSettings = { enabled: boolean; smsCommandsEnabled: boolean; smsForwardEnabled: boolean };
export type PlatformAccountSettings = { telegram: TelegramAccountSettings; qq: QqAccountSettings };
export type TelegramAccountInput = Omit<TelegramAccountSettings, 'apiHashSet'> & { apiHash?: string };
export type PlatformAccountInput = { telegram: TelegramAccountInput; qq: QqAccountSettings };

const overlayKeys = {
  telegram: new Set(['enabled', 'api_id', 'api_hash', 'session_mode', 'session_dir', 'account_id', 'text_enabled',
    'sms_commands_enabled', 'sms_forward_enabled', 'alert_push_enabled']),
  qq: new Set(['enabled', 'sms_commands_enabled', 'sms_forward_enabled']),
} as const;

export function platformConfigPath(mainConfigPath: string, env: NodeJS.ProcessEnv = process.env): string {
  return env.VOIPGW_PLATFORM_CONFIG ?? join(dirname(mainConfigPath), 'platforms.toml');
}

export function telegramSessionDir(mainConfigPath: string, env: NodeJS.ProcessEnv = process.env): string {
  return env.VOIPGW_TELEGRAM_SESSION_DIR ?? join(dirname(mainConfigPath), 'telegram-session');
}

type Overlay = { telegram: Record<string, unknown>; qq: Record<string, unknown> };

/** Missing overlay means nothing configured in the console yet. Unknown keys are ignored. */
export async function readPlatformOverlay(path: string): Promise<Overlay> {
  let text: string;
  try { text = await readFile(path, 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { telegram: {}, qq: {} };
    throw error;
  }
  const document = parse(text) as { adapters?: Record<string, unknown> };
  const pick = (name: 'telegram' | 'qq') => {
    const section = document.adapters?.[name];
    if (!section || typeof section !== 'object' || Array.isArray(section)) return {};
    return Object.fromEntries(Object.entries(section).filter(([key]) => overlayKeys[name].has(key)));
  };
  return { telegram: pick('telegram'), qq: pick('qq') };
}

export function mergePlatformOverlay(input: unknown, overlay: Overlay): unknown {
  if (!input || typeof input !== 'object') return input;
  const root = input as { adapters?: Record<string, Record<string, unknown>> };
  if (!root.adapters || typeof root.adapters !== 'object') return input;
  const adapters = { ...root.adapters };
  for (const name of ['telegram', 'qq'] as const) {
    if (Object.keys(overlay[name]).length) adapters[name] = { ...(adapters[name] ?? {}), ...overlay[name] };
  }
  return { ...root, adapters };
}

export function describeOverlay(overlay: Overlay): PlatformAccountSettings {
  const t = overlay.telegram;
  const int = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
  return {
    telegram: {
      enabled: t.enabled === true, apiId: int(t.api_id),
      apiHashSet: typeof t.api_hash === 'string' && t.api_hash.length > 0,
      accountId: int(t.account_id), textEnabled: t.text_enabled === true,
      smsCommandsEnabled: t.sms_commands_enabled === true, smsForwardEnabled: t.sms_forward_enabled === true,
      alertPushEnabled: t.alert_push_enabled === true,
    },
    qq: { enabled: overlay.qq.enabled === true, smsCommandsEnabled: overlay.qq.sms_commands_enabled === true,
      smsForwardEnabled: overlay.qq.sms_forward_enabled === true },
  };
}

export class PlatformConfigInvalid extends Error {}

const quote = (value: string) => JSON.stringify(value);

/** Validates the same dependencies the Core and adapter enforce, then renders the overlay. */
export function renderPlatformOverlay(input: PlatformAccountInput, previous: Overlay, sessionDir: string): string {
  const t = input.telegram;
  const apiHash = t.apiHash && t.apiHash.length ? t.apiHash : (typeof previous.telegram.api_hash === 'string' ? previous.telegram.api_hash : '');
  if (apiHash && (!/^[\x21-\x7e]{1,128}$/.test(apiHash))) throw new PlatformConfigInvalid('apiHash');
  if (t.apiId !== null && !(Number.isInteger(t.apiId) && t.apiId > 0 && t.apiId < 2 ** 31)) throw new PlatformConfigInvalid('apiId');
  if (t.accountId !== null && !(Number.isSafeInteger(t.accountId) && t.accountId > 0)) throw new PlatformConfigInvalid('accountId');
  if (t.enabled && (t.apiId === null || !apiHash)) throw new PlatformConfigInvalid('credentials');
  const features = t.smsCommandsEnabled || t.smsForwardEnabled || t.alertPushEnabled;
  if (features && !t.textEnabled) throw new PlatformConfigInvalid('textEnabled');
  if (t.textEnabled && (!t.enabled || t.accountId === null)) throw new PlatformConfigInvalid('accountId');
  const persistent = t.accountId !== null && t.apiId !== null && !!apiHash;
  const lines = [
    '# Written by the admin console (D10). Owner-only; do not edit while services run.',
    '[adapters.telegram]',
    'enabled = ' + t.enabled,
    'api_id = ' + (t.apiId ?? 0),
    'api_hash = ' + quote(apiHash),
    'session_mode = ' + quote(persistent ? 'persistent' : 'memory'),
    ...(persistent ? ['session_dir = ' + quote(sessionDir), 'account_id = ' + t.accountId] : []),
    'text_enabled = ' + (persistent && t.textEnabled),
    'sms_commands_enabled = ' + (persistent && t.smsCommandsEnabled),
    'sms_forward_enabled = ' + (persistent && t.smsForwardEnabled),
    'alert_push_enabled = ' + (persistent && t.alertPushEnabled),
    '',
    '[adapters.qq]',
    'enabled = ' + input.qq.enabled,
    'sms_commands_enabled = ' + (input.qq.enabled && input.qq.smsCommandsEnabled),
    'sms_forward_enabled = ' + (input.qq.enabled && input.qq.smsForwardEnabled),
    '',
  ];
  return lines.join('\n');
}

export async function writePlatformOverlay(path: string, text: string, sessionDir: string): Promise<void> {
  await mkdir(sessionDir, { recursive: true, mode: 0o700 });
  const temporary = path + '.next';
  await writeFile(temporary, text, { mode: 0o600 });
  await rename(temporary, path);
}
