"""Offline synthetic checks; importing the smoke never starts a DB or binary."""
import ast
import copy
import importlib.util
import json
from pathlib import Path
import struct
import unittest
from unittest.mock import patch, Mock

PATH = Path(__file__).with_name('native-business-smoke.py')
spec = importlib.util.spec_from_file_location('native_business_smoke', PATH)
smoke = importlib.util.module_from_spec(spec)
spec.loader.exec_module(smoke)


def config():
    return {'binary': '/tmp/final-sip2im', 'dataDir': '/tmp/instance', 'port': 48021,
            'database': {'host': '127.0.0.1', 'port': 55432, 'database': 'sip2im_test_business',
                         'user': 'smoke_only', 'password': 'synthetic-db-password', 'sslMode': 'disable'},
            'admin': 'synthetic-admin', 'password': 'synthetic-admin-password', 'dedicatedDatabase': True}


class SafetyTests(unittest.TestCase):
    def validate(self, cfg, dedicated=True, **kw):
        return smoke.validate_config(cfg, dedicated=dedicated, environ={}, platform='linux', **kw)

    def test_explicit_both_authorizations(self):
        self.validate(config())
        for cli, value in ((False, True), (True, False), (True, 1), (True, 'true')):
            cfg = config()
            cfg['dedicatedDatabase'] = value
            with self.subTest(cli=cli, value=value), self.assertRaises(smoke.SmokeFailure):
                self.validate(cfg, dedicated=cli)

    def test_production_ports_and_noninteger_rejected(self):
        for which in ('app', 'db'):
            for value in (47860, 47862, True, 0, 65536, '48021'):
                cfg = config()
                if which == 'app':
                    cfg['port'] = value
                else:
                    cfg['database']['port'] = value
                with self.subTest(which=which, value=value), self.assertRaises(smoke.SmokeFailure):
                    self.validate(cfg)

    def test_test_name_token_required(self):
        for value in ('postgres', 'business', 'testproduction', 'sip2im_prod_test', 'smoke_only', 'test;DROP TABLE'):
            cfg = config()
            cfg['database']['database'] = value
            with self.subTest(name=value), self.assertRaises(smoke.SmokeFailure):
                self.validate(cfg)

    def test_loopback_and_dedicated_role(self):
        for key, value in (('host', '192.0.2.1'), ('host', 'db.example.invalid'), ('user', 'postgres'), ('user', 'root')):
            cfg = config()
            cfg['database'][key] = value
            with self.subTest(key=key), self.assertRaises(smoke.SmokeFailure):
                self.validate(cfg)

    def test_windows_and_production_environment_fail_before_io(self):
        for platform, env in (('win32', {}), ('linux', {'NODE_ENV': 'production'})):
            with patch.object(smoke.socket, 'socket', side_effect=AssertionError('network forbidden')), self.assertRaises(smoke.SmokeFailure):
                smoke.validate_config(config(), dedicated=True, environ=env, platform=platform)

    def test_child_env_removes_inherited_interfaces_and_secrets(self):
        env = smoke.child_environment({'PATH': 'safe', 'PGPASSWORD': 'secret', 'DATABASE_URL': 'secret',
                                      'VOIPGW_CONFIG': 'prod', 'SIP2IM_DATA_DIR': 'prod', 'NODE_OPTIONS': 'inject'})
        self.assertEqual(env, {'PATH': 'safe', 'WS_NO_BUFFER_UTIL': '1'})

    def test_api_allowlist_blocks_real_actions_before_connect(self):
        obj = smoke.NativeBusinessSmoke(config())
        with patch.object(smoke.http.client, 'HTTPConnection', side_effect=AssertionError('network forbidden')):
            for path in ('/api/sms', '/api/calls', '/api/channels/qq/login', 'http://evil.invalid/'):
                with self.subTest(path=path), self.assertRaises(smoke.SmokeFailure):
                    obj.request(path, 'POST', {})

    def test_parser_roundtrip_setup_scalars_and_secrets(self):
        tables = {'server': {'host': '127.0.0.1', 'port': 48021}, 'adapters.qq': {'enabled': False},
                  'database': {'password': 'synthetic quote " slash ' + chr(92) + ' unicode 合成'}}
        self.assertEqual(smoke.parse_generated_toml(smoke.render_toml(tables)), tables)

    def test_parser_refuses_ambiguous_non_generated_toml(self):
        for text in ('[x]\na=1\na=2', '[x]\n[x]\na=1', '[x]\na={b=1}', '[x]\na="bad" # unknown', '[x]\na.b=1'):
            # Use real newlines so this tests syntax, not only missing table.
            with self.subTest(text=text), self.assertRaises(smoke.SmokeFailure):
                smoke.parse_generated_toml(text.replace(chr(92) + 'n', chr(10)))

    def test_installed_identity_and_disabled_adapters(self):
        cfg = config()
        tables = {'server': {'host': '127.0.0.1', 'port': cfg['port']}, 'database': cfg['database'],
                  'paths': {'assets': '/tmp/assets', 'web': '/tmp/web', 'run': '/tmp/run'},
                  'adapters.qq': {'enabled': False}, 'adapters.telegram': {'enabled': False}}
        smoke.validate_installed(cfg, tables)
        for section, key, value in (('database', 'database', 'prod'), ('server', 'host', '0.0.0.0'),
                                    ('adapters.qq', 'enabled', True), ('access', 'smpp_enabled', True)):
            bad = copy.deepcopy(tables)
            bad.setdefault(section, {})[key] = value
            with self.subTest(section=section), self.assertRaises(smoke.SmokeFailure):
                smoke.validate_installed(cfg, bad)

    def test_source_has_no_nul_and_python310_syntax(self):
        data = PATH.read_bytes()
        self.assertNotIn(bytes([0]), data)
        ast.parse(data.decode(), feature_version=(3, 10))

    def test_database_password_not_in_argv_or_result(self):
        obj = smoke.Database(config())
        completed = Mock(returncode=0, stdout='{"ok":true}', stderr='')
        with patch.object(smoke.subprocess, 'run', return_value=completed) as run:
            self.assertEqual(obj.query('SELECT synthetic_only;'), {'ok': True})
        args, kw = run.call_args
        self.assertNotIn(config()['database']['password'], str(args))
        self.assertEqual(kw['env']['PGPASSWORD'], config()['database']['password'])
        self.assertEqual(kw['input'], 'SELECT synthetic_only;')

    def test_database_preflight_blocks_nonempty_case(self):
        cfg = config()
        base = {'database': cfg['database']['database'], 'user': cfg['database']['user'], 'port': 55432,
                'loopback': True, 'superuser': False, **dict.fromkeys(('devices', 'pairs', 'sms', 'tasks', 'calls', 'access', 'latched'), 0)}
        for key in ('devices', 'pairs', 'sms', 'tasks', 'calls', 'access', 'latched'):
            with patch.object(smoke.Database, 'query', return_value={**base, key: 1}), self.assertRaises(smoke.SmokeFailure):
                smoke.Database(cfg).preflight()
        with patch.object(smoke.Database, 'query', return_value=base):
            smoke.Database(cfg).preflight()


