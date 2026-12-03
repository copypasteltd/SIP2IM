"""Linux-only final-binary business smoke; Python 3.10+ standard library + psql.

Explicit execution: python3 native-business-smoke.py --dedicated < private-config.json
stdin: {binary,dataDir,port,database:{host,port,database,user,password,sslMode},
        admin,password,dedicatedDatabase:true,psql?:"psql"}
First install with native-smoke.py, STOP its binary, then use that clean dedicated
instance here. No real QQ/TG, outbound SMS/calls, daemon, scheduling or injection.
Only public HTTP/device/adapter protocols. The adapter is an in-process Unix-socket
client; WS is RFC6455 client framing, not a dependency on a source checkout.
Existing config/platforms and installation markers are never overwritten. Only a
private temporary runtime config/overlay is written, then removed on completion.
Database rows are intentionally retained in the dedicated database as evidence.
Output contains checks and binary SHA-256 only; no bodies/credentials/child output.
"""
import base64
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import secrets
import select
import shutil
import signal
import socket
import stat
import struct
import subprocess
import sys
import tempfile
import threading
import time
import uuid


LOOPBACK = {'127.0.0.1', '::1', 'localhost'}
PRODUCTION_PORTS = {47860, 47862}
ENV_KEYS = ('NODE_ENV', 'BUN_ENV', 'APP_ENV', 'ENV', 'ENVIRONMENT', 'VOIPGW_ENV', 'SIP2IM_ENV')
ACCOUNT = '00000000-0000-4000-8000-000000000021'
PEER = '100000021'
MAX_FRAME = 1024 * 1024
ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'


class SmokeFailure(Exception):
    """Messages are fixed check labels, never upstream exceptions."""


def require(ok, label):
    if ok is not True:
        raise SmokeFailure(label)


def validate_config(cfg, dedicated=False, environ=None, platform=None):
    """Pure gate; no filesystem, processes or network before this succeeds."""
    env = os.environ if environ is None else environ
    require(dedicated is True and isinstance(cfg, dict) and cfg.get('dedicatedDatabase') is True,
            'explicit CLI and JSON dedicated authorization required')
    require((sys.platform if platform is None else platform) == 'linux', 'Linux Unix socket support required')
    require(not any(str(env.get(k, '')).strip().lower() in {'prod', 'production'} for k in ENV_KEYS),
            'production environment forbidden')
    require(str(cfg.get('environment', '')).lower() not in {'prod', 'production'}, 'production environment forbidden')
    db = cfg.get('database')
    require(isinstance(db, dict), 'explicit database configuration required')
    name = db.get('database')
    require(isinstance(name, str) and re.fullmatch(r'[A-Za-z][A-Za-z0-9_-]{0,62}', name) is not None
            and re.search(r'(?:^|[_-])test(?:$|[_-])', name, re.I) is not None
            and re.search(r'(?:^|[_-])(?:prod|production|postgres|template[01])(?:$|[_-])', name, re.I) is None,
            'dedicated test database name required')
    require(db.get('host') in LOOPBACK, 'database must be loopback')
    ports = (cfg.get('port'), db.get('port'))
    require(all(type(x) is int and 1 <= x <= 65535 and x not in PRODUCTION_PORTS for x in ports)
            and ports[0] != ports[1], 'nonproduction distinct application and database ports required')
    for key in ('binary', 'dataDir', 'admin', 'password'):
        require(isinstance(cfg.get(key), str) and 0 < len(cfg[key]) <= 4096 and '\x00' not in cfg[key],
                'explicit binary instance and administrator configuration required')
    require(len(cfg['password']) >= 12, 'synthetic administrator password must be at least 12 characters')
    require(all(isinstance(db.get(k), str) and 0 < len(db[k]) <= 4096 and '\x00' not in db[k]
                for k in ('user', 'password')), 'dedicated database credentials required')
    require(db['user'].lower() not in {'postgres', 'root'}, 'dedicated nonadministrative database role required')
    require(db.get('sslMode') in {'disable', 'require', 'verify-full'}, 'explicit database ssl mode required')
    require(isinstance(cfg.get('psql', 'psql'), str) and bool(cfg.get('psql', 'psql')),
            'psql executable required')
    return cfg


def child_environment(environ=None):
    env = dict(os.environ if environ is None else environ)
    for key in list(env):
        if key.startswith(('VOIPGW_', 'SIP2IM_', 'NODE_', 'BUN_', 'NAPI_RS_', 'PG')) or key == 'DATABASE_URL':
            del env[key]
    env['WS_NO_BUFFER_UTIL'] = '1'
    return env


