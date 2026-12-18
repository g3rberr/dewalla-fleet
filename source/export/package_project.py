"""Pack only declared build inputs. Do not copy a working tree or local settings."""
import io
from pathlib import Path
import re
import zipfile


def assemble(folder, stage, pages, panel, controls, generated):
    root = folder.parent
    paths = (folder/'export/project-files.txt').read_text(encoding='utf-8').splitlines()
    files = {}
    for name in paths:
        path = Path(name)
        if path.is_absolute() or '..' in path.parts or any(part in {'.dewalla-private','.dewalla-derived'} for part in path.parts) or path.name == '.dewalla-schedule.json' or path.name.startswith('.env') and path.name != '.env.example':
            raise ValueError(name)
        if name.startswith('dist/client/'):
            base, rel = stage, path.relative_to('dist/client')
        else:
            base, rel = root, path
        item = base / rel
        if not item.is_file() or item.is_symlink() or not item.resolve().is_relative_to(base):
            raise ValueError(name)
        files[name] = item.read_bytes()
    for name in ['LUKOIL-Connect.zip','LUKOIL-Browser.zip']:
        files['dist/client/'+name] = generated[name]
    sample = files['source/.env.example']
    if any(re.fullmatch(r'[A-Z_]+=',line.strip()) is None
           for line in sample.decode().splitlines() if line.strip() and not line.startswith('#')):
        raise ValueError('Only empty .env.example fields may be distributed')
    files['.env.example'] = sample
    files['.gitignore'] = b'.env\n.env.*\n!.env.example\n**/__pycache__/\nsource/stage/\n.dewalla-private/\n.dewalla-derived/\n.dewalla-schedule.json\n'
    files['README.txt'] = files['source/export/portable.txt'].decode().encode('utf-8-sig')
    for name in ('start.cmd','start.command','start.sh'):
        files[name] = files['source/local/'+name]
    # The local server reads raw assets from disk. No duplicated boot chunks,
    # recursive archive, hosted login or demo loader are needed for localhost.
    local = controls + '<style>#sources .project-download{display:none}</style><div id="fleet-export"><a class="export-action" href="/download.html" title="Запуск проекта">Помощь</a></div>' + panel + '<!-- export-end -->'
    for name, body in pages.items():
        page = body.replace('const packed=true;', 'const packed=false;')
        page = page.replace('<body>', '<body>'+local, 1)
        files['dist/client/'+name] = page.encode()
    files['dist/client/download.html'] = ('''<!doctype html><html lang="ru"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Помощь · Dewalla Fleet</title>
<style>body{background:#211e1b;color:#f6f1ec;font:16px/1.6 system-ui;max-width:680px;margin:6vh auto;padding:0 24px}a{color:#ff816e}article{white-space:pre-wrap;overflow-wrap:anywhere}</style>
<a href="/">Вернуться в панель</a><article>''' + files['source/export/portable.txt'].decode() + '</article></html>').encode()
    out = io.BytesIO()
    with zipfile.ZipFile(out,'w') as archive:
        for name, data in sorted(files.items()):
            entry = zipfile.ZipInfo(name,(2026,1,1,0,0,0))
            entry.create_system = 3
            entry.external_attr = (0o100755 if name.endswith(('.command','.sh')) else 0o100644)<<16
            archive.writestr(entry, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=6)
    return out.getvalue()
