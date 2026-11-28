import os
import tempfile
import unittest
from pathlib import Path

from voipgw_tg.config import PersistentSettings
from voipgw_tg.persistent_session import PersistentSession


@unittest.skipUnless(os.name == 'posix' and hasattr(os, 'O_NOFOLLOW'), 'requires the POSIX private local store')
class PersistentSessionTests(unittest.TestCase):
    def setUp(self):
        fixture = tempfile.TemporaryDirectory()
        self.addCleanup(fixture.cleanup)
        self.directory = Path(fixture.name).resolve()
        self.settings = PersistentSettings(str(self.directory), 42)
        self.session_file = self.directory / 'telegram.session.json'

    def open_store(self, settings=None, app=8):
        store = PersistentSession(settings or self.settings, app)
        self.addCleanup(store.close)
        return store

    def test_owner_only_state_recovers_after_close_and_confirmed_logout_clears_only_its_file(self):
        unrelated = self.directory / 'unrelated'
        unrelated.write_bytes(b'fixture')
        first = self.open_store()
        self.assertIsNone(first.recovery_token)
        first.remember('fake_session-token=')
        self.assertEqual(self.session_file.stat().st_mode & 0o777, 0o600)
        first.close()

        recovered = self.open_store()
        self.assertEqual(recovered.recovery_token, 'fake_session-token=')
        recovered.begin_logout(recovered.recovery_token)
        recovered.finish_logout()
        self.assertFalse(self.session_file.exists())
        self.assertEqual(unrelated.read_bytes(), b'fixture')
        recovered.close()
        self.assertIsNone(self.open_store().recovery_token)

    def test_unknown_logout_survives_restart_but_never_recovers_or_overwrites(self):
        store = self.open_store()
        store.remember('fixture')
        store.begin_logout('fixture')
        store.close()
        restarted = self.open_store()
        self.assertTrue(restarted.fenced)
        self.assertIsNone(restarted.recovery_token)
        with self.assertRaises(OSError):
            restarted.remember('another_fixture')
        with self.assertRaises(OSError):
            restarted.finish_logout()
        self.assertTrue(self.session_file.exists())

    def test_lock_and_wrong_identity_leave_existing_record_untouched(self):
        first = self.open_store()
        first.remember('fixture')
        original = self.session_file.read_bytes()
        with self.assertRaises(OSError):
            self.open_store()
        first.close()
        with self.assertRaises(OSError):
            self.open_store(PersistentSettings(str(self.directory), 43))
        with self.assertRaises(OSError):
            self.open_store(app=9)
        self.assertEqual(self.session_file.read_bytes(), original)

    def test_replaced_record_is_not_cleaned(self):
        store = self.open_store()
        store.remember('fixture')
        store.begin_logout('fixture')
        other = self.directory / 'other'
        other.write_bytes(b'not our pending record')
        other.chmod(0o600)
        other.replace(self.session_file)
        with self.assertRaises(OSError):
            store.finish_logout()
        self.assertEqual(self.session_file.read_bytes(), b'not our pending record')

    def test_renamed_directory_cannot_be_cleaned_as_the_original_location(self):
        self.directory = self.directory / 'session'
        self.directory.mkdir(mode=0o700)
        settings = PersistentSettings(str(self.directory), 42)
        store = self.open_store(settings)
        store.remember('fixture')
        store.begin_logout('fixture')
        retired = self.directory.with_name('retired')
        self.directory.rename(retired)
        self.directory.mkdir(mode=0o700)
        with self.assertRaises(OSError):
            store.finish_logout()
        self.assertTrue((retired / 'telegram.session.json').is_file())
        self.assertFalse((self.directory / 'telegram.session.json').exists())

    def test_existing_link_unsafe_mode_and_interrupted_staging_fail_closed(self):
        arbitrary = self.directory / 'not-a-session'
        arbitrary.write_bytes(b'fixture')
        arbitrary.chmod(0o600)
        self.session_file.symlink_to(arbitrary)
        with self.assertRaises(OSError):
            self.open_store()
        self.session_file.unlink()
        self.assertEqual(arbitrary.read_bytes(), b'fixture')

        stage = self.directory / 'telegram.session.next'
        stage.write_bytes(b'interrupted')
        stage.chmod(0o600)
        with self.assertRaises(OSError):
            self.open_store()
        self.assertEqual(stage.read_bytes(), b'interrupted')
        self.directory.chmod(0o755)
        try:
            with self.assertRaises(OSError):
                self.open_store()
        finally:
            self.directory.chmod(0o700)