def parse_generated_toml(text):
    """Deliberately NOT a general TOML parser; fail closed outside setup's subset.

    Python 3.10 has no tomllib. Setup emits simple tables and one-line scalars.
    Duplicate keys/tables, inline tables, dotted keys and multiline strings fail.
    No interpolation, execution, imports or business-source dependencies.
    """
    require(isinstance(text, str) and len(text.encode('utf-8')) <= 65536, 'bounded installed config required')
    tables, current = {}, None
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith('#'):
            continue
        table = re.fullmatch(r'\[([a-zA-Z_][a-zA-Z_0-9]*(?:\.[a-zA-Z_][a-zA-Z_0-9]*)*)\]', line)
        if table:
            current = table[1]
            require(current not in tables, 'duplicate installed config table')
            tables[current] = {}
            continue
        match = re.fullmatch(r'([a-zA-Z_][a-zA-Z_0-9]*)\s*=\s*(.+)', line)
        require(current is not None and match is not None, 'unsupported installed config syntax')
        key, raw = match[1], match[2]
        require(key not in tables[current], 'duplicate installed config key')
        try:
            if raw.startswith('"'):
                value = json.loads(raw)
                require(isinstance(value, str), 'unsupported installed config string')
            elif re.fullmatch(r"'[^'\n]*'", raw):
                value = raw[1:-1]
            elif raw in ('true', 'false'):
                value = raw == 'true'
            elif re.fullmatch(r'-?(?:0|[1-9][0-9]*)', raw):
                value = int(raw)
            else:
                raise SmokeFailure('unsupported installed config scalar')
        except (ValueError, TypeError):
            raise SmokeFailure('unsupported installed config scalar') from None
        tables[current][key] = value
    return tables


def render_toml(tables):
    out = []
    for table, fields in tables.items():
        out.append('[' + table + ']')
        for key, value in fields.items():
            require(type(value) in (str, int, bool), 'unsupported generated runtime scalar')
            out.append(key + ' = ' + json.dumps(value, ensure_ascii=False))
        out.append('')
    return '\n'.join(out)


def validate_installed(cfg, tables):
    db, server = tables.get('database', {}), tables.get('server', {})
    require(db == cfg['database'], 'installed database must exactly match dedicated stdin database')
    require(server.get('host') in LOOPBACK and server.get('port') == cfg['port'],
            'installed listener must match dedicated loopback port')
    require(all(isinstance(tables.get('paths', {}).get(k), str) and tables['paths'][k]
                for k in ('web', 'assets', 'run')), 'installed resource paths required')
    require(tables.get('adapters.qq', {}).get('enabled') is False
            and tables.get('adapters.telegram', {}).get('enabled') is False,
            'clean instance with both real adapters disabled required')
    access = tables.get('access', {})
    require(access.get('sip_enabled', False) is False and access.get('smpp_enabled', False) is False,
            'external SIP and SMPP must be disabled')


def now_ms():
    return int(time.time() * 1000)


def ident(prefix):
    value = (now_ms() << 80) | int.from_bytes(secrets.token_bytes(10), 'big')
    chars = ''
    for _ in range(26):
        chars = ALPHABET[value & 31] + chars
        value >>= 5
    return prefix + '_' + chars


def envelope(kind, payload, prefix='ipc'):
    return {'v': 1, 'type': kind, 'id': ident(prefix), 'ts': now_ms(), 'payload': payload}


def ipc_frame(message):
    data = json.dumps(message, ensure_ascii=False, separators=(',', ':')).encode()
    require(len(data) + 1 <= MAX_FRAME, 'bounded adapter frame required')
    return struct.pack('!I', len(data) + 1) + b'\x01' + data


class IpcDecoder:
    def __init__(self):
        self.buffer = bytearray()
        self.failed = False

    def push(self, data):
        require(not self.failed, 'poisoned adapter decoder')
        self.buffer.extend(data)
        output = []
        try:
            while len(self.buffer) >= 4:
                size = struct.unpack('!I', self.buffer[:4])[0]
                require(1 <= size <= MAX_FRAME, 'invalid adapter frame length')
                if len(self.buffer) < size + 4:
                    break
                require(self.buffer[4] == 1, 'unexpected non-JSON adapter frame')
                output.append(json.loads(self.buffer[5:4 + size].decode('utf-8')))
                del self.buffer[:4 + size]
        except Exception:
            self.failed = True
            raise SmokeFailure('invalid adapter frame') from None
        return output


def typed_result(command, scope, reject):
    context = command.get('payload', {}).get('businessContext')
    require(isinstance(context, dict) and context == {'version': 1, 'scope': scope, 'operationId': command.get('id')},
            'message handoff must carry exact current business context')
    result = dict(context)
    if reject:
        result.update(outcome='rejected', errorClass='auth_required', stage='kernel_response', dispatch='none',
                      reason='QQ_AUTH_REQUIRED', httpStatus=200, retcode=200, kernelResult=-10003)
    else:
        result.update(outcome='accepted', errorClass='none', stage='upstream_acceptance', dispatch='accepted',
                      reason='UPSTREAM_ACCEPTED', upstreamMessageId='synthetic-pairing-only')
    return {'refId': command['id'], 'ok': not reject, 'error': 'CHANNEL_UNAVAILABLE' if reject else None, 'result': result}


