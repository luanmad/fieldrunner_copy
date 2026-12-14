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

- 发件箱可在 `/admin` 页面「发件箱」卡片里配（写到 `settings` 表，优先于环境变量）：SMTP 服务器 / 端口 / 发件邮箱 / 收码邮箱 / 授权码，另有「发测试邮件」。
- 没配授权码时接口直接把验证码 `code` 返回，页面会显示并自动填入（开发阶段的临时办法）。配好后自动改走真实邮件。
- 调试可用 `DEV_SHOW_CODE=1` 强制返回验证码。
- `DB_PATH` 默认 `server/data/hall.db`；`HALL_MAX` 默认 500，超出淘汰最差。

## 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/ping` | 健康检查 |
| GET | `/api/hall` | 取排行榜前 10（全体一致；中途存档 `saved=1` 排在所有正式局之后） |
| POST | `/api/hall` | 提交成绩，同名只保留更优 |
| GET | `/api/shot/:id` | 取某条记录的终局战场图 |
| POST | `/api/admin/login` | 登录；错 5 次返回 `need:"code"` |
| POST | `/api/admin/code` | 发邮箱验证码（60 秒限流，10 分钟有效） |
| POST | `/api/admin/login-code` | 用验证码登录 |
| POST | `/api/admin/reset` | 用验证码找回/重置密码 |
| POST | `/api/admin/pwd` | 已登录改密 |
| GET/POST/DELETE | `/api/archive` | 档案库读写清空（需 Bearer token） |
| GET | `/api/admin/sys` | 后台「服务与接口」：端口、数据库路径、账号/榜单/存档数量（需 Bearer token） |
| GET | `/admin` | 独立管理页 |

## 存档与榜单（v9.8.8）

- **保存＝存档一份进度 + 用玩家名字把这一局同步到 PK 榜**（同名只保留更好的一局）。有账号用账号名，无账号在保存面板留名或隐姓埋名。
- PK 榜只显示正式成绩：`/api/hall` 过滤掉历史遗留的 `saved=1` 记录，前端同样不再渲染「存档」条目。
- 存档面板按保存时间倒序；没同步到云端的会标「未同步到云端」，有账号可以手工点「同步到云端」再传一次，并对单条设置「公开到接力档 / 撤回公开」。
- 云端存档保存后默认**私密**；每条存档在面板里单独切换「公开到接力档 / 撤回公开」。
- 本机存档带 `owner` 字段：未登录只列无主（本机匿名）存档，登录后只列自己账号存的；别人的档不会出现在「载入 / 删」那一栏，避免误删。
- 未登录也能在存档面板看到「接力档 · 别人公开的存档」，只能点「接力」载入（分数从 0 重算），没有删除入口。
- 删除云端/本机存档都要二次确认。

## 管理后台怎么进（v9.8.12 起）

后台只在服务器本机可开：浏览器访问 `http://127.0.0.1:8787/admin`。局域网/公网访问 `/admin` 一律 404（要放开就设 `ADMIN_OPEN=1`）。游戏里不再有任何隐藏入口（`#admin`、快捷键、连点标题都已移除），档案库与清榜都在后台页面里。游戏本身仍对局域网开放，局域网里的手机可以正常打开游戏。

## 数据在哪（重要）

账号、榜单、云端存档全在 `server/data/hall.db` 这一个文件里。**换目录＝换了一个空库**：把老目录的 `server/data/hall.db` 拷到新目录同位置，账号和榜单就都回来了。

## 账号体系（v9.8 重写）

口径对齐 `okppt-account-auth`，零依赖实现（`server/auth.js`）：

