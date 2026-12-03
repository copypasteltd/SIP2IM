"""Native release acceptance using a dedicated empty PostgreSQL database.

Read JSON from stdin: binary, dataDir, port, database, admin/password and
explicit dedicatedDatabase:true. Database names must identify a test/smoke/
acceptance database. Never use production. Importing this module is inert.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import time
import urllib.error
import urllib.request


SPA_PATHS = (
    '/', '/login', '/setup', '/install-guide', '/dashboard',
    '/sms/dev_1%3Asim_1%3A%2B12025550101',
    '/sms/dev_1%3Asim_1%3Asender%2Fname',
)
EMAIL_SPA_PATHS = ('/email',)
PRIVATE_PATHS = ('/config.toml', '/setup.token', '/api/unknown-route', '/ws/unknown')
READ_PATHS = frozenset(SPA_PATHS + EMAIL_SPA_PATHS + PRIVATE_PATHS + (
    '/api/setup/status', '/api/health', '/livez', '/readyz',
    '/api/business-health', '/api/channels', '/api/email', '/sip2im-mark.png?v=soft-pillow-02',
))
WRITE_PATHS = frozenset(('/api/setup/database/test', '/api/setup/install', '/api/auth/login'))
ENVIRONMENT_KEYS = ('NODE_ENV', 'BUN_ENV', 'APP_ENV', 'ENV', 'ENVIRONMENT', 'VOIPGW_ENV', 'SIP2IM_ENV')


def validate_config(cfg, environ=None):
    """Run before file writes, self-tests, process starts or network activity."""
    env = os.environ if environ is None else environ
    if any(str(env.get(key, '')).strip().lower() in {'prod', 'production'} for key in ENVIRONMENT_KEYS):
        raise ValueError('Production environment is forbidden for native smoke')
    if not isinstance(cfg, dict) or cfg.get('dedicatedDatabase') is not True:
        raise ValueError('Explicit dedicatedDatabase:true is required')
    if str(cfg.get('environment', '')).strip().lower() in {'prod', 'production'}:
        raise ValueError('Production environment is forbidden for native smoke')
    database = cfg.get('database')
    if not isinstance(database, dict):
        raise ValueError('Dedicated database configuration is required')
    name = database.get('database')
    if (not isinstance(name, str) or not re.fullmatch(r'[A-Za-z][A-Za-z0-9_-]{0,62}', name)
            or not re.search(r'(?:^|[_-])(?:test|smoke|acceptance)(?:$|[_-])', name, re.I)
            or re.search(r'(?:^|[_-])(?:prod|production|postgres|template[01])(?:$|[_-])', name, re.I)):
        raise ValueError('A dedicated test/smoke/acceptance database name is required')
    if database.get('host') not in {'127.0.0.1', '::1', 'localhost'}:
        raise ValueError('Only a local dedicated PostgreSQL database is permitted')
    app_port, db_port = cfg.get('port'), database.get('port')
    if any(type(value) is not int or not 1 <= value <= 65535 for value in (app_port, db_port)):
        raise ValueError('Explicit valid application/database ports are required')
    if app_port in {47860, 47862} or app_port == db_port:
        raise ValueError('Production/default or overlapping application ports are forbidden for native smoke')
    for key in ('binary', 'dataDir', 'admin', 'password'):
        if not isinstance(cfg.get(key), str) or not cfg[key].strip():
            raise ValueError('Missing native acceptance configuration')
    if len(cfg['password']) < 12:
        raise ValueError('A synthetic administrator password of at least 12 characters is required')
    if any(not isinstance(database.get(key), str) or not database[key] for key in ('user', 'password')):
        raise ValueError('Dedicated PostgreSQL credentials are required')
    if database['user'].casefold() in {'postgres', 'root'}:
        raise ValueError('A non-administrative dedicated PostgreSQL role is required')
    if database.get('sslMode') not in {'disable', 'require', 'verify-full'}:
        raise ValueError('Explicit dedicated PostgreSQL sslMode is required')
    return cfg


def child_environment(environ=None):
    env = dict(os.environ if environ is None else environ)
    for key in list(env):
        if key.startswith(('VOIPGW_', 'SIP2IM_', 'NODE_', 'BUN_', 'NAPI_RS_', 'PG')) or key == 'DATABASE_URL':
            env.pop(key)
    env['WS_NO_BUFFER_UTIL'] = '1'
    return env


def health_ok(status, document, scope):
    data = document.get('data') if isinstance(document, dict) else None
    return (status == 200 and isinstance(data, dict) and data.get('ok') is True
            and data.get('scope') == scope and set(data) == {'ok', 'scope'})


def business_health_data(status, headers, body):
    if status != 200 or headers.get('cache-control') != 'no-store':
        raise RuntimeError('Authenticated business-health response requires HTTP 200 and no-store')
    document = json.loads(body)
    data = document.get('data') if isinstance(document, dict) else None
    if (not isinstance(data, dict) or type(data.get('schemaVersion')) is not int or data['schemaVersion'] != 1
            or type(data.get('generatedAt')) is not int or data['generatedAt'] < 0
            or not isinstance(data.get('channels'), list)):
        raise RuntimeError('Invalid business-health response envelope')
    return data


def fresh_email_ok(status, headers, body):
    if status != 200 or headers.get('cache-control') != 'no-store':
        return False
    document = json.loads(body)
    data = document.get('data') if isinstance(document, dict) else None
    if not isinstance(data, dict) or type(data.get('schemaVersion')) is not int or data['schemaVersion'] != 1:
        return False
    config, secrets, health = data.get('config'), data.get('secrets'), data.get('health')
    if (type(data.get('revision')) is not int or data['revision'] != 0 or not isinstance(config, dict)
            or any(config.get(key) is not False for key in ('enabled', 'smsForwardEnabled', 'smsCommandsEnabled', 'alertsEnabled'))
            or secrets != {'smtpPasswordSet': False, 'pop3PasswordSet': False, 'commandKeySet': False}
            or not isinstance(health, dict) or health.get('delivery') != 'unobserved'):
        return False
    return (all(health.get(key) == {'state': 'disabled', 'reason': 'DISABLED', 'observedAt': None} for key in ('smtp', 'pop3'))
            and health.get('mailbox') == {'state': 'uninitialized', 'reason': 'DISABLED', 'observedAt': None})


def fresh_channels_ok(channels):
    if (not isinstance(channels, list) or len(channels) != 2
            or any(not isinstance(row, dict) for row in channels)
            or {row.get('platform') for row in channels} != {'qq', 'telegram'}):
        return False
    for row in channels:
        health, capabilities = row.get('businessHealth'), row.get('capabilities')
        if not isinstance(health, dict) or not isinstance(capabilities, dict):
            return False
        if (type(health.get('schemaVersion')) is not int or health['schemaVersion'] != 1
                or health.get('adapter') != {'transport': 'disabled'}
                or not isinstance(health.get('account'), dict)
                or health['account'].get('authentication') not in {'unknown', 'unavailable'}
                or health['account'].get('reportedState') not in {'unknown', 'stale'}
                or health.get('smsForwarding') != {'state': 'disabled', 'reason': 'POLICY_DISABLED'}
                or health.get('smsCommands') != {'state': 'disabled', 'reason': 'POLICY_DISABLED'}
                or not isinstance(health.get('evidence'), dict) or health['evidence'].get('stale') is not True
                or health.get('delivery') != 'unobserved'
                or any(capabilities.get(key) is not False for key in ('login', 'sendMessage', 'receiveMessage', 'dial', 'receiveAudio', 'sendAudio'))
                or type(capabilities.get('maxConcurrentCalls')) is not int or capabilities['maxConcurrentCalls'] != 0):
            return False
    return True


def manifest_resources(manifest):
    records = manifest.get('resources') if isinstance(manifest, dict) else None
    if not isinstance(records, list) or not records:
        raise ValueError('Release manifest must enumerate embedded resources')
    result, versions, folded = {}, set(), set()
    for item in records:
        if not isinstance(item, dict):
            raise ValueError('Invalid release resource record')
        path = item.get('path')
        if (not isinstance(path, str) or not re.fullmatch(r'(?:web/[A-Za-z0-9_./-]+|migrations/[0-9]{4}_[a-z0-9_]+[.]sql)', path)
                or any(part in {'', '.', '..'} for part in path.split('/')) or path.casefold() in folded
                or type(item.get('bytes')) is not int or item['bytes'] < 1
                or not isinstance(item.get('sha256'), str) or not re.fullmatch(r'[0-9a-f]{64}', item['sha256'])):
            raise ValueError('Invalid or duplicate release resource record')
        if path.startswith('migrations/'):
            version = int(path.split('/')[1].split('_')[0])
            if version in versions:
                raise ValueError('Duplicate release migration version')
            versions.add(version)
        folded.add(path.casefold())
        result[path] = item
    if 'web/index.html' not in result or not versions or sorted(versions) != list(range(1, max(versions) + 1)):
        raise ValueError('Complete ordered migrations and Web index are required')
    return result, {'migrationCount': len(versions), 'schemaVersion': max(versions),
                    'webResourceCount': sum(path.startswith('web/') for path in result)}


def verify_materialized_resources(data_dir, manifest):
    records, summary = manifest_resources(manifest)
    candidates = []
    resource_root = Path(data_dir) / 'resources'
    if resource_root.is_dir() and not resource_root.is_symlink():
        candidates = [path for path in resource_root.iterdir() if path.is_dir() and not path.is_symlink()]
    if len(candidates) != 1:
        raise RuntimeError('One fresh materialized resource set is required')
    base = candidates[0]
    actual = set()
    for path in base.rglob('*'):
        if path.is_symlink():
            raise RuntimeError('Symlinked materialized resource')
        if path.is_file():
            actual.add(path.relative_to(base).as_posix())
    if actual != set(records):
        raise RuntimeError('Materialized resources differ from the release manifest')
    for name, item in records.items():
        raw = (base / name).read_bytes()
        if len(raw) != item['bytes'] or hashlib.sha256(raw).hexdigest() != item['sha256']:
            raise RuntimeError('Materialized resource identity mismatch')
    return summary


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise RuntimeError('HTTP redirects are not native smoke acceptance')


class NativeSmoke:
    def __init__(self, cfg):
        validate_config(cfg)
        self.cfg = cfg
        self.binary = Path(cfg['binary']).resolve()
        self.data = Path(cfg['dataDir']).resolve()
        if self.data.exists() or self.data.is_symlink():
            raise ValueError('Fresh acceptance data directory required')
        self.port = cfg['port']
        self.base = 'http://127.0.0.1:' + str(self.port)
        self.process = None
        self.phase = 'local preflight'
        # Disable proxy inheritance and redirects; credentials stay on this loopback origin.
        self.opener = urllib.request.OpenerDirector()
        for handler in (urllib.request.HTTPHandler(), urllib.request.HTTPDefaultErrorHandler(),
                        NoRedirect(), urllib.request.HTTPErrorProcessor(), urllib.request.UnknownHandler()):
            self.opener.add_handler(handler)
        binary_bytes = self.binary.read_bytes()
        self.report = {'platform': sys.platform, 'binarySha256': hashlib.sha256(binary_bytes).hexdigest(), 'checks': []}
        self.manifest = json.loads(Path(cfg.get('manifestPath', self.binary.with_name('release-manifest.json'))).read_bytes())
        binary_record = self.manifest.get('binary', {})
        if (binary_record.get('sha256') != self.report['binarySha256']
                or type(binary_record.get('bytes')) is not int or binary_record['bytes'] != len(binary_bytes)
                or binary_record.get('path') != self.binary.name):
            raise ValueError('Release manifest must identify the tested executable')
        _, resource_summary = manifest_resources(self.manifest)
        self.has_email = resource_summary['schemaVersion'] >= 39
        self.spa_paths = SPA_PATHS + (EMAIL_SPA_PATHS if self.has_email else ())
        self.stdout_path = self.data.parent / 'test-process-output.txt'

    def check(self, name, ok=True):
        if ok is not True:
            raise RuntimeError(name)
        self.report['checks'].append(name)

    def request(self, path, method='GET', body=None, token=None, origin=None, *, auth_token=None):
        # No business actions, GET side effects, arbitrary destinations or credential redirects.
        if (method == 'GET' and (path not in READ_PATHS or body is not None)
                or method == 'POST' and (path not in WRITE_PATHS or not isinstance(body, dict))
                or method not in {'GET', 'POST'}):
            raise ValueError('Only reviewed read routes and setup/login POSTs are permitted')
        if token is not None and (path not in WRITE_PATHS - {'/api/auth/login'} or method != 'POST'):
            raise ValueError('Setup token cannot authorize a normal API request')
        if auth_token is not None and (path not in {'/api/business-health', '/api/channels', '/api/email'} or method != 'GET'):
            raise ValueError('Administrator token is only used on reviewed authenticated reads')
        headers = {'Origin': self.base if origin is None else origin, 'Content-Type': 'application/json'}
        if token is not None:
            headers['X-SIP2IM-Setup-Token'] = token
        if auth_token is not None:
            headers['Authorization'] = 'Bearer ' + auth_token
        raw = None if body is None else json.dumps(body).encode()
        try:
            with self.opener.open(urllib.request.Request(self.base + path, data=raw, method=method, headers=headers), timeout=25) as response:
                return response.status, {k.lower(): v for k, v in response.headers.items()}, response.read()
        except urllib.error.HTTPError as response:
            return response.code, {k.lower(): v for k, v in response.headers.items()}, response.read()

    def wait(self, path, predicate, seconds=120):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            if self.process.poll() is not None:
                raise RuntimeError('process exited before ' + path)
            try:
                status, _, body = self.request(path)
                if status == 200 and predicate(json.loads(body)) is True:
                    return
            except (OSError, urllib.error.URLError, TimeoutError, json.JSONDecodeError):
                pass
            time.sleep(.4)
        raise RuntimeError('readiness timeout ' + path)

    def wait_ready(self):
        self.wait('/readyz', lambda document: health_ok(200, document, 'core'))

    def start(self):
        self.data.parent.mkdir(parents=True, exist_ok=True)
        # Captured output is private test state, never business logging.
        env = child_environment()
        kwargs = {'creationflags': subprocess.CREATE_NEW_PROCESS_GROUP} if os.name == 'nt' else {'start_new_session': True}
        with self.stdout_path.open('ab') as stream:
            self.process = subprocess.Popen([str(self.binary), 'serve', '--data-dir', str(self.data), '--port', str(self.port)], cwd=str(self.data.parent), env=env, stdout=stream, stderr=stream, **kwargs)

    def stop(self):
        if self.process and self.process.poll() is None:
            self.process.send_signal(signal.CTRL_BREAK_EVENT if os.name == 'nt' else signal.SIGTERM)
            try:
                self.process.wait(timeout=20)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait(timeout=10)
                raise RuntimeError('graceful shutdown timeout')
        self.process = None

    def probe_health(self):
        for path, scope, label in [('/livez', 'process', 'process liveness'), ('/readyz', 'core', 'Core readiness')]:
            status, headers, body = self.request(path)
            self.check(label + ' is explicit and uncached', health_ok(status, json.loads(body), scope) and headers.get('cache-control') == 'no-store')
        status, headers, body = self.request('/api/health')
        legacy = json.loads(body).get('data', {})
        self.check('deprecated health remains available but is not business/readiness evidence',
                   status == 200 and legacy.get('ok') is True and legacy.get('db') == 'ok'
                   and isinstance(legacy.get('adapters'), dict)
                   and headers.get('cache-control') == 'no-store'
                   and headers.get('x-sip2im-health-scope') == 'legacy-db-ipc')

    def probe_auth_boundary(self, auth_token):
        paths = ('/api/business-health', '/api/channels') + (('/api/email',) if self.has_email else ())
        for path in paths:
            for token in (None, 'synthetic-invalid-administrator-token'):
                status, _, body = self.request(path, auth_token=token)
                document = json.loads(body)
                self.check('authenticated read rejects ' + ('missing' if token is None else 'invalid') + ' token ' + path,
                           status == 401 and isinstance(document.get('error'), dict) and 'data' not in document)
        status, headers, body = self.request('/api/business-health', auth_token=auth_token)
        health = business_health_data(status, headers, body)
        self.check('administrator reads versioned uncached business health')
        status, headers, body = self.request('/api/channels', auth_token=auth_token)
        channels = json.loads(body).get('data')
        self.check('business health exposes the same authorized channel rows', status == 200 and channels == health['channels'])
        # Channel field semantics are asserted only against the confirmed Core contract.
        self.validate_fresh_channels(health['channels'])
        if self.has_email:
            status, headers, body = self.request('/api/email', auth_token=auth_token)
            self.check('fresh email is authenticated uncached disabled with no observed delivery', fresh_email_ok(status, headers, body))

    def validate_fresh_channels(self, channels):
        # This acceptance starts with disabled adapters and an empty dedicated database.
        # unknown/unavailable are negative evidence, not whole-Core failure or business success.
        self.check('fresh channel health is unknown or unavailable with disabled business lanes', fresh_channels_ok(channels))

    def accept(self):
        cfg, data, binary, port = self.cfg, self.data, self.binary, self.port
        check, request, wait = self.check, self.request, self.wait
        self.phase = 'offline self-tests'
        for flag in ['--version', '--help', '--self-test']:
            result = subprocess.run([str(binary), flag], cwd=str(binary.parent), env=child_environment(), capture_output=True, timeout=90)
            check(flag + ' exits 0 without DB', result.returncode == 0)
            if flag == '--self-test':
                check('Argon2id native self-test', json.loads(result.stdout)['ok'] is True)
        if data.exists():
            raise RuntimeError('fresh acceptance data directory required')
        self.phase = 'fresh dedicated installation'
        self.start()
        wait('/api/setup/status', lambda j: j['data']['required'] is True and j['data']['phase'] == 'ready')
        check('fresh executable opens setup without Node/npm or config')
        initial = json.loads(request('/api/setup/status')[2])['data']
        check('custom listen address and port are advertised to the wizard', initial.get('serverPort') == port and initial.get('bindHost') == '127.0.0.1')
        token = (data / 'setup.token').read_text().strip()
        dbbody = {'database': cfg['database']}
        check('setup writes require initialization key', request('/api/setup/database/test', 'POST', dbbody)[0] == 401)
        check('setup rejects cross-origin credentials', request('/api/setup/database/test', 'POST', dbbody, token, 'https://outside.invalid')[0] == 403)
        tested = request('/api/setup/database/test', 'POST', dbbody, token)
        if tested[0] != 200:
            raise RuntimeError('dedicated database test rejected')
        check('database connection test succeeds')
        payload = {**dbbody, 'admin': {'username': cfg['admin'], 'password': cfg['password'], 'passwordConfirm': cfg['password']}, 'server': {'publicHost': '127.0.0.1', 'bindHost': '127.0.0.1', 'port': port}}
        for field, value in [('port', port + 1), ('bindHost', '::1')]:
            invalid = {**payload, 'server': {**payload['server'], field: value}}
            check('mismatched listener rejected before writes ' + field, request('/api/setup/install', 'POST', invalid, token)[0] == 400 and not (data / 'setup.started.json').exists())
        status, _, body = request('/api/setup/install', 'POST', payload, token)
        check('empty database initialization returns confirmed completion', status == 200 and json.loads(body)['data']['phase'] == 'complete')
        self.phase = 'integrated readiness and health'
        self.wait_ready()
        check('setup hands off same port to normal integrated runtime')
        self.probe_health()
        self.report['resources'] = verify_materialized_resources(data, self.manifest)
        check('materialized migrations and Web resources match the release manifest')
        check('setup status is closed after install', json.loads(request('/api/setup/status')[2])['data']['required'] is False)
        check('normal runtime has no install write route', request('/api/setup/install', 'POST', payload, token)[0] == 404)
        status, _, body = request('/api/auth/login', 'POST', {'username': cfg['admin'], 'password': cfg['password']})
        auth_token = json.loads(body).get('data', {}).get('token')
        check('chosen administrator signs in', status == 200 and isinstance(auth_token, str) and bool(auth_token))
        self.phase = 'administrator read authentication boundary'
        self.probe_auth_boundary(auth_token)
        self.phase = 'static and private paths'
        for path in self.spa_paths:
            status, headers, _ = request(path)
            check('static SPA ' + path, status == 200 and 'text/html' in headers.get('content-type', ''))
        status, headers, body = request('/sip2im-mark.png?v=soft-pillow-02')
        check('embedded branding MIME bytes', status == 200 and headers.get('content-type', '').startswith('image/png') and body.startswith(bytes([137]) + b'PNG'))
        for path in PRIVATE_PATHS:
            check('private/unknown path rejected ' + path, request(path)[0] == 404)
        check('initialization key removed after handoff', not (data / 'setup.token').exists())
        self.stop()
        check('native runtime graceful stop')
        config = data / 'config.toml'
        text = config.read_text(encoding='utf-8').replace('public_host = "127.0.0.1"', 'public_host = "192.0.2.10"')
        config.write_text(text, encoding='utf-8')
        os.chmod(config, 0o600)
        self.phase = 'restart readiness and authentication boundary'
        self.start()
        self.wait_ready()
        check('restart accepts normal validated configuration edit without reopening setup')
        self.probe_health()
        status, _, body = request('/api/auth/login', 'POST', {'username': cfg['admin'], 'password': cfg['password']})
        auth_token = json.loads(body).get('data', {}).get('token')
        check('administrator survives restart', status == 200 and isinstance(auth_token, str) and bool(auth_token))
        self.probe_auth_boundary(auth_token)
        self.stop()
        check('restart graceful stop')

    def run(self):
        try:
            self.accept()
            self.report['ok'] = True
        except Exception:
            self.report['ok'] = False
            # Never echo driver, credential, response or platform exception text.
            self.report['failedCheck'] = 'Native acceptance failed in ' + self.phase + ' after ' + str(len(self.report['checks'])) + ' completed checks'
        finally:
            try:
                self.stop()
            except Exception:
                self.report['ok'] = False
                self.report['cleanup'] = 'shutdown unconfirmed'
            self.data.parent.mkdir(parents=True, exist_ok=True)
            (self.data.parent / 'acceptance.json').write_text(json.dumps(self.report, indent=2) + '\n', encoding='utf-8')
        return self.report


def main():
    try:
        cfg = json.loads(sys.stdin.read())
        validate_config(cfg)
        report = NativeSmoke(cfg).run()
    except Exception:
        report = {'ok': False, 'checks': [], 'failedCheck': 'Native smoke configuration or local input rejected'}
    print(json.dumps(report))
    return 0 if report.get('ok') is True else 1


if __name__ == '__main__':
    sys.exit(main())
