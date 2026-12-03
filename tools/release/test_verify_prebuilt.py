import importlib.util
import io
import json
from pathlib import Path
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch
import zipfile


def load_tool(name, filename):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(filename))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


module = load_tool('verify_prebuilt', 'verify-prebuilt.py')
COMMIT = '1' * 40
CERT = '2' * 64  # Synthetic, never the official signing identity.
VERSION = '0.1.2'
APK_VERSION_CODE = 6


def zip_bytes(files):
    output = io.BytesIO()
    with zipfile.ZipFile(output, 'w', zipfile.ZIP_DEFLATED) as archive:
        for name, data in files.items():
            archive.writestr(name, data)
    return output.getvalue()


def tar_bytes(files):
    output = io.BytesIO()
    with tarfile.open(fileobj=output, mode='w:gz') as archive:
        for name, data in files.items():
            item = tarfile.TarInfo(name)
            item.size = len(data)
            item.mode = 0o755 if name in {'sip2im', 'install-native.sh'} else 0o644
            archive.addfile(item, io.BytesIO(data))
    return output.getvalue()


class VerifyTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='sip2im-prebuilt-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / 'payload'
        self.root.mkdir()
        # The trusted policy is a separate temporary file, never a payload asset.
        self.policy_path = Path(self.temp.name) / 'trusted-policy.json'
        self.policy = {'version': VERSION, 'apkVersionCode': APK_VERSION_CODE, 'apkCertificateSha256': CERT}
        self.code = APK_VERSION_CODE
        self.assets = {}
        for target, binary, extension in [('linux-x64', 'sip2im', 'tar.gz'), ('windows-x64', 'sip2im.exe', 'zip')]:
            body = b'synthetic binary ' + target.encode()
            manifest = {'version': VERSION, 'target': target, 'binary': {'path': binary, 'bytes': len(body), 'sha256': module.digest(body)}, 'verification': {'nativeSmoke': True, 'postgres': True, 'platformAccounts': False, 'acceptance': {'binarySha256': module.digest(body)}}}
            files = {binary: body, 'release-manifest.json': json.dumps(manifest).encode()}
            files.update({name: b'synthetic reviewed documentation' for name in ['README.md', 'INSTALL.md', 'QUICKSTART.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'BUN-LICENSE.md', 'DEPENDENCY-LICENSES.txt']})
            self.assets[f'sip2im-{VERSION}-{target}.{extension}'] = zip_bytes(files) if extension == 'zip' else tar_bytes(files)
        for component in ['web', 'backend-source']:
            files = {'dist/index.html': b'web', 'DEPENDENCY-LICENSES.txt': b'React MIT'} if component == 'web' else {'core/dist/serve.js': b'Node source bundle'}
            files['bundle-manifest.json'] = json.dumps({'version': VERSION, 'files': [{'path': name, 'bytes': len(data), 'sha256': module.digest(data)} for name, data in files.items()]}).encode()
            self.assets[f'sip2im-{VERSION}-{component}.' + ('zip' if component == 'web' else 'tar.gz')] = zip_bytes(files) if component == 'web' else tar_bytes(files)
        self.apk_name = f'SIP2IM-v{VERSION}-android.apk'
        self.assets[self.apk_name] = b'synthetic APK fixture'
        self.apk_metadata = {'version': VERSION, 'versionCode': self.code, 'package': 'io.voipgw.gateway', 'artifact': self.apk_name, 'sha256': module.digest(self.assets[self.apk_name]), 'certificateSha256': CERT, 'debuggable': False, 'verified': True}
        self.write_apk_metadata()
        self.write_policy()
        self.write_payload()

    def write_policy(self):
        self.policy_path.write_text(json.dumps(self.policy), encoding='utf-8')

    def read_policy(self):
        return module.load_json(self.policy_path)

    def write_apk_metadata(self):
        self.assets['release-apk.json'] = json.dumps(self.apk_metadata).encode()

    def write_payload(self):
        for name, data in self.assets.items():
            (self.root / name).write_bytes(data)
        self.info = {'version': VERSION, 'tag': 'v' + VERSION, 'sourceCommit': COMMIT, 'apkCertSHA256': CERT, 'artifacts': [{'name': name, 'sha256': module.digest(data)} for name, data in self.assets.items()]}
        self.write_info()

    def write_info(self):
        (self.root / 'release-input.json').write_text(json.dumps(self.info), encoding='utf-8')
        sums = {item['name']: item['sha256'] for item in self.info['artifacts']}
        sums['release-input.json'] = module.digest((self.root / 'release-input.json').read_bytes())
        (self.root / 'SHA256SUMS').write_text(''.join(checksum + '  ' + name + '\n' for name, checksum in sums.items()), encoding='utf-8')

    def tool(self, args, **kwargs):
        if args[0] == 'apksigner':
            return subprocess.CompletedProcess(args, 0, stdout='Signer #1 certificate SHA-256 digest: ' + CERT + '\n', stderr='')
        return subprocess.CompletedProcess(args, 0, stdout=f"package: name='io.voipgw.gateway' versionCode='{self.code}' versionName='{VERSION}'\n", stderr='')

    def verify(self):
        with patch.object(module.subprocess, 'run', side_effect=self.tool):
            return module.verify_payload(self.root, COMMIT, 'apksigner', 'aapt', self.read_policy())

    def test_complete_payload_and_actual_tools_are_required(self):
        self.assertTrue(self.verify()['ok'])
        with self.assertRaisesRegex(ValueError, 'apksigner'):
            module.verify_payload(self.root, COMMIT, policy=self.read_policy())

    def test_reviewed_twenty_asset_payload_still_passes(self):
        for name in ['README.md', 'INSTALL.md', 'QUICKSTART.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'BUN-LICENSE.md', 'RELEASE-NOTES.md']:
            self.assets[name] = b'synthetic public documentation'
        for name, data in list(self.assets.items()):
            if name.endswith(('.zip', '.tar.gz', '.apk')):
                self.assets[name + '.sha256'] = (module.digest(data) + '  ' + name + '\n').encode()
        self.write_payload()
        self.assertEqual(len(list(self.root.iterdir())), 20)
        result = self.verify()
        self.assertTrue(result['ok'])
        self.assertEqual(result['assets'], 18)  # Plus release-input.json and SHA256SUMS.
        self.assertEqual(result['sourceCommit'], COMMIT)
        self.assertEqual(result['tag'], 'v' + VERSION)

    def test_official_certificate_cannot_be_self_declared_by_asset_branch(self):
        self.policy['apkCertificateSha256'] = '9' * 64
        self.write_policy()
        with self.assertRaisesRegex(ValueError, 'trusted main release policy'):
            self.verify()

    def test_changed_checksum_tag_or_source_fails(self):
        (self.root / self.apk_name).write_bytes(b'changed')
        with self.assertRaisesRegex(ValueError, 'checksum mismatch'):
            self.verify()
        self.write_payload()
        self.info['tag'] = 'v9.0.0'
        self.write_info()
        with self.assertRaisesRegex(ValueError, 'identity'):
            self.verify()
        self.write_payload()
        self.info['sourceCommit'] = '3' * 40
        self.write_info()
        with self.assertRaisesRegex(ValueError, 'identity'):
            self.verify()

    def test_unlisted_private_payload_file_fails(self):
        (self.root / 'private.key').write_text('synthetic')
        with self.assertRaisesRegex(ValueError, 'unlisted'):
            self.verify()

    def test_apk_certificate_bytes_must_match_official_metadata(self):
        def wrong(args, **kwargs):
            result = self.tool(args, **kwargs)
            if args[0] == 'apksigner':
                result.stdout = 'Signer #1 certificate SHA-256 digest: ' + '3' * 64 + '\n'
            return result
        with patch.object(module.subprocess, 'run', side_effect=wrong):
            with self.assertRaisesRegex(ValueError, 'certificate differs'):
                module.verify_payload(self.root, COMMIT, 'apksigner', 'aapt', self.read_policy())

    def test_apk_debuggable_bytes_are_rejected(self):
        def debug(args, **kwargs):
            result = self.tool(args, **kwargs)
            if args[0] == 'aapt':
                result.stdout += 'application-debuggable\n'
            return result
        with patch.object(module.subprocess, 'run', side_effect=debug):
            with self.assertRaisesRegex(ValueError, 'debuggable'):
                module.verify_payload(self.root, COMMIT, 'apksigner', 'aapt', self.read_policy())

    def test_native_archive_flags_do_not_infer_platform_acceptance(self):
        name = f'sip2im-{VERSION}-windows-x64.zip'
        with zipfile.ZipFile(io.BytesIO(self.assets[name])) as archive:
            files = {n: archive.read(n) for n in archive.namelist()}
        manifest = json.loads(files['release-manifest.json'])
        manifest['verification']['platformAccounts'] = True
        files['release-manifest.json'] = json.dumps(manifest).encode()
        self.assets[name] = zip_bytes(files)
        self.write_payload()
        with self.assertRaisesRegex(ValueError, 'overclaim'):
            self.verify()

    def test_apk_version_code_is_read_from_temporary_trusted_policy(self):
        self.code = 93
        self.policy['apkVersionCode'] = self.code
        self.apk_metadata['versionCode'] = self.code
        self.write_policy()
        self.write_apk_metadata()
        self.write_payload()
        self.assertTrue(self.verify()['ok'])

    def test_trusted_policy_requires_positive_android_integer_code(self):
        for code in [None, '5', True, False, 0, -1, 5.0, 2100000001]:
            with self.subTest(code=code):
                self.policy['apkVersionCode'] = code
                self.write_policy()
                with self.assertRaisesRegex(ValueError, 'apkVersionCode'):
                    self.verify()
        self.policy.pop('apkVersionCode')
        self.write_policy()
        with self.assertRaisesRegex(ValueError, 'apkVersionCode'):
            self.verify()

    def test_apk_metadata_code_must_match_policy_not_payload_declaration(self):
        for code in [4, '5', True, 5.0]:
            with self.subTest(code=code):
                self.apk_metadata['versionCode'] = code
                self.write_apk_metadata()
                self.write_payload()
                self.info['apkVersionCode'] = code
                self.write_info()
                with self.assertRaisesRegex(ValueError, 'metadata mismatch'):
                    self.verify()

    def test_actual_apk_code_must_match_policy(self):
        self.code = 4
        with self.assertRaisesRegex(ValueError, 'package/version/debuggable'):
            self.verify()


smoke = load_tool('native_smoke', 'native-smoke.py')
artifacts = load_tool('verify_artifacts', 'verify-artifacts.py')


def synthetic_channels():
    return [{
        'platform': platform,
        'capabilities': {'login': False, 'sendMessage': False, 'receiveMessage': False, 'dial': False,
                         'receiveAudio': False, 'sendAudio': False, 'maxConcurrentCalls': 0},
        'businessHealth': {'schemaVersion': 1, 'adapter': {'transport': 'disabled'},
                           'account': {'reportedState': 'stale', 'authentication': 'unknown'},
                           'smsForwarding': {'state': 'disabled', 'reason': 'POLICY_DISABLED'},
                           'smsCommands': {'state': 'disabled', 'reason': 'POLICY_DISABLED'},
                           'evidence': {'stale': True}, 'delivery': 'unobserved'},
    } for platform in ('qq', 'telegram')]


def resource_fixture(count=41, extra_web=2):
    resources = {'web/index.html': b'<html>synthetic</html>'}
    resources.update({f'web/assets/fixture-{index}.js': b'synthetic web asset' for index in range(extra_web)})
    resources.update({f'migrations/{index:04}_fixture.sql': b'SELECT 1;' for index in range(1, count + 1)})
    manifest = {'resources': [{'path': path, 'bytes': len(raw), 'sha256': module.digest(raw)} for path, raw in resources.items()]}
    return manifest, resources


class FakeResponse:
    def __init__(self, body=b'{}', status=200, headers=None):
        self.body, self.status, self.headers = body, status, headers or {'Cache-Control': 'no-store'}

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def read(self):
        return self.body


class NativeSmokeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='sip2im-native-static-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        binary = self.root / 'sip2im.exe'
        binary.write_bytes(b'synthetic unexecutable binary')
        manifest, _ = resource_fixture()
        manifest['binary'] = {'path': binary.name, 'bytes': binary.stat().st_size, 'sha256': module.digest(binary.read_bytes())}
        binary.with_name('release-manifest.json').write_text(json.dumps(manifest), encoding='utf-8')
        self.cfg = {'binary': str(binary), 'dataDir': str(self.root / 'data'), 'port': 57860,
                    'dedicatedDatabase': True, 'admin': 'synthetic-admin', 'password': 'synthetic-password-123',
                    'database': {'host': '127.0.0.1', 'port': 47861, 'database': 'sip2im_011_test_windows_ab12',
                                 'user': 'sip2im_test_role', 'password': 'synthetic-db-password', 'sslMode': 'disable'}}
        self.env = patch.dict(smoke.os.environ, {}, clear=True)
        self.env.start()
        self.addCleanup(self.env.stop)

    def runner(self):
        return smoke.NativeSmoke(self.cfg)

    def test_import_has_no_stdin_process_or_network_side_effects(self):
        with patch('sys.stdin', None), patch.object(subprocess, 'run') as run, patch.object(subprocess, 'Popen') as start, patch.object(smoke.urllib.request, 'urlopen') as request:
            load_tool('isolated_smoke_import', 'native-smoke.py')
            load_tool('isolated_artifacts_import', 'verify-artifacts.py')
        run.assert_not_called()
        start.assert_not_called()
        request.assert_not_called()

    def test_dedicated_marker_name_and_known_production_ports_fail_before_io(self):
        invalid = [
            {**self.cfg, 'dedicatedDatabase': False}, {**self.cfg, 'dedicatedDatabase': 'true'},
            {**self.cfg, 'port': 47860}, {**self.cfg, 'port': 47862}, {**self.cfg, 'port': True},
            {**self.cfg, 'environment': 'production'},
        ]
        invalid += [{**self.cfg, 'database': {**self.cfg['database'], 'database': name}}
                    for name in ('voip', 'postgres', 'production_test', 'sip2im_prod_test', 'template0', 'contest')]
        invalid += [{**self.cfg, 'database': {**self.cfg['database'], 'user': 'postgres'}},
                    {**self.cfg, 'database': {**self.cfg['database'], 'host': 'database.example.invalid'}}]
        with patch.object(smoke.Path, 'read_bytes', side_effect=AssertionError('IO forbidden')) as read, patch.object(smoke.subprocess, 'run') as run, patch.object(smoke.subprocess, 'Popen') as start:
            for cfg in invalid:
                with self.subTest(cfg=cfg.get('port')):
                    with self.assertRaises(ValueError):
                        smoke.NativeSmoke(cfg)
        read.assert_not_called()
        run.assert_not_called()
        start.assert_not_called()

    def test_production_environment_is_rejected_before_local_input_reads(self):
        for key in smoke.ENVIRONMENT_KEYS:
            with self.subTest(key=key), patch.dict(smoke.os.environ, {key: 'Production'}, clear=True), patch.object(smoke.Path, 'read_bytes') as read:
                with self.assertRaisesRegex(ValueError, 'Production environment'):
                    self.runner()
                read.assert_not_called()

    def test_authorized_test_ports_and_shared_postgres_instance_are_allowed(self):
        for app_port in (57860, 57862):
            for db_port in (47861, 57861):
                cfg = {**self.cfg, 'port': app_port, 'database': {**self.cfg['database'], 'port': db_port}}
                self.assertIs(smoke.validate_config(cfg, {}), cfg)

    def test_setup_and_administrator_headers_are_distinct(self):
        runner = self.runner()
        from unittest.mock import Mock
        runner.opener = Mock()
        runner.opener.open.side_effect = [FakeResponse(), FakeResponse()]
        runner.request('/api/setup/database/test', 'POST', {'database': self.cfg['database']}, 'synthetic-setup-token')
        setup_request = runner.opener.open.call_args_list[0].args[0]
        self.assertEqual(setup_request.get_header('X-sip2im-setup-token'), 'synthetic-setup-token')
        self.assertIsNone(setup_request.get_header('Authorization'))
        runner.request('/api/business-health', auth_token='synthetic-admin-token')
        admin_request = runner.opener.open.call_args_list[1].args[0]
        self.assertEqual(admin_request.get_header('Authorization'), 'Bearer synthetic-admin-token')
        self.assertIsNone(admin_request.get_header('X-sip2im-setup-token'))
        self.assertIsNone(admin_request.data)
        self.assertEqual(admin_request.full_url, 'http://127.0.0.1:57860/api/business-health')

    def test_get_mutation_arbitrary_routes_and_mixed_auth_are_refused(self):
        runner = self.runner()
        from unittest.mock import Mock
        runner.opener = Mock()
        for args, kwargs in [
            (('/api/setup/install',), {}), (('/api/auth/login',), {}),
            (('/api/business-health',), {'body': {'mutate': True}}),
            (('/api/channels/reconnect',), {}), (('/api/sms', 'POST', {'body': 'never'}), {}),
            (('//outside.invalid/api/business-health',), {}),
            (('/api/business-health',), {'token': 'setup-secret'}),
            (('/api/setup/install', 'POST', {}), {'auth_token': 'admin-secret'}),
            (('/api/channels', 'DELETE'), {}),
        ]:
            with self.subTest(args=args):
                with self.assertRaises(ValueError):
                    runner.request(*args, **kwargs)
        runner.opener.open.assert_not_called()

    def test_redirect_is_never_replayed_to_another_origin(self):
        with self.assertRaisesRegex(RuntimeError, 'redirects'):
            smoke.NoRedirect().redirect_request(None, None, 302, 'redirect', {}, 'https://outside.invalid')

    def test_readiness_requires_http_200_boolean_true_and_core_scope(self):
        self.assertTrue(smoke.health_ok(200, {'data': {'ok': True, 'scope': 'core'}}, 'core'))
        for status, document in [(503, {'data': {'ok': True, 'scope': 'core'}}),
                                 (200, {'data': {'ok': 1, 'scope': 'core'}}),
                                 (200, {'data': {'ok': 'true', 'scope': 'core'}}),
                                 (200, {'data': {'ok': False, 'scope': 'core'}}),
                                 (200, {'data': {'ok': True, 'scope': 'process'}}),
                                 (200, {'data': {'ok': True, 'db': 'ok', 'adapters': {}}}),
                                 (200, None)]:
            self.assertFalse(smoke.health_ok(status, document, 'core'))
        runner = self.runner()
        with patch.object(runner, 'wait') as wait:
            runner.wait_ready()
        self.assertEqual(wait.call_args.args[0], '/readyz')
        self.assertFalse(wait.call_args.args[1]({'data': {'ok': True, 'db': 'ok'}}))

    def test_wait_does_not_accept_truthy_or_unavailable_readiness(self):
        runner = self.runner()
        from unittest.mock import Mock
        runner.process = Mock()
        runner.process.poll.return_value = None
        runner.request = Mock(side_effect=[
            (503, {}, b'{"data":{"ok":true,"scope":"core"}}'),
            (200, {}, b'{"data":{"ok":1,"scope":"core"}}'),
            (200, {}, b'{"data":{"ok":true,"scope":"core"}}'),
        ])
        with patch.object(smoke.time, 'sleep') as sleep:
            runner.wait_ready()
        self.assertEqual(runner.request.call_count, 3)
        self.assertEqual(sleep.call_count, 2)

    def test_business_health_envelope_requires_auth_success_and_no_store(self):
        body = json.dumps({'data': {'schemaVersion': 1, 'generatedAt': 1700000000000, 'channels': synthetic_channels()}}).encode()
        self.assertEqual(smoke.business_health_data(200, {'cache-control': 'no-store'}, body)['schemaVersion'], 1)
        for status, headers in [(401, {'cache-control': 'no-store'}), (200, {})]:
            with self.assertRaises(RuntimeError):
                smoke.business_health_data(status, headers, body)
        for value in (True, '1', 2):
            invalid = json.dumps({'data': {'schemaVersion': value, 'generatedAt': 0, 'channels': []}}).encode()
            with self.assertRaises(RuntimeError):
                smoke.business_health_data(200, {'cache-control': 'no-store'}, invalid)

    def test_disabled_unknown_and_false_capabilities_fail_closed(self):
        channels = synthetic_channels()
        self.assertTrue(smoke.fresh_channels_ok(channels))
        channels[0]['businessHealth']['account']['authentication'] = 'unavailable'
        self.assertTrue(smoke.fresh_channels_ok(channels))
        for key in ('login', 'sendMessage', 'receiveMessage', 'dial', 'receiveAudio', 'sendAudio'):
            for value in (True, 'false', 0, None):
                invalid = synthetic_channels()
                invalid[0]['capabilities'][key] = value
                self.assertFalse(smoke.fresh_channels_ok(invalid))
        for value in ('recently_accepted', 'logged_in', 'healthy'):
            invalid = synthetic_channels()
            invalid[0]['businessHealth']['account']['authentication'] = value
            self.assertFalse(smoke.fresh_channels_ok(invalid))
        invalid = synthetic_channels()
        invalid[0]['businessHealth']['smsForwarding'] = {'state': 'observed_operational', 'reason': 'UPSTREAM_ACCEPTED'}
        self.assertFalse(smoke.fresh_channels_ok(invalid))
        self.assertFalse(smoke.fresh_channels_ok([]))

    def test_email_defaults_require_strict_false_redacted_secrets_and_unobserved_delivery(self):
        data = {'schemaVersion': 1, 'revision': 0,
                'config': {key: False for key in ('enabled', 'smsForwardEnabled', 'smsCommandsEnabled', 'alertsEnabled')},
                'secrets': {'smtpPasswordSet': False, 'pop3PasswordSet': False, 'commandKeySet': False},
                'health': {'smtp': {'state': 'disabled', 'reason': 'DISABLED', 'observedAt': None},
                           'pop3': {'state': 'disabled', 'reason': 'DISABLED', 'observedAt': None},
                           'mailbox': {'state': 'uninitialized', 'reason': 'DISABLED', 'observedAt': None},
                           'delivery': 'unobserved'}}
        body = json.dumps({'data': data}).encode()
        self.assertTrue(smoke.fresh_email_ok(200, {'cache-control': 'no-store'}, body))
        self.assertFalse(smoke.fresh_email_ok(200, {}, body))
        self.assertFalse(smoke.fresh_email_ok(503, {'cache-control': 'no-store'}, body))
        for key in data['config']:
            for value in (True, 0, 'false', None):
                invalid = json.loads(body)
                invalid['data']['config'][key] = value
                self.assertFalse(smoke.fresh_email_ok(200, {'cache-control': 'no-store'}, json.dumps(invalid).encode()))
        for section, key, value in (('secrets', 'smtpPassword', 'private'), ('secrets', 'smtpPasswordSet', True),
                                    ('health', 'delivery', 'delivered')):
            invalid = json.loads(body)
            invalid['data'][section][key] = value
            self.assertFalse(smoke.fresh_email_ok(200, {'cache-control': 'no-store'}, json.dumps(invalid).encode()))

    def test_pre_email_manifest_keeps_existing_read_only_acceptance_flow(self):
        manifest, _ = resource_fixture(38)
        binary = Path(self.cfg['binary'])
        manifest['binary'] = {'path': binary.name, 'bytes': binary.stat().st_size, 'sha256': module.digest(binary.read_bytes())}
        binary.with_name('release-manifest.json').write_text(json.dumps(manifest), encoding='utf-8')
        runner = self.runner()
        self.assertFalse(runner.has_email)
        self.assertEqual(runner.spa_paths, smoke.SPA_PATHS)

    def test_manifest_migration_and_web_counts_are_not_hardcoded(self):
        for count, extra_web in ((36, 1), (38, 4), (39, 8), (41, 10)):
            manifest, _ = resource_fixture(count, extra_web)
            records, summary = smoke.manifest_resources(manifest)
            self.assertEqual(summary, {'migrationCount': count, 'schemaVersion': count, 'webResourceCount': extra_web + 1})
            self.assertEqual(len(records), count + extra_web + 1)

    def test_manifest_rejects_gaps_duplicate_versions_and_paths(self):
        manifest, _ = resource_fixture()
        for records in (manifest['resources'][1:],
                        manifest['resources'][:-1] + [manifest['resources'][-2]],
                        [r for r in manifest['resources'] if r['path'] != 'migrations/0002_fixture.sql'],
                        manifest['resources'] + [{**manifest['resources'][-1], 'path': 'migrations/0041_duplicate.sql'}],
                        manifest['resources'] + [{**manifest['resources'][0], 'path': 'web/../private.key'}]):
            with self.assertRaises(ValueError):
                smoke.manifest_resources({'resources': records})

    def test_materialized_migration_resources_are_hash_checked(self):
        manifest, resources = resource_fixture()
        base = self.root / 'data' / 'resources' / ('a' * 64)
        for name, raw in resources.items():
            path = base / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(raw)
        self.assertEqual(smoke.verify_materialized_resources(self.root / 'data', manifest)['migrationCount'], 41)
        (base / 'migrations/0041_fixture.sql').write_bytes(b'changed')
        with self.assertRaisesRegex(RuntimeError, 'identity mismatch'):
            smoke.verify_materialized_resources(self.root / 'data', manifest)

    def test_complete_acceptance_retains_original_checks_and_adds_health_boundaries(self):
        runner = self.runner()
        manifest = runner.manifest
        _, resources = resource_fixture()
        channels = synthetic_channels()
        calls, state = [], {'installed': False, 'starts': 0}

        def start():
            state['starts'] += 1
            if state['starts'] == 1:
                runner.data.mkdir()
                (runner.data / 'setup.token').write_text('synthetic-setup-token', encoding='utf-8')
                base = runner.data / 'resources' / ('b' * 64)
                for name, raw in resources.items():
                    path = base / name
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_bytes(raw)

        def response(path, method='GET', body=None, token=None, origin=None, **kwargs):
            calls.append((path, method, body, token, kwargs.get('auth_token')))
            headers = {'cache-control': 'no-store'}
            def reply(status, document):
                return status, headers, json.dumps(document).encode()
            if path == '/api/setup/status':
                return reply(200, {'data': {'required': not state['installed'], 'phase': 'ready', 'serverPort': runner.port, 'bindHost': '127.0.0.1'}})
            if path == '/api/setup/database/test':
                return reply(401 if token is None else 403 if origin else 200, {'data': {}})
            if path == '/api/setup/install':
                if state['installed']:
                    return reply(404, {'error': {'code': 'NOT_FOUND'}})
                if body['server']['port'] != runner.port or body['server']['bindHost'] != '127.0.0.1':
                    return reply(400, {'error': {'code': 'BAD_MESSAGE'}})
                state['installed'] = True
                (runner.data / 'setup.token').unlink()
                (runner.data / 'config.toml').write_text('public_host = "127.0.0.1"', encoding='utf-8')
                return reply(200, {'data': {'phase': 'complete'}})
            if path in {'/livez', '/readyz'}:
                return reply(200, {'data': {'ok': True, 'scope': 'core' if path == '/readyz' else 'process'}})
            if path == '/api/health':
                headers['x-sip2im-health-scope'] = 'legacy-db-ipc'
                return reply(200, {'data': {'ok': True, 'db': 'ok', 'adapters': {'qq': 'unknown', 'telegram': 'unknown'}}})
            if path == '/api/auth/login':
                return reply(200, {'data': {'token': 'synthetic-admin-token'}})
            if path in {'/api/business-health', '/api/channels'}:
                if kwargs.get('auth_token') != 'synthetic-admin-token':
                    return reply(401, {'error': {'code': 'UNAUTHORIZED'}})
                return reply(200, {'data': channels if path == '/api/channels' else {'schemaVersion': 1, 'generatedAt': 1, 'channels': channels}})
            if path == '/api/email':
                if kwargs.get('auth_token') != 'synthetic-admin-token':
                    return reply(401, {'error': {'code': 'UNAUTHORIZED'}})
                return reply(200, {'data': {'schemaVersion': 1, 'revision': 0,
                    'config': {key: False for key in ('enabled', 'smsForwardEnabled', 'smsCommandsEnabled', 'alertsEnabled')},
                    'secrets': {'smtpPasswordSet': False, 'pop3PasswordSet': False, 'commandKeySet': False},
                    'health': {'smtp': {'state': 'disabled', 'reason': 'DISABLED', 'observedAt': None},
                               'pop3': {'state': 'disabled', 'reason': 'DISABLED', 'observedAt': None},
                               'mailbox': {'state': 'uninitialized', 'reason': 'DISABLED', 'observedAt': None},
                               'delivery': 'unobserved'}}})
            if path in smoke.SPA_PATHS + smoke.EMAIL_SPA_PATHS:
                headers['content-type'] = 'text/html'
                return 200, headers, b'<html>synthetic</html>'
            if path.startswith('/sip2im-mark'):
                headers['content-type'] = 'image/png'
                return 200, headers, bytes([137]) + b'PNG'
            if path in smoke.PRIVATE_PATHS:
                return reply(404, {'error': {'code': 'NOT_FOUND'}})
            self.fail('Unreviewed synthetic request')

        with patch.object(runner, 'start', side_effect=start), patch.object(runner, 'stop') as stop, patch.object(runner, 'wait') as wait, patch.object(runner, 'request', side_effect=response), patch.object(smoke.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, stdout=b'{"ok":true}', stderr=b'')) as run:
            report = runner.run()
        self.assertTrue(report['ok'], report)
        self.assertEqual(len(report['checks']), 61)
        self.assertEqual(report['resources']['migrationCount'], 41)
        self.assertEqual(state['starts'], 2)
        self.assertEqual(run.call_count, 3)
        self.assertEqual([call.args[0] for call in wait.call_args_list], ['/api/setup/status', '/readyz', '/readyz'])
        self.assertTrue(all(method == 'POST' for path, method, *_ in calls if path in smoke.WRITE_PATHS))
        self.assertTrue(all(body is None for _, method, body, *_ in calls if method == 'GET'))
        self.assertEqual(stop.call_count, 3)
        self.assertNotIn('synthetic-admin-token', (runner.data.parent / 'acceptance.json').read_text())

    def test_failure_report_never_echoes_exception_or_credential_text(self):
        runner = self.runner()
        with patch.object(runner, 'accept', side_effect=RuntimeError('private-db-password and response body')), patch.object(runner, 'stop'):
            report = runner.run()
        self.assertFalse(report['ok'])
        self.assertNotIn('private-db-password', json.dumps(report))
        self.assertIn('local preflight', report['failedCheck'])

    def test_child_environment_cannot_redirect_to_a_configured_database(self):
        env = smoke.child_environment({'PATH': 'native-tools', 'DATABASE_URL': 'private', 'PGHOST': 'outside.invalid', 'PGPASSWORD': 'private', 'VOIPGW_CONFIG': 'private.toml', 'NODE_OPTIONS': 'private-loader', 'BUN_OPTIONS': 'private-loader', 'SIP2IM_DATA_DIR': 'private'})
        self.assertEqual(env, {'PATH': 'native-tools', 'WS_NO_BUFFER_UTIL': '1'})

    def test_original_thirty_three_checks_remain_in_acceptance_flow(self):
        import inspect
        source = inspect.getsource(smoke.NativeSmoke.accept)
        required = (
            ' exits 0 without DB', 'Argon2id native self-test',
            'fresh executable opens setup without Node/npm or config',
            'custom listen address and port are advertised to the wizard',
            'setup writes require initialization key', 'setup rejects cross-origin credentials',
            'database connection test succeeds', 'mismatched listener rejected before writes ',
            'empty database initialization returns confirmed completion',
            'setup hands off same port to normal integrated runtime', 'setup status is closed after install',
            'normal runtime has no install write route', 'chosen administrator signs in',
            'static SPA ', 'embedded branding MIME bytes', 'private/unknown path rejected ',
            'initialization key removed after handoff', 'native runtime graceful stop',
            'restart accepts normal validated configuration edit without reopening setup',
            'administrator survives restart', 'restart graceful stop',
        )
        for label in required:
            self.assertIn(label, source)
        self.assertEqual(len(smoke.SPA_PATHS), 7)
        self.assertEqual(len(smoke.PRIVATE_PATHS), 4)
        # Four offline + 18 fixed + 7 SPA + 4 private = the original 33 checks.
        self.assertEqual(4 + 18 + len(smoke.SPA_PATHS) + len(smoke.PRIVATE_PATHS), 33)


class ArtifactTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='sip2im-artifacts-static-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def create_archives(self, version='7.8.9', count=41, extra_web=3, mismatch=False):
        for target, extension, binary in artifacts.TARGETS:
            body = b'synthetic binary ' + target.encode()
            manifest, _ = resource_fixture(count, extra_web + (1 if mismatch and target == 'windows-x64' else 0))
            manifest.update({'version': version, 'target': target, 'native': {'embedded': True},
                             'binary': {'path': binary, 'bytes': len(body), 'sha256': module.digest(body)}})
            files = {name: b'synthetic reviewed file' for name in artifacts.REQUIRED}
            files.update({binary: body, 'release-manifest.json': json.dumps(manifest).encode(),
                          'BUN-LICENSE.md': b'MIT and JavaScriptCore runtime notice'})
            raw = zip_bytes(files) if extension == 'zip' else tar_bytes(files)
            name = f'sip2im-{version}-{target}.{extension}'
            (self.root / name).write_bytes(raw)
            (self.root / (name + '.sha256')).write_text(module.digest(raw) + '  ' + name + '\n', encoding='utf-8')

    def test_archive_version_and_resource_counts_are_dynamic_and_default_read_only(self):
        for count in (36, 38, 39, 41):
            self.create_archives(count=count)
            with patch.object(artifacts.subprocess, 'run') as run:
                results = artifacts.verify_archives(self.root, '7.8.9')
            run.assert_not_called()
            self.assertEqual(len(results), 2)
            for result in results:
                self.assertEqual(result['version'], '7.8.9')
                self.assertEqual(result['migrationCount'], count)
                self.assertEqual(result['schemaVersion'], count)
                self.assertEqual(result['webResourceCount'], 4)
                self.assertFalse(result['clean_single_exe_smoke'])

    def test_cross_platform_resource_manifest_differences_fail(self):
        self.create_archives(mismatch=True)
        with self.assertRaisesRegex(ValueError, 'Cross-platform resource'):
            artifacts.verify_archives(self.root, '7.8.9')

    def test_wrong_archive_version_and_checksum_fail(self):
        self.create_archives()
        with self.assertRaises(ValueError):
            artifacts.verify_archives(self.root, '7.8.8')
        name = 'sip2im-7.8.9-linux-x64.tar.gz'
        (self.root / (name + '.sha256')).write_text('0' * 64 + '  ' + name, encoding='utf-8')
        with self.assertRaisesRegex(ValueError, 'checksum'):
            artifacts.verify_archives(self.root, '7.8.9')


if __name__ == '__main__':
    unittest.main()
