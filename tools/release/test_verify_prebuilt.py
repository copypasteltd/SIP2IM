import importlib.util
import json
from pathlib import Path
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch
import zipfile
import io

spec=importlib.util.spec_from_file_location('verify_prebuilt',Path(__file__).with_name('verify-prebuilt.py'))
module=importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
COMMIT='1'*40
CERT='2'*64
POLICY={'version':'0.1.0','apkCertificateSha256':CERT}
VERSION='0.1.0'


def zip_bytes(files):
    output=io.BytesIO()
    with zipfile.ZipFile(output,'w',zipfile.ZIP_DEFLATED) as archive:
        for name,data in files.items():archive.writestr(name,data)
    return output.getvalue()


def tar_bytes(files):
    output=io.BytesIO()
    with tarfile.open(fileobj=output,mode='w:gz') as archive:
        for name,data in files.items():
            item=tarfile.TarInfo(name);item.size=len(data);archive.addfile(item,io.BytesIO(data))
    return output.getvalue()


class VerifyTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='sip2im-prebuilt-')
        self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name)
        self.assets={}
        for target,binary,extension in [('linux-x64','sip2im','tar.gz'),('windows-x64','sip2im.exe','zip')]:
            body=b'synthetic binary '+target.encode()
            manifest={'version':VERSION,'target':target,'binary':{'path':binary,'bytes':len(body),'sha256':module.digest(body)},'verification':{'nativeSmoke':True,'postgres':True,'platformAccounts':False,'acceptance':{'binarySha256':module.digest(body)}}}
            files={binary:body,'release-manifest.json':json.dumps(manifest).encode()}
            files.update({name:b'synthetic reviewed documentation' for name in ['README.md','INSTALL.md','QUICKSTART.md','LICENSE','THIRD_PARTY_NOTICES.md','BUN-LICENSE.md','DEPENDENCY-LICENSES.txt']})
            self.assets[f'sip2im-{VERSION}-{target}.{extension}']=zip_bytes(files) if extension=='zip' else tar_bytes(files)
        for component in ['web','backend-source']:
            files={'dist/index.html':b'web','DEPENDENCY-LICENSES.txt':b'React MIT'} if component=='web' else {'core/dist/serve.js':b'Node source bundle'}
            files['bundle-manifest.json']=json.dumps({'version':VERSION,'files':[{'path':name,'bytes':len(data),'sha256':module.digest(data)} for name,data in files.items()]}).encode()
            self.assets[f'sip2im-{VERSION}-{component}.'+('zip' if component=='web' else 'tar.gz')]=zip_bytes(files) if component=='web' else tar_bytes(files)
        self.assets['SIP2IM-v0.1.0-android.apk']=b'synthetic APK fixture'
        self.assets['release-apk.json']=json.dumps({'version':VERSION,'versionCode':4,'package':'io.voipgw.gateway','artifact':'SIP2IM-v0.1.0-android.apk','sha256':module.digest(self.assets['SIP2IM-v0.1.0-android.apk']),'certificateSha256':CERT,'debuggable':False,'verified':True}).encode()
        self.write_payload()

    def write_payload(self):
        for name,data in self.assets.items():(self.root/name).write_bytes(data)
        self.info={'version':VERSION,'tag':'v'+VERSION,'sourceCommit':COMMIT,'apkCertSHA256':CERT,'artifacts':[{'name':name,'sha256':module.digest(data)} for name,data in self.assets.items()]}
        self.write_info()

    def write_info(self):
        (self.root/'release-input.json').write_text(json.dumps(self.info))
        sums={item['name']:item['sha256'] for item in self.info['artifacts']}
        sums['release-input.json']=module.digest((self.root/'release-input.json').read_bytes())
        (self.root/'SHA256SUMS').write_text(''.join(checksum+'  '+name+'\n' for name,checksum in sums.items()))

    def tool(self,args,**kwargs):
        if args[0]=='apksigner':return subprocess.CompletedProcess(args,0,stdout='Signer #1 certificate SHA-256 digest: '+CERT+'\n',stderr='')
        return subprocess.CompletedProcess(args,0,stdout="package: name='io.voipgw.gateway' versionCode='4' versionName='0.1.0'\n",stderr='')

    def verify(self):
        with patch.object(module.subprocess,'run',side_effect=self.tool):
            return module.verify_payload(self.root,COMMIT,'apksigner','aapt',POLICY)

    def test_complete_payload_and_actual_tools_are_required(self):
        self.assertTrue(self.verify()['ok'])
        with self.assertRaisesRegex(ValueError,'apksigner'):
            module.verify_payload(self.root,COMMIT,policy=POLICY)

    def test_official_certificate_cannot_be_self_declared_by_asset_branch(self):
        with self.assertRaisesRegex(ValueError,'trusted main release policy'):
            module.verify_payload(self.root,COMMIT,'apksigner','aapt',{'version':VERSION,'apkCertificateSha256':'9'*64})

    def test_changed_checksum_tag_or_source_fails(self):
        (self.root/'SIP2IM-v0.1.0-android.apk').write_bytes(b'changed')
        with self.assertRaisesRegex(ValueError,'checksum mismatch'):self.verify()
        self.write_payload();self.info['tag']='v9.0.0';self.write_info()
        with self.assertRaisesRegex(ValueError,'identity'):self.verify()

    def test_unlisted_private_payload_file_fails(self):
        (self.root/'private.key').write_text('synthetic')
        with self.assertRaisesRegex(ValueError,'unlisted'):self.verify()

    def test_apk_certificate_bytes_must_match_official_metadata(self):
        def wrong(args,**kwargs):
            result=self.tool(args,**kwargs)
            if args[0]=='apksigner':result.stdout='Signer #1 certificate SHA-256 digest: '+'3'*64+'\n'
            return result
        with patch.object(module.subprocess,'run',side_effect=wrong):
            with self.assertRaisesRegex(ValueError,'certificate differs'):module.verify_payload(self.root,COMMIT,'apksigner','aapt',POLICY)

    def test_apk_debuggable_bytes_are_rejected(self):
        def debug(args,**kwargs):
            result=self.tool(args,**kwargs)
            if args[0]=='aapt':result.stdout+='application-debuggable\n'
            return result
        with patch.object(module.subprocess,'run',side_effect=debug):
            with self.assertRaisesRegex(ValueError,'debuggable'):module.verify_payload(self.root,COMMIT,'apksigner','aapt',POLICY)

    def test_native_archive_flags_do_not_infer_platform_acceptance(self):
        name='sip2im-0.1.0-windows-x64.zip'
        with zipfile.ZipFile(io.BytesIO(self.assets[name])) as archive:files={n:archive.read(n) for n in archive.namelist()}
        manifest=json.loads(files['release-manifest.json']);manifest['verification']['platformAccounts']=True;files['release-manifest.json']=json.dumps(manifest).encode();self.assets[name]=zip_bytes(files);self.write_payload()
        with self.assertRaisesRegex(ValueError,'overclaim'):self.verify()


if __name__=='__main__':unittest.main()