class SyntheticAdapter:
    """Only connects to our Core-owned socket; never loads a real QQ implementation."""
    def __init__(self, path):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(10)
        self.sock.connect(str(path))
        self.decoder = IpcDecoder()
        self.write_lock = threading.Lock()
        self.condition = threading.Condition()
        self.acks = {}
        self.error = None
        self.closed = False
        self.reject = False
        self.send_count = 0
        self.login_count = 0
        self.rejected_count = 0
        self.sequence = 0
        self.scope = {'instanceId': str(uuid.uuid4()), 'connectionId': str(uuid.uuid4()),
                      'accountId': ACCOUNT, 'authEpoch': str(uuid.uuid4())}
        self.thread = threading.Thread(target=self._read, name='synthetic-adapter', daemon=False)
        self.thread.start()
        try:
            self.roundtrip('adapter.hello', {'platform': 'qq', 'adapterVersion': 'synthetic-native-smoke', 'protocol': 1})
            caps = self.roundtrip('capabilities', {'login': True, 'sendMessage': True, 'receiveMessage': True,
                    'dial': False, 'receiveAudio': False, 'sendAudio': False, 'maxConcurrentCalls': 0,
                    'businessHealthV1': 1, 'scopedText': 1, 'scopedNotifications': 1, 'scopedSmsForward': 1})
            require(caps.get('businessHealthV1') == 1, 'capabilities ACK must negotiate businessHealthV1')
            self.probe('startup')
        except BaseException:
            self.close()
            raise

    def _write(self, message):
        with self.write_lock:
            self.sock.sendall(ipc_frame(message))

    def _read(self):
        try:
            while not self.closed:
                readable, _, _ = select.select([self.sock], [], [], .25)
                if not readable:
                    continue
                data = self.sock.recv(65536)
                if not data:
                    break
                for message in self.decoder.push(data):
                    kind, payload = message.get('type'), message.get('payload', {})
                    if kind == 'ack':
                        with self.condition:
                            self.acks[payload.get('refId')] = payload
                            self.condition.notify_all()
                    elif kind == 'account.login':
                        # The automatic recovery control is synthetic too: ACK admission only, no external QQ or authentication success.
                        context = payload.get('businessContext', {})
                        require(context.get('version') == 1 and context.get('scope') == self.scope, 'recovery control must match current synthetic scope')
                        try:
                            uuid.UUID(context.get('operationId'))
                        except (ValueError, TypeError, AttributeError):
                            raise SmokeFailure('recovery control requires durable UUID') from None
                        self.login_count += 1
                        self._write(envelope('ack', {'refId': message['id'], 'ok': True, 'error': None}))
                    elif kind == 'message.send':
                        with self.condition:
                            self.send_count += 1
                            reject = self.reject
                            if reject:
                                self.rejected_count += 1
                        ack = typed_result(message, self.scope, reject)
                        self._write(envelope('ack', ack))
                        with self.condition:
                            self.condition.notify_all()
                    else:
                        raise SmokeFailure('unexpected adapter command; only scoped synthetic login admission and text fixtures allowed')
        except Exception:
            if not self.closed:
                self.error = 'synthetic adapter protocol failed'
        finally:
            with self.condition:
                if not self.closed and self.error is None:
                    self.error = 'synthetic adapter disconnected'
                self.condition.notify_all()

    def healthy(self):
        require(self.error is None, self.error or 'synthetic adapter failed')

    def roundtrip(self, kind, payload):
        message = envelope(kind, payload)
        self._write(message)
        deadline = time.monotonic() + 12
        with self.condition:
            while message['id'] not in self.acks:
                self.healthy()
                remaining = deadline - time.monotonic()
                require(remaining > 0, 'adapter report ACK timeout')
                self.condition.wait(min(remaining, .2))
            ack = self.acks.pop(message['id'])
        require(ack.get('ok') is True and ack.get('error') is None, 'adapter report must receive positive ACK')
        return ack

    def probe(self, source='status_probe'):
        self.sequence += 1
        health = {'version': 1, 'scope': self.scope, 'operationId': str(uuid.uuid4()), 'sequence': self.sequence,
                  'observedAt': now_ms(), 'source': source, 'authentication': 'needs_revalidation',
                  'reason': 'STARTUP_UNVERIFIED' if source == 'startup' else 'STATUS_UNVERIFIED'}
        self.roundtrip('account.state', {'state': 'logged_in', 'selfId': ACCOUNT, 'alias': 'Synthetic only',
                                       'detail': None, 'businessHealth': health})

    def pair(self, code):
        self.roundtrip('message.received', {'platformMessageId': 'synthetic-pairing-' + str(uuid.uuid4()),
                'senderId': PEER, 'senderName': 'Synthetic only', 'chatType': 'private', 'forwarded': False,
                'isContact': True, 'text': code, 'ts': now_ms()})

    def close(self):
        self.closed = True
        try:
            self.sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        self.sock.close()
        self.thread.join(5)
        require(not self.thread.is_alive(), 'synthetic adapter thread must stop')