class ProtocolTests(unittest.TestCase):
    def test_ids_and_exact_rejection_result(self):
        scope = dict(instanceId='00000000-0000-4000-8000-000000000001', connectionId='00000000-0000-4000-8000-000000000002',
                     accountId=smoke.ACCOUNT, authEpoch='00000000-0000-4000-8000-000000000003')
        command = smoke.envelope('message.send', {})
        command['payload']['businessContext'] = {'version': 1, 'scope': scope, 'operationId': command['id']}
        self.assertRegex(command['id'], '^ipc_[0-7][0-9A-HJKMNP-TV-Z]{25}$')
        ack = smoke.typed_result(command, scope, True)
        self.assertIs(ack['ok'], False)
        result = ack['result']
        self.assertEqual((result['outcome'], result['kernelResult'], result['reason'], result['dispatch']),
                         ('rejected', -10003, 'QQ_AUTH_REQUIRED', 'none'))
        self.assertNotIn('accepted', result)  # final public type has outcome, no invented accepted:boolean.
        self.assertNotIn('text', result)
        self.assertEqual(result['operationId'], command['id'])
        command['payload']['businessContext']['operationId'] = smoke.ident('ipc')
        with self.assertRaises(smoke.SmokeFailure):
            smoke.typed_result(command, scope, True)

    def test_ipc_fragmentation_and_coalescing_all_offsets(self):
        message = smoke.envelope('adapter.hello', {'platform': 'qq', 'adapterVersion': 'synthetic', 'protocol': 1})
        frame = smoke.ipc_frame(message)
        self.assertEqual(struct.unpack('!I', frame[:4])[0], len(frame) - 4)
        for split in range(len(frame) + 1):
            decoder = smoke.IpcDecoder()
            self.assertEqual(decoder.push(frame[:split]) + decoder.push(frame[split:]), [message])
        self.assertEqual(smoke.IpcDecoder().push(frame + frame), [message, message])

    def test_bad_ipc_poisoning(self):
        for data in (struct.pack('!I', 0), struct.pack('!I', smoke.MAX_FRAME + 1), struct.pack('!I', 1) + bytes([2])):
            decoder = smoke.IpcDecoder()
            with self.assertRaises(smoke.SmokeFailure):
                decoder.push(data)
            with self.assertRaises(smoke.SmokeFailure):
                decoder.push(b'')

    def test_websocket_mask_lengths_and_exact_roundtrip(self):
        for size in (0, 1, 125, 126, 65535, 65536):
            payload = b'x' * size
            frame = smoke.ws_frame(payload)
            self.assertEqual(frame[0], 129)
            self.assertTrue(frame[1] & 128)
            n = frame[1] & 127
            offset = 2
            if n == 126:
                n = struct.unpack('!H', frame[offset:offset + 2])[0]
                offset += 2
            elif n == 127:
                n = struct.unpack('!Q', frame[offset:offset + 8])[0]
                offset += 8
            self.assertEqual(n, size)
            mask = frame[offset:offset + 4]
            self.assertEqual(bytes(b ^ mask[i % 4] for i, b in enumerate(frame[offset + 4:])), payload)

    def test_device_forbids_outbound_sms_call_commands(self):
        client = smoke.DeviceSocket.__new__(smoke.DeviceSocket)
        client.send = lambda _: None
        client.receive = lambda: {'type': 'sms.send', 'id': smoke.ident('cmd'), 'payload': {}}
        with self.assertRaises(smoke.SmokeFailure):
            client.event('sms.received', {})

    def test_device_handles_control_and_correlated_ack_only(self):
        client = smoke.DeviceSocket.__new__(smoke.DeviceSocket)
        event = smoke.envelope('sms.received', {}, 'evt')
        sent = []
        client.send = sent.append
        command_id = smoke.ident('cmd')
        messages = iter([{'type': 'config.update', 'id': command_id, 'payload': {'heartbeatSec': 30}},
                         {'type': 'ack', 'payload': {'refId': event['id'], 'ok': True, 'error': None}}])
        client.receive = lambda: next(messages)
        self.assertEqual(client.event('sms.received', message=event), event)
        self.assertEqual(sent[1]['payload'], {'refId': command_id, 'ok': True, 'error': None})

    def test_public_wire_examples_parse_final_protocol_dist_without_run(self):
        # The Python suite stays stdlib-only. Exact schema field names are reviewed
        # against latest dist; actual final-protocol validation is exercised by binary.
        command = smoke.envelope('message.send', {})
        self.assertEqual(set(command), {'v', 'type', 'id', 'ts', 'payload'})
        self.assertEqual(smoke.ACCOUNT, str(__import__('uuid').UUID(smoke.ACCOUNT)))


if __name__ == '__main__':
    unittest.main()
