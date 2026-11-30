import importlib.util
import io
import os
import tempfile
import unittest
from contextlib import redirect_stderr
from pathlib import Path
from unittest.mock import AsyncMock, patch

from voipgw_tg import main
from voipgw_tg.backend import BackendUnavailable
from voipgw_tg.config import ConfigError, DEFAULT_SOCKET, PersistentSettings, _toml_loads, resolve_settings


class ConfigTests(unittest.TestCase):
    def test_no_config_keeps_legacy_default_and_environment_credentials(self):
        with patch('voipgw_tg.config._section', side_effect=AssertionError('implicit config read')):
            default = resolve_settings({})
            self.assertTrue(default.run)
            self.assertEqual(default.socket, DEFAULT_SOCKET)
            self.assertIsNone(default.api_id)
            self.assertIsNone(default.persistent)
            self.assertFalse(default.text_enabled)
            self.assertFalse(default.sms_commands_enabled)
            self.assertFalse(default.sms_forward_enabled)
            self.assertFalse(default.alert_push_enabled)
            self.assertFalse(default.notifications_enabled)
            legacy = resolve_settings({'TELEGRAM_API_ID': '008', 'TELEGRAM_API_HASH': 'fixture',
                                       'VOIPGW_TELEGRAM_SMS_COMMANDS_ENABLED': 'true'})
            self.assertFalse(legacy.sms_commands_enabled)
            self.assertEqual((legacy.api_id, legacy.api_hash), (8, 'fixture'))
            self.assertIsNone(legacy.persistent)

    def test_console_overlay_overrides_account_fields_but_not_the_socket(self):
        main = {'enabled': False, 'socket': '/main.sock', 'api_id': 0, 'api_hash': ''}
        overlay = {'enabled': True, 'socket': '/evil.sock', 'api_id': 7, 'api_hash': 'fixture-o'}
        def read(path):
            return dict(main if path == '/etc/x/config.toml' else overlay)
        with patch('voipgw_tg.config._telegram_section', side_effect=read), \
                patch('voipgw_tg.config.os.path.lexists', return_value=True):
            settings = resolve_settings({}, config='/etc/x/config.toml')
        self.assertTrue(settings.run)
        self.assertEqual((settings.socket, settings.api_id, settings.api_hash), ('/main.sock', 7, 'fixture-o'))

    def test_precedence_and_same_source_pairing(self):
        toml = {'enabled': True, 'socket': '/toml.sock', 'api_id': 8, 'api_hash': 'fixture-a'}
        env = {'VOIPGW_CONFIG': '/env.toml', 'VOIPGW_TELEGRAM_SOCKET': '/env.sock',
               'TELEGRAM_API_ID': '9', 'TELEGRAM_API_HASH': 'fixture-b'}
        with patch('voipgw_tg.config._section', return_value=toml) as read:
            settings = resolve_settings(env, config='/cli.toml', socket='/cli.sock')
            read.assert_called_once_with('/cli.toml', env)
            self.assertEqual((settings.socket, settings.api_id, settings.api_hash), ('/cli.sock', 9, 'fixture-b'))
            self.assertEqual(resolve_settings(env).socket, '/env.sock')
            self.assertEqual(resolve_settings({'VOIPGW_CONFIG': '/env.toml'}).socket, '/toml.sock')
            self.assertEqual(resolve_settings({'VOIPGW_CONFIG': '/env.toml'}).api_id, 8)
            with self.assertRaisesRegex(ConfigError, 'same source'):
                resolve_settings({'VOIPGW_CONFIG': '/env.toml', 'TELEGRAM_API_ID': '9'})
            with self.assertRaisesRegex(ConfigError, 'socket'):
                resolve_settings(env, socket='')

    def test_disabled_or_missing_telegram_section_is_not_overridden_by_env(self):
        for section in ({}, {'enabled': False, 'api_id': 0, 'api_hash': ''}):
            with patch('voipgw_tg.config._section', return_value=section):
                settings = resolve_settings({'TELEGRAM_API_ID': '8', 'TELEGRAM_API_HASH': 'fixture'}, config='/explicit.toml')
                self.assertFalse(settings.run)
                self.assertIsNone(settings.api_hash)

    def test_persistence_requires_exact_opt_in_and_account_identity(self):
        section = {'enabled': True, 'api_id': 8, 'api_hash': 'fixture',
                   'session_mode': 'persistent', 'session_dir': '/private/data', 'account_id': 42}
        with patch('voipgw_tg.config._section', return_value=section):
            settings = resolve_settings({}, config='/explicit.toml')
            self.assertEqual(settings.persistent, PersistentSettings('/private/data', 42))
            self.assertNotIn('fixture', repr(settings))
            self.assertNotIn('/private/data', repr(settings.persistent))
        for patch_values in ({'account_id': 0}, {'account_id': True}, {'account_id': '42'},
                             {'account_id': 2**63}, {'session_mode': 'memory'}, {'session_dir': './data'},
                             {'api_id': 0, 'api_hash': ''}, {'socket': 'relative.sock'},
                             {'socket': '/parent/../escape.sock'}):
            with self.subTest(patch_values=patch_values), patch('voipgw_tg.config._section', return_value={**section, **patch_values}):
                with self.assertRaises(ConfigError):
                    resolve_settings({}, config='/explicit.toml')

    def test_text_requires_exact_boolean_and_pinned_persistence(self):
        section = {'enabled': True, 'api_id': 8, 'api_hash': 'fixture', 'session_mode': 'persistent',
                   'session_dir': '/private/data', 'account_id': 42, 'text_enabled': True}
        with patch('voipgw_tg.config._section', return_value=section):
            self.assertTrue(resolve_settings({}, config='/explicit.toml').text_enabled)
        for overrides in ({'text_enabled': 'true'}, {'text_enabled': 1}, {'account_id': True},
                          {'account_id': -1}, {'session_mode': 'memory'}):
            with self.subTest(overrides=overrides), patch('voipgw_tg.config._section', return_value={**section, **overrides}):
                with self.assertRaises(ConfigError):
                    resolve_settings({}, config='/explicit.toml')

    def test_sms_commands_require_independent_boolean_and_enabled_pinned_text(self):
        section = {'enabled': True, 'api_id': 8, 'api_hash': 'fixture', 'session_mode': 'persistent',
                   'session_dir': '/private/data', 'account_id': 42, 'text_enabled': True}
        with patch('voipgw_tg.config._section', return_value=section):
            self.assertFalse(resolve_settings({}, config='/explicit.toml').sms_commands_enabled)
        opted_in = {**section, 'sms_commands_enabled': True}
        with patch('voipgw_tg.config._section', return_value=opted_in):
            self.assertTrue(resolve_settings({}, config='/explicit.toml').sms_commands_enabled)
        for overrides in ({'sms_commands_enabled': 'false'}, {'sms_commands_enabled': 1},
                          {'enabled': False}, {'text_enabled': False}, {'session_mode': 'memory'},
                          {'account_id': False}, {'session_dir': './data'}, {'socket': 'relative.sock'}):
            with self.subTest(overrides=overrides), patch('voipgw_tg.config._section', return_value={**opted_in, **overrides}):
                with self.assertRaises(ConfigError):
                    resolve_settings({}, config='/explicit.toml')
        for key in ('enabled', 'text_enabled'):
            with self.subTest(missing=key), patch('voipgw_tg.config._section',
                                                  return_value={k: v for k, v in opted_in.items() if k != key}):
                with self.assertRaises(ConfigError):
                    resolve_settings({}, config='/explicit.toml')

    def test_notification_opt_ins_require_independent_boolean_and_enabled_pinned_text(self):
        section = {'enabled': True, 'api_id': 8, 'api_hash': 'fixture', 'session_mode': 'persistent',
                   'session_dir': '/private/data', 'account_id': 42, 'text_enabled': True}
        with patch('voipgw_tg.config._section', return_value=section):
            defaults = resolve_settings({}, config='/explicit.toml')
            self.assertFalse(defaults.sms_forward_enabled)
            self.assertFalse(defaults.alert_push_enabled)
        opted_in = {**section, 'sms_forward_enabled': True, 'alert_push_enabled': True}
        with patch('voipgw_tg.config._section', return_value=opted_in):
            settings = resolve_settings({}, config='/explicit.toml')
            self.assertTrue(settings.sms_forward_enabled)
            self.assertTrue(settings.alert_push_enabled)
            self.assertTrue(settings.notifications_enabled)
        for overrides in ({'sms_forward_enabled': 'true'}, {'sms_forward_enabled': 1},
                          {'alert_push_enabled': 'false'}, {'alert_push_enabled': 1},
                          {'enabled': False}, {'text_enabled': False}, {'session_mode': 'memory'},
                          {'account_id': False}, {'session_dir': './data'}):
            with self.subTest(overrides=overrides), patch('voipgw_tg.config._section', return_value={**opted_in, **overrides}):
                with self.assertRaises(ConfigError):
                    resolve_settings({}, config='/explicit.toml')

    def test_bad_toml_and_cli_errors_are_redacted(self):
        if importlib.util.find_spec('tomllib') or importlib.util.find_spec('tomli'):
            with self.assertRaises(ConfigError) as error:
                _toml_loads('owner-fixture-value=')
            self.assertNotIn('owner-fixture-value', str(error.exception))
        output = io.StringIO()
        with patch('sys.argv', ['adapter', '--unexpected=private-input']), redirect_stderr(output), self.assertRaises(SystemExit):
            main.main()
        self.assertNotIn('private-input', output.getvalue())

    def test_missing_toml_parser_is_explicit_not_a_silent_fallback(self):
        with patch.dict('sys.modules', {'tomllib': None, 'tomli': None}), self.assertRaisesRegex(ConfigError, 'optional tomli'):
            _toml_loads('')

    @unittest.skipUnless(os.name == 'posix' and hasattr(os, 'O_NOFOLLOW'), 'requires POSIX owner-only files')
    @unittest.skipUnless(importlib.util.find_spec('tomllib') or importlib.util.find_spec('tomli'), 'TOML parser unavailable')
    def test_reads_shared_private_toml_and_refuses_link_and_exposed_mode(self):
        with tempfile.TemporaryDirectory() as path:
            directory = Path(path).resolve()
            config = directory / 'fixture.toml'
            config.write_text('[database]\npassword = "fixture-only"\n[adapters.telegram]\nenabled = true\nsocket = "/fixture.sock"\napi_id = 0\napi_hash = ""\nsms_commands_enabled = false\n', encoding='utf-8')
            config.chmod(0o600)
            settings = resolve_settings({}, config=str(config))
            self.assertEqual(settings.socket, '/fixture.sock')
            self.assertFalse(settings.sms_commands_enabled)
            for alias in (directory / 'link.toml', directory / 'hardlink.toml'):
                if alias.name.startswith('hard'):
                    alias.hardlink_to(config)
                else:
                    alias.symlink_to(config)
                with self.assertRaises(ConfigError):
                    resolve_settings({}, config=str(alias))
                alias.unlink()
            with self.assertRaises(ConfigError):
                resolve_settings({}, config=f'{directory}/../{directory.name}/fixture.toml')
            config.chmod(0o644)
            with self.assertRaises(ConfigError):
                resolve_settings({}, config=str(config))


