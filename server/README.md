# 排行榜服务器（零依赖）

Node 22 内置 `node:sqlite`，不需要 `npm install`。

## 启动

```bash
cd server
PORT=8791 \
ADMIN_ACC=admin ADMIN_PWD='drf.13810109' \
ADMIN_EMAIL=luanmad_okppt@163.com \
SMTP_HOST=smtp.163.com SMTP_PORT=465 \
SMTP_USER=luanmad_okppt@163.com SMTP_PASS='<163 客户端授权码>' \
node server.js
```

- `SMTP_PASS` 不填也能跑，只是验证码只打到服务端日志里，不发邮件。
- 调试时可加 `DEV_SHOW_CODE=1`，接口会把验证码直接返回（上线务必去掉）。
- `DB_PATH` 默认 `server/data/hall.db`；`HALL_MAX` 默认 500，超出淘汰最差。

## 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/ping` | 健康检查 |
| GET | `/api/hall` | 取排行榜前 10（全体一致） |
| POST | `/api/hall` | 提交成绩，同名只保留更优 |
| GET | `/api/shot/:id` | 取某条记录的终局战场图 |
| POST | `/api/admin/login` | 登录；错 5 次返回 `need:"code"` |
| POST | `/api/admin/code` | 发邮箱验证码（60 秒限流，10 分钟有效） |
| POST | `/api/admin/login-code` | 用验证码登录 |
| POST | `/api/admin/reset` | 用验证码找回/重置密码 |
| POST | `/api/admin/pwd` | 已登录改密 |
| GET/POST/DELETE | `/api/archive` | 档案库读写清空（需 Bearer token） |
| GET | `/admin` | 独立管理页 |

## 接前端

游戏内 设置 → 榜单，填 `https://你的域名`，点「连通」。留空则回落到只存本机。
因为页面是静态托管（豆包 app / GitHub Pages），必须给后端配公网 HTTPS 域名，并保持 `Access-Control-Allow-Origin: *`（已默认开启）。

## 建议部署

任意能跑 Node 22 的机器（1 核 1G 够用）。前面套一层 Nginx/Caddy 反代到 8791，顺手把 HTTPS 证书配上。
`data/hall.db` 记得定期备份，导出的 JSON 只是文字记录，不含终局图。