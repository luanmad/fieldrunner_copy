/**
 * 坚守阵地复刻 · 排行榜后端
 * 零依赖：只用 Node 内置模块（http / node:sqlite / tls / crypto）
 *
 * 启动：
 *   node server.js                 # 默认端口 8787
 *   PORT=9000 node server.js
 *   ADMIN_PWD=xxx node server.js   # 首次初始化时写入的管理员密码
 *
 * 环境变量：
 *   PORT            端口，默认 8787
 *   DB_PATH         SQLite 文件路径，默认 ./data/hall.db
 *   ADMIN_ACC       管理员账号，默认 admin
 *   ADMIN_PWD       管理员初始密码；不填时开发环境用 Admin@123456，生产随机生成并打印在启动日志里，
 *                   首次登录强制改密（初始/默认密码无法直接进后台）
 *   ADMIN_EMAIL     接收验证码的邮箱，默认 luanmad_catdefense@163.com
 *   SMTP_HOST       默认 smtp.163.com
 *   SMTP_PORT       默认 465（SSL）
 *   SMTP_USER       默认 luanmad_catdefense@163.com
 *   SMTP_PASS       163 邮箱授权码（未填则验证码只打印在服务端日志）
 *   DEV_SHOW_CODE   设为 1 时，验证码会直接返回给前端（仅本机调试用）
 *   HALL_MAX        榜单保留条数，默认 500
 */
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const tls = require('node:tls');

/* 服务端版本：与 index.html 里的 GAME_VER 一起由 deploy/release.sh 自动改 */
const SERVER_VER = '1.0.71';
const PORT = +(process.env.PORT || 8787);
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'hall.db');
const ADMIN_ACC = process.env.ADMIN_ACC || 'admin';
/* v1.0.67：不再内置默认管理员密码。生产（未开 DEV_SHOW_CODE）没给 ADMIN_PWD 时，
   首次启动随机生成一个并打印到日志，并要求登录后立刻改掉；开发环境仍用 Admin@123456、不强制改。 */
const DEV = process.env.DEV_SHOW_CODE === '1';
const ADMIN_PWD_ENV = String(process.env.ADMIN_PWD || '').trim();
const ADMIN_PWD_DEV = 'Admin@123456';
const ADMIN_PWD = ADMIN_PWD_ENV || (DEV ? ADMIN_PWD_DEV : '');
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'luanmad_catdefense@163.com';
const SMTP_HOST = process.env.SMTP_HOST || 'smtp.163.com';
const SMTP_PORT = +(process.env.SMTP_PORT || 465);
const SMTP_USER = process.env.SMTP_USER || ADMIN_EMAIL;
const SMTP_PASS = process.env.SMTP_PASS || 'NUrJHwWHR6PQtds8';
const DEV_SHOW_CODE = DEV;
const HALL_MAX = +(process.env.HALL_MAX || 500);

/* ---------------- 数据库 ---------------- */
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(DB_PATH);
db.exec(`
CREATE TABLE IF NOT EXISTS hall(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  score INTEGER NOT NULL DEFAULT 0,
  ms INTEGER NOT NULL DEFAULT 0,
  lives INTEGER NOT NULL DEFAULT 0,
  money INTEGER NOT NULL DEFAULT 0,
  wave INTEGER NOT NULL DEFAULT 0,
  map TEXT, diff TEXT, mode TEXT, mut TEXT,
  win INTEGER NOT NULL DEFAULT 0,
  relay INTEGER NOT NULL DEFAULT 0,
  kills INTEGER NOT NULL DEFAULT 0,
  leaks INTEGER NOT NULL DEFAULT 0,
  shot TEXT,
  saved INTEGER NOT NULL DEFAULT 0,
  date INTEGER NOT NULL DEFAULT 0,
  updated INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS admin(
  id INTEGER PRIMARY KEY CHECK(id = 1),
  acc TEXT NOT NULL,
  pwd TEXT NOT NULL,
  email TEXT,
  fail INTEGER NOT NULL DEFAULT 0,
  code TEXT,
  code_exp INTEGER NOT NULL DEFAULT 0,
  updated INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  pwd TEXT NOT NULL,
  tok TEXT,
  profile TEXT,
  created INTEGER NOT NULL DEFAULT 0,
  updated INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS saves(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL,
  owner TEXT NOT NULL,
  name TEXT NOT NULL,
  data TEXT NOT NULL,
  meta TEXT,
  shot TEXT,
  pub INTEGER NOT NULL DEFAULT 1,
  plays INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL DEFAULT 0,
  updated INTEGER NOT NULL DEFAULT 0,
  UNIQUE(uid, name)
);
CREATE TABLE IF NOT EXISTS settings(
  k TEXT PRIMARY KEY,
  v TEXT
);
CREATE TABLE IF NOT EXISTS audit(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER, ip TEXT, act TEXT, ok INTEGER, note TEXT
);
CREATE TABLE IF NOT EXISTS event(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER, ip TEXT, uid INTEGER, name TEXT, act TEXT, detail TEXT, ua TEXT
);
CREATE TABLE IF NOT EXISTS gamecfg(
  k TEXT PRIMARY KEY,
  v TEXT,
  updated INTEGER NOT NULL DEFAULT 0,
  who TEXT
);
CREATE INDEX IF NOT EXISTS idx_event_ts ON event(ts);
`);
try { db.exec('ALTER TABLE admin ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0'); } catch (e) {}
try { db.exec('ALTER TABLE admin ADD COLUMN bind_code TEXT'); } catch (e) {}
try { db.exec('ALTER TABLE admin ADD COLUMN bind_exp INTEGER NOT NULL DEFAULT 0'); } catch (e) {}
try { db.exec('ALTER TABLE admin ADD COLUMN bind_email TEXT'); } catch (e) {}
try { db.exec('ALTER TABLE hall ADD COLUMN saved INTEGER NOT NULL DEFAULT 0'); } catch (e) {}
try { db.exec('ALTER TABLE hall ADD COLUMN relay INTEGER NOT NULL DEFAULT 0'); } catch (e) {}
try { db.exec('ALTER TABLE admin ADD COLUMN must_change INTEGER NOT NULL DEFAULT 0'); } catch (e) {}
if (!db.prepare('SELECT 1 FROM admin WHERE id = 1').get()) {
  const pwd = ADMIN_PWD || crypto.randomBytes(6).toString('base64url').slice(0, 10);
  /* 生产：用随机初始密码、或用了内置默认密码 → 必须改密；运维显式给了强 ADMIN_PWD 就不折腾 */
  const needChange = (!DEV && (!ADMIN_PWD_ENV || ADMIN_PWD_ENV === ADMIN_PWD_DEV)) ? 1 : 0;
  db.prepare('INSERT INTO admin(id, acc, pwd, email, updated, must_change) VALUES(1, ?, ?, ?, ?, ?)')
    .run(ADMIN_ACC, pwd, ADMIN_EMAIL, Date.now(), needChange);
  if (!ADMIN_PWD) console.log('[admin] 首次初始化，管理员初始密码：', pwd, '（登录后会要求立刻修改）');
}

/* 一次性运维口令：node server.js --reset-admin[ --pwd=xxx]
   直接改库把管理员密码重置并清掉错误计数/验证码，运行完即退出，不启动服务 */
if (process.argv.includes('--reset-admin')) {
  const arg = process.argv.find(a => a.startsWith('--pwd='));
  const pwd = arg ? arg.slice(6) : ADMIN_PWD;
  db.prepare('UPDATE admin SET pwd = ?, fail = 0, code = NULL, code_exp = 0, bind_code = NULL, bind_exp = 0, must_change = ? WHERE id = 1')
    .run(pwd, DEV ? 0 : 1);
  console.log('管理员密码已重置为：', pwd, '（账号', ADMIN_ACC + '，错误计数已清零' + (DEV ? '' : '，登录后须改密') + '）');
  process.exit(0);
}

/* v1.0.12：默认管理员密码与发件箱换新，老库若没改过就平滑跟随 */
try {
  const a0 = db.prepare('SELECT pwd, email FROM admin WHERE id = 1').get();
  if (a0 && a0.pwd === 'drf.13810109' && process.env.ADMIN_PWD == null) {
    db.prepare('UPDATE admin SET pwd = ? WHERE id = 1').run(ADMIN_PWD || ADMIN_PWD_DEV);
    console.log('[admin] 默认密码已升级');
  }
  /* v1.0.67：还在用内置默认密码的库，生产环境强制下次登录改密 */
  if (!DEV && a0 && (a0.pwd === ADMIN_PWD_DEV || !a0.pwd) && !a0.must_change) {
    db.prepare('UPDATE admin SET must_change = 1 WHERE id = 1').run();
    console.log('[admin] 检测到默认/空密码，已要求登录后强制改密');
  }
  if (a0 && a0.email === 'luanmad_okppt@163.com') {
    db.prepare('UPDATE admin SET email = ? WHERE id = 1').run(ADMIN_EMAIL);
  }
} catch (e) {}

/* ---------------- 工具 ---------------- */
const now = () => Date.now();
const okJson = (res, obj, code = 200) => {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
    'Cache-Control': 'no-store'
  });
  res.end(body);
};
const readBody = req => new Promise((resolve, reject) => {
  let buf = '', n = 0;
  req.on('data', c => {
    n += c.length;
    if (n > 4 * 1024 * 1024) { reject(new Error('too large')); req.destroy(); return; }
    buf += c;
  });
  req.on('end', () => {
    if (!buf) return resolve({});
    try { resolve(JSON.parse(buf)); } catch (e) { reject(e); }
  });
  req.on('error', reject);
});
const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f]/g, '').slice(0, n);
const int = (v, lo, hi) => {
  const x = Math.round(+v || 0);
  return Math.max(lo, Math.min(hi, x));
};
/* ---------------- 游客工号（v1.0.59） ----------------
   没登录的玩家不再统统叫「无名氏」：名字 = 无名氏·<IP 后两段>·<设备指纹前 4 位>。
   - IP 由服务端取（前端拿不到自己的公网 IP），只取后两段，不暴露完整地址；
   - 设备指纹 dev 由前端算（UA/屏幕/时区/画布渲染等哈希），存在 localStorage，同一浏览器稳定；
   - 两者合起来同一台设备同一条宽带下稳定，换网或换浏览器就换名，用来区分人而不是追踪人。 */
function devClean(v) {
  return String(v == null ? '' : v).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 4);
}
function ipTail(ip) {
  const s = String(ip || '').replace(/^::ffff:/i, '');
  const v4 = s.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) return v4[3] + '.' + v4[4];
  const hex = s.replace(/[^0-9a-f]/gi, '');
  return hex ? hex.slice(-4) : '0';
}
function guestName(ip, dev) {
  const d = devClean(dev) || '0000';
  /* 不想在榜上暴露 IP 的话，服务端启动前设 GUEST_NAME_NO_IP=1，名字就只剩设备指纹 */
  if (process.env.GUEST_NAME_NO_IP === '1') return clean('无名氏·' + d, 16);
  return clean('无名氏·' + ipTail(ip) + '·' + d, 16);
}
const isDefaultName = n => !n || /^无名氏\d*$/.test(String(n).trim());
const devOf = (req, body) => clean((body && body.dev) || (req && req.headers && req.headers['x-dev']) || '', 24);

