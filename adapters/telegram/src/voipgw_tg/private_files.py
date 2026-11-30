"""Descriptor-relative, owner-only I/O for explicitly selected local files."""
import os
import stat


class PrivateFileError(OSError):
    """Public diagnostics are fixed at the caller boundary."""


def _components(path: str, *, absolute: bool) -> list[str]:
    if not isinstance(path, str) or not path or path != path.strip() or '\\' in path:
        raise PrivateFileError('invalid private path')
    if any(ord(char) < 32 or ord(char) == 127 for char in path):
        raise PrivateFileError('invalid private path')
    if '..' in path.split('/') or path.startswith('//'):
        raise PrivateFileError('invalid private path')
    if not path.startswith('/'):
        if absolute:
            raise PrivateFileError('private directory must be absolute')
        path = os.path.join(os.getcwd(), path)
    return [part for part in path.split('/') if part and part != '.']


def _open_directory(parts: list[str], *, private: bool) -> int:
    if (os.name != 'posix' or not hasattr(os, 'O_NOFOLLOW') or not hasattr(os, 'O_DIRECTORY')
            or os.open not in os.supports_dir_fd or os.stat not in os.supports_dir_fd):
        raise PrivateFileError('private POSIX permissions unavailable')
    owner = os.geteuid()
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    fd = os.open('/', flags)
    try:
        for index in range(len(parts) + 1):
            metadata = os.fstat(fd)
            mode = stat.S_IMODE(metadata.st_mode)
            # The sticky bit in a trusted ancestor (such as /tmp) prevents an
            # unrelated user from replacing the owner-checked next entry. Root-owned system
            # ancestors are trusted as deployed (the Local-server root directory is 0777);
            # the owner-only checks on the final directory and file still apply.
            if metadata.st_uid not in (0, owner) or (metadata.st_uid != 0 and mode & 0o022 and not mode & stat.S_ISVTX):
                raise PrivateFileError('untrusted private path ancestor')
            if index == len(parts):
                if private and (not parts or metadata.st_uid != owner or mode != 0o700):
                    raise PrivateFileError('private directory must be owner-only')
                return fd
            child = os.open(parts[index], flags, dir_fd=fd)
            os.close(fd)
            fd = child
    except BaseException:
        os.close(fd)
        raise
    raise AssertionError('directory walk did not complete')


def open_private_directory(path: str) -> int:
    return _open_directory(_components(path, absolute=True), private=True)


def validate_private_file(metadata: os.stat_result) -> None:
    mode = stat.S_IMODE(metadata.st_mode)
    if (not stat.S_ISREG(metadata.st_mode) or metadata.st_uid != os.geteuid()
            or metadata.st_nlink != 1 or mode not in (0o400, 0o600)):
        raise PrivateFileError('file must be owner-only and unlinked elsewhere')


def fingerprint(metadata: os.stat_result) -> tuple[int, int, int, int, int]:
    return metadata.st_dev, metadata.st_ino, metadata.st_size, metadata.st_mtime_ns, metadata.st_ctime_ns


def read_private_file(directory: int, name: str, limit: int) -> tuple[bytes, tuple[int, int, int, int, int]]:
    before = os.stat(name, dir_fd=directory, follow_symlinks=False)
    validate_private_file(before)
    identity = fingerprint(before)
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
    with os.fdopen(fd, 'rb') as stream:
        opened = os.fstat(stream.fileno())
        validate_private_file(opened)
        if fingerprint(opened) != identity or opened.st_size > limit:
            raise PrivateFileError('private file changed or exceeded its size limit')
        data = stream.read(limit + 1)
        after = os.stat(name, dir_fd=directory, follow_symlinks=False)
        validate_private_file(after)
        if len(data) > limit or len(data) != opened.st_size or fingerprint(after) != identity:
            raise PrivateFileError('private file changed or exceeded its size limit')
    return data, identity


def read_private_path(path: str, limit: int) -> bytes:
    parts = _components(path, absolute=False)
    if not parts or path.endswith('/'):
        raise PrivateFileError('private file must be named explicitly')
    directory = _open_directory(parts[:-1], private=False)
    try:
        return read_private_file(directory, parts[-1], limit)[0]
    finally:
        os.close(directory)
