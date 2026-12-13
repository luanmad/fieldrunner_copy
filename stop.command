#!/bin/bash
# 停止本机的排行榜服务
cd "$(dirname "$0")" || exit 1
PORT="${PORT:-8788}"
PIDS="$(lsof -ti :"$PORT")"
if [ -z "$PIDS" ]; then echo "端口 $PORT 上没有服务在跑"; else kill $PIDS && echo "已停止（pid $PIDS）"; fi