const audit = (ip, act, ok, note) => {
  try { db.prepare('INSERT INTO audit(ts, ip, act, ok, note) VALUES(?,?,?,?,?)')
    .run(now(), ip, act, ok ? 1 : 0, clean(note, 200)); } catch (e) {}
};

/* ---------------- 玩家行为日志 ---------------- */
const EV_KEEP = 20000;
let evCount = 0;
function eventLog(req, ip, act, detail, who) {
  try {
    let uid = who && who.id ? who.id : 0, name = who && who.name ? who.name : '';
    if (!uid) {
      const t = ((req && req.headers && req.headers.authorization) || '').replace(/^Bearer\s+/i, '');
      if (t && AUTH) { try { const u = AUTH.userByToken(t); if (u) { uid = u.id; name = u.name; } } catch (e) {} }
    }
    /* v1.0.59：既没账号也不带名字时，用「IP + 设备指纹」生成游客工号，别一律记成无名氏 */
    if (!uid && isDefaultName(name)) name = guestName(ip, (req && req.headers && req.headers['x-dev']) || '');
    const ua = clean((req && req.headers && req.headers['user-agent']) || '', 120);
    db.prepare('INSERT INTO event(ts,ip,uid,name,act,detail,ua) VALUES(?,?,?,?,?,?,?)')
      .run(now(), clean(ip || '', 64), uid, clean(name, 32), clean(act, 24), clean(detail, 240), ua);
    if (++evCount % 50 === 0) {
      const top = db.prepare('SELECT MAX(id) AS m FROM event').get();
      if (top && top.m > EV_KEEP) db.prepare('DELETE FROM event WHERE id < ?').run(top.m - EV_KEEP);
    }
  } catch (e) {}
}

/* ---------------- 排行规则（与前端一致） ---------------- */
function better(a, b) {                       // a 是否优于 b
  if (a.score !== b.score) return a.score > b.score;
  if ((a.wave || 0) !== (b.wave || 0)) return (a.wave || 0) > (b.wave || 0);
  if (+a.win !== +b.win) return +a.win > +b.win;
  if (a.lives !== b.lives) return a.lives > b.lives;
  if (a.money !== b.money) return a.money > b.money;
  const am = a.ms || 1e12, bm = b.ms || 1e12;
  if (am !== bm) return am < bm;             // 用时只在前几项全同分时才比较
  return !a.saved && !!b.saved;              // 完全同分时，正式结局优先于中途存档
}
/* 本周起点：北京时间（UTC+8）本周一 00:00 的毫秒时间戳。
   服务器时区可能是 UTC，所以显式按 +8 计算，避免“周一早上”差 8 小时。 */
function weekStart() {
  const now = Date.now();
  const cn = new Date(now + 8 * 3600e3);            // 挪到北京时间看星期几
  const dow = (cn.getUTCDay() + 6) % 7;             // 周一=0 … 周日=6
  const midnightCN = Date.UTC(cn.getUTCFullYear(), cn.getUTCMonth(), cn.getUTCDate() - dow);
  return midnightCN - 8 * 3600e3;                   // 换回真实 UTC 毫秒
}
const ORDER = 'ORDER BY saved ASC, score DESC, wave DESC, win DESC, lives DESC, money DESC, CASE WHEN ms > 0 THEN ms ELSE 999999999999 END ASC';

/* 每日挑战配置：北京时间当天日期做哈希，从 难度×模式×变体 里挑一组。
   地图固定 grasslands —— 每日榜要可比，就不能出现「有人地图没解锁打不了」。 */
const DAILY_DIFFS = ['easy', 'normal', 'hard'];
const DAILY_MODES = ['classic', 'hundred', 'endless'];
const DAILY_MUTS  = ['none', 'cap', 'noheavy', 'timer', 'escort'];
function cnDateStr(ts) {
  const d = new Date((ts || Date.now()) + 8 * 3600e3);
  return d.toISOString().slice(0, 10);
}
function dailyCfg() {
  const date = cnDateStr();
  let h = 2166136261;
  for (const ch of date) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
  const diff = DAILY_DIFFS[h % DAILY_DIFFS.length];
  const mode = DAILY_MODES[(h >>> 5) % DAILY_MODES.length];
  const mut  = DAILY_MUTS[(h >>> 11) % DAILY_MUTS.length];
  return { date, map: 'grasslands', diff, mode, mut };
}
function hallDailyCount(date) {
  try { return db.prepare('SELECT COUNT(*) AS c FROM hall WHERE daily = ? AND COALESCE(saved,0) = 0').get(date).c; }
  catch (e) { return 0; }
}

const ROW_FIELDS = 'id,name,score,ms,lives,money,wave,map,diff,mode,mut,win,relay,kills,leaks,saved,date,length(coalesce(shot,\'\')) AS shotLen';

