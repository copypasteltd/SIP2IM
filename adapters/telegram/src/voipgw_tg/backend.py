"""Optional Telethon messaging and account backend."""
import asyncio
import ipaddress
import logging
import re
from typing import Any, Awaitable, Callable

from .adapter import envelope, startup
from .config import PersistentSettings, is_account_id
from .persistent_session import PersistentSession

Emit = Callable[[dict[str, Any]], Awaitable[dict[str, Any]]]

_MAX_SMS_COMMAND_LENGTH = 5000
# One token: destination or SIM-number/destination. Require digits, but leave number validity to Core.
_SMS_NUMBER_PART = r'\+?(?=[()（）\-－]{0,31}[0-9])[0-9()（）\-－]{1,32}'
_SMS_COMMAND = re.compile(
    rf'(?:短信|sms|SMS)[ \t\r\n]+{_SMS_NUMBER_PART}(?:[/／]{_SMS_NUMBER_PART})?[ \t\r\n]+\S.*',
    re.DOTALL,
)


# Outbound call request (T7.2): "拨打 <number>" / "电话 <number>" / "call <number>".
_CALL_COMMAND = re.compile(rf'(?:拨打|打电话|电话|call|CALL|Call)[ \t]*{_SMS_NUMBER_PART}')


def _is_call_command(text: str) -> bool:
    return len(text) <= 64 and _CALL_COMMAND.fullmatch(text.strip(' \t\r\n')) is not None


def _is_sms_command(text: str) -> bool:
    if len(text) > _MAX_SMS_COMMAND_LENGTH or _SMS_COMMAND.fullmatch(text.strip(' \t\r\n')) is None:
        return False
    # Match the Core-side UTF-16 length ceiling on the unmodified command.
    return len(text.encode('utf-16-le')) <= 2 * _MAX_SMS_COMMAND_LENGTH


class BackendUnavailable(RuntimeError):
    """The optional Telethon dependency is unavailable."""


class AccountEvidenceError(RuntimeError):
    """An account action cannot be safely admitted or confirmed."""


def _state(state: str, user: Any = None) -> dict[str, Any]:
    alias = (getattr(user, 'username', None) or getattr(user, 'first_name', None)) if user is not None else None
    if not isinstance(alias, str) or not alias.isprintable() or len(alias) > 128:
        alias = None
    return {'state': state, 'selfId': str(user.id) if user is not None else None, 'alias': alias, 'detail': None}


