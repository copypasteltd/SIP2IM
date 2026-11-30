import asyncio
import unittest
from datetime import datetime, timezone
from types import SimpleNamespace
from voipgw_tg.backend import TelegramBackend

class SessionPasswordNeededError(Exception): pass

class FakeClient:
    def __init__(self):
        self.connected = False; self.authorized = False; self.sent = []; self.send_options = []
        self.require_password = False
    def add_event_handler(self, callback, event): self.callback = callback
    def is_connected(self): return self.connected
    async def connect(self): self.connected = True
    async def is_user_authorized(self): return self.authorized
    async def send_code_request(self, phone): self.phone = phone; return SimpleNamespace(phone_code_hash='hash')
    async def sign_in(self, **kwargs):
        if 'code' in kwargs and self.require_password: raise SessionPasswordNeededError()
        self.authorized = True
    async def get_me(self): return SimpleNamespace(id=42, is_self=True, username='tester')
    async def send_message(self, user, text, **options):
        self.sent.append((user, text)); self.send_options.append(options)
    async def disconnect(self): self.connected = False
    async def log_out(self): self.authorized = False; self.connected = False; return True

class BackendTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.events = []
        async def emit(event): self.events.append(event); return {'ok': True}
        self.client = FakeClient(); self.backend = TelegramBackend(self.client, object(), emit)

    async def login(self, password=False):
        self.client.require_password = password
        self.assertEqual(await self.backend.handle('account.login', {}), (True, None))
        self.assertEqual(await self.backend.handle('account.login.submit', {'step':'phone','value':'+100000'}), (True, None))
        self.assertEqual(await self.backend.handle('account.login.submit', {'step':'code','value':'123'}), (True, None))
        if password: self.assertEqual(await self.backend.handle('account.login.submit', {'step':'password','value':'secret'}), (True, None))

    async def test_login_send_logout_and_voice(self):
        startup = await self.backend.startup()
        self.assertTrue(startup[1]['payload']['login']); self.assertFalse(startup[1]['payload']['dial'])
        self.assertEqual(await self.backend.handle('message.send', {'userId':'9','text':'hi'}), (False, 'CHANNEL_UNAVAILABLE'))
        await self.login(True)
        self.assertEqual([e['payload']['step'] for e in self.events if e['type']=='login.step'], ['phone','code','password'])
        self.assertEqual(await self.backend.handle('message.send', {'userId':'9','text':'hi'}), (True, None))
        self.assertEqual(self.client.sent, [(9, 'hi')])
        self.assertEqual(await self.backend.handle('message.send', {'userId':'@foo','text':'hi'}), (False, 'BAD_MESSAGE'))
        self.assertEqual(await self.backend.handle('call.dial', {}), (False, 'CAPABILITY_UNSUPPORTED'))
        self.assertEqual(await self.backend.handle('account.logout', {}), (True, None))
        self.assertEqual(self.backend.state['state'], 'logged_out')
        self.assertNotIn('secret', str(self.events))

    async def test_invalid_step_and_failure_do_not_leak(self):
        await self.backend.handle('account.login', {})
        self.assertEqual(await self.backend.handle('account.login.submit', {'step':'code','value':'123'}), (False, 'BAD_MESSAGE'))
        async def fail(phone): raise ValueError('sensitive')
        self.client.send_code_request = fail
        self.assertEqual(await self.backend.handle('account.login.submit', {'step':'phone','value':'123'}), (False, 'TIMEOUT_UNKNOWN'))
        self.assertEqual(self.backend.step, 'phone')

    async def test_private_incoming_message_and_filtering(self):
        await self.login()
        self.events.clear()
        sender = SimpleNamespace(first_name='Alice', username=None, contact=True)
        class Event:
            is_private=True; out=False; raw_text='hello'; sender_id=9; id=33
            date=datetime(2024,1,1,tzinfo=timezone.utc); message=SimpleNamespace(fwd_from=None)
            async def get_sender(self): return sender
        event=Event(); await self.client.callback(event)
        self.assertEqual(self.events[-1]['payload'], {'platformMessageId':'33','senderId':'9','senderName':'Alice','chatType':'private','forwarded':False,'isContact':True,'text':'hello','ts':1704067200000})
        event.is_private=False; await self.client.callback(event)
        self.assertEqual(len(self.events), 1)

    async def test_reconnect_replays_pending_step_after_lost_ack(self):
        await self.backend.handle('account.login', {})
        async def lost(event): raise asyncio.TimeoutError()
        self.backend.emit = lost
        self.assertEqual(await self.backend.handle('account.login.submit', {'step':'phone','value':'+100000'}), (False, 'TIMEOUT_UNKNOWN'))
        self.assertEqual(self.backend.step, 'code')
        messages = await self.backend.startup()
        self.assertEqual(messages[2]['payload']['state'], 'login_pending')
        self.assertEqual(messages[3]['payload']['step'], 'code')
        self.assertEqual(self.client.phone, '+100000')

    async def test_lost_state_ack_after_signin_recovers_authorized_state(self):
        await self.backend.handle('account.login', {})
        await self.backend.handle('account.login.submit', {'step':'phone','value':'+100000'})
        async def lost(event): raise asyncio.TimeoutError()
        self.backend.emit = lost
        self.assertEqual(await self.backend.handle('account.login.submit', {'step':'code','value':'123'}), (False, 'TIMEOUT_UNKNOWN'))
        messages = await self.backend.startup()
        self.assertEqual(messages[2]['payload']['state'], 'logged_in')
        self.assertEqual(len(messages), 3)

    async def test_send_and_logout_are_serialized(self):
        await self.login()
        entered, release = asyncio.Event(), asyncio.Event()
        async def send(user, text):
            entered.set(); await release.wait(); self.client.sent.append((user,text))
        self.client.send_message = send
        sending = asyncio.create_task(self.backend.handle('message.send', {'userId':'9','text':'hi'}))
        await entered.wait()
        logout = asyncio.create_task(self.backend.handle('account.logout', {}))
        await asyncio.sleep(0)
        self.assertTrue(self.client.authorized)
        release.set()
        self.assertEqual(await sending, (True, None))
        self.assertEqual(await logout, (True, None))
        self.assertFalse(self.client.authorized)


