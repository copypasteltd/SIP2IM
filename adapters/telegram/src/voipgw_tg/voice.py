"""Telegram private voice calls through NTgCalls (I5).

Core sends call.dial {callId, userId, audioChannel}; this module places an outgoing private
call to that user, reports call.state, and moves audio between NTgCalls (48 kHz mono, 10 ms)
and the IPC audio channel (48 kHz mono, 20 ms). "connected" is reported only when NTgCalls
reports the media connection as CONNECTED (P06/K13). Nothing is logged or recorded (D08).
"""
from __future__ import annotations

import asyncio
import collections
import secrets
import threading
import time
from dataclasses import dataclass, field
from typing import Any, Callable

FRAME_10MS = 960
FRAME_20MS = 1920


@dataclass
class _Call:
    call_id: str
    user_id: int
    channel: int
    ntg_id: int = 0
    phone_id: int | None = None
    access_hash: int | None = None
    connected_p2p: bool = False
    reported: str | None = None
    signaling: list[bytes] = field(default_factory=list)
    outbound: collections.deque = field(default_factory=lambda: collections.deque(maxlen=50))
    inbound: bytearray = field(default_factory=bytearray)
    pump: threading.Thread | None = None
    stopped: threading.Event = field(default_factory=threading.Event)
    deadline: asyncio.TimerHandle | None = None


def _cause(reason: Any) -> str:
    name = type(reason).__name__ if reason is not None else ''
    return {'PhoneCallDiscardReasonBusy': 'busy', 'PhoneCallDiscardReasonMissed': 'no_answer',
            'PhoneCallDiscardReasonHangup': 'remote_hangup', 'PhoneCallDiscardReasonDisconnect': 'network_error'}.get(name, 'unknown')


