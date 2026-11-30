"""Resolve only the Telegram section of an explicitly selected private TOML file."""
import os
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from .private_files import read_private_path

DEFAULT_SOCKET = '/run/voip-gateway/adapter-telegram.sock'
_MAX_CONFIG = 256 * 1024
_CONFIG_KEYS = frozenset({'enabled', 'socket', 'api_id', 'api_hash', 'session_mode', 'session_dir', 'account_id',
                          'text_enabled', 'sms_commands_enabled', 'sms_forward_enabled',
                          'alert_push_enabled'})


class ConfigError(ValueError):
    """Messages never contain input paths, keys, values, or parser excerpts."""


@dataclass(frozen=True, repr=False)
class PersistentSettings:
    directory: str
    account_id: int


@dataclass(frozen=True, repr=False)
class Settings:
    run: bool
    socket: str = DEFAULT_SOCKET
    api_id: int | None = None
    api_hash: str | None = None
    persistent: PersistentSettings | None = None
    text_enabled: bool = False
    sms_commands_enabled: bool = False
    sms_forward_enabled: bool = False
    alert_push_enabled: bool = False

    @property
    def notifications_enabled(self) -> bool:
        return self.sms_forward_enabled or self.alert_push_enabled


def _toml_loads(text: str) -> dict[str, Any]:
    try:
        import tomllib as toml
    except ImportError:
        try:
            import tomli as toml
        except ImportError:
            raise ConfigError('TOML support requires Python 3.11+ or the optional tomli parser') from None
    try:
        return toml.loads(text)
    except Exception:
        raise ConfigError('invalid Telegram TOML configuration') from None


def _telegram_section(path: str) -> dict[str, Any]:
    try:
        text = read_private_path(path, _MAX_CONFIG).decode('utf-8')
    except (OSError, ValueError):
        raise ConfigError('Telegram configuration must be a readable owner-only POSIX file') from None
    document = _toml_loads(text)
    adapters = document.get('adapters', {})
    if not isinstance(adapters, dict):
        raise ConfigError('invalid Telegram configuration section')
    section = adapters.get('telegram', {})
    if not isinstance(section, dict) or section.keys() - _CONFIG_KEYS:
        raise ConfigError('invalid Telegram configuration section')
    return section


def platform_overlay_path(config_path: str, env: Mapping[str, str]) -> str:
    """The admin console (D10) writes account settings to a private overlay next to the main file."""
    return env.get('VOIPGW_PLATFORM_CONFIG') or os.path.join(os.path.dirname(config_path), 'platforms.toml')


def _section(path: str, env: Mapping[str, str] = {}) -> dict[str, Any]:
    section = dict(_telegram_section(path))
    overlay = platform_overlay_path(path, env)
    if os.path.lexists(overlay):
        extra = _telegram_section(overlay)
        extra.pop('socket', None)  # The IPC address always comes from the main file.
        section.update(extra)
    return section


def is_account_id(value: object) -> bool:
    return type(value) is int and 0 < value < 2**63


def _credentials(env: Mapping[str, str], section: dict[str, Any]) -> tuple[int | None, str | None]:
    if 'TELEGRAM_API_ID' in env or 'TELEGRAM_API_HASH' in env:
        raw_id, api_hash = env.get('TELEGRAM_API_ID', ''), env.get('TELEGRAM_API_HASH', '')
        if not raw_id and not api_hash:
            return None, None
        if not raw_id or not api_hash:
            raise ConfigError('both Telegram API settings are required from the same source')
        digits = raw_id.lstrip('0')
        if not digits or len(digits) > 10 or not digits.isascii() or not digits.isdecimal():
            raise ConfigError('Telegram API ID must be a positive integer')
        api_id = int(digits)
    else:
        api_id, api_hash = section.get('api_id', 0), section.get('api_hash', '')
        if type(api_id) is not int or not isinstance(api_hash, str):
            raise ConfigError('invalid Telegram API settings')
        if api_id == 0 and api_hash == '':
            return None, None
        if api_id == 0 or api_hash == '':
            raise ConfigError('both Telegram API settings are required from the same source')
    if not 0 < api_id < 2**31:
        raise ConfigError('Telegram API ID must be a positive 32-bit integer')
    if not api_hash.isascii() or any(not 33 <= ord(char) <= 126 for char in api_hash):
        raise ConfigError('invalid Telegram API hash')
    return api_id, api_hash


def resolve_settings(env: Mapping[str, str], *, config: str | None = None, socket: str | None = None) -> Settings:
    config_path = config if config is not None else env.get('VOIPGW_CONFIG')
    section = _section(config_path, env) if config_path is not None else {}
    enabled = section.get('enabled', config_path is None)
    if type(enabled) is not bool:
        raise ConfigError('Telegram enabled flag must be a boolean')
    text_enabled = section.get('text_enabled', False)
    if type(text_enabled) is not bool:
        raise ConfigError('Telegram text_enabled must be a boolean')
    sms_commands_enabled = section.get('sms_commands_enabled', False)
    if type(sms_commands_enabled) is not bool:
        raise ConfigError('Telegram sms_commands_enabled must be a boolean')
    if sms_commands_enabled and not (enabled and text_enabled):
        raise ConfigError('Telegram sms_commands_enabled requires enabled and text_enabled')
    sms_forward_enabled = section.get('sms_forward_enabled', False)
    if type(sms_forward_enabled) is not bool:
        raise ConfigError('Telegram sms_forward_enabled must be a boolean')
    alert_push_enabled = section.get('alert_push_enabled', False)
    if type(alert_push_enabled) is not bool:
        raise ConfigError('Telegram alert_push_enabled must be a boolean')
    if (sms_forward_enabled or alert_push_enabled) and not (enabled and text_enabled):
        raise ConfigError('Telegram notification opt-ins require enabled and text_enabled')
    if not enabled and not text_enabled:
        return Settings(run=False)

    address = socket if socket is not None else env.get('VOIPGW_TELEGRAM_SOCKET', section.get('socket', DEFAULT_SOCKET))
    if (not isinstance(address, str) or not address or address != address.strip()
            or any(ord(char) < 32 or ord(char) == 127 for char in address)):
        raise ConfigError('invalid Telegram IPC socket address')
    api_id, api_hash = _credentials(env, section)
    mode = section.get('session_mode', 'memory')
    if mode == 'memory':
        if text_enabled:
            raise ConfigError('Telegram text_enabled requires persistent mode')
        if 'session_dir' in section or 'account_id' in section:
            raise ConfigError('Telegram session settings require explicit persistent mode')
        persistent = None
    elif mode == 'persistent':
        directory, account_id = section.get('session_dir'), section.get('account_id')
        if (not isinstance(directory, str) or not directory.startswith('/')
                or not is_account_id(account_id) or api_id is None):
            raise ConfigError('persistent Telegram mode requires an absolute private directory, account ID and API settings')
        if not address.startswith('/') or address.startswith('//') or '..' in address.split('/') or '\\' in address:
            raise ConfigError('persistent Telegram mode requires an absolute local IPC socket path')
        persistent = PersistentSettings(directory, account_id)
    else:
        raise ConfigError('invalid Telegram session mode')
    if not enabled:
        return Settings(run=False)
    return Settings(True, address, api_id, api_hash, persistent, text_enabled=text_enabled,
                    sms_commands_enabled=sms_commands_enabled, sms_forward_enabled=sms_forward_enabled,
                    alert_push_enabled=alert_push_enabled)