class TelegramBackend:
    def __init__(self, client: Any, new_message: Any, emit: Emit, client_factory: Callable[[], Any] | None = None,
                 *, persistent: PersistentSession | None = None, user_type: type | None = None,
                 text_enabled: bool | None = None, text_scope: Callable[[], object | None] | None = None,
                 peer_user_type: type | None = None, input_peer_user_type: type | None = None,
                 sms_commands_enabled: bool = False, sms_forward_enabled: bool = False,
                 alert_push_enabled: bool = False, raw_calls: Any = None,
                 voice_factory: Callable[..., Any] | None = None) -> None:
        self.emit, self.new_message, self.client_factory = emit, new_message, client_factory
        self.raw_calls, self.voice_factory = raw_calls, voice_factory
        self.voice: Any = None
        self.send_audio: Callable[[int, bytes], None] | None = None
        self.persistent, self.user_type = persistent, user_type
        # Only direct standalone fixtures can omit the switch; create_backend always sets it.
        self._legacy_text = text_enabled is None
        self.text_enabled = text_enabled is True
        self._sms_commands_enabled = sms_commands_enabled is True
        self.sms_forward_enabled = sms_forward_enabled is True
        self.alert_push_enabled = alert_push_enabled is True
        self.notifications_enabled = self.sms_forward_enabled or self.alert_push_enabled
        self._text_scope = text_scope
        self.peer_user_type, self.input_peer_user_type = peer_user_type, input_peer_user_type
        # A fresh or replacement client cannot acquire text authority in this process.
        self._text_client = client if self.text_enabled and persistent is not None and persistent.recovery_token else None
        self.phone = self.phone_hash = self.step = None
        self.lock = asyncio.Lock()
        self.state = _state('logged_out')
        self._identity: int | None = None
        self._blocked = False
        self._closing = False
        self._use_client(client)

    def _use_client(self, client: Any) -> None:
        self.client = client
        if client is not None and (self.text_enabled or self._legacy_text):
            async def receive(event: Any) -> None:
                await self.on_message(event, source=client)
            client.add_event_handler(receive, self.new_message)
        if client is not None and self.raw_calls is not None:
            async def calls(update: Any) -> None:
                voice = self.voice
                if voice is not None and getattr(voice, '_client', None) is client:
                    await voice.on_update(update)
            client.add_event_handler(calls, self.raw_calls)

    def _unavailable(self) -> bool:
        return self._blocked or self._closing or (self.persistent is not None and self.persistent.fenced)

    def _clear_step(self) -> None:
        self.phone = self.phone_hash = self.step = None

    async def publish(self, kind: str, payload: dict[str, Any]) -> None:
        response = await self.emit(envelope(kind, payload))
        if response.get('ok') is not True:
            raise ConnectionError('core rejected event')

    async def set_state(self, state: str) -> None:
        self.state = _state(state)
        await self.publish('account.state', self.state)

    async def prompt(self, step: str) -> None:
        self.step = step
        await self.publish('login.step', {'step': step, 'qrPngBase64': None, 'hint': None})

    async def _confirmed_user(self, client: Any) -> Any:
        try:
            user = await client.get_me()
        except Exception:
            self.state = _state('offline')
            raise AccountEvidenceError('Telegram account identity unavailable') from None
        account_id = getattr(user, 'id', None)
        if (not is_account_id(account_id) or getattr(user, 'is_self', None) is not True
                or getattr(user, 'bot', False) is True or getattr(user, 'deleted', False) is True
                or (self.user_type is not None and not isinstance(user, self.user_type))
                or (self.persistent is not None and account_id != self.persistent.account_id)
                or (self._identity is not None and self._identity != account_id)):
            self._clear_step()
            self.state = _state('offline')
            self._blocked = True
            raise AccountEvidenceError('Telegram account identity unavailable')
        return user

    def _current_text_scope(self) -> object | None:
        return self._text_scope() if self._text_scope is not None else None

    def _text_session_current(self, client: Any) -> bool:
        store = self.persistent
        if (not self.text_enabled or self._text_scope is None or self._unavailable()
                or store is None or client is None or client is not self.client or client is not self._text_client
                or self.user_type is None or self.peer_user_type is None or self.input_peer_user_type is None
                or not is_account_id(store.account_id) or self._identity != store.account_id
                or self.state['state'] != 'logged_in'):
            return False
        try:
            store.check_current()
        except OSError:
            self.state = _state('offline')
            self._blocked = True
            return False
        try:
            token = store.recovery_token
            return bool(token and client.is_connected() is True and client.session.save() == token)
        except Exception:
            return False

    async def _confirm_text_client(self, client: Any, scope: object) -> bool:
        if self._current_text_scope() is not scope or not self._text_session_current(client):
            return False
        try:
            await self._confirmed_user(client)
        except AccountEvidenceError:
            return False
        return self._current_text_scope() is scope and self._text_session_current(client)

    async def _ensure_connected(self) -> None:
        if self.persistent is not None:
            try:
                self.persistent.check_current()
            except OSError:
                self.state = _state('offline')
                self._blocked = True
                raise AccountEvidenceError('Telegram session ownership unavailable') from None
        if not self.client.is_connected():
            await self.client.connect()

    async def _confirm_login(self) -> None:
        self._clear_step()
        user = await self._confirmed_user(self.client)
        self._identity = user.id
        if self.persistent is not None:
            try:
                self.persistent.remember(self.client.session.save())
            except Exception:
                self.state = _state('offline')
                self._blocked = True
                raise AccountEvidenceError('Telegram session could not be confirmed') from None
        self.state = _state('logged_in', user)

    async def startup(self) -> list[dict[str, Any]]:
        async with self.lock:
            messages = startup()
            try:
                if self._unavailable():
                    self.state = _state('offline')
                elif self.client is not None and (self.persistent is None or self.persistent.recovery_token
                                                  or self.step is not None or self.client.is_connected()):
                    await self._ensure_connected()
                    if await self.client.is_user_authorized() is True:
                        await self._confirm_login()
                    elif self._identity is not None or (self.persistent is not None and self.persistent.recovery_token):
                        # An existing account without positive platform evidence is never silently replaced.
                        self._blocked = True
                        self.state = _state('offline')
                    else:
                        self.state = _state('logged_out' if self.step is None else 'login_pending')
            except Exception:
                self.state = _state('offline')
            if not self._unavailable():
                messages[1]['payload']['login'] = True
                if self._legacy_text:
                    messages[1]['payload'].update(sendMessage=True, receiveMessage=True)
                elif self._text_session_current(self.client):
                    messages[1]['payload'].update(scopedText=1, sendMessage=True, receiveMessage=True)
                    if self._sms_commands_enabled:
                        messages[1]['payload']['scopedSmsCommands'] = 1
                    if self.notifications_enabled:
                        messages[1]['payload']['scopedNotifications'] = 1
                        if self.sms_forward_enabled:
                            messages[1]['payload']['scopedSmsForward'] = 1
                        if self.alert_push_enabled:
                            messages[1]['payload']['scopedAlertPush'] = 1
                    if self.voice_factory is not None and self.raw_calls is not None:
                        messages[1]['payload'].update(dial=True, receiveAudio=True, sendAudio=True, maxConcurrentCalls=1)
            messages[2]['payload'] = self.state.copy()
            if self.state['state'] == 'login_pending' and self.step:
                messages.append(envelope('login.step', {'step': self.step, 'qrPngBase64': None, 'hint': None}))
            return messages

    async def _login(self) -> None:
        if self.client is None:
            if self.client_factory is None:
                raise AccountEvidenceError('Telegram client unavailable')
            self._use_client(self.client_factory())
        await self._ensure_connected()
        if await self.client.is_user_authorized() is True:
            await self._confirm_login()
            await self.publish('account.state', self.state)
        else:
            if self._identity is not None or (self.persistent is not None and self.persistent.recovery_token):
                self._blocked = True
                self.state = _state('offline')
                raise AccountEvidenceError('Telegram account recovery requires reconciliation')
            self._clear_step()
            self.step = 'phone'
            await self.set_state('login_pending')
            await self.prompt('phone')

    async def _logout(self) -> None:
        client = self.client
        if client is not None:
            has_evidence = self._identity is not None or (self.persistent is not None and self.persistent.recovery_token is not None)
            if has_evidence:
                await self._ensure_connected()
            if client.is_connected() and await client.is_user_authorized() is True:
                await self._confirmed_user(client)
                self._clear_step()
                self.state = _state('offline')
                try:
                    if self.persistent is not None:
                        self.persistent.begin_logout(client.session.save())
                    self._blocked = True
                    if await client.log_out() is not True:
                        raise AccountEvidenceError('Telegram logout outcome unknown')
                    if self.persistent is not None:
                        self.persistent.finish_logout()
                except Exception:
                    try:
                        await self.publish('account.state', self.state)
                    except Exception:
                        pass  # The command still fails, even if Core missed the offline observation.
                    raise AccountEvidenceError('Telegram logout outcome unknown') from None
            elif has_evidence:
                self.state = _state('offline')
                raise AccountEvidenceError('Telegram logout identity could not be confirmed')
            else:
                await client.disconnect()
            # Telethon invalidates the session object on successful log_out. A later
            # explicit login obtains a fresh client and never resumes the old credential.
            if self.client_factory is not None:
                self._use_client(None)
        self._clear_step()
        self._identity = None
        self._blocked = False
        await self.set_state('logged_out')

    async def handle(self, kind: str, payload: dict[str, Any]) -> tuple[bool, str | None]:
        if kind.startswith('call.'):
            return await self._call(kind, payload)
        try:
            async with self.lock:
                if self._unavailable():
                    return False, 'CHANNEL_UNAVAILABLE'
                if kind == 'message.send':
                    return await self._send_text(payload)
                if kind == 'account.login':
                    await self._login()
                    return True, None
                if kind == 'account.logout':
                    await self._logout()
                    return True, None
                if kind == 'account.login.submit':
                    step, value = payload['step'], payload['value']
                    if self.client is None or step != self.step or not isinstance(value, str) or not value.strip():
                        return False, 'BAD_MESSAGE'
                    if step == 'phone':
                        try:
                            result = await self.client.send_code_request(value)
                        except Exception:
                            return False, 'TIMEOUT_UNKNOWN'
                        self.phone, self.phone_hash = value, result.phone_code_hash
                        await self.prompt('code')
                    elif step == 'code':
                        try:
                            await self.client.sign_in(phone=self.phone, code=value, phone_code_hash=self.phone_hash)
                        except Exception as exc:
                            if type(exc).__name__ != 'SessionPasswordNeededError':
                                return False, 'TIMEOUT_UNKNOWN'
                            await self.prompt('password')
                            return True, None
                        await self._confirm_login()
                        await self.publish('account.state', self.state)
                    elif step == 'password':
                        try:
                            await self.client.sign_in(password=value)
                        except Exception:
                            return False, 'TIMEOUT_UNKNOWN'
                        await self._confirm_login()
                        await self.publish('account.state', self.state)
                    else:
                        return False, 'CAPABILITY_UNSUPPORTED'
                    return True, None
        except (AccountEvidenceError, ConnectionError, OSError, asyncio.TimeoutError):
            return False, 'TIMEOUT_UNKNOWN'
        except Exception:
            return False, 'INTERNAL'
        return False, 'CAPABILITY_UNSUPPORTED'

    async def _call(self, kind: str, payload: dict[str, Any]) -> tuple[bool, str | None]:
        """Private voice calls (I5). Requires the same verified logged-in session as text."""
        if self.voice_factory is None or self.raw_calls is None or self.send_audio is None:
            return False, 'CAPABILITY_UNSUPPORTED'
        if kind == 'call.hangup':
            return (True, None) if self.voice is None else await self.voice.hangup(payload['callId'])
        if kind != 'call.dial':
            return False, 'BAD_MESSAGE'
        if self._unavailable() or not self._text_session_current(self.client):
            return False, 'CHANNEL_UNAVAILABLE'
        if self.voice is None or getattr(self.voice, '_client', None) is not self.client:
            try:
                self.voice = self.voice_factory(self.client, self.publish, self.send_audio)
            except Exception:
                return False, 'CAPABILITY_UNSUPPORTED'
        return await self.voice.dial(payload['callId'], payload['userId'], payload['audioChannel'])

    def audio_from_core(self, channel: int, pcm: bytes) -> None:
        if self.voice is not None:
            self.voice.audio_from_core(channel, pcm)

    async def _send_text(self, payload: dict[str, Any]) -> tuple[bool, str | None]:
        if not (self.text_enabled or self._legacy_text):
            return False, 'CAPABILITY_UNSUPPORTED'
        notification_kind = payload.get('notificationKind')
        user_id, text = payload.get('userId'), payload.get('text')
        if (not isinstance(text, str) or not isinstance(user_id, str) or len(user_id) > 19
                or not user_id.isascii() or not user_id.isdecimal()):
            return False, 'BAD_MESSAGE'
        recipient_id = int(user_id)
        if not is_account_id(recipient_id) or str(recipient_id) != user_id:
            return False, 'BAD_MESSAGE'
        client = self.client
        target: Any = recipient_id
        if self.text_enabled:
            store = self.persistent
            if store is None:
                return False, 'CHANNEL_UNAVAILABLE'
            account_id = payload.get('accountId')
            if type(account_id) is not str or account_id != str(store.account_id):
                return False, 'BAD_MESSAGE'
            if 'notificationKind' in payload and notification_kind not in ('sms', 'alert'):
                return False, 'BAD_MESSAGE'
            if notification_kind == 'sms' and not self.sms_forward_enabled:
                return False, 'CAPABILITY_UNSUPPORTED'
            if notification_kind == 'alert' and not self.alert_push_enabled:
                return False, 'CAPABILITY_UNSUPPORTED'
            scope = self._current_text_scope()
            peer_type, input_type = self.peer_user_type, self.input_peer_user_type
            if (scope is None or peer_type is None or input_type is None
                    or not self._text_session_current(client)):
                return False, 'CHANNEL_UNAVAILABLE'
            try:
                target = await client.get_input_entity(peer_type(recipient_id))
            except Exception:
                return False, 'CHANNEL_UNAVAILABLE'
            if (not isinstance(target, input_type) or not is_account_id(target.user_id) or target.user_id != recipient_id
                    or not await self._confirm_text_client(client, scope)):
                return False, 'CHANNEL_UNAVAILABLE'
        elif client is None or self.state['state'] != 'logged_in':
            return False, 'CHANNEL_UNAVAILABLE'
        try:
            # No reconnect, replacement client, or second send after this call.
            if self.text_enabled:
                await client.send_message(target, text, parse_mode=None, link_preview=False)
            else:
                await client.send_message(target, text)
        except Exception:
            return False, 'TIMEOUT_UNKNOWN'
        return True, None

    def _can_receive(self, source: Any) -> bool:
        return source is not None and source is self.client and not self._unavailable() and self.state['state'] == 'logged_in'

    @staticmethod
    def _message_payload(event: Any, sender: Any, sender_id: int, message_id: Any, forwarded: bool) -> dict[str, Any]:
        contact = getattr(sender, 'contact', None)
        name = getattr(sender, 'first_name', None) or getattr(sender, 'username', None)
        return {'platformMessageId': str(message_id), 'senderId': str(sender_id),
                'senderName': name if isinstance(name, str) else None, 'chatType': 'private', 'forwarded': forwarded,
                'isContact': contact if isinstance(contact, bool) else None,
                'text': event.raw_text, 'ts': int(event.date.timestamp() * 1000)}

    async def _on_scoped_message(self, event: Any, source: Any) -> None:
        scope, store = self._current_text_scope(), self.persistent
        if scope is None or store is None or self.peer_user_type is None or self.user_type is None:
            return
        message, sender_id = event.message, event.sender_id
        peer, message_id, text = message.peer_id, message.id, event.raw_text
        if (event.is_private is not True or event.out is not False or message.fwd_from is not None
                or not isinstance(text, str)
                or not is_account_id(sender_id)
                or not isinstance(peer, self.peer_user_type) or not is_account_id(peer.user_id) or peer.user_id != sender_id
                or type(message_id) is not int or not 0 < message_id < 2**31):
            return
        pairing = len(text) <= 128 and re.fullmatch(r'\s*(?:绑定\s*)?[0-9]{8}\s*', text) is not None
        if not pairing and not (self._sms_commands_enabled and (_is_sms_command(text) or _is_call_command(text))):
            return
        # The wire peer binds the sender; only use cached metadata when it agrees.
        sender = event.sender
        if sender is not None and (not isinstance(sender, self.user_type) or not is_account_id(sender.id) or sender.id != sender_id):
            return
        # SMS commands require matching human-sender evidence without fetching a missing sender.
        if not pairing and (sender is None or sender_id == store.account_id
                            or getattr(sender, 'bot', False) is True or getattr(sender, 'is_self', False) is True
                            or getattr(sender, 'deleted', False) is True):
            return
        payload = self._message_payload(event, sender, sender_id, message_id, False)
        async with self.lock:
            if not await self._confirm_text_client(source, scope):
                return
            payload['identity'] = {'version': 1, 'accountId': str(store.account_id),
                                   'peer': {'type': 'user', 'id': payload['senderId']},
                                   'namespace': 'server', 'messageId': payload['platformMessageId']}
        # Production emit writes synchronously on the checked IPC scope before awaiting its ACK.
        await self.publish('message.received', payload)

    async def on_message(self, event: Any, *, source: Any = None) -> None:
        if self._legacy_text and source is None:
            source = self.client
        if not self._can_receive(source):
            return
        try:
            if self.text_enabled:
                await self._on_scoped_message(event, source)
            elif self._legacy_text:
                if not event.is_private or event.out or not event.raw_text or not is_account_id(event.sender_id):
                    return
                sender = await event.get_sender()
                if not self._can_receive(source):
                    return
                await self.publish('message.received', self._message_payload(
                    event, sender, event.sender_id, event.id, bool(event.message.fwd_from)))
        except Exception:
            # Event/IPC errors must not leak account data through a Telethon callback traceback.
            return

    async def close(self) -> None:
        self._closing = True
        async with self.lock:
            self._clear_step()
            try:
                if self.client is not None:
                    await self.client.disconnect()
            finally:
                if self.persistent is not None:
                    self.persistent.close()