/* ---------------- 玩家账号 ---------------- */
const scrypt = (pwd, salt) => crypto.scryptSync(String(pwd), salt, 32).toString('hex');
const hashPwd = pwd => { const salt = crypto.randomBytes(8).toString('hex'); return salt + ':' + scrypt(pwd, salt); };
const checkPwd = (pwd, stored) => {
  const [salt, h] = String(stored || '').split(':');
  if (!salt || !h) return false;
  const a = Buffer.from(h, 'hex'), b = Buffer.from(scrypt(pwd, salt), 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
const userByToken = req => AUTH.userByToken(req);
const pubUser = u => AUTH.pubUser(u);
const metaOf = m => {
  const o = (m && typeof m === 'object') ? m : {};
  return JSON.stringify({
    map: clean(o.map, 24), diff: clean(o.diff, 24), mode: clean(o.mode, 24), mut: clean(o.mut, 24),
    wave: int(o.wave, 0, 9999), score: int(o.score, 0, 1e9),
    lives: int(o.lives, 0, 999), money: int(o.money, 0, 1e9),
    ms: int(o.ms, 0, 1e10),
    towers: int(o.towers, 0, 999), ts: int(o.ts || now(), 0, 1e15)
  });
};

/* ---------------- 邮件（SMTP AUTH LOGIN，零依赖） ---------------- */
function setting(k, dflt) {
  const row = db.prepare('SELECT v FROM settings WHERE k = ?').get(k);
  return (row && row.v != null && row.v !== '') ? row.v : dflt;
}

/* =========================================================
   游戏参数（后台可视化调参）
   ---------------------------------------------------------
   只开放「三档难度 DIFFS」和「全局平衡 BAL」两组：它们是纯数值，
   改动不会破坏地图/塔表/波次的结构。其它参数（TOWERS / ENEMIES /
   MAPS / CHAL）要动结构，仍走代码 + 发版。
   存储：gamecfg 表，k='diff' / 'bal'，v 为 JSON；表里没有该行 = 用默认值。
   ========================================================= */
const CFG_DEF = {
  diff: {
    easy:   { hp: 0.80, cnt: 0.82, money: 100, lives: 30 },
    normal: { hp: 1.05, cnt: 1.02, money: 60,  lives: 20 },
    hard:   { hp: 1.34, cnt: 1.18, money: 45,  lives: 12 }
  },
  bal: {
    rangeK: 0.78, dmgK: 0.78, dmgKChal: 1.30,
    hpLin: 0.14, hpExp: 2.0, hpDiv: 27,
    hpAll:   { easy: 1.15, normal: 1.25, hard: 1.35 },
    heavyK:  { tank: 1.60, robot: 1.85, boss: 1.60 },
    killRate: 0.34, bonusBase: 5, bonusPerWave: 1.3,
    hundredCap: 9, bossHpK: 0.80, wallPrice: 5,
    priceWave: 0.0, priceMax: 1.0, heavyKChal: 1.0,
    upkFree: 24, upkEasy: 3, upkNormal: 5, upkHard: 7,
    hugPath: false
  }
};
/* 每个字段的允许区间：[最小, 最大, 是否取整]，防止后台手滑填出 1e9 把服整体玩坏 */
const CFG_LIM = {
  'diff.*.hp': [0.20, 5, 0], 'diff.*.cnt': [0.10, 3, 0],
  'diff.*.money': [0, 9999, 1], 'diff.*.lives': [1, 99, 1],
  'bal.rangeK': [0.30, 3, 0], 'bal.dmgK': [0.10, 5, 0], 'bal.dmgKChal': [0.10, 5, 0],
  'bal.hpLin': [0, 2, 0], 'bal.hpExp': [1, 4, 0], 'bal.hpDiv': [2, 200, 0],
  'bal.hpAll.*': [0.20, 5, 0], 'bal.heavyK.*': [0.20, 5, 0],
  'bal.killRate': [0, 3, 0], 'bal.bonusBase': [0, 999, 0], 'bal.bonusPerWave': [0, 100, 0],
  'bal.hundredCap': [1, 99, 0], 'bal.bossHpK': [0.10, 5, 0], 'bal.wallPrice': [0, 999, 1],
  'bal.priceWave': [0, 2, 0], 'bal.priceMax': [1, 5, 0], 'bal.heavyKChal': [0.20, 5, 0],
  'bal.upkFree': [0, 999, 1], 'bal.upkEasy': [0, 200, 1], 'bal.upkNormal': [0, 200, 1], 'bal.upkHard': [0, 200, 1]
};
/* 每日挑战成绩标记（YYYY-MM-DD，北京时间）。老库自动加列 */
try { db.exec('ALTER TABLE hall ADD COLUMN daily TEXT'); } catch (e) { /* 已存在 */ }
/* v1.0.57：老库的 name 是 UNIQUE，一个人只能有一条成绩 —— 每日挑战和普通榜抢同一行，
   已有高分的人打每日挑战会被整条丢弃，今日榜永远是空的。这里重建表去掉 name 唯一，
   改成 (name, daily) 唯一索引：普通局每人一条，每日挑战每人每天一条。 */
function migrateHallDaily() {
  try {
    const row = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='hall'").get();
    if (!row) return;
    const oldDdl = row.sql || '';
    if (/UNIQUE\s*\(\s*name\s*\)/i.test(oldDdl) || /name\s+TEXT[^,]*UNIQUE/i.test(oldDdl)) {
      db.exec('PRAGMA foreign_keys=OFF');
      db.exec('BEGIN');
      try {
        db.exec('ALTER TABLE hall RENAME TO hall_pre57');
        db.exec(`CREATE TABLE hall(
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          score INTEGER NOT NULL DEFAULT 0,
          ms INTEGER NOT NULL DEFAULT 0,
          lives INTEGER NOT NULL DEFAULT 0,
          money INTEGER NOT NULL DEFAULT 0,
          wave INTEGER NOT NULL DEFAULT 0,
          map TEXT, diff TEXT, mode TEXT, mut TEXT,
          win INTEGER NOT NULL DEFAULT 0,
          relay INTEGER NOT NULL DEFAULT 0,
          kills INTEGER NOT NULL DEFAULT 0,
          leaks INTEGER NOT NULL DEFAULT 0,
          shot TEXT,
          saved INTEGER NOT NULL DEFAULT 0,
          date INTEGER NOT NULL DEFAULT 0,
          updated INTEGER NOT NULL DEFAULT 0,
          daily TEXT
        )`);
        db.exec(`INSERT INTO hall(id,name,score,ms,lives,money,wave,map,diff,mode,mut,win,relay,kills,leaks,shot,saved,date,updated,daily)
          SELECT id,name,score,ms,lives,money,wave,map,diff,mode,mut,win,relay,kills,leaks,shot,saved,date,updated,daily FROM hall_pre57`);
        db.exec('DROP TABLE hall_pre57');
        db.exec('COMMIT');
        console.log('[migrate] hall 表已重建：(name)+ 唯一 -> (name,daily) 唯一');
      } catch (e) {
        try { db.exec('ROLLBACK'); } catch (e2) {}
        console.error('[migrate] hall 重建失败：', e.message);
      }
      db.exec('PRAGMA foreign_keys=ON');
    }
    /* v1.0.70：这里原来每次启动都会按 (name,daily) 去重并建 (name,daily) 唯一索引，
       分组排行后同一玩家在同一难度/模式各有一条，启动即被清掉。去重与建索引统一交给 migrateHallBoard()。 */
  } catch (e) { console.error('[migrate hall]', e.message); }
}
migrateHallDaily();

/* v1.0.70：榜单按「难度 + 模式」分组排行，唯一约束跟着从 (name,daily) 放宽到
   (name,daily,diff,mode)。老库里的 hall_name_daily 必须先删，否则同一个人换难度提交会撞唯一键。 */
function migrateHallBoard() {
  try {
    const old = db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name='hall_name_daily'").get();
    if (old) db.exec('DROP INDEX IF EXISTS hall_name_daily');
    /* v1.0.71：去重粒度再细分到「挑战变体」（mut），旧的四列索引需要换成五列 */
    const oldBoard = db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name='hall_name_daily_board'").get();
    if (oldBoard && !/mut/.test(oldBoard.sql || '')) db.exec('DROP INDEX IF EXISTS hall_name_daily_board');
    db.exec("DELETE FROM hall WHERE id NOT IN (SELECT MIN(id) FROM hall GROUP BY name, IFNULL(daily,''), IFNULL(diff,''), IFNULL(mode,''), IFNULL(mut,'none'))");
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS hall_name_daily_board_mut ON hall(name, IFNULL(daily,''), IFNULL(diff,''), IFNULL(mode,''), IFNULL(mut,'none'))");
    console.log('[migrate] hall 唯一键：(name,daily,diff,mode,mut) 唯一');
  } catch (e) { console.error('[migrate hall board]', e.message); }
}
migrateHallBoard();

const cfgLimOf = path => {
  if (CFG_LIM[path]) return CFG_LIM[path];
  const seg = path.split('.');
  for (let i = 1; i < seg.length; i++) {
    const p2 = seg.map((x, j) => (j === i ? '*' : x)).join('.');
    if (CFG_LIM[p2]) return CFG_LIM[p2];
  }
  return null;
};
/* 读 ../index.html 里的 GAME_VER（缓存 10s，避免每次请求都读文件） */
let _gv = { ver: '', mtime: 0, size: 0, at: 0 };
function gameVerInfo() {
  const t = Date.now();
  if (t - _gv.at < 10000) return _gv;
  const f = path.join(__dirname, '..', 'index.html');
  let ver = '', mtime = 0, size = 0;
  try {
    const st = fs.statSync(f);
    mtime = Math.round(st.mtimeMs / 1000); size = st.size;
    if (st.size < 8 * 1024 * 1024) {
      const m = /const\s+GAME_VER\s*=\s*['"]([0-9][^'"]*)['"]/.exec(fs.readFileSync(f, 'utf8'));
      if (m) ver = m[1];
    }
  } catch (e) { /* 没 index.html 就只报服务端版本 */ }
  _gv = { ver, mtime, size, at: t };
  return _gv;
}
function cfgLoad() {
  const out = JSON.parse(JSON.stringify(CFG_DEF));
  for (const g of ['diff', 'bal']) {
    const row = db.prepare('SELECT v FROM gamecfg WHERE k = ?').get(g);
    if (!row || !row.v) continue;
    let o; try { o = JSON.parse(row.v); } catch (e) { continue; }
    for (const k of Object.keys(out[g])) {
      const dv = out[g][k], nv = o[k];
      if (nv == null) continue;
      if (dv && typeof dv === 'object') {
        for (const k2 of Object.keys(dv)) if (typeof nv[k2] === 'number' && isFinite(nv[k2])) dv[k2] = nv[k2];
      } else if (typeof dv === 'boolean' ? typeof nv === 'boolean' : (typeof nv === 'number' && isFinite(nv))) {
        out[g][k] = nv;
      }
    }
  }
  return out;
}
function cfgWalk(target, patch, prefix, errs) {
  for (const k of Object.keys(patch || {})) {
    if (!(k in target)) { errs.push((prefix ? prefix + '.' : '') + k + ' 不是可调项'); continue; }
    const path = prefix ? prefix + '.' + k : k;
    const tv = target[k], nv = patch[k];
    if (tv && typeof tv === 'object') {
      if (!nv || typeof nv !== 'object') { errs.push(path + ' 结构不对'); continue; }
      cfgWalk(tv, nv, path, errs);
      continue;
    }
    if (typeof tv === 'boolean') {
      if (typeof nv !== 'boolean') { errs.push(path + ' 只能是 true / false'); continue; }
      target[k] = nv; continue;
    }
    const n = Number(nv);
    if (!isFinite(n)) { errs.push(path + ' 必须是数字'); continue; }
    const lim = cfgLimOf(path) || [0, 99999, 0];
    if (n < lim[0] || n > lim[1]) { errs.push(path + ' 要在 ' + lim[0] + ' ~ ' + lim[1] + ' 之间'); continue; }
    target[k] = lim[2] ? Math.round(n) : Math.round(n * 1000) / 1000;
  }
}
function cfgSave(group, obj, who) {
  db.prepare('INSERT INTO gamecfg(k,v,updated,who) VALUES(?,?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, updated=excluded.updated, who=excluded.who')
    .run(group, JSON.stringify(obj), now(), who || 'admin');
}
function cfgVer() {
  const rows = db.prepare('SELECT k, updated FROM gamecfg').all() || [];
  const m = {}; for (const r of rows) m[r.k] = r.updated;
  return (m.diff || 0) + '-' + (m.bal || 0);
}

function setSetting(k, v) {
  db.prepare('INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, String(v == null ? '' : v));
}
/* 老库 settings 表里的旧发件邮箱 / 空授权码，一次性补成新配置 */
try {
  const pick = k => { const r = db.prepare('SELECT v FROM settings WHERE k = ?').get(k); return r ? r.v : null; };
  if (pick('smtp_user') === 'luanmad_okppt@163.com') setSetting('smtp_user', SMTP_USER);
  if (pick('admin_email') === 'luanmad_okppt@163.com') setSetting('admin_email', ADMIN_EMAIL);
  if (!pick('smtp_pass')) setSetting('smtp_pass', SMTP_PASS);
} catch (e) {}

/* 发测试邮件的限流（10 分钟最多 6 次，按 IP） */
const mailTestAt = new Map();
function mailTestOk(ip) {
  const t = now();
  const arr = (mailTestAt.get(ip) || []).filter(x => t - x < 600000);
  if (arr.length >= 6) { mailTestAt.set(ip, arr); return false; }
  arr.push(t); mailTestAt.set(ip, arr);
  if (mailTestAt.size > 2000) mailTestAt.clear();
  return true;
}
const mailCfg = () => ({
  host: setting('smtp_host', SMTP_HOST),
  port: +(setting('smtp_port', String(SMTP_PORT)) || 465),
  user: setting('smtp_user', SMTP_USER),
  pass: setting('smtp_pass', SMTP_PASS),
  to: setting('admin_email', ADMIN_EMAIL),
  /* v1.0.67：邮件标题前缀，管理员可改；没改过时按环境给默认值，开发带「（开发）」字样便于区分 */
  subject: setting('mail_subject', DEV_SHOW_CODE ? '坚守阵地（开发）' : '坚守阵地')
});
/* 把内部写死的「坚守阵地 · xxx」统一换成管理员配置的前缀；只在开头匹配，不改正文 */
function mailSubjectOf(raw, cfg) {
  const pre = String((cfg && cfg.subject) || mailCfg().subject || '').trim();
  const s = String(raw || '');
  const base = '坚守阵地';
  const out = (pre && s.startsWith(base)) ? (pre + s.slice(base.length)) : s;
  return (out || pre).slice(0, 120);
}
function sendMail(to, subjectRaw, text, cfgOverride) {
  return new Promise((resolve, reject) => {
    /* v1.0.63：可以拿「还没保存」的一组配置去试发，用来校验新授权码 */
    const c = Object.assign(mailCfg(), cfgOverride || {});
    if (!c.pass) return reject(new Error('未配置发件箱授权码'));
    const subject = mailSubjectOf(subjectRaw, c);   // v1.0.67：统一套管理员配置的标题前缀
    const sock = tls.connect({ host: c.host, port: c.port, servername: c.host }, () => {});
    let stage = 0, buf = '', settled = false;
    const done = (err) => {
      if (settled) return;
      settled = true;
      try { sock.end(); } catch (e) {}
      err ? reject(err) : resolve();
    };
    const send = s => sock.write(s + '\r\n');
    sock.setEncoding('utf8');
    sock.on('data', chunk => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (!/^\d{3} /.test(line)) continue;         // 只处理完整响应行
        const code = +line.slice(0, 3);
        if (code >= 400) return done(new Error('SMTP ' + line));
        const b64 = s => Buffer.from(s, 'utf8').toString('base64');
        if (stage === 0) { stage++; send('EHLO fieldrunners'); }
        else if (stage === 1) { stage++; send('AUTH LOGIN'); }
        else if (stage === 2) { stage++; send(b64(c.user)); }
        else if (stage === 3) { stage++; send(b64(c.pass)); }
        else if (stage === 4) {
          stage++;
          send('MAIL FROM:<' + c.user + '>');
        } else if (stage === 5) { stage++; send('RCPT TO:<' + to + '>'); }
        else if (stage === 6) { stage++; send('DATA'); }
        else if (stage === 7) {
          stage++;
          const body = [
            'From: 坚守阵地 <' + c.user + '>',
            'To: <' + to + '>',
            'Subject: =?UTF-8?B?' + Buffer.from(subject, 'utf8').toString('base64') + '?=',
            'MIME-Version: 1.0',
            'Content-Type: text/plain; charset=UTF-8',
            'Content-Transfer-Encoding: base64',
            '',
            Buffer.from(text, 'utf8').toString('base64'),
            '.'
          ].join('\r\n');
          send(body);
        } else if (stage === 8) { stage++; send('QUIT'); done(); }
      }
    });
    sock.on('error', e => done(e));
    sock.setTimeout(15000, () => done(new Error('SMTP 超时')));
  });
}

/* ---------------- 账号体系（server/auth.js） ---------------- */
let AUTH = null;

/* ---------------- 管理员会话 ---------------- */
AUTH = require('./auth.js')({ db, now, clean, int, audit, sendMail, setting, setSetting, DEV_SHOW_CODE, okJson, readBody, eventLog });

const sessions = new Map();     // token -> {exp, uid}（uid 为空表示管理员）
/* 强制改密期间仍然可用的后台接口（登录、发码、找回密码、退出、改密本身） */
const ADMIN_PWD_FREE = ['/api/admin/login', '/api/admin/login-code', '/api/admin/code',
  '/api/admin/reset', '/api/admin/pwd-first', '/api/admin/pwd', '/api/admin/logout', '/api/admin/me'];
const evThrottle = new Map();   // ip -> 上次记录事件时间
const hallGuard = new Map();    // ip -> {n,t} 榜单提交限流
const newToken = () => crypto.randomBytes(24).toString('hex');
const auth = req => {
  const t = (req.headers.authorization || '').replace(/^Bearer\s+/i, '') ||
    (new URL(req.url, 'http://x').searchParams.get('token') || '');
  const s = sessions.get(t);
  if (!s || s.exp < now()) { sessions.delete(t); return null; }
  return t;
};
const getAdmin = () => db.prepare('SELECT * FROM admin WHERE id = 1').get();
const codeOk = (code) => {
  const a = getAdmin();
  return a.code && a.code_exp > now() && String(code || '').trim() === a.code;
};
const clearCode = () => db.prepare('UPDATE admin SET code = NULL, code_exp = 0 WHERE id = 1').run();
const lastCodeAt = { t: 0 };
const lastBindCode = { t: 0 };
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/* 邮箱打码统一走 mask.js */
/* 打码规则见 mask.js（v1.0.65 起改为头 4 + 尾 4，短邮箱固定 4 星） */
const { maskMail } = require('./mask');

async function issueCode(ip, reason) {
  if (now() - lastCodeAt.t < 60000) return { error: '发得太频繁，请 1 分钟后再试' };
  lastCodeAt.t = now();
  const a = getAdmin();
  const target = (a.email || mailCfg().to || '').trim();
  if (!target) return { error: '还没绑定找回邮箱：登录后台 →「账号与找回邮箱」先绑定一个常用邮箱' };
  const code = String(Math.floor(100000 + Math.random() * 900000));
  db.prepare('UPDATE admin SET code = ?, code_exp = ? WHERE id = 1').run(code, now() + 10 * 60 * 1000);
  audit(ip, 'send-code', true, reason || '');
  const mail = '【坚守阵地】管理员验证码 ' + code + '，10 分钟内有效。如非本人操作请忽略。';
  let mailed = false;
  try { await sendMail(a.email || mailCfg().to, '坚守阵地 · 管理员验证码', mail); mailed = true; }
  catch (e) {
    console.log('[邮件未发出]', e.message);
    if (/550|permission/i.test(e.message)) console.log('  提示：163 需要开启 SMTP 服务、授权码必须是最新生成的；发信 IP 被风控也会报这个。');
    console.log('[验证码]', code, '（在后台配好发件箱后会发到 ' + (a.email || mailCfg().to) + '）');
  }
  /* v1.0.61：把「发到哪个邮箱」一起回给前端，页面上直接提示，不用猜 */
  const out = { ok: true, mailed, to: maskMail(target), to_domain: String(target).split('@')[1] || '' };
  if (DEV_SHOW_CODE || !mailCfg().pass) out.code = code;   // 开发版：验证码直接显示在页面上
  return out;
}

/* ---------------- 路由 ---------------- */
const server = http.createServer(async (req, res) => {
  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
    (req.socket.remoteAddress || '');
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;

  if (req.method === 'OPTIONS') return okJson(res, { ok: true });

  /* 账号体系（注册/登录/续期/改密/找回/后台账号管理） */
  try {
    if (await AUTH.handle(req, res, { ip, url, p, adminAuth: auth })) return;
  } catch (e) {
    console.error('[auth]', e);
    if (!res.headersSent) return okJson(res, { ok: false, error: '账号服务异常' }, 500);
    return;
  }

  try {
    /* 静态：管理后台 */
    if (p === '/admin' || p === '/admin/') {
      const local = /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(String(req.socket.remoteAddress || ''));
      if (!local && process.env.ADMIN_OPEN !== '1') { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); res.end('not found'); return; }
      const html = fs.readFileSync(path.join(__dirname, 'admin.html'), 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(html);
    }
    if (p === '/') {
      const idx = path.join(__dirname, '..', 'index.html');
      if (fs.existsSync(idx)) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
        return res.end(fs.readFileSync(idx));
      }
      return okJson(res, { ok: true, name: 'fieldrunners leaderboard', time: now() });
    }
    /* 游戏参数：玩家端每次开局/每 45 秒拉一次，后台改完这里就变（公开，只读） */
    if (p === '/api/config' && req.method === 'GET') {
      const c = cfgLoad();
      res.setHeader('Cache-Control', 'no-store');
      return okJson(res, { ok: true, ver: cfgVer(), diff: c.diff, bal: c.bal });
    }
    /* PWA 静态文件：放仓库根，生产由 nginx 的 location ^~ /tower/fieldrunners/ 转到 Node */
    if (req.method === 'GET') {
      const PWA_FILES = {
        '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json; charset=utf-8'],
        '/sw.js': ['sw.js', 'text/javascript; charset=utf-8'],
        '/icon-192.png': ['icon-192.png', 'image/png'],
        '/icon-512.png': ['icon-512.png', 'image/png']
      };
      const hitPwa = PWA_FILES[p];
      if (hitPwa) {
        const f = path.join(__dirname, '..', hitPwa[0]);
        if (fs.existsSync(f)) {
          const hdr = { 'Content-Type': hitPwa[1] };
          /* SW 必须每次校验，否则玩家永远拿旧缓存 */
          hdr['Cache-Control'] = (p === '/sw.js') ? 'no-cache' : 'public, max-age=3600';
          if (p === '/sw.js') hdr['Service-Worker-Allowed'] = '/';
          res.writeHead(200, hdr);
          return res.end(fs.readFileSync(f));
        }
      }
      /* 本地直接跑 Node（没有 nginx）时也要能取到图集 */
      if (p.startsWith('/assets/')) {
        const name = p.slice('/assets/'.length);
        if (/^[A-Za-z0-9._-]+\.(png|jpg|jpeg|webp|mp3|ogg|wav)$/.test(name)) {
          const f = path.join(__dirname, '..', 'assets', name);
          if (fs.existsSync(f)) {
            const ext = name.split('.').pop().toLowerCase();
            const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp'
              : ext === 'mp3' ? 'audio/mpeg' : ext === 'ogg' ? 'audio/ogg'
              : ext === 'wav' ? 'audio/wav' : 'image/jpeg';
            res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'public, max-age=86400' });
            return res.end(fs.readFileSync(f));
          }
        }
      }
    }

    if (p === '/api/ping') return okJson(res, { ok: true, time: now(), ver: SERVER_VER, hall: db.prepare('SELECT COUNT(*) AS c FROM hall').get().c });

    /* 每日挑战：按北京日期决定当天的 难度/模式/变体。地图固定草地，保证新老玩家都能参与、成绩可比。
       同一天所有人拿到同一份配置；跨天自动换。不需要 seed，出怪波次表本来就是固定的。 */
    if (p === '/api/daily' && req.method === 'GET') {
      const d = dailyCfg();
      res.setHeader('Cache-Control', 'no-store');
      return okJson(res, { ok: true, date: d.date, map: d.map, diff: d.diff, mode: d.mode, mut: d.mut, count: hallDailyCount(d.date) });
    }

    /* 版本自检：前端版本（读 index.html 里的 GAME_VER）+ 服务端版本 + 文件时间，用于确认线上跑的是哪一版 */
    if (p === '/api/version' && req.method === 'GET') {
      const v = gameVerInfo();
      res.setHeader('Cache-Control', 'no-store');
      /* mail_ready：配没配发件箱授权码。前端用它决定要不要显示「本机自用」那类开发提示 */
      return okJson(res, { ok: true, server: SERVER_VER, game: v.ver, index_mtime: v.mtime, index_size: v.size,
        dev: !!DEV_SHOW_CODE, time: now() });
    }

    /* v1.0.59：告诉前端「你是谁」——公网 IP 后两段 + 合成后的游客名，前端拿它当默认昵称 */
    if (p === '/api/whoami' && req.method === 'GET') {
      const q = new URL(req.url, 'http://x').searchParams;
      const dev = clean(q.get('dev') || (req.headers['x-dev'] || ''), 24);
      res.setHeader('Cache-Control', 'no-store');
      return okJson(res, { ok: true, ip: ip, ip_tail: ipTail(ip), dev: devClean(dev), name: guestName(ip, dev) });
    }

    /* 榜单：前 10 */
    if (p === '/api/hall' && req.method === 'GET') {
      const q = new URL(req.url, 'http://x').searchParams;
      const rq = q.get('range');
      const range = (rq === 'week') ? 'week' : (rq === 'daily' ? 'daily' : 'all');
      const since = range === 'week' ? weekStart() : 0;
      /* v1.0.57：每日挑战的成绩单独成行（同一人每天一条），不能混进总榜/周榜 ——
         限时/变体规则下的分数与普通局不可比。 */
      let where = "COALESCE(saved,0) = 0 AND (daily IS NULL OR daily = '')";
      if (since) where += ' AND date >= ' + since;
      let dailyDate = null;
      if (range === 'daily') { dailyDate = q.get('date') || cnDateStr(); where = "COALESCE(saved,0) = 0 AND daily = '" + dailyDate.replace(/[^0-9-]/g, '') + "'"; }
      /* v1.0.70：PK 榜按「难度」+「模式/挑战」分开排行，两个参数都可以省略（= 不过滤） */
      const diffF = ['easy', 'normal', 'hard'].includes(q.get('diff')) ? q.get('diff') : '';
      const boardF = ['classic', 'hundred', 'endless', 'challenge'].includes(q.get('board')) ? q.get('board') : '';
      /* v1.0.71：再叠一维「挑战变体」（mut），组合筛选 = 难度 + 挑战（+ 可选模式） */
      const mutF = ['none', 'cap', 'noheavy', 'timer', 'escort'].includes(q.get('mut')) ? q.get('mut') : '';
      if (diffF) where += " AND diff = '" + diffF + "'";
      if (boardF) where += " AND mode = '" + boardF + "'";
      if (mutF) where += " AND IFNULL(mut,'none') = '" + mutF + "'";
      /* 分组后同一玩家可能在多个难度/模式各留一条；不筛分组的总榜仍要「每人只出现一次」，
         按同一个 ORDER 取到他最好的一条，再截前 10。 */
      const raw = db.prepare('SELECT ' + ROW_FIELDS + ' FROM hall WHERE ' + where + ' ' + ORDER + ' LIMIT 240').all();
      const seen = new Set(), rows = [];
      for (const r of raw) { if (seen.has(r.name)) continue; seen.add(r.name); rows.push(r); if (rows.length >= 10) break; }
      const count = db.prepare('SELECT COUNT(DISTINCT name) AS c FROM hall WHERE ' + where).get().c;
      return okJson(res, { ok: true, range, since, date: dailyDate, diff: diffF, board: boardF, mut: mutF, count, max: HALL_MAX, rows });
    }

    /* 我的排行：把某个玩家在各「难度 + 挑战（+ 模式）」分组的成绩与名次一次列出来 */
    if (p === '/api/hall/mine' && req.method === 'GET') {
      const q = new URL(req.url, 'http://x').searchParams;
      const rq = q.get('range');
      const range = (rq === 'week') ? 'week' : (rq === 'daily' ? 'daily' : 'all');
      const name = clean(q.get('name'), 16).trim();
      if (!name) return okJson(res, { ok: false, error: '缺少 name' }, 400);
      let base = "COALESCE(saved,0) = 0 AND name = ?";
      const args = [name];
      if (range === 'week') { base += ' AND date >= ?'; args.push(weekStart()); }
      let dailyDate = null;
      if (range === 'daily') { dailyDate = (q.get('date') || cnDateStr()).replace(/[^0-9-]/g, ''); base += ' AND daily = ?'; args.push(dailyDate); }
      else base += " AND (daily IS NULL OR daily = '')";
      const mine = db.prepare('SELECT id,diff,mode,mut,score,ms,lives,money,wave,win,kills,leaks,saved,date FROM hall WHERE ' + base
        + ' ORDER BY diff ASC, IFNULL(mut,\'none\') ASC, mode ASC, score DESC').all(...args);
      const out = mine.map(r => {
        const g = "COALESCE(saved,0) = 0 AND diff = ? AND mode = ? AND IFNULL(mut,'none') = ?";
        const ga = [r.diff, r.mode, r.mut || 'none'];
        let gWhere = g;
        if (range === 'week') gWhere += ' AND date >= ' + weekStart();
        if (range === 'daily') gWhere += " AND daily = '" + dailyDate + "'";
        else gWhere += " AND (daily IS NULL OR daily = '')";
        const total = db.prepare('SELECT COUNT(*) AS c FROM hall WHERE ' + gWhere).get(...ga).c;
        const ahead = db.prepare('SELECT COUNT(*) AS c FROM hall WHERE ' + gWhere + ' AND (score, win, CASE WHEN ms > 0 THEN -ms ELSE 1e12 END, lives, money) > (?,?,?,?,?)')
          .get(...ga, r.score, r.win, r.ms > 0 ? -r.ms : 1e12, r.lives, r.money).c;
        return { diff: r.diff, mode: r.mode, mut: r.mut || 'none', score: r.score, wave: r.wave, win: !!r.win,
          lives: r.lives, money: r.money, ms: r.ms, total, rank: ahead + 1 };
      });
      return okJson(res, { ok: true, range, date: dailyDate, name, rows: out });
    }

    /* 提交成绩 */
    if (p === '/api/hall' && req.method === 'POST') {
      /* 反作弊闸门一：同一 IP 每分钟最多 8 次上报（正常一局只报一次） */
      const gk = 'h:' + ip;
      const g = hallGuard.get(gk) || { n: 0, t: now() };
      if (now() - g.t > 60000) { g.n = 0; g.t = now(); }
      g.n++; hallGuard.set(gk, g);
      if (hallGuard.size > 4000) hallGuard.clear();
      if (g.n > 8) {
        audit(ip, 'hall-reject', false, 'rate');
        return okJson(res, { ok: false, error: '提交太频繁，1 分钟后再试' }, 429);
      }
      const body = await readBody(req);
      /* v1.0.59：空名 / 「无名氏」/「无名氏12」这类老默认名 → 用 IP + 设备指纹合成游客工号 */
      const devRaw = devOf(req, body);
      const name0 = clean(body.name, 16).trim();
      const name = isDefaultName(name0) ? guestName(ip, devRaw) : name0;
      /* v1.0.58：带上上报的名字，否则没带 token 的请求在后台日志里一律显示「游客」 */
      try { eventLog(req, ip, 'hall-upload', (body.rec && (body.rec.map + '/' + body.rec.diff + '/' + body.rec.mode + ' 波' + (body.rec.wave || 0))) || '', { name }); } catch (e) {}
      const fromName = clean(body.fromName, 16).trim();
      const r = body.rec || {};
      const rec = {
        name,
        score: int(r.score, 0, 1e9),
        ms: int(r.ms, 0, 1e10),
        lives: int(r.lives, 0, 999),
        money: int(r.money, 0, 1e9),
        wave: int(r.wave, 0, 9999),
        map: clean(r.map, 24),
        diff: clean(r.diff, 24),
        mode: clean(r.mode, 24),
        mut: clean(r.mut, 24),
        win: r.win ? 1 : 0,
        relay: r.relay ? 1 : 0,
        kills: int(r.kills, 0, 1e9),
        leaks: int(r.leaks, 0, 1e6),
        shot: clean(r.shot, 120000),
        saved: r.saved ? 1 : 0,
        /* 时间是客户端给的，只接受「不晚于服务器时间 +1 天」，防止把 date 改到未来霸榜周榜 */
        date: Math.min(int(r.date || now(), 0, 1e15), now() + 86400e3),
        daily: /^\d{4}-\d{2}-\d{2}$/.test(String(r.daily || '')) ? String(r.daily) : null
      };
      /* 反作弊闸门二：按「波次」推物理上限。客户端上报终究可伪造，这里只拦一眼假的数：
         每波最多 220 个敌人、每杀最多折 8e6 分、每波至少 0.4 秒（4× 倍速的下限）、生命不超 30 */
      const bad = [];
      if (rec.score > rec.wave * 8e6 + 1e6) bad.push('score');
      if (rec.kills > rec.wave * 400 + 50) bad.push('kills');   // v1.0.57：百关 100 波真实 kills 可达 2.7 万，旧上限 260/波 会误拒
      if (rec.wave > 0 && rec.ms < rec.wave * 400) bad.push('duration');
      if (rec.lives > 30) bad.push('lives');
      if (rec.mode !== 'endless' && rec.wave > 100) bad.push('wave');
      if (bad.length) {
        audit(ip, 'hall-reject', false, bad.join(','));
        try { eventLog(req, ip, 'hall-reject', (rec.map || '') + '/' + (rec.mode || '') + ' 波' + rec.wave + ' 分' + rec.score + ' 拒:' + bad.join(','), name); } catch (e) {}
        return okJson(res, { ok: false, error: '成绩校验没通过（' + bad.join(' / ') + '）' }, 400);
      }
      /* v1.0.57：每日挑战按「人 + 日期」单独一行。旧逻辑只按 name 找旧记录，
         已经有一局高分（比如百关 100 波）的玩家再打每日挑战，分数比不过就整条被丢掉，
         今日榜永远是空的。 */
      const isDaily = !!rec.daily;
      /* v1.0.70：去重粒度从「每人一条」改成「每人 × 难度 × 模式一条」，
         这样切难度/模式看到的是另一张榜，而不是同一个人的同一条记录 */
      const old = isDaily
        ? db.prepare('SELECT * FROM hall WHERE name = ? AND daily = ?').get(name, rec.daily)
        : db.prepare("SELECT * FROM hall WHERE name = ? AND (daily IS NULL OR daily = '') AND diff = ? AND mode = ? AND IFNULL(mut,'none') = ?").get(name, rec.diff, rec.mode, rec.mut || 'none');
      let stored = false;
      if (!old) {
        db.prepare(`INSERT INTO hall(name,score,ms,lives,money,wave,map,diff,mode,mut,win,relay,kills,leaks,shot,saved,date,updated,daily)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
          rec.name, rec.score, rec.ms, rec.lives, rec.money, rec.wave, rec.map, rec.diff,
          rec.mode, rec.mut, rec.win, rec.relay, rec.kills, rec.leaks, rec.shot, rec.saved, rec.date, now(), rec.daily);
        stored = true;
      } else if (better(rec, old)) {
        db.prepare(`UPDATE hall SET score=?,ms=?,lives=?,money=?,wave=?,map=?,diff=?,mode=?,mut=?,
          win=?,relay=?,kills=?,leaks=?,shot=?,saved=?,date=?,updated=?,daily=? WHERE id=?`).run(
          rec.score, rec.ms, rec.lives, rec.money, rec.wave, rec.map, rec.diff, rec.mode, rec.mut,
          rec.win, rec.relay, rec.kills, rec.leaks, rec.shot, rec.saved, rec.date, now(), rec.daily, old.id);
        stored = true;
      }
      // 改名：同一台设备换名后，把旧名那条（成绩不高于本次）删掉，避免一个人占两行
      if (fromName && fromName !== name) {
        try {
          if (isDaily) db.prepare('DELETE FROM hall WHERE name = ? AND daily = ? AND score <= ?').run(fromName, rec.daily, rec.score);
          else db.prepare("DELETE FROM hall WHERE name = ? AND (daily IS NULL OR daily='') AND score <= ?").run(fromName, rec.score);
        } catch (e) {}
      }
      // 普通榜只留最好的 HALL_MAX 条；每日记录保留最近 30 天（不进总榜，单独清理）
      /* 每个「难度 + 模式」分组各自保留最好的 HALL_MAX 条；
         旧逻辑是全区只留 HALL_MAX 条，分组后一个人最多占 12 行，全局截断会误伤小分组 */
      try {
        const groups = db.prepare("SELECT DISTINCT diff, mode, IFNULL(mut,'none') AS mut FROM hall WHERE COALESCE(saved,0) = 0 AND (daily IS NULL OR daily = '')").all();
        for (const g of groups) {
          db.prepare(`DELETE FROM hall WHERE COALESCE(saved,0) = 0 AND (daily IS NULL OR daily='') AND diff = ? AND mode = ? AND IFNULL(mut,'none') = ? AND id NOT IN (
            SELECT id FROM hall WHERE COALESCE(saved,0) = 0 AND (daily IS NULL OR daily='') AND diff = ? AND mode = ? AND IFNULL(mut,'none') = ? ${ORDER} LIMIT ${HALL_MAX})`)
            .run(g.diff, g.mode, g.mut, g.diff, g.mode, g.mut);
        }
      } catch (e) {}
      try {
        db.prepare("DELETE FROM hall WHERE daily IS NOT NULL AND daily <> '' AND daily < ?").run(cnDateStr(Date.now() - 30 * 86400e3));
      } catch (e) {}
      const row = isDaily
        ? db.prepare('SELECT id,score,win,ms,lives,money,saved FROM hall WHERE name = ? AND daily = ?').get(name, rec.daily)
        : db.prepare("SELECT id,score,win,ms,lives,money,saved FROM hall WHERE name = ? AND (daily IS NULL OR daily='') AND diff = ? AND mode = ? AND IFNULL(mut,'none') = ?").get(name, rec.diff, rec.mode, rec.mut || 'none');
      const rankWhere = isDaily
        ? "COALESCE(saved,0) = 0 AND daily = '" + rec.daily.replace(/[^0-9-]/g, '') + "'"
        : "COALESCE(saved,0) = 0 AND (daily IS NULL OR daily='') AND diff = '" + String(rec.diff).replace(/[^a-z]/g, '') + "' AND mode = '" + String(rec.mode).replace(/[^a-z]/g, '') + "' AND IFNULL(mut,'none') = '" + String(rec.mut || 'none').replace(/[^a-z]/g, '') + "'";
      const rankRow = row ? db.prepare(`SELECT COUNT(*) AS c FROM hall WHERE ${rankWhere} AND (score, win,
        CASE WHEN ms > 0 THEN -ms ELSE 1e12 END, lives, money) > (?,?,?,?,?)`).get(
        row.score, row.win, row.ms > 0 ? -row.ms : 1e12, row.lives, row.money) : { c: 0 };
      return okJson(res, { ok: true, stored, rank: rankRow.c + 1, id: row ? row.id : null });
    }

    /* 终局图（按需取） */
    if (p.startsWith('/api/shot/')) {
      const id = +p.slice('/api/shot/'.length);
      const row = db.prepare('SELECT shot FROM hall WHERE id = ?').get(id);
      return okJson(res, { ok: !!row, shot: row ? (row.shot || '') : '' });
    }

    /* 管理员：登录（密码错 5 次后必须邮箱验证码） */
    /* v1.0.67：初始/默认密码登录后，除改密外的后台接口一律拦下 */
    if (p.startsWith('/api/admin/') && !ADMIN_PWD_FREE.includes(p)) {
      const tk = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
      const ses = tk ? sessions.get(tk) : null;
      if (ses && ses.exp > now()) {
        const ad = getAdmin();
        if (ad && ad.must_change) return okJson(res, { ok: false, error: '首次登录，请先设置新的管理员密码', mustChange: true }, 403);
      }
    }
    /* 初始密码 -> 新密码（只在 must_change 时可用，不需要旧密码） */
    if (p === '/api/admin/pwd-first' && req.method === 'POST') {
      if (!auth(req)) return okJson(res, { ok: false, error: '登录已过期' }, 401);
      const b = await readBody(req);
      const a = getAdmin();
      if (!a.must_change) return okJson(res, { ok: false, error: '当前不需要强制改密' });
      const np = String(b.newPwd || '');
      if (np.length < 8) return okJson(res, { ok: false, error: '新密码至少 8 位' });
      if (np === a.pwd) return okJson(res, { ok: false, error: '新密码不能和初始密码一样' });
      if (np === ADMIN_PWD_DEV) return okJson(res, { ok: false, error: '不能再用内置默认密码' });
      db.prepare('UPDATE admin SET pwd = ?, must_change = 0, fail = 0, updated = ? WHERE id = 1').run(np, now());
      audit(ip, 'pwd-first', true, '');
      return okJson(res, { ok: true });
    }
    if (p === '/api/admin/login' && req.method === 'POST') {
      const b = await readBody(req);
      const a = getAdmin();
      const pwd = String(b.pwd || '');
      const acc = String(b.acc || '').trim();
      if (a.fail >= 5) {
        return okJson(res, { ok: false, need: 'code', fail: a.fail, hint: '密码错误 5 次，需邮箱验证码' });
      }
      if (acc !== a.acc || pwd !== a.pwd) {
        db.prepare('UPDATE admin SET fail = fail + 1 WHERE id = 1').run();
        const f = getAdmin().fail;
        audit(ip, 'login', false, acc);
        return okJson(res, { ok: false, fail: f, need: f >= 5 ? 'code' : '' });
      }
      clearCode();
      db.prepare('UPDATE admin SET fail = 0 WHERE id = 1').run();
      const t = newToken();
      sessions.set(t, { exp: now() + 12 * 3600 * 1000 });
      audit(ip, 'login', true, acc);
      return okJson(res, { ok: true, token: t, email: maskMail(a.email || ADMIN_EMAIL), mustChange: !!a.must_change });
    }

    /* 管理员：发送验证码（登录被锁 / 找回密码） */
    if (p === '/api/admin/code' && req.method === 'POST') {
      const b = await readBody(req);
      const r = await issueCode(ip, b.reason);
      if (r.error) return okJson(res, { ok: false, error: r.error });
      return okJson(res, r);
    }

    /* 管理员：用验证码登录 */
    if (p === '/api/admin/login-code' && req.method === 'POST') {
      const b = await readBody(req);
      const a = getAdmin();
      if (String(b.acc || '').trim() !== a.acc) return okJson(res, { ok: false, error: '账号不存在' });
      if (!codeOk(b.code)) return okJson(res, { ok: false, error: '验证码不对或已过期' });
      clearCode();
      db.prepare('UPDATE admin SET fail = 0 WHERE id = 1').run();
      const t = newToken();
      sessions.set(t, { exp: now() + 12 * 3600 * 1000 });
      audit(ip, 'login-code', true, '');
      return okJson(res, { ok: true, token: t, mustChange: !!a.must_change });
    }

    /* 管理员：找回密码（验证码 + 新密码） */
    if (p === '/api/admin/reset' && req.method === 'POST') {
      const b = await readBody(req);
      const a = getAdmin();
      if (String(b.acc || '').trim() !== a.acc) return okJson(res, { ok: false, error: '账号不存在' });
      if (!codeOk(b.code)) return okJson(res, { ok: false, error: '验证码不对或已过期' });
      const np = String(b.newPwd || '');
      if (np.length < 6) return okJson(res, { ok: false, error: '新密码至少 6 位' });
      db.prepare('UPDATE admin SET pwd = ?, fail = 0, updated = ? WHERE id = 1').run(np, now());
      clearCode();
      audit(ip, 'reset', true, '');
      return okJson(res, { ok: true });
    }

    /* 管理员：已登录后改密码 */
    if (p === '/api/admin/pwd' && req.method === 'POST') {
      if (!auth(req)) return okJson(res, { ok: false, error: '登录已过期' }, 401);
      const b = await readBody(req);
      const a = getAdmin();
      if (String(b.old || '') !== a.pwd) return okJson(res, { ok: false, error: '当前密码不对' });
      const np = String(b.newPwd || '');
      if (np.length < 6) return okJson(res, { ok: false, error: '新密码至少 6 位' });
      db.prepare('UPDATE admin SET pwd = ?, must_change = 0, updated = ? WHERE id = 1').run(np, now());
      audit(ip, 'pwd', true, '');
      return okJson(res, { ok: true });
    }

    /* 玩家：行为上报（开局 / 结算 / 成就） */
    if (p === '/api/event' && req.method === 'POST') {
      const b = await readBody(req);
      const act = clean(b.act || '', 24).trim();
      const ALLOW = ['game-start', 'game-end', 'ach', 'quit', 'load', 'wave', 'share', 'rot-hint'];
      if (!ALLOW.includes(act)) return okJson(res, { ok: false, error: '未知行为' });
      const key = 'ev:' + act + ':' + ip;   // 按行为分桶，避免不同事件互相挤掉
      const last = evThrottle.get(key) || 0;
      if (now() - last < 800) return okJson(res, { ok: true, skipped: true });
      evThrottle.set(key, now());
      eventLog(req, ip, act, clean(b.detail || '', 200));
      return okJson(res, { ok: true });
    }

    /* 管理员：玩家行为日志 */
    if (p === '/api/admin/events' && req.method === 'GET') {
      if (!auth(req)) return okJson(res, { ok: false, error: '登录已过期' }, 401);
      const kw = clean(url.searchParams.get('kw') || '', 48).trim();
      const act = clean(url.searchParams.get('act') || '', 24).trim();
      const lim = Math.min(500, Math.max(20, Number(url.searchParams.get('limit')) || 200));
      const where = [], args = [];
      if (kw) { where.push('(name LIKE ? OR ip LIKE ? OR detail LIKE ?)'); args.push('%' + kw + '%', '%' + kw + '%', '%' + kw + '%'); }
      if (act && act !== 'all') { where.push('act = ?'); args.push(act); }
      const sql = 'SELECT * FROM event' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY id DESC LIMIT ' + lim;
      const rows = db.prepare(sql).all(...args);
      const total = db.prepare('SELECT COUNT(*) AS c FROM event').get().c;
      const acts = db.prepare('SELECT act, COUNT(*) AS c FROM event GROUP BY act ORDER BY c DESC').all();
      return okJson(res, { ok: true, rows, total, acts });
    }
    if (p === '/api/admin/events' && req.method === 'DELETE') {
      if (!auth(req)) return okJson(res, { ok: false, error: '登录已过期' }, 401);
      db.prepare('DELETE FROM event').run();
      audit(ip, 'events-clear', true, '');
      return okJson(res, { ok: true });
    }

    /* 管理员：账号与找回邮箱 */
    if (p === '/api/admin/account' && req.method === 'GET') {
      if (!auth(req)) return okJson(res, { ok: false, error: '登录已过期' }, 401);
      const a = getAdmin();
      const email = (a.email || '').trim();
      return okJson(res, {
        ok: true, acc: a.acc, email, emailMasked: email ? maskMail(email) : '',
        hasEmail: !!email, verified: !!(a.email_verified | 0), mailReady: !!mailCfg().pass
      });
    }
    if (p === '/api/admin/email/code' && req.method === 'POST') {
      if (!auth(req)) return okJson(res, { ok: false, error: '登录已过期' }, 401);
      const b = await readBody(req);
      const email = clean(b.email || '', 64).trim().toLowerCase();
      if (!EMAIL_RE.test(email)) return okJson(res, { ok: false, error: '邮箱格式不对' });
      if (now() - lastBindCode.t < 60000) return okJson(res, { ok: false, error: '发得太频繁，请 1 分钟后再试' });
      lastBindCode.t = now();
      const code = String(Math.floor(100000 + Math.random() * 900000));
      db.prepare('UPDATE admin SET bind_code = ?, bind_exp = ?, bind_email = ? WHERE id = 1')
        .run(code, now() + 10 * 60 * 1000, email);
      let mailed = false;
      try {
        await sendMail(email, '坚守阵地 · 管理员找回邮箱绑定',
          '【坚守阵地】绑定管理员找回邮箱的验证码：' + code + '\n10 分钟内有效。如非本人操作请忽略。');
        mailed = true;
      } catch (e) {
        console.log('[邮件未发出]', e.message);
        console.log('[绑定验证码]', code, '（发件箱未配置，验证码直接显示在后台页面）');
      }
      const out = { ok: true, mailed, email };
      if (DEV_SHOW_CODE || !mailCfg().pass) out.code = code;
      return okJson(res, out);
    }
    if (p === '/api/admin/email' && req.method === 'POST') {
      if (!auth(req)) return okJson(res, { ok: false, error: '登录已过期' }, 401);
      const b = await readBody(req);
      const email = clean(b.email || '', 64).trim().toLowerCase();
      const code = String(b.code || '').trim();
      if (!EMAIL_RE.test(email)) return okJson(res, { ok: false, error: '邮箱格式不对' });
      const a = getAdmin();
      if (!a.bind_code || !(a.bind_exp > now())) return okJson(res, { ok: false, error: '验证码已过期，请重新发送' });
      if ((a.bind_email || '') !== email) return okJson(res, { ok: false, error: '邮箱改过了，请重新发送验证码' });
      if (String(a.bind_code) !== code) return okJson(res, { ok: false, error: '验证码不对' });
      db.prepare('UPDATE admin SET email = ?, email_verified = 1, bind_code = NULL, bind_exp = 0, bind_email = NULL, updated = ? WHERE id = 1')
        .run(email, now());
      audit(ip, 'admin:bind-email', true, email);
      return okJson(res, { ok: true, email, emailMasked: maskMail(email) });
    }

    /* 管理员：档案库全部记录 */
    if (p === '/api/archive' && req.method === 'GET') {
      if (!auth(req)) return okJson(res, { ok: false, error: '登录已过期' }, 401);
      const rows = db.prepare('SELECT ' + ROW_FIELDS + ' FROM hall ' + ORDER).all();
      return okJson(res, { ok: true, count: rows.length, rows });
    }

    /* 管理员：服务/接口信息（后台「服务与接口」卡用） */
    if (p === '/api/admin/sys' && req.method === 'GET') {
      if (!auth(req)) return okJson(res, { ok: false, error: '登录已过期' }, 401);
      const cnt = t => { try { return db.prepare('SELECT COUNT(*) AS c FROM ' + t).get().c; } catch (e) { return 0; } };
      return okJson(res, {
        ok: true, port: PORT, db: DB_PATH, node: process.version,
        users: cnt('users'), hall: cnt('hall'), saves: cnt('saves'),
        hallMax: HALL_MAX, uptime: Math.round(process.uptime())
      });
    }

    /* 管理员：清空 */
    if (p === '/api/archive' && req.method === 'DELETE') {
      if (!auth(req)) return okJson(res, { ok: false, error: '登录已过期' }, 401);
      db.prepare('DELETE FROM hall').run();
      audit(ip, 'clear', true, '');
      return okJson(res, { ok: true });
    }

    /* 管理员：查某个玩家留下了哪些记录（榜单 / 云存档 / 行为日志 / 账号） */
    if (p === '/api/admin/player' && req.method === 'GET') {
      if (!auth(req)) return okJson(res, { ok: false, error: '登录已过期' }, 401);
      const name = clean(new URL(req.url, 'http://x').searchParams.get('name') || '', 16).trim();
      if (!name) return okJson(res, { ok: false, error: '要给个名号' }, 400);
      const cnt = (sql, ...a) => { try { return db.prepare(sql).get(...a).c; } catch (e) { return 0; } };
      const rows = db.prepare('SELECT ' + ROW_FIELDS + ',daily FROM hall WHERE name = ? ' + ORDER).all(name);
      return okJson(res, {
        ok: true, name, rows,
        hall: rows.length,
        daily: rows.filter(r => r.daily).length,
        saves: cnt('SELECT COUNT(*) AS c FROM saves WHERE owner = ?', name),
        events: cnt('SELECT COUNT(*) AS c FROM event WHERE name = ?', name),
        user: (db.prepare('SELECT id, name FROM users WHERE name = ?').get(name) || {}).id || 0
      });
    }

    /* 管理员：删除某个玩家的历史记录（按需要勾选榜单 / 云存档 / 行为日志） */
    if (p === '/api/admin/player' && req.method === 'DELETE') {
      if (!auth(req)) return okJson(res, { ok: false, error: '登录已过期' }, 401);
      const b = await readBody(req);
      const name = clean(b.name, 16).trim();
      if (!name) return okJson(res, { ok: false, error: '要给个名号' }, 400);
      const del = { hall: 0, saves: 0, events: 0 };
      try { if (b.hall !== false) del.hall = db.prepare('DELETE FROM hall WHERE name = ?').run(name).changes; } catch (e) { del.hall = -1; }
      try { if (b.saves) del.saves = db.prepare('DELETE FROM saves WHERE owner = ?').run(name).changes; } catch (e) { del.saves = -1; }
      try { if (b.events) del.events = db.prepare('DELETE FROM event WHERE name = ?').run(name).changes; } catch (e) { del.events = -1; }
      audit(ip, 'player-del', true, name + ' hall:' + del.hall + ' saves:' + del.saves + ' ev:' + del.events);
      try { eventLog(req, ip, 'player-del', name + ' · 榜' + del.hall + ' · 存档' + del.saves + ' · 日志' + del.events, 'admin'); } catch (e) {}
      return okJson(res, Object.assign({ ok: true }, del));
    }

    /* 管理员：删单条榜单记录 */
    if (p.startsWith('/api/admin/hall/') && req.method === 'DELETE') {
      if (!auth(req)) return okJson(res, { ok: false, error: '登录已过期' }, 401);
      const id = +p.slice('/api/admin/hall/'.length);
      if (!id) return okJson(res, { ok: false, error: 'id 不对' }, 400);
      const old = db.prepare('SELECT name, daily, score FROM hall WHERE id = ?').get(id);
      if (!old) return okJson(res, { ok: false, error: '这行已经不在了' }, 404);
      db.prepare('DELETE FROM hall WHERE id = ?').run(id);
      audit(ip, 'hall-del', true, old.name + ' ' + old.score + (old.daily ? ' ' + old.daily : ''));
      return okJson(res, { ok: true, name: old.name });
    }

    /* 管理员：导入（覆盖合并，逐条取优） */
    if (p === '/api/archive' && req.method === 'POST') {
      if (!auth(req)) return okJson(res, { ok: false, error: '登录已过期' }, 401);
      const b = await readBody(req);
      const rows = Array.isArray(b.rows) ? b.rows : [];
      let n = 0;
      for (const r of rows) {
        const name = clean(r.name, 16).trim() || '无名氏';
        const rec = {
          name,
          score: int(r.score, 0, 1e9), ms: int(r.ms, 0, 1e10), lives: int(r.lives, 0, 999),
          money: int(r.money, 0, 1e9), wave: int(r.wave, 0, 9999),
          map: clean(r.map, 24), diff: clean(r.diff, 24), mode: clean(r.mode, 24), mut: clean(r.mut, 24),
          win: r.win ? 1 : 0, relay: r.relay ? 1 : 0, kills: int(r.kills, 0, 1e9), leaks: int(r.leaks, 0, 1e6),
          shot: clean(r.shot, 120000), saved: r.saved ? 1 : 0,
          date: int(r.date || now(), 0, 1e15)
        };
        const old = db.prepare('SELECT * FROM hall WHERE name = ?').get(name);
        if (!old) {
          db.prepare(`INSERT INTO hall(name,score,ms,lives,money,wave,map,diff,mode,mut,win,relay,kills,leaks,shot,saved,date,updated)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
            rec.name, rec.score, rec.ms, rec.lives, rec.money, rec.wave, rec.map, rec.diff, rec.mode,
            rec.mut, rec.win, rec.relay, rec.kills, rec.leaks, rec.shot, rec.saved, rec.date, now());
          n++;
        } else if (better(rec, old)) {
          db.prepare(`UPDATE hall SET score=?,ms=?,lives=?,money=?,wave=?,map=?,diff=?,mode=?,mut=?,
            win=?,relay=?,kills=?,leaks=?,shot=?,saved=?,date=?,updated=? WHERE id=?`).run(
            rec.score, rec.ms, rec.lives, rec.money, rec.wave, rec.map, rec.diff, rec.mode, rec.mut,
            rec.win, rec.relay, rec.kills, rec.leaks, rec.shot, rec.saved, rec.date, now(), old.id);
          n++;
        }
      }
      db.prepare(`DELETE FROM hall WHERE id NOT IN (SELECT id FROM hall ${ORDER} LIMIT ${HALL_MAX})`).run();
      audit(ip, 'import', true, 'rows=' + rows.length);
      return okJson(res, { ok: true, applied: n });
    }

    /* 玩家：云端存档（只有登录玩家才会落库） */
    if (p === '/api/saves') {
      const u = userByToken(req);
      if (!u) return okJson(res, { ok: false, error: '未登录' }, 401);
      if (AUTH.gateMustChange(u, p)) return okJson(res, { ok: false, error: '初始密码仅用于首次登录，请先修改密码', mustChange: true }, 403);
      if (req.method === 'GET') {
        const rows = db.prepare('SELECT id,owner,name,meta,pub,plays,created,updated FROM saves WHERE uid = ? ORDER BY updated DESC LIMIT 30').all(u.id)
          .map(x => { let m = {}; try { m = JSON.parse(x.meta || '{}'); } catch (e) {} return Object.assign({}, x, { meta: m }); });
        return okJson(res, { ok: true, rows });
      }
      if (req.method === 'POST') {
        const b = await readBody(req);
        const name = clean(b.name, 255).trim() || '存档';
        const data = String(b.data || '');
        if (!data || data.length > 900000) return okJson(res, { ok: false, error: '存档内容为空或过大' });
        eventLog(req, ip, 'save-cloud', name + (b.pub === 0 ? ' · 私有' : ' · 公开'), u);
        const shot = clean(b.shot, 200000);
        const meta = metaOf(b.meta);
        const pub = b.pub === 0 ? 0 : 1;
        const old = db.prepare('SELECT id FROM saves WHERE uid = ? AND name = ?').get(u.id, name);
        let id;
        if (old) {
          db.prepare('UPDATE saves SET data=?, shot=?, meta=?, pub=?, owner=?, updated=? WHERE id=?')
            .run(data, shot, meta, pub, u.name, now(), old.id);
          id = old.id;
        } else {
          id = db.prepare('INSERT INTO saves(uid,owner,name,data,shot,meta,pub,plays,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?)')
            .run(u.id, u.name, name, data, shot, meta, pub, 0, now(), now()).lastInsertRowid;
        }
        const cnt = db.prepare('SELECT COUNT(*) AS c FROM saves WHERE uid = ?').get(u.id).c;
        if (cnt > 20) db.prepare('DELETE FROM saves WHERE uid = ? AND id NOT IN (SELECT id FROM saves WHERE uid = ? ORDER BY updated DESC LIMIT 20)').run(u.id, u.id);
        return okJson(res, { ok: true, id: Number(id) });
      }
    }

    /* 存档详情（本人，或已公开的接力档） */
    if (p.startsWith('/api/save/') && p.split('/').length === 4 && req.method === 'GET') {
      const id = +p.split('/')[3];
      const row = db.prepare('SELECT * FROM saves WHERE id = ?').get(id);
      if (!row) return okJson(res, { ok: false, error: '存档不存在' }, 404);
      const u = userByToken(req);
      if (!(u && u.id === row.uid) && !row.pub) return okJson(res, { ok: false, error: '这是别人的私人存档' }, 403);
      if (u && u.id !== row.uid) db.prepare('UPDATE saves SET plays = plays + 1 WHERE id = ?').run(id);
      let m = {}; try { m = JSON.parse(row.meta || '{}'); } catch (e) {}
      return okJson(res, { ok: true, row: { id: row.id, owner: row.owner, name: row.name, pub: row.pub, meta: m, data: row.data, shot: row.shot } });
    }

    /* 公开 / 取消公开（仅本人） */
    if (p.endsWith('/pub') && p.startsWith('/api/save/') && req.method === 'POST') {
      const id = +p.split('/')[3];
      const u = userByToken(req);
      if (!u) return okJson(res, { ok: false, error: '未登录' }, 401);
      if (AUTH.gateMustChange(u, p)) return okJson(res, { ok: false, error: '初始密码仅用于首次登录，请先修改密码', mustChange: true }, 403);
      const row = db.prepare('SELECT * FROM saves WHERE id = ?').get(id);
      if (!row) return okJson(res, { ok: false, error: '存档不存在' }, 404);
      if (row.uid !== u.id) return okJson(res, { ok: false, error: '只能改自己的存档' }, 403);
      const b = await readBody(req);
      const pub = b.pub ? 1 : 0;
      db.prepare('UPDATE saves SET pub = ?, updated = ? WHERE id = ?').run(pub, now(), id);
      return okJson(res, { ok: true, pub });
    }

    /* 删除（仅本人） */
    if (p.startsWith('/api/save/') && p.split('/').length === 4 && req.method === 'DELETE') {
      const id = +p.split('/')[3];
      const u = userByToken(req);
      if (!u) return okJson(res, { ok: false, error: '未登录' }, 401);
      if (AUTH.gateMustChange(u, p)) return okJson(res, { ok: false, error: '初始密码仅用于首次登录，请先修改密码', mustChange: true }, 403);
      const row = db.prepare('SELECT * FROM saves WHERE id = ?').get(id);
      if (!row) return okJson(res, { ok: false, error: '存档不存在' }, 404);
      if (row.uid !== u.id) return okJson(res, { ok: false, error: '这是别人的存档' }, 403);
      db.prepare('DELETE FROM saves WHERE id = ?').run(id);
      return okJson(res, { ok: true });
    }

    /* 接力档：所有公开存档 */
    if (p === '/api/relay') {
      const lim = Math.min(60, Math.max(1, +(url.searchParams.get('limit') || 30)));
      const rows = db.prepare('SELECT id,owner,name,meta,pub,plays,updated FROM saves WHERE pub = 1 ORDER BY updated DESC LIMIT ' + lim).all()
        .map(x => { let m = {}; try { m = JSON.parse(x.meta || '{}'); } catch (e) {} return Object.assign({}, x, { meta: m }); });
      return okJson(res, { ok: true, rows, count: db.prepare('SELECT COUNT(*) AS c FROM saves WHERE pub = 1').get().c });
    }

    /* 管理员：发件箱配置 */
    if (p === '/api/admin/mail' && req.method === 'GET') {
      if (!auth(req)) return okJson(res, { ok: false, error: '登录已过期' }, 401);
      const c = mailCfg();
      return okJson(res, { ok: true, host: c.host, port: c.port, user: c.user, to: c.to, hasPass: !!c.pass, dev: !c.pass, subject: c.subject, subjectDefault: DEV_SHOW_CODE ? '坚守阵地（开发）' : '坚守阵地' });
    }
    if (p === '/api/admin/mail' && req.method === 'POST') {
      if (!auth(req)) return okJson(res, { ok: false, error: '登录已过期' }, 401);
      const b = await readBody(req);
      const cur = mailCfg();
      const next = {
        host: b.host != null ? clean(b.host, 64) : cur.host,
        port: b.port != null ? int(b.port, 1, 65535) : cur.port,
        user: b.user != null ? clean(b.user, 64) : cur.user,
        to: b.to != null ? clean(b.to, 64) : cur.to,
        pass: (b.pass != null && b.pass !== '') ? clean(b.pass, 64) : cur.pass,
        subject: (b.subject != null && String(b.subject).trim()) ? clean(b.subject, 40) : cur.subject
      };
      /* v1.0.63：授权码（或 SMTP 服务器/账号）要改，必须先真发一封测试邮件。
         发得出去才落库；发不出去就原样不动，避免「改了保存结果发不出验证码」把自己锁在外面。 */
      const passChanged = (b.pass != null && b.pass !== '');
      const connChanged = next.host !== cur.host || next.port !== cur.port || next.user !== cur.user;
      const needTest = passChanged || (connChanged && !!next.pass);
      let mailedTo = '';
      if (needTest) {
        const to = (getAdmin().email || next.to || '').trim();
        if (!to) return okJson(res, { ok: false, error: '要验证授权码，先填「收码邮箱」或绑定找回邮箱' });
        if (!mailTestOk(ip)) return okJson(res, { ok: false, error: '验证太频繁，10 分钟后再试' }, 429);
        try {
          await sendMail(to, '坚守阵地 · 授权码校验', '这封邮件用来校验新的发件箱配置，收到说明配置可用。', next);
          mailedTo = maskMail(to);
        } catch (e) {
          audit(ip, 'mail-config', false, 'verify fail: ' + String(e.message || e).slice(0, 80));
          return okJson(res, {
            ok: false, verified: false,
            error: '新配置没通过验证，已保持原样（未保存）：' + String(e.message || e)
          }, 400);
        }
      }
      if (b.host != null) setSetting('smtp_host', next.host);
      if (b.port != null) setSetting('smtp_port', String(next.port));
      if (b.user != null) setSetting('smtp_user', next.user);
      if (b.to != null) setSetting('admin_email', next.to);
      if (b.subject != null && String(b.subject).trim()) setSetting('mail_subject', next.subject);
      if (passChanged) setSetting('smtp_pass', next.pass);
      if (b.clearPass) setSetting('smtp_pass', '');
      const c = mailCfg();
      audit(ip, 'mail-config', true, c.host + ':' + c.port + (needTest ? ' verified' : ''));
      return okJson(res, { ok: true, verified: needTest, mailedTo, host: c.host, port: c.port, user: c.user, to: c.to, hasPass: !!c.pass, subject: c.subject });
    }
    if (p === '/api/admin/mail-test' && req.method === 'POST') {
      if (!auth(req)) return okJson(res, { ok: false, error: '登录已过期' }, 401);
      const b = await readBody(req).catch(() => ({}));
      const cur = mailCfg();
      const cfg = {
        host: b.host ? clean(b.host, 64) : cur.host,
        port: b.port ? int(b.port, 1, 65535) : cur.port,
        user: b.user ? clean(b.user, 64) : cur.user,
        pass: (b.pass && String(b.pass).trim()) ? clean(b.pass, 64) : cur.pass,
        subject: (b.subject && String(b.subject).trim()) ? clean(b.subject, 40) : cur.subject
      };
      if (!mailTestOk(ip)) return okJson(res, { ok: false, error: '验证太频繁，10 分钟后再试' }, 429);
      try {
        const a = getAdmin();
        const to = ((b.to && String(b.to).trim()) || a.email || cur.to || '').trim();
        if (!to) return okJson(res, { ok: false, error: '还没有收件邮箱：先绑定找回邮箱或填写收码邮箱' });
        const kind = ' · 发件箱测试（' + (DEV_SHOW_CODE ? '开发环境' : '生产环境') + '）';
        await sendMail(to, '坚守阵地' + kind, '这是一封测试邮件，收到说明发件箱配置可用。当前环境：'
          + (DEV_SHOW_CODE ? '开发（DEV_SHOW_CODE=1）' : '生产') + '，服务端 ' + SERVER_VER + '。', cfg);
        return okJson(res, { ok: true, mailed: true, to: maskMail(to), usedSavedPass: !(b.pass && String(b.pass).trim()),
          subject: mailSubjectOf('坚守阵地' + kind, cfg) });
      } catch (e) { return okJson(res, { ok: false, error: String(e.message || e) }); }
    }

    /* 管理员：审计日志 */
    /* 管理员：游戏参数读写与恢复默认 */
    if (p === '/api/admin/config' && req.method === 'GET') {
      if (!auth(req)) return okJson(res, { ok: false, error: '登录已过期' }, 401);
      const c = cfgLoad();
      res.setHeader('Cache-Control', 'no-store');
      return okJson(res, { ok: true, ver: cfgVer(), diff: c.diff, bal: c.bal, def: CFG_DEF, lim: CFG_LIM });
    }
    if (p === '/api/admin/config' && req.method === 'POST') {
      if (!auth(req)) return okJson(res, { ok: false, error: '登录已过期' }, 401);
      const b = await readBody(req);
      const cur = cfgLoad(), errs = [];
      if (b.diff) cfgWalk(cur.diff, b.diff, 'diff', errs);
      if (b.bal) cfgWalk(cur.bal, b.bal, 'bal', errs);
      if (errs.length) return okJson(res, { ok: false, error: errs.slice(0, 5).join('；'), errs }, 400);
      if (b.diff) cfgSave('diff', cur.diff, 'admin');
      if (b.bal) cfgSave('bal', cur.bal, 'admin');
      audit(ip, 'cfg-save', true, b.diff && b.bal ? 'both' : (b.diff ? 'diff' : 'bal'));
      try { eventLog(req, ip, 'cfg-save', (b.diff ? '难度 ' : '') + (b.bal ? '平衡' : ''), 'admin'); } catch (e) {}
      return okJson(res, { ok: true, ver: cfgVer(), diff: cur.diff, bal: cur.bal });
    }
    if (p === '/api/admin/config/reset' && req.method === 'POST') {
      if (!auth(req)) return okJson(res, { ok: false, error: '登录已过期' }, 401);
      const b = await readBody(req);
      const g = String(b.group || 'all');
      if (g === 'all') db.prepare('DELETE FROM gamecfg').run();
      else if (g === 'diff' || g === 'bal') db.prepare('DELETE FROM gamecfg WHERE k = ?').run(g);
      else return okJson(res, { ok: false, error: 'group 只能是 diff / bal / all' }, 400);
      const c = cfgLoad();
      audit(ip, 'cfg-reset', true, g);
      try { eventLog(req, ip, 'cfg-reset', g, 'admin'); } catch (e) {}
      return okJson(res, { ok: true, ver: cfgVer(), diff: c.diff, bal: c.bal });
    }

    if (p === '/api/admin/log') {
      if (!auth(req)) return okJson(res, { ok: false, error: '登录已过期' }, 401);
      return okJson(res, { ok: true, rows: db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT 200').all() });
    }

    /* 静态：自托管时同一个端口就能打开游戏与素材 */
    if ((req.method === 'GET' || req.method === 'HEAD') && !p.startsWith('/api/')) {
      const root = path.join(__dirname, '..');
      const rel = decodeURIComponent(p).replace(/^\/+/, '');
      const file = path.join(root, rel);
      if (rel && file.startsWith(root) && fs.existsSync(file) && fs.statSync(file).isFile()) {
        const ext = path.extname(file).toLowerCase();
        const TYPE = {
          '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
          '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
          '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
          '.svg': 'image/svg+xml', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav',
          '.mp4': 'video/mp4', '.ico': 'image/x-icon'
        };
        res.writeHead(200, {
          'Content-Type': TYPE[ext] || 'application/octet-stream',
          'Cache-Control': ext === '.html' ? 'no-cache' : 'max-age=3600'
        });
        return res.end(req.method === 'HEAD' ? undefined : fs.readFileSync(file));
      }
    }

    if (res.headersSent) return;
    return okJson(res, { ok: false, error: 'not found' }, 404);
  } catch (e) {
    console.error(e);
    if (res.headersSent) return;
    return okJson(res, { ok: false, error: String(e.message || e) }, 500);
  }
});