- 密码：`crypto.scrypt(N=16384,r=8,p=1)` + 16 字节随机盐，落库 `salt:hash`。stdlib 没有 bcrypt，scrypt 是同强度替代；日志、响应里永不出现明文与哈希。
- 登录失败对外统一「账号或密码不正确」，不区分账号不存在与密码错误。
- 邮箱验证码：只存 `sha256(code + jwt_secret)`，5 分钟有效，错 5 次作废，校验通过立即置 `used`（用后即焚）。
- 图形验证码：4 位，去掉 `I/O/Z/0/1/2`，5 分钟，内存 Map，一次性（先删再比）。发码成功会回一张一次性 `ticket`，注册/找回凭票免二次输入图形码。
- 会话：access(15 分钟) + refresh(7 天) 双 JWT（HS256，密钥存 `settings.jwt_secret` 自动生成）；refresh 落 `auth_session` 可吊销，用一次轮换一次。Cookie 走 `HttpOnly + SameSite=Strict`，同时响应体回 token，跨域前端用 `Authorization: Bearer`。
- 锁定：5 次失败锁 15 分钟，10 次锁 24 小时；后台重置密码或「解锁」会清空失败记录。
- 限流：发码同邮箱 60 秒 1 次 / 1 小时 5 次 / 同 IP 1 小时 20 次；登录取同 IP 60 秒 10 次；注册 1 小时 10 次。
- 初始密码：后台建号/重置密码**不再**要求首次登录改密（`mustChange` 恒为 0）；改密仍可在游戏账号面板自助完成。
- 注册开关：`settings.feature_register`（`1` 开放）。关了注册但老账号照常登录。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/auth/captcha` | 取图形码（`id` + `svgDataUrl`，开发版多回 `devCode`） |
| POST | `/api/auth/email-code` | 发邮箱验证码。`scene=register\|reset`，需图形码 |
| POST | `/api/auth/register` | 邮箱+名号+密码+邮箱验证码（或发码拿到的 `ticket`） |
| POST | `/api/auth/login` | `account` 支持邮箱或名号，需图形码 |
| POST | `/api/auth/refresh` | 续期（cookie 或 body 里的 `refresh` 均可） |
| POST | `/api/auth/logout` | 退出，吊销本账号全部 refresh |
| GET | `/api/auth/me` | 我的账号 |
| POST | `/api/auth/profile` | 保存资料（昵称/性别/年龄/城市/签名） |
| POST | `/api/auth/change-password` | `current` + `pwd`，改完清 `mustChange` 并踢掉其他设备 |
| POST | `/api/auth/password/request` | 找回：同 `email-code`，`scene=reset` |
| POST | `/api/auth/password/reset` | `email` + `code` + `pwd`，成功直接登录 |
| GET | `/api/admin/users` | 后台账号列表（`kw`/`status` 过滤，含 24h 失败数） |
| POST | `/api/admin/users` | 后台建号（初始密码 ≥8 位，可直接登录） |
| POST | `/api/admin/users/:id/password` | 后台重置密码（同时解锁） |
| PATCH | `/api/admin/users/:id` | `status` 启用禁用 / `role` / `unlock` 解锁 |

错误码语义：400 参数或验证码不合规，401 未登录或凭证错误，403 注册关闭 / 账号禁用 / 须先改密，409 邮箱或名号冲突，423 锁定，429 限流，503 邮件通道不可用。

> 升级说明：v9.8 之前注册的老账号没有邮箱，仍可用「名号 + 原密码」登录；登录态换了 JWT，升级后所有人需要重新登录一次。

## 接力档

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET/POST | `/api/saves` | 我的云端存档列表 / 保存（同名覆盖，最多 20 个） |
| GET | `/api/save/:id` | 取存档正文（本人或已公开） |
| POST | `/api/save/:id/pub` | 公开到接力档 / 撤回（仅本人） |
| DELETE | `/api/save/:id` | 删除（仅本人，前端有二次确认） |
| GET | `/api/relay` | 接力档：所有公开存档（含提供者与关卡信息） |
| GET/POST | `/api/admin/mail` | 读/存发件箱配置（GET 不回传授权码，只回 `hasPass`） |
| POST | `/api/admin/mail-test` | 用当前配置发一封测试邮件 |

- 未登录玩家只写本机 localStorage，服务端不接受匿名存档与公开操作。
- `hall` 表有 `relay` 列：接力局成绩照常进 PK 榜，但带「接力」徽章、管理页「类型」列显示接力，和正常局区分。

## 接前端

游戏内 设置 → 榜单，填 `https://你的域名`，点「连通」。留空则回落到只存本机。
因为页面是静态托管（豆包 app / GitHub Pages），必须给后端配公网 HTTPS 域名，并保持 `Access-Control-Allow-Origin: *`（已默认开启）。

## 建议部署

任意能跑 Node 22 的机器（1 核 1G 够用）。前面套一层 Nginx/Caddy 反代到 8791，顺手把 HTTPS 证书配上。
`data/hall.db` 记得定期备份，导出的 JSON 只是文字记录，不含终局图。