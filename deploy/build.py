#!/usr/bin/env python3
# 由主文件（单文件开发版）生成自托管版 index.html：只替换图集来源为 ./assets/sprite-atlas.png
# 用法：python3 deploy/build.py [主文件路径]
import re, sys, os
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MAIN = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, '..', 'demo-v3-混搭版.html')
OUT = os.path.join(ROOT, 'index.html')
ATLAS_TAG = '<img id="atlasSrc" src="./assets/sprite-atlas.png" alt="" style="display:none" crossorigin="anonymous">'

src = open(MAIN, encoding='utf-8').read()
out, n = re.subn(r'<img id="atlasSrc"[^>]*>', ATLAS_TAG, src, count=1)
if n != 1:
    sys.exit('无法定位 <img id="atlasSrc">，主文件结构变了？')
open(OUT, 'w', encoding='utf-8').write(out)

# 语法检查：取最大的内联 <script> 段交给 node --check
blocks = re.findall(r'<script>(.*?)</script>', out, re.S)
if blocks:
    big = max(blocks, key=len)
    tmp = '/tmp/fr_check.js'
    open(tmp, 'w', encoding='utf-8').write(big)
    rc = os.system('node --check ' + tmp)
    if rc != 0:
        sys.exit('JS 语法检查失败（/tmp/fr_check.js）')
print('built %s  (%d bytes)' % (OUT, len(out.encode('utf-8'))))