class TelegramVoice:
    """One call at a time; every failure ends the call and reports it, never retries."""

    def __init__(self, client: Any, publish: Callable[[str, dict], Any], send_audio: Callable[[int, bytes], None],
                 *, ntgcalls_module: Any = None, ring_timeout: float = 30.0) -> None:
        if ntgcalls_module is None:
            import ntgcalls as ntgcalls_module  # noqa: PLC0415 - optional dependency
        self._ntgc = ntgcalls_module
        self._ntg = ntgcalls_module.NTgCalls()
        self._client = client
        self._publish = publish
        self._send_audio = send_audio
        self._ring_timeout = ring_timeout
        self._loop: asyncio.AbstractEventLoop | None = None
        self._call: _Call | None = None
        self._register()

    @staticmethod
    def available() -> bool:
        try:
            import ntgcalls  # noqa: F401, PLC0415
            return True
        except Exception:
            return False

    # ---- NTgCalls callbacks (native threads) -------------------------------------------
    def _register(self) -> None:
        ntgc = self._ntgc

        @self._ntg.on_frames
        def _frames(uid: int, mode: Any, device: Any, frames: list) -> None:
            call = self._call
            if call is None or uid != call.ntg_id or mode != ntgc.StreamMode.PLAYBACK:
                return
            for frame in frames:
                call.inbound.extend(bytes(frame.data))
                while len(call.inbound) >= FRAME_20MS:
                    chunk = bytes(call.inbound[:FRAME_20MS])
                    del call.inbound[:FRAME_20MS]
                    if self._loop is not None:
                        self._loop.call_soon_threadsafe(self._send_audio, call.channel, chunk)

        @self._ntg.on_signaling
        def _signaling(uid: int, data: bytes) -> None:
            call = self._call
            if call is not None and uid == call.ntg_id and self._loop is not None:
                asyncio.run_coroutine_threadsafe(self._relay_signal(call, bytes(data)), self._loop)

        @self._ntg.on_connection_change
        def _connection(uid: int, info: Any) -> None:
            call = self._call
            if call is None or uid != call.ntg_id or self._loop is None:
                return
            state = str(getattr(info, 'state', '')).rsplit('.', 1)[-1]
            if state == 'CONNECTED':
                self._loop.call_soon_threadsafe(self._report, call, 'connected', None)
            elif state in ('FAILED', 'TIMEOUT', 'CLOSED'):
                asyncio.run_coroutine_threadsafe(self._end(call, 'network_error', discard=True), self._loop)

    # ---- helpers -----------------------------------------------------------------------
    async def _ntg_call(self, method: Callable, *args: Any, deadline: float = 10.0, **kwargs: Any) -> Any:
        def run() -> Any:
            result = method(*args, **kwargs)
            if result is None or not hasattr(result, 'done'):
                return result
            limit = time.monotonic() + deadline
            while not result.done():
                if time.monotonic() > limit:
                    raise TimeoutError('ntgcalls timeout')
                time.sleep(0.001)
            return result.result()
        return await asyncio.get_running_loop().run_in_executor(None, run)

    def _external(self) -> Any:
        ntgc = self._ntgc
        return ntgc.MediaDescription(microphone=ntgc.AudioDescription(
            media_source=ntgc.MediaSource.EXTERNAL, sample_rate=48000, channel_count=1, input=''))

    def _protocol(self) -> Any:
        from telethon.tl.types import PhoneCallProtocol  # noqa: PLC0415
        p = self._ntgc.NTgCalls.get_protocol()
        return PhoneCallProtocol(min_layer=p.min_layer, max_layer=p.max_layer, udp_p2p=True, udp_reflector=True,
                                 library_versions=list(p.library_versions))

    def _report(self, call: _Call, state: str, cause: str | None) -> None:
        if self._call is not call and state not in ('ended', 'failed'):
            return
        if call.reported == state or call.reported in ('ended', 'failed'):
            return
        call.reported = state
        if state == 'connected' and call.deadline is not None:
            call.deadline.cancel()
        asyncio.ensure_future(self._publish('call.state', {'callId': call.call_id, 'state': state, 'cause': cause}))

    # ---- commands ----------------------------------------------------------------------
    def busy(self) -> bool:
        return self._call is not None

    async def dial(self, call_id: str, user_id: str, channel: int) -> tuple[bool, str | None]:
        if self._call is not None:
            return False, 'CHANNEL_BUSY'
        if not user_id.isdigit():
            return False, 'BAD_MESSAGE'
        self._loop = asyncio.get_running_loop()
        call = _Call(call_id, int(user_id), channel)
        self._call = call
        try:
            from telethon.tl.functions.messages import GetDhConfigRequest  # noqa: PLC0415
            from telethon.tl.functions.phone import RequestCallRequest  # noqa: PLC0415
            ntgc = self._ntgc
            ntg_id = await self._ntg_call(self._ntg.create_p2p_call, call.user_id)
            call.ntg_id = ntg_id or call.user_id
            await self._ntg_call(self._ntg.set_stream_sources, call.ntg_id, ntgc.StreamMode.CAPTURE, self._external())
            dh = await self._client(GetDhConfigRequest(version=0, random_length=256))
            g_a_hash = await self._ntg_call(self._ntg.init_exchange, call.ntg_id,
                                            ntgc.DhConfig(g=dh.g, p=dh.p, random=dh.random), None)
            peer = await self._client.get_input_entity(call.user_id)
            result = await self._client(RequestCallRequest(user_id=peer, random_id=secrets.randbits(31),
                                                            g_a_hash=bytes(g_a_hash), protocol=self._protocol()))
            phone = result.phone_call
            call.phone_id, call.access_hash = phone.id, phone.access_hash
        except Exception as exc:
            name = type(exc).__name__
            await self._end(call, 'privacy_blocked' if 'Privacy' in name else 'not_friend' if 'UserIdInvalid' in name else 'unreachable', discard=False)
            return False, 'CHANNEL_UNAVAILABLE'
        self._report(call, 'dialing', None)
        call.deadline = self._loop.call_later(self._ring_timeout, lambda: asyncio.ensure_future(self._end(call, 'no_answer', discard=True)))
        return True, None

    async def hangup(self, call_id: str) -> tuple[bool, str | None]:
        call = self._call
        if call is None or call.call_id != call_id:
            return True, None
        await self._end(call, 'local_hangup', discard=True)
        return True, None

    def audio_from_core(self, channel: int, pcm: bytes) -> None:
        call = self._call
        if call is None or channel != call.channel or len(pcm) != FRAME_20MS:
            return
        call.outbound.append(pcm[:FRAME_10MS])
        call.outbound.append(pcm[FRAME_10MS:])

    # ---- MTProto updates ---------------------------------------------------------------
    async def on_update(self, update: Any) -> None:
        from telethon.tl.types import PhoneCall, PhoneCallAccepted, PhoneCallDiscarded, PhoneCallWaiting  # noqa: PLC0415
        name = type(update).__name__
        if name == 'UpdatePhoneCallSignalingData':
            call = self._call
            if call is None or update.phone_call_id != call.phone_id:
                return
            if call.connected_p2p:
                try:
                    await self._ntg_call(self._ntg.send_signaling, call.ntg_id, bytes(update.data))
                except Exception:
                    pass
            else:
                call.signaling.append(bytes(update.data))
            return
        if name != 'UpdatePhoneCall':
            return
        phone = update.phone_call
        call = self._call
        if call is None:
            return
        if getattr(phone, 'id', None) != call.phone_id:
            if isinstance(phone, PhoneCallDiscarded) is False and type(phone).__name__ == 'PhoneCallRequested':
                await self._reject_incoming(phone)
            return
        if isinstance(phone, PhoneCallWaiting) and getattr(phone, 'receive_date', None):
            self._report(call, 'ringing', None)
        elif isinstance(phone, PhoneCallAccepted):
            await self._confirm(call, phone)
        elif isinstance(phone, PhoneCall):
            await self._connect(call, phone)
        elif isinstance(phone, PhoneCallDiscarded):
            await self._end(call, _cause(getattr(phone, 'reason', None)), discard=False)

    async def _reject_incoming(self, phone: Any) -> None:
        try:
            from telethon.tl.functions.phone import DiscardCallRequest  # noqa: PLC0415
            from telethon.tl.types import InputPhoneCall, PhoneCallDiscardReasonBusy  # noqa: PLC0415
            await self._client(DiscardCallRequest(peer=InputPhoneCall(phone.id, phone.access_hash), duration=0,
                                                  reason=PhoneCallDiscardReasonBusy(), connection_id=0))
        except Exception:
            pass

    async def _confirm(self, call: _Call, phone: Any) -> None:
        try:
            from telethon.tl.functions.phone import ConfirmCallRequest  # noqa: PLC0415
            from telethon.tl.types import InputPhoneCall  # noqa: PLC0415
            auth = await self._ntg_call(self._ntg.exchange_keys, call.ntg_id, bytes(phone.g_b), 0)
            result = await self._client(ConfirmCallRequest(peer=InputPhoneCall(call.phone_id, call.access_hash),
                                                           g_a=bytes(auth.g_a_or_b), key_fingerprint=auth.key_fingerprint,
                                                           protocol=self._protocol()))
            await self._connect(call, result.phone_call)
        except Exception:
            await self._end(call, 'network_error', discard=True)

    async def _connect(self, call: _Call, phone: Any) -> None:
        if call.connected_p2p or self._call is not call:
            return
        call.connected_p2p = True
        ntgc = self._ntgc
        servers = []
        for conn in getattr(phone, 'connections', None) or []:
            try:
                servers.append(ntgc.RTCServer(id=conn.id, ipv4=getattr(conn, 'ip', '') or '', ipv6=getattr(conn, 'ipv6', '') or '',
                                              port=conn.port, username=getattr(conn, 'username', None),
                                              password=getattr(conn, 'password', None), turn=getattr(conn, 'turn', False),
                                              stun=getattr(conn, 'stun', False), tcp=getattr(conn, 'tcp', False),
                                              peer_tag=getattr(conn, 'peer_tag', None)))
            except Exception:
                pass
        try:
            protocol = ntgc.NTgCalls.get_protocol()
            await self._ntg_call(self._ntg.connect_p2p, call.ntg_id, servers, list(protocol.library_versions),
                                 bool(getattr(phone, 'p2p_allowed', True)), deadline=15.0)
            for data in call.signaling:
                await self._ntg_call(self._ntg.send_signaling, call.ntg_id, data)
            call.signaling.clear()
            await self._ntg_call(self._ntg.set_stream_sources, call.ntg_id, ntgc.StreamMode.PLAYBACK, self._external())
            await self._ntg_call(self._ntg.unmute, call.ntg_id)
            await self._ntg_call(self._ntg.resume, call.ntg_id)
        except Exception:
            await self._end(call, 'network_error', discard=True)
            return
        call.pump = threading.Thread(target=self._pump, args=(call,), daemon=True)
        call.pump.start()

    def _pump(self, call: _Call) -> None:
        """Send one 10 ms frame every 10 ms; silence when Core has nothing (continuous frames keep media alive)."""
        ntgc = self._ntgc
        silence = bytes(FRAME_10MS)
        tick = time.perf_counter()
        while not call.stopped.is_set():
            tick += 0.010
            delay = tick - time.perf_counter()
            if delay > 0:
                time.sleep(delay)
            data = call.outbound.popleft() if call.outbound else silence
            try:
                self._ntg.send_external_frame(call.ntg_id, ntgc.StreamDevice.MICROPHONE, data,
                                              ntgc.FrameData(int(time.monotonic() * 1000), 0, 0, 0))
            except Exception:
                if call.stopped.is_set():
                    break

    async def _relay_signal(self, call: _Call, data: bytes) -> None:
        try:
            from telethon.tl.functions.phone import SendSignalingDataRequest  # noqa: PLC0415
            from telethon.tl.types import InputPhoneCall  # noqa: PLC0415
            await self._client(SendSignalingDataRequest(peer=InputPhoneCall(call.phone_id, call.access_hash), data=data))
        except Exception:
            pass

    async def _end(self, call: _Call, cause: str, *, discard: bool) -> None:
        if self._call is not call:
            return
        self._call = None
        call.stopped.set()
        if call.deadline is not None:
            call.deadline.cancel()
        try:
            await self._ntg_call(self._ntg.stop, call.ntg_id)
        except Exception:
            pass
        if discard and call.phone_id is not None:
            try:
                from telethon.tl.functions.phone import DiscardCallRequest  # noqa: PLC0415
                from telethon.tl.types import InputPhoneCall, PhoneCallDiscardReasonHangup  # noqa: PLC0415
                await self._client(DiscardCallRequest(peer=InputPhoneCall(call.phone_id, call.access_hash), duration=0,
                                                      reason=PhoneCallDiscardReasonHangup(), connection_id=0))
            except Exception:
                pass
        self._report(call, 'ended' if call.reported == 'connected' else 'failed', cause)
