#!/usr/bin/env bash
# ============================================================
#  坚守阵地复刻版 —— 服务器端更新脚本
#  用法（root）：
#     bash deploy.sh /root/坚守阵地复刻版-vX.Y.Z-ubuntu.tar.gz
#  程序目录 /opt/app/games/fieldrunners，运行用户 okppt（与 ppt.okppt.cc 共用同一用户）
#  做的事：解包 -> 备份旧目录 -> rsync 覆盖（保留数据）-> 重启 -> 健康检查
#  失败自动回滚到备份目录。
# ============================================================
set -euo pipefail

PKG="${1:-}"
APP_DIR="/opt/app/games/fieldrunners"
RUN_USER="okppt"
RUN_GROUP="okppt"
SVC="fr-game"
TMP="$(mktemp -d)"
STAMP="$(date +%Y%m%d-%H%M%S)"
BAK="/opt/app/games/fieldrunners.bak-$STAMP"

say() { printf '\033[36m[deploy]\033[0m %s\n' "$*"; }
die() { printf '\033[31m[deploy] %s\033[0m\n' "$*" >&2; exit 1; }

[ -n "$PKG" ] && [ -f "$PKG" ] || die "用法：bash deploy.sh <升级包.tar.gz>"
[ "$(id -u)" = "0" ] || die "请用 root 或 sudo 运行"

say "解包 $PKG"
tar -xzf "$PKG" -C "$TMP"
SRC="$(find "$TMP" -maxdepth 2 -type f -name '使用说明.txt' -printf '%h\n' | head -1)"
[ -n "$SRC" ] && [ -f "$SRC/server/server.js" ] || die "包里找不到 server/server.js，包可能是坏的"

say "备份现有程序到 $BAK"
if [ -d "$APP_DIR" ]; then
  rsync -a --exclude 'server/data' "$APP_DIR/" "$BAK/"
fi

say "停止服务"
systemctl stop "$SVC" 2>/dev/null || true

# 端口若还被本项目的手动残留进程占着（例如试跑过 node server/server.js），先清掉，
# 否则新进程会 EADDRINUSE 并进入无限重启。
PORT_NO="${PORT:-8787}"
sleep 1
for pid in $(ss -lntp "sport = :$PORT_NO" 2>/dev/null | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u); do
  cwd="$(readlink -f "/proc/$pid/cwd" 2>/dev/null || true)"
  if [ "$cwd" = "$APP_DIR" ]; then
    say "清理占用 :$PORT_NO 的残留进程 pid=$pid（cwd=$cwd）"
    kill "$pid" 2>/dev/null || true
    sleep 1
  else
    say "警告：:$PORT_NO 被 pid=$pid（cwd=${cwd:-未知}）占用，不是本项目进程，继续启动可能失败"
    say "       先看：sudo ss -lntp | grep $PORT_NO"
  fi
done

say "覆盖程序文件（保留 server/data 数据库）"
mkdir -p "$APP_DIR/server/data"
rsync -a --delete \
  --exclude 'server/data/' \
  --exclude '.git/' \
  --exclude 'assets/gen/' \
  "$SRC/" "$APP_DIR/"

chown -R "$RUN_USER:$RUN_GROUP" "$APP_DIR"
chmod 750 "$APP_DIR/server/data"

say "启动服务"
systemctl start "$SVC"

say "健康检查"
ok=0
for i in $(seq 1 15); do
  if curl -fsS --max-time 2 http://127.0.0.1:8787/api/ping >/dev/null 2>&1; then ok=1; break; fi
  sleep 1
done

if [ "$ok" = "1" ]; then
  say "成功：$(curl -fsS http://127.0.0.1:8787/api/ping)"
  say "备份保留在 $BAK（确认没问题后可删：rm -rf $BAK）"
  rm -rf "$TMP"
else
  say "健康检查失败，回滚"
  systemctl stop "$SVC" 2>/dev/null || true
  if [ -d "$BAK" ]; then
    rsync -a --delete --exclude 'server/data/' "$BAK/" "$APP_DIR/"
    chown -R "$RUN_USER:$RUN_GROUP" "$APP_DIR"
    systemctl start "$SVC"
    say "已回滚到上一版"
  else
    say "没有可回滚的备份（首次部署？），看日志：journalctl -u $SVC -n 100 --no-pager"
  fi
  rm -rf "$TMP"
  exit 1
fi