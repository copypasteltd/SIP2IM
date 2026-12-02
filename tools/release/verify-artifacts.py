"""Read native archives independently; executable smoke is explicit and host-only.

Default version comes from the trusted local release policy. No database/network
access or application launch occurs unless --offline-smoke is explicitly passed.
"""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile
import zipfile


_spec = importlib.util.spec_from_file_location('native_smoke_resources', Path(__file__).with_name('native-smoke.py'))
_smoke = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_smoke)

REQUIRED = {'README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'DEPENDENCY-LICENSES.txt',
            'BUN-LICENSE.md', 'config.example.toml', 'install-native.sh', 'install-native.ps1',
            'INSTALL.md', 'QUICKSTART.md', 'release-manifest.json'}
TARGETS = (('linux-x64', 'tar.gz', 'sip2im'), ('windows-x64', 'zip', 'sip2im.exe'))
MAX_BYTES = 512 * 1024 * 1024


def require(ok, message):
    if ok is not True:
        raise ValueError(message)


def read_archive(path, extension, binary):
    files, folded, total = {}, set(), 0

    def admit(name, size):
        nonlocal total
        require(isinstance(name, str) and bool(re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,120}', name)), 'Unsafe native archive member')
        require(name.casefold() not in folded, 'Case-insensitive native archive collision')
        folded.add(name.casefold())
        total += size
        require(len(files) < 8192 and total <= MAX_BYTES, 'Native archive expansion budget exceeded')

    if extension == 'zip':
        with zipfile.ZipFile(path) as archive:
            for item in archive.infolist():
                require(not item.is_dir() and (item.external_attr >> 16) & 0o170000 != 0o120000,
                        'Only regular native archive members are accepted')
                admit(item.filename, item.file_size)
                files[item.filename] = archive.read(item)
    else:
        with tarfile.open(path, 'r:gz') as archive:
            for item in archive:
                require(item.isfile(), 'Only regular native archive members are accepted')
                admit(item.name, item.size)
                if item.name in {binary, 'install-native.sh'}:
                    require(item.mode == 0o755, 'Native Linux executable/script mode must be 0755')
                files[item.name] = archive.extractfile(item).read()
    require(set(files) == REQUIRED | {binary}, 'Native package file inventory mismatch')
    require(all(files[name] for name in REQUIRED | {binary}), 'Native package member is empty')
    return files


def verify_archives(directory, version, offline_smoke=False):
    require(isinstance(version, str) and bool(re.fullmatch(r'(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-[A-Za-z0-9.-]+)?', version)), 'Invalid release version')
    root = Path(directory).resolve()
    results, common_resources = [], None
    for target, extension, binary in TARGETS:
        archive = root / f'sip2im-{version}-{target}.{extension}'
        require(not archive.is_symlink() and archive.is_file() and archive.stat().st_size <= MAX_BYTES, 'Unsafe native archive input')
        digest = hashlib.sha256(archive.read_bytes()).hexdigest()
        sidecar = Path(str(archive) + '.sha256').read_text(encoding='utf-8').strip()
        match = re.fullmatch(r'([0-9a-f]{64})  ([A-Za-z0-9][A-Za-z0-9_.-]{0,120})', sidecar)
        require(match is not None and match[1] == digest and match[2] == archive.name, 'Archive checksum/name mismatch')
        files = read_archive(archive, extension, binary)
        manifest = json.loads(files['release-manifest.json'])
        require(manifest.get('version') == version and manifest.get('target') == target, 'Native archive identity mismatch')
        require(manifest.get('native', {}).get('embedded') is True, 'Native addon must be embedded')
        binary_record = manifest.get('binary', {})
        require(binary_record.get('path') == binary and type(binary_record.get('bytes')) is int
                and binary_record['bytes'] == len(files[binary])
                and hashlib.sha256(files[binary]).hexdigest() == binary_record.get('sha256'), 'Native binary identity mismatch')
        resources, counts = _smoke.manifest_resources(manifest)
        if common_resources is None:
            common_resources = resources
        else:
            require(resources == common_resources, 'Cross-platform resource manifest mismatch')
        require(b'JavaScriptCore' in files['BUN-LICENSE.md'], 'Missing JavaScriptCore runtime notice')
        require(b'First start' not in files['INSTALL.md'] or len(files['INSTALL.md']) > 10000, 'Incomplete installation guide')
        result = {'target': target, 'version': version, 'archive_bytes': archive.stat().st_size,
                  'binary_bytes': len(files[binary]), 'files': len(files), 'sha256': digest,
                  'resources': len(resources), **counts}
        if offline_smoke and os.name == 'nt' and target == 'windows-x64':
            with tempfile.TemporaryDirectory(prefix='SIP2IM standalone smoke ') as directory:
                exe = Path(directory) / binary
                exe.write_bytes(files[binary])
                env = {key: os.environ[key] for key in ['SystemRoot', 'TEMP', 'TMP'] if key in os.environ}
                for argument in ['--version', '--help', '--self-test']:
                    completed = subprocess.run([str(exe), argument], cwd=directory, env=env, check=True, text=True, capture_output=True, timeout=30)
                    if argument == '--self-test':
                        require(json.loads(completed.stdout).get('ok') is True, 'Native offline self-test failed')
                require({path.name for path in Path(directory).iterdir()} == {binary}, 'Offline smoke wrote application state')
            result['clean_single_exe_smoke'] = True
        else:
            result['clean_single_exe_smoke'] = False
        results.append(result)
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory')
    parser.add_argument('--version', help='Reviewed version; defaults to the trusted local release policy')
    parser.add_argument('--policy', default=str(Path(__file__).with_name('release-policy.json')))
    parser.add_argument('--offline-smoke', action='store_true', help='Explicitly execute Windows offline self-tests on Windows only; never opens a database')
    args = parser.parse_args()
    version = args.version
    if version is None:
        version = json.loads(Path(args.policy).read_bytes()).get('version')
    print(json.dumps(verify_archives(args.directory, version, args.offline_smoke), indent=2))


if __name__ == '__main__':
    main()
