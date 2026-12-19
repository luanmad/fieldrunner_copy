#!/usr/bin/env bash
# ============================================================
#  坚守阵地复刻版 —— 一键发版（在开发机跑，不在服务器跑）
#  用法：
#     bash deploy/release.sh 1.0.51 "版本号体系 + 新手分步教学"
#  做的事：
#     1) 校验版本号格式，写入主文件 GAME_VER 与 server/server.js 的 SERVER_VER
#     2) 由主文件生成 index.html（图集换成 ./assets/sprite-atlas.png）并做 JS 语法检查
#     3) 打包 ../坚守阵地复刻版-vX.Y.Z-ubuntu.tar.gz
#     4) 在 CHANGELOG.md 顶部写一条版本记录，输出 MD5 / 大小
#  不会自动 git commit / push，也不会自动部署，这两步手动确认更安全。
# ============================================================
set -euo pipefail
V="${1:-}"
NOTE="${2:-}"
[ -n "$V" ] || { echo "用法：bash deploy/release.sh 1.0.51 \"这次改了什么\""; exit 1; }
echo "$V" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || { echo "版本号要写成 1.2.3"; exit 1; }

cd "$(dirname "$0")/.."
MAIN="../demo-v3-混搭版.html"
[ -f "$MAIN" ] || { echo "找不到主文件 $MAIN"; exit 1; }

echo "[1/4] 写入版本号 v$V"
python3 - "$MAIN" server/server.js "$V" <<'PY'
import re, sys
main, srv, v = sys.argv[1], sys.argv[2], sys.argv[3]
s = open(main, encoding='utf-8').read()
s2, n = re.subn(r"const GAME_VER = '[0-9][^']*';", "const GAME_VER = '%s';" % v, s, count=1)
if n != 1: sys.exit('主文件里找不到 const GAME_VER')
open(main, 'w', encoding='utf-8').write(s2)
t = open(srv, encoding='utf-8').read()
t2, m = re.subn(r"const SERVER_VER = '[0-9][^']*';", "const SERVER_VER = '%s';" % v, t, count=1)
if m != 1: sys.exit('server.js 里找不到 const SERVER_VER')
open(srv, 'w', encoding='utf-8').write(t2)
print('  GAME_VER / SERVER_VER ->', v)
PY

echo "[2/4] 生成 index.html + 语法检查"
# Service Worker 的缓存名也跟版本走，否则玩家会一直吃旧缓存
python3 - "$V" <<'PY2'
import re, sys, os
v = sys.argv[1]
f = 'sw.js'
if os.path.exists(f):
    s = open(f, encoding='utf-8').read()
    s2, n = re.subn(r"const CACHE = 'fr-[0-9][^']*';", "const CACHE = 'fr-%s';" % v, s, count=1)
    if n == 1:
        open(f, 'w', encoding='utf-8').write(s2)
        print('  SW CACHE -> fr-' + v)
PY2
python3 deploy/build.py "$MAIN"
node --check server/server.js

echo "[3/4] 打包"
PKG="$(cd .. && pwd)/坚守阵地复刻版-v$V-ubuntu.tar.gz"
cd ..
tar --exclude='*/assets/v9*.png' --exclude='*/assets/v1001-*.png' --exclude='*/.git' \
    -czf "$PKG" fieldrunners
cd fieldrunners

echo "[4/4] 版本记录"
DATE="$(date +%F)"
python3 - "$V" "$NOTE" "$DATE" <<'PY'
import os, sys
v, note, date = sys.argv[1], sys.argv[2], sys.argv[3]
f = 'CHANGELOG.md'
head = '# 版本记录\n\n每次改动都必须在这里留一条，线上跑的版本用 `/api/version` 或后台顶部核对。\n\n'
entry = '## v%s · %s\n\n- %s\n\n' % (v, date, note or '（未填写）')
old = open(f, encoding='utf-8').read() if os.path.exists(f) else head
if not old.startswith('# 版本记录'):
    old = head + old
body = old[len(head):] if old.startswith(head) else old
open(f, 'w', encoding='utf-8').write(head + entry + body)
print('  已写入 CHANGELOG.md')
PY

echo
echo "版本 v$V 构建完成："
ls -l "$PKG" | awk '{print "  包大小", $5, "字节"}'
echo "  包 MD5   $(md5sum "$PKG" | cut -d' ' -f1)"
echo "  index.html MD5 $(md5sum index.html | cut -d' ' -f1)  $(stat -c%s index.html) 字节"
echo
echo "下一步（手动）：git add -A && git commit -m \"v$V $NOTE\" && git tag v$V && git push --tags"
echo "部署：把包上传服务器后 bash deploy/deploy.sh <包路径>"
