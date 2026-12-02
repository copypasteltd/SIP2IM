"""Independent stdlib archive verification; no application/database launch except an explicit Windows smoke."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import zipfile
root=Path(sys.argv[1]).resolve()
required={'README.md','LICENSE','THIRD_PARTY_NOTICES.md','DEPENDENCY-LICENSES.txt','BUN-LICENSE.md','config.example.toml','install-native.sh','install-native.ps1','INSTALL.md','QUICKSTART.md','release-manifest.json'}
results=[]
for target,extension,binary in [('linux-x64','tar.gz','sip2im'),('windows-x64','zip','sip2im.exe')]:
 archive=root/f'sip2im-0.1.0-{target}.{extension}'
 digest=hashlib.sha256(archive.read_bytes()).hexdigest()
 expected=Path(str(archive)+'.sha256').read_text().split()[0]
 assert digest==expected, 'archive checksum mismatch'
 if extension=='zip':
  with zipfile.ZipFile(archive) as z:
   assert z.testzip() is None
   names=z.namelist(); files={name:z.read(name) for name in names}
 else:
  with tarfile.open(archive,'r:gz') as t:
   members=t.getmembers();names=[member.name for member in members]
   assert all(member.isfile() for member in members)
   assert t.getmember(binary).mode==0o755
   assert t.getmember('install-native.sh').mode==0o755
   files={name:t.extractfile(name).read() for name in names}
 assert len(names)==len(set(n.casefold() for n in names))
 assert set(names)==required|{binary}, names
 assert not any('node_modules' in n or n.endswith(('.session','.env','.next')) for n in names)
 manifest=json.loads(files['release-manifest.json'])
 assert manifest['target']==target
 assert manifest['native']['embedded'] is True
 assert hashlib.sha256(files[binary]).hexdigest()==manifest['binary']['sha256']
 assert len([r for r in manifest['resources'] if r['path'].startswith('migrations/')])==36
 assert len([r for r in manifest['resources'] if r['path'].startswith('web/')])==12
 assert b'JavaScriptCore' in files['BUN-LICENSE.md']
 assert b'First start' not in files['INSTALL.md'] or len(files['INSTALL.md'])>10000
 result={'target':target,'archive_bytes':archive.stat().st_size,'binary_bytes':len(files[binary]),'files':len(names),'sha256':digest,'resources':len(manifest['resources'])}
 if os.name=='nt' and target=='windows-x64':
  with tempfile.TemporaryDirectory(prefix='SIP2IM standalone smoke ') as directory:
   exe=Path(directory)/binary;exe.write_bytes(files[binary])
   env={k:os.environ[k] for k in ['SystemRoot','TEMP','TMP'] if k in os.environ}
   for argument in ['--version','--help','--self-test']:
    completed=subprocess.run([str(exe),argument],cwd=directory,env=env,check=True,text=True,capture_output=True,timeout=30)
    if argument=='--self-test':assert json.loads(completed.stdout)['ok'] is True
   assert set(p.name for p in Path(directory).iterdir())=={binary},'offline smoke should not write application state'
  result['clean_single_exe_smoke']=True
 results.append(result)
print(json.dumps(results,indent=2))
