"""Verify a prebuilt release payload without executing its application binaries.

Run from the intended main commit, not untrusted payload code. APK tools are
trusted Android build-tools supplied separately by the workflow.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tarfile
import zipfile


def digest(data):
    return hashlib.sha256(data).hexdigest()


def load_json(path):
    return json.loads(path.read_bytes())


def fail(message):
    raise ValueError(message)


def verify_payload(directory, source_commit, apksigner=None, aapt=None, policy=None):
    root = Path(directory).resolve()
    info = load_json(root / 'release-input.json')
    version = info.get('version')
    if not isinstance(version, str) or not re.fullmatch(r'(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-[A-Za-z0-9.-]+)?', version):
        fail('Invalid release version')
    if info.get('tag') != 'v' + version or info.get('sourceCommit') != source_commit or not re.fullmatch(r'[0-9a-f]{40}', source_commit):
        fail('Release tag/source identity differs from the checked main commit')
    certificate = info.get('apkCertSHA256', '').lower()
    if not re.fullmatch(r'[0-9a-f]{64}', certificate):
        fail('Expected the official APK certificate SHA-256')
    if not isinstance(policy, dict) or policy.get('version') != version or policy.get('apkCertificateSha256', '').lower() != certificate:
        fail('APK certificate does not match the trusted main release policy')
    apk_version_code = policy.get('apkVersionCode')
    if type(apk_version_code) is not int or not 1 <= apk_version_code <= 2100000000:
        fail('Trusted main release policy requires a valid apkVersionCode')
    artifacts = info.get('artifacts')
    if not isinstance(artifacts, list) or not artifacts:
        fail('Missing artifact inventory')
    expected = {}
    for item in artifacts:
        name, checksum = item.get('name'), item.get('sha256')
        if not isinstance(name, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,120}', name) or name in expected or name in {'release-input.json', 'SHA256SUMS'}:
            fail('Invalid or duplicate artifact filename')
        if not isinstance(checksum, str) or not re.fullmatch(r'[0-9a-f]{64}', checksum):
            fail('Invalid artifact checksum')
        expected[name] = checksum
    required = {f'sip2im-{version}-linux-x64.tar.gz', f'sip2im-{version}-windows-x64.zip', f'sip2im-{version}-web.zip', f'sip2im-{version}-backend-source.tar.gz', f'SIP2IM-v{version}-android.apk', 'release-apk.json'}
    if not required.issubset(expected):
        fail('Missing a required native/Web/backend/APK artifact')
    allowed = required | {'INSTALL.md', 'QUICKSTART.md', 'README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'BUN-LICENSE.md', 'RELEASE-NOTES.md', 'release-certificate.der', 'release-certificate.cer', 'repack-summary.json'}
    allowed |= {name + '.sha256' for name in required if name.endswith(('.zip', '.tar.gz', '.apk'))}
    if not set(expected).issubset(allowed):
        fail('Unexpected release asset; list only reviewed public files')
    actual = {p.name for p in root.iterdir()}
    if actual != set(expected) | {'release-input.json', 'SHA256SUMS'}:
        fail('Payload contains unlisted files')
    for name, checksum in expected.items():
        target = root / name
        if target.is_symlink() or not target.is_file() or target.stat().st_size > 512 * 1024 * 1024:
            fail('Unsafe artifact input: ' + name)
        if digest(target.read_bytes()) != checksum:
            fail('Artifact checksum mismatch: ' + name)
    sums = {}
    for line in (root / 'SHA256SUMS').read_text(encoding='utf8').splitlines():
        match = re.fullmatch(r'([0-9a-f]{64})  ([A-Za-z0-9][A-Za-z0-9_.-]{0,120})', line)
        if not match or match[2] in sums:
            fail('Invalid or duplicate SHA256SUMS row')
        sums[match[2]] = match[1]
    if sums != {**expected, 'release-input.json': digest((root / 'release-input.json').read_bytes())}:
        fail('SHA256SUMS must cover every artifact and release-input.json exactly')

    def archive_files(filename):
        result = {}
        total = 0
        if filename.endswith('.zip'):
            with zipfile.ZipFile(root / filename) as archive:
                for item in archive.infolist():
                    if item.is_dir():
                        continue
                    total += item.file_size
                    if total > 512 * 1024 * 1024 or len(result) >= 8192:
                        fail('Archive expansion budget exceeded')
                    if (item.external_attr >> 16) & 0o170000 == 0o120000:
                        fail('Symlinks are not release archive inputs')
                    name = item.filename
                    if name.casefold() in {n.casefold() for n in result}:
                        fail('Case-insensitive archive collision')
                    result[name] = archive.read(item)
        else:
            with tarfile.open(root / filename, 'r:gz') as archive:
                for item in archive:
                    if not item.isfile():
                        fail('Only regular tar members are accepted')
                    total += item.size
                    if total > 512 * 1024 * 1024 or len(result) >= 8192:
                        fail('Archive expansion budget exceeded')
                    if item.name.casefold() in {n.casefold() for n in result}:
                        fail('Case-insensitive archive collision')
                    result[item.name] = archive.extractfile(item).read()
        for name in result:
            if '\\' in name or name.startswith('/') or any(p in {'', '.', '..', 'node_modules', '__pycache__', 'secrets', 'sessions', 'credentials'} for p in name.split('/')):
                fail('Unsafe or private archive path')
            if re.search(r'(?:^|/)(?:[.]env(?:[.].*)?|config[.]toml|platforms[.]toml)$|[.](?:session|pem|key|jks|keystore|p12|pfx)$', name, re.I):
                fail('Private state in archive')
        return result

    native_results = []
    for target, extension, binary in [('linux-x64', 'tar.gz', 'sip2im'), ('windows-x64', 'zip', 'sip2im.exe')]:
        files = archive_files(f'sip2im-{version}-{target}.{extension}')
        manifest = json.loads(files['release-manifest.json'])
        if manifest.get('version') != version or manifest.get('target') != target or manifest.get('binary', {}).get('path') != binary:
            fail('Native archive identity mismatch')
        if digest(files[binary]) != manifest['binary']['sha256'] or len(files[binary]) != manifest['binary']['bytes']:
            fail('Native archive binary digest mismatch')
        verification = manifest.get('verification', {})
        if verification.get('nativeSmoke') is not True or verification.get('postgres') is not True or verification.get('platformAccounts') is not False:
            fail('Native acceptance flags are incomplete or overclaim platform accounts')
        if verification.get('acceptance', {}).get('binarySha256') != manifest['binary']['sha256']:
            fail('Native acceptance does not identify the shipped binary')
        for name in ['README.md', 'INSTALL.md', 'QUICKSTART.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'BUN-LICENSE.md', 'DEPENDENCY-LICENSES.txt']:
            if not files.get(name):
                fail('Missing native package documentation: ' + name)
        native_results.append({'target': target, 'binarySha256': manifest['binary']['sha256']})
    web = archive_files(f'sip2im-{version}-web.zip')
    backend = archive_files(f'sip2im-{version}-backend-source.tar.gz')
    for files in [web, backend]:
        manifest = json.loads(files['bundle-manifest.json'])
        if manifest.get('version') != version:
            fail('Separate bundle version mismatch')
        for item in manifest.get('files', []):
            if item['path'] not in files or digest(files[item['path']]) != item['sha256'] or len(files[item['path']]) != item['bytes']:
                fail('Separate bundle file identity mismatch')
    if not web.get('dist/index.html') or not web.get('DEPENDENCY-LICENSES.txt') or not backend.get('core/dist/serve.js'):
        fail('Separate Web/backend payload is incomplete')
    apk_meta = load_json(root / 'release-apk.json')
    apk_name = f'SIP2IM-v{version}-android.apk'
    if apk_meta.get('version') != version or type(apk_meta.get('versionCode')) is not int or apk_meta.get('versionCode') != apk_version_code or apk_meta.get('package') != 'io.voipgw.gateway' or apk_meta.get('artifact') != apk_name or apk_meta.get('sha256') != expected[apk_name] or apk_meta.get('certificateSha256', '').lower() != certificate or apk_meta.get('debuggable') is not False or apk_meta.get('verified') is not True:
        fail('APK official metadata mismatch')
    if not apksigner or not aapt:
        fail('Trusted apksigner and aapt are required to verify the actual APK')
    signed = subprocess.run([apksigner, 'verify', '--verbose', '--print-certs', str(root / apk_name)], check=True, capture_output=True, text=True, timeout=60)
    certs = re.findall(r'^Signer #\d+ certificate SHA-256 digest: ([0-9a-fA-F]+)$', signed.stdout, re.M)
    if len(certs) != 1 or certs[0].lower() != certificate:
        fail('APK signing certificate differs from the official release key')
    badging = subprocess.run([aapt, 'dump', 'badging', str(root / apk_name)], check=True, capture_output=True, text=True, timeout=60).stdout
    package_line = re.search(r"^package: name='([^']+)' versionCode='([^']+)' versionName='([^']+)'", badging, re.M)
    if not package_line or package_line.groups() != ('io.voipgw.gateway', str(apk_version_code), version) or 'application-debuggable' in badging:
        fail('APK package/version/debuggable bytes differ from official metadata')
    return {'ok': True, 'version': version, 'tag': info['tag'], 'sourceCommit': source_commit, 'apkCertificateSha256': certificate, 'native': native_results, 'assets': len(expected)}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--payload', required=True)
    parser.add_argument('--source-commit', required=True)
    parser.add_argument('--apksigner', required=True)
    parser.add_argument('--aapt', required=True)
    parser.add_argument('--policy', default=str(Path(__file__).with_name('release-policy.json')))
    args = parser.parse_args()
    print(json.dumps(verify_payload(args.payload, args.source_commit, args.apksigner, args.aapt, load_json(Path(args.policy))), indent=2))


if __name__ == '__main__':
    main()
