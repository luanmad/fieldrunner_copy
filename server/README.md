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

## 玩家账号与接力档

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/user/register` | 名号+密码注册，直接返回 token |
| POST | `/api/user/login` | 登录，返回 token |
| GET | `/api/user/me` | 我的账号与资料 |
| POST | `/api/user/profile` | 保存个人资料（昵称/性别/年龄/城市/签名，全选填） |
| POST | `/api/user/logout` | 退出，作废 token |
| GET/POST | `/api/saves` | 我的云端存档列表 / 保存（同名覆盖，最多 20 个） |
| GET | `/api/save/:id` | 取存档正文（本人或已公开） |
| POST | `/api/save/:id/pub` | 公开到接力档 / 撤回（仅本人） |
| DELETE | `/api/save/:id` | 删除（仅本人，前端有二次确认） |
| GET | `/api/relay` | 接力档：所有公开存档（含提供者与关卡信息） |

- 密码用 `crypto.scrypt` 加盐哈希，token 24 字节随机、存 `users.tok`，重新登录会顶掉旧 token。
- 未登录玩家只写本机 localStorage，服务端不接受匿名存档与公开操作。

## 接前端

游戏内 设置 → 榜单，填 `https://你的域名`，点「连通」。留空则回落到只存本机。
因为页面是静态托管（豆包 app / GitHub Pages），必须给后端配公网 HTTPS 域名，并保持 `Access-Control-Allow-Origin: *`（已默认开启）。

## 建议部署

任意能跑 Node 22 的机器（1 核 1G 够用）。前面套一层 Nginx/Caddy 反代到 8791，顺手把 HTTPS 证书配上。
`data/hall.db` 记得定期备份，导出的 JSON 只是文字记录，不含终局图。