/* 端口被占用 / 无权限时给出可操作的提示，而不是甩一屏 stack（systemd 里更好排查） */
server.on('error', (err) => {
  const code = err && err.code;
  if (code === 'EADDRINUSE') {
    console.error('\n[fr] 启动失败：端口 ' + PORT + ' 已被占用（EADDRINUSE）');
    console.error('[fr] 查看占用者：sudo ss -lntp | grep ' + PORT);
    console.error('[fr] 情况 A · 本站残留进程：sudo systemctl stop fr-game，再 kill 掉那个 PID，然后 start');
    console.error('[fr] 情况 B · 端口被别的业务（如 ppt.okppt.cc）占着：给本服务换 PORT，并同步改 nginx 的 proxy_pass/upstream');
    console.error('[fr] 情况 C · 装了两个 unit（fr.service 与 fr-game.service）：systemctl disable --now 掉不用的那个\n');
    process.exit(78);
  }
  if (code === 'EACCES') {
    console.error('\n[fr] 启动失败：没有权限绑定端口 ' + PORT + '（1024 以下端口需要 root 或 CAP_NET_BIND_SERVICE）\n');
    process.exit(77);
  }
  throw err;
});

server.listen(PORT, process.env.HOST_BIND || '0.0.0.0', () => {
  console.log('排行榜后端已启动： http://127.0.0.1:' + PORT);
  console.log('管理后台：        http://127.0.0.1:' + PORT + '/admin');
  console.log('管理员账号：' + ADMIN_ACC + '（改密接口见 README）');
  console.log('收码邮箱：' + ADMIN_EMAIL + (SMTP_PASS ? '（已配置授权码）' : '（未配置 SMTP_PASS，验证码打印在本日志）'));
  console.log('数据库：' + DB_PATH);
});