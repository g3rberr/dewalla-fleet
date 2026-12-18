"""Remove generated exports from public static hosting. Bind each R2 part to the Worker."""
import hashlib,json
from pathlib import Path
root=Path(__file__).resolve().parents[1]
stage=root/'source/stage'
public=root/'dist/client'
manifest={}
for name in ['Dewalla-Fleet.zip','Dewalla-Fleet.html','LUKOIL-Connect.zip','LUKOIL-Browser.zip','download.html']:
    body=(stage/name).read_bytes()
    hashes=[hashlib.sha256(body[i:i+2000000]).hexdigest() for i in range(0,len(body),2000000)]
    manifest[name]=dict(size=len(body),parts=hashes)
    assert (public/name).read_bytes()==body
    (public/name).unlink()
for path in (public/'fleet-zip').glob('*.bin'):
    if path.stem.isdigit():path.unlink()
assert not list(public.rglob('*.zip')) and not list((public/'fleet-zip').glob('*'))
worker=root/'dist/server/index.js'
js=worker.read_text()
marker='/*__FLEET_RELEASE__*/{}'
assert js.count(marker)==1
worker.write_text(js.replace(marker,json.dumps(manifest,separators=(',',':'))))
