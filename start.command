#!/bin/bash
# 双击启动本机的「坚守阵地」服务：游戏 + PK 榜 + 账号 + 存档，同一个端口
cd "$(dirname "$0")" || exit 1

PORT="${PORT:-8788}"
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
echo "Node $VER  PORT $PORT"
echo "游戏：  http://localhost:$PORT/"
echo "管理台：http://localhost:$PORT/admin"
echo
exec "$NODE" server/server.js