class FakeStore:
    account_id = 42

    def __init__(self, recovered='saved_fixture', fenced=False):
        self.state = recovered
        self.fenced = fenced
        self.operations = []

    @property
    def recovery_token(self):
        return None if self.fenced else self.state

    def check_current(self):
        pass

    def remember(self, token):
        self.operations.append('save')
        self.state = token

    def begin_logout(self, token):
        self.operations.append('fence')
        self.state = token
        self.fenced = True

    def finish_logout(self):
        self.operations.append('clear')
        self.state = None
        self.fenced = False

    def close(self):
        self.operations.append('close')


class PersistentBackendTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.events = []
        self.clients = []

    async def emit(self, event):
        self.events.append(event)
        return {'ok': True}

    def make_client(self, authorized=False):
        client = FakeClient()
        client.authorized = authorized
        client.session = SimpleNamespace(save=lambda: 'saved_fixture')
        self.clients.append(client)
        return client

    async def test_recovery_and_explicit_logout_fresh_login(self):
        store = FakeStore()
        old = self.make_client(authorized=True)
        backend = TelegramBackend(old, object(), self.emit, self.make_client, persistent=store)
        startup = await backend.startup()
        self.assertEqual(startup[2]['payload']['selfId'], '42')
        self.assertEqual(store.operations, ['save'])
        self.assertNotIn(store.state, repr(startup))
        self.assertEqual(await backend.handle('account.logout', {}), (True, None))
        self.assertEqual(store.operations, ['save', 'fence', 'clear'])
        self.assertEqual(self.events[-1]['payload']['state'], 'logged_out')
        self.assertIsNone(backend.client)
        self.assertEqual(await backend.handle('account.login', {}), (True, None))
        self.assertIsNot(backend.client, old)
        self.assertEqual(backend.step, 'phone')

    async def test_untrusted_identity_cannot_report_logged_in_or_remove_session(self):
        users = [None, SimpleNamespace(id=42), SimpleNamespace(id=42, is_self=True, bot=True)]
        users.extend(SimpleNamespace(id=value, is_self=True) for value in (True, '42', 0, 43))
        for user in users:
            with self.subTest(user=user):
                store = FakeStore()
                client = self.make_client(authorized=True)
                async def get_me(): return user
                client.get_me = get_me
                backend = TelegramBackend(client, object(), self.emit, persistent=store)
                startup = await backend.startup()
                self.assertEqual(startup[2]['payload']['state'], 'offline')
                self.assertIsNone(startup[2]['payload']['selfId'])
                self.assertFalse(any(startup[1]['payload'].values()))
                self.assertEqual(await backend.handle('account.logout', {}), (False, 'CHANNEL_UNAVAILABLE'))
                self.assertFalse(store.operations)
                self.assertTrue(client.authorized)

    async def test_unknown_logout_never_clears_or_reconnects_with_fenced_token(self):
        store = FakeStore()
        client = self.make_client(authorized=True)
        async def failed_logout():
            self.assertTrue(store.fenced)
            return False
        client.log_out = failed_logout
        backend = TelegramBackend(client, object(), self.emit, persistent=store)
        await backend.startup()
        self.assertEqual(await backend.handle('account.logout', {}), (False, 'TIMEOUT_UNKNOWN'))
        self.assertEqual(store.operations, ['save', 'fence'])
        self.assertEqual([event['payload']['state'] for event in self.events], ['offline'])
        self.assertIsNone(store.recovery_token)
        restarted = TelegramBackend(None, object(), self.emit, self.make_client, persistent=store)
        state = await restarted.startup()
        self.assertEqual(state[2]['payload']['state'], 'offline')
        self.assertFalse(any(state[1]['payload'].values()))
        self.assertEqual(await restarted.handle('account.login', {}), (False, 'CHANNEL_UNAVAILABLE'))
        self.assertEqual(len(self.clients), 1)

    async def test_session_ownership_change_prevents_connection(self):
        store = FakeStore()
        client = self.make_client(authorized=True)
        def replaced(): raise OSError('fixture')
        store.check_current = replaced
        backend = TelegramBackend(client, object(), self.emit, persistent=store)
        snapshot = await backend.startup()
        self.assertFalse(client.connected)
        self.assertEqual(snapshot[2]['payload']['state'], 'offline')
        self.assertFalse(any(snapshot[1]['payload'].values()))
        self.assertFalse(store.operations)

    async def test_normal_shutdown_disconnects_without_logging_out_or_clearing(self):
        store = FakeStore()
        client = self.make_client(authorized=True)
        backend = TelegramBackend(client, object(), self.emit, persistent=store)
        await backend.startup()
        await backend.close()
        self.assertFalse(client.connected)
        self.assertTrue(client.authorized)
        self.assertEqual(store.operations, ['save', 'close'])


