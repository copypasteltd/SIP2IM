"""Validate the approved Android brand resources, optionally against a built APK."""
import hashlib
import io
import sys
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from PIL import Image
ROOT=Path(__file__).resolve().parents[1]
RES=ROOT/'android/app/src/main/res'
EXPECTED='fb890014397b017cbe569621f41d19f10477f59ac23f635c84ca79e8624e2faa'
assert hashlib.sha256((ROOT/'docs/media/brand/android-soft-pillow-master.png').read_bytes()).hexdigest()==EXPECTED
resources=[]
for density,size,foreground in [('mdpi',48,108),('hdpi',72,162),('xhdpi',96,216),('xxhdpi',144,324),('xxxhdpi',192,432)]:
    for name,n in [('ic_launcher',size),('ic_launcher_round',size),('ic_launcher_foreground',foreground)]:
        path=RES/('mipmap-'+density)/(name+'.png')
        im=Image.open(path)
        assert im.size==(n,n) and im.mode=='RGBA',path
        assert im.getchannel('A').getextrema()==(0,255),path
        if name.endswith('foreground'):
            box=im.getchannel('A').point(lambda a:255 if a>8 else 0).getbbox()
            assert box and all(v>=int(n*0.20) for v in box[:2]) and all(v<=int(n*0.80)+1 for v in box[2:]),(path,box)
        resources.append(path)
logo=RES/'drawable-nodpi/sip2im_logo.png'
assert Image.open(logo).size==(256,256)
resources.append(logo)
for name in ['ic_launcher','ic_launcher_round']:
    root=ET.parse(RES/'mipmap-anydpi-v26'/(name+'.xml')).getroot()
    attr='{http://schemas.android.com/apk/res/android}drawable'
    assert root.find('background').get(attr)=='@color/ic_launcher_background'
    assert root.find('foreground').get(attr)=='@mipmap/ic_launcher_foreground'
manifest=ET.parse(RES.parent/'AndroidManifest.xml').getroot().find('application')
a='{http://schemas.android.com/apk/res/android}'
assert manifest.get(a+'icon')=='@mipmap/ic_launcher'
assert manifest.get(a+'roundIcon')=='@mipmap/ic_launcher_round'
print('PASS: source hash, 15 density icons, in-app logo, adaptive safe spacing and manifest references')
if len(sys.argv)>1:
    with zipfile.ZipFile(sys.argv[1]) as apk:
        names=apk.namelist()
        for path in resources:
            matches=[n for n in names if n.startswith('res/') and n.endswith('/'+path.name)]
            assert matches,path.name
            found=False
            with Image.open(path) as im:
                for name in matches:
                    try:
                        with Image.open(io.BytesIO(apk.read(name))) as packed:
                            if packed.size==im.size and packed.convert('RGBA').tobytes()==im.convert('RGBA').tobytes():found=True;break
                    except Exception:continue
            assert found,('APK image mismatch',path)
    print('PASS: all 16 raster brand resources match the APK after Android packaging')
