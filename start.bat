@echo off
chcp 65001 >nul
cd /d "%~dp0"
if "%PORT%"=="" set PORT=8787
echo 端口 %PORT%
echo 游戏：   http://localhost:%PORT%/
echo 管理台： http://localhost:%PORT%/admin
start "" "http://localhost:%PORT%/"
node server\server.js
pause