class FixtureUser(SimpleNamespace):
    pass


class FixturePeerUser:
    def __init__(self, user_id):
        self.user_id = user_id


class FixtureInputPeerUser(FixturePeerUser):
    pass


class ScopedTextTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.events = []
        self.scope = object()
        self.client = FakeClient()
        self.client.authorized = True
        self.client.session = SimpleNamespace(save=lambda: 'saved_fixture')
        self.peer_requests = []

        async def get_me():
            return FixtureUser(id=42, is_self=True)

        async def get_input_entity(peer):
            self.peer_requests.append(peer)
            return FixtureInputPeerUser(peer.user_id)

        self.client.get_me = get_me
        self.client.get_input_entity = get_input_entity

    async def emit(self, event):
        self.events.append(event)
        return {'ok': True}

    def backend(self, store, enabled=True, sms_commands_enabled=False, sms_forward_enabled=False, alert_push_enabled=False):
        return TelegramBackend(self.client, object(), self.emit, persistent=store, user_type=FixtureUser,
                               text_enabled=enabled, text_scope=lambda: self.scope, peer_user_type=FixturePeerUser,
                               input_peer_user_type=FixtureInputPeerUser, sms_commands_enabled=sms_commands_enabled,
                               sms_forward_enabled=sms_forward_enabled, alert_push_enabled=alert_push_enabled)

    def event(self):
        return SimpleNamespace(is_private=True, out=False, raw_text='绑定 10203040', sender_id=9,
                               date=datetime(2024, 1, 1, tzinfo=timezone.utc), sender=FixtureUser(id=9, contact=True),
                               message=SimpleNamespace(id=33, peer_id=FixturePeerUser(9), fwd_from=None))

    async def test_only_enabled_recovered_session_reports_scoped_text(self):
        for enabled, recovered in ((False, 'saved_fixture'), (True, None)):
            self.client.connected = False
            backend = self.backend(FakeStore(recovered=recovered), enabled, sms_commands_enabled=True)
            startup = await backend.startup()
            capability = startup[1]['payload']
            self.assertNotIn('scopedText', capability)
            self.assertNotIn('scopedSmsCommands', capability)
            self.assertFalse(capability['sendMessage'] or capability['receiveMessage'])
            await backend.on_message(self.event(), source=self.client)
            self.assertFalse(self.events)
        self.client.connected = False
        backend = self.backend(FakeStore())
        startup = await backend.startup()
        self.assertEqual(startup[2]['payload']['selfId'], '42')
        self.assertIs(type(startup[1]['payload']['scopedText']), int)
        self.assertEqual(startup[1]['payload']['scopedText'], 1)
        self.assertNotIn('scopedSmsCommands', startup[1]['payload'])
        self.assertNotIn('scopedNotifications', startup[1]['payload'])
        self.assertNotIn('scopedSmsForward', startup[1]['payload'])
        self.assertNotIn('scopedAlertPush', startup[1]['payload'])
        self.assertTrue(startup[1]['payload']['sendMessage'] and startup[1]['payload']['receiveMessage'])

    async def test_notification_markers_require_recovered_scope_and_match_flags(self):
        for sms_forward, alert_push in ((False, False), (True, False), (False, True), (True, True)):
            with self.subTest(sms_forward=sms_forward, alert_push=alert_push):
                self.client.connected = False
                backend = self.backend(FakeStore(), sms_forward_enabled=sms_forward, alert_push_enabled=alert_push)
                capability = (await backend.startup())[1]['payload']
                self.assertEqual(capability.get('scopedNotifications'), 1 if sms_forward or alert_push else None)
                self.assertEqual(capability.get('scopedSmsForward'), 1 if sms_forward else None)
                self.assertEqual(capability.get('scopedAlertPush'), 1 if alert_push else None)
        self.client.connected = False
        unrecovered = self.backend(FakeStore(recovered=None), sms_forward_enabled=True)
        self.assertNotIn('scopedNotifications', (await unrecovered.startup())[1]['payload'])
        # Startup advertises configured capability before the IPC handshake is ready.
        # A current scope is still mandatory for each actual inbound or outbound operation.
        self.scope = None
        unscoped = self.backend(FakeStore(), sms_forward_enabled=True)
        self.assertEqual((await unscoped.startup())[1]['payload']['scopedNotifications'], 1)
        payload = {'userId': '9', 'text': 'fixture text', 'accountId': '42', 'notificationKind': 'sms'}
        self.assertEqual(await unscoped.handle('message.send', payload), (False, 'CHANNEL_UNAVAILABLE'))
        await self.client.callback(self.event())
        self.assertFalse(self.events)
        self.assertFalse(self.client.sent)

    async def test_receive_emits_only_verified_private_server_identity(self):
        backend = self.backend(FakeStore())
        await backend.startup()
        for field, bad in (('is_private', 1), ('out', True), ('out', None), ('sender_id', 10), ('sender_id', True),
                           ('sender', FixtureUser(id=10)), ('raw_text', ''), ('raw_text', 'ordinary private text'),
                           ('raw_text', '短信 +85200000000 opt-in required')):
            event = self.event()
            setattr(event, field, bad)
            await self.client.callback(event)
        for field, bad in (('peer_id', SimpleNamespace(user_id=9)), ('peer_id', FixturePeerUser(10)),
                           ('id', 0), ('id', True), ('id', -1), ('fwd_from', object())):
            event = self.event()
            setattr(event.message, field, bad)
            await self.client.callback(event)
        await backend.on_message(self.event(), source=FakeClient())
        self.assertFalse(self.events)
        await self.client.callback(self.event())
        event, = self.events
        payload = event['payload']
        self.assertEqual(event['type'], 'message.received')
        self.assertEqual(payload['identity'], {'version': 1, 'accountId': '42', 'peer': {'type': 'user', 'id': '9'},
                                              'namespace': 'server', 'messageId': '33'})
        self.assertEqual((payload['senderId'], payload['platformMessageId'], payload['forwarded']), ('9', '33', False))
        self.assertNotIn('saved_fixture', str(self.events))

    async def test_contact_observation_is_forwarded_without_guessing(self):
        backend = self.backend(FakeStore())
        await backend.startup()
        for sender, expected in ((FixtureUser(id=9, contact=True), True),
                                 (FixtureUser(id=9, contact=False), False),
                                 (FixtureUser(id=9), None), (None, None)):
            with self.subTest(expected=expected):
                event = self.event()
                event.sender = sender
                await self.client.callback(event)
                self.assertIs(self.events.pop()['payload']['isContact'], expected)

    async def test_sms_opt_in_admits_only_bounded_command_shapes_as_original_text(self):
        backend = self.backend(FakeStore(), sms_commands_enabled=True)
        startup = await backend.startup()
        self.assertEqual(startup[1]['payload']['scopedText'], 1)
        marker = startup[1]['payload']['scopedSmsCommands']
        self.assertIs(type(marker), int)
        self.assertEqual(marker, 1)
        prefix = 'SMS +85200000000 '
        for text in (
            'plain private chat', 'let us sms +85200000000 tomorrow', 'Sms +85200000000 body',
            '/sms +85200000000 body', 'sms @contact body', 'sms ()-- body',
            'sms +85200000000,+85200000001 body', 'sms 123/456/789 body',
            'sms +85200000000/', 'sms +85200000000 \t\n\u3000',
            prefix + 'x' * (5001 - len(prefix)), prefix + '😀' * 2500,
        ):
            with self.subTest(rejected=text[:40]):
                event = self.event()
                event.raw_text = text
                await self.client.callback(event)
                self.assertFalse(self.events)

        for index, text in enumerate((
            '短信 +85200000000 第一行\n第二行😀', 'sms 00852(0000)－0000 body',
            'SMS 01230000000/+85200000000 body', 'SMS 01230000000／+85200000000 body',
            prefix + 'x' * (5000 - len(prefix)), prefix + '😀x' + '😀' * 2490,
        ), start=34):
            with self.subTest(accepted=text[:40]):
                event = self.event()
                event.raw_text = text
                event.message.id = index
                await self.client.callback(event)
                report = self.events.pop()
                self.assertEqual(report['type'], 'message.received')
                self.assertEqual(report['payload']['text'], text)
                self.assertEqual(report['payload']['identity'], {
                    'version': 1, 'accountId': '42', 'peer': {'type': 'user', 'id': '9'},
                    'namespace': 'server', 'messageId': str(index),
                })
        self.assertFalse(self.client.sent)

    async def test_sms_guard_requires_nonbot_nonself_typed_sender_and_current_scope(self):
        backend = self.backend(FakeStore(), sms_commands_enabled=True)
        await backend.startup()
        event = self.event()
        event.raw_text = '短信 +85200000000 fixture'
        for sender in (None, SimpleNamespace(id=9), FixtureUser(id=10), FixtureUser(id=9, bot=True),
                       FixtureUser(id=9, is_self=True), FixtureUser(id=9, deleted=True)):
            event.sender = sender
            await self.client.callback(event)
        event.sender_id = event.message.peer_id.user_id = 42
        event.sender = FixtureUser(id=42)
        await self.client.callback(event)
        event.sender_id = event.message.peer_id.user_id = 9
        event.sender = FixtureUser(id=9)
        for field, bad in (('is_private', False), ('out', True)):
            prior = getattr(event, field)
            setattr(event, field, bad)
            await self.client.callback(event)
            setattr(event, field, prior)
        peer = event.message.peer_id
        event.message.peer_id = SimpleNamespace(user_id=9)
        await self.client.callback(event)
        event.message.peer_id = peer
        event.message.fwd_from = object()
        await self.client.callback(event)
        event.message.fwd_from = None
        await backend.on_message(event, source=FakeClient())
        original_scope = self.scope
        self.scope = None
        await self.client.callback(event)
        self.scope = original_scope

        async def change_scope():
            self.scope = object()
            return FixtureUser(id=42, is_self=True)

        self.client.get_me = change_scope
        await self.client.callback(event)

        async def other_account():
            return FixtureUser(id=43, is_self=True)

        self.client.get_me = other_account
        await self.client.callback(event)
        self.assertFalse(self.events)
        self.assertFalse(self.client.sent)
        self.assertEqual(backend.state['state'], 'offline')

    async def test_scoped_notification_kinds_require_matching_opt_in_and_plain_text_options(self):
        backend = self.backend(FakeStore(), sms_forward_enabled=True, alert_push_enabled=True)
        await backend.startup()
        for kind in ('sms', 'alert'):
            payload = {'userId': '9', 'text': 'fixture text', 'accountId': '42', 'notificationKind': kind}
            self.assertEqual(await backend.handle('message.send', payload), (True, None))
            self.assertEqual(self.client.send_options[-1], {'parse_mode': None, 'link_preview': False})
        sms_only = self.backend(FakeStore(), sms_forward_enabled=True)
        await sms_only.startup()
        disabled = {'userId': '9', 'text': 'fixture text', 'accountId': '42', 'notificationKind': 'alert'}
        self.assertEqual(await sms_only.handle('message.send', disabled), (False, 'CAPABILITY_UNSUPPORTED'))
        invalid = {**disabled, 'notificationKind': 'voice'}
        self.assertEqual(await sms_only.handle('message.send', invalid), (False, 'BAD_MESSAGE'))
        missing_account = {key: value for key, value in invalid.items() if key != 'accountId'}
        self.assertEqual(await sms_only.handle('message.send', missing_account), (False, 'BAD_MESSAGE'))

    async def test_send_requires_matching_account_and_rechecks_scope_and_login(self):
        backend = self.backend(FakeStore(), sms_commands_enabled=True)
        await backend.startup()
        payload = {'userId': '9', 'text': 'fixture text'}
        for rejected in (payload, {**payload, 'accountId': '43'}, {**payload, 'accountId': 42}):
            self.assertEqual(await backend.handle('message.send', rejected), (False, 'BAD_MESSAGE'))
        self.assertFalse(self.peer_requests)
        payload['accountId'] = '42'
        self.assertEqual(await backend.handle('message.send', payload), (True, None))
        self.assertEqual(self.client.send_options[-1], {'parse_mode': None, 'link_preview': False})
        self.assertIsInstance(self.peer_requests[0], FixturePeerUser)
        self.assertIsInstance(self.client.sent[0][0], FixtureInputPeerUser)
        self.assertEqual(self.client.sent[0][0].user_id, 9)

        async def change_scope():
            self.scope = object()
            return FixtureUser(id=42, is_self=True)

        self.client.get_me = change_scope
        self.assertEqual(await backend.handle('message.send', payload), (False, 'CHANNEL_UNAVAILABLE'))
        await self.client.callback(self.event())
        self.assertFalse(self.events)

        async def other_account():
            return FixtureUser(id=43, is_self=True)

        self.client.get_me = other_account
        self.assertEqual(await backend.handle('message.send', payload), (False, 'CHANNEL_UNAVAILABLE'))
        self.assertEqual(len(self.client.sent), 1)
        self.assertEqual(backend.state['state'], 'offline')
