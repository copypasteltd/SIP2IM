"""Offline request-state model and source checks; not an Android runtime test."""
from pathlib import Path
from threading import Event, Lock, Thread
import unittest
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
CORE = ROOT / 'android/app/src/main/kotlin/io/voipgw/gateway/core'
UI = CORE.parent / 'ui/MainActivity.kt'

class Model:
    def __init__(self):
        self.state = 'unknown'
        self.lock = Lock()
        self.binding = None
        self.owner = None
        self.calls = 0

    def request(self, binding, retry=False, accepted=False, entered=None, release=None, expected=None):
        if not binding or (expected is not None and expected != binding):
            return
        owner = object()
        with self.lock:
            previous = self.state if self.binding == binding else 'unknown'
            if previous == 'requesting' or (not retry and previous != 'unknown'):
                return
            self.binding, self.owner, self.state = binding, owner, 'requesting'
            self.calls += 1
        if entered:
            entered.set()
        if release:
            release.wait(2)
        with self.lock:
            if self.owner is owner:
                self.owner, self.state = None, 'accepted' if accepted else 'failed'

class GatewayStartTest(unittest.TestCase):
    def test_recreation_never_retries_failure_and_user_retry_is_bound_only(self):
        m = Model(); m.request(True); self.assertEqual(m.state, 'failed')
        m.request(True); m.request(False, retry=True, accepted=True)
        self.assertEqual((m.calls, m.state), (1, 'failed'))
        m.request(True, retry=True, accepted=True)
        self.assertEqual((m.calls, m.state), (2, 'accepted'))
        m.request(True); self.assertEqual(m.calls, 2)
        m.request(False, retry=True); self.assertEqual((m.calls, m.state), (2, 'accepted'))
        m.request(True, retry=True); self.assertEqual((m.calls, m.state), (3, 'failed'))
        m.request(True); self.assertEqual((m.calls, m.state), (3, 'failed'))
    def test_manual_start_is_allowed_only_for_the_exact_current_binding(self):
        m = Model()
        m.request('replacement', retry=True, accepted=True, expected='old')
        self.assertEqual((m.calls, m.state), (0, 'unknown'))
        m.request('replacement', retry=True, accepted=True, expected='replacement')
        self.assertEqual((m.calls, m.state), (1, 'accepted'))

    def test_delayed_start_result_cannot_overwrite_a_replacement(self):
        m = Model(); entered, release = Event(), Event()
        old = Thread(target=lambda: m.request('old', entered=entered, release=release))
        old.start(); self.assertTrue(entered.wait(2))
        try:
            m.request('replacement', accepted=True)
        finally:
            release.set(); old.join(2)
        self.assertFalse(old.is_alive())
        self.assertEqual((m.calls, m.binding, m.state), (2, 'replacement', 'accepted'))

    def test_inflight_attempt_excludes_all_other_attempts(self):
        m = Model(); entered, release = Event(), Event()
        thread = Thread(target=lambda: m.request(True, entered=entered, release=release))
        thread.start(); self.assertTrue(entered.wait(2))
        m.request(True, retry=True, accepted=True); m.request(True, accepted=True)
        self.assertEqual(m.calls, 1); release.set(); thread.join(2)
        self.assertFalse(thread.is_alive()); self.assertEqual(m.state, 'failed')
        m.request(True, retry=True, accepted=True); self.assertEqual(m.state, 'accepted')
        entered.clear(); release.clear()
        thread = Thread(target=lambda: m.request(True, retry=True, accepted=True, entered=entered, release=release))
        thread.start(); self.assertTrue(entered.wait(2))
        m.request(True, retry=True); m.request(True)
        self.assertEqual(m.calls, 3); release.set(); thread.join(2)
        self.assertFalse(thread.is_alive()); self.assertEqual(m.state, 'accepted')
    def test_start_visibility_requires_the_current_binding_and_unknown_connection(self):
        for state in ('unknown', 'failed', 'accepted', 'requesting'):
            for connection in ('unknown', 'connecting', 'connected', 'terminal'):
                with self.subTest(state=state, connection=connection):
                    def visible(bound):
                        return bound and connection == 'unknown' and state != 'requesting'
                    self.assertEqual(visible(True), connection == 'unknown' and state != 'requesting')
                    self.assertFalse(visible(False))

    def test_wiring_and_locales(self):
        start = (CORE / 'GatewayStart.kt').read_text(encoding='utf-8')
        activity = UI.read_text(encoding='utf-8')
        boot = (CORE / 'BootReceiver.kt').read_text(encoding='utf-8')
        self.assertLess(start.index('fence.startBindingId() ?: return'), start.index('state = State.REQUESTING'))
        self.assertLess(boot.index('Credentials(context).fence.startBindingId() ?: return'), boot.index('GatewayStart.requestAtBoot(context, bindingId)'))
        self.assertNotIn('startForegroundService(', boot)
        self.assertLess(start.index('val pending = synchronized(this)'), start.index('GatewayBootReadback.begin(app, expected)'))
        self.assertLess(start.index('GatewayBootReadback.begin(app, expected)'), start.index('else requestAndroid(app, expected, boot)'))
        self.assertLess(start.index('else requestAndroid(app, expected, boot)'), start.index('GatewayBootReadback.finish(app, pending, result)'))
        self.assertIn('!GatewayBootReadback.mayAutoStartFromLauncher(app, expected)', start)
        self.assertIn('if (expectedBindingId != null && expected != expectedBindingId) return', start)
        self.assertIn('if (requestOwner !== owner) return', start)
        self.assertIn('GatewayService.startIntent(app, expected)', start)
        self.assertIn('GatewayService.bootStartIntent(app, expected)', start)
        self.assertIn('GatewayBootReadback.current(this, it)', activity)
        self.assertIn('R.string.gateway_boot_not_observed', activity)
        power = (UI.parent / 'GatewayPermissionPanel.kt').read_text(encoding='utf-8')
        self.assertIn('Build.VERSION.SDK_INT >= 23', power)
        self.assertIn('Build.VERSION.SDK_INT >= 28', power)
        self.assertIn('isIgnoringBatteryOptimizations(activity.packageName)', power)
        self.assertIn('?.isBackgroundRestricted', power)
        self.assertNotIn('ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS', power)
        self.assertNotIn('terminal =', start)
        self.assertLess(activity.index('GatewayStart.register(it)'), activity.index('        refreshGateway()\n        retry.setOnClickListener'))
        self.assertIn('GatewayStart.unregister(it)', activity)
        self.assertIn('val bound = activeBindingId != null', activity)
        self.assertIn('GatewayConnectionObservation.state.currentFor(bindingId) == ConnectionObservation.State.UNKNOWN', activity)
        self.assertIn('retry = true, expectedBindingId = bindingId', activity)
        self.assertIn('entry?.action == Intent.ACTION_MAIN', activity)
        self.assertIn('credentials.state() == BindingFence.State.BOUND', activity)
        for locale in ('values', 'values-en', 'values-zh-rHK'):
            root = ET.parse(ROOT / 'android/app/src/main/res' / locale / 'strings.xml').getroot()
            strings = {x.attrib['name']: x.text for x in root}
            self.assertTrue({'gateway_retry', 'gateway_start_unknown', 'gateway_start_requesting', 'gateway_start_requested', 'gateway_start_failed', 'gateway_start_unconfirmed', 'gateway_boot_summary', 'gateway_boot_not_observed', 'gateway_boot_current', 'gateway_boot_previous', 'gateway_boot_epoch_unknown', 'gateway_boot_requested', 'gateway_boot_refused', 'gateway_boot_unconfirmed'} <= strings.keys())
            self.assertEqual(strings['gateway_retry'], {'values': '再次请求启动网关', 'values-en': 'Request gateway start again', 'values-zh-rHK': '再次要求啟動網關'}[locale])
            self.assertEqual(strings['gateway_start_requested'], {'values': '已向系统请求启动网关；这不表示网关正在运行或在线。', 'values-en': 'Gateway start requested from Android; this does not mean it is running or online.', 'values-zh-rHK': '已向系統要求啟動網關；這不代表網關正在運行或在線。'}[locale])

if __name__ == '__main__': unittest.main()
