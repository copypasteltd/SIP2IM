"""Reproduce Android branding from the approved soft-pillow master (Pillow required).
Run from the repository root: python tools/export-android-brand.py
Only Android assets and an Android-specific design preview are written; Web branding is unchanged.
"""
import hashlib
import json
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
MASTER = ROOT / 'docs/media/brand/android-soft-pillow-master.png'
RES = ROOT / 'android/app/src/main/res'
DENSITIES = {'mdpi': (48,108), 'hdpi': (72,162), 'xhdpi': (96,216), 'xxhdpi': (144,324), 'xxxhdpi': (192,432)}
BG = '#D5C0F4'

def export():
    canonical = ROOT / 'docs/media/brand/sip2im-soft-pillow-master.png'
    assert MASTER.read_bytes() == canonical.read_bytes(), 'Android and shared brand masters differ'
    source = Image.open(MASTER).convert('RGBA')
    assert source.size == (1024,1024), source.size
    alpha = source.getchannel('A')
    # Trim only transparent outer margin, never remove/repaint the pillow or its symbols.
    bbox = alpha.point(lambda a: 255 if a > 8 else 0).getbbox()
    assert bbox is not None
    tile = source.crop(bbox)
    side = max(tile.size)
    square = Image.new('RGBA', (side,side))
    square.alpha_composite(tile, ((side-tile.width)//2,(side-tile.height)//2))
    resize = lambda n: square.resize((n,n),Image.Resampling.LANCZOS)
    for density,(legacy,adaptive) in DENSITIES.items():
        folder=RES/('mipmap-'+density); folder.mkdir(exist_ok=True)
        # Legacy launchers do not apply a mask: preserve the selected pillow silhouette.
        resize(legacy).save(folder/'ic_launcher.png')
        rounded=Image.new('RGBA',(legacy,legacy),BG)
        rounded.alpha_composite(resize(legacy))
        mask=Image.new('L',(legacy*4,legacy*4)); ImageDraw.Draw(mask).ellipse((0,0,legacy*4-1,legacy*4-1),fill=255)
        rounded.putalpha(mask.resize((legacy,legacy),Image.Resampling.LANCZOS))
        rounded.save(folder/'ic_launcher_round.png')
        # 108dp foreground canvas: art occupies 60dp in the centre. Keep handset/plane away from mask edges.
        foreground=Image.new('RGBA',(adaptive,adaptive))
        art_size=round(adaptive*60/108)
        foreground.alpha_composite(resize(art_size),((adaptive-art_size)//2,)*2)
        foreground.save(folder/'ic_launcher_foreground.png')
    resize(256).save(RES/'drawable-nodpi/sip2im_logo.png')
    colors=RES/'values/ic_launcher_colors.xml'
    colors.write_text('<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <!-- Adaptive backing matched to the approved soft-pillow artwork. -->\n    <color name="ic_launcher_background">'+BG+'</color>\n</resources>\n',encoding='utf-8',newline='\n')
    # Visual reference: actual launcher masks (72dp window of the 108dp adaptive canvas).
    fg=Image.open(RES/'mipmap-xxxhdpi/ic_launcher_foreground.png').convert('RGBA')
    full=Image.new('RGBA',fg.size,BG); full.alpha_composite(fg)
    window=full.crop((72,72,360,360))
    sheet=Image.new('RGB',(1200,380),'#F6F7F8'); d=ImageDraw.Draw(sheet)
    for i,(name,im) in enumerate([('App logo',resize(288)),('Legacy icon',resize(288)),('Adaptive circle',window.copy()),('Adaptive squircle',window.copy())]):
        if i>=2:
            mask=Image.new('L',(1152,1152)); draw=ImageDraw.Draw(mask)
            if i==2: draw.ellipse((0,0,1151,1151),fill=255)
            else: draw.rounded_rectangle((0,0,1151,1151),radius=260,fill=255)
            im.putalpha(mask.resize((288,288),Image.Resampling.LANCZOS))
        sheet.paste(im,(i*300+6,45),im)
        d.text((i*300+12,16),name,fill='#111318')
    sheet.save(ROOT/'docs/media/brand/android-soft-pillow-preview.png')
    print(json.dumps({'masterSha256':hashlib.sha256(MASTER.read_bytes()).hexdigest(),'masterMode':source.mode,'artBounds':bbox,'densitySets':len(DENSITIES),'resources':17},indent=2))

if __name__ == '__main__': export()
