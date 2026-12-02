"""Check Android locale completeness, format arguments and UI resource references (no Android runtime)."""
import re
import xml.etree.ElementTree as ET
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
RES = ROOT / 'android/app/src/main/res'
DIRS = ['values', 'values-en', 'values-ru', 'values-zh-rHK']
resources = {}
for name in DIRS:
    root = ET.parse(RES / name / 'strings.xml').getroot()
    keys = [n.attrib['name'] for n in root if n.tag == 'string']
    assert len(keys) == len(set(keys)), 'duplicate string keys in ' + name
    resources[name] = {n.attrib['name']: ''.join(n.itertext()) for n in root if n.tag == 'string'}
base = resources['values']
args = lambda s: sorted(re.findall(r'%[1-9][0-9]*\$[dsf]', s))
for name, values in resources.items():
    assert set(values) == set(base), (name, set(base)-set(values), set(values)-set(base))
    for key in base:
        assert args(values[key]) == args(base[key]), (name, key, 'format-argument mismatch')
        assert values[key].strip(), (name, key, 'empty translation')
ui = ROOT / 'android/app/src/main/kotlin/io/voipgw/gateway/ui'
for file in ui.glob('*.kt'):
    for key in re.findall(r'(?<!android\.)R\.string\.([a-z0-9_]+)', file.read_text(encoding='utf-8')):
        assert key in base, (file.name, key, 'missing resource')
assert all(v['app_name'] == 'SIP2IM' for v in resources.values())
print(str(len(base)) + ' strings × ' + str(len(DIRS)) + ' locales: keys, format arguments and UI references pass')
