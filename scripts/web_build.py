#!/usr/bin/env python3
"""Makes the browser / phone version of Frameline in a folder.

  python3 scripts/web_build.py <version> <out-folder> <ffmpeg-folder>

<ffmpeg-folder> holds ffmpeg.js, 814.ffmpeg.js, ffmpeg-core.js and ffmpeg-core.wasm
(from the npm packages @ffmpeg/ffmpeg and @ffmpeg/core, dist/umd).
"""
import pathlib
import re
import shutil
import sys

root = pathlib.Path(__file__).resolve().parent.parent
version, out, ff = sys.argv[1].lstrip('v'), pathlib.Path(sys.argv[2]), pathlib.Path(sys.argv[3])
if out.exists():
    shutil.rmtree(out)
shutil.copytree(root / 'renderer', out)
shutil.copytree(root / 'assets', out / 'assets')
(out / 'ffmpeg').mkdir()
for name in ('ffmpeg.js', '814.ffmpeg.js', 'ffmpeg-core.js', 'ffmpeg-core.wasm'):
    shutil.copy(ff / name, out / 'ffmpeg' / name)
for f in [out / 'index.html', out / 'app.js']:
    t = f.read_text(encoding='utf-8').replace('../assets/', 'assets/')
    if f.name == 'index.html':
        t = re.sub(r'<meta[^>]+Content-Security-Policy[^>]*>\s*', '', t)
        t = t.replace('<head>', '<head>\n<script>window.FRAMELINE_VERSION = %r;</script>' % version, 1)
    f.write_text(t, encoding='utf-8')
print('web version in', out)
