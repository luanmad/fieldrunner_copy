#!/usr/bin/env bash
# 停止本机的排行榜服务
cd "$(dirname "$0")" || exit 1
PORT="${PORT:-8787}"
if command -v lsof >/dev/null 2>&1; then
  PIDS="$(lsof -ti :"$PORT")"
else
  PIDS="$(ss -lptn "sport = :$PORT" 2>/dev/null | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u)"
fi
if [ -z "$PIDS" ]; then echo "端口 $PORT 上没有服务在跑"; else kill $PIDS && echo "已停止（pid $PIDS）"; fi