def ws_frame(data, opcode=1, mask=True):
    require(len(data) <= MAX_FRAME, 'bounded WebSocket frame required')
    first = bytes([0x80 | opcode])
    size = len(data)
    length = bytes([(0x80 if mask else 0) | size]) if size < 126 else (
        bytes([(0x80 if mask else 0) | 126]) + struct.pack('!H', size) if size <= 65535 else
        bytes([(0x80 if mask else 0) | 127]) + struct.pack('!Q', size))
    if not mask:
        return first + length + data
    key = secrets.token_bytes(4)
    return first + length + key + bytes(b ^ key[i % 4] for i, b in enumerate(data))


class DeviceSocket:
    def __init__(self, port, token, device_id):
        self.sock = socket.create_connection(('127.0.0.1', port), timeout=10)
        self.sock.settimeout(10)
        self.buffer = bytearray()
        key = base64.b64encode(secrets.token_bytes(16)).decode()
        request = ('GET /ws/device HTTP/1.1\r\nHost: 127.0.0.1:' + str(port) + '\r\nUpgrade: websocket\r\n'
                   'Connection: Upgrade\r\nSec-WebSocket-Key: ' + key + '\r\nSec-WebSocket-Version: 13\r\n\r\n')
        self.sock.sendall(request.encode('ascii'))
        while b'\r\n\r\n' not in self.buffer:
            self.buffer.extend(self.sock.recv(4096))
            require(len(self.buffer) <= 16384, 'bounded WebSocket handshake required')
        head, rest = bytes(self.buffer).split(b'\r\n\r\n', 1)
        self.buffer = bytearray(rest)
        lines = head.decode('ascii').split('\r\n')
        headers = dict(line.lower().split(':', 1) for line in lines[1:] if ':' in line)
        expected = base64.b64encode(hashlib.sha1((key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').encode()).digest()).decode()
        require(lines[0].startswith('HTTP/1.1 101 ') and headers.get('sec-websocket-accept', '').strip() == expected.lower(),
                'valid public device WebSocket handshake required')
        self.send(envelope('hello', {'token': token, 'apkVersion': 'synthetic-smoke', 'apkCode': 1, 'protocol': 1,
                  'manufacturer': 'Synthetic', 'model': 'No hardware', 'apiLevel': 34, 'locale': 'en'}, 'evt'))
        hello = self.receive()
        require(hello.get('type') == 'hello.ok' and hello.get('payload', {}).get('deviceId') == device_id,
                'device hello must match v2 bound identity')
        self.event('status.snapshot', {'sims': [{'slot': 0, 'subId': 1, 'carrier': None, 'state': 'ready',
                   'reportedNumber': None, 'mcc': None, 'mnc': None}], 'capabilityLevel': 'L1',
                   'probes': {k: {'result': 'untested', 'probedAt': now_ms(), 'detail': None} for k in
                              ('smsSend', 'smsReceive', 'dial', 'answer', 'hangup', 'dtmf', 'downlink', 'uplink', 'earlyMedia')},
                   'permissions': []})
        # Heartbeats are intentionally unacknowledged by the public device protocol.
        self.send(envelope('heartbeat', {'battery': 100, 'charging': True, 'network': 'wifi', 'signalDbm': None,
                                        'shizuku': 'unknown', 'paused': False}, 'evt'))

    def _read(self, size):
        while len(self.buffer) < size:
            data = self.sock.recv(65536)
            require(bool(data), 'device WebSocket closed unexpectedly')
            self.buffer.extend(data)
        value = bytes(self.buffer[:size])
        del self.buffer[:size]
        return value

    def send(self, message):
        self.sock.sendall(ws_frame(json.dumps(message, separators=(',', ':')).encode()))

    def receive(self):
        while True:
            a, b = self._read(2)
            require(a & 0x80 != 0 and a & 0x70 == 0 and b & 0x80 == 0, 'simple unmasked server WebSocket frame required')
            size = b & 127
            if size == 126:
                size = struct.unpack('!H', self._read(2))[0]
            elif size == 127:
                size = struct.unpack('!Q', self._read(8))[0]
            require(size <= MAX_FRAME, 'bounded server WebSocket frame required')
            payload = self._read(size)
            if a & 15 == 9:
                self.sock.sendall(ws_frame(payload, opcode=10))
                continue
            require(a & 15 == 1, 'device expects text frames only')
            return json.loads(payload.decode('utf-8'))

    def event(self, kind, payload=None, message=None):
        message = message or envelope(kind, payload, 'evt')
        self.send(message)
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            reply = self.receive()
            if reply.get('type') == 'ack' and reply.get('payload', {}).get('refId') == message['id']:
                require(reply['payload'].get('ok') is True and reply['payload'].get('error') is None,
                        'synthetic device event must be ACKed')
                return message
            require(reply.get('type') == 'config.update', 'no SMS send probe or call command may reach synthetic device')
            self.send(envelope('ack', {'refId': reply['id'], 'ok': True, 'error': None}, 'evt'))
        raise SmokeFailure('device event ACK timeout')

    def close(self):
        try:
            self.sock.sendall(ws_frame(struct.pack('!H', 1000), opcode=8))
        except OSError:
            pass
        self.sock.close()


def sql_literal(value):
    require(isinstance(value, str) and '\x00' not in value, 'safe synthetic SQL literal required')
    # Fixed dollar quoting avoids dependence on standard_conforming_strings.
    marker = '$native_business_smoke$'
    require(marker not in value, 'safe synthetic SQL literal required')
    return marker + value + marker


class Database:
    def __init__(self, cfg):
        self.cfg = cfg

    def query(self, expression):
        db = self.cfg['database']
        env = child_environment()
        env.update(PGHOST=db['host'], PGPORT=str(db['port']), PGDATABASE=db['database'], PGUSER=db['user'],
                   PGPASSWORD=db['password'], PGSSLMODE=db['sslMode'], PGCONNECT_TIMEOUT='5',
                   PGOPTIONS='-c statement_timeout=10000 -c lock_timeout=2000', PGAPPNAME='sip2im-native-business-smoke')
        result = subprocess.run([self.cfg.get('psql', 'psql'), '-X', '--no-password', '-qAt', '-v', 'ON_ERROR_STOP=1'],
                  input=expression, text=True, capture_output=True, env=env, timeout=20)
        require(result.returncode == 0 and len(result.stdout) <= MAX_FRAME, 'dedicated SQL check failed')
        try:
            return json.loads(result.stdout.strip())
        except (ValueError, TypeError):
            raise SmokeFailure('dedicated SQL must return one bounded JSON value') from None

    def preflight(self):
        value = self.query("SELECT json_build_object('database',current_database(),'user',current_user,"
            "'loopback',inet_server_addr() IN ('127.0.0.1'::inet,'::1'::inet),'port',inet_server_port(),"
            "'superuser',(SELECT rolsuper FROM pg_roles WHERE rolname=current_user),"
            "'devices',(SELECT count(*) FROM device),'pairs',(SELECT count(*) FROM paired_user),"
            "'sms',(SELECT count(*) FROM sms_message),'tasks',(SELECT count(*) FROM sms_task),"
            "'calls',(SELECT count(*) FROM call_session),'access',(SELECT count(*) FROM api_account),"
            "'latched',(SELECT count(*) FROM channel WHERE business_health->>'authLatched'='true'));\n")
        db = self.cfg['database']
        require(value.get('database') == db['database'] and value.get('user') == db['user']
                and value.get('port') == db['port'] and value.get('loopback') is True and value.get('superuser') is False,
                'SQL identity must confirm loopback dedicated non-superuser database')
        require(all(value.get(k) == 0 for k in ('devices', 'pairs', 'sms', 'tasks', 'calls', 'access', 'latched')),
                'clean dedicated database without devices queues accounts or auth latch required')

    def health(self):
        return self.query("SELECT business_health FROM channel WHERE platform='qq';\n")

    def message(self, event_id):
        return self.query("SELECT COALESCE(json_agg(json_build_object('id',id,'result',qq_forward_result)), '[]'::json) "
                          "FROM sms_message WHERE event_id=" + sql_literal(event_id) + ';\n')

    def legacy(self, device_id):
        message_id, event_id = ident('sms'), ident('evt')
        self.query("WITH inserted AS (INSERT INTO sms_message(id,event_id,device_id,direction,peer,peer_kind,body,parts,occurred_at) VALUES("
                   + ','.join(map(sql_literal, (message_id, event_id, device_id, 'in', '+12025550199', 'e164',
                                              'synthetic legacy NULL only')))
                   + ",1,clock_timestamp()-interval '1 hour') RETURNING id) SELECT json_build_object('inserted',count(*)) FROM inserted;\n")
        return message_id, event_id


class NativeBusinessSmoke:
    def __init__(self, cfg):
        self.cfg = cfg
        self.process = self.adapter = self.device = None
        self.temporary = None
        self.token = None
        self.report = {'binarySha256': None, 'checks': []}
        self.db = Database(cfg)

    def check(self, label, ok=True):
        require(ok, label)
        self.report['checks'].append(label)

    def request(self, path, method='GET', body=None, device_token=None):
        # Exact allowlist: no arbitrary URL/redirect, outbound SMS, calls or login recovery.
        base = path.split('?', 1)[0]
        reads = {'/api/health', '/readyz', '/api/channels', '/api/business-health', '/api/channels/qq/paired-user', '/api/sms', '/api/settings'}
        posts = {'/api/auth/login', '/api/devices/binding-codes/v2', '/api/device/bind-v2', '/api/channels/qq/pairing-code'}
        require((method == 'GET' and base in reads and body is None) or (method == 'POST' and path in posts)
                or (method == 'PUT' and path == '/api/settings' and body == {'smsForward': True}),
                'only reviewed synthetic API routes allowed')
        require(device_token is None or path == '/api/device/bind-v2', 'device credential only used for v2 binding')
        headers = {'Content-Type': 'application/json', 'Origin': 'http://127.0.0.1:' + str(self.cfg['port'])}
        bearer = device_token if device_token is not None else self.token
        if bearer:
            headers['Authorization'] = 'Bearer ' + bearer
        connection = http.client.HTTPConnection('127.0.0.1', self.cfg['port'], timeout=15)
        try:
            connection.request(method, path, None if body is None else json.dumps(body).encode(), headers)
            response = connection.getresponse()
            raw = response.read(MAX_FRAME + 1)
            require(len(raw) <= MAX_FRAME, 'bounded API response required')
            require(response.status == 200, 'reviewed API route must return HTTP200: ' + base)
            if base in {'/api/channels', '/api/business-health'}:
                require(response.getheader('Cache-Control') == 'no-store', 'business API must be no-store')
            return json.loads(raw)
        finally:
            connection.close()

    def wait(self, predicate, label, seconds=15):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            require(self.process is None or self.process.poll() is None, 'native binary exited unexpectedly')
            if self.adapter:
                self.adapter.healthy()
            if predicate():
                return
            time.sleep(.12)
        raise SmokeFailure(label)

    def prepare(self):
        binary, data = Path(self.cfg['binary']), Path(self.cfg['dataDir'])
        require(binary.is_absolute() and data.is_absolute() and binary.is_file() and not binary.is_symlink()
                and data.is_dir() and not data.is_symlink(), 'explicit existing binary and installed data directory required')
        digest = hashlib.sha256()
        with binary.open('rb') as stream:
            require(stream.read(4) == b'\x7fELF', 'final Linux ELF binary required')
            stream.seek(0)
            for chunk in iter(lambda: stream.read(1024 * 1024), b''):
                digest.update(chunk)
        self.report['binarySha256'] = digest.hexdigest()
        config = data / 'config.toml'
        require(config.is_file() and not config.is_symlink() and config.stat().st_mode & 0o077 == 0,
                'private installed config required')
        tables = parse_generated_toml(config.read_text())
        validate_installed(self.cfg, tables)
        self.original_hash = hashlib.sha256(config.read_bytes()).hexdigest()
        overlay = data / 'platforms.toml'
        self.original_overlay_hash = hashlib.sha256(overlay.read_bytes()).hexdigest() if overlay.exists() else None
        if overlay.exists():
            require(not overlay.is_symlink() and overlay.stat().st_mode & 0o077 == 0, 'private inactive installed overlay required')
            previous = parse_generated_toml(overlay.read_text())
            require(not any(previous.get('adapters.' + p, {}).get('enabled', False) for p in ('qq', 'telegram')),
                    'installed overlay may not enable real adapters')
        with socket.socket() as probe:
            try:
                probe.bind(('127.0.0.1', self.cfg['port']))
            except OSError:
                raise SmokeFailure('dedicated application port already in use; stop other binary first') from None
        require(shutil.which(self.cfg.get('psql', 'psql')) is not None, 'psql client required')
        self.db.preflight()
        self.check('dedicated clean SQL identity and final Linux binary verified')
        self.temporary = tempfile.TemporaryDirectory(prefix='sip2im-business-', dir='/tmp')
        root = Path(self.temporary.name)
        os.chmod(root, 0o700)
        self.config_path, self.overlay_path = root / 'config.toml', root / 'platforms.toml'
        self.socket_path = root / 'qq.sock'
        require(len(str(self.socket_path).encode()) < 100, 'short dedicated Unix socket path required')
        runtime = {'server': {'host': '127.0.0.1', 'port': self.cfg['port'], 'public_host': '127.0.0.1:' + str(self.cfg['port'])},
                   'database': self.cfg['database'],
                   'paths': {**tables['paths'], 'run': str(root)},
                   'adapters.qq': {'enabled': True, 'socket': str(self.socket_path)},
                   'adapters.telegram': {'enabled': False, 'socket': str(root / 'telegram.sock'), 'api_id': 0, 'api_hash': ''},
                   'test': {'probe_api': False, 'probe_answer_inbound': False},
                   'access': {'host': '127.0.0.1', 'sip_enabled': False, 'smpp_enabled': False}}
        for path, contents in ((self.config_path, render_toml(runtime)), (self.overlay_path, render_toml({
                'adapters.qq': {'enabled': True, 'sms_commands_enabled': False, 'sms_forward_enabled': True},
                'adapters.telegram': {'enabled': False}}))):
            with path.open('x', encoding='utf-8') as stream:
                os.chmod(path, 0o600)
                stream.write(contents)
        self.check('isolated temporary config enables synthetic QQ only; original config untouched')

    def start(self):
        self.process = subprocess.Popen([self.cfg['binary'], 'serve', '--data-dir', self.cfg['dataDir'],
                '--config', str(self.config_path), '--port', str(self.cfg['port'])], env=child_environment(),
                cwd=self.temporary.name, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        def ready():
            try:
                return self.request('/readyz').get('data') == {'ok': True, 'scope': 'core'}
            except (OSError, http.client.HTTPException, ValueError, SmokeFailure):
                return False
        self.wait(ready, 'native Core readiness timeout', 90)
        self.adapter = SyntheticAdapter(self.socket_path)
        self.token = self.request('/api/auth/login', 'POST', {'username': self.cfg['admin'], 'password': self.cfg['password']})['data']['token']
        self.check('native binary starts and public adapter three-step negotiation succeeds')

    def blocked(self):
        qq = next((c for c in self.request('/api/channels')['data'] if c.get('platform') == 'qq'), {})
        health = qq.get('businessHealth', {})
        return (health.get('account', {}).get('authentication') == 'reauth_required'
                and health.get('smsForwarding') == {'state': 'blocked', 'reason': 'QQ_AUTH_REQUIRED'}
                and health.get('delivery') == 'unobserved' and health.get('recommendedAction') == 'reauthenticate')

    def assert_health(self, label):
        self.check(label + ': API/UI health projection blocked', self.blocked())
        health = self.request('/api/health')['data']
        self.check(label + ': legacy health DB OK and QQ IPC online, not business green',
                   health.get('ok') is True and health.get('db') == 'ok' and health.get('adapters', {}).get('qq') == 'online')
        channels = self.request('/api/channels')['data']
        aggregate = self.request('/api/business-health')['data']
        self.check(label + ': authenticated business-health matches channels', aggregate.get('schemaVersion') == 1
                   and next(c['businessHealth'] for c in channels if c['platform'] == 'qq') ==
                   next(c['businessHealth'] for c in aggregate['channels'] if c['platform'] == 'qq'))
        persisted = self.db.health()
        self.check(label + ': durable auth latch matches exact synthetic account', persisted.get('accountId') == ACCOUNT
                   and persisted.get('authLatched') is True and persisted.get('authentication') == 'reauth_required'
                   and persisted.get('evidence', {}).get('kernelResult') == -10003)

    def bind_device(self):
        code = self.request('/api/devices/binding-codes/v2', 'POST', {})['data']
        token = base64.urlsafe_b64encode(secrets.token_bytes(32)).decode().rstrip('=')
        attempt = base64.urlsafe_b64encode(secrets.token_bytes(16)).decode().rstrip('=')
        result = self.request('/api/device/bind-v2', 'POST', {'protocolVersion': 2, 'attemptId': attempt, 'code': code['code'],
                   'manufacturer': 'Synthetic', 'model': 'No hardware', 'apiLevel': 34,
                   'apkVersion': 'synthetic-smoke', 'apkCode': 1, 'locale': 'en'}, device_token=token)['data']
        self.check('public v2 binding preserves synthetic attempt identity', result.get('attemptId') == attempt
                   and result.get('protocolVersion') == 2 and isinstance(result.get('deviceId'), str))
        self.device_id, self.device_token = result['deviceId'], token
        self.device = DeviceSocket(self.cfg['port'], token, self.device_id)
        self.check('public device hello snapshot ACKed and synthetic heartbeat submitted')

    def sms(self, body):
        return envelope('sms.received', {'subId': 1, 'slot': 0, 'from': '+12025550121', 'fromKind': 'e164',
                        'body': body, 'receivedAt': now_ms(), 'parts': 1}, 'evt')

    def result(self, event, state, reason):
        rows = self.db.message(event['id'])
        return len(rows) == 1 and isinstance(rows[0]['result'], dict) and all(
                rows[0]['result'].get(k) == v for k, v in {'state': state, 'reason': reason, 'noRetry': True}.items())

    def history(self, message_id):
        return next((row for row in self.request('/api/sms?deviceId=' + self.device_id + '&limit=200')['data']
                     if row.get('id') == message_id), None)

    def run(self):
        self.prepare()
        self.start()
        code = self.request('/api/channels/qq/pairing-code', 'POST', {})['data']['code']
        self.adapter.pair(code)
        self.wait(lambda: self.adapter.send_count == 1, 'synthetic pairing reply not handed off')
        pair = self.request('/api/channels/qq/paired-user')['data']
        self.check('public pairing pins synthetic peer', pair.get('platformUserId') == PEER)
        # Pairing reply is the sole accepted generic text; it cannot prove SMS delivery.
        self.adapter.probe()
        self.adapter.reject = True
        self.bind_device()
        if self.request('/api/settings')['data'].get('smsForward') is not True:
            self.request('/api/settings', 'PUT', {'smsForward': True})
        legacy_id, legacy_event = self.db.legacy(self.device_id)
        self.check('synthetic old NULL row remains not observed', self.db.message(legacy_event)[0]['result'] is None)
        original = self.sms('synthetic-native-business-w21-only')
        self.device.event('sms.received', message=original)
        self.check('device SMS ingestion ACK does not claim platform delivery')
        self.wait(lambda: self.result(original, 'rejected', 'auth_failed'), 'typed w21 forward not settled rejected')
        self.check('DB original received SMS projection is rejected auth_failed noRetry')
        self.wait(self.blocked, 'business auth latch not projected blocked')
        self.assert_health('after exact kernel w21 rejection')
        rows = self.db.message(original['id'])
        first_id = rows[0]['id']
        entry = self.history(first_id)
        self.check('SMS history API shows rejected original row without extra forwarding record',
                   entry is not None and entry.get('forwarding', {}).get('qq', {}).get('state') == 'rejected'
                   and entry['forwarding']['qq'].get('reason') == 'auth_failed'
                   and entry['forwarding']['qq'].get('noRetry') is True)
        self.check('exactly one synthetic SMS handoff was rejected; never upstream accepted',
                   self.adapter.send_count == 2 and self.adapter.rejected_count == 1)
        self.adapter.probe()
        self.assert_health('after ordinary online status probe')
        self.device.event('sms.received', message=original)
        self.check('duplicate original event retains exactly one immutable rejected SMS', self.result(original, 'rejected', 'auth_failed'))
        self.check('ordinary online and exact replay do not send again', self.adapter.send_count == 2)
        self.stop()
        self.check('first native binary gracefully stopped before restart')
        self.start()
        self.assert_health('after native restart same database and runtime config')
        self.adapter.reject = True
        self.adapter.probe()
        self.assert_health('after restart ordinary online cannot clear auth latch')
        self.device = DeviceSocket(self.cfg['port'], self.device_token, self.device_id)
        fresh = self.sms('synthetic-native-business-after-restart-only')
        self.device.event('sms.received', message=fresh)
        self.wait(lambda: self.result(fresh, 'suppressed', 'reauth_required'), 'fresh SMS not suppressed after restart')
        self.check('new received SMS after restart is durably suppressed reauth_required noRetry')
        self.device.event('sms.received', message=original)
        self.check('original event replay after restart retains rejected result', self.result(original, 'rejected', 'auth_failed'))
        self.adapter.probe()
        self.check('restart old NULL record still has no prepared intent', self.db.message(legacy_event)[0]['result'] is None)
        self.check('history exposes old NULL as unobserved, not queued', self.history(legacy_id).get('forwarding', {}).get('qq') is None)
        # Bounded observation only; never keep a daemon or send live probes.
        until = time.monotonic() + 1.0
        while time.monotonic() < until:
            self.adapter.healthy()
            require(self.adapter.send_count == 0, 'no restart fresh suppressed duplicate or legacy message may be handed off')
            time.sleep(.05)
        self.check('no second synthetic SMS send; no NULL backfill or replay handoff after restart')
        self.stop()
        self.check('restarted binary and all synthetic transports gracefully stopped')
        config = Path(self.cfg['dataDir']) / 'config.toml'
        overlay = config.with_name('platforms.toml')
        self.check('original installed config and overlay unchanged', hashlib.sha256(config.read_bytes()).hexdigest() == self.original_hash
                   and (hashlib.sha256(overlay.read_bytes()).hexdigest() if overlay.exists() else None) == self.original_overlay_hash)
        return self.report

    def stop(self):
        if self.device:
            self.device.close()
            self.device = None
        if self.process and self.process.poll() is None:
            self.process.send_signal(signal.SIGTERM)
            try:
                code = self.process.wait(timeout=25)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait(timeout=10)
                raise SmokeFailure('native binary graceful shutdown timeout') from None
            require(code == 0, 'native binary graceful exit must be zero')
        self.process = None
        if self.adapter:
            self.adapter.close()
            self.adapter = None
        self.token = None

    def close(self):
        try:
            self.stop()
        finally:
            if self.temporary:
                self.temporary.cleanup()
                self.temporary = None


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    report = {'binarySha256': None, 'checks': []}
    smoke = None
    try:
        require(argv == ['--dedicated'], 'explicit --dedicated required; stdin config only')
        raw = sys.stdin.buffer.read(65537)
        require(len(raw) <= 65536, 'bounded stdin config required')
        cfg = validate_config(json.loads(raw), dedicated=True)
        smoke = NativeBusinessSmoke(cfg)
        report = smoke.report
        smoke.run()
        smoke.close()
        print(json.dumps(report, ensure_ascii=False))
        return 0
    except BaseException as error:
        # Never echo traceback, raw upstream errors, secrets, SQL or business bodies.
        label = str(error) if isinstance(error, SmokeFailure) else 'native business smoke failed; private inputs and child output withheld'
        report['checks'].append({'failed': label})
        if smoke:
            try:
                smoke.close()
            except BaseException:
                report['checks'].append({'failed': 'native business smoke cleanup failed'})
        print(json.dumps(report, ensure_ascii=False))
        return 1


if __name__ == '__main__':
    sys.exit(main())
