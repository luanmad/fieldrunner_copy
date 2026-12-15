#!/usr/bin/env bash
# ============================================================
#  坚守阵地复刻版 —— SQLite 热备份
#  建议放进 /etc/cron.daily/fr-backup 或 systemd timer，每天跑一次。
#  备份目录 /var/backups/fr，保留 14 天。
# ============================================================
set -euo pipefail

DB="/opt/app/games/fieldrunners/server/data/hall.db"
DST="/var/backups/fr"
KEEP=14
STAMP="$(date +%Y%m%d-%H%M%S)"

mkdir -p "$DST"

if [ ! -f "$DB" ]; then
  echo "[backup] 数据库不存在：$DB"
  exit 0
fi

if command -v sqlite3 >/dev/null 2>&1; then
  # 热备份：不停服、不锁死写操作
  sqlite3 "$DB" ".backup '$DST/hall-$STAMP.db'"
else
  # 没装 sqlite3 时退化为文件拷贝（服务在跑也可能拿到一致快照，但不保证）
  cp -a "$DB" "$DST/hall-$STAMP.db"
fi

gzip -f "$DST/hall-$STAMP.db"

# 只保留最近 KEEP 份
ls -1t "$DST"/hall-*.db.gz 2>/dev/null | tail -n +$((KEEP + 1)) | xargs -r rm -f

echo "[backup] 完成：$DST/hall-$STAMP.db.gz（当前保留 $(ls -1 "$DST"/hall-*.db.gz 2>/dev/null | wc -l) 份）"