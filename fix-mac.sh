#!/usr/bin/env bash
# 修复「start.command 已损坏，无法打开」：清掉下载隔离标记 + 补执行权限
# 用法：终端里 cd 到本目录，执行  bash fix-mac.sh
cd "$(dirname "$0")" || exit 1
xattr -dr com.apple.quarantine . 2>/dev/null
chmod +x start.command stop.command start.sh stop.sh 2>/dev/null
echo "已修好。现在双击 start.command，或执行 ./start.sh 就能启动。"
