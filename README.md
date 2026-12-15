# Fieldrunners 复刻 · 单文件 HTML 塔防

> **Mac 上双击 `start.command` 提示「已损坏，无法打开」？** 不是文件坏了，是浏览器下载带的隔离标记。
> 终端里跑一次：`cd 解压目录 && bash fix-mac.sh`，之后就能双击。
> 不想双击也行：终端里 `cd 解压目录 && node server/server.js`。



用原生 Canvas 2D + WebAudio 从零复刻《Fieldrunners（坚守阵地）》核心玩法：**用塔当墙折弯路径**，让同一段地形被反复穿过。
整份游戏只有一个 `index.html`（约 217 KB），无框架、无构建、无外部依赖，双击即可玩。

## 运行（单机玩）

```bash
open index.html          # macOS，双击也行
```

## 运行（本机完整服务：游戏 + PK 榜 + 账号 + 存档 + 接力档）

需要 Node 22 以上（用内置的 `node:sqlite`，不用装任何依赖、不用 npm install）。

```bash
./start.command   # macOS：Finder 里双击
./start.sh        # macOS / Linux：终端里跑
start.bat         # Windows：双击
./stop.command    # macOS 停止；Linux 用 ./stop.sh
```

默认端口 **8787**（要换就用 `PORT=9000 ./start.sh`）。

启动后：

- 游戏：`http://localhost:8787/` —— 页面和 `/api/*` 同一个 Node 进程，前端自动同源连接，玩家不用填任何服务器地址
- 管理台：`http://localhost:8787/admin` —— 默认 `admin` / `drf.13810109`，进去先改密码、配发件箱
- 手机同 Wi-Fi 想一起玩：`http://<Mac 的局域网 IP>:8787/`（系统设置 → 网络里看 IP）
- 数据库：`server/data/hall.db`（SQLite 单文件，备份直接拷走）

服务没起时，设置面板「在线服务」会显示「连不上」，游戏仍可离线单机玩（存档只在浏览器本地）。

## 目录

```
index.html            游戏本体（前端，单文件）
assets/               图集等静态资源
server/server.js      后端：静态托管 + PK 榜 + 存档 + 接力档 + 管理接口
server/auth.js        账号体系（注册/登录/JWT/验证码/限流）
server/admin.html     管理台页面（/admin）
server/README.md      接口表与账号体系说明
start.command/.sh/.bat  启动脚本
stop.command/.sh        停止脚本
```

`index.html` 与 `assets/` 必须放在同一目录下，图片走相对路径 `./assets/sprite-atlas.png`。

## 操作

| 操作 | 说明 |
| --- | --- |
| `1`–`8` | 按花费排序选择炮塔（加特林 $5 → 激光 $150） |
| 左键点地面 | 放置（可连续铺塔），点击已有塔查看/升级/出售 |
| `Esc` / 右键 | 取消当前选择 |
| `空格` | 暂停 / 继续 |
| `H` | 观战模式（隐藏全部界面，只留战场） |
| 顶栏 `2×` | 加速；`网格`、`音效`、`设置`、`成就`、`重开` |

## 内容规模

- **4 张地图** × **3 档难度**（简单 / 普通 / 困难）× **3 种模式**（经典 30 波 / 百关 100 波 / 无尽）
- **8 种炮塔 × 2 条进化分支**（三阶满级后二选一，不可回退）
- **6 个突变挑战**（限塔、禁重炮、限时、护送、空袭、冰冻）
- **15 个成就**；Boss 波（攻城堡垒，会召唤增援）
- **10 类敌兵**：步兵、重装兵、机甲、摩托、吉普、坦克、自爆→EMP 干扰车、护盾兵、医疗兵、直升机、飞艇、轰炸机

### 炮塔一览（按造价）

| # | 炮塔 | 造价 | 定位 |
| --- | --- | --- | --- |
| 1 | 加特林 | $5 | 单体连射 |
| 2 | 黏液 | $10 | 飞行弹命中后范围减速 |
| 3 | 导弹 | $20 | 溅射、可对空 |
| 4 | 火焰 | $50 | 短程锥形灼烧 |
| 5 | 电磁 | $70 | 连锁重火力 |
| 6 | 冰霜 | $80 | 单体强力减速（只影响被命中的目标） |
| 7 | 迫击炮 | $120 | 超远溅射 |
| 8 | 激光 | $150 | 持续光束、即时命中 |

## 技术要点

