#!/usr/bin/env bash
# 启动本机的「坚守阵地」服务：游戏 + PK 榜 + 账号 + 云端存档，同一个端口
cd "$(dirname "$0")" || exit 1
PORT="${PORT:-8787}"
export PORT
NODE="$(command -v node)"
if [ -z "$NODE" ]; then
  echo "没找到 Node。请先安装 Node 22 以上：https://nodejs.org/"
  exit 1
fi
VER="$("$NODE" -v)"
echo "Node $VER   端口 $PORT"
echo "游戏：    http://localhost:$PORT/"
echo "管理台：  http://localhost:$PORT/admin"
echo "按 Ctrl+C 停止服务"
echo
( sleep 1; (xdg-open "http://localhost:$PORT/" || open "http://localhost:$PORT/") >/dev/null 2>&1 ) &
exec "$NODE" server/server.js