class StartupSelectionTests(unittest.IsolatedAsyncioTestCase):
    async def test_disabled_mode_does_not_construct_ipc(self):
        with patch('voipgw_tg.main.AdapterClient') as ipc, patch('voipgw_tg.main.create_backend') as backend:
            await main.run_adapter(main.Settings(False))
            ipc.assert_not_called()
            backend.assert_not_called()

    async def test_entry_point_passes_text_and_sms_flags_and_verified_ipc_scope(self):
        persistent = PersistentSettings('/private/data', 42)
        settings = main.Settings(True, api_id=8, api_hash='fixture', persistent=persistent,
                                 text_enabled=True, sms_commands_enabled=True,
                                 sms_forward_enabled=True, alert_push_enabled=True)
        with patch('voipgw_tg.main.AdapterClient') as ipc, patch('voipgw_tg.main.create_backend') as backend:
            ipc.return_value.run = AsyncMock()
            backend.return_value.close = AsyncMock()
            await main.run_adapter(settings)
            ipc.assert_called_once_with(DEFAULT_SOCKET, require_owner_peer=True)
            backend.assert_called_once_with(8, 'fixture', ipc.return_value.send, persistent=persistent,
                                            text_enabled=True, text_scope=ipc.return_value.text_scope,
                                            sms_commands_enabled=True, sms_forward_enabled=True,
                                            alert_push_enabled=True)

    async def test_missing_backend_and_missing_credentials_remain_ipc_only(self):
        for settings in (main.Settings(True), main.Settings(True, api_id=8, api_hash='fixture')):
            with patch('voipgw_tg.main.AdapterClient') as ipc, patch('voipgw_tg.main.create_backend', side_effect=BackendUnavailable) as backend:
                ipc.return_value.run = AsyncMock()
                await main.run_adapter(settings)
                ipc.return_value.run.assert_awaited_once()
                self.assertEqual(backend.call_count, int(settings.api_id is not None))
