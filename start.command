#!/bin/bash
# 双击启动本机的「坚守阵地」服务：游戏 + PK 榜 + 账号 + 存档，同一个端口
cd "$(dirname "$0")" || exit 1
# 自愈：清掉下载隔离标记 + 补执行权限（浏览器下载的 zip 常带 quarantine）
xattr -dr com.apple.quarantine . >/dev/null 2>&1
chmod +x start.command stop.command start.sh stop.sh server/*.js >/dev/null 2>&1

PORT="${PORT:-8787}"
export PORT

NODE="$(command -v node)"
if [ -z "$NODE" ]; then
  for p in /opt/homebrew/bin/node /usr/local/bin/node; do
    [ -x "$p" ] && NODE="$p" && break
  done
fi
if [ -z "$NODE" ]; then
  echo "没找到 Node。请先安装 Node 22 以上：https://nodejs.org/"
  echo "（Homebrew 也可以：brew install node）"
  read -r -p "按回车退出…" _
  exit 1
fi

VER="$("$NODE" -v)"
LAN="$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null)"
echo "Node $VER   端口 $PORT"
echo "游戏：    http://localhost:$PORT/"
echo "管理台：  http://localhost:$PORT/admin"
[ -n "$LAN" ] && echo "手机同网：http://$LAN:$PORT/"
echo "关闭这个窗口或按 Ctrl+C 就停服务"
echo
sleep 1
open "http://localhost:$PORT/" 2>/dev/null
exec "$NODE" server/server.js