- **纯 Canvas 2D 渲染**，DPR 自适应（2×–4×），单帧绘制全部单位、特效与 UI 层。
- **贴图图集**：`assets/sprite-atlas.png`（1180×4720，97 个切片，CELL 236×5 列），`index.html` 内 `SPR_META` 保存每张图的矩形与尺寸；塔与全部兵种均为帧动画贴图。
- **寻路**：格点 A\*，每次建/拆塔重算路径；敌人沿折线行进，支持"被堵时侧向避让 + 减速穿过"。
- **音频**：全部由 WebAudio **实时合成**，仓库里没有任何音频文件。`tone()/noiseHit()` 两个原语 + 一个 `sfx(kind)` 分发器（20 余种音色）、程序化 BGM、随空中单位数量变化的螺旋桨噪底。
- **存档**：`localStorage`（设置 `fr.cfg.v1`、成就、进行中的对局）。

## 难度与曲线

```js
BAL   = { hpLin: 0.128, hpExp: 1.92, hpDiv: 31, killRate: 0.38, bonusBase: 5, bonusPerWave: 1.6, hundredCap: 9 }
DIFFS = { easy: {hp:0.86, cnt:0.87, money:85, lives:25},
          normal:{hp:1.05, cnt:1.02, money:60, lives:20},
          hard:  {hp:1.22, cnt:1.10, money:50, lives:15} }
```

血量倍率约：w10 / w20 / w30 → 简单 2.0 / 6.2 / 14.5，普通 2.4 / 7.6 / 17.7，困难 2.8 / 8.8 / 20.6。
`tools/bot.js` 是一个可注入的自动游玩机器人，用于回归测试难度（见下）。

## 目录结构

```
fieldrunners/
├── index.html                  # 游戏本体（唯一运行文件）
├── assets/
│   ├── sprite-atlas.png        # 运行时图集
│   ├── sprite-atlas.json       # 图集切片表（与 index.html 内 SPR_META 一致）
│   ├── sprite-atlas-base.*     # 早期基础图集，构建脚本的底图
│   └── source/                 # 46 张原始 AI 素材（768px webp 压缩副本）
├── tools/
│   ├── build_atlas8.py         # 图集构建脚本：白底图 → 抠边 → 缩放 → 拼图集 + JSON
│   └── bot.js                  # 难度回归机器人
├── docs/                       # 截图
└── README.md
```

## 素材流程

1. AI 生图得到白底素材（`assets/source/*.webp`，仓库内为 768px 压缩副本，原始为 1536px PNG）。
2. 放进 `assets/gen/`（原始全尺寸 PNG，不随仓库分发），在 `tools/build_atlas8.py` 的 `SPEC` 里登记 `(key, 处理方式, 目标高度)`。
3. 运行脚本生成 `assets/sprite-atlas.png` + `.json`（`alpha_of` 做白底抠边 + 软 alpha，`cut_grid` 切 2×2 帧表，`center_disc` 让圆形炮塔同心）。
4. 把 `.json` 内容同步到 `index.html` 的 `SPR_META`，图片放到 `assets/`。

```bash
cd tools && python3 build_atlas8.py       # 需 numpy / pillow / scipy
```

## 难度回归

```bash
# 在浏览器控制台注入后：
# __bot('normal', 150000)   // 参数：easy | normal | hard，最大步数
```

## 部署到 Linux（Ubuntu 26.04 + nginx + Cloudflare）

线上版本跑在 Ubuntu 机器上：`Cloudflare(fr.okppt.cc) → nginx → Node 127.0.0.1:8787`，装在 `/opt/app/games/fieldrunners`，运行用户 `okppt`。
完整的安装、证书、备份、升级回滚、故障排查见 **[docs/部署运维.md](docs/部署运维.md)**。

`deploy/` 目录现成可用：

| 文件 | 用途 |
|---|---|
| `fr.service` | systemd 单元（okppt 用户、只绑 127.0.0.1、轻量加固） |
| `nginx-fr.okppt.cc.conf` | nginx 站点配置（与同机 ppt.okppt.cc 共存） |
| `deploy.sh` | 服务器端更新：解包 → 备份 → 覆盖（跳过数据库）→ 重启 → 健康检查 → 失败回滚 |
| `backup.sh` | SQLite 热备份，保留 14 天 |

```bash
sudo bash /opt/app/games/fieldrunners/deploy/deploy.sh /root/坚守阵地复刻版-vX.Y.Z-ubuntu.tar.gz
```

## 已知限制

- 技能（空袭 / 急冻）代码保留但默认关闭（`SKILLS_ON = false`），尚未做完整平衡。
- BGM 只有一套，不随地图 / 难度 / 波次变化。
- iOS Safari 无法强制全屏与锁定横屏，只能"添加到主屏幕"后横屏游玩。
- 四张地图共用同一套出兵曲线，尚无每图专属的特色波次。

## 说明

本项目是出于学习目的对《Fieldrunners》（Subatomic Studios）玩法与美术语言的复刻练习，**非商业用途**；
美术素材由 AI 生成后手工迭代，不包含原作任何资源。