def create_backend(api_id: int, api_hash: str, emit: Emit, *, persistent: PersistentSettings | None = None,
                   text_enabled: bool = False, text_scope: Callable[[], object | None] | None = None,
                   sms_commands_enabled: bool = False, sms_forward_enabled: bool = False,
                   alert_push_enabled: bool = False) -> TelegramBackend:
    if type(text_enabled) is not bool:
        raise ValueError('Telegram text_enabled must be a boolean')
    if type(sms_commands_enabled) is not bool:
        raise ValueError('Telegram sms_commands_enabled must be a boolean')
    if type(sms_forward_enabled) is not bool:
        raise ValueError('Telegram sms_forward_enabled must be a boolean')
    if type(alert_push_enabled) is not bool:
        raise ValueError('Telegram alert_push_enabled must be a boolean')
    if sms_commands_enabled and not text_enabled:
        raise ValueError('Telegram sms_commands_enabled requires text_enabled')
    if (sms_forward_enabled or alert_push_enabled) and not text_enabled:
        raise ValueError('Telegram notification opt-ins require text_enabled')
    if text_enabled and (persistent is None or not is_account_id(persistent.account_id) or text_scope is None):
        raise ValueError('Telegram text_enabled requires a pinned persistent account and verified IPC')
    try:
        from telethon import TelegramClient, events
        from telethon.sessions import MemorySession, StringSession
        from telethon.tl.types import InputPeerUser, PeerUser, UpdatePhoneCall, UpdatePhoneCallSignalingData, User
    except ImportError:
        raise BackendUnavailable('optional Telegram backend unavailable') from None

    # Telethon can include account or session details in exception diagnostics.
    logger = logging.getLogger('voipgw_tg.telethon')
    logger.handlers = [logging.NullHandler()]
    logger.propagate = False
    store = PersistentSession(persistent, api_id) if persistent is not None else None
    from .voice import TelegramVoice
    voice_ok = TelegramVoice.available()

    def new_client(token: str | None = None) -> Any:
        session = MemorySession() if store is None else StringSession(token)
        if token is not None:
            address = ipaddress.ip_address(session.server_address)
            if (session.auth_key is None or not address.is_global or address.is_multicast
                    or not 0 < session.dc_id <= 255 or not 0 < session.port <= 65535 or session.save() != token):
                raise AccountEvidenceError('invalid Telegram session data')
        return TelegramClient(session, api_id, api_hash, request_retries=0, flood_sleep_threshold=0,
                              receive_updates=text_enabled, auto_reconnect=not text_enabled, base_logger=logger)

    try:
        client = None if store is not None and store.fenced else new_client(store.recovery_token if store else None)
        return TelegramBackend(client, events.NewMessage(incoming=True), emit, new_client, persistent=store,
                               user_type=User, text_enabled=text_enabled, text_scope=text_scope,
                               peer_user_type=PeerUser, input_peer_user_type=InputPeerUser,
                               sms_commands_enabled=sms_commands_enabled,
                               sms_forward_enabled=sms_forward_enabled, alert_push_enabled=alert_push_enabled,
                               raw_calls=events.Raw((UpdatePhoneCall, UpdatePhoneCallSignalingData)) if text_enabled and voice_ok else None,
                               voice_factory=(lambda client, publish, send: TelegramVoice(client, publish, send)) if text_enabled and voice_ok else None)
    except BaseException:
        if store is not None:
            store.close()
        raise
