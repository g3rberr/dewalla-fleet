"""Run from the root of the checked out site. Build products are self-contained."""
from pathlib import Path
import json,re,shutil,subprocess,sys,os
os.environ["PYTHONUTF8"]="1"
root=Path(__file__).resolve().parents[1]
src=root/'source'
client=root/'dist'/'client'
stage=src/'stage'
def run(*a):
    subprocess.run(a,cwd=root,check=True)
if not (src/'base.js').exists():
    (src/'base.js').write_bytes(subprocess.check_output(['git','show','6535826:dist/main.dart.js'],cwd=root))
shutil.copytree(client,stage,dirs_exist_ok=True)
run('node','source/dart_widget/tool/preview.cjs','source/stage/vans.svg')
run(sys.executable,'source/compose.py')
run(sys.executable,'source/make_worker.py')
run(sys.executable,'source/export/build_release.py','source/stage')
run('node','source/export/validate.cjs','source/stage')
run('node','source/dart_widget/web_test.cjs','source/stage/main.dart.js')
if (src/'test_bind.cjs').exists():run('node','source/test_bind.cjs','source/stage/main.dart.js')
run('node','source/test_feeds.cjs')
run('node','source/test_month_panel.cjs')
run('node','--test',*sorted(str(p) for p in (src/'local').glob('*.test.cjs')),'source/export/project.test.cjs','source/connector/handler.test.mjs','source/extension/bridge.test.cjs','source/extension/table.test.cjs')
run('node','--test',*sorted(str(p) for p in (src/'atlas').glob('*.test.cjs')))
run('node','--test',*sorted(str(p) for p in (src/'live').glob('*.test.cjs')))
run('node','--test',*sorted(str(p) for p in (src/'server'/'test').glob('*.test.mjs')))
shutil.copytree(stage,client,dirs_exist_ok=True)
# Only current content-addressed chunks are reachable from the boot manifest.
boot=json.loads(re.search(r'const sets=(\{[^\n]*\});',(client/'index.html').read_text())[1])
used={name for group in boot.values() for name,_ in group['parts']}
for d in [stage,client]:
    for p in d.joinpath('boot').glob('*.bin'):
        if p.name not in used:p.unlink()
    for p in d.joinpath('fleet-zip').glob('*.bin'):
        if p.stem.isdigit() and int(p.stem)*500000>=(client/'Dewalla-Fleet.zip').stat().st_size:p.unlink()
run(sys.executable,'source/secure_release.py')
