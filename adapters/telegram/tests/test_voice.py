"""Offline check of the Telegram voice call sequence with a fake NTgCalls and a fake Telethon client."""
import asyncio
import types
import unittest

try:
    import telethon  # noqa: F401
    from telethon.tl import types as tl
except ImportError:  # pragma: no cover - optional dependency
    telethon = None


class FakeNtg:
    def __init__(self):
        self.calls, self.frames_cb, self.signal_cb, self.conn_cb, self.sent = [], None, None, None, []
    def on_frames(self, cb): self.frames_cb = cb; return cb
    def on_signaling(self, cb): self.signal_cb = cb; return cb
    def on_connection_change(self, cb): self.conn_cb = cb; return cb
    def create_p2p_call(self, uid): self.calls.append('create'); return uid
    def set_stream_sources(self, uid, mode, desc): self.calls.append('sources:' + mode)
    def init_exchange(self, uid, dh, g_a_hash): self.calls.append('init'); return b'h' * 32
    def exchange_keys(self, uid, g_b, fp): self.calls.append('keys'); return types.SimpleNamespace(g_a_or_b=b'a' * 256, key_fingerprint=7)
    def connect_p2p(self, uid, servers, versions, p2p): self.calls.append('connect:%d' % len(servers))
    def send_signaling(self, uid, data): self.calls.append('signal')
    def unmute(self, uid): self.calls.append('unmute')
    def resume(self, uid): self.calls.append('resume')
    def stop(self, uid): self.calls.append('stop')
    def send_external_frame(self, uid, device, data, fd): self.sent.append(len(data))


def fake_module(ntg):
    m = types.SimpleNamespace()
    m.NTgCalls = lambda: ntg
    m.NTgCalls.get_protocol = staticmethod(lambda: types.SimpleNamespace(min_layer=92, max_layer=92, library_versions=['9.0.0']))
    m.StreamMode = types.SimpleNamespace(CAPTURE='capture', PLAYBACK='playback')
    m.StreamDevice = types.SimpleNamespace(MICROPHONE='mic')
    m.MediaSource = types.SimpleNamespace(EXTERNAL='external')
    m.AudioDescription = lambda **k: k
    m.MediaDescription = lambda **k: k
    m.DhConfig = lambda **k: k
    m.FrameData = lambda *a: a
    m.RTCServer = lambda **k: k
    return m


class FakeClient:
    def __init__(self): self.requests = []
    async def get_input_entity(self, uid): return tl.InputUser(uid, 0)
    async def __call__(self, request):
        self.requests.append(type(request).__name__)
        name = type(request).__name__
        if name == 'GetDhConfigRequest':
            return types.SimpleNamespace(g=3, p=b'p' * 256, random=b'r' * 256)
        if name == 'RequestCallRequest':
            return types.SimpleNamespace(phone_call=types.SimpleNamespace(id=11, access_hash=22))
        if name == 'ConfirmCallRequest':
            return types.SimpleNamespace(phone_call=types.SimpleNamespace(connections=[types.SimpleNamespace(id=1, ip='1.2.3.4', ipv6='', port=1, username='u', password='p', turn=True, stun=False, tcp=False, peer_tag=None)], p2p_allowed=True))
        return None


@unittest.skipIf(telethon is None, 'Telethon not installed')
class VoiceSequenceTests(unittest.IsolatedAsyncioTestCase):
    async def test_dial_confirm_connect_report_and_audio(self):
        from voipgw_tg.voice import TelegramVoice
        ntg, client, published, audio = FakeNtg(), FakeClient(), [], []
        async def publish(kind, payload): published.append((kind, payload['state'], payload['cause']))
        voice = TelegramVoice(client, publish, lambda ch, pcm: audio.append((ch, len(pcm))), ntgcalls_module=fake_module(ntg), ring_timeout=5)
        callid = 'cal_' + '0' * 26
        self.assertEqual(await voice.dial(callid, '424242', 9), (True, None))
        self.assertEqual(ntg.calls[:3], ['create', 'sources:capture', 'init'])
        self.assertIn('RequestCallRequest', client.requests)
        await voice.on_update(tl.UpdatePhoneCall(phone_call=tl.PhoneCallAccepted(id=11, access_hash=22, date=0, admin_id=1, participant_id=424242, g_b=b'b' * 256, protocol=voice._protocol())))
        self.assertIn('ConfirmCallRequest', client.requests)
        self.assertIn('connect:1', ntg.calls)
        self.assertIn('sources:playback', ntg.calls)
        # Media connection reported by NTgCalls: only now is the call connected.
        ntg.conn_cb(424242, types.SimpleNamespace(state='ConnectionState.CONNECTED'))
        ntg.frames_cb(424242, 'playback', None, [types.SimpleNamespace(data=b'x' * 960)] * 2)
        voice.audio_from_core(9, b'y' * 1920)
        await asyncio.sleep(0.1)
        self.assertIn(('call.state', 'connected', None), published)
        self.assertEqual(audio[:1], [(9, 1920)])
        self.assertTrue(ntg.sent and all(n == 960 for n in ntg.sent))
        await voice.hangup(callid)
        await asyncio.sleep(0.05)
        self.assertIn('DiscardCallRequest', client.requests)
        self.assertEqual(published[-1], ('call.state', 'ended', 'local_hangup'))
        self.assertFalse(voice.busy())

    async def test_declined_call_reports_failure_without_connecting(self):
        from voipgw_tg.voice import TelegramVoice
        ntg, client, published = FakeNtg(), FakeClient(), []
        async def publish(kind, payload): published.append((payload['state'], payload['cause']))
        voice = TelegramVoice(client, publish, lambda *a: None, ntgcalls_module=fake_module(ntg), ring_timeout=5)
        await voice.dial('cal_' + '1' * 26, '424242', 1)
        await voice.on_update(tl.UpdatePhoneCall(phone_call=tl.PhoneCallDiscarded(id=11, reason=tl.PhoneCallDiscardReasonBusy())))
        await asyncio.sleep(0.05)
        self.assertEqual(published[-1], ('failed', 'busy'))
        self.assertNotIn('connect:1', ntg.calls)
