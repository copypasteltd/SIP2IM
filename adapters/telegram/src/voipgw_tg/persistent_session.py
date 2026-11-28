"""Private storage for one explicitly selected Telegram account (never an IPC payload)."""
import json
import os
import re

from .config import PersistentSettings
from .private_files import PrivateFileError, fingerprint, open_private_directory, read_private_file, validate_private_file

_LOCK = 'telegram.lock'
_SESSION = 'telegram.session.json'
_NEXT = 'telegram.session.next'
_LIMIT = 4096
_TOKEN = re.compile(r'[A-Za-z0-9_=-]{1,1024}', re.ASCII)


class PersistentSession:
    """Pin the directory and hold an exclusive process lock until client shutdown."""

    def __init__(self, settings: PersistentSettings, api_id: int) -> None:
        self.account_id = settings.account_id
        self.api_id = api_id
        self._identity: tuple[int, int, int, int, int] | None = None
        self._token: str | None = None
        self.fenced = False
        self._logout_started_here = False
        self._lock: int | None = None
        self._path = settings.directory
        self._directory = open_private_directory(self._path)
        try:
            import fcntl  # Only the explicit POSIX persistence mode needs an advisory lock.

            flags = os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK
            try:
                self._lock = os.open(_LOCK, flags | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=self._directory)
            except FileExistsError:
                validate_private_file(os.stat(_LOCK, dir_fd=self._directory, follow_symlinks=False))
                self._lock = os.open(_LOCK, flags, dir_fd=self._directory)
            validate_private_file(os.fstat(self._lock))
            fcntl.flock(self._lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self._check_lock()
            if self._stat(_NEXT) is not None:
                raise PrivateFileError('Telegram session write requires reconciliation')
            self._load()
        except BaseException:
            self.close()
            raise

    def _stat(self, name: str) -> os.stat_result | None:
        try:
            return os.stat(name, dir_fd=self._directory, follow_symlinks=False)
        except FileNotFoundError:
            return None

    def _check_lock(self) -> None:
        if self._lock is None or self._directory < 0:
            raise PrivateFileError('Telegram session ownership unavailable')
        directory = os.fstat(self._directory)
        if directory.st_uid != os.geteuid() or directory.st_mode & 0o7777 != 0o700 or directory.st_nlink == 0:
            raise PrivateFileError('Telegram session directory ownership changed')
        current = open_private_directory(self._path)
        try:
            reopened = os.fstat(current)
            if (directory.st_dev, directory.st_ino) != (reopened.st_dev, reopened.st_ino):
                raise PrivateFileError('Telegram session directory changed')
        finally:
            os.close(current)
        held, named = os.fstat(self._lock), self._stat(_LOCK)
        if named is None:
            raise PrivateFileError('Telegram session ownership unavailable')
        validate_private_file(held)
        validate_private_file(named)
        if (held.st_dev, held.st_ino) != (named.st_dev, named.st_ino):
            raise PrivateFileError('Telegram session ownership unavailable')

    def close(self) -> None:
        if self._lock is not None:
            os.close(self._lock)
            self._lock = None
        if self._directory >= 0:
            os.close(self._directory)
            self._directory = -1
        self._token = None

    def _load(self) -> None:
        if self._stat(_SESSION) is None:
            return
        data, self._identity = read_private_file(self._directory, _SESSION, _LIMIT)
        try:
            record = json.loads(data.decode('ascii'), object_pairs_hook=_unique_fields)
            if (not isinstance(record, dict) or set(record) != {'v', 'account_id', 'api_id', 'status', 'session'}
                    or type(record['v']) is not int or record['v'] != 1
                    or type(record['account_id']) is not int or record['account_id'] != self.account_id
                    or type(record['api_id']) is not int or record['api_id'] != self.api_id
                    or record['status'] not in ('active', 'logout_pending')
                    or not isinstance(record['session'], str) or not _TOKEN.fullmatch(record['session'])):
                raise ValueError
        except (ValueError, RecursionError):
            raise PrivateFileError('invalid or mismatched Telegram session record') from None
        self._token = record['session']
        self.fenced = record['status'] == 'logout_pending'

    @property
    def recovery_token(self) -> str | None:
        return None if self.fenced else self._token

    def _check_record(self) -> None:
        self._check_lock()
        current = self._stat(_SESSION)
        if current is not None:
            validate_private_file(current)
        if (fingerprint(current) if current is not None else None) != self._identity:
            raise PrivateFileError('Telegram session file changed')

    def check_current(self) -> None:
        self._check_record()
        if self._stat(_NEXT) is not None:
            raise PrivateFileError('Telegram session write requires reconciliation')

    def _write(self, status: str, token: str) -> None:
        if not isinstance(token, str) or not _TOKEN.fullmatch(token):
            raise PrivateFileError('invalid Telegram session data')
        self._check_record()
        data = json.dumps({'v': 1, 'account_id': self.account_id, 'api_id': self.api_id,
                           'status': status, 'session': token}, separators=(',', ':')).encode('ascii')
        fd = os.open(_NEXT, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW,
                     0o600, dir_fd=self._directory)
        with os.fdopen(fd, 'wb') as stream:
            validate_private_file(os.fstat(stream.fileno()))
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
            self._check_record()
            # The directory is owner-only and linked by a trusted ancestor chain.
            # Retain any interrupted staging file; startup must not consume either record.
            staged = os.fstat(stream.fileno())
            named = self._stat(_NEXT)
            if named is None or fingerprint(staged) != fingerprint(named):
                raise PrivateFileError('Telegram session staging file changed')
            validate_private_file(named)
            os.replace(_NEXT, _SESSION, src_dir_fd=self._directory, dst_dir_fd=self._directory)
            moved = os.fstat(stream.fileno())
            current = self._stat(_SESSION)
            if current is None or fingerprint(current) != fingerprint(moved):
                raise PrivateFileError('Telegram session publish could not be confirmed')
            self._identity = fingerprint(current)
            os.fsync(self._directory)
        self._token = token

    def remember(self, token: str) -> None:
        if self.fenced:
            raise PrivateFileError('Telegram session logout requires reconciliation')
        if token != self._token or self._identity is None:
            self._write('active', token)
        else:
            self._check_record()

    def begin_logout(self, token: str) -> None:
        if self.fenced:
            raise PrivateFileError('Telegram session logout requires reconciliation')
        self.fenced = True
        # Commit the fence before the remote action. A crash or an unknown result
        # must never cause this credential to be resumed on restart.
        self._write('logout_pending', token)
        self._logout_started_here = True

    def finish_logout(self) -> None:
        if not self._logout_started_here or not self.fenced or self._identity is None:
            raise PrivateFileError('Telegram session logout was not fenced')
        self._check_record()
        if self._stat(_NEXT) is not None:
            raise PrivateFileError('Telegram session write requires reconciliation')
        os.unlink(_SESSION, dir_fd=self._directory)
        os.fsync(self._directory)
        self._identity = self._token = None
        self._logout_started_here = self.fenced = False


def _unique_fields(pairs: list[tuple[str, object]]) -> dict[str, object]:
    fields: dict[str, object] = {}
    for key, value in pairs:
        if key in fields:
            raise ValueError
        fields[key] = value
    return fields
